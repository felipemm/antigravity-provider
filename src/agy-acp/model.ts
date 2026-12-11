import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4FinishReason,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  LanguageModelV4Usage,
  SharedV4Warning,
} from "@ai-sdk/provider";
import {
  AgyAcpClient,
  type AgyAcpClientOptions,
  type PendingPermission,
  type SessionConfigOption,
  type SessionUpdate,
} from "./client.js";
import { flattenPrompt } from "./prompt.js";
import { MODEL_OPTION, THOUGHT_LEVEL_OPTION, decideThoughtLevel } from "./reasoning.js";

const TEXT_ID = "agy-text";
const REASONING_ID = "agy-reasoning";
const DEFAULT_APPROVAL_TOOL = "agy_permission";
const DEFAULT_AUTO_APPROVED_TOOL = "agy_auto_approved";
/** Provider-options namespace for this package's own per-call options. */
const PROVIDER_OPTION_KEY = "agy";

export interface AgyAcpModelOptions extends AgyAcpClientOptions {
  /**
   * agy model slug (see `agy models`), e.g. `gemini-4-neon-high`. A trailing
   * reasoning level (`-low`/`-medium`/`-high`/`-xhigh`) also selects the level and
   * outranks any agent-wide `reasoning` setting; pass a bare family
   * (`gemini-4-neon`) to let that setting choose instead.
   */
  modelId: string;
  /** Label reported to eve for telemetry. Defaults to `agy-acp`. */
  provider?: string;
  /**
   * Name of the eve tool that brokers agy permission requests. It must exist in
   * `agent/tools/` with `approval: always()` so the turn pauses for a person.
   */
  approvalTool?: string;
  /**
   * Name of the eve tool that records a call agy was allowed to run without
   * asking. It must exist in `agent/tools/` with no `approval` policy, so eve
   * runs it without pausing and the conversation keeps a record of what ran.
   */
  autoApprovedTool?: string;
}

export interface AgyAcpModel extends LanguageModelV4 {
  readonly client: AgyAcpClient;
  /** Terminate the `agy acp` child process. */
  close(): Promise<void>;
}

/**
 * Input of a broker tool call: the `agy_permission` approval, or the
 * `agy_auto_approved` record of a call nobody was asked about.
 */
interface BrokerInput {
  sessionId: string;
  requestId: number | string;
  toolName: string;
  toolKind?: string;
  toolInput?: unknown;
  /** Only the approval broker carries the options a person chooses between. */
  options?: Array<{ optionId: string; name?: string; kind?: string }>;
}

interface ToolCallInfo {
  title?: string;
  kind?: string;
  rawInput?: unknown;
}

interface SuspendedTurn {
  prompt: Promise<{ stopReason: string }>;
  permission: PendingPermission;
}

/** Result of trying to apply a person's approval to the turn that asked for it. */
type ApprovalOutcome =
  | { kind: "applied"; entry: SuspendedTurn }
  | { kind: "unavailable"; reason: string };

interface Resume {
  sessionId: string;
  requestId: number | string;
  /** Which broker tool paused the turn. */
  kind: "permission" | "auto-approved";
  /** Whether the call was answered; `false` when a person denied it. */
  approved: boolean;
}

/**
 * An AI SDK `LanguageModelV4` backed by the Antigravity CLI's ACP server.
 *
 * `doGenerate`/`doStream` spawn `agy acp` and speak JSON-RPC to it directly; there
 * is no bridge service and no OAuth token handling.
 *
 * agy is itself an agent loop with its own tools, so this is "agy as the brain".
 * When agy asks permission for one of its tools we do not answer it: we emit a
 * client-executed `agy_permission` tool call and end the model response, leaving
 * the ACP turn pending. eve pauses that call for human approval; on the next
 * model call we answer ACP and continue the same turn.
 */
