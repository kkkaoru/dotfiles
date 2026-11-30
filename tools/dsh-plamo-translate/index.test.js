import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, buildId, DIAG_PATH, VERSION_PATH } from './index.js'

/** The Host surface the plugin touches: one Remote, no browser server. */
function host() {
  const admitted = []
  const effects = []
  const controller = {
    async prompt(request) {
      admitted.push(request)
      return { accepted: true }
    },
  }
  const ctx = {
    sessionController: controller,
    inject: () => {},
    effect: (body) => { effects.push(body()) },
  }
  return { ctx, admitted, effects }
}

/** The same Host, with a browser server that keeps the registered routes. */
function hostWithServer() {
  const routes = new Map()
  const inner = host()
  inner.ctx.inject = (_deps, callback) => {
    callback({
      webServer: { register: (spec) => { routes.set(spec.path, spec); return () => {} } },
      effect: (body) => { body() },
    })
  }
  return { ...inner, routes }
}

/** A request/response pair good enough for one JSON round trip. */
function call(route, { method = 'GET', body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  const req = { method, [Symbol.asyncIterator]: async function* () { yield* chunks } }
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name] = value },
    end(chunk) { this.body += chunk ?? '' },
  }
  return Promise.resolve(route.handler(req, res)).then(() => ({
    status: res.statusCode,
    json: res.body === '' ? undefined : JSON.parse(res.body),
  }))
}

const replying = (text) => async () => ({ ok: true, json: async () => ({ choices: [{ text }] }) })

test('admits the translated prompt, never the Japanese one', async () => {
  const { ctx, admitted } = host()
  globalThis.fetch = replying('Run the tests')
  await apply(ctx, { endpoint: 'http://plamo.invalid' })

  await ctx.sessionController.prompt({ sessionId: 's', mode: 'queue', content: [{ type: 'text', text: 'テストを実行して' }] })

  assert.deepEqual(admitted[0].content, [{ type: 'text', text: 'Run the tests' }])
})

test('leaves an English prompt and its attachments untouched', async () => {
  const { ctx, admitted } = host()
  let calls = 0
  globalThis.fetch = async () => { calls += 1; return { ok: true, json: async () => ({ choices: [{ text: 'x' }] }) } }
  await apply(ctx, { endpoint: 'http://plamo.invalid' })

  const content = [{ type: 'text', text: 'run the tests' }, { type: 'image', mediaType: 'image/png', data: 'AA' }]
  await ctx.sessionController.prompt({ sessionId: 's', mode: 'queue', content })

  assert.deepEqual(admitted[0].content, content)
  assert.equal(calls, 0)
})

test('keeps the typed prompt when the server is down', async () => {
  const { ctx, admitted } = host()
  globalThis.fetch = async () => { throw new Error('refused') }
  await apply(ctx, { endpoint: 'http://plamo.invalid' })

  await ctx.sessionController.prompt({ sessionId: 's', mode: 'queue', content: [{ type: 'text', text: 'テストを実行して' }] })

  assert.deepEqual(admitted[0].content, [{ type: 'text', text: 'テストを実行して' }])
})

test('restores the unwrapped method when the plugin unloads', async () => {
  const { ctx, effects } = host()
  globalThis.fetch = replying('Run the tests')
  await apply(ctx, { endpoint: 'http://plamo.invalid' })
  const wrapped = ctx.sessionController.prompt
  assert.notEqual(wrapped, Object.getPrototypeOf(ctx.sessionController).prompt)

  effects[0]()

  assert.equal(Object.hasOwn(ctx.sessionController, 'prompt'), false)
})

test('serves the build id the browser half polls', async () => {
  const { ctx, routes } = hostWithServer()
  globalThis.fetch = replying('x')
  await apply(ctx, { endpoint: 'http://plamo.invalid' })

  const answer = await call(routes.get(VERSION_PATH))

  assert.equal(answer.status, 200)
  assert.equal(answer.json.build, await buildId())
})

test('records what the browser half reports, and nothing about the text', async () => {
  const { ctx, routes } = hostWithServer()
  globalThis.fetch = replying('x')
  await apply(ctx, { endpoint: 'http://plamo.invalid' })

  await call(routes.get(DIAG_PATH), { method: 'POST', body: { event: 'load', href: 'http://127.0.0.1:1/' } })
  const answer = await call(routes.get(DIAG_PATH))

  assert.equal(answer.json.entries.length, 1)
  assert.equal(answer.json.entries[0].event, 'load')
  assert.equal(answer.json.entries[0].at.length > 0, true)
})
