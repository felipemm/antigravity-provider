// The child environment is a security-shaped decision: `agy` prefers credentials
// from the environment over the sign-in it was configured with, so an inherited
// export can silently shadow it. These tests pin both the pure policy and what the
// spawned process actually receives.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_ENV_BLOCKLIST, childEnvironment } from "../dist/agy-acp/environment.js";
import { createAgyAcpModel } from "../dist/agy-acp/model.js";

const host = {
  PATH: "/usr/bin",
  GEMINI_API_KEY: "shadowing-key",
  google_cloud_project: "some-project",
  AGY_CLI_DISABLE_AUTO_UPDATE: "1",
  FAKE_AGY_SENTINEL: "inherited",
  HOME: "/home/someone",
};

describe("childEnvironment", () => {
  it("drops the credential names that would outrank agy's own sign-in", () => {
    const env = childEnvironment(host);

    assert.equal(env.GEMINI_API_KEY, undefined);
    assert.equal(env.google_cloud_project, undefined, "matched case-insensitively");
    assert.equal(env.PATH, "/usr/bin");
    assert.equal(env.HOME, "/home/someone");
    assert.equal(env.FAKE_AGY_SENTINEL, "inherited");
  });

  it("stops agy updating itself mid-run, unless asked not to", () => {
    assert.equal(childEnvironment(host).AGY_CLI_DISABLE_AUTO_UPDATE, "true");
    assert.equal(
      childEnvironment(host, { disableAutoUpdate: false }).AGY_CLI_DISABLE_AUTO_UPDATE,
      undefined,
    );
  });

  it("can isolate a profile", () => {
    assert.equal(
      childEnvironment(host, { geminiHome: "/profiles/work" }).GEMINI_HOME,
      "/profiles/work",
    );
  });

  it("lets the caller put a variable back, or remove one", () => {
    const env = childEnvironment(host, {
      env: { GEMINI_API_KEY: "from-options", FAKE_AGY_SENTINEL: undefined, PATH: "/custom" },
    });

    assert.equal(env.GEMINI_API_KEY, "from-options");
    assert.equal(env.FAKE_AGY_SENTINEL, undefined);
    assert.equal(env.PATH, "/custom");
  });

  it("inherits everything when the blocklist is empty", () => {
    const env = childEnvironment(host, { envBlocklist: [] });

    assert.equal(env.GEMINI_API_KEY, "shadowing-key");
    assert.equal(env.google_cloud_project, "some-project");
  });

  it("blocks a documented set of names", () => {
    for (const name of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "AGY_ACP_ENABLE_OAUTH", "GEMINI_HOME"]) {
      assert.equal(DEFAULT_ENV_BLOCKLIST.includes(name), true, `${name} should be blocked`);
    }
  });
});

async function withModel(options, run) {
  const dir = await mkdtemp(join(tmpdir(), "agy-env-"));
  const log = join(dir, "requests.jsonl");
  process.env.FAKE_AGY_LOG = log;

  const model = createAgyAcpModel({
    modelId: "gemini-4-neon",
    command: process.execPath,
    args: ["test/fake-agy.mjs"],
    ...options,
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

const user = (text) => ({ role: "user", content: [{ type: "text", text }] });

describe("what the spawned agy receives", () => {
  it("gets a scrubbed environment by default", async () => {
    process.env.GEMINI_API_KEY = "shadowing-key";
    process.env.GOOGLE_CLOUD_PROJECT = "some-project";
    process.env.FAKE_AGY_SENTINEL = "inherited";

    await withModel({}, async ({ stream, requests }) => {
      await stream([user("hello")]);
      const env = (await requests()).find((entry) => entry.method === "env")?.params;

      assert.equal(env.GEMINI_API_KEY, false, "an exported key must not reach agy");
      assert.equal(env.GOOGLE_CLOUD_PROJECT, false);
      assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
      assert.equal(env.FAKE_AGY_SENTINEL, "inherited", "unrelated variables still flow through");
      delete process.env.FAKE_AGY_SENTINEL;
    });
  });

  it("receives a credential the caller asked for explicitly", async () => {
    await withModel({ env: { GEMINI_API_KEY: "chosen-by-options" } }, async ({ stream, requests }) => {
      await stream([user("hello")]);
      const env = (await requests()).find((entry) => entry.method === "env")?.params;

      assert.equal(env.GEMINI_API_KEY, true);
    });
  });
});

describe("authentication", () => {
  it("authenticates with the configured method before the first session", async () => {
    await withModel({ authMethodId: "gemini-api-key" }, async ({ stream, requests }) => {
      await stream([user("hello")]);
      const calls = (await requests()).filter((entry) => entry.method === "authenticate");

      assert.deepEqual(calls.map((entry) => entry.params), [{ methodId: "gemini-api-key" }]);
    });
  });

  it("refuses a method the agent did not advertise", async () => {
    await withModel({ authMethodId: "not-a-method" }, async ({ stream }) => {
      await assert.rejects(() => stream([user("hello")]), /did not advertise auth method "not-a-method"/);
    });
  });

  it("refuses a method that cannot complete in a server process", async () => {
    await withModel({ authMethodId: "device-code" }, async ({ stream }) => {
      await assert.rejects(
        () => stream([user("hello")]),
        /needs terminal authentication, which cannot complete in a server process/,
      );
    });
  });

  it("stays silent when no method is configured", async () => {
    await withModel({}, async ({ stream, requests }) => {
      await stream([user("hello")]);

      assert.deepEqual(
        (await requests()).filter((entry) => entry.method === "authenticate"),
        [],
      );
    });
  });
});
