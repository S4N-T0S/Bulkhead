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
    Object.assign(this, { tag, own: text, kids: [], on: {}, first: {}, attrs: {}, dataset: {}, style: {}, hidden: false, className: '', value: '', parent: null })
    const has = () => this.className.split(' ').filter(Boolean)
    this.classList = {
      add: (...names) => { this.className = [...new Set([...has(), ...names])].join(' ') },
      remove: (...names) => { this.className = has().filter(n => !names.includes(n)).join(' ') },
      toggle: (name, on = !has().includes(name)) => this.classList[on ? 'add' : 'remove'](name),
      contains: name => has().includes(name)
    }
  }

  get children () { return this.kids.filter(k => k.tag) }
  get firstElementChild () { return this.children[0] || null }
  get textContent () { return this.own + this.kids.map(k => k.textContent).join('') }
  set textContent (text) {
    for (const k of this.kids) k.parent = null
    Object.assign(this, { own: text, kids: [] })
  }

  put (at, gone, kids) {
    const nodes = kids.flatMap(k => k instanceof Node ? (k.tag === '#fragment' ? k.kids : [k]) : [new Node('', String(k))])
    for (const k of nodes) k.remove()
    for (const k of this.kids.splice(at, gone, ...nodes)) k.parent = null
    for (const k of nodes) k.parent = this
  }

  append (...kids) { this.put(this.kids.length, 0, kids) }
  after (...kids) { this.parent.put(this.parent.kids.indexOf(this) + 1, 0, kids) }
  replaceWith (...kids) { this.parent.put(this.parent.kids.indexOf(this), 1, kids) }
  remove () { if (this.parent) this.parent.put(this.parent.kids.indexOf(this), 1, []) }
  replaceChildren (...kids) {
    this.textContent = ''
    this.append(...kids)
  }

  addEventListener (type, fn, first) { this[first === true ? 'first' : 'on'][type] = fn }
  setAttribute (name, value) { this.attrs[name] = value }
  removeAttribute (name) { delete this.attrs[name] }
  is (css) {
    const [, name, value] = /^\[([\w-]+)="(.*)"\]$/.exec(css) || []
    return name ? this.attrs[name] === value : css.startsWith('.') ? this.classList.contains(css.slice(1)) : this.tag === css
  }

  // every element below, since the pages compare the keys themselves
  querySelectorAll () { return this.children.flatMap(k => [k, ...k.querySelectorAll()]) }
  querySelector (css) { return this.querySelectorAll().find(k => k.is(css)) || null }
  closest (css) { return this.is(css) ? this : this.parent && this.parent.closest(css) }
  contains (el) { return this === el || this.querySelectorAll().includes(el) }
  isEqualNode () { return false }
  getBoundingClientRect () { return { height: 0 } }
  scrollIntoView () {}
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
    createDocumentFragment: () => new Node('#fragment'),
    getElementById: (/** @type {string} */ id) => els.get(id) || els.set(id, new Node('div')).get(id)
  })
  const browser = {
    runtime: { sendMessage: (/** @type {any} */ msg) => w.message(msg, sender), onMessage: { addListener () {} } },
    contextualIdentities: { query: async () => [], get: async () => ({ name: 'Work', colorCode: '#37adff' }) },
    tabs: { query: async () => [{ id: 4, cookieStoreId: ID }] },
    storage: { onChanged: { addListener () {} } }
  }
  const window = Object.assign(new Node('window'), { setInterval: () => 0, clearInterval () {}, setTimeout: () => 0 })
  const ctx = vm.createContext({ document, window, browser, fmt, providers, relaylib, performance, console, queueMicrotask, location: { hash: '' }, setTimeout: () => 0, setInterval: () => 0, ...more })
  for (const f of files) run(ctx, f)
  return { ctx, $: document.getElementById }
}
/** @param {any} ctx @param {string} f */
function run (ctx, f) {
  const file = path.join(__dirname, '..', '..', 'src', f)
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file })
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

const FORCED = { provider: 'direct' }
const TARGET = 'https://a.example/page'
const ON_EXIT = { provider: 'custom', ip: '203.0.113.5', port: 1080, host: 'custom:ab12cd34ef56', socksHost: '', city: '', country: '', cc: '', custom: true, label: 'ssh box', check: 'ipify' }

// the blocked page in a tab of the container, on a snapshot the test holds
/** @param {string} reason @param {() => any} state @param {{ target?: string, id?: string, own?: string, listed?: boolean }} [o] */
const blockedPage = async (reason, state, o = {}) => {
  const id = o.id || ID
  /** @type {any[]} */
  const sent = []
  /** @type {string[]} */
  const went = []
  /** @type {Function[]} */
  let ticks = []
  /** @type {Function[]} */
  const late = []
  const q = new URLSearchParams({ reason, container: id, url: o.target ?? TARGET })
  const w = { message: async (/** @type {any} */ msg) => {
    sent.push(msg)
    return msg.cmd === 'getState' ? JSON.parse(JSON.stringify(await state())) : { ok: true }
  } }
  const page = open(w, undefined, ['ui/parts.js'], {
    URLSearchParams,
    location: { hash: '', search: `?${q}`, replace: (/** @type {string} */ url) => went.push(url) },
    setInterval: (/** @type {Function} */ fn) => {
      ticks = [fn]
      return 1
    },
    clearInterval: () => {
      ticks = []
    },
    setTimeout: (/** @type {Function} */ fn) => late.push(fn),
    clearTimeout () {}
  })
  page.ctx.browser.tabs.getCurrent = async () => ({ id: 4, cookieStoreId: o.own || id })
  if (o.listed === false) {
    page.ctx.browser.contextualIdentities.get = async () => {
      throw new Error('not listed')
    }
  }
  page.$('load').textContent = 'Load without an exit'
  run(page.ctx, 'blocked/blocked.js')
  await settle()
  const text = (/** @type {string} */ el) => page.$(el).textContent
  return {
    sent, went, text, $: page.$,
    shows: () => [text('reason'), ['retry', 'load'].filter(el => !page.$(el).hidden).map(text).join()],
    polls: () => ticks.length > 0,
    wait: async () => {
      for (const fn of late.splice(0)) fn()
      await settle()
    },
    tick: async () => {
      for (const fn of ticks) fn()
      await settle()
    },
    press: async (/** @type {string} */ el) => {
      page.$(el).on.click({ isTrusted: true })
      await settle()
    }
  }
}
/** @param {any} [c] @param {object} [over] @returns {any} */
const snap = (c, over = {}) => ({ ready: true, hydrateError: '', damaged: '', damagedSince: '', wasReset: false, locks: { webrtc: null, prefetch: null }, containers: c ? { [ID]: c } : {}, relays: { offline: [] }, reroutedTabs: {}, torPerSite: true, torPorts: [], tunnelSuspect: false, removed: false, ...over })
const DIRECT = { ...FORCED, host: 'direct', ip: '', port: 0, socksHost: '', city: '', country: '', cc: '', gate: { open: true, reason: 'forced-direct' } }
/** @param {boolean} open @param {string} reason @param {object} [over] */
const exit = (open, reason, over = {}) => ({ ...ON_EXIT, health: open ? 'up' : 'unknown', exitIp: '', gate: { open, reason }, ...over })

test('a blocked page that waited for an exit does not load by itself once its container is on Force direct, and loads on its press', LIMIT, async () => {
  for (const [reason, before] of /** @type {[string, any][]} */ ([
    ['proxy-unverified', snap(exit(false, 'proxy-unverified'))],
    ['not-ready', snap(exit(false, 'proxy-unverified'))],
    ['proxy-down', snap(exit(false, 'proxy-down', { health: 'down' }))],
    ['closing', snap(exit(false, 'closing'))],
    ['close-failed', snap(exit(false, 'close-failed', { closeWhy: 'closed' }))],
    ['rerouted', snap(exit(false, 'proxy-unverified'))],
    // a blocked number, also where the page was opened while Bulkhead started
    ['no-proxy', snap(undefined, { removed: true })],
    ['not-ready', snap(undefined, { removed: true })],
    ['not-ready', snap(undefined, { removed: true, heldDirect: [ID] })]
  ])) {
    let st = before
    const page = await blockedPage(reason, () => st)
    assert.deepEqual([page.went, page.polls()], [[], true], reason)
    st = snap(DIRECT)
    for (let i = 0; i < 3; i++) await page.tick()
    assert.deepEqual([page.went, page.shows(), page.text('exit'), page.text('status')], [[], ['Force direct is on', 'Load without an exit'], 'Force direct', ''], reason)
    await page.press('load')
    assert.deepEqual(page.went, [TARGET], reason)
  }
  // the page's own press finds it changed
  let st = snap(exit(false, 'proxy-unverified'))
  const page = await blockedPage('proxy-unverified', () => st)
  st = snap(DIRECT)
  await page.press('retry')
  assert.deepEqual([page.went, page.shows(), page.text('status')], [[], ['Force direct is on', 'Load without an exit'], ''])
})

