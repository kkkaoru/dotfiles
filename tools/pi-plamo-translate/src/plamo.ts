// This TypeScript file is executed with Bun.
// Vendored from tools/claude-plamo-translate/hooks/{translate,queue}.ts: this package owns its
// Prompt, language check and request order are owned here instead of importing the Claude Code mod.
// Markdown-aware text handling for PLaMo 3 Translate; no engine calls.

// One request to the model: plain text in, translated text out (null when it failed).
export type Translator = (text: string) => Promise<string | null>;

interface FenceScan {
  open: string | null;
  readonly inside: boolean[];
}

// A fence run and the rest of its line; a fence inside `> ` quotes is read without them.
const FENCE = /^(?:>\s*)*(`{3,}|~{3,})(.*)$/u;
const TABLE_RULE = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/u;
// Inline code (a run of backticks up to the next run of the same length, as CommonMark reads it),
// A Japanese quote, autolinks, bare URLs and link targets survive translation as {{n}} slots.
const PROTECTED =
  /(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)|「[^「」]*」|<https?:\/\/[^>\s]+>|\]\([^)\s]+\)|https?:\/\/[^\s)>\]]+/gu;
const SLOT = /\{\{(\d+)\}\}/gu;
// Leading list/heading/quote markers stay as written; only the text after them is sent.
const MARKER = /^(\s*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+|>\s*)*)(.*)$/u;
const RESERVED = "<|plamo:";
// Prose is mostly letters; a line of box drawing or padding with one word in it is not.
const MIN_LETTER_SHARE = 10;

const KANA = /[぀-ヿ]/gu;
const HAN = /[㐀-鿿]/gu;
const NON_LATIN = /[^\s\p{P}\p{S}\p{N} -ɏ]/gu;
const LETTER = /\p{L}/gu;
const JAPANESE_SHARE = 0.3;
const JAPANESE = new Set(["ja", "ja-easy"]);
const POLITE_FORM = "<|plamo:key|>form<|plamo:val|>polite";

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

const readsAsJapanese = (text: string, letters: number): boolean =>
  count(text, KANA) > 0 && (count(text, KANA) + count(text, HAN)) / letters >= JAPANESE_SHARE;

const isContinueOnly = (text: string): boolean => text.trim().toLowerCase() === "continue";

/** Whether `text` already reads as `lang` (judged for ja and en only), so translating it would only cost time. */
export function isInLanguage(text: string, lang: string): boolean {
  if (isContinueOnly(text)) {
    return true;
  }
  const letters = count(text, LETTER);
  if (letters === 0) {
    return true;
  }
  if (JAPANESE.has(lang)) {
    return readsAsJapanese(text, letters);
  }
  // Any non-Latin letter (a Japanese line in an English paste) is worth translating.
  return lang === "en" && count(text, NON_LATIN) === 0;
}

/** The raw PLaMo prompt (the chat template's PFML3 form; the tokenizer adds BOS). */
export const plamoPrompt = (text: string, lang: string): string =>
  `<|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input<|plamo:msg|>${text}<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>${lang}${lang === "ja" ? POLITE_FORM : ""}<|plamo:msg|>`;

const untranslatable = (text: string): boolean => {
  const body = text.replace(SLOT, "");
  const letters = count(body, LETTER);
  const visible = body.replaceAll(/\s/gu, "").length;
  return letters === 0 || letters * MIN_LETTER_SHARE < visible || text.includes(RESERVED);
};

// A dropped or duplicated slot would lose code, so the source is kept instead.
const slotsIntact = (out: string, kept: readonly string[]): boolean => {
  const found = [...out.matchAll(SLOT)].map((match) => match[1]);
  return new Set(found).size === kept.length && found.length === kept.length;
};

const restore = (out: string | null, kept: readonly string[], source: string): string =>
  out === null || out.trim() === "" || !slotsIntact(out, kept)
    ? source
    : out.replace(SLOT, (_match, index: string) => kept[Number(index)] ?? "").trim();

function mask(text: string): { readonly masked: string; readonly kept: string[] } {
  const kept: string[] = [];
  return { masked: text.replace(PROTECTED, (match) => `{{${kept.push(match) - 1}}}`), kept };
}

/** Whether a piece is prose worth sending: not empty of letters, not mostly symbols. */
export function isTranslatable(text: string): boolean {
  return !untranslatable(mask(text).masked);
}

/** Translates one piece of prose, keeping code spans and URLs byte for byte. */
export async function translateProse(text: string, translate: Translator): Promise<string> {
  const { masked, kept } = mask(text);
  if (untranslatable(masked)) {
    return text;
  }
  const out = await translate(masked);
  return restore(out, kept, text);
}

const translateCell = async (cell: string, translate: Translator): Promise<string> =>
  cell.trim() === "" ? cell : ` ${await translateProse(cell.trim(), translate)} `;

async function translateTableRow(line: string, translate: Translator): Promise<string> {
  if (TABLE_RULE.test(line.trim())) {
    return line;
  }
  const cells = await Promise.all(line.split("|").map((cell) => translateCell(cell, translate)));
  return cells.join("|");
}

async function translateLine(line: string, translate: Translator): Promise<string> {
  if (line.trimStart().startsWith("|")) {
    return translateTableRow(line, translate);
  }
  const [, marker = "", body = ""] = MARKER.exec(line) ?? [];
  if (body.trim() === "") {
    return line;
  }
  const prose = await translateProse(body, translate);
  return `${marker}${prose}`;
}

// A fence closes on the same character, at least as long and with nothing after it (CommonMark):
// ``` inside ~~~ or inside ```` stays code, and so does ```js inside ```.
const closes = (open: string, run: string, rest: string): boolean =>
  run.startsWith(open[0] ?? "") && run.length >= open.length && rest.trim() === "";

function nextFence(open: string | null, run: string, rest: string): string | null {
  if (open === null) {
    return run;
  }
  return closes(open, run, rest) ? null : open;
}

function scanLine(scan: FenceScan, line: string): void {
  const [, run, rest = ""] = FENCE.exec(line.trimStart()) ?? [];
  scan.inside.push(scan.open !== null || run !== undefined);
  if (run !== undefined) {
    scan.open = nextFence(scan.open, run, rest);
  }
}

/** For each line, whether it belongs to a fenced code block (fences included). */
export function fencedLines(lines: readonly string[]): boolean[] {
  const scan: FenceScan = { open: null, inside: [] };
  for (const line of lines) {
    scanLine(scan, line);
  }
  return scan.inside;
}

/** Translates markdown line by line; fenced code blocks pass through untouched. */
export async function translateMarkdown(text: string, translate: Translator): Promise<string> {
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  const translated = await Promise.all(
    lines.map((line, index) =>
      fenced[index] === true ? Promise.resolve(line) : translateLine(line, translate),
    ),
  );
  return translated.join("\n");
}

// Request order: at most `limit` at once, a free slot going to the task queued last.

export type Task<Value> = () => Promise<Value>;
export type Enqueue = <Value>(task: Task<Value>) => Promise<Value>;

interface Queue {
  readonly waiting: (() => void)[];
  running: number;
}

function startNext(queue: Queue, limit: number): void {
  const start = queue.running < limit ? queue.waiting.pop() : undefined;
  if (start !== undefined) {
    queue.running += 1;
    start();
  }
}

async function runStarted<Value>(queue: Queue, limit: number, task: Task<Value>): Promise<Value> {
  try {
    return await task();
  } finally {
    queue.running -= 1;
    startNext(queue, limit);
  }
}

/** Runs at most `limit` tasks at once; a free slot goes to the task queued last (newest first). */
export function newestFirst(limit: number): Enqueue {
  const queue: Queue = { waiting: [], running: 0 };
  return async (task) => {
    await new Promise<void>((resolve) => {
      queue.waiting.push(resolve);
      startNext(queue, limit);
    });
    return runStarted(queue, limit, task);
  };
}
