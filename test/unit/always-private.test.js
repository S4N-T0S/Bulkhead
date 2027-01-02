'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { world, BASE } = require('./world.js')

const LIMIT = { timeout: 30_000 }
const ROWS = ['firefox-private', 'firefox-default']
const EXIT = { id: 'ab12cd34ef56', label: 'ssh box', host: '203.0.113.5', port: 1080, username: '', password: '', check: 'off' }
const ON_EXIT = { provider: 'custom', ip: '203.0.113.5', port: 1080, host: 'custom:ab12cd34ef56', socksHost: '', city: '', country: '', cc: '', custom: true, label: 'ssh box', check: 'off' }
const SETTINGS = { id: 'bulkhead@test', url: `${BASE}options/options.html` }
const PRIVATE = { id: 7, type: 'normal', incognito: true }
const NORMAL = { id: 8, type: 'normal', incognito: false }

// a Firefox whose background page is private, on a clock turned by hand
/** @param {Record<string, unknown>} [storage] @param {{ says?: () => unknown, open?: () => Promise<any[]>, more?: (b: any) => void }} [o] */
const lasting = (storage = {}, { says = () => true, open = async () => [PRIVATE], more = () => {} } = {}) => world({ customExits: [EXIT], ...storage }, [], (b) => {
  Object.defineProperty(b.extension, 'inIncognitoContext', { get: says })
  b.windows.getAll = open
  more(b)
}, true)
// past the wrapper of the rig, which would add the mark
/** @param {any} w @param {string} id @param {object} [more] */
const press = async (w, id, more) => ({ ...await w.listeners.message[0]({ cmd: 'assign', cookieStoreId: id, host: ON_EXIT.host, ...more }, SETTINGS) })
/** @param {any} w @param {string} id */
const way = async (w, id) => w.via(await w.route(w.request({ cookieStoreId: id })))?.host
/** @param {any} w */
const snap = w => w.message({ cmd: 'getState' }, SETTINGS)
/** @param {any} w @param {string} id @param {string} [reason] */
const runsStep = async (w, id, reason = 'closing') => {
  assert.ok(!('alwaysPrivate' in await snap(w)))
  assert.deepEqual(await press(w, id), { ok: false, error: 'not told', code: 'tell' })
  assert.ok(!w.store.containers)
  assert.deepEqual(await press(w, id, { told: true }), { ok: true })
  assert.deepEqual([w.store.toClose, (await snap(w)).containers[id].gate], [[id], { open: false, reason }])
}

test('where every window is always private a first exit is in force once it is stored, with no tab, no wait and no mark to give', LIMIT, async () => {
  for (const id of ROWS) {
    for (const isolated of [false, true]) {
      /** @type {any[]} */
      const writes = []
      /** @type {any} */
      let w
      w = lasting({}, { more: (b) => {
        const { set } = b.storage.local
        b.storage.local.set = async (/** @type {any} */ items) => {
          writes.push([Object.keys(items), await way(w, id), w.eval('toClose.size')])
          return set(items)
        }
      } })
      w.isolated = isolated
      await w.advance(50)
      writes.length = 0
      assert.equal((await snap(w)).alwaysPrivate, true)
      assert.deepEqual(await press(w, id), { ok: true })
      assert.deepEqual(writes, [[['containers', 'recents'], undefined, 0]], 'nothing was open before the write, and nothing else is written')
      assert.equal(await way(w, id), EXIT.host)
      assert.equal((await snap(w)).containers[id].gate.open, true)
      await w.advance(10_000)
      assert.deepEqual([w.helpers, w.eval('helpers.size'), 'toClose' in w.store], [[], 0, false])
    }
    const tor = lasting()
    await tor.advance(50)
    assert.deepEqual(await press(tor, id, { host: 'tor:tor' }), { ok: true })
    assert.deepEqual([await way(tor, id), tor.eval('toClose.size'), tor.helpers, 'toClose' in tor.store], ['127.0.0.1', 0, [], false])
  }
})

test('where every window is always private a first exit that could not be stored is not in force', LIMIT, async () => {
  const w = lasting()
  await w.advance(50)
  w.ctx.browser.storage.local.set = async () => {
    throw new Error('no')
  }
  await assert.rejects(press(w, ROWS[0]))
  assert.deepEqual([await way(w, ROWS[0]), (await snap(w)).containers], [undefined, {}])
})

test('where every window is always private rows left to close by an earlier run are on their exits after the first read', LIMIT, async () => {
  for (const toClose of [ROWS, 'junk']) {
    const stored = { containers: Object.fromEntries(ROWS.map(id => [id, ON_EXIT])), toClose }
    const w = lasting(stored)
    await w.advance(50)
    assert.deepEqual([w.helpers, 'toClose' in w.store], [[], false])
    for (const id of ROWS) assert.deepEqual([await way(w, id), (await snap(w)).containers[id].gate.open], [EXIT.host, true])

    const other = lasting(stored, { says: () => false })
    await other.advance(50)
    assert.deepEqual([other.store.toClose, other.eval('toClose.size')], [ROWS, 2])
  }
})

test('a press ahead of the first good read knows already that every window is always private', LIMIT, async () => {
  const w = lasting()
  w.failReads = 1
  await w.advance(0)
  assert.equal(w.eval('listTaken'), false)
  assert.deepEqual(await press(w, ROWS[0]), { ok: true })
  assert.deepEqual([await way(w, ROWS[0]), w.eval('toClose.size'), w.helpers], [EXIT.host, 0, []])
})

