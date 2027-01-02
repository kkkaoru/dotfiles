const HOST = "http://127.0.0.1:18555";
const STOP = ["<|plamo:tag|>", "<|plamo:bos|>"];

export function plamoPrompt(text: string, lang: string): string {
  const polite = lang === "ja" ? "<|plamo:key|>form<|plamo:val|>polite" : "";
  return "<|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input<|plamo:msg|>" + text + "<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>" + lang + polite + "<|plamo:msg|>";
}

async function waitReady(timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(HOST + "/v1/models", { signal: AbortSignal.timeout(2000) });
      if (r.ok) return true;
    } catch {}
    await new Promise((res) => setTimeout(res, 250));
  }
  return false;
}

export async function plamoStatus(): Promise<string> {
  try {
    const r = await fetch(HOST + "/v1/models", { signal: AbortSignal.timeout(3000) });
    return await r.text();
  } catch (e: any) {
    return JSON.stringify({ running: false, error: String(e?.message ?? e) });
  }
}

export async function plamoTranslate(text: string, lang: string): Promise<string> {
  if (!(await waitReady())) throw new Error("PLaMo server is not reachable at 127.0.0.1:18555; run scripts/setup-plamo-translate.sh");
  const maxTokens = Math.min(4096, Math.max(256, text.length * 4));
  const r = await fetch(HOST + "/v1/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ prompt: plamoPrompt(text, lang), max_tokens: maxTokens, temperature: 0, stop: STOP }),
  });
  if (!r.ok) throw new Error("PLaMo completion failed: " + r.status + " " + (await r.text()));
  const body: any = await r.json();
  const out = body?.choices?.[0]?.text;
  if (typeof out !== "string") throw new Error("PLaMo returned no text: " + JSON.stringify(body).slice(0, 500));
  return out.trim();
}
