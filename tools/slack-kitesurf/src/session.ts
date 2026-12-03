/**
 * One session, restored or created.
 *
 * A stored token is checked with `auth.test` before any browser is started: the common second run
 * makes no CDP connection at all. When the token is stale but the stored cookies are still good, the
 * storageState is loaded into a fresh kitesurf context first, so the page comes up already signed in
 * and only the token has to be re-read.
 */
import type { CdpLike } from "./login.ts";
import type { SlackIdentity } from "./config.ts";
import type { CredentialStore, StoredSession } from "./credentials.ts";
import { login } from "./login.ts";
import { SlackApiError, type FetchLike, verifySession } from "./slack.ts";

export interface SessionRuntime {
  readonly close: () => void;
  readonly cdp: CdpLike;
}

export interface OpenSessionDeps {
  readonly code?: string | undefined;
  readonly connect: () => Promise<SessionRuntime>;
  readonly ensureEngine: () => Promise<unknown>;
  readonly fetchImpl?: FetchLike | undefined;
  readonly inspectorUrl: string;
  readonly log: (message: string) => void;
  readonly now: () => number;
  readonly openFile: (file: string) => void;
  readonly prompt: (question: string) => Promise<string>;
  readonly screenshotDir: string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly store: CredentialStore;
  readonly waitMs?: number | undefined;
  readonly writeFile: (file: string, data: Buffer) => void;
}

export interface OpenSessionOptions {
  readonly identity: SlackIdentity;
}

export async function openSession(
  options: OpenSessionOptions,
  deps: OpenSessionDeps,
): Promise<StoredSession> {
  const { identity } = options;
  const stored = deps.store.load(identity);
  if (stored !== undefined) {
    try {
      const details = await verifySession(stored, deps.fetchImpl);
      deps.log(`restored the stored session for ${identity.workspace} (${identity.email})`);
      return { ...stored, ...details };
    } catch (error) {
      if (!(error instanceof SlackApiError) || error.code !== "invalid_auth") {
        throw error;
      }
      deps.log("the stored token expired; reusing its cookies to sign in again");
    }
  }

  await deps.ensureEngine();
  const runtime = await deps.connect();
  try {
    if (stored !== undefined) {
      await runtime.cdp.send("Kitesurf.setStorageState", { storageState: stored.storageState });
    }
    const result = await login(
      {
        ...(deps.code === undefined ? {} : { code: deps.code }),
        identity,
        ...(deps.waitMs === undefined ? {} : { waitMs: deps.waitMs }),
      },
      {
        cdp: runtime.cdp,
        ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
        inspectorUrl: deps.inspectorUrl,
        log: deps.log,
        now: deps.now,
        openFile: deps.openFile,
        prompt: deps.prompt,
        screenshotDir: deps.screenshotDir,
        sleep: deps.sleep,
        store: deps.store,
        writeFile: deps.writeFile,
      },
    );
    deps.log(`stored the session in ${result.file}`);
    return result.session;
  } finally {
    runtime.close();
  }
}