test('whether every window is always private is asked once, and another answer later changes nothing', LIMIT, async () => {
  for (const first of [true, false]) {
    let now = first
    let asked = 0
    const w = lasting({}, { says: () => {
      asked++
      return now
    } })
    await w.advance(50)
    now = !first
    await w.set({ strict: false })
    await w.advance(50)
    if (first) assert.deepEqual(await press(w, ROWS[0]), { ok: true })
    else await runsStep(w, ROWS[0])
    assert.equal(asked, 1)
  }
})

test('without a plain yes from Firefox the step before a first exit stays', LIMIT, async () => {
  const fails = () => {
    throw new Error('no answer')
  }
  for (const [what, o] of /** @type {[string, any][]} */ ([
    ['an ordinary profile', { says: () => false }],
    ['an ordinary profile with a private window only', { says: () => false, open: async () => [PRIVATE] }],
    ['no answer', { says: () => undefined }],
    ['another kind of answer', { says: () => 'true' }],
    ['the question fails', { says: fails }],
    ['the windows cannot be read', { open: async () => fails() }],
    ['a normal window is open', { open: async () => [PRIVATE, NORMAL] }],
    ['the memory cannot be read', { more: (/** @type {any} */ b) => {
      b.storage.session.get = async () => fails()
    } }]
  ])) {
    for (const id of ROWS) {
      const w = lasting({}, o)
      await w.advance(50)
      await runsStep(w, id, what === 'the windows cannot be read' ? 'close-failed' : 'closing').catch((e) => {
        e.message = `${what}: ${e.message}`
        throw e
      })
    }
  }
})

test('a normal window brings the step back for as long as Firefox runs', LIMIT, async () => {
  const w = lasting()
  await w.advance(50)
  w.fire('windowCreated', PRIVATE)
  assert.equal((await snap(w)).alwaysPrivate, true)
  w.fire('windowCreated', NORMAL)
  await runsStep(w, ROWS[0])

  // that window is closed again and Bulkhead alone started again
  const again = lasting()
  again.session = w.session
  await again.advance(50)
  await runsStep(again, ROWS[0])

  /** @type {Function} */
  let answer = () => null
  const late = lasting({}, { open: () => new Promise(resolve => (answer = resolve)) })
  await late.advance(50)
  late.fire('windowCreated', NORMAL)
  answer([PRIVATE])
  await late.advance(50)
  await runsStep(late, ROWS[0])
})

// Firefox is told never to remember history with no restart, its last normal
// window is closed, and Bulkhead's process is stopped and back
/** @param {any} w */
const switchedOn = async (w) => {
  const again = lasting()
  again.session = w.session
  await again.advance(50)
  return again
}

test('a normal profile is remembered as one when only Bulkhead starts again', LIMIT, async () => {
  const w = lasting({}, { says: () => false, open: async () => [NORMAL] })
  await w.advance(50)
  await runsStep(await switchedOn(w), ROWS[0])
})

test('a normal window open at the first read is remembered when only Bulkhead starts again', LIMIT, async () => {
  const w = lasting({}, { open: async () => [PRIVATE, NORMAL] })
  await w.advance(50)
  await runsStep(await switchedOn(w), ROWS[0])
})

test('the first read waits to hear whether every window is always private', LIMIT, async () => {
  /** @type {Function} */
  let answer = () => null
  const w = lasting({ containers: Object.fromEntries(ROWS.map(id => [id, ON_EXIT])), toClose: ROWS }, { open: () => new Promise(resolve => (answer = resolve)) })
  const waiting = ROWS.map(id => way(w, id))
  await w.advance(50)
  answer([PRIVATE])
  await w.advance(50)
  assert.deepEqual(await Promise.all(waiting), [EXIT.host, EXIT.host])
  assert.deepEqual([w.eval('toClose.size'), w.helpers, 'toClose' in w.store], [0, [], false])
})

test('where every window is always private it is the exit of Private windows that the server list goes by', LIMIT, async () => {
  const manual = { levelOfControl: 'controllable_by_this_extension', value: { proxyType: 'manual', proxyDNS: true, socksVersion: 5, http: '', ssl: '', socks: '127.0.0.1:1080' } }
  for (const [on, always, named] of /** @type {[string, boolean, boolean][]} */ ([[ROWS[0], true, false], [ROWS[1], true, true], [ROWS[0], false, true], [ROWS[1], false, false]])) {
    const w = lasting({ containers: { [on]: ON_EXIT } }, { says: () => always })
    w.ownStore = always ? ROWS[0] : ROWS[1]
    w.proxySetting = manual
    w.ownProxy = { type: 'socks', host: '127.0.0.1', port: 1080, proxyDNS: true }
    w.answer = () => ({ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' })
    await w.advance(50)
    const said = await w.message({ cmd: 'getRelays' }).then((/** @type {any} */ x) => /Firefox's own proxy settings send it/.test(x.noList), () => false)
    const went = w.fetches.filter((/** @type {any} */ f) => f.url.startsWith('https://api.mullvad.net/')).map((/** @type {any} */ f) => f.via)
    assert.deepEqual([said, went], [named, [named ? '127.0.0.1:1080' : `${EXIT.host}:1080`]], `${on}, ${always}`)
  }
})