test('a page stopped only because Bulkhead was starting goes on by itself on Force direct, and not in a tab of another container', LIMIT, async () => {
  const page = await blockedPage('not-ready', () => snap(DIRECT))
  assert.deepEqual(page.went, [TARGET])
  const reset = await blockedPage('not-ready', () => snap(DIRECT, { wasReset: true }))
  assert.deepEqual([reset.went, reset.shows()], [[], ['Force direct is on', 'Load without an exit']])
  const foreign = await blockedPage('not-ready', () => snap(DIRECT), { id: 'firefox-container-2', own: ID })
  assert.deepEqual([foreign.went, foreign.shows()], [[], ['Force direct is on', 'Load without an exit']])
  const bare = await blockedPage('proxy-down', () => snap(DIRECT), { target: 'about:config' })
  assert.deepEqual([bare.went, bare.shows()], [[], ['Force direct is on', '']])
})

test('a page another proxy took from Force direct says so, and then offers Try again and no exit that is back', LIMIT, async () => {
  let st = snap(DIRECT, { reroutedTabs: { 4: { id: ID, via: '192.0.2.1:8080', at: 1, main: true } } })
  const page = await blockedPage('rerouted', () => st)
  assert.deepEqual([page.went, page.shows()], [[], ['Another proxy took over', 'Try again']])
  st = snap(DIRECT)
  await page.tick()
  assert.deepEqual([page.went, page.shows()], [[], ['Another proxy took over', 'Try again']])
  await page.press('retry')
  assert.deepEqual(page.went, [TARGET])
})

test('a page of a row that is closing loads by itself once the row opens, and one that could not be closed has a press for another try', LIMIT, async () => {
  for (const opens of [exit(true, 'unchecked', { check: 'off', health: 'unchecked' }), exit(true, 'ok')]) {
    let st = snap(exit(false, 'closing', { health: opens.health }))
    const page = await blockedPage('closing', () => st)
    assert.deepEqual([page.went, page.shows(), page.text('status')], [[], ['Switching', 'Re-check and retry'], ''])
    st = snap(exit(false, 'close-failed', { closeWhy: 'closed', health: opens.health }))
    await page.tick()
    assert.deepEqual([page.went, page.shows(), page.text('status')], [[], ['Switching failed', 'Try again'], ''])
    const asked = page.sent.length
    await page.press('retry')
    assert.deepEqual(page.sent.slice(asked).map((/** @type {any} */ m) => m.cmd), ['probe', 'getState'])
    assert.deepEqual(page.sent[asked], { cmd: 'probe', cookieStoreId: ID, tabId: 4 })
    assert.deepEqual([page.went, page.text('status')], [[], 'Still blocked.'])
    st = snap(opens)
    await page.tick()
    assert.deepEqual(page.went, [TARGET])
  }
  const stuck = await blockedPage('close-failed', () => snap(exit(false, 'close-failed', { closeWhy: 'isolation' })))
  assert.deepEqual([stuck.went, stuck.shows()], [[], ['Switching failed', '']])
  // a page stopped for something else keeps up as well
  const other = await blockedPage('no-proxy', () => snap(exit(false, 'closing')))
  assert.deepEqual(other.shows(), ['Switching', 'Re-check and retry'])
  const PRIV = 'firefox-private'
  const waits = await blockedPage('closing', () => ({ ...snap(), containers: { [PRIV]: exit(false, 'closing', { closeWhy: 'window' }) } }), { id: PRIV })
  assert.match(waits.text('explain'), /^Waiting for a private window\. /)
})

test('the button that loads the page is the main one on Force direct, and a page that waits for a window keeps its own', LIMIT, async () => {
  let st = snap(exit(false, 'closing', { closeWhy: 'window' }))
  const page = await blockedPage('closing', () => st)
  /** @type {Record<string, unknown>} */
  const main = {}
  for (const el of ['options', 'load']) {
    page.$(el).classList = { toggle: (/** @type {string} */ name, /** @type {boolean} */ on) => {
      if (name === 'primary') main[el] = on
    } }
  }
  await page.tick()
  assert.deepEqual([page.shows(), main], [['Switching', 'Re-check and retry'], { options: false, load: false }])
  st = snap(DIRECT)
  await page.tick()
  assert.deepEqual([page.shows(), main], [['Force direct is on', 'Load without an exit'], { options: false, load: true }])
})

test('a page in the tab of another container never loads by itself, and is not told that it was allowed without an exit', LIMIT, async () => {
  const from = { id: 'firefox-container-2', own: ID }
  let st = snap(exit(false, 'closing'))
  const page = await blockedPage('closing', () => st, from)
  assert.deepEqual([page.went, page.shows()], [[], ['Switching', 'Re-check and retry']])
  st = snap(exit(true, 'ok'))
  for (let i = 0; i < 2; i++) await page.tick()
  assert.deepEqual(page.went, [])
  await page.press('retry')
  assert.deepEqual(page.went, [TARGET])

  st = snap(undefined, { removed: true })
  const freed = await blockedPage('no-proxy', () => st, from)
  st = snap()
  await freed.tick()
  const other = freed.shows()
  assert.deepEqual([freed.went, freed.$('reason').title, other.join().includes('Load without an exit')], [[], 'unknown', false])
})

const GOES = { cmd: 'assign', cookieStoreId: ID, host: ON_EXIT.host, name: 'Work' }
const ON_IT = { cmd: 'forceDirect', cookieStoreId: ID, name: 'Work', host: 'none' }
/** @param {object} [over] @param {object} [on] the control */
const click = (over = {}, on = { k: 'close-go', press: 'takes' }) => ({ isTrusted: true, detail: 1, clientY: 100, ...over, currentTarget: { dataset: on } })

// the two senders on a clock of the test
const senders = (answer = () => /** @type {any} */ ({ ok: true })) => {
  /** @type {any[]} */
  const sent = []
  const clock = { t: 10_000 }
  const { ctx } = open({ message: async () => ({}) }, POPUP, ['ui/parts.js'], { performance: { now: () => clock.t } })
  const send = async (/** @type {any} */ msg) => {
    sent.push({ ...msg })
    return answer()
  }
  return { sent, clock, give: (/** @type {any} */ x) => ctx.parts.giveExit({ id: ID, host: ON_EXIT.host, name: 'Work', send, ...x }), force: (/** @type {any} */ x) => ctx.parts.forceDirect({ id: ID, name: 'Work', host: 'none', send, ...x }) }
}

test('an exit goes to a row with none only from the button of the warning, and a page that was behind is told so', LIMIT, async () => {
  const first = [undefined, DIRECT, { ...ON_EXIT, host: '', gate: { open: false, reason: 'no-proxy' } }, exit(false, 'close-failed')]
  const later = [exit(true, 'ok'), exit(false, 'proxy-down', { health: 'down' }), exit(false, 'closing'), exit(false, 'closing', { closeWhy: 'window' })]
  for (const entry of later) {
    const s = senders()
    assert.deepEqual([{ ...await s.give({ entry }) }, s.sent], [{ ok: true }, [GOES]])
  }
  const behind = senders(() => ({ ok: false, code: 'tell' }))
  assert.deepEqual([{ ...await behind.give({ entry: later[0] }) }, behind.sent], [{ ok: false, code: 'tell' }, [GOES]])
  for (const entry of first) {
    const s = senders()
    assert.deepEqual([{ ...await s.give({ entry }) }, s.sent], [{ ok: false, code: 'tell' }, []])
    for (const warned of [
      { event: click(), at: undefined }, { event: click(), at: 9_700 }, { event: click({ detail: 2 }), at: 1 },
      { event: click({}, { k: 'close-go', press: 'acts' }), at: 1 }, { event: click({}, { k: 'row:x', press: 'takes' }), at: 1 }, { event: undefined, at: 1 }
    ]) assert.deepEqual([{ ...await s.give({ entry, warned }) }, s.sent], [{ ok: false, left: true }, []], JSON.stringify(warned))
    assert.deepEqual([{ ...await s.give({ entry, warned: { event: click(), at: 1 } }) }, s.sent], [{ ok: true }, [{ ...GOES, told: true }]])
  }
})

test('Force direct is sent from one place, and only by a real first press of a guarded control that says since when it is there', LIMIT, async () => {
  const s = senders()
  const on = { k: 'direct-go', press: 'takes' }
  for (const [event, at] of /** @type {[any, any][]} */ ([
    [click({}, on), undefined], [click({}, on), 9_700], [click({ detail: 2 }, on), 1], [click({ isTrusted: false }, on), 1],
    [click({}, { ...on, press: 'acts' }), 1], [click({}, {}), 1], [undefined, 1]
  ])) assert.deepEqual([{ ...await s.force({ event, at }) }, s.sent], [{ ok: false, left: true }, []])
  assert.deepEqual([{ ...await s.force({ event: click({}, on), at: 1 }) }, s.sent], [{ ok: true }, [ON_IT]])

  const src = path.join(__dirname, '..', '..', 'src')
  const pages = fs.readdirSync(src, { recursive: true }).map(String).filter(f => /\.js$/.test(f) && !/^(background|decide|providers|relays)\.js$/.test(f))
  assert.deepEqual(pages.filter(f => /'forceDirect'/.test(fs.readFileSync(path.join(src, f), 'utf8'))).map(f => f.replaceAll('\\', '/')), ['ui/parts.js'])
})

const CUSTOM = { id: 'ab12cd34ef56', label: 'ssh box', host: '203.0.113.5', port: 1080, username: '', password: '', check: 'off' }
const SPARE = { ...CUSTOM, id: 'ab12cd34ef57', label: 'spare', host: '203.0.113.6' }
const STORED = { ...ON_EXIT, check: undefined }
const MARK = { provider: '', gone: true }