export function createAgyAcpModel(options: AgyAcpModelOptions): AgyAcpModel {
  const approvalTool = options.approvalTool ?? DEFAULT_APPROVAL_TOOL;
  const autoApprovedTool = options.autoApprovedTool ?? DEFAULT_AUTO_APPROVED_TOOL;
  const client = new AgyAcpClient({ ...options, deferPermissions: true });
  /** ACP turns waiting on a person, keyed by ACP session id. */
  const suspended = new Map<string, SuspendedTurn>();
  /** Latest ACP tool-call activity per session, used to label approvals. */
  const toolCalls = new Map<string, ToolCallInfo>();

  async function openSession(
    call: LanguageModelV4CallOptions,
    warnings: SharedV4Warning[],
  ): Promise<string> {
    await client.start();
    // No-op unless an auth method is configured; a headless profile needs this
    // before the first session. See `authMethodId`.
    await client.authenticate();
    const sessionId = await client.newSession();
    const advertised = await selectModel(sessionId, options.modelId, warnings);
    await applyReasoningLevel(sessionId, options.modelId, advertised, call.reasoning, warnings);
    return sessionId;
  }

  /**
   * Ask agy for a model. agy accepts level-suffixed aliases (`claude-opus-5-5-high`)
   * and answers with the option set for whatever it settled on. A refusal is
   * reported, because agy otherwise keeps its own default model and the turn
   * looks fine while running something nobody asked for.
   */
  async function selectModel(
    sessionId: string,
    modelId: string,
    warnings: SharedV4Warning[],
  ): Promise<readonly SessionConfigOption[]> {
    try {
      return await client.setConfigOption(sessionId, MODEL_OPTION, modelId);
    } catch (error) {
      warnings.push({
        type: "unsupported",
        feature: "model",
        details: `agy did not accept the model "${modelId}" (${errorMessage(error)}); it runs its own default model instead.`,
      });
      return client.configOptions(sessionId);
    }
  }

  /** Apply the agent's reasoning setting, only where agy offers it and the pick is silent. */
  async function applyReasoningLevel(
    sessionId: string,
    modelId: string,
    advertised: readonly SessionConfigOption[],
    reasoning: LanguageModelV4CallOptions["reasoning"],
    warnings: SharedV4Warning[],
  ): Promise<void> {
    const decision = decideThoughtLevel({ modelId, reasoning, advertised });

    if (decision.kind === "skip") return;

    if (decision.kind === "not-offered") {
      warnings.push({
        type: "unsupported",
        feature: "reasoning",
        details: `"${modelId}" offers reasoning levels ${decision.offered.join(", ")}; the agent's "${decision.wanted}" was not applied.`,
      });
      return;
    }

    try {
      await client.setConfigOption(sessionId, THOUGHT_LEVEL_OPTION, decision.level);
    } catch (error) {
      warnings.push({
        type: "unsupported",
        feature: "reasoning",
        details: `agy refused reasoning level "${decision.level}" for "${modelId}" (${errorMessage(error)}).`,
      });
    }
  }

  /**
   * Answer a deferred approval. The pending turn lives in this process, so it is
   * gone whenever the agent restarted, the session moved to another model
   * instance, or the ACP process died. In that case the caller restarts the turn
   * from the conversation history rather than failing the whole message.
   */
  function applyApproval(resume: Resume): ApprovalOutcome {
    const entry = suspended.get(resume.sessionId);
    if (!entry) {
      return { kind: "unavailable", reason: "the turn that asked for it is no longer running" };
    }
    try {
      client.respondPermission(entry.permission, resume.approved ? "allow" : "deny");
      return { kind: "applied", entry };
    } catch (error) {
      suspended.delete(resume.sessionId);
      return { kind: "unavailable", reason: errorMessage(error) };
    }
  }

  function trackToolCalls(update: SessionUpdate, sessionId: string): void {
    if (update.sessionUpdate !== "tool_call") return;
    toolCalls.set(sessionId, {
      title: typeof update.title === "string" ? update.title : undefined,
      kind: typeof update.kind === "string" ? update.kind : undefined,
      rawInput: update.rawInput,
    });
  }

  /** What the approval broker shows a person. */
  function approvalInput(sessionId: string, permission: PendingPermission): BrokerInput {
    const info = toolCalls.get(sessionId);
    return {
      sessionId,
      requestId: permission.jsonrpcId,
      toolName: info?.title ?? permission.toolCall?.title ?? "agy tool",
      toolKind: info?.kind ?? permission.toolCall?.kind,
      toolInput: info?.rawInput,
      options: permission.options.map((option) => ({
        optionId: option.optionId,
        name: option.name,
        kind: option.kind,
      })),
    };
  }

  /** What the record tool receives: what ran, and nothing to decide. */
  function autoApprovedInput(sessionId: string, permission: PendingPermission): BrokerInput {
    const info = toolCalls.get(sessionId);
    return {
      sessionId,
      requestId: permission.jsonrpcId,
      toolName: info?.title ?? permission.toolCall?.title ?? "agy tool",
      toolKind: info?.kind ?? permission.toolCall?.kind,
      toolInput: info?.rawInput,
    };
  }

  function makeStream(
    sessionId: string,
    prompt: Promise<{ stopReason: string }>,
    warnings: SharedV4Warning[],
    autoApprove: boolean,
  ): LanguageModelV4StreamResult {
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      start: async (controller) => {
        controller.enqueue({ type: "stream-start", warnings });
        let closed = false;
        let textStarted = false;
        let reasoningStarted = false;

        const off = client.onUpdate(sessionId, (update) => {
          if (closed) return;
          trackToolCalls(update, sessionId);
          const text = chunkText(update);
          if (text.length === 0) return;
          if (update.sessionUpdate === "agent_message_chunk") {
            if (!textStarted) {
              controller.enqueue({ type: "text-start", id: TEXT_ID });
              textStarted = true;
            }
            controller.enqueue({ type: "text-delta", id: TEXT_ID, delta: text });
          } else if (update.sessionUpdate === "agent_thought_chunk") {
            if (!reasoningStarted) {
              controller.enqueue({ type: "reasoning-start", id: REASONING_ID });
              reasoningStarted = true;
            }
            controller.enqueue({ type: "reasoning-delta", id: REASONING_ID, delta: text });
          }
        });

        const waiter = client.nextPermission(sessionId);
        try {
          const outcome = await Promise.race([
            prompt.then((result) => ({ kind: "done" as const, stopReason: result.stopReason })),
            waiter.promise.then((permission) => ({ kind: "permission" as const, permission })),
          ]);
          off();

          if (outcome.kind === "done") {
            waiter.cancel();
            suspended.delete(sessionId);
            if (textStarted) controller.enqueue({ type: "text-end", id: TEXT_ID });
            if (reasoningStarted) controller.enqueue({ type: "reasoning-end", id: REASONING_ID });
            controller.enqueue({
              type: "finish",
              usage: emptyUsage(),
              finishReason: mapStopReason(outcome.stopReason),
            });
          } else {
            // Leave the ACP turn pending; the next model call resumes it. With
            // auto-approve on nobody is asked: the call is recorded through a tool
            // eve runs without a gate, and the resume answers agy itself. Keeping
            // the turn pending is also why nothing agy emits during the round trip
            // is lost.
            suspended.set(sessionId, { prompt, permission: outcome.permission });
            const toolName = autoApprove ? autoApprovedTool : approvalTool;
            const input = autoApprove
              ? autoApprovedInput(sessionId, outcome.permission)
              : approvalInput(sessionId, outcome.permission);
            const toolCallId = `${autoApprove ? "agy-auto" : "agy-approval"}-${outcome.permission.jsonrpcId}`;
            const encoded = JSON.stringify(input);
            controller.enqueue({
              type: "tool-input-start",
              id: toolCallId,
              toolName,
              dynamic: true,
            });
            controller.enqueue({ type: "tool-input-delta", id: toolCallId, delta: encoded });
            controller.enqueue({ type: "tool-input-end", id: toolCallId });
            controller.enqueue({
              type: "tool-call",
              toolCallId,
              toolName,
              input: encoded,
            });
            controller.enqueue({
              type: "finish",
              usage: emptyUsage(),
              finishReason: {
                unified: "tool-calls",
                raw: autoApprove ? "auto-approved" : "permission-required",
              },
            });
          }
        } catch (error) {
          off();
          waiter.cancel();
          suspended.delete(sessionId);
          controller.enqueue({ type: "error", error });
        } finally {
          closed = true;
          controller.close();
        }
      },
      cancel: () => {
        void client.cancel(sessionId);
      },
    });

    return { stream };
  }

  return {
    specificationVersion: "v4",
    provider: options.provider ?? "agy-acp",
    modelId: options.modelId,
    supportedUrls: {},
    client,
    close: () => client.close(),

    async doGenerate(call: LanguageModelV4CallOptions) {
      const warnings = unsupportedWarnings(call, [approvalTool, autoApprovedTool]);
      const autoApprove = autoApproveRequested(call);
      const resume = findResume(call.prompt, { permission: approvalTool, auto: autoApprovedTool });

      if (resume) {
        const approval = applyApproval(resume);

        if (approval.kind === "applied") {
          let text = "";
          let reasoning = "";
          const off = client.onUpdate(resume.sessionId, (update) => {
            trackToolCalls(update, resume.sessionId);
            if (update.sessionUpdate === "agent_message_chunk") text += chunkText(update);
            else if (update.sessionUpdate === "agent_thought_chunk") reasoning += chunkText(update);
          });
          let stopReason = "end_turn";
          try {
            ({ stopReason } = await approval.entry.prompt);
          } finally {
            off();
            suspended.delete(resume.sessionId);
          }
          const content: LanguageModelV4Content[] = [];
          if (reasoning.length > 0) content.push({ type: "reasoning", text: reasoning });
          if (text.length > 0) content.push({ type: "text", text });
          return {
            content,
            finishReason: mapStopReason(stopReason),
            usage: emptyUsage(),
            warnings,
            response: { timestamp: new Date(), modelId: options.modelId },
          };
        }

        warnings.push(restartWarning(resume.kind, approval.reason));
      }

      const sessionId = await openSession(call, warnings);
      const prompt = client.prompt(
        sessionId,
        flattenPrompt(call.prompt, { omitToolNames: [approvalTool, autoApprovedTool] }),
        call.abortSignal,
      );
      const waiter = client.nextPermission(sessionId);
      let text = "";
      let reasoning = "";
      const off = client.onUpdate(sessionId, (update) => {
        trackToolCalls(update, sessionId);
        if (update.sessionUpdate === "agent_message_chunk") text += chunkText(update);
        else if (update.sessionUpdate === "agent_thought_chunk") reasoning += chunkText(update);
      });

      try {
        const outcome = await Promise.race([
          prompt.then((result) => ({ kind: "done" as const, stopReason: result.stopReason })),
          waiter.promise.then((permission) => ({ kind: "permission" as const, permission })),
        ]);
        if (outcome.kind === "permission") {
          suspended.set(sessionId, { prompt, permission: outcome.permission });
          const toolName = autoApprove ? autoApprovedTool : approvalTool;
          const input = autoApprove
            ? autoApprovedInput(sessionId, outcome.permission)
            : approvalInput(sessionId, outcome.permission);
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: `${autoApprove ? "agy-auto" : "agy-approval"}-${outcome.permission.jsonrpcId}`,
                toolName,
                input: JSON.stringify(input),
              },
            ],
            finishReason: {
              unified: "tool-calls",
              raw: autoApprove ? "auto-approved" : "permission-required",
            },
            usage: emptyUsage(),
            warnings,
            response: { timestamp: new Date(), modelId: options.modelId },
          };
        }
        waiter.cancel();
        suspended.delete(sessionId);
        const content: LanguageModelV4Content[] = [];
        if (reasoning.length > 0) content.push({ type: "reasoning", text: reasoning });
        if (text.length > 0) content.push({ type: "text", text });
        return {
          content,
          finishReason: mapStopReason(outcome.stopReason),
          usage: emptyUsage(),
          warnings,
          response: { timestamp: new Date(), modelId: options.modelId },
        };
      } finally {
        off();
      }
    },

    async doStream(call: LanguageModelV4CallOptions) {
      const warnings = unsupportedWarnings(call, [approvalTool, autoApprovedTool]);
      const autoApprove = autoApproveRequested(call);
      const resume = findResume(call.prompt, { permission: approvalTool, auto: autoApprovedTool });

      if (resume) {
        const approval = applyApproval(resume);
        if (approval.kind === "applied") {
          return makeStream(resume.sessionId, approval.entry.prompt, warnings, autoApprove);
        }
        warnings.push(restartWarning(resume.kind, approval.reason));
      }

      const sessionId = await openSession(call, warnings);
      const prompt = client.prompt(
        sessionId,
        flattenPrompt(call.prompt, { omitToolNames: [approvalTool, autoApprovedTool] }),
        call.abortSignal,
      );
      // Attach a no-op catch so a later rejection is not reported as unhandled
      // while the turn waits on a person.
      prompt.catch(() => {});
      return makeStream(sessionId, prompt, warnings, autoApprove);
    },
  };
}

