import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { childEnvironment, type ChildEnvironmentOptions } from "./environment.js";

/**
 * Minimal Agent Client Protocol (ACP) v1 client over stdio.
 *
 * We act as the ACP *client*: we spawn the unmodified `agy acp` server and talk
 * newline-delimited JSON-RPC 2.0 to it. agy keeps its own Google sign-in; this
 * code never reads or replays an OAuth token.
 */

export interface SessionUpdate {
  sessionUpdate: string;
  [key: string]: unknown;
}

export interface PermissionRequest {
  sessionId?: string;
  toolCall?: { toolCallId?: string; title?: string };
  options?: Array<{ optionId: string; name?: string; kind?: string }>;
}

/**
 * A selectable session option agy advertises (today: `model`, `thought_level`).
 * The `options[].value` is what `session/set_config_option` accepts — note that
 * it is not the same as `options[].name`, which is only a display label (agy
 * labels the `xhigh` value "Extra").
 */
export interface SessionConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: Array<{ value: string; name?: string }>;
}

export interface AgyAcpClientOptions extends ChildEnvironmentOptions {
  /** Executable to run. Defaults to `agy`. */
  command?: string;
  /** Arguments after the executable. Defaults to `["acp"]`. */
  args?: string[];
  /** Working directory for the ACP process. Defaults to `process.cwd()`. */
  cwd?: string;
  /**
   * ACP auth method to authenticate with before the first session, as advertised by
   * `agy` in the `initialize` reply (see `authMethods`). Needed for a headless
   * profile: `gemini-api-key` and `agent-platform` complete without a browser, while
   * the browser and device-code methods cannot finish inside a server process.
   */
  authMethodId?: string;
  /**
   * How to answer `session/request_permission` for agy's own tool calls.
   * Return an `optionId`, `"cancel"`, or `undefined` to use the default
   * (first option whose `kind` starts with `allow`). Defaults to auto-allow.
   */
  onPermission?: (request: PermissionRequest) => string | "cancel" | undefined;
  /**
   * When true, `session/request_permission` is not answered automatically.
   * Requests are queued and surfaced through `nextPermission()`; the caller
   * answers later with `respondPermission()`. This keeps an ACP turn pending
   * while a person decides.
   */
  deferPermissions?: boolean;
}

