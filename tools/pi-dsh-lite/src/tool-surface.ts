/** Runs with bun. Low-overhead bootstrap/release handling for the active tool set. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BASH_TOOL, EDITOR_TOOL } from "./constants.ts";
import { rememberTools, restoreTools, type SessionState } from "./state.ts";

export const BOOTSTRAP_TOOL_NAMES = [BASH_TOOL.name, EDITOR_TOOL.name];
const OWNED_TOOL_NAMES = [EDITOR_TOOL.name];

export function sameToolNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name) => right.includes(name));
}

function stripOwned(tools: readonly string[], owned: readonly string[]): string[] {
  return tools.filter((name) => !owned.includes(name));
}

/** Restore the pre-anchor loadout without clobbering another extension's changes. */
export function restoreToolNames(
  previousTools: readonly string[],
  activeTools: readonly string[],
  ownedTools: readonly string[] = OWNED_TOOL_NAMES,
): string[] {
  const previous = stripOwned(previousTools, ownedTools);
  const current = stripOwned(activeTools, ownedTools);
  const stillBootstrap = current.every((name) => name === BASH_TOOL.name);
  if (stillBootstrap) {
    return previous;
  }

  const extras = current.filter((name) => name !== BASH_TOOL.name && !previous.includes(name));
  const hasOriginalNonBash = current.some(
    (name) => name !== BASH_TOOL.name && previous.includes(name),
  );
  const bootstrapPlusAdds =
    !hasOriginalNonBash &&
    current.includes(BASH_TOOL.name) &&
    extras.length > 0 &&
    current.every((name) => name === BASH_TOOL.name || extras.includes(name));
  if (bootstrapPlusAdds) {
    return [...new Set([...previous, ...extras])];
  }
  return current;
}

/** Apply the surface for the current phase, returning the updated session state. */
export function applyToolSurface(
  pi: Pick<ExtensionAPI, "getActiveTools" | "getAllTools" | "setActiveTools">,
  state: SessionState,
  enabled: boolean,
): SessionState {
  const active = pi.getActiveTools();
  if (enabled && !state.promoted) {
    const next = rememberTools(state, stripOwned(active, OWNED_TOOL_NAMES));
    const available = new Set(pi.getAllTools().map((tool) => tool.name));
    const desired = BOOTSTRAP_TOOL_NAMES.filter((name) => available.has(name));
    if (!sameToolNames(active, desired)) {
      pi.setActiveTools(desired);
    }
    return next;
  }

  if (state.previousTools === undefined) {
    return state;
  }
  const desired = restoreToolNames(state.previousTools, active);
  if (!sameToolNames(active, desired)) {
    pi.setActiveTools(desired);
  }
  return restoreTools(state);
}
