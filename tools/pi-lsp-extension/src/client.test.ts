// This TypeScript file is executed with Bun.
import type { Buffer } from "node:buffer";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { LspClient, type LspTransport } from "./client.ts";
import { encodeLspFrame, LspFrameDecoder } from "./framing.ts";
import { LspHostManager, spawnStdioTransport } from "./manager.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface MockTransportBundle {
  readonly transport: LspTransport;
  readonly received: unknown[];
  readonly pushIncoming: (frame: unknown) => void;
  readonly emitExit: () => void;
  readonly isClosed: () => boolean;
}

function createMockTransport(
  respond: (message: Record<string, unknown>) => unknown,
): MockTransportBundle {
  const decoder = new LspFrameDecoder();
  const received: unknown[] = [];
  let dataHandler: ((chunk: Buffer) => void) | undefined;
  let exitHandler: (() => void) | undefined;
  let closed = false;

  const transport: LspTransport = {
    write: (chunk) => {
      for (const frame of decoder.push(chunk)) {
        received.push(frame);
        if (typeof frame === "object" && frame !== null && "id" in frame) {
          const reply = respond(frame);
          if (reply !== undefined) {
            dataHandler?.(encodeLspFrame(reply));
          }
        }
      }
    },
    onData: (handler) => {
      dataHandler = handler;
    },
    onExit: (handler) => {
      exitHandler = handler;
    },
    close: () => {
      closed = true;
    },
  };

  return {
    transport,
    received,
    pushIncoming: (frame) => dataHandler?.(encodeLspFrame(frame)),
    emitExit: () => exitHandler?.(),
    isClosed: () => closed,
  };
}

it("runs initialize, didOpen/didChange sync, definition, references, implementation, and hover", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "pi-lsp-client-"));
  tempDirs.push(root);
  const filePath = path.join(root, "app.ts");
  writeFileSync(filePath, "export const answer = 42;\n");
  const fileUri = pathToFileURL(filePath).href;

  const mock = createMockTransport((message) => {
    const { id, method } = message;
    if (method === "initialize") {
      return { jsonrpc: "2.0", id, result: { capabilities: {} } };
    }
    if (method === "textDocument/hover") {
      return { jsonrpc: "2.0", id, result: { contents: { value: "const answer: 42" } } };
    }
    return {
      jsonrpc: "2.0",
      id,
      result: [{ uri: fileUri, range: { start: { line: 0, character: 13 } } }],
    };
  });

  const manager = new LspHostManager({
    createTransport: () => mock.transport,
    resolveServer: () => ({
      id: "typescript",
      languageId: "typescript",
      command: "typescript-language-server",
      args: ["--stdio"],
    }),
  });

  expect(
    await manager.query(root, {
      operation: "goToDefinition",
      path: "app.ts",
      line: 1,
      character: 14,
    }),
  ).toBe("app.ts:1:14");
  expect(
    await manager.query(root, {
      operation: "findReferences",
      path: filePath,
      line: 1,
      character: 14,
    }),
  ).toBe("app.ts:1:14");

  // Touching mtime triggers didChange on the next query.
  const future = new Date(Date.now() + 5000);
  utimesSync(filePath, future, future);
  expect(
    await manager.query(root, {
      operation: "goToImplementation",
      path: "app.ts",
      line: 1,
      character: 14,
    }),
  ).toBe("app.ts:1:14");
  expect(
    await manager.query(root, { operation: "hover", path: "app.ts", line: 1, character: 14 }),
  ).toBe("const answer: 42");

  const methods = mock.received.map((frame) => (frame as { readonly method?: string }).method);
  expect(methods).toContain("initialize");
  expect(methods).toContain("initialized");
  expect(methods).toContain("textDocument/didOpen");
  expect(methods).toContain("textDocument/didChange");

  manager.shutdown();
  expect(mock.isClosed()).toBe(true);
});

it("handles missing servers and JSON-RPC error responses", async () => {
  const noServer = new LspHostManager({ resolveServer: () => undefined });
  await expect(
    noServer.query(tmpdir(), { operation: "hover", path: "README.md", line: 1, character: 1 }),
  ).rejects.toThrow(/No installed language server/u);

  const errorMock = createMockTransport((message) => ({
    jsonrpc: "2.0",
    id: message["id"],
    error:
      message["method"] === "unnamed"
        ? { code: -1 }
        : { code: -32601, message: "Method not found" },
  }));
  const errorClient = new LspClient(errorMock.transport);
  errorMock.pushIncoming({ jsonrpc: "2.0", method: "window/logMessage", params: {} });
  errorMock.pushIncoming({ jsonrpc: "2.0", id: 999, result: null });
  await expect(errorClient.request("unknown/method", {})).rejects.toThrow("Method not found");
  await expect(errorClient.request("unnamed", {})).rejects.toThrow("LSP request failed");
});

it("handles request timeouts, aborts, unexpected exits, and closed clients", async () => {
  const silentMock = createMockTransport(() => undefined);
  const timeoutClient = new LspClient(silentMock.transport, 20);
  await expect(timeoutClient.request("textDocument/hover", {})).rejects.toThrow(/timed out/u);

  const abortController = new globalThis.AbortController();
  const abortPromise = timeoutClient.request("textDocument/hover", {}, abortController.signal);
  abortController.abort();
  await expect(abortPromise).rejects.toThrow(/aborted/u);

  const exitPromise = timeoutClient.request("textDocument/hover", {});
  silentMock.emitExit();
  await expect(exitPromise).rejects.toThrow(/exited unexpectedly/u);

  timeoutClient.close();
  timeoutClient.close();
  await expect(timeoutClient.request("textDocument/hover", {})).rejects.toThrow(/closed/u);
});

it("communicates end-to-end over a real stdio child process transport", async () => {
  const echoScript = [
    "let buf = Buffer.alloc(0);",
    "process.stdin.on('data', (chunk) => {",
    "  buf = Buffer.concat([buf, chunk]);",
    String.raw`  const idx = buf.indexOf('\r\n\r\n');`,
    "  if (idx === -1) return;",
    "  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } });",
    String.raw`  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);`,
    "});",
  ].join(" ");
  const transport = spawnStdioTransport(
    { id: "echo", languageId: "typescript", command: process.execPath, args: ["-e", echoScript] },
    tmpdir(),
  );
  const client = new LspClient(transport, 5000);
  try {
    expect(await client.request("initialize", {})).toStrictEqual({ ok: true });
  } finally {
    client.close();
  }
});
