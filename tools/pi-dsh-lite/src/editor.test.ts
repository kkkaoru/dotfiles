/** Runs with bun. Tests for the DSH-compatible editor tool. */

import { Dirent, Stats } from "node:fs";
import type { NonSharedBuffer } from "node:buffer";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type EditorRegistrar, type EditorTool, registerEditor } from "./editor.ts";

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(),
  readFile: vi.fn(),
  readdir: vi.fn(),
  stat: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock("@earendil-works/pi-coding-agent", () => ({
  withFileMutationQueue: async (_path: string, task: () => Promise<string>): Promise<string> =>
    task(),
}));

function captureTool(): EditorTool {
  const tools: EditorTool[] = [];
  const pi: EditorRegistrar = {
    registerTool: (tool) => {
      tools.push(tool);
    },
  };
  registerEditor(pi);
  const [tool] = tools;
  if (!tool) {
    throw new Error("editor was not registered");
  }
  return tool;
}

function fakeStats(directory: boolean): Stats {
  const stats: Stats = Object.create(Stats.prototype);
  vi.spyOn(stats, "isDirectory").mockReturnValue(directory);
  return stats;
}

function fakeDirent(name: string, directory: boolean): Dirent<NonSharedBuffer> {
  const entry: Dirent<NonSharedBuffer> = Object.create(Dirent.prototype);
  Object.defineProperty(entry, "name", { value: name });
  vi.spyOn(entry, "isDirectory").mockReturnValue(directory);
  return entry;
}

async function run(
  tool: EditorTool,
  params: Parameters<EditorTool["execute"]>[1],
): Promise<string> {
  const result = await tool.execute("call-1", params, undefined, undefined, { cwd: "/work" });
  const [first] = result.content;
  if (first?.type !== "text") {
    throw new Error("expected text result");
  }
  return first.text;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("registerEditor", () => {
  it("registers an inactive editor tool", () => {
    const tool = captureTool();
    expect(tool.defaultActive).toBe(false);
  });
});

describe("editor view", () => {
  it("reads a file", async () => {
    vi.mocked(stat).mockResolvedValue(fakeStats(false));
    vi.mocked(readFile).mockResolvedValue("alpha\nbeta");
    const tool = captureTool();
    expect(await run(tool, { command: "view", path: "a.txt" })).toBe("alpha\nbeta");
    expect(readFile).toHaveBeenCalledWith("/work/a.txt", "utf8");
  });

  it("reads a numbered line range", async () => {
    vi.mocked(stat).mockResolvedValue(fakeStats(false));
    vi.mocked(readFile).mockResolvedValue("a\nb\nc\nd");
    const tool = captureTool();
    expect(await run(tool, { command: "view", path: "a.txt", view_range: [2, 3] })).toBe(
      "2\tb\n3\tc",
    );
  });

  it("clamps line ranges to the file", async () => {
    vi.mocked(stat).mockResolvedValue(fakeStats(false));
    vi.mocked(readFile).mockResolvedValue("a\nb");
    const tool = captureTool();
    expect(await run(tool, { command: "view", path: "a.txt", view_range: [0, 99] })).toBe(
      "1\ta\n2\tb",
    );
  });

  it("lists directories deterministically", async () => {
    vi.mocked(stat).mockResolvedValue(fakeStats(true));
    vi.mocked(readdir).mockResolvedValue([fakeDirent("z.txt", false), fakeDirent("a", true)]);
    const tool = captureTool();
    expect(await run(tool, { command: "view", path: "dir" })).toBe("dir\ta\nfile\tz.txt");
  });

  it("truncates long output", async () => {
    vi.mocked(stat).mockResolvedValue(fakeStats(false));
    vi.mocked(readFile).mockResolvedValue("x".repeat(16_100));
    const tool = captureTool();
    const text = await run(tool, { command: "view", path: "a.txt" });
    expect(text.length).toBe(16_000 + "\n[truncated 100 chars]".length);
    expect(text.endsWith("\n[truncated 100 chars]")).toBe(true);
  });
});

describe("editor mutations", () => {
  it("creates a file and parent directories", async () => {
    const tool = captureTool();
    expect(await run(tool, { command: "create", path: "dir/a.txt", file_text: "hello" })).toBe(
      "Created /work/dir/a.txt",
    );
    expect(mkdir).toHaveBeenCalledWith("/work/dir", { recursive: true });
    expect(writeFile).toHaveBeenCalledWith("/work/dir/a.txt", "hello", "utf8");
  });

  it("requires file_text for create", async () => {
    const tool = captureTool();
    await expect(run(tool, { command: "create", path: "a.txt" })).rejects.toThrow(
      "create requires file_text",
    );
  });

  it("replaces a unique string", async () => {
    vi.mocked(readFile).mockResolvedValue("alpha beta");
    const tool = captureTool();
    expect(
      await run(tool, { command: "str_replace", path: "a.txt", old_str: "beta", new_str: "gamma" }),
    ).toBe("Edited /work/a.txt");
    expect(writeFile).toHaveBeenCalledWith("/work/a.txt", "alpha gamma", "utf8");
  });

  it("uses an empty replacement by default", async () => {
    vi.mocked(readFile).mockResolvedValue("alpha beta");
    const tool = captureTool();
    await run(tool, { command: "str_replace", path: "a.txt", old_str: "beta" });
    expect(writeFile).toHaveBeenCalledWith("/work/a.txt", "alpha ", "utf8");
  });

  it("requires old_str for replacement", async () => {
    const tool = captureTool();
    await expect(run(tool, { command: "str_replace", path: "a.txt" })).rejects.toThrow(
      "str_replace requires old_str",
    );
  });

  it("rejects missing and non-unique replacements", async () => {
    vi.mocked(readFile).mockResolvedValue("same same");
    const tool = captureTool();
    await expect(
      run(tool, { command: "str_replace", path: "a.txt", old_str: "missing" }),
    ).rejects.toThrow("old_str was not found");
    await expect(
      run(tool, { command: "str_replace", path: "a.txt", old_str: "same" }),
    ).rejects.toThrow("old_str is not unique");
  });

  it("inserts after a 1-based line", async () => {
    vi.mocked(readFile).mockResolvedValue("a\nb");
    const tool = captureTool();
    expect(
      await run(tool, {
        command: "insert",
        path: "a.txt",
        insert_line: 1,
        new_str: "inserted",
      }),
    ).toBe("Inserted into /work/a.txt");
    expect(writeFile).toHaveBeenCalledWith("/work/a.txt", "a\ninserted\nb", "utf8");
  });

  it("requires an insert line and text", async () => {
    const tool = captureTool();
    await expect(run(tool, { command: "insert", path: "a.txt", new_str: "x" })).rejects.toThrow(
      "insert requires insert_line",
    );
    await expect(run(tool, { command: "insert", path: "a.txt", insert_line: 1 })).rejects.toThrow(
      "insert requires new_str",
    );
  });

  it("rejects out-of-range insertion", async () => {
    vi.mocked(readFile).mockResolvedValue("a\nb");
    const tool = captureTool();
    await expect(
      run(tool, { command: "insert", path: "a.txt", insert_line: 3, new_str: "x" }),
    ).rejects.toThrow("insert_line is out of range");
    await expect(
      run(tool, { command: "insert", path: "a.txt", insert_line: -1, new_str: "x" }),
    ).rejects.toThrow("insert_line is out of range");
  });
});
