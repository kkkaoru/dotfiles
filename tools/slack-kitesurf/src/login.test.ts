import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CredentialStore } from "./credentials.ts";
import { FakeCdp, FakeSlack } from "./harness.ts";
import { LoginError, type PageProbe, cookies, login, probePage, screenshot } from "./login.ts";

const IDENTITY = { email: "me@acme.test", url: "https://acme.slack.com", workspace: "acme" };

const BASE_PROBE: PageProbe = {
  bodyText: "Sign in to Acme",
  boot: null,
  codeField: false,
  html: "<html></html>",
  local: "{}",
  passwordField: false,
  recaptcha: false,
  signedIn: false,
};

const COOKIES = { cookies: [{ domain: ".slack.com", name: "d", path: "/", value: "xoxd-cookie" }] };

interface Script {
  readonly codeSubmit?: boolean;
  readonly emailSubmit?: boolean;
  readonly probes: readonly PageProbe[];
  readonly screenshot?: string;
}

/** Answers the probe script, the email script and the code script in the order they are asked. */
function cdpFor(script: Script): FakeCdp {
  let probeIndex = 0;
  return new FakeCdp({
    evaluate: (expression) => {
      if (expression.includes("document.readyState")) {
        return "complete";
      }
      if (expression.includes("const local = {}")) {
        const probe = script.probes[Math.min(probeIndex, script.probes.length - 1)] ?? BASE_PROBE;
        probeIndex += 1;
        return probe;
      }
      if (expression.includes('input[data-qa="signin_code"]')) {
        return script.codeSubmit ?? false;
      }
      return script.emailSubmit ?? false;
    },
    responses: {
      "Page.captureScreenshot": { data: script.screenshot ?? Buffer.from("png").toString("base64") },
      "Storage.getCookies": COOKIES,
      "Target.attachToTarget": { sessionId: "s1" },
      "Target.createTarget": { targetId: "t1" },
    },
  });
}

let store: CredentialStore;
let logs: string[];
let screenshots: { data: Buffer; file: string }[];
let opened: string[];
let written: { data: Buffer; file: string }[];

beforeEach(() => {
  store = new CredentialStore(mkdtempSync(path.join(tmpdir(), "slack-kitesurf-login-")));
  logs = [];
  screenshots = [];
  opened = [];
  written = [];
});

const deps = (cdp: FakeCdp, overrides: Partial<Parameters<typeof login>[1]> = {}) => ({
  cdp,
  fetchImpl: new FakeSlack({ "auth.test": { body: { ok: true } } }).fetch,
  inspectorUrl: "http://127.0.0.1:8787/",
  log: (line: string) => logs.push(line),
  now: () => 0,
  openFile: (file: string) => opened.push(file),
  prompt: async () => "123456",
  screenshotDir: "/tmp/shots",
  sleep: async () => undefined,
  store,
  writeFile: (file: string, data: Buffer) => {
    written.push({ data, file });
  },
  ...overrides,
});

