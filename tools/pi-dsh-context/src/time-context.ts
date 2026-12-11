// This TypeScript file is executed with Bun.

export const DEFAULT_TIME_REFRESH_MS = 600_000;

export interface TimeContextOptions {
  readonly refreshIntervalMs?: number;
  readonly now?: () => number;
  readonly timeZone?: () => string;
}

const SECOND_MS = 1000;
const MINUTE_S = 60;
const HOUR_S = 3600;
const DAY_S = 86_400;

/** Formats a positive elapsed duration in compact human units (e.g. `1d 2h 3m 4s`). */
export function formatElapsedDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / SECOND_MS));
  const days = Math.floor(totalSeconds / DAY_S);
  const hours = Math.floor((totalSeconds % DAY_S) / HOUR_S);
  const minutes = Math.floor((totalSeconds % HOUR_S) / MINUTE_S);
  const seconds = totalSeconds % MINUTE_S;
  const parts: string[] = [];
  if (days > 0) {
    parts.push(`${String(days)}d`);
  }
  if (hours > 0) {
    parts.push(`${String(hours)}h`);
  }
  if (minutes > 0) {
    parts.push(`${String(minutes)}m`);
  }
  if (seconds > 0 || parts.length === 0) {
    parts.push(`${String(seconds)}s`);
  }
  return parts.join(" ");
}

function defaultTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function formatLocalTimestamp(epochMs: number, timeZone: string): string {
  const formatted = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(epochMs));
  return `${formatted} (${timeZone})`;
}

/**
 * Throttled wall-clock reminder generator ported from deepseek-harness `time-context`.
 * Emits a short `<system-reminder>` on the first turn and whenever `refreshIntervalMs` (default
 * 10 minutes) has elapsed, so the prompt prefix stays cache-warm between refreshes.
 */
export class TimeContextTracker {
  readonly #refreshIntervalMs: number;
  readonly #now: () => number;
  readonly #timeZone: () => string;
  #lastInjectedMs: number | undefined = undefined;

  constructor(options: TimeContextOptions = {}) {
    this.#refreshIntervalMs = options.refreshIntervalMs ?? DEFAULT_TIME_REFRESH_MS;
    this.#now = options.now ?? (() => Date.now());
    this.#timeZone = options.timeZone ?? defaultTimeZone;
  }

  reset(): void {
    this.#lastInjectedMs = undefined;
  }

  maybeReminder(): string | undefined {
    if (this.#refreshIntervalMs <= 0) {
      return undefined;
    }
    const currentMs = this.#now();
    const previousMs = this.#lastInjectedMs;
    if (previousMs !== undefined && currentMs - previousMs < this.#refreshIntervalMs) {
      return undefined;
    }
    this.#lastInjectedMs = currentMs;
    const formatted = formatLocalTimestamp(currentMs, this.#timeZone());
    const elapsedLine =
      previousMs === undefined
        ? ""
        : `\nElapsed since previous time update: ${formatElapsedDuration(currentMs - previousMs)}.`;
    return `<system-reminder>\nCurrent local time: ${formatted}.${elapsedLine}\n</system-reminder>`;
  }
}
