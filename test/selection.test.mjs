import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CLIENT_CONTEXT_PREFIX,
  createModelClientContext,
  readClientContext,
  readModelSelection,
  stripClientContext,
} from "../dist/models/selection.js";

const userMessage = (text) => ({ role: "user", content: [{ type: "text", text }] });
const contextMessage = (value) =>
  userMessage(`${CLIENT_CONTEXT_PREFIX}\n${JSON.stringify(value)}`);
const selection = { provider: "agy", model: "gemini-4-neon-high" };

describe("readModelSelection", () => {
  it("reads a selection carried in client context", () => {
    const prompt = [userMessage("hello"), contextMessage({ model: selection })];

    assert.deepEqual(readModelSelection(prompt), selection);
  });

  it("ignores a client context message without a model", () => {
    assert.equal(readModelSelection([contextMessage({ page: "/billing" })]), undefined);
  });

  it("ignores malformed client context", () => {
    assert.equal(readModelSelection([userMessage(`${CLIENT_CONTEXT_PREFIX}\nnot json`)]), undefined);
    assert.equal(readModelSelection([userMessage(`${CLIENT_CONTEXT_PREFIX}\n{}`)]), undefined);
  });

  it("ignores ordinary messages", () => {
    assert.equal(readModelSelection([userMessage("just text")]), undefined);
    assert.equal(readModelSelection([]), undefined);
  });

  it("takes the last selection when several are present", () => {
    const prompt = [
      contextMessage({ model: selection }),
      contextMessage({ model: { provider: "other", model: "some-model" } }),
    ];

    assert.deepEqual(readModelSelection(prompt), { provider: "other", model: "some-model" });
  });
});

describe("stripClientContext", () => {
  it("removes context parts so they never reach a model", () => {
    const stripped = stripClientContext([
      contextMessage({ model: selection }),
      userMessage("keep me"),
    ]);

    assert.equal(stripped.length, 1);
    assert.equal(stripped[0].content[0].text, "keep me");
  });

  it("drops a message that held nothing else", () => {
    assert.deepEqual(stripClientContext([contextMessage({ model: selection })]), []);
  });

  it("keeps other text in the same message", () => {
    const mixed = {
      role: "user",
      content: [
        { type: "text", text: `${CLIENT_CONTEXT_PREFIX}\n${JSON.stringify({ model: selection })}` },
        { type: "text", text: "real question" },
      ],
    };

    const stripped = stripClientContext([mixed]);

    assert.equal(stripped.length, 1);
    assert.deepEqual(stripped[0].content, [{ type: "text", text: "real question" }]);
  });

  it("leaves other roles untouched", () => {
    const prompt = [
      { role: "system", content: "be nice" },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
    ];

    assert.deepEqual(stripClientContext(prompt), prompt);
  });
});

describe("readClientContext", () => {
  it("reads the model and the auto-approve flag together", () => {
    const prompt = [contextMessage({ model: selection, autoApprove: true })];

    assert.deepEqual(readClientContext(prompt), { model: selection, autoApprove: true });
  });

  it("lets a later explicit false override an earlier true", () => {
    // Off has to survive: earlier turns' context messages stay in the conversation.
    const prompt = [contextMessage({ autoApprove: true }), contextMessage({ autoApprove: false })];

    assert.deepEqual(readClientContext(prompt), { autoApprove: false });
  });

  it("takes the newest value of each field independently", () => {
    const prompt = [
      contextMessage({ model: selection, autoApprove: true }),
      contextMessage({ model: { provider: "genplat", model: "some-model" } }),
    ];

    assert.deepEqual(readClientContext(prompt), {
      model: { provider: "genplat", model: "some-model" },
      autoApprove: true,
    });
  });

  it("is empty when there is no client context", () => {
    assert.deepEqual(readClientContext([userMessage("hi")]), {});
  });
});

describe("createModelClientContext with auto-approve", () => {
  it("carries an explicit false, so turning it off wins over earlier turns", () => {
    assert.deepEqual(createModelClientContext(selection, { autoApprove: false }), {
      model: selection,
      autoApprove: false,
    });
  });

  it("carries the flag on its own when nothing is selected", () => {
    assert.deepEqual(createModelClientContext(null, { autoApprove: true }), { autoApprove: true });
  });
});

describe("createModelClientContext", () => {
  it("wraps a selection for the turn", () => {
    assert.deepEqual(createModelClientContext(selection), { model: selection });
  });

  it("returns undefined when nothing is selected", () => {
    assert.equal(createModelClientContext(null), undefined);
  });
});