/** @param {any} el */
const clickOn = (el) => {
  const e = { isTrusted: true, detail: 1, clientY: 100, currentTarget: el, target: el }
  for (let up = el.parent; up; up = up.parent) if (up.first.click) up.first.click(e)
  el.on.click(e)
}

// the picker of Settings or the popup on the real background
/** @param {any} w @param {string} tab @param {{ sender?: any, id?: string }} [o] */
const pickerOn = async (w, tab, o = {}) => {
  const id = o.id || ID
  const sender = o.sender || SETTINGS
  const clock = { t: 10_000 }
  /** @type {any[]} */
  const sent = []
  const done = { n: 0 }
  const send = async (/** @type {any} */ msg) => {
    if (msg.cmd !== 'lookForTor') sent.push({ ...msg })
    // past the wrapper of the rig, which would add the mark
    return JSON.parse(JSON.stringify(await w.listeners.message[0](msg, sender)))
  }
  const read = async () => JSON.parse(JSON.stringify(await w.message({ cmd: 'getState', ...(sender === POPUP ? { tabId: 4 } : {}) }, sender)))
  let state = await read()
  const { ctx } = open(w, sender, ['ui/parts.js', 'ui/picker.js', 'ui/provider-picker.js'], { performance: { now: () => clock.t } })
  ctx.window.innerHeight = 800
  // refreshes as the pages do, drawing an open picker again only for "Offer Tor" and never in Settings
  const refresh = async () => {
    const was = state.torEnabled
    state = await read()
    if (sender === POPUP && was !== state.torEnabled) picker.update()
  }
  const picker = ctx.createProviderPicker({ where: sender === POPUP ? 'popup' : 'dialog', store: id, name: id, tab, snapshot: () => state, loadRelays: async () => ({}), send, refresh, webrtcOn: () => true, head () {}, say () {}, close () {}, toSettings () {},
    done () {
      done.n++
    }
  })
  picker.open()
  await settle()
  const all = () => picker.el.querySelectorAll()
  // a server's row goes by its host
  const find = (/** @type {string} */ k) => all().find((/** @type {any} */ el) => el.dataset.k === k || el.dataset.host === k)
  return {
    sent, done, clock, find, refresh,
    text: () => picker.el.textContent,
    tabs: () => all().map((/** @type {any} */ el) => el.dataset.k || '').filter((/** @type {string} */ k) => k.startsWith('tab:')),
    press: async (/** @type {string} */ k, ms = 1000) => {
      clock.t += ms
      const el = find(k)
      assert.ok(el, k)
      clickOn(el)
      await w.advance(20)
      await settle()
    }
  }
}
const rowIn = { cmd: 'getState' }

test('the picker offers Force direct exactly where the background takes it, from every state of a row', LIMIT, async () => {
  /** @type {[string, any, string, (w: any) => Promise<void>][]} */
  const states = [
    ['no exit', {}, ID, async () => {}],
    ['an exit', { containers: { [ID]: STORED }, customExits: [CUSTOM] }, ID, async () => {}],
    ['a blocked number', { containers: { [ID]: MARK } }, ID, async () => {}],
    ['an entry that cannot be read', { containers: { [ID]: 'direct' } }, ID, async () => {}],
    ['No container', {}, 'firefox-default', async () => {}],
    ['Private windows', {}, 'firefox-private', async () => {}],
    ['given out twice', { containers: { [ID]: STORED }, customExits: [CUSTOM] }, ID, async (w) => {
      w.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: ID } })
      await w.advance(50)
    }],
    ['not listed', { containers: { 'firefox-container-77': STORED }, customExits: [CUSTOM] }, 'firefox-container-77', async () => {}]
  ]
  for (const [what, store, id, then] of states) {
    const w = world(store)
    await w.advance(50)
    await then(w)
    const st = await w.message(rowIn, SETTINGS)
    const page = await pickerOn(w, 'custom', { id })
    const offers = page.tabs().includes('tab:direct')
    const word = fmt.wordFor(st.containers[id], st.closed.includes(id))
    const out = await w.message({ cmd: 'forceDirect', cookieStoreId: id, name: id, host: word }, SETTINGS)
    assert.equal(offers, out.ok, `${what} ${JSON.stringify(out)}`)
  }
})

test('the last tab turns Force direct on, off and to no exit, with a question where the container leaves something', LIMIT, async () => {
  const at = (/** @type {any} */ w) => w.message(rowIn, SETTINGS).then((/** @type {any} */ st) => fmt.wordFor(st.containers[ID], st.closed.includes(ID)))
  const BLOCKED = { containers: { [ID]: MARK } }
  const EXITED = { containers: { [ID]: STORED }, customExits: [CUSTOM] }
  for (const ticked of [false, true]) {
    for (const [store, from, way, button, to] of /** @type {[any, string, string, string, string][]} */ ([
      [{}, 'none', 'way:direct', 'direct-go', 'direct'],
      [EXITED, ON_EXIT.host, 'way:direct', 'direct-go', 'direct'],
      [BLOCKED, 'closed', 'way:direct', 'direct-go', 'direct'],
      [EXITED, ON_EXIT.host, 'way:follow', 'follow-go', 'none'],
      [BLOCKED, 'closed', 'way:follow', 'follow-go', 'none']
    ])) {
      const what = `${from} ${way} ${ticked}`
      const w = world({ ...store, cookieNoteOff: ticked })
      await w.advance(50)
      const page = await pickerOn(w, 'direct')
      assert.equal(await at(w), from, what)
      await page.press('way:follow')
      await page.press(way)
      assert.deepEqual(page.sent, [], what)
      await page.press(button)
      if (!ticked && from !== 'none') {
        assert.deepEqual([page.sent, Boolean(page.find('leave-go'))], [[], true], what)
        // at once, then the way back, then for good
        await page.press('leave-go', 100)
        assert.deepEqual(page.sent, [], what)
        await page.press('leave-stay')
        assert.deepEqual([page.sent, page.find('leave-go')], [[], undefined], what)
        await page.press(button)
        await page.press('leave-go')
      }
      assert.deepEqual([page.sent.length, page.done.n, await at(w)], [1, 1, to], what)
      assert.equal('told' in page.sent[0], false, what)
      if (to !== 'direct') continue
      const off = await pickerOn(w, 'direct')
      await off.press('direct-off')
      assert.deepEqual([off.sent, await at(w)], [[{ cmd: 'unassign', cookieStoreId: ID, name: ID, gone: false, host: 'direct' }], 'none'], what)
    }
  }
})

test('a first exit from the picker waits for the warning, also with "Do not show again" ticked, and one from exit to exit does not', LIMIT, async () => {
  for (const sender of [SETTINGS, POPUP]) {
    for (const ticked of [false, true]) {
      const w = world({ customExits: [CUSTOM, SPARE], cookieNoteOff: ticked })
      w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
      await w.advance(50)
      const page = await pickerOn(w, 'custom', { sender })
      const row = `row:custom:${CUSTOM.id}`
      await page.press(row)
      assert.deepEqual([page.sent, page.find('close-go').textContent], [[], 'Use ssh box'])
      await page.press('close-go', 100)
      await page.press(row)
      assert.deepEqual(page.sent, [])
      await page.press('close-back')
      assert.deepEqual([page.sent, page.find('close-go')], [[], undefined])
      await page.press(row)
      await page.press(`row:custom:${SPARE.id}`)
      assert.deepEqual([page.sent, page.find('close-go').textContent], [[], 'Use spare'])
      await page.press('close-go')
      assert.deepEqual([page.sent, page.done.n], [[{ cmd: 'assign', cookieStoreId: ID, host: `custom:${SPARE.id}`, name: ID, told: true }], 1])

      const next = await pickerOn(w, 'custom', { sender })
      await next.press(row)
      assert.deepEqual([next.sent, next.find('close-go')], [[{ cmd: 'assign', cookieStoreId: ID, host: `custom:${CUSTOM.id}`, name: ID }], undefined])
    }
  }
})

test('a picker that still shows an exit taken off elsewhere sends no mark, and then shows the warning for the same exit', LIMIT, async () => {
  const w = world({ containers: { [ID]: STORED }, customExits: [CUSTOM, SPARE] })
  await w.advance(50)
  const page = await pickerOn(w, 'custom')
  await w.message({ cmd: 'unassign', cookieStoreId: ID, name: ID, gone: false, host: ON_EXIT.host }, SETTINGS)
  await page.press(`row:custom:${SPARE.id}`)
  const press = { cmd: 'assign', cookieStoreId: ID, host: `custom:${SPARE.id}`, name: ID }
  assert.deepEqual([page.sent, page.done.n, page.find('close-go').textContent], [[press], 0, 'Use spare'])
  await page.press('close-go')
  assert.deepEqual([page.sent, page.done.n], [[press, { ...press, told: true }], 1])
})

test('a blocked page whose exit was removed while its row was closing says so, and offers no try that does nothing', LIMIT, async () => {
  for (const before of [exit(false, 'close-failed', { closeWhy: 'closed' }), exit(false, 'close-failed', { closeWhy: 'isolation' }), exit(false, 'closing')]) {
    let st = snap(before)
    const page = await blockedPage(before.gate.reason, () => st)
    st = snap()
    await page.tick()
    assert.deepEqual([page.went, page.shows()[1], page.text('explain'), page.text('exit')], [[], '', 'The exit was removed before Bulkhead finished switching. Open the page again to load it without an exit.', 'Follow Firefox'])
  }
  const held = await blockedPage('no-proxy', () => snap(undefined, { removed: true, heldDirect: [ID] }))
  assert.equal(held.text('exit'), 'Not set')
})

