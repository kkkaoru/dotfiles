/**
 * Japanese replies, English history.
 *
 * The Session stores what the model wrote, which is English, so translating on
 * the way in would change history. This bundle translates on the way out: it
 * takes over the assistant Chat node and renders each reply's text blocks in
 * Japanese, read from the Host route the node half serves. Reasoning stays as
 * written (one shortcut: translating it too would double the model calls).
 *
 * Nothing here may hide a reply: an unreachable server, a slow answer, or a
 * translation that never arrives leaves the English text on screen.
 *
 * The reply renderer below is a port of the shipped `AssistantMarkdown`: the
 * shipped one is not exported, so shadowing the node means reproducing its
 * block loop. Only the `text` case differs — every other block kind (reasoning,
 * images, tool-call heads, unknown payloads, the stopped marker) renders as
 * shipped, including the Turn-level reasoning folding.
 *
 * Two Host routes keep this half observable and updatable without a desktop
 * restart: `/version` answers the Host's build id, and a changed id loads the
 * rebuilt bundle as a fresh script that replaces the reply implementation in
 * place — no page reload, so the open session and a running turn survive.
 * `/diag` records what happened here.
 */

// Captured while this script runs; a hot update re-reads this same URL with a
// cache-busting query so the browser fetches the new bytes.
const SELF_URL = typeof document === 'undefined' ? undefined : document.currentScript?.src

/**
 * The bundle body as a plain function. The loader enters it once; every later
 * load of a rebuilt bundle goes through `__plamoBundle` with the `require` the
 * loader already handed this plugin. Registering the slots again would be a
 * second declaration of the same entry, which the slot registry rejects.
 */