/** A permission request from agy that is waiting for a decision. */
export interface PendingPermission {
  readonly sessionId: string;
  /** JSON-RPC id of the ACP request; the reply must reuse it. */
  readonly jsonrpcId: number | string;
  readonly toolCall?: { toolCallId?: string; title?: string; kind?: string };
  readonly options: ReadonlyArray<{ optionId: string; name?: string; kind?: string }>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class AgyAcpClient {
  readonly #options: AgyAcpClientOptions;
  #child: ChildProcessWithoutNullStreams | null = null;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #updates = new Map<string, Set<(update: SessionUpdate) => void>>();
  #queuedPermissions = new Map<string, PendingPermission[]>();
  #permissionWaiters = new Map<string, Array<(permission: PendingPermission) => void>>();
  #configOptions = new Map<string, SessionConfigOption[]>();
  #authenticated = false;
  #authMethods: Array<Record<string, unknown>> = [];
  #agentCapabilities: Record<string, unknown> = {};
  #stderrTail: string[] = [];

  constructor(options: AgyAcpClientOptions = {}) {
    this.#options = options;
  }

  get authMethods(): ReadonlyArray<Record<string, unknown>> {
    return this.#authMethods;
  }

  get agentCapabilities(): Record<string, unknown> {
    return this.#agentCapabilities;
  }

  get stderrTail(): string {
    return this.#stderrTail.join("");
  }

  /**
   * Session options agy last advertised for a session, from `session/new` or any
   * later `config_option_update`. Empty until agy reports them.
   */
  configOptions(sessionId: string): readonly SessionConfigOption[] {
    return this.#configOptions.get(sessionId) ?? [];
  }

  /** Spawn `agy acp` and complete the ACP `initialize` handshake. Idempotent. */
  async start(): Promise<void> {
    if (this.#child) return;

    const child = spawn(this.#options.command ?? "agy", this.#options.args ?? ["acp"], {
      cwd: this.#options.cwd ?? process.cwd(),
      // The host environment is inherited minus the credential names that would
      // otherwise outrank the sign-in agy was configured with; see environment.ts.
      env: childEnvironment(process.env, this.#options),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#child = child;

    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line.length > 0) this.#receive(line);
        index = buffer.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.#stderrTail.push(chunk);
      if (this.#stderrTail.length > 200) this.#stderrTail.shift();
    });

    const fail = (error: Error) => {
      for (const pending of this.#pending.values()) pending.reject(error);
      this.#pending.clear();
      this.#child = null;
    };
    child.on("exit", (code, signal) =>
      fail(new Error(`agy acp exited (code=${String(code)}, signal=${String(signal)}): ${this.stderrTail.slice(-2000)}`)),
    );
    child.on("error", fail);

    const result = (await this.request("initialize", {
      protocolVersion: 1,
      // We intentionally advertise no fs/terminal/elicitation capabilities:
      // agy should use its own sandboxed native tools.
      clientCapabilities: {},
      clientInfo: { name: "eve-agy-acp", title: "Eve Antigravity ACP model", version: "0.0.1" },
    })) as { authMethods?: Array<Record<string, unknown>>; agentCapabilities?: Record<string, unknown> };

    this.#authMethods = result?.authMethods ?? [];
    this.#agentCapabilities = result?.agentCapabilities ?? {};
  }

  /**
   * Authenticate with `agy`, using one of the methods it advertised at initialize.
   *
   * Called once before the first session when `authMethodId` is set; calling it again
   * does nothing. Only a method the agent runs itself (`type` absent or `"agent"`) is
   * usable here — a browser or device-code flow has nowhere to complete in a server
   * process.
   */
  async authenticate(methodId?: string): Promise<void> {
    if (this.#authenticated) return;
    await this.start();

    const wanted = (methodId ?? this.#options.authMethodId)?.trim();
    if (!wanted) return;

    const method = this.#authMethods.find((candidate) => String(candidate.id) === wanted);
    if (this.#authMethods.length > 0 && method === undefined) {
      const advertised = this.#authMethods.map((candidate) => String(candidate.id)).join(", ");
      throw new Error(
        `agy acp did not advertise auth method "${wanted}" (advertised: ${advertised})`,
      );
    }

    const type = method?.type;
    if (typeof type === "string" && type !== "agent") {
      throw new Error(
        `agy acp auth method "${wanted}" needs ${type} authentication, which cannot complete in a server process`,
      );
    }

    await this.request("authenticate", { methodId: wanted });
    this.#authenticated = true;
  }

  /** Create an ACP session. Returns its `sessionId`. */
  async newSession(cwd?: string): Promise<string> {
    const result = (await this.request("session/new", {
      cwd: cwd ?? this.#options.cwd ?? process.cwd(),
      mcpServers: [],
    })) as { sessionId?: string; configOptions?: SessionConfigOption[] };
    if (!result?.sessionId) throw new Error("agy acp: session/new returned no sessionId");
    this.#rememberConfigOptions(result.sessionId, result.configOptions);
    return result.sessionId;
  }

  /**
   * Set an ACP session config option (agy exposes `model` and `thought_level`
   * this way) and return the options agy advertises afterwards, which is how the
   * caller learns what the newly selected model accepts.
   */
  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean,
  ): Promise<readonly SessionConfigOption[]> {
    const result = (await this.request("session/set_config_option", {
      sessionId,
      configId,
      value,
    })) as { configOptions?: SessionConfigOption[] } | undefined;
    this.#rememberConfigOptions(sessionId, result?.configOptions);
    return this.configOptions(sessionId);
  }

  #rememberConfigOptions(
    sessionId: string,
    options: SessionConfigOption[] | undefined,
  ): void {
    if (options && options.length > 0) this.#configOptions.set(sessionId, options);
  }

  /** Subscribe to `session/update` notifications for one session. */
  onUpdate(sessionId: string, listener: (update: SessionUpdate) => void): () => void {
    let set = this.#updates.get(sessionId);
    if (!set) {
      set = new Set();
      this.#updates.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /**
   * Resolves with the next `session/request_permission` for a session.
   * Requires `deferPermissions: true`.
   */
  nextPermission(sessionId: string): {
    promise: Promise<PendingPermission>;
    cancel: () => void;
  } {
    const queued = this.#queuedPermissions.get(sessionId);
    const alreadyQueued = queued?.shift();
    if (alreadyQueued) return { promise: Promise.resolve(alreadyQueued), cancel: () => {} };

    let resolve!: (permission: PendingPermission) => void;
    const promise = new Promise<PendingPermission>((res) => {
      resolve = res;
    });
    const waiter = (permission: PendingPermission) => resolve(permission);
    const waiters = this.#permissionWaiters.get(sessionId) ?? [];
    waiters.push(waiter);
    this.#permissionWaiters.set(sessionId, waiters);

    return {
      promise,
      cancel: () => {
        const current = this.#permissionWaiters.get(sessionId) ?? [];
        this.#permissionWaiters.set(
          sessionId,
          current.filter((item) => item !== waiter),
        );
      },
    };
  }

  /** Answer a deferred permission request. */
  respondPermission(permission: PendingPermission, decision: "allow" | "deny"): void {
    const pick = (prefix: string) =>
      permission.options.find((option) => option.kind?.startsWith(prefix))?.optionId;
    const optionId =
      decision === "allow"
        ? (pick("allow") ?? permission.options[0]?.optionId)
        : (pick("reject") ?? pick("deny"));
    this.#send({
      jsonrpc: "2.0",
      id: permission.jsonrpcId,
      result: optionId
        ? { outcome: { outcome: "selected", optionId } }
        : { outcome: { outcome: "cancelled" } },
    });
  }

  /** Send a prompt and resolve when the turn ends. Streams updates to `onUpdate` listeners. */
  async prompt(sessionId: string, text: string, abortSignal?: AbortSignal): Promise<{ stopReason: string }> {
    const onAbort = () => void this.cancel(sessionId);
    abortSignal?.addEventListener("abort", onAbort, { once: true });
    try {
      const result = (await this.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      })) as { stopReason?: string };
      return { stopReason: result?.stopReason ?? "end_turn" };
    } finally {
      abortSignal?.removeEventListener("abort", onAbort);
    }
  }