describe("login", () => {
  test("stores the session when the page already holds a token and the d cookie", async () => {
    const cdp = cdpFor({ probes: [{ ...BASE_PROBE, boot: "xoxc-1111-2222-abcdef", signedIn: true }] });
    const result = await login({ identity: IDENTITY }, deps(cdp));
    expect(result.session.token).toBe("xoxc-1111-2222-abcdef");
    expect(result.session.cookieD).toBe("xoxd-cookie");
    expect(store.load(IDENTITY)?.token).toBe("xoxc-1111-2222-abcdef");
    expect(cdp.methods()).toContain("Target.createTarget");
    expect(cdp.methods()).not.toContain("Page.captureScreenshot");
  });

  test("takes the token out of localStorage when the boot payload has none", async () => {
    const cdp = cdpFor({
      probes: [{ ...BASE_PROBE, local: JSON.stringify({ token: "xoxc-from-local-1234" }) }],
    });
    const result = await login({ identity: IDENTITY }, deps(cdp));
    expect(result.session.token).toBe("xoxc-from-local-1234");
    expect(result.session.storageState.origins[0]?.localStorage).toEqual([{ name: "token", value: "xoxc-from-local-1234" }]);
  });

  test("types the email into the sign-in form", async () => {
    const cdp = cdpFor({
      emailSubmit: true,
      probes: [BASE_PROBE, { ...BASE_PROBE, boot: "xoxc-after-email-1234" }],
    });
    const result = await login({ identity: IDENTITY }, deps(cdp));
    expect(result.session.token).toBe("xoxc-after-email-1234");
    expect(cdp.calls.some((call) => String(call.params["expression"] ?? "").includes("me@acme.test"))).toBe(true);
  });

  test("surfaces the browser screen and takes the emailed code when reCAPTCHA blocks sign-in", async () => {
    const cdp = cdpFor({
      codeSubmit: true,
      probes: [{ ...BASE_PROBE, recaptcha: true }, { ...BASE_PROBE, boot: "xoxc-after-code-1234" }],
    });
    const result = await login({ identity: IDENTITY }, deps(cdp));
    expect(result.session.token).toBe("xoxc-after-code-1234");
    expect(written[0]?.file).toBe("/tmp/shots/slack-signin-acme.png");
    expect(opened).toEqual(["/tmp/shots/slack-signin-acme.png"]);
    expect(logs.join("\n")).toContain("We emailed you a code");
    expect(logs.join("\n")).toContain("me@acme.test");
    expect(logs.join("\n")).toContain("http://127.0.0.1:8787/");
    expect(cdp.calls.some((call) => String(call.params["expression"] ?? "").includes('"123456"'))).toBe(true);
  });

  test("uses the code given on the command line without prompting", async () => {
    const prompt = vi.fn(async () => "999999");
    const cdp = cdpFor({
      codeSubmit: true,
      probes: [{ ...BASE_PROBE, codeField: true }, { ...BASE_PROBE, boot: "xoxc-with-flag-1234" }],
    });
    await login({ code: "654321", identity: IDENTITY }, deps(cdp, { prompt }));
    expect(prompt).not.toHaveBeenCalled();
    expect(cdp.calls.some((call) => String(call.params["expression"] ?? "").includes('"654321"'))).toBe(true);
  });

  test("says so when the code field is gone by the time the code arrives", async () => {
    const cdp = cdpFor({
      codeSubmit: false,
      probes: [{ ...BASE_PROBE, codeField: true }, { ...BASE_PROBE, boot: "xoxc-late-code-1234" }],
    });
    await login({ identity: IDENTITY }, deps(cdp));
    expect(logs.join("\n")).toContain("enter the code in the browser screen");
  });

  test("waits while the sign-in form has not rendered yet", async () => {
    const cdp = cdpFor({
      emailSubmit: false,
      probes: [BASE_PROBE, { ...BASE_PROBE, boot: "xoxc-later-1234" }],
    });
    await login({ identity: IDENTITY }, deps(cdp));
    expect(logs.join("\n")).toContain("waiting for it to render");
  });

  test("gives up after the wait and names the last screenshot", async () => {
    const cdp = cdpFor({ probes: [{ ...BASE_PROBE, recaptcha: true }] });
    let clock = 0;
    await expect(
      login({ identity: IDENTITY, waitMs: 5_000 }, deps(cdp, { now: () => (clock += 10_000) })),
    ).rejects.toThrow(LoginError);
    await expect(
      login({ identity: IDENTITY, waitMs: 5_000 }, deps(cdpFor({ probes: [BASE_PROBE] }), { now: () => (clock += 10_000) })),
    ).rejects.toThrow(/slack-signin-acme\.png/);
  });

  test("fails when kitesurf creates no page", async () => {
    const cdp = new FakeCdp({ responses: { "Target.createTarget": {} } });
    await expect(login({ identity: IDENTITY }, deps(cdp))).rejects.toThrow(/did not create a page/);
  });

  test("fails when kitesurf does not attach to the page", async () => {
    const cdp = new FakeCdp({
      responses: { "Target.attachToTarget": {}, "Target.createTarget": { targetId: "t1" } },
    });
    await expect(login({ identity: IDENTITY }, deps(cdp))).rejects.toThrow(/did not attach/);
  });

  test("reports a page script that throws", async () => {
    const cdp = new FakeCdp({
      evaluate: () => {
        throw new Error("boom");
      },
      responses: { "Target.attachToTarget": { sessionId: "s1" }, "Target.createTarget": { targetId: "t1" } },
    });
    await expect(login({ identity: IDENTITY }, deps(cdp))).rejects.toThrow();
  });

  test("records the team and user when the API check answers", async () => {
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true, team: "Acme", team_id: "T1", user: "me", user_id: "U1" } },
    });
    const cdp = cdpFor({ probes: [{ ...BASE_PROBE, boot: "xoxc-verified-1234" }] });
    const result = await login({ identity: IDENTITY }, deps(cdp, { fetchImpl: slack.fetch }));
    expect(result.session.team).toEqual({ id: "T1", name: "Acme" });
    expect(result.session.user).toEqual({ id: "U1", name: "me" });
  });

  test("keeps the credentials when the API check itself fails", async () => {
    const slack = new FakeSlack({ "auth.test": { body: { error: "ratelimited", ok: false } } });
    const cdp = cdpFor({ probes: [{ ...BASE_PROBE, boot: "xoxc-unverified-1234" }] });
    const result = await login({ identity: IDENTITY }, deps(cdp, { fetchImpl: slack.fetch }));
    expect(result.session.token).toBe("xoxc-unverified-1234");
    expect(result.session.team).toBeUndefined();
  });
});

describe("probePage", () => {
  test("returns the page probe", async () => {
    const cdp = cdpFor({ probes: [BASE_PROBE] });
    await expect(probePage(cdp, "s1")).resolves.toEqual(BASE_PROBE);
  });

  test("raises the page's own exception", async () => {
    const cdp = new FakeCdp();
    cdp.send = (async () => ({ exceptionDetails: { text: "ReferenceError" }, result: {} })) as typeof cdp.send;
    await expect(probePage(cdp, "s1")).rejects.toThrow(/ReferenceError/);
    cdp.send = (async () => ({ exceptionDetails: {}, result: {} })) as typeof cdp.send;
    await expect(probePage(cdp, "s1")).rejects.toThrow(/unknown error/);
  });
});

describe("cookies and screenshots", () => {
  test("reads the jar and decodes a frame", async () => {
    const cdp = cdpFor({ probes: [BASE_PROBE], screenshot: Buffer.from("frame").toString("base64") });
    await expect(cookies(cdp)).resolves.toHaveLength(1);
    await expect(screenshot(cdp, "s1")).resolves.toEqual(Buffer.from("frame"));
    screenshots.push({ data: Buffer.from("frame"), file: "x" });
  });

  test("tolerates an engine that answers without cookies or data", async () => {
    const cdp = new FakeCdp();
    await expect(cookies(cdp)).resolves.toEqual([]);
    await expect(screenshot(cdp, "s1")).resolves.toEqual(Buffer.alloc(0));
  });
});
