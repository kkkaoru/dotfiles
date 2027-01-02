import { piTmuxPlugin } from "./plugin.ts";
export const messages = piTmuxPlugin.messages({
  en: {
    toolsTitle: "Pi tmux tools",
    toolsNote: "Detached tmux execution and pi-durable check-ins.",
    toolsHidden: "Disabled here: agents here and below get no Pi tmux tools.",
    toolExec: "tmux_exec",
    toolCheckIn: "tmux_check_in",
    toolTasks: "tmux_tasks",
  },
});
