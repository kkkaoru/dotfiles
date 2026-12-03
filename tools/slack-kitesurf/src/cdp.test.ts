import { describe, expect, test, vi } from "vitest";
import { CdpClient, CdpError, type WebSocketLike } from "./cdp.ts";

class FakeSocket implements WebSocketLike {
  readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  readonly sent: string[] = [];
  closed = false;

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  close(): void {
    this.closed = true;
    this.emit("close", {});
  }

  emit(type: string, event: unknown): void {
    for (const handler of this.listeners.get(type) ?? []) {
      handler(event);
    }
  }

  reply(frame: unknown): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  lastSent(): { id: number; method: string; params: Record<string, unknown>; sessionId?: string } {
    return JSON.parse(this.sent[this.sent.length - 1] ?? "{}") as {
      id: number;
      method: string;
      params: Record<string, unknown>;
      sessionId?: string;
    };
  }
}

async function connected(): Promise<{ client: CdpClient; socket: FakeSocket }> {
  const socket = new FakeSocket();
  const connecting = CdpClient.connect("ws://engine/devtools/browser", { factory: () => socket });
  socket.emit("open", {});
  return { client: await connecting, socket };
}

describe("CdpClient", () => {
  test("correlates a reply with its request", async () => {
    const { client, socket } = await connected();
    const answer = client.send<{ targetId: string }>("Target.createTarget", { url: "https://acme.slack.com" });
    const frame = socket.lastSent();
    expect(frame.method).toBe("Target.createTarget");
    expect(frame.params).toEqual({ url: "https://acme.slack.com" });
    socket.reply({ id: frame.id, result: { targetId: "t1" } });
    await expect(answer).resolves.toEqual({ targetId: "t1" });
    client.close();
  });

  test("passes a session id through", async () => {
    const { client, socket } = await connected();
    const answer = client.send("Page.enable", {}, "s1");
    expect(socket.lastSent().sessionId).toBe("s1");
    socket.reply({ id: socket.lastSent().id, result: {} });
    await answer;
    client.close();
  });

  test("rejects with the CDP error frame", async () => {
    const { client, socket } = await connected();
    const answer = client.send("Page.navigate", {});
    socket.reply({ error: { code: -32000, message: "no such target" }, id: socket.lastSent().id });
    await expect(answer).rejects.toThrow(/no such target/);
    client.close();
  });

  test("delivers events to every listener and stops after unsubscribe", async () => {
    const { client, socket } = await connected();
    const seen: string[] = [];
    const off = client.on("Page.loadEventFired", (event) => {
      seen.push(`${event.method}:${String(event.sessionId)}`);
    });
    socket.reply({ method: "Page.loadEventFired", params: {}, sessionId: "s1" });
    off();
    socket.reply({ method: "Page.loadEventFired", params: {}, sessionId: "s1" });
    expect(seen).toEqual(["Page.loadEventFired:s1"]);
    client.close();
  });

  test("resolves once() on the matching event", async () => {
    const { client, socket } = await connected();
    const waiting = client.once("Page.frameNavigated", { predicate: (event) => event.params["url"] === "ok" });
    socket.reply({ method: "Page.frameNavigated", params: { url: "no" } });
    socket.reply({ method: "Page.frameNavigated", params: { url: "ok" } });
    await expect(waiting).resolves.toMatchObject({ params: { url: "ok" } });
    client.close();
  });

  test("times out a request the engine never answers", async () => {
    const socket = new FakeSocket();
    const connecting = CdpClient.connect("ws://engine/devtools/browser", { factory: () => socket, timeoutMs: 20 });
    socket.emit("open", {});
    const client = await connecting;
    await expect(client.send("Page.navigate", {})).rejects.toThrow(/no answer within 20ms/);
    client.close();
  });

  test("times out once() when the event never arrives", async () => {
    const { client } = await connected();
    await expect(client.once("Page.loadEventFired", { timeoutMs: 20 })).rejects.toThrow(CdpError);
    client.close();
  });

  test("fails pending work when the socket closes, and refuses new work", async () => {
    const { client, socket } = await connected();
    const pending = client.send("Page.navigate", {});
    socket.emit("close", {});
    await expect(pending).rejects.toThrow(/closed/);
    await expect(client.send("Page.navigate", {})).rejects.toThrow(/closed/);
  });

  test("ignores frames it cannot read", async () => {
    const { client, socket } = await connected();
    const seen: string[] = [];
    client.on("Page.loadEventFired", (event) => {
      seen.push(event.method);
    });
    socket.emit("message", { data: "not json" });
    socket.emit("message", { data: Buffer.from("binary") });
    socket.reply({ id: 999, result: {} });
    socket.reply({ params: {} });
    expect(seen).toEqual([]);
    client.close();
  });

  test("rejects when the engine never answers the handshake", async () => {
    const socket = new FakeSocket();
    await expect(
      CdpClient.connect("ws://engine/devtools/browser", { factory: () => socket, timeoutMs: 20 }),
    ).rejects.toThrow(/no CDP handshake/);
  });

  test("rejects when the socket errors", async () => {
    const socket = new FakeSocket();
    const connecting = CdpClient.connect("ws://engine/devtools/browser", { factory: () => socket, timeoutMs: 200 });
    socket.emit("error", {});
    await expect(connecting).rejects.toThrow(/is the kitesurf engine running/);
  });

  test("survives closing twice", async () => {
    const { client } = await connected();
    client.close();
    expect(() => {
      client.close();
    }).not.toThrow();
  });

  test("uses the platform WebSocket by default", async () => {
    const created: string[] = [];
    vi.stubGlobal(
      "WebSocket",
      class extends FakeSocket {
        constructor(url: string) {
          super();
          created.push(url);
        }
      },
    );
    const connecting = CdpClient.connect("ws://engine/devtools/browser", { timeoutMs: 20 });
    expect(created).toEqual(["ws://engine/devtools/browser"]);
    await expect(connecting).rejects.toThrow(/no CDP handshake/);
    vi.unstubAllGlobals();
  });
});
