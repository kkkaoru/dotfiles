// This TypeScript file is executed with Bun.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { LspHostManager, type LspManagerOptions } from "./src/manager.ts";

const LspSchema = Type.Object({
  operation: Type.Union([
    Type.Literal("goToDefinition"),
    Type.Literal("findReferences"),
    Type.Literal("goToImplementation"),
    Type.Literal("hover"),
  ]),
  path: Type.String({ description: "File path (relative to cwd or absolute)." }),
  line: Type.Integer({ minimum: 1, description: "1-based line number." }),
  character: Type.Integer({ minimum: 1, description: "1-based UTF-16 column number." }),
});

export type LspExtensionHost = Pick<ExtensionAPI, "on" | "registerTool">;

/**
 * Registers the `lsp` code navigation tool ported from deepseek-harness (`tool-lsp` + `lsp-stdio`).
 * Registered with `exposure: "deferred"` and `executionMode: "parallel"` so it adds zero schema
 * overhead on normal turns until discovered via Pi's built-in `tool_search`.
 */
export function registerLspExtension(
  pi: LspExtensionHost,
  options: LspManagerOptions = {},
): LspHostManager {
  const manager = new LspHostManager(options);
  pi.registerTool({
    name: "lsp",
    label: "lsp",
    description:
      "Query a local stdio Language Server Protocol server for goToDefinition, findReferences, goToImplementation, or hover at a 1-based line and UTF-16 character.",
    exposure: "deferred",
    executionMode: "parallel",
    parameters: LspSchema,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const output = await manager.query(ctx.cwd, params, signal);
      return {
        content: [{ type: "text", text: output }],
        details: { operation: params.operation, path: params.path },
      };
    },
  });
  pi.on("session_shutdown", () => {
    manager.shutdown();
  });
  return manager;
}

export default function lspExtension(pi: ExtensionAPI): void {
  registerLspExtension(pi);
}
