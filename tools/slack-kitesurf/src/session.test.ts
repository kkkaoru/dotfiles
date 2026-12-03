import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CredentialStore } from "./credentials.ts";
import { FakeCdp, FakeSlack } from "./harness.ts";
import { SlackApiError } from "./slack.ts";
import { type OpenSessionDeps, openSession } from "./session.ts";

const IDENTITY = { email: "me@acme.test", url: "https://acme.slack.com", workspace: "acme" };

const STORED = {
  cookieD: "xoxd-stored",
  identity: IDENTITY,
  storageState: { cookies: [{ domain: ".slack.com", name: "d", value: "xoxd-stored" }], origins: [] },
  token: "xoxc-stored-token-1234",
};

let store: CredentialStore;
let logs: string[];

beforeEach(() => {
  store = new CredentialStore(mkdtempSync(path.join(tmpdir(), "slack-kitesurf-session-")));
  logs = [];
});

function deps(overrides: Partial<OpenSessionDeps> = {}): OpenSessionDeps {
  return {
    connect: async () => {
      throw new Error("no browser should be needed");
    },
    ensureEngine: async () => undefined,
    inspectorUrl: "http://127.0.0.1:8787/",
    log: (line: string) => logs.push(line),
    now: () => 0,
    openFile: () => undefined,
    prompt: async () => "123456",
    screenshotDir: "/tmp/shots",
    sleep: async () => undefined,
    store,
    writeFile: () => undefined,
    ...overrides,
  };
}

describe("openSession", () => {
  test("restores a stored session without starting a browser", async () => {
    store.save(STORED);
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true, team: "Acme", team_id: "T1", user: "me", user_id: "U1" } },
    });
    const ensureEngine = vi.fn(async () => undefined);
    const session = await openSession({ identity: IDENTITY }, deps({ ensureEngine, fetchImpl: slack.fetch }));
    expect(session.token).toBe("xoxc-stored-token-1234");
    expect(session.team).toEqual({ id: "T1", name: "Acme" });
    expect(ensureEngine).not.toHaveBeenCalled();
    expect(logs[0]).toContain("restored the stored session");
  });

  test("reloads the stored cookies and signs in again when the token expired", async () => {
    store.save(STORED);
    const slack = new FakeSlack({ "auth.test": { body: { error: "invalid_auth", ok: false } } });
    const cdp = new FakeCdp({
      evaluate: (expression) => {
        if (expression.includes("document.readyState")) {
          return "complete";
        }
        if (expression.includes("const local = {}")) {
          return {
            bodyText: "Sign in to Acme",
            boot: "xoxc-renewed-token-1234",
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
        "Storage.getCookies": { cookies: [{ domain: ".slack.com", name: "d", path: "/", value: "xoxd-renewed" }] },
        "Target.attachToTarget": { sessionId: "s1" },
        "Target.createTarget": { targetId: "t1" },
      },
    });
    const close = vi.fn();
    const session = await openSession(
      { identity: IDENTITY },
      deps({
        connect: async () => ({ cdp, close }),
        fetchImpl: slack.fetch,
      }),
    );
    expect(cdp.calls[0]?.method).toBe("Kitesurf.setStorageState");
    expect(cdp.calls[0]?.params["storageState"]).toEqual(STORED.storageState);
    expect(session.token).toBe("xoxc-renewed-token-1234");
    expect(store.load(IDENTITY)?.token).toBe("xoxc-renewed-token-1234");
    expect(close).toHaveBeenCalled();
    expect(logs.join("\n")).toContain("the stored token expired");
  });

  test("signs in from scratch when nothing is stored", async () => {
    const cdp = new FakeCdp({
      evaluate: (expression) => {
        if (expression.includes("document.readyState")) {
          return "complete";
        }
        if (expression.includes("const local = {}")) {
          return {
            bodyText: "",
            boot: "xoxc-first-run-1234",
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
        "Storage.getCookies": { cookies: [{ domain: ".slack.com", name: "d", path: "/", value: "xoxd-first" }] },
        "Target.attachToTarget": { sessionId: "s1" },
        "Target.createTarget": { targetId: "t1" },
      },
    });
    const close = vi.fn();
    const ensureEngine = vi.fn(async () => undefined);
    const session = await openSession(
      { identity: IDENTITY },
      deps({ connect: async () => ({ cdp, close }), ensureEngine }),
    );
    expect(ensureEngine).toHaveBeenCalled();
    expect(cdp.calls.some((call) => call.method === "Kitesurf.setStorageState")).toBe(false);
    expect(session.token).toBe("xoxc-first-run-1234");
    expect(logs.join("\n")).toContain("stored the session in");
  });

  test("passes on an API failure that is not an expired token", async () => {
    store.save(STORED);
    const slack = new FakeSlack({ "auth.test": { status: 500 } });
    await expect(openSession({ identity: IDENTITY }, deps({ fetchImpl: slack.fetch }))).rejects.toThrow(SlackApiError);
  });

  test("closes the connection even when the sign-in fails", async () => {
    const close = vi.fn();
    const cdp = new FakeCdp({ responses: { "Target.createTarget": {} } });
    await expect(
      openSession({ identity: IDENTITY }, deps({ connect: async () => ({ cdp, close }) })),
    ).rejects.toThrow(/did not create a page/);
    expect(close).toHaveBeenCalled();
  });

  test("forwards the code and the wait to the sign-in", async () => {
    const cdp = new FakeCdp({
      evaluate: (expression) => {
        if (expression.includes("document.readyState")) {
          return "complete";
        }
        if (expression.includes("const local = {}")) {
          return {
            bodyText: "",
            boot: "xoxc-coded-1234",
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
        "Storage.getCookies": { cookies: [{ domain: ".slack.com", name: "d", path: "/", value: "xoxd-coded" }] },
        "Target.attachToTarget": { sessionId: "s1" },
        "Target.createTarget": { targetId: "t1" },
      },
    });
    await openSession(
      { identity: IDENTITY },
      deps({ code: "424242", connect: async () => ({ cdp, close: () => undefined }), waitMs: 1_000 }),
    );
    expect(cdp.calls.some((call) => call.method === "Page.enable")).toBe(true);
  });
});