  /** Cooperative turn cancellation (`session/cancel` notification). */
  async cancel(sessionId: string): Promise<void> {
    this.notify("session/cancel", { sessionId });
  }

  /** Close stdin and let the harness exit, escalating to SIGKILL after 2s. */
  async close(): Promise<void> {
    const child = this.#child;
    if (!child) return;
    this.#child = null;
    try {
      child.stdin.end();
    } catch {
      /* already closed */
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        resolve();
      }, 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.#send({ jsonrpc: "2.0", method, params });
  }

  #send(message: unknown): void {
    const child = this.#child;
    if (!child?.stdin.writable) throw new Error("agy acp: process is not running");
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #receive(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return; // ignore non-JSON noise; stdout is reserved for JSON-RPC
    }

    const id = message.id;
    const method = typeof message.method === "string" ? message.method : undefined;
    const hasId = id !== undefined && id !== null;

    if (method === undefined) {
      // Response to one of our requests (we always send numeric ids).
      if (typeof id !== "number") return;
      const pending = this.#pending.get(id);
      if (!pending) return;
      this.#pending.delete(id);
      if (message.error) pending.reject(new Error(`agy acp error: ${JSON.stringify(message.error)}`));
      else pending.resolve(message.result);
      return;
    }

    // A request from the agent requires a response.
    if (hasId) {
      this.#handleAgentRequest(id as number | string, method, message.params);
      return;
    }

    if (method === "session/update") {
      const params = message.params as { sessionId?: string; update?: SessionUpdate } | undefined;
      if (!params?.sessionId || !params.update) return;
      if (params.update.sessionUpdate === "config_option_update") {
        this.#rememberConfigOptions(
          params.sessionId,
          params.update.configOptions as SessionConfigOption[] | undefined,
        );
      }
      for (const listener of this.#updates.get(params.sessionId) ?? []) listener(params.update);
    }
  }

  #handleAgentRequest(id: number | string, method: string, params: unknown): void {
    if (method === "session/request_permission") {
      const request = params as PermissionRequest & { sessionId?: string };
      const options = request.options ?? [];

      if (this.#options.deferPermissions) {
        const pending: PendingPermission = {
          sessionId: String(request.sessionId ?? ""),
          jsonrpcId: id,
          toolCall: request.toolCall,
          options,
        };
        const waiters = this.#permissionWaiters.get(pending.sessionId) ?? [];
        const waiter = waiters.shift();
        if (waiter) {
          waiter(pending);
        } else {
          const queued = this.#queuedPermissions.get(pending.sessionId) ?? [];
          queued.push(pending);
          this.#queuedPermissions.set(pending.sessionId, queued);
        }
        return;
      }

      const custom = this.#options.onPermission?.(request);
      let optionId: string | undefined;
      if (custom === "cancel") optionId = undefined;
      else if (typeof custom === "string") optionId = custom;
      else optionId = options.find((o) => o.kind?.startsWith("allow"))?.optionId ?? options[0]?.optionId;
      this.#send({
        jsonrpc: "2.0",
        id,
        result: optionId
          ? { outcome: { outcome: "selected", optionId } }
          : { outcome: { outcome: "cancelled" } },
      });
      return;
    }

    // We advertise no fs/terminal capabilities, so this should not happen.
    this.#send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported ACP method: ${method}` },
    });
  }
}
