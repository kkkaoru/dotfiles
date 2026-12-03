/** Runs with bun. Tests for environment and model gating. */

import { describe, expect, it } from "vitest";
import { matchesModel, readConfig } from "./config.ts";

describe("readConfig", () => {
  it("defaults to enabled for DeepSeek", () => {
    expect(readConfig({})).toStrictEqual({ enabled: true, modelPatterns: ["deepseek"] });
  });

  it.each(["1", "true", "TRUE", "yes", "on", " On "])("accepts truthy value %s", (value) => {
    expect(readConfig({ PI_DSH_LITE: value }).enabled).toBe(true);
  });

  it.each(["0", "false", "FALSE", "no", "off", " Off "])("accepts falsy value %s", (value) => {
    expect(readConfig({ PI_DSH_LITE: value }).enabled).toBe(false);
  });

  it("falls back to enabled for an invalid value", () => {
    expect(readConfig({ PI_DSH_LITE: "maybe" }).enabled).toBe(true);
  });

  it("uses the default pattern for blank model configuration", () => {
    expect(readConfig({ PI_DSH_LITE_MODELS: "   " }).modelPatterns).toStrictEqual(["deepseek"]);
  });

  it("normalizes comma-separated model patterns", () => {
    expect(
      readConfig({ PI_DSH_LITE_MODELS: " DeepSeek, KIMI ,,Qwen " }).modelPatterns,
    ).toStrictEqual(["deepseek", "kimi", "qwen"]);
  });

  it("returns no patterns when every entry is blank", () => {
    expect(readConfig({ PI_DSH_LITE_MODELS: " , , " }).modelPatterns).toStrictEqual([]);
  });
});

describe("matchesModel", () => {
  it("rejects an empty pattern list", () => {
    expect(matchesModel({ id: "deepseek-v4" }, [])).toBe(false);
  });

  it("matches the wildcard", () => {
    expect(matchesModel({}, ["*"])).toBe(true);
  });

  it("matches id, name, and provider case-insensitively", () => {
    expect(matchesModel({ id: "DeepSeek-V4", name: "Flash", provider: "Workers" }, ["flash"])).toBe(
      true,
    );
    expect(
      matchesModel({ id: "DeepSeek-V4", name: "Flash", provider: "Workers" }, ["workers"]),
    ).toBe(true);
    expect(
      matchesModel({ id: "DeepSeek-V4", name: "Flash", provider: "Workers" }, ["deepseek"]),
    ).toBe(true);
  });

  it("ignores missing identity fields and reports a miss", () => {
    expect(matchesModel({ name: "GPT" }, ["deepseek"])).toBe(false);
  });
});
