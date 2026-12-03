import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { main, parseFlags } from "./index.ts";
import type { CliIo } from "./index.ts";
import { CredentialStore } from "./src/credentials.ts";
import { FakeCdp, FakeSlack } from "./src/harness.ts";

const IDENTITY = { email: "me@acme.test", url: "https://acme.slack.com", workspace: "acme" };

const ENV = {
  SLACK_DEFAULT_SIGN_IN_WITH_EMAIL: "me@acme.test",
  SLACK_DEFAULT_URL: "https://acme.slack.com",
  SLACK_DEFAULT_WORKSPACE: "acme",
};

const STORED = {
  cookieD: "xoxd-stored",
  identity: IDENTITY,
  storageState: { cookies: [{ domain: ".slack.com", name: "d", value: "xoxd-stored" }], origins: [] },
  token: "xoxc-stored-token-1234",
};

let store: CredentialStore;
let logs: string[];

beforeEach(() => {
  store = new CredentialStore(mkdtempSync(path.join(tmpdir(), "slack-kitesurf-cli-")));
  logs = [];
});

function io(overrides: Partial<CliIo> = {}): Partial<CliIo> {
  return {
    connect: async () => {
      throw new Error("no browser should be needed");
    },
    fetchImpl: new FakeSlack({ "auth.test": { body: { ok: true } } }).fetch,
    log: (line: string) => logs.push(line),
    now: () => 0,
    openFile: () => undefined,
    prompt: async () => "123456",
    sleep: async () => undefined,
    store,
    writeFile: () => undefined,
    ...overrides,
  };
}

describe("parseFlags", () => {
  test("reads a command, its positionals and the flags", () => {
    const flags = parseFlags(["post", "C1", "hello", "world", "--url=acme.slack.com", "--json", "--no-open"]);
    expect(flags).toMatchObject({ command: "post", json: true, open: false, url: "acme.slack.com" });
    expect(flags.positional).toEqual(["C1", "hello", "world"]);
  });

  test("reads a flag whose value is the next argument", () => {
    expect(parseFlags(["login", "--workspace", "beta"]).workspace).toBe("beta");
    expect(parseFlags(["login", "--wait", "30"]).waitSeconds).toBe(30);
    expect(parseFlags(["login", "--wait", "soon"]).waitSeconds).toBeUndefined();
  });

  test("defaults to help and to opening the screenshot", () => {
    expect(parseFlags([])).toMatchObject({ command: "help", open: true, json: false });
  });
});

