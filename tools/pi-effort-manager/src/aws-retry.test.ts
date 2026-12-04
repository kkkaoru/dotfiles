// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import { applyAwsRetryEnv } from "./aws-retry.ts";

it("gives the AWS SDK adaptive retries when the shell set none", () => {
  const env: Record<string, string | undefined> = {};
  applyAwsRetryEnv(env);
  expect(env).toStrictEqual({ AWS_RETRY_MODE: "adaptive", AWS_MAX_ATTEMPTS: "8" });
});

it("fills a blank setting but keeps one the shell set explicitly", () => {
  const env: Record<string, string | undefined> = {
    AWS_RETRY_MODE: "standard",
    AWS_MAX_ATTEMPTS: "",
  };
  applyAwsRetryEnv(env);
  expect(env).toStrictEqual({ AWS_RETRY_MODE: "standard", AWS_MAX_ATTEMPTS: "8" });
});
