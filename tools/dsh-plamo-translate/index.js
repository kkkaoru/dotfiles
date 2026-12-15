/**
 * Japanese in, English on the wire.
 *
 * The harness records whatever text a client submits, and the model reads that
 * same record, so translating the prompt after admission would leave Japanese in
 * the history. This plugin rewrites the prompt's text parts before admission
 * instead: `sessionController.prompt` is the one Remote every client (Web,
 * Desktop, ACP) uses to hand a prompt to a Session, so one wrap covers them all.
 *
 * Translation is best effort. A server that is down, slow, or returns nothing
 * usable leaves the prompt exactly as typed, because losing a prompt is worse
 * than the model reading Japanese.
 *
 * The same server also answers the browser half: replies are stored in English,
 * so the Web UI asks this route for Japanese and shows it without touching what
 * the Session recorded.
 *
 * Hot updates: the routes and the prompt wrap are a stable shell that delegates
 * to `state.behavior`, a module instance re-imported whenever this bundle's
 * files change on disk. Editing `translate.js` therefore changes behavior in the
 * running app; the browser half notices the new build id and reloads the page.
 */

import { readFile, stat } from 'node:fs/promises'
import { recoverActiveSession, rememberActiveSession } from './recover.js'
import { ensureServer, isLocal, liveDeps } from './server.js'

export const name = 'plamo-translate'

// `sessionController` is the Remote service the wrap needs to be in place.
export const inject = ['sessionController']

export const DEFAULT_ENDPOINT = 'http://127.0.0.1:18555'

/** Same-origin path the browser half posts to. */
export const TRANSLATE_PATH = '/dsh-plamo-translate/translate'
/** Build id the browser half polls; a change swaps its reply renderer in place. */
export const VERSION_PATH = '/dsh-plamo-translate/version'
/** What the browser half reports, so the plugin can be checked from outside. */
export const DIAG_PATH = '/dsh-plamo-translate/diag'
/**
 * The browser half's own source, served over HTTP so a hot update can load the
 * rebuilt bundle into the running page. Reloading the page instead would drop
 * the open session, so this route is what keeps edits session-safe.
 */
export const CLIENT_PATH = '/dsh-plamo-translate/client.js'

const HOT_INTERVAL_MS = 2000
const DIAG_LIMIT = 100
/** How long after activation the remembered session is inspected. */
const RECOVER_DELAY_MS = 5000
/** Files whose contents define a build. */
const BUILD_FILES = ['./translate.js', './client.js', './recover.js']

/**
 * Wrap prompt admission and serve the browser half.
 * @param ctx - owning Host context.
 * @param config - `endpoint` (server origin) and `promptLanguage` (default `en`).
 */
export async function apply(ctx, config = {}) {
  const endpoint = config.endpoint ?? DEFAULT_ENDPOINT
  const lang = config.promptLanguage ?? 'en'

  // The plugin owns its server: start it once when the port is dead, best effort,
  // so no other tool has to be running for translation to work. A remote endpoint
  // is not ours to spawn.
  if (isLocal(endpoint)) void ensureServer(liveDeps(), endpoint).catch(() => {})

  const state = {
    build: await buildId(),
    behavior: await loadBehavior(endpoint, lang),
    diag: [],
  }

  // `webServer` exists only in a profile that serves a browser UI, so the routes
  // wait for it instead of holding the whole plugin pending elsewhere.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: TRANSLATE_PATH,
      handler: (req, res, peer) => translateRoute(state, req, res, peer),
    }), `plamo-translate: POST ${TRANSLATE_PATH}`)
    // Local-only facts about the plugin itself: no prompt or reply text passes
    // through these, so an unauthenticated read is not a disclosure.
    for (const [path, handler] of [
      [VERSION_PATH, (req, res) => versionRoute(state, req, res)],
      [DIAG_PATH, (req, res) => diagRoute(state, req, res)],
      [CLIENT_PATH, (req, res) => clientRoute(req, res)],
    ]) {
      webCtx.effect(() => webCtx.webServer.register({
        kind: 'exact', auth: 'anonymous', path, handler,
      }), `plamo-translate: ${path}`)
    }
  })

  for (const controller of controllersOf(ctx)) {
    const admit = controller.prompt
    // Own property shadows the prototype method, so the Remote dispatches here.
    controller.prompt = async function translatedPrompt(request, signal) {
      // A remount strands the session that was mid-turn; remembering it here is
      // what lets the next activation find and continue it.
      void rememberActiveSession(request.sessionId).catch(() => {})
      const content = await state.behavior.translateParts(request.content ?? [])
      return await admit.call(this, { ...request, content }, signal)
    }
    ctx.effect(() => () => {
      delete controller.prompt
    }, 'plamo-translate: prompt admission')
  }

  // Activation after a remount is the moment to look: a turn whose tool result was
  // dropped by the remount is still open, and only a resume can close it.
  const recovery = setTimeout(() => {
    void recoverActiveSession(ctx.sessionController, ctx.get?.('sessionPersistence'))
      .then((repaired) => {
        if (repaired !== undefined) {
          ctx.logger?.info?.(`plamo-translate: resumed ${repaired.sessionId} after ${repaired.lastType}`)
        }
      })
      .catch(() => {})
  }, RECOVER_DELAY_MS)
  recovery.unref?.()
  ctx.effect(() => () => clearTimeout(recovery), 'plamo-translate: session recovery')

  // A changed file swaps the behavior in place; a broken edit keeps the previous
  // one, because a half-saved file must not break translation for the session.
  const timer = setInterval(() => {
    void hotReload(ctx, state, endpoint, lang)
  }, HOT_INTERVAL_MS)
  timer.unref?.()
  ctx.effect(() => () => clearInterval(timer), 'plamo-translate: hot reload')
}

