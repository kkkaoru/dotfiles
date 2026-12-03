/**
 * Sign-in against a live kitesurf page.
 *
 * The first run types the email, then waits. Slack may answer with a password field, an emailed
 * code, or a reCAPTCHA challenge; kitesurf runs no captcha solver, so when the page stops short of a
 * session the tool puts the browser in front of the user: a screenshot, the engine's inspector URL
 * where the page can be clicked and typed into, and a prompt for the code Slack emails to the
 * sign-in address. The poll loop keeps watching for the session cookie and token either way.
 */
import type { SlackIdentity } from "./config.ts";
import type { CredentialStore, StorageState, StoredSession } from "./credentials.ts";
import {
  type FetchLike,
  type RawCookie,
  type SessionIdentity,
  findToken,
  mentionsRecaptcha,
  sessionCookie,
  toStorageState,
  verifySession,
} from "./slack.ts";

/** The slice of `CdpClient` sign-in uses, so tests can answer without a socket. */
export interface CdpLike {
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T>;
}

export interface PageProbe {
  readonly bodyText: string;
  readonly boot: string | null;
  readonly codeField: boolean;
  readonly html: string;
  readonly local: string;
  readonly passwordField: boolean;
  readonly recaptcha: boolean;
  readonly signedIn: boolean;
}

const PROBE_SCRIPT = `(() => {
  const local = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== null) local[key] = localStorage.getItem(key);
    }
  } catch {}
  const pick = (selector) => document.querySelector(selector) !== null;
  const boot = globalThis.boot_data && typeof globalThis.boot_data.api_token === "string"
    ? globalThis.boot_data.api_token
    : null;
  return {
    bodyText: document.body ? String(document.body.innerText).slice(0, 4000) : "",
    boot,
    codeField: pick('input[autocomplete="one-time-code"], input[name="code"], input[data-qa="signin_code"]'),
    html: document.documentElement ? document.documentElement.innerHTML.slice(0, 200000) : "",
    local: JSON.stringify(local).slice(0, 200000),
    passwordField: pick('input[type="password"], input[name="password"]'),
    recaptcha: pick('.g-recaptcha, iframe[src*="recaptcha"], iframe[title*="reCAPTCHA"], [data-qa*="recaptcha"]'),
    signedIn: pick('[data-qa="top_nav_workspace_name"], .p-channel_sidebar, [data-qa="channel_sidebar"], [data-qa="workspace_name"]'),
  };
})()`;

const FILL_EMAIL_SCRIPT = (email: string) => `(() => {
  const input = document.querySelector('input[type="email"], input[name="email"], #email, input[data-qa="signin_email"]');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  if (setter && setter.set) setter.set.call(input, ${JSON.stringify(email)});
  else input.value = ${JSON.stringify(email)};
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  const button = document.querySelector('button[type="submit"], button[data-qa="submit"], #signin_btn, [data-qa="signin_button"]');
  if (button) { button.click(); return true; }
  if (input.form) { input.form.requestSubmit(); return true; }
  return false;
})()`;

const FILL_CODE_SCRIPT = (code: string) => `(() => {
  const input = document.querySelector('input[autocomplete="one-time-code"], input[name="code"], input[data-qa="signin_code"]');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  if (setter && setter.set) setter.set.call(input, ${JSON.stringify(code)});
  else input.value = ${JSON.stringify(code)};
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  const button = document.querySelector('button[type="submit"], button[data-qa="submit"], [data-qa="signin_button"]');
  if (button) { button.click(); return true; }
  if (input.form) { input.form.requestSubmit(); return true; }
  return false;
})()`;

export interface LoginDeps {
  readonly cdp: CdpLike;
  readonly fetchImpl?: FetchLike | undefined;
  readonly inspectorUrl: string;
  readonly log: (message: string) => void;
  readonly now: () => number;
  readonly openFile: (file: string) => void;
  readonly prompt: (question: string) => Promise<string>;
  readonly screenshotDir: string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly store: CredentialStore;
  readonly writeFile: (file: string, data: Buffer) => void;
}

export interface LoginOptions {
  readonly code?: string | undefined;
  readonly identity: SlackIdentity;
  readonly pollMs?: number;
  readonly waitMs?: number;
}

export interface LoginResult {
  readonly file: string;
  readonly session: StoredSession;
}

export class LoginError extends Error {
  override readonly name = "LoginError";
}

async function evaluate<T>(cdp: CdpLike, sessionId: string, expression: string): Promise<T> {
  const result = await cdp.send<{
    exceptionDetails?: { text?: string };
    result: { value?: unknown };
  }>("Runtime.evaluate", { awaitPromise: true, expression, returnByValue: true }, sessionId);
  if (result.exceptionDetails !== undefined) {
    throw new LoginError(`page script failed: ${result.exceptionDetails.text ?? "unknown error"}`);
  }
  return result.result.value as T;
}

export async function probePage(cdp: CdpLike, sessionId: string): Promise<PageProbe> {
  return evaluate<PageProbe>(cdp, sessionId, PROBE_SCRIPT);
}

export async function cookies(cdp: CdpLike): Promise<readonly RawCookie[]> {
  const result = await cdp.send<{ cookies?: readonly RawCookie[] }>("Storage.getCookies", {});
  return result.cookies ?? [];
}

