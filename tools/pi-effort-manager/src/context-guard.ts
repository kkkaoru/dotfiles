// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import { providerSessionHeaders } from "./provider-session-headers.ts";
export { providerSessionHeaders, type SessionHeaderTarget } from "./provider-session-headers.ts";
import {
  createAssistantMessageEventStream,
  uuidv7,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  compact,
  serializeConversation,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
  type CompactionResult,
} from "@earendil-works/pi-coding-agent";
import {
  boundNativeSummary,
  nativeCompactionInstructions,
  summaryInputBudget,
} from "./bounded-summary.ts";
import { summarizeDurably } from "./durable-summary.ts";
import {
  effectiveCompactionWindow,
  retainedUserRequests,
  summaryWithoutRequests,
} from "./request-ledger.ts";
import { pruneOversizedToolResults } from "./tool-result-pruner.ts";
export {
  isAutomatedUserMessage,
  retainedUserRequests,
  summaryWithoutRequests,
} from "./request-ledger.ts";

type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

export interface GuardHost {
  readonly on: (event: "session_before_compact", handler: typeof guardedCompaction) => void;
  readonly getThinkingLevel: () => ThinkingLevel;
}

export interface GuardContext {
  readonly model: Model<Api> | undefined;
  readonly modelRegistry: Pick<ExtensionContext["modelRegistry"], "complete">;
  readonly ui: Pick<ExtensionContext["ui"], "notify">;
  readonly sessionManager?: Pick<ExtensionContext["sessionManager"], "getSessionFile">;
}

const MAX_OUTPUT_TOKENS = 8192;
const OUTPUT_WINDOW_DIVISOR = 8;
const PROVIDER_MAX_RETRIES = 6;
/** Tokens Pi's own summarization prompt adds on top of the history it summarizes. */
const SUMMARIZATION_PROMPT_TOKENS = 4096;
/** Pi caps its summary output at this share of the compaction reserve. */
const SUMMARY_RESERVE_SHARE = 0.8;
/**
 * Pi's checkpoint prompt compresses a history into roughly an eighth of its tokens at its tightest,
 * so a history at 8x the output cap fills that cap and a length stop aborts the compaction. Deferring
 * at half of it leaves the summary half the cap: Pi's own records never crossed a 7.5:1 ratio, and the
 * ones on an 8192-token cap model used 86-99% of it.
 */
const SUMMARY_COMPRESSION_RATIO = 4;
const MAX_NATIVE_SUMMARY_BYTES = 12_000;
const MIN_NATIVE_SUMMARY_BYTES = 2048;
const NATIVE_SUMMARY_TARGET_RATIO = 0.6;
/**
 * Pi summarizes a compaction in one request: the retained turns stay out of the input and the output
 * is capped by the compaction reserve, so Pi handles the compaction itself whenever that request
 * fits in the context window. Deferring to it keeps a long history in a single call instead of
 * dropping the middle of it in bounded segments.
 *
 * That single request must also be able to hold the summary Pi's prompt asks for. Pi stops it at
 * `min(0.8 * reserveTokens, maxTokens)` output tokens and treats a length stop as a failure
 * ("Summarization failed: generation hit the token cap and the summary is incomplete"), which
 * aborts the whole compaction without a fallback. A history that needs far more compression than
 * Pi's summaries achieve is therefore handled in bounded segments instead.
 */
export function piCompactionFits(
  preparation: SessionBeforeCompactEvent["preparation"],
  { contextWindow, maxTokens }: Pick<Model<Api>, "contextWindow" | "maxTokens">,
): boolean {
  const { tokensBefore, settings } = preparation;
  const reservedShare = Math.floor(SUMMARY_RESERVE_SHARE * settings.reserveTokens);
  // Catalogs that set maxTokens >= contextWindow clamp output to remaining context, not a fixed reservation.
  const declaredOutput = maxTokens > 0 && maxTokens < contextWindow ? maxTokens : 0;
  const outputCap = declaredOutput > 0 ? Math.min(reservedShare, declaredOutput) : reservedShare;
  const outputTokens = Math.max(settings.reserveTokens, declaredOutput);
  const historyTokens = tokensBefore - settings.keepRecentTokens;
  return (
    historyTokens <= SUMMARY_COMPRESSION_RATIO * outputCap &&
    historyTokens + outputTokens + SUMMARIZATION_PROMPT_TOKENS <= contextWindow
  );
}

export function nativeSummaryBudget(
  preparation: SessionBeforeCompactEvent["preparation"],
  contextWindow: number,
): number {
  const threshold: number =
    effectiveCompactionWindow(preparation.settings.reserveTokens, contextWindow) ?? contextWindow;
  const remainingTokens: number = Math.max(0, threshold - preparation.settings.keepRecentTokens);
  return Math.min(
    MAX_NATIVE_SUMMARY_BYTES,
    Math.max(MIN_NATIVE_SUMMARY_BYTES, Math.floor(remainingTokens / 4)),
  );
}

