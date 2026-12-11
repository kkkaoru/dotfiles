// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";

export const DEFAULT_MAX_RESULT_BYTES = 64 * 1024;
export const DEFAULT_READ_COUNT = 200;
export const MAX_READ_COUNT = 500;

const ESC = "\u001B";
const BEL = "\u0007";
const OSC_REGEX = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "gu");
const CSI_REGEX = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "gu");
const SINGLE_ESC_REGEX = new RegExp(`${ESC}[@-Z\\\\-_=>]`, "gu");

export interface BoundedText {
  readonly text: string;
  readonly truncated: boolean;
}

export interface LinePage {
  readonly text: string;
  readonly totalLines: number;
  readonly lineBegin: number;
  readonly lineEnd: number;
  readonly truncated: boolean;
}

export function stripAnsi(input: string): string {
  const withoutEscapes = input
    .replace(OSC_REGEX, "")
    .replace(CSI_REGEX, "")
    .replace(SINGLE_ESC_REGEX, "");
  return withoutEscapes.replaceAll("\r\n", "\n").replaceAll("\r", "");
}

export function boundTailUtf8(text: string, maxBytes: number): BoundedText {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  const notice = "[output truncated]\n";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(notice, "utf8"));
  if (budget === 0) {
    return { text: buf.subarray(buf.byteLength - maxBytes).toString("utf8"), truncated: true };
  }
  let start = buf.byteLength - budget;
  while (start < buf.byteLength) {
    const byte = buf[start];
    if (byte === undefined || byte < 128 || byte >= 192) {
      break;
    }
    start += 1;
  }
  return { text: `${notice}${buf.subarray(start).toString("utf8")}`, truncated: true };
}

export function sliceNewestLines(
  rawText: string,
  offsetInput = 0,
  countInput = DEFAULT_READ_COUNT,
): LinePage {
  const normalized = stripAnsi(rawText);
  const lines = normalized.length === 0 ? [] : normalized.split("\n");
  if (lines.length > 0 && lines.at(-1) === "") {
    lines.pop();
  }
  const totalLines = lines.length;
  const offset = Math.max(0, Math.floor(offsetInput));
  const count = Math.min(MAX_READ_COUNT, Math.max(1, Math.floor(countInput)));
  const end = Math.max(0, totalLines - offset);
  const begin = Math.max(0, end - count);
  const sliced = lines.slice(begin, end);
  return {
    text: sliced.join("\n"),
    totalLines,
    lineBegin: begin,
    lineEnd: end,
    truncated: begin > 0 || end < totalLines,
  };
}