/** Find the broker tool call/result pair our model emitted, if the prompt has one. */
function findResume(
  prompt: LanguageModelV4Prompt,
  tools: { permission: string; auto: string },
): Resume | undefined {
  let callId: string | undefined;
  let sessionId: string | undefined;
  let requestId: number | string | undefined;
  let kind: Resume["kind"] | undefined;
  let approved = false;
  let answered = false;

  for (const message of prompt) {
    if (message.role !== "assistant" && message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type === "tool-call") {
        if (part.toolName !== tools.permission && part.toolName !== tools.auto) continue;
        const parsed = parseBrokerInput(part.input);
        if (!parsed) continue;
        callId = part.toolCallId;
        sessionId = parsed.sessionId;
        requestId = parsed.requestId;
        kind = part.toolName === tools.auto ? "auto-approved" : "permission";
      } else if (part.type === "tool-result") {
        if (part.toolName !== tools.permission && part.toolName !== tools.auto) continue;
        if (part.toolCallId !== callId) continue;
        answered = true;
        approved = part.output.type !== "execution-denied";
      }
    }
  }

  if (callId === undefined || sessionId === undefined || requestId === undefined) return undefined;
  if (kind === undefined) return undefined;
  // Unanswered, the call is still waiting: a later model call carries the result.
  if (!answered) return undefined;
  return { sessionId, requestId, kind, approved };
}