test('a page another proxy took from Force direct speaks of no exit, also where the other proxy is gone at its first look', LIMIT, async () => {
  const taken = snap(DIRECT, { reroutedTabs: { 4: { id: ID, via: '192.0.2.1:8080', at: 1, main: true } } })
  for (const st of [taken, snap(DIRECT)]) {
    const page = await blockedPage('rerouted', () => st)
    assert.match(page.text('explain'), /Force direct allows none, so Bulkhead stopped it\. To use that proxy here, turn off Force direct\./)
    assert.doesNotMatch(page.text('explain'), /The exit is fine/)
  }
})

test('a move to a Mullvad server shows the warning in place of the cookie question where the exit was taken off elsewhere', LIMIT, async () => {
  for (const sender of [SETTINGS, POPUP]) {
    const w = world({ containers: { [ID]: STORED }, customExits: [CUSTOM] })
    w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
    await w.advance(50)
    const page = await pickerOn(w, 'mullvad', { sender })
    await page.press('mullvad-direct')
    assert.deepEqual([page.sent, Boolean(page.find('leave-go'))], [[], true])
    await w.message({ cmd: 'unassign', cookieStoreId: ID, name: ID, gone: false, host: ON_EXIT.host }, SETTINGS)
    await page.press('leave-go')
    const press = { cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct', name: ID }
    const go = page.find('close-go')
    assert.deepEqual([page.sent, page.done.n, page.find('leave-go'), go && go.textContent], [[press], 0, undefined, 'Use the Mullvad tunnel exit'])
    await page.press('close-go')
    assert.deepEqual([page.sent, page.done.n], [[press, { ...press, told: true }], 1])
  }
})

test('the warning before Tor goes away when another port is chosen above it, and a press assigns the port its button names', LIMIT, async () => {
  for (const sender of [SETTINGS, POPUP]) {
    const w = world({ torPorts: [{ id: 'tor', check: 'local' }, { id: 'browser', check: 'local' }] })
    w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
    await w.advance(50)
    const page = await pickerOn(w, 'tor', { sender })
    await page.press('port')
    await page.press('row:tor:tor')
    await page.press('tor-yes')
    assert.equal(page.find('close-go').textContent, 'Use Tor on port 9050')
    await page.press('port')
    await page.press('row:tor:tor')
    assert.equal(page.find('close-go').textContent, 'Use Tor on port 9050')
    await page.press('port')
    await page.press('row:tor:browser')
    assert.deepEqual([page.sent, page.find('close-go')], [[], undefined])
    await page.press('tor-yes')
    assert.equal(page.find('close-go').textContent, 'Use Tor on port 9150')
    await page.press('close-go')
    assert.deepEqual(page.sent, [{ cmd: 'assign', cookieStoreId: ID, host: 'tor:browser', name: ID, told: true }])
  }
})

test('Force direct goes out with the exit the question named, and is refused where another was set meanwhile', LIMIT, async () => {
  const w = world({ containers: { [ID]: STORED }, customExits: [CUSTOM, SPARE] })
  await w.advance(50)
  const page = await pickerOn(w, 'direct')
  await page.press('direct-go')
  await w.message({ cmd: 'assign', cookieStoreId: ID, host: `custom:${SPARE.id}`, name: ID }, SETTINGS)
  await page.refresh()
  await page.press('leave-go')
  assert.deepEqual([page.sent, page.done.n], [[{ cmd: 'forceDirect', cookieStoreId: ID, name: ID, host: ON_EXIT.host }], 0])
  assert.equal((await w.message(rowIn, SETTINGS)).containers[ID].host, `custom:${SPARE.id}`)
})

// the popup or Settings on the real background, where the test can change what getState answers
/** @param {any} w @param {any} sender @param {(st: any, msg: any) => any} over @param {any} [more] */
const pageOn = async (w, sender, over, more) => {
  const clock = { t: 10_000 }
  /** @type {any[]} */
  const sent = []
  const message = async (/** @type {any} */ msg) => {
    if (!/^(get|settings|take)/.test(msg.cmd)) sent.push({ ...msg })
    const out = await w.listeners.message[0](msg, sender)
    return msg.cmd === 'getState' ? over(JSON.parse(JSON.stringify(out)), msg) : out
  }
  const page = open({ message }, sender, ['ui/parts.js'], { performance: { now: () => clock.t }, createProviderPicker: () => null, ...more })
  /** @type {Function} */
  let tick = () => null
  page.ctx.window.setInterval = (/** @type {Function} */ fn) => {
    tick = fn
    return 1
  }
  page.ctx.setInterval = page.ctx.window.setInterval
  page.ctx.window.clearTimeout = () => null
  page.ctx.browser.tabs.query = async () => [{ id: 4, cookieStoreId: 'firefox-default' }]
  page.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: ID, name: 'Work', colorCode: '#37adff' }]
  run(page.ctx, sender === POPUP ? 'popup/popup.js' : 'options/options.js')
  await settle()
  const root = page.$(sender === POPUP ? 'view' : 'container-rows')
  const find = (/** @type {string} */ k) => root.querySelectorAll().find((/** @type {any} */ el) => el.dataset.k === k)
  return {
    sent, find, root, $: page.$,
    asking: () => page.ctx.document.body.classList.contains('asking'),
    tick: async () => {
      tick()
      await settle()
    },
    press: async (/** @type {string} */ k, el = find(k)) => {
      clock.t += 1000
      assert.ok(el, k)
      clickOn(el)
      await settle()
    }
  }
}

test('damaged settings noticed under the warning of the tunnel button take the warning away and show the way to Settings', LIMIT, async () => {
  const w = world({ prefsAck: true, prefsAckCount: 3 })
  await w.advance(50)
  let over = {}
  const page = await pageOn(w, POPUP, st => ({ ...st, ...over }))
  await page.press('tunnel')
  assert.deepEqual([page.asking(), Boolean(page.find('close-back')), page.find('strip:damaged')], [true, true, undefined])
  over = { damaged: 'null', damagedSince: 'running' }
  await page.tick()
  assert.deepEqual([page.asking(), page.find('close-note'), Boolean(page.find('strip:damaged')), page.sent], [false, undefined, true, []])
})

test('the warning of the tunnel button sends its press once, however long the popup waits for the state after it', LIMIT, async () => {
  for (const ok of [true, false]) {
    const w = world({ prefsAck: true, prefsAckCount: 3 })
    await w.advance(50)
    /** @type {Function | null} */
    let answer = null
    let slow = false
    const page = await pageOn(w, POPUP, async (st) => {
      if (slow) await new Promise(resolve => (answer = resolve))
      return st
    })
    await page.press('tunnel')
    const go = page.find('close-go')
    slow = true
    if (!ok) {
      w.ctx.browser.storage.local.set = async () => {
        throw new Error('no')
      }
    }
    await page.press('close-go')
    await w.advance(20)
    await page.press('close-go', go)
    await w.advance(20)
    assert.deepEqual(page.sent, [{ cmd: 'assign', cookieStoreId: 'firefox-default', host: 'mullvad-direct', told: true }], String(ok))
    slow = false
    if (answer) /** @type {Function} */ (answer)()
    await settle()
    assert.deepEqual([page.asking(), page.find('close-note'), Boolean(page.find('change')), Boolean(page.find('tunnel'))], [false, undefined, ok, !ok])
    if (ok) continue
    // the button is alive again
    await page.press('tunnel')
    await page.press('close-go')
    assert.equal(page.sent.length, 2)
  }
})

test('"Try again" on a page taken from an exit loads nothing while the page still speaks of that exit and the container is on Force direct', LIMIT, async () => {
  const taken = { reroutedTabs: { 4: { id: ID, via: '192.0.2.1:8080', at: 1, main: true } } }
  for (const [held, off, shows, press] of /** @type {[object, boolean, string[], string][]} */ ([
    [{}, false, ['Force direct is on', 'Load without an exit'], 'load'],
    // the exit was taken off first, so the page has stopped looking
    [{}, true, ['Force direct is on', 'Load without an exit'], 'load'],
    [taken, false, ['Another proxy took over', 'Try again'], 'retry']
  ])) {
    let st = snap(exit(true, 'ok'), taken)
    const page = await blockedPage('rerouted', () => st)
    assert.match(page.text('explain'), /The exit is fine\./)
    if (off) {
      st = snap()
      await page.tick()
      assert.deepEqual([page.went, page.polls()], [[], false])
    }
    st = snap(DIRECT, held)
    await page.press('retry')
    assert.deepEqual([page.went, page.shows()], [[], shows])
    assert.doesNotMatch(page.text('explain'), /The exit is fine/)
    await page.press(press)
    assert.deepEqual(page.went, [TARGET])
  }
  // with the exit still there, or no answer, the press just loads
  for (const answer of [() => snap(exit(true, 'ok')), () => {
    throw new Error('no')
  }, () => new Promise(() => {})]) {
    /** @type {() => any} */
    let state = () => snap(exit(true, 'ok'), taken)
    const page = await blockedPage('rerouted', () => state())
    state = answer
    await page.press('retry')
    await page.wait()
    assert.deepEqual(page.went, [TARGET])
  }
})

