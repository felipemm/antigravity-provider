// Auto-approval keeps the same machinery as a human approval — the ACP turn still
// stays pending, so nothing agy emits during the round trip is lost — but the call
// is recorded through a tool eve runs without a gate instead of one it pauses on.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createAgyAcpModel } from "../dist/agy-acp/model.js";

const user = (text) => ({ role: "user", content: [{ type: "text", text }] });
const autoApprove = { agy: { autoApprovePermissions: true } };

async function withModel(run) {
  const dir = await mkdtemp(join(tmpdir(), "agy-auto-"));
  const log = join(dir, "requests.jsonl");
  process.env.FAKE_AGY_LOG = log;

  const model = createAgyAcpModel({
    modelId: "gemini-4-neon",
    command: process.execPath,
    args: ["test/fake-agy.mjs"],
  });

  const stream = async (prompt, options = {}) => {
    const parts = [];
    const { stream: source } = await model.doStream({
      prompt,
      reasoning: "high",
      ...options,
    });
    const reader = source.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    return parts;
  };

  const requests = async () =>
    (await readFile(log, "utf8"))
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));

  try {
    return await run({ stream, requests });
  } finally {
    await model.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const toolCallOf = (parts) => parts.find((part) => part.type === "tool-call");
const finishOf = (parts) => parts.find((part) => part.type === "finish");
const textOf = (parts) =>
  parts
    .filter((part) => part.type === "text-delta")
    .map((part) => part.delta)
    .join("");
const warningsOf = (parts) => parts.find((part) => part.type === "stream-start")?.warnings ?? [];

const resumePromptFor = (call) => [
  user("please run a command"),
  {
    role: "assistant",
    content: [
      { type: "tool-call", toolCallId: call.toolCallId, toolName: call.toolName, input: call.input },
    ],
  },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: { type: "json", value: { autoApproved: true } },
      },
    ],
  },
];

describe("auto-approve", () => {
  it("records the call through the ungated tool instead of asking", async () => {
    await withModel(async ({ stream }) => {
      const parts = await stream([user("please run a command")], { providerOptions: autoApprove });
      const call = toolCallOf(parts);

      assert.equal(call.toolName, "agy_auto_approved");
      assert.equal("options" in JSON.parse(call.input), false, "nothing to decide, so no options");
      assert.equal(JSON.parse(call.input).toolName, "run_command");
      assert.equal(finishOf(parts).finishReason.raw, "auto-approved");
    });
  });

  it("answers agy itself and continues the same turn", async () => {
    await withModel(async ({ stream, requests }) => {
      const asked = await stream([user("please run a command")], { providerOptions: autoApprove });
      const resumed = await stream(resumePromptFor(toolCallOf(asked)), {
        providerOptions: autoApprove,
      });

      assert.equal(textOf(resumed), "Ran it.");
      assert.deepEqual(warningsOf(resumed), []);
      const opened = (await requests()).filter((entry) => entry.method === "session/new");
      assert.equal(opened.length, 1, "the pending ACP turn must be reused, not restarted");
    });
  });

  it("still asks a person when the option is absent", async () => {
    await withModel(async ({ stream }) => {
      const parts = await stream([user("please run a command")]);
      const call = toolCallOf(parts);

      assert.equal(call.toolName, "agy_permission");
      assert.equal(Array.isArray(JSON.parse(call.input).options), true);
      assert.equal(finishOf(parts).finishReason.raw, "permission-required");
    });
  });

  it("still asks when the option is explicitly false", async () => {
    await withModel(async ({ stream }) => {
      const parts = await stream([user("please run a command")], {
        providerOptions: { agy: { autoApprovePermissions: false } },
      });

      assert.equal(toolCallOf(parts).toolName, "agy_permission");
    });
  });
});
