'use strict'
const test = require('node:test')
const assert = require('node:assert')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const providers = require('../../src/providers.js')
const relaylib = require('../../src/relays.js')
const fmt = require('../../src/ui/fmt.js')
const { world, BASE } = require('./world.js')

const LIMIT = { timeout: 30_000 }
const ID = 'firefox-container-1'
const SETTINGS = { id: 'bulkhead@test', url: `${BASE}options/options.html`, tab: { id: 3, cookieStoreId: 'firefox-default' } }
const POPUP = { id: 'bulkhead@test', url: `${BASE}popup/popup.html` }
const ONION = `http://${'a'.repeat(55)}d.onion/`

// as much of an element as the pages touch
class Node {
  constructor (tag = '', text = '') {
    Object.assign(this, { tag, own: text, kids: [], on: {}, dataset: {}, style: {}, hidden: false })
    this.classList = { add () {}, remove () {}, toggle () {} }
  }

  get children () { return this.kids.filter(k => k.tag) }
  get textContent () { return this.own + this.kids.map(k => k.textContent).join('') }
  set textContent (text) { Object.assign(this, { own: text, kids: [] }) }
  append (...kids) { this.kids.push(...kids.map(k => k instanceof Node ? k : new Node('', String(k)))) }
  replaceChildren (...kids) {
    this.textContent = ''
    this.append(...kids)
  }

  addEventListener (type, fn) { this.on[type] = fn }
  setAttribute () {}
  removeAttribute () {}
  querySelectorAll () { return this.children.flatMap(k => [k, ...k.querySelectorAll()]) }
  contains (el) { return this === el || this.querySelectorAll().includes(el) }
  getBoundingClientRect () { return { height: 0 } }
  focus () {}
}

/** @param {any} w @param {any} sender @param {string[]} files @param {Record<string, unknown>} [more] */
function open (w, sender, files, more) {
  const els = new Map()
  const document = Object.assign(new Node('document'), {
    body: new Node('body'),
    visibilityState: 'visible',
    createElement: (/** @type {string} */ tag) => new Node(tag),
    createTextNode: (/** @type {string} */ text) => new Node('', text),
    getElementById: (/** @type {string} */ id) => els.get(id) || els.set(id, new Node('div')).get(id)
  })
  const browser = {
    runtime: { sendMessage: (/** @type {any} */ msg) => w.message(msg, sender), onMessage: { addListener () {} } },
    contextualIdentities: { query: async () => [], get: async () => ({ name: 'Work', colorCode: '#37adff' }) },
    tabs: { query: async () => [{ id: 4, cookieStoreId: ID }] },
    storage: { onChanged: { addListener () {} } }
  }
  const window = Object.assign(new Node('window'), { setInterval: () => 0, clearInterval () {}, setTimeout: () => 0 })
  const ctx = vm.createContext({ document, window, browser, fmt, providers, relaylib, performance, console, location: { hash: '' }, setTimeout: () => 0, setInterval: () => 0, ...more })
  for (const f of files) {
    const file = path.join(__dirname, '..', '..', 'src', f)
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file })
  }
  return { ctx, $: document.getElementById }
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
}
/** @param {string} url */
const onTor = (url) => {
  const own = { url, rule: '2xx', field: '' }
  return {
    containers: { [ID]: { provider: 'tor', host: 'tor:tor', ip: '127.0.0.1', port: 9050, socksHost: '', city: '', country: '', cc: '', check: 'own', own } },
    torPorts: [{ id: 'tor', check: 'own', own }, { id: 'browser', check: 'local' }]
  }
}

test('Settings shows the "new" mark only to someone who confirmed the card when it asked for less', LIMIT, async () => {
  for (const [storage, hidden] of /** @type {[Record<string, unknown>, boolean][]} */ ([
    [{}, true], [{ prefsAck: true }, false], [{ prefsAck: true, prefsAckCount: 3 }, true]
  ])) {
    const w = world(storage)
    await w.advance(50)
    const card = { init () {}, render () {}, refresh () {}, unsaved () {} }
    const page = open(w, SETTINGS, ['ui/parts.js', 'options/options.js'], { resetCard: card, providerCards: card, createProviderPicker: () => null })
    await settle()
    assert.equal(page.$('version').textContent, `v${(await w.message({ cmd: 'getState' }, SETTINGS)).version}`)
    assert.equal(page.$('setup-new').hidden, hidden, JSON.stringify(storage))
  }
})

test('the popup names the user\'s own URL as the check of a container on Tor', LIMIT, async () => {
  const w = world(onTor('https://check.example/'))
  await w.advance(50)
  const page = open(w, POPUP, ['ui/parts.js', 'popup/popup.js'], { createProviderPicker: () => null })
  await settle()
  const row = page.$('view').querySelectorAll().find((/** @type {Node} */ el) => el.className === 'torrows')
  assert.match(row.textContent, /^CheckYour own URLChange/)
})

test('the picker names the user\'s own URL as a Tor port\'s check, and says who sees the exit address', LIMIT, async () => {
  for (const [url, sees] of [['https://check.example/', 'It sees the exit address.'], [ONION, 'No ordinary website is contacted.']]) {
    const w = world(onTor(url))
    await w.advance(50)
    const state = await w.message({ cmd: 'getState' }, POPUP)
    const { ctx } = open(w, POPUP, ['ui/parts.js', 'ui/provider-picker.js'])
    const picker = ctx.createProviderPicker({ where: 'popup', store: ID, name: 'Work', tab: 'tor', snapshot: () => state, loadRelays: async () => ({}), send: async () => ({ ok: true }), refresh: async () => {}, webrtcOn: () => true, head () {}, say () {}, done () {}, close () {}, toSettings () {} })
    picker.open()
    const row = picker.el.querySelectorAll().find((/** @type {Node} */ el) => el.className === 'torrows pick').children[1]
    assert.equal(row.children[0].textContent, 'Check')
    assert.equal(row.children[1].textContent.trim(), 'Your own URL')
    assert.equal(row.children[3].textContent, sees)
  }
})
