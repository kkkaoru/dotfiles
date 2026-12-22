# Setup with Dotfiles

## Claudex

Claude CodeからCodex、Grok、Claude fallback、advisorを動的に使い分ける環境の導入と
使い方は[Claudex README](.config/claudex/README.md)を参照してください。

## Create sym links

```sh
./create-symlinks.sh
```

This also creates untracked `.pi/agent/packages/` links so Pi can resolve the
`./packages/...` entries in `.pi/agent/settings.json` after a fresh clone.

Grok config is managed the same way as Pi: only an allowlisted set of files
under `.grok/` is tracked. `create-symlinks.sh` merges those into `~/.grok`
and leaves sessions, auth, caches, and binaries on the machine.

oMLX is managed like Pi: `~/.omlx` is a symlink into this repository.
`model_settings.json` and `settings.json.example` are tracked. Model weights
under `.omlx/models/` are gitignored. After cloning:

```sh
./create-symlinks.sh
./scripts/setup-omlx.sh
```

That downloads `mlx-community/Qwen3.8-27B-4bit` and `incoai/Qwen3.8-27B-DFlash2`
and restarts oMLX. See `.omlx/README.md`. `create-symlinks.sh` also installs
`~/.local/bin/pi` (starts oMLX on demand) and an idle-stop LaunchAgent so
`omlx-server` does not stay resident after the model unloads.

DeepSWE/Pier eval leftovers (task images, job dirs) can be removed with:

```sh
./scripts/cleanup-deepswe-disk.sh
```

## Modifier sync across keyboards

`tools/modifier-sync` is a menu bar app that makes Shift, Control, Option, Command,
and Fn behave as one keyboard-wide state across every keyboard on the Mac. It
does not use Karabiner-Elements.

```sh
./scripts/install-modifier-sync.sh --if-needed
```

`create-symlinks.sh` runs this automatically. Grant Input Monitoring and
Accessibility once per machine in System Settings; the app asks macOS for both
when it starts and shows the state in its menu. See
[tools/modifier-sync/README.md](tools/modifier-sync/README.md).

## Apple Pro Apps / Executor MCP

Motion・Compressor・Final Cut Pro・Logic Pro・MainStageは、
[Swift製の機械連携MCP](tools/executor-apple-pro-apps/README.md)をExecutor経由で操作します。
公式CLI、FCPXML、プロジェクトファイル、CoreMIDI／OSCを優先し、公開APIで扱えない
操作だけ既存Peekabooを別MCPとして利用します。6つの利用Skillも `.agents/skills-stroage/apple-*/`
で管理しています。現状は登録済みプロトタイプで、Swiftの厳格な品質ゲートと
GUI権限が未完了です。ネイティブ境界の限定例外は承認済みです。対応範囲・検証状況・登録方法は
上記READMEを参照してください。

## Node.js

Use nodenv from anyenv

### Setup anyenv

```
anyenv install --init
```

## Install nodenv

```
anyenv install nodenv
```


## Dependency security

JavaScript dependencies are pinned in each component's `package.json` and `bun.lock`.
Use Bun, keep manifests and lockfiles together, and run the component's README checks
plus `bun audit` after updates. Audit the root CLI bundle as well as every local tool:

```sh
for lock in bun.lock tools/*/bun.lock; do
  (cd "$(dirname "$lock")" && bun audit) || exit 1
done
```

An ordinary install can leave obsolete nested packages in an existing `node_modules`.
After updating overrides, use `bun install --force --frozen-lockfile` and verify the
actually resolved dependency. If obsolete packages remain, replace only that generated
installation with a fresh frozen-lockfile installation; never move runtime databases
or credentials. A clean lockfile audit alone does not inspect those leftover packages.

CCR's `better-sqlite3` dependency needs its native addon installed. If Bun blocks its
install script, review that package's script and explicitly approve only that package
with `bun pm trust better-sqlite3`; do not blanket-trust dependencies. Verify with an
in-memory SQLite query before starting CCR. No Executor credentials or service setup
are involved in dependency verification.

The vendored MotherDuck pipeline has a separate `uv.lock`; see its
[dependency checks](.agents/skills-stroage/motherduck-build-data-pipeline/references/dlt-dbt-motherduck-project/README.md).
Rust components can be checked with `cargo audit --file tools/<component>/Cargo.lock`.
After updating loaded Pi dependencies, run `/reload` or start a new session.

## SHELL

Use fish with oh-my-fish


### Setup oh-my-fish

