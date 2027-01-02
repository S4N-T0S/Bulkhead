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

test('a page in the tab of another container never loads by itself, and is not told that it was allowed without an exit', LIMIT, async () => {
  const from = { id: 'firefox-container-2', own: ID }
  let st = snap(exit(false, 'check-taken'))
  const page = await blockedPage('check-taken', () => st, from)
  assert.deepEqual([page.went, page.shows()], [[], ['Another proxy took the check', 'Re-check and retry']])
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

const ON_IT = { cmd: 'forceDirect', cookieStoreId: ID, name: 'Work', host: 'none' }
/** @param {object} [over] @param {object} [on] the control */
const click = (over = {}, on = { k: 'direct-go', press: 'takes' }) => ({ isTrusted: true, detail: 1, clientY: 100, ...over, currentTarget: { dataset: on } })

// the sender on a clock of the test
const senders = (answer = () => /** @type {any} */ ({ ok: true })) => {
  /** @type {any[]} */
  const sent = []
  const clock = { t: 10_000 }
  const { ctx } = open({ message: async () => ({}) }, POPUP, ['ui/parts.js'], { performance: { now: () => clock.t } })
  const send = async (/** @type {any} */ msg) => {
    sent.push({ ...msg })
    return answer()
  }
  return { sent, clock, force: (/** @type {any} */ x) => ctx.parts.forceDirect({ id: ID, name: 'Work', host: 'none', send, ...x }) }
}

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
      if (to !== 'direct') continue
      const off = await pickerOn(w, 'direct')
      await off.press('direct-off')
      assert.deepEqual([off.sent, await at(w)], [[{ cmd: 'unassign', cookieStoreId: ID, name: ID, gone: false, host: 'direct' }], 'none'], what)
    }
  }
})

test('a page another proxy took from Force direct speaks of no exit, also where the other proxy is gone at its first look', LIMIT, async () => {
  const taken = snap(DIRECT, { reroutedTabs: { 4: { id: ID, via: '192.0.2.1:8080', at: 1, main: true } } })
  for (const st of [taken, snap(DIRECT)]) {
    const page = await blockedPage('rerouted', () => st)
    assert.match(page.text('explain'), /Force direct allows none, so Bulkhead stopped it\. To use that proxy here, turn off Force direct\./)
    assert.doesNotMatch(page.text('explain'), /The exit is fine/)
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
