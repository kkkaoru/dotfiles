import { arr, int, method, obj, str } from "@earendil-works/pi-roam/v1";
import { agentLoopsPlugin } from "./plugin.ts";

export const EventSchema = obj({ id: str(), at: int(), conversation: str(), kind: str(), action: str(), detail: str() });
export const StateSchema = obj({ events: arr(EventSchema), updatedAt: int() });
export const AgentLoopsStore = agentLoopsPlugin.local("store", {
  version: 1,
  params: {},
  members: {
    record: method(EventSchema),
  },
});
