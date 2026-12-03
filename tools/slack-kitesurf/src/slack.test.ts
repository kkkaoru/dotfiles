import { describe, expect, test } from "vitest";
import { FakeSlack } from "./harness.ts";
import {
  SlackApiError,
  callSlackApi,
  findToken,
  listChannels,
  listUsers,
  mentionsRecaptcha,
  postMessage,
  sessionCookie,
  toStorageState,
  verifySession,
} from "./slack.ts";

const CREDENTIALS = { cookieD: "xoxd-cookie", token: "xoxc-token" };

describe("callSlackApi", () => {
  test("posts a form body with the token and the d cookie", async () => {
    const slack = new FakeSlack();
    await callSlackApi("chat.postMessage", CREDENTIALS, { channel: "C1", text: "hi there" }, slack.fetch);
    expect(slack.requests).toHaveLength(1);
    const request = slack.requests[0];
    expect(request?.url).toBe("https://slack.com/api/chat.postMessage");
    expect(request?.headers["Authorization"]).toBe("Bearer xoxc-token");
    expect(request?.headers["Cookie"]).toBe("d=xoxd-cookie");
    expect(request?.body).toBe("channel=C1&text=hi+there");
  });

  test("raises an HTTP status as a SlackApiError", async () => {
    const slack = new FakeSlack({ "auth.test": { status: 502 } });
    await expect(callSlackApi("auth.test", CREDENTIALS, {}, slack.fetch)).rejects.toThrow(/http_502/);
  });

  test("raises Slack's own error code", async () => {
    const slack = new FakeSlack({ "auth.test": { body: { error: "invalid_auth", ok: false } } });
    const error = await callSlackApi("auth.test", CREDENTIALS, {}, slack.fetch).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SlackApiError);
    expect((error as SlackApiError).code).toBe("invalid_auth");
  });

  test("reports an answer without an ok field", async () => {
    const slack = new FakeSlack({ "auth.test": { body: {} } });
    await expect(callSlackApi("auth.test", CREDENTIALS, {}, slack.fetch)).rejects.toThrow(/unknown_error/);
  });
});

describe("verifySession", () => {
  test("maps the team and user from auth.test", async () => {
    const slack = new FakeSlack({
      "auth.test": { body: { ok: true, team: "Acme", team_id: "T1", user: "me", user_id: "U1" } },
    });
    await expect(verifySession(CREDENTIALS, slack.fetch)).resolves.toEqual({
      team: { id: "T1", name: "Acme" },
      user: { id: "U1", name: "me" },
    });
  });

  test("leaves the details out when auth.test omits them", async () => {
    const slack = new FakeSlack({ "auth.test": { body: { ok: true } } });
    await expect(verifySession(CREDENTIALS, slack.fetch)).resolves.toEqual({ team: undefined, user: undefined });
  });
});

describe("operations", () => {
  test("lists channels and users, and posts a message", async () => {
    const slack = new FakeSlack({
      "chat.postMessage": { body: { channel: "C1", ok: true, ts: "1700000000.000100" } },
      "conversations.list": { body: { channels: [{ id: "C1", name: "general" }], ok: true } },
      "users.list": { body: { members: [{ id: "U1", name: "me" }], ok: true } },
    });
    await expect(listChannels(CREDENTIALS, slack.fetch)).resolves.toEqual([{ id: "C1", name: "general" }]);
    await expect(listUsers(CREDENTIALS, slack.fetch)).resolves.toEqual([{ id: "U1", name: "me" }]);
    await expect(postMessage(CREDENTIALS, "C1", "hello", slack.fetch)).resolves.toMatchObject({ ts: "1700000000.000100" });
  });

  test("answers an empty list when Slack omits the collection", async () => {
    const slack = new FakeSlack();
    await expect(listChannels(CREDENTIALS, slack.fetch)).resolves.toEqual([]);
    await expect(listUsers(CREDENTIALS, slack.fetch)).resolves.toEqual([]);
  });
});

describe("page helpers", () => {
  test("finds the web token in any of the page sources", () => {
    expect(findToken(undefined, undefined, "boot: xoxc-1111-2222-abcdef")).toBe("xoxc-1111-2222-abcdef");
    expect(findToken("xoxc-aaaabbbbccccdddd", undefined)).toBe("xoxc-aaaabbbbccccdddd");
    expect(findToken(undefined, "{}")).toBeUndefined();
    expect(findToken("xoxc-short")).toBeUndefined();
  });

  test("recognises a captcha challenge in the page text", () => {
    expect(mentionsRecaptcha("Please verify you are human")).toBe(true);
    expect(mentionsRecaptcha("unusual traffic from your network")).toBe(true);
    expect(mentionsRecaptcha("Sign in to Acme")).toBe(false);
  });

  test("reads the d cookie, and ignores an empty one", () => {
    expect(sessionCookie([{ domain: ".slack.com", name: "d", value: "xoxd-1" }])).toBe("xoxd-1");
    expect(sessionCookie([{ domain: ".slack.com", name: "d", value: "" }])).toBeUndefined();
    expect(sessionCookie([])).toBeUndefined();
  });

  test("converts engine cookies into Playwright storageState", () => {
    const state = toStorageState(
      [
        { domain: ".slack.com", expires: 1_700_000_000, httpOnly: true, name: "d", path: "/", sameSite: "Lax", secure: true, value: "xoxd-1" },
        { domain: ".slack.com", name: "b", sameSite: "weird", value: "2" },
      ],
      [{ localStorage: [], origin: "https://acme.slack.com" }],
    );
    expect(state.cookies[0]).toEqual({
      domain: ".slack.com",
      expires: 1_700_000_000,
      httpOnly: true,
      name: "d",
      path: "/",
      sameSite: "Lax",
      secure: true,
      value: "xoxd-1",
    });
    expect(state.cookies[1]).toEqual({
      domain: ".slack.com",
      expires: -1,
      httpOnly: false,
      name: "b",
      path: "/",
      secure: false,
      value: "2",
    });
    expect(state.origins).toHaveLength(1);
  });
});
