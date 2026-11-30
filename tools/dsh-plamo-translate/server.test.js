import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ensureServer, isLocal, portOf, spawnSpec } from './server.js'

const HOME = '/home/tester'

/** Deps whose fetch answers `ok` only after `readyAfter` probes. */
function deps({ readyAfter = 0, exists = true, spec = true } = {}) {
  const calls = { spawn: [], probes: 0, sleeps: 0 }
  let time = 0
  return {
    calls,
    exists: () => exists,
    fetch: async () => {
      calls.probes += 1
      return { ok: calls.probes > readyAfter }
    },
    home: HOME,
    now: () => time,
    sleep: async (ms) => {
      calls.sleeps += 1
      time += ms
    },
    spawn: (command, args) => {
      calls.spawn.push({ command, args })
      return { once: () => {}, unref: () => {} }
    },
    spec,
  }
}

test('portOf reads the endpoint port and falls back to 18555', () => {
  assert.equal(portOf('http://127.0.0.1:18555'), 18555)
  assert.equal(portOf('http://127.0.0.1'), 18555)
  assert.equal(portOf('not a url'), 18555)
})

test('isLocal claims this machine only', () => {
  assert.equal(isLocal('http://127.0.0.1:18555'), true)
  assert.equal(isLocal('http://localhost:18555'), true)
  assert.equal(isLocal('http://plamo.invalid'), false)
  assert.equal(isLocal('not a url'), false)
})

test('spawnSpec serves the configured port from the home binaries', () => {
  const spec = spawnSpec(HOME, 18555)
  assert.equal(spec.command, `${HOME}/.local/share/plamo-swift/plamo-swift`)
  assert.deepEqual(spec.args.slice(0, 2), ['serve', '--model'])
  assert.ok(spec.args.includes('18555'))
  assert.ok(spec.args.includes(`${HOME}/.local/share/plamo-swift/plamo.sock`))
})

test('a server that already answers is not spawned', async () => {
  const fake = deps({ readyAfter: 0 })
  assert.equal(await ensureServer(fake, 'http://127.0.0.1:18555'), true)
  assert.equal(fake.calls.spawn.length, 0)
})

test('a dead port spawns the server once and waits for it', async () => {
  const fake = deps({ readyAfter: 2 })
  assert.equal(await ensureServer(fake, 'http://127.0.0.1:18555'), true)
  assert.equal(fake.calls.spawn.length, 1)
  assert.equal(fake.calls.spawn[0].command, `${HOME}/.local/share/plamo-swift/plamo-swift`)
})

test('a machine without the binary reports no server instead of spawning', async () => {
  const fake = deps({ exists: false, readyAfter: 10_000 })
  assert.equal(await ensureServer(fake, 'http://127.0.0.1:18555'), false)
  assert.equal(fake.calls.spawn.length, 0)
})

test('a server that never becomes ready gives up at the deadline', async () => {
  const fake = deps({ readyAfter: 10_000 })
  assert.equal(await ensureServer(fake, 'http://127.0.0.1:18555'), false)
  assert.equal(fake.calls.spawn.length, 1)
  assert.ok(fake.calls.sleeps > 1)
})
