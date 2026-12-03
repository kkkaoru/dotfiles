/** Runs with bun. Per-session promotion state for first-turn anchoring. */

export interface SessionState {
  promoted: boolean;
  previousTools: string[] | undefined;
  sessionEnabled: boolean | undefined;
}

export function freshState(): SessionState {
  return { promoted: false, previousTools: undefined, sessionEnabled: undefined };
}

export function markPromoted(state: SessionState): SessionState {
  return { ...state, promoted: true };
}

export function rememberTools(state: SessionState, tools: readonly string[]): SessionState {
  return state.previousTools === undefined ? { ...state, previousTools: [...tools] } : state;
}

export function restoreTools(state: SessionState): SessionState {
  return { ...state, previousTools: undefined };
}

export function effectiveEnabled(state: SessionState, configEnabled: boolean): boolean {
  return state.sessionEnabled ?? configEnabled;
}

export function setSessionEnabled(state: SessionState, enabled: boolean | undefined): SessionState {
  return { ...state, sessionEnabled: enabled };
}
