import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { agentLoopsPlugin } from "./plugin.ts";

export const AGENT_LOOPS_SWITCHES = ["start_goal", "get_goal", "update_goal", "goal_wait", "start_loop", "loop_wakeup", "loop_complete", "timeline", "pi_roam_history"] as const;
export const AgentLoopsToolsKind = agentLoopsPlugin.thing("tools", toolSwitches(AGENT_LOOPS_SWITCHES, "Pi Roam agent loop tools"));
export const AgentLoopsApp = agentLoopsPlugin.app("app");
export const STATE_PATH = agentLoopsPlugin.route("state");