function bundleFactory(require) {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const {
      DisclosureRow, IconThinkOutlineRegular, JsonBlock, MarkdownText,
    } = require('@deepseek-ai/dsh-client-ui-primitives')

    // The shipped renderer resolves authored local image paths through this
    // helper. It is a separate package, so a missing one must not break the
    // reply: without it, local image paths simply render as authored.
    let fileMediaUrl
    try {
      ({ fileMediaUrl } = require('@deepseek-ai/dsh-util-workspace-path'))
    } catch {
      fileMediaUrl = undefined
    }

    const ROUTE = '/dsh-plamo-translate/translate'
    const VERSION_ROUTE = '/dsh-plamo-translate/version'
    const DIAG_ROUTE = '/dsh-plamo-translate/diag'
    /** The Host serves this bundle's current source here, for in-place updates. */
    const CLIENT_ROUTE = '/dsh-plamo-translate/client.js'
    /** How often to ask whether the Host rebuilt the plugin. */
    const VERSION_POLL_MS = 5000
    /** English text → Japanese, so reopening a session costs no model calls.
     *  Shared across hot swaps: a new bundle instance keeps earlier translations.
     *  Persisted too, because a restart used to throw every translation away and
     *  the newest replies never got their turn before the model queue caught up. */
    const CACHE_KEY = 'plamo-translate-cache-v1'
    const cache = globalThis.__plamoTranslateCache ??= (() => {
      const restored = new Map()
      try {
        const stored = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '[]')
        if (Array.isArray(stored)) {
          for (const pair of stored) {
            if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') restored.set(pair[0], pair[1])
          }
        }
      } catch { /* a broken cache only costs a slower start */ }
      return restored
    })()

    let saveTimer
    /** Write the cache back, bounded so it cannot grow without limit. */
    function scheduleSave() {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify([...cache.entries()].slice(-600)))
        } catch { /* quota or a locked store: the in-memory cache still works */ }
      }, 1500)
    }

    /**
     * The live reply implementation. The registered slot component is a stable
     * shell that renders whatever this holds, so a hot update replaces only the
     * implementation: the page, the open session and any running turn stay up.
     * Nothing here reloads, because a reload would drop the session.
     */
    const live = globalThis.__plamoTranslateLive ??= { reply: null, listeners: new Set() }

    /** Install an implementation and re-render every mounted reply. */
    function publish(reply) {
      live.reply = reply
      for (const listener of [...live.listeners]) listener()
    }

    /** Watch the live implementation; returns the unsubscribe. */
    function subscribe(listener) {
      live.listeners.add(listener)
      return () => { live.listeners.delete(listener) }
    }

    /** Report one event to the Host so the plugin can be checked from outside. */
    function diag(event, detail) {
      try {
        const href = typeof location === 'undefined' ? '' : location.href
        void fetch(DIAG_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, href, ...detail }),
        }).catch(() => {})
      } catch { /* diagnostics never break a render */ }
    }

    /** The Host skipped the text because it already reads as Japanese. */
    const SKIPPED = Symbol('skipped')

    /** Ask the Host for one translation; null when it has none. */
    async function japanese(text) {
      const cached = cache.get(text)
      if (cached !== undefined) return cached
      try {
        const response = await fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
        })
        if (!response.ok) {
          diag('translate-failed', { status: response.status, chars: text.length })
          return null
        }
        const body = await response.json()
        if (body?.skipped === true) {
          diag('translate-unchanged', { chars: text.length })
          return SKIPPED
        }
        const translated = typeof body?.text === 'string' && body.text !== text ? body.text : null
        if (translated !== null) {
          cache.set(text, translated)
          scheduleSave()
        }
        diag(translated === null ? 'translate-unchanged' : 'translate-ok', { chars: text.length })
        return translated
      } catch (error) {
        diag('translate-failed', { error: String(error), chars: text.length })
        return null
      }
    }

    /** Chat chrome copy MarkdownText needs, from the Chat locale seat. */
    const labelsOf = (t) => ({
      code: {
        copyLabel: t('copy'),
        copiedLabel: t('copied'),
        toolbarLabels: { codeLabel: t('codeBlock.title'), wrapLabel: t('codeBlock.wrap'), unwrapLabel: t('codeBlock.unwrap') },
      },
      footnotes: t('markdown.footnotes'),
    })

    /** An authored local image path resolved against the document's file API. */
    function localPathMediaUrl(base, value) {
      let path
      try { path = decodeURIComponent(value.split(/[?#]/u)[0] ?? '') } catch { return undefined }
      return fileMediaUrl?.(base, path)
    }

    /** One reply text block, English until the settled translation arrives. */
    function TranslatedText({ text, streaming, labels, pathImages, textInteractionSource }) {
      const [shown, setShown] = React.useState(() => cache.get(text) ?? text)
      React.useEffect(() => {
        const cached = cache.get(text)
        if (cached !== undefined) {
          setShown(cached)
          return undefined
        }
        setShown(text)
        // Streaming text changes on every chunk; translate the settled text once.
        if (streaming) return undefined
        let alive = true
        japanese(text).then((translated) => { if (alive && typeof translated === 'string') setShown(translated) })
        return () => { alive = false }
      }, [text, streaming])
      return React.createElement(MarkdownText, {
        text: shown, streaming, labels, pathImages, textInteractionSource,
      })
    }

    /**
     * Render one child slot, or fall back. The shipped `assistant-step` entry
     * declares `reasoning.body` and `message.images`, and a slot may be declared
     * only once, so this entry cannot declare them — its slot calls may
     * therefore be unauthorized. A missing child slot must not blank a reply.
     */
    function slotOr(renderSlot, key, owner, fallback) {
      if (typeof renderSlot !== 'function') return fallback()
      try {
        return renderSlot(key, owner) ?? fallback()
      } catch (error) {
        diag('slot-failed', { key, error: String(error) })
        return fallback()
      }
    }

    /** One reasoning block: the shipped body Slot inside a plain disclosure. */
    function ReasoningBlock({ text, running, renderSlot, useDisclosure, labels, pathImages }) {
      const { expanded, toggle } = useDisclosure()
      const firstLine = text.split('\n')[0] ?? ''
      return React.createElement(DisclosureRow, {
        icon: IconThinkOutlineRegular,
        title: firstLine,
        open: expanded,
        expandable: true,
        onToggle: toggle,
        running,
        expandOnRowClick: true,
      }, expanded
        ? slotOr(renderSlot, 'conversation.chat.reasoning.body', { rawText: text, text, running },
          () => React.createElement(MarkdownText, { text, streaming: running, labels, pathImages }))
        : null)
    }

    /** The Turn-level folding wrapper the shipped renderer binds its rows with. */
    function ProcessReasoning({ hidden, reveal, useGroupAction, children }) {
      const ref = useGroupAction(hidden, reveal ?? NOOP)
      return React.createElement('div', { ref, 'data-turn-process-inline': hidden || undefined }, children)
    }

    const NOOP = () => {}

    /** The reply body: a port of the shipped block loop with translated text. */
    function ReplyBody({
      blocks, streaming, textInteractionSource, interrupted, loadImage, groupPart, useDisclosure,
      reasoningHidden, revealProcess, renderSlot, useGroupAction, t,
    }) {
      const labels = React.useMemo(() => labelsOf(t), [t])
      const pathImages = React.useMemo(() => (fileMediaUrl === undefined
        ? undefined
        : { resolve: (value) => localPathMediaUrl(document.baseURI, value) }), [])
      const last = blocks.length - 1
      // Tool-call heads render as tool rows in the flow, so a node that is only
      // those heads (or empty) would paint an empty root between tool groups.
      const hasVisible = streaming || interrupted === true || blocks.some(block => block.kind !== 'tool-call')
      if (!hasVisible) return null
      const rendered = []
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i]
        if (block === undefined) continue
        if (groupPart === 'reasoning' && block.kind !== 'reasoning') continue
        if (groupPart === 'response' && block.kind === 'reasoning') continue
        switch (block.kind) {
          case 'text':
            rendered.push(React.createElement(TranslatedText, {
              key: i, text: block.text, streaming, labels, pathImages, textInteractionSource,
            }))
            break
          case 'reasoning':
            if (block.text.trim() === '') break
            rendered.push(React.createElement(ProcessReasoning, {
              key: i, hidden: reasoningHidden, reveal: revealProcess, useGroupAction,
            }, React.createElement(ReasoningBlock, {
              text: block.text, running: streaming && i === last, renderSlot, useDisclosure,
              labels, pathImages,
            })))
            break
          case 'image': {
            // Consecutive images share one gallery, keyed by the group's first
            // index so a streaming append grows `images` instead of remounting.
            const start = i
            const group = [block]
            while (i + 1 < blocks.length) {
              const next = blocks[i + 1]
              if (next === undefined || next.kind !== 'image') break
              group.push(next)
              i += 1
            }
            rendered.push(React.createElement(React.Fragment, { key: start },
              slotOr(renderSlot, 'conversation.chat.message.images', {
                images: group.map(({ attachment }) => ({ attachment })), loadImage, align: 'start',
              }, () => null)))
            break
          }
          // Grouped into tool rows by the chat view; hasVisible skips an empty shell.
          case 'tool-call':
            break
          default:
            rendered.push(React.createElement(JsonBlock, {
              key: i,
              label: t('message.unknownBlock'),
              payload: block.block,
              truncatedLabel: (total) => t('json.truncated', { total }),
            }))
        }
      }
      const children = [...rendered]
      if (interrupted && (groupPart === undefined || groupPart === 'response'
        || !blocks.some(block => block.kind !== 'reasoning' && block.kind !== 'tool-call'))) {
        children.push(React.createElement('span', { key: 'stopped', style: { opacity: 0.6 } }, t('message.stopped')))
      }
      return React.createElement('div', {
        style: { display: 'flex', flexDirection: 'column', gap: '8px' },
        'data-streaming': streaming || undefined,
        'data-plamo-translate': '',
      }, children)
    }

    /** The assistant Chat node: replies translated, every other block as shipped. */
    function AssistantBody(props) {
      const {
        node, groupPart, useDisclosure, useGroupAction, useTurnData, turnProcess,
        loadImage, usePresentation, renderSlot, t,
      } = props
      const data = node.data
      const blocks = data.blocks ?? []
      const turn = node.location?.kind === 'turn' || node.location?.kind === 'step'
        ? node.location.turn
        : undefined
      const tail = useTurnData?.('turn-tail')
      const keepReplies = usePresentation(policy => policy.foldedReplies === 'all')
      // A kept reply row stays visible while the folded Turn hides its inline reasoning.
      const reasoningHidden = turnProcess !== undefined
        && turnProcess.foldable
        && (keepReplies
          ? groupPart !== 'reasoning'
          : turnProcess.spec.answerStep === data.step && turnProcess.spec.inlineReasoning)
        && !turnProcess.open
      const revealProcess = React.useCallback(() => { turnProcess?.setOpen(true) }, [turnProcess])
      void turn
      void tail
      // One record per rendered reply, so the plugin can be checked from outside.
      React.useEffect(() => {
        diag('render', { status: data.status, blocks: blocks.length })
      }, [data.status, blocks.length])
      return React.createElement(ReplyBody, {
        blocks,
        streaming: data.status === 'running',
        textInteractionSource: data.status === 'settled' && data.finalNode?.messageId !== undefined,
        interrupted: data.status === 'interrupted',
        loadImage,
        groupPart,
        useDisclosure,
        reasoningHidden,
        revealProcess,
        renderSlot,
        useGroupAction,
        t,
      })
    }

    /** The registered component: a stable shell over the live implementation. */
    function AssistantShell(props) {
      const Reply = React.useSyncExternalStore(subscribe, () => live.reply) ?? AssistantBody
      return React.createElement(Reply, props)
    }

    /**
     * The URLs the rebuilt bundle may be fetched from, best first: the Host's
     * HTTP route when this build has it, then the URL the app itself served this
     * file from. The second keeps hot updates working before a Host change
     * lands, which would otherwise need a desktop restart.
     */
    function bundleSources(nextBuild) {
      const sources = [`${CLIENT_ROUTE}?build=${encodeURIComponent(nextBuild)}`]
      if (SELF_URL !== undefined) sources.push(SELF_URL)
      return sources
    }

    /**
     * Load the rebuilt bundle into the running page. It publishes its own reply
     * implementation into the mounted shell, so the open session and a running
     * turn survive: nothing here reloads.
     */
    async function swapTo(nextBuild) {
      for (const url of bundleSources(nextBuild)) {
        let source
        try {
          const response = await fetch(url, { cache: 'no-store' })
          if (!response.ok) {
            diag('swap-source-missed', { to: nextBuild, url, status: response.status })
            continue
          }
          source = await response.text()
        } catch (error) {
          diag('swap-source-missed', { to: nextBuild, url, error: String(error) })
          continue
        }
        // Running the source here only redefines `__plamoBundle`; the loader
        // call it carries is swallowed so no slot is registered twice.
        const previous = globalThis.__plamoBundle
        const loader = window.__ModuleLoader__
        window.__ModuleLoader__ = { load: () => {} }
        try {
          new Function(source)()
        } catch (error) {
          diag('swap-eval-blocked', { to: nextBuild, url, error: String(error) })
        } finally {
          window.__ModuleLoader__ = loader
        }
        const rebuilt = globalThis.__plamoBundle
        if (typeof rebuilt !== 'function' || rebuilt === previous) {
          diag('swap-rejected', { to: nextBuild, url })
          continue
        }
        try {
          rebuilt(globalThis.__plamoRequire).apply({})
          diag('swap-ok', { to: nextBuild, url, chars: source.length, via: 'factory' })
          return
        } catch (error) {
          diag('swap-failed', { to: nextBuild, url, error: String(error) })
        }
      }
      diag('swap-failed', { to: nextBuild })
    }

    /**
     * Poll the Host's build id. A change swaps the reply renderer in place, so
     * editing this file or `translate.js` lands in the running app without a
     * desktop restart and without dropping the open session.
     */
    function watchBuild() {
      let build = null
      let swapping = false
      const timer = setInterval(() => {
        if (swapping) return
        try {
          void fetch(VERSION_ROUTE)
            .then((response) => (response.ok ? response.json() : null))
            .then((body) => {
              if (typeof body?.build !== 'string') return
              // The first answer is the baseline, not a change.
              if (build === null) {
                build = body.build
                return
              }
              if (body.build === build) return
              const from = build
              build = body.build
              swapping = true
              diag('swap-start', { from, to: body.build })
              void swapTo(body.build).finally(() => { swapping = false })
            })
            .catch(() => {})
        } catch { /* a poll that cannot run must not stop the renderer */ }
      }, VERSION_POLL_MS)
      timer?.unref?.()
    }

    /**
     * Report the slot ledger. It is read late because the chat declares its node
     * slot after boot, so an immediate snapshot sees nothing; the ledger decides
     * which entry renders, so a shadow that registers but loses is visible here.
     */
    function dumpSlots() {
      try {
        const trees = globalThis.__plamoCtx?.slots?.snapshot?.('conversation.chat.node') ?? []
        const occupants = (trees[0]?.occupants ?? []).map(occupant => ({
          key: occupant.key, priority: occupant.priority, active: occupant.active, registrant: occupant.registrant,
        }))
        diag('slots', { trees: trees.length, occupants })
      } catch (error) {
        diag('slots-failed', { error: String(error) })
      }
    }

    /**
     * Display-only translation: the shipped renderer owns the DOM, so its text
     * nodes are rewritten in place. The session store is never touched, so a
     * prompt and the history stay English; only the pixels are Japanese.
     */
    // Text already handled per node. A string the Host leaves unchanged is
    // marked too, or short chrome labels would be retried every pass and starve
    // the reply paragraphs of the per-pass budget.
    const SETTLED = new WeakMap()
    const PENDING = new WeakMap()
    const RETRIES = new WeakMap()
    /** When a node may be asked again after the model declined or timed out. */
    const RETRY_AT = new WeakMap()
    // The local model serves one request at a time: a second concurrent call
    // answers with the input unchanged, so requests are chained here.
    let translating = Promise.resolve(null)
    const queueTranslation = (text) => {
      const next = translating.then(() => japanese(text))
      translating = next.catch(() => null)
      return next
    }
    /** Any element whose subtree is authored text the user copies, not prose. */
    const SKIP_SELECTOR = 'script, style, code, pre, textarea, input'
    /**
     * Paths, URLs and file names are content the user copies, and the local model
     * rewrites them (it turned `/var/folders/…/pi-clipboard-….png` into prose), so
     * a node holding one is left exactly as authored.
     */
    const VERBATIM = /(?:^|[\s("'`])(?:~\/|\/|[A-Za-z]:\\|https?:\/\/)\S|\S+\.(?:png|jpe?g|gif|webp|json|jsonl|ya?ml|toml|ts|tsx|js|mjs|py|sh|md|txt|csv|zst|log)\b/u
    const looksVerbatim = (text) => VERBATIM.test(text)
    const LATIN = /[A-Za-z]/
    // Warm the model answers in ~0.3s (18s only while it loads), so a pass can
    // take a dozen strings; four was sized for the cold number and left the
    // newest rows English for minutes.
    const MAX_PER_PASS = 12
    // The model serves one request at a time; a node past this stays English rather than
    // holding the server for minutes and timing out.
    const MAX_CHARS = 1500

    /** Every text node under `root`, in document order. */
    function textNodes(root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      const nodes = []
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) nodes.push(node)
      return nodes
    }

    /** Whether this text node still shows English that wants translating. */
    function wantsTranslation(node) {
      const parent = node.parentElement
      // `closest`, not just the parent: a fenced block is `<pre><code><span>`, so
      // the text node's own parent is a span and the code was translated.
      if (parent === null || parent.closest(SKIP_SELECTOR) !== null) return false
      // Collapsed reasoning and hidden panels are not on screen; translating them
      // only costs the single-request server time.
      if (typeof parent.checkVisibility === 'function' && !parent.checkVisibility()) return false
      const text = node.nodeValue?.trim() ?? ''
      if (text.length < 2 || text.length > MAX_CHARS || !LATIN.test(text)) return false
      if (looksVerbatim(text)) return false
      if ((RETRY_AT.get(node) ?? 0) > Date.now()) return false
      return SETTLED.get(node) !== node.nodeValue
    }

    /** Write one translation and remember the node is done. */
    function applyTranslation(node, text, japaneseText) {
      node.nodeValue = node.nodeValue.replace(text, japaneseText)
      SETTLED.set(node, node.nodeValue)
    }

    // One pass at a time: the 2s interval and every mutation used to start
    // overlapping passes that queued the same nodes again and again, keeping the
    // single-request model busy forever.
    let displayBusy = false
    async function translateDisplay() {
      if (displayBusy) return 0
      displayBusy = true
      try {
        return await translatePass()
      } finally {
        displayBusy = false
      }
    }

    /**
     * One translation pass. A node is translated only after a pass in which it
     * did not change, so a streaming reply is left alone until it settles.
     */
    async function translatePass() {
      let done = 0
      let asked = 0
      // Newest first: the end of the document is the reply the user is reading,
      // and the model needs ~18s per paragraph, so the bottom must not wait for
      // the whole history.
      const nodes = textNodes(document.body)
      for (let index = nodes.length - 1; index >= 0; index--) {
        const node = nodes[index]
        if (!wantsTranslation(node)) continue
        const text = node.nodeValue.trim()
        // A known string is rewritten without asking again, so a node the
        // renderer keeps restoring to English costs no request.
        const known = cache.get(text)
        if (known !== undefined) {
          applyTranslation(node, text, known)
          done += 1
          continue
        }
        if (asked >= MAX_PER_PASS) continue
        if (PENDING.get(node) !== text) {
          PENDING.set(node, text)
          continue
        }
        asked += 1
        const japaneseText = await queueTranslation(text)
        PENDING.delete(node)
        if (japaneseText === SKIPPED) {
          SETTLED.set(node, node.nodeValue)
          continue
        }
        if (japaneseText === null) {
          // A busy model or a timeout is transient. Retiring the node here is
          // what left reasoning blocks English for good, so it backs off and
          // comes back instead.
          const retries = (RETRIES.get(node) ?? 0) + 1
          RETRIES.set(node, retries)
          RETRY_AT.set(node, Date.now() + Math.min(3000 * retries, 60_000))
          continue
        }
        // The renderer may have replaced this text while the Host answered.
        if (node.nodeValue?.trim() !== text) continue
        applyTranslation(node, text, japaneseText)
        done += 1
      }
      const left = nodes.reduce((count, node) => (wantsTranslation(node) ? count + 1 : count), 0)
      // Counted so the live page proves paths and code are being left alone.
      const verbatim = nodes.reduce((count, node) => (looksVerbatim(node.nodeValue?.trim() ?? '') ? count + 1 : count), 0)
      if (done > 0 || left > 0 || verbatim > 0) diag('dom-ok', { count: done, left, verbatim })
      return done
    }

    /**
     * The system font first, so Latin keeps SF Pro's shapes; it carries no CJK
     * glyphs, so every Han character falls to the Japanese faces that follow.
     */
    const JP_FONT_TEXT = "-apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', 'Yu Gothic', Meiryo, 'PingFang SC', sans-serif"
    /** The same, for code: the built-in code stack also ends in Chinese faces. */
    const JP_FONT_CODE = "'SF Mono', 'Hiragino Sans', 'Noto Sans JP', Menlo, 'PingFang SC', monospace"
    const FONT_STYLE_ID = 'plamo-translate-font'

    /**
     * Force Japanese glyphs for the whole page.
     *
     * The theme's built-in text stack is `-apple-system, …, 'PingFang SC',
     * 'Hiragino Sans GB', 'Microsoft YaHei'`: SF Pro carries no CJK glyphs, so
     * every Han character falls through to PingFang SC and is drawn with Chinese
     * glyph forms (直, 画, 処 and the rest). The theme's own user font lists,
     * `--dsh-font-family-text/-code`, lead that stack — but the theme writes them
     * inline on `body` when a font is picked, so the override must be `!important`.
     * `lang` is set too: it is what makes a font holding both variants pick Japanese.
     */
    function forceJapaneseFont() {
      if (typeof document === 'undefined') return
      document.documentElement.lang = 'ja'
      if (document.getElementById(FONT_STYLE_ID) === null) {
        const style = document.createElement('style')
        style.id = FONT_STYLE_ID
        style.textContent = `:root, body {\n  --dsh-font-family-text: ${JP_FONT_TEXT} !important;\n  --dsh-font-family-code: ${JP_FONT_CODE} !important;\n  --dsw-font-family: ${JP_FONT_TEXT} !important;\n  --ds-font-family-code: ${JP_FONT_CODE} !important;\n}\nhtml, body { font-family: ${JP_FONT_TEXT} !important; }`
        document.head.append(style)
      }
      // Reported on every activation, so the resolved stack stays observable.
      diag('font', {
        lang: document.documentElement.lang,
        body: getComputedStyle(document.body).fontFamily,
      })
    }

    /** Translate what the chat shows, and keep translating as it changes. */
    function startDomTranslation() {
      if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
      // A hot swap installs a fresh closure, so the previous interval and
      // observer are retired here. Keeping the old ones alive was why an update
      // appeared to do nothing: the previous bundle kept running with its own
      // per-pass budget.
      if (globalThis.__plamoDomInterval !== undefined) clearInterval(globalThis.__plamoDomInterval)
      globalThis.__plamoDomObserver?.disconnect?.()
      const schedule = () => {
        if (globalThis.__plamoDomTimer !== undefined) return
        globalThis.__plamoDomTimer = setTimeout(() => {
          globalThis.__plamoDomTimer = undefined
          translateDisplay().catch(() => {})
        }, 800)
      }
      globalThis.__plamoDomObserver = new MutationObserver(schedule)
      globalThis.__plamoDomObserver.observe(document.body, { childList: true, characterData: true, subtree: true })
      // Safety net: a node React re-rendered without a mutation reaching us.
      globalThis.__plamoDomInterval = setInterval(() => { translateDisplay().catch(() => {}) }, 2000)
      diag('dom-start', {})
    }

    /** Register the shell once; a later instance only replaces the implementation. */
    function apply(ctx) {
      diag('load', {})
      // Kept for the ledger dump: a hot swap calls `apply` with no context.
      if (ctx?.slots !== undefined) globalThis.__plamoCtx = ctx
      if (globalThis.__plamoSlotsDumped !== true) {
        globalThis.__plamoSlotsDumped = true
        setTimeout(dumpSlots, 20000)
      }
      // Idempotent, and outside the branch so a hot update applies it too.
      forceJapaneseFont()
      startDomTranslation()
      if (live.reply === null) {
        // The chat renderer is left alone: shadowing its `assistant-step` cell
        // needs the seat's injected face (`node`, `t`, `renderSlot`), which a
        // foreign entry cannot produce, so the shadow threw on first render and
        // the slot retired it — and that crash is what stalled a streaming turn.
        live.reply = AssistantBody
        diag('registered', {})
      } else {
        // A hot update: the shell is already mounted, so only the implementation moves.
        publish(AssistantBody)
        diag('swapped', {})
      }
      // One poller per page: a hot update re-activates without a second timer.
      if (globalThis.__plamoWatchStarted !== true) {
        globalThis.__plamoWatchStarted = true
        watchBuild()
      }
    }

    exports.apply = apply
    // The Cordis context only exposes a service the plugin declared; without
    // this, `ctx.slots` throws "cannot get property slots without inject".
    exports.inject = ['slots']
    // Unit tests reach the pure parts through here; the client never reads it.
    exports.test = {
      japanese, AssistantBody, AssistantShell, ReplyBody, TranslatedText,
      cache, live, publish, subscribe, watchBuild, swapTo, slotOr, dumpSlots,
      translateDisplay, startDomTranslation, forceJapaneseFont, JP_FONT_TEXT, looksVerbatim,
    }
    return module.exports
}

// A hot update evals this file again, which redefines `bundleFactory` before the
// swap calls it; the loader entry itself stays a single registration.
globalThis.__plamoBundle = bundleFactory

window.__ModuleLoader__.load({
  id: 'dsh-plamo-translate',
  factory: (require) => {
    // Kept for hot updates: the rebuilt bundle needs the same module resolver.
    globalThis.__plamoRequire = require
    return globalThis.__plamoBundle(require)
  },
})
