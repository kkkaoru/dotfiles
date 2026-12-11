// This TypeScript file is executed with Bun.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import lspExtension, { registerLspExtension, type LspExtensionHost } from "./index.ts";
import { encodeLspFrame, LspFrameDecoder } from "./src/framing.ts";
import type { LspTransport } from "./src/client.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("registers the deferred parallel lsp tool and shuts down servers on session_shutdown", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "pi-lsp-ext-"));
  tempDirs.push(root);
  writeFileSync(path.join(root, "index.ts"), "export const hello = 'world';\n");

  let registeredTool:
    | {
        readonly name: string;
        readonly exposure?: string;
        readonly executionMode?: string;
        readonly execute: (
          id: string,
          params: { operation: "hover"; path: string; line: number; character: number },
          signal: undefined,
          onUpdate: undefined,
          ctx: { cwd: string },
        ) => Promise<{ readonly content: readonly { readonly text: string }[] }>;
      }
    | undefined;
  let onShutdown: (() => void) | undefined;
  let closed = false;

  const host = {
    registerTool: (tool: typeof registeredTool) => {
      registeredTool = tool;
    },
    on: (name: string, handler: () => void) => {
      if (name === "session_shutdown") {
        onShutdown = handler;
      }
      return () => {};
    },
  } as unknown as LspExtensionHost;

  const decoder = new LspFrameDecoder();
  let onData: ((chunk: Buffer) => void) | undefined;
  const transport: LspTransport = {
    write: (chunk) => {
      for (const frame of decoder.push(chunk)) {
        if (typeof frame === "object" && frame !== null && "id" in frame) {
          const { id, method } = frame as { readonly id: number; readonly method: string };
          const result =
            method === "initialize" ? {} : { contents: { value: "const hello: 'world'" } };
          onData?.(encodeLspFrame({ jsonrpc: "2.0", id, result }));
        }
      }
    },
    onData: (handler) => {
      onData = handler;
    },
    onExit: vi.fn(),
    close: () => {
      closed = true;
    },
  };

  registerLspExtension(host, {
    createTransport: () => transport,
    resolveServer: () => ({
      id: "typescript",
      languageId: "typescript",
      command: "typescript-language-server",
      args: ["--stdio"],
    }),
  });

  expect(registeredTool?.name).toBe("lsp");
  expect(registeredTool?.exposure).toBe("deferred");
  expect(registeredTool?.executionMode).toBe("parallel");

  const result = await registeredTool?.execute(
    "call-1",
    { operation: "hover", path: "index.ts", line: 1, character: 14 },
    undefined,
    undefined,
    { cwd: root },
  );
  expect(result?.content[0]?.text).toBe("const hello: 'world'");

  onShutdown?.();
  expect(closed).toBe(true);
});

it("wires the default extension export cleanly", () => {
  const registerTool = vi.fn();
  const on = vi.fn(() => () => {});
  lspExtension({ registerTool, on } as unknown as Parameters<typeof lspExtension>[0]);
  expect(registerTool).toHaveBeenCalledTimes(1);
  expect(on).toHaveBeenCalledWith("session_shutdown", expect.any(Function));
});
