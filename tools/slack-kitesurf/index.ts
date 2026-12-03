#!/usr/bin/env bun
/**
 * `slack-kitesurf`: sign in to Slack through a kitesurf browser once, then read and write the
 * workspace from the stored session.
 *
 * Identity comes from `--url/--workspace/--email`, then `SLACK_URL/SLACK_WORKSPACE/
 * SLACK_SIGN_IN_WITH_EMAIL`, then `SLACK_DEFAULT_*`; a triple with any part missing uses the
 * defaults as a whole.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { type Env, ConfigError, type SlackIdentity, resolveIdentity } from "./src/config.ts";
import { CredentialStore, redact } from "./src/credentials.ts";
import { CdpClient } from "./src/cdp.ts";
import { engineConfig, ensureEngine } from "./src/engine.ts";
import { type CdpLike, LoginError } from "./src/login.ts";
import { type SessionRuntime, openSession } from "./src/session.ts";
import {
  type FetchLike,
  SlackApiError,
  callSlackApi,
  listChannels,
  listUsers,
  postMessage,
} from "./src/slack.ts";

const USAGE = `slack-kitesurf — Slack through a kitesurf browser

Usage:
  slack-kitesurf login                 sign in (once per workspace and email) and store the session
  slack-kitesurf status                show the identity and whether a stored session still works
  slack-kitesurf info                  workspace and user details
  slack-kitesurf channels [--json]     conversations this account can see
  slack-kitesurf users [--json]        members of the workspace
  slack-kitesurf history <channel>     recent messages of a channel
  slack-kitesurf post <channel> <text> send a message
  slack-kitesurf logout                delete the stored session for this identity

Identity:
  --url <url>          workspace URL      (SLACK_URL, else SLACK_DEFAULT_URL)
  --workspace <name>   workspace name     (SLACK_WORKSPACE, else SLACK_DEFAULT_WORKSPACE)
  --email <address>    sign-in email      (SLACK_SIGN_IN_WITH_EMAIL, else SLACK_DEFAULT_SIGN_IN_WITH_EMAIL)
  Any of the three missing from the overrides uses all three SLACK_DEFAULT_* values.

Sign-in:
  --code <code>        the code Slack emails, when the page asks for one
  --wait <seconds>     how long to wait for the sign-in to finish (default 600)
  --no-open            do not open the screenshot when Slack asks for verification
  --engine <cdp-url>   kitesurf CDP endpoint (SLACK_KITESURF_CDP, default ws://127.0.0.1:8787/devtools/browser)
`;

export interface CliIo {
  readonly connect: (cdpUrl: string) => Promise<SessionRuntime>;
  readonly env: Env;
  readonly fetchImpl: FetchLike;
  readonly log: (message: string) => void;
  readonly now: () => number;
  readonly openFile: (file: string) => void;
  readonly prompt: (question: string) => Promise<string>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly store: CredentialStore;
  readonly writeFile: (file: string, data: Buffer) => void;
}

interface Flags {
  readonly code?: string | undefined;
  readonly command: string;
  readonly email?: string | undefined;
  readonly engine?: string | undefined;
  readonly json: boolean;
  readonly open: boolean;
  readonly positional: readonly string[];
  readonly url?: string | undefined;
  readonly waitSeconds?: number | undefined;
  readonly workspace?: string | undefined;
}

export function parseFlags(argv: readonly string[]): Flags {
  const positional: string[] = [];
  const values = new Map<string, string>();
  let json = false;
  let open = true;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--no-open") {
      open = false;
      continue;
    }
    if (!argument.startsWith("--")) {
      positional.push(argument);
      continue;
    }
    const [name = "", inline] = argument.slice(2).split("=", 2);
    const value = inline ?? argv[index + 1] ?? "";
    if (inline === undefined) {
      index += 1;
    }
    values.set(name, value);
  }
  const wait = values.get("wait");
  const waitSeconds = wait === undefined ? undefined : Number(wait);
  return {
    code: values.get("code"),
    command: positional[0] ?? "help",
    email: values.get("email"),
    engine: values.get("engine"),
    json,
    open,
    positional: positional.slice(1),
    url: values.get("url"),
    waitSeconds: waitSeconds === undefined || Number.isNaN(waitSeconds) ? undefined : waitSeconds,
    workspace: values.get("workspace"),
  };
}

function defaultIo(flags: Flags, env: Env): CliIo {
  const screenshotDir = path.join(tmpdir(), "slack-kitesurf");
  mkdirSync(screenshotDir, { recursive: true });
  return {
    connect: async (cdpUrl) => {
      const client = await CdpClient.connect(cdpUrl);
      return { cdp: client as unknown as CdpLike, close: () => { client.close(); } };
    },
    env,
    fetchImpl: fetch,
    log: (message) => { process.stderr.write(`${message}\n`); },
    now: () => Date.now(),
    openFile: (file) => {
      if (process.platform === "darwin" && flags.open) {
        void import("node:child_process").then(({ spawn }) => {
          spawn("open", [file], { detached: true, stdio: "ignore" }).unref();
        });
      }
    },
    prompt: async (question) => {
      const readline = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return await readline.question(question);
      } finally {
        readline.close();
      }
    },
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    store: new CredentialStore(),
    writeFile: (file, data) => { writeFileSync(file, data, { mode: 0o600 }); },
  };
}

function identityFor(flags: Flags, env: Env): SlackIdentity {
  return resolveIdentity(env, {
    email: flags.email,
    url: flags.url,
    workspace: flags.workspace,
  });
}

function sessionDeps(flags: Flags, io: CliIo, engineUrl: string) {
  const engine = engineConfig({ ...io.env, SLACK_KITESURF_CDP: engineUrl });
  return {
    ...(flags.code === undefined ? {} : { code: flags.code }),
    connect: () => io.connect(engine.cdpUrl),
    ensureEngine: () =>
      ensureEngine(engine, { fetchImpl: io.fetchImpl as typeof fetch, log: io.log, sleep: io.sleep }),
    fetchImpl: io.fetchImpl,
    inspectorUrl: engine.inspectorUrl,
    log: io.log,
    now: io.now,
    openFile: io.openFile,
    prompt: io.prompt,
    screenshotDir: path.join(tmpdir(), "slack-kitesurf"),
    sleep: io.sleep,
    store: io.store,
    ...(flags.waitSeconds === undefined ? {} : { waitMs: flags.waitSeconds * 1000 }),
    writeFile: io.writeFile,
  };
}

export async function main(argv: readonly string[], env: Env, partial: Partial<CliIo> = {}): Promise<number> {
  const flags = parseFlags(argv);
  if (flags.command === "help" || flags.command === "--help") {
    process.stdout.write(USAGE);
    return 0;
  }
  const io: CliIo = { ...defaultIo(flags, env), ...partial };
  let identity: SlackIdentity;
  try {
    identity = identityFor(flags, io.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      io.log(error.message);
      return 2;
    }
    throw error;
  }
  const engineUrl = flags.engine ?? io.env["SLACK_KITESURF_CDP"] ?? "ws://127.0.0.1:8787/devtools/browser";

  if (flags.command === "logout") {
    const removed = io.store.remove(identity);
    io.log(removed ? `removed the stored session for ${identity.workspace}` : "no stored session");
    return 0;
  }

  if (flags.command === "status") {
    const stored = io.store.load(identity);
    if (stored === undefined) {
      io.log(`no stored session for ${identity.workspace} (${identity.email}) at ${identity.url}`);
      return 1;
    }
    try {
      await callSlackApi("auth.test", stored, {}, io.fetchImpl);
      io.log(
        `stored session for ${identity.workspace} (${identity.email}) works; token ${redact(stored.token)}, saved ${stored.savedAt}`,
      );
      return 0;
    } catch (error) {
      io.log(`stored session for ${identity.workspace} is stale: ${(error as Error).message}`);
      return 1;
    }
  }

  const session = await openSession({ identity }, sessionDeps(flags, io, engineUrl));
  switch (flags.command) {
    case "login": {
      io.log(`signed in to ${session.team?.name ?? identity.workspace} as ${session.user?.name ?? identity.email}`);
      return 0;
    }
    case "info": {
      const info = await callSlackApi<{
        ok: boolean;
        team?: { name?: string; domain?: string };
        user?: { name?: string; real_name?: string };
      }>("team.info", session, {}, io.fetchImpl);
      const payload = {
        email: identity.email,
        team: info.team?.name,
        url: identity.url,
        user: info.user?.real_name ?? info.user?.name,
        workspace: identity.workspace,
      };
      io.log(flags.json ? JSON.stringify(payload) : `${payload.team} (${payload.workspace}) as ${payload.user} <${payload.email}>`);
      return 0;
    }
    case "channels": {
      const channels = await listChannels(session, io.fetchImpl);
      io.log(
        flags.json
          ? JSON.stringify(channels)
          : channels.map((channel) => `${channel.id}  ${channel.is_private === true ? "private " : ""}${channel.name ?? ""}`).join("\n"),
      );
      return 0;
    }
    case "users": {
      const users = await listUsers(session, io.fetchImpl);
      io.log(
        flags.json
          ? JSON.stringify(users)
          : users.map((user) => `${user.id}  ${user.name ?? ""}${user.deleted === true ? " (deleted)" : ""}`).join("\n"),
      );
      return 0;
    }
    case "history": {
      const channel = flags.positional[0];
      if (channel === undefined) {
        io.log("history needs a channel id");
        return 2;
      }
      const messages = await callSlackApi<{ ok: boolean; messages?: readonly { text?: string; ts?: string; user?: string }[] }>(
        "conversations.history",
        session,
        { channel, limit: "20" },
        io.fetchImpl,
      );
      const rows = messages.messages ?? [];
      io.log(
        flags.json
          ? JSON.stringify(rows)
          : rows.map((message) => `${message.ts ?? ""}  ${message.user ?? ""}: ${message.text ?? ""}`).join("\n"),
      );
      return 0;
    }
    case "post": {
      const [channel, ...rest] = flags.positional;
      const text = rest.join(" ");
      if (channel === undefined || text === "") {
        io.log("post needs a channel id and text");
        return 2;
      }
      const sent = await postMessage(session, channel, text, io.fetchImpl);
      io.log(flags.json ? JSON.stringify(sent) : `sent to ${channel} at ${sent.ts ?? "unknown time"}`);
      return 0;
    }
    default: {
      io.log(`unknown command: ${flags.command}\n\n${USAGE}`);
      return 2;
    }
  }
}

if (import.meta.main === true) {
  process.exit(
    await main(process.argv.slice(2), process.env).catch((error: unknown) => {
      const message = error instanceof SlackApiError || error instanceof LoginError || error instanceof ConfigError
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);
      process.stderr.write(`${message}\n`);
      return 1;
    }),
  );
}
