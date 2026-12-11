// This TypeScript file is executed with Bun.
import type { Buffer } from "node:buffer";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { pathToFileURL } from "node:url";
import { encodeLspFrame, LspFrameDecoder } from "./framing.ts";

export interface LspTransport {
  readonly write: (chunk: Buffer) => void;
  readonly onData: (handler: (chunk: Buffer) => void) => void;
  readonly onExit: (handler: () => void) => void;
  readonly close: () => void;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
}

interface OpenedDocument {
  readonly version: number;
  readonly mtimeMs: number;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Single stdio LSP server connection with lazy initialization and document version tracking. */
export class LspClient {
  readonly #transport: LspTransport;
  readonly #decoder = new LspFrameDecoder();
  readonly #pending = new Map<number, PendingRequest>();
  readonly #opened = new Map<string, OpenedDocument>();
  readonly #timeoutMs: number;
  #nextId = 1;
  #initialized = false;
  #closed = false;

  constructor(transport: LspTransport, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
    this.#transport = transport;
    this.#timeoutMs = timeoutMs;
    this.#transport.onData((chunk) => this.#handleChunk(chunk));
    this.#transport.onExit(() => this.#failAll("Language server exited unexpectedly."));
  }

  async ensureInitialized(cwd: string, signal?: AbortSignal): Promise<void> {
    if (this.#initialized) {
      return;
    }
    const rootUri = pathToFileURL(path.resolve(cwd)).href;
    await this.request(
      "initialize",
      {
        processId: null,
        rootUri,
        capabilities: {
          textDocument: {
            hover: { contentFormat: ["markdown", "plaintext"] },
            definition: { linkSupport: true },
            implementation: { linkSupport: true },
            references: {},
          },
        },
      },
      signal,
    );
    this.notify("initialized", {});
    this.#initialized = true;
  }

  syncDocument(absolutePath: string, languageId: string): string {
    const uri = pathToFileURL(absolutePath).href;
    const { mtimeMs } = statSync(absolutePath);
    const existing = this.#opened.get(uri);
    if (existing?.mtimeMs === mtimeMs) {
      return uri;
    }
    const text = readFileSync(absolutePath, "utf8");
    if (existing === undefined) {
      this.#opened.set(uri, { version: 1, mtimeMs });
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text },
      });
    } else {
      const nextVersion = existing.version + 1;
      this.#opened.set(uri, { version: nextVersion, mtimeMs });
      this.notify("textDocument/didChange", {
        textDocument: { uri, version: nextVersion },
        contentChanges: [{ text }],
      });
    }
    return uri;
  }

  notify(method: string, params: unknown): void {
    this.#transport.write(encodeLspFrame({ jsonrpc: "2.0", method, params }));
  }

  request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.#closed) {
      return Promise.reject(new Error("Language server connection is closed."));
    }
    const id = this.#nextId;
    this.#nextId += 1;
    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        rejectPromise(
          new Error(`LSP request "${method}" timed out after ${String(this.#timeoutMs)}ms.`),
        );
      }, this.#timeoutMs);
      const onAbort = (): void => {
        clearTimeout(timer);
        this.#pending.delete(id);
        rejectPromise(new Error(`LSP request "${method}" aborted.`));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolvePromise(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          rejectPromise(error);
        },
      });
      this.#transport.write(encodeLspFrame({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#failAll("Language server closed.");
    this.#transport.close();
  }

  #handleChunk(chunk: Buffer): void {
    for (const frame of this.#decoder.push(chunk)) {
      if (isRecord(frame) && typeof frame["id"] === "number") {
        const entry = this.#pending.get(frame["id"]);
        if (entry !== undefined) {
          this.#pending.delete(frame["id"]);
          this.#settle(entry, frame);
        }
      }
    }
  }

  #settle(entry: PendingRequest, frame: Record<string, unknown>): void {
    if (isRecord(frame["error"])) {
      const message =
        typeof frame["error"]["message"] === "string"
          ? frame["error"]["message"]
          : "LSP request failed";
      entry.reject(new Error(message));
      return;
    }
    entry.resolve(frame["result"]);
  }

  #failAll(message: string): void {
    for (const entry of this.#pending.values()) {
      entry.reject(new Error(message));
    }
    this.#pending.clear();
  }
}