test('a press on the blocked page tells a container Firefox lists from a deleted one, as the page does by itself', LIMIT, async () => {
  for (const [listed, says] of /** @type {[boolean, string][]} */ ([[true, 'No exit chosen'], [false, 'Container deleted']])) {
    let st = snap(exit(false, 'proxy-down', { health: 'down' }))
    const page = await blockedPage('proxy-down', () => st, { listed })
    st = snap(undefined, { removed: true })
    await page.press('retry')
    assert.deepEqual([page.went, page.text('reason')], [[], says])
    await page.tick()
    assert.equal(page.text('reason'), says)
  }
})

test('in Settings a row that could not be closed has its other try where that can help, and Force direct is turned off by its own word', LIMIT, async () => {
  const w = world({ prefsAck: true, prefsAckCount: 3 })
  await w.advance(50)
  const card = { init () {}, render () {}, refresh () {}, unsaved () {} }
  const at = (/** @type {any} */ c) => pageOn(w, SETTINGS, st => ({ ...st, containers: { [ID]: c } }), { resetCard: card, providerCards: card })
  for (const why of ['closed', 'tabs-off', 'failed']) {
    const page = await at(exit(false, 'close-failed', { closeWhy: why }))
    assert.equal(page.find(`re:${ID}`).textContent, 'Try again', why)
    assert.match(page.root.textContent, /Try again opens a tab here once more, and it closes by itself\./)
    await page.press(`re:${ID}`)
    assert.deepEqual(page.sent, [{ cmd: 'probe', cookieStoreId: ID }])
  }
  for (const c of [exit(false, 'close-failed', { closeWhy: 'isolation' }), exit(false, 'close-failed', { closeWhy: 'unread' }), exit(false, 'closing')]) {
    const page = await at(c)
    assert.deepEqual([page.find(`re:${ID}`), Boolean(page.find(`st:${ID}`)), /Try again/.test(page.root.textContent)], [undefined, true, false], c.closeWhy)
  }
  const page = await at(DIRECT)
  await page.press(`dx:${ID}`)
  assert.deepEqual(page.sent, [{ cmd: 'unassign', cookieStoreId: ID, name: 'Work', gone: false, host: 'direct' }])
})

test('the blocked page names removing the exit only where Bulkhead takes that press', LIMIT, async () => {
  for (const [why, says] of [
    ['failed', 'Bulkhead could not finish closing connections opened here before an exit was set. Press Try again. If this stays blocked, restart Firefox. If another'],
    ['isolation', 'First-party isolation was on in Firefox, so Bulkhead cannot make sure that old connections are closed. Restart Firefox.']
  ]) {
    const c = exit(false, 'close-failed', { closeWhy: why })
    const twice = await blockedPage('close-failed', () => snap(c, { made: [ID] }))
    assert.ok(twice.text('explain').startsWith(says), twice.text('explain'))
    assert.doesNotMatch(twice.text('explain'), /remove/)
    const free = await blockedPage('close-failed', () => snap(c, { made: ['firefox-container-2'] }))
    assert.match(free.text('explain'), / or remove the exit\./)
    assert.deepEqual(twice.shows(), free.shows())
  }
})

test('the blocked page of a number given out twice is told so by the background, and does not name removing the exit', LIMIT, async () => {
  const from = (id = ID) => ({ id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?reason=close-failed&container=${id}`, tab: { id: 4, cookieStoreId: id } })
  for (const isolated of [true, 'x']) {
    for (const twice of [true, false]) {
      const w = world(twice ? { containers: { [ID]: STORED }, customExits: [CUSTOM] } : { customExits: [CUSTOM] })
      await w.advance(50)
      if (twice) w.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: ID } })
      await w.advance(50)
      w.isolated = isolated
      assert.equal((await w.message({ cmd: 'assign', cookieStoreId: ID, host: ON_EXIT.host, name: ID }, SETTINGS)).ok, true)
      await w.advance(50)
      const page = await blockedPage('close-failed', () => w.message({ cmd: 'getState', tabId: 4 }, from()))
      assert.equal(page.shows()[0], 'Switching failed')
      assert.match(page.text('explain'), twice ? /Restart Firefox\.$/ : /Restart Firefox, or remove the exit\.$/)
      const out = await w.message({ cmd: 'unassign', cookieStoreId: ID, name: ID, gone: false, host: ON_EXIT.host }, SETTINGS)
      assert.equal(out.ok, !twice, JSON.stringify(out))
      assert.equal('made' in await w.message({ cmd: 'getState', tabId: 4 }, from('firefox-container-2')), false)
    }
  }
})

test('the blocked page is told of its own container\'s number, and of no other that was given out twice', LIMIT, async () => {
  const ids = [ID, 'firefox-container-2']
  const w = world({ containers: Object.fromEntries(ids.map(id => [id, STORED])), customExits: [CUSTOM] })
  await w.advance(50)
  for (const id of ids) w.fire('identityCreated', { contextualIdentity: { cookieStoreId: id, name: id } })
  await w.advance(50)
  w.isolated = true
  for (const id of ids) assert.equal((await w.message({ cmd: 'assign', cookieStoreId: id, host: ON_EXIT.host, name: id }, SETTINGS)).ok, true)
  assert.deepEqual([...(await w.message({ cmd: 'getState' }, SETTINGS)).made], ids)
  for (const id of ids) {
    const page = { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?reason=close-failed&container=${id}`, tab: { id: 4, cookieStoreId: id } }
    assert.deepEqual([...(await w.message({ cmd: 'getState', tabId: 4 }, page)).made], [id])
  }
})

// the guard of parts.js under a pointer, where click() is true unless the guard stops it
/** @param {number} [since] how long the page has been in front */
const pointer = (since = 60_000) => {
  class El {
    /** @param {Record<string, string>} dataset @param {El} [control] for a label, what it names */
    constructor (dataset, control) {
      Object.assign(this, { dataset, control })
    }

    /** @param {string} what */
    closest (what) {
      const { dataset, control } = /** @type {any} */ (this)
      return (what === '[data-press]' && dataset.press !== undefined) || (what === 'label' && control) ? this : null
    }

    /** @param {unknown} el */
    contains (el) { return el === this }
  }
  class Box extends El {}
  const clock = { t: 0 }
  const { ctx } = open({ message: async () => ({}) }, POPUP, ['ui/parts.js'], { Element: El, HTMLInputElement: Box, performance: { now: () => clock.t } })
  clock.t = since
  const on = ctx.document.first
  const none = new El({})
  return {
    el: (/** @type {string} */ k, /** @type {string} */ press) => new El(press ? { k, press } : { k }),
    of: (/** @type {Record<string, string>} */ dataset) => new El(dataset),
    label: (/** @type {any} */ control) => new El({}, control),
    box: (/** @type {string} */ press, /** @type {boolean} */ checked) => Object.assign(new Box({ k: 'box', press }), { type: 'checkbox', checked }),
    wait: (/** @type {number} */ ms) => {
      clock.t += ms
    },
    front: () => ctx.window.on.focus(),
    // a pointer that moves is over something, and Firefox says over what before it says that it moved
    move: (/** @type {number} */ x, /** @type {number} */ y, /** @type {any} */ target = none) => {
      for (const type of ['mouseover', 'mousemove']) on[type]?.({ type, screenX: x, screenY: y, target })
    },
    // within one control, which it does not say again
    drift: (/** @type {number} */ x, /** @type {number} */ y, /** @type {any} */ target) => on.mousemove?.({ type: 'mousemove', screenX: x, screenY: y, target }),
    // what came under a pointer that did not move
    over: (/** @type {number} */ x, /** @type {number} */ y, /** @type {any} */ target) => on.mouseover?.({ type: 'mouseover', screenX: x, screenY: y, target }),
    wheel: (/** @type {number} */ x, /** @type {number} */ y) => on.wheel?.({ type: 'wheel', screenX: x, screenY: y }),
    scroll: () => on.scroll?.({ type: 'scroll' }),
    key: (/** @type {string} */ key) => {
      on.keydown({ type: 'keydown', key, repeat: false })
      on.keyup({ type: 'keyup', key })
    },
    /** @param {any} target @param {number} x @param {number} y @param {{ detail?: number, by?: string, trusted?: boolean }} [o] */
    click: (target, x, y, { detail = 1, by = 'mouse', trusted = true } = {}) => {
      let taken = true
      on.click({ type: 'click', isTrusted: trusted, pointerType: by, target, detail, screenX: x, screenY: y, preventDefault () {}, stopImmediatePropagation: () => {
        taken = false
      } })
      return taken
    }
  }
}

test('a second click where a list or a button was does not remove the exit or answer the question that came there', () => {
  for (const [first, then] of [[['row:custom:a', 'acts'], ['stop', 'takes']], [['ch-zrh-wg-006', 'acts'], ['leave-go', 'takes']], [['change', ''], ['row:custom:a', 'acts']], [['row:custom:a', 'acts'], ['row:custom:b', 'acts']]]) {
    const p = pointer()
    assert.equal(p.click(p.el(first[0], first[1]), 50, 80), true)
    const now = p.el(then[0], then[1])
    p.over(50, 80, now)
    for (let i = 0; i < 3; i++) {
      assert.equal(p.click(now, 50, 80), false, `${then[0]} ${i}`)
      p.wait(20_000)
    }
    p.move(53, 80, now)
    assert.equal(p.click(now, 53, 80), true, then[0])
  }
})