async function nativeSummary(
  options: {
    event: SessionBeforeCompactEvent;
    context: GuardContext;
    requests: string;
    previousSummary: string;
  },
  thinkingLevel: ThinkingLevel | undefined,
): Promise<CompactionResult | undefined> {
  const { event, context, requests, previousSummary } = options;
  const { model, modelRegistry } = context;
  const hasHistory: boolean =
    event.preparation.messagesToSummarize.length > 0 ||
    event.preparation.turnPrefixMessages.length > 0;
  if (
    model === undefined ||
    (requests.length === 0 && previousSummary.length === 0 && !hasHistory)
  ) {
    return undefined;
  }
  const maxSummaryBytes: number = nativeSummaryBudget(event.preparation, model.contextWindow);
  const targetChars: number = Math.floor(maxSummaryBytes * NATIVE_SUMMARY_TARGET_RATIO);
  const result = await compact(
    { ...event.preparation, previousSummary },
    model,
    undefined,
    undefined,
    nativeCompactionInstructions(event.customInstructions, targetChars),
    event.signal,
    thinkingLevel,
    async (selectedModel, requestContext, requestOptions) => {
      const sessionId = requestOptions?.sessionId ?? uuidv7();
      const response = await modelRegistry.complete(selectedModel, requestContext, {
        ...requestOptions,
        sessionId,
        headers: {
          ...requestOptions?.headers,
          ...providerSessionHeaders(selectedModel, sessionId),
        },
      });
      const stream = createAssistantMessageEventStream();
      stream.end(response);
      return stream;
    },
  );
  return { ...result, summary: boundNativeSummary(result.summary, maxSummaryBytes) + requests };
}

function summarySource(event: SessionBeforeCompactEvent, previousSummary: string): string {
  const { preparation } = event;
  return [
    previousSummary,
    serializeConversation(
      pruneOversizedToolResults(
        convertToLlm([...preparation.messagesToSummarize, ...preparation.turnPrefixMessages]),
      ),
    ),
    event.customInstructions === undefined
      ? ""
      : `Summary focus requested by user: ${event.customInstructions}`,
  ].join("\n\n");
}

// Pi's single-call summary keeps a long history whole, so it is used unless the history is too big.
const fitsNativeSummary = (
  { reason, preparation }: SessionBeforeCompactEvent,
  model: Model<Api>,
  text: string,
): boolean =>
  reason !== "overflow" &&
  (piCompactionFits(preparation, model) ||
    (model.contextWindow >= 8192 &&
      Buffer.byteLength(text, "utf8") < summaryInputBudget(model.contextWindow) / 2));

function compactionSessionFile(context: GuardContext): string | undefined {
  return context.sessionManager?.getSessionFile();
}

/** `thinkingLevel` is Pi's level at compaction start, already switched to `compactionEffort`. */
export async function guardedCompaction(
  event: SessionBeforeCompactEvent,
  context: GuardContext,
  thinkingLevel?: ThinkingLevel,
): Promise<{ compaction: CompactionResult } | { cancel: true } | undefined> {
  try {
    if (context.model === undefined) {
      return undefined;
    }
    const { model } = context;
    if (model.provider === "cursor") {
      return undefined;
    }
    const { preparation } = event;
    const requests: string = retainedUserRequests(preparation, model.contextWindow);
    const previousSummary: string = summaryWithoutRequests(preparation.previousSummary);
    const text: string = summarySource(event, previousSummary);
    if (fitsNativeSummary(event, model, text)) {
      const compaction = await nativeSummary(
        { event, context, requests, previousSummary },
        thinkingLevel,
      );
      return compaction === undefined ? undefined : { compaction };
    }
    context.ui.notify(
      "Compacting oversized history in bounded segments. Original history is preserved.",
      "info",
    );
    const sessionId: string = uuidv7();
    const result = await summarizeDurably({
      sessionFile: compactionSessionFile(context),
      identity: JSON.stringify({ model, firstKeptEntryId: preparation.firstKeptEntryId }),
      text,
      contextWindow: model.contextWindow,
      signal: event.signal,
      onRecovery: (notice): void => context.ui.notify(notice, "warning"),
      complete: async (prompt) =>
        context.modelRegistry.complete(
          model,
          {
            messages: [
              { role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() },
            ],
          },
          {
            signal: event.signal,
            maxTokens: Math.min(
              MAX_OUTPUT_TOKENS,
              model.maxTokens > 0 ? model.maxTokens : MAX_OUTPUT_TOKENS,
              Math.floor(model.contextWindow / OUTPUT_WINDOW_DIVISOR),
            ),
            reasoning: "low",
            cacheRetention: "none",
            sessionId,
            maxRetries: PROVIDER_MAX_RETRIES,
            headers: providerSessionHeaders(model, sessionId),
          },
        ),
    });
    return {
      compaction: {
        summary: result.text + requests,
        firstKeptEntryId: preparation.firstKeptEntryId,
        tokensBefore: preparation.tokensBefore,
        usage: result.usage,
        details: {
          readFiles: [...preparation.fileOps.read],
          modifiedFiles: [
            ...new Set([...preparation.fileOps.written, ...preparation.fileOps.edited]),
          ],
        },
      },
    };
  } catch (error: unknown) {
    // Throwing from a hook would let Pi fall back to the same oversized request.
    context.ui.notify(error instanceof Error ? error.message : String(error), "error");
    return { cancel: true };
  }
}

export default function contextGuard(pi: GuardHost): void {
  pi.on("session_before_compact", async (event, context) =>
    guardedCompaction(event, context, pi.getThinkingLevel()),
  );
}
