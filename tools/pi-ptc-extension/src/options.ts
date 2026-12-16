// DeepSeek Harness PTC runtime defaults applied to Pi's codemode tool.

export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;
export const MAX_SUB_CALLS_PER_MINUTE = 1024;
export const MAX_PARALLEL_SUB_CALLS = 10;

const OPTIONS_PREFIX = "// @options:";
const SUPPORTED_FIELDS = new Set(["max_output_tokens", "timeout_ms"]);

interface SourceOptions {
  readonly max_output_tokens?: number;
  readonly timeout_ms?: number;
}

export interface ResolvedSource {
  readonly code: string;
  readonly timeoutMs: number;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOptions(value: unknown): SourceOptions | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.some((key) => !SUPPORTED_FIELDS.has(key))) {
    return undefined;
  }
  const maxOutputTokens = value["max_output_tokens"];
  const timeoutMs = value["timeout_ms"];
  if (maxOutputTokens !== undefined && !isNonNegativeInteger(maxOutputTokens)) {
    return undefined;
  }
  if (timeoutMs !== undefined && !isPositiveInteger(timeoutMs)) {
    return undefined;
  }
  return {
    ...(maxOutputTokens === undefined ? {} : { max_output_tokens: maxOutputTokens }),
    ...(timeoutMs === undefined ? {} : { timeout_ms: timeoutMs }),
  };
}

function optionsLine(fields: SourceOptions): string {
  return `${OPTIONS_PREFIX} ${JSON.stringify(fields)}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Applies the DeepSeek Harness PTC defaults to a codemode source: a missing `timeout_ms`
 * becomes 120 seconds, and a larger one is capped at 600 seconds. Invalid options lines and
 * sources without code are left untouched so Pi's own parser reports them.
 */
export function resolveSource(code: string): ResolvedSource {
  const newline = code.indexOf("\n");
  const firstLine = newline === -1 ? code : code.slice(0, newline);
  const trimmed = firstLine.trimStart();
  if (!trimmed.startsWith(OPTIONS_PREFIX)) {
    if (code.trim() === "") {
      return { code, timeoutMs: DEFAULT_TIMEOUT_MS };
    }
    return {
      code: `${optionsLine({ timeout_ms: DEFAULT_TIMEOUT_MS })}\n${code}`,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    };
  }
  const rest = newline === -1 ? "" : code.slice(newline);
  if (rest.trim() === "") {
    return { code, timeoutMs: DEFAULT_TIMEOUT_MS };
  }
  const options = parseOptions(parseJson(trimmed.slice(OPTIONS_PREFIX.length).trim()));
  if (options === undefined) {
    return { code, timeoutMs: DEFAULT_TIMEOUT_MS };
  }
  const timeoutMs = Math.min(options.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const fields: SourceOptions = {
    ...(options.max_output_tokens === undefined
      ? {}
      : { max_output_tokens: options.max_output_tokens }),
    timeout_ms: timeoutMs,
  };
  const lineEnd = firstLine.endsWith("\r") ? "\r\n" : "\n";
  return { code: `${optionsLine(fields)}${lineEnd}${rest.slice(1)}`, timeoutMs };
}

/** DeepSeek Harness allowance: floor(timeoutMs / 60000 * maxSubCallsPerMinute) calls. */
export function subCallAllowance(timeoutMs: number, callsPerMinute: number): number {
  return Math.floor((timeoutMs / 60_000) * callsPerMinute);
}
