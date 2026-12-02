# pi-hide-redacted-thinking

Bedrock models such as `global.amazon.ergo-1.0` always reason, and they return that
reasoning encrypted: a thinking block whose text is only `[Reasoning redacted]` while the
ciphertext sits in `thinkingSignature`. pi renders the placeholder, so every reply leaves a
`[Reasoning redacted]` line in the transcript and in the session file.

This extension blanks the text of a thinking block that is marked `redacted` when the
assistant message is finalized. The encrypted `thinkingSignature` stays untouched, so the
block is still replayed to the provider on the next turn and multi-turn continuity is kept.
Thinking from models that return plaintext reasoning is not touched, and `hideThinkingBlock`
stays off.

```sh
bun run check   # format, lint, typecheck, tests with coverage
```

Loaded through `~/.pi/agent/extensions/hide-redacted-thinking`, which
`create-symlinks.sh` links to this directory.

The extension only touches messages finalized after it loads, so history written earlier keeps
its placeholder. Blank it in place (the signature is left alone) for every session file except
the one a running pi has open:

```sh
cd ~/.pi/agent/sessions
grep -rl 'Reasoning redacted' . --include='*.jsonl' |
  grep -v -e "$LIVE_SESSION_ID" -e -- '-durable/' |
  while read -r f; do
    jq -c 'walk(if type=="object" and .type=="thinking" and .thinking=="[Reasoning redacted]"
           then .thinking="" else . end)' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  done
```
