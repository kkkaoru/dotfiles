import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, CheckRow } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { PI_COMPAT_SWITCHES, PiCompatToolsKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
  switchesPage(self, PiCompatToolsKind, {
    title: messages.message("toolsTitle"),
    icon: BuildIcon,
    makeRow: CheckRow,
    note: messages.message("toolsNote"),
    hiddenLine: messages.message("toolsHidden"),
    switches: PI_COMPAT_SWITCHES,
    labels: {
      plamo_translate: { label: messages.message("toolPlamoTranslate") },
      plamo_status: { label: messages.message("toolPlamoStatus") },
      pi_extension_list: { label: messages.message("toolExtensionList") },
      pi_extension_call: { label: messages.message("toolExtensionCall") },
      worktree_list: { label: messages.message("toolWorktreeList") },
      worktree_create: { label: messages.message("toolWorktreeCreate") },
      worktree_remove: { label: messages.message("toolWorktreeRemove") },
    },
  });
  self.contribute(Translations, messages.translations);
});
