// A stand-in for `agy acp` used by the tests. It mirrors shapes and failures
// observed from the real server:
//   - session/new advertises `model` and `thought_level` config options;
//   - setting a model answers with the option set for that model;
//   - an unknown option id is rejected with -32602 (`Unknown config option: …`);
//   - a level the model does not offer is rejected with -32602;
//   - a turn streams token-level `agent_thought_chunk` before `agent_message_chunk`.
// Requests are appended to $FAKE_AGY_LOG so a test can assert what we sent.
import { appendFileSync, writeSync } from "node:fs";

const LOG = process.env.FAKE_AGY_LOG;

/** Reasoning levels the real server offers, per model family. */
const LEVELS_PER_MODEL = {
  "gemini-4-neon": ["low", "medium", "high", "xhigh"],
  "gemini-4-carbon": ["low", "medium", "high", "xhigh"],
  "claude-opus-5-5": ["low", "medium", "high"],
  "claude-sonnet-5-5": ["low", "medium", "high"],
};

let model = "gemini-4-neon";
let level = "high";

const send = (message) => writeSync(1, `${JSON.stringify(message)}\n`);

function note(entry) {
  if (LOG) appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
}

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

function handle(message) {
  note({ method: message.method, params: message.params });

  switch (message.method) {
    case "initialize":
      return send({
        jsonrpc: "2.0",
        id: message.id,
        result: { protocolVersion: 1, authMethods: [], agentCapabilities: {} },
      });

    case "session/new":
      return send({
        jsonrpc: "2.0",
        id: message.id,
        result: { sessionId: "fake-session", configOptions: configOptions() },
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
      const emit = (update) =>
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "fake-session", update },
        });
      emit({ sessionUpdate: "config_option_update", configOptions: configOptions() });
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