test('a pointer that moved, a tap elsewhere, a scroll, a key and the same control again are all taken', () => {
  const start = () => {
    const p = pointer()
    assert.equal(p.click(p.el('row:custom:a', 'acts'), 50, 80), true)
    return { ...p, stop: p.el('stop', 'takes') }
  }
  let p = start()
  p.move(51, 80, p.stop)
  p.move(50, 80, p.stop)
  assert.equal(p.click(p.stop, 50, 80), true, 'moved away and back')
  p = start()
  assert.equal(p.click(p.stop, 50, 81), true, 'a tap, which sends no move')
  p = start()
  assert.equal(p.click(p.stop, 50, 80), false, 'a tap on the same point')
  assert.equal(p.click(p.el('note', ''), 200, 300), true)
  assert.equal(p.click(p.stop, 50, 80), true, 'a tap elsewhere and back')
  p = start()
  p.wheel(50, 80)
  assert.equal(p.click(p.stop, 50, 80), true, 'scrolled')
  p = start()
  assert.equal(p.click(p.stop, 0, 0, { detail: 0, by: '' }), true, 'a key')
  assert.equal(p.click(p.stop, 50, 80), false, 'a key press does not move the pointer')
  p = start()
  assert.equal(p.click(p.el('row:custom:a', 'acts'), 50, 80), true, 'drawn again as the same control')
})

test('only a pointer can rest: a press by assistive technology, a key and a script work what came to any place', () => {
  for (const [by, detail, trusted, taken] of /** @type {[string, number, boolean, boolean][]} */ ([
    ['mouse', 1, true, false], ['touch', 1, true, false], ['pen', 1, true, false],
    ['', 1, true, true], ['', 0, true, true], ['', 0, false, true]
  ])) {
    const p = pointer()
    for (const k of ['del:a', 'del:b', 'del:c']) assert.equal(p.click(p.el(k, 'takes'), 50, 80, { by, detail, trusted }), taken || k === 'del:a', `${by} ${detail} ${k}`)
  }
  // such a press does not show where the pointer is
  const p = pointer()
  p.click(p.el('row:custom:a', 'acts'), 50, 80)
  p.click(p.el('note', ''), 300, 300, { by: '' })
  assert.equal(p.click(p.el('stop', 'takes'), 50, 80), false)
})

test('a guarded control that slid under a pointer that never clicked takes no press until the pointer moves', () => {
  const p = pointer()
  const [a, b] = [p.el('st:a', 'takes'), p.el('st:b', 'takes')]
  for (const under of [b, p.el('cell', ''), undefined]) {
    p.move(50, 80, under)
    // also where Firefox does not say that something came there
    for (const says of [true, false]) {
      if (says) p.over(50, 80, a)
      assert.equal(p.click(a, 50, 80), false)
    }
    p.move(50, 84, a)
    assert.equal(p.click(a, 50, 84), true)
  }
  // over a button all the way, and another came there at the end
  p.move(50, 80, a)
  p.drift(58, 80, a)
  p.over(58, 80, b)
  assert.equal(p.click(b, 58, 80), false)
  // the row was only drawn again
  p.move(50, 80, a)
  p.over(50, 80, p.el('st:a', 'takes'))
  assert.equal(p.click(p.el('st:a', 'takes'), 50, 80), true)
  // however long the pointer has rested there
  p.move(70, 80, b)
  p.wait(60_000)
  assert.equal(p.click(a, 70, 80), false)
  assert.equal(p.click(b, 70, 80), true)
})

test('what a scroll brought under the pointer is taken, and what slid there after it is not', () => {
  const start = (clicked = false) => {
    const p = pointer()
    const [a, b] = [p.el('st:a', 'takes'), p.el('st:b', 'takes')]
    p.move(50, 80, b)
    if (clicked) p.click(b, 50, 80)
    return { ...p, a, b }
  }
  for (const over of ['before', 'after', 'never']) {
    for (const how of ['wheel', 'scrollbar', 'key after a click']) {
      const p = start(how === 'key after a click')
      if (how === 'wheel') p.wheel(50, 80)
      if (how === 'key after a click') p.key('PageDown')
      // a smooth one passes over others on its way
      p.scroll()
      p.over(50, 80, p.el('st:c', 'takes'))
      if (over === 'before') p.over(50, 80, p.a)
      p.scroll()
      if (over === 'after') p.over(50, 80, p.a)
      assert.equal(p.click(p.a, 50, 80), true, `${how}, ${over}`)
    }
  }
  const late = start()
  late.scroll()
  late.over(50, 80, late.b)
  assert.equal(late.click(late.a, 50, 80), false)
  // the page brings its own question into view after a press
  const own = start(true)
  own.scroll()
  assert.equal(own.click(own.a, 50, 80), false)
  own.key('Tab')
  assert.equal(own.click(own.a, 50, 80), false, 'a key that scrolled nothing')
})

test('what a page draws under the pointer as it opens is taken once the page has been in front for a moment', () => {
  let p = pointer(50)
  let stop = p.el('stop', 'takes')
  p.move(50, 80)
  p.over(50, 80, stop)
  assert.equal(p.click(stop, 50, 80), false, 'the older pause')
  p.wait(1000)
  assert.equal(p.click(stop, 50, 80), true)
  // a list that closes makes the page new as well, and a pointer that has left since is not at rest
  p = pointer()
  stop = p.el('stop', 'takes')
  p.click(p.el('row:custom:a', 'acts'), 50, 80)
  p.front()
  p.over(50, 80, stop)
  p.wait(1000)
  assert.equal(p.click(stop, 50, 80), false)
  p.front()
  p.move(53, 80, stop)
  p.move(50, 80, stop)
  p.wait(1000)
  assert.equal(p.click(stop, 50, 80), true)
})

test('a control without a key is known by its server or by itself, and a label stands for its switch', () => {
  const p = pointer()
  const host = (/** @type {string} */ name) => p.of({ host: name, press: 'acts' })
  assert.equal(p.click(host('se-got-wg-001'), 50, 80), true)
  assert.equal(p.click(host('se-got-wg-001'), 50, 80), true, 'the same server drawn again')
  assert.equal(p.click(host('se-got-wg-002'), 50, 80), false)
  const [one, two] = [p.of({ press: 'takes' }), p.of({ press: 'takes' })]
  p.move(60, 80, one)
  assert.deepEqual([p.click(one, 60, 80), p.click(one, 60, 80), p.click(two, 60, 80)], [true, true, false])

  const box = p.el('strict', 'takes')
  p.move(70, 80, p.label(box))
  assert.deepEqual([p.click(p.label(box), 70, 80), p.click(box, 70, 80)], [true, true], 'a click on the words is passed on to the switch')
  assert.equal(p.click(p.label(p.el('plain', '')), 90, 80), true)
  assert.equal(p.click(box, 90, 80), false, 'the words of a box nobody guards were clicked there')
})

test('a click on the words of a guarded switch is judged by where the switch will stand, as one on the switch itself is', () => {
  for (const [press, on, taken] of /** @type {[string, boolean, boolean][]} */ ([['off', true, true], ['off', false, false], ['on', false, true], ['on', true, false]])) {
    for (const words of [true, false]) {
      // on the switch the change comes first, on its words the click does
      const p = pointer(0)
      const box = p.box(press, words ? !on : on)
      assert.equal(p.click(words ? p.label(box) : box, 50, 80), taken, `${press}, going ${on ? 'on' : 'off'}, ${words ? 'words' : 'switch'}`)
    }
  }
})

test('"Turn off Force direct" and "Allow without an exit" stand behind the guard wherever they are drawn', LIMIT, async () => {
  const w = world({ prefsAck: true, prefsAckCount: 3 })
  await w.advance(50)
  const card = { init () {}, render () {}, refresh () {}, unsaved () {} }
  const settings = async (/** @type {any} */ over) => pageOn(w, SETTINGS, st => ({ ...st, ...over }), { resetCard: card, providerCards: card })
  const marks = [['dx', (await settings({ containers: { [ID]: DIRECT } })).find(`dx:${ID}`)]]
  const held = await settings({ closed: [ID], cookieNoteOff: false })
  marks.push(['al', held.find(`al:${ID}`)])
  await held.press(`al:${ID}`)
  marks.push(['allow-go', held.find('allow-go')])
  const popup = await pageOn(w, POPUP, st => ({ ...st, containers: { 'firefox-default': DIRECT } }))
  marks.push(['popup', popup.find('direct-off')])
  const on = world({})
  await on.advance(50)
  assert.equal((await on.message({ cmd: 'forceDirect', cookieStoreId: ID, name: ID, host: 'none' }, SETTINGS)).ok, true)
  marks.push(['picker', (await pickerOn(on, 'direct')).find('direct-off')])
  for (const [where, el] of marks) assert.equal(el && el.dataset.press, 'takes', where)
})

