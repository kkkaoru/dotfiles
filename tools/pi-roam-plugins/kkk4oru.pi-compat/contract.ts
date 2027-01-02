import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { piCompatPlugin } from "./plugin.ts";

export const PI_COMPAT_SWITCHES = ["plamo_translate", "plamo_status", "pi_extension_list", "pi_extension_call", "worktree_list", "worktree_create", "worktree_remove"] as const;
export const PiCompatToolsKind = piCompatPlugin.thing("tools", { ...toolSwitches(PI_COMPAT_SWITCHES, "Pi compatibility tools"), version: 2 });
