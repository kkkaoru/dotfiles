// This TypeScript file is executed with Bun.
import process from "node:process";

/**
 * Pi's bundled Bedrock client builds a fresh AWS SDK client per request, and that SDK resolves its
 * retry strategy from `process.env`. Left alone it gives up after three attempts in under a second,
 * so a transient throttle reaches Pi and costs a full minute of its own backoff instead.
 */
const RETRY_DEFAULTS: Readonly<Record<string, string>> = {
  AWS_RETRY_MODE: "adaptive",
  AWS_MAX_ATTEMPTS: "8",
};

/** Fills in the SDK retry settings the launching shell left unset. */
export function applyAwsRetryEnv(env: Record<string, string | undefined> = process.env): void {
  for (const [name, value] of Object.entries(RETRY_DEFAULTS)) {
    const current = env[name];
    if (current === undefined || current === "") {
      env[name] = value;
    }
  }
}
