import { piCompatPlugin } from "./plugin.ts";
export const messages = piCompatPlugin.messages({
  en: {
    toolsTitle: "Pi compatibility tools",
    toolsNote: "Local PLaMo translation, Pi extension tools/commands, and native git worktree tools.",
    toolsHidden: "Disabled here: agents here and below get no Pi compatibility tools.",
    toolPlamoTranslate: "Translate with PLaMo",
    toolPlamoStatus: "PLaMo status",
    toolExtensionList: "List Pi extension tools",
    toolExtensionCall: "Call a Pi extension tool",
    toolWorktreeList: "List git worktrees",
    toolWorktreeCreate: "Create git worktree",
    toolWorktreeRemove: "Remove git worktree",
  },
});