test('what comes with a server that was set is handed on with it', LIMIT, async () => {
  const w = world({ containers: { [ID]: { provider: 'custom', ip: '203.0.113.5', port: 1080, host: 'custom:ab12cd34ef56', socksHost: '', city: '', country: '', cc: '', custom: true, label: 'ssh box', check: 'off' } }, customExits: [{ id: 'ab12cd34ef56', label: 'ssh box', host: '203.0.113.5', port: 1080, username: '', password: '', check: 'off' }] })
  await w.advance(50)
  const state = JSON.parse(JSON.stringify(await w.message({ cmd: 'getState' })))
  const clock = { t: 10_000 }
  const { ctx } = open(w, SETTINGS, ['ui/parts.js', 'ui/picker.js', 'ui/provider-picker.js'], { performance: { now: () => clock.t } })
  for (const note of ['It opens later.', undefined]) {
    /** @type {any[]} */
    const done = []
    const picker = ctx.createProviderPicker({ where: 'dialog', store: ID, name: 'Work', tab: 'mullvad', snapshot: () => state, loadRelays: async () => ({}), send: async () => ({ ok: true, note }), refresh: async () => {}, webrtcOn: () => true, head () {}, say () {}, close () {}, toSettings () {}, done: (/** @type {any[]} */ ...a) => done.push(a) })
    picker.open()
    await settle()
    for (const key of ['mullvad-direct', 'leave-go']) {
      clock.t += 1000
      clickOn(picker.el.querySelectorAll().find((/** @type {any} */ el) => el.dataset.k === key || el.dataset.host === key))
      await settle()
    }
    assert.deepEqual(done, [[note]])
  }
})

