/**
 * PLaMo 3 Translate over a local server this bundle starts itself: an
 * OpenAI-shaped endpoint on 127.0.0.1:18555 that answers raw PFML3 prompts on
 * /v1/completions.
 *
 * Pure helpers only, so the Cordis plugin stays glue.
 */

/** The chat template's PFML3 form; the tokenizer adds BOS. */
export const plamoPrompt = (text, lang) =>
  `<|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input<|plamo:msg|>${text}<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>${lang}<|plamo:msg|>`

const STOP = ['<|plamo:tag|>', '<|plamo:bos|>']
// Enough for one prompt; a longer text is left as written rather than truncated.
const MAX_TOKENS = 4096
// The model decodes one request at a time; a text past this stays English so one reply
// cannot hold the server for minutes.
const MAX_CHARS = 1500
const KANA = /[\u3040-\u30ff]/g
const HAN = /[\u3400-\u9fff]/g
const LETTER = /\p{L}/gu
const NON_LATIN = /[^\s\p{P}\p{S}\p{N}\u0000-\u024f]/gu
const JAPANESE_SHARE = 0.3

const count = (text, pattern) => text.match(pattern)?.length ?? 0

/**
 * Spans the reader must be able to copy exactly: fenced and inline code, 「」
 * or "" quotes, and paths, URLs or file names. The translation model rewrites
 * them (it turned `/var/folders/…/pi-clipboard-….png` into prose), so they are
 * swapped for placeholders and put back after it answers.
 */
const ENCLOSED = /```[\s\S]*?```|`[^`\n]*`|「[^」\n]*」|"[^"\n]*"|(?:^|[\s("'`])(?:~\/|\/|[A-Za-z]:\\|https?:\/\/)\S|\S+\.(?:png|jpe?g|gif|webp|json|jsonl|ya?ml|toml|ts|tsx|js|mjs|py|sh|md|txt|csv|zst|log)\b/gu
const placeholder = (index) => `⟦${index}⟧`

/**
 * Hide every enclosed span behind a placeholder.
 * @returns the masked text and the spans, in placeholder order.
 */
export function protectEnclosed(text) {
  const spans = []
  const masked = text.replace(ENCLOSED, (span) => placeholder(spans.push(span) - 1))
  return { masked, spans }
}

/**
 * Put the spans back.
 * @returns the restored text, or null when the answer lost a placeholder — the
 * caller then keeps the source text, because a guessed span is worse than an
 * untranslated line.
 */
export function restoreEnclosed(text, spans) {
  let out = text
  for (let index = 0; index < spans.length; index += 1) {
    const token = placeholder(index)
    if (!out.includes(token)) return null
    out = out.split(token).join(spans[index])
  }
  return out
}

/** Whether `text` already reads as `lang`; only ja and en are judged. */
export function isInLanguage(text, lang) {
  if (text.trim().toLowerCase() === 'continue') return true
  const letters = count(text, LETTER)
  if (letters === 0) return true
  if (lang === 'ja') return count(text, KANA) > 0 && (count(text, KANA) + count(text, HAN)) / letters >= JAPANESE_SHARE
  return count(text, NON_LATIN) === 0
}

/** The first choice's text, or null for a body that is not a completion. */
export function completionText(body) {
  const choice = Array.isArray(body?.choices) ? body.choices[0] : undefined
  return typeof choice?.text === 'string' ? choice.text : null
}

/**
 * Translate one text, or return it unchanged when the server is down, slow or
 * returns something unusable: a prompt must never be lost to a translation.
 * @param fetchImpl - fetch-shaped function.
 * @param endpoint - server origin, e.g. `http://127.0.0.1:18555`.
 * @param text - source text.
 * @param lang - target language tag.
 * @param timeoutMs - deadline for the whole request.
 * @returns translated text, or `text` when nothing usable arrived.
 */
export async function translateText(fetchImpl, endpoint, text, lang, timeoutMs = 60_000) {
  // Enclosed spans never reach the model, so it cannot rewrite them.
  const { masked, spans } = protectEnclosed(text)
  if (masked.length > MAX_CHARS) return text
  try {
    const response = await fetchImpl(`${endpoint}/v1/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: plamoPrompt(masked, lang),
        max_tokens: Math.min(MAX_TOKENS, 64 + Math.ceil(masked.length * 2)),
        temperature: 0,
        stop: STOP,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return text
    const out = completionText(await response.json())
    if (out === null || out.trim() === '') return text
    if (spans.length === 0) return out.trim()
    const restored = restoreEnclosed(out.trim(), spans)
    return restored === null ? text : restored
  } catch {
    return text
  }
}

/**
 * Rewrite the text parts of one prompt into the prompt language, keeping every
 * other part as it arrived.
 * @param parts - `SessionPromptRequest.content`.
 * @param translate - one text through the server.
 * @param lang - target language tag.
 * @returns the same parts with translatable text replaced.
 */
export async function translateParts(parts, translate, lang) {
  return await Promise.all(parts.map(async (part) => {
    if (part?.type !== 'text' || typeof part.text !== 'string' || isInLanguage(part.text, lang)) return part
    return { ...part, text: await translate(part.text) }
  }))
}
