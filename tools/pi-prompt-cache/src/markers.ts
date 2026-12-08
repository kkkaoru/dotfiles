// This TypeScript file is executed with Bun.

/** The keys providers use to mark a cache breakpoint, in the request shapes pi sends. */
const MARKER_KEYS = new Set(["cachePoint", "cache_control", "cache_point"]);

/** A node that held nothing but a breakpoint, so dropping the marker drops the node as well. */
const MARKER_ONLY = Symbol("marker-only");

function strip(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => strip(item)).filter((item) => item !== MARKER_ONLY);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const kept = Object.entries(value)
    .filter(([key]) => !MARKER_KEYS.has(key))
    .map(([key, item]) => [key, strip(item)] as const)
    .filter((entry) => entry[1] !== MARKER_ONLY);
  const removed = kept.length !== Object.keys(value).length;
  return removed && kept.length === 0 ? MARKER_ONLY : Object.fromEntries(kept);
}

/**
 * The same request without any cache breakpoint. Two requests compare equal by their content, so a
 * breakpoint that moved between them is not reported as a changed prefix.
 */
export function withoutCacheMarkers(payload: unknown): unknown {
  const stripped = strip(payload);
  return stripped === MARKER_ONLY ? undefined : stripped;
}

/**
 * The same request with the breakpoints after the system prompt and the tools removed. Both never
 * change within a session, so a provider that serves them still finds its prefix cached, while the
 * conversation stops being written as a new cache entry on every turn.
 */
export function withoutMessageBreakpoints(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) {
    return payload;
  }
  const body = payload as { messages?: unknown };
  if (!("messages" in body)) {
    return payload;
  }
  const messages = strip(body.messages);
  return { ...body, messages: messages === MARKER_ONLY ? [] : messages };
}
