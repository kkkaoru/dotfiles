/** Runs with bun. Narrow context views that keep orchestration testable. */

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { ModelIdentity } from "./config.ts";

export interface SessionView {
  sessionManager: {
    getSessionId: () => string;
    getBranch: () => SessionEntry[];
  };
  model: ModelIdentity | undefined;
}

export interface CommandView extends SessionView {
  ui: {
    notify: (message: string, level?: "info" | "warning" | "error") => void;
  };
}
