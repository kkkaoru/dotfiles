// This TypeScript file is executed with Bun.
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { lock } from "proper-lockfile";

export interface LeaseRequest {
  readonly directory: string;
  readonly onCompromised: (error: Error) => void;
  readonly onYield: () => Promise<void>;
}

export interface DirectoryLease {
  readonly release: () => Promise<void>;
}

const TAKEOVER_SUFFIX = ".takeover" satisfies string;
const TAKEOVER_POLL_MS = 100 satisfies number;
const HANDOVER_RETRIES = {
  factor: 1.2,
  maxTimeout: 120,
  minTimeout: 20,
  retries: 15,
};

export const isLockHeldError = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ELOCKED";

const takeoverPath = (directory: string): string => `${directory}${TAKEOVER_SUFFIX}`;

async function readClaim(claimFile: string): Promise<string> {
  try {
    const raw: string = await readFile(claimFile, "utf8");
    return raw.trim();
  } catch {
    return "";
  }
}

async function pollTakeover(input: {
  readonly claimFile: string;
  readonly onYield: () => Promise<void>;
  readonly ownerId: string;
  readonly state: { yielded: boolean };
  readonly stop: () => void;
}): Promise<void> {
  const claim = await readClaim(input.claimFile);
  if (input.state.yielded || claim === "" || claim === input.ownerId) {
    return;
  }
  input.state.yielded = true;
  input.stop();
  await input.onYield();
}

function watchTakeover(
  directory: string,
  ownerId: string,
  onYield: () => Promise<void>,
): () => void {
  const claimFile: string = takeoverPath(directory);
  const state: { timer: ReturnType<typeof globalThis.setInterval> | undefined; yielded: boolean } =
    {
      timer: undefined,
      yielded: false,
    };
  const stop = (): void => {
    globalThis.clearInterval(state.timer);
  };
  state.timer = globalThis.setInterval(() => {
    pollTakeover({ claimFile, onYield, ownerId, state, stop }).catch(stop);
  }, TAKEOVER_POLL_MS);
  state.timer.unref();
  return stop;
}

async function lockWithHandover(
  directory: string,
  ownerId: string,
  onCompromised: (error: Error) => void,
): Promise<() => Promise<void>> {
  try {
    return await lock(directory, { retries: 0, onCompromised });
  } catch (error) {
    if (!isLockHeldError(error)) {
      throw error;
    }
    const claimFile: string = takeoverPath(directory);
    try {
      await writeFile(claimFile, ownerId, { encoding: "utf8", mode: 0o600 });
    } catch {
      throw error;
    }
    try {
      return await lock(directory, { retries: HANDOVER_RETRIES, onCompromised });
    } finally {
      await rm(claimFile, { force: true });
    }
  }
}

/**
 * Acquires an exclusive directory lock, cooperatively asking any live Pi holder to flush and yield
 * when another process already owns the session, and polls for future handover requests.
 */
export async function acquireDirectoryLease({
  directory,
  onCompromised,
  onYield,
}: LeaseRequest): Promise<DirectoryLease> {
  const ownerId: string = randomUUID();
  const releaseLock = await lockWithHandover(directory, ownerId, onCompromised);
  await rm(takeoverPath(directory), { force: true });
  const stopWatching = watchTakeover(directory, ownerId, onYield);
  return {
    release: async () => {
      stopWatching();
      await releaseLock();
    },
  };
}
