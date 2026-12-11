import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { flattenPrompt } from "../dist/agy-acp/prompt.js";

describe("flattenPrompt", () => {
  it("labels each role in order", () => {
    const flattened = flattenPrompt([
      { role: "system", content: "be brief" },
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "text", text: "hi" }] },
    ]);

    assert.equal(flattened, "System:\nbe brief\n\nUser:\nhello\n\nAssistant:\nhi");
  });

  it("renders tool calls and results as text", () => {
    const flattened = flattenPrompt([
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "1", toolName: "run", input: '{"a":1}' }],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "1", toolName: "run", output: { type: "text", value: "ok" } }],
      },
    ]);

    assert.match(flattened, /\[tool call run\(\{"a":1\}\)\]/);
    assert.match(flattened, /Tool result:/);
  });

  it("leaves out the tools it is told to omit, plumbing and all", () => {
    const flattened = flattenPrompt(
      [
        {
          role: "assistant",
          content: [
            { type: "text", text: "on it" },
            {
              type: "tool-call",
              toolCallId: "1",
              toolName: "agy_permission",
              input: '{"requestId":7}',
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "1",
              toolName: "agy_permission",
              output: { type: "text", value: "Approved" },
            },
          ],
        },
      ],
      { omitToolNames: ["agy_permission"] },
    );

    assert.equal(flattened, "Assistant:\non it");
  });

  it("does not replay reasoning back into the turn", () => {
    const flattened = flattenPrompt([
      { role: "assistant", content: [{ type: "reasoning", text: "secret thinking" }] },
    ]);

    assert.equal(flattened.includes("secret thinking"), false);
  });

  it("skips messages with no renderable text", () => {
    const flattened = flattenPrompt([
      { role: "user", content: [{ type: "text", text: "   " }] },
      { role: "user", content: [{ type: "text", text: "real" }] },
    ]);

    assert.equal(flattened, "User:\nreal");
  });
});
