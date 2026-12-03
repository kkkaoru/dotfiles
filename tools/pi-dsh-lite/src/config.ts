/** Runs with bun. Environment and model gating for the lightweight DSH anchor. */

import process from "node:process";
import { DEFAULT_MODEL_PATTERN, ENABLED_ENV, MODEL_ENV } from "./constants.ts";

export interface LiteConfig {
  enabled: boolean;
  modelPatterns: string[];
}

export interface ModelIdentity {
  id?: string;
  name?: string;
  provider?: string;
}

const TRUTHY = new Set(["1", "true", "yes", "on"]);
const FALSY = new Set(["0", "false", "no", "off"]);

function parseEnabled(raw: string | undefined): boolean {
  if (raw === undefined) {
    return true;
  }
  const normalized = raw.trim().toLowerCase();
  if (TRUTHY.has(normalized)) {
    return true;
  }
  if (FALSY.has(normalized)) {
    return false;
  }
  return true;
}

function parsePatterns(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim().length === 0) {
    return [DEFAULT_MODEL_PATTERN];
  }
  return raw
    .split(",")
    .map((pattern) => pattern.trim().toLowerCase())
    .filter((pattern) => pattern.length > 0);
}

/** Read process environment once per call so tests can vary it without module state. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): LiteConfig {
  return {
    enabled: parseEnabled(env[ENABLED_ENV]),
    modelPatterns: parsePatterns(env[MODEL_ENV]),
  };
}

export function matchesModel(identity: ModelIdentity, patterns: readonly string[]): boolean {
  if (patterns.length === 0) {
    return false;
  }
  const haystack = [identity.id, identity.name, identity.provider]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
  return patterns.some((pattern) => pattern === "*" || haystack.includes(pattern));
}
