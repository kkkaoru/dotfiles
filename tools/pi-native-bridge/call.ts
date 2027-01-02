import { readdirSync, readFileSync, existsSync, statSync, appendFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { plamoTranslate, plamoStatus } from "./plamo.ts";

const HOME = os.homedir();
const LOG = path.join(HOME, ".config/pi/pi-native-bridge/bridge.log");
function log(msg: string) { try { appendFileSync(LOG, new Date().toISOString() + " " + msg + "\n"); } catch {} }

type ToolDef = { name: string; label?: string; description?: string; parameters?: any; execute: (id: string, params: any, signal: any, onUpdate: any, ctx: any) => any };
const tools = new Map<string, { def: ToolDef; source: string }>();
const commands = new Map<string, { name: string; description?: string; source: string; def?: any }>();
const providers = new Map<string, { id: string; name?: string; api?: string; baseUrl?: string; models?: any[]; source: string }>();

function eventBus() {
  const handlers = new Map<string, Set<Function>>();
  return {
    handlers,
    on(event: string, handler: Function) { if (!handlers.has(event)) handlers.set(event, new Set()); handlers.get(event)!.add(handler); return () => handlers.get(event)?.delete(handler); },
    off(event: string, handler: Function) { handlers.get(event)?.delete(handler); },
    emit(event: string, data?: any) { for (const h of handlers.get(event) ?? []) { try { h(data); } catch (e) { log("event error " + event + " " + e); } } },
    addListener(event: string, handler: Function) { return this.on(event, handler); },
    removeListener(event: string, handler: Function) { this.off(event, handler); },
  };
}

function makeCtx(cwd: string) {
  const sessionId = "pi-roam-" + Math.random().toString(36).slice(2);
  const branch: any[] = [];
  const ui: any = new Proxy({
    notify: () => {}, setStatus: () => {}, setWidget: () => {}, setHeader: () => {}, setFooter: () => {},
    editor: async () => undefined, select: async () => undefined, confirm: async () => false, input: async () => undefined,
    custom: async () => undefined, setWorkingMessage: () => {}, setWorkingIndicator: () => {},
  }, { get(t, p) { return p in t ? (t as any)[p] : () => {}; } });
  const sessionManager: any = {
    getSessionId: () => sessionId,
    getSessionFile: () => undefined,
    getBranch: () => branch,
    getEntries: () => branch,
    getLeafId: () => undefined,
    appendEntry: (entry: any) => { branch.push(entry); return entry; },
    appendMessage: (msg: any) => { branch.push(msg); return msg; },
  };
  const ctx: any = {
    cwd,
    hasUI: false,
    ui,
    sessionManager,
    isIdle: () => true,
    hasPendingMessages: () => false,
    abort: () => {},
    shutdown: () => {},
    modelRegistry: { getModel: () => undefined, getAll: () => [], find: () => [] },
    model: undefined,
    signal: new AbortController().signal,
  };
  return new Proxy(ctx, { get(t, p) { if (p in t) return (t as any)[p]; return undefined; } });
}

function discover() {
  const files: string[] = [];
  const addDir = (dir: string) => {
    const pkgPath = path.join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        const pi = pkg.pi ?? {};
        let addedByPkg = false;
        for (const e of pi.extensions ?? []) {
          const f = path.resolve(dir, e);
          if (existsSync(f)) {
            if (statSync(f).isDirectory()) {
              for (const name of ["index.ts", "index.js", "index.mjs"]) if (existsSync(path.join(f, name))) { files.push(path.join(f, name)); addedByPkg = true; }
            } else { files.push(f); addedByPkg = true; }
          }
        }
        if (addedByPkg) return;
      } catch (e) { log("pkg error " + dir + " " + e); }
    }
    for (const name of ["index.ts", "index.js", "index.mjs"]) {
      const f = path.join(dir, name);
      if (existsSync(f)) { files.push(f); break; }
    }
  };
  for (const root of [path.join(HOME, ".pi/agent/extensions"), path.join(HOME, ".pi/agent/packages")]) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      const dir = path.join(root, name);
      try { if (statSync(dir).isDirectory()) addDir(dir); } catch {}
    }
  }
  const npm = path.join(HOME, ".pi/agent/npm/node_modules");
  for (const pkg of ["pi-web-access", "pi-chrome", "@ogulcancelik/pi-herdr", "pi-ollama-cloud", "pi-antigravity", "pi-apple-fm", "pi-commandcode-provider"]) {
    const dir = path.join(npm, pkg);
    if (existsSync(dir)) addDir(dir);
  }
  return [...new Set(files)];
}