function parseBrokerInput(input: unknown): BrokerInput | undefined {
  const value = typeof input === "string" ? safeParse(input) : input;
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Partial<BrokerInput>;
  if (typeof candidate.sessionId !== "string") return undefined;
  if (typeof candidate.requestId !== "number" && typeof candidate.requestId !== "string") {
    return undefined;
  }
  return candidate as BrokerInput;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Explains that a stale pause restarted the turn instead of failing it. */
function restartWarning(kind: Resume["kind"], reason: string): SharedV4Warning {
  const subject = kind === "auto-approved" ? "The finished call" : "The approval";
  return {
    type: "other",
    message: `${subject} could not be applied: ${reason}. The turn restarts from the conversation history, so the agent may run it again.`,
  };
}

/** Whether this call asked to let agy's tool calls run without a person. */
function autoApproveRequested(call: LanguageModelV4CallOptions): boolean {
  const options = call.providerOptions?.[PROVIDER_OPTION_KEY];
  return options?.autoApprovePermissions === true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function chunkText(update: SessionUpdate): string {
  const content = update.content;
  if (
    typeof content === "object" &&
    content !== null &&
    (content as { type?: string }).type === "text"
  ) {
    return String((content as { text?: unknown }).text ?? "");
  }
  if (typeof update.text === "string") return update.text;
  return "";
}

function mapStopReason(raw: string): LanguageModelV4FinishReason {
  switch (raw) {
    case "end_turn":
      return { unified: "stop", raw };
    case "max_tokens":
    case "max_turn_requests":
      return { unified: "length", raw };
    case "refusal":
      return { unified: "content-filter", raw };
    case "cancelled":
      // "interrupted" is not in every @ai-sdk/provider release; "other" is.
      return { unified: "other", raw };
    default:
      return { unified: "other", raw };
  }
}

function emptyUsage(): LanguageModelV4Usage {
  return {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  };
}

function unsupportedWarnings(
  call: LanguageModelV4CallOptions,
  brokerTools: readonly string[],
): SharedV4Warning[] {
  const warnings: SharedV4Warning[] = [];
  const otherTools = (call.tools ?? []).filter((tool) => !brokerTools.includes(tool.name));
  if (otherTools.length > 0) {
    warnings.push({
      type: "unsupported",
      feature: "tools",
      details: `agy runs its own agent loop; ${otherTools.length} eve tool definition(s) are not forwarded. Only the broker tools are used (${brokerTools.join(", ")}), to gate and record agy's own tool calls.`,
    });
  }
  if (call.responseFormat && call.responseFormat.type === "json") {
    warnings.push({
      type: "unsupported",
      feature: "responseFormat",
      details: "Structured output is not enforced for the agy model.",
    });
  }
  return warnings;
}