export async function screenshot(cdp: CdpLike, sessionId: string): Promise<Buffer> {
  const result = await cdp.send<{ data?: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  return Buffer.from(result.data ?? "", "base64");
}

function localStorageOf(probe: PageProbe, origin: string): StorageState["origins"] {
  try {
    const entries = Object.entries(JSON.parse(probe.local) as Record<string, string | null>);
    return [
      {
        localStorage: entries
          .filter((entry): entry is [string, string] => typeof entry[1] === "string")
          .map(([name, value]) => ({ name, value })),
        origin,
      },
    ];
  } catch {
    return [{ localStorage: [], origin }];
  }
}

function tokenOf(probe: PageProbe): string | undefined {
  return findToken(probe.boot ?? undefined, probe.local, probe.html);
}

/** The page is usable before its resources settle, so wait for the document, not the network. */
async function waitForDocument(cdp: CdpLike, sessionId: string, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const state = await evaluate<string>(cdp, sessionId, "document.readyState");
      if (state === "complete" || state === "interactive") {
        return;
      }
    } catch {
      // A navigation in flight tears the context down; the next attempt reads the new one.
    }
    await sleep(500);
  }
}

export async function login(options: LoginOptions, deps: LoginDeps): Promise<LoginResult> {
  const { identity } = options;
  const pollMs = options.pollMs ?? 2_000;
  const deadline = deps.now() + (options.waitMs ?? 10 * 60_000);
  const created = await deps.cdp.send<{ targetId?: string }>("Target.createTarget", { url: identity.url });
  if (created.targetId === undefined) {
    throw new LoginError("kitesurf did not create a page target");
  }
  const attached = await deps.cdp.send<{ sessionId?: string }>("Target.attachToTarget", {
    flatten: true,
    targetId: created.targetId,
  });
  const sessionId = attached.sessionId;
  if (sessionId === undefined) {
    throw new LoginError("kitesurf did not attach to the page target");
  }
  await deps.cdp.send("Page.enable", {}, sessionId);
  await deps.cdp.send("Runtime.enable", {}, sessionId);
  await waitForDocument(deps.cdp, sessionId, deps.sleep);

  const screenshotFile = `${deps.screenshotDir}/slack-signin-${identity.workspace}.png`;
  let surfaced = false;
  let codeSubmitted = false;
  let emailSubmitted = false;

  for (;;) {
    const probe = await probePage(deps.cdp, sessionId);
    const jar = await cookies(deps.cdp);
    const token = tokenOf(probe);
    const cookieD = sessionCookie(toStorageState(jar, []).cookies);
    if (token !== undefined && cookieD !== undefined) {
      const storageState = toStorageState(jar, localStorageOf(probe, new URL(identity.url).origin));
      let details: SessionIdentity = { team: undefined, user: undefined };
      try {
        details = await verifySession({ cookieD, token }, deps.fetchImpl);
      } catch {
        // The session is real even when the API check is not; keep the credentials.
      }
      const file = deps.store.save({ ...details, cookieD, identity, storageState, token });
      return {
        file,
        session: {
          ...details,
          cookieD,
          identity,
          savedAt: new Date().toISOString(),
          storageState,
          token,
          version: 1,
        },
      };
    }

    const needsHuman =
      probe.recaptcha || probe.passwordField || mentionsRecaptcha(probe.bodyText) || probe.codeField;
    if (needsHuman) {
      if (!surfaced) {
        surfaced = true;
        const frame = await screenshot(deps.cdp, sessionId);
        deps.writeFile(screenshotFile, frame);
        deps.log(
          [
            "Slack wants a verification step that kitesurf cannot answer by itself (reCAPTCHA, password, or an emailed code).",
            `Browser screen: ${screenshotFile}`,
            `Interactive page: ${deps.inspectorUrl} (attach to the page and click or type in it).`,
            `If Slack offered "We emailed you a code", open that option and use the code sent to ${identity.email}.`,
          ].join("\n"),
        );
        deps.openFile(screenshotFile);
      }
      if ((probe.codeField || probe.recaptcha) && !codeSubmitted) {
        const code = options.code ?? (await deps.prompt(`Code emailed to ${identity.email}: `));
        const trimmed = code.trim();
        if (trimmed !== "") {
          codeSubmitted = await evaluate<boolean>(deps.cdp, sessionId, FILL_CODE_SCRIPT(trimmed));
          if (!codeSubmitted) {
            deps.log("the code field moved; enter the code in the browser screen instead");
          }
        }
      }
    } else if (!emailSubmitted) {
      emailSubmitted = await evaluate<boolean>(deps.cdp, sessionId, FILL_EMAIL_SCRIPT(identity.email));
      if (!emailSubmitted) {
        deps.log(`no sign-in form on ${identity.url} yet; waiting for it to render`);
      }
    }

    if (deps.now() >= deadline) {
      throw new LoginError(
        `no Slack session after ${String(Math.round((options.waitMs ?? 10 * 60_000) / 1000))}s; the last browser screen is ${screenshotFile}`,
      );
    }
    await deps.sleep(pollMs);
  }
}
