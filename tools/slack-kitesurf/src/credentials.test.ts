import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { CredentialError, CredentialStore, configRoot, redact } from "./credentials.ts";

const IDENTITY = { email: "me@acme.test", url: "https://acme.slack.com", workspace: "acme" };

const SESSION = {
  cookieD: "xoxd-cookie-value",
  identity: IDENTITY,
  storageState: { cookies: [{ domain: ".slack.com", name: "d", value: "xoxd-cookie-value" }], origins: [] },
  team: { id: "T1", name: "Acme" },
  token: "xoxc-token-value",
  user: { id: "U1", name: "me" },
};

let store: CredentialStore;

beforeEach(() => {
  store = new CredentialStore(mkdtempSync(path.join(tmpdir(), "slack-kitesurf-test-")));
});

describe("CredentialStore", () => {
  test("round-trips a session with the stored identity", () => {
    const file = store.save(SESSION);
    const loaded = store.load(IDENTITY);
    expect(loaded).toMatchObject({ cookieD: SESSION.cookieD, identity: IDENTITY, token: SESSION.token, version: 1 });
    expect(loaded?.savedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(readFileSync(file, "utf8")).toContain("xoxc-token-value");
  });

  test("keeps the file 0600 and its directory 0700", () => {
    const file = store.save(SESSION);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });

  test("returns undefined when nothing is stored", () => {
    expect(store.load(IDENTITY)).toBeUndefined();
  });

  test("keeps one file per identity", () => {
    store.save(SESSION);
    expect(store.load({ ...IDENTITY, workspace: "other" })).toBeUndefined();
    expect(store.fileFor(IDENTITY)).not.toBe(store.fileFor({ ...IDENTITY, workspace: "other" }));
  });

  test("rejects a file that is not JSON", () => {
    const file = store.fileFor(IDENTITY);
    store.save(SESSION);
    writeFileSync(file, "{not json");
    expect(() => store.load(IDENTITY)).toThrow(CredentialError);
    expect(() => store.load(IDENTITY)).toThrow(/not JSON/);
  });

  test("rejects a file that holds another identity or version", () => {
    const file = store.fileFor(IDENTITY);
    store.save(SESSION);
    writeFileSync(file, JSON.stringify({ ...SESSION, identity: { ...IDENTITY, email: "other@acme.test" }, version: 1 }));
    expect(() => store.load(IDENTITY)).toThrow(/does not hold this session/);
    writeFileSync(file, JSON.stringify({ ...SESSION, storageState: null, version: 1 }));
    expect(() => store.load(IDENTITY)).toThrow(CredentialError);
    writeFileSync(file, JSON.stringify({ ...SESSION, token: 1, version: 1 }));
    expect(() => store.load(IDENTITY)).toThrow(CredentialError);
  });

  test("surfaces a read error that is not a missing file", () => {
    store.save(SESSION);
    chmodSync(store.fileFor(IDENTITY), 0o000);
    expect(() => store.load(IDENTITY)).toThrow();
    chmodSync(store.fileFor(IDENTITY), 0o600);
  });

  test("removes a stored session once", () => {
    store.save(SESSION);
    expect(store.remove(IDENTITY)).toBe(true);
    expect(store.remove(IDENTITY)).toBe(false);
    expect(store.load(IDENTITY)).toBeUndefined();
  });
});

describe("configRoot", () => {
  test("follows XDG_CONFIG_HOME", () => {
    expect(configRoot({ XDG_CONFIG_HOME: "/tmp/xdg" })).toBe("/tmp/xdg/slack-kitesurf");
  });

  test("falls back to ~/.config", () => {
    expect(configRoot({})).toMatch(/\/\.config\/slack-kitesurf$/);
  });
});

describe("redact", () => {
  test("keeps a recognisable head and tail", () => {
    expect(redact("xoxc-1234567890abcdef")).toBe("xoxc-…cdef");
  });

  test("hides a short secret entirely", () => {
    expect(redact("short")).toBe("…");
  });
});
