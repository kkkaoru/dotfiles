// This TypeScript file is executed with Bun.
import { accessSync, constants } from "node:fs";
import path from "node:path";
import process from "node:process";

export interface ServerSpec {
  readonly id: string;
  readonly languageId: string;
  readonly extensions: readonly string[];
  readonly candidates: readonly {
    readonly command: string;
    readonly args: readonly string[];
  }[];
}

export interface ResolvedServer {
  readonly id: string;
  readonly languageId: string;
  readonly command: string;
  readonly args: readonly string[];
}

export const BUILTIN_SERVERS: readonly ServerSpec[] = [
  {
    id: "typescript",
    languageId: "typescript",
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    candidates: [{ command: "typescript-language-server", args: ["--stdio"] }],
  },
  {
    id: "python",
    languageId: "python",
    extensions: [".py", ".pyi"],
    candidates: [
      { command: "basedpyright-langserver", args: ["--stdio"] },
      { command: "pyright-langserver", args: ["--stdio"] },
    ],
  },
  {
    id: "rust",
    languageId: "rust",
    extensions: [".rs"],
    candidates: [{ command: "rust-analyzer", args: [] }],
  },
  {
    id: "go",
    languageId: "go",
    extensions: [".go"],
    candidates: [{ command: "gopls", args: [] }],
  },
  {
    id: "swift",
    languageId: "swift",
    extensions: [".swift"],
    candidates: [{ command: "sourcekit-lsp", args: [] }],
  },
];

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Searches `PATH` directories for an executable matching `command`. */
export function findBinaryOnPath(command: string, pathEnv: string | undefined): string | undefined {
  if (pathEnv === undefined || pathEnv.length === 0) {
    return undefined;
  }
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir.length > 0) {
      const candidate = path.join(dir, command);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

/** Resolves the matching installed language server for `filePath`, or undefined when none is available. */
export function resolveServerForFile(
  filePath: string,
  lookup: (command: string) => string | undefined = (command) =>
    findBinaryOnPath(command, process.env["PATH"]),
): ResolvedServer | undefined {
  const ext = path.extname(filePath).toLowerCase();
  const spec = BUILTIN_SERVERS.find((entry) => entry.extensions.includes(ext));
  if (spec === undefined) {
    return undefined;
  }
  for (const candidate of spec.candidates) {
    const resolved = lookup(candidate.command);
    if (resolved !== undefined) {
      return {
        id: spec.id,
        languageId: spec.languageId,
        command: resolved,
        args: candidate.args,
      };
    }
  }
  return undefined;
}