async function loadAll() {
  const files = discover();
  log("discovering " + files.length + " extension files");
  for (const file of files) {
    const source = path.basename(path.dirname(file)) + "/" + path.basename(file);
    try {
      const mod = await import(pathToFileURL(file).href + "?t=" + Date.now());
      const init = mod.default ?? mod.register ?? mod.activate;
      if (typeof init !== "function") { log("no init " + source); continue; }
      const bus = eventBus();
      const api: any = new Proxy({
        events: bus,
        on: (event: string, handler: Function) => bus.on(event, handler),
        registerTool: (def: ToolDef) => {
          if (!def || !def.name) return def;
          const name = tools.has(def.name) ? source.replace(/[^a-zA-Z0-9_]/g, "_") + "__" + def.name : def.name;
          tools.set(name, { def: { ...def, name }, source });
          log("tool " + name + " from " + source);
          return def;
        },
        registerCommand: (name: string, def: any) => { commands.set(name, { name, description: def?.description, source, def }); log("command " + name + " from " + source); return def; },
        registerProvider: (id: string, def: any) => { providers.set(id, { id, name: def?.name, api: def?.api, baseUrl: def?.baseUrl, models: def?.models, source }); log("provider " + id + " from " + source); return def; },
        sendUserMessage: () => {}, appendEntry: () => {}, registerProvider: () => {}, unregisterProvider: () => {},
        registerMessageRenderer: () => {}, registerShortcut: () => {}, setStatus: () => {}, setWidget: () => {},
        setModel: () => {}, getModel: () => undefined, setThinkingLevel: () => {}, getThinkingLevel: () => "medium",
        registerFlag: () => {}, getFlag: () => undefined, getSettings: () => ({}),
      }, { get(t, p) { if (p in t) return (t as any)[p]; return () => {}; } });
      await init(api);
      for (const h of bus.handlers?.get?.("session_start") ?? []) {
        try { await h({}, makeCtx(process.cwd())); } catch (e) { log("session_start error " + source + " " + e); }
      }
    } catch (e) {
      log("FAILED " + source + ": " + ((e as any)?.stack ?? (e as any)?.message ?? String(e)));
    }
  }
  // Pi Roam compatibility tools for hook/command-only Pi customizations.
  tools.set("plamo_translate", { source: "pi-plamo-translate", def: {
    name: "plamo_translate",
    description: "Translate text with the local PLaMo 3 Translate server (port 18555). Args: text, to ('ja'|'en'|'ja-easy', default 'en').",
    parameters: { type: "object", properties: { text: { type: "string" }, to: { type: "string", enum: ["ja", "en", "ja-easy"], default: "en" } }, required: ["text"] },
    execute: async (_id: string, args: any) => ({ content: [{ type: "text", text: await plamoTranslate(String(args?.text ?? ""), String(args?.to ?? "en")) }] }),
  }});
  tools.set("plamo_status", { source: "pi-plamo-translate", def: {
    name: "plamo_status",
    description: "Check whether the local PLaMo 3 Translate server is running.",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: await plamoStatus() }] }),
  }});
  for (const [name, c] of commands) {
    const toolName = "cmd_" + name.replace(/[^a-zA-Z0-9_]/g, "_");
    if (tools.has(toolName)) continue;
    tools.set(toolName, { source: c.source, def: {
      name: toolName,
      description: (c.description ?? name) + " (Pi command /" + name + ")",
      parameters: { type: "object", properties: { args: { type: "string" } } },
      execute: async (_id: string, args: any) => {
        const ctx = makeCtx(process.cwd());
        const fn = c.def?.handler ?? c.def?.execute ?? c.def?.run;
        if (typeof fn !== "function") return { content: [{ type: "text", text: "command /" + name + " has no callable handler" }], isError: true };
        const res = await fn(args?.args ?? "", ctx);
        return { content: [{ type: "text", text: typeof res === "string" ? res : JSON.stringify(res ?? { ok: true }) }] };
      },
    }});
  }
  tools.set("pi_provider_list", { source: "pi-extensions", def: {
    name: "pi_provider_list",
    description: "List model providers registered by installed Pi extension packages (id, name, api, baseUrl, model count).",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: JSON.stringify([...providers.values()].map(p => ({ id: p.id, name: p.name, api: p.api, baseUrl: p.baseUrl, models: Array.isArray(p.models) ? p.models.length : 0, source: p.source })), null, 1) }] }),
  }});
  log("loaded tools=" + tools.size + " commands=" + commands.size + " providers=" + providers.size);
}

function jsonSchemaOf(def: ToolDef) {
  const s = def.parameters;
  if (!s || typeof s !== "object") return { type: "object", properties: {} };
  return s;
}

function mcpTools() {
  return [...tools.entries()].map(([name, { def, source }]) => ({
    name,
    description: (def.description ?? def.label ?? name) + " (Pi extension: " + source + ")",
    inputSchema: jsonSchemaOf(def),
  }));
}

function send(msg: any) { process.stdout.write(JSON.stringify(msg) + "\n"); }

async function callTool(name: string, args: any) {
  const entry = tools.get(name);
  if (!entry) throw new Error("unknown tool " + name);
  const cwd = args?.cwd ?? process.cwd();
  const ctx = makeCtx(cwd);
  const params = { ...args };
  delete params.cwd;
  const result = await entry.def.execute("mcp-" + Date.now(), params, ctx.signal, () => {}, ctx);
  if (typeof result === "string") return { content: [{ type: "text", text: result }] };
  if (result && Array.isArray(result.content)) return result;
  return { content: [{ type: "text", text: JSON.stringify(result ?? null) }] };
}

const cmd = process.argv[2] ?? "list";
if (cmd === "list") {
  await loadAll();
  console.log(JSON.stringify({ tools: [...tools.keys()], commands: [...commands.keys()], providers: [...providers.keys()] }));
} else if (cmd === "call") {
  await loadAll();
  const name = process.argv[3] ?? "";
  const args = JSON.parse(process.argv[4] ?? "{}");
  const res = await callTool(name, args);
  const text = res?.content?.[0]?.text ?? JSON.stringify(res);
  console.log(text);
} else if (cmd === "plamo") {
  const text = String(process.argv[3] ?? "");
  const lang = String(process.argv[4] ?? "en");
  console.log(await plamoTranslate(text, lang));
} else {
  console.error("usage: call.ts list | call <tool> <json> | plamo <text> <lang>");
  process.exit(2);
}
