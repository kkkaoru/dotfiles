// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import { TmuxContextTracker } from "./tmux-context.ts";

it("emits change-only tmux context only when the process TTY matches the tmux pane TTY", () => {
  let windowName = "dev";
  const tracker = new TmuxContextTracker({
    env: { TMUX: "/tmp/tmux-501/default,123,0", TMUX_PANE: "%4" },
    pid: 9999,
    runner: {
      run: (command) =>
        command === "ps" ? "ttys007" : `/dev/ttys007\tmain\t1:${windowName}\t%4\t2`,
    },
  });

  const first = tracker.maybeReminder();
  expect(first).toContain("tmux session=main window=1:dev pane=%4 panes=2");
  // Unchanged state emits nothing.
  expect(tracker.maybeReminder()).toBeUndefined();

  // Changed window name emits one update.
  windowName = "tests";
  expect(tracker.maybeReminder()).toContain("window=1:tests");

  tracker.reset();
  expect(tracker.maybeReminder()).toContain("window=1:tests");
});

it("ignores mismatched TTYs (e.g. inherited TMUX env in IDE terminals) and missing env", () => {
  expect(new TmuxContextTracker({ env: {} }).maybeReminder()).toBeUndefined();

  const mismatched = new TmuxContextTracker({
    env: { TMUX: "/tmp/tmux", TMUX_PANE: "%1" },
    pid: 123,
    runner: {
      run: (command) => (command === "ps" ? "ttys002" : "/dev/ttys099\twork\t0:zsh\t%1\t1"),
    },
  });
  expect(mismatched.maybeReminder()).toBeUndefined();

  const noTty = new TmuxContextTracker({
    env: { TMUX: "/tmp/tmux", TMUX_PANE: "%1" },
    pid: 123,
    runner: { run: () => "??" },
  });
  expect(noTty.maybeReminder()).toBeUndefined();

  const failedTmux = new TmuxContextTracker({
    env: { TMUX: "/tmp/tmux", TMUX_PANE: "%1" },
    pid: 123,
    runner: { run: (command) => (command === "ps" ? "ttys002" : undefined) },
  });
  expect(failedTmux.maybeReminder()).toBeUndefined();

  // Real default command runner safely returns undefined when tmux pane does not exist.
  const realRunner = new TmuxContextTracker({
    env: { TMUX: "/tmp/nonexistent-tmux-socket", TMUX_PANE: "%999999" },
  });
  expect(realRunner.maybeReminder()).toBeUndefined();
});
