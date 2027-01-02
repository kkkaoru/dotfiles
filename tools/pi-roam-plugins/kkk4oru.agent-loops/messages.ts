import { agentLoopsPlugin } from "./plugin.ts";
export const messages = agentLoopsPlugin.messages({
  en: {
    app: "Pi Roam Agent Loops",
    title: "Pi Roam Integration",
    subtitle: "Goals, loops, and timelines backed by pi-durable",
    history: "Pi Roam interaction history",
    loading: "Loading Pi Roam integration state…",
    error: "Could not load Pi Roam state",
  },
});
