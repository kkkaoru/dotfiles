/** Runs with bun. Tests for bootstrap tool loadout transitions. */

import type { ExtensionAPI, ToolInfo } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import { freshState, rememberTools } from "./state.ts";
import { applyToolSurface, restoreToolNames, sameToolNames } from "./tool-surface.ts";

type ToolSurface = Pick<ExtensionAPI, "getActiveTools" | "getAllTools" | "setActiveTools">;

function toolInfo(name: string): ToolInfo {
  return {
    name,
    description: name,
    parameters: Type.Object({}),
    exposure: "direct",
    sourceInfo: {
      path: `builtin:${name}`,
      source: "builtin",
      scope: "temporary",
      origin: "top-level",
    },
  };
}

function fakeSurface(active: string[], all: string[]): { pi: ToolSurface; calls: string[][] } {
  const calls: string[][] = [];
  let current = [...active];
  const pi: ToolSurface = {
    getActiveTools: () => [...current],
    getAllTools: () => all.map((name) => toolInfo(name)),
    setActiveTools: (names): void => {
      calls.push([...names]);
      current = [...names];
    },
  };
  return { calls, pi };
}

describe("sameToolNames", () => {
  it("compares names independent of order", () => {
    expect(sameToolNames(["read", "bash"], ["bash", "read"])).toBe(true);
    expect(sameToolNames(["read"], ["read", "bash"])).toBe(false);
    expect(sameToolNames(["read"], ["write"])).toBe(false);
  });
});

describe("restoreToolNames", () => {
  it("restores the pre-anchor loadout from bootstrap", () => {
    expect(
      restoreToolNames(
        ["read", "bash", "edit", "str_replace_editor"],
        ["bash", "str_replace_editor"],
      ),
    ).toStrictEqual(["read", "bash", "edit"]);
  });

  it("restores when the current loadout is empty", () => {
    expect(restoreToolNames(["read", "bash"], [])).toStrictEqual(["read", "bash"]);
  });

  it("preserves compatible third-party additions", () => {
    expect(restoreToolNames(["read", "bash"], ["bash", "other"])).toStrictEqual([
      "read",
      "bash",
      "other",
    ]);
  });

  it("returns the current loadout after a manual non-bootstrap change", () => {
    expect(restoreToolNames(["read", "bash"], ["other"])).toStrictEqual(["other"]);
    expect(restoreToolNames(["read", "bash"], ["bash", "read", "other"])).toStrictEqual([
      "bash",
      "read",
      "other",
    ]);
  });

  it("accepts custom owned tools", () => {
    expect(restoreToolNames(["read", "custom"], ["custom"], ["custom"])).toStrictEqual(["read"]);
  });
});

describe("applyToolSurface", () => {
  it("saves and applies the bootstrap loadout", () => {
    const { pi, calls } = fakeSurface(
      ["read", "bash", "edit"],
      ["read", "bash", "edit", "str_replace_editor"],
    );
    const state = applyToolSurface(pi, freshState(), true);
    expect(state.previousTools).toStrictEqual(["read", "bash", "edit"]);
    expect(calls).toStrictEqual([["bash", "str_replace_editor"]]);
  });

  it("does not set the same bootstrap loadout twice", () => {
    const { pi, calls } = fakeSurface(
      ["bash", "str_replace_editor"],
      ["bash", "str_replace_editor"],
    );
    applyToolSurface(pi, freshState(), true);
    expect(calls).toStrictEqual([]);
  });

  it("only uses available bootstrap tools", () => {
    const { pi, calls } = fakeSurface(["read", "bash"], ["read", "bash"]);
    applyToolSurface(pi, freshState(), true);
    expect(calls).toStrictEqual([["bash"]]);
  });

  it("restores the saved loadout when released", () => {
    const { pi, calls } = fakeSurface(
      ["bash", "str_replace_editor"],
      ["read", "bash", "edit", "str_replace_editor"],
    );
    const state = rememberTools(freshState(), ["read", "bash", "edit"]);
    const next = applyToolSurface(pi, state, false);
    expect(next.previousTools).toBeUndefined();
    expect(calls).toStrictEqual([["read", "bash", "edit"]]);
  });

  it("does nothing when disabled without a saved loadout", () => {
    const { pi, calls } = fakeSurface(["read"], ["read", "bash"]);
    expect(applyToolSurface(pi, freshState(), false)).toStrictEqual(freshState());
    expect(calls).toStrictEqual([]);
  });
});
