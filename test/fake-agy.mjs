// A stand-in for `agy acp` used by the tests. It mirrors shapes and failures
// observed from the real server:
//   - session/new advertises `model` and `thought_level` config options;
//   - setting a model answers with the option set for that model;
//   - an unknown option id is rejected with -32602 (`Unknown config option: …`);
//   - a level the model does not offer is rejected with -32602;
//   - a turn streams token-level `agent_thought_chunk` before `agent_message_chunk`;
//   - a prompt asking to run something raises a permission request and leaves the
//     turn pending until the decision arrives.
// Requests are appended to $FAKE_AGY_LOG so a test can assert what we sent.
import { appendFileSync, writeSync } from "node:fs";

const LOG = process.env.FAKE_AGY_LOG;
const SESSION_ID = "fake-session";
const PERMISSION_ID = 9001;

/** Reasoning levels the real server offers, per model family. */
const LEVELS_PER_MODEL = {
  "gemini-4-neon": ["low", "medium", "high", "xhigh"],
  "gemini-4-carbon": ["low", "medium", "high", "xhigh"],
  "claude-opus-5-5": ["low", "medium", "high"],
  "claude-sonnet-5-5": ["low", "medium", "high"],
};

let model = "gemini-4-neon";
let level = "high";
/** JSON-RPC id of the prompt left pending while a person decides. */
let pendingPromptId = null;

const send = (message) => writeSync(1, `${JSON.stringify(message)}\n`);

function note(entry) {
  if (LOG) appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
}

const emit = (update) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION_ID, update } });

const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: model,
    options: Object.keys(LEVELS_PER_MODEL).map((value) => ({ value, name: value })),
  },
  {
    id: "thought_level",
    name: "Thinking Level",
    category: "thought_level",
    type: "select",
    currentValue: level,
    // The real server labels the `xhigh` value "Extra"; matching on names is wrong.
    options: LEVELS_PER_MODEL[model].map((value) => ({
      value,
      name: value === "xhigh" ? "Extra" : value,
    })),
  },
];

/** Answer a request the client sent us (the permission decision). */
function handleResponse(message) {
  if (message.id !== PERMISSION_ID || pendingPromptId === null) return;

  const outcome = message.result?.outcome;
  const allowed =
    outcome?.outcome === "selected" && String(outcome.optionId).startsWith("allow");
  const promptId = pendingPromptId;
  pendingPromptId = null;

  emit({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: allowed ? "completed" : "failed" });
  emit({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: allowed ? "It ran, so report that. " : "It was denied. " },
  });
  emit({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: allowed ? "Ran it." : "Denied it." },
  });
  send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn", usage: {} } });
}

function handle(message) {
  if (message.method === undefined) {
    handleResponse(message);
    return;
  }

  note({ method: message.method, params: message.params });

  switch (message.method) {
    case "initialize":
      // Booleans for credentials: the log must never hold a secret.
      note({
        method: "env",
        params: {
          AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
          GEMINI_HOME: process.env.GEMINI_HOME ?? null,
          GEMINI_API_KEY: process.env.GEMINI_API_KEY !== undefined,
          GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT !== undefined,
          FAKE_AGY_SENTINEL: process.env.FAKE_AGY_SENTINEL ?? null,
        },
      });
      return send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {},
          // One method the agent runs itself, one without a type, and one that can
          // only finish outside a server process.
          authMethods: [
            { id: "oauth-personal", name: "Google account", type: "agent" },
            { id: "gemini-api-key", name: "Gemini API key" },
            { id: "device-code", name: "Device code", type: "terminal" },
          ],
        },
      });

    case "authenticate":
      return send({ jsonrpc: "2.0", id: message.id, result: {} });

    case "session/new":
      return send({
        jsonrpc: "2.0",
        id: message.id,
        result: { sessionId: SESSION_ID, configOptions: configOptions() },
      });

    case "session/set_config_option": {
      const { configId, value } = message.params;

      if (configId === "model") {
        const family = String(value).replace(/-(low|medium|high|xhigh)$/, "");
        if (!LEVELS_PER_MODEL[family]) {
          return send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `Unknown model ID: ${value}` },
          });
        }
        model = family;
        const suffix = /-(low|medium|high|xhigh)$/.exec(String(value))?.[1];
        if (suffix && LEVELS_PER_MODEL[family].includes(suffix)) level = suffix;
        return send({ jsonrpc: "2.0", id: message.id, result: { configOptions: configOptions() } });
      }

      if (configId === "thought_level") {
        if (!LEVELS_PER_MODEL[model].includes(String(value))) {
          return send({
            jsonrpc: "2.0",
            id: message.id,
            error: {
              code: -32602,
              message: `Thinking level "${value}" is not offered for model "${model}"`,
            },
          });
        }
        level = String(value);
        return send({ jsonrpc: "2.0", id: message.id, result: { configOptions: configOptions() } });
      }

      return send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32602, message: `Unknown config option: ${configId}` },
      });
    }

    case "session/prompt": {
      const text = (message.params?.prompt ?? [])
        .map((part) => (part?.type === "text" ? part.text : ""))
        .join(" ");

      emit({ sessionUpdate: "config_option_update", configOptions: configOptions() });

      if (/\brun\b/.test(text)) {
        emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "I should run that. " } });
        emit({
          sessionUpdate: "tool_call",
          toolCallId: "call-1",
          title: "run_command",
          kind: "execute",
          status: "pending",
          rawInput: { CommandLine: "echo hi" },
        });
        // Leave the turn pending, like the real server does.
        pendingPromptId = message.id;
        return send({
          jsonrpc: "2.0",
          id: PERMISSION_ID,
          method: "session/request_permission",
          params: {
            sessionId: SESSION_ID,
            toolCall: { toolCallId: "call-1", title: "run_command", kind: "execute" },
            options: [
              { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject-once", name: "Reject", kind: "reject_once" },
            ],
          },
        });
      }

      emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Let me think. " } });
      emit({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "The ball costs 5 cents." },
      });
      emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Five cents." } });
      return send({
        jsonrpc: "2.0",
        id: message.id,
        result: { stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 8 } },
      });
    }

    default:
      return send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: `Unsupported method: ${message.method}` },
      });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf("\n");
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line.length > 0) {
      try {
        handle(JSON.parse(line));
      } catch {
        // ignore malformed input, like the real server ignores non-JSON noise
      }
    }
    index = buffer.indexOf("\n");
  }
});
