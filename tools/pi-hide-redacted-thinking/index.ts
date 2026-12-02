import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Encrypted reasoning arrives as a thinking block whose text is only the provider's
 * placeholder; the ciphertext is what `thinkingSignature` carries back to the model.
 * Blank the text so the transcript keeps no placeholder, and keep the payload.
 */
function withoutPlaceholder(message: AssistantMessage): AssistantMessage | undefined {
  let changed = false;
  const content = message.content.map((block) => {
    if (block.type !== "thinking" || block.redacted !== true || block.thinking === "") {
      return block;
    }
    changed = true;
    return { ...block, thinking: "" };
  });
  return changed ? { ...message, content } : undefined;
}

export default function hideRedactedThinking(pi: ExtensionAPI): void {
  pi.on("message_end", async (event) => {
    if (event.message.role !== "assistant") {
      return;
    }
    const message = withoutPlaceholder(event.message);
    return message === undefined ? undefined : { message };
  });
}
