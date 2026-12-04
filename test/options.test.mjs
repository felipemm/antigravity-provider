// Drives the model against the fake `agy acp` server and asserts what we send
// over the wire. This is the regression test for the bug that made reasoning
// levels a silent no-op: we used to send config id "thinking" with the label
// "Extra", which agy rejects per model, and the rejection was swallowed.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createAgyAcpModel } from "../dist/agy-acp/model.js";

/** Stream a turn against the fake server and return the parts plus our requests. */
async function runTurn({ modelId, reasoning }) {
  const dir = await mkdtemp(join(tmpdir(), "agy-options-"));
  const log = join(dir, "requests.jsonl");
  process.env.FAKE_AGY_LOG = log;

  const model = createAgyAcpModel({
    modelId,
    command: process.execPath,
    args: ["test/fake-agy.mjs"],
  });

  try {
    const parts = [];
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "how much is the ball?" }] }],
      reasoning,
    });

    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }

    const requests = (await readFile(log, "utf8"))
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));

    return { parts, requests };
  } finally {
    await model.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const setOptions = (requests) =>
  requests
    .filter((entry) => entry.method === "session/set_config_option")
    .map((entry) => entry.params);
const warningsOf = (parts) =>
  parts.find((part) => part.type === "stream-start")?.warnings ?? [];
const reasoningText = (parts) =>
  parts
    .filter((part) => part.type === "reasoning-delta")
    .map((part) => part.delta)
    .join("");
const textOf = (parts) =>
  parts
    .filter((part) => part.type === "text-delta")
    .map((part) => part.delta)
    .join("");

describe("session options", () => {
  it("sets the level on a bare family, and never sends the old thinking id", async () => {
    const { parts, requests } = await runTurn({ modelId: "gemini-4-neon", reasoning: "xhigh" });

    assert.deepEqual(setOptions(requests), [
      { sessionId: "fake-session", configId: "model", value: "gemini-4-neon" },
      { sessionId: "fake-session", configId: "thought_level", value: "xhigh" },
    ]);
    assert.deepEqual(
      requests.filter((entry) => entry.params?.configId === "thinking"),
      [],
      "the option id agy rejects must never be sent",
    );
    assert.deepEqual(warningsOf(parts), []);
  });

  it("keeps the picked level instead of overriding it with the agent setting", async () => {
    const { requests } = await runTurn({ modelId: "claude-opus-5-5-high", reasoning: "xhigh" });

    assert.deepEqual(setOptions(requests), [
      { sessionId: "fake-session", configId: "model", value: "claude-opus-5-5-high" },
    ]);
  });

  it("reports a level the model does not offer rather than sending it", async () => {
    const { parts, requests } = await runTurn({ modelId: "claude-opus-5-5", reasoning: "xhigh" });

    assert.deepEqual(setOptions(requests), [
      { sessionId: "fake-session", configId: "model", value: "claude-opus-5-5" },
    ]);

    const warnings = warningsOf(parts);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].details, /offers reasoning levels low, medium, high/);
  });

  it("reports a model agy refuses instead of quietly running another one", async () => {
    const { parts, requests } = await runTurn({ modelId: "gemini-4-argon-high", reasoning: "high" });

    assert.equal(setOptions(requests).length, 1);

    const warnings = warningsOf(parts);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].details, /did not accept the model "gemini-4-argon-high"/);
  });
});

describe("reasoning stream", () => {
  it("turns agent_thought_chunk updates into reasoning parts", async () => {
    const { parts } = await runTurn({ modelId: "gemini-4-neon", reasoning: "xhigh" });

    assert.equal(reasoningText(parts), "Let me think. The ball costs 5 cents.");
    assert.equal(textOf(parts), "Five cents.");
    assert.deepEqual(
      parts.filter((part) => part.type === "reasoning-start" || part.type === "reasoning-end").length,
      2,
    );
  });
});