/** Re-import the behavior when this bundle's files changed on disk. */
async function hotReload(ctx, state, endpoint, lang) {
  const next = await buildId()
  if (next === state.build) return
  try {
    state.behavior = await loadBehavior(endpoint, lang)
    state.build = next
    ctx.logger?.info?.(`plamo-translate: hot reload ${next}`)
  } catch (error) {
    ctx.logger?.warn?.(`plamo-translate: hot reload failed, keeping the previous behavior: ${error}`)
  }
}

/** The translation behavior of one build, imported fresh so an edit is seen. */
async function loadBehavior(endpoint, lang) {
  const mod = await import(new URL(`./translate.js?v=${await buildId()}`, import.meta.url))
  // Two directions, because the two halves need opposite ones: the prompt goes
  // to the model in English, the reply comes back to the screen in Japanese.
  const translate = (text) => mod.translateText(fetch, endpoint, text, lang)
  const toJapanese = async (text) => (mod.isInLanguage(text, 'ja')
    ? { text, skipped: true }
    : { text: await mod.translateText(fetch, endpoint, text, 'ja'), skipped: false })
  return { translate, toJapanese, translateParts: (parts) => mod.translateParts(parts, translate, lang) }
}

/** A build id from the sizes and mtimes of the files that define this bundle. */
export async function buildId() {
  const parts = []
  for (const file of BUILD_FILES) {
    try {
      const info = await stat(new URL(file, import.meta.url))
      parts.push(`${info.size}:${info.mtimeMs}`)
    } catch {
      parts.push('missing')
    }
  }
  return parts.join('-')
}

/** Every Session controller service the Host exposes under its Remote key. */
function controllersOf(ctx) {
  const controller = ctx.sessionController
  return controller === undefined ? [] : [controller]
}

/** Text in, Japanese out; the browser half's one call. */
async function translateRoute(state, req, res, peer) {
  // The admission hook already refused an untrusted authority; it hands a Peer
  // only for the cookie-bearing browser, so an absent Peer is not a reason to
  // refuse a text-in/text-out local translation.
  if (peer !== undefined && peer.principal.kind !== 'owner') {
    sendJson(res, 403, { code: 'forbidden', message: 'owner access required' })
    return
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { code: 'method-not-allowed', message: 'POST only' })
    return
  }
  const body = await readJson(req)
  if (typeof body?.text !== 'string') {
    sendJson(res, 400, { code: 'bad-request', message: 'text is required' })
    return
  }
  sendJson(res, 200, await state.behavior.toJapanese(body.text))
}

/** The browser half's current source, for an in-place hot update. */
async function clientRoute(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { code: 'method-not-allowed', message: 'GET only' })
    return
  }
  try {
    const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')
    res.statusCode = 200
    res.setHeader('content-type', 'text/javascript; charset=utf-8')
    // The build id in the request is the cache key; the bytes are always current.
    res.setHeader('cache-control', 'no-store')
    res.end(req.method === 'HEAD' ? undefined : source)
  } catch (error) {
    sendJson(res, 500, { code: 'client-unavailable', message: String(error) })
  }
}

/** The build id the browser half compares against. */
function versionRoute(state, req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { code: 'method-not-allowed', message: 'GET only' })
    return
  }
  sendJson(res, 200, { build: state.build })
}

/** What the browser half reported: a load, a render, a failed translation. */
async function diagRoute(state, req, res) {
  if (req.method === 'GET') {
    sendJson(res, 200, { build: state.build, entries: state.diag })
    return
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { code: 'method-not-allowed', message: 'GET or POST' })
    return
  }
  const body = await readJson(req)
  if (typeof body?.event !== 'string') {
    sendJson(res, 400, { code: 'bad-request', message: 'event is required' })
    return
  }
  state.diag.push({ at: new Date().toISOString(), ...body })
  if (state.diag.length > DIAG_LIMIT) state.diag.splice(0, state.diag.length - DIAG_LIMIT)
  sendJson(res, 204, {})
}

/** One JSON body off a Node request; a body too large or not JSON reads as undefined. */
async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

const MAX_BODY_BYTES = 1 << 20

function sendJson(res, status, value) {
  if (status === 204) {
    res.statusCode = 204
    res.end()
    return
  }
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(body)
}
