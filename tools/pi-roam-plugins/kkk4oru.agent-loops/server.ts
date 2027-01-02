import { readFile, writeFile } from "node:fs/promises";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { AgentLoopsStore, StateSchema } from "./contract.server.ts";
import { STATE_PATH } from "./contract.ts";
import { agentLoopsPlugin } from "./plugin.ts";

const STATE_FILE = "/Users/kkk4oru/.config/pi/agent-loops-state.json";
const initialState = () => ({
  events: [{ id: "bootstrap", at: 0, conversation: "system", kind: "integration", action: "ready", detail: "Pi Roam native agent-loops plugin loaded with pi-durable" }],
  updatedAt: 0,
});
async function readState(): Promise<any> {
  try { return JSON.parse(await readFile(STATE_FILE, "utf8")); } catch { return initialState(); }
}
async function writeState(state: any): Promise<void> {
  await writeFile(STATE_FILE, JSON.stringify(state), "utf8");
}

const StateDoc = agentLoopsPlugin.document("state", {
  schema: StateSchema,
  version: 1,
  persist: true,
  checkpointWhen: () => true,
  initial: initialState,
});

export default defineFacet((host) => {
  host.serve(AgentLoopsStore, (_params, self) => {
    const state = self.document(StateDoc);
    return {
      record: async (event, ctx) => {
        await state.change((draft) => {
          draft.events = [...draft.events.slice(-199), event];
          draft.updatedAt = event.at;
        }, ctx);
        const mirror = await readState();
        mirror.events = [...(mirror.events ?? []).slice(-199), event];
        mirror.updatedAt = event.at;
        await writeState(mirror);
        return null;
      },
    };
  });
  contribute(host, agentLoopsPlugin.id("state-route"), (self) => {
    self.contribute(Http, {
      routes: {
        [`GET ${STATE_PATH}`]: {
          public: true,
          handler: async () => {
            const state = await readState();
            const body = new TextEncoder().encode(JSON.stringify({
              integration: { plugin: "kkk4oru.agent-loops", durable: true, version: "0.1.0", status: "ready" },
              state,
            }));
            return {
              kind: "bytes",
              mime: "application/json",
              size: body.byteLength,
              read: async (offset: number, length: number) => body.subarray(offset, offset + length),
            };
          },
        },
      },
    });
  });
});
