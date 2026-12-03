import { describe, expect, test } from "vitest";
import { ConfigError, credentialKey, normalizeUrl, resolveIdentity } from "./config.ts";

const DEFAULTS = {
  SLACK_DEFAULT_SIGN_IN_WITH_EMAIL: "me@acme.test",
  SLACK_DEFAULT_URL: "https://acme.slack.com",
  SLACK_DEFAULT_WORKSPACE: "acme",
};

describe("resolveIdentity", () => {
  test("uses the default triple when nothing overrides it", () => {
    expect(resolveIdentity(DEFAULTS)).toEqual({
      email: "me@acme.test",
      url: "https://acme.slack.com",
      workspace: "acme",
    });
  });

  test("takes all three overrides when all three are present", () => {
    const identity = resolveIdentity(
      { ...DEFAULTS, SLACK_SIGN_IN_WITH_EMAIL: "other@beta.test", SLACK_URL: "beta.slack.com", SLACK_WORKSPACE: "beta" },
    );
    expect(identity).toEqual({ email: "other@beta.test", url: "https://beta.slack.com", workspace: "beta" });
  });

  test("flags win over the environment overrides", () => {
    const identity = resolveIdentity(
      { ...DEFAULTS, SLACK_URL: "env.slack.com", SLACK_WORKSPACE: "env", SLACK_SIGN_IN_WITH_EMAIL: "env@acme.test" },
      { url: "flag.slack.com" },
    );
    expect(identity.url).toBe("https://flag.slack.com");
    expect(identity.workspace).toBe("env");
  });

  test("a partial override falls back to the whole default triple", () => {
    const identity = resolveIdentity({ ...DEFAULTS, SLACK_URL: "beta.slack.com" });
    expect(identity).toEqual({ email: "me@acme.test", url: "https://acme.slack.com", workspace: "acme" });
  });

  test("blank values count as omitted", () => {
    const identity = resolveIdentity({
      ...DEFAULTS,
      SLACK_SIGN_IN_WITH_EMAIL: "   ",
      SLACK_URL: "",
      SLACK_WORKSPACE: "beta",
    });
    expect(identity.workspace).toBe("acme");
  });

  test("names the missing defaults when no identity can be built", () => {
    expect(() => resolveIdentity({})).toThrow(ConfigError);
    expect(() => resolveIdentity({})).toThrow(/SLACK_DEFAULT_URL, SLACK_DEFAULT_WORKSPACE, SLACK_DEFAULT_SIGN_IN_WITH_EMAIL/);
    expect(() => resolveIdentity({ SLACK_DEFAULT_URL: "acme.slack.com" })).toThrow(/SLACK_DEFAULT_WORKSPACE/);
  });

  test("normalizes the URL, workspace and email", () => {
    const identity = resolveIdentity({}, { email: "ME@Acme.Test", url: "http://Acme.Slack.com/", workspace: "ACME" });
    expect(identity).toEqual({ email: "me@acme.test", url: "http://Acme.Slack.com", workspace: "acme" });
  });
});

describe("normalizeUrl", () => {
  test("adds https and drops trailing slashes", () => {
    expect(normalizeUrl("acme.slack.com")).toBe("https://acme.slack.com");
    expect(normalizeUrl("https://acme.slack.com//")).toBe("https://acme.slack.com");
    expect(normalizeUrl("http://acme.slack.com")).toBe("http://acme.slack.com");
  });
});

describe("credentialKey", () => {
  const identity = { email: "me@acme.test", url: "https://acme.slack.com", workspace: "acme" };

  test("is stable for the same triple", () => {
    expect(credentialKey(identity)).toBe(credentialKey({ ...identity }));
    expect(credentialKey(identity)).toMatch(/^[0-9a-f]{32}$/);
  });

  test("separates each part of the triple", () => {
    const keys = new Set([
      credentialKey(identity),
      credentialKey({ ...identity, url: "https://other.slack.com" }),
      credentialKey({ ...identity, workspace: "other" }),
      credentialKey({ ...identity, email: "other@acme.test" }),
    ]);
    expect(keys.size).toBe(4);
  });
});
