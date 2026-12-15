# dsh-plamo-translate

Japanese in the UI, English everywhere the DeepSeek Harness records anything.

Two halves, one bundle:

- **Host** (`index.js`) rewrites the text parts of a prompt from Japanese to English inside `sessionController.prompt`, before the prompt is admitted. The Session stores what the model reads, so the history stays English — translating after admission would leave Japanese in it. Every client (Web, Desktop, ACP) reaches a Session through that one Remote, so one wrap covers all of them.
- **Browser** (`client.js`) renders replies in Japanese and runs one serialized pass over the page's visible text nodes, newest first, fetched from the Host route below. Only the display changes; the stored message stays English.

Both halves talk HTTP to a local PLaMo 3 Translate server (`http://127.0.0.1:18555`, `/v1/completions`, PFML3 prompt). The plugin owns that server: `server.js` probes `/v1/models` and spawns `~/.local/share/plamo-swift/plamo-swift serve` when nothing answers, so no other tool has to be running.

Translation is best effort everywhere: a server that is down, slow, or answers nothing usable leaves the original text on screen and the typed prompt unchanged, because losing a prompt or hiding a reply is worse than reading English.

## Layout

| File | Role |
| --- | --- |
| `index.js` | Cordis Host plugin: prompt wrap, server start, plus `POST /dsh-plamo-translate/translate` |
| `translate.js` | Pure helpers: language check, PFML3 prompt, completion parsing, part rewrite |
| `server.js` | Starts the local PLaMo server when the endpoint is down |
| `client.js` | Client bundle (`window.__ModuleLoader__.load`): the translating assistant node |
| `cordis.patch.yml` | Bundle layer inserting the row; `endpoint` and `promptLanguage` live here |

## Install

```sh
dsh plugin --profile web add ~/ghq/github.com/kkkaoru/dotfiles/tools/dsh-plamo-translate
dsh plugin --profile desktop add ~/ghq/github.com/kkkaoru/dotfiles/tools/dsh-plamo-translate
```

Restart the profile. `headless` mounts no `sessionController`, so the row stays pending there and headless prompts are not translated.

## Test

```sh
cd tools/dsh-plamo-translate && node --test
```

Covers the language check, prompt building, completion parsing, the fail-open paths, the admission wrap (translated content admitted, English untouched, unwrap on unload), and the browser renderer (English until the translation is cached, Japanese after, no shell for a tool-only node).

## Limits

- One pass runs at a time, at most 12 requests per pass, newest first; text over 1500 characters stays English so one long block cannot hold the server for minutes.
- Hidden or collapsed text (including collapsed reasoning) and code, paths, URLs and file names are skipped; strings already Japanese settle without a request.
- File mentions and image-path resolution in replies are not carried over by the replacement renderer.