[How to install the official](https://github.com/oh-my-fish/oh-my-fish#installation)

```
curl -L https://get.oh-my.fish | fish
```

## OpenCode Go: 中国ホストモデルの利用許可を無効化する

OpenCode Go の DeepSeek など、中国でホストされるモデルの利用許可は
ワークスペース単位で変更します。無効化しても OpenCode の認証情報やモデル一覧は
削除されません。対象モデルを実行すると、再び opt-in を求めるエラーになります。

1. OpenCode にログインした状態で、エラーに表示された workspace URL を開きます。
   URL は通常 `https://opencode.ai/workspace/<workspace-id>/go` の形式です。
2. 対象のワークスペースを確認します。
3. Go の設定画面で `中国でホストされているモデルを有効にする` をオフにします。
4. 設定が保存されたことを確認して画面を閉じます。
5. 実行中の DeepSeek の claudex/OpenCode 子プロセスがあれば終了し、新しいセッションで再実行します。

認証状態の確認:

```sh
opencode auth list
opencode models
```

無効化後の動作を確認する場合は、対象モデルを実行します。opt-in を求めるエラーが
返れば、ワークスペース設定が無効になっています。

```sh
opencode run \
  --model opencode-go/deepseek-v4-flash \
  --variant max \
  --format json \
  "Return exactly OK"
```

この設定を無効化すると、中国でホストされるモデルは利用できなくなります。
データ所在地や組織のコンプライアンス要件を確認してから変更してください。

参考:

- [OpenCode Go 公式ドキュメント](https://dev.opencode.ai/docs/de/go/)
- [OpenCode Providers 公式ドキュメント](https://dev.opencode.ai/docs/providers)

## my-win self-update

`scripts/my-win-update.sh` runs on the Windows machine itself (Git Bash) and keeps
that box from drifting: it fast-forwards the dotfiles checkout, copies the tracked
`.pi/agent` config files into `~/.pi/agent`, and upgrades Pi with Bun. Extension and
package links point into the checkout, so a pull updates them in place.

```sh
# from the Mac
ssh my-win '~/ghq/github.com/kkkaoru/dotfiles/scripts/my-win-update.sh --status'
ssh my-win '~/ghq/github.com/kkkaoru/dotfiles/scripts/my-win-update.sh'
# first-time task registration on my-win (daily 09:00 + 5 min after logon)
ssh my-win '~/ghq/github.com/kkkaoru/dotfiles/scripts/my-win-update.sh --install-task'
```

Log: `~/.local/state/my-win-update.log`. A checkout with local edits is reported
and left alone. New extension directories still need `create-symlinks.sh` once.

Git for Windows and Bun are winget packages that install machine-wide, and the task
runs as a standard user, so upgrading them there would block on a UAC prompt. The
task reports the pending ids instead; upgrade them yourself in an admin shell:

```sh
winget upgrade Git.Git Oven-sh.Bun
```

## my-win PLaMo translate

my-win serves PLaMo 3 Translate 0.8B itself, on its Radeon RX 6900 XT (RDNA 2) through
llama.cpp's Vulkan backend, so Pi and dsh sessions on that box translate without the Mac.
`scripts/plamo-win-service.sh` manages the server over SSH; the `PlamoTranslateStart`
scheduled task runs `scripts/plamo-win-start.ps1` at logon with all layers offloaded
(`-ngl 99`), flash attention off, eight slots (65536 context, 8192 per slot) so concurrent
translations batch, and six threads for the Ryzen 5 3600's physical cores. Flash attention
is off because its Vulkan shader on RDNA 2 is ~10x slower than the normal path on
400-800-token prompts (pp 8099 vs 795 tok/s); decode is ~5% slower. The eight slots cut an
eight-request burst from 538 ms to 253 ms. After 60 s idle the server sleeps
(`--sleep-idle-seconds 60`), dropping its GPU memory from 819 MB to 3 MB; the next
translation wakes it in about 2.4 s.

```sh
./scripts/plamo-win-service.sh install   # copy the launcher, register the task, start it
./scripts/plamo-win-service.sh status    # /v1/models on port 18555 + the task state
./scripts/plamo-win-service.sh reload    # updated launcher, restart
./scripts/plamo-win-service.sh stop
```

The model (`~/.local/share/plamo-translate/plamo-3-translate-0.8b-Q4_K_M.gguf`) and
llama.cpp (`~/.local/share/plamo-translate/llama.cpp`, Vulkan build b12360) are installed
on my-win by `scripts/setup-plamo-translate.sh` from Git Bash. The Vulkan backend reports
`warp size: 32`, `int dot: 1` and `fp16: 1` on this GPU, and the CPU backend picks the
AVX2/FMA `haswell` DLL for Zen 2. Log: `~/.local/state/plamo-translate/serve.log`.
