import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, appView } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { AgentLoopsApp, STATE_PATH } from "./contract.ts";
import { messages } from "./messages.ts";

type IntegrationState = {
  integration?: { plugin?: string; durable?: boolean; version?: string; status?: string };
  state?: { events?: Array<{ id: string; at: number; conversation: string; kind: string; action: string; detail: string }>; updatedAt?: number };
};

function AgentLoopsAppView() {
  const [data, setData] = useState<IntegrationState | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(STATE_PATH).then((r) => r.json()).then(setData).catch((e) => setError(String(e)));
  }, []);
  const events = data?.state?.events ?? [];
  return (
    <div style={{ height: "100%", overflow: "auto", background: "#282a36", color: "#f8f8f2", fontFamily: "system-ui", padding: 20 }}>
      <h1 style={{ marginTop: 0 }}>Pi Roam Integration</h1>
      <p style={{ color: "#b8bad0" }}>Goals, loops, and timelines backed by pi-durable</p>
      {error && <div style={{ color: "#ff5555" }}>{error}</div>}
      {!data && !error && <div>Loading Pi Roam integration state…</div>}
      {data && (
        <>
          <section style={{ display: "flex", gap: 12, marginBottom: 20, flexWrap: "wrap" }}>
            <div style={{ padding: "10px 14px", border: "1px solid #44475a", borderRadius: 6, background: "#2f3140" }}>
              <div style={{ fontSize: 12, color: "#8be9fd" }}>Plugin</div>
              <strong>{data.integration?.plugin ?? "kkk4oru.agent-loops"}</strong>
            </div>
            <div style={{ padding: "10px 14px", border: "1px solid #44475a", borderRadius: 6, background: "#2f3140" }}>
              <div style={{ fontSize: 12, color: "#50fa7b" }}>pi-durable</div>
              <strong>{data.integration?.durable ? "active" : "unknown"}</strong>
            </div>
            <div style={{ padding: "10px 14px", border: "1px solid #44475a", borderRadius: 6, background: "#2f3140" }}>
              <div style={{ fontSize: 12, color: "#f1fa8c" }}>Status</div>
              <strong>{data.integration?.status ?? "ready"} · v{data.integration?.version ?? "0.1.0"}</strong>
            </div>
          </section>
          <h2 style={{ marginBottom: 8 }}>Pi Roam interaction history</h2>
          {events.length === 0 ? <div>No interactions recorded yet.</div> : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "left", color: "#bd93f9" }}>
                  <th style={{ padding: "6px 8px", borderBottom: "1px solid #44475a" }}>Time</th>
                  <th style={{ padding: "6px 8px", borderBottom: "1px solid #44475a" }}>Kind</th>
                  <th style={{ padding: "6px 8px", borderBottom: "1px solid #44475a" }}>Action</th>
                  <th style={{ padding: "6px 8px", borderBottom: "1px solid #44475a" }}>Detail</th>
                  <th style={{ padding: "6px 8px", borderBottom: "1px solid #44475a" }}>Conversation</th>
                </tr>
              </thead>
              <tbody>
                {events.slice().reverse().map((ev) => (
                  <tr key={ev.id}>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid #333545", whiteSpace: "nowrap" }}>{ev.at ? new Date(ev.at).toLocaleString() : "bootstrap"}</td>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid #333545" }}>{ev.kind}</td>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid #333545" }}>{ev.action}</td>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid #333545" }}>{ev.detail}</td>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid #333545", color: "#b8bad0", fontFamily: "monospace", fontSize: 11 }}>{ev.conversation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}

export default defineFacet((_host, self) => {
  appView(self, { id: AgentLoopsApp, title: messages.message("app"), icon: BuildIcon, component: AgentLoopsAppView });
  self.contribute(Translations, messages.translations);
});
