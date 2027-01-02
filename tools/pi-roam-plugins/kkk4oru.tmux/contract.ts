import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { piTmuxPlugin } from "./plugin.ts";

export const PI_TMUX_SWITCHES = ["tmux_exec", "tmux_check_in", "tmux_tasks"] as const;
export const PiTmuxToolsKind = piTmuxPlugin.thing("tools", toolSwitches(PI_TMUX_SWITCHES, "Pi tmux tools"));
