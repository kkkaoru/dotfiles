// This TypeScript file is executed with Bun.
import type { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import path from "node:path";
import { DEFAULT_REQUEST_TIMEOUT_MS, LspClient, type LspTransport } from "./client.ts";
import { formatHoverResult, formatLocationsResult } from "./format.ts";
import { resolveServerForFile, type ResolvedServer } from "./servers.ts";

export type LspOperation = "goToDefinition" | "findReferences" | "goToImplementation" | "hover";

export interface LspQueryInput {
  readonly operation: LspOperation;
  readonly path: string;
  readonly line: number;
  readonly character: number;
}

export type TransportFactory = (server: ResolvedServer, cwd: string) => LspTransport;

export interface LspManagerOptions {
  readonly createTransport?: TransportFactory;
  readonly resolveServer?: (filePath: string) => ResolvedServer | undefined;
  readonly timeoutMs?: number;
}

export function spawnStdioTransport(server: ResolvedServer, cwd: string): LspTransport {
  const child = spawn(server.command, [...server.args], {
    cwd,
    stdio: ["pipe", "pipe", "ignore"],
  });
  return {
    write: (chunk) => {
      child.stdin.write(chunk);
    },
    onData: (handler) => {
      child.stdout.on("data", (data: Buffer) => handler(data));
    },
    onExit: (handler) => {
      child.once("exit", handler);
      child.once("error", handler);
    },
    close: () => {
      child.kill();
    },
  };
}

function methodForOperation(operation: LspOperation): string {
  if (operation === "goToDefinition") {
    return "textDocument/definition";
  }
  if (operation === "findReferences") {
    return "textDocument/references";
  }
  if (operation === "goToImplementation") {
    return "textDocument/implementation";
  }
  return "textDocument/hover";
}

/** Manages lazy per-(server, workspace) LSP client instances and executes model queries. */
export class LspHostManager {
  readonly #clients = new Map<string, LspClient>();
  readonly #createTransport: TransportFactory;
  readonly #resolveServer: (filePath: string) => ResolvedServer | undefined;
  readonly #timeoutMs: number;

  constructor(options: LspManagerOptions = {}) {
    this.#createTransport = options.createTransport ?? spawnStdioTransport;
    this.#resolveServer = options.resolveServer ?? resolveServerForFile;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  async query(cwd: string, input: LspQueryInput, signal?: AbortSignal): Promise<string> {
    const absolutePath = path.isAbsolute(input.path)
      ? path.resolve(input.path)
      : path.resolve(cwd, input.path);
    const server = this.#resolveServer(absolutePath);
    if (server === undefined) {
      throw new Error(
        `No installed language server found for "${input.path}". Install e.g. typescript-language-server, basedpyright-langserver, rust-analyzer, or gopls.`,
      );
    }
    const client = this.#clientFor(server, cwd);
    await client.ensureInitialized(cwd, signal);
    const uri = client.syncDocument(absolutePath, server.languageId);
    const position = {
      line: Math.max(0, Math.floor(input.line) - 1),
      character: Math.max(0, Math.floor(input.character) - 1),
    };
    const params =
      input.operation === "findReferences"
        ? { textDocument: { uri }, position, context: { includeDeclaration: true } }
        : { textDocument: { uri }, position };
    const result = await client.request(methodForOperation(input.operation), params, signal);
    return input.operation === "hover"
      ? formatHoverResult(result)
      : formatLocationsResult(result, cwd);
  }

  shutdown(): void {
    for (const client of this.#clients.values()) {
      client.close();
    }
    this.#clients.clear();
  }

  #clientFor(server: ResolvedServer, cwd: string): LspClient {
    const key = `${server.id}:${path.resolve(cwd)}`;
    const existing = this.#clients.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const client = new LspClient(this.#createTransport(server, cwd), this.#timeoutMs);
    this.#clients.set(key, client);
    return client;
  }
}
