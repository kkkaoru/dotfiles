/**
 * Keep the live session across a plugin remount.
 *
 * A hot update remounts this plugin's row. A turn that was mid-tool when the row
 * went away never receives its tool result, so its log keeps an open turn and the
 * app shows that session as processing forever — the stuck session this repairs.
 * The active session id is remembered on every prompt and inspected on the next
 * activation: a turn the host is no longer running is cancelled and continued.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Where the active session id outlives the plugin row. */
export const STATE_FILE = join(homedir(), '.dsh', 'storages', 'dsh-plamo-translate', 'active-session.json')
/** The message that continues a repaired session. */
export const CONTINUE_TEXT = 'Continue'

/** Record the session a prompt was admitted to. */
export async function rememberActiveSession(sessionId, file = STATE_FILE) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify({ sessionId, at: Date.now() })}\n`)
}

/** The remembered session id, or undefined when nothing was recorded. */
export async function recallActiveSession(file = STATE_FILE) {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'))
    return typeof value?.sessionId === 'string' && value.sessionId !== '' ? value.sessionId : undefined
  } catch {
    return undefined
  }
}

/**
 * The last stored event of one session.
 * @param persistence - `sessionPersistence` service; it owns the log format, so
 * reading the file here would have to re-implement its zstd framing.
 * @param sessionId - session to read.
 */
export async function lastEventOf(persistence, sessionId) {
  const handle = await persistence.open(sessionId, 'read')
  try {
    // `stat` carries no event count on the jsonl backend, so the log is read and
    // its tail taken; an omitted length means the whole log.
    const { events } = await handle.read()
    return events.length === 0 ? undefined : events[events.length - 1]
  } finally {
    await handle.close()
  }
}

/**
 * Whether a log ended inside a turn the host is no longer running.
 * @param event - last durable event of the log.
 * @param state - host state of the session; `running` is the only honest signal,
 * because a long tool call also leaves the log standing still.
 */
export function isStopped(event, state) {
  if (event === undefined) return false
  return event.type !== 'turn/end' && state?.running !== true
}

/**
 * Close whatever turn is open and continue the session.
 * @param controller - `sessionController` Remote the plugin already wraps.
 * @param sessionId - session to continue.
 */
export async function resumeSession(controller, sessionId) {
  try {
    await controller.cancel({ sessionId })
  } catch {
    // No live turn to cancel is the ordinary case for a session killed by a remount.
  }
  await controller.prompt({
    requestId: randomUUID(),
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: CONTINUE_TEXT }],
  })
}

/**
 * Inspect the remembered session and continue it when it stopped.
 * @returns the repair that ran, or undefined when there was nothing to do.
 */
export async function recoverActiveSession(controller, persistence, options = {}) {
  const { file = STATE_FILE } = options
  if (controller === undefined || persistence === undefined) return undefined
  const sessionId = await recallActiveSession(file)
  if (sessionId === undefined) return undefined
  const event = await lastEventOf(persistence, sessionId)
  // A live turn is never touched; only the host can say whether one is running.
  const state = await controller.state({ sessionId }).catch(() => undefined)
  if (!isStopped(event, state)) return undefined
  await resumeSession(controller, sessionId)
  return { sessionId, lastType: event.type }
}
