// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import { formatElapsedDuration, TimeContextTracker } from "./time-context.ts";

it("formats elapsed durations across seconds, minutes, hours, and days", () => {
  expect(formatElapsedDuration(0)).toBe("0s");
  expect(formatElapsedDuration(45_000)).toBe("45s");
  expect(formatElapsedDuration(125_000)).toBe("2m 5s");
  expect(formatElapsedDuration(93_784_000)).toBe("1d 2h 3m 4s");
});

it("throttles reminders to refreshIntervalMs and supports disabling with 0", () => {
  let clock = Date.UTC(2026, 11, 11, 4, 0, 0);
  const tracker = new TimeContextTracker({
    refreshIntervalMs: 600_000,
    now: () => clock,
    timeZone: () => "UTC",
  });

  const first = tracker.maybeReminder();
  expect(first).toContain("2026-12-11 04:00:00 (UTC)");
  expect(first).not.toContain("Elapsed");

  // Within the 10-minute window: no reminder so KV cache stays warm.
  clock += 599_000;
  expect(tracker.maybeReminder()).toBeUndefined();

  // After 10 minutes: emits refresh with elapsed time.
  clock += 1000;
  const second = tracker.maybeReminder();
  expect(second).toContain("2026-12-11 04:10:00 (UTC)");
  expect(second).toContain("10m");

  tracker.reset();
  expect(tracker.maybeReminder()).not.toContain("Elapsed");

  const disabled = new TimeContextTracker({ refreshIntervalMs: 0 });
  expect(disabled.maybeReminder()).toBeUndefined();

  const defaults = new TimeContextTracker();
  expect(defaults.maybeReminder()).toContain("Current local time:");
});
