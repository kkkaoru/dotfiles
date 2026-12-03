/**
 * The identity of one Slack session: the (url, workspace, sign-in email) triple that keys stored
 * credentials. Overrides come from flags or `SLACK_*`; when any part of the triple is missing the
 * whole triple falls back to `SLACK_DEFAULT_*`, because a mixed triple keys credentials that no
 * later run can restore.
 */
import { createHash } from "node:crypto";

export interface SlackIdentity {
  readonly email: string;
  readonly url: string;
  readonly workspace: string;
}

export interface IdentityOverrides {
  readonly email?: string | undefined;
  readonly url?: string | undefined;
  readonly workspace?: string | undefined;
}

export type Env = Readonly<Record<string, string | undefined>>;

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const OVERRIDE_ENV = {
  email: "SLACK_SIGN_IN_WITH_EMAIL",
  url: "SLACK_URL",
  workspace: "SLACK_WORKSPACE",
} as const;

const DEFAULT_ENV = {
  email: "SLACK_DEFAULT_SIGN_IN_WITH_EMAIL",
  url: "SLACK_DEFAULT_URL",
  workspace: "SLACK_DEFAULT_WORKSPACE",
} as const;

function pick(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

export function normalizeUrl(input: string): string {
  const withScheme = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  return withScheme.replace(/\/+$/, "");
}

export function resolveIdentity(env: Env, overrides: IdentityOverrides = {}): SlackIdentity {
  const override = {
    email: pick(overrides.email) ?? pick(env[OVERRIDE_ENV.email]),
    url: pick(overrides.url) ?? pick(env[OVERRIDE_ENV.url]),
    workspace: pick(overrides.workspace) ?? pick(env[OVERRIDE_ENV.workspace]),
  };
  const chosen =
    override.url !== undefined && override.workspace !== undefined && override.email !== undefined
      ? override
      : {
          email: pick(env[DEFAULT_ENV.email]),
          url: pick(env[DEFAULT_ENV.url]),
          workspace: pick(env[DEFAULT_ENV.workspace]),
        };
  const missing = [
    chosen.url === undefined ? DEFAULT_ENV.url : undefined,
    chosen.workspace === undefined ? DEFAULT_ENV.workspace : undefined,
    chosen.email === undefined ? DEFAULT_ENV.email : undefined,
  ].filter((name) => name !== undefined);
  if (missing.length > 0 || chosen.url === undefined || chosen.workspace === undefined || chosen.email === undefined) {
    throw new ConfigError(
      `missing Slack identity: set ${missing.join(", ")} (or pass --url, --workspace and --email together)`,
    );
  }
  return {
    email: chosen.email.toLowerCase(),
    url: normalizeUrl(chosen.url),
    workspace: chosen.workspace.toLowerCase(),
  };
}

/** Stable file name for the triple. The key is not secret: the file it names is 0600. */
export function credentialKey(identity: SlackIdentity): string {
  return createHash("sha256")
    .update(`${identity.url}\n${identity.workspace}\n${identity.email}`)
    .digest("hex")
    .slice(0, 32);
}
