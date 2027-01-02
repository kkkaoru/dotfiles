import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { PI_TMUX_SWITCHES, PiTmuxToolsKind } from "./contract.ts";
import { piTmuxPlugin } from "./plugin.ts";

const PiTmuxSwitches = piTmuxPlugin.thingValue(PiTmuxToolsKind, "switches", switchesValue(PI_TMUX_SWITCHES));

export default defineFacet((host) => {
  serveToolSwitches(host, PiTmuxToolsKind, PI_TMUX_SWITCHES, PiTmuxSwitches);
});
