// This TypeScript file is executed with Bun.
import type { DurableTmuxState } from "./durable-state.ts";

type Append = (type: string, data: unknown) => void;

function entryIdentity(type: string, data: unknown): string {
  const name: unknown =
    typeof data === "object" && data !== null && "sessionName" in data
      ? data.sessionName
      : undefined;
  return `${type}:${typeof name === "string" ? name : ""}`;
}

/**
 * A launch is written twice by design: once before exec, once when it is tracked. Durable state
 * needs both writes; the session log keeps one entry per distinct payload, or a long session
 * doubles its own transcript with identical copies.
 */
export class SessionEntryLog {
  readonly #append: Append | undefined;
  readonly #appended = new Map<string, string>();
  readonly #state: () => DurableTmuxState;

  constructor(state: () => DurableTmuxState, append: Append | undefined) {
    this.#state = state;
    this.#append = append;
  }

  write(type: string, data: unknown): void {
    const snapshot: unknown = globalThis.structuredClone(data);
    const key: string = entryIdentity(type, data);
    const serialized: string = JSON.stringify(snapshot);
    if (this.#appended.get(key) === serialized) {
      this.#state().save(type, snapshot);
      return;
    }
    this.#state().save(type, snapshot, () => {
      this.#appended.set(key, serialized);
      this.#append?.(type, snapshot);
    });
  }
}
