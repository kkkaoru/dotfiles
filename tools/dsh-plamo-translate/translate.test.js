import assert from 'node:assert/strict'
import { test } from 'node:test'
import { completionText, isInLanguage, plamoPrompt, protectEnclosed, restoreEnclosed, translateParts, translateText } from './translate.js'

const reply = (body, ok = true) => async () => ({ ok, json: async () => body })

test('reads Japanese and English apart', () => {
  assert.equal(isInLanguage('please fix the parser', 'en'), true)
  assert.equal(isInLanguage('パーサーを直して', 'en'), false)
  assert.equal(isInLanguage('パーサーを直して', 'ja'), true)
  assert.equal(isInLanguage('please fix the parser', 'ja'), false)
  // Nothing to translate: numbers, punctuation, an empty line, or "continue".
  assert.equal(isInLanguage('123 !?', 'en'), true)
  assert.equal(isInLanguage('continue', 'en'), true)
})

test('builds the PFML3 prompt the local server expects', () => {
  assert.equal(
    plamoPrompt('こんにちは', 'en'),
    '<|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input<|plamo:msg|>こんにちは<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>en<|plamo:msg|>',
  )
})

test('takes the first choice and rejects other bodies', () => {
  assert.equal(completionText({ choices: [{ text: 'hello' }] }), 'hello')
  assert.equal(completionText({ choices: [] }), null)
  assert.equal(completionText({ choices: [{ text: 1 }] }), null)
  assert.equal(completionText(null), null)
})

test('returns the translated text', async () => {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) })
    return { ok: true, json: async () => ({ choices: [{ text: ' fix the parser ' }] }) }
  }
  assert.equal(await translateText(fetch, 'http://127.0.0.1:18555', 'パーサーを直して', 'en'), 'fix the parser')
  assert.equal(calls[0].url, 'http://127.0.0.1:18555/v1/completions')
  assert.equal(calls[0].body.temperature, 0)
  assert.deepEqual(calls[0].body.stop, ['<|plamo:tag|>', '<|plamo:bos|>'])
})

test('keeps the source when the server fails', async () => {
  const source = 'パーサーを直して'
  assert.equal(await translateText(reply({}, false), 'http://x', source, 'en'), source)
  assert.equal(await translateText(reply({ choices: [{ text: '  ' }] }), 'http://x', source, 'en'), source)
  assert.equal(await translateText(async () => { throw new Error('refused') }, 'http://x', source, 'en'), source)
})

test('rewrites text parts and leaves the rest alone', async () => {
  const image = { type: 'image', mediaType: 'image/png', data: 'AA' }
  const parts = await translateParts(
    [{ type: 'text', text: 'パーサーを直して' }, image, { type: 'text', text: 'already english' }],
    async (text) => `EN(${text})`,
    'en',
  )
  assert.deepEqual(parts, [{ type: 'text', text: 'EN(パーサーを直して)' }, image, { type: 'text', text: 'already english' }])
})

test('enclosed spans are hidden from the model and put back', () => {
  const text = 'run `pi, claude code mods` then 「そのまま」 and "quoted words" then ```\ncode here\n```'
  const { masked, spans } = protectEnclosed(text)
  // The model sees no enclosure at all, so it cannot rewrite what is inside one.
  for (const span of spans) assert.equal(masked.includes(span), false, `leaked: ${span}`)
  assert.equal(restoreEnclosed(masked, spans), text)
})

test('paths and file names are hidden from the model', () => {
  const verbatim = [
    '/var/folders/x9/_kzllm216dv842h4t1xp4t_h0000gn/T/pi-clipboard-d0c24e8c-e2de-4e5e-8f23-e57058f8b141.png',
    '////x9/_kzllm216dv842h4t1xp4t_h0000gn/T/pi-clipboard-d0c24e8c-e2de-4e5e-8f23-e57058f8b141.png',
    'see https://example.com/x for details',
    'open src/index.ts',
    'C:\\Users\\me\\notes.md',
    './tools/dsh-plamo-translate/client.js',
  ]
  const prose = [
    'Resolve the issue where the display is broken.',
    'He said yes, or no.',
    'This is ordinary English prose.',
    'It is 62.50% done, 15 turns and 939 steps.',
  ]
  for (const text of verbatim) {
    const { masked, spans } = protectEnclosed(text)
    assert.equal(spans.length > 0, true, `should be hidden: ${text}`)
    assert.equal(restoreEnclosed(masked, spans), text)
  }
  for (const text of prose) assert.equal(protectEnclosed(text).spans.length, 0, `should be translated: ${text}`)
})

test('keeps an enclosed span verbatim through a translation', async () => {
  const fetch = async (_url, init) => {
    const sent = JSON.parse(init.body).prompt
    // A model that translates around the placeholder and leaves it intact.
    return { ok: true, json: async () => ({ choices: [{ text: sent.replace('⟦0⟧', '⟦0⟧').includes('⟦0⟧') ? '実行: ⟦0⟧ を確認' : '' }] }) }
  }
  const out = await translateText(fetch, 'http://127.0.0.1:18555', 'run `pi, claude code mods`', 'ja')
  assert.equal(out, '実行: `pi, claude code mods` を確認')
})

test('leaves the text alone when the model loses a placeholder', async () => {
  const fetch = async () => ({ ok: true, json: async () => ({ choices: [{ text: '実行を確認' }] }) })
  const text = 'run `pi, claude code mods`'
  // A guessed span is worse than an untranslated line, so the source comes back.
  assert.equal(await translateText(fetch, 'http://127.0.0.1:18555', text, 'ja'), text)
})
