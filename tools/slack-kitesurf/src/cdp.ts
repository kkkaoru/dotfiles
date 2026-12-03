/**
 * A minimal Chrome DevTools Protocol client: one WebSocket, request ids, flat sessions. Kitesurf
 * speaks CDP over `/devtools/browser`, so this is all a client needs; it keeps the tool free of a
 * Puppeteer dependency.
 */
export interface WebSocketLike {
  addEventListener(type: string, handler: (event: unknown) => void): void;
  close(): void;
  send(data: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface CdpEvent {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId: string | undefined;
}

export class CdpError extends Error {
  override readonly name = "CdpError";

  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
  ) {
    super(`${method}: ${message}`);
  }
}

interface Pending {
  readonly reject: (error: Error) => void;
  readonly resolve: (value: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface Frame {
  error?: { code?: number; message?: string };
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  sessionId?: string;
}

const defaultFactory: WebSocketFactory = (url) => new WebSocket(url) as unknown as WebSocketLike;

export class CdpClient {
  readonly #listeners = new Map<string, Set<(event: CdpEvent) => void>>();
  #nextId = 1;
  readonly #pending = new Map<number, Pending>();
  readonly #socket: WebSocketLike;
  readonly #timeoutMs: number;
  #closed = false;

  private constructor(socket: WebSocketLike, timeoutMs: number) {
    this.#socket = socket;
    this.#timeoutMs = timeoutMs;
    socket.addEventListener("message", (event) => {
      this.#receive((event as { data?: unknown }).data);
    });
    socket.addEventListener("close", () => {
      this.#fail(new CdpError("close", 0, "the CDP connection closed"));
    });
  }

  static async connect(
    url: string,
    options: { readonly factory?: WebSocketFactory; readonly timeoutMs?: number } = {},
  ): Promise<CdpClient> {
    const factory = options.factory ?? defaultFactory;
    const socket = factory(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new CdpError("connect", 0, `no CDP handshake from ${url}`));
      }, options.timeoutMs ?? 15_000);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new CdpError("connect", 0, `cannot reach ${url}; is the kitesurf engine running?`));
      });
    });
    return new CdpClient(socket, options.timeoutMs ?? 30_000);
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    if (this.#closed) {
      return Promise.reject(new CdpError(method, 0, "the CDP connection is closed"));
    }
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new CdpError(method, 0, `no answer within ${String(this.#timeoutMs)}ms`));
      }, this.#timeoutMs);
      this.#pending.set(id, {
        reject,
        resolve: (value) => {
          resolve(value as T);
        },
        timer,
      });
      this.#socket.send(
        JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }),
      );
    });
  }

  on(method: string, handler: (event: CdpEvent) => void): () => void {
    const set = this.#listeners.get(method) ?? new Set();
    set.add(handler);
    this.#listeners.set(method, set);
    return () => {
      set.delete(handler);
    };
  }

  async once(
    method: string,
    options: { readonly predicate?: (event: CdpEvent) => boolean; readonly timeoutMs?: number } = {},
  ): Promise<CdpEvent> {
    const timeoutMs = options.timeoutMs ?? this.#timeoutMs;
    return new Promise<CdpEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new CdpError(method, 0, `event ${method} did not arrive within ${String(timeoutMs)}ms`));
      }, timeoutMs);
      const off = this.on(method, (event) => {
        if (options.predicate !== undefined && !options.predicate(event)) {
          return;
        }
        clearTimeout(timer);
        off();
        resolve(event);
      });
    });
  }

  close(): void {
    this.#closed = true;
    this.#fail(new CdpError("close", 0, "the CDP connection closed"));
    try {
      this.#socket.close();
    } catch {
      // A socket the peer already dropped is closed enough.
    }
  }

  #receive(raw: unknown): void {
    if (typeof raw !== "string") {
      return;
    }
    let frame: Frame;
    try {
      frame = JSON.parse(raw) as Frame;
    } catch {
      return;
    }
    if (typeof frame.id === "number") {
      const pending = this.#pending.get(frame.id);
      if (pending === undefined) {
        return;
      }
      this.#pending.delete(frame.id);
      clearTimeout(pending.timer);
      if (frame.error !== undefined) {
        pending.reject(
          new CdpError(
            `cdp#${String(frame.id)}`,
            frame.error.code ?? 0,
            frame.error.message ?? "CDP error",
          ),
        );
        return;
      }
      pending.resolve(frame.result ?? {});
      return;
    }
    if (typeof frame.method !== "string") {
      return;
    }
    const event: CdpEvent = {
      method: frame.method,
      params: frame.params ?? {},
      sessionId: frame.sessionId,
    };
    for (const handler of this.#listeners.get(frame.method) ?? []) {
      handler(event);
    }
  }

  #fail(error: Error): void {
    this.#closed = true;
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }
}
