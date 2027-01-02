import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, CheckRow } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { PI_TMUX_SWITCHES, PiTmuxToolsKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
  switchesPage(self, PiTmuxToolsKind, {
    title: messages.message("toolsTitle"),
    icon: BuildIcon,
    makeRow: CheckRow,
    note: messages.message("toolsNote"),
    hiddenLine: messages.message("toolsHidden"),
    switches: PI_TMUX_SWITCHES,
    labels: {
      tmux_exec: { label: messages.message("toolExec") },
      tmux_check_in: { label: messages.message("toolCheckIn") },
      tmux_tasks: { label: messages.message("toolTasks") },
    },
  });
  self.contribute(Translations, messages.translations);
});
