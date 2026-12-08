# pi-prompt-cache

Shows how much of every request the provider served from its prompt cache, names what broke the
prefix when a large prompt was recomputed, and stops paying for cache writes the provider never
serves back.

`/cache` prints the session's hit rate and the last few prompts the provider recomputed. The same
percentage sits in the status line as `cache 93%`.

A line appears in the chat when a prompt of 8000 tokens or more came back mostly uncached:

- `Cache break: 79403 tokens recomputed after the tools changed.` — the request itself changed the
  prefix: the model, a tool definition, the system prompt, or an earlier message. Informational: the
  cost was the change you asked for.
- `Cache miss: … although the prefix was unchanged; the provider dropped it.` — nothing in the
  request changed, so the entry was evicted or the request landed on another instance. This one is a
  warning, because it is the only case that costs tokens for no reason. Reported once per session,
  because repeating it would only repeat the same fact. It is not reported for a session's first
  request, or for one whose previous reply came back with nothing cached: there was no entry to drop.

The prefix is fingerprinted as four parts — model, system prompt, tool definitions, and the messages
— so a normal turn (which only appends) never counts as a change, and switching model is named as
the cause instead of being blamed on the provider. Cache breakpoints are removed before the
fingerprint is taken, so a provider that marks the latest message on every request is not reported
as changing the messages each turn.

## The write premium

A cache write is billed above the input price, so caching only pays while the provider serves the
written prefix back as reads. When it does not — an inference profile that routes each request to a
fresh instance, for instance — every turn pays the premium for a cache entry nobody reads.

After four requests that asked for a write and read back under a tenth of what was written, the
extension drops the breakpoints that follow the system prompt and the tools for the rest of the
session, and says so once:

```
Cache writes are not paying off: 80,000 tokens written, 0 read back. Breakpoints after the system prompt are off for this session.
```

The system prompt and the tools keep theirs: both are stable within a session, so a provider that
does serve them still finds that prefix cached. The decision is per session and is not persisted;
the next session starts with every breakpoint back.

The ledger is a Pi Durable document in `<session file>.cache-durable/`, so `/resume` and
`/reload` keep the same numbers. It holds the newest 200 requests.

## Install

`./create-symlinks.sh` links this directory to `~/.pi/agent/extensions/prompt-cache`. Start a new
session after installing.

`tools/pi-cf-affinity-extension` is what makes the hits happen: it pins a session to one Workers AI
instance. This extension only reports.

## Check

```sh
bun install
bun run check
```
