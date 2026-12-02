import { describe, expect, test } from "vitest";
import hideRedactedThinking from "./index.ts";

type MessageEndHandler = (event: { message: unknown }, context: unknown) => Promise<unknown>;

function harness(): (message: unknown) => Promise<unknown> {
  const handlers = new Map<string, MessageEndHandler>();
  hideRedactedThinking({
    on: (name: string, handler: MessageEndHandler) => handlers.set(name, handler),
  } as unknown as Parameters<typeof hideRedactedThinking>[0]);
  const handler = handlers.get("message_end");
  if (handler === undefined) {
    throw new Error("message_end was not registered");
  }
  return async (message) => handler({ message }, {});
}

const assistant = (...content: unknown[]): unknown => ({ role: "assistant", content });

describe("hideRedactedThinking", () => {
  test("blanks the placeholder and keeps the encrypted signature", async () => {
    const answer = await harness()(
      assistant({
        type: "thinking",
        thinking: "[Reasoning redacted]",
        thinkingSignature: "cnsuX2V5",
        redacted: true,
      }),
    );
    expect(answer).toEqual({
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", thinkingSignature: "cnsuX2V5", redacted: true },
        ],
      },
    });
  });

  test("leaves readable thinking alone", async () => {
    expect(
      await harness()(assistant({ type: "thinking", thinking: "17 times 23 is 391" })),
    ).toBeUndefined();
  });

  test("leaves other content alone", async () => {
    expect(await harness()(assistant({ type: "text", text: "391" }))).toBeUndefined();
  });

  test("ignores a redacted block that is already blank", async () => {
    expect(
      await harness()(assistant({ type: "thinking", thinking: "", redacted: true })),
    ).toBeUndefined();
  });

  test("ignores every other role", async () => {
    expect(await harness()({ role: "user", content: "hi" })).toBeUndefined();
  });

  test("keeps the neighbouring blocks of a mixed message", async () => {
    const answer = await harness()(
      assistant(
        {
          type: "thinking",
          thinking: "[Reasoning redacted]",
          thinkingSignature: "sig",
          redacted: true,
        },
        { type: "text", text: "391" },
      ),
    );
    expect(answer).toEqual({
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", thinkingSignature: "sig", redacted: true },
          { type: "text", text: "391" },
        ],
      },
    });
  });
});
