/**
 * The Slack half of the tool: the Web API call a stored session makes, the token and `d` cookie
 * that call needs, and the Playwright storageState that puts a browser back into that session.
 *
 * Slack's web client authenticates with an `xoxc-` token bound to the `d` cookie, so both travel
 * together: a token without its cookie is rejected as `invalid_auth`.
 */
import type { StorageState, StorageStateCookie } from "./credentials.ts";

export const SLACK_API_BASE = "https://slack.com/api";

export interface SlackCredentials {
  readonly cookieD: string;
  readonly token: string;
}

export class SlackApiError extends Error {
  override readonly name = "SlackApiError";

  constructor(
    readonly method: string,
    readonly code: string,
    readonly detail?: string | undefined,
  ) {
    super(`slack ${method} failed: ${code}${detail === undefined ? "" : ` (${detail})`}`);
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export async function callSlackApi<T extends { ok: boolean; error?: string }>(
  method: string,
  credentials: SlackCredentials,
  params: Readonly<Record<string, string>> = {},
  fetchImpl: FetchLike = fetch,
): Promise<T> {
  const body = new URLSearchParams(params).toString();
  const response = await fetchImpl(`${SLACK_API_BASE}/${method}`, {
    body,
    headers: {
      Authorization: `Bearer ${credentials.token}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `d=${credentials.cookieD}`,
    },
    method: "POST",
  });
  if (!response.ok) {
    throw new SlackApiError(method, `http_${String(response.status)}`);
  }
  const payload = (await response.json()) as T;
  if (payload.ok !== true) {
    throw new SlackApiError(method, payload.error ?? "unknown_error");
  }
  return payload;
}

export interface AuthTestResult {
  readonly ok: boolean;
  readonly team?: string;
  readonly team_id?: string;
  readonly url?: string;
  readonly user?: string;
  readonly user_id?: string;
}

export interface SessionIdentity {
  readonly team: { readonly id: string; readonly name: string } | undefined;
  readonly user: { readonly id: string; readonly name: string } | undefined;
}

/** `auth.test` is the cheapest proof that a stored token and cookie still open the workspace. */
export async function verifySession(
  credentials: SlackCredentials,
  fetchImpl: FetchLike = fetch,
): Promise<SessionIdentity> {
  const result = await callSlackApi<AuthTestResult>("auth.test", credentials, {}, fetchImpl);
  return {
    team:
      result.team_id === undefined || result.team === undefined
        ? undefined
        : { id: result.team_id, name: result.team },
    user:
      result.user_id === undefined || result.user === undefined
        ? undefined
        : { id: result.user_id, name: result.user },
  };
}

export interface Channel {
  readonly id: string;
  readonly is_private?: boolean;
  readonly name?: string;
}

export interface Member {
  readonly deleted?: boolean;
  readonly id: string;
  readonly name?: string;
}

/** One page of `conversations.list`; `limit: 200` is Slack's maximum, so a big workspace pages. */
export async function listChannels(
  credentials: SlackCredentials,
  fetchImpl: FetchLike = fetch,
): Promise<readonly Channel[]> {
  const result = await callSlackApi<{ channels?: readonly Channel[]; ok: boolean }>(
    "conversations.list",
    credentials,
    { limit: "200", types: "public_channel,private_channel" },
    fetchImpl,
  );
  return result.channels ?? [];
}

export async function listUsers(
  credentials: SlackCredentials,
  fetchImpl: FetchLike = fetch,
): Promise<readonly Member[]> {
  const result = await callSlackApi<{ members?: readonly Member[]; ok: boolean }>(
    "users.list",
    credentials,
    { limit: "200" },
    fetchImpl,
  );
  return result.members ?? [];
}

export async function postMessage(
  credentials: SlackCredentials,
  channel: string,
  text: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ readonly channel?: string; readonly ok: boolean; readonly ts?: string }> {
  return callSlackApi("chat.postMessage", credentials, { channel, text }, fetchImpl);
}

const TOKEN_PATTERN = /xoxc-[0-9A-Za-z-]{10,}/;
const RECAPTCHA_PATTERN = /recaptcha|unusual traffic|verify you are human/i;

/** The web token shows up in the boot payload, in localStorage, or in an inlined config blob. */
export function findToken(...sources: readonly (string | undefined)[]): string | undefined {
  for (const source of sources) {
    if (source === undefined) {
      continue;
    }
    const match = TOKEN_PATTERN.exec(source);
    if (match !== null) {
      return match[0];
    }
  }
  return undefined;
}

export function mentionsRecaptcha(text: string): boolean {
  return RECAPTCHA_PATTERN.test(text);
}

/** Slack names the session cookie `d`; the workspace's own subdomain keeps it on that host. */
export function sessionCookie(cookies: readonly StorageStateCookie[]): string | undefined {
  return cookies.find((cookie) => cookie.name === "d" && cookie.value !== "")?.value;
}

export function toStorageCookie(cookie: StorageStateCookie): StorageStateCookie {
  return cookie;
}

export interface RawCookie {
  readonly domain: string;
  readonly expires?: number;
  readonly httpOnly?: boolean;
  readonly name: string;
  readonly path?: string;
  readonly sameSite?: string;
  readonly secure?: boolean;
  readonly value: string;
}

/** `Storage.getCookies` output in Playwright's storageState shape, which kitesurf accepts back. */
export function toStorageState(
  cookies: readonly RawCookie[],
  origins: StorageState["origins"],
): StorageState {
  return {
    cookies: cookies.map((cookie) => {
      const sameSite =
        cookie.sameSite === "Lax" || cookie.sameSite === "None" || cookie.sameSite === "Strict"
          ? cookie.sameSite
          : undefined;
      return {
        domain: cookie.domain,
        expires: cookie.expires ?? -1,
        httpOnly: cookie.httpOnly ?? false,
        name: cookie.name,
        path: cookie.path ?? "/",
        ...(sameSite === undefined ? {} : { sameSite }),
        secure: cookie.secure ?? false,
        value: cookie.value,
      };
    }),
    origins,
  };
}
