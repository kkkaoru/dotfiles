/** Runs with bun. Tests for per-session promotion state. */

import { describe, expect, it } from "vitest";
import {
  effectiveEnabled,
  freshState,
  markPromoted,
  rememberTools,
  restoreTools,
  setSessionEnabled,
} from "./state.ts";

describe("session state", () => {
  it("starts unpromoted with no saved tools or override", () => {
    expect(freshState()).toStrictEqual({
      promoted: false,
      previousTools: undefined,
      sessionEnabled: undefined,
    });
  });

  it("marks promotion without changing other fields", () => {
    expect(markPromoted(freshState())).toStrictEqual({
      promoted: true,
      previousTools: undefined,
      sessionEnabled: undefined,
    });
  });

  it("remembers only the first pre-anchor loadout", () => {
    const first = rememberTools(freshState(), ["read", "bash"]);
    expect(first.previousTools).toStrictEqual(["read", "bash"]);
    expect(rememberTools(first, ["write"]).previousTools).toStrictEqual(["read", "bash"]);
  });

  it("clears the saved loadout on restore", () => {
    const state = rememberTools(freshState(), ["read"]);
    expect(restoreTools(state).previousTools).toBeUndefined();
  });

  it("prefers the session override over config", () => {
    const disabled = setSessionEnabled(freshState(), false);
    const enabled = setSessionEnabled(freshState(), true);
    expect(effectiveEnabled(disabled, true)).toBe(false);
    expect(effectiveEnabled(enabled, false)).toBe(true);
    expect(effectiveEnabled(freshState(), true)).toBe(true);
  });
});