test('both pages say once what came with a server that was set, and it goes with the next change of that row', LIMIT, async () => {
  const NOTE = 'It opens later.'
  const id = 'firefox-default'
  const REFUSED = () => ({ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' })
  const PASSED = () => ({ status: 200, body: JSON.stringify({ mullvad_exit_ip: true, mullvad_exit_ip_hostname: 'se-got-wg-socks5-001' }) })
  for (const [sender, key, line] of /** @type {[any, string, string][]} */ ([[SETTINGS, `ch:${id}`, 'table-said'], [POPUP, 'change', 'said']])) {
    const w = world({ containers: { [id]: { ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001', city: '', country: '', cc: '' } } })
    w.answer = REFUSED
    await w.advance(20_000)
    const card = { init () {}, render () {}, refresh () {}, unsaved () {} }
    /** @type {any} */
    let given
    const page = await pageOn(w, sender, st => ({ ...st, blockLog: [] }), { resetCard: card, providerCards: card, createProviderPicker: (/** @type {any} */ o) => {
      given = o
      return { el: new Node('div'), open () {}, update () {}, close () {} }
    } })
    Object.assign(page.$('picker-dialog'), { showModal () {}, close () {} })
    const notes = () => page.root.querySelectorAll().filter((/** @type {any} */ el) => /^banner/.test(el.className) && el.textContent === NOTE).length
    const pick = async (/** @type {string | undefined} */ note, before = async () => {}) => {
      await page.press(key)
      await before()
      given.done(note)
      await settle()
    }
    const checked = async (/** @type {() => any} */ answer) => {
      w.answer = answer
      await w.message({ cmd: 'probe', cookieStoreId: id })
      await w.advance(20_000)
      await page.tick()
    }
    await pick(NOTE)
    await page.tick()
    assert.equal(notes(), 1, `${key}, nothing has changed`)
    await checked(() => ({ status: 200, body: JSON.stringify({ mullvad_exit_ip: true, mullvad_exit_ip_hostname: 'se-sto-wg-socks5-001' }) }))
    assert.equal(notes(), 0, `${key}, blocked for another reason`)
    await pick(NOTE)
    assert.equal(notes(), 1, key)
    await checked(PASSED)
    assert.equal(notes(), 0, `${key}, open`)
    await pick(NOTE)
    assert.equal(notes(), 0, `${key}, open before the page draws it`)
    await checked(REFUSED)
    assert.equal(notes(), 0, `${key}, an exit that was open fails`)

    await pick(NOTE)
    await pick(undefined)
    assert.equal(notes(), 0, `${key}, another exit that comes with nothing`)
    await pick(NOTE)
    const tunnel = () => w.message({ cmd: 'assign', cookieStoreId: id, host: 'mullvad-direct' })
    await tunnel()
    await page.tick()
    assert.equal(notes(), 0, `${key}, another exit set elsewhere`)

    await w.message({ cmd: 'unassign', cookieStoreId: id })
    await page.tick()
    page.$(line).textContent = ''
    if (sender === POPUP) continue
    await pick(NOTE, tunnel)
    assert.deepEqual([notes(), page.$(line).textContent.split(NOTE).length], [1, 2], 'on screen, and read out once')
  }
})

test('what came with a second server set while the row is blocked is said too, in the place of the first', LIMIT, async () => {
  const id = 'firefox-default'
  const card = { init () {}, render () {}, refresh () {}, unsaved () {} }
  for (const [sender, key] of /** @type {[any, string][]} */ ([[SETTINGS, `ch:${id}`], [POPUP, 'change']])) {
    const w = world({ containers: { [id]: { ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001', city: '', country: '', cc: '' } } })
    w.answer = () => ({ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' })
    await w.advance(20_000)
    /** @type {any} */
    let given
    const page = await pageOn(w, sender, st => ({ ...st, blockLog: [] }), { resetCard: card, providerCards: card, createProviderPicker: (/** @type {any} */ o) => {
      given = o
      return { el: new Node('div'), open () {}, update () {}, close () {} }
    } })
    Object.assign(page.$('picker-dialog'), { showModal () {}, close () {} })
    const said = () => page.root.querySelectorAll().filter((/** @type {any} */ el) => el.className === 'banner warn' && /^(First|Second)/.test(el.textContent)).map((/** @type {any} */ el) => el.textContent)
    await page.press(key)
    given.done('First server.')
    await settle()
    assert.deepEqual(said(), ['First server.'], key)
    await page.press(key)
    assert.equal((await w.message({ cmd: 'assign', cookieStoreId: id, host: 'mullvad-direct' })).ok, true)
    given.done('Second server.')
    await settle()
    assert.deepEqual(said(), ['Second server.'], key)
  }
})

test('what came with a server that was set is read out, after the word that the row is switching where it is', LIMIT, async () => {
  const NOTE = 'It opens later.'
  const id = 'firefox-default'
  const card = { init () {}, render () {}, refresh () {}, unsaved () {} }
  for (const [sender, key, line, first] of /** @type {[any, string, string, string][]} */ ([[SETTINGS, `ch:${id}`, 'table-said', 'No container: exit set, Mullvad tunnel exit. Blocked for a few seconds while old connections are closed.'], [POPUP, 'prow:mullvad', 'said', '']])) {
    for (const note of [NOTE, undefined]) {
      const w = world({}, [], undefined, true)
      await w.advance(50)
      /** @type {any} */
      let given
      const page = await pageOn(w, sender, st => st, { resetCard: card, providerCards: card, createProviderPicker: (/** @type {any} */ o) => {
        given = o
        return { el: new Node('div'), open () {}, update () {}, close () {} }
      } })
      Object.assign(page.$('picker-dialog'), { showModal () {}, close () {} })
      await page.press(key)
      assert.equal((await w.message({ cmd: 'assign', cookieStoreId: id, host: 'mullvad-direct' })).ok, true)
      given.done(note)
      await settle()
      assert.equal(page.$(line).textContent, [first, note].filter(Boolean).join(' '), `${key}, ${note}`)
    }
  }
})

const WAITS = 'Bulkhead 1.1.3 installs when you restart Firefox. Updating while Firefox runs would let containers connect without their exit for a moment.'
/** @param {any} w */
const updatePopup = async (w) => {
  const page = open(w, POPUP, ['ui/parts.js'], { createProviderPicker: () => null })
  const [control, note] = ['update', 'update-note'].map(id => Object.assign(page.$(id), { hidden: true }))
  /** @type {Function} */
  let tick = () => null
  page.ctx.window.setInterval = (/** @type {Function} */ fn) => {
    tick = fn
    return 1
  }
  run(page.ctx, 'popup/popup.js')
  await settle()
  return {
    control, note,
    shows: () => [!control.hidden, !note.hidden],
    on: (/** @type {string} */ type) => control.on[type]({ type, target: control }),
    pressOn: (/** @type {any} */ target) => page.ctx.document.on.pointerdown({ target }),
    view: page.$('view'),
    tick: async () => {
      tick()
      await settle()
    }
  }
}

test('the popup shows its update control while an update waits for the next restart, and not without one', LIMIT, async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'popup', 'popup.html'), 'utf8')
  const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'))
  assert.match(footer, /<button id="update" type="button" [^>]*hidden>/)
  assert.match(footer, /<div id="update-note" [^>]*aria-hidden="true" hidden><\/div>/)
  for (const storage of [{}, onTor('https://check.example/'), { containers: 'damaged' }]) {
    const w = world(storage)
    await w.advance(50)
    const before = JSON.stringify(w.store)
    assert.deepEqual((await updatePopup(w)).shows(), [false, false])
    w.fire('updateAvailable', { version: '1.1.3' })
    await settle()
    const page = await updatePopup(w)
    assert.deepEqual(page.shows(), [true, false])
    assert.equal(page.control.ariaLabel, WAITS)
    // its own text, so nothing in it was read as markup
    assert.deepEqual([page.note.own, page.note.innerHTML], [WAITS, undefined])
    for (const version of ['<b>1.1.3</b>', '1.1.3b1', '1.2.3.4.5', '1'.repeat(10), '']) {
      w.fire('updateAvailable', { version })
      await settle()
      assert.deepEqual((await updatePopup(w)).shows(), [false, false], version)
    }
    assert.equal(JSON.stringify(w.store), before, 'nothing of it is stored with the settings')
  }
})

test('the note of a waiting update opens under the pointer, with the focus and on a press, and closes after each', LIMIT, async () => {
  const w = world()
  await w.advance(50)
  w.fire('updateAvailable', { version: '1.1.3' })
  await settle()
  const page = await updatePopup(w)
  const open = () => page.shows()[1]
  for (const [by, until] of [['pointerenter', 'pointerleave'], ['focus', 'blur']]) {
    page.on(by)
    assert.equal(open(), true, by)
    await page.tick()
    assert.equal(open(), true, `${by}, after a refresh`)
    page.on(until)
    assert.equal(open(), false, until)
  }
  // a press holds it after the pointer has left
  page.on('pointerenter')
  page.pressOn(page.control)
  page.on('click')
  page.on('pointerleave')
  assert.equal(open(), true, 'click')
  page.on('click')
  page.pressOn(page.control)
  assert.equal(open(), true, 'a second press')
  page.pressOn(page.view)
  assert.equal(open(), false, 'a press elsewhere')
})

test('an open popup follows the waiting update, and loses the control and its note when none waits', LIMIT, async () => {
  const w = world()
  await w.advance(50)
  const page = await updatePopup(w)
  assert.deepEqual(page.shows(), [false, false])
  for (const by of ['pointerenter', 'focus', 'click']) {
    w.fire('updateAvailable', { version: '1.1.3' })
    await page.tick()
    assert.deepEqual(page.shows(), [true, false], by)
    page.on(by)
    w.fire('updateAvailable', { version: '1.1.4' })
    await page.tick()
    assert.deepEqual(page.shows(), [true, true], by)
    assert.deepEqual([page.control.ariaLabel, page.note.textContent], Array(2).fill(WAITS.replace('1.1.3', '1.1.4')))
    w.session = {}
    await page.tick()
    assert.deepEqual([...page.shows(), page.note.textContent], [false, false, ''], by)
  }
})

// a browser in which every window is private, always
/** @param {Record<string, unknown>} store @param {boolean} [always] */
const lasting = (store, always = true) => world(store, [], (b) => {
  b.extension.inIncognitoContext = always
  b.extension.isAllowedIncognitoAccess = async () => true
  if (always) b.windows.getAll = async () => [{ id: 1, type: 'normal', incognito: true }]
})

test('where every window is always private the picker sends a first exit at the first press, as it does for another exit', LIMIT, async () => {
  for (const sender of [SETTINGS, POPUP]) {
    for (const id of ['firefox-private', 'firefox-default']) {
      const w = lasting({ customExits: [CUSTOM] })
      await w.advance(50)
      const page = await pickerOn(w, 'custom', { sender, id })
      await page.press(`row:${ON_EXIT.host}`)
      assert.deepEqual([page.find('close-note'), page.sent, page.done.n], [undefined, [{ cmd: 'assign', cookieStoreId: id, host: ON_EXIT.host, name: id }], 1])
      assert.equal((await w.message(rowIn, SETTINGS)).containers[id].gate.open, true)

      const other = lasting({ customExits: [CUSTOM] }, false)
      await other.advance(50)
      const asks = await pickerOn(other, 'custom', { sender, id })
      await asks.press(`row:${ON_EXIT.host}`)
      assert.deepEqual([Boolean(asks.find('close-note')), asks.sent, asks.done.n], [true, [], 0])
    }
  }
  const s = senders()
  assert.deepEqual([{ ...await s.give({ entry: undefined, always: true }) }, s.sent], [{ ok: true }, [GOES]])
})

test('where every window is always private the tunnel button of the popup gives the exit at once', LIMIT, async () => {
  const w = lasting({ prefsAck: true, prefsAckCount: 3 })
  await w.advance(50)
  const page = await pageOn(w, POPUP, st => st)
  await page.press('tunnel')
  await w.advance(20)
  await settle()
  assert.deepEqual([page.asking(), page.find('close-note'), Boolean(page.find('change'))], [false, undefined, true])
  assert.deepEqual(page.sent, [{ cmd: 'assign', cookieStoreId: 'firefox-default', host: 'mullvad-direct' }])
})

const NO_LIST = 'Could not load the Mullvad server list. Check the Mullvad app is connected.'
const settingsPage = (/** @type {any} */ w) => open(w, SETTINGS, ['ui/parts.js', 'ui/picker.js', 'ui/provider-picker.js']).ctx
/** @param {any} w @param {() => Promise<any>} loadRelays @param {any} [ctx] */
const mullvadTab = async (w, loadRelays, ctx = settingsPage(w)) => {
  const state = JSON.parse(JSON.stringify(await w.message({ cmd: 'getState' })))
  ctx.window.innerHeight = 800
  const picker = ctx.createProviderPicker({ where: 'dialog', store: ID, name: 'Work', tab: 'mullvad', snapshot: () => state, loadRelays, send: async () => ({}), refresh: async () => {}, webrtcOn: () => true, head () {}, say () {}, close () {}, toSettings () {}, done () {} })
  picker.open()
  await settle()
  return picker.el.querySelectorAll().filter((/** @type {any} */ el) => el.className === 'banner danger')
}

test('the Mullvad tab shows the sentence the background gives for a list that did not come', LIMIT, async () => {
  const proxied = 'Could not load the Mullvad server list. Firefox\'s own proxy settings send it through a proxy'
  /** @param {string} proxyType @param {string} socks @param {string} levelOfControl */
  const set = (proxyType, socks, levelOfControl = 'controllable_by_this_extension') => ({ levelOfControl, value: { proxyType, proxyDNS: true, socksVersion: 5, http: '', ssl: '', socks } })
  for (const [setting, text] of /** @type {[any, string][]} */ ([
    [set('manual', '127.0.0.1:1080'), `${proxied}. If that proxy is meant to lead nowhere, make it SOCKS v5 at 127.0.0.1 port 9, with Proxy DNS ticked.`],
    [set('manual', '127.0.0.1:9', 'not_controllable'), NO_LIST],
    [set('manual', '127.0.0.1:9', 'controlled_by_other_extensions'), NO_LIST],
    [set('none', ''), NO_LIST],
    [set('autoConfig', ''), NO_LIST],
    [set('system', ''), NO_LIST],
    [null, NO_LIST]
  ])) {
    const w = world()
    w.proxySetting = setting
    w.answer = () => ({ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' })
    await w.advance(50)
    assert.deepEqual((await mullvadTab(w, () => w.message({ cmd: 'getRelays' }))).map((/** @type {any} */ el) => el.textContent), [text])
  }
})

test('that sentence is written as text, and anything that is no sentence leaves the old one', LIMIT, async () => {
  const w = world()
  await w.advance(50)
  const [shown] = await mullvadTab(w, async () => ({ noList: '<b>a</b> &amp; b' }))
  assert.deepEqual([shown.textContent, shown.children.length], ['<b>a</b> &amp; b', 0])
  for (const answer of [{}, null, undefined, { noList: '' }, { noList: 9 }, { noList: { a: 1 } }, { ok: false, error: 'refused' }]) {
    assert.deepEqual((await mullvadTab(w, async () => answer)).map((/** @type {any} */ el) => el.textContent), [NO_LIST], JSON.stringify(answer))
  }
  assert.deepEqual((await mullvadTab(w, () => Promise.reject(new Error('no')))).map((/** @type {any} */ el) => el.textContent), [NO_LIST])
  assert.deepEqual(await mullvadTab(w, async () => ({ relays: [], noList: 'x' })), [])
})

test('the page reads no proxy setting of its own, and keeps no sentence for the next time the picker is opened', LIMIT, async () => {
  const w = world()
  await w.advance(50)
  const ctx = settingsPage(w)
  let read = 0
  ctx.browser.proxy = { settings: { get: async () => {
    read++
    return { levelOfControl: 'controllable_by_this_extension', value: { proxyType: 'manual', proxyDNS: true, socksVersion: 5, http: '', ssl: '', socks: '127.0.0.1:1080' } }
  } } }
  const shown = async (/** @type {any} */ answer) => (await mullvadTab(w, async () => answer, ctx)).map((/** @type {any} */ el) => el.textContent)
  assert.deepEqual([await shown({}), await shown({ noList: 'a' }), await shown({})], [[NO_LIST], ['a'], [NO_LIST]])
  assert.equal(read, 0)
})

test('both pages hand that sentence on to the picker', LIMIT, async () => {
  const id = 'firefox-default'
  const card = { init () {}, render () {}, refresh () {}, unsaved () {} }
  for (const [sender, key] of /** @type {[any, string][]} */ ([[SETTINGS, `ch:${id}`], [POPUP, 'prow:mullvad']])) {
    const w = world()
    w.proxySetting = { levelOfControl: 'not_controllable', value: { proxyType: 'manual', proxyDNS: true, socksVersion: 5, http: '', ssl: '', socks: '127.0.0.1:1080' } }
    await w.advance(50)
    /** @type {any} */
    let given
    const page = await pageOn(w, sender, st => st, { resetCard: card, providerCards: card, createProviderPicker: (/** @type {any} */ o) => {
      given = o
      return { el: new Node('div'), open () {}, update () {}, close () {} }
    } })
    Object.assign(page.$('picker-dialog'), { showModal () {}, close () {} })
    await page.press(key)
    assert.match((await given.loadRelays()).noList, /make it SOCKS v5 at 127\.0\.0\.1 port 9, with Proxy DNS ticked\.$/, key)
  }
})
