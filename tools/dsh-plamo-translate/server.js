/**
 * Starts the local PLaMo server when nothing answers on the endpoint.
 *
 * The plugin speaks HTTP to the server directly, so the only thing it needs from
 * the machine is the server binary: this module probes `/v1/models` and, when
 * the port is dead, spawns the Swift server on the configured port. Nothing here
 * knows about a harness, a client or another plugin — a second profile that
 * finds the server already up spawns nothing.
 *
 * Best effort throughout: a missing binary or a server that never becomes ready
 * leaves the endpoint down, and translation then passes text through unchanged.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'

const SWIFT_SERVER = '.local/share/plamo-swift/plamo-swift'
const SWIFT_SOCKET = '.local/share/plamo-swift/plamo.sock'
const MLX_MODEL = '.local/share/plamo-translate/plamo-3-translate-0.8b-mlx-4bit'
// Four hours before the idle exit: after a minute of idle the process drops to a
// lukewarm state, which costs far less than the spawn and reload it would pay.
const SWIFT_IDLE_SECONDS = 14_400
const READY_TIMEOUT_MS = 60_000
const READY_POLL_MS = 100

const joined = (home, relative) => `${home}/${relative}`

/** The port an endpoint names, or 18555 for one that does not. */
export function portOf(endpoint) {
  try {
    const url = new URL(endpoint)
    return url.port === '' ? 18_555 : Number(url.port)
  } catch {
    return 18_555
  }
}

/**
 * The command that serves `port`, or undefined when this machine has no binary.
 * @param home - home directory the binaries live under.
 * @param port - port the endpoint names.
 * @returns spawn spec, or undefined.
 */
export function spawnSpec(home, port) {
  const command = joined(home, SWIFT_SERVER)
  if (command.length === 0) return undefined
  return {
    command,
    args: [
      'serve',
      '--model',
      joined(home, MLX_MODEL),
      '--port',
      String(port),
      '--socket',
      joined(home, SWIFT_SOCKET),
      '--idle-seconds',
      String(SWIFT_IDLE_SECONDS),
    ],
  }
}

/** Whether `endpoint` names this machine, so starting a server for it is ours to do. */
export function isLocal(endpoint) {
  try {
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(new URL(endpoint).hostname)
  } catch {
    return false
  }
}

async function healthy(deps, endpoint) {
  try {
    const response = await deps.fetch(`${endpoint}/v1/models`, { signal: AbortSignal.timeout(2000) })
    return response.ok
  } catch {
    return false
  }
}

/**
 * Make sure the server answers, spawning it once when the port is dead.
 * @param deps - fetch, spawn, exists, sleep, now and home; injected so tests need no process.
 * @param endpoint - server origin, e.g. `http://127.0.0.1:18555`.
 * @returns whether the server answers.
 */
export async function ensureServer(deps, endpoint) {
  if (await healthy(deps, endpoint)) return true
  const spec = spawnSpec(deps.home, portOf(endpoint))
  if (spec === undefined || !deps.exists(spec.command)) return false
  const child = deps.spawn(spec.command, spec.args)
  child.once?.('error', () => {})
  child.unref?.()
  const deadline = deps.now() + READY_TIMEOUT_MS
  while (deps.now() < deadline) {
    await deps.sleep(READY_POLL_MS)
    if (await healthy(deps, endpoint)) return true
  }
  return false
}

/** The real machine: the plugin calls this once per profile load. */
export function liveDeps() {
  return {
    exists: existsSync,
    fetch: (url, init) => fetch(url, init),
    home: homedir(),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    spawn: (command, args) => spawn(command, args, { detached: true, stdio: 'ignore' }),
  }
}
