/**
 * Persisted Slack sessions, one file per (url, workspace, email) triple under
 * `$XDG_CONFIG_HOME/slack-kitesurf/credentials`. A stored session holds the web-client token, the
 * `d` cookie that token is bound to, and the Playwright storageState that rehydrates a browser
 * context, so a later run restores the sign-in instead of logging in again.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { type Env, type SlackIdentity, credentialKey } from "./config.ts";

export interface StorageStateCookie {
  readonly domain: string;
  readonly expires?: number;
  readonly httpOnly?: boolean;
  readonly name: string;
  readonly path?: string;
  readonly sameSite?: "Lax" | "None" | "Strict";
  readonly secure?: boolean;
  readonly value: string;
}

export interface StorageState {
  readonly cookies: readonly StorageStateCookie[];
  readonly origins: readonly {
    readonly localStorage: readonly { readonly name: string; readonly value: string }[];
    readonly origin: string;
  }[];
}

export interface StoredSession {
  readonly cookieD: string;
  readonly identity: SlackIdentity;
  readonly savedAt: string;
  readonly storageState: StorageState;
  readonly team?: { readonly id: string; readonly name: string } | undefined;
  readonly token: string;
  readonly user?: { readonly id: string; readonly name: string } | undefined;
  readonly version: 1;
}

export class CredentialError extends Error {
  override readonly name = "CredentialError";
}

export function configRoot(env: Env = process.env): string {
  const xdg = env["XDG_CONFIG_HOME"]?.trim();
  const base = xdg === undefined || xdg === "" ? path.join(homedir(), ".config") : xdg;
  return path.join(base, "slack-kitesurf");
}

/** `xoxc-1234…cdef`: enough to tell two sessions apart, not enough to use one. */
export function redact(secret: string): string {
  if (secret.length <= 9) {
    return "…";
  }
  return `${secret.slice(0, 5)}…${secret.slice(-4)}`;
}

export class CredentialStore {
  readonly #dir: string;

  constructor(dir: string = configRoot()) {
    this.#dir = dir;
  }

  get directory(): string {
    return this.#dir;
  }

  fileFor(identity: SlackIdentity): string {
    return path.join(this.#dir, "credentials", `${credentialKey(identity)}.json`);
  }

  load(identity: SlackIdentity): StoredSession | undefined {
    const file = this.fileFor(identity);
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CredentialError(`${file} is not JSON; run logout and sign in again`);
    }
    const session = parsed as Partial<StoredSession>;
    if (
      session.version !== 1 ||
      typeof session.token !== "string" ||
      typeof session.cookieD !== "string" ||
      session.identity?.url !== identity.url ||
      session.identity.workspace !== identity.workspace ||
      session.identity.email !== identity.email ||
      typeof session.storageState !== "object" ||
      session.storageState === null
    ) {
      throw new CredentialError(`${file} does not hold this session; run logout and sign in again`);
    }
    return session as StoredSession;
  }

  save(session: Omit<StoredSession, "savedAt" | "version">): string {
    const file = this.fileFor(session.identity);
    mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
    chmodSync(path.dirname(file), 0o700);
    const body: StoredSession = { ...session, savedAt: new Date().toISOString(), version: 1 };
    const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
    chmodSync(file, 0o600);
    return file;
  }

  remove(identity: SlackIdentity): boolean {
    const file = this.fileFor(identity);
    try {
      rmSync(file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return false;
      }
      throw error;
    }
  }
}
