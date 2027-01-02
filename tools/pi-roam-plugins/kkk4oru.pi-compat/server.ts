import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { PI_COMPAT_SWITCHES, PiCompatToolsKind } from "./contract.ts";
import { piCompatPlugin } from "./plugin.ts";

const PiCompatSwitches = piCompatPlugin.thingValue(PiCompatToolsKind, "switches", { ...switchesValue(PI_COMPAT_SWITCHES), version: 2 });

export default defineFacet((host) => {
  serveToolSwitches(host, PiCompatToolsKind, PI_COMPAT_SWITCHES, PiCompatSwitches);
});
