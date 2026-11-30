import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  CONTINUE_TEXT, isStopped, lastEventOf, recallActiveSession, recoverActiveSession,
  rememberActiveSession, resumeSession,
} from './recover.js'

/** A stored session holding the given events, read the way the host reads one. */
function persistence(events) {
  return {
    async open() {
      return {
        // Mirrors the jsonl handle: an omitted length means the whole log.
        async read(offset = 0, length = Number.MAX_SAFE_INTEGER) {
          return { events: events.slice(offset, offset + length) }
        },
        async close() {},
      }
    },
  }
}

/** The controller surface the recovery touches, recording what it was asked. */
function controller(running = false) {
  const calls = []
  return {
    calls,
    async state(request) { calls.push(['state', request.sessionId]); return { active: true, running } },
    async cancel(request) { calls.push(['cancel', request.sessionId]) },
    async prompt(request) { calls.push(['prompt', request.sessionId, request.content[0].text]) },
  }
}

/** A state file in a fresh directory, holding one remembered session. */
async function stateFile(sessionId) {
  const file = join(await mkdtemp(join(tmpdir(), 'plamo-state-')), 'active-session.json')
  if (sessionId !== undefined) await rememberActiveSession(sessionId, file)
  return file
}

test('the active session id survives the plugin row', async () => {
  const file = await stateFile()
  assert.equal(await recallActiveSession(file), undefined)
  await rememberActiveSession('session-1', file)
  assert.equal(await recallActiveSession(file), 'session-1')
})

test('only a turn the host is not running counts as stopped', () => {
  // A long tool call leaves the log standing still, so a quiet log proves nothing.
  assert.equal(isStopped({ type: 'job/registered' }, { running: false }), true)
  assert.equal(isStopped({ type: 'job/registered' }, { running: true }), false)
  assert.equal(isStopped({ type: 'tool/call' }, undefined), true)
  assert.equal(isStopped({ type: 'turn/end' }, { running: false }), false)
  assert.equal(isStopped(undefined, { running: false }), false)
})

test('the last stored event is read through the host storage', async () => {
  const store = persistence([{ type: 'turn/start', seq: 1 }, { type: 'job/registered', seq: 2 }])
  assert.equal((await lastEventOf(store, 'session-1')).type, 'job/registered')
  assert.equal(await lastEventOf(persistence([]), 'session-empty'), undefined)
})

test('a session stranded mid-tool is cancelled and continued', async () => {
  const sessionId = 'session-stuck'
  const file = await stateFile(sessionId)
  const remote = controller(false)
  const store = persistence([{ type: 'turn/start', seq: 1 }, { type: 'job/registered', seq: 2 }])

  const repaired = await recoverActiveSession(remote, store, { file })

  assert.deepEqual(repaired, { sessionId, lastType: 'job/registered' })
  assert.deepEqual(remote.calls, [['state', sessionId], ['cancel', sessionId], ['prompt', sessionId, CONTINUE_TEXT]])
})

test('a finished session is left alone', async () => {
  const sessionId = 'session-done'
  const file = await stateFile(sessionId)
  const remote = controller(false)
  const store = persistence([{ type: 'turn/start', seq: 1 }, { type: 'turn/end', seq: 2 }])

  assert.equal(await recoverActiveSession(remote, store, { file }), undefined)
  assert.deepEqual(remote.calls, [['state', sessionId]])
})

test('a live turn is never interrupted', async () => {
  const sessionId = 'session-running'
  const file = await stateFile(sessionId)
  const remote = controller(true)
  const store = persistence([{ type: 'turn/start', seq: 1 }, { type: 'tool/call', seq: 2 }])

  assert.equal(await recoverActiveSession(remote, store, { file }), undefined)
  assert.deepEqual(remote.calls, [['state', sessionId]])
})

test('nothing is inspected without a remembered session or a store', async () => {
  const remote = controller(false)
  const store = persistence([{ type: 'job/registered', seq: 1 }])
  assert.equal(await recoverActiveSession(remote, store, { file: await stateFile() }), undefined)
  assert.equal(await recoverActiveSession(remote, undefined, { file: await stateFile('session-x') }), undefined)
  assert.deepEqual(remote.calls, [])
})

test('a cancel with no live turn does not stop the resume', async () => {
  const calls = []
  const remote = {
    async cancel() { throw new Error('no active turn') },
    async prompt(request) { calls.push(request.content[0].text) },
  }
  await resumeSession(remote, 'session-cold')
  assert.deepEqual(calls, [CONTINUE_TEXT])
})
