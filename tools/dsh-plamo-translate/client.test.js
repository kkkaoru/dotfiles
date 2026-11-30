import assert from 'node:assert/strict'
import { test } from 'node:test'

/**
 * The bundle registers itself on window at import time, so the fake loader has
 * to exist first. React is stubbed down to what the renderer touches: elements
 * as plain objects, effects left unrun so a render shows its synchronous state.
 */
let bundle
globalThis.window = { __ModuleLoader__: { load: (registration) => { bundle = registration } } }

const element = (type, props, ...children) => ({
  type,
  props: { ...props, ...(children.length === 0 ? {} : { children: children.length === 1 ? children[0] : children }) },
})

const React = {
  createElement: element,
  Fragment: 'Fragment',
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useMemo: (build) => build(),
  useCallback: (fn) => fn,
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}

const MarkdownText = 'MarkdownText'
const primitives = { MarkdownText, JsonBlock: 'JsonBlock', DisclosureRow: 'DisclosureRow', IconThinkOutlineRegular: 'think-icon' }
const modules = { react: React, '@deepseek-ai/dsh-client-ui-primitives': primitives }

await import('./client.js')

// The loader entry is the single registration; a hot update goes through
// `__plamoBundle` instead, so the id never changes.
assert.equal(bundle.id, 'dsh-plamo-translate')
const client = bundle.factory((name) => {
  if (modules[name] === undefined) throw new Error(`unexpected require: ${name}`)
  return modules[name]
})

/** Elements of a component type are called, so a test sees what it renders. */
const render = (value) => (typeof value?.type === 'function' ? render(value.type(value.props)) : value)

const nodeOf = (blocks, status = 'settled') => ({
  data: { blocks, status, finalNode: { messageId: 'm1' } },
})

/** The slot props the assistant seat hands the renderer. */
const props = (node) => ({
  node,
  t: (key) => key,
  renderSlot: () => null,
  loadImage: () => {},
  useDisclosure: () => ({ expanded: false, toggle: () => {} }),
  useGroupAction: () => null,
  usePresentation: () => false,
  useTurnData: () => undefined,
  turnProcess: undefined,
})

test('takes over the assistant node without re-declaring its child slots', () => {
  const registered = []
  client.apply({
    slots: {
      inject: (_name, register) => register(),
      register: (options, component) => { registered.push({ options, component }); return () => {} },
    },
  })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].options.name, 'conversation.chat.node')
  assert.equal(registered[0].options.key, 'assistant-step')
  // The shipped entry declares `reasoning.body` and `message.images`; a slot may
  // be declared once, so declaring them here throws "already declared".
  assert.equal(registered[0].options.children, undefined)
  assert.equal(registered[0].options.locale, 'chat')
  // A second instance is a hot update: it must not register again.
  client.apply({ slots: { inject: () => { throw new Error('must not re-register') } } })
  assert.equal(registered.length, 1)
})

test('the shell renders the live implementation and follows a swap', () => {
  const original = client.test.live.reply
  const swapped = () => ({ type: 'swapped', props: {} })
  client.test.publish(swapped)
  const shell = render(client.test.AssistantShell(props(nodeOf([]))))
  assert.equal(shell.type, 'swapped')
  client.test.publish(original)
})

test('falls back when a child slot cannot be rendered', () => {
  const renderSlot = () => { throw new Error('unauthorized') }
  assert.equal(client.test.slotOr(renderSlot, 'conversation.chat.message.images', {}, () => 'fallback'), 'fallback')
  assert.equal(client.test.slotOr(undefined, 'x', {}, () => 'fallback'), 'fallback')
  assert.equal(client.test.slotOr(() => null, 'x', {}, () => 'fallback'), 'fallback')
  assert.equal(client.test.slotOr(() => 'slot', 'x', {}, () => 'fallback'), 'slot')
})

test('shows the English text when no translation is cached', () => {
  const body = render(client.test.AssistantBody(props(nodeOf([{ kind: 'text', text: 'All tests pass.' }]))))
  assert.equal(render(body.props.children[0]).props.text, 'All tests pass.')
})

test('shows the Japanese text once the server answered', async () => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ text: 'テストはすべて通りました。' }) })
  assert.equal(await client.test.japanese('All tests pass.'), 'テストはすべて通りました。')
  const body = render(client.test.AssistantBody(props(nodeOf([{ kind: 'text', text: 'All tests pass.' }]))))
  assert.equal(render(body.props.children[0]).props.text, 'テストはすべて通りました。')
})

test('renders no shell for a node that only holds tool calls', () => {
  assert.equal(render(client.test.AssistantBody(props(nodeOf([{ kind: 'tool-call' }])))), null)
})

test('the page is forced onto a Japanese font stack', () => {
  // The theme's built-in stack falls through to PingFang SC (Chinese glyphs), so
  // the override has to lead with a Japanese face and must not stack up copies.
  const created = []
  const head = { appended: [], append(el) { this.appended.push(el) } }
  const fake = {
    documentElement: { lang: '' },
    head,
    getElementById: (id) => created.find((el) => el.id === id) ?? null,
    createElement: (tag) => {
      const el = { tag, id: '', textContent: '' }
      created.push(el)
      return el
    },
  }
  globalThis.document = fake
  globalThis.getComputedStyle = () => ({ fontFamily: 'resolved-stack' })
  try {
    client.test.forceJapaneseFont()
    client.test.forceJapaneseFont()
  } finally {
    delete globalThis.document
    delete globalThis.getComputedStyle
  }

  assert.equal(created.length, 1)
  assert.equal(head.appended.length, 1)
  assert.equal(fake.documentElement.lang, 'ja')
  assert.match(created[0].textContent, /Hiragino Sans/)
  assert.match(created[0].textContent, /--dsw-font-family/)
})

test('paths and code are left exactly as authored', () => {
  // The local model rewrites a path into prose, so a node holding one is never
  // sent. Both the attachment path the user pastes and fenced code count.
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
  for (const text of verbatim) assert.equal(client.test.looksVerbatim(text), true, `should be verbatim: ${text}`)
  for (const text of prose) assert.equal(client.test.looksVerbatim(text), false, `should be translated: ${text}`)
})
