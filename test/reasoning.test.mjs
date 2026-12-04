import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  THOUGHT_LEVEL_OPTION,
  decideThoughtLevel,
  levelInModelId,
  offeredLevels,
  thoughtLevelFor,
} from "../dist/agy-acp/reasoning.js";

// Captured verbatim from a real `agy acp` session (December 2026). The top level's
// value is "xhigh" while its label is "Extra": agy labels values differently, and
// the provider used to send the label. Matching must happen on values.
const geminiNeon = [
  {
    id: "thought_level",
    name: "Thinking Level",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra" },
    ],
  },
];

const claudeOpus = [
  {
    id: "thought_level",
    name: "Thinking Level",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
  },
];

describe("thoughtLevelFor", () => {
  it("maps eve's reasoning setting onto agy's values", () => {
    assert.equal(thoughtLevelFor("minimal"), "low");
    assert.equal(thoughtLevelFor("low"), "low");
    assert.equal(thoughtLevelFor("medium"), "medium");
    assert.equal(thoughtLevelFor("high"), "high");
    assert.equal(thoughtLevelFor("xhigh"), "xhigh");
  });

  it("has no value for eve's max, nor for an unset level", () => {
    assert.equal(thoughtLevelFor("max"), undefined);
    assert.equal(thoughtLevelFor(undefined), undefined);
  });
});

describe("levelInModelId", () => {
  it("reads the level a picked id names", () => {
    assert.equal(levelInModelId("gemini-4-neon-xhigh"), "xhigh");
    assert.equal(levelInModelId("gemini-4-carbon-medium"), "medium");
    assert.equal(levelInModelId("claude-opus-5-5-high"), "high");
  });

  it("is undefined for a bare family and for unrelated suffixes", () => {
    assert.equal(levelInModelId("gemini-4-neon"), undefined);
    assert.equal(levelInModelId("claude-opus-5-5"), undefined);
    assert.equal(levelInModelId("gemini-pro-orchestrator-neon"), undefined);
    assert.equal(levelInModelId("deepseek-v4-flash-official"), undefined);
  });
});

describe("offeredLevels", () => {
  it("reads the advertised values rather than the labels", () => {
    assert.deepEqual(offeredLevels(geminiNeon), ["low", "medium", "high", "xhigh"]);
    assert.deepEqual(offeredLevels(claudeOpus), ["low", "medium", "high"]);
  });

  it("is empty when the model exposes no level option", () => {
    assert.deepEqual(offeredLevels([]), []);
    assert.deepEqual(offeredLevels([{ id: "model", options: [{ value: "gemini-4-neon" }] }]), []);
  });
});

describe("decideThoughtLevel", () => {
  it("uses the option id agy actually accepts", () => {
    assert.equal(THOUGHT_LEVEL_OPTION, "thought_level");
  });

  it("lets a picked model id outrank the agent's reasoning setting", () => {
    // The person chose low; an agent-wide setting must not silently undo it.
    const decision = decideThoughtLevel({
      modelId: "gemini-4-neon-low",
      reasoning: "xhigh",
      advertised: geminiNeon,
    });

    assert.deepEqual(decision, { kind: "skip", reason: "model-id-names-level" });
  });

  it("sets the agent's level when the picked id names none", () => {
    assert.deepEqual(
      decideThoughtLevel({ modelId: "gemini-4-neon", reasoning: "xhigh", advertised: geminiNeon }),
      { kind: "set", level: "xhigh" },
    );
    assert.deepEqual(
      decideThoughtLevel({ modelId: "gemini-4-neon", reasoning: "minimal", advertised: geminiNeon }),
      { kind: "set", level: "low" },
    );
  });

  it("reports a level this model does not offer instead of sending it", () => {
    const decision = decideThoughtLevel({
      modelId: "claude-opus-5-5",
      reasoning: "xhigh",
      advertised: claudeOpus,
    });

    assert.deepEqual(decision, {
      kind: "not-offered",
      wanted: "xhigh",
      offered: ["low", "medium", "high"],
    });
  });

  it("skips when the model exposes no levels, or when eve asks for one agy lacks", () => {
    assert.deepEqual(
      decideThoughtLevel({ modelId: "gemini-4-neon", reasoning: "high", advertised: [] }),
      { kind: "skip", reason: "model-offers-no-levels" },
    );
    assert.deepEqual(
      decideThoughtLevel({ modelId: "gemini-4-neon", reasoning: "max", advertised: geminiNeon }),
      { kind: "skip", reason: "no-eve-equivalent" },
    );
  });
});
