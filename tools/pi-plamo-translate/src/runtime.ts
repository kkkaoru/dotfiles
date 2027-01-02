// This TypeScript file is executed with Bun.
import { setTimeout as delay } from "node:timers/promises";
import type { Component } from "@earendil-works/pi-tui";
import type {
  InputEvent,
  InputEventResult,
  MarkdownTransformContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { Translator } from "./plamo.ts";
import { translateFast } from "./fast.ts";
import {
  assistantTexts,
  needsDisplayTranslation,
  OFF,
  remember,
  replyRule,
  SECTION_NAME,
  shouldTranslatePrompt,
  STATUS_KEY,
  statusText,
  tooLong,
  transformedInput,
  WIDGET_KEY,
} from "./policy.ts";
import { SETUP_HINT, type Server } from "./server.ts";
import type { PlamoSettings } from "./settings.ts";
import { recentResumedIds } from "./window.ts";

export interface RenderHost {
  invalidate(): void;
  requestRender(): void;
}

export interface UiSink {
  notify(message: string, type?: "info" | "warning" | "error"): void;
  setStatus(key: string, text: string | undefined): void;
  setWidget(
    key: string,
    content: (tui: RenderHost) => Component,
    options: { readonly placement: "belowEditor" },
  ): void;
}

interface Progress {
  done: number;
  total: number;
  // Whether the footer line is shown, and whether its delayed start is still waiting.
  shown: boolean;
  waiting: boolean;
}

export interface SessionContextLike {
  readonly ui: UiSink;
  readonly sessionManager?: {
    buildContextEntries(): readonly SessionEntry[];
  };
}

export interface Runtime {
  readonly ready: Map<string, string>;
  readonly pending: Map<string, Promise<string>>;
  readonly typed: Map<string, string>;
  readonly excluded: Map<string, true>;
  readonly server: Server;
  readonly settings: PlamoSettings;
  readonly sleep: (ms: number) => Promise<void>;
  host: RenderHost | null;
  progress: Progress;
  ui: UiSink;
  warned: boolean;
  /** The persisted entries a session may translate: the newest few, and nothing else. */
  resumedIds: ReadonlySet<string>;
}

// A translation that finishes sooner says nothing at all.
const PROGRESS_DELAY_MS = 2000;

// An unref'd timer never keeps pi alive while it waits.
const realSleep = async (ms: number): Promise<void> => {
  await delay(ms, undefined, { ref: false });
};

const silent: UiSink = {
  notify(): void {},
  setStatus(): void {},
  setWidget(): void {},
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

export interface Caches {
  readonly ready: Map<string, string>;
  readonly typed: Map<string, string>;
  readonly excluded: Map<string, true>;
}

const CACHES_KEY = Symbol.for("pi-plamo-translate.caches");

/** A reload evaluates this module again in the same process, so the maps pi already filled survive
 *  there. Without them the redrawn transcript comes back in English and only the newest entries are
 *  translated again — the range collapses exactly when the user is mid-work. */
export function processCaches(): Caches {
  const holder = globalThis as unknown as Record<symbol, Caches | undefined>;
  holder[CACHES_KEY] ??= { excluded: new Map(), ready: new Map(), typed: new Map() };
  return holder[CACHES_KEY];
}

function emptyCaches(): Caches {
  return { excluded: new Map(), ready: new Map(), typed: new Map() };
}

export function createRuntime(
  settings: PlamoSettings,
  server: Server,
  sleep: (ms: number) => Promise<void> = realSleep,
  caches: Caches = emptyCaches(),
): Runtime {
  return {
    ready: caches.ready,
    pending: new Map(),
    typed: caches.typed,
    excluded: caches.excluded,
    server,
    settings,
    sleep,
    host: null,
    progress: { done: 0, total: 0, shown: false, waiting: false },
    ui: silent,
    warned: false,
    resumedIds: new Set<string>(),
  };
}

export function hiddenWidget(): Component {
  return {
    invalidate(): void {},
    render(_width: number): string[] {
      return [];
    },
  };
}

export function holdHost(runtime: Runtime, tui: RenderHost): Component {
  runtime.host = tui;
  return hiddenWidget();
}

function warnOnce(runtime: Runtime, message: string): void {
  if (runtime.warned) {
    return;
  }
  runtime.warned = true;
  runtime.ui.notify(message, "warning");
}

function redraw(host: RenderHost): void {
  host.invalidate();
  host.requestRender();
}

function showProgress(runtime: Runtime): void {
  runtime.ui.setStatus(STATUS_KEY, statusText(runtime.progress.done, runtime.progress.total));
}

function resetProgress(runtime: Runtime): void {
  const { shown } = runtime.progress;
  runtime.progress = { done: 0, total: 0, shown: false, waiting: false };
  if (shown) {
    runtime.ui.setStatus(STATUS_KEY, undefined);
  }
}

// The footer is the only place a translation shows itself, and only once it is slow.
async function showLater(runtime: Runtime): Promise<void> {
  await runtime.sleep(PROGRESS_DELAY_MS);
  runtime.progress.waiting = false;
  if (runtime.progress.total === 0) {
    return;
  }
  runtime.progress.shown = true;
  showProgress(runtime);
}

function begin(runtime: Runtime): void {
  runtime.progress.total += 1;
  if (runtime.progress.shown || runtime.progress.waiting) {
    return;
  }
  runtime.progress.waiting = true;
  showLater(runtime).catch((error: unknown) => {
    warnOnce(runtime, `plamo-translate: showing progress failed: ${errorMessage(error)}`);
  });
}

function noteDone(runtime: Runtime): void {
  runtime.progress.done += 1;
  if (runtime.progress.done >= runtime.progress.total) {
    resetProgress(runtime);
    return;
  }
  if (runtime.progress.shown) {
    showProgress(runtime);
  }
}

// One retry, because a dropped connection would leave the prompt in Japanese.
async function retriedChunk(runtime: Runtime, text: string, lang: string): Promise<string | null> {
  try {
    return await runtime.server.complete(text, lang);
  } catch (error: unknown) {
    warnOnce(runtime, `plamo-translate: a translation request failed: ${errorMessage(error)}`);
    return null;
  }
}

async function chunkOrNull(runtime: Runtime, text: string, lang: string): Promise<string | null> {
  try {
    return await runtime.server.complete(text, lang);
  } catch {
    return retriedChunk(runtime, text, lang);
  }
}

export async function translateText(runtime: Runtime, text: string, lang: string): Promise<string> {
  if (!(await runtime.server.ensure(false))) {
    warnOnce(runtime, SETUP_HINT);
    return text;
  }
  const translate: Translator = async (chunk) => chunkOrNull(runtime, chunk, lang);
  return translateFast(text, translate);
}

function paint(runtime: Runtime): void {
  if (runtime.host !== null) {
    redraw(runtime.host);
    return;
  }
  runtime.ui.setWidget(WIDGET_KEY, (tui) => holdHost(runtime, tui), {
    placement: "belowEditor",
  });
}

function finish(runtime: Runtime, source: string): void {
  runtime.pending.delete(source);
  noteDone(runtime);
  paint(runtime);
}

async function storeTranslation(runtime: Runtime, source: string, lang: string): Promise<string> {
  try {
    const stored = remember(runtime.ready, source, await translateText(runtime, source, lang));
    finish(runtime, source);
    return stored;
  } catch (error: unknown) {
    warnOnce(runtime, `plamo-translate: settling a translation failed: ${errorMessage(error)}`);
    finish(runtime, source);
    return source;
  }
}

export function excludeText(runtime: Runtime, data: unknown): void {
  if (typeof data !== "string" || data === "") {
    return;
  }
  remember(runtime.excluded, data, true);
}

export function schedule(runtime: Runtime, source: string, lang: string): void {
  if (
    tooLong(source) ||
    runtime.excluded.has(source) ||
    runtime.pending.has(source) ||
    runtime.ready.has(source)
  ) {
    return;
  }
  // oxlint-disable-next-line typescript/no-floating-promises -- kept in pending; storeTranslation reports failure
  remember(runtime.pending, source, storeTranslation(runtime, source, lang));
  begin(runtime);
}

export function displayOf(
  runtime: Runtime,
  markdown: string,
  context: MarkdownTransformContext,
): string {
  if (
    runtime.excluded.has(markdown) ||
    !needsDisplayTranslation(markdown, runtime.settings.replyLanguage, context.isStreaming)
  ) {
    return markdown;
  }
  const typed = runtime.typed.get(markdown);
  if (typed !== undefined) {
    return typed;
  }
  const ready = runtime.ready.get(markdown);
  if (ready !== undefined) {
    return ready;
  }
  // A redraw of the transcript never starts a translation: it would ask for thousands.
  // Only a live message is drawn without an id, so drawing it is reading it.
  // That is the one path an expanded thinking block has: message_end carries text blocks alone.
  if (
    (context.messageId !== undefined && !runtime.resumedIds.has(context.messageId)) ||
    tooLong(markdown)
  ) {
    return markdown;
  }
  schedule(runtime, markdown, runtime.settings.replyLanguage);
  return markdown;
}

export async function translateInput(
  runtime: Runtime,
  event: InputEvent,
  ui: UiSink,
): Promise<InputEventResult> {
  runtime.ui = ui;
  if (
    tooLong(event.text) ||
    runtime.excluded.has(event.text) ||
    !shouldTranslatePrompt(event.text, event.source, runtime.settings.promptLanguage)
  ) {
    return { action: "continue" };
  }
  begin(runtime);
  let english = event.text;
  try {
    english = await translateText(runtime, event.text, runtime.settings.promptLanguage);
  } catch (error: unknown) {
    warnOnce(runtime, `plamo-translate: translating the prompt failed: ${errorMessage(error)}`);
  } finally {
    noteDone(runtime);
  }
  if (english === event.text) {
    return { action: "continue" };
  }
  remember(runtime.typed, english, event.text);
  return transformedInput(english, event.images);
}

export function installRule(runtime: Runtime, sections: Record<string, string>): void {
  const rule = replyRule(runtime.settings.replyLanguage, runtime.settings.promptLanguage);
  if (rule === undefined) {
    return;
  }
  sections[SECTION_NAME] = rule;
}

export function scheduleReply(
  runtime: Runtime,
  message: { readonly content?: unknown; readonly role: string },
): void {
  if (runtime.settings.replyLanguage === OFF) {
    return;
  }
  assistantTexts(message).forEach((text) => {
    schedule(runtime, text, runtime.settings.replyLanguage);
  });
}

/**
 * Warm the server as soon as pi loads the package. There is no UI yet, so a failure is silent here:
 * `translateText` still warns once and passes text through on the first translation.
 */
export function warmServer(runtime: Runtime): void {
  runtime.server.ensure(true).catch(() => null);
}

/**
 * Drops everything the old session owned. The UI a reload replaced is dead, so a background
 * translation must not touch it: the sink goes silent until the next session_start binds one.
 */
export function endSession(runtime: Runtime): void {
  runtime.ui = silent;
  runtime.host = null;
  runtime.progress = { done: 0, total: 0, shown: false, waiting: false };
}

export function startSession(runtime: Runtime, ctx: SessionContextLike): void {
  runtime.ui = ctx.ui;
  runtime.resumedIds = recentResumedIds(runtime, ctx);
  ctx.ui.setWidget(WIDGET_KEY, (tui) => holdHost(runtime, tui), { placement: "belowEditor" });
  runtime.server.ensure(true).catch((error: unknown) => {
    warnOnce(runtime, `plamo-translate: warming the server failed: ${errorMessage(error)}`);
  });
}
