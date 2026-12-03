/**
 * Test doubles for the two boundaries this tool crosses: a kitesurf CDP socket and the Slack Web
 * API. Both are scripted by the test, so no test needs a browser or a network.
 */
import type { CdpLike } from "./login.ts";
import type { FetchLike } from "./slack.ts";

export interface CdpCall {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId: string | undefined;
}

export interface FakeCdpOptions {
  /** Answer a `Runtime.evaluate` from its expression. Return `undefined` for the default `{}`. */
  readonly evaluate?: (expression: string) => unknown;
  readonly responses?: Readonly<Record<string, unknown>>;
}

export class FakeCdp implements CdpLike {
  readonly calls: CdpCall[] = [];
  readonly #options: FakeCdpOptions;

  constructor(options: FakeCdpOptions = {}) {
    this.#options = options;
  }

  async send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    this.calls.push({ method, params, sessionId });
    if (method === "Runtime.evaluate") {
      const value = this.#options.evaluate?.(String(params["expression"] ?? "")) ?? {};
      return { result: { value } } as T;
    }
    const scripted = this.#options.responses?.[method];
    if (scripted !== undefined) {
      return scripted as T;
    }
    return {} as T;
  }

  methods(): readonly string[] {
    return this.calls.map((call) => call.method);
  }
}

export interface FakeResponse {
  readonly body?: unknown;
  readonly ok?: boolean;
  readonly status?: number;
}

/** Records every request and answers by method name taken from the URL path. */
export class FakeSlack {
  readonly requests: { body: string; headers: Record<string, string>; url: string }[] = [];
  readonly #responses: Map<string, FakeResponse>;

  constructor(responses: Readonly<Record<string, FakeResponse>> = {}) {
    this.#responses = new Map(Object.entries(responses));
  }

  readonly fetch: FetchLike = async (url, init) => {
    const headers = Object.fromEntries(
      Object.entries(init.headers ?? {}).map(([key, value]) => [key, String(value)]),
    );
    this.requests.push({ body: String(init.body ?? ""), headers, url });
    const method = url.split("/").pop() ?? "";
    const scripted = this.#responses.get(method) ?? { body: { ok: true } };
    const status = scripted.status ?? 200;
    const ok = scripted.ok ?? (status >= 200 && status < 300);
    return {
      json: () => Promise.resolve(scripted.body ?? { ok: true }),
      ok,
      status,
    } as Response;
  };
}

export const flush = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