describe("main", () => {
  test("prints the usage", async () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await expect(main(["help"], ENV, io())).resolves.toBe(0);
    expect(String(write.mock.calls[0]?.[0])).toContain("slack-kitesurf");
    write.mockRestore();
  });

  test("reports a missing identity", async () => {
    await expect(main(["info"], {}, io())).resolves.toBe(2);
    expect(logs[0]).toContain("missing Slack identity");
  });

  test("logs out the identity", async () => {
    store.save(STORED);
    await expect(main(["logout"], ENV, io())).resolves.toBe(0);
    expect(logs[0]).toContain("removed the stored session");
    await expect(main(["logout"], ENV, io())).resolves.toBe(0);
    expect(logs[1]).toBe("no stored session");
  });

  test("reports a missing session", async () => {
    await expect(main(["status"], ENV, io())).resolves.toBe(1);
    expect(logs[0]).toContain("no stored session for acme");
  });

  test("reports a working stored session", async () => {
    store.save(STORED);
    const slack = new FakeSlack({ "auth.test": { body: { ok: true } } });
    await expect(main(["status"], ENV, io({ fetchImpl: slack.fetch }))).resolves.toBe(0);
    expect(logs[0]).toContain("works; token xoxc-…1234");
  });

  test("reports a stale stored session", async () => {
    store.save(STORED);
    const slack = new FakeSlack({ "auth.test": { body: { error: "invalid_auth", ok: false } } });
    await expect(main(["status"], ENV, io({ fetchImpl: slack.fetch }))).resolves.toBe(1);
    expect(logs[0]).toContain("is stale");
  });

  test("signs in and stores the session", async () => {
    const cdp = new FakeCdp({
      evaluate: (expression) => {
        if (expression.includes("document.readyState")) {
          return "complete";
        }
        if (expression.includes("const local = {}")) {
          return {
            bodyText: "",
            boot: "xoxc-cli-token-1234",
            codeField: false,
            html: "",
            local: "{}",
            passwordField: false,
            recaptcha: false,
            signedIn: true,
          };
        }
        return false;
      },
      responses: {
        "Storage.getCookies": { cookies: [{ domain: ".slack.com", name: "d", path: "/", value: "xoxd-cli" }] },
        "Target.attachToTarget": { sessionId: "s1" },
        "Target.createTarget": { targetId: "t1" },
      },
    });
    await expect(
      main(["login"], ENV, io({ connect: async () => ({ cdp, close: () => undefined }) })),
    ).resolves.toBe(0);
    expect(store.load(IDENTITY)?.token).toBe("xoxc-cli-token-1234");
    expect(logs.join("\n")).toContain("signed in to acme as me@acme.test");
  });

  test("prints the workspace info", async () => {
    store.save(STORED);
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true } },
      "team.info": { body: { ok: true, team: { domain: "acme", name: "Acme Inc" }, user: { name: "me", real_name: "Me Myself" } } },
    });
    await expect(main(["info"], ENV, io({ fetchImpl: slack.fetch }))).resolves.toBe(0);
    expect(logs.join("\n")).toContain("Acme Inc (acme) as Me Myself <me@acme.test>");
  });

  test("prints info as JSON", async () => {
    store.save(STORED);
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true } },
      "team.info": { body: { ok: true, team: { name: "Acme" }, user: { name: "me" } } },
    });
    await main(["info", "--json"], ENV, io({ fetchImpl: slack.fetch }));
    expect(JSON.parse(logs.at(-1) ?? "{}")).toMatchObject({ team: "Acme", user: "me" });
  });

  test("lists channels and users", async () => {
    store.save(STORED);
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true } },
      "conversations.list": { body: { channels: [{ id: "C1", is_private: true, name: "secret" }], ok: true } },
      "users.list": { body: { members: [{ deleted: true, id: "U1", name: "gone" }], ok: true } },
    });
    await main(["channels"], ENV, io({ fetchImpl: slack.fetch }));
    await main(["users"], ENV, io({ fetchImpl: slack.fetch }));
    expect(logs.filter((line) => line.includes("C1"))).toEqual(["C1  private secret"]);
    expect(logs.filter((line) => line.includes("U1"))).toEqual(["U1  gone (deleted)"]);
  });

  test("lists channels and users as JSON", async () => {
    store.save(STORED);
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true } },
      "conversations.list": { body: { channels: [{ id: "C1", name: "general" }], ok: true } },
      "users.list": { body: { members: [{ id: "U1", name: "me" }], ok: true } },
    });
    await main(["channels", "--json"], ENV, io({ fetchImpl: slack.fetch }));
    await main(["users", "--json"], ENV, io({ fetchImpl: slack.fetch }));
    expect(JSON.parse(logs.filter((line) => line.startsWith("["))[0] ?? "[]")).toEqual([{ id: "C1", name: "general" }]);
    expect(JSON.parse(logs.filter((line) => line.startsWith("["))[1] ?? "[]")).toEqual([{ id: "U1", name: "me" }]);
  });

  test("reads a channel history", async () => {
    store.save(STORED);
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true } },
      "conversations.history": { body: { messages: [{ text: "hi", ts: "1.1", user: "U1" }], ok: true } },
    });
    await expect(main(["history", "C1"], ENV, io({ fetchImpl: slack.fetch }))).resolves.toBe(0);
    expect(logs.at(-1)).toBe("1.1  U1: hi");
  });

  test("needs a channel for history and text for post", async () => {
    store.save(STORED);
    const slack = new FakeSlack({ "auth.test": { body: { ok: true } } });
    await expect(main(["history"], ENV, io({ fetchImpl: slack.fetch }))).resolves.toBe(2);
    await expect(main(["post", "C1"], ENV, io({ fetchImpl: slack.fetch }))).resolves.toBe(2);
    expect(logs.filter((line) => line.startsWith("history needs") || line.startsWith("post needs"))).toEqual([
      "history needs a channel id",
      "post needs a channel id and text",
    ]);
  });

  test("posts a message", async () => {
    store.save(STORED);
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true } },
      "chat.postMessage": { body: { channel: "C1", ok: true, ts: "2.2" } },
    });
    await expect(main(["post", "C1", "hello", "there"], ENV, io({ fetchImpl: slack.fetch }))).resolves.toBe(0);
    expect(logs.at(-1)).toBe("sent to C1 at 2.2");
    expect(slack.requests.some((request) => request.body === "channel=C1&text=hello+there")).toBe(true);
  });

  test("rejects an unknown command", async () => {
    store.save(STORED);
    const slack = new FakeSlack({ "auth.test": { body: { ok: true } } });
    await expect(main(["nope"], ENV, io({ fetchImpl: slack.fetch }))).resolves.toBe(2);
    expect(logs.at(-1)).toContain("unknown command: nope");
  });

  test("uses the runtime overrides for the identity", async () => {
    store.save(STORED);
    const slack = new FakeSlack({ "auth.test": { body: { ok: true } } });
    await main(["status"], { ...ENV, SLACK_URL: "beta.slack.com", SLACK_WORKSPACE: "beta", SLACK_SIGN_IN_WITH_EMAIL: "b@beta.test" }, io({ fetchImpl: slack.fetch }));
    expect(logs[0]).toContain("no stored session for beta");
  });
});
