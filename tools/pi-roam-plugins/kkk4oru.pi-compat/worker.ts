import { agentTool, defineFacet, obj, opt, str, unknown } from "@earendil-works/pi-roam/v1";
import { answered, defineTool, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { PI_COMPAT_SWITCHES, PiCompatToolsKind } from "./contract.ts";

const execFileAsync = promisify(execFile);
const BUN = "/Users/kkk4oru/.bun/bin/bun";
const BRIDGE = "/Users/kkk4oru/ghq/github.com/kkkaoru/dotfiles/tools/pi-native-bridge/call.ts";
const PLAMO = "http://127.0.0.1:18555";

async function callBridge(args: string[]): Promise<string> {
  const { stdout, stderr } = await execFileAsync(BUN, [BRIDGE, ...args], { maxBuffer: 32 * 1024 * 1024, timeout: 120000 });
  return (stdout || stderr).trim();
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout, stderr } = await execFileAsync("git", ["-C", cwd, ...args], { maxBuffer: 16 * 1024 * 1024, timeout: 60000 });
  return (stdout || stderr).trim();
}

async function plamoTranslateDirect(text: string, lang: string): Promise<string> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try { const r = await fetch(PLAMO + "/v1/models", { signal: AbortSignal.timeout(2000) }); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  const polite = lang === "ja" ? "<|plamo:key|>form<|plamo:val|>polite" : "";
  const prompt = "<|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input<|plamo:msg|>" + text + "<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>" + lang + polite + "<|plamo:msg|>";
  const r = await fetch(PLAMO + "/v1/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ prompt, max_tokens: Math.min(4096, Math.max(256, text.length * 4)), temperature: 0, stop: ["<|plamo:tag|>", "<|plamo:bos|>"] }),
  });
  if (!r.ok) throw new Error("PLaMo completion failed: " + r.status);
  const body: any = await r.json();
  const out = body?.choices?.[0]?.text;
  if (typeof out !== "string") throw new Error("PLaMo returned no text");
  return out.trim();
}

export default defineFacet((_host, self) => {
  switchedTools(self, PiCompatToolsKind, [
    plamoTranslate(), plamoStatus(), piExtensionList(), piExtensionCall(),
    worktreeList(), worktreeCreate(), worktreeRemove(),
  ]);
  switchesTools(self, PiCompatToolsKind, {
    description: "Pi compatibility: local PLaMo translation, Pi extension tools/commands, and native git worktree tools.",
    names: PI_COMPAT_SWITCHES,
    seed: "Pi compatibility tools",
  });
});

function plamoTranslate() {
  return defineTool({
    name: agentTool(PiCompatToolsKind.name, "plamo_translate"),
    description: "Translate text with the local PLaMo 3 Translate server. Args: text, to ('ja'|'en'|'ja-easy', default 'en'). Answers { text }.",
    parameters: obj({ text: str(), to: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async ({ text, to }) => answered({ text: await plamoTranslateDirect(text, to ?? "en") }),
  });
}

function plamoStatus() {
  return defineTool({
    name: agentTool(PiCompatToolsKind.name, "plamo_status"),
    description: "Check whether the local PLaMo 3 Translate server is running. Answers { text } with /v1/models JSON.",
    parameters: obj({}),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async () => {
      try {
        const r = await fetch(PLAMO + "/v1/models", { signal: AbortSignal.timeout(3000) });
        return answered({ text: await r.text() });
      } catch (e: any) {
        return answered({ text: JSON.stringify({ running: false, error: String(e?.message ?? e) }) });
      }
    },
  });
}

function piExtensionList() {
  return defineTool({
    name: agentTool(PiCompatToolsKind.name, "pi_extension_list"),
    description: "List all tools, commands and providers available from installed Pi extensions. Answers { text } as JSON.",
    parameters: obj({}),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async () => answered({ text: await callBridge(["list"]) }),
  });
}

function piExtensionCall() {
  return defineTool({
    name: agentTool(PiCompatToolsKind.name, "pi_extension_call"),
    description: "Call a Pi extension tool or command exposed by pi_extension_list. Args: name (string), args (object, optional). Answers { text }.",
    parameters: obj({ name: str(), args: opt(unknown()) }),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async ({ name, args }) => answered({ text: await callBridge(["call", name, JSON.stringify(args ?? {})]) }),
  });
}

function worktreeList() {
  return defineTool({
    name: agentTool(PiCompatToolsKind.name, "worktree_list"),
    description: "List linked git worktrees for the repository at cwd (default current directory). Answers { text }.",
    parameters: obj({ cwd: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async ({ cwd }) => answered({ text: await git(cwd ?? process.cwd(), ["worktree", "list", "--porcelain"]) }),
  });
}

function worktreeCreate() {
  return defineTool({
    name: agentTool(PiCompatToolsKind.name, "worktree_create"),
    description: "Create or reuse a linked git worktree under .worktrees/<name> at cwd. Args: name, from (optional ref), cwd (optional). Answers { text }.",
    parameters: obj({ name: str(), from: opt(str()), cwd: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async ({ name, from, cwd }) => {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) return answered({ text: "ERROR: invalid worktree name" });
      const root = cwd ?? process.cwd();
      const target = path.join(root, ".worktrees", name);
      const branch = "worktree-" + name;
      try {
        await git(root, ["rev-parse", "--git-dir"]);
        const existing = await git(root, ["worktree", "list", "--porcelain"]).catch(() => "");
        if (existing.includes("worktree " + target)) return answered({ text: "Reused worktree " + target });
        await git(root, ["worktree", "add", "-b", branch, target, from ?? "HEAD"]);
        return answered({ text: "Created worktree " + target + " (branch: " + branch + ")" });
      } catch (e: any) {
        return answered({ text: "ERROR: " + String(e?.message ?? e) });
      }
    },
  });
}

function worktreeRemove() {
  return defineTool({
    name: agentTool(PiCompatToolsKind.name, "worktree_remove"),
    description: "Remove a linked git worktree by name, branch or path. Args: nameOrPath, force (optional), deleteBranch (optional), cwd (optional). Answers { text }.",
    parameters: obj({ nameOrPath: str(), force: opt(unknown()), deleteBranch: opt(unknown()), cwd: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async ({ nameOrPath, force, deleteBranch, cwd }) => {
      const root = cwd ?? process.cwd();
      try {
        const porcelain = await git(root, ["worktree", "list", "--porcelain"]);
        const blocks = porcelain.split("\n\n");
        let target = "";
        let branch = "";
        for (const block of blocks) {
          const lines = block.split("\n");
          const wp = lines.find((l) => l.startsWith("worktree "))?.slice(9) ?? "";
          const br = lines.find((l) => l.startsWith("branch "))?.slice(7) ?? "";
          if (wp === nameOrPath || wp.endsWith("/" + nameOrPath) || br.endsWith("/" + nameOrPath)) { target = wp; branch = br; break; }
        }
        if (!target) return answered({ text: "ERROR: worktree not found: " + nameOrPath });
        await git(root, ["worktree", "remove", ...(force ? ["--force"] : []), target]);
        if (deleteBranch && branch) await git(root, ["branch", "-D", branch.replace(/^refs\/heads\//, "")]).catch(() => "");
        return answered({ text: "Removed worktree " + target });
      } catch (e: any) {
        return answered({ text: "ERROR: " + String(e?.message ?? e) });
      }
    },
  });
}
