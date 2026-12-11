// The approval broker keeps an ACP turn pending while a person decides, and that
// turn only exists in this process. These tests pin both outcomes: a live
// approval continues the same session, and an approval whose turn is gone
// restarts the turn instead of failing the message.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createAgyAcpModel } from "../dist/agy-acp/model.js";

const user = (text) => ({ role: "user", content: [{ type: "text", text }] });
const approvalsFor = (call, { approved }) => [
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
        output: approved ? { type: "text", value: "Approved" } : { type: "execution-denied" },
      },
    ],
  },
];

async function withModel(run) {
  const dir = await mkdtemp(join(tmpdir(), "agy-approval-"));
  const log = join(dir, "requests.jsonl");
  process.env.FAKE_AGY_LOG = log;

  const model = createAgyAcpModel({
    modelId: "gemini-4-neon",
    command: process.execPath,
    args: ["test/fake-agy.mjs"],
  });

  const stream = async (prompt) => {
    const parts = [];
    const { stream: source } = await model.doStream({ prompt, reasoning: "high" });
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

const warningsOf = (parts) => parts.find((part) => part.type === "stream-start")?.warnings ?? [];
const textOf = (parts) =>
  parts
    .filter((part) => part.type === "text-delta")
    .map((part) => part.delta)
    .join("");
const reasoningOf = (parts) =>
  parts
    .filter((part) => part.type === "reasoning-delta")
    .map((part) => part.delta)
    .join("");
const sentPrompts = (requests) =>
  requests
    .filter((entry) => entry.method === "session/prompt")
    .map((entry) => (entry.params.prompt ?? []).map((part) => part.text ?? "").join(" "));

describe("approval resume", () => {
  it("continues the same ACP session after an approval", async () => {
    await withModel(async ({ stream, requests }) => {
      const asked = await stream([user("please run a command")]);
      const call = asked.find((part) => part.type === "tool-call");
      assert.equal(call.toolName, "agy_permission");

      const resumed = await stream([
        user("please run a command"),
        ...approvalsFor(call, { approved: true }),
      ]);

      assert.equal(textOf(resumed), "Ran it.");
      assert.equal(reasoningOf(resumed), "It ran, so report that. ");
      assert.deepEqual(warningsOf(resumed), []);

      const opened = (await requests()).filter((entry) => entry.method === "session/new");
      assert.equal(opened.length, 1, "a live approval must reuse the pending session");
    });
  });

  it("restarts the turn when the approval's turn is gone", async () => {
    await withModel(async ({ stream, requests }) => {
      // A tool call from a turn that no longer exists — what eve replays after a
      // restart, or after the session moved to a different model.
      const stale = {
        toolCallId: "agy-approval-4242",
        toolName: "agy_permission",
        input: JSON.stringify({
          sessionId: "723826d3-d752-443e-9cd6-ee2ffa008b74",
          requestId: 4242,
          toolName: "run_command",
          options: [{ optionId: "allow-once", kind: "allow_once" }],
        }),
      };

      const parts = await stream([user("hello agy"), ...approvalsFor(stale, { approved: true })]);

      const warnings = warningsOf(parts);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].type, "other");
      assert.match(warnings[0].message, /The approval could not be applied/);
      assert.match(warnings[0].message, /no longer running/);

      // It restarted rather than failed: a fresh session answered the prompt.
      assert.equal(textOf(parts), "Five cents.");
      const opened = (await requests()).filter((entry) => entry.method === "session/new");
      assert.equal(opened.length, 1);

      // And the approval plumbing never reaches agy as conversation content.
      const prompts = sentPrompts(await requests());
      assert.equal(prompts.some((text) => text.includes("agy_permission")), false);
      assert.equal(prompts.some((text) => text.includes("4242")), false);
    });
  });

  it("starts a fresh turn on a denial whose turn is gone, too", async () => {
    await withModel(async ({ stream }) => {
      const stale = {
        toolCallId: "agy-approval-1",
        toolName: "agy_permission",
        input: JSON.stringify({ sessionId: "gone", requestId: 1, toolName: "run_command" }),
      };

      const parts = await stream([user("hello agy"), ...approvalsFor(stale, { approved: false })]);

      assert.equal(textOf(parts), "Five cents.");
      assert.equal(warningsOf(parts).length, 1);
    });
  });
});
