'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { createHash } = require('node:crypto')
const { world, BASE } = require('./world.js')
const fmt = require('../../src/ui/fmt.js')

const ID = 'firefox-container-1'
const OTHER = 'firefox-container-2'
const RELAY = { ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001', city: '', country: '', cc: '' }
const RELAY2 = { ...RELAY, ip: '10.124.0.21', host: 'se-sto-wg-001', socksHost: 'se-sto-wg-socks5-001' }
const TUNNEL = { ip: '10.64.0.1', port: 1080, host: 'mullvad-direct', socksHost: '', city: '', country: '', cc: '' }
const TOR = { provider: 'tor', host: 'tor:tor', ip: '127.0.0.1', port: 9050, socksHost: '', city: '', country: '', cc: '', check: 'local' }
const EXIT = { id: 'ab12cd34ef56', label: 'ssh box', host: '203.0.113.5', port: 1080, username: '', password: '', check: 'off' }
const ON_EXIT = { provider: 'custom', ip: '203.0.113.5', port: 1080, host: 'custom:ab12cd34ef56', socksHost: '', city: '', country: '', cc: '', custom: true, label: 'ssh box', check: 'off' }

// a promise of the background's that never settles has to fail its test, not hold the run
const LIMIT = { timeout: 30_000 }
const MARK = { provider: '', gone: true }
const SALT = '5a'.repeat(16)
/** @param {string} name @param {string} [salt] @returns {string} */
const hashed = (name, salt = SALT) => createHash('sha256').update(Buffer.from(salt, 'hex')).update(name, 'utf8').digest('hex')
// hashes the names in a record, as storage has them
/** @param {any} record @param {string} [salt] @returns {any} */
const by = (record, salt = SALT) => ({
  ...record,
  ask: record.ask.map((/** @type {string} */ name) => hashed(name, salt)),
  ...(typeof record.now === 'string' ? { now: hashed(record.now, salt) } : {})
})

/** @param {unknown} a @returns {boolean} */
const nowhere = a => Array.isArray(a) && a.length === 2 && a[0].host === 'bulkhead.invalid' && a[1] === null

/** @param {Record<string, unknown>} [storage] */
async function started (storage) {
  const w = world(storage)
  await w.advance(50)
  return w
}

test('a throw in the router sends the request nowhere, never direct', LIMIT, async () => {
  const w = await started({ containers: { [ID]: TOR } })
  w.ctx.crypto = {
    getRandomValues () {
      throw new Error('no entropy')
    }
  }
  for (const type of ['main_frame', 'xmlhttprequest', 'websocket']) {
    const d = w.request({ type })
    const a = await w.route(d)
    assert.ok(nowhere(a), JSON.stringify(a))
    assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(a) }), { cancel: true }, type)
  }
  assert.ok(w.logs.some(l => l.includes('route threw')))
})

test('a throw in the gate blocks the request', LIMIT, async () => {
  const w = await started({ containers: { [ID]: RELAY } })
  w.ctx.decide = () => {
    throw new Error('a fault in the decision')
  }
  for (const cookieStoreId of [ID, OTHER, 'firefox-default', undefined]) {
    assert.deepEqual(w.gate({ ...w.request({ cookieStoreId, type: 'image' }), proxyInfo: null }), { cancel: true }, String(cookieStoreId))
  }
  assert.ok(w.logs.some(l => l.includes('decide threw')))
})

test('a request the router sent bare is stopped once its container has an exit', LIMIT, async () => {
  for (const [name, config, storage] of [['Tor on Local only', TOR, {}], ['a custom exit on No checks', ON_EXIT, { customExits: [EXIT] }]]) {
    const w = await started(storage)
    for (const type of ['main_frame', 'xmlhttprequest']) {
      await w.set({ containers: {} })
      await w.advance(5)
      const d = w.request({ type })
      assert.deepEqual(await w.route(d), { type: 'direct' }, name)
      await w.set({ containers: { [ID]: config } })
      await w.advance(5)
      assert.equal(w.eval(`exitState(state.containers['${ID}']).open`), true, name)
      assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true }, `${name} ${type}`)
      assert.deepEqual(w.gate({ ...w.request({ type: 'image' }), proxyInfo: null }), {}, name)
      const again = w.request({ type })
      assert.deepEqual(w.gate({ ...again, proxyInfo: w.via(await w.route(again)) }), {}, `${name} ${type}`)
      const taken = w.request({ type })
      await w.route(taken)
      assert.deepEqual(w.gate({ ...taken, proxyInfo: null, timeStamp: w.now + 5 }), { cancel: true }, `${name} ${type}`)
      assert.equal(w.eval('blockLog[0].reason'), 'rerouted', `${name} ${type}`)
    }
  }
  const w = await started({ containers: { [ID]: { ...TOR, port: 0 } } })
  const d = w.request({ type: 'xmlhttprequest' })
  assert.ok(nowhere(await w.route(d)))
  await w.set({ containers: { [ID]: TOR } })
  await w.advance(5)
  assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true })
})

/** @param {{ via: string }} req */
const named = ({ via }) => ({ status: 200, body: JSON.stringify({ mullvad_exit_ip: true, mullvad_exit_ip_hostname: via.startsWith(RELAY.ip) ? RELAY.socksHost : RELAY2.socksHost }) })

test('a request held between the router and the gate is stopped when its route is taken, however long it was held', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY } })
  w.answer = named
  await w.advance(50)
  const held = w.request({ type: 'xmlhttprequest' })
  await w.route(held)
  await w.advance(6 * 60 * 1000)
  for (let i = 0; i < 40001; i++) {
    const d = w.request({ type: 'image' })
    w.gate({ ...d, proxyInfo: w.via(await w.route(d)) })
  }
  assert.ok(w.eval('routedAt.size') < 10, String(w.eval('routedAt.size')))
  assert.equal(w.eval('notesFloor'), 0)
  assert.deepEqual(w.gate({ ...held, proxyInfo: null, timeStamp: w.now }), { cancel: true })
  assert.equal(w.eval('blockLog[0].reason'), 'rerouted')
})

const KEEP = 20000
const MOST = 40000

test('a route that waits until its note is dropped is still stopped when it is taken, and loads from cache go on', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
  w.answer = named
  await w.advance(50)
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
  /** @param {string} cookieStoreId */
  const cached = cookieStoreId => w.gate({ ...w.request({ type: 'image', cookieStoreId }), proxyInfo: null })
  /** @param {string} cookieStoreId */
  const exit = async cookieStoreId => w.via(await w.route(w.request({ cookieStoreId })))
  const sizes = () => w.eval('[routedAt.size, bareAt.size, notesFloor]')
  const page = w.request()
  const image = w.request({ type: 'image' })
  const elder = w.request({ type: 'image', cookieStoreId: OTHER })
  const passed = w.request({ type: 'image' })
  for (const d of [page, image, elder, passed]) await w.route(d)
  assert.equal(sizes()[2], 0)
  for (let i = 0; i <= MOST; i++) w.route(w.request({ type: 'image', cookieStoreId: i % 2 ? ID : OTHER }))
  const [routed, , floor] = sizes()
  assert.ok(routed <= MOST && routed >= KEEP, String(routed))
  assert.ok(floor >= Number(passed.requestId), String(floor))
  assert.equal(w.eval(`routedAt.has('${page.requestId}')`), false)
  assert.deepEqual([cached(ID), cached(OTHER)], [{}, {}])
  await w.advance(30 * 24 * 3600 * 1000)
  for (const d of [page, image, elder]) {
    assert.deepEqual(w.gate({ ...d, proxyInfo: null, timeStamp: w.now }), { cancel: true }, d.type)
    assert.equal(w.eval('blockLog[0].reason'), 'not-ready', d.type)
  }
  await w.advance(5)
  assert.equal(w.eval('rerouted.size'), 0)
  assert.deepEqual(w.gate({ ...passed, proxyInfo: await exit(ID) }), {})
  const d = w.request()
  assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(await w.route(d)) }), {})
  await w.route(page)
  assert.deepEqual(w.gate({ ...page, proxyInfo: null, timeStamp: w.now + 5 }), { cancel: true })
  assert.equal(w.eval('blockLog[0].reason'), 'rerouted')
  let last = sizes()[2]
  for (let round = 0; round < 40; round++) {
    for (let i = 0; i < MOST / 4; i++) w.route(w.request({ type: 'websocket', cookieStoreId: i % 3 ? ID : 'firefox-container-9' }))
    const [r, b, f] = sizes()
    assert.ok(r <= MOST && b <= MOST, `${r} ${b}`)
    assert.ok(f >= last, `${f} ${last}`)
    last = f
    assert.deepEqual([cached(ID), cached(OTHER)], [{}, {}], String(round))
  }
  const newest = Number(w.request().requestId)
  assert.ok(last < newest - KEEP && last > newest - 3 * MOST, `${last} ${newest}`)
})

test('the number under which a missing note says nothing is the highest id dropped, compared as a number', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY } })
  w.answer = named
  await w.advance(50)
  /** @param {unknown} requestId */
  const bare = requestId => w.gate({ ...w.request({ type: 'image', requestId }), proxyInfo: null })
  const stopped = { cancel: true }
  for (const id of ['7', 'own-7', '']) assert.deepEqual(bare(id), {}, id)
  for (let i = 1; i <= MOST + 1; i++) w.route(w.request({ type: 'image', requestId: String(i) }))
  const floor = MOST + 1 - KEEP
  assert.deepEqual(w.eval('[routedAt.size, notesFloor]'), [KEEP, floor])
  assert.equal(w.eval(`routedAt.has('${floor}')`), false)
  assert.equal(w.eval(`routedAt.has('${floor + 1}')`), true)
  // as text '9' is above '20001' and '100000' is below it
  for (const id of ['9', '2', String(floor - 1), String(floor)]) assert.deepEqual(bare(id), stopped, id)
  for (const id of ['100000', '9999999', String(MOST + 2)]) assert.deepEqual(bare(id), {}, id)
  w.fire('completed', { requestId: String(floor + 1) })
  w.fire('error', { requestId: String(floor + 2), url: 'https://example.com/', error: 'NS_BINDING_ABORTED' })
  assert.deepEqual([bare(String(floor + 1)), bare(String(floor + 2))], [{}, {}])
  assert.deepEqual(w.gate({ ...w.request({ type: 'image', requestId: String(floor + 3) }), proxyInfo: null, timeStamp: w.now + 5 }), stopped)
  assert.equal(w.eval('blockLog[0].reason'), 'rerouted')
  for (const id of ['own-7', '', ' 30000', '30000 ', '3e4', '0x7530', '30000.0', '-30000', '+30000', 'Infinity', '9'.repeat(17), '٣٠٠٠٠', 30000, null, undefined]) {
    assert.deepEqual(bare(id), stopped, String(id))
  }
  assert.equal(w.eval('blockLog[0].reason'), 'not-ready')
  const via = w.via(await w.route(w.request()))
  for (const id of ['9', 'own-7', String(floor)]) assert.deepEqual(w.gate({ ...w.request({ type: 'image', requestId: id }), proxyInfo: via }), {}, id)
  assert.deepEqual(w.gate({ ...w.request({ type: 'image', requestId: '9', url: 'http://127.0.0.1:8080/' }), proxyInfo: null }), {})
  assert.deepEqual(w.gate({ ...w.request({ type: 'image', requestId: '9', cookieStoreId: OTHER }), proxyInfo: null }), {})
})

test('ids that come in any order, or are no numbers, never let a dropped route pass', LIMIT, async () => {
  const down = world({ containers: { [ID]: RELAY } })
  down.answer = named
  await down.advance(50)
  const top = 5_000_000
  for (let i = 0; i <= MOST; i++) down.route(down.request({ type: 'image', requestId: String(top - i) }))
  assert.deepEqual(down.eval('[routedAt.size, notesFloor]'), [KEEP, top - KEEP])
  for (let i = 0; i <= MOST; i += 97) {
    const id = String(top - i)
    const noted = down.eval(`routedAt.has('${id}')`)
    assert.equal(noted, i < KEEP, id)
    assert.deepEqual(down.gate({ ...down.request({ type: 'image', requestId: id }), proxyInfo: null, timeStamp: down.now + 5 }), { cancel: true }, id)
    assert.equal(down.eval('blockLog[0].reason'), noted ? 'rerouted' : 'not-ready', id)
  }
  for (let i = 1; i <= KEEP + 1; i++) down.route(down.request({ type: 'image', requestId: String(i) }))
  assert.deepEqual(down.eval('[routedAt.size, notesFloor]'), [KEEP, top - KEEP])

  const odd = world({ containers: { [ID]: RELAY } })
  odd.answer = named
  await odd.advance(50)
  const strange = odd.request({ type: 'image', requestId: 'own-1' })
  odd.route(strange)
  for (let i = 0; i < MOST - 1; i++) odd.route(odd.request({ type: 'image' }))
  const kept = odd.request({ type: 'image' })
  odd.route(kept)
  assert.deepEqual(odd.eval('[routedAt.has(\'own-1\'), notesFloor]'), [false, Infinity])
  assert.deepEqual(odd.gate({ ...strange, proxyInfo: null }), { cancel: true })
  assert.deepEqual(odd.gate({ ...odd.request({ type: 'image' }), proxyInfo: null }), { cancel: true })
  assert.equal(odd.eval('blockLog[0].reason'), 'not-ready')
  assert.deepEqual(odd.gate({ ...kept, proxyInfo: null, timeStamp: odd.now + 5 }), { cancel: true })
  assert.equal(odd.eval('blockLog[0].reason'), 'rerouted')
  const d = odd.request()
  assert.deepEqual(odd.gate({ ...d, proxyInfo: odd.via(await odd.route(d)) }), {})
})

test('a request the router sent bare is stopped once its container has an exit, also after its note was dropped', LIMIT, async () => {
  const w = await started({ customExits: [EXIT] })
  const early = w.request({ type: 'xmlhttprequest' })
  assert.deepEqual(await w.route(early), { type: 'direct' })
  for (let i = 0; i < MOST; i++) w.route(w.request({ type: 'websocket', cookieStoreId: i % 2 ? ID : OTHER }))
  assert.deepEqual(w.eval(`[bareAt.size, bareAt.has('${early.requestId}'), routedAt.size]`), [KEEP, false, 0])
  assert.ok(w.eval('notesFloor') >= Number(early.requestId))
  await w.set({ containers: { [ID]: ON_EXIT } })
  await w.advance(5)
  assert.equal(w.eval(`exitState(state.containers['${ID}']).open`), true)
  assert.deepEqual(w.gate({ ...early, proxyInfo: null }), { cancel: true })
  assert.equal(w.eval('blockLog[0].reason'), 'not-ready')
  assert.deepEqual(w.gate({ ...w.request({ type: 'image' }), proxyInfo: null }), {})
})

test('whatever is routed, gated, ended and routed again, a route nobody judged is noted or under the number', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY, [OTHER]: ON_EXIT }, customExits: [EXIT] })
  w.answer = named
  await w.advance(50)
  // a seeded source, so a failure can be run again
  let seed = 20261223
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  /** @type {Map<string, any>} */
  const waiting = new Map()
  /** @type {any[]} */
  const live = []
  const holds = w.eval('(ids) => ids.filter(id => !(routedAt.has(id) || bareAt.has(id) || Number(id) <= notesFloor))')
  let floor = 0
  let dropped = false
  for (let step = 1; step <= 160000; step++) {
    const r = rnd()
    if (r < 0.62 || live.length < 50) {
      const d = w.request({ type: 'image', cookieStoreId: rnd() < 0.2 ? 'firefox-container-9' : rnd() < 0.5 ? ID : OTHER })
      if (rnd() < 0.02) d.requestId = String(Number(d.requestId) - 1 - Math.floor(rnd() * 60))
      if (waiting.has(d.requestId) || live.some(x => x.requestId === d.requestId)) continue
      w.route(d)
      waiting.set(d.requestId, d)
      if (rnd() < 0.3) live.push(d)
    } else {
      const at = Math.floor(rnd() * live.length)
      const d = live[at]
      if (r < 0.8) {
        w.gate({ ...d, proxyInfo: d.cookieStoreId === 'firefox-container-9' ? null : { type: 'socks', host: d.cookieStoreId === ID ? RELAY.ip : ON_EXIT.ip, port: 1080, proxyDNS: true, username: null, connectionIsolationKey: d.cookieStoreId } })
        waiting.delete(d.requestId)
      } else if (r < 0.9) {
        w.route(d)
        waiting.set(d.requestId, d)
      } else {
        w.fire(r < 0.95 ? 'completed' : 'error', { requestId: d.requestId, url: d.url, error: 'NS_BINDING_ABORTED' })
        waiting.delete(d.requestId)
        live.splice(at, 1)
      }
    }
    if (step % 4000 === 0) {
      const [routed, bare, now] = w.eval('[routedAt.size, bareAt.size, notesFloor]')
      assert.ok(routed <= MOST && bare <= MOST, `${routed} ${bare}`)
      assert.ok(now >= floor, `${now} ${floor}`)
      floor = now
      dropped ||= now > 0
      assert.deepEqual(holds([...waiting.keys()]), [], String(step))
    }
  }
  assert.ok(dropped && Number.isFinite(floor))
  let asked = 0
  for (const d of waiting.values()) {
    if (d.cookieStoreId === 'firefox-container-9' || asked++ % 7) continue
    assert.deepEqual(w.gate({ ...d, proxyInfo: null, timeStamp: w.now + 5 }), { cancel: true }, d.requestId)
  }
  assert.ok(asked > 20000, String(asked))
})

test('a check that came out at another server gets its second look from the timer, whatever the clock reads', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY } })
  w.answer = () => ({ status: 200, body: JSON.stringify({ mullvad_exit_ip: true, mullvad_exit_ip_hostname: RELAY2.socksHost }) })
  const health = () => w.eval(`state.containers['${ID}'].health`)
  await w.advance(50)
  assert.equal(health(), 'unknown')
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  assert.equal(health(), 'unknown')
  // the timer comes due after 2000 ms and the clock reads 1999
  w.lag = 1
  await w.advance(2100)
  assert.equal(health(), 'misrouted')
})

test('a note that the router gave no exit is read by one gate', LIMIT, async () => {
  const w = await started()
  const d = w.request({ type: 'xmlhttprequest' })
  assert.deepEqual(await w.route(d), { type: 'direct' })
  assert.deepEqual(w.gate({ ...d, proxyInfo: null }), {})
  await w.set({ containers: { [ID]: TOR } })
  await w.advance(5)
  assert.deepEqual(w.gate({ ...d, proxyInfo: null }), {})
})

test('a stored assignment that is no config blocks its container', LIMIT, async () => {
  for (const raw of ['x', 7, null, true, []]) {
    const w = await started({ containers: { [ID]: raw, [OTHER]: RELAY } })
    assert.equal(w.eval('state.ready'), true)
    for (const type of ['main_frame', 'xmlhttprequest']) {
      const d = w.request({ type })
      assert.ok(nowhere(await w.route(d)), JSON.stringify(raw))
      for (const proxyInfo of [null, { type: 'socks', host: '127.0.0.1', port: 9050, proxyDNS: true }]) {
        assert.deepEqual(w.gate({ ...d, proxyInfo }), { cancel: true }, JSON.stringify(raw))
      }
    }
    const beside = await w.route(w.request({ cookieStoreId: OTHER }))
    assert.equal(beside[0].host, RELAY.ip)
  }
})

const GONE = 'firefox-container-9'
const REFUSED = { ok: false, damaged: true, code: 'damaged', error: fmt.DAMAGE.refusal }
const SETTINGS = { id: 'bulkhead@test', url: `${BASE}options/options.html`, tab: { id: 3, cookieStoreId: 'firefox-default' } }
const POPUP = { id: 'bulkhead@test', url: `${BASE}popup/popup.html` }
const PORT = { id: '0123456789ab', port: 9051, label: 'second', check: 'local' }
const CHANGES = [
  { cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' },
  { cmd: 'assign', cookieStoreId: ID, host: 'tor:tor' },
  { cmd: 'assign', cookieStoreId: ID, host: `custom:${EXIT.id}` },
  { cmd: 'unassign', cookieStoreId: ID },
  { cmd: 'setCheck', target: `custom:${EXIT.id}`, check: 'mullvad' },
  { cmd: 'setCheck', target: 'tor:tor', check: 'torproject' },
  { cmd: 'customSave', exit: { label: 'new', host: '203.0.113.6', port: 1080, check: 'off' } },
  { cmd: 'customSave', exit: { id: EXIT.id, label: 'renamed', host: EXIT.host, port: 1081 } },
  { cmd: 'customDelete', id: EXIT.id },
  { cmd: 'addTorPort', port: 9060, check: 'local' },
  { cmd: 'removeTorPort', id: PORT.id },
  { cmd: 'setTorEnabled', on: false },
  { cmd: 'setTorEnabled', on: true },
  { cmd: 'setTorPerSite', on: true },
  { cmd: 'setStrict', on: true },
  { cmd: 'setAllowLocal', on: false },
  { cmd: 'setLimitWebRTC', on: false },
  { cmd: 'setLimitWebRTC', on: true },
  { cmd: 'setHardening', on: true },
  { cmd: 'setHardening', on: false },
  { cmd: 'favorite', host: 'se-got-wg-001', on: true },
  { cmd: 'ackPrefs', on: true },
  { cmd: 'setFlag', name: 'torNoticeDone', on: true },
  { cmd: 'a command nobody has written yet' }
]

/** @param {any} w @returns {string} */
const kept = w => JSON.stringify([w.store, w.webrtc, w.prediction])

test('stored assignments that cannot be read leave everything refused until they are reset', LIMIT, async () => {
  for (const [raw, kind] of [['x', 'text, 1 character'], ['a server\'s login', 'text, 16 characters'], [7, 'a number'], [null, 'null'], [false, 'true or false'], [[RELAY], 'a list of 1 entry'], [[], 'a list of 0 entries']]) {
    const at = JSON.stringify(raw)
    const w = await started({ containers: raw, strict: false, allowLocal: true, torPerSite: false, hardening: true, customExits: [EXIT], torPorts: [PORT] })
    w.prediction = { value: false, levelOfControl: 'controlled_by_this_extension' }
    w.webrtc = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
    await w.advance(6000)
    assert.equal(w.eval('state.ready'), false, at)
    for (const cookieStoreId of [ID, 'firefox-default', 'firefox-private']) {
      for (const url of ['https://example.com/', 'http://127.0.0.1:8080/callback']) {
        const d = w.request({ cookieStoreId, url })
        assert.ok(nowhere(await w.route(d)), cookieStoreId)
        assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true }, cookieStoreId)
      }
    }
    assert.equal(w.eval('blockLog[0].reason'), 'assignments-damaged')
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.ready, st.damaged, st.damagedSince, st.wasReset], [false, kind, 'start', false], at)
    assert.deepEqual([st.strict, st.allowLocal, st.torPerSite, st.customExits.length, st.torPorts.length], [false, true, false, 1, 3], at)
    assert.ok(!JSON.stringify(st).includes('login'), at)
    const before = kept(w)
    for (const msg of CHANGES) {
      assert.deepEqual(await w.message(msg), REFUSED, msg.cmd)
      await w.advance(20)
      assert.equal(kept(w), before, msg.cmd)
    }
    const blocked = { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?reason=not-ready&container=${ID}`, tab: { id: 9, cookieStoreId: ID } }
    assert.equal((await w.message({ cmd: 'getHardening' })).ready, false)
    assert.deepEqual(await w.message({ cmd: 'settingsOpened' }), { ok: true })
    assert.deepEqual(await w.message({ cmd: 'openSettings', at: 'damaged' }, POPUP), { ok: true })
    assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }), { at: 'damaged' })
    assert.deepEqual(await w.message({ cmd: 'blockedShown', container: ID, reason: 'not-ready' }, blocked), { ok: true })
    for (const cmd of ['probe', 'probeAll', 'lookForTor', 'clearBlockLog']) assert.deepEqual(await w.message({ cmd, cookieStoreId: ID }), { ok: true }, cmd)
    assert.deepEqual(await w.message({ cmd: 'newCircuit', cookieStoreId: ID }), { ok: false, error: 'bad assignment' })
    assert.equal(await w.message({ cmd: 'getRelays' }).then(() => 'answered', () => 'failed'), 'failed')
    await w.advance(20)
    assert.equal(kept(w), before, at)
    const none = await w.message({ cmd: 'saveAssignments' })
    assert.deepEqual([none.ok, typeof none.error, none.damaged], [false, 'string', undefined], at)
    for (const sender of [POPUP, blocked, { ...SETTINGS, url: `${BASE}options/options.htmlx` }, { ...SETTINGS, url: `${BASE}options/options.html/x` }, { ...SETTINGS, url: `${BASE}options/Options.html` }]) {
      assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, sender), { ok: false, error: 'refused' }, sender.url)
      assert.deepEqual(await w.message({ cmd: 'saveAssignments' }, sender), { ok: false, error: 'refused' }, sender.url)
    }
    assert.equal(kept(w), before, at)
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, { ...SETTINGS, url: `${SETTINGS.url}?x=1#top` }), { ok: true })
    assert.deepEqual(w.store, { ...JSON.parse(before)[0], containers: {} }, at)
    const after = await w.message({ cmd: 'getState' })
    assert.deepEqual([after.ready, after.damaged, after.damagedSince, after.wasReset, Object.keys(after.containers).length], [true, '', '', true, 0], at)
    assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true })
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true, already: true })
    assert.deepEqual(await w.message({ cmd: 'saveAssignments' }), { ok: true, already: true })
    assert.deepEqual(Object.keys(w.store.containers), [ID])
  }
})

test('a reset that cannot be stored changes nothing and is not remembered as one', LIMIT, async () => {
  const w = await started({ containers: 'x' })
  w.ctx.browser.storage.local.set = async () => {
    throw w.eval('new Error(\'disk full\')')
  }
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: false, error: 'disk full' })
  const st = await w.message({ cmd: 'getState' })
  assert.deepEqual([st.ready, st.damagedSince, st.wasReset, w.store.containers], [false, 'start', false, 'x'])
})

test('assignments found damaged while Firefox runs keep their exits, and the list in memory can be saved again', LIMIT, async () => {
  const stored = { containers: { [ID]: RELAY, [OTHER]: ON_EXIT, 'firefox-container-3': TOR }, customExits: [EXIT], strict: true, torPorts: [PORT] }
  const w = world(stored)
  w.answer = named
  await w.advance(50)
  const pass = async (/** @type {string} */ cookieStoreId) => {
    const d = w.request({ cookieStoreId })
    return w.gate({ ...d, proxyInfo: w.via(await w.route(d)) })
  }
  const settings = { webrtc: w.webrtc, prediction: w.prediction }
  assert.deepEqual(settings, { webrtc: { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }, prediction: { value: false, levelOfControl: 'controlled_by_this_extension' } })
  await w.set({ containers: 'x', strict: false, limitWebRTC: false, hardening: false, torPerSite: false })
  await w.advance(50)
  const st = await w.message({ cmd: 'getState' })
  assert.deepEqual([st.ready, st.damaged, st.damagedSince, st.strict, st.torPerSite], [true, 'text, 1 character', 'running', true, true])
  assert.deepEqual(Object.keys(st.containers), [ID, OTHER, 'firefox-container-3'])
  for (const id of Object.keys(st.containers)) assert.deepEqual(await pass(id), {}, id)
  assert.deepEqual({ webrtc: w.webrtc, prediction: w.prediction }, settings)
  const before = kept(w)
  for (const msg of CHANGES) {
    assert.deepEqual(await w.message(msg), REFUSED, msg.cmd)
    await w.advance(20)
    assert.equal(kept(w), before, msg.cmd)
  }
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: OTHER } })
  assert.deepEqual(await pass(OTHER), { cancel: true })
  assert.equal(w.eval('blockLog[0].reason'), 'no-proxy')
  assert.deepEqual(Object.keys((await w.message({ cmd: 'getState' })).containers), [ID, 'firefox-container-3'])
  w.answer = () => ({ status: 200, body: JSON.stringify([{ hostname: 'se-got-wg-001', country_code: 'SE', country_name: 'Sweden', city_code: 'got', city_name: 'Gothenburg', fqdn: 'se-got-wg-001.relays.mullvad.net', active: true, owned: true, network_port_speed: 10, type: 'wireguard', status_messages: [], socks_name: 'se-got-wg-socks5-001.relays.mullvad.net', socks_port: 1080 }]) })
  assert.equal((await w.message({ cmd: 'getRelays', force: true })).relays.length, 1)
  await w.advance(30000)
  assert.equal(kept(w), before)
  w.answer = named
  assert.deepEqual(await w.message({ cmd: 'probe', cookieStoreId: ID }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'newCircuit', cookieStoreId: 'firefox-container-3' }), { ok: true })
  assert.equal(kept(w), before)
  const sent = w.fetches.length
  assert.deepEqual(await w.message({ cmd: 'saveAssignments' }, POPUP), { ok: false, error: 'refused' })
  assert.deepEqual(await w.message({ cmd: 'saveAssignments' }), { ok: true })
  await w.advance(50)
  assert.deepEqual(w.store.containers, { [ID]: { ...RELAY, provider: 'mullvad', check: 'mullvad' }, 'firefox-container-3': TOR, [OTHER]: MARK })
  const after = await w.message({ cmd: 'getState' })
  assert.deepEqual([after.damaged, after.damagedSince, after.wasReset], ['', '', false])
  assert.deepEqual(Object.values(after.containers).map((/** @type {{ health: string }} */ c) => c.health), ['up', 'unchecked'])
  assert.equal(w.fetches.length, sent)
  for (const id of Object.keys(after.containers)) assert.deepEqual(await pass(id), {}, id)
  assert.deepEqual(await pass(OTHER), { cancel: true })
  assert.deepEqual([after.strict, after.torPerSite], [false, false])
  assert.deepEqual({ webrtc: w.webrtc, prediction: w.prediction }, settings)
  await w.set({ containers: 7 })
  await w.advance(20)
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true })
  assert.deepEqual(w.store.containers, { [OTHER]: MARK })
  assert.equal((await w.message({ cmd: 'getState' })).wasReset, true)
})

test('a writer that finds the assignments damaged before anyone noticed writes nothing', LIMIT, async () => {
  const stored = { containers: { [ID]: ON_EXIT, [OTHER]: { ...TOR, host: `tor:${PORT.id}`, port: PORT.port } }, customExits: [EXIT], torPorts: [PORT] }
  const found = CHANGES.filter(m => ['assign', 'unassign', 'setCheck', 'customSave', 'customDelete', 'removeTorPort'].includes(m.cmd)
    || ((m.cmd === 'setTorEnabled' || m.cmd === 'setLimitWebRTC') && m.on === false))
  assert.equal(found.length, 12)
  for (const msg of found) {
    const w = await started(stored)
    w.store.containers = ['x']
    const before = kept(w)
    assert.equal(w.eval('state.damaged'), '')
    const out = await w.message(msg)
    assert.deepEqual([out.ok, out.damaged, out.code, out.error], [false, true, 'damaged', REFUSED.error], msg.cmd)
    await w.advance(20)
    assert.equal(kept(w), before, msg.cmd)
    assert.equal((await w.message({ cmd: 'getState' })).damagedSince, 'running', msg.cmd)
  }
})

test('the toolbar button says so on every tab while the assignments cannot be read from a start', LIMIT, async () => {
  const w = world({ containers: null })
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }, { id: 5, cookieStoreId: 'firefox-default', url: 'about:blank' }]
  await w.advance(50)
  for (const id of [4, 5]) assert.deepEqual([w.badges[id].text, w.badges[id].title], ['!', 'Blocked: Bulkhead\'s saved settings are damaged. Open Settings.'])
  w.badges = {}
  w.listeners.tabUpdated[0](4, {}, { ...w.tabs[0] })
  assert.equal(w.badges[4].text, '!')
  await w.message({ cmd: 'resetAssignments' })
  await w.advance(20)
  for (const id of [4, 5]) assert.equal(w.badges[id].text, '')
})

test('reads that keep failing are retried by one loop, however many changes asked for one', LIMIT, async () => {
  const w = await started({ containers: 'x' })
  await w.advance(60_000)
  for (let i = 0; i < 20; i++) w.listeners.storage[0]({ strict: { newValue: i % 2 === 0 } }, 'local')
  await w.advance(120_000)
  const reads = w.reads
  await w.advance(600_000)
  assert.ok(w.reads - reads <= 21 && w.reads - reads >= 19, String(w.reads - reads))
  assert.equal(w.eval('state.ready'), false)
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true })
  assert.equal(w.eval('state.ready'), true)
})

test('the blocked page speaks for the container of its own tab and no other', LIMIT, async () => {
  const w = await started({ containers: { [ID]: TUNNEL, [OTHER]: TUNNEL } })
  const page = `${BASE}blocked/blocked.html?reason=proxy-down&container=${OTHER}&url=https%3A%2F%2Fexample.com%2F`
  /** @param {string} [cookieStoreId] */
  const from = cookieStoreId => ({ id: 'bulkhead@test', url: page, tab: cookieStoreId ? { id: 9, cookieStoreId } : undefined })
  const refused = { ok: false, error: 'refused' }
  for (const sender of [from(ID), from('firefox-default'), from()]) {
    const sent = w.fetches.length
    assert.deepEqual(await w.message({ cmd: 'probe', cookieStoreId: OTHER }, sender), refused)
    assert.deepEqual(await w.message({ cmd: 'newCircuit', cookieStoreId: OTHER }, sender), refused)
    assert.deepEqual(await w.message({ cmd: 'blockedShown', container: OTHER, reason: 'proxy-down' }, sender), refused)
    assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: OTHER, host: 'mullvad-direct' }, sender), refused)
    assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: OTHER }, sender), refused)
    await w.advance(20)
    assert.equal(w.fetches.length, sent)
    assert.equal(w.eval('lastBlockedPage'), null)
    assert.deepEqual(Object.keys(w.store.containers), [ID, OTHER])
  }
  const sent = w.fetches.length
  assert.deepEqual(await w.message({ cmd: 'probe', cookieStoreId: OTHER }, from(OTHER)), { ok: true })
  assert.equal(w.fetches.length, sent + 1)
  assert.deepEqual(await w.message({ cmd: 'blockedShown', container: OTHER, reason: 'proxy-down' }, from(OTHER)), { ok: true })
  assert.equal(w.eval('lastBlockedPage.container'), OTHER)
  await w.message({ cmd: 'blockedShown', container: OTHER, reason: 'x'.repeat(5000) }, from(OTHER))
  assert.ok(w.eval('lastBlockedPage.reason.length') <= 64)
  assert.deepEqual(await w.message({ cmd: 'blockedShown', container: '', reason: 'unattributed' }, from('firefox-default')), { ok: true })
  assert.equal((await w.message({ cmd: 'getState' }, from(ID))).ready, true)
  assert.deepEqual(await w.message({ cmd: 'probe', cookieStoreId: OTHER }, SETTINGS), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'probe', cookieStoreId: OTHER }, { ...POPUP, url: `${POPUP.url}?x#y` }), { ok: true })
  w.eval('lastBlockedPage = null')
  for (const path of ['%62locked/blocked.html', 'blocked/blocked.htm%6C', 'blocked/Blocked.html', 'BLOCKED/BLOCKED.HTML', 'blocked//blocked.html', 'blocked/blocked.html/', 'tail.html', 'options/options.htmlx', 'popup/popup.html/', 'options/Options.html', '%6Fptions/options.html', '']) {
    for (const tab of [{ id: 9, cookieStoreId: ID }, undefined]) {
      const sender = { id: 'bulkhead@test', url: `${BASE}${path}?reason=proxy-down&container=${OTHER}`, tab }
      const sent = w.fetches.length
      for (const msg of [{ cmd: 'probe', cookieStoreId: OTHER }, { cmd: 'newCircuit', cookieStoreId: OTHER }, { cmd: 'blockedShown', container: OTHER, reason: 'x' }, { cmd: 'assign', cookieStoreId: OTHER, host: 'mullvad-direct' }, { cmd: 'unassign', cookieStoreId: OTHER }]) {
        assert.deepEqual(await w.message(msg, sender), refused, `${path} ${msg.cmd}`)
      }
      await w.advance(20)
      assert.equal(w.fetches.length, sent, path)
      assert.equal(w.eval('lastBlockedPage'), null, path)
      assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }, sender), refused, path)
    }
  }
  w.tabs = [{ id: 9, cookieStoreId: ID, url: 'https://example.com/' }, { id: 11, cookieStoreId: OTHER, url: 'https://example.org/' }]
  /** @type {Set<number>} */
  const asked = new Set()
  w.ctx.browser.tabs.get = async (/** @type {number} */ id) => {
    asked.add(id)
    return { ...w.tabs.find((/** @type {{ id: number }} */ t) => t.id === id) }
  }
  await w.message({ cmd: 'getState', tabId: 11 }, from(ID))
  await w.message({ cmd: 'getState', tabId: 9 }, from(ID))
  assert.deepEqual([...asked], [])
  await w.message({ cmd: 'getState', tabId: 11 }, POPUP)
  assert.deepEqual([...asked], [11])
})

test('Tor is refused while anything else holds the WebRTC setting, whatever it holds it at', LIMIT, async () => {
  const w = await started()
  w.webrtcHeld = true
  for (const levelOfControl of ['controlled_by_other_extensions', 'not_controllable']) {
    for (const value of ['proxy_only', 'default', 'disable_non_proxied_udp']) {
      w.webrtc = { value, levelOfControl }
      const out = await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'tor:tor' })
      assert.equal(out.ok, false, `${value} ${levelOfControl}`)
      assert.match(out.error, /controls WebRTC here/)
      await w.advance(20)
      assert.equal(w.store.containers, undefined, `${value} ${levelOfControl}`)
      assert.equal(w.eval('torHold'), 0)
    }
  }
  w.webrtcHeld = false
  w.webrtc = { value: 'default', levelOfControl: 'controllable_by_this_extension' }
  w.predictionHeld = true
  for (const levelOfControl of ['controlled_by_other_extensions', 'not_controllable']) {
    w.prediction = { value: true, levelOfControl }
    const out = await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'tor:tor' })
    assert.equal(out.ok, false, levelOfControl)
    assert.match(out.error, /keeps prefetching on here/)
    await w.advance(20)
    assert.equal(w.store.containers, undefined, levelOfControl)
    assert.equal(w.eval('torHold'), 0)
  }
  w.prediction = { value: false, levelOfControl: 'controlled_by_other_extensions' }
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: OTHER, host: 'tor:tor' }), { ok: true })
  await w.message({ cmd: 'unassign', cookieStoreId: OTHER })
  await w.advance(20)
  w.predictionHeld = false
  w.prediction = { value: true, levelOfControl: 'controllable_by_this_extension' }
  await w.set({ limitWebRTC: false })
  await w.advance(20)
  assert.equal(w.webrtc.value, 'default')
  /** @type {string[]} */
  const order = []
  const set = w.ctx.browser.storage.local.set
  w.ctx.browser.storage.local.set = async (/** @type {object} */ items) => {
    if ('containers' in items) order.push(`${w.webrtc.value}/${w.prediction.value}`)
    return set(items)
  }
  const get = w.ctx.browser.storage.local.get
  let failing = false
  w.ctx.browser.storage.local.get = async (/** @type {string[]} */ keys) => {
    if (failing && [keys].flat().includes('strict')) throw new Error('storage did not answer')
    return get(keys)
  }
  failing = true
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'tor:tor' }), { ok: true })
  await w.advance(500)
  assert.deepEqual(order, ['proxy_only/false'])
  assert.equal(w.eval(`state.containers['${ID}'].provider`), '')
  const early = w.request()
  assert.ok(nowhere(await w.route(early)))
  assert.deepEqual(w.gate({ ...early, proxyInfo: null }), { cancel: true })
  assert.equal(w.eval('torHold'), 1)
  assert.deepEqual([w.webrtc.value, w.prediction.value], ['proxy_only', false])
  failing = false
  await w.advance(2000)
  assert.equal(w.eval(`state.containers['${ID}'].provider`), 'tor')
  assert.equal(w.eval('torHold'), 0)
  assert.deepEqual(w.webrtc, { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' })
  assert.deepEqual(w.prediction, { value: false, levelOfControl: 'controlled_by_this_extension' })
})

test('a Tor port found dead takes the logins of its containers with it', LIMIT, async () => {
  const mine = { id: '0123456789ab', port: 9051, label: '', check: 'local' }
  const w = await started({
    containers: { [ID]: TOR, [OTHER]: TOR, 'firefox-container-3': { ...TOR, host: `tor:${mine.id}`, port: mine.port } },
    torPorts: [mine]
  })
  /** @param {string} id @param {string} [site] */
  const login = (id, site) => w.eval(`torLogins.password(${JSON.stringify(id)}, ${JSON.stringify(site)})`)
  const logins = () => [login(ID), login(ID, 'shop.example'), login(OTHER)]
  /** @param {string} id */
  const health = id => w.eval(`state.containers[${JSON.stringify(id)}].health`)
  const look = async () => {
    const done = w.message({ cmd: 'lookForTor', ports: [9050] })
    await w.advance(400)
    await done
  }
  const first = logins()
  const elsewhere = login('firefox-container-3')
  w.answer = () => ({ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_CONNECTION_REFUSED' })
  await look()
  assert.deepEqual([health(ID), health(OTHER), health('firefox-container-3')], ['down', 'down', 'unchecked'])
  assert.deepEqual(w.eval('torLogins.ids()'), ['firefox-container-3'])
  const between = logins()
  for (const [i, pw] of between.entries()) assert.notEqual(pw, first[i])
  w.answer = () => ({ status: 501, statusText: 'Tor is not an HTTP Proxy' })
  await look()
  assert.deepEqual([health(ID), health(OTHER)], ['unchecked', 'unchecked'])
  const after = logins()
  for (const [i, pw] of after.entries()) assert.ok(pw !== first[i] && pw !== between[i])
  await look()
  assert.deepEqual(logins(), after)
  assert.equal(login('firefox-container-3'), elsewhere)
})

test('a private session starts on logins of its own', LIMIT, async () => {
  const w = await started({ containers: { 'firefox-private': TOR, [ID]: TOR } })
  const login = () => w.eval('torLogins.password(\'firefox-private\')')
  const other = w.eval(`torLogins.password('${ID}')`)
  /** @param {number} id @param {boolean} incognito */
  const open = async (id, incognito) => {
    w.windows.push({ id, incognito })
    w.fire('windowCreated', { id, incognito })
    await w.advance(1)
  }
  /** @param {number} id */
  const close = async (id) => {
    w.windows = w.windows.filter((/** @type {{ id: number }} */ x) => x.id !== id)
    w.fire('windowRemoved', id)
    await w.advance(1)
  }
  await open(1, false)
  await open(2, true)
  const first = login()
  await open(3, true)
  await open(4, false)
  await close(4)
  await close(2)
  assert.equal(login(), first)
  await close(3)
  const late = login()
  assert.notEqual(late, first)
  await open(5, true)
  assert.notEqual(login(), late)
  assert.equal(w.eval(`torLogins.password('${ID}')`), other)
})

test('from Mullvad\'s answer only an address and a name of bounded length are kept', LIMIT, async () => {
  const w = world({ containers: { [ID]: TUNNEL, [OTHER]: RELAY } })
  const answer = (/** @type {object} */ body) => {
    w.answer = () => ({ status: 200, body: JSON.stringify({ mullvad_exit_ip: true, ...body }) })
  }
  /** @param {string} id */
  const c = id => w.eval(`state.containers[${JSON.stringify(id)}]`)
  answer({ mullvad_exit_ip_hostname: 'x'.repeat(5000), ip: '<b>203.0.113.9</b>' })
  await w.advance(5000)
  assert.equal(c(ID).health, 'up')
  assert.equal(c(ID).exitIp, '')
  assert.ok(c(ID).healthDetail.length <= 253)
  assert.equal(c(OTHER).health, 'misrouted')
  assert.ok(c(OTHER).healthDetail.length <= 300, String(c(OTHER).healthDetail.length))
  for (const name of [{ a: 1 }, ['x'], 7, null]) {
    answer({ mullvad_exit_ip_hostname: name, ip: '203.0.113.9' })
    await w.message({ cmd: 'probe', cookieStoreId: ID })
    assert.deepEqual([c(ID).health, c(ID).healthDetail, c(ID).exitIp], ['up', '', '203.0.113.9'], JSON.stringify(name))
  }
  const snapshot = JSON.stringify(await w.message({ cmd: 'getState' }))
  assert.ok(snapshot.length < 20000, String(snapshot.length))
})

test('a check that ends late neither frees its exit for a second check nor undoes a newer verdict', LIMIT, async () => {
  const record = { ...EXIT, check: 'mullvad' }
  const here = { ...ON_EXIT, check: 'mullvad' }
  const away = { ...here, port: 1081 }
  const pass = { status: 200, body: JSON.stringify({ ip: '203.0.113.9' }) }
  const setup = async () => {
    const w = world({ customExits: [record], containers: { [ID]: here } })
    /** @type {((out: object) => void)[]} */
    const answers = []
    w.answer = () => new Promise((resolve) => {
      answers.push(resolve)
    })
    await w.advance(20)
    await w.set({ containers: { [ID]: away } })
    await w.advance(20)
    await w.set({ containers: { [ID]: here } })
    await w.advance(20)
    assert.equal(answers.length, 3)
    return { w, answers }
  }
  const health = (/** @type {any} */ w) => w.eval(`state.containers['${ID}'].health`)

  const a = await setup()
  a.answers[0](pass)
  await a.w.advance(20)
  a.w.eval(`probe('${ID}')`)
  await a.w.advance(20)
  assert.equal(a.answers.length, 3)
  assert.equal(a.w.eval(`probesInFlight.has('${ID}')`), true)

  const b = await setup()
  b.answers[2](pass)
  await b.w.advance(20)
  assert.equal(health(b.w), 'up')
  b.answers[0]({ status: 500, body: 'down for maintenance' })
  await b.w.advance(20)
  assert.equal(health(b.w), 'up')
})

test('a block log entry keeps an address of bounded length', LIMIT, async () => {
  const w = await started({ containers: { [ID]: RELAY } })
  const url = `https://example.com/${'a'.repeat(100000)}`
  const d = w.request({ url })
  assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(await w.route(d)) }), { cancel: true })
  const entry = w.eval('blockLog[0]')
  assert.ok(entry.url.length <= 2048, String(entry.url.length))
  assert.equal(entry.url, url.slice(0, entry.url.length))
})

test('a damaged list in storage does not stop the handlers that read it', LIMIT, async () => {
  const w = await started({ customExits: [null, 'x', EXIT, 7], recents: 'x', favorites: { 0: 'x' }, containers: { [OTHER]: ON_EXIT } })
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: `custom:${EXIT.id}` }), { ok: true })
  await w.advance(20)
  assert.deepEqual([w.store.containers[ID].check, w.eval(`state.containers['${ID}'].health`)], ['off', 'unchecked'])
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: 'firefox-default', host: 'mullvad-direct' }), { ok: true })
  w.eval(`relayMemo = { ts: Date.now(), offline: [], relays: [{ host: 'se-got-wg-001', socksName: 'se-got-wg-socks5-001.relays.mullvad.net', socksPort: 1080, socksHost: 'se-got-wg-socks5-001', city: 'Gothenburg', country: 'Sweden', cc: 'se', active: true }] }`)
  w.ctx.browser.dns.resolve = async () => ({ addresses: ['10.124.0.20'], isTRR: false })
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: 'firefox-container-3', host: 'se-got-wg-001' }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'setCheck', target: `custom:${EXIT.id}`, check: 'mullvad' }), { ok: true })
  const added = await w.message({ cmd: 'customSave', exit: { label: 'second', host: '203.0.113.6', port: 1080, check: 'mullvad' } })
  assert.equal(added.ok, true)
  assert.equal((await w.message({ cmd: 'customSave', exit: { id: EXIT.id, label: 'renamed', host: EXIT.host, port: 1081 } })).ok, true)
  assert.equal((await w.message({ cmd: 'customDelete', id: EXIT.id })).ok, false)
  assert.deepEqual(await w.message({ cmd: 'customDelete', id: added.id }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'favorite', host: 'se-got-wg-001', on: true }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'favorite', host: 'se-got-wg-001', on: false }), { ok: true })
  await w.advance(50)
  const state = await w.message({ cmd: 'getState' })
  assert.deepEqual(state.customExits.map((/** @type {{ id: string, port: number, check: string }} */ e) => [e.id, e.port, e.check]), [[EXIT.id, 1081, 'mullvad']])
  assert.deepEqual([state.recents, state.favorites], [['se-got-wg-001'], []])
  assert.deepEqual(w.store.customExits.map((/** @type {{ id: string }} */ e) => e.id), [EXIT.id])
  assert.deepEqual(Object.keys(state.containers).sort(), [ID, OTHER, 'firefox-container-3', 'firefox-default'].sort())
})

test('a server list that does not load is said to the page, whatever the error ends in', LIMIT, async () => {
  const w = await started({})
  for (const [answer, ending] of /** @type {[any, RegExp][]} */ ([[{ status: 503, body: '' }, /HTTP 503\.$/], [{ status: 200, body: '{}' }, /expected an array\.$/], [{ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_NET_RESET' }, /fetch resource\.$/]])) {
    w.answer = () => answer
    const out = await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'se-got-wg-001' })
    assert.equal(out.ok, false)
    assert.match(out.error, /^Could not load the server list: /)
    assert.match(out.error, ending)
    assert.doesNotMatch(out.error, /\.\.$/)
    assert.equal(fmt.failed('assign', out, true), out.error)
  }
})

test('a server whose name is answered from outside the tunnel is refused, and only a tunnel address is stored', LIMIT, async () => {
  const w = await started({})
  const name = 'se-got-wg-socks5-001.relays.mullvad.net'
  w.eval(`relayMemo = { ts: Date.now(), offline: [], relays: [{ host: 'se-got-wg-001', socksName: '${name}', socksPort: 1080, socksHost: 'se-got-wg-socks5-001', city: 'Gothenburg', country: 'Sweden', cc: 'se', active: true }] }`)
  const pick = () => w.message({ cmd: 'assign', cookieStoreId: ID, host: 'se-got-wg-001' })
  const exit = async () => JSON.stringify(await w.route(w.request()))
  /** @param {(host: string) => unknown} relay @param {boolean} doh */
  const lookup = (relay, doh) => {
    w.ctx.browser.dns.resolve = async (/** @type {string} */ host) => host === name ? relay(host) : { addresses: ['192.0.2.1'], isTRR: doh }
  }
  /** @type {Record<string, string[]>} */
  const said = { outside: [], none: [], failed: [] }
  for (const doh of [false, true]) {
    for (const addresses of [['192.168.1.10'], ['8.8.8.8'], ['192.168.1.10', '8.8.8.8'], [], undefined]) {
      lookup(() => ({ addresses, isTRR: false }), doh)
      const out = await pick()
      assert.equal(out.ok, false, String(addresses))
      assert.equal(fmt.failed('assign', out, true), out.error, String(addresses))
      assert.ok(out.error.includes(name), String(addresses))
      assert.deepEqual(w.store.containers || {}, {}, String(addresses))
      for (const a of addresses || []) assert.ok(!(await exit()).includes(a), a)
      said[addresses && addresses.length ? 'outside' : 'none'].push(out.error)
    }
    lookup(() => {
      throw new Error('NS_ERROR_UNKNOWN_HOST')
    }, doh)
    const out = await pick()
    assert.equal(out.ok, false)
    assert.equal(fmt.refusal(out, ''), out.error)
    assert.deepEqual(w.store.containers || {}, {})
    said.failed.push(out.error)
  }
  assert.deepEqual(said.none, [said.failed[0], said.failed[0], said.failed[1], said.failed[1]])
  assert.deepEqual(said.outside.map(text => /answered from outside the tunnel/.test(text)), Array(6).fill(true))
  for (const [plain, withDoh] of [[said.outside[0], said.outside[3]], said.failed]) {
    assert.ok(plain.includes(name) && withDoh.includes(name))
    assert.doesNotMatch(plain, /DNS-over-HTTPS/)
    assert.match(withDoh, /DNS-over-HTTPS/)
  }
  assert.notEqual(said.outside[0], said.failed[0])
  assert.equal(said.outside[0], `The lookup for ${name} was answered from outside the tunnel, so this server was refused. Check the Mullvad app is connected.`)
  assert.match(said.outside[3], /^The lookup for \S+ was answered from outside the tunnel, so this server was refused\. DNS-over-HTTPS is on\. /)
  lookup(() => ({ addresses: ['192.168.1.10', '10.124.0.20', '8.8.8.8'], isTRR: false }), false)
  assert.deepEqual(await pick(), { ok: true })
  assert.equal(w.store.containers[ID].ip, '10.124.0.20')
  await w.advance(20)
  assert.ok((await exit()).includes('"host":"10.124.0.20"') && !(await exit()).includes('192.168.1.10'))
})

const LIST_URL = 'https://api.mullvad.net/www/relays/all/'
const NOTES_URL = 'https://mullvad.net/en/__data.json'
const API_LIST = JSON.stringify([{ hostname: 'se-got-wg-001', country_code: 'SE', country_name: 'Sweden', city_code: 'got', city_name: 'Gothenburg', fqdn: 'se-got-wg-001.relays.mullvad.net', active: true, owned: true, network_port_speed: 10, type: 'wireguard', status_messages: [], socks_name: 'se-got-wg-socks5-001.relays.mullvad.net', socks_port: 1080 }])
const API_NOTES = '{"type":"data","nodes":[null,{"type":"data","data":[{"statusMessages":2},"en",[3],{"text":4,"display_area":5},"Upgrading.","SERVERS"]}]}'
const STORED = [{ host: 'se-got-wg-001', socksName: 'se-got-wg-socks5-001.relays.mullvad.net', socksPort: 1080, socksHost: 'se-got-wg-socks5-001', city: 'Gothenburg', country: 'Sweden', cc: 'se', active: true, owned: true, messages: [] }]
const T0 = 1_800_000_000_000
const HOUR = 60 * 60 * 1000
const SLOW = 10 * 60 * 1000

/** @param {number} hours @returns {{ ts: number, relays: unknown[] }} */
const listAged = hours => ({ ts: T0 - hours * HOUR, relays: STORED })

// a Mullvad that answers its two addresses, and how often each was asked: [list, status messages]
/** @param {any} w @param {() => any} [list] @returns {() => number[]} */
function mullvad (w, list = () => ({ status: 200, body: API_LIST })) {
  w.answer = (/** @type {{ url: string, via: string }} */ req) => req.url === LIST_URL ? list() : req.url === NOTES_URL ? { status: 200, body: API_NOTES } : named(req)
  return () => [LIST_URL, NOTES_URL].map(url => w.fetches.filter((/** @type {{ url: string }} */ f) => f.url === url).length)
}

/** @param {any} w @param {number} ms */
async function slowly (w, ms) {
  for (let t = 0; t < ms; t += SLOW) {
    w.fire('alarm', { name: 'slow' })
    await w.advance(SLOW)
  }
}

test('with only Tor and custom containers nothing is fetched from Mullvad, with Settings open, for two days, or when an exit fails', LIMIT, async () => {
  for (const relayCache of [undefined, listAged(72)]) {
    const label = relayCache ? 'a stored list' : 'no stored list'
    // a server's name on a custom exit, which only a changed store can hold
    const named = relayCache ? ON_EXIT : { ...ON_EXIT, socksHost: RELAY.socksHost }
    const w = world({ containers: { [ID]: TOR, [OTHER]: named, 'firefox-default': ON_EXIT }, customExits: [EXIT], ...(relayCache ? { relayCache } : {}) })
    /** @type {string[]} */
    const notified = []
    w.ctx.browser.notifications.create = (/** @type {string} */ id) => notified.push(id)
    const asked = mullvad(w)
    await w.advance(30_000)
    assert.deepEqual(await w.message({ cmd: 'settingsOpened' }), { ok: true }, label)
    await slowly(w, 49 * HOUR)
    w.eval(`markHealth('${OTHER}', 'down', 'NS_ERROR_PROXY_CONNECTION_REFUSED')`)
    w.eval(`markHealth('${OTHER}', 'unchecked', '')`)
    await w.advance(30_000)
    assert.deepEqual(asked(), [0, 0], label)
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.relays.count, st.relays.ts, st.relays.offline, st.relays.notices], relayCache ? [1, relayCache.ts, [], []] : [0, 0, [], []], label)
    assert.deepEqual(notified, [], label)
    assert.ok(!w.logs.some((/** @type {string} */ l) => /relay refresh failed|no status messages/.test(l)), label)
    assert.deepEqual(w.store.relayCache, relayCache, label)
  }
})

test('the list is fetched when a page asks for it, and the status messages come with it', LIMIT, async () => {
  const w = world({ containers: { [ID]: TOR } })
  const asked = mullvad(w)
  await w.advance(30_000)
  assert.deepEqual(asked(), [0, 0])
  const first = await w.message({ cmd: 'getRelays' })
  assert.deepEqual([first.relays.length, first.ts], [1, w.now])
  assert.deepEqual(asked(), [1, 0])
  await w.advance(30_000)
  assert.deepEqual(asked(), [1, 1])
  assert.deepEqual((await w.message({ cmd: 'getState' })).relays.notices, ['Upgrading.'])
  assert.equal(w.store.relayCache.ts, first.ts)
  assert.equal((await w.message({ cmd: 'getRelays' })).ts, first.ts)
  await w.advance(30_000)
  assert.deepEqual(asked(), [1, 1], 'a list under a day old is answered from the stored copy')
  assert.equal((await w.message({ cmd: 'getRelays', force: true })).relays.length, 1)
  assert.deepEqual(asked(), [2, 2], 'Refresh fetches both and waits for both')
  await slowly(w, 49 * HOUR)
  assert.deepEqual(await w.message({ cmd: 'settingsOpened' }), { ok: true })
  assert.deepEqual(asked(), [2, 2], 'nothing since, with no container on Mullvad')
  assert.equal((await w.message({ cmd: 'getRelays' })).relays.length, 1)
  assert.deepEqual(asked(), [3, 2], 'asked for again once it is over a day old')
})

test('the first container put on Mullvad refreshes a list over a day old or absent, and leaves a newer one', LIMIT, async () => {
  for (const [label, relayCache, host, expected] of /** @type {[string, any, string, number[]][]} */ ([
    ['the tunnel exit, a list of 25 hours', listAged(25), 'mullvad-direct', [1, 1]],
    ['the tunnel exit, no list', undefined, 'mullvad-direct', [1, 1]],
    ['the tunnel exit, a list of 23 hours', listAged(23), 'mullvad-direct', [0, 0]],
    ['a server, a list of 25 hours', listAged(25), 'se-got-wg-001', [1, 1]],
    ['a server, a list of 23 hours', listAged(23), 'se-got-wg-001', [0, 0]]
  ])) {
    const w = world({ containers: { [OTHER]: TOR }, ...(relayCache ? { relayCache } : {}) })
    w.ctx.browser.dns.resolve = async () => ({ addresses: ['10.124.0.20'], isTRR: false })
    const asked = mullvad(w)
    await w.advance(30_000)
    assert.deepEqual(asked(), [0, 0], label)
    assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host }), { ok: true }, label)
    await w.advance(1000)
    assert.deepEqual(asked(), host === 'mullvad-direct' ? [0, 0] : [expected[0], 0], label)
    await w.advance(40_000)
    assert.deepEqual(asked(), expected, label)
    if (expected[0]) assert.equal(w.store.relayCache.ts > T0, true, label)
    else assert.deepEqual(w.store.relayCache, relayCache, label)
  }
})

test('the list is refreshed once a day while a container is on Mullvad, also across a restart within the day', LIMIT, async () => {
  const first = world({ containers: { [ID]: RELAY, [OTHER]: TOR }, relayCache: listAged(1) })
  const asked = mullvad(first)
  await first.advance(30_000)
  await slowly(first, 13 * HOUR)
  assert.deepEqual(asked(), [0, 0])

  const second = world({ ...first.store, relayCache: listAged(14) })
  const again = mullvad(second)
  await second.advance(30_000)
  assert.deepEqual(again(), [0, 0], 'not at the start, the list is 14 hours old')
  await slowly(second, 10 * HOUR - SLOW)
  assert.deepEqual(again(), [0, 0], 'not before the day is over')
  await slowly(second, 2 * SLOW)
  assert.deepEqual(again(), [1, 1], 'ten hours into a session that began with a list of 14 hours')
  const at = second.store.relayCache.ts
  assert.ok(at > T0 + 10 * HOUR - SLOW && at < T0 + 10 * HOUR + 2 * SLOW)
  await slowly(second, 24 * HOUR - 2 * SLOW)
  assert.deepEqual(again(), [1, 1])
  await slowly(second, 3 * SLOW)
  assert.deepEqual(again(), [2, 2], 'and a day after that')

  const third = world({ ...first.store, relayCache: listAged(30) })
  const late = mullvad(third)
  await third.advance(1)
  assert.deepEqual(late(), [0, 0])
  await third.advance(40_000)
  assert.deepEqual(late(), [1, 1], 'at the start, when Firefox was closed past the day')
  assert.ok(third.store.relayCache.ts > T0 && third.store.relayCache.ts <= T0 + 20_000)
})

test('a load that stops at the alarms still refreshes a list over a day old at the start', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY }, relayCache: listAged(25) }, [], (browser) => {
    browser.alarms.create = () => {
      throw new Error('no alarms here')
    }
  })
  const asked = mullvad(w)
  assert.match(w.loadError, /no alarms here/)
  await w.advance(40_000)
  assert.deepEqual(asked(), [1, 1])
  w.eval(`markHealth('${ID}', 'down', 'NS_ERROR_PROXY_CONNECTION_REFUSED')`)
  assert.equal(w.eval(`state.containers['${ID}'].health`), 'down')
})

test('the stored list is read before a refresh is decided on', LIMIT, async () => {
  let release = () => {}
  const held = new Promise((resolve) => {
    release = () => resolve(undefined)
  })
  const w = world({ containers: { [ID]: RELAY }, relayCache: listAged(1) }, [], (browser) => {
    const get = browser.storage.local.get
    browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
      if (keys === 'relayCache') await held
      return get(keys)
    }
  })
  w.eval('Math.random = () => 0')
  const asked = mullvad(w)
  assert.equal(w.loadError, '')
  await w.advance(5000)
  assert.deepEqual(asked(), [0, 0])
  release()
  await w.advance(5000)
  assert.deepEqual(asked(), [0, 0])
  assert.equal(w.eval('relayMemo.relays.length'), 1)
})

test('when the last container leaves Mullvad the fetching stops, and the stored list is kept', LIMIT, async () => {
  for (const leave of [{ cmd: 'unassign', cookieStoreId: ID }, { cmd: 'assign', cookieStoreId: ID, host: `custom:${EXIT.id}` }, { cmd: 'assign', cookieStoreId: ID, host: 'tor:tor' }]) {
    const label = JSON.stringify(leave)
    const w = world({ containers: { [ID]: TUNNEL, [OTHER]: TOR }, customExits: [EXIT], relayCache: listAged(25) })
    const asked = mullvad(w)
    await w.advance(40_000)
    assert.deepEqual(asked(), [1, 1], label)
    await slowly(w, 23 * HOUR)
    assert.equal((await w.message(leave)).ok, true, label)
    await slowly(w, 49 * HOUR)
    assert.deepEqual(await w.message({ cmd: 'settingsOpened' }), { ok: true }, label)
    await w.advance(40_000)
    assert.deepEqual(asked(), [1, 1], label)
    assert.equal(w.store.relayCache.relays.length, 1, label)
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.relays.count, st.relays.ts], [1, w.store.relayCache.ts], label)
    assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: 'firefox-container-3', host: 'mullvad-direct' }), { ok: true }, label)
    await w.advance(40_000)
    assert.deepEqual(asked(), [2, 2], `${label}, and it starts again with the next container`)
  }

  const w = world({ containers: { [ID]: TUNNEL }, relayCache: listAged(25) })
  const asked = mullvad(w)
  await w.advance(5000)
  assert.equal((await w.message({ cmd: 'unassign', cookieStoreId: ID })).ok, true)
  await w.advance(40_000)
  assert.deepEqual(asked(), [0, 0], 'it left while the refresh was waiting its turn')
})

test('a container counts as on Mullvad by the provider of its exit in the list in force, and by nothing else', LIMIT, async () => {
  const mullvadChecked = { ...EXIT, check: 'mullvad' }
  for (const [label, storage, expected] of /** @type {[string, Record<string, unknown>, number][]} */ ([
    ['a server stored by 1.0.10', { containers: { [ID]: RELAY } }, 1],
    ['a server', { containers: { [ID]: { ...RELAY, provider: 'mullvad' } } }, 1],
    ['the tunnel exit', { containers: { [ID]: TUNNEL } }, 1],
    ['the tunnel exit on private windows', { containers: { 'firefox-private': { ...TUNNEL, provider: 'mullvad' } } }, 1],
    ['a server among others', { containers: { [ID]: TOR, [OTHER]: ON_EXIT, 'firefox-container-3': RELAY2 }, customExits: [EXIT] }, 1],
    ['Tor', { containers: { [ID]: TOR } }, 0],
    ['a custom exit', { containers: { [ID]: ON_EXIT }, customExits: [EXIT] }, 0],
    ['a custom exit checked with Mullvad', { containers: { [ID]: { ...ON_EXIT, check: 'mullvad' } }, customExits: [mullvadChecked] }, 0],
    ['a Tor port with a server\'s names on it', { containers: { [ID]: { ...TOR, socksHost: RELAY.socksHost, city: 'Gothenburg' } } }, 0],
    ['a custom exit at a server\'s address', { containers: { [ID]: { ...ON_EXIT, ip: RELAY.ip, socksHost: RELAY.socksHost } }, customExits: [EXIT] }, 0],
    ['a Tor port stored under a server\'s name', { containers: { [ID]: { ...TOR, host: RELAY.host } } }, 0],
    ['the tunnel exit\'s name on a Tor port', { containers: { [ID]: { ...TOR, host: TUNNEL.host } } }, 0],
    ['an entry that is no exit', { containers: { [ID]: 'x' } }, 0],
    ['an empty entry', { containers: { [ID]: {} } }, 0],
    ['a server beside an empty entry', { containers: { [ID]: RELAY, [OTHER]: {} } }, 1],
    ['an entry that names Mullvad and has no address', { containers: { [ID]: { provider: 'mullvad', host: RELAY.host, socksHost: RELAY.socksHost } } }, 0],
    ['a server left by a container Firefox no longer lists', { containers: { 'firefox-container-99': RELAY } }, 1],
    ['no exits', { containers: {} }, 0],
    ['a list of exits that cannot be read', { containers: 'x' }, 0]
  ])) {
    const w = world({ ...storage, relayCache: listAged(25) })
    const asked = mullvad(w)
    await w.advance(40_000)
    await slowly(w, 2 * HOUR)
    assert.deepEqual(asked(), [expected, expected], label)
  }

  const gone = world({ containers: { [ID]: RELAY }, relayCache: listAged(23) })
  const asked = mullvad(gone)
  await gone.advance(1000)
  gone.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  await gone.advance(1000)
  await gone.set({ containers: { [ID]: RELAY } })
  await slowly(gone, 3 * HOUR)
  assert.deepEqual(asked(), [0, 0], 'a container on record as removed, its exit stored again')

  const blocked = world({ containers: { [ID]: RELAY }, relayCache: listAged(25) })
  const still = mullvad(blocked)
  const up = blocked.answer
  blocked.answer = (/** @type {{ url: string, via: string }} */ req) => req.url.startsWith('https://am.i.mullvad.net') ? { status: 200, body: JSON.stringify({ mullvad_exit_ip: false }) } : up(req)
  await blocked.advance(40_000)
  assert.equal(blocked.eval(`exitState(state.containers['${ID}']).open`), false)
  assert.deepEqual(still(), [1, 1], 'a blocked container is still on Mullvad')
})

test('while No container is on an exit that is not open the list is not asked for, and it is once the exit is', LIMIT, async () => {
  const w = world({ containers: { 'firefox-default': RELAY }, relayCache: listAged(25) })
  const asked = mullvad(w)
  const up = w.answer
  w.answer = (/** @type {{ url: string, via: string }} */ req) => req.url.startsWith('https://am.i.mullvad.net') ? { error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' } : up(req)
  await w.advance(40_000)
  await slowly(w, 2 * HOUR)
  assert.equal(w.eval('exitState(state.containers[\'firefox-default\']).open'), false)
  const lists = () => w.fetches.filter((/** @type {{ url: string }} */ f) => f.url === LIST_URL)
  assert.deepEqual(asked(), [1, 0], 'the one try a failing server makes, as before')
  assert.equal(lists()[0].gate, 'cancelled')
  w.answer = up
  await w.message({ cmd: 'probe', cookieStoreId: 'firefox-default' })
  assert.equal(w.eval('exitState(state.containers[\'firefox-default\']).open'), true)
  w.fire('alarm', { name: 'slow' })
  await w.advance(15_000)
  assert.deepEqual(asked(), [2, 0])
  assert.deepEqual([lists()[1].via, lists()[1].gate], [`${RELAY.ip}:1080`, 'allowed'])
  await w.advance(40_000)
  assert.deepEqual(asked(), [2, 1])
})

test('a list that does not load is asked for again an hour later, and a page that asks is not held to that', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY }, relayCache: listAged(25) })
  const asked = mullvad(w, () => ({ status: 503, body: '' }))
  await w.advance(40_000)
  assert.deepEqual(asked(), [1, 0])
  await slowly(w, 5 * SLOW)
  assert.deepEqual(asked(), [1, 0])
  await slowly(w, 2 * SLOW)
  assert.deepEqual(asked(), [2, 0])
  await slowly(w, 6 * SLOW)
  assert.deepEqual(asked(), [3, 0])
  assert.equal(w.store.relayCache.ts, listAged(25).ts)
  assert.equal((await w.message({ cmd: 'getRelays' })).relays.length, 1)
  assert.deepEqual(asked(), [4, 0])
  w.eval(`markHealth('${ID}', 'down', 'NS_ERROR_PROXY_CONNECTION_REFUSED')`)
  await w.advance(1000)
  assert.deepEqual(asked(), [5, 0], 'a failing server asks at once, whatever the daily try did')
  await slowly(w, 6 * SLOW)
  assert.deepEqual(asked(), [5, 0], 'and the daily try waits out the hour after that one too, past its own')
  await slowly(w, SLOW)
  assert.deepEqual(asked(), [6, 0])
})

test('the status messages do not follow a list the background fetched once the last container has left', LIMIT, async () => {
  for (const how of ['daily', 'failing']) {
    const w = world({ containers: { [ID]: RELAY, [OTHER]: TOR }, relayCache: listAged(how === 'daily' ? 25 : 5) })
    let arrive = () => {}
    const held = new Promise((resolve) => {
      arrive = () => resolve({ status: 200, body: API_LIST })
    })
    const asked = mullvad(w, () => held)
    await w.advance(how === 'daily' ? 15_000 : 1000)
    if (how === 'failing') w.eval(`markHealth('${ID}', 'down', 'NS_ERROR_PROXY_CONNECTION_REFUSED')`)
    await w.advance(100)
    assert.deepEqual(asked(), [1, 0], how)
    assert.equal((await w.message({ cmd: 'unassign', cookieStoreId: ID })).ok, true, how)
    arrive()
    await w.advance(60_000)
    assert.deepEqual(asked(), [1, 0], how)
    assert.ok(w.store.relayCache.ts > T0, how)
  }
  const w = world({ containers: { [ID]: RELAY }, relayCache: listAged(25) })
  const asked = mullvad(w)
  await w.advance(12_000)
  assert.deepEqual(asked(), [1, 0])
  assert.equal((await w.message({ cmd: 'unassign', cookieStoreId: ID })).ok, true)
  await w.advance(60_000)
  assert.deepEqual(asked(), [1, 0], 'it left between the list and its status messages')
})

test('a list dated ahead of the clock is due, for the daily refresh and for a page that asks', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY }, relayCache: listAged(25) })
  const asked = mullvad(w)
  await w.advance(40_000)
  assert.deepEqual(asked(), [1, 1])
  w.lag = 30 * 24 * HOUR
  assert.ok(w.eval('relayMemo.ts > Date.now()'))
  await slowly(w, 2 * SLOW)
  assert.deepEqual(asked(), [2, 2], 'the clock was set back a month while Firefox ran')
  assert.ok(w.eval('relayMemo.ts <= Date.now()'))
  w.lag = 60 * 24 * HOUR
  assert.equal((await w.message({ cmd: 'getRelays' })).relays.length, 1)
  assert.deepEqual(asked(), [3, 2])
})

test('DNS-over-HTTPS is looked for under a name that is not Mullvad\'s while no container is on Mullvad', LIMIT, async () => {
  const PLAIN = 'firefox.settings.services.mozilla.com'
  const MULLVAD = 'am.i.mullvad.net'
  for (const [label, storage, expected] of /** @type {[string, Record<string, unknown>, string][]} */ ([
    ['no exits', {}, PLAIN],
    ['Tor and a custom exit', { containers: { [ID]: TOR, [OTHER]: ON_EXIT }, customExits: [EXIT] }, PLAIN],
    ['a custom exit checked with Mullvad', { containers: { [ID]: { ...ON_EXIT, check: 'mullvad' } }, customExits: [{ ...EXIT, check: 'mullvad' }] }, PLAIN],
    ['a server', { containers: { [ID]: RELAY, [OTHER]: TOR } }, MULLVAD],
    ['the tunnel exit', { containers: { 'firefox-private': TUNNEL } }, MULLVAD]
  ])) {
    const w = world({ ...storage, prefsAck: true, relayCache: listAged(1) })
    /** @type {string[]} */
    const names = []
    /** @type {string[]} */
    const notified = []
    let trr = false
    w.ctx.browser.dns.resolve = async (/** @type {string} */ name) => {
      names.push(name)
      return { addresses: ['192.0.2.1'], isTRR: trr }
    }
    w.ctx.browser.notifications.create = (/** @type {string} */ id) => notified.push(id)
    mullvad(w)
    await w.advance(30_000)
    await slowly(w, 3 * SLOW)
    await w.set({ strict: false })
    await w.advance(1000)
    assert.ok(names.length >= 5, label)
    assert.deepEqual([...new Set(names)], [expected], label)
    assert.deepEqual([(await w.message({ cmd: 'getState' })).dohActive, w.store.prefsAck, notified], [false, true, []], label)
    trr = true
    await slowly(w, SLOW)
    assert.deepEqual([(await w.message({ cmd: 'getState' })).dohActive, w.store.prefsAck, notified], [true, false, ['bulkhead-doh']], label)
    trr = false
    await slowly(w, SLOW)
    assert.equal((await w.message({ cmd: 'getState' })).dohActive, false, label)
    assert.deepEqual([...new Set(names)], [expected], label)
  }

  const w = world({ containers: { [ID]: TOR } })
  /** @type {string[]} */
  const names = []
  w.ctx.browser.dns.resolve = async (/** @type {string} */ name) => {
    names.push(name)
    return { addresses: ['10.124.0.20'], isTRR: false }
  }
  mullvad(w)
  await w.advance(1000)
  const joined = names.length
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: OTHER, host: 'mullvad-direct' }), { ok: true })
  await slowly(w, 2 * SLOW)
  assert.deepEqual([...new Set(names.slice(0, joined))], [PLAIN])
  assert.deepEqual([...new Set(names.slice(joined))], [MULLVAD], 'from the settings read that put a container on Mullvad')
  const left = names.length
  assert.equal((await w.message({ cmd: 'unassign', cookieStoreId: OTHER })).ok, true)
  await slowly(w, 2 * SLOW)
  assert.deepEqual([...new Set(names.slice(left))], [PLAIN])
})

test('an answer made only of unspecified or loopback addresses says nothing about DNS-over-HTTPS', LIMIT, async () => {
  const w = await started({})
  const seen = w.eval('dohSeen')
  for (const [answer, verdict] of /** @type {[Record<string, unknown>, boolean | undefined][]} */ ([
    [{ isTRR: true, addresses: ['192.0.2.1'] }, true],
    [{ isTRR: 'true', addresses: ['192.0.2.1'] }, true],
    [{ isTRR: true, addresses: ['127.0.0.1'] }, true],
    [{ isTRR: true, addresses: ['0.0.0.0', '::'] }, true],
    [{ isTRR: true, addresses: [] }, true],
    [{ isTRR: true }, true],
    [{ isTRR: false, addresses: ['192.0.2.1'] }, false],
    [{ isTRR: 'false', addresses: ['192.0.2.1'] }, false],
    [{ isTRR: 1, addresses: ['192.0.2.1'] }, false],
    [{ addresses: ['192.0.2.1'] }, false],
    [{ isTRR: false, addresses: [] }, false],
    [{ isTRR: false }, false],
    [{}, false],
    [{ isTRR: false, addresses: '127.0.0.1' }, false],
    [{ isTRR: false, addresses: null }, false],
    ...['0.0.0.0', '::', '127.0.0.1', '127.0.0.53', '127.1.2.3', '127.255.255.254', '::1', '::ffff:0.0.0.0', '::ffff:127.0.0.1', '::ffff:127.9.9.9', '::FFFF:127.0.0.1', '::ffff:7f00:1', '::ffff:0:0', '0:0:0:0:0:0:0:0', '0:0:0:0:0:0:0:1', '0:0:0:0:0:ffff:7f00:1']
      .map(a => /** @type {[Record<string, unknown>, undefined]} */ ([{ isTRR: false, addresses: [a] }, undefined])),
    [{ isTRR: false, addresses: ['0.0.0.0', '::'] }, undefined],
    [{ isTRR: false, addresses: ['127.0.0.1', '::1'] }, undefined],
    [{ isTRR: 'false', addresses: ['::1', '::ffff:127.0.0.1', '0.0.0.0'] }, undefined],
    [{ addresses: ['127.0.0.1'] }, undefined],
    ...['192.0.2.1', '128.0.0.1', '126.255.255.255', '0.0.0.1', '1.0.0.0', '10.0.0.127', '1.127.0.0', '1127.0.0.1', '1.127.0.0.1', '::2', '1::', '1::1', 'fe80::1', '2001:db8::1', '::ffff:128.0.0.1', '::ffff:126.0.0.1', '::ffff:0.0.0.1', '::ffff:1.0.0.0', '::ffff:10.0.0.127', '::ffff:10.127.0.1', '::ffff:8000:1', '::ffff:0:1', '::ffff:1:0', '::fffe:7f00:1', '64:ff9b::7f00:1', '::7f00:1', '127.0.0.1.example.org', 'localhost', '127.0.0.1/8', '127.0.0', '', ' 127.0.0.1', '[::1]', '::1%lo', '::1]/[::', '::1]#', '::]?[::1']
      .flatMap(a => /** @type {[Record<string, unknown>, boolean][]} */ ([[{ isTRR: false, addresses: [a] }, false], [{ isTRR: false, addresses: ['127.0.0.1', a, '::1'] }, false]])),
    [{ isTRR: false, addresses: ['0.0.0.0', 7] }, false],
    [{ isTRR: false, addresses: [null] }, false],
    [{ isTRR: false, addresses: [['127.0.0.1']] }, false]
  ])) assert.equal(seen(answer), verdict, JSON.stringify(answer))
})

test('a lookup answered with an address that goes nowhere is followed by one for a second name, and nothing is concluded from two of them', LIMIT, async () => {
  const PLAIN = 'firefox.settings.services.mozilla.com'
  const MULLVAD = 'am.i.mullvad.net'
  const SECOND = 'example.org'
  const REAL = { addresses: ['192.0.2.1'], isTRR: false }
  const REAL_DOH = { addresses: ['192.0.2.1'], isTRR: true }
  const HOSTS = { addresses: ['0.0.0.0'], isTRR: false }
  const FAILS = new Error('NS_ERROR_UNKNOWN_HOST')
  for (const [label, storage, first] of /** @type {[string, Record<string, unknown>, string][]} */ ([
    ['only Tor', { containers: { [ID]: TOR } }, PLAIN],
    ['no exits', {}, PLAIN],
    ['a server', { containers: { [ID]: RELAY, [OTHER]: TOR } }, MULLVAD]
  ])) {
    const w = world({ ...storage, prefsAck: true, relayCache: listAged(1) })
    /** @type {string[]} */
    let names = []
    /** @type {string[]} */
    const notified = []
    /** @type {Record<string, unknown>} */
    let answers = { [first]: REAL, [SECOND]: REAL }
    w.ctx.browser.dns.resolve = async (/** @type {string} */ name, /** @type {string[]} */ flags) => {
      names.push(name)
      assert.deepEqual([...flags], ['bypass_cache'], label)
      if (answers[name] instanceof Error) throw answers[name]
      return answers[name]
    }
    w.ctx.browser.notifications.create = (/** @type {string} */ id) => notified.push(id)
    mullvad(w)
    await w.advance(30_000)
    /** @param {unknown} one @param {unknown} two @param {'alarm' | 'call'} [by] */
    const check = async (one, two, by = 'call') => {
      answers = { [first]: one, [SECOND]: two }
      names = []
      if (by === 'alarm') w.fire('alarm', { name: 'slow' })
      else await w.eval('checkDoh()')
      await w.advance(1000)
      return [names, (await w.message({ cmd: 'getState' })).dohActive, w.store.prefsAck, notified.length]
    }
    const say = (/** @type {string} */ what) => `${label}: ${what}`

    assert.deepEqual(await check(REAL, REAL_DOH, 'alarm'), [[first], false, true, 0], say('one lookup at an alarm'))
    assert.deepEqual(await check(REAL, REAL_DOH), [[first], false, true, 0], say('a real address is believed, and the second name is not asked'))
    assert.deepEqual(await check({ addresses: [], isTRR: false }, REAL_DOH), [[first], false, true, 0], say('an empty answer means what it did'))
    assert.deepEqual(await check(FAILS, REAL_DOH), [[first], false, true, 0], say('a lookup that fails means what it did'))
    assert.deepEqual(await check({ addresses: ['127.0.0.1', '192.0.2.1'], isTRR: false }, REAL_DOH), [[first], false, true, 0], say('one real address among loopbacks'))

    assert.deepEqual(await check(HOSTS, HOSTS), [[first, SECOND], false, true, 0], say('never known, and still not'))
    assert.deepEqual(await check(HOSTS, FAILS), [[first, SECOND], false, true, 0], say('never known, the second failing'))

    assert.deepEqual(await check(HOSTS, REAL_DOH, 'alarm'), [[first, SECOND], true, false, 1], say('seen through the second name'))
    assert.deepEqual(await check({ addresses: ['::1', '127.0.0.1'], isTRR: false }, { addresses: ['::', '0.0.0.0'], isTRR: false }), [[first, SECOND], true, false, 1], say('known on, and two answers that say nothing leave it on'))
    assert.deepEqual(await check(HOSTS, FAILS), [[first, SECOND], true, false, 1], say('known on, the second failing'))
    assert.deepEqual(await check(HOSTS, { isTRR: false }), [[first, SECOND], false, false, 1], say('off by a second answer that holds no address'))
    assert.deepEqual(await check({ addresses: ['127.0.0.1'], isTRR: true }, REAL), [[first], true, false, 2], say('a loopback answer that came over DNS-over-HTTPS'))
    assert.deepEqual(await check(HOSTS, REAL), [[first, SECOND], false, false, 2], say('off through the second name'))
    assert.deepEqual(await check(HOSTS, { addresses: ['127.0.0.1'], isTRR: 'true' }), [[first, SECOND], true, false, 3], say('on again, by a second answer that is itself loopback'))
    assert.deepEqual(await check(REAL, REAL_DOH), [[first], false, false, 3], say('the first name decides when it can'))
  }

  const w = world({ containers: { [ID]: TOR, [OTHER]: ON_EXIT }, customExits: [EXIT] })
  /** @type {string[]} */
  const names = []
  w.ctx.browser.dns.resolve = async (/** @type {string} */ name) => {
    names.push(name)
    return HOSTS
  }
  mullvad(w)
  await w.advance(30_000)
  await slowly(w, 3 * SLOW)
  await w.set({ strict: false })
  await w.advance(1000)
  assert.ok(names.length >= 10)
  assert.deepEqual([...new Set(names)], [PLAIN, SECOND])
  assert.deepEqual(names.filter((_, i) => i % 2 === 0).every(n => n === PLAIN), true)
})

test('a server that fails refreshes a list over an hour old at once, whatever the daily refresh last did', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY }, relayCache: listAged(5) })
  const asked = mullvad(w)
  await w.advance(30_000)
  await slowly(w, 3 * SLOW)
  assert.deepEqual(asked(), [0, 0])
  w.eval(`markHealth('${ID}', 'down', 'NS_ERROR_PROXY_CONNECTION_REFUSED')`)
  await w.advance(100)
  assert.deepEqual(asked(), [1, 0])
  await w.advance(40_000)
  assert.deepEqual(asked(), [1, 1])
})

test('Settings asks for the status messages once a session, and only while a container is on Mullvad', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY, [OTHER]: TOR }, relayCache: listAged(1) })
  const asked = mullvad(w)
  await w.advance(30_000)
  assert.deepEqual(asked(), [0, 0])
  assert.deepEqual(await w.message({ cmd: 'settingsOpened' }), { ok: true })
  assert.deepEqual(asked(), [0, 1])
  assert.deepEqual((await w.message({ cmd: 'getState' })).relays.notices, ['Upgrading.'])
  assert.deepEqual(await w.message({ cmd: 'settingsOpened' }), { ok: true })
  assert.deepEqual(asked(), [0, 1])
})

test('a server that left the list is still warned about and refused, and only for a container on Mullvad', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY2, [OTHER]: { ...TOR, host: 'se-sto-wg-001' } }, relayCache: listAged(25) })
  /** @type {string[]} */
  const notified = []
  w.ctx.browser.notifications.create = (/** @type {string} */ id) => notified.push(id)
  const asked = mullvad(w)
  await w.advance(40_000)
  assert.deepEqual(asked(), [1, 1])
  const st = await w.message({ cmd: 'getState' })
  assert.deepEqual(st.relays.offline.map((/** @type {{ cookieStoreId: string, host: string, listed: boolean }} */ o) => [o.cookieStoreId, o.host, o.listed]), [[ID, 'se-sto-wg-001', false]])
  assert.deepEqual(notified, ['bulkhead-offline-se-sto-wg-001'])
  const out = await w.message({ cmd: 'assign', cookieStoreId: 'firefox-container-3', host: 'se-sto-wg-001' })
  assert.deepEqual(out, { ok: false, error: 'Unknown server se-sto-wg-001.' })
  assert.deepEqual(asked(), [1, 1])
})

test('the settings page is sent to a place from a fixed list, kept in memory and taken once', LIMIT, async () => {
  const added = { id: 'aaaaaaaaaaaa', port: 9060, label: 'second', check: 'local' }
  const w = await started({ customExits: [EXIT], torPorts: [{ id: 'tor', check: 'local' }, added] })
  const popup = { id: 'bulkhead@test', url: `${BASE}popup/popup.html` }
  const blocked = { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?reason=proxy-down`, tab: { id: 4, cookieStoreId: ID } }
  const places = ['tor-add', 'custom', 'damaged', 'checks:tor:tor', 'checks:tor:browser', `checks:tor:${added.id}`, `checks:custom:${EXIT.id}`]
  const before = JSON.stringify(w.store)
  for (const at of places) {
    assert.deepEqual(await w.message({ cmd: 'openSettings', at }, popup), { ok: true }, at)
    assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }, popup), { at: '' }, at)
    assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }, blocked), { ok: false, error: 'refused' }, at)
    assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }, { ...SETTINGS, url: `${SETTINGS.url}x` }), { ok: false, error: 'refused' }, at)
    assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }), { at }, at)
    assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }), { at: '' }, at)
  }
  assert.equal(w.opened, places.length)
  assert.deepEqual(w.sent, places.map(() => ({ cmd: 'settingsTarget' })))

  const refused = [undefined, null, '', 7, true, {}, ['custom'], { at: 'custom' }, 'Custom', 'custom ', ' custom', 'tor', 'checks', 'checks:', 'checks:tor', 'checks:tor:', 'checks:tor:nope', 'checks:tor:bbbbbbbbbbbb', 'checks:tor:9050',
    'checks:custom:', 'checks:custom:000000000000', `checks:custom:${EXIT.id}x`, `checks:custom:${EXIT.id}:x`, 'checks:mullvad:tor', `checks:${EXIT.id}`, '__proto__', 'constructor', 'toString',
    'tor-add#x', 'custom?x=1', 'https://example.com/', 'javascript:alert(1)', `checks:tor:${'a'.repeat(5000)}`]
  for (const at of refused) {
    assert.deepEqual(await w.message({ cmd: 'openSettings', at }, popup), { ok: false, error: 'bad place' }, String(at).slice(0, 40))
  }
  assert.equal(w.opened, places.length)
  assert.equal(w.sent.length, places.length)
  assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }), { at: '' })

  await w.message({ cmd: 'openSettings', at: 'custom' }, popup)
  await w.message({ cmd: 'openSettings', at: 'tor-add' }, popup)
  await w.message({ cmd: 'openSettings', at: 'nowhere' }, popup)
  assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }), { at: 'tor-add' })
  await w.message({ cmd: 'openSettings', at: 'custom' }, popup)
  await w.advance(60_000)
  assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }), { at: '' })

  await w.message({ cmd: 'customDelete', id: EXIT.id })
  await w.message({ cmd: 'removeTorPort', id: added.id })
  await w.advance(20)
  assert.deepEqual(await w.message({ cmd: 'openSettings', at: `checks:custom:${EXIT.id}` }, popup), { ok: false, error: 'bad place' })
  assert.deepEqual(await w.message({ cmd: 'openSettings', at: `checks:tor:${added.id}` }, popup), { ok: false, error: 'bad place' })

  assert.equal(JSON.stringify({ ...w.store, customExits: [EXIT], torPorts: JSON.parse(before).torPorts }), before)
  assert.deepEqual(await w.message({ cmd: 'openSettings', at: 'custom' }, { id: 'other@example', url: 'moz-extension://other/page.html' }), { ok: false, error: 'refused' })
  assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }, { id: 'bulkhead@test', url: 'https://example.com/options/options.html' }), { ok: false, error: 'refused' })
  assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }), { at: '' })
})

test('a refused exit says which box it is about, and what was wrong with an address of the user\'s own', LIMIT, async () => {
  const w = await started({ customExits: [{ ...EXIT, username: 'me', password: 'secret' }] })
  const save = (/** @type {object} */ exit) => w.message({ cmd: 'customSave', exit: { host: '203.0.113.6', port: 1080, check: 'mullvad', ...exit } })
  /** @param {any} out */
  const where = out => [out.ok, out.field, out.code]
  assert.deepEqual(where(await save({ host: '' })), [false, 'host', undefined])
  assert.deepEqual(where(await save({ host: 'two words' })), [false, 'host', undefined])
  assert.deepEqual(where(await save({ port: 0 })), [false, 'port', undefined])
  assert.deepEqual(where(await save({ port: '1080' })), [false, 'port', undefined])
  assert.deepEqual(where(await save({ password: 'p' })), [false, 'user', undefined])
  assert.deepEqual(where(await save({ check: undefined })), [false, 'check', undefined])
  assert.deepEqual(where(await save({ check: 'local' })), [false, 'check', undefined])
  const own = (/** @type {object} */ o) => save({ check: 'own', own: { url: 'https://check.example/ip', rule: 'ip', ...o } })
  assert.deepEqual(where(await own({ url: 'http://check.example/' })), [false, 'url', 'scheme'])
  assert.deepEqual(where(await own({ url: 'https://me@check.example/' })), [false, 'url', 'scheme'])
  assert.deepEqual(where(await own({ url: 'https://127.0.0.1/' })), [false, 'url', 'local'])
  assert.deepEqual(where(await own({ url: `https://check.example/${'a'.repeat(300)}` })), [false, 'url', 'long'])
  assert.deepEqual(where(await own({ rule: 'json', field: ' ' })), [false, 'field', undefined])
  for (const rule of ['ip', 'json']) assert.deepEqual(where(await own({ url: 'http://example.i2p/', rule })), [false, 'rule', undefined])
  assert.deepEqual(where(await own({ url: 'http://example.i2p/', rule: 'weird' })), [false, undefined, undefined])
  assert.deepEqual(where(await own({ rule: 'weird' })), [false, undefined, undefined])
  const changed = await save({ id: EXIT.id, username: 'you' })
  assert.deepEqual([changed.ok, changed.field], [false, 'pass'])
  assert.equal(fmt.refusal(changed, ''), changed.error)
  const set = (/** @type {object} */ o) => w.message({ cmd: 'setCheck', target: `custom:${EXIT.id}`, check: 'own', own: { url: 'https://check.example/ip', rule: 'ip', ...o } })
  assert.deepEqual(where(await set({ url: 'ftp://check.example/' })), [false, 'url', 'scheme'])
  assert.deepEqual(where(await set({ url: 'https://box.localhost/' })), [false, 'url', 'local'])
  assert.deepEqual(where(await set({ rule: 'json', field: '' })), [false, 'field', undefined])
  assert.deepEqual(w.store.customExits, [{ ...EXIT, username: 'me', password: 'secret' }])
  assert.deepEqual(await set({}), { ok: true })
})

test('an exit saved with no name takes its host as its name', LIMIT, async () => {
  const w = await started({})
  const added = await w.message({ cmd: 'customSave', exit: { host: '203.0.113.6', port: 1080, check: 'off' } })
  assert.equal(added.ok, true)
  assert.equal(w.store.customExits[0].label, '203.0.113.6')
  await w.message({ cmd: 'customSave', exit: { id: added.id, label: '  ', host: 'box.example', port: 1081 } })
  assert.deepEqual([w.store.customExits[0].label, w.store.customExits[0].port], ['box.example', 1081])
  await w.message({ cmd: 'customSave', exit: { id: added.id, label: ' mine ', host: 'box.example', port: 1081 } })
  assert.equal(w.store.customExits[0].label, 'mine')
})

test('an exit in use is not deleted, and the refusal names who is on it', LIMIT, async () => {
  const w = await started({ customExits: [EXIT], containers: { [ID]: ON_EXIT } })
  const one = await w.message({ cmd: 'customDelete', id: EXIT.id })
  assert.equal(one.ok, false)
  assert.ok(one.error.startsWith(`${ID} `) && !one.error.includes(OTHER), one.error)
  await w.set({ containers: { [ID]: ON_EXIT, [OTHER]: ON_EXIT } })
  await w.advance(20)
  const two = await w.message({ cmd: 'customDelete', id: EXIT.id })
  assert.equal(two.ok, false)
  assert.ok(two.error.startsWith(`${ID} and ${OTHER} `), two.error)
  assert.deepEqual(w.store.customExits, [EXIT])
  assert.deepEqual(Object.keys(w.store.containers), [ID, OTHER])
  await w.set({ containers: {} })
  await w.advance(20)
  assert.deepEqual(await w.message({ cmd: 'customDelete', id: EXIT.id }), { ok: true })
})

test('a Tor port added with no name is labelled by its port', LIMIT, async () => {
  const w = await started({})
  const bare = await w.message({ cmd: 'addTorPort', port: 9060, check: 'local' })
  const blank = await w.message({ cmd: 'addTorPort', port: 9061, label: '   ', check: 'torproject' })
  const second = await w.message({ cmd: 'addTorPort', port: 9062, label: ' second Tor ', check: 'local' })
  assert.deepEqual([bare.ok, blank.ok, second.ok], [true, true, true])
  assert.deepEqual(w.store.torPorts.slice(2).map((/** @type {{ label: string }} */ p) => p.label), ['port 9060', 'port 9061', 'second Tor'])
  for (const check of [undefined, null, '', 'off', 'own', 7]) {
    assert.deepEqual(await w.message({ cmd: 'addTorPort', port: 9063, check }), { ok: false, error: 'bad check' }, String(check))
  }
  assert.equal(w.store.torPorts.length, 5)
})

test('a login that SOCKS could not carry as typed is refused when the exit is saved', LIMIT, async () => {
  const w = await started({})
  const save = (/** @type {object} */ exit) => w.message({ cmd: 'customSave', exit: { host: '203.0.113.6', port: 1080, check: 'off', ...exit } })
  /** @param {any} out */
  const where = out => [out.ok, out.field, out.code]
  // 255 bytes, not characters
  assert.deepEqual(where(await save({ username: 'n'.repeat(256), password: 'p' })), [false, 'user', 'long'])
  assert.deepEqual(where(await save({ username: 'é'.repeat(128), password: 'p' })), [false, 'user', 'long'])
  assert.deepEqual(where(await save({ username: `${'n'.repeat(252)}\u{1F600}`, password: 'p' })), [false, 'user', 'long'])
  assert.deepEqual(where(await save({ username: 'me', password: 'é'.repeat(128) })), [false, 'pass', 'long'])
  for (const half of ['a\uD800b', '\uDC00', 'ab\uD83D']) {
    assert.deepEqual(where(await save({ username: half, password: 'p' })), [false, 'user', 'broken'], JSON.stringify(half))
    assert.deepEqual(where(await save({ username: 'me', password: half })), [false, 'pass', 'broken'], JSON.stringify(half))
  }
  assert.equal(w.store.customExits, undefined)
  const fits = [`${'n'.repeat(251)}\u{1F600}`, 'é'.repeat(127), 'usér-ā', 'n'.repeat(255)]
  for (const username of fits) assert.equal((await save({ username, password: username })).ok, true, username.slice(-4))
  assert.deepEqual(w.store.customExits.map((/** @type {{ username: string, password: string }} */ x) => [x.username, x.password]), fits.map(f => [f, f]))
})

test('a stopped container on Tor is checked on a login that nothing on its port has been handed', LIMIT, async () => {
  const w = world({ containers: { [ID]: { ...TOR, check: 'torproject' } }, torPorts: [{ id: 'tor', check: 'torproject' }] })
  /** @type {Set<string>} */
  const handed = new Set()
  let tor = false
  w.answer = ({ url }) => {
    if (url.startsWith('http://127.0.0.1')) return { status: 501, statusText: 'Tor is not an HTTP Proxy' }
    return tor ? { status: 200, body: JSON.stringify({ IsTor: true, IP: '203.0.113.9' }) } : { status: 200, body: 'not tor at all' }
  }
  const health = () => w.eval(`state.containers['${ID}'].health`)
  const sent = () => w.fetches.filter((/** @type {{ url: string }} */ f) => f.url.includes('check.torproject.org')).map((/** @type {{ password: string }} */ f) => f.password)
  const press = async () => {
    const done = w.message({ cmd: 'probe', cookieStoreId: ID })
    await w.advance(500)
    await done
  }
  await w.advance(500)
  assert.equal(health(), 'checkfail')
  const reader = async () => (await w.route(w.request({ type: 'xmlhttprequest' })))[0].password
  handed.add(await reader())
  await press()
  assert.equal(health(), 'checkfail')
  handed.add(await reader())
  for (const pw of sent()) handed.add(pw)
  assert.equal(sent().length, 2)
  assert.notEqual(sent()[0], sent()[1])
  tor = true
  await press()
  assert.equal(health(), 'up')
  const opened = sent()[2]
  assert.ok(/^[0-9a-f]{32}$/.test(opened) && !handed.has(opened))
  assert.equal(await reader(), opened)
  await press()
  assert.equal(sent()[3], opened)
})

/** @param {any} own @param {object} [more] */
const ownExit = (own, more) => ({ ...EXIT, check: 'own', own, ...more })
const healthOf = (/** @type {any} */ w) => w.eval(`state.containers['${ID}'].health`)

test('a check that passes on any 2xx answer goes by the status and leaves the body unread', LIMIT, async () => {
  const site = 'https://check.example/'
  for (const [own, status, expected, left] of /** @type {[object, number, string, boolean][]} */ ([
    [{ url: site, rule: '2xx', field: '' }, 200, 'reachable', true],
    [{ url: site, rule: '2xx', field: '' }, 503, 'checkfail', true],
    [{ url: site, rule: 'ip', field: '' }, 200, 'checkfail', false],
    [{ url: site, rule: 'json', field: 'ip' }, 200, 'checkfail', false]
  ])) {
    const w = world({ containers: { [ID]: { ...ON_EXIT, check: 'own', own } }, customExits: [ownExit(own)] })
    let pulled = 0
    let cancelled = false
    w.answer = () => ({ status, body: new ReadableStream({
      pull (c) {
        // a page of 20 KB
        if (++pulled > 5) c.close()
        else c.enqueue(new Uint8Array(4096).fill(32))
      },
      cancel () {
        cancelled = true
      }
    }, { highWaterMark: 0 }) })
    await w.advance(1000)
    const at = JSON.stringify([own, status])
    assert.equal(healthOf(w), expected, at)
    assert.equal(cancelled, true, at)
    assert.equal(pulled === 0, left, at)
  }
})

const ONION = `http://${'a2b3c4d5'.repeat(7)}.onion/`
const plain = (/** @type {string} */ url) => ({ url, rule: '2xx', field: '' })
const SILENT = { error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_NET_TIMEOUT' }

test('a custom exit takes an http address inside I2P or Tor, and 1.1.1\'s addresses read as they did', LIMIT, async () => {
  const w = await started({ customExits: [EXIT], containers: { [ID]: ON_EXIT } })
  w.answer = () => ({ status: 200, body: '' })
  for (const url of ['http://example.i2p/', ONION]) {
    assert.deepEqual(await w.message({ cmd: 'setCheck', target: `custom:${EXIT.id}`, check: 'own', own: { url, rule: '2xx' } }), { ok: true })
    await w.advance(20_000)
    assert.deepEqual(w.store.customExits, [ownExit(plain(url))])
    assert.deepEqual(w.store.containers[ID].own, plain(url))
    assert.equal(healthOf(w), 'reachable')
  }
  const added = await w.message({ cmd: 'customSave', exit: { host: '203.0.113.6', port: 1080, check: 'own', own: plain('http://example.i2p/') } })
  assert.equal(added.ok, true)
  for (const own of [{ url: 'https://check.example/ip', rule: 'ip', field: '' }, { url: 'https://example.i2p/', rule: 'json', field: 'ip' }, { url: `https${ONION.slice(4)}`, rule: '2xx', field: '' }]) {
    const old = await started({ customExits: [ownExit(own)], containers: { [ID]: { ...ON_EXIT, check: 'own', own } } })
    assert.deepEqual(JSON.parse(JSON.stringify(old.eval(`state.containers['${ID}'].own`))), own)
    assert.ok(!old.logs.some((/** @type {string} */ l) => l.includes('differs from its exit')))
  }
})

test('a Tor port takes an address of the user\'s own and gives it up with the check', LIMIT, async () => {
  const w = await started({ containers: { [ID]: TOR, [OTHER]: { ...TOR, host: 'tor:browser', port: 9150 } } })
  w.answer = () => SILENT
  const set = (/** @type {string} */ check, /** @type {object} */ own) => w.message({ cmd: 'setCheck', target: 'tor:tor', check, own })
  const refused = async (/** @type {object} */ own) => {
    const out = await set('own', { rule: '2xx', ...own })
    return [out.ok, out.field, out.code, out.error]
  }
  assert.deepEqual(await refused({ url: 'http://example.i2p/' }), [false, 'url', 'i2p', 'Tor cannot open .i2p addresses.'])
  assert.deepEqual(await refused({ url: 'https://example.i2p/' }), [false, 'url', 'i2p', 'Tor cannot open .i2p addresses.'])
  assert.deepEqual(await refused({ url: 'http://check.example/' }), [false, 'url', 'scheme', 'Use an address that starts with https:// and has no username in it.'])
  assert.deepEqual(await refused({ url: ONION.replace('a2', '') }), [false, 'url', 'name', 'This is not a full .i2p or .onion address. An onion address has 56 characters before .onion.'])
  assert.deepEqual(await refused({ url: ONION, rule: 'ip' }), [false, 'rule', undefined, 'With http://, choose "Any 2xx answer".'])
  assert.equal(w.store.torPorts, undefined)
  assert.equal(healthOf(w), 'unchecked')

  assert.deepEqual(await set('own', { url: ONION, rule: '2xx' }), { ok: true })
  await w.advance(100)
  // the port is blocked until the address has answered
  assert.deepEqual(JSON.parse(JSON.stringify(w.eval(`exitState(state.containers['${ID}'])`))), { open: false, reason: 'tor-checking' })
  await w.advance(10_000)
  assert.equal(healthOf(w), 'checkfail')
  assert.equal(w.fetches.filter((/** @type {any} */ f) => f.url.startsWith(ONION)).length, 2)
  assert.deepEqual(w.store.torPorts, [{ id: 'tor', check: 'own', own: plain(ONION) }, { id: 'browser', check: 'local' }])
  assert.deepEqual([w.store.containers[ID].check, w.store.containers[ID].own, w.store.containers[OTHER].check, w.store.containers[OTHER].own], ['own', plain(ONION), 'local', undefined])
  await w.advance(30 * 60_000)
  assert.equal(w.fetches.filter((/** @type {any} */ f) => f.url.startsWith(ONION)).length, 2)

  w.answer = (/** @type {any} */ { url }) => url.startsWith('http://127.0.0.1') ? { status: 501, statusText: 'Tor is not an HTTP Proxy' } : { status: 200, body: '' }
  const pressed = w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(1000)
  await pressed
  assert.equal(healthOf(w), 'reachable')
  assert.ok(w.fetches.filter((/** @type {any} */ f) => f.url.startsWith(ONION)).every((/** @type {any} */ f) => f.via === '127.0.0.1:9050'))

  // another address on the same port is another check
  const other = ONION.replace('a2b3', 'b2b3')
  w.answer = () => new Promise(() => {})
  assert.deepEqual(await set('own', { url: other, rule: '2xx' }), { ok: true })
  await w.advance(100)
  assert.equal(healthOf(w), 'unknown')

  assert.deepEqual(await set('local', { url: ONION, rule: '2xx' }), { ok: true })
  await w.advance(100)
  assert.deepEqual(w.store.torPorts, [{ id: 'tor', check: 'local' }, { id: 'browser', check: 'local' }])
  assert.equal('own' in w.store.containers[ID], false)
  assert.equal(healthOf(w), 'unchecked')
})

test('a page is told whether its container\'s check takes its time', LIMIT, async () => {
  for (const [url, slow] of /** @type {[string, boolean][]} */ ([['http://example.i2p/', true], [ONION, true], ['https://check.example/', false], ['https://expyuzz4wqqyqhjn.onion/', false]])) {
    const w = await started({ containers: { [ID]: { ...ON_EXIT, check: 'own', own: plain(url) } }, customExits: [ownExit(plain(url))] })
    assert.equal((await w.message({ cmd: 'getState' })).containers[ID].slow, slow, url)
  }
})

test('an address inside I2P or Tor that gives no answer is asked once more while its container is open, and never after a refusal', LIMIT, async () => {
  for (const url of ['http://example.i2p/', ONION, 'https://check.example/']) {
    const hidden = !url.startsWith('https:')
    const w = world({ containers: { [ID]: { ...ON_EXIT, check: 'own', own: plain(url) } }, customExits: [ownExit(plain(url))] })
    /** @type {any[]} */
    let answers = [SILENT]
    w.answer = () => answers.length > 1 ? answers.shift() : answers[0]
    /** @param {any[]} next */
    const ask = async (next) => {
      answers = next
      const from = w.fetches.length
      const done = w.message({ cmd: 'probe', cookieStoreId: ID })
      await w.advance(9000)
      await done
      return [healthOf(w), w.fetches.length - from]
    }
    const ok = { status: 200, body: '' }
    await w.advance(9000)
    assert.deepEqual([healthOf(w), w.fetches.length], ['checkfail', 1], `${url} at start`)
    assert.deepEqual(await ask([SILENT]), ['checkfail', 1], `${url} while blocked`)
    assert.deepEqual(await ask([ok]), ['reachable', 1], url)
    assert.deepEqual(await ask([SILENT, ok]), hidden ? ['reachable', 2] : ['checkfail', 1], url)
    await ask([ok])
    assert.deepEqual(await ask([SILENT]), ['checkfail', hidden ? 2 : 1], url)
    await ask([ok])
    assert.deepEqual(await ask([{ ...SILENT, code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }]), ['down', 1], `${url} refused`)
    await ask([ok])
    // a 503 is still an answer
    assert.deepEqual(await ask([{ status: 503, body: '' }]), ['reachable', 1], url)
  }
})

test('an answer over http that is not HTTP is no answer, and a bare one with a header is', LIMIT, async () => {
  const text = new TextEncoder().encode('SSH-2.0-OpenSSH_9.6')
  for (const url of ['http://example.i2p/', ONION]) {
    const w = world({ containers: { [ID]: { ...ON_EXIT, check: 'own', own: plain(url) } }, customExits: [ownExit(plain(url))] })
    // bytes bring no header here, as an HTTP/0.9 answer has none in Firefox
    /** @type {any} */
    let answer = { status: 200, body: text }
    w.answer = () => answer
    const ask = async () => {
      const from = w.fetches.length
      const done = w.message({ cmd: 'probe', cookieStoreId: ID })
      await w.advance(9000)
      await done
      return [healthOf(w), w.fetches.length - from]
    }
    await w.advance(1000)
    assert.equal(healthOf(w), 'checkfail', url)
    answer = { status: 200, body: '' }
    assert.deepEqual(await ask(), ['reachable', 1], url)
    answer = { status: 200, body: text }
    assert.deepEqual(await ask(), ['checkfail', 2], url)
    answer = { status: 200, body: '' }
    await ask()
    answer = { status: 503, body: text }
    assert.deepEqual(await ask(), ['reachable', 1], url)
  }
  const onTor = world({ containers: { [ID]: { ...TOR, check: 'onion' } }, torPorts: [{ id: 'tor', check: 'onion' }] })
  onTor.answer = () => ({ status: 200, body: text })
  await onTor.advance(1000)
  assert.equal(healthOf(onTor), 'reachable')
  const w = world({ containers: { [ID]: { ...ON_EXIT, check: 'own', own: plain('https://check.example/') } }, customExits: [ownExit(plain('https://check.example/'))] })
  w.answer = () => ({ status: 200, body: text })
  await w.advance(1000)
  assert.equal(healthOf(w), 'reachable')
})

test('an address of the user\'s own never follows a redirect, on a custom exit or a Tor port', LIMIT, async () => {
  for (const url of ['http://example.i2p/', ONION, `https${ONION.slice(4)}`, 'https://check.example/']) {
    for (const rule of url.startsWith('https:') ? ['2xx', 'ip', 'json'] : ['2xx']) {
      for (const tor of url.includes('i2p') ? [false] : [false, true]) {
        const own = { url, rule, field: rule === 'json' ? 'ip' : '' }
        const w = world(tor
          ? { containers: { [ID]: { ...TOR, check: 'own', own } }, torPorts: [{ id: 'tor', check: 'own', own }] }
          : { containers: { [ID]: { ...ON_EXIT, check: 'own', own } }, customExits: [ownExit(own)] })
        w.answer = (/** @type {{ url: string }} */ req) => req.url.startsWith(url) ? { status: 302, location: 'https://elsewhere.example/#mine' } : { status: 200, body: rule === 'json' ? '{"ip":"203.0.113.9"}' : '203.0.113.9' }
        await w.advance(9000)
        const at = `${url} ${rule} ${tor}`
        assert.equal(healthOf(w), 'checkfail', at)
        assert.ok(w.fetches.length > 0 && w.fetches.every((/** @type {any} */ f) => f.url.startsWith(url) && f.redirect === 'error'), at)
      }
    }
  }
})

test('the second try is left out once something answered, and never goes to an address replaced meanwhile', LIMIT, async () => {
  const own = { url: 'https://example.i2p/ip', rule: 'ip', field: '' }
  const w = world({ containers: { [ID]: { ...ON_EXIT, check: 'own', own } }, customExits: [ownExit(own)] })
  let cut = false
  w.answer = () => ({ status: 200, body: cut ? new ReadableStream({ start: c => c.error(new TypeError('cut off')) }) : '203.0.113.9' })
  await w.advance(1000)
  assert.deepEqual([healthOf(w), w.fetches.length], ['up', 1])
  cut = true
  const done = w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(9000)
  await done
  assert.deepEqual([healthOf(w), w.fetches.length], ['checkfail', 2])

  const old = 'http://example.i2p/'
  const v = world({ containers: { [ID]: { ...ON_EXIT, check: 'own', own: plain(old) } }, customExits: [ownExit(plain(old))] })
  let silent = false
  v.answer = () => silent ? SILENT : { status: 200, body: '' }
  await v.advance(1000)
  silent = true
  v.message({ cmd: 'probe', cookieStoreId: ID })
  await v.advance(500)
  await v.message({ cmd: 'setCheck', target: `custom:${EXIT.id}`, check: 'own', own: { url: 'http://other.i2p/', rule: '2xx' } })
  await v.advance(9000)
  assert.equal(v.fetches.filter((/** @type {any} */ f) => f.url.startsWith(old)).length, 2)
  assert.equal(v.fetches.filter((/** @type {any} */ f) => f.url.startsWith('http://other.i2p/')).length, 1)
})

test('a check is given the time of the address it asks', LIMIT, async () => {
  for (const [url, ms] of /** @type {[string, number][]} */ ([['http://example.i2p/', 40000], [ONION, 40000], ['https://check.example/', 10000]])) {
    const w = world({ containers: { [ID]: { ...ON_EXIT, check: 'own', own: plain(url) } }, customExits: [ownExit(plain(url))] })
    /** @type {number[]} */
    const given = []
    w.ctx.AbortSignal = { timeout: (/** @type {number} */ n) => void given.push(n) }
    await w.advance(1000)
    assert.deepEqual([healthOf(w), given], ['reachable', [ms]], url)
  }
})

test('a check Firefox changed to https says so, asks no second time and is left out of the block list', LIMIT, async () => {
  for (const [httpsOnly, detail] of [['always', fmt.HTTPS_ONLY], ['never', fmt.MOVED], ['private_browsing', fmt.MOVED]]) {
    const url = 'http://example.i2p/'
    const w = world({ containers: { [ID]: { ...ON_EXIT, check: 'own', own: plain(url) } }, customExits: [ownExit(plain(url))] })
    w.httpsOnly = httpsOnly
    await w.advance(1000)
    assert.equal(healthOf(w), 'reachable')
    const real = w.ctx.fetch
    let moved = 0
    // the first hop passes both listeners, then Firefox sends it on to https
    w.ctx.fetch = async (/** @type {string} */ asked) => {
      moved++
      const d = { requestId: `m${moved}`, url: asked, method: 'GET', type: 'xmlhttprequest', tabId: -1, originUrl: w.SELF, documentUrl: w.SELF, cookieStoreId: 'firefox-default', timeStamp: w.now }
      // a page's request with the same token stays on the list
      assert.deepEqual(w.gate({ ...w.request({ url: asked, type: 'image' }), proxyInfo: null }), { cancel: true })
      assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(await w.route(d)) }), {})
      const hop = { ...d, url: asked.replace('http:', 'https:') }
      const route = await w.route(hop)
      assert.ok(nowhere(route))
      assert.deepEqual(w.gate({ ...w.request({ url: hop.url, type: 'image' }), proxyInfo: { type: 'socks', host: '198.51.100.9', port: 1080, proxyDNS: true } }), { cancel: true })
      for (const proxyInfo of [w.via(route), null, { type: 'socks', host: '198.51.100.9', port: 1080, proxyDNS: true }]) assert.deepEqual(w.gate({ ...hop, proxyInfo }), { cancel: true })
      w.ctx.setTimeout(() => w.fire('error', { ...hop, error: 'NS_ERROR_ABORT' }), 20)
      throw new TypeError('NetworkError when attempting to fetch resource.')
    }
    const done = w.message({ cmd: 'probe', cookieStoreId: ID })
    await w.advance(9000)
    await done
    assert.equal(moved, 1)
    assert.deepEqual([healthOf(w), w.eval(`state.containers['${ID}'].healthDetail`)], ['checkfail', detail])
    assert.deepEqual([w.eval('blockLog.length'), w.eval('blockLog[0].type')], [2, 'image'])
    // the same address again is no move, so it is listed
    const same = { ...w.request({ url: `${url}#bkh_probe=${'e'.repeat(32)}`, type: 'xmlhttprequest', tabId: -1, cookieStoreId: 'firefox-default' }), originUrl: w.SELF, documentUrl: w.SELF, proxyInfo: null }
    w.eval(`state.issued.set('${'e'.repeat(32)}', { kind: 'check', url: '${url}', id: '${ID}', used: true })`)
    assert.deepEqual(w.gate(same), { cancel: true })
    assert.equal(w.eval('blockLog.length'), 3)
    w.eval(`state.issued.delete('${'e'.repeat(32)}')`)
    w.ctx.fetch = real
    const again = w.message({ cmd: 'probe', cookieStoreId: ID })
    await w.advance(9000)
    await again
    assert.equal(healthOf(w), 'reachable')
  }
})

test('three dead sites block an exit on No checks, three dead .i2p sites do not, and its own refusal always does', LIMIT, async () => {
  const site = async (/** @type {any} */ w, /** @type {string} */ url, /** @type {string} */ error) => {
    const d = w.request({ url })
    w.fire('error', { ...d, proxyInfo: w.via(await w.route(d)), error })
    return healthOf(w)
  }
  const fresh = () => started({ containers: { [ID]: ON_EXIT }, customExits: [EXIT] })
  /** @param {string[]} hosts */
  const three = async (hosts) => {
    const w = await fresh()
    let last
    for (const host of hosts) last = await site(w, `http://${host}/`, 'NS_ERROR_UNKNOWN_HOST')
    return last
  }
  assert.equal(await three(['a.example', 'b.example', 'c.example']), 'pagesfail')
  assert.equal(await three(['a.i2p', 'b.i2p', 'c.i2p', 'd.i2p']), 'unchecked')
  assert.equal(await three(['a', 'b', 'c'].map(x => ONION.slice(7, -1).replace('a2b3', `${x}2b3`))), 'unchecked')
  assert.equal(await three(['a.i2p', 'a.example', 'b.i2p', 'b.example']), 'unchecked')
  assert.equal(await site(await fresh(), 'http://a.i2p/', 'NS_ERROR_PROXY_CONNECTION_REFUSED'), 'pagesfail')
})

test('the route another proxy wanted is kept at the length of an address', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY } })
  w.answer = named
  await w.advance(50)
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
  const d = w.request()
  await w.route(d)
  assert.deepEqual(w.gate({ ...d, proxyInfo: { type: 'socks', host: 'x'.repeat(100000), port: 1080, proxyDNS: true } }), { cancel: true })
  const st = await w.message({ cmd: 'getState' })
  assert.ok(st.reroutedTabs[4].via.length <= 259, String(st.reroutedTabs[4].via.length))
  assert.ok(st.rerouted[ID].via.startsWith('xxx'))
})

test('a container on Tor is shut while either of its two settings is not in force, and no other container is', LIMIT, async () => {
  const w = world({ containers: { [ID]: TOR, [OTHER]: RELAY, 'firefox-container-3': ON_EXIT }, customExits: [EXIT] })
  w.answer = named
  await w.advance(50)
  const ours = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
  const off = { value: false, levelOfControl: 'controlled_by_this_extension' }
  assert.deepEqual([w.webrtc, w.prediction], [ours, off])
  const pass = async (/** @type {string} */ cookieStoreId, type = 'main_frame') => {
    const d = w.request({ cookieStoreId, type })
    return w.gate({ ...d, proxyInfo: w.via(await w.route(d)) })
  }
  const others = async () => [await pass(OTHER), await pass('firefox-container-3'), await pass(OTHER, 'image')]
  const open = [{}, {}, {}]
  const gate = async () => (await w.message({ cmd: 'getState' })).containers[ID].gate
  assert.deepEqual([await pass(ID), await others()], [{}, open])
  assert.deepEqual((await w.message({ cmd: 'getState' })).locks, { webrtc: true, prefetch: true })

  /** @param {'webrtc' | 'prediction'} which @param {object} now */
  const taken = (which, now) => {
    w[`${which}Held`] = true
    w[which] = now
    w.fire(which, { ...now })
  }
  /** @param {'webrtc' | 'prediction'} which @param {object} now */
  const back = (which, now) => {
    w[`${which}Held`] = false
    w[which] = now
    w.fire(which, { ...now })
  }
  for (const now of [{ value: 'default', levelOfControl: 'controlled_by_other_extensions' }, { value: 'proxy_only', levelOfControl: 'controlled_by_other_extensions' }, { value: 'proxy_only', levelOfControl: 'not_controllable' }, { value: 'disable_non_proxied_udp', levelOfControl: 'controlled_by_other_extensions' }]) {
    taken('webrtc', now)
    for (const type of ['main_frame', 'image', 'xmlhttprequest', 'websocket']) assert.deepEqual(await pass(ID, type), { cancel: true }, type)
    assert.equal(w.eval('blockLog[0].reason'), 'tor-webrtc')
    assert.deepEqual(await others(), open)
    await w.advance(20)
    assert.deepEqual(await gate(), { open: false, reason: 'tor-webrtc' })
    assert.deepEqual((await w.message({ cmd: 'getHardening' })).webRTC.locked, false)
    assert.deepEqual([w.webrtc, w.prediction], [now, off])
    back('webrtc', ours)
    assert.deepEqual(await pass(ID), {})
  }

  w.webrtc = { value: 'default', levelOfControl: 'controlled_by_this_extension' }
  assert.deepEqual(await pass(ID, 'image'), {})
  await w.advance(20)
  assert.equal(w.webrtc.value, 'default')
  assert.deepEqual(await pass(ID), {})
  await w.advance(20)
  assert.deepEqual(w.webrtc, ours)
  assert.deepEqual(await pass(ID), {})
  w.webrtcHeld = true
  w.webrtc = { value: 'default', levelOfControl: 'controlled_by_other_extensions' }
  assert.deepEqual(await pass(ID), {})
  await w.advance(20)
  assert.deepEqual(await pass(ID), { cancel: true })
  back('webrtc', ours)

  taken('prediction', { value: true, levelOfControl: 'controlled_by_other_extensions' })
  assert.deepEqual(await pass(ID), { cancel: true })
  assert.equal(w.eval('blockLog[0].reason'), 'tor-prefetch')
  assert.deepEqual(await others(), open)
  await w.advance(20)
  assert.deepEqual(await gate(), { open: false, reason: 'tor-prefetch' })
  assert.deepEqual(w.webrtc, ours)
  taken('prediction', { value: false, levelOfControl: 'controlled_by_other_extensions' })
  assert.deepEqual(await pass(ID), {})
  back('prediction', off)
  await w.advance(20)
  w.prediction = { value: true, levelOfControl: 'controlled_by_this_extension' }
  assert.deepEqual(await pass(ID, 'image'), {})
  await w.advance(20)
  assert.equal(w.prediction.value, true)
  assert.deepEqual(await pass(ID), {})
  await w.advance(20)
  assert.deepEqual(w.prediction, off)

  const h = await w.message({ cmd: 'getHardening' })
  assert.deepEqual([h.enabled, h.prediction.lockedBy, h.prediction.locked, h.webRTC.locked], [false, [ID], true, true])
  await w.message({ cmd: 'setHardening', on: true })
  await w.message({ cmd: 'setHardening', on: false })
  assert.deepEqual(w.prediction, off)
  await w.message({ cmd: 'unassign', cookieStoreId: ID })
  await w.advance(20)
  assert.deepEqual(w.prediction, { value: true, levelOfControl: 'controllable_by_this_extension' })
  assert.deepEqual(w.webrtc, ours)
})

test('prefetching stays off after the last Tor container where the user switched it off', LIMIT, async () => {
  const w = await started({ containers: { [ID]: TOR }, hardening: true })
  assert.equal(w.prediction.value, false)
  await w.message({ cmd: 'unassign', cookieStoreId: ID })
  await w.advance(20)
  assert.deepEqual(w.prediction, { value: false, levelOfControl: 'controlled_by_this_extension' })
  await w.message({ cmd: 'setHardening', on: false })
  assert.equal(w.prediction.value, true)
  await w.message({ cmd: 'setHardening', on: true })
  assert.equal(w.prediction.value, false)
})

test('a request with no tab that names no site rides a circuit of its own', LIMIT, async () => {
  const w = await started({ containers: { [ID]: TOR } })
  const worker = (over = {}) => w.request({ type: 'xmlhttprequest', url: 'https://api.example/x', tabId: -1, frameId: -1, parentFrameId: -1, thirdParty: true, documentUrl: undefined, originUrl: undefined, frameAncestors: undefined, ...over })
  const login = async (/** @type {object} */ d) => (await w.route(d))[0].password
  const own = w.eval(`torLogins.password('${ID}')`)
  const seen = [await login(worker()), await login(worker()), await login(worker({ url: 'https://other.example/' }))]
  assert.equal(new Set([own, ...seen]).size, 4)
  for (const pw of seen) assert.match(pw, /^[0-9a-f]{64}$/)
  assert.equal(w.eval(`torLogins.sites('${ID}')`), 0)
  const d = worker()
  assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(await w.route(d)) }), {})
  for (const thirdParty of [false, undefined, 'true', 1]) assert.equal(await login(worker({ thirdParty })), own, String(thirdParty))
  const named = await login(worker({ documentUrl: 'https://shop.example/worker.js' }))
  assert.equal(named, w.eval(`torLogins.password('${ID}', 'shop.example')`))
  assert.equal(await login(w.request({ thirdParty: true })), w.eval(`torLogins.password('${ID}', 'example.com')`))
  await w.set({ torPerSite: false })
  await w.advance(20)
  assert.equal(await login(worker()), own)
  await w.set({ torPerSite: true })
  await w.advance(20)
  w.ctx.crypto = {
    getRandomValues () {
      throw new Error('no entropy')
    }
  }
  assert.ok(nowhere(await w.route(worker())))
})

test('a site\'s Tor login is the tab\'s that shows it, whether another tab\'s dropped load or a check made it', LIMIT, async () => {
  const flooded = 300
  {
    const w = await started({ containers: { [ID]: TOR } })
    const login = async (/** @type {object} */ d) => (await w.route(d))[0].password
    const page = (/** @type {number} */ tabId, /** @type {string} */ host) => w.request({ tabId, url: `https://${host}/` })
    const bank = await login(page(9, 'bank.example'))
    await login(page(9, 'evil.example'))
    assert.equal(await login(page(1, 'bank.example')), bank)
    for (let i = 0; i < flooded; i++) await login(page(9, `walk-${i}.example`))
    const own = () => login(w.request({ tabId: 1, type: 'xmlhttprequest', url: 'https://bank.example/api', documentUrl: 'https://bank.example/' }))
    assert.equal(await own(), bank)
    for (let round = 0; round < 3; round++) {
      assert.equal(await login(page(9, 'bank.example')), bank)
      for (let i = 0; i < flooded; i++) await login(page(9, `round-${round}-${i}.example`))
    }
    assert.equal(await own(), bank)
    assert.equal(w.eval(`torLogins.sites('${ID}')`), 250)
  }
  {
    const w = await started({ containers: { [ID]: TOR } })
    const login = async (/** @type {object} */ d) => (await w.route(d))[0].password
    const page = (/** @type {number} */ tabId, /** @type {string} */ host) => w.request({ tabId, url: `https://${host}/` })
    const bank = await login(page(9, 'bank.example'))
    assert.equal(await login(page(1, 'bank.example')), bank)
    for (let i = 0; i < flooded; i++) await login(page(9, `walk-${i}.example`))
    assert.equal(await login(page(1, 'bank.example')), bank)
    w.fire('tabRemoved', 1)
    await login(page(9, 'bank.example'))
    for (let i = 0; i < flooded; i++) await login(page(9, `more-${i}.example`))
    assert.notEqual(await login(page(1, 'bank.example')), bank)
  }
  {
    const w = world({ containers: { [ID]: { ...TOR, check: 'torproject' } }, torPorts: [{ id: 'tor', check: 'torproject' }] })
    w.tabs.push({ id: 1, cookieStoreId: ID, url: 'https://bank.example/account' })
    w.answer = ({ url }) => url.startsWith('http://127.0.0.1') ? { status: 501, statusText: 'Tor is not an HTTP Proxy' } : { status: 200, body: JSON.stringify({ IsTor: true, IP: '203.0.113.9' }) }
    await w.advance(500)
    assert.equal(w.eval(`state.containers['${ID}'].health`), 'up')
    const sent = () => w.fetches.filter((/** @type {{ url: string }} */ f) => f.url.includes('check.torproject.org')).map((/** @type {{ password: string }} */ f) => f.password)
    const press = async () => {
      const done = w.message({ cmd: 'probe', cookieStoreId: ID, tabId: 1 })
      // past the floor of the service
      await w.advance(61_000)
      await done
    }
    await w.advance(61_000)
    await press()
    const checked = sent().at(-1)
    assert.match(checked, /^[0-9a-f]{64}$/)
    const worker = (/** @type {number} */ i) => w.request({ type: 'xmlhttprequest', tabId: -1, frameId: -1, url: `https://w${i}.flood.example/x`, documentUrl: `https://w${i}.flood.example/sw.js`, frameAncestors: undefined })
    for (let i = 0; i < flooded; i++) await w.route(worker(i))
    assert.equal(w.eval(`torLogins.sites('${ID}')`), 1 + 250)
    await press()
    assert.equal(sent().at(-1), checked)
    assert.equal((await w.route(w.request({ tabId: 1, url: 'https://bank.example/account' })))[0].password, checked)
  }
  {
    const w = await started({ containers: { [ID]: TOR } })
    const login = async (/** @type {object} */ d) => (await w.route(d))[0].password
    const worker = (/** @type {string} */ host) => w.request({ type: 'xmlhttprequest', tabId: -1, frameId: -1, url: `https://${host}/x`, documentUrl: `https://${host}/sw.js`, frameAncestors: undefined })
    const bank = await login(worker('bank.example'))
    assert.equal(await login(w.request({ tabId: 1, url: 'https://bank.example/' })), bank)
    for (let i = 0; i < flooded; i++) await login(worker(`w${i}.flood.example`))
    assert.equal(await login(w.request({ tabId: 1, url: 'https://bank.example/' })), bank)
  }
})

const HELD = { value: false, levelOfControl: 'controlled_by_this_extension' }
const FREE = { value: true, levelOfControl: 'controllable_by_this_extension' }

test('prefetching is given back whenever no container wants Tor and its switch is off, whatever set it', LIMIT, async () => {
  const gone = world({ containers: { [ID]: RELAY } })
  gone.prediction = { ...HELD }
  gone.answer = named
  await gone.advance(50)
  assert.deepEqual(gone.prediction, FREE)
  for (const before of [HELD, FREE]) {
    const on = world({ hardening: true })
    on.prediction = { ...before }
    await on.advance(50)
    assert.deepEqual(on.prediction, HELD)
  }
  const theirs = world({})
  theirs.prediction = { value: false, levelOfControl: 'controlled_by_other_extensions' }
  let cleared = 0
  theirs.ctx.browser.privacy.network.networkPredictionEnabled.clear = async () => {
    cleared++
  }
  await theirs.advance(50)
  theirs.fire('alarm', { name: 'slow' })
  await theirs.advance(50)
  assert.equal(cleared, 0)

  const w = world({ containers: 'x' })
  w.prediction = { ...HELD }
  w.webrtc = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
  await w.advance(6000)
  w.fire('alarm', { name: 'slow' })
  await w.advance(50)
  assert.deepEqual(w.prediction, HELD)
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true })
  await w.advance(50)
  assert.deepEqual(w.prediction, FREE)
  assert.equal(w.webrtc.value, 'default')
  const h = await w.message({ cmd: 'getHardening' })
  assert.deepEqual([h.enabled, h.prediction.ok, h.prediction.levelOfControl], [false, false, 'controllable_by_this_extension'])

  const d = world({ containers: 'x', hardening: true })
  await d.advance(6000)
  d.fire('prediction', { ...FREE })
  await d.advance(50)
  assert.deepEqual(d.prediction, FREE)
  const early = world({ containers: { [ID]: RELAY } })
  early.failReads = 3
  early.prediction = { ...HELD }
  early.fire('prediction', { ...HELD })
  await early.advance(100)
  assert.deepEqual([early.eval('state.ready'), early.prediction], [false, HELD])

  const r = world({ containers: { [ID]: RELAY } })
  r.answer = named
  await r.advance(50)
  await r.set({ containers: 'x' })
  await r.advance(50)
  r.prediction = { ...HELD }
  r.fire('alarm', { name: 'slow' })
  await r.advance(50)
  assert.deepEqual(r.prediction, HELD)
  assert.deepEqual(await r.message({ cmd: 'saveAssignments' }), { ok: true })
  await r.advance(50)
  assert.deepEqual(r.prediction, FREE)
})

test('"Block prefetching" switched on as the last Tor container leaves ends on and in force', LIMIT, async () => {
  for (const first of ['switch', 'container']) {
    const w = await started({ containers: { [ID]: TOR } })
    assert.deepEqual(w.prediction, HELD)
    const set = w.ctx.browser.storage.local.set
    let stored = () => {}
    w.ctx.browser.storage.local.set = async (/** @type {object} */ items) => {
      if ('hardening' in items) {
        await new Promise((resolve) => {
          stored = () => resolve(undefined)
        })
      }
      return set(items)
    }
    const leave = () => w.message({ cmd: 'unassign', cookieStoreId: ID })
    const left = first === 'container' ? leave() : undefined
    const pressed = w.message({ cmd: 'setHardening', on: true })
    await w.advance(5)
    await (left || leave())
    await w.advance(20)
    stored()
    const h = await pressed
    await w.advance(20)
    assert.equal(w.store.hardening, true, first)
    assert.deepEqual(w.prediction, HELD, first)
    assert.deepEqual([h.enabled, h.prediction.ok], [true, true], first)
    const off = w.message({ cmd: 'setHardening', on: false })
    await w.advance(5)
    stored()
    await off
    assert.deepEqual(w.prediction, FREE, first)
  }
  const w = await started({})
  const get = w.ctx.browser.storage.local.get
  w.ctx.browser.storage.local.get = async (/** @type {string[]} */ keys) => {
    if ([keys].flat().includes('strict')) throw new Error('storage did not answer')
    return get(keys)
  }
  const h = await w.message({ cmd: 'setHardening', on: true })
  assert.deepEqual([w.prediction, h.enabled, h.prediction.ok], [HELD, true, true])
  assert.equal((await w.message({ cmd: 'setHardening', on: false })).prediction.ok, false)
  assert.deepEqual(w.prediction, FREE)
})

test('a prefetch setting that could not be made or given back is tried again by the slow alarm', LIMIT, async () => {
  const w = world({ containers: { [ID]: TOR } })
  const api = w.ctx.browser.privacy.network.networkPredictionEnabled
  const { set, clear } = api
  let failing = true
  api.set = async (/** @type {{ value: boolean }} */ d) => {
    if (failing) throw new Error('not now')
    return set(d)
  }
  api.clear = async () => {
    if (failing) throw new Error('not now')
    return clear()
  }
  const gate = async () => (await w.message({ cmd: 'getState' })).containers[ID]?.gate
  await w.advance(50)
  assert.deepEqual(await gate(), { open: false, reason: 'tor-prefetch' })
  w.fire('alarm', { name: 'slow' })
  await w.advance(50)
  assert.deepEqual(await gate(), { open: false, reason: 'tor-prefetch' })
  failing = false
  w.fire('alarm', { name: 'slow' })
  await w.advance(50)
  assert.deepEqual(w.prediction, HELD)
  assert.equal((await gate()).open, true)
  failing = true
  await w.message({ cmd: 'unassign', cookieStoreId: ID })
  await w.advance(50)
  assert.deepEqual(w.prediction, HELD)
  failing = false
  w.fire('alarm', { name: 'slow' })
  await w.advance(50)
  assert.deepEqual(w.prediction, FREE)
})

test('a container on Tor is shut when one of its two settings cannot be read or set, and a Mullvad server beside it is not', LIMIT, async () => {
  const failing = async () => {
    throw new Error('not now')
  }
  const pass = async (/** @type {any} */ w, /** @type {string} */ cookieStoreId) => {
    const d = w.request({ cookieStoreId })
    return w.gate({ ...d, proxyInfo: w.via(await w.route(d)) })
  }
  const locks = async (/** @type {any} */ w) => (await w.message({ cmd: 'getState' })).locks
  const both = async (/** @type {any} */ w) => [await pass(w, ID), await pass(w, OTHER)]
  const begin = async (/** @type {((browser: any) => void) | undefined} */ rig) => {
    const w = world({ containers: { [ID]: TOR, [OTHER]: RELAY } }, [], rig)
    w.answer = named
    await w.advance(50)
    return w
  }
  const byHand = { webrtc: { value: 'default', levelOfControl: 'controlled_by_this_extension' }, prediction: { value: true, levelOfControl: 'controlled_by_this_extension' } }
  for (const [setting, call, mock, lock, reason] of [
    ['webRTCIPHandlingPolicy', 'get', 'webrtc', 'webrtc', 'tor-webrtc'],
    ['webRTCIPHandlingPolicy', 'set', 'webrtc', 'webrtc', 'tor-webrtc'],
    ['networkPredictionEnabled', 'get', 'prediction', 'prefetch', 'tor-prefetch'],
    ['networkPredictionEnabled', 'set', 'prediction', 'prefetch', 'tor-prefetch']
  ]) {
    const w = await begin()
    assert.deepEqual([await both(w), await locks(w)], [[{}, {}], { webrtc: true, prefetch: true }], `${setting} ${call}`)
    if (call === 'set') w[mock] = byHand[mock]
    w.ctx.browser.privacy.network[setting][call] = failing
    w.fire('alarm', { name: 'slow' })
    await w.advance(20)
    assert.deepEqual(await both(w), [{ cancel: true }, {}], `${setting} ${call}`)
    assert.equal(w.eval('blockLog[0].reason'), reason, `${setting} ${call}`)
    assert.equal((await locks(w))[lock], false, `${setting} ${call}`)
  }

  for (const setting of ['webRTCIPHandlingPolicy', 'networkPredictionEnabled']) {
    const w = await begin()
    w.ctx.browser.privacy.network[setting].get = failing
    assert.deepEqual(await both(w), [{}, {}], setting)
    await w.advance(20)
    assert.deepEqual(await both(w), [{ cancel: true }, {}], setting)
    assert.equal(w.eval('blockLog[0].reason'), 'tor-webrtc', setting)
    assert.deepEqual(await locks(w), { webrtc: false, prefetch: false }, setting)
  }

  /** @type {Record<string, Function>} */
  const real = {}
  const w = await begin((browser) => {
    for (const setting of ['webRTCIPHandlingPolicy', 'networkPredictionEnabled']) {
      real[setting] = browser.privacy.network[setting].get
      browser.privacy.network[setting].get = failing
    }
  })
  assert.deepEqual(await both(w), [{ cancel: true }, {}])
  assert.deepEqual(await locks(w), { webrtc: false, prefetch: false })
  for (const setting of Object.keys(real)) w.ctx.browser.privacy.network[setting].get = real[setting]
  w.fire('alarm', { name: 'slow' })
  await w.advance(20)
  assert.deepEqual(await both(w), [{}, {}])
  assert.deepEqual(await locks(w), { webrtc: true, prefetch: true })
})

test('once the assignments were found damaged, only a reset or saving them again ends it', LIMIT, async () => {
  const request = async (/** @type {any} */ w, /** @type {string} */ cookieStoreId) => {
    const d = w.request({ cookieStoreId })
    const a = await w.route(d)
    return [nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a.type, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  for (const [name, outside] of /** @type {[string, (w: any) => Promise<void>][]} */ ([
    ['the key removed, with no event', async (w) => {
      delete w.store.containers
    }],
    ['the key removed', async (w) => {
      delete w.store.containers
      w.listeners.storage[0]({ containers: { oldValue: 'x' } }, 'local')
    }],
    ['an empty list', w => w.set({ containers: {} })],
    ['a list with an exit in it', w => w.set({ containers: { [ID]: TUNNEL } })]
  ])) {
    const w = world({ containers: 'x', strict: false })
    w.answer = named
    await w.advance(50)
    assert.equal(w.eval('state.ready'), false, name)
    await outside(w)
    await w.advance(65_000)
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.ready, st.damaged, st.damagedSince, Object.keys(st.containers).length], [false, 'text, 1 character', 'start', 0], name)
    for (const id of [ID, OTHER, 'firefox-default']) assert.deepEqual(await request(w, id), ['nowhere', true], `${name} ${id}`)
    const before = kept(w)
    for (const msg of CHANGES) assert.deepEqual(await w.message(msg), REFUSED, `${name} ${msg.cmd}`)
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: GONE } })
    await w.advance(20)
    assert.equal(kept(w), before, name)
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true }, name)
    assert.deepEqual(w.store.containers, { [GONE]: MARK }, name)
    const after = await w.message({ cmd: 'getState' })
    assert.deepEqual([after.ready, after.damaged, after.wasReset, Object.keys(after.containers).length], [true, '', true, 0], name)
    assert.deepEqual(await request(w, ID), ['direct', false], name)
    assert.deepEqual(await request(w, GONE), ['nowhere', true], name)
    assert.equal(w.eval('blockLog[0].reason'), 'no-proxy', name)
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true, already: true }, name)
    assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true }, name)
    assert.equal((await w.message({ cmd: 'getState' })).containers[ID].host, 'mullvad-direct', name)
    await w.set({ containers: 7 })
    await w.advance(20)
    await w.set({ containers: {} })
    await w.advance(65_000)
    assert.equal((await w.message({ cmd: 'getState' })).damaged, 'a number', name)
    assert.deepEqual(await request(w, ID), ['10.64.0.1', false], name)
  }

  const w = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
  w.answer = named
  await w.advance(50)
  await w.set({ containers: null })
  await w.advance(20)
  for (const outside of [undefined, {}, { [ID]: TUNNEL }]) {
    if (outside === undefined) delete w.store.containers
    else await w.set({ containers: outside })
    await w.advance(65_000)
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.ready, st.damaged, st.damagedSince, Object.keys(st.containers)], [true, 'something else', 'running', [ID, OTHER]])
    assert.deepEqual([await request(w, ID), await request(w, OTHER)], [[RELAY.ip, false], [RELAY2.ip, false]])
    assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: ID }), REFUSED)
  }
  assert.deepEqual(await w.message({ cmd: 'saveAssignments' }), { ok: true })
  await w.advance(20)
  assert.deepEqual(Object.keys(w.store.containers), [ID, OTHER])
  assert.equal(w.store.containers[ID].host, RELAY.host)
  const st = await w.message({ cmd: 'getState' })
  assert.deepEqual([st.damaged, Object.keys(st.containers)], ['', [ID, OTHER]])
  assert.deepEqual(await w.message({ cmd: 'saveAssignments' }), { ok: true, already: true })
  await w.set({ containers: 'x' })
  await w.advance(20)
  delete w.store.containers
  const set = w.ctx.browser.storage.local.set
  w.ctx.browser.storage.local.set = async () => {
    throw w.eval('new Error(\'disk full\')')
  }
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: false, error: 'disk full' })
  await w.advance(65_000)
  assert.equal((await w.message({ cmd: 'getState' })).damagedSince, 'running')
  w.ctx.browser.storage.local.set = set
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true })
  assert.deepEqual([w.store.containers, (await w.message({ cmd: 'getState' })).damaged], [{}, ''])
  w.store.containers = ['x']
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), REFUSED)
  delete w.store.containers
  w.listeners.storage[0]({ strict: { newValue: true } }, 'local')
  await w.advance(65_000)
  assert.equal((await w.message({ cmd: 'getState' })).damaged, 'a list of 1 entry')
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true })
  await w.set({ containers: 'x' })
  await w.advance(20)
  w.ctx.browser.storage.local.set = async (/** @type {object} */ items) => {
    await set(items)
    if ('containers' in items) w.store.containers = 'yy'
  }
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true })
  w.ctx.browser.storage.local.set = set
  assert.equal((await w.message({ cmd: 'getState' })).damaged, 'text, 2 characters')
  delete w.store.containers
  await w.advance(65_000)
  assert.equal((await w.message({ cmd: 'getState' })).damaged, 'text, 2 characters')
})

test('a reset from a second Settings tab leaves a list alone that was just saved again', LIMIT, async () => {
  const second = { ...SETTINGS, tab: { id: 5, cookieStoreId: 'firefox-default' } }
  /** @param {(w: any) => boolean} failing */
  const damagedWhileRunning = async (failing) => {
    const w = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
    w.answer = named
    await w.advance(50)
    await w.set({ containers: null })
    await w.advance(20)
    assert.equal(w.eval('state.damaged'), 'null')
    const get = w.ctx.browser.storage.local.get
    w.ctx.browser.storage.local.get = async (/** @type {string[]} */ keys) => {
      if ([keys].flat().includes('strict') && failing(w)) throw new Error('storage did not answer')
      return get(keys)
    }
    return w
  }
  const route = async (/** @type {any} */ w, /** @type {string} */ cookieStoreId) => {
    const a = await w.route(w.request({ cookieStoreId }))
    return Array.isArray(a) ? a[0].host : a.type
  }
  {
    const w = await started({ containers: { [ID]: RELAY } })
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, second), { ok: true, already: true })
    assert.deepEqual(Object.keys(w.store.containers), [ID])
  }
  {
    const w = await damagedWhileRunning(() => false)
    const saved = w.message({ cmd: 'saveAssignments' }, SETTINGS)
    const reset = w.message({ cmd: 'resetAssignments' }, second)
    assert.deepEqual([await saved, await reset], [{ ok: true }, { ok: true, already: true }])
    assert.deepEqual(Object.keys(w.store.containers), [ID, OTHER])
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.damaged, st.wasReset, Object.keys(st.containers)], ['', false, [ID, OTHER]])
    assert.deepEqual([await route(w, ID), await route(w, OTHER)], [RELAY.ip, RELAY2.ip])
  }
  {
    let fail = true
    const w = await damagedWhileRunning(() => fail)
    assert.deepEqual(await w.message({ cmd: 'saveAssignments' }, SETTINGS), { ok: true })
    await w.advance(3000)
    assert.equal((await w.message({ cmd: 'getState' })).damagedSince, 'running')
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, second), { ok: true, already: true })
    assert.deepEqual(Object.keys(w.store.containers), [ID, OTHER])
    fail = false
    await w.advance(65_000)
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.damaged, st.wasReset, Object.keys(st.containers)], ['', false, [ID, OTHER]])
    assert.deepEqual([await route(w, ID), await route(w, OTHER)], [RELAY.ip, RELAY2.ip])
  }
  {
    const w = await damagedWhileRunning(() => false)
    const set = w.ctx.browser.storage.local.set
    w.ctx.browser.storage.local.set = async () => {
      throw w.eval('new Error(\'disk full\')')
    }
    assert.deepEqual(await w.message({ cmd: 'saveAssignments' }, SETTINGS), { ok: false, error: 'disk full' })
    w.ctx.browser.storage.local.set = set
    await w.set({ containers: { [ID]: TUNNEL } })
    await w.advance(20)
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, second), { ok: true })
    assert.deepEqual(w.store.containers, {})
  }
  {
    let fail = true
    const w = await damagedWhileRunning(() => fail)
    assert.deepEqual(await w.message({ cmd: 'saveAssignments' }, SETTINGS), { ok: true })
    w.store.containers = 'x'
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, second), { ok: true })
    assert.deepEqual(w.store.containers, {})
    fail = false
    await w.advance(65_000)
    assert.deepEqual([(await w.message({ cmd: 'getState' })).wasReset, await route(w, ID)], [true, 'direct'])
  }
})

test('a change whose read back finds the assignments damaged is answered as refused, not as done', LIMIT, async () => {
  {
    const w = await started({ containers: { [ID]: TOR } })
    w.store.containers = ['x']
    assert.equal(w.eval('state.damaged'), '')
    assert.deepEqual(await w.message({ cmd: 'setTorPerSite', on: false }), REFUSED)
    assert.equal(w.eval('state.torPerSite'), true)
    assert.equal((await w.message({ cmd: 'getState' })).damagedSince, 'running')
    assert.deepEqual(await w.message({ cmd: 'saveAssignments' }), { ok: true })
    assert.equal(w.eval('state.torPerSite'), false)
    assert.deepEqual(await w.message({ cmd: 'setTorPerSite', on: true }), { ok: true })
    assert.equal(w.eval('state.torPerSite'), true)
    w.failReads = 1
    assert.deepEqual(await w.message({ cmd: 'setTorPerSite', on: false }), { ok: true })
    await w.advance(5000)
    assert.equal(w.eval('state.torPerSite'), false)
  }
  for (const msg of [{ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }, { cmd: 'assign', cookieStoreId: ID, host: 'tor:tor' }, { cmd: 'unassign', cookieStoreId: OTHER }]) {
    const w = await started({ containers: { [OTHER]: TUNNEL } })
    const set = w.ctx.browser.storage.local.set
    w.ctx.browser.storage.local.set = async (/** @type {object} */ items) => {
      await set(items)
      if ('containers' in items) w.store.containers = 'yy'
    }
    const answered = w.message(msg)
    await w.advance(2000)
    assert.deepEqual(await answered, REFUSED, `${msg.cmd} ${msg.host}`)
    assert.equal(w.eval('Object.keys(state.containers).join()'), OTHER, `${msg.cmd} ${msg.host}`)
    assert.equal((await w.message({ cmd: 'getState' })).damaged, 'text, 2 characters')
  }
})

test('a command that changes an assignment or the circuits answers once the change is in force', LIMIT, async () => {
  const w = await started({})
  const get = w.ctx.browser.storage.local.get
  w.ctx.browser.storage.local.get = async (/** @type {string[]} */ keys) => {
    if ([keys].flat().includes('strict')) await new Promise(resolve => w.ctx.setTimeout(resolve, 30))
    return get(keys)
  }
  /** @type {[object, string][]} */
  const cases = [
    [{ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }, `state.containers['${ID}']?.host === 'mullvad-direct'`],
    [{ cmd: 'assign', cookieStoreId: OTHER, host: 'tor:tor' }, `state.containers['${OTHER}']?.provider === 'tor'`],
    [{ cmd: 'setTorPerSite', on: false }, 'state.torPerSite === false'],
    [{ cmd: 'setTorPerSite', on: true }, 'state.torPerSite === true'],
    [{ cmd: 'unassign', cookieStoreId: OTHER }, `!('${OTHER}' in state.containers)`],
    [{ cmd: 'unassign', cookieStoreId: ID }, `!('${ID}' in state.containers)`]
  ]
  for (const [msg, inForce] of cases) {
    const answered = w.message(msg).then((/** @type {{ ok: boolean }} */ out) => [out.ok, w.eval(inForce)])
    await w.advance(2000)
    assert.deepEqual(await answered, [true, true], JSON.stringify(msg))
  }
  let failing = 2
  w.ctx.browser.storage.local.get = async (/** @type {string[]} */ keys) => {
    if ([keys].flat().includes('strict') && failing-- > 0) throw new Error('storage did not answer')
    return get(keys)
  }
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true })
  await w.advance(5000)
  assert.equal(w.eval(`state.containers['${ID}'].host`), 'mullvad-direct')
})

test('a container Firefox reports removed is blocked, its exit is replaced by a mark, and its id is nobody\'s to go direct on', LIMIT, async () => {
  const THIRD = 'firefox-container-3'
  const w = world({ containers: { [ID]: RELAY, [OTHER]: TOR, [THIRD]: ON_EXIT, 'firefox-default': TUNNEL, 'firefox-private': RELAY2 }, customExits: [EXIT] })
  w.answer = named
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }, { id: 5, cookieStoreId: OTHER, url: 'https://example.org/' }]
  await w.advance(50)
  const judged = (/** @type {object} */ over = {}) => {
    const d = w.request(over)
    const a = w.route(d)
    return [nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a === null ? 'null' : a.type, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  const others = () => [judged({ cookieStoreId: OTHER }), judged({ cookieStoreId: THIRD }), judged({ cookieStoreId: 'firefox-default', tabId: 6 }), judged({ cookieStoreId: 'firefox-private', tabId: 7 })]
  const AS_SET = [['127.0.0.1', false], [EXIT.host, false], [TUNNEL.ip, false], [RELAY2.ip, false]]
  assert.deepEqual(judged(), [RELAY.ip, false])
  assert.deepEqual(others(), AS_SET)
  const under = w.request({ type: 'xmlhttprequest' })
  const underVia = w.via(w.route(under))
  const beacon = w.request({ type: 'beacon' })
  assert.deepEqual(w.gate({ ...beacon, proxyInfo: w.via(w.route(beacon)) }), {})
  const logins = w.eval('torLogins.ids().length')

  w.identities = w.identities.filter((/** @type {string} */ id) => id !== ID)
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  assert.ok(ID in w.store.containers)
  assert.deepEqual(w.gate({ ...under, proxyInfo: underVia }), { cancel: true })
  assert.equal(w.eval('blockLog[0].reason'), 'no-proxy')
  assert.ok(nowhere(w.route(beacon)))
  assert.deepEqual(w.gate({ ...beacon, proxyInfo: null }), { cancel: true })
  const TYPES = ['main_frame', 'sub_frame', 'xmlhttprequest', 'websocket', 'beacon', 'ping', 'image', 'speculative']
  const stopped = () => {
    for (const type of TYPES) {
      for (const tabId of [4, -1]) assert.deepEqual(judged({ type, tabId }), ['nowhere', true], `${type} ${tabId}`)
      const d = w.request({ type })
      w.route(d)
      for (const proxyInfo of [null, { type: 'socks', host: '127.0.0.1', port: 9050, proxyDNS: true }, underVia]) {
        assert.deepEqual(w.gate({ ...d, proxyInfo }), { cancel: true }, `${type} ${JSON.stringify(proxyInfo)}`)
      }
      if (type !== 'speculative') {
        assert.deepEqual(w.gate({ ...w.request({ type }), proxyInfo: null }), { cancel: true }, type)
        assert.equal(w.eval('blockLog[0].reason'), 'no-proxy', type)
      }
    }
  }
  stopped()
  await w.advance(50)
  assert.deepEqual([Object.keys(w.store.containers), w.store.containers[ID]], [[ID, OTHER, THIRD, 'firefox-default', 'firefox-private'], MARK])
  assert.equal(w.eval(`'${ID}' in state.containers || names.has('${ID}')`), false)
  stopped()
  assert.deepEqual(others(), AS_SET)
  assert.equal(w.eval('torLogins.ids().length'), logins)
  const st = await w.message({ cmd: 'getState', tabId: 4 }, POPUP)
  assert.ok(!JSON.stringify({ ...st, blockLog: [] }).includes(ID))
  assert.ok(st.blockLog.some((/** @type {{ container: string, reason: string }} */ b) => b.container === ID && b.reason === 'no-proxy'))
  const blocked = { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?reason=no-proxy&container=${ID}`, tab: { id: 4, cookieStoreId: ID } }
  assert.ok(!(ID in (await w.message({ cmd: 'getState' }, blocked)).containers))
  const sent = w.fetches.length
  assert.deepEqual(await w.message({ cmd: 'probe', cookieStoreId: ID }, blocked), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'newCircuit', cookieStoreId: ID }, blocked), { ok: false, error: 'bad assignment' })
  assert.equal(w.fetches.length, sent)
  const before = kept(w)
  for (const host of ['mullvad-direct', 'tor:tor', `custom:${EXIT.id}`]) {
    assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host }, POPUP), { ok: false, error: 'bad assignment', code: 'gone' }, host)
  }
  assert.equal(kept(w), before)
  await w.advance(20)
  assert.equal(w.badges[4].text, '!')
  assert.equal(w.badges[4].title, 'Blocked: container deleted. Close this tab.')
  assert.ok(!w.badges[5].title.includes('elsewhere'), w.badges[5].title)
  await w.advance(24 * 60 * 60 * 1000)
  stopped()
  await w.set({ containers: { ...w.store.containers, [ID]: RELAY } })
  stopped()
  await w.advance(50)
  stopped()
  assert.equal(w.eval(`'${ID}' in state.containers`), false)
  assert.deepEqual(w.store.containers[ID], MARK)
  assert.deepEqual(others(), AS_SET)
  const get = w.ctx.browser.storage.local.get
  w.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
    if (keys === 'containers') throw new Error('storage did not answer')
    return get(keys)
  }
  await w.set({ containers: { ...w.store.containers, [ID]: RELAY } })
  await w.advance(50)
  assert.ok(ID in w.store.containers)
  assert.equal(w.eval(`'${ID}' in state.containers`), false)
  assert.ok(!Object.keys((await w.message({ cmd: 'getState' })).containers).includes(ID))
  stopped()
  w.ctx.browser.storage.local.get = get
  w.listeners.storage[0]({ strict: { newValue: true } }, 'local')
  await w.advance(50)
  assert.deepEqual(w.store.containers[ID], MARK)
  assert.deepEqual(others(), AS_SET)

  for (const cookieStoreId of ['firefox-default', 'firefox-private', '', 'firefox-container-', 'firefox-container-x', 'firefox-container-1x', ' firefox-container-2', 7, null, undefined]) {
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId } })
  }
  w.fire('identityRemoved', {})
  await w.advance(50)
  assert.deepEqual(others(), AS_SET)
  assert.equal(w.eval('state.removed.size'), 1)
  assert.deepEqual(judged({ cookieStoreId: 'firefox-container-7' }), ['direct', false])
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: 'firefox-container-7' } })
  await w.advance(50)
  assert.deepEqual(judged({ cookieStoreId: 'firefox-container-7' }), ['direct', false])
  assert.equal(w.eval('state.removed.size'), 1)
  assert.ok(w.eval(`torLogins.ids().includes('${OTHER}')`))
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: OTHER } })
  assert.equal(w.eval(`torLogins.ids().includes('${OTHER}')`), false)
  assert.deepEqual(judged({ cookieStoreId: OTHER }), ['nowhere', true])
  await w.advance(50)
  assert.deepEqual(judged({ cookieStoreId: OTHER }), ['nowhere', true])
  assert.equal(w.eval(`torLogins.ids().includes('${OTHER}')`), false)
})

test('the last container removed keeps WebRTC, prefetching and the Link Preview block as they were, and stays blocked', LIMIT, async () => {
  const ours = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
  const free = { value: 'default', levelOfControl: 'controllable_by_this_extension' }
  const off = { value: false, levelOfControl: 'controlled_by_this_extension' }
  const on = { value: true, levelOfControl: 'controllable_by_this_extension' }
  const GONE = 'Deleted container'
  /** @param {any} w @returns {boolean} */
  const preview = w => w.listeners.headers[0](w.request({ type: 'main_frame', tabId: -1, cookieStoreId: 'firefox-default', requestHeaders: [{ name: 'x-firefox-ai', value: '1' }] })).cancel === true
  const remove = async (/** @type {any} */ w, /** @type {string} */ cookieStoreId) => {
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId } })
    await w.advance(50)
  }

  const w = world({ containers: { [ID]: RELAY } })
  w.answer = named
  await w.advance(50)
  assert.deepEqual(w.webrtc, ours)
  await remove(w, ID)
  assert.deepEqual(w.webrtc, ours)
  assert.equal(preview(w), true)
  assert.deepEqual(w.store.containers, { [ID]: MARK })
  const d = w.request()
  assert.ok(nowhere(w.route(d)))
  assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true })
  assert.ok(nowhere(w.route(w.request({ type: 'speculative' }))))
  assert.ok(nowhere(w.route(w.request({ type: 'speculative', cookieStoreId: OTHER }))))
  let h = await w.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.on, h.webRTC.assigned, h.webRTC.ok, h.webRTC.lockedBy, h.prediction.lockedBy], [true, true, true, [], []])
  h = await w.message({ cmd: 'setLimitWebRTC', on: false })
  assert.deepEqual([h.ok === false, h.webRTC.on, h.webRTC.assigned, w.webrtc], [false, false, true, free])
  h = await w.message({ cmd: 'setLimitWebRTC', on: true })
  assert.deepEqual([h.webRTC.on, w.webrtc], [true, ours])
  assert.deepEqual(w.prediction, on)
  await w.advance(3_600_000)
  await w.message({ cmd: 'setStrict', on: false })
  await w.advance(50)
  assert.deepEqual(w.webrtc, ours)
  assert.equal(preview(w), true)

  const t = world({ containers: { [ID]: TOR } })
  await t.advance(50)
  assert.deepEqual([t.webrtc, t.prediction], [ours, off])
  await remove(t, ID)
  assert.deepEqual([t.webrtc, t.prediction, preview(t)], [ours, off, true])
  h = await t.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.on, h.webRTC.assigned, h.webRTC.locked, h.webRTC.lockedBy, h.prediction.lockedBy, h.prediction.locked], [true, true, true, [GONE], [GONE], true])
  h = await t.message({ cmd: 'setLimitWebRTC', on: false })
  assert.equal(h.ok, false)
  assert.equal(h.error, 'Locked on until Firefox or Bulkhead restarts, because a deleted container was on Tor. Tor cannot carry calls, so a call would show your real or VPN address.')
  assert.deepEqual(h.heldBy, { names: [], stored: false, gone: true })
  assert.deepEqual([t.store.limitWebRTC, t.webrtc, h.webRTC.on], [undefined, ours, true])
  await t.set({ limitWebRTC: false })
  await t.advance(50)
  assert.deepEqual(t.webrtc, ours)
  assert.deepEqual((await t.message({ cmd: 'getHardening' })).webRTC.on, true)
  await t.message({ cmd: 'setHardening', on: true })
  h = await t.message({ cmd: 'setHardening', on: false })
  assert.deepEqual([t.prediction, h.enabled, h.prediction.lockedBy], [off, false, [GONE]])
  assert.deepEqual(await t.message({ cmd: 'assign', cookieStoreId: OTHER, host: 'tor:tor' }), { ok: true })
  assert.deepEqual(await t.message({ cmd: 'assign', cookieStoreId: 'firefox-container-3', host: 'tor:tor' }), { ok: true })
  await remove(t, 'firefox-container-3')
  h = await t.message({ cmd: 'getHardening' })
  assert.deepEqual(h.webRTC.lockedBy, [OTHER, GONE])
  assert.deepEqual(h.heldBy, { names: [OTHER], stored: false, gone: true })
  assert.match((await t.message({ cmd: 'setLimitWebRTC', on: false })).error, /^Locked on while firefox-container-2 is on Tor\. /)
  await t.message({ cmd: 'unassign', cookieStoreId: OTHER })
  await t.advance(50)
  assert.deepEqual([t.webrtc, t.prediction], [ours, off])

  const m = world({ containers: { [ID]: TOR, [OTHER]: RELAY }, limitWebRTC: false })
  m.answer = named
  await m.advance(50)
  m.store.containers[ID] = RELAY
  m.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  m.fire('identityRemoved', { contextualIdentity: { cookieStoreId: OTHER } })
  assert.deepEqual([m.eval(`state.removedOn.get('${ID}')`), m.eval(`state.removedOn.get('${OTHER}')`)], ['tor', 'exit'])
  await m.advance(50)
  assert.deepEqual([m.eval(`state.removedOn.get('${ID}')`), m.eval(`state.removedOn.get('${OTHER}')`), m.webrtc, m.prediction, m.store.containers], ['tor', 'exit', ours, off, { [ID]: MARK, [OTHER]: MARK }])

  for (const c of [RELAY, TOR]) {
    const u = world({ containers: { [ID]: c } })
    u.answer = named
    await u.advance(50)
    assert.deepEqual(await u.message({ cmd: 'unassign', cookieStoreId: ID }), { ok: true })
    await remove(u, ID)
    assert.deepEqual([u.webrtc, u.prediction, preview(u), u.eval('state.removed.size'), u.eval('state.removedOn.size')], [free, on, false, 0, 0])
    h = await u.message({ cmd: 'getHardening' })
    assert.deepEqual([h.webRTC.assigned, h.webRTC.lockedBy, h.prediction.lockedBy], [false, [], []])
  }
  const n = world({})
  await n.advance(50)
  await remove(n, ID)
  assert.deepEqual([n.webrtc, n.prediction, preview(n)], [free, on, false])

  const two = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
  two.answer = named
  await two.advance(50)
  await remove(two, ID)
  assert.deepEqual(await two.message({ cmd: 'unassign', cookieStoreId: OTHER }), { ok: true })
  await two.advance(50)
  assert.deepEqual([two.webrtc, preview(two), two.store.containers], [ours, true, { [ID]: MARK }])

  for (const x of [w, t, two]) assert.deepEqual(x.store.containers[ID], MARK)
  const next = world(JSON.parse(JSON.stringify(t.store)))
  next.webrtc = { ...ours }
  next.prediction = { ...off }
  await next.advance(50)
  assert.deepEqual([next.webrtc, next.prediction, preview(next)], [free, on, false])
})

test('a container removed before settings are read holds what the first read shows it had', LIMIT, async () => {
  const ours = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
  const free = { value: 'default', levelOfControl: 'controllable_by_this_extension' }
  const off = { value: false, levelOfControl: 'controlled_by_this_extension' }
  const on = { value: true, levelOfControl: 'controllable_by_this_extension' }
  const preview = (/** @type {any} */ w) => w.listeners.headers[0](w.request({ type: 'main_frame', tabId: -1, cookieStoreId: 'firefox-default', requestHeaders: [{ name: 'x-firefox-ai', value: '1' }] })).cancel === true
  /** @param {Record<string, unknown>} storage @param {number} failing */
  const early = async (storage, failing = 0) => {
    const w = world(storage)
    w.answer = named
    w.failReads = failing
    w.webrtc = { ...ours }
    w.prediction = { ...off }
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
    assert.equal(w.eval('state.ready'), false)
    assert.equal(w.eval(`state.removedOn.get('${ID}')`), 'unread')
    await w.advance(8000)
    assert.equal(w.eval('state.ready'), true)
    const d = w.request()
    assert.ok(nowhere(await w.route(d)))
    return w
  }
  for (const failing of [0, 1, 2]) {
    let w = await early({ containers: { [ID]: TOR } }, failing)
    assert.deepEqual([w.eval(`state.removedOn.get('${ID}')`), w.webrtc, w.prediction, preview(w), w.store.containers], ['tor', ours, off, true, { [ID]: MARK }], String(failing))
    assert.deepEqual((await w.message({ cmd: 'getHardening' })).webRTC.lockedBy, ['Deleted container'])
    w = await early({ containers: { [ID]: RELAY }, limitWebRTC: false }, failing)
    assert.deepEqual([w.eval(`state.removedOn.get('${ID}')`), w.webrtc, w.prediction, preview(w)], ['exit', free, on, true], String(failing))
    w = await early({ containers: { [ID]: RELAY } }, failing)
    assert.deepEqual([w.eval(`state.removedOn.get('${ID}')`), w.webrtc, w.prediction, preview(w)], ['exit', ours, on, true], String(failing))
    assert.ok(!w.logs.some((/** @type {string} */ l) => l.includes('prefetching held off')), String(failing))
    w = await early({ containers: { [OTHER]: RELAY2 }, limitWebRTC: false }, failing)
    assert.deepEqual([w.eval(`state.removedOn.has('${ID}')`), w.eval(`state.removed.has('${ID}')`), w.webrtc, w.prediction], [false, true, free, on], String(failing))
    w = await early({}, failing)
    assert.deepEqual([w.eval(`state.removedOn.has('${ID}')`), w.eval(`state.removed.has('${ID}')`), w.webrtc, w.prediction, preview(w)], [false, true, free, on, false], String(failing))
    assert.ok(!w.logs.some((/** @type {string} */ l) => l.includes('prefetching held off') || l.includes('WebRTC policy set')), String(failing))
    assert.deepEqual((await w.message({ cmd: 'getHardening' })).webRTC.assigned, false)
  }

  const stuck = world({ containers: { [ID]: RELAY }, limitWebRTC: false })
  stuck.webrtc = { ...ours }
  stuck.prediction = { ...off }
  stuck.eval('unassign = async () => { throw new Error("storage did not take it") }')
  stuck.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  await stuck.advance(8000)
  assert.deepEqual([stuck.eval(`state.removedOn.get('${ID}')`), stuck.webrtc, stuck.prediction, ID in stuck.store.containers, stuck.eval(`'${ID}' in state.containers`)], ['exit', free, on, true, false])
  const twice = world({ containers: { [ID]: RELAY } })
  twice.webrtc = { ...ours }
  twice.failReads = 1
  twice.listeners.storage.push(() => {
    twice.failReads = 3
  })
  twice.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  await twice.advance(500)
  assert.deepEqual([twice.eval('state.ready'), twice.eval(`state.removedOn.get('${ID}')`), twice.store.containers], [false, 'exit', { [ID]: MARK }])
  twice.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  assert.equal(twice.eval(`state.removedOn.get('${ID}')`), 'exit')
  await twice.advance(8000)
  assert.deepEqual([twice.eval('state.ready'), twice.eval(`state.removedOn.get('${ID}')`), twice.webrtc], [true, 'exit', ours])

  const w = world({ containers: 'x' })
  w.webrtc = { ...ours }
  w.prediction = { ...off }
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  await w.advance(8000)
  assert.equal(w.eval('state.ready'), false)
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true })
  await w.advance(50)
  assert.deepEqual([w.eval('state.ready'), w.eval(`state.removedOn.get('${ID}')`), w.webrtc, w.prediction, preview(w)], [true, 'unread', ours, off, true])
  await w.message({ cmd: 'setStrict', on: false })
  await w.message({ cmd: 'assign', cookieStoreId: OTHER, host: 'mullvad-direct' })
  await w.message({ cmd: 'unassign', cookieStoreId: OTHER })
  await w.advance(50)
  assert.deepEqual([w.eval(`state.removedOn.get('${ID}')`), w.webrtc, w.prediction], ['unread', ours, off])
  assert.deepEqual((await w.message({ cmd: 'getHardening' })).prediction.lockedBy, ['Deleted container'])
})

test('a container removed before settings are read is on record, and its stored exit is never taken up', LIMIT, async () => {
  for (const failing of [1, 2]) {
    const w = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
    w.answer = named
    w.failReads = failing
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: 'firefox-container-7' } })
    assert.equal(w.eval('state.ready'), false)
    /** @type {string[]} */
    const seen = []
    const look = async () => {
      const d = w.request()
      const a = await w.route(d)
      seen.push(nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a.type)
      assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(a) }), { cancel: true }, String(failing))
    }
    for (let i = 0; i < 40; i++) {
      await w.advance(100)
      await look()
    }
    assert.deepEqual([...new Set(seen)], ['nowhere'], String(failing))
    assert.equal(w.eval('state.ready'), true)
    assert.deepEqual(w.store.containers, { [ID]: MARK, [OTHER]: RELAY2 }, String(failing))
    assert.equal(w.eval(`Object.keys(state.containers).join()`), OTHER)
    const beside = w.request({ cookieStoreId: OTHER })
    assert.deepEqual(w.gate({ ...beside, proxyInfo: w.via(await w.route(beside)) }), {})
    const none = w.request({ cookieStoreId: 'firefox-container-7' })
    assert.ok(nowhere(await w.route(none)))
    assert.deepEqual(w.gate({ ...none, proxyInfo: null }), { cancel: true })
  }
})

test('past a thousand removed containers a removal is left alone, and its exit stays in force', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
  w.answer = named
  await w.advance(50)
  w.eval('for (let i = 0; i < 999; i++) state.removed.add(`firefox-container-${5000 + i}`)')
  const on = async (/** @type {string} */ cookieStoreId) => {
    const d = w.request({ cookieStoreId })
    const a = await w.route(d)
    return [nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a.type, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: OTHER } })
  await w.advance(50)
  assert.equal(w.eval('state.removed.size'), 1000)
  assert.deepEqual(await on(ID), ['nowhere', true])
  assert.deepEqual(await on(OTHER), [RELAY2.ip, false])
  assert.deepEqual(w.store.containers, { [ID]: MARK, [OTHER]: RELAY2 })
  assert.deepEqual(Object.keys((await w.message({ cmd: 'getState' })).containers), [OTHER])
  w.store.containers['firefox-container-3'] = RELAY
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: 'firefox-container-3' } })
  await w.advance(50)
  assert.deepEqual(Object.keys(w.store.containers), [ID, OTHER, 'firefox-container-3'])
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  assert.equal(w.eval('state.removed.size'), 1000)
})

test('an exit stored for a container that memory has not taken up yet goes on record with its removal', LIMIT, async () => {
  const w = world({ containers: { [OTHER]: RELAY2 } })
  w.answer = named
  await w.advance(50)
  w.store.containers[ID] = RELAY
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  for (let i = 0; i < 10; i++) {
    const d = w.request()
    const a = await w.route(d)
    assert.ok(nowhere(a) || (i === 0 && a.type === 'direct'), JSON.stringify(a))
    await w.advance(10)
  }
  assert.deepEqual(w.store.containers, { [OTHER]: RELAY2, [ID]: MARK })
  const d = w.request()
  assert.ok(nowhere(await w.route(d)))
  assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true })
})

test('an exit left for a container Firefox does not list can be taken off, and none is given to such a container', LIMIT, async () => {
  const ours = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
  const off = { value: false, levelOfControl: 'controlled_by_this_extension' }
  const on = { value: true, levelOfControl: 'controllable_by_this_extension' }
  const DEAD = 'firefox-container-7'
  const ON_PORT = { ...TOR, host: `tor:${PORT.id}`, port: PORT.port }
  const LOCKED = /^Locked on while a deleted container is still set to use Tor\. Remove its exit in the table above, and the lock ends when Firefox or Bulkhead next restarts\. Tor cannot carry calls/

  let store = { containers: { [DEAD]: ON_PORT, [ID]: RELAY }, torPorts: [PORT], limitWebRTC: false }
  for (const start of [1, 2]) {
    const w = world(store)
    w.identities = [ID, OTHER]
    w.answer = named
    await w.advance(8000)
    assert.deepEqual([w.eval(`'${DEAD}' in state.containers`), w.eval('state.removed.size + state.removedOn.size'), w.webrtc, w.prediction], [true, 0, ours, off], String(start))
    const h = await w.message({ cmd: 'getHardening' })
    assert.deepEqual([h.webRTC.on, h.webRTC.lockedBy, h.prediction.lockedBy], [true, ['Deleted container'], ['Deleted container']])
    assert.deepEqual(h.heldBy, { names: [], stored: true, gone: false })
    assert.match((await w.message({ cmd: 'setLimitWebRTC', on: false })).error, LOCKED)
    assert.equal((await w.message({ cmd: 'setTorEnabled', on: false })).ok, false)
    assert.equal((await w.message({ cmd: 'removeTorPort', id: PORT.id })).ok, false)
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true, already: true })
    assert.equal((await w.message({ cmd: 'getState' })).containers[DEAD].host, ON_PORT.host)
    await w.advance(1000)
    assert.deepEqual([Object.keys(w.store.containers), w.webrtc, w.prediction], [[DEAD, ID], ours, off], String(start))
    store = JSON.parse(JSON.stringify(w.store))
  }

  const w = world(store)
  w.identities = [ID, OTHER]
  w.answer = named
  await w.advance(8000)
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: DEAD }), { ok: true })
  await w.advance(50)
  assert.deepEqual([w.store.containers, w.eval(`'${DEAD}' in state.containers`), w.eval('[...state.removed]'), w.eval('[...state.removedOn]')], [{ [DEAD]: MARK, [ID]: RELAY }, false, [DEAD], [[DEAD, 'tor']]])
  assert.ok(!(DEAD in (await w.message({ cmd: 'getState' })).containers))
  assert.deepEqual([w.webrtc, w.prediction], [ours, off])
  let h = await w.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.on, h.webRTC.assigned, h.webRTC.lockedBy, h.prediction.lockedBy], [true, true, ['Deleted container'], ['Deleted container']])
  assert.deepEqual(h.heldBy, { names: [], stored: false, gone: true })
  const blind = world({ containers: { [DEAD]: ON_PORT }, torPorts: [PORT] })
  blind.identities = null
  await blind.advance(8000)
  h = await blind.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.lockedBy, h.heldBy], [[DEAD], { names: [DEAD], stored: false, gone: false }])
  assert.match((await blind.message({ cmd: 'setLimitWebRTC', on: false })).error, /^Locked on while firefox-container-7 is on Tor\. /)
  h = await w.message({ cmd: 'setLimitWebRTC', on: true })
  assert.deepEqual([h.ok === false, h.webRTC.on, w.webrtc], [false, true, ours])
  h = await w.message({ cmd: 'setLimitWebRTC', on: false })
  assert.deepEqual([h.ok === false, h.webRTC.on, w.webrtc], [true, true, ours])
  assert.equal((await w.message({ cmd: 'removeTorPort', id: PORT.id })).ok, true)
  assert.equal((await w.message({ cmd: 'setTorEnabled', on: false })).ok, true)
  assert.ok(nowhere(w.route(w.request({ cookieStoreId: DEAD }))))
  const next = world(w.store)
  next.identities = [ID, OTHER]
  await next.advance(8000)
  assert.deepEqual([Object.keys(next.eval('state.containers')), next.eval('state.removedOn.size'), next.webrtc, next.prediction], [[ID], 0, ours, on])

  const plain = world({ containers: { [DEAD]: ON_EXIT, 'firefox-container-8': RELAY }, customExits: [EXIT] })
  plain.identities = []
  plain.answer = named
  await plain.advance(50)
  assert.deepEqual(plain.webrtc, ours)
  assert.equal((await plain.message({ cmd: 'customDelete', id: EXIT.id })).ok, false)
  for (const cookieStoreId of [DEAD, 'firefox-container-8']) assert.deepEqual(await plain.message({ cmd: 'unassign', cookieStoreId }), { ok: true })
  await plain.advance(50)
  assert.deepEqual([plain.store.containers, plain.webrtc], [{ [DEAD]: MARK, 'firefox-container-8': MARK }, ours])
  assert.equal((await plain.message({ cmd: 'customDelete', id: EXIT.id })).ok, true)

  const a = world({ customExits: [EXIT] })
  a.identities = [ID]
  a.tabs.push({ id: 4, cookieStoreId: DEAD, url: 'https://example.com/' })
  await a.advance(50)
  a.fire('identityRemoved', { contextualIdentity: { cookieStoreId: DEAD } })
  await a.advance(50)
  assert.equal((await a.message({ cmd: 'getState', tabId: 4 }, POPUP)).removed, false)
  const before = kept(a)
  const reads = a.reads
  for (const cookieStoreId of [DEAD, 'firefox-container-99', 'firefox-container-', 'firefox-container-x', 'firefox-container-1x', 'firefox-container-01']) {
    for (const host of ['mullvad-direct', 'tor:tor', `custom:${EXIT.id}`, RELAY.host]) {
      for (const sender of [POPUP, SETTINGS]) assert.deepEqual(await a.message({ cmd: 'assign', cookieStoreId, host }, sender), { ok: false, error: 'bad assignment', code: 'gone' }, `${cookieStoreId} ${host}`)
    }
  }
  for (const [cookieStoreId, host] of [['firefox-other', 'mullvad-direct'], ['', 'mullvad-direct'], [7, 'mullvad-direct'], [DEAD, 7], [DEAD, undefined], [undefined, undefined]]) {
    assert.deepEqual(await a.message({ cmd: 'assign', cookieStoreId, host }, POPUP), { ok: false, error: 'bad assignment' }, `${cookieStoreId} ${host}`)
  }
  await a.advance(50)
  assert.equal(kept(a), before)
  assert.deepEqual([a.reads, a.fetches.length], [reads, 0])
  for (const cookieStoreId of [ID, 'firefox-default', 'firefox-private']) {
    assert.deepEqual(await a.message({ cmd: 'assign', cookieStoreId, host: 'mullvad-direct' }, POPUP), { ok: true }, cookieStoreId)
    assert.deepEqual(await a.message({ cmd: 'assign', cookieStoreId, host: `custom:${EXIT.id}` }, POPUP), { ok: true }, cookieStoreId)
  }
  assert.deepEqual(await a.message({ cmd: 'assign', cookieStoreId: ID, host: 'tor:tor' }, POPUP), { ok: true })
  assert.deepEqual(Object.keys(a.store.containers), [ID, 'firefox-default', 'firefox-private'])
  a.identities = [OTHER]
  assert.deepEqual(await a.message({ cmd: 'assign', cookieStoreId: OTHER, host: 'mullvad-direct' }, POPUP), { ok: true })
  assert.deepEqual(await a.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }, POPUP), { ok: false, error: 'bad assignment', code: 'gone' })
  assert.equal(a.store.containers[ID].provider, 'tor')
  assert.deepEqual(await a.message({ cmd: 'unassign', cookieStoreId: ID }), { ok: true })
  assert.deepEqual(a.store.containers[ID], MARK)

  const mute = world({})
  mute.identities = null
  await mute.advance(50)
  assert.deepEqual(await mute.message({ cmd: 'assign', cookieStoreId: DEAD, host: 'mullvad-direct' }, POPUP), { ok: true })
  assert.deepEqual(Object.keys(mute.store.containers), [DEAD])
  const odd = world({})
  odd.ctx.browser.contextualIdentities.query = async () => /** @type {any} */ (undefined)
  await odd.advance(50)
  assert.deepEqual(await odd.message({ cmd: 'assign', cookieStoreId: DEAD, host: 'mullvad-direct' }, POPUP), { ok: true })
  mute.fire('identityRemoved', { contextualIdentity: { cookieStoreId: DEAD } })
  await mute.advance(50)
  assert.deepEqual(await mute.message({ cmd: 'assign', cookieStoreId: DEAD, host: 'mullvad-direct' }, POPUP), { ok: false, code: 'unsaid', error: fmt.UNSAID })
})

test('a container Firefox creates on a number that has an exit is blocked, and starts on a Tor login of its own once it is given that exit', LIMIT, async () => {
  const CHECKED = { ...TOR, check: 'torproject' }
  const THIRD = 'firefox-container-3'
  const w = world({ containers: { [ID]: CHECKED, [OTHER]: { ...TOR, host: `tor:${PORT.id}`, port: PORT.port }, [THIRD]: ON_EXIT }, customExits: [EXIT], torPorts: [{ id: 'tor', check: 'torproject' }, PORT] })
  w.answer = () => ({ status: 200, body: JSON.stringify({ IsTor: true, IP: '185.220.101.34' }) })
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
  await w.advance(2000)
  w.eval(`seenFor.set('${ID}', 'example.com')`)
  w.eval('updateAllBadges()')
  await w.advance(50)
  /** @param {string} cookieStoreId @param {string} [url] */
  const sent = async (cookieStoreId, url = 'https://example.com/') => {
    const d = w.request({ cookieStoreId, url })
    const a = await w.route(d)
    return [a[0].host, a[0].port, a[0].username, a[0].password, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  const old = { one: await sent(ID), two: await sent(ID, 'https://example.org/'), other: await sent(OTHER), third: await sent(THIRD) }
  assert.deepEqual(old.one.slice(0, 2), ['127.0.0.1', 9050])
  assert.deepEqual(await sent(ID), old.one)
  assert.match(w.badges[4].title, /address for this site last seen 185\.220\.101\.34/)
  const before = kept(w)
  const [stored, ...held] = JSON.parse(before)
  /** @param {Record<string, object>} records @param {object[]} [locks] */
  const withMade = (records, locks = held) => [{ ...stored, madeOn: Object.keys(records), kept: records, nameSalt: w.store.nameSalt }, ...locks]
  const { contextualIdentities } = w.ctx.browser
  const list = [{ cookieStoreId: ID, name: 'Fresh' }, { cookieStoreId: OTHER, name: 'Other' }, { cookieStoreId: THIRD, name: 'Third' }]
  contextualIdentities.query = async () => list

  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: 'Fresh' } })
  assert.deepEqual([meets(w, ID), w.eval(`torLogins.ids().includes('${ID}')`), w.eval(`seenFor.has('${ID}')`)], ['nowhere', false, false])
  assert.deepEqual([await sent(OTHER), await sent(THIRD)], [old.other, old.third])
  await w.advance(50)
  assert.equal(w.badges[4].title, fmt.HELD.badge)
  assert.deepEqual([JSON.parse(kept(w)), w.eval('[...state.removed]'), Object.keys(w.eval('state.containers'))], [withMade({ [ID]: by({ ask: ['Fresh'], was: [] }, w.store.nameSalt) }), [ID], [OTHER, THIRD]])
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'tor:tor', name: 'Fresh' }, SETTINGS), { ok: true })
  await w.advance(2000)
  const now = { one: await sent(ID), two: await sent(ID, 'https://example.org/') }
  for (const k of /** @type {('one' | 'two')[]} */ (['one', 'two'])) {
    assert.deepEqual([now[k].slice(0, 3), now[k][4]], [old[k].slice(0, 3), false], k)
    assert.match(String(now[k][3]), /^[0-9a-f]{32,64}$/, k)
    assert.notEqual(now[k][3], old[k][3], k)
  }
  assert.deepEqual([await sent(OTHER), await sent(THIRD)], [old.other, old.third])
  assert.deepEqual([w.eval(`state.containers['${ID}'].health`), w.store.kept[ID]], ['up', by({ ask: [], now: 'Fresh', was: [] }, w.store.nameSalt)])

  // one on another kind of exit is blocked too, a number with no exit is left alone
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: THIRD, name: 'Third' } })
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: 'firefox-container-9', name: 'Nine' } })
  for (const odd of [undefined, {}, { contextualIdentity: null }, { contextualIdentity: {} }, { contextualIdentity: { cookieStoreId: 7 } }]) w.fire('identityCreated', odd)
  await w.advance(50)
  assert.deepEqual([meets(w, THIRD), await sent(ID), w.store.containers[THIRD], w.store.madeOn, Object.keys(w.store.kept)], ['nowhere', now.one, ON_EXIT, [ID, THIRD], [ID, THIRD]])
  assert.deepEqual(await w.route(w.request({ cookieStoreId: 'firefox-container-9' })), { type: 'direct' })

  // the new container's own reason, not the refusal of the old one's address
  w.eval(`markHealth('${ID}', 'nottor', '', '198.51.100.77')`)
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: 'Fresh' } })
  await w.advance(50)
  assert.equal(w.badges[4].title, fmt.HELD.badge)
  const shut = w.request()
  assert.deepEqual(w.gate({ ...shut, proxyInfo: w.via(await w.route(shut)) }), { cancel: true })

  // settings aren't read yet, so there's no login to forget
  const early = world({ containers: { [ID]: TOR } })
  early.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: 'Early' } })
  assert.deepEqual([early.eval('state.ready'), early.eval('torLogins.ids().length')], [false, 0])
  await early.advance(50)
  assert.deepEqual([meets(early, ID), early.eval('[...state.removed]'), early.store.containers], ['nowhere', [ID], { [ID]: TOR }])
})

test('"Remove exit" for a container Firefox does not list closes its number, so a tab still open in it goes nowhere', LIMIT, async () => {
  const ours = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
  const off = { value: false, levelOfControl: 'controlled_by_this_extension' }
  const DEAD = 'firefox-container-7'
  const BARE = 'firefox-container-8'
  const TYPES = ['main_frame', 'sub_frame', 'xmlhttprequest', 'websocket', 'beacon', 'image']
  /** @param {any} w @param {object} over */
  const judged = async (w, over) => {
    const d = w.request(over)
    const a = await w.route(d)
    return [nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a === null ? 'null' : a.type, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  /** @param {string[] | null | undefined} identities @param {object} [had] */
  const left = async (identities, had = ON_EXIT) => {
    const w = world({ containers: { [DEAD]: had, [ID]: RELAY, 'firefox-default': TUNNEL, 'firefox-private': RELAY2 }, customExits: [EXIT] })
    if (identities === undefined) w.ctx.browser.contextualIdentities.query = async () => /** @type {any} */ (undefined)
    else w.identities = identities
    w.answer = named
    w.tabs = [{ id: 4, cookieStoreId: DEAD, url: 'https://example.com/' }]
    await w.advance(50)
    return w
  }

  for (const [name, identities] of /** @type {[string, null | undefined][]} */ ([['no list', null], ['an answer that is no list', undefined]])) {
    for (const sender of [POPUP, SETTINGS]) {
      const w = await left(identities)
      const before = kept(w)
      for (const cookieStoreId of [DEAD, ID, BARE]) assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId }, sender), { ok: false, code: 'unsaid', error: fmt.UNSAID }, name)
      await w.advance(50)
      assert.deepEqual([await judged(w, { cookieStoreId: DEAD }), await judged(w, { cookieStoreId: ID }), kept(w), w.eval('state.removed.size')], [[EXIT.host, false], [RELAY.ip, false], before, 0], name)
      for (const cookieStoreId of ['firefox-default', 'firefox-private']) assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId }, sender), { ok: true }, name)
    }
  }

  // some of these turn into a real id as text
  const odd = await left([ID, OTHER])
  const untouched = kept(odd)
  for (const cookieStoreId of [[DEAD], [ID], ['firefox-default'], { toString: () => DEAD }, 7, null, undefined]) {
    for (const sender of [POPUP, SETTINGS]) assert.deepEqual(await odd.message({ cmd: 'unassign', cookieStoreId }, sender), { ok: false, error: 'bad assignment' }, JSON.stringify(cookieStoreId))
  }
  await odd.advance(50)
  assert.deepEqual([kept(odd), await judged(odd, { cookieStoreId: DEAD }), await judged(odd, { cookieStoreId: ID })], [untouched, [EXIT.host, false], [RELAY.ip, false]])

  for (const [name, identities] of /** @type {[string, string[]][]} */ ([['a list without it', [ID, OTHER]], ['an empty list', []]])) {
    for (const sender of [POPUP, SETTINGS]) {
      const w = await left(identities)
      assert.deepEqual(await judged(w, { cookieStoreId: DEAD }), [EXIT.host, false], name)
      assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: DEAD }, sender), { ok: true }, name)
      for (const type of TYPES) {
        for (const tabId of [4, -1]) assert.deepEqual(await judged(w, { cookieStoreId: DEAD, type, tabId }), ['nowhere', true], `${name} ${type} ${tabId}`)
      }
      assert.deepEqual([w.store.containers[DEAD], w.eval(`'${DEAD}' in state.containers`), w.eval('[...state.removed]')], [MARK, false, [DEAD]], name)
      assert.equal((await w.message({ cmd: 'getState', tabId: 4 }, POPUP)).removed, true, name)
      await w.advance(50)
      assert.equal(w.badges[4].title, 'Blocked: container deleted. Close this tab.', name)
      assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: DEAD, host: 'mullvad-direct' }, sender), { ok: false, error: 'bad assignment', code: 'gone' }, name)
      await w.advance(24 * 60 * 60 * 1000)
      assert.deepEqual(await judged(w, { cookieStoreId: DEAD }), ['nowhere', true], name)
      assert.equal((await w.message({ cmd: 'customDelete', id: EXIT.id })).ok, true, name)
      for (const cookieStoreId of ['firefox-default', 'firefox-private', BARE]) assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId }, sender), { ok: true }, name)
      await w.advance(50)
      assert.deepEqual([Object.keys(w.store.containers), w.eval('[...state.removed]')], [[DEAD, ID], [DEAD]], name)
      for (const [cookieStoreId, tabId] of [['firefox-default', 6], ['firefox-private', 7], [BARE, 8]]) assert.deepEqual(await judged(w, { cookieStoreId, tabId }), ['direct', false], `${name} ${cookieStoreId}`)
    }
  }

  // the row was drawn as deleted, but Firefox lists the id again
  const back = await left([ID, OTHER, DEAD])
  const stood = kept(back)
  for (const sender of [POPUP, SETTINGS]) {
    assert.deepEqual(await back.message({ cmd: 'unassign', cookieStoreId: DEAD, gone: true }, sender), { ok: false, code: 'listed', error: fmt.LISTED })
    await back.advance(50)
    assert.deepEqual([kept(back), await judged(back, { cookieStoreId: DEAD }), back.eval('state.removed.size')], [stood, [EXIT.host, false], 0])
  }
  const still = await left([ID, OTHER])
  assert.deepEqual(await still.message({ cmd: 'unassign', cookieStoreId: DEAD, gone: true }, SETTINGS), { ok: true })
  assert.deepEqual([await judged(still, { cookieStoreId: DEAD }), still.eval('[...state.removed]')], [['nowhere', true], [DEAD]])
  // only a literal true counts as gone
  for (const gone of [false, 'true', 1, undefined]) {
    const plain = await left([ID, OTHER, DEAD])
    assert.deepEqual(await plain.message({ cmd: 'unassign', cookieStoreId: DEAD, gone }, SETTINGS), { ok: true }, String(gone))
    assert.deepEqual(await judged(plain, { cookieStoreId: DEAD }), ['direct', false], String(gone))
  }

  // the question named another container
  const other = await left([ID, OTHER, DEAD])
  const asWas = kept(other)
  for (const sender of [POPUP, SETTINGS]) {
    assert.deepEqual(await other.message({ cmd: 'unassign', cookieStoreId: DEAD, name: 'Work' }, sender), { ok: false, code: 'changed', error: fmt.CHANGED })
    await other.advance(50)
    assert.deepEqual([kept(other), await judged(other, { cookieStoreId: DEAD })], [asWas, [EXIT.host, false]])
  }
  assert.deepEqual(await other.message({ cmd: 'unassign', cookieStoreId: DEAD, name: DEAD }, SETTINGS), { ok: true })
  assert.deepEqual(await judged(other, { cookieStoreId: DEAD }), ['direct', false])

  const live = await left([ID, OTHER, DEAD])
  assert.deepEqual(await live.message({ cmd: 'unassign', cookieStoreId: DEAD }, POPUP), { ok: true })
  await live.advance(50)
  assert.deepEqual([await judged(live, { cookieStoreId: DEAD }), live.eval('state.removed.size')], [['direct', false], 0])
  assert.deepEqual(await live.message({ cmd: 'assign', cookieStoreId: DEAD, host: 'mullvad-direct' }, POPUP), { ok: true })

  const ON_TOR = { ...TOR }
  for (const [name, tabs] of /** @type {[string, { id: number, cookieStoreId: string, url: string }[]][]} */ ([
    ['a tab open in it', [{ id: 4, cookieStoreId: DEAD, url: 'https://example.com/' }]],
    ['no tab in it', [{ id: 5, cookieStoreId: ID, url: 'https://example.org/' }]],
    ['no tab at all', []]
  ])) {
    const w = world({ containers: { [DEAD]: ON_TOR }, limitWebRTC: false })
    w.identities = [ID]
    w.tabs = tabs
    await w.advance(50)
    assert.deepEqual([w.webrtc, w.prediction], [ours, off], name)
    assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: DEAD }), { ok: true }, name)
    await w.advance(24 * 60 * 60 * 1000)
    assert.deepEqual([w.webrtc, w.prediction, w.eval(`state.removedOn.get('${DEAD}')`)], [ours, off, 'tor'], name)
    const h = await w.message({ cmd: 'getHardening' })
    assert.deepEqual([h.heldBy, h.webRTC.lockedBy], [{ names: [], stored: false, gone: true }, ['Deleted container']], name)
    assert.equal((await w.message({ cmd: 'setLimitWebRTC', on: false })).ok, false, name)
    assert.ok(nowhere(await w.route(w.request({ cookieStoreId: DEAD }))), name)
  }
  // the write fails, but the id is closed for the session anyway
  const stuck = world({ containers: { [DEAD]: ON_TOR }, limitWebRTC: false })
  stuck.identities = [ID]
  await stuck.advance(50)
  stuck.ctx.browser.storage.local.set = async () => {
    throw new Error('disk full')
  }
  assert.equal(await stuck.message({ cmd: 'unassign', cookieStoreId: DEAD }).then(() => 'answered', () => 'failed'), 'failed')
  await stuck.advance(50)
  assert.deepEqual([stuck.webrtc, stuck.prediction, stuck.eval(`state.removedOn.get('${DEAD}')`), nowhere(await stuck.route(stuck.request({ cookieStoreId: DEAD })))], [ours, off, 'tor', true])
})

test('a container Firefox does not list is named as its row in the table is, never after its exit', LIMIT, async () => {
  const DEAD = 'firefox-container-7'
  const DEAD2 = 'firefox-container-8'
  const ON_PORT = { ...TOR, host: `tor:${PORT.id}`, port: PORT.port }
  const lone = 'Remove its exit in the table above first.'
  const w = world({ containers: { [DEAD]: ON_EXIT, [OTHER]: RELAY }, customExits: [EXIT], torPorts: [PORT] })
  w.identities = [ID, OTHER]
  w.answer = named
  w.tabs = [{ id: 5, cookieStoreId: OTHER, url: 'https://example.org/' }, { id: 6, cookieStoreId: 'firefox-container-3', url: 'https://example.net/' }]
  await w.advance(50)
  assert.deepEqual((await w.message({ cmd: 'getState' })).names, { [DEAD]: 'Deleted container', [OTHER]: OTHER })
  assert.equal((await w.message({ cmd: 'customDelete', id: EXIT.id })).error, `A deleted container uses this exit. ${lone}`)
  w.eval(`markHealth('${DEAD}', 'pagesfail', 'NS_ERROR_NET_RESET')`)
  await w.advance(50)
  assert.match(w.badges[5].title, /^Protected: se-got-wg-001 · checked at \S[^·]* · blocked elsewhere: Deleted container$/)
  assert.equal(w.badges[6].title, 'Not protected: no exit set here · blocked elsewhere: Deleted container')

  await w.set({ containers: { [DEAD]: ON_EXIT, [ID]: ON_EXIT, [DEAD2]: ON_PORT } })
  await w.advance(50)
  assert.equal((await w.message({ cmd: 'customDelete', id: EXIT.id })).error, `${ID} and a deleted container use this exit. Move ${ID} to another exit first, and remove the deleted container's exit in the table above.`)
  assert.equal((await w.message({ cmd: 'removeTorPort', id: PORT.id })).error, `A deleted container uses this Tor. ${lone}`)
  assert.equal((await w.message({ cmd: 'setTorEnabled', on: false })).error, `A deleted container is on Tor. ${lone}`)
  const h = await w.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.lockedBy, h.heldBy], [['Deleted container'], { names: [], stored: true, gone: false }])
  await w.set({ containers: { [DEAD]: ON_EXIT, [DEAD2]: ON_EXIT, [ID]: ON_PORT, [OTHER]: ON_PORT } })
  await w.advance(50)
  assert.equal((await w.message({ cmd: 'customDelete', id: EXIT.id })).error, '2 deleted containers use this exit. Remove their exits in the table above first.')
  assert.equal((await w.message({ cmd: 'removeTorPort', id: PORT.id })).error, `${ID} and ${OTHER} use this Tor. Move them to another exit first.`)
  assert.deepEqual([w.store.customExits, w.store.torPorts.length, w.store.torEnabled], [[EXIT], 1, undefined])
  for (const id of [DEAD, DEAD2]) w.eval(`markHealth('${id}', 'pagesfail', 'NS_ERROR_NET_RESET')`)
  await w.advance(50)
  assert.equal(w.badges[6].title, 'Not protected: no exit set here · blocked elsewhere: Deleted container')
  assert.deepEqual((await w.message({ cmd: 'getState' })).unlisted, [DEAD, DEAD2])
  for (const cookieStoreId of [ID, OTHER]) {
    w.fire('identityUpdated', { contextualIdentity: { cookieStoreId, name: 'Twin' } })
    w.eval(`markHealth('${cookieStoreId}', 'down', 'NS_ERROR_PROXY_CONNECTION_REFUSED')`)
  }
  await w.advance(50)
  assert.equal(w.badges[6].title, 'Not protected: no exit set here · blocked elsewhere: Deleted container, Twin, Twin')

  const blind = world({ containers: { [DEAD]: ON_EXIT, [ID]: ON_EXIT }, customExits: [EXIT] })
  blind.identities = null
  await blind.advance(50)
  assert.deepEqual((await blind.message({ cmd: 'getState' })).names, { [DEAD]: DEAD, [ID]: ID })
  assert.equal((await blind.message({ cmd: 'customDelete', id: EXIT.id })).error, `${DEAD} and ${ID} use this exit. Move them to another exit first.`)
})

test('the notice for a server Mullvad took away tells a deleted container to have its exit removed', LIMIT, async () => {
  const DEAD = 'firefox-container-7'
  const out = { ts: T0 - HOUR, relays: [{ ...STORED[0], active: false }] }
  /** @param {Record<string, unknown>} containers @param {unknown} relayCache @returns {Promise<string[]>} */
  const told = async (containers, relayCache) => {
    const w = world({ containers, relayCache })
    w.identities = [ID]
    /** @type {string[]} */
    const said = []
    w.ctx.browser.notifications.create = (/** @type {string} */ id, /** @type {{ title: string, message: string }} */ o) => said.push(o.title, o.message)
    mullvad(w)
    await w.advance(40_000)
    return said
  }
  assert.deepEqual(await told({ [DEAD]: RELAY }, out), ['se-got-wg-001 is out of service', 'The server set for a deleted container is out of service. Remove its exit in Bulkhead\'s settings.'])
  assert.deepEqual(await told({ [ID]: RELAY }, out), ['se-got-wg-001 is out of service', `The server set for "${ID}" is out of service. Pick another in Bulkhead's settings.`])
  assert.deepEqual(await told({ [DEAD]: RELAY2 }, listAged(25)), ['se-sto-wg-001 has left Mullvad\'s server list', 'The server set for a deleted container is no longer listed. Remove its exit in Bulkhead\'s settings.'])
  assert.deepEqual(await told({ [ID]: RELAY2 }, listAged(25)), ['se-sto-wg-001 has left Mullvad\'s server list', `The server set for "${ID}" is no longer listed. It keeps working while it answers and is blocked if it stops; pick another in Bulkhead's settings when you can.`])
  // the one that still exists is named, whatever the order
  for (const containers of [{ [DEAD]: RELAY, [ID]: RELAY }, { [ID]: RELAY, [DEAD]: RELAY }, { [DEAD]: RELAY, 'firefox-container-8': RELAY, [ID]: RELAY }]) {
    assert.deepEqual(await told(containers, out), ['se-got-wg-001 is out of service', `The server set for "${ID}" is out of service. Pick another in Bulkhead's settings.`], Object.keys(containers).join())
  }
  assert.deepEqual(await told({ [DEAD]: RELAY, 'firefox-container-8': RELAY }, out), ['se-got-wg-001 is out of service', 'The server set for a deleted container is out of service. Remove its exit in Bulkhead\'s settings.'])
})

test('a container with no exit that is removed while the first read waits for Firefox holds nothing', LIMIT, async () => {
  const ours = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
  const free = { value: 'default', levelOfControl: 'controllable_by_this_extension' }
  const off = { value: false, levelOfControl: 'controlled_by_this_extension' }
  const on = { value: true, levelOfControl: 'controllable_by_this_extension' }
  const THIRD = 'firefox-container-3'
  const FOURTH = 'firefox-container-4'
  const LATE = 'firefox-container-7'
  /**
   * @param {Record<string, unknown>} storage
   * @param {(w: any) => void} during
   */
  const waiting = async (storage, during) => {
    const w = world(storage)
    w.answer = named
    w.webrtc = { ...ours }
    w.prediction = { ...off }
    const policy = w.ctx.browser.privacy.network.webRTCIPHandlingPolicy
    const get = policy.get
    let ran = false
    policy.get = async (/** @type {object} */ details) => {
      const now = await get(details)
      if (!ran && w.eval(`!state.ready && '${ID}' in state.containers`)) {
        ran = true
        during(w)
      }
      return now
    }
    return { w, ran: () => ran }
  }
  const remove = (/** @type {string} */ cookieStoreId) => (/** @type {any} */ w) => w.fire('identityRemoved', { contextualIdentity: { cookieStoreId } })

  let { w, ran } = await waiting({ containers: { [ID]: TOR }, limitWebRTC: false }, remove(LATE))
  await w.advance(8000)
  assert.deepEqual([ran(), w.eval('state.ready'), w.eval(`state.removed.has('${LATE}')`), w.eval(`state.removedOn.has('${LATE}')`)], [true, true, true, false])
  assert.ok(nowhere(w.route(w.request({ cookieStoreId: LATE }))))
  let h = await w.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.lockedBy, w.webrtc, w.prediction], [[ID], ours, off])
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: ID }), { ok: true })
  await w.advance(50)
  h = await w.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.lockedBy, h.prediction.lockedBy, h.webRTC.assigned, w.webrtc, w.prediction], [[], [], false, free, on])
  assert.notEqual((await w.message({ cmd: 'setLimitWebRTC', on: false })).ok, false)
  await w.advance(3_600_000)
  assert.deepEqual([w.webrtc, w.prediction], [free, on])

  ;({ w, ran } = await waiting({ containers: { [ID]: TOR, [OTHER]: TOR, [THIRD]: RELAY, [FOURTH]: ON_EXIT }, customExits: [EXIT], limitWebRTC: false }, (w) => {
    for (const id of [OTHER, THIRD, LATE]) remove(id)(w)
  }))
  await w.advance(8000)
  assert.deepEqual([ran(), w.eval('[...state.removedOn]'), w.eval('[...state.removed]')], [true, [[OTHER, 'tor'], [THIRD, 'exit']], [OTHER, THIRD, LATE]])
  for (const cookieStoreId of [ID, FOURTH]) assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId }), { ok: true })
  await w.advance(50)
  assert.deepEqual([w.store.containers, (await w.message({ cmd: 'getHardening' })).webRTC.lockedBy, w.webrtc, w.prediction], [{ [OTHER]: MARK, [THIRD]: MARK }, ['Deleted container'], ours, off])

  /** @type {unknown[]} */
  const seen = []
  ;({ w, ran } = await waiting({ containers: { [ID]: TOR }, limitWebRTC: false }, w => seen.push(w.eval(`state.removedOn.has('${LATE}')`), w.eval(`state.removed.has('${LATE}')`))))
  remove(LATE)(w)
  assert.equal(w.eval(`state.removedOn.get('${LATE}')`), 'unread')
  await w.advance(8000)
  assert.deepEqual([ran(), seen, w.eval(`state.removedOn.has('${LATE}')`)], [true, [false, true], false])

  const d = world({ containers: 'x' })
  d.webrtc = { ...ours }
  d.prediction = { ...off }
  remove(LATE)(d)
  await d.advance(8000)
  assert.deepEqual(await d.message({ cmd: 'resetAssignments' }), { ok: true })
  await d.advance(50)
  assert.deepEqual([d.eval('state.ready'), d.eval(`state.removedOn.get('${LATE}')`)], [true, 'unread'])
  assert.deepEqual(await d.message({ cmd: 'assign', cookieStoreId: ID, host: 'tor:tor' }), { ok: true })
  remove(THIRD)(d)
  await d.advance(8000)
  assert.deepEqual([d.eval('[...state.removedOn]'), d.eval(`state.removed.has('${THIRD}')`), d.webrtc, d.prediction], [[[LATE, 'unread']], false, ours, off])
})

test('a throw while the page starts up leaves the gate able to stop a request of a private window', LIMIT, async () => {
  for (const [name, rig] of /** @type {[string, (browser: any) => void][]} */ ([
    ['alarms', (browser) => {
      browser.alarms.create = () => {
        throw new Error('no alarms here')
      }
    }],
    ['identities', (browser) => {
      browser.contextualIdentities.onUpdated.addListener = () => {
        throw new Error('no identities here')
      }
    }]
  ])) {
    const w = world({ containers: { 'firefox-private': RELAY, [ID]: RELAY2 } }, [{ id: 1, incognito: false }, { id: 2, incognito: true }], rig)
    assert.match(w.loadError, / here$/, name)
    await w.advance(50)
    assert.equal(w.eval('state.ready'), true, name)
    assert.deepEqual(w.gate({ ...w.request({ url: 'https://ordinary.example/' }), proxyInfo: null }), { cancel: true }, name)
    for (const over of [{ cookieStoreId: 'firefox-private', incognito: true, tabId: 8 }, { cookieStoreId: undefined, incognito: true, tabId: -1, type: 'xmlhttprequest' }, { cookieStoreId: 'firefox-private', incognito: false, type: 'beacon' }]) {
      assert.deepEqual(w.gate({ ...w.request({ url: 'https://private.example/', ...over }), proxyInfo: null }), { cancel: true }, `${name} ${JSON.stringify(over)}`)
    }
    assert.deepEqual(w.eval('blockLog.map(b => b.url)'), ['https://private.example/', 'https://private.example/', 'https://private.example/', 'https://ordinary.example/'], name)
    assert.equal(w.via(w.route(w.request({ cookieStoreId: 'firefox-private', incognito: true }))).host, RELAY.ip, name)
  }
})

test('a list that goes missing while Bulkhead holds one in memory is damage found while running', LIMIT, async () => {
  const stored = { containers: { [ID]: RELAY, [OTHER]: RELAY2 }, strict: true }
  const on = async (/** @type {any} */ w, /** @type {string} */ cookieStoreId) => {
    const d = w.request({ cookieStoreId })
    const a = await w.route(d)
    return [nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a.type, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  const IN_FORCE = [[RELAY.ip, false], [RELAY2.ip, false]]
  /** @type {[string, (w: any) => Promise<unknown>][]} */
  const next = [
    ['a switch', w => w.message({ cmd: 'setStrict', on: false })],
    ['a change from outside', w => w.listeners.storage[0]({ strict: { newValue: false } }, 'local')],
    ['an assignment', w => w.message({ cmd: 'assign', cookieStoreId: 'firefox-container-3', host: 'mullvad-direct' })],
    ['a container taken off', w => w.message({ cmd: 'unassign', cookieStoreId: ID })],
    ['a custom exit saved', w => w.message({ cmd: 'customSave', exit: { label: 'new', host: '203.0.113.6', port: 1080, check: 'off' } })]
  ]
  for (const [name, read] of next) {
    const w = world(stored)
    w.answer = named
    await w.advance(50)
    delete w.store.containers
    w.store.strict = false
    const out = await read(w)
    await w.advance(50)
    if (name !== 'a change from outside') assert.deepEqual(out, REFUSED, name)
    assert.deepEqual([await on(w, ID), await on(w, OTHER)], IN_FORCE, name)
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.ready, st.damaged, st.damagedSince, st.strict, Object.keys(st.containers)], [true, 'something else', 'running', true, [ID, OTHER]], name)
    assert.ok(!('containers' in w.store), name)
    await w.advance(65_000)
    for (const msg of CHANGES) assert.deepEqual(await w.message(msg), REFUSED, `${name} ${msg.cmd}`)
    assert.deepEqual([await on(w, ID), await on(w, OTHER)], IN_FORCE, name)
    assert.deepEqual(await w.message({ cmd: 'saveAssignments' }), { ok: true }, name)
    assert.deepEqual(Object.keys(w.store.containers), [ID, OTHER], name)
    const after = await w.message({ cmd: 'getState' })
    assert.deepEqual([after.damaged, after.strict, Object.keys(after.containers)], ['', false, [ID, OTHER]], name)
    assert.deepEqual([await on(w, ID), await on(w, OTHER)], IN_FORCE, name)
  }

  const w = world(stored)
  w.answer = named
  await w.advance(50)
  await w.set({ containers: { [ID]: TUNNEL } })
  await w.advance(50)
  assert.deepEqual([await on(w, ID), await on(w, OTHER), w.eval('state.damaged')], [[TUNNEL.ip, false], ['direct', false], ''])
  await w.set({ containers: {} })
  await w.advance(50)
  assert.deepEqual([await on(w, ID), w.eval('state.damaged')], [['direct', false], ''])
  delete w.store.containers
  assert.deepEqual(await w.message({ cmd: 'setStrict', on: true }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true })
  await w.advance(50)
  assert.deepEqual([w.eval('state.damaged'), await on(w, ID)], ['', [TUNNEL.ip, false]])
  const fresh = await started({})
  assert.deepEqual([fresh.eval('state.ready'), fresh.eval('state.damaged')], [true, ''])

  const own = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
  own.answer = named
  await own.advance(50)
  const set = own.ctx.browser.storage.local.set
  /** @type {unknown[]} */
  const written = []
  own.ctx.browser.storage.local.set = async (/** @type {Record<string, unknown>} */ items) => {
    if ('containers' in items) written.push(JSON.parse(JSON.stringify(items.containers)))
    return set(items)
  }
  own.ctx.browser.storage.local.remove = async (/** @type {string} */ key) => {
    assert.notEqual(key, 'containers')
  }
  assert.deepEqual(await own.message({ cmd: 'unassign', cookieStoreId: ID }), { ok: true })
  own.fire('identityRemoved', { contextualIdentity: { cookieStoreId: OTHER } })
  await own.advance(50)
  assert.deepEqual([own.store.containers, own.eval('state.damaged')], [{ [OTHER]: MARK }, ''])
  assert.deepEqual(await own.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true })
  await own.set({ containers: 7 })
  await own.advance(20)
  assert.deepEqual(await own.message({ cmd: 'resetAssignments' }), { ok: true })
  assert.deepEqual([own.store.containers, own.eval('state.damaged')], [{ [OTHER]: MARK }, ''])
  assert.deepEqual(await own.message({ cmd: 'setStrict', on: false }), { ok: true })
  assert.ok(written.length >= 4 && written.every(c => c && typeof c === 'object' && !Array.isArray(c)), JSON.stringify(written))
})

test('a first exit whose read back fails is held shut until it is read, and is never direct', LIMIT, async () => {
  const on = async (/** @type {any} */ w, /** @type {string} */ cookieStoreId) => {
    const d = w.request({ cookieStoreId })
    const a = await w.route(d)
    return [nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a.type, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  for (const [host, ip] of [['mullvad-direct', TUNNEL.ip], ['tor:tor', '127.0.0.1'], [`custom:${EXIT.id}`, EXIT.host]]) {
    const w = world({ containers: { [OTHER]: RELAY }, customExits: [EXIT] })
    w.answer = named
    await w.advance(50)
    assert.deepEqual(await on(w, ID), ['direct', false], host)
    const get = w.ctx.browser.storage.local.get
    let failing = true
    w.ctx.browser.storage.local.get = async (/** @type {string[]} */ keys) => {
      if (failing && [keys].flat().includes('strict')) throw new Error('storage did not answer')
      return get(keys)
    }
    assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host }), { ok: true }, host)
    assert.equal(w.store.containers[ID].host, host)
    for (const wait of [0, 500, 20_000]) {
      await w.advance(wait)
      assert.deepEqual(await on(w, ID), ['nowhere', true], `${host} ${wait}`)
      assert.equal(w.eval('blockLog[0].reason'), 'no-proxy', host)
    }
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual([st.damaged, st.containers[ID].gate], ['', { open: false, reason: 'no-proxy' }], host)
    assert.deepEqual(await on(w, OTHER), [RELAY.ip, false], host)
    failing = false
    await w.advance(31_000)
    assert.equal(w.eval(`state.containers['${ID}'].host`), host)
    assert.equal((await on(w, ID))[0], ip, host)
  }

  const w = world({ containers: { [ID]: RELAY } })
  w.answer = named
  await w.advance(50)
  const get = w.ctx.browser.storage.local.get
  let failing = true
  w.ctx.browser.storage.local.get = async (/** @type {string[]} */ keys) => {
    if (failing && [keys].flat().includes('strict')) throw new Error('storage did not answer')
    return get(keys)
  }
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true })
  assert.deepEqual(await on(w, ID), [RELAY.ip, false])
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: ID }), { ok: true })
  assert.deepEqual(await on(w, ID), [RELAY.ip, false])
  failing = false
  await w.advance(31_000)
  assert.deepEqual(await on(w, ID), ['direct', false])
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true })
  assert.equal(w.eval(`state.containers['${ID}'].host`), 'mullvad-direct')
  const set = w.ctx.browser.storage.local.set
  w.ctx.browser.storage.local.set = async (/** @type {Record<string, unknown>} */ items) => {
    await set(items)
    if (items.containers && OTHER in /** @type {object} */ (items.containers)) w.store.containers = {}
  }
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: OTHER, host: 'mullvad-direct' }), { ok: true })
  assert.equal(w.eval(`'${OTHER}' in state.containers`), false)
})

test('a switch whose read back finds the assignments damaged is answered as refused, not as done', LIMIT, async () => {
  /** @type {[object, string][]} */
  const switches = [
    [{ cmd: 'setStrict', on: true }, 'state.strict === false'],
    [{ cmd: 'setStrict', on: false }, 'state.strict === false'],
    [{ cmd: 'setAllowLocal', on: false }, 'state.allowLocal === true'],
    [{ cmd: 'setAllowLocal', on: true }, 'state.allowLocal === true'],
    [{ cmd: 'setTorEnabled', on: true }, 'state.torEnabled === false'],
    [{ cmd: 'addTorPort', port: 9060, check: 'local' }, 'torPortList.length === 2']
  ]
  for (const [msg, asItWas] of switches) {
    const w = await started({ containers: { [ID]: TUNNEL }, strict: false, allowLocal: true, torEnabled: false })
    w.store.containers = ['x']
    assert.equal(w.eval('state.damaged'), '')
    assert.deepEqual(await w.message(msg), REFUSED, JSON.stringify(msg))
    assert.equal(w.eval(asItWas), true, JSON.stringify(msg))
    assert.equal((await w.message({ cmd: 'getState' })).damagedSince, 'running', JSON.stringify(msg))
  }
  const w = await started({ containers: { [ID]: TUNNEL }, strict: false, allowLocal: true, torEnabled: false })
  const get = w.ctx.browser.storage.local.get
  w.ctx.browser.storage.local.get = async (/** @type {string[]} */ keys) => {
    if ([keys].flat().includes('strict')) await new Promise(resolve => w.ctx.setTimeout(resolve, 30))
    return get(keys)
  }
  for (const [msg, inForce] of /** @type {[object, string][]} */ ([
    [{ cmd: 'setStrict', on: true }, 'state.strict === true'],
    [{ cmd: 'setAllowLocal', on: false }, 'state.allowLocal === false'],
    [{ cmd: 'setTorEnabled', on: true }, 'state.torEnabled === true'],
    [{ cmd: 'addTorPort', port: 9060, check: 'local' }, 'torPortList.some(p => p.port === 9060)']
  ])) {
    const answered = w.message(msg).then((/** @type {{ ok: boolean }} */ out) => [out.ok, w.eval(inForce)])
    await w.advance(2000)
    assert.deepEqual(await answered, [true, true], JSON.stringify(msg))
  }
})

const UNREAD = (/** @type {string} */ what) => ({ ok: false, error: `Nothing was changed. Bulkhead cannot read its saved list of ${what}, and a change would replace the whole list.` })

test('a list of custom exits or of Tor ports that cannot be read is started again by a new entry, and by nothing else', LIMIT, async () => {
  const BROWSER = 'firefox-container-3'
  const stored = { [ID]: ON_EXIT, [OTHER]: { ...TOR, check: 'torproject' }, [BROWSER]: { ...TOR, host: 'tor:browser', port: 9150 } }
  const on = async (/** @type {any} */ w, /** @type {string} */ cookieStoreId) => {
    const d = w.request({ cookieStoreId })
    const a = await w.route(d)
    return [nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a.type, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  for (const raw of ['x', 7, null, true, { 0: EXIT, length: 1 }]) {
    const at = JSON.stringify(raw)
    const w = await started({ containers: stored, customExits: raw, torPorts: raw })
    const before = kept(w)
    /** @type {[object, object | RegExp][]} */
    const refused = [
      [{ cmd: 'customSave', exit: { id: EXIT.id, label: 'renamed', host: EXIT.host, port: 1081 } }, UNREAD('custom exits')],
      [{ cmd: 'customDelete', id: 'ffffffffffff' }, UNREAD('custom exits')],
      [{ cmd: 'customDelete', id: EXIT.id }, /uses this exit/],
      [{ cmd: 'setCheck', target: `custom:${EXIT.id}`, check: 'mullvad' }, UNREAD('custom exits')],
      [{ cmd: 'setCheck', target: `tor:${PORT.id}`, check: 'torproject' }, UNREAD('Tor ports')],
      [{ cmd: 'removeTorPort', id: PORT.id }, UNREAD('Tor ports')]
    ]
    for (const [msg, want] of refused) {
      const out = await w.message(msg)
      if (want instanceof RegExp) assert.match(out.error, want, `${at} ${JSON.stringify(msg)}`)
      else assert.deepEqual(out, want, `${at} ${JSON.stringify(msg)}`)
      assert.equal(out.ok, false)
      await w.advance(20)
      assert.equal(kept(w), before, `${at} ${JSON.stringify(msg)}`)
    }
    assert.deepEqual([await on(w, ID), await on(w, OTHER), await on(w, BROWSER)], [[EXIT.host, true], ['127.0.0.1', true], ['127.0.0.1', false]], at)
    assert.equal(w.eval('state.damaged'), '', at)

    const saved = await w.message({ cmd: 'customSave', exit: { label: 'new', host: '203.0.113.6', port: 1080, check: 'off' } })
    assert.equal(saved.ok, true, at)
    assert.deepEqual(w.store.customExits.map((/** @type {{ id: string }} */ e) => e.id), [saved.id], at)
    const added = await w.message({ cmd: 'addTorPort', port: 9060, check: 'local' })
    assert.equal(added.ok, true, at)
    assert.deepEqual(w.store.torPorts, [{ id: 'tor', check: 'local' }, { id: 'browser', check: 'local' }, { id: added.id, port: 9060, label: 'port 9060', check: 'local' }], at)
    await w.advance(20)
    const st = await w.message({ cmd: 'getState' })
    assert.deepEqual(Object.keys(st.containers), [ID, OTHER, BROWSER], at)
    assert.deepEqual([st.containers[ID].host, st.containers[ID].label, st.containers[ID].gate], [ON_EXIT.host, 'ssh box', { open: false, reason: 'check-failed' }], at)
    assert.deepEqual(st.containers[OTHER].gate, { open: false, reason: 'tor-check-failed' }, at)
    assert.deepEqual(st.customExits.map((/** @type {{ id: string }} */ e) => e.id), [saved.id], at)
    assert.deepEqual([await on(w, ID), await on(w, OTHER), await on(w, BROWSER)], [[EXIT.host, true], ['127.0.0.1', true], ['127.0.0.1', false]], at)
    assert.deepEqual(w.store.containers, stored, at)
    assert.deepEqual(await w.message({ cmd: 'setCheck', target: `custom:${saved.id}`, check: 'mullvad' }), { ok: true }, at)
    assert.deepEqual(await w.message({ cmd: 'customSave', exit: { id: saved.id, label: 'renamed', host: '203.0.113.6', port: 1081 } }), { ok: true, id: saved.id }, at)
    assert.deepEqual(await w.message({ cmd: 'setCheck', target: `tor:${added.id}`, check: 'torproject' }), { ok: true }, at)
    assert.deepEqual(await w.message({ cmd: 'removeTorPort', id: added.id }), { ok: true }, at)
    assert.deepEqual(await w.message({ cmd: 'customDelete', id: saved.id }), { ok: true }, at)
    assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true }, at)
    assert.equal((await w.message({ cmd: 'getState' })).containers[ID].host, 'mullvad-direct', at)
  }
  {
    const w = await started({ containers: stored, torPorts: 'x' })
    assert.deepEqual(await w.message({ cmd: 'setCheck', target: 'tor:browser', check: 'torproject' }), { ok: true })
    await w.advance(20)
    assert.deepEqual(w.store.torPorts, [{ id: 'tor', check: 'local' }, { id: 'browser', check: 'torproject' }])
    assert.deepEqual([await on(w, OTHER), (await on(w, BROWSER))[1]], [['127.0.0.1', true], true])
  }
  for (const lists of [{}, { customExits: [], torPorts: [] }]) {
    const w = await started(lists)
    const saved = await w.message({ cmd: 'customSave', exit: { label: 'new', host: '203.0.113.6', port: 1080, check: 'off' } })
    assert.equal(saved.ok, true)
    assert.equal((await w.message({ cmd: 'addTorPort', port: 9060, check: 'local' })).ok, true)
    assert.deepEqual(await w.message({ cmd: 'setCheck', target: 'tor:tor', check: 'torproject' }), { ok: true })
    assert.deepEqual(await w.message({ cmd: 'setCheck', target: `custom:${saved.id}`, check: 'mullvad' }), { ok: true })
    assert.deepEqual(await w.message({ cmd: 'customDelete', id: saved.id }), { ok: true })
    assert.deepEqual([w.store.customExits, w.store.torPorts.map((/** @type {{ id: string, check: string }} */ p) => p.check)], [[], ['torproject', 'local', 'local']])
  }
})

test('what was blocked in private windows leaves the list when the last private window closes', LIMIT, async () => {
  const w = await started({ containers: { 'firefox-private': RELAY, [ID]: RELAY2 } })
  /** @param {number} id @param {boolean} incognito */
  const open = async (id, incognito) => {
    w.windows.push({ id, incognito })
    w.fire('windowCreated', { id, incognito })
    await w.advance(1)
  }
  /** @param {number} id */
  const close = async (id) => {
    w.windows = w.windows.filter((/** @type {{ id: number }} */ x) => x.id !== id)
    w.fire('windowRemoved', id)
    await w.advance(1)
  }
  const block = (/** @type {object} */ over) => assert.deepEqual(w.gate({ ...w.request(over), proxyInfo: null }), { cancel: true })
  const listed = async () => (await w.message({ cmd: 'getState' })).blockLog.map((/** @type {{ url: string }} */ b) => b.url)
  await open(1, false)
  await open(2, true)
  await open(3, true)
  block({ url: 'https://ordinary.example/', cookieStoreId: ID, incognito: false })
  block({ url: 'https://private.example/', cookieStoreId: 'firefox-private', incognito: true, tabId: 8 })
  block({ url: 'https://unlabelled.example/', cookieStoreId: undefined, incognito: true, tabId: -1, type: 'xmlhttprequest' })
  block({ url: 'https://other.example/', cookieStoreId: OTHER + '0', incognito: false, type: 'speculative' })
  assert.deepEqual(await listed(), ['https://other.example/', 'https://unlabelled.example/', 'https://private.example/', 'https://ordinary.example/'])
  for (const b of (await w.message({ cmd: 'getState' })).blockLog) assert.deepEqual(Object.keys(b).sort(), ['container', 'reason', 't', 'type', 'url'])
  await close(1)
  await close(2)
  assert.equal((await listed()).length, 4)
  await close(3)
  assert.deepEqual(await listed(), ['https://other.example/', 'https://ordinary.example/'])
  block({ url: 'https://late.example/', cookieStoreId: 'firefox-private' })
  block({ url: 'https://late.example/2', cookieStoreId: undefined, incognito: true, tabId: -1, type: 'xmlhttprequest' })
  block({ url: 'https://ordinary.example/2', cookieStoreId: ID })
  assert.deepEqual(await listed(), ['https://ordinary.example/2', 'https://other.example/', 'https://ordinary.example/'])
  await w.advance(3 * 3_600_000)
  block({ url: 'https://late.example/3', cookieStoreId: 'firefox-private', incognito: true })
  assert.ok(!(await listed()).some((/** @type {string} */ url) => url.includes('late.example')))
  assert.ok(w.logs.some((/** @type {string} */ l) => l.includes('BLOCKED') && l.includes('late.example/3')))
  await open(4, true)
  block({ url: 'https://private.example/2', cookieStoreId: 'firefox-private', incognito: true, tabId: 8 })
  assert.deepEqual((await listed())[0], 'https://private.example/2')
  await close(4)
  assert.deepEqual(await listed(), ['https://ordinary.example/2', 'https://other.example/', 'https://ordinary.example/'])
  assert.ok(!JSON.stringify(w.store).includes('example'))

  const fresh = world({ containers: { 'firefox-private': RELAY } }, [{ id: 1, incognito: false }])
  assert.deepEqual(fresh.gate({ ...fresh.request({ url: 'https://first.example/', cookieStoreId: 'firefox-private', incognito: true }), proxyInfo: null }), { cancel: true })
  assert.deepEqual(fresh.gate({ ...fresh.request({ url: 'https://first.example/ordinary', cookieStoreId: 'firefox-default' }), proxyInfo: null }), { cancel: true })
  assert.deepEqual(fresh.eval('blockLog.map(b => b.url)'), ['https://first.example/ordinary', 'https://first.example/'])
  await fresh.advance(50)
  assert.deepEqual(fresh.eval('blockLog.map(b => b.url)'), ['https://first.example/ordinary'])
  const open2 = world({ containers: { 'firefox-private': RELAY } }, [{ id: 1, incognito: false }, { id: 2, incognito: true }])
  assert.deepEqual(open2.gate({ ...open2.request({ url: 'https://first.example/', cookieStoreId: 'firefox-private', incognito: true }), proxyInfo: null }), { cancel: true })
  await open2.advance(50)
  assert.deepEqual(open2.gate({ ...open2.request({ url: 'https://second.example/', cookieStoreId: 'firefox-private', incognito: true }), proxyInfo: null }), { cancel: true })
  assert.deepEqual(open2.eval('blockLog.map(b => b.url)'), ['https://second.example/', 'https://first.example/'])
  open2.fire('windowRemoved', 2)
  assert.deepEqual(open2.eval('blockLog.map(b => b.url)'), [])
})

test('requests that ride alone are given sixty circuits a minute in a container, and past that go nowhere', LIMIT, async () => {
  const w = await started({ containers: { [ID]: TOR, [OTHER]: TOR } })
  const worker = (over = {}) => w.request({ type: 'xmlhttprequest', url: 'https://api.example/x', tabId: -1, frameId: -1, parentFrameId: -1, thirdParty: true, documentUrl: undefined, originUrl: undefined, frameAncestors: undefined, ...over })
  /** @type {Set<string>} */
  const logins = new Set()
  let nowhereAt = 0
  const flood = async (/** @type {number} */ n) => {
    for (let i = 0; i < n; i++) {
      const d = worker()
      const a = await w.route(d)
      if (nowhere(a)) {
        nowhereAt++
        assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(a) }), { cancel: true })
      } else {
        logins.add(a[0].password)
        assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(a) }), {})
      }
    }
  }
  await flood(5000)
  assert.deepEqual([logins.size, nowhereAt], [60, 4940])
  const own = w.eval(`torLogins.password('${ID}')`)
  assert.ok(!logins.has(own) && [...logins].every(pw => pw.startsWith(own)))
  assert.match((await w.route(worker({ cookieStoreId: OTHER })))[0].password, /^[0-9a-f]{64}$/)
  assert.equal((await w.route(w.request()))[0].password, w.eval(`torLogins.password('${ID}', 'example.com')`))
  assert.equal((await w.route(worker({ documentUrl: 'https://shop.example/worker.js' })))[0].password, w.eval(`torLogins.password('${ID}', 'shop.example')`))
  assert.deepEqual(await w.message({ cmd: 'newCircuit', cookieStoreId: ID }), { ok: true })
  await flood(100)
  assert.equal(logins.size, 60)
  await w.advance(59_000)
  await flood(100)
  assert.equal(logins.size, 60)
  await w.advance(1000)
  await flood(5000)
  assert.equal(logins.size, 120)
})

test('a page load with a container and no tab is stopped quietly by the router and the gate', LIMIT, async () => {
  const load = (/** @type {any} */ w, over = {}) => w.request({ url: 'https://seen.example/inbox?token=1', type: 'main_frame', tabId: -1, cookieStoreId: 'firefox-container-5', originUrl: undefined, documentUrl: undefined, ...over })
  for (const strict of [true, false]) {
    for (const containers of [{ [ID]: RELAY }, { [ID]: TOR }, { 'firefox-default': RELAY }, { 'firefox-container-5': RELAY }]) {
      const name = JSON.stringify([strict, Object.keys(containers)])
      const w = world({ containers, strict })
      w.answer = named
      w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
      await w.advance(50)
      const quiet = () => JSON.stringify([w.eval('blockLog.length'), w.eval('rerouted.size'), w.eval('Object.values(state.containers).map(c => c.health)'), w.badges, w.webrtc, w.prediction, w.store])
      const before = quiet()
      const d = load(w)
      const a = await w.routed(d)
      assert.ok(nowhere(a), name)
      assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(a) }), { cancel: true }, name)
      w.listeners.error[0]({ ...d, proxyInfo: w.via(a), error: 'NS_ERROR_ABORT' })
      // a later proxy extension took the answer away
      const stripped = load(w)
      await w.routed(stripped)
      assert.deepEqual(w.gate({ ...stripped, proxyInfo: null }), { cancel: true }, name)
      await w.advance(20)
      assert.equal(quiet(), before, name)
      assert.equal(w.logs.filter((/** @type {string} */ l) => l.includes('BLOCKED thumbnail main_frame https://seen.example/')).length, 2, name)
      const onward = load(w, { originUrl: 'https://before.example/' })
      const on = await w.routed(onward)
      assert.ok(nowhere(on), name)
      assert.deepEqual(w.gate({ ...onward, proxyInfo: w.via(on) }), { cancel: true }, name)
      assert.equal(quiet(), before, name)

      if ('firefox-default' in containers) continue
      const side = load(w, { cookieStoreId: 'firefox-default' })
      const b = await w.routed(side)
      assert.deepEqual(b, { type: 'direct' }, name)
      assert.deepEqual(w.gate({ ...side, proxyInfo: null }), {}, name)
    }
    const none = world({ containers: {}, strict })
    await none.advance(50)
    const d = load(none)
    assert.deepEqual(await none.routed(d), { type: 'direct' })
    assert.deepEqual(none.gate({ ...d, proxyInfo: null }), {})
  }
  const early = world({ containers: 'x' })
  await early.advance(6000)
  const d = load(early)
  assert.ok(nowhere(await early.routed(d)))
  assert.deepEqual(early.gate({ ...d, proxyInfo: null }), { cancel: true })
  assert.equal(early.eval('blockLog.length'), 0)
})

test('a container tab moved to another window while its page redirects keeps its route', LIMIT, async () => {
  const FREE = 'firefox-container-7'
  const w = world({ containers: { [ID]: RELAY } })
  w.answer = named
  await w.advance(50)
  const first = (/** @type {string} */ requestId, over = {}) => w.request({ requestId, type: 'main_frame', tabId: 9, cookieStoreId: FREE, ...over })
  // no tab at the router, the tab again at the gate (measured on 153.6.0esr and 160.0b2)
  const hop = (/** @type {string} */ requestId, over = {}) => first(requestId, { url: 'https://landed.example/', tabId: -1, ...over })
  for (const cookieStoreId of [FREE, ID]) {
    const id = `90${cookieStoreId.slice(-1)}`
    const own = await w.routed(first(id, { cookieStoreId }))
    assert.deepEqual(w.gate({ ...first(id, { cookieStoreId }), proxyInfo: w.via(own) }), {})
    for (let i = 0; i < 2; i++) {
      const a = await w.routed(hop(id, { cookieStoreId }))
      assert.deepEqual(a, own, cookieStoreId)
      assert.deepEqual(w.gate({ ...hop(id, { cookieStoreId, tabId: 9 }), proxyInfo: w.via(a) }), {}, cookieStoreId)
    }
  }
  assert.ok(nowhere(await w.routed(hop('950'))))
  await w.routed(first('949', { tabId: 0 }))
  assert.ok(!nowhere(await w.routed(hop('949'))))
  // only a page load counts
  await w.routed(first('951', { type: 'sub_frame' }))
  assert.ok(nowhere(await w.routed(hop('951'))))
  for (const end of ['completed', 'error']) {
    await w.routed(first('952'))
    assert.ok(!nowhere(await w.routed(hop('952'))), end)
    w.listeners[end][0](first('952', { error: 'NS_BINDING_ABORTED' }))
    assert.ok(nowhere(await w.routed(hop('952'))), end)
  }
  // past a thousand the oldest goes, and one routed again counts as new
  w.eval('tabbed.clear()')
  for (let i = 0; i < 1000; i++) await w.routed(first(String(1000 + i)))
  assert.ok(!nowhere(await w.routed(hop('1000'))))
  await w.routed(first('1000'))
  await w.routed(first('2000'))
  assert.equal(w.eval('tabbed.size'), 1000)
  assert.ok(nowhere(await w.routed(hop('1001'))))
  for (const id of ['1000', '1002', '1999', '2000']) assert.ok(!nowhere(await w.routed(hop(id))), id)
  // the gate goes by the tab it is shown
  assert.deepEqual(w.gate({ ...hop('2000'), proxyInfo: null }), { cancel: true })
  assert.ok(w.logs.some(l => l.includes('BLOCKED thumbnail')))
})

test('a page load a service worker asks for in advance keeps its container\'s route', LIMIT, async () => {
  const PAGE = 'https://site.example/p?v=1'
  const w = world({ containers: { [ID]: RELAY } })
  w.answer = named
  await w.advance(50)
  for (const [cookieStoreId, to] of [[ID, RELAY.ip], ['firefox-container-7', 'direct'], ['firefox-default', 'direct']]) {
    const d = w.request({ url: PAGE, type: 'main_frame', tabId: -1, cookieStoreId, originUrl: PAGE, documentUrl: PAGE })
    const a = await w.routed(d)
    assert.equal(Array.isArray(a) ? a[0].host : a.type, to, cookieStoreId)
    assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(a) }), {}, cookieStoreId)
  }
})

test('a thumbnail stays stopped after a restart while a deleted container\'s number is blocked', LIMIT, async () => {
  const w = await started({ containers: { [ID]: MARK } })
  assert.deepEqual(w.eval('[Object.keys(state.containers).length, removedOn.size]'), [0, 0])
  const d = w.request({ type: 'main_frame', tabId: -1, cookieStoreId: 'firefox-container-5' })
  assert.ok(nowhere(await w.routed(d)))
  assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true })
  assert.equal(w.eval('blockLog.length'), 0)
  const preview = w.request({ type: 'main_frame', tabId: -1, cookieStoreId: 'firefox-default', requestHeaders: [{ name: 'x-firefox-ai', value: '1' }] })
  assert.deepEqual(w.listeners.headers[0](preview), {})
})

test('a certificate status request goes nowhere while a container is on Tor, unless No container has an exit', LIMIT, async () => {
  // as Firefox 153.6.0esr and 160.0b2 show one to a proxy listener
  const status = (/** @type {any} */ w, over = {}) => w.request({ url: 'http://ocsp.ca.example/', method: 'POST', type: 'other', tabId: -1, frameId: -1, parentFrameId: -1, cookieStoreId: 'firefox-default', incognito: false, originUrl: undefined, documentUrl: undefined, requestHeaders: [{ name: 'Host', value: 'ocsp.ca.example' }, { name: 'Content-Type', value: 'application/ocsp-request' }, { name: 'Content-Length', value: '75' }], ...over })
  const where = async (/** @type {any} */ w, /** @type {object} */ d) => {
    const a = await w.routed(d)
    return nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a === null ? 'null' : a.type
  }
  const w = world({ containers: { [ID]: TOR, [OTHER]: RELAY } })
  w.answer = named
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
  await w.advance(50)
  const quiet = () => JSON.stringify([w.eval('blockLog.length'), w.badges, w.webrtc, w.prediction, w.store])
  const before = quiet()
  assert.equal(await where(w, status(w)), 'nowhere')
  assert.ok(w.logs.some(l => l.includes('certificate status request') && l.includes('ocsp.ca.example')))
  await w.advance(20)
  assert.equal(quiet(), before)
  for (const over of [{ method: 'GET', requestHeaders: [] }, { requestHeaders: [{ name: 'Content-Type', value: 'application/json' }] }, { requestHeaders: undefined }, { type: 'xmlhttprequest', requestHeaders: [{ name: 'Accept', value: 'application/ocsp-request' }] }]) {
    assert.equal(await where(w, status(w, over)), 'direct', JSON.stringify(over))
  }
  const SCRIPT = 'https://site.example/sw.js'
  const dressed = (over = {}) => status(w, { url: 'https://site.example/post', type: 'xmlhttprequest', originUrl: SCRIPT, documentUrl: SCRIPT, ...over })
  const said = () => w.logs.filter((/** @type {string} */ l) => l.includes('certificate status request') || l.includes('BLOCKED')).length
  const saidBefore = said()
  for (const cookieStoreId of ['firefox-default', 'firefox-container-9', 'firefox-private']) {
    for (const over of [{}, { originUrl: undefined, documentUrl: undefined, thirdParty: true }, { type: 'other' }, { type: 'other', originUrl: undefined }, { type: 'other', documentUrl: undefined }, { type: 'other', originUrl: undefined, documentUrl: undefined, thirdParty: true }, { type: 'beacon', tabId: 9, frameId: 0 }]) {
      const d = dressed({ cookieStoreId, ...over })
      const a = await w.routed(d)
      assert.deepEqual(a, { type: 'direct' }, `${cookieStoreId} ${JSON.stringify(over)}`)
      assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(a) }), {}, `${cookieStoreId} ${JSON.stringify(over)}`)
    }
  }
  await w.advance(20)
  assert.equal(quiet(), before)
  assert.equal(w.eval('blockLog.length'), 0)
  assert.equal(said(), saidBefore)
  assert.equal(await where(w, dressed({ cookieStoreId: OTHER })), RELAY.ip)
  assert.equal(await where(w, dressed({ cookieStoreId: ID })), '127.0.0.1')
  assert.equal(await where(w, status(w, { cookieStoreId: OTHER })), RELAY.ip)
  assert.equal(await where(w, status(w, { cookieStoreId: ID })), '127.0.0.1')
  for (const cookieStoreId of [undefined, 'firefox-private', 'firefox-container-9']) assert.equal(await where(w, status(w, { cookieStoreId })), 'nowhere', String(cookieStoreId))

  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: 'firefox-default', host: 'mullvad-direct' }), { ok: true })
  assert.equal(await where(w, status(w)), TUNNEL.ip)
  await w.advance(50)
  assert.equal(await where(w, status(w)), TUNNEL.ip)
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: 'firefox-default' }), { ok: true })
  assert.equal(await where(w, status(w)), 'nowhere')

  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true })
  assert.equal(await where(w, status(w)), 'direct')
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: 'firefox-container-3', host: 'tor:tor' }), { ok: true })
  assert.equal(await where(w, status(w)), 'nowhere')
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: 'firefox-container-3' } })
  assert.equal(await where(w, status(w)), 'direct')

  for (const containers of [{}, { [ID]: RELAY }, { [ID]: ON_EXIT, [OTHER]: RELAY2 }]) {
    const plain = world({ containers, customExits: [EXIT] })
    plain.answer = named
    await plain.advance(50)
    assert.equal(await where(plain, status(plain)), 'direct', JSON.stringify(Object.keys(containers)))
  }
  const early = world({ containers: 'x' })
  await early.advance(6000)
  assert.equal(await where(early, status(early)), 'nowhere')
  assert.equal(await where(early, status(early, { type: 'xmlhttprequest', originUrl: SCRIPT, documentUrl: SCRIPT })), 'nowhere')
  assert.equal(early.logs.filter((/** @type {string} */ l) => l.includes('certificate status request')).length, 1)
  const faulty = world({ containers: { [ID]: TOR } })
  await faulty.advance(50)
  faulty.ctx.refusesStatus = () => {
    throw new Error('a fault in the rule')
  }
  assert.equal(await where(faulty, status(faulty)), 'direct')
  assert.ok(faulty.logs.some(l => l.includes('refusesStatus threw')))
})

test('Firefox\'s related-origin request goes nowhere while any container has an exit', LIMIT, async () => {
  const lookup = (/** @type {any} */ w, over = {}) => w.request({ url: 'https://other.example/.well-known/webauthn', method: 'GET', type: 'xmlhttprequest', tabId: -1, frameId: -1, parentFrameId: -1, cookieStoreId: 'firefox-default', incognito: false, originUrl: undefined, documentUrl: undefined, thirdParty: false, ...over })
  const PAGE = 'https://other.example/'
  for (const [containers, bare] of /** @type {[any, any][]} */ ([[{ [ID]: RELAY }, 'direct'], [{ [ID]: TOR }, 'direct'], [{ [ID]: RELAY, 'firefox-default': TUNNEL }, TUNNEL.ip], [{ 'firefox-default': TUNNEL }, TUNNEL.ip], [{ 'firefox-private': RELAY }, 'direct']])) {
    for (const strict of [true, false]) {
      const name = JSON.stringify([Object.keys(containers), strict])
      const w = world({ containers, strict })
      w.answer = named
      await w.advance(50)
      const quiet = () => JSON.stringify([w.eval('blockLog.length'), w.eval('rerouted.size'), w.badges, w.webrtc, w.prediction, w.store])
      const before = quiet()
      for (const frameId of [-1, 0]) assert.ok(nowhere(await w.routed(lookup(w, { frameId }))), name)
      await w.advance(20)
      assert.equal(quiet(), before, name)
      assert.equal(w.logs.filter((/** @type {string} */ l) => l.includes('passkey lookup sent nowhere https://other.example/')).length, 2, name)

      const to = (/** @type {any} */ a) => Array.isArray(a) ? a[0].host : a.type
      for (const over of [{ tabId: 4, frameId: 0, originUrl: PAGE, documentUrl: PAGE }, { originUrl: `${PAGE}sw.js`, documentUrl: `${PAGE}sw.js` }, { thirdParty: true }, { url: `${PAGE}.well-known/other` }]) {
        assert.equal(to(await w.routed(lookup(w, over))), bare, `${name} ${JSON.stringify(over)}`)
      }
      if (!(ID in containers)) continue
      const own = lookup(w, { cookieStoreId: ID, tabId: 4, frameId: 0, originUrl: PAGE, documentUrl: PAGE })
      const a = await w.routed(own)
      assert.equal(to(a), containers[ID].ip, name)
      assert.deepEqual(w.gate({ ...own, proxyInfo: w.via(a) }), {}, name)
    }
  }
  const none = await started({ containers: {} })
  assert.deepEqual(await none.routed(lookup(none)), { type: 'direct' })
  assert.deepEqual(await none.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: true })
  assert.ok(nowhere(await none.routed(lookup(none))))
  assert.deepEqual(await none.message({ cmd: 'unassign', cookieStoreId: ID }), { ok: true })
  assert.deepEqual(await none.routed(lookup(none)), { type: 'direct' })
  const faulty = await started({ containers: { [ID]: RELAY } })
  faulty.ctx.refusesPasskeyLookup = () => {
    throw new Error('a fault in the rule')
  }
  assert.ok(nowhere(await faulty.routed(lookup(faulty))))
  const left = await started({ containers: { [ID]: MARK } })
  assert.ok(nowhere(await left.routed(lookup(left))))
  // on a loopback address too, with the loopback switch on
  const local = await started({ containers: { [ID]: RELAY }, allowLocal: true })
  assert.ok(nowhere(await local.routed(lookup(local, { url: 'https://[::1]/.well-known/webauthn' }))))
})

test('what the router refused as a related-origin request stays refused to its end', LIMIT, async () => {
  const lookup = (/** @type {any} */ w, /** @type {string} */ requestId, over = {}) => w.request({ requestId, url: 'https://other.example/.well-known/webauthn', type: 'xmlhttprequest', tabId: -1, frameId: -1, cookieStoreId: 'firefox-default', thirdParty: false, ...over })
  const later = (/** @type {any} */ w, /** @type {string} */ requestId) => lookup(w, requestId, { url: 'https://landed.example/any?x=1' })
  for (const containers of [{ [ID]: RELAY }, { [ID]: RELAY, 'firefox-default': TUNNEL }]) {
    const w = await started({ containers })
    assert.ok(!nowhere(await w.routed(later(w, '70'))))
    assert.ok(nowhere(await w.routed(lookup(w, '71'))))
    for (let i = 0; i < 3; i++) assert.ok(nowhere(await w.routed(later(w, '71'))))
    assert.ok(!nowhere(await w.routed(later(w, '72'))))
  }
  const w = await started({ containers: { [ID]: RELAY } })
  w.eval('state.ready = false')
  assert.ok(nowhere(await w.routed(lookup(w, '80'))))
  w.eval('state.ready = true')
  assert.ok(nowhere(await w.routed(later(w, '80'))))
})

test('what was refused stays refused once its id is no longer kept', LIMIT, async () => {
  const PAGE = 'https://other.example/'
  const lookup = (/** @type {any} */ w, /** @type {string} */ requestId, over = {}) => w.request({ requestId, url: `${PAGE}.well-known/webauthn`, type: 'xmlhttprequest', tabId: -1, frameId: -1, cookieStoreId: 'firefox-default', thirdParty: false, ...over })
  const later = (/** @type {any} */ w, /** @type {string} */ requestId, over = {}) => lookup(w, requestId, { url: 'https://landed.example/any?x=1', ...over })
  for (const containers of [{ [ID]: RELAY }, { [ID]: RELAY, 'firefox-default': TUNNEL }]) {
    const w = await started({ containers })
    for (let i = 0; i < 1000; i++) await w.routed(lookup(w, String(1000 + i)))
    // nothing dropped yet, so nothing is in doubt
    for (const id of ['999', 'x']) assert.ok(!nowhere(await w.routed(later(w, id))), id)
    for (let i = 1000; i < 2500; i++) await w.routed(lookup(w, String(1000 + i)))
    assert.equal(w.eval('lookups.size'), 1000)
    assert.ok(!w.eval('lookups.has("2499")') && w.eval('lookups.has("2500")'))
    for (const over of [{ tabId: 4 }, { originUrl: PAGE }, { documentUrl: PAGE }, { method: 'POST' }, { type: 'image' }]) {
      assert.ok(!nowhere(await w.routed(later(w, '1700', over))), JSON.stringify(over))
    }
    // above the highest one dropped and not refused
    assert.ok(!nowhere(await w.routed(later(w, '3500'))))
    assert.ok(nowhere(await w.routed(later(w, 'x'))))
    for (const id of ['999', '1000', '1700', '2499', '2500', '3499']) {
      for (let i = 0; i < 2; i++) assert.ok(nowhere(await w.routed(later(w, id))), id)
    }
  }
  // the highest stays the highest when lower ones go after it
  const w = await started({ containers: { [ID]: RELAY } })
  await w.routed(lookup(w, '9000'))
  for (let i = 1; i <= 1002; i++) await w.routed(lookup(w, String(i)))
  assert.ok(nowhere(await w.routed(later(w, '9000'))))
  assert.ok(!nowhere(await w.routed(later(w, '9001'))))
  // an id that is no number leaves every other in doubt
  const odd = await started({ containers: { [ID]: RELAY } })
  await odd.routed(lookup(odd, 'x'))
  for (let i = 1; i <= 1000; i++) await odd.routed(lookup(odd, String(i)))
  assert.ok(nowhere(await odd.routed(later(odd, '99999'))))
})

test('the popup and the blocked page are told whether the container of their tab was removed, and of no other', LIMIT, async () => {
  const NONE = 'firefox-container-7'
  const tabs = [{ id: 4, cookieStoreId: ID, url: 'https://a.example/' }, { id: 5, cookieStoreId: OTHER, url: 'https://b.example/' }, { id: 6, cookieStoreId: NONE, url: 'https://c.example/' }, { id: 7, cookieStoreId: 'firefox-default', url: 'https://d.example/' }]
  const blocked = (/** @type {number} */ tabId, /** @type {string} */ cookieStoreId) => ({ id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?reason=no-proxy&container=${cookieStoreId}`, tab: { id: tabId, cookieStoreId } })
  /** @param {any} w @returns {Promise<unknown[]>} */
  const told = async (w) => {
    const out = []
    for (const t of tabs) out.push((await w.message({ cmd: 'getState', tabId: t.id }, POPUP)).removed)
    for (const t of tabs) out.push((await w.message({ cmd: 'getState', tabId: t.id }, blocked(t.id, t.cookieStoreId))).removed)
    return out
  }
  const no = [false, false, false, false]
  const w = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
  w.answer = named
  w.tabs = tabs.map(t => ({ ...t }))
  await w.advance(50)
  assert.deepEqual(await told(w), [...no, ...no])
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: NONE } })
  assert.deepEqual(await told(w), [true, false, false, false, true, false, false, false])
  await w.advance(50)
  assert.deepEqual(await told(w), [true, false, false, false, true, false, false, false])
  const popup = await w.message({ cmd: 'getState', tabId: 5 }, POPUP)
  assert.ok(!JSON.stringify(popup).includes(ID))
  assert.ok(!JSON.stringify(await w.message({ cmd: 'getState', tabId: 5 }, blocked(5, OTHER))).includes(ID))
  for (const tabId of [undefined, null, '4', -1, 4.5, 99, {}]) assert.equal((await w.message({ cmd: 'getState', tabId }, POPUP)).removed, false, String(tabId))
  assert.equal((await w.message({ cmd: 'getState' }, SETTINGS)).removed, false)
  await w.advance(3_600_000)
  await w.message({ cmd: 'unassign', cookieStoreId: OTHER })
  assert.deepEqual(await told(w), [true, false, false, false, true, false, false, false])

  const early = world({ containers: { [OTHER]: RELAY2 } })
  early.answer = named
  early.tabs = tabs.map(t => ({ ...t }))
  early.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  assert.equal(early.eval('state.ready'), false)
  await early.advance(50)
  assert.equal(early.eval('state.ready'), true)
  assert.deepEqual(await told(early), [true, false, false, false, true, false, false, false])

  const d = world({ containers: 'x' })
  d.tabs = tabs.map(t => ({ ...t }))
  await d.advance(50)
  d.listeners.tabUpdated[0](4, {}, d.tabs[0])
  await d.advance(10)
  assert.equal(d.badges[4].text, '!')
  assert.deepEqual(await told(d), [...no, ...no])
  d.fire('identityRemoved', { contextualIdentity: { cookieStoreId: OTHER } })
  assert.deepEqual(await told(d), [false, true, false, false, false, true, false, false])
  assert.deepEqual(await d.message({ cmd: 'resetAssignments' }, SETTINGS), { ok: true })
  await d.advance(50)
  assert.deepEqual(await told(d), [false, true, false, false, false, true, false, false])
})

test('a page that is neither the popup nor Settings may send what the blocked page sends, and nothing else', LIMIT, async () => {
  const w = world({ containers: { [ID]: TUNNEL, [OTHER]: TOR }, customExits: [EXIT], torPorts: [PORT] })
  w.answer = (/** @type {{ url: string, via: string }} */ req) => req.url.startsWith('http://127.0.0.1') ? { status: 501, statusText: 'Tor is not an HTTP Proxy' } : named(req)
  await w.advance(3000)
  const refused = { ok: false, error: 'refused' }
  const rest = [{ cmd: 'getRelays' }, { cmd: 'getRelays', force: true }, { cmd: 'getHardening' }, { cmd: 'settingsOpened' }, { cmd: 'probeAll' }, { cmd: 'lookForTor', ports: [9050], pressed: true },
    { cmd: 'clearBlockLog' }, { cmd: 'takeSettingsTarget' }, { cmd: 'resetAssignments' }, { cmd: 'saveAssignments' }, { cmd: 'unassign', cookieStoreId: OTHER }, { cmd: 'assign', cookieStoreId: OTHER, host: 'mullvad-direct' }]
  w.eval('recordBlock({ url: \'https://example.com/\', type: \'image\', cookieStoreId: \'x\' }, \'rerouted\')')
  const before = kept(w)
  const paths = ['blocked/blocked.html', '%62locked/blocked.html', 'blocked/blocked.htm%6C', 'blocked/Blocked.html', 'BLOCKED/BLOCKED.HTML', 'blocked//blocked.html', 'blocked/blocked.html/', 'tail.html',
    'options/options.htmlx', 'options/options.html/', 'options/Options.html', '%6Fptions/options.html', 'options//options.html', 'popup/popup.html/', 'popup/Popup.html', 'popup/popup.htm%6C', 'popup/popup.html;x', '_generated_background_page.html', '']
  for (const path of paths) {
    for (const tab of [{ id: 9, cookieStoreId: ID }, { id: 9, cookieStoreId: OTHER }, undefined]) {
      const sender = { id: 'bulkhead@test', url: `${BASE}${path}?reason=proxy-down&container=${ID}`, tab }
      const sent = w.fetches.length
      for (const msg of [...CHANGES, ...rest]) assert.deepEqual(await w.message(msg, sender), refused, `${path} ${msg.cmd}`)
      await w.advance(20)
      assert.equal(kept(w), before, path)
      assert.equal(w.fetches.length, sent, path)
      assert.equal(w.eval('blockLog.length'), 1, path)
      assert.equal(w.opened, 0, path)
    }
  }
  const blocked = { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?reason=tor-not-exit&container=${OTHER}`, tab: { id: 9, cookieStoreId: OTHER } }
  assert.equal((await w.message({ cmd: 'getState' }, blocked)).ready, true)
  const probed = w.message({ cmd: 'probe', cookieStoreId: OTHER }, blocked)
  await w.advance(500)
  assert.deepEqual(await probed, { ok: true })
  assert.ok(w.fetches.some((/** @type {{ url: string }} */ f) => f.url.startsWith('http://127.0.0.1:9050')))
  assert.deepEqual(await w.message({ cmd: 'blockedShown', container: OTHER, reason: 'tor-not-exit' }, blocked), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'newCircuit', cookieStoreId: OTHER }, blocked), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'openSettings', at: 'custom' }, blocked), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'newCircuit', cookieStoreId: ID }, blocked), refused)
  assert.deepEqual(await w.message({ cmd: 'setStrict', on: false }, POPUP), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'clearBlockLog' }, { ...SETTINGS, url: `${SETTINGS.url}#top` }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'takeSettingsTarget' }, SETTINGS), { at: 'custom' })
})

test('a page that is neither the popup nor Settings is told how the container of its own tab stands, and nothing of any other', LIMIT, async () => {
  const fmt = require('../../src/ui/fmt.js')
  const THIRD = 'firefox-container-3'
  const FOURTH = 'firefox-container-4'
  const PLAIN = 'firefox-default'
  const login = { username: 'exit-user', password: 'exit-pass' }
  const w = world({
    containers: { [ID]: RELAY, [OTHER]: { ...TOR, host: `tor:${PORT.id}`, port: PORT.port }, [THIRD]: { ...ON_EXIT, ...login }, [FOURTH]: RELAY2, [PLAIN]: TUNNEL },
    customExits: [{ ...EXIT, ...login }],
    torPorts: [PORT],
    torPerSite: false,
    recents: ['se-sto-wg-001'],
    favorites: ['de-fra-wg-001'],
    prefsAck: true
  })
  w.answer = (/** @type {{ url: string, via: string }} */ req) => req.url.startsWith('http://127.0.0.1') ? { status: 501, statusText: 'Tor is not an HTTP Proxy' } : named(req)
  w.tabs.push({ id: 9, cookieStoreId: ID, url: 'https://a.example/' }, { id: 10, cookieStoreId: OTHER, url: 'https://b.example/' }, { id: 12, cookieStoreId: THIRD, url: 'https://c.example/' }, { id: 14, cookieStoreId: FOURTH, url: 'https://d.example/' }, { id: 16, cookieStoreId: PLAIN, url: 'https://f.example/' }, { id: 15, cookieStoreId: 'firefox-container-5', url: 'https://e.example/' })
  await w.advance(3000)
  await w.message({ cmd: 'lookForTor', ports: [PORT.port], pressed: true })
  await w.advance(500)
  assert.equal((await w.message({ cmd: 'getState' }, SETTINGS)).torPorts.find((/** @type {{ port: number }} */ p) => p.port === PORT.port).found, true)
  w.eval(`recordBlock({ url: 'https://secret.example/path', type: 'image', cookieStoreId: '${THIRD}' }, 'rerouted')`)
  for (const [tabId, id] of [[9, ID], [12, THIRD]]) w.eval(`noteReroute({ tabId: ${tabId}, type: 'main_frame', cookieStoreId: '${id}', proxyInfo: { type: 'socks', host: 'taker-${tabId}.example', port: 9 } })`)
  w.eval(`relayMemo.offline = [{ cookieStoreId: '${FOURTH}', host: 'se-sto-wg-001', listed: false, alternative: undefined }]`)
  w.eval(`renamed['${FOURTH}'] = 'se-sto-wg-009'`)
  await w.advance(20)

  const KEYS = ['containers', 'damaged', 'damagedSince', 'hydrateError', 'locks', 'ready', 'relays', 'removed', 'reroutedTabs', 'torPerSite', 'torPorts', 'tunnelSuspect', 'wasReset']
  const NOT_SENT = ['blockLog', 'customExits', 'recents', 'favorites', 'names', 'renamed', 'rerouted', 'circuits', 'recheckAll', 'privateAllowed', 'prefsAck', 'version', 'strict', 'allowLocal', 'dohActive', 'webrtcUnmet', 'torEnabled', 'tab', 'torNoticeDone', 'torAboutFolded', 'cookieNoteOff']
  const blockedIn = (/** @type {number} */ tabId, /** @type {string | undefined} */ cookieStoreId, path = 'blocked/blocked.html') => ({ id: 'bulkhead@test', url: `${BASE}${path}?reason=proxy-down&container=${encodeURIComponent(OTHER)}&url=${encodeURIComponent('https://a.example/')}`, tab: { id: tabId, cookieStoreId } })
  const TABS = /** @type {[number, string][]} */ ([[9, ID], [10, OTHER], [12, THIRD], [14, FOURTH], [16, PLAIN]])
  /** @param {any} st @param {any} full @param {number} tabId @param {string} id */
  const ownOnly = (st, full, tabId, id, label = id) => {
    assert.deepEqual(Object.keys(st).sort(), KEYS, label)
    for (const key of NOT_SENT) assert.ok(!(key in st) && key in full, `${label} ${key}`)
    assert.deepEqual(Object.keys(st.containers), id in full.containers ? [id] : [], label)
    if (id in full.containers) assert.deepEqual(st.containers[id], { ...full.containers[id], username: undefined }, label)
    for (const key of ['ready', 'hydrateError', 'damaged', 'damagedSince', 'wasReset', 'locks', 'torPerSite', 'removed']) assert.deepEqual(st[key], full[key], `${label} ${key}`)
    assert.deepEqual(Object.keys(st.relays), ['offline'], label)
    assert.deepEqual(st.relays.offline, full.relays.offline.filter((/** @type {{ cookieStoreId: string }} */ o) => o.cookieStoreId === id), label)
    assert.deepEqual(st.reroutedTabs, String(tabId) in full.reroutedTabs ? { [tabId]: full.reroutedTabs[tabId] } : {}, label)
    const c = full.containers[id]
    assert.deepEqual(st.torPorts, c && c.provider === 'tor' ? full.torPorts.filter((/** @type {{ port: number }} */ p) => p.port === c.port) : [], label)
    assert.equal(st.tunnelSuspect, fmt.tunnelSuspect(full.containers, id), label)
    const text = JSON.stringify(st)
    for (const [, other] of TABS) if (other !== id) assert.ok(!text.includes(other), `${label} names ${other}`)
    for (const secret of ['exit-user', 'exit-pass', 'secret.example', 'se-sto-wg-009', 'de-fra-wg-001', ...(id === THIRD ? [] : ['203.0.113.5', 'ssh box']), ...(id === FOURTH ? [] : ['se-sto-wg-001', RELAY2.ip]), ...(id === ID ? [] : [RELAY.ip]), ...(id === OTHER ? [] : ['9051', 'second']), ...(id === PLAIN ? [] : [TUNNEL.ip, TUNNEL.host])]) {
      assert.ok(!text.includes(secret), `${label} holds ${secret}`)
    }
    for (const [tab] of TABS) if (tab !== tabId) assert.ok(!text.includes(`taker-${tab}.example`), `${label} holds the route of tab ${tab}`)
  }
  /** @param {any} st @param {any} full @param {number} tabId @param {string} id */
  const sameForThePage = (st, full, tabId, id) => {
    for (const reason of ['not-ready', 'assignments-damaged', 'proxy-unverified', 'proxy-down', 'tor-down', 'tor-not-exit', 'rerouted', 'pages-failing', 'no-proxy', 'unknown']) {
      for (const managed of [false, true]) {
        for (const [shown, moved] of /** @type {[string, boolean][]} */ ([[reason, false], ['proxy-down', true], ['rerouted', true]])) {
          assert.deepEqual(fmt.blockedNext(reason, st, id, managed, tabId, shown, moved), fmt.blockedNext(reason, full, id, managed, tabId, shown, moved), `${id} ${reason} ${managed} ${shown}`)
        }
      }
    }
    const at = (full.containers[id] || {}).healthAt
    for (const downAt of [undefined, at, at - 30_000]) {
      for (const rechecked of [false, true]) assert.equal(fmt.tunnelHint(st, id, downAt, rechecked), fmt.tunnelHint(full, id, downAt, rechecked), `${id} ${downAt} ${rechecked}`)
    }
    const port = (/** @type {any} */ s) => Object.hasOwn(s.containers, id) && s.containers[id].provider === 'tor' ? s.torPorts.find((/** @type {{ port: number }} */ p) => p.port === s.containers[id].port) : undefined
    assert.deepEqual(port(st), port(full), id)
    const own = (/** @type {any} */ s) => Object.hasOwn(s.containers, id) ? s.containers[id] : undefined
    assert.deepEqual(fmt.status(own(st), { now: w.now, port: port(st) }), fmt.status(own(full), { now: w.now, port: port(full) }), id)
    assert.deepEqual(fmt.blockedExit(own(st), port(st), { container: true, ready: st.ready, damaged: st.damaged }), fmt.blockedExit(own(full), port(full), { container: true, ready: full.ready, damaged: full.damaged }), id)
  }
  const down = (/** @type {string} */ id, health = 'down') => w.eval(`Object.assign(state.containers['${id}'], { health: '${health}', healthAt: Date.now() })`)

  /** @type {(() => void)[]} */
  const states = [() => {}, () => down(ID), () => down(FOURTH), () => down(PLAIN), () => w.eval(`relayMemo.offline.push({ cookieStoreId: '${ID}', host: 'se-got-wg-001', listed: true, alternative: undefined })`), () => down(OTHER), () => down(ID, 'up')]
  const suspects = []
  for (const change of states) {
    change()
    const full = await w.message({ cmd: 'getState' }, SETTINGS)
    assert.deepEqual(Object.keys(full.containers), [ID, OTHER, THIRD, FOURTH, PLAIN])
    assert.equal(full.torPerSite, false)
    for (const [tabId, id] of TABS) {
      const st = await w.message({ cmd: 'getState' }, blockedIn(tabId, id))
      ownOnly(st, full, tabId, id)
      sameForThePage(st, full, tabId, id)
    }
    suspects.push((await w.message({ cmd: 'getState' }, blockedIn(9, ID))).tunnelSuspect, (await w.message({ cmd: 'getState' }, blockedIn(10, OTHER))).tunnelSuspect)
  }
  assert.deepEqual(suspects, [false, false, false, false, false, false, true, false, true, false, true, false, false, false])

  const full = await w.message({ cmd: 'getState' }, SETTINGS)
  ownOnly(await w.message({ cmd: 'getState', tabId: 12 }, blockedIn(9, ID)), full, 9, ID)
  assert.deepEqual(await w.message({ cmd: 'getState', cookieStoreId: THIRD }, blockedIn(9, ID)), { ok: false, error: 'refused' })
  const none = (/** @type {any} */ st, /** @type {string} */ label) => {
    assert.deepEqual(Object.keys(st).sort(), KEYS, label)
    assert.deepEqual([st.containers, st.relays, st.reroutedTabs, st.torPorts, st.tunnelSuspect, st.ready, st.removed], [{}, { offline: [] }, {}, [], false, true, false], label)
    for (const [, id] of TABS) assert.ok(!JSON.stringify(st).includes(id), label)
  }
  none(await w.message({ cmd: 'getState' }, blockedIn(15, 'firefox-container-5')), 'no exit')
  for (const cookieStoreId of [undefined, '', '__proto__', 'constructor', 7, null, {}]) none(await w.message({ cmd: 'getState' }, blockedIn(15, /** @type {any} */ (cookieStoreId))), String(cookieStoreId))
  none(await w.message({ cmd: 'getState' }, { ...blockedIn(9, ID), tab: undefined }), 'no tab')
  none(await w.message({ cmd: 'getState', tabId: 9 }, { ...blockedIn(9, ID), tab: undefined }), 'no tab, one named')

  const paths = ['blocked/blocked.html', '%62locked/blocked.html', 'blocked/blocked.htm%6C', 'blocked/Blocked.html', 'BLOCKED/BLOCKED.HTML', 'blocked//blocked.html', 'blocked/blocked.html/', 'tail.html',
    'options/options.htmlx', 'options/options.html/', 'options/Options.html', '%6Fptions/options.html', 'options//options.html', 'popup/popup.html/', 'popup/Popup.html', 'popup/popup.htm%6C', 'popup/popup.html;x', '_generated_background_page.html', '']
  for (const path of paths) {
    for (const [tabId, id] of TABS) ownOnly(await w.message({ cmd: 'getState' }, blockedIn(tabId, id, path)), full, tabId, id, `${path} ${id}`)
    none(await w.message({ cmd: 'getState' }, { ...blockedIn(9, ID, path), tab: undefined }), `${path} no tab`)
  }
  for (const sender of [POPUP, SETTINGS, { ...POPUP, url: `${POPUP.url}?x=1#y`, tab: { id: 9, cookieStoreId: ID } }, { ...SETTINGS, url: `${SETTINGS.url}#damaged`, tab: { id: 12, cookieStoreId: THIRD } }]) {
    const st = await w.message({ cmd: 'getState' }, sender)
    assert.deepEqual(st, full, sender.url)
    for (const key of [...KEYS.filter(k => k !== 'tunnelSuspect'), ...NOT_SENT.filter(k => k !== 'tab')]) assert.ok(key in st, `${sender.url} ${key}`)
    assert.deepEqual([st.blockLog.length, st.customExits.length, st.recents, st.favorites, st.containers[THIRD].username], [1, 1, ['se-sto-wg-001'], ['de-fra-wg-001'], 'exit-user'], sender.url)
    assert.ok(!JSON.stringify(st).includes('exit-pass'))
  }

  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: THIRD } })
  for (const tabId of [undefined, 12, 9, 99]) assert.equal((await w.message({ cmd: 'getState', tabId }, blockedIn(12, THIRD))).removed, true, String(tabId))
  for (const tabId of [undefined, 12, 9]) assert.equal((await w.message({ cmd: 'getState', tabId }, blockedIn(9, ID))).removed, false, String(tabId))
  none(await w.message({ cmd: 'getState', tabId: 12 }, { ...blockedIn(12, THIRD), tab: undefined }), 'no tab, a removed one named')

  const d = world({ containers: 'x' })
  await d.advance(50)
  const early = await d.message({ cmd: 'getState' }, blockedIn(9, ID))
  assert.deepEqual(Object.keys(early).sort(), KEYS)
  assert.deepEqual([early.ready, early.damaged, early.damagedSince, early.wasReset, early.hydrateError, early.containers], [false, 'text, 1 character', 'start', false, 'the stored assignments are damaged', {}])
  assert.deepEqual(await d.message({ cmd: 'resetAssignments' }, SETTINGS), { ok: true })
  const after = await d.message({ cmd: 'getState' }, blockedIn(9, ID))
  assert.deepEqual([after.ready, after.damaged, after.damagedSince, after.wasReset, after.containers], [true, '', '', true, {}])
})

const CLOSED = 'firefox-container-7'
const OURS = { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }
const LOOSE = { value: 'default', levelOfControl: 'controllable_by_this_extension' }
const NOT_THERE = { ok: false, error: 'bad assignment', code: 'gone' }
const NOT_SAID = { ok: false, code: 'unsaid', error: fmt.UNSAID }

// its exit's host, 'nowhere', 'stopped' when only the gate ends it, 'held' while
// the router waits for settings, or 'direct'
/** @param {any} w @param {string} cookieStoreId @param {string} [type] @returns {string} */
const meets = (w, cookieStoreId, type = 'xmlhttprequest') => {
  const d = w.request({ cookieStoreId, type })
  const a = w.route(d)
  if (a && typeof a.then === 'function') return w.gate({ ...d, proxyInfo: null }).cancel === true ? 'held' : 'direct'
  const cancelled = w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true
  if (nowhere(a)) return cancelled ? 'nowhere' : 'direct'
  return cancelled ? 'stopped' : Array.isArray(a) ? a[0].host : a === null ? 'null' : a.type
}

// asks again on every microtask until the command has answered
/** @param {any} w @param {string} cookieStoreId @param {Promise<unknown>} command @param {() => string} [tag] @returns {Promise<string[]>} */
const during = async (w, cookieStoreId, command, tag = () => '') => {
  /** @type {string[]} */
  const seen = []
  let done = false
  const over = () => {
    done = true
  }
  command.then(over, over)
  for (let i = 0; i < 20000 && !done; i++) {
    seen.push(meets(w, cookieStoreId) + tag())
    await null
  }
  assert.ok(done, 'the command answered')
  seen.push(meets(w, cookieStoreId) + tag())
  return seen
}

/** @param {string[] | null} [identities] */
const withClosed = async (identities = [ID, OTHER, CLOSED]) => {
  const w = world({ containers: { [CLOSED]: MARK, [ID]: RELAY }, customExits: [EXIT], torPorts: [PORT] })
  w.identities = identities
  w.answer = named
  w.tabs = [{ id: 4, cookieStoreId: CLOSED, url: 'https://example.com/' }]
  await w.advance(50)
  assert.equal(meets(w, CLOSED), 'nowhere')
  return w
}

test('a container deleted while it had an exit stays blocked in the next session, from its first request on', LIMIT, async () => {
  const TYPES = ['main_frame', 'sub_frame', 'xmlhttprequest', 'websocket', 'beacon', 'image', 'speculative']
  const press = async (/** @type {any} */ w) => assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: CLOSED }, SETTINGS), { ok: true })
  const removal = async (/** @type {any} */ w) => {
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: CLOSED } })
    await w.advance(50)
  }
  for (const [name, had, close] of /** @type {[string, object, (w: any) => Promise<void>][]} */ ([['the press', ON_EXIT, press], ['the press, on Tor', TOR, press], ['a removal', ON_EXIT, removal], ['a removal, on Tor', TOR, removal]])) {
    const w = world({ containers: { [CLOSED]: had, [ID]: RELAY, 'firefox-default': TUNNEL, 'firefox-private': RELAY2 }, customExits: [EXIT] })
    w.identities = [ID, OTHER]
    w.answer = named
    w.tabs = [{ id: 4, cookieStoreId: CLOSED, url: 'https://example.com/' }]
    await w.advance(50)
    assert.notEqual(meets(w, CLOSED), 'nowhere', name)
    await close(w)
    await w.advance(50)
    assert.deepEqual([Object.keys(w.store.containers), w.store.containers[CLOSED]], [[CLOSED, ID, 'firefox-default', 'firefox-private'], MARK], name)

    const next = world(JSON.parse(JSON.stringify(w.store)))
    next.identities = [ID, OTHER]
    next.answer = named
    next.tabs = [{ id: 4, cookieStoreId: CLOSED, url: 'https://example.com/' }]
    /** @type {string[]} */
    const starting = []
    for (let i = 0; i < 2000 && !next.eval('state.ready'); i++) {
      starting.push(meets(next, CLOSED))
      await null
    }
    assert.ok(next.eval('state.ready') && starting.length > 3, name)
    assert.deepEqual([...new Set(starting)], ['held'], name)
    await next.advance(50)
    for (const type of TYPES) {
      for (const tabId of [4, -1]) {
        const d = next.request({ cookieStoreId: CLOSED, type, tabId })
        const a = await next.route(d)
        assert.deepEqual([nowhere(a), next.gate({ ...d, proxyInfo: next.via(a) }).cancel, next.gate({ ...next.request({ cookieStoreId: CLOSED, type, tabId }), proxyInfo: null }).cancel], [true, true, true], `${name} ${type} ${tabId}`)
      }
    }
    assert.deepEqual([next.eval('[...state.removed]'), next.eval('state.removedOn.size'), next.eval(`'${CLOSED}' in state.containers`)], [[CLOSED], 0, false], name)
    const st = await next.message({ cmd: 'getState', tabId: 4 }, POPUP)
    assert.deepEqual([st.removed, Object.keys(st.containers), CLOSED in st.names], [true, [ID, 'firefox-default', 'firefox-private'], false], name)
    assert.equal(next.badges[4].title, 'Blocked: container deleted. Close this tab.', name)
    assert.deepEqual(await next.message({ cmd: 'assign', cookieStoreId: CLOSED, host: 'mullvad-direct' }, POPUP), NOT_THERE, name)
    next.fire('alarm', { name: 'slow' })
    next.fire('alarm', { name: 'tick' })
    await next.advance(24 * 60 * 60 * 1000)
    assert.equal(meets(next, CLOSED), 'nowhere', name)
    assert.deepEqual(next.store.containers, w.store.containers, name)
    assert.deepEqual([meets(next, ID), meets(next, 'firefox-default'), meets(next, 'firefox-private'), meets(next, 'firefox-container-8')], [RELAY.ip, TUNNEL.ip, RELAY2.ip, 'direct'], name)
  }

  // a new session, so no page of it has run and nothing is held
  const alone = world({ containers: { [CLOSED]: MARK }, limitWebRTC: true })
  alone.webrtc = { ...OURS }
  alone.prediction = { value: false, levelOfControl: 'controlled_by_this_extension' }
  await alone.advance(50)
  const preview = alone.listeners.headers[0](alone.request({ type: 'main_frame', tabId: -1, cookieStoreId: 'firefox-default', requestHeaders: [{ name: 'x-firefox-ai', value: '1' }] })).cancel === true
  assert.deepEqual([alone.webrtc, alone.prediction, preview, meets(alone, CLOSED)], [LOOSE, { value: true, levelOfControl: 'controllable_by_this_extension' }, false, 'nowhere'])
  const h = await alone.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.assigned, h.webRTC.lockedBy, h.prediction.lockedBy, h.heldBy], [false, [], [], { names: [], stored: false, gone: false }])
  // a preconnect another extension starts for its tab carries that extension's label
  for (const cookieStoreId of ['firefox-default', 'firefox-container-3']) {
    for (const tabId of [4, -1]) assert.ok(nowhere(alone.route(alone.request({ type: 'speculative', cookieStoreId, tabId }))), `${cookieStoreId} ${tabId}`)
  }
  assert.equal(meets(alone, 'firefox-container-3'), 'direct')
})

test('a closed id that Firefox lists again can be given an exit, and nothing of it goes direct on the way', LIMIT, async () => {
  for (const [host, exit, stored] of [[`custom:${EXIT.id}`, EXIT.host, ON_EXIT.host], ['tor:tor', '127.0.0.1', 'tor:tor'], [`tor:${PORT.id}`, '127.0.0.1', `tor:${PORT.id}`], ['mullvad-direct', TUNNEL.ip, 'mullvad-direct']]) {
    for (const sender of [POPUP, SETTINGS]) {
      const w = await withClosed()
      const command = w.message({ cmd: 'assign', cookieStoreId: CLOSED, host }, sender)
      const seen = await during(w, CLOSED, command)
      assert.deepEqual(await command, { ok: true }, host)
      // closed, then shut until its exit is checked, then on it
      assert.deepEqual([...new Set(seen)].filter(s => !['nowhere', 'stopped', exit].includes(s)), [], host)
      assert.ok(seen.length > 20 && seen[0] === 'nowhere' && seen.at(-1) !== 'nowhere', `${host} ${seen.length} ${seen.at(-1)}`)
      assert.deepEqual([w.eval('[...state.removed]'), w.store.containers[CLOSED].host, w.eval(`state.containers['${CLOSED}'].host`)], [[], stored, stored], host)
      await w.advance(3000)
      assert.equal(meets(w, CLOSED), exit, host)
      assert.equal((await w.message({ cmd: 'getState', tabId: 4 }, POPUP)).removed, false, host)
      const next = world(JSON.parse(JSON.stringify(w.store)))
      next.answer = named
      await next.advance(3000)
      assert.deepEqual([meets(next, CLOSED), next.eval('state.removed.size')], [exit, 0], host)
    }
  }

  // the read after the write fails twice
  const slow = await withClosed()
  const get = slow.ctx.browser.storage.local.get
  let failing = 2
  slow.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
    if ([keys].flat().includes('strict') && failing-- > 0) throw new Error('storage did not answer')
    return get(keys)
  }
  const asked = slow.message({ cmd: 'assign', cookieStoreId: CLOSED, host: `custom:${EXIT.id}` }, SETTINGS)
  assert.deepEqual([...new Set(await during(slow, CLOSED, asked))], ['nowhere'])
  assert.deepEqual([await asked, slow.eval(`state.removed.has('${CLOSED}')`), slow.eval(`state.containers['${CLOSED}'].provider`)], [{ ok: true }, false, ''])
  await slow.advance(8000)
  assert.equal(meets(slow, CLOSED), EXIT.host)

  const full = await withClosed()
  full.ctx.browser.storage.local.set = async () => {
    throw new Error('disk full')
  }
  const failed = full.message({ cmd: 'assign', cookieStoreId: CLOSED, host: `custom:${EXIT.id}` }, SETTINGS).then(() => 'answered', () => 'failed')
  assert.deepEqual([...new Set(await during(full, CLOSED, failed))], ['nowhere'])
  assert.deepEqual([await failed, full.eval('[...state.removed]'), full.store.containers[CLOSED]], ['failed', [CLOSED], MARK])

  for (const [identities, refusal] of /** @type {[string[] | null | undefined, object][]} */ ([[[ID, OTHER], NOT_THERE], [[], NOT_THERE], [null, NOT_SAID], [undefined, NOT_SAID]])) {
    const w = await withClosed(identities === undefined ? [ID] : identities)
    if (identities === undefined) w.ctx.browser.contextualIdentities.query = async () => /** @type {any} */ (undefined)
    const before = kept(w)
    for (const host of ['mullvad-direct', 'tor:tor', `custom:${EXIT.id}`]) {
      const command = w.message({ cmd: 'assign', cookieStoreId: CLOSED, host }, POPUP)
      assert.deepEqual([...new Set(await during(w, CLOSED, command))], ['nowhere'], String(identities))
      assert.deepEqual(await command, refusal, String(identities))
    }
    assert.equal(kept(w), before, String(identities))
  }

  // the picker was opened for another container
  const swapped = await withClosed()
  swapped.ctx.browser.contextualIdentities.query = async () => [ID, OTHER, CLOSED].map(id => ({ cookieStoreId: id, name: id === CLOSED ? 'Other' : id }))
  const unswapped = kept(swapped)
  for (const host of ['mullvad-direct', 'tor:tor', `custom:${EXIT.id}`]) {
    assert.deepEqual(await swapped.message({ cmd: 'assign', cookieStoreId: CLOSED, host, name: 'Work' }, SETTINGS), { ok: false, code: 'changed', error: fmt.CHANGED }, host)
  }
  await swapped.advance(50)
  assert.deepEqual([meets(swapped, CLOSED), kept(swapped)], ['nowhere', unswapped])
  assert.deepEqual(await swapped.message({ cmd: 'assign', cookieStoreId: CLOSED, host: `custom:${EXIT.id}`, name: 'Other' }, SETTINGS), { ok: true })

  // removed while the choice is on its way
  for (const [host, key] of [[`custom:${EXIT.id}`, 'recents'], ['tor:tor', 'torEnabled']]) {
    const gone = await withClosed()
    const read = gone.ctx.browser.storage.local.get
    gone.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
      if ([keys].flat().includes(key)) {
        gone.ctx.browser.storage.local.get = read
        gone.identities = [ID, OTHER]
        gone.fire('identityRemoved', { contextualIdentity: { cookieStoreId: CLOSED } })
      }
      return read(keys)
    }
    const chosen = gone.message({ cmd: 'assign', cookieStoreId: CLOSED, host }, SETTINGS)
    assert.deepEqual([[...new Set(await during(gone, CLOSED, chosen))], await chosen], [['nowhere'], NOT_THERE], host)
    await gone.advance(50)
    assert.deepEqual([meets(gone, CLOSED), gone.store.containers[CLOSED]], ['nowhere', MARK], host)
  }

  // the same for a container with an exit
  for (const host of [`custom:${EXIT.id}`, 'tor:tor']) {
    const late = world({ containers: { [ID]: RELAY }, customExits: [EXIT] })
    late.answer = named
    await late.advance(50)
    const query = late.ctx.browser.contextualIdentities.query
    late.ctx.browser.contextualIdentities.query = async () => {
      const list = await query()
      late.ctx.browser.contextualIdentities.query = query
      late.identities = late.identities.filter((/** @type {string} */ id) => id !== ID)
      late.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
      return list
    }
    assert.deepEqual(await late.message({ cmd: 'assign', cookieStoreId: ID, host }, POPUP), NOT_THERE, host)
    await late.advance(50)
    assert.deepEqual([meets(late, ID), late.store.containers[ID]], ['nowhere', MARK], host)
  }
})

test('an exit chosen for a closed id is not undone by a removal written late', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY }, customExits: [EXIT] })
  w.answer = named
  await w.advance(50)
  const set = w.ctx.browser.storage.local.set
  w.ctx.browser.storage.local.set = async () => {
    throw new Error('disk full')
  }
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  await w.advance(50)
  w.ctx.browser.storage.local.set = set
  assert.deepEqual([meets(w, ID), w.store.containers[ID].host], ['nowhere', RELAY.host])

  // this read finds the old exit and queues its removal behind the user's choice
  const get = w.ctx.browser.storage.local.get
  /** @type {() => void} */
  let release = () => {}
  let holding = true
  w.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
    if (holding && [keys].flat().includes('strict')) {
      holding = false
      await new Promise((resolve) => {
        release = () => resolve(undefined)
      })
    }
    return get(keys)
  }
  w.listeners.storage[0]({ strict: { newValue: true } }, 'local')
  for (let i = 0; i < 50; i++) await null
  const command = w.message({ cmd: 'assign', cookieStoreId: ID, host: `custom:${EXIT.id}` }, SETTINGS)
  for (let i = 0; i < 50; i++) await null
  release()
  const seen = await during(w, ID, command)
  assert.deepEqual(await command, { ok: true })
  await w.advance(2000)
  assert.deepEqual([[...new Set(seen)].filter(s => s !== 'nowhere' && s !== EXIT.host), meets(w, ID), w.store.containers[ID].host, w.eval('state.removed.size')], [[], EXIT.host, ON_EXIT.host, 0])
})

test('a closed id is let go without an exit only by its own command from Settings, while Firefox lists it, and not before its mark has left storage', LIMIT, async () => {
  const blocked = { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?reason=no-proxy&container=${CLOSED}`, tab: { id: 4, cookieStoreId: CLOSED } }
  const allow = { cmd: 'allowBare', cookieStoreId: CLOSED, name: CLOSED }
  const CHANGED = { ok: false, code: 'changed', error: fmt.CHANGED }
  const w = await withClosed()
  const before = kept(w)
  const shut = async (/** @type {string} */ label) => {
    await w.advance(20)
    assert.deepEqual([meets(w, CLOSED), kept(w), w.eval('[...state.removed]')], ['nowhere', before, [CLOSED]], label)
  }
  for (const sender of [POPUP, SETTINGS]) assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: CLOSED }, sender), { ok: true })
  await shut('unassign')
  for (const sender of [POPUP, blocked, { ...SETTINGS, url: `${BASE}options/options.htmlx` }]) assert.deepEqual(await w.message(allow, sender), { ok: false, error: 'refused' }, sender.url)
  await shut('other pages')
  for (const cookieStoreId of ['firefox-default', 'firefox-private', ID, 'firefox-container-99', 'firefox-container-x', '', 7, null, undefined]) {
    assert.deepEqual(await w.message({ cmd: 'allowBare', cookieStoreId }, SETTINGS), NOT_THERE, String(cookieStoreId))
  }
  await shut('other ids')
  assert.equal(meets(w, ID), RELAY.ip)
  for (const [identities, refusal] of /** @type {[string[] | null, object][]} */ ([[[ID, OTHER], NOT_THERE], [[], NOT_THERE], [null, NOT_SAID]])) {
    w.identities = identities
    assert.deepEqual(await w.message(allow, SETTINGS), refusal, String(identities))
    await shut(String(identities))
  }
  w.identities = [ID, OTHER, CLOSED]
  const query = w.ctx.browser.contextualIdentities.query
  w.ctx.browser.contextualIdentities.query = async () => /** @type {any} */ (undefined)
  assert.deepEqual(await w.message(allow, SETTINGS), NOT_SAID)
  await shut('no list')
  // names that don't match the one Firefox has now
  for (const [said, lists] of [['Work', 'Other'], [CLOSED, 'Other'], ['Other ', 'Other'], [undefined, CLOSED], ['', CLOSED], [7, CLOSED], [[CLOSED], CLOSED]]) {
    w.ctx.browser.contextualIdentities.query = async () => [ID, OTHER, CLOSED].map(id => ({ cookieStoreId: id, name: id === CLOSED ? lists : id }))
    assert.deepEqual(await w.message({ cmd: 'allowBare', cookieStoreId: CLOSED, name: said }, SETTINGS), CHANGED, `${said} ${lists}`)
    await shut(`${said} ${lists}`)
  }
  w.ctx.browser.contextualIdentities.query = query
  const set = w.ctx.browser.storage.local.set
  w.ctx.browser.storage.local.set = async () => {
    throw new Error('disk full')
  }
  assert.equal(await w.message(allow, SETTINGS).then(() => 'answered', () => 'failed'), 'failed')
  w.ctx.browser.storage.local.set = set
  await shut('a write that fails')

  const command = w.message(allow, SETTINGS)
  const seen = await during(w, CLOSED, command, () => CLOSED in w.store.containers ? ' marked' : '')
  assert.deepEqual(await command, { ok: true })
  assert.deepEqual([...new Set(seen)], ['nowhere marked', 'direct marked'])
  assert.deepEqual([w.eval('state.removed.size'), w.store.containers[CLOSED], w.store.kept, meets(w, ID)], [0, MARK, { [CLOSED]: by({ ask: [], now: CLOSED, bare: 'yes', was: [] }, w.store.nameSalt) }, RELAY.ip])
  assert.equal((await w.message({ cmd: 'getState', tabId: 4 }, POPUP)).removed, false)
  assert.deepEqual(await w.message(allow, SETTINGS), NOT_THERE)
  const next = world(JSON.parse(JSON.stringify(w.store)))
  next.answer = named
  await next.advance(50)
  assert.deepEqual([meets(next, CLOSED), next.eval('state.removed.size')], ['direct', 0])

  // after a reset only the creation is reported
  for (const [when, event] of [['waiting', 'identityRemoved'], ['written', 'identityRemoved'], ['waiting', 'identityCreated'], ['written', 'identityCreated']]) {
    const r = await withClosed()
    const { get, set } = r.ctx.browser.storage.local
    const removal = () => {
      if (event === 'identityRemoved') r.identities = [ID, OTHER]
      r.fire(event, { contextualIdentity: { cookieStoreId: CLOSED, name: 'Other' } })
    }
    if (when === 'waiting') {
      r.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
        if (keys === 'containers') {
          r.ctx.browser.storage.local.get = get
          removal()
        }
        return get(keys)
      }
    } else {
      r.ctx.browser.storage.local.set = async (/** @type {object} */ items) => {
        r.ctx.browser.storage.local.set = set
        await set(items)
        removal()
      }
    }
    const pressed = r.message(allow, SETTINGS)
    const met = await during(r, CLOSED, pressed, () => CLOSED in r.store.containers ? ' marked' : '')
    assert.deepEqual([[...new Set(met)], await pressed], [['nowhere marked'], NOT_THERE], `${when} ${event}`)
    await r.advance(50)
    assert.deepEqual([meets(r, CLOSED), r.store.containers[CLOSED], r.eval('[...state.removed]')], ['nowhere', MARK, [CLOSED]], `${when} ${event}`)
  }

  // names are compared as the page draws them, without the bidi character
  const marks = await withClosed()
  marks.ctx.browser.contextualIdentities.query = async () => [ID, CLOSED].map(id => ({ cookieStoreId: id, name: id === CLOSED ? 'Wo\u202Erk' : id }))
  assert.deepEqual(await marks.message({ cmd: 'allowBare', cookieStoreId: CLOSED, name: 'Work' }, SETTINGS), { ok: true })
  assert.equal(meets(marks, CLOSED), 'direct')

  const mute = await withClosed()
  mute.ctx.browser.contextualIdentities.query = () => new Promise(() => {})
  mute.message(allow, SETTINGS)
  await mute.advance(50)
  assert.deepEqual(await mute.message({ cmd: 'setStrict', on: false }, SETTINGS), { ok: true })
  assert.deepEqual([meets(mute, CLOSED), mute.eval('state.strict'), mute.store.containers[CLOSED]], ['nowhere', false, MARK])

  // an older list, asked for by the toolbar title, arrives after the removal
  for (const what of ['allow', 'choice']) {
    const stale = await withClosed()
    const query = stale.ctx.browser.contextualIdentities.query
    /** @type {() => void} */
    let deliver = () => {}
    stale.ctx.browser.contextualIdentities.query = async () => {
      stale.ctx.browser.contextualIdentities.query = query
      const old = await query()
      await new Promise((resolve) => {
        deliver = () => resolve(undefined)
      })
      return old
    }
    stale.eval('lookReused()')
    const { get } = stale.ctx.browser.storage.local
    stale.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
      if (keys === 'containers' || [keys].flat().includes('recents')) {
        stale.ctx.browser.storage.local.get = get
        stale.identities = [ID, OTHER]
        stale.fire('identityRemoved', { contextualIdentity: { cookieStoreId: CLOSED } })
        deliver()
        for (let i = 0; i < 20; i++) await null
      }
      return get(keys)
    }
    const pressed = stale.message(what === 'allow' ? allow : { cmd: 'assign', cookieStoreId: CLOSED, host: `custom:${EXIT.id}` }, SETTINGS)
    assert.deepEqual([[...new Set(await during(stale, CLOSED, pressed))], await pressed], [['nowhere'], NOT_THERE], what)
    await stale.advance(50)
    assert.deepEqual([meets(stale, CLOSED), stale.store.containers[CLOSED], stale.eval('[...state.removed]')], ['nowhere', MARK, [CLOSED]], what)
  }
  // the look for the title fails while a valid choice waits
  for (const what of ['allow', 'choice']) {
    const failing = await withClosed()
    const { get } = failing.ctx.browser.storage.local
    failing.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
      if (keys === 'containers' || [keys].flat().includes('recents')) {
        failing.ctx.browser.storage.local.get = get
        const listed = failing.identities
        failing.identities = null
        await failing.eval('lookReused()')
        failing.identities = listed
      }
      return get(keys)
    }
    assert.deepEqual(await failing.message(what === 'allow' ? allow : { cmd: 'assign', cookieStoreId: CLOSED, host: `custom:${EXIT.id}` }, SETTINGS), { ok: true }, what)
    await failing.advance(50)
    assert.equal(meets(failing, CLOSED), what === 'allow' ? 'direct' : EXIT.host, what)
  }

  // this one has an exit stored
  const odd = await withClosed()
  odd.eval(`state.removed.add('${ID}')`)
  assert.deepEqual(await odd.message({ cmd: 'allowBare', cookieStoreId: ID, name: ID }, SETTINGS), NOT_THERE)
  assert.equal(odd.store.containers[ID].host, RELAY.host)

  for (const noticed of [true, false]) {
    const d = await withClosed()
    if (noticed) await d.set({ containers: 'x' })
    else d.store.containers = ['x']
    await d.advance(20)
    const out = await d.message(allow, SETTINGS)
    assert.deepEqual([out.ok, out.damaged, meets(d, CLOSED)], [false, true, 'nowhere'], String(noticed))
  }
})

test('a container removed while its own "Remove exit" waits is still closed in the next session', LIMIT, async () => {
  const w = world({ containers: { [ID]: ON_EXIT, [OTHER]: RELAY }, customExits: [EXIT] })
  w.answer = named
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
  await w.advance(50)
  const get = w.ctx.browser.storage.local.get
  w.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ keys) => {
    if (keys === 'containers') {
      w.ctx.browser.storage.local.get = get
      w.identities = w.identities.filter((/** @type {string} */ id) => id !== ID)
      w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
    }
    return get(keys)
  }
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: ID }, POPUP), { ok: true })
  await w.advance(50)
  assert.deepEqual([w.store.containers[ID], meets(w, ID)], [MARK, 'nowhere'])
  const next = world(JSON.parse(JSON.stringify(w.store)))
  next.answer = named
  await next.advance(50)
  assert.deepEqual([meets(next, ID), meets(next, OTHER) === 'nowhere'], ['nowhere', false])
})

test('closed ids outlive a list that is saved again or reset, and a list of nothing else that goes missing is damage', LIMIT, async () => {
  const w = world({ containers: { [CLOSED]: MARK, [ID]: RELAY, [OTHER]: ON_EXIT }, customExits: [EXIT] })
  w.identities = [ID, OTHER]
  w.answer = named
  await w.advance(50)
  w.identities = [ID]
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: OTHER } })
  await w.advance(50)
  assert.deepEqual(w.store.containers[OTHER], MARK)
  await w.set({ containers: 'x' })
  await w.advance(50)
  assert.equal((await w.message({ cmd: 'getState' })).damagedSince, 'running')
  assert.deepEqual(await w.message({ cmd: 'saveAssignments' }), { ok: true })
  assert.deepEqual(w.store.containers, { [ID]: { ...RELAY, provider: 'mullvad', check: 'mullvad' }, [CLOSED]: MARK, [OTHER]: MARK })
  let next = world(JSON.parse(JSON.stringify(w.store)))
  next.answer = named
  await next.advance(50)
  assert.deepEqual([meets(next, CLOSED), meets(next, OTHER), next.eval('state.removed.size')], ['nowhere', 'nowhere', 2])

  await w.set({ containers: 7 })
  await w.advance(50)
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }), { ok: true })
  assert.deepEqual(w.store.containers, { [CLOSED]: MARK, [OTHER]: MARK })
  assert.deepEqual([meets(w, CLOSED), meets(w, OTHER), meets(w, ID)], ['nowhere', 'nowhere', 'direct'])
  next = world(JSON.parse(JSON.stringify(w.store)))
  await next.advance(50)
  assert.deepEqual([meets(next, CLOSED), meets(next, OTHER), meets(next, ID)], ['nowhere', 'nowhere', 'direct'])

  const m = world({ containers: { [CLOSED]: MARK } })
  await m.advance(50)
  delete m.store.containers
  m.listeners.storage[0]({ strict: { newValue: true } }, 'local')
  await m.advance(50)
  const st = await m.message({ cmd: 'getState' })
  assert.deepEqual([st.ready, st.damagedSince, meets(m, CLOSED)], [true, 'running', 'nowhere'])
  assert.deepEqual(await m.message({ cmd: 'saveAssignments' }), { ok: true })
  assert.deepEqual(m.store.containers, { [CLOSED]: MARK })
  // this one had no exit and was removed before settings were read
  for (const cmd of ['saveAssignments', 'resetAssignments']) {
    const n = world({ containers: { [ID]: RELAY, [CLOSED]: MARK } })
    n.answer = named
    n.fire('identityRemoved', { contextualIdentity: { cookieStoreId: 'firefox-container-9' } })
    await n.advance(50)
    assert.deepEqual([n.eval('[...state.removed]'), n.eval('state.removedOn.size')], [['firefox-container-9', CLOSED], 0], cmd)
    await n.set({ containers: 'x' })
    await n.advance(50)
    assert.deepEqual(await n.message({ cmd }), { ok: true }, cmd)
    assert.deepEqual(Object.keys(n.store.containers), cmd === 'saveAssignments' ? [ID, CLOSED] : [CLOSED], cmd)
  }

  // nothing closed or set, so a missing list is just a new user
  const fresh = world({})
  await fresh.advance(50)
  fresh.listeners.storage[0]({ strict: { newValue: true } }, 'local')
  await fresh.advance(50)
  assert.equal((await fresh.message({ cmd: 'getState' })).damaged, '')
})

test('with a thousand ids closed, "Remove exit" for one more deleted container is refused in words and its exit stays in force', LIMIT, async () => {
  const many = (/** @type {number} */ n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`firefox-container-${5000 + i}`, MARK]))
  const w = world({ containers: { ...many(1000), [CLOSED]: ON_EXIT }, customExits: [EXIT] })
  w.identities = [ID]
  w.tabs = [{ id: 4, cookieStoreId: CLOSED, url: 'https://example.com/' }]
  await w.advance(50)
  assert.equal(w.eval('state.removed.size'), 1000)
  const before = kept(w)
  for (const sender of [POPUP, SETTINGS]) {
    assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: CLOSED }, sender), { ok: false, code: 'full', error: fmt.FULL })
    await w.advance(20)
    assert.deepEqual([meets(w, CLOSED), kept(w)], [EXIT.host, before])
  }
  assert.match((await w.message({ cmd: 'customDelete', id: EXIT.id })).error, /^A deleted container uses this exit\. Bulkhead already keeps 1,000 /)
  // opening two of them makes room
  w.identities = [ID, 'firefox-container-5000', 'firefox-container-5001']
  assert.deepEqual(await w.message({ cmd: 'allowBare', cookieStoreId: 'firefox-container-5000', name: 'firefox-container-5000' }, SETTINGS), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: 'firefox-container-5001', host: `custom:${EXIT.id}` }, SETTINGS), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: CLOSED }, SETTINGS), { ok: true })
  await w.advance(50)
  assert.deepEqual([meets(w, CLOSED), w.store.containers[CLOSED], w.eval('state.removed.size')], ['nowhere', MARK, 999])

  // the limit is for new removals, stored marks all count
  const over = world({ containers: many(1003) })
  await over.advance(50)
  assert.deepEqual([over.eval('state.removed.size'), meets(over, 'firefox-container-5000'), meets(over, 'firefox-container-6002'), meets(over, 'firefox-container-6003')], [1003, 'nowhere', 'nowhere', 'direct'])
})

test('a mark among the stored assignments is nobody on an exit, and closes neither No container nor Private windows', LIMIT, async () => {
  const EIGHT = 'firefox-container-8'
  const NINE = 'firefox-container-9'
  const ON_PORT = { ...TOR, host: `tor:${PORT.id}`, port: PORT.port }
  // two of them edited by hand, still naming an exit
  const marks = { [CLOSED]: MARK, [EIGHT]: { ...ON_EXIT, gone: true }, [NINE]: { ...ON_PORT, gone: true } }
  const w = world({ containers: { ...marks, [ID]: RELAY }, customExits: [EXIT], torPorts: [PORT], limitWebRTC: false })
  w.identities = [ID]
  w.answer = named
  w.webrtc = { ...OURS }
  w.prediction = { value: false, levelOfControl: 'controlled_by_this_extension' }
  await w.advance(50)
  assert.deepEqual([w.eval('[...state.removed]'), Object.keys(w.eval('state.containers')), w.eval('state.removedOn.size')], [[CLOSED, EIGHT, NINE], [ID], 0])
  assert.deepEqual([w.webrtc, w.prediction], [LOOSE, { value: true, levelOfControl: 'controllable_by_this_extension' }])
  for (const id of [CLOSED, EIGHT, NINE]) assert.equal(meets(w, id), 'nowhere', id)
  const st = await w.message({ cmd: 'getState' }, SETTINGS)
  assert.deepEqual([Object.keys(st.containers), Object.keys(st.names), st.circuits, st.closed], [[ID], [ID], {}, [CLOSED, EIGHT, NINE]])
  assert.deepEqual((await w.message({ cmd: 'getState', tabId: 4 }, POPUP)).closed, [])
  const h = await w.message({ cmd: 'getHardening' })
  assert.deepEqual([h.webRTC.lockedBy, h.prediction.lockedBy, h.heldBy], [[], [], { names: [], stored: false, gone: false }])
  assert.notEqual((await w.message({ cmd: 'setLimitWebRTC', on: false })).ok, false)
  assert.deepEqual(await w.message({ cmd: 'setCheck', target: `custom:${EXIT.id}`, check: 'mullvad' }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'customSave', exit: { id: EXIT.id, label: 'renamed', host: EXIT.host, port: 1081 } }), { ok: true, id: EXIT.id })
  assert.deepEqual(await w.message({ cmd: 'setCheck', target: `tor:${PORT.id}`, check: 'torproject' }), { ok: true })
  await w.advance(50)
  assert.deepEqual([w.store.containers[CLOSED], w.store.containers[EIGHT], w.store.containers[NINE]], Object.values(marks))
  assert.deepEqual(await w.message({ cmd: 'customDelete', id: EXIT.id }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'removeTorPort', id: PORT.id }), { ok: true })
  assert.deepEqual(await w.message({ cmd: 'setTorEnabled', on: false }), { ok: true })
  for (const id of [CLOSED, EIGHT, NINE]) assert.equal(meets(w, id), 'nowhere', id)

  const odd = world({ containers: { 'firefox-default': MARK, 'firefox-private': MARK, 'firefox-container-x': MARK, [ID]: RELAY } })
  odd.answer = named
  await odd.advance(50)
  assert.deepEqual([odd.eval('state.removed.size'), Object.keys(odd.eval('state.containers')), meets(odd, 'firefox-default'), meets(odd, 'firefox-private')], [0, ['firefox-default', 'firefox-private', 'firefox-container-x', ID], 'nowhere', 'nowhere'])
  assert.deepEqual(Object.keys((await odd.message({ cmd: 'getState' }, SETTINGS)).containers), ['firefox-default', 'firefox-private', 'firefox-container-x', ID])
  for (const cookieStoreId of ['firefox-default', 'firefox-private']) assert.deepEqual(await odd.message({ cmd: 'allowBare', cookieStoreId }, SETTINGS), NOT_THERE)
  assert.deepEqual(await odd.message({ cmd: 'assign', cookieStoreId: 'firefox-default', host: 'mullvad-direct' }, SETTINGS), { ok: true })
  await odd.advance(2000)
  assert.deepEqual([meets(odd, 'firefox-default'), meets(odd, 'firefox-private'), odd.eval('state.removed.size')], [TUNNEL.ip, 'nowhere', 0])
})

test('a tab in a closed container that Firefox lists reads "no exit chosen" on the toolbar, and only Settings is told which ids are closed', LIMIT, async () => {
  const EIGHT = 'firefox-container-8'
  const w = world({ containers: { [CLOSED]: MARK, [EIGHT]: MARK, [OTHER]: RELAY, 'firefox-container-9': ON_EXIT }, customExits: [EXIT] })
  w.identities = [ID, OTHER, CLOSED]
  w.answer = named
  w.tabs = [{ id: 4, cookieStoreId: CLOSED, url: 'https://example.com/' }, { id: 5, cookieStoreId: OTHER, url: 'https://example.org/' }, { id: 6, cookieStoreId: EIGHT, url: 'https://example.net/' }]
  await w.advance(50)
  const before = JSON.stringify(w.store)
  const titles = () => [w.badges[4].title, w.badges[6].title]
  assert.deepEqual([titles(), w.badges[4].text, w.badges[6].text], [[fmt.HELD.badge, fmt.GONE.badge], '!', '!'])
  assert.match(w.badges[5].title, /^Protected: /)
  assert.deepEqual((await w.message({ cmd: 'getState' }, SETTINGS)).closed, [CLOSED, EIGHT])
  const popup = await w.message({ cmd: 'getState', tabId: 5 }, POPUP)
  assert.deepEqual([popup.closed, JSON.stringify(popup).includes(CLOSED)], [[], false])
  assert.deepEqual([(await w.message({ cmd: 'getState', tabId: 4 }, POPUP)).removed, (await w.message({ cmd: 'getState', tabId: 6 }, POPUP)).removed], [true, true])

  w.identities = [ID, OTHER, EIGHT]
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: CLOSED } })
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: EIGHT, name: 'New' } })
  await w.advance(50)
  assert.deepEqual(titles(), [fmt.GONE.badge, fmt.HELD.badge])
  w.badges = {}
  w.listeners.tabUpdated[0](6, {}, { ...w.tabs[2] })
  await w.advance(10)
  assert.equal(w.badges[6].title, fmt.HELD.badge)
  assert.deepEqual([meets(w, CLOSED), meets(w, EIGHT), meets(w, 'firefox-container-9'), JSON.stringify(w.store)], ['nowhere', 'nowhere', EXIT.host, JSON.stringify({ ...JSON.parse(before), madeOn: [EIGHT], kept: { [EIGHT]: by({ ask: ['New'], was: [] }, w.store.nameSalt) }, nameSalt: w.store.nameSalt })])

  // whatever Firefox answers, nothing stored changes
  for (const identities of [null, [], [ID]]) {
    const blind = world(JSON.parse(before))
    blind.identities = identities
    blind.answer = named
    blind.tabs = [{ id: 4, cookieStoreId: CLOSED, url: 'https://example.com/' }]
    await blind.advance(50)
    blind.fire('alarm', { name: 'slow' })
    await blind.message({ cmd: 'settingsOpened' })
    await blind.advance(3_600_000)
    assert.deepEqual([blind.badges[4].title, JSON.stringify(blind.store), meets(blind, 'firefox-container-9')], [fmt.GONE.badge, before, EXIT.host], String(identities))
  }
})

// gives the id to another container, or to none
/** @param {any} w @param {string | null} name null for a removal */
const swap = (w, name) => {
  const { contextualIdentities } = w.ctx.browser
  const listed = w.identities.filter((/** @type {string} */ id) => id !== CLOSED)
  contextualIdentities.query = async () => [...listed.map((/** @type {string} */ id) => ({ cookieStoreId: id, name: id })), ...(name === null ? [] : [{ cookieStoreId: CLOSED, name }])]
  w.fire(name === null ? 'identityRemoved' : 'identityCreated', { contextualIdentity: { cookieStoreId: CLOSED, name } })
}

// madeOn changes with every creation, so it's left out
/** @param {any} w @returns {string} */
const besideNote = w => kept({ ...w, store: { ...w.store, madeOn: undefined, kept: undefined, nameSalt: undefined } })

// runs then() once, while the press waits for its turn, asks about WebRTC
// ('settings') or is still writing
/** @param {any} w @param {string} when @param {() => void} then */
const at = (w, when, then) => {
  const { storage: { local }, privacy: { network: { webRTCIPHandlingPolicy: policy } } } = w.ctx.browser
  const [on, key] = when === 'settings' ? [policy, 'get'] : [local, when === 'written' ? 'set' : 'get']
  const real = on[key]
  on[key] = async (/** @type {any} */ arg) => {
    if (when === 'waiting' && ![arg].flat().includes('containers')) return real(arg)
    on[key] = real
    const out = await real(arg)
    then()
    return out
  }
}

// holds up every write until the returned function is called
/** @param {any} w @returns {() => void} */
const holdQueue = (w) => {
  /** @type {() => void} */
  let release = () => {}
  w.ctx.held = new Promise((resolve) => {
    release = () => resolve(undefined)
  })
  w.eval('serialize(() => held)')
  return release
}

test('a container that gets the number while a press on it is on its way is given nothing by that press and loses nothing', LIMIT, async () => {
  const CHANGED = { ok: false, code: 'changed', error: fmt.CHANGED }
  const PRESSES = [
    ['a custom exit', { cmd: 'assign', host: `custom:${EXIT.id}` }],
    ['the tunnel exit', { cmd: 'assign', host: 'mullvad-direct' }],
    ['a Mullvad server', { cmd: 'assign', host: RELAY.host }],
    ['Tor', { cmd: 'assign', host: 'tor:tor' }],
    ['no exit', { cmd: 'allowBare' }]
  ]
  for (const [what, msg] of /** @type {[string, object][]} */ (PRESSES)) {
    for (const when of what === 'Tor' ? ['waiting', 'settings', 'written'] : ['waiting', 'written']) {
      // CLOSED is the old name too, so only the event tells them apart
      for (const name of ['Bank', CLOSED, null]) {
        const label = `${what}, ${when}, ${name}`
        const w = await withClosed()
        await w.set({ limitWebRTC: false, torNoticeDone: false, recents: [RELAY2.host] })
        w.ctx.stored = STORED
        w.eval('relayMemo = { ts: Date.now(), relays: relaylib.fromCache(stored), offline: [] }')
        w.ctx.browser.dns.resolve = async () => ({ addresses: [RELAY.ip], isTRR: false })
        await w.advance(50)
        const before = kept(w)
        const [stored] = JSON.parse(before)
        const { local } = w.ctx.browser.storage
        const { set } = local
        let writes = 0
        local.set = async (/** @type {Record<string, unknown>} */ items) => {
          if ('containers' in items) writes++
          return set(items)
        }
        at(w, when, () => {
          swap(w, name)
          // or the next read would repair what the press left
          if (when === 'written') w.failReads = 99
        })
        const pressed = w.message({ ...msg, cookieStoreId: CLOSED, name: CLOSED }, SETTINGS)
        const seen = await during(w, CLOSED, pressed)
        const said = when !== 'written' && name === 'Bank' ? CHANGED : NOT_THERE
        assert.deepEqual([[...new Set(seen)], await pressed, JSON.parse(besideNote(w))[0]], [['nowhere'], said, stored], label)
        if (when !== 'written') assert.equal(writes, 0, label)
        w.failReads = 0
        await w.advance(3000)
        assert.deepEqual([meets(w, CLOSED), w.eval('[...state.removed]'), besideNote(w)], ['nowhere', [CLOSED], before], label)
        const next = world(JSON.parse(JSON.stringify(w.store)))
        next.answer = named
        await next.advance(3000)
        assert.equal(meets(next, CLOSED), 'nowhere', label)
      }
    }
  }
})

test('"Remove exit" takes the exit off the container its press named, and off no other that gets the number before it is stored', LIMIT, async () => {
  const onExit = async () => {
    const w = world({ containers: { [CLOSED]: ON_EXIT, [ID]: RELAY }, customExits: [EXIT] })
    w.identities = [ID, OTHER, CLOSED]
    w.answer = named
    await w.advance(50)
    return w
  }
  const press = { cmd: 'unassign', cookieStoreId: CLOSED, gone: false, name: CLOSED }
  for (const sender of [POPUP, SETTINGS]) {
    for (const when of ['waiting', 'written']) {
      for (const name of ['Bank', CLOSED, null]) {
        const label = `${when}, ${name}`
        const w = await onExit()
        const before = kept(w)
        at(w, when, () => swap(w, name))
        const pressed = w.message(press, sender)
        const seen = await during(w, CLOSED, pressed)
        const said = name === null ? { ok: true } : NOT_THERE
        assert.deepEqual(await pressed, said, label)
        await w.advance(50)
        const next = world(JSON.parse(JSON.stringify(w.store)))
        next.answer = named
        await next.advance(50)
        assert.deepEqual([seen.includes('direct'), meets(w, CLOSED), meets(next, CLOSED)], [false, 'nowhere', name === 'Bank' ? EXIT.host : 'nowhere'], label)
        if (name === null) assert.deepEqual(w.store.containers[CLOSED], MARK, label)
        else assert.equal(besideNote(w), before, label)
      }
    }
  }

  // listed at the press, gone by the write
  const lost = await onExit()
  at(lost, 'waiting', () => {
    lost.identities = [ID, OTHER]
  })
  assert.deepEqual(await lost.message(press, SETTINGS), { ok: true })
  assert.deepEqual([meets(lost, CLOSED), lost.store.containers[CLOSED]], ['nowhere', MARK])
  const back = await onExit()
  back.identities = [ID, OTHER]
  at(back, 'waiting', () => {
    back.identities = [ID, OTHER, CLOSED]
  })
  assert.deepEqual(await back.message({ ...press, gone: true, name: 'Deleted container' }, SETTINGS), { ok: false, code: 'listed', error: fmt.LISTED })
  const made = await onExit()
  made.identities = [ID, OTHER]
  at(made, 'waiting', () => swap(made, 'Bank'))
  assert.deepEqual(await made.message({ ...press, gone: true, name: 'Deleted container' }, POPUP), NOT_THERE)
  // a reset sends no event, so only the name gives it away
  const quiet = await onExit()
  at(quiet, 'waiting', () => {
    quiet.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: CLOSED, name: 'Bank' }]
  })
  assert.deepEqual(await quiet.message(press, SETTINGS), { ok: false, code: 'changed', error: fmt.CHANGED })
  const mute = await onExit()
  at(mute, 'waiting', () => {
    mute.identities = null
  })
  assert.deepEqual(await mute.message(press, SETTINGS), NOT_SAID)
  for (const w of [back, quiet, mute]) assert.deepEqual([meets(w, CLOSED), w.store.containers[CLOSED]], [EXIT.host, ON_EXIT])
  assert.deepEqual([meets(made, CLOSED), made.store.containers[CLOSED]], ['nowhere', ON_EXIT])
})

test('either look at Firefox\'s list that lacks the container has "Remove exit" close its number, and a container made while that is written is not given the exit back', LIMIT, async () => {
  const press = { cmd: 'unassign', cookieStoreId: CLOSED, gone: false, name: CLOSED, host: ON_EXIT.host }
  for (const what of ['back at the second look', 'created during the write']) {
    const w = world({ containers: { [CLOSED]: ON_EXIT }, customExits: [EXIT] })
    w.identities = [ID, OTHER]
    await w.advance(50)
    if (what === 'created during the write') {
      at(w, 'written', () => {
        swap(w, 'Bank')
        w.failReads = 99
      })
    } else {
      at(w, 'waiting', () => {
        w.identities = [ID, OTHER, CLOSED]
      })
    }
    const pressed = w.message(press, SETTINGS)
    assert.deepEqual([(await during(w, CLOSED, pressed)).includes('direct'), await pressed, w.store.containers[CLOSED]], [false, { ok: true }, MARK], what)
    w.failReads = 0
    await w.advance(3000)
    assert.deepEqual([meets(w, CLOSED), w.store.containers[CLOSED]], ['nowhere', MARK], what)
  }
})

test('a press whose second look Firefox never answers is refused after a while, changes nothing, and holds up no other change for good', LIMIT, async () => {
  for (const msg of [{ cmd: 'unassign', cookieStoreId: ID }, { cmd: 'allowBare' }, { cmd: 'assign', host: `custom:${EXIT.id}` }, { cmd: 'assign', host: 'tor:tor' }]) {
    const label = `${msg.cmd} ${msg.host}`
    const w = await withClosed()
    await w.set({ containers: { ...w.store.containers, [OTHER]: ON_EXIT } })
    await w.advance(50)
    const stored = { ...w.store.containers }
    const query = w.ctx.browser.contextualIdentities.query
    let answer = (/** @type {unknown} */ list) => void list
    at(w, 'waiting', () => {
      w.ctx.browser.contextualIdentities.query = () => new Promise((resolve) => {
        answer = resolve
      })
    })
    const id = msg.cookieStoreId || CLOSED
    const met = meets(w, id)
    const pressed = w.message({ cookieStoreId: id, name: id, ...msg }, SETTINGS)
    await w.advance(20)
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: OTHER } })
    const strict = w.message({ cmd: 'setStrict', on: false }, SETTINGS)
    await w.advance(10_000)
    assert.deepEqual([await pressed, await strict, w.eval('state.strict')], [NOT_SAID, { ok: true }, false], label)
    // too late to count
    answer(await query())
    await w.advance(50)
    assert.deepEqual([meets(w, id), meets(w, OTHER), w.store.containers], [met, 'nowhere', { ...stored, [OTHER]: MARK }], label)
  }
})

test('"Allow without an exit" that is overtaken leaves a mark in storage, also where there was none', LIMIT, async () => {
  const w = await withClosed()
  await w.set({ containers: { [ID]: RELAY } })
  await w.advance(50)
  assert.deepEqual([w.store.containers[CLOSED], meets(w, CLOSED)], [undefined, 'nowhere'])
  at(w, 'written', () => swap(w, CLOSED))
  assert.deepEqual(await w.message({ cmd: 'allowBare', cookieStoreId: CLOSED, name: CLOSED }, SETTINGS), NOT_THERE)
  await w.advance(50)
  assert.deepEqual([w.store.containers[CLOSED], meets(w, CLOSED)], [MARK, 'nowhere'])
})

test('one press made on two pages is answered as done on both', LIMIT, async () => {
  for (const [msg, end] of /** @type {[any, string][]} */ ([
    [{ cmd: 'assign', cookieStoreId: CLOSED, host: `custom:${EXIT.id}`, name: CLOSED }, EXIT.host],
    [{ cmd: 'assign', cookieStoreId: CLOSED, host: 'tor:tor', name: CLOSED }, '127.0.0.1'],
    [{ cmd: 'unassign', cookieStoreId: ID, name: ID, host: RELAY.host }, 'direct']
  ])) {
    const w = await withClosed()
    assert.deepEqual(await Promise.all([w.message(msg, SETTINGS), w.message(msg, POPUP)]), [{ ok: true }, { ok: true }], msg.host)
    await w.advance(3000)
    assert.equal(meets(w, msg.cookieStoreId), end, msg.host)
  }
})

test('a press for the container that had the number is refused although a later press names the one that has it now', LIMIT, async () => {
  for (const msg of [{ cmd: 'allowBare' }, { cmd: 'assign', host: `custom:${EXIT.id}` }, { cmd: 'assign', host: 'tor:tor' }]) {
    const w = await withClosed()
    const release = holdQueue(w)
    const first = w.message({ ...msg, cookieStoreId: CLOSED, name: CLOSED }, SETTINGS)
    await w.advance(5)
    swap(w, CLOSED)
    // no such exit, so this one opens nothing
    const second = w.message({ cmd: 'assign', cookieStoreId: CLOSED, host: 'tor:ffffffffffff', name: CLOSED }, SETTINGS)
    await w.advance(5)
    release()
    assert.deepEqual([await first, (await second).ok], [NOT_THERE, false], msg.host || msg.cmd)
    await w.advance(50)
    assert.deepEqual([meets(w, CLOSED), w.store.containers[CLOSED]], ['nowhere', MARK], msg.host || msg.cmd)
  }
})

test('"Remove exit" takes off the exit the page showed, and none that was set since', LIMIT, async () => {
  const OTHER_EXIT = { ok: false, code: 'exit', error: fmt.OTHER_EXIT }
  for (const cookieStoreId of [ID, 'firefox-default', 'firefox-private']) {
    const w = world({ containers: { [cookieStoreId]: RELAY }, customExits: [EXIT] })
    w.answer = named
    await w.advance(50)
    const press = { cmd: 'unassign', cookieStoreId, name: cookieStoreId, host: RELAY.host }
    // the other exit is stored but not read yet when the press gets its turn
    const release = holdQueue(w)
    const given = w.message({ cmd: 'assign', cookieStoreId, host: `custom:${EXIT.id}` }, POPUP)
    await w.advance(5)
    const removal = w.message(press, SETTINGS)
    await w.advance(5)
    release()
    assert.deepEqual([await given, await removal], [{ ok: true }, OTHER_EXIT], cookieStoreId)
    assert.deepEqual(await w.message(press, POPUP), OTHER_EXIT, cookieStoreId)
    await w.advance(50)
    assert.deepEqual([meets(w, cookieStoreId), w.store.containers[cookieStoreId].host], [EXIT.host, ON_EXIT.host], cookieStoreId)
    assert.deepEqual(await w.message({ ...press, host: ON_EXIT.host }, POPUP), { ok: true }, cookieStoreId)
    assert.deepEqual([meets(w, cookieStoreId), w.store.containers], ['direct', {}], cookieStoreId)
    // already taken off on the other page
    assert.deepEqual(await w.message(press, POPUP), { ok: true }, cookieStoreId)
  }
  // unreadable exits must stay removable
  for (const stored of [{}, { provider: 'x' }, { ...ON_EXIT, host: undefined }, { ...ON_EXIT, host: null }, { ...ON_EXIT, host: '' }, { ...ON_EXIT, host: 7 }, { ...ON_EXIT, host: ['x'] }, { ...ON_EXIT, host: { a: 1 } }]) {
    for (const cookieStoreId of [ID, 'firefox-default']) {
      const w = world({ containers: { [cookieStoreId]: stored }, customExits: [EXIT] })
      await w.advance(50)
      const { host } = JSON.parse(JSON.stringify((await w.message({ cmd: 'getState' }, SETTINGS)).containers[cookieStoreId]))
      for (const shown of [host, ON_EXIT.host]) {
        await w.set({ containers: { [cookieStoreId]: stored } })
        await w.advance(50)
        assert.deepEqual([await w.message({ cmd: 'unassign', cookieStoreId, name: cookieStoreId, host: shown }, SETTINGS), w.store.containers], [{ ok: true }, {}], JSON.stringify([stored, shown]))
      }
    }
  }
  // the page had no exit to show
  const w = world({ containers: { [ID]: ON_EXIT }, customExits: [EXIT] })
  await w.advance(50)
  w.eval(`state.containers['${ID}'] = { ...NO_EXIT }`)
  assert.equal((await w.message({ cmd: 'getState' }, SETTINGS)).containers[ID].host, '')
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: ID, name: ID, host: '' }, SETTINGS), { ok: true })
  assert.deepEqual(w.store.containers, {})
})

test('a closed container that a reset brings back with no event reads "no exit chosen" once its tab does something, or within the half minute', LIMIT, async () => {
  for (const how of ['tab', 'alarm']) {
    const w = await withClosed([ID, OTHER])
    assert.equal(w.badges[4].title, fmt.GONE.badge)
    w.identities = [ID, OTHER, CLOSED]
    if (how === 'tab') w.listeners.tabUpdated[0](4, {}, { ...w.tabs[0] })
    else w.fire('alarm', { name: 'tick' })
    await w.advance(20)
    assert.deepEqual([w.badges[4].title, meets(w, CLOSED), w.store.containers[CLOSED]], [fmt.HELD.badge, 'nowhere', MARK], how)
    // Firefox stops answering
    w.identities = null
    for (let i = 0; i < 3; i++) {
      w.fire('alarm', { name: 'tick' })
      await w.advance(30_000)
      assert.equal(w.badges[4].title, fmt.HELD.badge, how)
    }
  }
})

test('a page that sets its title without end in a closed container has Firefox asked for its list every two seconds at most, and the toolbar is right once it stops', LIMIT, async () => {
  const w = await withClosed([ID, OTHER])
  await w.advance(5000)
  let looks = 0
  const query = w.ctx.browser.contextualIdentities.query
  w.ctx.browser.contextualIdentities.query = async () => {
    looks++
    return query()
  }
  const event = () => w.listeners.tabUpdated[0](4, { title: 'x' }, { ...w.tabs[0] })
  for (let i = 0; i < 500; i++) event()
  assert.equal(looks, 1)
  for (let i = 0; i < 500; i++) {
    event()
    await null
  }
  assert.equal(looks, 1)
  for (let ms = 0; ms < 10_000; ms += 100) {
    event()
    await w.advance(100)
  }
  assert.ok(looks >= 3 && looks <= 6, String(looks))
  // the last event lands inside the pause
  await w.advance(2000)
  event()
  await w.advance(100)
  w.identities = [ID, OTHER, CLOSED]
  event()
  await w.advance(100)
  assert.equal(w.badges[4].title, fmt.GONE.badge)
  await w.advance(2000)
  assert.equal(w.badges[4].title, fmt.HELD.badge)
  await w.advance(5000)
  const quiet = looks
  await w.advance(60_000)
  assert.equal(looks, quiet)
})

test('a look for the toolbar title that answers late is put right by the next, and one that never answers does not end the looking', LIMIT, async () => {
  const event = (/** @type {any} */ w) => w.listeners.tabUpdated[0](4, { title: 'x' }, { ...w.tabs[0] })
  /** @param {any} w */
  const hold = (w) => {
    const query = w.ctx.browser.contextualIdentities.query
    /** @type {() => void} */
    let release = () => {}
    w.ctx.browser.contextualIdentities.query = async () => {
      w.ctx.browser.contextualIdentities.query = query
      const old = await query()
      await new Promise((resolve) => {
        release = () => resolve(undefined)
      })
      return old
    }
    return () => release()
  }
  const made = await withClosed([ID, OTHER])
  let release = hold(made)
  event(made)
  await made.advance(20)
  made.identities = [ID, OTHER, CLOSED]
  made.fire('identityCreated', { contextualIdentity: { cookieStoreId: CLOSED, name: 'New' } })
  release()
  await made.advance(5000)
  assert.equal(made.badges[4].title, fmt.HELD.badge)

  const gone = await withClosed([ID, OTHER])
  release = hold(gone)
  gone.identities = [ID, OTHER, CLOSED]
  event(gone)
  await gone.advance(20)
  gone.identities = [ID, OTHER]
  gone.fire('identityRemoved', { contextualIdentity: { cookieStoreId: CLOSED } })
  release()
  await gone.advance(5000)
  assert.equal(gone.badges[4].title, fmt.GONE.badge)

  const mute = await withClosed([ID, OTHER])
  hold(mute)
  event(mute)
  mute.identities = [ID, OTHER, CLOSED]
  await mute.advance(20)
  event(mute)
  await mute.advance(10_000)
  assert.equal(mute.badges[4].title, fmt.HELD.badge)
})

test('a title look that throws in its own turn does not end the looking', LIMIT, async () => {
  const w = await withClosed([ID, OTHER])
  const query = w.ctx.browser.contextualIdentities.query
  w.ctx.browser.contextualIdentities.query = () => {
    throw new Error('no such call')
  }
  w.fire('alarm', { name: 'tick' })
  await w.advance(5000)
  w.ctx.browser.contextualIdentities.query = query
  w.identities = [ID, OTHER, CLOSED]
  w.fire('alarm', { name: 'tick' })
  await w.advance(50)
  assert.equal(w.badges[4].title, fmt.HELD.badge)
})

test('the pages are told of a closed number whose mark is not stored, until it is', LIMIT, async () => {
  const w = world({ containers: { [CLOSED]: ON_EXIT, [ID]: RELAY }, customExits: [EXIT] })
  w.identities = [ID, OTHER]
  w.answer = named
  w.tabs = [{ id: 4, cookieStoreId: CLOSED, url: 'https://example.com/' }, { id: 5, cookieStoreId: ID, url: 'https://example.org/' }]
  await w.advance(50)
  const told = async () => [(await w.message({ cmd: 'getState' }, SETTINGS)).unsaved, (await w.message({ cmd: 'getState', tabId: 4 }, POPUP)).unsaved, (await w.message({ cmd: 'getState', tabId: 5 }, POPUP)).unsaved]
  assert.deepEqual(await told(), [[], [], []])
  const set = w.ctx.browser.storage.local.set
  w.ctx.browser.storage.local.set = async () => {
    throw new Error('disk full')
  }
  await w.message({ cmd: 'unassign', cookieStoreId: CLOSED, gone: true }, SETTINGS).catch(() => null)
  await w.advance(50)
  assert.deepEqual([await told(), w.store.containers[CLOSED].host], [[[CLOSED], [CLOSED], []], ON_EXIT.host])
  w.ctx.browser.storage.local.set = set
  await w.message({ cmd: 'setStrict', on: false }, SETTINGS)
  await w.advance(50)
  assert.deepEqual([await told(), w.store.containers[CLOSED]], [[[], [], []], MARK])
})

test('a listed container that is called "Deleted container" is still named among those blocked elsewhere', LIMIT, async () => {
  const w = world({ containers: { [CLOSED]: ON_EXIT, 'firefox-container-8': ON_EXIT, [ID]: ON_EXIT, [OTHER]: ON_EXIT }, customExits: [EXIT] })
  w.identities = [ID, OTHER, 'firefox-container-3']
  const get = w.ctx.browser.contextualIdentities.get
  w.ctx.browser.contextualIdentities.get = async (/** @type {string} */ id) => ({ ...await get(id), name: fmt.GONE.name })
  w.tabs = [{ id: 6, cookieStoreId: 'firefox-container-3', url: 'https://example.net/' }]
  await w.advance(50)
  for (const id of [CLOSED, 'firefox-container-8', ID, OTHER]) w.eval(`markHealth('${id}', 'pagesfail', 'NS_ERROR_NET_RESET')`)
  await w.advance(50)
  assert.equal(w.badges[6].title, 'Not protected: no exit set here · blocked elsewhere: Deleted container, Deleted container, Deleted container')
  // a deleted one that Firefox lists again under that name
  w.identities = [ID, OTHER, CLOSED, 'firefox-container-3']
  await w.eval(`containerName('${CLOSED}')`)
  await w.eval('updateAllBadges()')
  await w.advance(50)
  assert.equal(w.badges[6].title.split('Deleted container').length, 5)
})

test('a container made on a number that was seen unlisted is not counted as a deleted one', LIMIT, async () => {
  const DEAD = 'firefox-container-7'
  const DEAD2 = 'firefox-container-8'
  const w = world({ containers: { [DEAD]: ON_EXIT, [DEAD2]: ON_EXIT, [OTHER]: ON_EXIT }, customExits: [EXIT] })
  w.identities = [ID, OTHER]
  w.tabs = [{ id: 6, cookieStoreId: 'firefox-container-3', url: 'https://example.net/' }]
  await w.advance(50)
  assert.deepEqual((await w.message({ cmd: 'getState' })).unlisted, [DEAD, DEAD2])
  w.identities = [ID, OTHER, DEAD]
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: DEAD, name: 'Deleted container' } })
  await w.advance(50)
  assert.deepEqual((await w.message({ cmd: 'getState' })).unlisted, [DEAD2])
  const { get } = w.ctx.browser.contextualIdentities
  w.ctx.browser.contextualIdentities.get = async (/** @type {string} */ id) => id === DEAD ? { cookieStoreId: DEAD, name: 'Deleted container' } : get(id)
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: DEAD, host: ON_EXIT.host }, SETTINGS), { ok: true })
  await w.advance(50)
  assert.deepEqual((await w.message({ cmd: 'getState' })).unlisted, [DEAD2])
  for (const id of [DEAD, DEAD2]) w.eval(`markHealth('${id}', 'pagesfail', 'NS_ERROR_NET_RESET')`)
  await w.advance(50)
  assert.equal(w.badges[6].title, 'Not protected: no exit set here · blocked elsewhere: Deleted container, Deleted container')
})

test('the toolbar title follows a look that found Tor, with no tab event', LIMIT, async () => {
  const w = world({ containers: { [ID]: TOR } })
  w.tabs = [{ id: 5, cookieStoreId: ID, url: 'https://example.org/' }]
  await w.advance(50)
  assert.equal(w.badges[5].title, 'Sent to port 9050')
  w.answer = () => ({ status: 501, statusText: 'Tor is not an HTTP Proxy' })
  const done = w.message({ cmd: 'lookForTor', ports: [9050] })
  await w.advance(400)
  await done
  await w.advance(50)
  assert.equal(w.badges[5].title, 'Sent to Tor, port 9050')
})

test('a title left alone past midnight gets the day of its check', LIMIT, async () => {
  const w = world({ containers: { [ID]: { ...TOR, check: 'torproject' } }, torPorts: [{ id: 'tor', check: 'torproject' }] })
  w.answer = () => ({ status: 200, body: JSON.stringify({ IsTor: true, IP: '185.220.101.34' }) })
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
  await w.advance(2000)
  const today = /^On Tor, port 9050 · address last seen 185\.220\.101\.34 at \S[^·]*$/
  assert.match(w.badges[4].title, today)
  w.fire('alarm', { name: 'tick' })
  await w.advance(50)
  assert.match(w.badges[4].title, today)
  await w.advance(24 * 3_600_000)
  w.fire('alarm', { name: 'tick' })
  await w.advance(50)
  assert.match(w.badges[4].title, /^On Tor, port 9050 · address last seen 185\.220\.101\.34 on \S[^·]* at \S[^·]*$/)
  // once a day, not on every tick
  w.badges[4].title = 'as it was'
  w.fire('alarm', { name: 'tick' })
  await w.advance(50)
  assert.equal(w.badges[4].title, 'as it was')
})

test('a container\'s name is drawn in a refusal and in the notice as the pages draw it', LIMIT, async () => {
  const w = world({ containers: { [ID]: ON_EXIT, [OTHER]: RELAY }, customExits: [EXIT], relayCache: { ts: T0 - HOUR, relays: [{ ...STORED[0], active: false }] } })
  /** @type {any[]} */
  const notices = []
  w.ctx.browser.notifications.create = (/** @type {string} */ _, /** @type {unknown} */ n) => notices.push(n)
  w.ctx.browser.contextualIdentities.get = async (/** @type {string} */ id) => ({ cookieStoreId: id, name: 'safe\u202Egnp.exe' })
  mullvad(w)
  await w.advance(40_000)
  assert.equal((await w.message({ cmd: 'customDelete', id: EXIT.id })).error, 'safegnp.exe uses this exit. Move it to another exit first.')
  assert.match(notices[0].message, /^The server set for "safegnp\.exe" is out of service\./)
  w.tabs = [{ id: 6, cookieStoreId: 'firefox-container-3', url: 'https://example.net/' }]
  w.eval(`markHealth('${ID}', 'pagesfail', 'NS_ERROR_NET_RESET')`)
  await w.eval('updateAllBadges()')
  await w.advance(50)
  assert.match(w.badges[6].title, /blocked elsewhere: safegnp\.exe/)
  await w.set({ containers: { [ID]: TOR } })
  await w.advance(50)
  assert.match((await w.message({ cmd: 'setLimitWebRTC', on: false })).error, /while safegnp\.exe is on Tor\./)
})

const SIX = 'firefox-container-6'
const SPARE = { ...EXIT, id: 'bb12cd34ef56', label: 'spare', host: '203.0.113.9' }
const MADE = { ok: false, code: 'made', error: 'Nothing was changed. Firefox has given out this container\'s number more than once. Restart Firefox, then try again.' }
const HAD = { containers: { [SIX]: ON_EXIT, [OTHER]: ON_EXIT }, customExits: [EXIT, SPARE], nameSalt: SALT }

// starts from what the last session stored. list is id -> name, as Firefox has it
/** @param {any} store @param {Record<string, string>} list @param {boolean} [byFirefox] false when only Bulkhead starts */
const session = async (store, list, byFirefox = true) => {
  const w = world(JSON.parse(JSON.stringify(store)))
  w.ctx.browser.contextualIdentities.query = async () => Object.entries(list).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
  w.answer = named
  if (byFirefox) w.fire('startup')
  await w.advance(50)
  return w
}
/** @param {any} w @param {Record<string, string>} list @param {string} [id] @param {string} [name] */
const make = async (w, list, id = SIX, name = 'New') => {
  list[id] = name
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: id, name } })
  await w.advance(50)
}
/** @param {any} w @param {Record<string, string>} list @param {string} [id] @param {string} [name] */
const drop = async (w, list, id = SIX, name = 'New') => {
  delete list[id]
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: id, name } })
  await w.advance(50)
}
const takeOffNew = { cmd: 'unassign', cookieStoreId: SIX, gone: false, name: 'New' }
const changeNew = { cmd: 'assign', cookieStoreId: SIX, host: `custom:${SPARE.id}`, name: 'New' }
const allowNew = { cmd: 'allowBare', cookieStoreId: SIX, name: 'New' }

for (const reloaded of [false, true]) {
  const after = reloaded ? ', also once Bulkhead has reloaded' : ''

  test(`no press on a container made on the number of one Firefox failed to list sends the old one out or leaves its exit in no record${after}`, LIMIT, async () => {
    for (const [what, msg, sender] of /** @type {[string, object, object][]} */ ([
      ['Remove exit', takeOffNew, SETTINGS],
      ['Remove exit in the popup', { ...takeOffNew, name: undefined }, POPUP],
      ['Change exit', changeNew, SETTINGS],
      ['Change exit in the popup', changeNew, POPUP],
      ['Change exit to Tor', { ...changeNew, host: 'tor:tor' }, SETTINGS],
      ['Remove exit once it is deleted', { ...takeOffNew, gone: true, name: 'Deleted container' }, SETTINGS]
    ])) {
      /** @type {Record<string, string>} */
      const list = { [ID]: 'Personal' }
      let w = await session(HAD, list)
      await make(w, list)
      if (reloaded) w = await session(w.store, list, false)
      if (/deleted/.test(what)) await drop(w, list)
      const out = await w.message(msg, sender)
      await w.advance(50)
      const next = await session(w.store, { [ID]: 'Personal', [OTHER]: 'Work', [SIX]: 'Old' })
      assert.equal(meets(next, OTHER), EXIT.host, what)
      if (/Remove/.test(what)) assert.deepEqual([out, w.store.containers, meets(w, SIX), meets(next, SIX)], [NOT_THERE, HAD.containers, 'nowhere', EXIT.host], what)
      else assert.deepEqual([out, meets(w, SIX), meets(next, SIX), next.store.kept[SIX].was], [{ ok: true }, /Tor/.test(what) ? '127.0.0.1' : SPARE.host, 'nowhere', [ON_EXIT.host]], what)
    }
  })

  test(`deleting a container made on the number of one Firefox failed to list leaves the old one its exit${after}`, LIMIT, async () => {
    /** @type {Record<string, string>} */
    const list = { [ID]: 'Personal' }
    let w = await session(HAD, list)
    await make(w, list)
    if (reloaded) w = await session(w.store, list, false)
    await drop(w, list)
    assert.deepEqual([w.store.containers, meets(w, SIX)], [HAD.containers, 'nowhere'])
    const next = await session(w.store, { [ID]: 'Personal', [SIX]: 'Old' })
    assert.deepEqual([next.store.containers, meets(next, SIX)], [HAD.containers, EXIT.host])
  })
}

test('a used number is let go when Firefox itself starts, and not before', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = {}
  const w = await session(HAD, list)
  assert.equal('madeOn' in w.store, false)
  await make(w, list)
  // onStartup can fire after the container is made
  w.fire('startup')
  await w.advance(50)
  assert.deepEqual([w.store.madeOn, await w.message(allowNew, SETTINGS)], [[SIX], MADE])

  const next = await session(w.store, list)
  assert.deepEqual([next.store.madeOn, await next.message(allowNew, SETTINGS), meets(next, SIX)], [[], { ok: true }, 'direct'])

  const late = await session(w.store, list, false)
  assert.deepEqual([late.store.madeOn, await late.message(allowNew, SETTINGS)], [[SIX], MADE])
  late.fire('startup')
  await late.advance(50)
  assert.deepEqual([late.store.madeOn, await late.message(allowNew, SETTINGS)], [[], { ok: true }])
})

test('a container made before the first read counts only if its number has an exit, and one deleted again by then changes nothing', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = { [SIX]: 'New', [CLOSED]: 'New' }
  const both = world(HAD)
  both.ctx.browser.contextualIdentities.query = async () => Object.entries(list).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
  for (const id of [SIX, CLOSED]) both.fire('identityCreated', { contextualIdentity: { cookieStoreId: id, name: 'New' } })
  both.fire('startup')
  await both.advance(50)
  assert.deepEqual([both.store.madeOn, await both.message(takeOffNew, SETTINGS), meets(both, SIX)], [[SIX], NOT_THERE, 'nowhere'])
  assert.deepEqual([meets(both, CLOSED), Object.keys(both.store.kept)], ['direct', [SIX]])
  // this id had no exit before, so nothing is kept for it
  const fresh = { cookieStoreId: CLOSED }
  assert.deepEqual([await both.message({ ...changeNew, ...fresh, host: `custom:${EXIT.id}` }, SETTINGS), meets(both, CLOSED)], [{ ok: true }, EXIT.host])
  assert.deepEqual([await both.message({ ...changeNew, ...fresh }, SETTINGS), meets(both, CLOSED)], [{ ok: true }, SPARE.host])
  assert.deepEqual([await both.message({ ...takeOffNew, ...fresh }, SETTINGS), meets(both, CLOSED)], [{ ok: true }, 'direct'])

  const brief = world(HAD)
  for (const event of ['identityCreated', 'identityRemoved']) brief.fire(event, { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
  await brief.advance(50)
  assert.deepEqual([brief.store.containers, meets(brief, SIX)], [HAD.containers, 'nowhere'])
})

test('a container made on a blocked number can be given an exit and not be let go without one', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = {}
  const w = await session({ ...HAD, containers: { [SIX]: MARK } }, list)
  await make(w, list)
  assert.deepEqual([await w.message(allowNew, SETTINGS), w.store.containers, meets(w, SIX)], [MADE, { [SIX]: MARK }, 'nowhere'])
  assert.deepEqual([await w.message(changeNew, SETTINGS), meets(w, SIX)], [{ ok: true }, SPARE.host])
  assert.deepEqual([await w.message(takeOffNew, SETTINGS), meets(w, SIX)], [MADE, SPARE.host])

  // the mark is in memory only
  const other = await session({ ...HAD, containers: { [SIX]: MARK, [OTHER]: ON_EXIT } }, {})
  await other.set({ containers: { [OTHER]: ON_EXIT } })
  await other.advance(50)
  await make(other, {})
  const { query } = other.ctx.browser.contextualIdentities
  other.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
  at(other, 'waiting', () => {
    other.ctx.browser.contextualIdentities.query = query
  })
  assert.equal((await other.message(changeNew, SETTINGS)).ok, false)
  other.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
  assert.deepEqual(stands(other), ['nowhere', undefined, undefined])

  const again = await session({ ...HAD, containers: { [SIX]: MARK }, madeOn: [SIX] }, list)
  assert.deepEqual([await again.message(allowNew, SETTINGS), meets(again, SIX)], [{ ok: true }, 'direct'])
})

test('a container made on the number while a press waits its turn stops the press', LIMIT, async () => {
  for (const [msg, keys] of /** @type {[object, string][]} */ ([[takeOffNew, 'containers'], [changeNew, 'recents'], [{ ...changeNew, host: 'tor:tor' }, 'torEnabled']])) {
    /** @type {Record<string, string>} */
    const list = { [SIX]: 'New' }
    const w = await session(HAD, list)
    const { get } = w.ctx.browser.storage.local
    w.ctx.browser.storage.local.get = async (/** @type {string | string[]} */ asked) => {
      if ([asked].flat().includes(keys)) {
        w.ctx.browser.storage.local.get = get
        w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
      }
      return get(asked)
    }
    assert.deepEqual([await w.message(msg, SETTINGS), w.store.containers, meets(w, SIX)], [NOT_THERE, HAD.containers, 'nowhere'], JSON.stringify(msg))
  }
})

test('a removal Firefox reported before the number was used again is still written', LIMIT, async () => {
  const w = await session(HAD, { [SIX]: 'Old' })
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name: 'Old' } })
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
  await w.advance(50)
  assert.deepEqual([w.store.containers[SIX], meets(w, SIX)], [MARK, 'nowhere'])
})

test('used numbers that are stored as something else read as none, and one that cannot be stored still counts', LIMIT, async () => {
  for (const madeOn of [7, 'firefox-container-6', { [SIX]: true }, [null, 6, 'firefox-default', '__proto__', `${SIX}x`]]) {
    const w = await session({ ...HAD, madeOn }, { [SIX]: 'New' }, false)
    assert.deepEqual((await w.message({ cmd: 'getState' }, SETTINGS)).made, [], JSON.stringify(madeOn))
    assert.deepEqual([await w.message(takeOffNew, SETTINGS), meets(w, SIX)], [{ ok: true }, 'direct'], JSON.stringify(madeOn))
  }
  /** @type {Record<string, string>} */
  const list = {}
  const w = await session(HAD, list)
  const { set } = w.ctx.browser.storage.local
  w.ctx.browser.storage.local.set = async () => {
    throw new Error('disk full')
  }
  await make(w, list)
  w.ctx.browser.storage.local.set = set
  assert.deepEqual(['madeOn' in w.store, await w.message(takeOffNew, SETTINGS), meets(w, SIX)], [false, NOT_THERE, 'nowhere'])
  await drop(w, list)
  assert.deepEqual(w.store.containers, HAD.containers)
})

test('Settings is told which numbers were used again, the popup only of its own tab\'s', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = {}
  const w = await session(HAD, list)
  assert.deepEqual((await w.message({ cmd: 'getState' }, SETTINGS)).made, [])
  await make(w, list)
  assert.deepEqual((await w.message({ cmd: 'getState' }, SETTINGS)).made, [SIX])
  w.tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }, { id: 5, cookieStoreId: OTHER, url: 'https://example.com/' }]
  /** @param {number | undefined} tabId */
  const inPopup = async tabId => (await w.message({ cmd: 'getState', tabId }, POPUP)).made
  assert.deepEqual([await inPopup(4), await inPopup(5), await inPopup(undefined)], [[SIX], [], []])
  const blocked = await w.message({ cmd: 'getState' }, { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html`, tab: { id: 4, cookieStoreId: SIX } })
  assert.equal('made' in blocked, false)
})

test('a container on a used number that is deleted while Bulkhead reloads leaves the number its exit', LIMIT, async () => {
  for (const failing of [0, 1]) {
    const w = world({ ...HAD, madeOn: [SIX] })
    w.ctx.browser.contextualIdentities.query = async () => []
    w.failReads = failing
    if (failing) await w.advance(50)
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
    await w.advance(10_000)
    assert.deepEqual([w.store.containers, w.eval('state.ready'), meets(w, SIX)], [HAD.containers, true, EXIT.host], String(failing))
    assert.equal(w.eval('state.removedOn.size'), 0, String(failing))
  }
})

test('a start of Firefox lets a used number go for good even if the first read fails and the start event comes before the next', LIMIT, async () => {
  const w = world({ ...HAD, madeOn: [SIX] })
  w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
  w.failReads = 1
  await w.advance(50)
  assert.equal(w.eval('state.ready'), false)
  w.fire('startup')
  await w.advance(5000)
  assert.deepEqual([w.eval('state.ready'), w.store.madeOn], [true, []])
  const reloaded = await session(w.store, { [SIX]: 'New' }, false)
  assert.deepEqual([await reloaded.message(changeNew, SETTINGS), meets(reloaded, SIX)], [{ ok: true }, SPARE.host])
})

test('a fresh container made while the first read fails does not take the stored used numbers with it', LIMIT, async () => {
  const w = world({ ...HAD, madeOn: [SIX] })
  w.ctx.browser.contextualIdentities.query = async () => [SIX, CLOSED].map(cookieStoreId => ({ cookieStoreId, name: 'New' }))
  w.failReads = 1
  await w.advance(50)
  assert.equal(w.eval('state.ready'), false)
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: CLOSED, name: 'New' } })
  await w.advance(50)
  assert.deepEqual(w.store.madeOn, [SIX])
  await w.advance(5000)
  assert.deepEqual([w.store.madeOn, await w.message(takeOffNew, SETTINGS), w.store.containers], [[SIX], MADE, HAD.containers])
})

test('a container given its first exit before the first good read can change it, and one on a blocked number has to wait for that read', LIMIT, async () => {
  const STARTING = { ok: false, code: 'starting', error: fmt.STARTING.text }
  for (const [containers, first] of /** @type {[object, object][]} */ ([[{}, { ok: true }], [{ [SIX]: MARK }, STARTING]])) {
    const w = world({ ...HAD, containers })
    w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
    w.failReads = 1
    await w.advance(50)
    w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
    assert.deepEqual([w.eval('state.ready'), await w.message({ ...changeNew, host: `custom:${EXIT.id}` }, SETTINGS)], [false, first])
    await w.advance(5000)
    assert.equal(meets(w, SIX), Object.keys(containers).length ? 'nowhere' : EXIT.host)
    assert.deepEqual([await w.message(changeNew, SETTINGS), meets(w, SIX)], [{ ok: true }, SPARE.host])
  }
})

test('once the assignments are reset, the exit chosen for a container on a used number can be changed', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = {}
  const w = await session(HAD, list)
  await make(w, list)
  await w.set({ containers: 'x' })
  await w.advance(50)
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, SETTINGS), { ok: true })
  assert.deepEqual(await w.message({ ...changeNew, host: 'tor:tor' }, SETTINGS), { ok: true })
  assert.deepEqual([await w.message(changeNew, SETTINGS), meets(w, SIX)], [{ ok: true }, SPARE.host])
  assert.deepEqual([await w.message(takeOffNew, SETTINGS), w.store.madeOn], [MADE, [SIX]])
})

test('used numbers that storage did not take are written once it does, and so is their end', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = {}
  /** @param {any} w @param {() => unknown} change */
  const unwritten = async (w, change) => {
    const { local } = w.ctx.browser.storage
    const { set } = local
    local.set = async () => {
      throw new Error('disk full')
    }
    await change()
    await w.advance(50)
    const before = w.store.madeOn
    local.set = set
    await w.advance(60_000)
    return [before, w.store.madeOn]
  }
  const w = await session(HAD, list)
  assert.deepEqual(await unwritten(w, () => make(w, list)), [undefined, [SIX]])
  const next = await session(w.store, list, false)
  assert.deepEqual(await next.message(takeOffNew, SETTINGS), NOT_THERE)
  assert.deepEqual(await unwritten(next, () => next.fire('startup')), [[SIX], []])
})

test('a deleted container whose number is used again stays closed at every later read, also when its mark could not be stored', LIMIT, async () => {
  const w = await session(HAD, { [SIX]: 'New' }, false)
  const { local } = w.ctx.browser.storage
  const { set } = local
  local.set = async (/** @type {Record<string, unknown>} */ items) => {
    if (items.containers) throw new Error('disk full')
    return set(items)
  }
  for (const event of ['identityRemoved', 'identityCreated']) w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
  await w.advance(50)
  assert.deepEqual([w.store.madeOn, w.store.containers[SIX].host, meets(w, SIX)], [[SIX], ON_EXIT.host, 'nowhere'])
  local.set = set
  await w.message({ cmd: 'setStrict', on: false }, SETTINGS)
  await w.advance(50)
  assert.deepEqual([meets(w, SIX), w.store.containers[SIX]], ['nowhere', MARK])
})

test('an exit stored for a used number is refused with the choice for its new container first, or the restart once that one is deleted', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = { [OTHER]: 'Work' }
  const w = await session(HAD, list)
  w.ctx.browser.contextualIdentities.get = async (/** @type {string} */ id) => {
    if (!list[id]) throw new Error(`Invalid contextual identity: ${id}`)
    return { cookieStoreId: id, name: list[id] }
  }
  const refused = async () => (await w.message({ cmd: 'customDelete', id: EXIT.id }, SETTINGS)).error
  await make(w, list)
  assert.equal(await refused(), 'This exit is kept while New is blocked. Choose another exit for New first.')
  await drop(w, list)
  // the picker's names come from these
  assert.equal(SIX in (await w.message({ cmd: 'getState' }, SETTINGS)).containers, false)
  assert.equal(await refused(), 'Work and a deleted container use this exit. Restart Firefox, then move Work to another exit and remove the deleted container\'s exit in the table above.')
})

const LISTS = { [ID]: 'Personal', [OTHER]: 'Work' }
const ALLOWED = { cmd: 'allowBare', cookieStoreId: SIX, name: 'New' }
const ON_SPARE = { ...ON_EXIT, ip: SPARE.host, host: `custom:${SPARE.id}`, label: 'spare' }

/** @param {any} w @param {Record<string, string>} list @param {string} name */
const rename = async (w, list, name) => {
  list[SIX] = name
  w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name } })
  await w.advance(50)
}
// Firefox loses container 6 for a session and gives its number to a new one
/** @param {Record<string, unknown>} [store] @param {string} [name] */
const reusedIn = async (store = HAD, name = 'New') => {
  /** @type {Record<string, string>} */
  const list = { ...LISTS }
  const w = await session(store, list)
  await make(w, list, SIX, name)
  return { w, list }
}
/** @param {any} w @param {string} [name] @param {boolean} [byFirefox] false when only Bulkhead starts */
const restarted = (w, name, byFirefox) => session(w.store, name === undefined ? { ...LISTS } : { ...LISTS, [SIX]: name }, byFirefox)
// the same after a Firefox restart, with the new one still listed
/** @param {Record<string, unknown>} [store] @param {string} [name] */
const keptOn = async (store, name = 'New') => {
  const { w } = await reusedIn(store, name)
  return { w: await restarted(w, name), list: { ...LISTS, [SIX]: name } }
}
/** @param {any} w */
const stands = (w) => {
  // no id is both open and closed, or open over an exit
  assert.deepEqual(w.eval('typeof letGo === "undefined" ? [[], [], []] : [[...letGo].filter(id => removed.has(id) || Object.hasOwn(state.containers, id)), [...onHold].filter(id => !removed.has(id)), [...heldExit.keys()].filter(id => !onHold.has(id))]'), [[], [], []])
  return [meets(w, SIX), w.store.containers[SIX], (w.store.kept || {})[SIX]]
}
/** @param {any} w @returns {string[][]} */
const writes = (w) => {
  const { local } = w.ctx.browser.storage
  const { set } = local
  /** @type {string[][]} */
  const out = []
  local.set = async (/** @type {Record<string, unknown>} */ items) => {
    if ('containers' in items) out.push(Object.keys(items))
    return set(items)
  }
  return out
}

test('a container made on a number that has an exit is blocked until the user chooses, also after a restart, and the old one is back on its exit untouched', LIMIT, async () => {
  for (const [had, host] of /** @type {[any, string][]} */ ([[ON_EXIT, EXIT.host], [TOR, '127.0.0.1']])) {
    const { w } = await reusedIn({ ...HAD, containers: { [SIX]: had, [OTHER]: ON_EXIT } })
    assert.deepEqual(stands(w), ['nowhere', had, by({ ask: ['New'], was: [] })], host)
    assert.deepEqual(w.store.madeOn, [SIX])
    for (const byFirefox of [true, false]) {
      const again = await restarted(w, 'New', byFirefox)
      assert.deepEqual(stands(again), ['nowhere', had, by({ ask: ['New'], was: [] })], host)
      const old = await restarted(w, 'Old', byFirefox)
      assert.deepEqual(stands(old), [host, had, by({ ask: ['New'], was: [] })], host)
      const missing = await restarted(w, undefined, byFirefox)
      assert.deepEqual([stands(missing), Object.keys(missing.eval('state.containers'))], [[host, had, by({ ask: ['New'], was: [] })], [SIX, OTHER]], host)
    }
    assert.equal(meets(w, OTHER), EXIT.host)
  }
})

test('between the creation, its write and the read that follows, no request of the number leaves', LIMIT, async () => {
  for (const containers of [{ [SIX]: ON_EXIT, [OTHER]: ON_EXIT }, { [SIX]: MARK, [OTHER]: ON_EXIT }]) {
    const w = await session({ ...HAD, containers }, { ...LISTS })
    w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
    const strict = w.message({ cmd: 'setStrict', on: false }, SETTINGS)
    assert.deepEqual([...new Set(await during(w, SIX, strict))], ['nowhere'])
    await w.advance(50)
    assert.deepEqual(w.store.containers, containers)
  }
})

test('an exit chosen for a container on a used number is its own, and the old one is blocked with its exit remembered', LIMIT, async () => {
  for (const [host, meet] of [[`custom:${SPARE.id}`, SPARE.host], ['tor:tor', '127.0.0.1']]) {
    const { w } = await reusedIn()
    const pressed = w.message({ ...changeNew, host }, SETTINGS)
    assert.ok((await during(w, SIX, pressed)).every(met => ['nowhere', meet].includes(met)), host)
    assert.deepEqual([await pressed, meets(w, SIX), w.store.containers[SIX].host, w.store.kept[SIX]], [{ ok: true }, meet, host, by({ ask: [], now: 'New', was: [ON_EXIT.host] })])
    assert.equal(meets(await restarted(w, 'New'), SIX), meet)
    assert.equal(meets(await restarted(w, 'New', false), SIX), meet)
    const old = await restarted(w, 'Old')
    assert.deepEqual([meets(old, SIX), old.store.containers[SIX].host, old.store.kept[SIX].was], ['nowhere', host, [ON_EXIT.host]])
    // an unlisted one keeps its exit in force, or it would have no row
    assert.equal(meets(await restarted(w), SIX), meet)
  }
})

test('"Allow without an exit" on a used number holds for the container of that name and no other, also after a restart', LIMIT, async () => {
  const { w: next } = await keptOn()
  const pressed = next.message(ALLOWED, SETTINGS)
  assert.deepEqual([...new Set(await during(next, SIX, pressed))], ['nowhere', 'direct'])
  assert.deepEqual([await pressed, ...stands(next)], [{ ok: true }, 'direct', MARK, by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] })])
  await next.message({ cmd: 'setStrict', on: false }, SETTINGS)
  assert.equal(meets(next, SIX), 'direct')
  for (const [name, meet] of /** @type {[string | undefined, string][]} */ ([['New', 'direct'], ['Old', 'nowhere'], ['new', 'nowhere'], [undefined, 'nowhere']])) {
    for (const byFirefox of [true, false]) assert.equal(meets(await restarted(next, name, byFirefox), SIX), meet, `${name} ${byFirefox}`)
  }
  const later = await restarted(next, 'New')
  assert.deepEqual([await later.message(changeNew, SETTINGS), stands(later)[0], later.store.kept[SIX]], [{ ok: true }, SPARE.host, by({ ask: [], now: 'New', was: [ON_EXIT.host] })])
  assert.deepEqual([await later.message(takeOffNew, POPUP), ...stands(later)], [{ ok: true }, 'direct', MARK, by({ ask: [], now: 'New', bare: 'yes', was: [ON_SPARE.host, ON_EXIT.host] })])
})

test('a container made on a number that was allowed without an exit is blocked, and the leave is not lost for the one that had it', LIMIT, async () => {
  const yes = by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] })
  /** @type {Record<string, string>} */
  const list = { [SIX]: 'New' }
  const w = await session({ ...HAD, containers: { [SIX]: MARK }, kept: { [SIX]: yes } }, list)
  assert.deepEqual(stands(w), ['direct', MARK, yes])
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'Bank' } })
  assert.equal(meets(w, SIX), 'nowhere')
  await w.advance(50)
  assert.deepEqual([...stands(w), w.eval('state.removedOn.size')], ['nowhere', MARK, { ...yes, ask: [hashed('Bank')] }, 0])
  assert.deepEqual([meets(await restarted(w, 'Bank'), SIX), meets(await restarted(w, 'New'), SIX)], ['nowhere', 'direct'])
})

test('an exit, or the leave to have none, is stored in one write with the record of whose it is', LIMIT, async () => {
  for (const msg of [changeNew, { ...changeNew, host: 'tor:tor' }, ALLOWED]) {
    const { w } = await keptOn()
    const sets = writes(w)
    await w.message(msg, SETTINGS)
    await w.advance(50)
    assert.deepEqual([sets.length, sets[0]?.includes('kept')], [1, true], msg.host)
    if (msg === ALLOWED) continue
    await w.message(takeOffNew, SETTINGS)
    assert.deepEqual([sets.length, sets[1]?.includes('kept')], [2, true], msg.host)
  }
})

test('an allowed container that is renamed keeps its answer, and an old one renamed to its name does not get it', LIMIT, async () => {
  const { w, list } = await keptOn()
  await w.message(ALLOWED, SETTINGS)
  await rename(w, list, 'Shop')
  assert.deepEqual([meets(w, SIX), stands(w)[2]?.now], ['direct', hashed('Shop')])
  assert.deepEqual([meets(await restarted(w, 'Shop'), SIX), meets(await restarted(w, 'Old'), SIX)], ['direct', 'nowhere'])

  /** @type {[object, string][]} */
  const answers = [[{ containers: { [SIX]: MARK }, kept: { [SIX]: by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] }) } }, 'direct'], [{ containers: { [SIX]: ON_SPARE }, kept: { [SIX]: by({ ask: [], now: 'New', was: [ON_EXIT.host] }) } }, SPARE.host]]
  for (const [store, meet] of answers) {
    /** @type {Record<string, string>} */
    const names = { [SIX]: 'New' }
    const own = await session({ ...HAD, ...store }, names)
    await rename(own, names, 'Shop')
    assert.deepEqual([meets(own, SIX), own.store.kept[SIX].now, meets(await restarted(own, 'Shop'), SIX), meets(await restarted(own, 'New'), SIX)], [meet, hashed('Shop'), meet, 'nowhere'])

    const others = { [SIX]: 'Old' }
    const old = await session({ ...HAD, ...store }, others)
    assert.equal(meets(old, SIX), 'nowhere')
    await rename(old, others, 'New')
    assert.deepEqual([meets(old, SIX), old.store.kept[SIX].now, meets(await restarted(old, 'New'), SIX)], ['nowhere', null, 'nowhere'])

    // the permission had ended, so a rename can't bring it back
    const lapsed = { [SIX]: 'New' }
    const closed = await session({ ...HAD, containers: { [SIX]: MARK }, kept: { [SIX]: by({ ask: [], now: 'New', was: [] }) } }, lapsed)
    for (const name of ['New', 'Shop']) {
      await rename(closed, lapsed, name)
      assert.deepEqual(stands(closed), ['nowhere', MARK, by({ ask: [], now: 'New', was: [] })], name)
    }

    // a new colour or icon only
    const same = { [SIX]: 'New' }
    const painted = await session({ ...HAD, ...store }, same)
    await rename(painted, same, 'New')
    assert.deepEqual([meets(painted, SIX), meets(await restarted(painted, 'New'), SIX)], [meet, meet])
  }

  // by way of a name nobody has chosen for
  const others = { [SIX]: 'Old' }
  const old = await session({ ...HAD, containers: { [SIX]: MARK }, kept: { [SIX]: by({ ask: ['Bank'], now: 'New', bare: 'yes', was: [ON_EXIT.host] }) } }, others)
  for (const name of ['Bank', 'New']) await rename(old, others, name)
  assert.deepEqual(old.store.kept[SIX], by({ ask: ['New'], now: null, was: [ON_EXIT.host] }))

  // renaming the old one, back on its exit, leaves the other names alone
  const { w: before } = await reusedIn()
  const names = { [SIX]: 'Old' }
  const back = await session(before.store, names)
  for (const name of ['New', 'Shop']) await rename(back, names, name)
  assert.deepEqual(stands(back), [EXIT.host, ON_EXIT, by({ ask: ['New'], was: [] })])

  const unlisted = await session(before.store, {})
  await rename(unlisted, {}, 'Shop')
  assert.deepEqual(stands(unlisted), [EXIT.host, ON_EXIT, by({ ask: ['New'], was: [] })])

  const asked = await reusedIn()
  await rename(asked.w, asked.list, 'Shop')
  assert.deepEqual([asked.w.store.kept[SIX], meets(await restarted(asked.w, 'Shop'), SIX), meets(await restarted(asked.w, 'Old'), SIX)], [by({ ask: ['Shop'], was: [] }), 'nowhere', EXIT.host])
})

test('a container renamed while its choice is being stored is remembered by its new name', LIMIT, async () => {
  for (const [msg, meet] of /** @type {[object, string][]} */ ([[changeNew, SPARE.host], [{ ...changeNew, host: 'tor:tor' }, '127.0.0.1'], [ALLOWED, 'direct']])) {
    const { w, list } = await keptOn()
    at(w, 'written', () => rename(w, list, 'Shop'))
    assert.deepEqual(await w.message(msg, SETTINGS), { ok: true })
    await w.advance(50)
    assert.deepEqual([stands(w)[2]?.now, stands(w)[2]?.ask, meets(w, SIX)], [hashed('Shop'), [], meet])
  }
  // a number with no record yet
  const list = { [SIX]: 'New' }
  const w = await session({ ...HAD, containers: { [SIX]: MARK } }, list)
  at(w, 'written', () => rename(w, list, 'Shop'))
  assert.deepEqual(await w.message(ALLOWED, SETTINGS), { ok: true })
  await w.advance(50)
  assert.deepEqual(stands(w), ['direct', MARK, by({ ask: [], now: 'Shop', bare: 'yes', was: [] })])
})

test('deleting a new container forgets its name and no other, and takes no exit with it', LIMIT, async () => {
  const { w, list } = await reusedIn()
  await drop(w, list)
  assert.deepEqual([...stands(w), w.store.kept], ['nowhere', ON_EXIT, undefined, {}])
  assert.equal(meets(await restarted(w, 'Old'), SIX), EXIT.host)

  // two of one name, with a reset in between
  const twice = await reusedIn()
  await make(twice.w, twice.list)
  assert.deepEqual(twice.w.store.kept[SIX].ask, ['New', 'New'].map(name => hashed(name)))
  await drop(twice.w, twice.list)
  assert.deepEqual([twice.w.store.kept[SIX].ask, meets(await restarted(twice.w, 'New'), SIX)], [[hashed('New')], 'nowhere'])

  // a full list drops the earliest, and a deletion takes none out
  const many = await reusedIn(HAD, 'n0')
  for (let i = 1; i < 9; i++) await make(many.w, many.list, SIX, `n${i}`)
  await drop(many.w, many.list, SIX, 'n8')
  assert.deepEqual(many.w.store.kept[SIX].ask, ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8'].map(name => hashed(name)))

  const unknown = await reusedIn()
  await drop(unknown.w, unknown.list, SIX, 'Else')
  unknown.w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX } })
  await unknown.w.advance(50)
  assert.deepEqual(stands(unknown.w), ['nowhere', ON_EXIT, by({ ask: ['New'], was: [] })])
})

test('deleting a container that was answered for closes its number, keeps its exit by name, and what comes back there is asked about', LIMIT, async () => {
  for (const [msg, was] of /** @type {[object, string[]][]} */ ([[changeNew, [ON_SPARE.host, ON_EXIT.host]], [{ ...changeNew, host: 'tor:tor' }, [TOR.host, ON_EXIT.host]], [ALLOWED, [ON_EXIT.host]]])) {
    for (const reloaded of [false, true]) {
      const { w, list } = await keptOn()
      await w.message(msg, SETTINGS)
      const now = reloaded ? await session(w.store, list, false) : w
      now.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
      assert.deepEqual([meets(now, SIX), now.eval('torLogins.ids().length')], ['nowhere', 0])
      delete (/** @type {Record<string, string>} */ (list))[SIX]
      await now.advance(50)
      assert.deepEqual(stands(now), ['nowhere', MARK, { ask: [], now: null, was }])
      for (const name of ['New', 'Old', undefined]) assert.equal(meets(await restarted(now, name), SIX), 'nowhere', name)
    }
  }
  const { w } = await reusedIn()
  const old = await restarted(w, 'Old')
  await drop(old, {}, SIX, 'Old')
  assert.deepEqual(stands(old), ['nowhere', MARK, by({ ask: ['New'], now: null, was: [ON_EXIT.host] })])
})

test('"Remove exit" on a deleted container\'s row leaves its exit on record, and "Allow" for a new one there does not free the old one', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = { ...LISTS }
  const w = await session(HAD, list)
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: SIX, gone: true, name: 'Deleted container', host: ON_EXIT.host }, SETTINGS), { ok: true })
  await w.advance(50)
  assert.deepEqual(stands(w), ['nowhere', MARK, { ask: [], now: null, was: [ON_EXIT.host] }])
  await make(w, list)
  assert.deepEqual([await w.message(ALLOWED, SETTINGS), meets(w, SIX)], [MADE, 'nowhere'])
  const next = await restarted(w, 'New')
  assert.deepEqual([await next.message(ALLOWED, SETTINGS), meets(next, SIX)], [{ ok: true }, 'direct'])
  for (const from of [w, next]) {
    const old = await restarted(from, 'Old')
    assert.deepEqual([meets(old, SIX), old.store.kept[SIX].was], ['nowhere', [ON_EXIT.host]])
  }
})

test('a record never opens a number by itself: without a stored entry, without the record, or with one that says something else it is closed', LIMIT, async () => {
  const yes = by({ ask: [], now: 'New', bare: 'yes', was: [] })
  /** @type {[string, any, any, string][]} */
  const rows = [
    ['allowed', MARK, yes, 'direct'],
    ['no entry', undefined, yes, 'nowhere'],
    ['no entry and no answer', undefined, by({ ask: ['Else'], was: [] }), 'nowhere'],
    ['no record, as another version leaves it', MARK, undefined, 'nowhere'],
    ['an exit another version stored', ON_SPARE, yes, SPARE.host],
    ['a word it does not know', MARK, { ...yes, bare: 'said' }, 'nowhere'],
    ['no word', MARK, by({ ask: [], now: 'New', was: [] }), 'nowhere'],
    ['asked about', MARK, { ...yes, ask: [hashed('New')] }, 'nowhere'],
    ['asked about, with an exit', ON_EXIT, by({ ask: ['New'], now: 'New', was: [] }), 'nowhere'],
    ['deleted', MARK, { ...yes, now: null }, 'nowhere'],
    ['another name', MARK, { ...yes, now: hashed('new') }, 'nowhere'],
    ['another name, with an exit', ON_EXIT, by({ ask: [], now: 'new', was: [] }), 'nowhere']
  ]
  for (const [what, entry, record, meet] of rows) {
    const store = { ...HAD, containers: { [OTHER]: ON_EXIT, ...(entry ? { [SIX]: entry } : {}) }, ...(record ? { kept: { [SIX]: record } } : {}) }
    const w = await session(store, { [SIX]: 'New' })
    assert.equal(meets(w, SIX), meet, what)
    await w.message({ cmd: 'setStrict', on: false }, SETTINGS)
    assert.deepEqual([meets(w, SIX), w.store.containers], [meet, store.containers], what)
    if (meet === 'nowhere') assert.deepEqual([await w.message(ALLOWED, SETTINGS), meets(w, SIX), w.store.containers[SIX]], [{ ok: true }, 'direct', MARK], what)
  }
  const w = await session({ ...HAD, containers: { [SIX]: MARK, [OTHER]: ON_EXIT }, kept: { [SIX]: yes } }, { [SIX]: 'New' })
  assert.equal(meets(w, SIX), 'direct')
  await w.set({ containers: { [OTHER]: ON_EXIT } })
  await w.advance(50)
  assert.equal(stands(w)[0], 'nowhere')
  const odd = world({ ...HAD, kept: { [SIX]: by({ ask: ['New'], was: [] }) } })
  odd.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 7 }]
  await odd.advance(50)
  assert.deepEqual(stands(odd).slice(0, 2), ['nowhere', ON_EXIT])
})

test('records that are stored as something else match no container, and open nothing', LIMIT, async () => {
  const yes = by({ ask: [], now: 'New', bare: 'yes', was: [] })
  for (const kept of [7, 'x', [yes], null, { [`${SIX}x`]: yes, 'firefox-default': yes }]) {
    const w = await session({ ...HAD, containers: { [SIX]: MARK, [OTHER]: ON_EXIT }, kept }, { [SIX]: 'New' })
    assert.deepEqual([meets(w, SIX), meets(w, OTHER), meets(w, 'firefox-default')], ['nowhere', EXIT.host, 'direct'], JSON.stringify(kept))
  }
  for (const record of [null, 7, 'x', [], {}, { ...yes, ask: hashed('Else') }, { ...yes, ask: [7] }, { ...yes, was: null }, { ...yes, now: 7 }, { ...yes, now: [hashed('New')] }, { ...yes, now: 'New' }, { ...yes, ask: ['Else'] }, { ...yes, now: hashed('New').slice(1) }, { ...yes, now: hashed('New').toUpperCase() }, { ...yes, bare: true }, { ...yes, was: [7] }, { ask: [], was: [] }, by({ ask: ['New'], was: [7] }),
    ...['New', hashed('New').slice(1), `${hashed('New')}0`, hashed('New').toUpperCase(), [hashed('New')]].map(x => ({ ask: [x], was: [] }))]) {
    for (const entry of [MARK, ON_EXIT]) {
      const w = await session({ ...HAD, containers: { [SIX]: entry }, kept: { [SIX]: record } }, { [SIX]: 'New' })
      assert.deepEqual([meets(w, SIX), w.store.containers[SIX], w.eval('state.ready')], ['nowhere', entry, true], JSON.stringify(record))
    }
  }
})

test('names are compared as Firefox lists them, whatever is in them', LIMIT, async () => {
  for (const name of ['\u05E2\u05D1\u05D5\u05D3\u05D4', 'Wo\u202Erk', '__proto__', 'constructor', '', ' New ']) {
    const { w } = await reusedIn(HAD, name)
    assert.equal(meets(await restarted(w, name), SIX), 'nowhere', name)
    const press = { ...ALLOWED, name: fmt.shown(name) }
    const next = await restarted(w, name)
    assert.deepEqual([meets(next, SIX), await next.message(press, SETTINGS)], ['nowhere', { ok: true }], name)
    assert.deepEqual([meets(await restarted(next, name), SIX), meets(await restarted(next, `${name}.`), SIX)], ['direct', 'nowhere'], name)
  }
  const long = 'x'.repeat(10_000)
  const { w } = await reusedIn(HAD, long)
  assert.equal(meets(await restarted(w, long), SIX), 'nowhere')
  const next = await restarted(w, long)
  assert.deepEqual([await next.message({ ...ALLOWED, name: long }, SETTINGS), meets(next, SIX), JSON.stringify(next.store.kept).length < 1000], [{ ok: true }, 'direct', true])
  for (const [name, meet] of [[long, 'direct'], [long.slice(0, 200), 'nowhere'], [`${long}x`, 'nowhere']]) assert.equal(meets(await restarted(next, name), SIX), meet)
})

test('a start at which Firefox gives no list keeps used numbers closed until it does, and then judges them once', LIMIT, async () => {
  const yes = by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] })
  /** @type {[any, any, string, string][]} */
  const rows = [
    [MARK, yes, 'New', 'direct'],
    [MARK, yes, 'Old', 'nowhere'],
    [ON_EXIT, by({ ask: ['New'], was: [] }), 'Old', EXIT.host],
    [ON_EXIT, by({ ask: ['New'], was: [] }), 'New', 'nowhere'],
    [ON_SPARE, by({ ask: [], now: 'New', was: [] }), 'New', SPARE.host]
  ]
  for (const [entry, record, name, meet] of rows) {
    for (const how of ['refuses', 'never answers']) {
      for (const asked of [{ cmd: 'settingsOpened' }, { cmd: 'setStrict', on: false }]) {
        const label = `${JSON.stringify(record)} ${name} ${how} ${asked.cmd}`
        const store = { ...HAD, containers: { [SIX]: entry, [OTHER]: ON_EXIT }, kept: { [SIX]: record } }
        const w = world(store)
        w.answer = named
        const refuses = async () => {
          throw new Error('Contextual identities are currently disabled')
        }
        w.ctx.browser.contextualIdentities.query = how === 'refuses' ? refuses : () => new Promise(() => {})
        w.fire('startup')
        await w.advance(900)
        assert.equal(w.eval('state.ready'), how === 'refuses', label)
        await w.advance(200)
        assert.deepEqual([w.eval('state.ready'), meets(w, SIX), meets(w, OTHER)], [true, 'nowhere', EXIT.host], label)
        let looks = 0
        w.ctx.browser.contextualIdentities.query = async () => {
          looks++
          return [{ cookieStoreId: SIX, name }]
        }
        await w.message(asked, SETTINGS)
        await w.advance(50)
        assert.deepEqual([meets(w, SIX), w.store.containers, w.store.kept[SIX]], [meet, store.containers, record], label)
        // judged once, a different list changes nothing
        w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
        await w.message({ cmd: 'setAllowLocal', on: true }, SETTINGS)
        await w.advance(50)
        assert.deepEqual([stands(w)[0], looks > 0], [meet, true], label)
      }
    }
  }
  const early = world({ ...HAD, containers: { [SIX]: MARK }, kept: { [SIX]: yes } })
  early.ctx.browser.contextualIdentities.query = async () => null
  await early.advance(50)
  early.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
  assert.deepEqual(await early.message(ALLOWED, SETTINGS), { ok: true })
  await early.message({ cmd: 'setStrict', on: false }, SETTINGS)
  assert.equal(stands(early)[0], 'direct')

  // no records, no wait
  const plain = world(HAD)
  plain.ctx.browser.contextualIdentities.query = () => new Promise(() => {})
  await plain.advance(50)
  assert.equal(plain.eval('state.ready'), true)
})

test('what Firefox reports while the first list is on its way is not undone by that list', LIMIT, async () => {
  const yes = by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] })
  const store = { ...HAD, containers: { [SIX]: MARK, [OTHER]: ON_EXIT }, kept: { [SIX]: yes } }
  for (const [event, name, end] of /** @type {[string, string, any][]} */ ([
    ['identityCreated', 'New', { ...yes, ask: [hashed('New')] }],
    ['identityRemoved', 'New', { ask: [], now: null, was: [ON_EXIT.host] }],
    // may be another container renamed to it, so the permission ends
    ['identityUpdated', 'New', by({ ask: [], now: 'New', was: [ON_EXIT.host] })]
  ])) {
    for (const taken of [false, true]) {
      const w = world(store)
      w.answer = named
      if (taken) {
        w.ctx.browser.contextualIdentities.query = async () => ({})
        await w.advance(50)
        assert.equal(w.eval('state.ready'), true)
      }
      /** @type {(list: unknown) => void} */
      let answer = () => {}
      w.ctx.browser.contextualIdentities.query = () => new Promise((resolve) => {
        answer = resolve
      })
      if (taken) w.message({ cmd: 'settingsOpened' }, SETTINGS)
      await w.advance(50)
      w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name } })
      w.ctx.browser.contextualIdentities.query = async () => []
      answer([{ cookieStoreId: SIX, name: 'New' }])
      await w.advance(50)
      assert.deepEqual([w.eval('state.ready'), ...stands(w)], [true, 'nowhere', MARK, end], `${event} ${taken}`)
    }
  }
  const w = world(store)
  /** @type {(list: unknown) => void} */
  let answer = () => {}
  w.ctx.browser.contextualIdentities.query = () => new Promise((resolve) => {
    answer = resolve
  })
  await w.advance(50)
  w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name: 'Shop' } })
  answer([{ cookieStoreId: SIX, name: 'New' }])
  await w.advance(50)
  assert.deepEqual(stands(w), ['direct', MARK, { ...yes, now: hashed('Shop') }])
  const gone = world({ ...HAD, containers: { [SIX]: ON_SPARE }, kept: { [SIX]: by({ ask: [], now: 'New', was: [ON_EXIT.host] }) } })
  gone.ctx.browser.contextualIdentities.query = async () => null
  await gone.advance(50)
  gone.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
  await gone.advance(50)
  assert.deepEqual(stands(gone), ['nowhere', MARK, { ask: [], now: null, was: [ON_SPARE.host, ON_EXIT.host] }])
})

test('containers made, deleted or renamed before the first read are taken for what their names say', LIMIT, async () => {
  const early = async (/** @type {any} */ store, /** @type {[string, string][]} */ events, /** @type {string | undefined} */ name) => {
    const w = world({ ...HAD, ...store })
    w.answer = named
    w.ctx.browser.contextualIdentities.query = async () => name === undefined ? [] : [{ cookieStoreId: SIX, name }]
    for (const [event, called] of events) w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name: called } })
    await w.advance(50)
    return w
  }
  const made = await early({}, [['identityCreated', 'New']], 'New')
  assert.deepEqual([...stands(made), made.store.madeOn], ['nowhere', ON_EXIT, by({ ask: ['New'], was: [] }), [SIX]])
  const brief = await early({}, [['identityCreated', 'New'], ['identityRemoved', 'New']], undefined)
  assert.deepEqual(stands(brief), ['nowhere', ON_EXIT, undefined])
  assert.equal(meets(await restarted(brief, 'Old'), SIX), EXIT.host)

  const asked = { kept: { [SIX]: by({ ask: ['New'], was: [] }) } }
  const gone = await early(asked, [['identityRemoved', 'New']], undefined)
  assert.deepEqual(stands(gone), ['nowhere', ON_EXIT, undefined])
  // another name than the new one's, so it was the old one
  const old = await early(asked, [['identityRemoved', 'Old']], undefined)
  assert.deepEqual(stands(old), ['nowhere', MARK, by({ ask: ['New'], now: null, was: [ON_EXIT.host] })])
  const answered = { containers: { [SIX]: ON_SPARE }, kept: { [SIX]: by({ ask: [], now: 'New', was: [ON_EXIT.host] }) } }
  assert.deepEqual(stands(await early(answered, [['identityRemoved', 'New']], undefined)), ['nowhere', MARK, { ask: [], now: null, was: [ON_SPARE.host, ON_EXIT.host] }])
  assert.deepEqual(stands(await early(answered, [['identityRemoved', 'Old']], undefined)), ['nowhere', ON_SPARE, answered.kept[SIX]])
  assert.deepEqual(stands(await early(answered, [['identityRemoved', 'New'], ['identityCreated', 'New']], 'New')), ['nowhere', MARK, by({ ask: ['New'], now: null, was: [ON_SPARE.host, ON_EXIT.host] })])
  assert.deepEqual(stands(await early({}, [['identityRemoved', 'Old'], ['identityCreated', 'New']], 'New')).slice(0, 2), ['nowhere', MARK])
  const blocked = { containers: { [SIX]: MARK }, ...asked }
  assert.deepEqual(stands(await early(blocked, [['identityRemoved', 'Old']], undefined)), ['nowhere', MARK, asked.kept[SIX]])
  assert.deepEqual(stands(await early({ containers: {}, ...asked }, [['identityCreated', 'Bank']], 'Bank')), ['nowhere', undefined, by({ ask: ['New', 'Bank'], was: [] })])
  // its old name is unknown, so it may be the new one
  assert.deepEqual(stands(await early(asked, [['identityUpdated', 'Older']], 'Older')), ['nowhere', ON_EXIT, by({ ask: ['New', 'Older'], was: [] })])
})

test('a press before the first read is refused on a number that was used before', LIMIT, async () => {
  const STARTING = { ok: false, code: 'starting', error: fmt.STARTING.text }
  const yes = by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] })
  for (const [what, store] of /** @type {[string, any][]} */ ([
    ['a record', { containers: { [SIX]: ON_EXIT }, kept: { [SIX]: yes } }],
    ['a mark', { containers: { [SIX]: MARK } }],
    ['noted', { containers: { [SIX]: ON_EXIT }, madeOn: [SIX] }]
  ])) {
    for (const msg of [changeNew, { ...changeNew, host: 'tor:tor' }, takeOffNew]) {
      const w = world({ ...HAD, ...store })
      w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
      w.failReads = 1
      await w.advance(50)
      assert.deepEqual([w.eval('state.ready'), await w.message(msg, SETTINGS), w.store.containers], [false, STARTING, store.containers], `${what} ${msg.cmd}`)
    }
  }
  for (const [event, containers, msg, out] of /** @type {[string, object, object, object][]} */ ([['identityCreated', { [SIX]: ON_EXIT }, takeOffNew, STARTING], ['identityRemoved', { [SIX]: MARK }, ALLOWED, NOT_THERE]])) {
    const w = world({ ...HAD, containers })
    w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
    w.failReads = 1
    await w.advance(50)
    w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
    await w.advance(50)
    assert.deepEqual([w.eval('state.ready'), await w.message(msg, SETTINGS), w.store.containers], [false, out, containers], event)
  }
})

test('a creation that storage did not take still blocks, and is stored once storage takes it', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = { ...LISTS }
  const w = await session(HAD, list)
  const { local } = w.ctx.browser.storage
  const { set } = local
  local.set = async () => {
    throw new Error('disk full')
  }
  await make(w, list)
  assert.deepEqual(stands(w), ['nowhere', ON_EXIT, undefined])
  for (const msg of [changeNew, { ...changeNew, host: 'tor:tor' }]) {
    assert.equal(await w.message(msg, SETTINGS).then(() => 'answered', () => 'failed'), 'failed')
    assert.deepEqual(stands(w), ['nowhere', ON_EXIT, undefined])
  }
  const { w: next } = await keptOn()
  const real = next.ctx.browser.storage.local.set
  next.ctx.browser.storage.local.set = local.set
  assert.equal(await next.message(ALLOWED, SETTINGS).then(() => 'answered', () => 'failed'), 'failed')
  assert.deepEqual(stands(next), ['nowhere', ON_EXIT, by({ ask: ['New'], was: [] })])
  next.ctx.browser.storage.local.set = real
  local.set = set
  await w.advance(6000)
  assert.deepEqual([...stands(w), w.store.madeOn], ['nowhere', ON_EXIT, by({ ask: ['New'], was: [] }), [SIX]])
  const old = await session(HAD, { [SIX]: 'Old' })
  const other = old.ctx.browser.storage.local
  old.ctx.browser.storage.local = { ...other, set: local.set }
  assert.equal(meets(old, SIX), EXIT.host)
})

test('a container that gets a used number while a press there is stored leaves everything as it was, itself noted', LIMIT, async () => {
  for (const [what, msg] of /** @type {[string, any][]} */ ([['a custom exit', changeNew], ['Tor', { ...changeNew, host: 'tor:tor' }], ['no exit', ALLOWED]])) {
    for (const when of ['waiting', 'written']) {
      for (const name of ['Bank', 'New']) {
        const label = `${what} ${when} ${name}`
        const { w, list } = await keptOn()
        const sets = writes(w)
        at(w, when, () => {
          list[SIX] = name
          w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name } })
        })
        const pressed = w.message(msg, SETTINGS)
        const seen = await during(w, SIX, pressed)
        assert.ok(sets.every(keys => keys.includes('kept')), label)
        assert.deepEqual([[...new Set(seen)], (await pressed).ok], [['nowhere'], false], label)
        await w.advance(50)
        assert.deepEqual(stands(w), ['nowhere', ON_EXIT, by({ ask: ['New', name], was: [] })], label)
        assert.equal(meets(await restarted(w, 'Old'), SIX), EXIT.host, label)
      }
    }
  }
  for (const when of ['waiting', 'written']) {
    const { w, list } = await keptOn()
    await w.message(changeNew, SETTINGS)
    at(w, when, () => {
      list[SIX] = 'Bank'
      w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'Bank' } })
    })
    const pressed = w.message(takeOffNew, SETTINGS)
    assert.equal((await during(w, SIX, pressed)).includes('direct'), false, when)
    await w.advance(50)
    assert.deepEqual([(await pressed).ok, ...stands(w)], [false, 'nowhere', ON_SPARE, by({ ask: ['Bank'], now: 'New', was: [ON_EXIT.host] })], when)
  }
})

test('"Remove exit" that finds a new container, or a deletion not yet stored, frees nothing', LIMIT, async () => {
  // made after Firefox drew up the list it answers with
  const w = await session(HAD, { [SIX]: 'New' })
  const { contextualIdentities } = w.ctx.browser
  at(w, 'waiting', () => {
    contextualIdentities.query = async () => {
      w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'Bank' } })
      return []
    }
  })
  assert.deepEqual([await w.message(takeOffNew, SETTINGS), ...stands(w).slice(0, 2)], [NOT_THERE, 'nowhere', ON_EXIT])

  const late = await session(HAD, { [SIX]: 'New' })
  const { local } = late.ctx.browser.storage
  const { set } = local
  local.set = async () => {
    throw new Error('disk full')
  }
  late.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
  await late.advance(50)
  local.set = set
  assert.deepEqual([late.store.containers[SIX], await late.message(takeOffNew, SETTINGS)], [ON_EXIT, { ok: true }])
  assert.deepEqual(stands(late).slice(0, 2), ['nowhere', MARK])
})

test('a new container deleted while a press on it is stored leaves the old one its exit', LIMIT, async () => {
  for (const msg of [changeNew, { ...changeNew, host: 'tor:tor' }, ALLOWED]) {
    const { w, list } = await keptOn()
    at(w, 'written', () => {
      delete (/** @type {Record<string, string>} */ (list))[SIX]
      w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
    })
    assert.equal((await w.message(msg, SETTINGS)).ok, false)
    await w.advance(50)
    assert.deepEqual([...stands(w), meets(await restarted(w, 'Old'), SIX)], ['nowhere', ON_EXIT, undefined, EXIT.host])
  }
})

test('a press on a used number needs Firefox\'s word for who is there', LIMIT, async () => {
  const CHANGED = { ok: false, code: 'changed', error: fmt.CHANGED }
  for (const answered of [false, true]) {
    for (const [msg, sender] of /** @type {[any, object][]} */ ([[changeNew, SETTINGS], [{ ...changeNew, name: undefined }, POPUP], [{ ...changeNew, host: 'tor:tor' }, SETTINGS], [answered ? takeOffNew : ALLOWED, SETTINGS]])) {
      const { w } = await reusedIn()
      if (answered) await w.message({ ...changeNew, host: `custom:${EXIT.id}` }, SETTINGS)
      const before = JSON.stringify(w.store)
      for (const [query, said] of /** @type {[() => Promise<unknown>, object][]} */ ([
        [async () => null, NOT_SAID],
        [async () => [{ cookieStoreId: SIX, name: 'Else' }], CHANGED],
        [async () => [{ cookieStoreId: SIX, name: 7 }], msg.name ? CHANGED : NOT_SAID]
      ])) {
        w.ctx.browser.contextualIdentities.query = query
        if (said !== CHANGED || msg.name) assert.deepEqual([await w.message(msg, sender), JSON.stringify(w.store)], [said, before], `${answered} ${msg.cmd} ${msg.host}`)
      }
      if (msg.cmd !== 'allowBare') assert.deepEqual([await w.message({ ...msg, name: undefined }, POPUP), JSON.stringify(w.store)], [NOT_SAID, before], `${answered} ${msg.cmd} ${msg.host}`)
    }
  }
})

test('"Allow without an exit" is not taken for a container whose name Firefox gives as no text', LIMIT, async () => {
  const { w } = await reusedIn()
  w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 7 }]
  assert.deepEqual([await w.message({ ...ALLOWED, name: '' }, SETTINGS), stands(w)[0]], [NOT_SAID, 'nowhere'])
})

test('exits a number had are remembered four at most, and the first of them always', LIMIT, async () => {
  const more = ['c', 'd', 'e', 'f', '1'].map(x => ({ ...EXIT, id: `${x}`.repeat(12), label: x, host: `198.51.100.${parseInt(x, 16)}` }))
  const { w } = await reusedIn({ ...HAD, customExits: [EXIT, SPARE, ...more] })
  for (const e of [SPARE, ...more, EXIT, SPARE]) assert.deepEqual(await w.message({ ...changeNew, host: `custom:${e.id}` }, SETTINGS), { ok: true })
  const { was } = w.store.kept[SIX]
  assert.deepEqual([was.length, was.at(-1), was[0]], [4, ON_EXIT.host, `custom:${more[4].id}`])
  assert.doesNotMatch(JSON.stringify(w.store.kept), /203\.0|198\.51|1080/)
})

test('a reset empties the records and leaves used numbers closed, and saving the assignments keeps both', LIMIT, async () => {
  const SEVEN = CLOSED
  const store = { ...HAD, containers: { [SIX]: ON_EXIT, [SEVEN]: MARK, [OTHER]: ON_EXIT }, kept: { [SEVEN]: by({ ask: [], now: 'Free', bare: 'yes', was: [] }) } }
  for (const cmd of ['saveAssignments', 'resetAssignments']) {
    /** @type {Record<string, string>} */
    const list = { ...LISTS, [SEVEN]: 'Free' }
    const w = await session(store, list)
    await make(w, list)
    assert.deepEqual([meets(w, SIX), meets(w, SEVEN)], ['nowhere', 'direct'])
    await w.set({ containers: 'x' })
    await w.advance(50)
    const damaged = JSON.stringify(w.store)
    await make(w, list, OTHER, 'Late')
    assert.deepEqual([meets(w, OTHER), JSON.stringify(w.store)], ['nowhere', damaged])
    assert.deepEqual(await w.message({ cmd }, SETTINGS), { ok: true })
    await w.advance(50)
    if (cmd === 'saveAssignments') {
      assert.deepEqual(w.store.containers, { [OTHER]: ON_EXIT, [SEVEN]: MARK, [SIX]: { ...ON_EXIT } })
      assert.deepEqual([meets(w, SIX), meets(w, SEVEN), meets(w, OTHER), w.store.kept, w.store.madeOn], ['nowhere', 'direct', 'nowhere', { ...store.kept, [SIX]: by({ ask: ['New'], was: [] }), [OTHER]: by({ ask: ['Late'], was: [] }) }, [SIX, OTHER]])
      assert.equal(w.store.nameSalt, SALT)
      assert.equal(meets(await restarted(w, 'Old'), OTHER), EXIT.host)
      assert.equal(meets(await restarted(w, 'Old'), SIX), EXIT.host)
    } else {
      assert.deepEqual([w.store.containers, w.store.kept, w.store.madeOn], [{ [SIX]: MARK, [SEVEN]: MARK, [OTHER]: MARK }, {}, [SIX, OTHER]])
      assert.equal(w.store.nameSalt, '')
      assert.deepEqual([meets(w, SIX), meets(w, SEVEN), meets(w, OTHER)], ['nowhere', 'nowhere', 'nowhere'])
      assert.deepEqual([await w.message(ALLOWED, SETTINGS), meets(w, SIX)], [MADE, 'nowhere'])
    }
  }
  const { w: saved } = await reusedIn()
  await saved.message(changeNew, SETTINGS)
  const { kept: records } = JSON.parse(JSON.stringify(saved.store))
  await saved.set({ containers: 'x', kept: 'x', nameSalt: 'x' })
  await saved.advance(50)
  assert.deepEqual(await saved.message({ cmd: 'saveAssignments' }, SETTINGS), { ok: true })
  assert.deepEqual([saved.store.containers[SIX].host, saved.store.kept, saved.store.nameSalt], [ON_SPARE.host, records, SALT])
  for (const [cmd, entry] of /** @type {[string, object][]} */ ([['saveAssignments', ON_EXIT], ['resetAssignments', MARK]])) {
    const again = await restarted((await reusedIn()).w, 'New')
    await again.set({ containers: 'x' })
    await again.advance(50)
    await again.message({ cmd }, SETTINGS)
    await again.advance(50)
    assert.deepEqual(stands(again).slice(0, 2), ['nowhere', entry], cmd)
  }

  // damaged at a start, so nothing is in memory
  const w = await session({ ...store, containers: 'x', madeOn: [SIX] }, { [SEVEN]: 'Free' })
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, SETTINGS), { ok: true })
  assert.deepEqual([w.store.containers, w.store.kept, w.store.madeOn, w.store.nameSalt], [{}, {}, [], ''])
})

test('only Settings is told what a used number had, and no page is told a name or a hash from the record', LIMIT, async () => {
  const { w, list } = await reusedIn(HAD, 'Kept')
  w.ctx.browser.contextualIdentities.get = async () => {
    throw new Error('not listed')
  }
  w.tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }]
  const settings = async (/** @type {any} */ on) => {
    const s = await on.message({ cmd: 'getState' }, SETTINGS)
    return [s.was, s.closed, s.unsaved, s.containers[SIX]]
  }
  const others = async (/** @type {any} */ on) => {
    on.tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }]
    const popup = await on.message({ cmd: 'getState', tabId: 4 }, POPUP)
    const page = await on.message({ cmd: 'getState' }, { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html`, tab: { id: 4, cookieStoreId: SIX } })
    assert.deepEqual([popup.was, popup.unsaved, popup.removed, 'was' in page, page.removed], [{}, [], true, false, true])
    on.eval('names.clear()')
    for (const s of [popup, page, await on.message({ cmd: 'getState' }, SETTINGS)]) assert.doesNotMatch(JSON.stringify(s), /Kept|[0-9a-f]{32}/)
    on.tabs = []
  }
  assert.deepEqual(await settings(w), [{ [SIX]: ['ssh box'] }, [SIX], [], undefined])
  await others(w)
  const next = await session(w.store, list)
  assert.deepEqual(await settings(next), [{ [SIX]: ['ssh box'] }, [SIX], [], undefined])
  await others(next)
  await next.message({ ...ALLOWED, name: 'Kept' }, SETTINGS)
  assert.deepEqual(await settings(next), [{}, [], [], undefined])
  const old = await restarted(next, 'Old')
  assert.deepEqual(await settings(old), [{ [SIX]: ['ssh box'] }, [SIX], [], undefined])
  assert.deepEqual(await old.message({ cmd: 'customDelete', id: EXIT.id }, SETTINGS).then((/** @type {any} */ o) => o.ok), false)
  await old.message({ ...changeNew, cookieStoreId: OTHER, name: undefined }, SETTINGS)
  assert.deepEqual([await old.message({ cmd: 'customDelete', id: EXIT.id }, SETTINGS), (await settings(old))[0]], [{ ok: true }, {}])

  const onTor = await reusedIn({ ...HAD, containers: { [SIX]: TOR } })
  assert.deepEqual((await settings(onTor.w))[0], { [SIX]: ['Tor, port 9050'] })
})

test('an exit stored for a used number is in use until the container there has been answered for', LIMIT, async () => {
  const { w, list } = await reusedIn({ ...HAD, containers: { [SIX]: ON_EXIT } })
  w.ctx.browser.contextualIdentities.get = async (/** @type {string} */ id) => {
    if (!list[id]) throw new Error('not listed')
    return { cookieStoreId: id, name: list[id] }
  }
  const remove = async () => (await w.message({ cmd: 'customDelete', id: EXIT.id }, SETTINGS))
  assert.equal((await remove()).error, 'This exit is kept while New is blocked. Choose another exit for New first.')
  await w.message(changeNew, SETTINGS)
  assert.deepEqual(await remove(), { ok: true })
})

/** @param {any} w */
const holds = async (w) => {
  await w.advance(50)
  return [w.webrtc.value === 'proxy_only', w.prediction.value === false]
}

test('a number blocked with an exit still kept for it holds WebRTC, and prefetching for Tor, across restarts and until that exit goes', LIMIT, async () => {
  for (const [had, tor] of /** @type {[any, boolean][]} */ ([[ON_EXIT, false], [TOR, true]])) {
    const store = { ...HAD, containers: { [SIX]: had } }
    const { w } = await reusedIn(store)
    assert.deepEqual(await holds(w), [true, tor], had.host)
    for (const byFirefox of [false, true]) {
      const next = await restarted(w, 'New', byFirefox)
      assert.deepEqual([meets(next, SIX), next.eval('state.removedOn.size'), await holds(next)], ['nowhere', 0, [true, tor]], `${had.host} ${byFirefox}`)
    }

    const allowed = await restarted(w, 'New')
    assert.deepEqual([await allowed.message(ALLOWED, SETTINGS), await holds(allowed)], [{ ok: true }, [false, false]], had.host)
    assert.deepEqual(await holds(await restarted(allowed, 'New')), [false, false], had.host)

    const chosen = await restarted(w, 'New')
    assert.deepEqual([await chosen.message(changeNew, SETTINGS), await holds(chosen)], [{ ok: true }, [true, false]], had.host)
    // blocked again once the old one is back
    assert.deepEqual(await holds(await restarted(chosen, 'Old')), [true, false], had.host)

    const wiped = await restarted(w, 'New')
    await wiped.set({ containers: 'x' })
    assert.deepEqual([await wiped.message({ cmd: 'resetAssignments' }, SETTINGS), await holds(wiped)], [{ ok: true }, [false, false]], had.host)

    // the switch has no say over Tor
    const off = await session({ ...w.store, limitWebRTC: false }, { [SIX]: 'New' })
    assert.deepEqual([meets(off, SIX), await holds(off)], ['nowhere', [tor, tor]], had.host)

    // deleted before a choice, its exit stays stored until it is removed in Settings
    /** @type {Record<string, string>} */
    const list = { [SIX]: 'New' }
    const dropped = await session(w.store, list)
    await drop(dropped, list)
    assert.deepEqual([dropped.store.kept, await holds(dropped)], [{}, [true, tor]], had.host)
    const row = await restarted(dropped)
    assert.deepEqual(await holds(row), [true, tor], had.host)
    assert.deepEqual(await row.message({ cmd: 'unassign', cookieStoreId: SIX, gone: true, name: 'Deleted container', host: had.host }, SETTINGS), { ok: true })
    assert.deepEqual(await holds(await restarted(row)), [false, false], had.host)
  }
  const mark = await session({ ...HAD, containers: { [SIX]: MARK }, kept: { [SIX]: by({ ask: ['New'], now: null, was: [TOR.host] }) } }, { [SIX]: 'New' })
  assert.deepEqual([meets(mark, SIX), await holds(mark)], ['nowhere', [false, false]])
})

test('a blocked number with Tor kept for it is named as what locks the switches on', LIMIT, async () => {
  const next = await restarted((await reusedIn({ ...HAD, containers: { [SIX]: TOR } })).w, 'New')
  next.ctx.browser.contextualIdentities.get = async (/** @type {string} */ id) => ({ cookieStoreId: id, name: 'New' })
  const { heldBy, webRTC, prediction } = await next.message({ cmd: 'getHardening' }, SETTINGS)
  assert.deepEqual([heldBy.names, heldBy.stored, webRTC.on, webRTC.assigned, webRTC.lockedBy.length > 0, prediction.lockedBy.length > 0], [['New'], false, true, true, true, true])
  assert.equal((await next.message({ cmd: 'setLimitWebRTC', on: false }, SETTINGS)).ok, false)
  await next.message(changeNew, SETTINGS)
  assert.deepEqual((await next.message({ cmd: 'getHardening' }, SETTINGS)).heldBy, { names: [], stored: false, gone: false })
})

test('a container on a used number is blocked also with a thousand numbers closed', LIMIT, async () => {
  const marks = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`firefox-container-${i + 100}`, MARK]))
  const { w } = await reusedIn({ ...HAD, containers: { ...marks, [SIX]: ON_EXIT } })
  assert.deepEqual([...stands(w), w.eval('state.removed.size')], ['nowhere', ON_EXIT, by({ ask: ['New'], was: [] }), 1001])
  assert.deepEqual([await w.message(changeNew, SETTINGS), meets(w, SIX)], [{ ok: true }, SPARE.host])
  await drop(w, {})
  assert.deepEqual([meets(w, SIX), w.store.containers[SIX]], ['nowhere', MARK])
})

test('a profile where no number changed hands stores no record and no salt', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = { ...LISTS, [SIX]: 'Old' }
  const w = await session({ ...HAD, nameSalt: undefined }, list)
  await make(w, list, CLOSED, 'Fresh')
  await w.message({ ...changeNew, cookieStoreId: CLOSED, name: 'Fresh' }, SETTINGS)
  await rename(w, list, 'Older')
  await w.message({ ...takeOffNew, name: 'Older' }, SETTINGS)
  await w.message({ ...takeOffNew, cookieStoreId: CLOSED, name: 'Fresh' }, SETTINGS)
  assert.equal(w.eval('nameSalt'), '')
  assert.deepEqual([w.store.containers, 'kept' in w.store, 'nameSalt' in w.store, 'madeOn' in w.store, meets(w, SIX)], [{ [OTHER]: ON_EXIT }, false, false, false, 'direct'])
  const early = world({ ...HAD, containers: { [OTHER]: ON_EXIT } })
  early.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name: 'Old' } })
  await early.advance(50)
  await make(early, {}, SIX, 'New')
  assert.deepEqual(stands(early), ['nowhere', undefined, undefined])
  assert.equal(meets(await restarted(early, 'New'), SIX), 'direct')
})

test('a second container made on a number that is held since a reload is blocked too, also after the next start', LIMIT, async () => {
  for (const reloaded of [false, true]) {
    const { w: first, list } = await reusedIn()
    const w = reloaded ? await session(first.store, list, false) : first
    await drop(w, list)
    await make(w, list, SIX, 'Second')
    assert.deepEqual(stands(w), ['nowhere', ON_EXIT, by({ ask: ['Second'], was: [] })], String(reloaded))
    for (const byFirefox of [true, false]) assert.equal(meets(await restarted(w, 'Second', byFirefox), SIX), 'nowhere', String(reloaded))
    assert.equal(meets(await restarted(w, 'Old'), SIX), EXIT.host)
  }
})

// a start with no list from Firefox until ff.list is set
/** @param {object} store @param {'refuses' | 'never answers'} how */
const listless = async (store, how) => {
  const w = world({ ...HAD, ...store })
  /** @type {{ list: Record<string, string> | null }} */
  const ff = { list: null }
  w.ctx.browser.contextualIdentities.query = async () => {
    if (ff.list) return Object.entries(ff.list).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
    if (how === 'refuses') throw new Error('Contextual identities are currently disabled')
    return new Promise(() => {})
  }
  w.fire('startup')
  await w.advance(1100)
  assert.deepEqual([w.eval('state.ready'), meets(w, SIX)], [true, 'nowhere'])
  return { w, ff }
}
const CHOSEN = { containers: { [SIX]: ON_SPARE }, kept: { [SIX]: by({ ask: [], now: 'New', was: [ON_EXIT.host] }) } }

test('a used number that waits for Firefox\'s list is judged once the list comes, with nothing opened or pressed', LIMIT, async () => {
  for (const how of /** @type {const} */ (['refuses', 'never answers'])) {
    for (const [name, meet] of [['New', SPARE.host], ['Old', 'nowhere']]) {
      const soon = await listless(CHOSEN, how)
      soon.ff.list = { [SIX]: name }
      await soon.w.advance(8000)
      assert.deepEqual(stands(soon.w), [meet, ON_SPARE, CHOSEN.kept[SIX]], `${how} ${name}`)
    }
    // after the last try only the tick asks
    const late = await listless(CHOSEN, how)
    let asked = 0
    const { query } = late.w.ctx.browser.contextualIdentities
    late.w.ctx.browser.contextualIdentities.query = async () => {
      asked++
      return query()
    }
    await late.w.advance(3_600_000)
    assert.ok(asked < 12, String(asked))
    assert.equal(meets(late.w, SIX), 'nowhere')
    late.ff.list = { [SIX]: 'New' }
    late.w.fire('alarm', { name: 'tick' })
    await late.w.advance(50)
    assert.equal(stands(late.w)[0], SPARE.host, how)
    asked = 0
    late.w.fire('alarm', { name: 'tick' })
    await late.w.advance(50)
    assert.equal(asked, 0)
    const slow = await listless(CHOSEN, 'never answers')
    slow.w.ctx.browser.contextualIdentities.query = () => {
      asked++
      return new Promise(() => {})
    }
    await slow.w.advance(6500)
    for (let i = 0; i < 5; i++) slow.w.fire('alarm', { name: 'tick' })
    await slow.w.advance(50)
    // one of them is the toolbar title's own
    assert.equal(asked, 2)
  }
})

test('a change of colour, a rename and a deletion are taken for what they are while a used number waits for the list', LIMIT, async () => {
  const YES = { containers: { [SIX]: MARK }, kept: { [SIX]: by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] }) } }
  const ASKED = { containers: { [SIX]: ON_EXIT }, kept: { [SIX]: by({ ask: ['New'], was: [] }) } }
  /** @param {any} store @param {string} event @param {string} name @param {string | undefined} before the name in a list Firefox made up before the event, none if it is made up after */
  const after = async (store, event, name, before) => {
    const { w, ff } = await listless(store, 'refuses')
    /** @type {(list: unknown) => void} */
    let answer = () => {}
    if (before) {
      w.ctx.browser.contextualIdentities.query = () => new Promise((resolve) => {
        answer = resolve
      })
      w.fire('alarm', { name: 'tick' })
      await w.advance(2500)
    }
    w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name } })
    ff.list = event === 'identityRemoved' ? {} : { [SIX]: name }
    if (before) answer([{ cookieStoreId: SIX, name: before }])
    await w.advance(8000)
    return stands(w)
  }
  // a new colour or icon only
  for (const before of ['New', undefined]) assert.deepEqual(await after(CHOSEN, 'identityUpdated', 'New', before), [SPARE.host, ON_SPARE, CHOSEN.kept[SIX]], before)
  assert.deepEqual(await after(ASKED, 'identityUpdated', 'New', undefined), ['nowhere', ON_EXIT, ASKED.kept[SIX]])
  // renamed after the list
  assert.deepEqual(await after(CHOSEN, 'identityUpdated', 'Shop', 'New'), [SPARE.host, ON_SPARE, { ...CHOSEN.kept[SIX], now: hashed('Shop') }])
  assert.deepEqual(await after(YES, 'identityUpdated', 'Shop', 'New'), ['direct', MARK, { ...YES.kept[SIX], now: hashed('Shop') }])
  assert.deepEqual(await after(YES, 'identityUpdated', 'New', 'Old'), ['nowhere', MARK, { ask: [], now: null, was: [ON_EXIT.host] }])
  assert.deepEqual(await after(ASKED, 'identityUpdated', 'Shop', 'New'), ['nowhere', ON_EXIT, by({ ask: ['Shop'], was: [] })])
  // renamed before the list, so its old name is unknown
  assert.deepEqual(await after(YES, 'identityUpdated', 'New', undefined), ['nowhere', MARK, by({ ask: [], now: 'New', was: [ON_EXIT.host] })])
  assert.deepEqual(await after(CHOSEN, 'identityUpdated', 'Shop', undefined), ['nowhere', ON_SPARE, CHOSEN.kept[SIX]])
  assert.deepEqual(await after(ASKED, 'identityUpdated', 'Shop', undefined), ['nowhere', ON_EXIT, by({ ask: ['New', 'Shop'], was: [] })])
  assert.deepEqual(await after(ASKED, 'identityRemoved', 'Old', undefined), ['nowhere', MARK, by({ ask: ['New'], now: null, was: [ON_EXIT.host] })])
  assert.deepEqual(await after(ASKED, 'identityRemoved', 'New', undefined), ['nowhere', ON_EXIT, undefined])

  const waiting = await listless(YES, 'refuses')
  waiting.w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
  await waiting.w.advance(50)
  for (const byFirefox of [true, false]) assert.equal(meets(await restarted(waiting.w, 'New', byFirefox), SIX), 'nowhere')

  // the list is from between two renames
  for (const [between, record] of /** @type {[string, object][]} */ ([['Shop', by({ ask: ['New', 'Mall'], was: [] })], ['New', by({ ask: ['Mall'], was: [] })]])) {
    const { w } = await listless(ASKED, 'refuses')
    /** @type {(list: unknown) => void} */
    let answer = () => {}
    w.ctx.browser.contextualIdentities.query = () => new Promise((resolve) => {
      answer = resolve
    })
    w.fire('alarm', { name: 'tick' })
    await w.advance(2500)
    for (const name of ['Shop', 'Mall']) w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name } })
    answer([{ cookieStoreId: SIX, name: between }])
    await w.advance(50)
    assert.deepEqual(stands(w), ['nowhere', ON_EXIT, record], between)
  }

  // renames older than the list don't count
  for (const names of [['New', 'Shop'], ['Shop', 'New', 'Shop']]) {
    const { w, ff } = await listless(CHOSEN, 'refuses')
    for (const name of names) w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name } })
    ff.list = { [SIX]: 'Shop' }
    await w.advance(8000)
    assert.deepEqual(stands(w), ['nowhere', ON_SPARE, CHOSEN.kept[SIX]], String(names))
  }

  // may have been the new one, so the exit stays
  const { w } = await listless(ASKED, 'refuses')
  for (const event of ['identityUpdated', 'identityRemoved']) w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name: 'Shop' } })
  await w.advance(50)
  assert.deepEqual(stands(w), ['nowhere', ON_EXIT, ASKED.kept[SIX]])
})

test('a press on another number before the first read leaves the stored records as they are, and adds its own', LIMIT, async () => {
  const records = { [SIX]: by({ ask: ['New'], was: [] }) }
  const w = world({ ...HAD, containers: { [SIX]: ON_EXIT, [CLOSED]: ON_EXIT }, kept: records })
  w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
  w.failReads = 1
  await w.advance(50)
  at(w, 'written', () => {
    w.failReads = 3
  })
  assert.deepEqual(await w.message({ cmd: 'unassign', cookieStoreId: CLOSED, gone: true, name: 'Deleted container', host: ON_EXIT.host }, SETTINGS), { ok: true })
  assert.deepEqual([w.eval('state.ready'), w.store.kept, w.store.containers[CLOSED]], [false, records, MARK])
  await w.advance(5000)
  assert.deepEqual(stands(w), ['nowhere', ON_EXIT, records[SIX]])
  assert.deepEqual([meets(w, CLOSED), w.store.kept], ['nowhere', { ...records, [CLOSED]: { ask: [], now: null, was: [ON_EXIT.host] } }])
})

test('after a reset a container made in this session is still not let go without an exit before Firefox starts again', LIMIT, async () => {
  for (const atStart of [false, true]) {
    const { w: first, list } = await reusedIn(HAD, 'Old')
    let w = first
    if (atStart) w = await session({ ...first.store, containers: 'x' }, list, false)
    else await w.set({ containers: 'x' })
    await w.advance(50)
    assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, SETTINGS), { ok: true })
    await w.advance(50)
    assert.deepEqual(w.store.madeOn, [SIX])
    // damaged at a start, nothing says which numbers were closed
    if (atStart) continue
    assert.deepEqual([await w.message({ ...ALLOWED, name: 'Old' }, SETTINGS), meets(w, SIX)], [MADE, 'nowhere'])
    assert.equal(meets(await restarted(w, 'Old'), SIX), 'nowhere')
  }
})

test('nothing on a used number goes direct before Firefox has started again, whatever is pressed on its new container', LIMIT, async () => {
  for (const name of ['New', 'Old']) {
    for (const chosen of [false, true]) {
      const { w: first, list } = await reusedIn(HAD, name)
      if (chosen) assert.deepEqual(await first.message({ ...changeNew, name }, SETTINGS), { ok: true })
      let w = first
      const press = { ...(chosen ? takeOffNew : ALLOWED), name }
      // the old container's tabs and workers ask under the same id
      for (const reloaded of [false, true]) {
        if (reloaded) w = await session(w.store, list, false)
        const before = JSON.stringify(w.store)
        const pressed = w.message(press, SETTINGS)
        assert.deepEqual([[...new Set(await during(w, SIX, pressed))], await pressed, JSON.stringify(w.store)], [[chosen ? SPARE.host : 'nowhere'], MADE, before], `${name} ${chosen} ${reloaded}`)
        if (chosen) assert.deepEqual(await w.message({ ...press, name: undefined }, POPUP), MADE)
      }

      const next = await restarted(w, name)
      assert.deepEqual([await next.message(press, SETTINGS), stands(next)[0]], [{ ok: true }, 'direct'])
      assert.equal(meets(await restarted(next, name), SIX), 'direct')
      assert.equal(meets(await restarted(w), SIX), chosen ? SPARE.host : EXIT.host)
      if (name === 'New') assert.equal(meets(await restarted(w, 'Old'), SIX), chosen ? 'nowhere' : EXIT.host)
      else if (!chosen) assert.deepEqual(stands(await restarted(w, 'Old')), ['nowhere', ON_EXIT, by({ ask: ['Old'], was: [] })])
    }
  }
})

const UNSALTED = { containers: HAD.containers, customExits: HAD.customExits }
const YES_NEW = by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] })

test('nothing stored holds a container\'s name, whatever is pressed or reported on a used number, and none stays in memory once it is deleted', LIMIT, async () => {
  const name = 'Zq hunter2'
  /** @type {string[]} */
  const sets = []
  /** @param {any} w */
  const watched = (w) => {
    const { local } = w.ctx.browser.storage
    const { set } = local
    local.set = async (/** @type {object} */ items) => {
      sets.push(JSON.stringify(items))
      return set(items)
    }
    return w
  }
  /** @param {any} w @param {string} what */
  const clean = (w, what) => assert.doesNotMatch(sets.join() + JSON.stringify(w.store), /Zq|hunter2/i, what)
  /** @param {any} w */
  const remembered = w => w.eval('JSON.stringify([kept, [...called], [...renames], early, [...names], [...heldExit]])')

  /** @type {Record<string, string>} */
  const list = { ...LISTS }
  const first = watched(await session(UNSALTED, list))
  await make(first, list, SIX, name)
  clean(first, 'made')
  await rename(first, list, `${name} 2`)
  clean(first, 'renamed')
  assert.deepEqual(await first.message({ ...changeNew, name: `${name} 2` }, SETTINGS), { ok: true })
  await rename(first, list, name)
  clean(first, 'an exit chosen, and renamed')

  const next = watched(await session(first.store, list))
  assert.equal(meets(next, SIX), SPARE.host)
  assert.deepEqual(await next.message({ ...changeNew, host: 'tor:tor', name }, SETTINGS), { ok: true })
  assert.deepEqual(await next.message({ ...takeOffNew, name }, SETTINGS), { ok: true })
  await next.advance(50)
  assert.equal(meets(next, SIX), 'direct')
  clean(next, 'moved to Tor, and its exit removed')
  await make(next, list, SIX, `${name} 3`)
  clean(next, 'made again')
  await next.set({ containers: 'x' })
  await next.advance(50)
  assert.deepEqual(await next.message({ cmd: 'saveAssignments' }, SETTINGS), { ok: true })
  await next.advance(50)
  clean(next, 'saved')
  next.eval(`names.set('${SIX}', '${name} 3')`)
  await drop(next, list, SIX, `${name} 3`)
  clean(next, 'deleted')
  assert.doesNotMatch(remembered(next), /Zq/)
  assert.ok(sets.some(s => s.includes(next.store.nameSalt)))
})

test('the salt is made with the first record, stored in the same write, kept after that, and no two profiles have the same', LIMIT, async () => {
  const salts = []
  for (let i = 0; i < 2; i++) {
    /** @type {Record<string, string>} */
    const list = { ...LISTS }
    const w = await session(UNSALTED, list)
    assert.equal('nameSalt' in w.store, false)
    /** @type {string[][]} */
    const sets = []
    const { local } = w.ctx.browser.storage
    const { set } = local
    local.set = async (/** @type {object} */ items) => {
      sets.push(Object.keys(items))
      return set(items)
    }
    await make(w, list)
    const { nameSalt } = w.store
    assert.match(nameSalt, /^[0-9a-f]{32}$/)
    assert.ok(sets.length > 0 && sets.every(keys => keys.includes('kept') === keys.includes('nameSalt')), JSON.stringify(sets))
    assert.deepEqual(w.store.kept, { [SIX]: by({ ask: ['New'], was: [] }, nameSalt) })
    const next = await restarted(w, 'New')
    /** @type {any[]} */
    const written = []
    const { local: later } = next.ctx.browser.storage
    const { set: put } = later
    later.set = async (/** @type {object} */ items) => {
      written.push(JSON.parse(JSON.stringify(items)))
      return put(items)
    }
    await next.message(ALLOWED, SETTINGS)
    assert.deepEqual(written[0].kept, { [SIX]: by({ ask: [], now: 'New', bare: 'yes', was: [ON_EXIT.host] }, nameSalt) })
    assert.deepEqual([next.store.nameSalt, next.store.kept[SIX].now], [nameSalt, hashed('New', nameSalt)])
    for (const [name, meet] of [['New', 'direct'], ['Old', 'nowhere']]) assert.equal(meets(await restarted(next, name), SIX), meet, name)
    salts.push(nameSalt)
  }
  assert.notEqual(salts[0], salts[1])
})

test('names that differ only in case, in a space at the end or in Unicode form are not taken for each other', LIMIT, async () => {
  const forms = ['Caf\u00E9', 'caf\u00E9', 'Caf\u00E9 ', ' Caf\u00E9', 'Cafe\u0301', 'Cafe\uD800', 'Cafe\uD801', 'Cafe\uFFFD']
  for (const allowed of forms) {
    const w = await session({ ...HAD, containers: { [SIX]: MARK } }, { [SIX]: allowed })
    assert.deepEqual(await w.message({ ...ALLOWED, name: fmt.shown(allowed) }, SETTINGS), { ok: true })
    for (const name of forms) assert.equal(meets(await restarted(w, name), SIX), name === allowed ? 'direct' : 'nowhere', JSON.stringify([allowed, name]))
  }
})

test('without the salt they were made with, records match no container: their numbers are blocked and nothing is opened', LIMIT, async () => {
  /** @type {[object, any][]} */
  const rows = [[MARK, YES_NEW], [ON_SPARE, by({ ask: [], now: 'New', was: [ON_EXIT.host] })], [ON_EXIT, by({ ask: ['New'], was: [] })]]
  for (const salt of [undefined, null, '', 7, 'x', {}, [SALT], 'zz'.repeat(16), SALT.slice(1), `${SALT}0`, SALT.toUpperCase()]) {
    for (const [entry, record] of rows) {
      for (const name of ['New', 'Old']) {
        const what = JSON.stringify([salt, record, name])
        const store = { ...UNSALTED, containers: { [SIX]: entry, [OTHER]: ON_EXIT }, kept: { [SIX]: record }, ...(salt === undefined ? {} : { nameSalt: salt }) }
        const w = await session(store, { ...LISTS, [SIX]: name })
        assert.deepEqual([meets(w, SIX), meets(w, OTHER), w.eval('state.ready'), w.store], ['nowhere', EXIT.host, true, store], what)
      }
    }
  }
  // a valid salt, but not the one the records were made with
  for (const [entry, record] of rows) {
    const w = await session({ ...HAD, containers: { [SIX]: entry }, kept: { [SIX]: record }, nameSalt: '0f'.repeat(16) }, { [SIX]: 'New' })
    assert.equal(meets(w, SIX), entry === ON_EXIT ? EXIT.host : 'nowhere')
  }

  // records from the lost salt must not count under the new one
  const SEVEN = CLOSED
  const w = await session({ ...UNSALTED, containers: { [SIX]: MARK, [SEVEN]: ON_EXIT }, kept: { [SIX]: YES_NEW, [SEVEN]: by({ ask: ['Asked'], was: [SPARE.id] }) } }, { [SIX]: 'New', [SEVEN]: 'Asked' })
  assert.deepEqual([await w.message(ALLOWED, SETTINGS), meets(w, SIX), meets(w, SEVEN)], [{ ok: true }, 'direct', 'nowhere'])
  const { nameSalt, kept: records } = w.store
  assert.match(nameSalt, /^[0-9a-f]{32}$/)
  assert.deepEqual(records, { [SIX]: by({ ...YES_NEW, ask: [], now: 'New' }, nameSalt), [SEVEN]: { ask: [], now: null, was: [SPARE.id] } })
  for (const name of ['Asked', 'Old']) {
    const next = await session(w.store, { [SIX]: 'New', [SEVEN]: name })
    assert.deepEqual([meets(next, SIX), meets(next, SEVEN)], ['direct', 'nowhere'], name)
  }
})

test('a choice is refused while the salt cannot be stored, and nothing of it is', LIMIT, async () => {
  for (const [msg, meet] of /** @type {[any, string][]} */ ([[ALLOWED, 'direct'], [changeNew, SPARE.host], [{ ...changeNew, host: 'tor:tor' }, '127.0.0.1']])) {
    const w = await session({ ...UNSALTED, containers: { [SIX]: MARK } }, { [SIX]: 'New' })
    const { local } = w.ctx.browser.storage
    const { set } = local
    local.set = async (/** @type {object} */ items) => {
      if ('nameSalt' in items) throw new Error('disk full')
      return set(items)
    }
    const before = JSON.stringify(w.store)
    assert.equal(await w.message(msg, SETTINGS).then(() => 'answered', () => 'failed'), 'failed', JSON.stringify(msg))
    await w.advance(50)
    assert.deepEqual([meets(w, SIX), JSON.stringify(w.store)], ['nowhere', before], msg.host)
    local.set = set
    assert.deepEqual([await w.message(msg, SETTINGS), meets(w, SIX), meets(await restarted(w, 'New'), SIX), meets(await restarted(w, 'Old'), SIX)], [{ ok: true }, meet, meet, 'nowhere'], msg.host)
  }
})

test('a reset ends the salt with the records, and the next record has another', LIMIT, async () => {
  const { w, list } = await reusedIn()
  await w.set({ containers: 'x' })
  await w.advance(50)
  assert.deepEqual(await w.message({ cmd: 'resetAssignments' }, SETTINGS), { ok: true })
  assert.deepEqual([w.store.kept, w.store.nameSalt], [{}, ''])
  await make(w, list, SIX, 'Next')
  assert.match(w.store.nameSalt, /^[0-9a-f]{32}$/)
  assert.notEqual(w.store.nameSalt, SALT)
  assert.deepEqual(w.store.kept, { [SIX]: by({ ask: ['Next'], was: [] }, w.store.nameSalt) })
})

test('a choice made before the first read leaves the stored salt in use, and the records made with it count', LIMIT, async () => {
  for (const host of [`custom:${SPARE.id}`, 'tor:tor']) {
    /** @type {Record<string, string>} */
    const list = { [SIX]: 'New' }
    const w = world({ ...HAD, containers: { [SIX]: ON_SPARE }, kept: { [SIX]: by({ ask: [], now: 'New', was: [] }) } })
    w.answer = named
    w.ctx.browser.contextualIdentities.query = async () => Object.entries(list).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
    w.failReads = 1
    await w.advance(50)
    // fails the removal's own read, so the press is the first to see the salt
    w.failReads = 1
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: CLOSED, name: 'Gone' } })
    await w.advance(50)
    list[CLOSED] = 'Back'
    at(w, 'written', () => {
      w.failReads = 3
    })
    assert.deepEqual(await w.message({ ...changeNew, host, cookieStoreId: CLOSED, name: 'Back' }, SETTINGS), { ok: true })
    assert.deepEqual([w.eval('listTaken'), w.eval(`kept['${CLOSED}'].now`)], [false, hashed('Back')])
    await w.advance(5000)
    assert.deepEqual([w.eval('listTaken'), w.store.nameSalt, w.store.kept[SIX]], [true, SALT, by({ ask: [], now: 'New', was: [] })])
    for (const [name, meet] of [['New', SPARE.host], ['Old', 'nowhere']]) assert.equal(meets(await session(w.store, { [SIX]: name }), SIX), meet, name)
  }
})

test('every button on the row and in the popup is live exactly where the background takes the press', LIMIT, async () => {
  const DIRECT = { ...TUNNEL, provider: 'mullvad' }
  const MULLVAD = { ...RELAY, provider: 'mullvad' }
  const own = `custom:${SPARE.id}`
  /** @type {[string, any, (string | null)[], { choose: boolean, remove: boolean, allow: boolean }][]} */
  const states = []
  for (const had of [ON_EXIT, TOR, DIRECT, MULLVAD, MARK]) {
    states.push(
      ['made', had, [], { choose: true, remove: false, allow: false }],
      ['made, reloaded', had, ['reload'], { choose: true, remove: false, allow: false }],
      ['restarted', had, ['restart'], { choose: true, remove: false, allow: true }]
    )
  }
  for (const chosen of [own, 'tor:tor', 'mullvad-direct']) {
    states.push(
      [`${chosen} chosen`, ON_EXIT, [chosen], { choose: true, remove: false, allow: false }],
      [`${chosen} chosen, reloaded`, MARK, [chosen, 'reload'], { choose: true, remove: false, allow: false }],
      [`${chosen} chosen, restarted`, ON_EXIT, [chosen, 'restart'], { choose: true, remove: true, allow: false }],
      [`${chosen} chosen, then not listed`, ON_EXIT, [chosen, 'unlisted'], { choose: false, remove: true, allow: false }]
    )
  }
  states.push(
    ['allowed', ON_EXIT, ['restart', 'allow'], { choose: true, remove: false, allow: false }],
    ['the old one back', ON_EXIT, ['old'], { choose: true, remove: true, allow: false }],
    ['the old one back after a choice', ON_EXIT, [own, 'old'], { choose: true, remove: false, allow: true }],
    ['not listed since a start', ON_EXIT, ['restart', 'unlisted', 'reload'], { choose: false, remove: true, allow: false }]
  )
  for (const [what, had, steps, expected] of states) {
    const at = `${had.host || 'mark'}: ${what}`
    const build = async () => {
      /** @type {Record<string, string>} */
      const list = { ...LISTS }
      let w = await session({ ...HAD, containers: { [SIX]: had, [OTHER]: ON_EXIT } }, list)
      await make(w, list)
      for (const step of steps) {
        if (step === 'reload' || step === 'restart') w = await session(w.store, list, step === 'restart')
        else if (step === 'old') w = await session(w.store, Object.assign(list, { [SIX]: 'Old' }))
        else if (step === 'unlisted') delete list[SIX]
        else if (step === 'allow') assert.deepEqual(await w.message(ALLOWED, SETTINGS), { ok: true }, at)
        else assert.deepEqual(await w.message({ ...changeNew, host: step }, SETTINGS), { ok: true }, at)
        await w.advance(50)
      }
      w.tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }]
      return { w, list }
    }
    for (const sender of [SETTINGS, POPUP]) {
      const { w, list } = await build()
      const st = await w.message({ cmd: 'getState', tabId: sender === POPUP ? 4 : undefined }, sender)
      const c = st.containers[SIX]
      const gone = !(SIX in list)
      const held = !gone && (sender === POPUP ? st.removed : st.closed.includes(SIX))
      const offers = fmt.rowOffers({ set: Boolean(c), held, gone, made: st.made.includes(SIX) })
      assert.deepEqual(offers, expected, at)
      const name = gone ? fmt.GONE.name : list[SIX]
      const other = c && c.host === own ? ON_EXIT.host : own
      for (const [press, msg] of /** @type {['choose' | 'remove' | 'allow', object][]} */ ([
        ['choose', { cmd: 'assign', cookieStoreId: SIX, host: other, name }],
        ['remove', { cmd: 'unassign', cookieStoreId: SIX, gone, name, host: c && c.host }],
        ['allow', { cmd: 'allowBare', cookieStoreId: SIX, name }]
      ])) {
        if (press === 'allow' && sender === POPUP) continue
        const { w: on } = await build()
        const before = JSON.stringify([on.store.containers, on.store.kept, meets(on, SIX)])
        const out = await on.message(msg, sender)
        await on.advance(50)
        const after = JSON.stringify([on.store.containers, on.store.kept, meets(on, SIX)])
        assert.deepEqual([out.ok && after !== before, after === before], [offers[press], !offers[press]], `${at}: ${press} ${JSON.stringify(out)}`)
      }
    }
  }
})

test('"Allow without an exit" is refused and taken alike with "Do not show again" ticked and not', LIMIT, async () => {
  for (const cookieNoteOff of [false, true]) {
    const { w } = await reusedIn({ ...HAD, cookieNoteOff })
    const out = await w.message(ALLOWED, SETTINGS)
    assert.deepEqual([out, fmt.failed('allow', out), meets(w, SIX)], [MADE, fmt.MADE.refusal, 'nowhere'], String(cookieNoteOff))
    const next = await restarted(w, 'New')
    assert.equal((await next.message({ cmd: 'getState' }, SETTINGS)).cookieNoteOff, cookieNoteOff)
    assert.deepEqual([(await next.message({ ...ALLOWED, name: 'Old' }, SETTINGS)).code, meets(next, SIX)], ['changed', 'nowhere'])
    // only Settings has the button
    assert.deepEqual([(await next.message(ALLOWED, POPUP)).ok, meets(next, SIX)], [false, 'nowhere'])
    assert.deepEqual([await next.message(ALLOWED, SETTINGS), meets(next, SIX)], [{ ok: true }, 'direct'])
  }
})

const FORCED = { provider: 'direct' }
const FORCED_CONFIG = { provider: 'direct', ip: '', port: 0, host: '', socksHost: '', city: '', country: '', cc: '' }
const RENAMED = { ok: false, code: 'changed', error: fmt.CHANGED }
/** @param {'only' | 'yes'} [direct] @param {string} [name] @returns {any} */
const chose = (direct = 'only', name = 'Old') => ({ ...by({ ask: [], now: name, was: [] }), direct })
const ENDED = by({ ask: [], now: 'Old', was: [] })
/** @param {'only' | 'yes'} [direct] @returns {any} */
const onForced = direct => ({ ...HAD, containers: { [SIX]: FORCED, [OTHER]: ON_EXIT }, kept: { [SIX]: chose(direct) } })
/** @returns {Record<string, string>} */
const listsOld = () => ({ ...LISTS, [SIX]: 'Old' })

// 'forced' while the container is on Force direct, else what meets() says. A
// load from cache is one the gate sees and the router was never asked about.
/** @param {any} w @param {string} [id] @returns {string} */
const fares = (w, id = SIX) => {
  const cached = w.gate({ ...w.request({ cookieStoreId: id, type: 'image' }), proxyInfo: null }).cancel !== true
  if (w.eval(`forcedDirect(state, '${id}')`)) {
    assert.ok(cached, 'the gate agrees')
    return 'forced'
  }
  const met = meets(w, id)
  if (met === 'nowhere') assert.equal(cached, false, 'nor from cache')
  return met
}
/** @param {any} w */
const forcedStands = w => [fares(w), ...stands(w).slice(1)]
// how it fares at two starts of Firefox and one of Bulkhead alone in between, each listing name
/** @param {any} w @param {string | undefined} name @returns {Promise<string[]>} */
const laterStarts = async (w, name) => {
  const first = await restarted(w, name)
  const reload = await restarted(first, name, false)
  const second = await restarted(reload, name)
  return [first, reload, second].map(x => fares(x))
}
const SHUT = ['nowhere', 'nowhere', 'nowhere']
const STAYS = ['forced', 'forced', 'forced']

// answers come from the page's own realm, so they are copied to be compared
/** @param {any} w @param {object} msg @returns {Promise<any>} */
const told = async (w, msg) => ({ ...await w.message(msg, SETTINGS) })

// the next n writes to storage fail, all of them if n is Infinity
/** @param {any} w @param {number} n @returns {() => void} */
const failWrites = (w, n) => {
  const { local } = w.ctx.browser.storage
  const real = local.set
  let left = n
  local.set = async (/** @type {Record<string, unknown>} */ items) => {
    if (left-- > 0) throw new Error('storage did not take it')
    return real(items)
  }
  return () => {
    left = 0
  }
}

// stores the choice as one write of entry and record, then reads it back
/** @param {any} w @param {string} name @param {'only' | 'yes'} [direct] @returns {Promise<unknown>} */
const choose = (w, name, direct = 'yes') => {
  w.ctx.choice = { id: SIX, name, direct }
  return w.eval(`(({ id, name, direct }) => serialize(async () => {
    const { containers } = await browser.storage.local.get('containers')
    const record = { ask: [], now: hashOf(name), was: [], direct }
    called.set(id, record.now)
    containers[id] = providers.directMark()
    await setNoted({ containers }, { ...kept, [id]: record })
    kept[id] = record
    judged.add(id)
    reopen(id)
  }).then(readBack))(choice)`)
}

test('Force direct is in force at a start only where Firefox lists the container it was chosen for', LIMIT, async () => {
  for (const direct of /** @type {('only' | 'yes')[]} */ (['only', 'yes'])) {
    const store = onForced(direct)
    for (const byFirefox of [true, false]) {
      const w = await session(store, listsOld(), byFirefox)
      assert.deepStrictEqual([forcedStands(w), JSON.stringify(w.store)], [['forced', FORCED, store.kept[SIX]], JSON.stringify(store)], direct)
      assert.deepStrictEqual(await laterStarts(w, 'Old'), STAYS, direct)

      // a list without it says nothing of whose it is, so the choice waits
      const missing = await session(store, { ...LISTS }, byFirefox)
      assert.deepStrictEqual(forcedStands(missing), ['nowhere', FORCED, store.kept[SIX]], direct)
      assert.deepStrictEqual(await laterStarts(missing, undefined), SHUT, direct)
      assert.deepStrictEqual(await laterStarts(await restarted(missing, undefined), 'Old'), STAYS, direct)
    }
  }
})

test('a container on Force direct that is seen under another name at a start stays blocked, also at a later start with the old name', LIMIT, async () => {
  for (const byFirefox of [true, false]) {
    for (const deleted of [false, true]) {
      const list = { ...LISTS, [SIX]: 'Shopping' }
      const w = await session(onForced(), list, byFirefox)
      assert.deepStrictEqual(forcedStands(w), ['nowhere', FORCED, ENDED])
      if (deleted) {
        await drop(w, list, SIX, 'Shopping')
        assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], ['nowhere', false])
      }
      for (const name of ['Old', 'Shopping', undefined]) assert.deepStrictEqual(await laterStarts(w, name), SHUT, `${deleted} ${name}`)
      // renamed to the old name with Bulkhead off, after a start that saw neither
      assert.deepStrictEqual(await laterStarts(await restarted(w, undefined), 'Old'), SHUT, String(deleted))
    }
  }
})

test('a start with no list keeps a container on Force direct blocked until the list comes, and then goes by it', LIMIT, async () => {
  for (const how of /** @type {const} */ (['refuses', 'never answers'])) {
    for (const [name, fared, direct] of [['Old', 'forced', true], ['New', 'nowhere', false], [undefined, 'nowhere', true]]) {
      const { w, ff } = await listless({ containers: { [SIX]: FORCED }, kept: { [SIX]: chose() } }, how)
      assert.deepStrictEqual(forcedStands(w), ['nowhere', FORCED, chose()], how)
      ff.list = name === undefined ? {} : { [SIX]: String(name) }
      await w.advance(15_000)
      assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], [fared, direct], `${how} ${name}`)
      assert.deepStrictEqual(await laterStarts(w, 'Old'), direct ? STAYS : SHUT, `${how} ${name}`)
    }
  }
})

test('an entry for Force direct that no record vouches for is blocked, at the router, at the gate and for a load from cache', LIMIT, async () => {
  const salted = { nameSalt: SALT }
  /** @type {[string, any, any, object][]} */
  const rows = [
    ['no record', FORCED, undefined, salted],
    ['a record without the word', FORCED, ENDED, salted],
    ['junk for the word', FORCED, { ...ENDED, direct: 'maybe' }, salted],
    ['a record that cannot be read', FORCED, 'x', salted],
    ['a record of an allowance', FORCED, { ...chose(), bare: 'yes' }, salted],
    ['a record of a deleted one', FORCED, { ...chose(), now: null }, salted],
    ['the salt gone', FORCED, chose(), { nameSalt: undefined }],
    ['an address beside the word', { ...FORCED, ip: '203.0.113.5', port: 1080 }, chose(), salted],
    ['another key beside the word', { ...FORCED, gone: false }, chose(), salted]
  ]
  for (const [what, entry, record, salt] of rows) {
    const w = await session({ ...HAD, ...salt, containers: { [SIX]: entry, [OTHER]: ON_EXIT }, ...(record ? { kept: { [SIX]: record } } : {}) }, listsOld())
    const TYPES = ['main_frame', 'sub_frame', 'image', 'xmlhttprequest', 'websocket', 'beacon', 'speculative']
    for (const type of TYPES) {
      const d = w.request({ cookieStoreId: SIX, type })
      assert.deepStrictEqual([nowhere(await w.route(d)), w.gate({ ...w.request({ cookieStoreId: SIX, type }), proxyInfo: null }).cancel], [true, true], `${what} ${type}`)
    }
    assert.deepStrictEqual([fares(w), w.store.containers[SIX], fares(w, OTHER)], ['nowhere', entry, EXIT.host], what)
    await told(w, { cmd: 'setStrict', on: false })
    assert.equal(fares(w), 'nowhere', what)
    assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, what)
  }
})

test('Force direct stored for No container or Private windows is an entry nothing can use', LIMIT, async () => {
  for (const id of ['firefox-default', 'firefox-private', 'firefox-container-1234567890123456']) {
    const w = await session({ ...HAD, containers: { [id]: FORCED }, kept: { [id]: chose() } }, { ...LISTS, [id]: 'Old' })
    assert.deepStrictEqual([meets(w, id), w.eval(`state.containers['${id}'].provider`), w.store.containers], ['nowhere', '', { [id]: FORCED }], id)
    const next = await session(w.store, { ...LISTS, [id]: 'Old' }, false)
    assert.equal(meets(next, id), 'nowhere', id)
  }
})

test('a container made on the number of one on Force direct is blocked in the same turn and for good, whatever its name', LIMIT, async () => {
  for (const direct of /** @type {const} */ (['only', 'yes'])) {
    for (const name of ['New', 'Old', undefined]) {
      for (const listedAtStart of [true, false]) {
        const label = `${direct} ${name} ${listedAtStart}`
        const w = await session(onForced(direct), listedAtStart ? listsOld() : { ...LISTS })
        w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name } })
        assert.equal(fares(w), 'nowhere', label)
        await w.advance(50)
        assert.deepStrictEqual([forcedStands(w), w.store.madeOn], [['nowhere', FORCED, by({ ask: [name ?? ''], now: 'Old', was: [] })], [SIX]], label)
        for (const next of ['Old', 'New', undefined]) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${label} ${next}`)
      }
    }
  }
})

test('a name that fell off the list of those made on the number does not bring Force direct back', LIMIT, async () => {
  const list = listsOld()
  const w = await session(onForced(), list)
  for (const name of ['Old', ...Array.from({ length: 8 }, (_, i) => `New ${i}`)]) await make(w, list, SIX, name)
  assert.deepStrictEqual([fares(w), w.store.kept[SIX].ask.includes(hashed('Old')), w.store.kept[SIX].ask.length], ['nowhere', false, 8])
  assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT)
})

test('what Firefox reports before the first read ends Force direct as it does later', LIMIT, async () => {
  /** @type {[string, string, string | null | undefined][]} */
  const events = [
    ['identityCreated', 'made', 'New'], ['identityCreated', 'made under its name', 'Old'],
    ['identityUpdated', 'renamed', 'New'], ['identityUpdated', 'a new colour', 'Old'],
    ['identityRemoved', 'deleted', 'Old'], ['identityRemoved', 'deleted, another name', 'New'],
    ['identityRemoved', 'deleted, a name that is no text', null]
  ]
  for (const [event, what, name] of events) {
    const w = world(JSON.parse(JSON.stringify(onForced())))
    const list = event === 'identityRemoved' ? { ...LISTS } : { ...LISTS, [SIX]: String(name) }
    w.ctx.browser.contextualIdentities.query = async () => Object.entries(list).map(([cookieStoreId, called]) => ({ cookieStoreId, name: called }))
    w.answer = named
    w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name } })
    await w.advance(50)
    assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], ['nowhere', false], what)
    assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, what)
    assert.deepStrictEqual(await laterStarts(await restarted(w, undefined, false), 'Old'), SHUT, what)
  }
})

test('a deletion with no name before the first read ends Force direct, so a later start that lists the old name does not open it', LIMIT, async () => {
  for (const direct of /** @type {const} */ (['only', 'yes'])) {
    const w = world(JSON.parse(JSON.stringify(onForced(direct))))
    w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: ID, name: 'Personal' }]
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX } })
    assert.equal(meets(w, SIX), 'held')
    await w.advance(50)
    assert.deepStrictEqual(forcedStands(w), ['nowhere', FORCED, ENDED], direct)
    assert.equal(w.eval('removedOn.get("firefox-container-6")'), 'direct')
    assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, direct)
  }
})

test('a container on Force direct that is deleted is blocked in the same turn, its open tabs too, and its number stays blocked', LIMIT, async () => {
  for (const name of ['Old', 'New', undefined]) {
    const w = await session(onForced(), listsOld())
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name } })
    assert.equal(fares(w), 'nowhere', name)
    await w.advance(50)
    assert.deepStrictEqual(forcedStands(w), ['nowhere', MARK, { ask: [], now: null, was: [] }], name)
    for (const next of ['Old', 'New', undefined]) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${name} ${next}`)
  }
})

test('a deletion on a number that is already blocked ends Force direct on it as well', LIMIT, async () => {
  for (const name of ['Old', 'New', undefined, null]) {
    const w = await session(onForced(), { ...LISTS })
    assert.equal(w.store.kept[SIX].direct, 'only')
    w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name } })
    await w.advance(50)
    assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], ['nowhere', false], String(name))
    assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, String(name))
  }
})

test('a deletion, a creation or a rename that storage did not take blocks at once and is stored by a later try', LIMIT, async () => {
  for (const event of ['identityRemoved', 'identityCreated', 'identityUpdated']) {
    const w = await session(onForced(), listsOld())
    const mend = failWrites(w, Infinity)
    w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name: event === 'identityRemoved' ? 'Old' : 'New' } })
    assert.equal(fares(w), 'nowhere', event)
    await w.advance(20)
    // Firefox itself has another list by now
    assert.deepStrictEqual(await laterStarts(w, event === 'identityRemoved' ? undefined : 'New'), SHUT, event)
    mend()
    await w.advance(6000)
    assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], ['nowhere', false], event)
    assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, event)
  }
})

test('another name on a container on Force direct blocks it in the same turn until the user chooses again', LIMIT, async () => {
  for (const reloaded of [false, true]) {
    for (const name of ['New', 'old', '', undefined, null]) {
      const label = `${reloaded} ${name}`
      const list = listsOld()
      let w = await session(onForced(), list)
      if (reloaded) w = await session(w.store, list, false)
      w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name } })
      assert.equal(fares(w), 'nowhere', label)
      await w.advance(50)
      assert.deepStrictEqual(forcedStands(w), ['nowhere', FORCED, ENDED], label)
      // named back while Bulkhead runs, or while it is off
      await rename(w, list, 'Old')
      assert.equal(fares(w), 'nowhere', label)
      for (const next of ['Old', 'New', undefined]) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${label} ${next}`)
    }
  }
  const list = listsOld()
  const w = await session(onForced(), list)
  await rename(w, list, 'New')
  assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT)
  // the way out of it, once Firefox lists it
  assert.deepStrictEqual([await told(w, changeNew), forcedStands(w)[0]], [{ ok: true }, SPARE.host])
  assert.deepStrictEqual(await laterStarts(w, 'New'), [SPARE.host, SPARE.host, SPARE.host])
  const other = await session(onForced(), { ...LISTS, [SIX]: 'New' })
  assert.deepStrictEqual([await told(other, ALLOWED), ...forcedStands(other)], [{ ok: true }, 'direct', MARK, by({ ask: [], now: 'New', bare: 'yes', was: [] })])
  assert.deepStrictEqual([...await laterStarts(other, 'New'), ...await laterStarts(other, 'Old')], ['direct', 'direct', 'direct', ...SHUT])
})

test('a new colour on a container on Force direct changes nothing, and on one made in its place unseen it blocks', LIMIT, async () => {
  const list = listsOld()
  const w = await session(onForced(), list)
  const before = JSON.stringify(w.store)
  const sets = writes(w)
  await rename(w, list, 'Old')
  assert.deepStrictEqual([fares(w), JSON.stringify(w.store), sets], ['forced', before, []])
  assert.deepStrictEqual(await laterStarts(w, 'Old'), STAYS)
  // the list has another container on the number, and no event said so
  list[SIX] = 'Shopping'
  await w.advance(60_000)
  w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name: 'Shopping' } })
  assert.equal(fares(w), 'nowhere')
  await w.advance(50)
  for (const next of ['Shopping', 'Old']) assert.deepStrictEqual(await laterStarts(w, next), SHUT, next)
})

test('a report on a blocked number that was on Force direct ends it, under its own name too', LIMIT, async () => {
  for (const [name, now] of [['New', hashed('Old')], ['Old', null]]) {
    const w = await session(onForced(), { ...LISTS })
    w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name } })
    await w.advance(50)
    assert.deepStrictEqual(forcedStands(w), ['nowhere', FORCED, { ask: [], now, was: [] }], String(name))
    assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, String(name))
  }
})

test('any report on a container on Force direct before Bulkhead has seen the list ends it', LIMIT, async () => {
  for (const name of ['Old', 'New']) {
    for (const how of /** @type {const} */ (['refuses', 'never answers'])) {
      const { w, ff } = await listless({ containers: { [SIX]: FORCED }, kept: { [SIX]: chose() } }, how)
      w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name } })
      ff.list = { [SIX]: name }
      await w.advance(15_000)
      assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], ['nowhere', false], `${name} ${how}`)
      assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, `${name} ${how}`)
    }
  }
})

test('a rename between the choice of Force direct and the read that follows is not followed', LIMIT, async () => {
  // what is in memory meanwhile is the exit it had, or an entry nothing can use
  for (const containers of [{ [SIX]: ON_EXIT, [OTHER]: ON_EXIT }, { [OTHER]: ON_EXIT }]) {
    for (const direct of /** @type {const} */ (['only', 'yes'])) {
      const list = listsOld()
      const w = await session({ ...HAD, containers }, list)
      at(w, 'written', () => {
        w.failReads = 99
      })
      assert.equal(await choose(w, 'Old', direct), false)
      assert.notEqual(fares(w), 'forced')
      await rename(w, list, 'Shopping')
      assert.equal(fares(w), 'nowhere')
      w.failReads = 0
      await w.advance(60_000)
      await told(w, { cmd: 'setStrict', on: false })
      assert.deepStrictEqual([fares(w), w.store.containers[SIX], 'direct' in w.store.kept[SIX]], ['nowhere', FORCED, false])
      for (const next of ['Shopping', 'Old']) assert.deepStrictEqual(await laterStarts(w, next), SHUT, next)
    }
  }
  // with no rename the read puts it in force
  const w = await session({ ...HAD, containers: { [OTHER]: ON_EXIT } }, listsOld())
  assert.equal(await choose(w, 'Old', 'only'), true)
  assert.deepStrictEqual([fares(w), ...await laterStarts(w, 'Old')], ['forced', ...STAYS])
})

test('a blocked number that was on Force direct keeps its entry in one shape, and holds nothing that comes with an exit', LIMIT, async () => {
  const alone = { ...HAD, containers: { [SIX]: FORCED }, kept: { [SIX]: chose() } }
  /** @type {[string, (list: Record<string, string>) => Promise<any>][]} */
  const paths = [
    ['not listed at a start', () => session(alone, { ...LISTS })],
    ['listed under another name at a start', () => session(alone, { ...LISTS, [SIX]: 'New' })],
    ['made while Bulkhead runs', async (list) => {
      const w = await session(alone, list)
      await make(w, list)
      return w
    }],
    ['renamed while Bulkhead runs', async (list) => {
      const w = await session(alone, list)
      await rename(w, list, 'New')
      return w
    }],
    ['made before the first read', async (list) => {
      const w = world(JSON.parse(JSON.stringify(alone)))
      w.ctx.browser.contextualIdentities.query = async () => Object.entries(list).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
      w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
      await w.advance(50)
      return w
    }]
  ]
  for (const [what, path] of paths) {
    const w = await path(listsOld())
    const held = w.eval('heldExit.get("firefox-container-6")')
    assert.deepStrictEqual({ ...held, ...FORCED_CONFIG }, { ...held }, what)
    assert.deepStrictEqual(Object.keys(held).filter(key => !(key in FORCED_CONFIG) && !/^(health|exitIp)/.test(key)), [], what)
    assert.deepStrictEqual([fares(w), w.eval('Object.keys(state.containers).length'), w.eval('limitsWebRTC(state)'), { ...w.eval('removedHold(state)') }], ['nowhere', 0, false, { any: false, tor: false }], what)
    await told(w, { cmd: 'setStrict', on: true })
    assert.deepStrictEqual([w.eval('removedOn.has("firefox-container-6") && removedOn.get("firefox-container-6") !== "direct"'), w.webrtc.value], [false, 'default'], what)
  }
  const list = listsOld()
  const w = await session(alone, list)
  await drop(w, list, SIX, 'Old')
  assert.deepStrictEqual([w.eval('removedOn.get("firefox-container-6")'), w.eval('limitsWebRTC(state)')], ['direct', false])
})

test('what a number had before still counts once it was on Force direct', LIMIT, async () => {
  for (const [had, on] of /** @type {[any, string][]} */ ([[ON_EXIT, 'exit'], [TOR, 'tor']])) {
    const list = listsOld()
    const w = await session({ ...HAD, containers: { [SIX]: had } }, list)
    await make(w, list)
    assert.equal(w.eval('removedOn.get("firefox-container-6")'), on)
    await choose(w, 'New')
    assert.equal(fares(w), 'forced')
    await drop(w, list)
    assert.deepStrictEqual([fares(w), w.eval('removedOn.get("firefox-container-6")')], ['nowhere', on])
  }
})

const TO_EXIT = { cmd: 'assign', cookieStoreId: SIX, host: `custom:${SPARE.id}`, name: 'Old' }
/** @type {[string, any, string, string][]} */
const WAYS_OFF = [
  ['an exit', TO_EXIT, SPARE.host, 'nowhere'],
  ['Tor', { ...TO_EXIT, host: 'tor:tor' }, '127.0.0.1', 'nowhere'],
  ['no exit', { cmd: 'unassign', cookieStoreId: SIX, gone: false, name: 'Old' }, 'direct', 'direct'],
  ['a reset', { cmd: 'resetAssignments' }, 'direct', 'direct']
]
/** @param {string} what @param {'only' | 'yes'} direct */
const beforeOff = async (what, direct) => {
  const w = await session(onForced(direct), listsOld())
  if (what === 'a reset') {
    await w.set({ containers: 'x' })
    await w.advance(50)
    assert.equal(w.eval('state.damaged') !== '', true)
  }
  assert.equal(fares(w), 'forced', what)
  return w
}

test('each way off Force direct is in force from its write on, also when the read after it fails', LIMIT, async () => {
  for (const [what, msg, host, meanwhile] of WAYS_OFF) {
    for (const direct of /** @type {const} */ (['only', 'yes'])) {
      for (const failing of [false, true]) {
        const label = `${what} ${direct} ${failing}`
        const w = await beforeOff(what, direct)
        if (failing) {
          at(w, 'written', () => {
            w.failReads = 99
          })
        }
        const out = await told(w, msg)
        assert.deepStrictEqual([out, fares(w)], [{ ok: true }, failing ? meanwhile : host], label)
        await w.advance(3000)
        assert.equal(fares(w), failing ? meanwhile : host, label)
        w.failReads = 0
        await w.advance(60_000)
        assert.equal(fares(w), host, label)
        // a record that was there for Force direct alone goes with it
        const left = what === 'a reset' || direct === 'only' ? undefined : { ...by({ ask: [], now: 'Old', was: [] }), ...(what === 'no exit' ? { bare: 'yes' } : {}) }
        assert.deepStrictEqual(forcedStands(w)[2], left, label)
        assert.deepStrictEqual(await laterStarts(w, 'Old'), [host, host, host], label)
        // nothing of the choice is left for a container of another name
        const next = await laterStarts(w, 'New')
        assert.deepStrictEqual(next, left ? SHUT : [host, host, host], label)
      }
    }
  }
})

test('a way off Force direct that cannot be stored leaves it as it was', LIMIT, async () => {
  for (const [what, msg, host] of WAYS_OFF) {
    for (const direct of /** @type {const} */ (['only', 'yes'])) {
      const label = `${what} ${direct}`
      const w = await beforeOff(what, direct)
      const before = JSON.stringify(w.store)
      const mend = failWrites(w, Infinity)
      const out = await told(w, msg).catch(() => ({ ok: false }))
      assert.deepStrictEqual([out.ok, fares(w), JSON.stringify(w.store)], [false, 'forced', before], label)
      mend()
      await w.advance(6000)
      assert.deepStrictEqual([fares(w), JSON.stringify(w.store)], ['forced', before], label)
      if (what !== 'a reset') assert.deepStrictEqual(await laterStarts(w, 'Old'), STAYS, label)
      assert.deepStrictEqual([await told(w, msg), fares(w)], [{ ok: true }, host], label)
    }
  }
})

test('a container that left Force direct on a number used for nothing else is an ordinary one again', LIMIT, async () => {
  for (const [what, msg, host] of WAYS_OFF.slice(0, 3)) {
    const list = listsOld()
    const w = await session(onForced(), list)
    let first = ''
    at(w, 'written', () => {
      first = JSON.stringify(w.store)
    })
    await told(w, msg)
    // the record goes in the same write
    assert.deepStrictEqual(JSON.parse(first).kept, {}, what)
    assert.equal(fares(await session(JSON.parse(first), list, false)), host, what)
    await w.advance(50)
    assert.deepStrictEqual([w.store.kept, w.store.nameSalt, w.eval('usedNumber("firefox-container-6")')], [{}, '', false], what)
    assert.equal(w.eval('[letGo, called, judged].some(ids => ids.has("firefox-container-6"))'), false, what)
    await rename(w, list, 'New')
    assert.equal(fares(w), host, what)
    await drop(w, list)
    assert.equal(fares(w), what === 'no exit' ? 'direct' : 'nowhere', what)
  }
})

test('a record stays where the number was blocked, or on an exit, when the choice is made', LIMIT, async () => {
  for (const [msg, host, bare] of /** @type {[any, string, object][]} */ ([[TO_EXIT, SPARE.host, {}], [{ ...ALLOWED, name: 'Old' }, 'direct', { bare: 'yes' }]])) {
    const list = { ...LISTS }
    const w = await session(onForced(), list)
    assert.equal(fares(w), 'nowhere')
    // Firefox lists it again, and no event says so
    list[SIX] = 'Old'
    assert.deepStrictEqual([await told(w, msg), fares(w), w.store.kept[SIX]], [{ ok: true }, host, { ...ENDED, ...bare }], msg.cmd)
    assert.deepStrictEqual([...await laterStarts(w, 'Old'), ...await laterStarts(w, 'New')], [host, host, host, ...SHUT], msg.cmd)
  }
  const w = await session({ ...onForced(), containers: { [SIX]: ON_EXIT } }, listsOld())
  assert.deepStrictEqual([await told(w, TO_EXIT), fares(w), w.store.kept[SIX]], [{ ok: true }, SPARE.host, { ...ENDED, was: [ON_EXIT.host] }])
})

test('Force direct needs its word, a judged number and the name last seen, whatever else changes in storage', LIMIT, async () => {
  // the entry changes under Bulkhead, and the record does not
  const w = await session({ ...HAD, containers: { [SIX]: ON_EXIT }, kept: { [SIX]: ENDED } }, listsOld())
  await w.set({ containers: { [SIX]: FORCED } })
  await w.advance(50)
  assert.equal(fares(w), 'nowhere')
  for (const change of ['judged.delete(id)', 'called.set(id, hashOf("New"))', 'called.delete(id)', 'kept[id].now = null', 'delete kept[id].direct']) {
    const other = await session(onForced(), listsOld())
    assert.equal(other.eval(`vouched('${SIX}')`), true)
    assert.equal(other.eval(`((id) => { ${change}; return vouched(id) })('${SIX}')`), false, change)
  }
  for (const id of ['firefox-default', 'firefox-private']) assert.equal(w.eval(`readContainers({ containers: { '${id}': { provider: 'direct' } } })['${id}'].provider`), '', id)
})

test('another name ends Force direct also where a press has just noted that name', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  w.eval(`called.set('${SIX}', hashOf('New'))`)
  w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
  assert.equal(fares(w), 'nowhere')
  await w.advance(50)
  assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT)
})

test('choosing Force direct again leaves it in force when the read after it fails', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  at(w, 'written', () => {
    w.failReads = 99
  })
  assert.equal(await choose(w, 'Old'), false)
  w.eval(`holdShut('${SIX}')`)
  assert.equal(fares(w), 'forced')
  // and off it to an exit is shut before anything is read
  w.eval(`leaveDirect('${SIX}', true)`)
  assert.equal(fares(w), 'nowhere')
})

test('a rename while Force direct is taken off to no exit blocks the container, and the press says that it changed', LIMIT, async () => {
  const [, msg] = WAYS_OFF[2]
  for (const direct of /** @type {const} */ (['only', 'yes'])) {
    for (const again of ['works', 'fails']) {
      const label = `${direct} ${again}`
      const list = listsOld()
      const w = await session(onForced(direct), list)
      at(w, 'written', () => {
        list[SIX] = 'New'
        w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
        if (again === 'fails') failWrites(w, 1)
      })
      const out = await told(w, msg).catch(() => 'threw')
      assert.deepStrictEqual([out, fares(w)], [again === 'fails' ? 'threw' : RENAMED, 'nowhere'], label)
      await w.advance(6000)
      assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], ['nowhere', false], label)
      if (again === 'works') assert.deepStrictEqual(w.store.containers[SIX], FORCED, label)
      for (const next of ['New', 'Old', undefined]) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${label} ${next}`)
    }
    // the list already has the new name, and its event is still to come
    const list = { ...LISTS, [SIX]: 'Old' }
    const w = await session(onForced(direct), list)
    list[SIX] = 'New'
    assert.deepStrictEqual([await told(w, { ...msg, name: 'New' }), fares(w)], [RENAMED, 'nowhere'], direct)
    await w.advance(50)
    assert.deepStrictEqual([w.store.containers[SIX], 'direct' in w.store.kept[SIX]], [FORCED, false], direct)
    assert.deepStrictEqual([...await laterStarts(w, 'Old'), ...await laterStarts(w, 'New')], [...SHUT, ...SHUT], direct)
  }
})

test('a name seen by a press whose write fails ends Force direct as well', LIMIT, async () => {
  for (const [what, msg] of WAYS_OFF.slice(0, 3)) {
    const list = listsOld()
    const w = await session(onForced(), list)
    list[SIX] = 'New'
    const mend = failWrites(w, Infinity)
    const out = await told(w, { ...msg, name: 'New' }).catch(() => ({ ok: false }))
    assert.deepStrictEqual([out.ok, fares(w)], [false, 'nowhere'], what)
    mend()
    await w.advance(6000)
    assert.deepStrictEqual([fares(w), ...await laterStarts(w, 'Old')], ['nowhere', ...SHUT], what)
  }
})

test('an exit chosen for a container on Force direct that is renamed meanwhile is in force, and the choice before it is gone', LIMIT, async () => {
  for (const [what, msg, host] of WAYS_OFF.slice(0, 2)) {
    for (const direct of /** @type {const} */ (['only', 'yes'])) {
      const list = listsOld()
      const w = await session(onForced(direct), list)
      at(w, 'written', () => {
        list[SIX] = 'New'
        w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
      })
      assert.deepStrictEqual([await told(w, msg), fares(w)], [{ ok: true }, host], what)
      await w.advance(50)
      assert.deepStrictEqual([fares(w), w.store.containers[SIX].host], [host, msg.host], what)
      assert.deepStrictEqual(await laterStarts(w, 'New'), [host, host, host], what)
      assert.ok((await laterStarts(w, 'Old')).every(fared => fared !== 'forced'), what)
    }
  }
})

test('a creation or a deletion while Force direct is taken off leaves the number blocked', LIMIT, async () => {
  for (const [what, msg] of WAYS_OFF.slice(0, 3)) {
    for (const event of ['identityCreated', 'identityRemoved']) {
      for (const direct of /** @type {const} */ (['only', 'yes'])) {
        const label = `${what} ${event} ${direct}`
        const list = listsOld()
        const w = await session(onForced(direct), list)
        at(w, 'written', () => {
          if (event === 'identityRemoved') delete list[SIX]
          w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name: 'Old' } })
        })
        await told(w, msg)
        assert.equal(fares(w), 'nowhere', label)
        await w.advance(50)
        assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], ['nowhere', false], label)
        for (const next of ['Old', undefined]) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${label} ${next}`)
      }
    }
  }
})

test('a reset takes every container off Force direct, and leaves a blocked number blocked', LIMIT, async () => {
  const SEVEN = CLOSED
  const list = { ...listsOld(), [ID]: 'Old' }
  const w = await session({ ...HAD, containers: { [SIX]: FORCED, [ID]: FORCED, [SEVEN]: FORCED, [OTHER]: ON_EXIT }, kept: { [SIX]: chose(), [ID]: chose('yes'), [SEVEN]: chose() } }, list)
  assert.deepStrictEqual([SIX, ID, SEVEN, OTHER].map(id => fares(w, id)), ['forced', 'forced', 'nowhere', EXIT.host])
  await w.set({ containers: 'x' })
  await w.advance(50)
  at(w, 'written', () => {
    w.failReads = 99
  })
  assert.deepStrictEqual(await told(w, { cmd: 'resetAssignments' }), { ok: true })
  assert.deepStrictEqual([SIX, ID, SEVEN].map(id => fares(w, id)), ['direct', 'direct', 'nowhere'])
  w.failReads = 0
  await w.advance(60_000)
  assert.deepStrictEqual([[SIX, ID, SEVEN, OTHER].map(id => fares(w, id)), w.store.containers, w.store.kept], [['direct', 'direct', 'nowhere', 'direct'], { [SEVEN]: MARK }, {}])
  for (const byFirefox of [false, true]) {
    const next = await session(w.store, { ...list, [SEVEN]: 'Old' }, byFirefox)
    assert.deepStrictEqual([SIX, ID, SEVEN].map(id => fares(next, id)), ['direct', 'direct', 'nowhere'])
  }
})

test('saving the assignments stores Force direct as its exact entry, with its record', LIMIT, async () => {
  for (const direct of /** @type {const} */ (['only', 'yes'])) {
    const w = await session(onForced(direct), listsOld())
    await w.set({ containers: 'x', kept: 'x', nameSalt: 'x' })
    await w.advance(50)
    assert.equal(fares(w), 'forced')
    assert.deepStrictEqual(await told(w, { cmd: 'saveAssignments' }), { ok: true })
    assert.deepStrictEqual([forcedStands(w), w.store.nameSalt, w.store.containers[OTHER].host], [['forced', FORCED, chose(direct)], SALT, ON_EXIT.host])
    assert.deepStrictEqual([...await laterStarts(w, 'Old'), ...await laterStarts(w, 'New')], [...STAYS, ...SHUT])
  }
})

test('a container that was renamed while the list is damaged stays blocked once the assignments are saved', LIMIT, async () => {
  const list = listsOld()
  const w = await session(onForced(), list)
  await w.set({ containers: 'x' })
  await w.advance(50)
  await rename(w, list, 'New')
  assert.deepStrictEqual([await told(w, { cmd: 'saveAssignments' }), ...forcedStands(w)], [{ ok: true }, 'nowhere', FORCED, ENDED])
  for (const next of ['Old', 'New']) assert.deepStrictEqual(await laterStarts(w, next), SHUT, next)
})

test('saving the assignments never makes a usable entry of one that was blocked', LIMIT, async () => {
  /** @type {[string, any, any, string][]} */
  const rows = [
    ['an address beside the word', { ...FORCED, ip: '203.0.113.5', port: 1080 }, chose(), 'Old'],
    ['no record', FORCED, undefined, 'Old'],
    ['another name', FORCED, chose(), 'New']
  ]
  for (const [what, entry, record, name] of rows) {
    const w = await session({ ...HAD, containers: { [SIX]: entry }, ...(record ? { kept: { [SIX]: record } } : {}) }, { ...LISTS, [SIX]: name })
    await w.set({ containers: 'x' })
    await w.advance(50)
    assert.deepStrictEqual([await told(w, { cmd: 'saveAssignments' }), fares(w)], [{ ok: true }, 'nowhere'], what)
    // what was held is stored as it was, anything else as an entry nothing can use
    assert.deepStrictEqual(w.store.containers[SIX].provider, what === 'another name' ? 'direct' : '', what)
    for (const next of ['Old', 'New']) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${what} ${next}`)
  }
  for (const change of ['ip = "203.0.113.5"', 'port = 1080', 'host = "x"']) {
    const w = await session(onForced(), listsOld())
    w.eval(`state.containers['${SIX}'].${change}`)
    await w.set({ containers: 'x' })
    await w.advance(50)
    await told(w, { cmd: 'saveAssignments' })
    assert.deepStrictEqual([w.store.containers[SIX].provider, fares(w), ...await laterStarts(w, 'Old')], ['', 'nowhere', ...SHUT], change)
  }
})

test('a number that was on Force direct is blocked also with a thousand numbers closed', LIMIT, async () => {
  const marks = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`firefox-container-${i + 100}`, MARK]))
  for (const event of ['identityCreated', 'identityUpdated', 'identityRemoved']) {
    for (const name of ['Old', 'New']) {
      if (event === 'identityUpdated' && name === 'Old') continue
      const w = await session({ ...onForced(), containers: { ...marks, [SIX]: FORCED } }, listsOld())
      assert.equal(fares(w), 'forced')
      w.fire(event, { contextualIdentity: { cookieStoreId: SIX, name } })
      assert.equal(fares(w), 'nowhere', event)
      await w.advance(50)
      assert.deepStrictEqual([fares(w), w.eval('state.removed.size'), 'direct' in w.store.kept[SIX], ...await laterStarts(w, 'Old')], ['nowhere', 1001, false, ...SHUT], event)
    }
  }
  const missing = await session({ ...onForced(), containers: { ...marks, [SIX]: FORCED } }, { ...LISTS })
  assert.deepStrictEqual([fares(missing), missing.eval('state.removed.size'), ...await laterStarts(missing, 'Old')], ['nowhere', 1001, ...STAYS])
})

test('through any order of choices, reports, reloads and starts, Force direct is in force only for the container it was last chosen for', { timeout: 120_000 }, async () => {
  let seen = 0
  let inForce = 0
  for (let seed = 1; seed <= 60; seed++) {
    let x = seed * 2654435761 >>> 0
    const next = (/** @type {number} */ n) => {
      x = Math.imul(x ^ x >>> 15, 2246822519) + 0x9e3779b9 >>> 0
      return (x >>> 8) % n
    }
    const NAMES = ['Work', 'Bank']
    const list = { ...LISTS, [SIX]: 'Work' }
    let w = await session({ ...HAD, containers: seed % 3 ? { [OTHER]: ON_EXIT } : HAD.containers }, list)
    // whose choice of Force direct still counts, by all Bulkhead was told
    /** @type {string | undefined} */
    let owner
    /** @type {string[]} */
    const done = []
    /** @param {string} step */
    const holdsUp = (step) => {
      done.push(step)
      const fared = fares(w)
      seen++
      if (fared !== 'forced') return
      inForce++
      assert.deepStrictEqual([owner !== undefined, owner], [true, list[SIX]], `seed ${seed}: ${done.join(', ')}`)
    }
    const start = async (/** @type {boolean} */ byFirefox) => {
      w = await session(w.store, list, byFirefox)
      if (list[SIX] !== undefined && list[SIX] !== owner) owner = undefined
      holdsUp(byFirefox ? 'Firefox starts' : 'Bulkhead starts')
    }
    for (let i = 0; i < 18; i++) {
      const here = list[SIX]
      const name = NAMES[next(2)]
      if (i === 8) await start(false)
      if (i === 16) await start(true)
      switch (next(12)) {
        case 0: case 1: case 2:
          if (here === undefined || !w.eval('state.ready')) break
          if (await choose(w, here, next(2) ? 'only' : 'yes').then(() => true, () => false)) owner = here
          holdsUp(`chosen for ${here}`)
          break
        case 3: {
          if (here === undefined) break
          const out = await told(w, { ...TO_EXIT, name: here, host: next(2) ? 'tor:tor' : TO_EXIT.host }).catch(() => ({ ok: false }))
          if (out.ok) owner = undefined
          holdsUp(`an exit for ${here}`)
          break
        }
        case 4: {
          if (here === undefined) break
          const out = await told(w, { ...takeOffNew, name: here }).catch(() => ({ ok: false }))
          if (out.ok) owner = undefined
          holdsUp(`no exit for ${here}`)
          break
        }
        case 5:
          owner = undefined
          await make(w, list, SIX, name)
          holdsUp(`${name} made`)
          break
        case 6:
          if (here === undefined) break
          owner = undefined
          await drop(w, list, SIX, here)
          holdsUp(`${here} deleted`)
          break
        case 7:
          if (here === undefined) break
          if (name !== here) owner = undefined
          await rename(w, list, name)
          holdsUp(`renamed ${name}`)
          break
        case 8:
          // with Bulkhead off
          if (next(3)) list[SIX] = name
          else delete list[SIX]
          await start(next(2) === 1)
          break
        case 9: {
          if (here === undefined) break
          const mend = failWrites(w, 1)
          owner = undefined
          await rename(w, list, name === here ? `${name} 2` : name)
          holdsUp('renamed, and the write fails')
          await w.advance(6000)
          mend()
          holdsUp('and is made up for')
          break
        }
        case 10:
          w.failReads = 1 + next(4)
          if (next(2)) await w.advance(60_000)
          holdsUp('reads fail')
          break
        default:
          await start(next(2) === 1)
      }
    }
  }
  assert.ok(inForce > seen / 10, `${inForce} of ${seen}`)
})

const KINDS = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'object', 'object_subrequest', 'xmlhttprequest', 'xslt', 'ping', 'beacon', 'xml_dtd', 'font', 'media', 'websocket', 'csp_report', 'imageset', 'web_manifest', 'speculative', 'json', 'other']
const LOCAL = 'http://127.0.0.1:8080/callback'
/** @param {any} w @param {any} d */
const lastAnswer = (w, d) => w.eval('tailListener()')(d)
/** @param {any} a @returns {string} */
const says = a => a === null ? 'null' : nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a && a.type === 'direct' ? 'direct' : `odd ${JSON.stringify(a)}`
/** @param {any} w @param {any} d @returns {string[]} */
const both = (w, d) => [says(w.route(d)), says(lastAnswer(w, d))]
// asks the gate and gives its reason, with what it was told
/** @param {any} w */
const gateOn = (w) => {
  const real = w.ctx.decide
  /** @type {any} */
  let last
  w.ctx.decide = (/** @type {any} */ s, /** @type {any} */ d) => {
    const out = real(s, d)
    last = { said: `${out.verdict} ${out.reason}`, told: [d.routed, d.unrouted, d.forced, d.maybeForced] }
    return out
  }
  return (/** @type {any} */ d, /** @type {any} */ proxyInfo = null) => {
    const { cancel } = w.gate({ ...d, proxyInfo })
    assert.equal(cancel === true, last.said.startsWith('block'), last.said)
    return last
  }
}
const PASSES = 'allow forced-direct'
const OLD_ROUTE = 'block not-ready'
const TAKEN = 'block rerouted'
const FOREIGN = { type: 'socks', host: '192.0.2.1', port: 1080, proxyDNS: true, username: null, connectionIsolationKey: null }

test('an entry for Force direct with no fitting record gets no route for any kind of request, from the router or from the second listener', LIMIT, async () => {
  for (const record of [undefined, ENDED, chose('only', 'New'), { ...chose(), direct: 'maybe' }]) {
    for (const containers of [{ [SIX]: FORCED }, { [SIX]: FORCED, [OTHER]: ON_EXIT }]) {
      const w = await session({ ...HAD, containers, ...(record ? { kept: { [SIX]: record } } : {}) }, listsOld())
      const gate = gateOn(w)
      for (const type of KINDS) {
        for (const tabId of [-1, 4]) {
          const d = w.request({ cookieStoreId: SIX, type, tabId })
          assert.deepEqual(both(w, d), ['nowhere', 'nowhere'], type)
          for (const at of [d, w.request({ cookieStoreId: SIX, type, tabId })]) assert.match(gate(at).said, /^block/, type)
        }
      }
    }
  }
})

test('a container on Force direct is answered null for every kind of request but a preconnect, and every other label as if it were not there', LIMIT, async () => {
  const LABELS = [SIX, ID, OTHER, 'firefox-container-66', 'firefox-container-06', 'firefox-container-6 ', ' firefox-container-6', 'firefox-container-6\n', 'Firefox-Container-6', 'firefox-container-', 'firefox-default', 'firefox-private', '__proto__', '', undefined, null]
  const URLS = ['https://example.com/', 'http://example.com:8080/x', 'https://addons.mozilla.org/', 'https://other.example/.well-known/webauthn', LOCAL, 'http://evil.localhost/', 'about:blank', 'no address']
  for (const others of [{}, { [OTHER]: ON_EXIT }]) {
    for (const strict of [true, false]) {
      for (const allowLocal of [true, false]) {
        const store = { ...HAD, containers: others, strict, allowLocal }
        const w = await session({ ...store, containers: { ...others, [SIX]: FORCED }, kept: { [SIX]: chose() } }, listsOld())
        const without = await session(store, listsOld())
        assert.equal(w.eval(`forcedDirect(state, '${SIX}')`), true)
        for (const cookieStoreId of LABELS) {
          for (const type of KINDS) {
            for (const tabId of [-1, 4]) {
              for (const url of URLS) {
                const page = { cookieStoreId, type, tabId, url }
                const at = JSON.stringify([page, Object.keys(others), strict, allowLocal])
                const d = w.request(page)
                const got = both(w, d)
                if (cookieStoreId !== SIX) {
                  assert.deepEqual(got, both(without, without.request(page)), at)
                  continue
                }
                // a page load with no tab and no document is one for a thumbnail
                const shut = type === 'speculative' || (type === 'main_frame' && tabId === -1)
                assert.deepEqual(got, shut ? ['nowhere', 'nowhere'] : ['null', 'null'], at)
              }
            }
          }
        }
      }
    }
  }
})

test('every refusal of the router comes ahead of Force direct', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const page = () => w.request({ cookieStoreId: SIX, type: 'xmlhttprequest' })
  assert.deepEqual(both(w, page()), ['null', 'null'])
  // Bulkhead's own request to the address of a check, and one with its token
  w.eval('state.issued.set("a".repeat(32), { kind: "check", url: "https://check.example/", id: "firefox-container-2" })')
  const own = { tabId: -1, originUrl: w.SELF, documentUrl: w.SELF }
  assert.deepEqual(both(w, { ...page(), ...own, url: 'https://check.example/x' }), ['nowhere', 'nowhere'])
  assert.deepEqual(both(w, { ...page(), ...own, url: `https://check.example/x#bkh_probe=${'a'.repeat(32)}` }), ['nowhere', 'nowhere'])
  // refused as a passkey lookup before it was redirected
  const lookup = w.request({ cookieStoreId: 'firefox-default', type: 'xmlhttprequest', tabId: -1, url: 'https://other.example/.well-known/webauthn' })
  assert.deepEqual(both(w, lookup), ['nowhere', 'nowhere'])
  assert.deepEqual(both(w, { ...lookup, cookieStoreId: SIX }), ['nowhere', 'nowhere'])
  // a preconnect that no rule ahead has refused
  const { refusesRoute } = w.ctx
  w.ctx.refusesRoute = () => false
  assert.deepEqual(both(w, { ...page(), type: 'speculative' }), ['nowhere', 'nowhere'])
  w.ctx.refusesRoute = refusesRoute
  // the entry still in the list of a blocked number, or one that is not exact
  w.eval(`removed.add('${SIX}')`)
  assert.deepEqual(both(w, page()), ['nowhere', 'nowhere'])
  w.eval(`removed.delete('${SIX}')`)
  for (const change of ['c.ip = "203.0.113.5"', 'c.port = 1080', 'c.host = "direct"']) {
    w.eval(`{ const c = state.containers['${SIX}']; const was = { ...c }; ${change}; globalThis.back = () => Object.assign(c, was) }`)
    assert.deepEqual(both(w, page()), ['nowhere', 'nowhere'], change)
    w.eval('back()')
  }
  assert.deepEqual(both(w, page()), ['null', 'null'])
  w.eval('state.ready = false')
  assert.deepEqual(both(w, page()), ['nowhere', 'nowhere'])
})

test('Force direct waits for settings like everything else, and the second listener with it', LIMIT, async () => {
  const w = world(JSON.parse(JSON.stringify(onForced())))
  w.ctx.browser.contextualIdentities.query = async () => Object.entries(listsOld()).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
  const early = w.request({ cookieStoreId: SIX, type: 'image' })
  const waits = [w.route(early), lastAnswer(w, early), w.route(w.request({ cookieStoreId: SIX, type: 'speculative' }))]
  assert.ok(waits.every(a => typeof a.then === 'function'))
  await w.advance(50)
  assert.deepEqual((await Promise.all(waits)).map(says), ['null', 'null', 'nowhere'])
  assert.equal(gateOn(w)(early).said, PASSES)
})

test('a request of a container on Force direct passes only with no proxy on it, answered for Force direct there or not asked about', LIMIT, async () => {
  const BARE = { type: 'direct', host: '', port: -1 }
  for (const type of ['main_frame', 'image', 'xmlhttprequest', 'websocket', 'beacon']) {
    for (const tabId of [4, -1]) {
      const page = { cookieStoreId: SIX, type, tabId, documentUrl: 'https://example.com/' }
      // what the router answered before the container was put on Force direct
      for (const [before, answer] of /** @type {[any, string][]} */ ([[{ [OTHER]: ON_EXIT }, 'direct'], [{ [SIX]: ON_EXIT, [OTHER]: ON_EXIT }, EXIT.host], [{ [SIX]: { ...ON_EXIT, port: 0 }, [OTHER]: ON_EXIT }, 'nowhere']])) {
        const at = `${type} ${tabId} ${answer}`
        const w = await session({ ...HAD, containers: before }, listsOld())
        const gate = gateOn(w)
        const old = Array.from({ length: 4 }, () => w.request(page))
        const vias = old.map((d) => {
          const a = w.route(d)
          assert.equal(says(a), answer)
          return w.via(a)
        })
        await choose(w, 'Old')
        assert.equal(gate(old[0]).said, OLD_ROUTE, at)
        // left over from before, so nobody has taken it
        assert.equal(gate(old[1], vias[1]).said, OLD_ROUTE, at)
        assert.equal(gate(old[2], FOREIGN).said, OLD_ROUTE, at)
        assert.equal(gate(old[3], BARE).said, OLD_ROUTE, at)
        assert.equal(w.eval('rerouted.size'), 0, at)
        // asked again for its next hop
        assert.deepEqual([both(w, old[0]), gate(old[0]).said], [['null', 'null'], PASSES], at)

        const fresh = () => {
          const d = w.request(page)
          assert.equal(says(w.route(d)), 'null')
          return d
        }
        const sent = gate(fresh())
        assert.deepEqual([sent.said, sent.told], [PASSES, [false, true, true, false]], at)
        const cached = gate(w.request(page))
        assert.deepEqual([cached.said, cached.told], [PASSES, [false, false, false, false]], at)
        for (const taken of [FOREIGN, BARE, { type: 'http', host: '127.0.0.1', port: 8118 }]) {
          assert.equal(gate(fresh(), taken).said, TAKEN, at)
          assert.equal(gate(w.request(page), taken).said, TAKEN, at)
        }
        assert.deepEqual([gate(w.request({ ...page, cookieStoreId: ID })).said, gate(w.request({ ...page, cookieStoreId: OTHER })).said], ['allow unmanaged', 'allow unchecked'], at)
      }
    }
  }
})

test('a request sent out for Force direct is stopped once its container is off it, whatever takes its place', LIMIT, async () => {
  /** @type {[string, (w: any, list: Record<string, string>) => Promise<unknown>][]} */
  const ways = [
    ['an exit', w => told(w, TO_EXIT)],
    ['no exit', w => told(w, { ...takeOffNew, name: 'Old' })],
    ['deleted', (w, list) => drop(w, list, SIX, 'Old')],
    ['another name', (w, list) => rename(w, list, 'New')],
    ['a new one on the number', (w, list) => make(w, list)]
  ]
  for (const [what, off] of ways) {
    for (const type of ['main_frame', 'image', 'websocket']) {
      for (const tabId of [4, -1]) {
        const list = listsOld()
        const w = await session(onForced(), list)
        const gate = gateOn(w)
        const sent = [null, FOREIGN, { type: 'direct' }].map((via) => {
          const d = w.request({ cookieStoreId: SIX, type, tabId, documentUrl: 'https://example.com/' })
          assert.equal(says(w.route(d)), 'null')
          return { d, via }
        })
        const local = w.request({ cookieStoreId: SIX, type, tabId, documentUrl: 'https://example.com/', url: LOCAL })
        w.route(local)
        await off(w, list)
        for (const { d, via } of sent) assert.match(gate(d, via).said, /^block/, `${what} ${type} ${tabId} ${JSON.stringify(via)}`)
        // nothing to a port on this computer leaves it
        if (what === 'no exit') assert.equal(gate(local).said, 'allow unmanaged')
        assert.doesNotMatch(gate(w.request({ cookieStoreId: SIX, type, tabId, documentUrl: 'https://example.com/' })).said, /forced/)
      }
    }
  }
})

test('the second listener takes back what another extension put on a websocket of a container on Force direct, and a change between the two is judged by the gate', LIMIT, async () => {
  const socket = { cookieStoreId: SIX, type: 'websocket' }
  const w = await session(onForced(), listsOld())
  const gate = gateOn(w)
  const d = w.request(socket)
  assert.deepEqual(both(w, d), ['null', 'null'])
  // the second listener writes no note
  assert.equal(says(lastAnswer(w, w.request(socket))), 'null')
  assert.equal(w.eval('bareAt.size'), 1)
  assert.equal(gate(d).said, PASSES)

  const first = w.request(socket)
  w.route(first)
  await told(w, TO_EXIT)
  assert.equal(gate(first, w.via(lastAnswer(w, first))).said, 'allow unchecked')
  const second = w.request(socket)
  w.route(second)
  await choose(w, 'Old')
  assert.equal(says(lastAnswer(w, second)), 'null')
  assert.equal(gate(second).said, OLD_ROUTE)
  const third = w.request(socket)
  w.route(third)
  await told(w, { ...takeOffNew, name: 'Old' })
  assert.deepEqual([says(lastAnswer(w, third)), gate(third).said], ['direct', OLD_ROUTE])
})

test('a request that is redirected is judged by its latest answer', LIMIT, async () => {
  const w = await session(HAD, listsOld())
  const gate = gateOn(w)
  // from the exit it had to Force direct, with the first answer read by the gate or not
  for (const read of [true, false]) {
    await told(w, TO_EXIT)
    const d = w.request({ cookieStoreId: SIX, type: 'xmlhttprequest' })
    const via = w.via(w.route(d))
    if (read) assert.equal(gate(d, via).said, 'allow unchecked')
    await choose(w, 'Old')
    assert.equal(says(w.route(d)), 'null')
    const out = gate(d)
    assert.deepEqual([out.said, out.told], [PASSES, [false, true, true, false]], String(read))
  }
  // and the other way
  const d = w.request({ cookieStoreId: SIX, type: 'xmlhttprequest' })
  w.route(d)
  await told(w, TO_EXIT)
  assert.equal(gate(d, w.via(w.route(d))).said, 'allow unchecked')
  await choose(w, 'Old')
  // into another container that is on Force direct too, by the first one's note
  await w.set({ containers: { [SIX]: FORCED, [CLOSED]: FORCED }, kept: { [SIX]: chose(), [CLOSED]: chose() } })
  const list = { ...listsOld(), [CLOSED]: 'Old' }
  const two = await session(w.store, list)
  const ask = gateOn(two)
  const sent = two.request({ cookieStoreId: SIX, type: 'xmlhttprequest' })
  assert.deepEqual([says(two.route(sent)), says(two.route(two.request({ cookieStoreId: CLOSED })))], ['null', 'null'])
  assert.equal(ask({ ...sent, cookieStoreId: CLOSED }).said, OLD_ROUTE)
})

test('with ports on this computer allowed, a container on Force direct is answered as for the rest, also once that is off again', LIMIT, async () => {
  const w = await session({ ...onForced(), allowLocal: true }, listsOld())
  const gate = gateOn(w)
  const ask = (/** @type {object} */ over = {}) => {
    const d = w.request({ cookieStoreId: SIX, type: 'xmlhttprequest', url: LOCAL, ...over })
    return { d, a: both(w, d) }
  }
  const on = ask()
  assert.deepEqual([on.a, gate(on.d).said], [['null', 'null'], 'allow loopback'])
  assert.equal(gate(ask().d, FOREIGN).said, TAKEN)
  assert.deepEqual(ask({ type: 'speculative' }).a, ['nowhere', 'nowhere'])
  assert.deepEqual([ask({ cookieStoreId: OTHER }).a, ask({ cookieStoreId: ID }).a], [['null', 'null'], ['direct', 'direct']])
  const { d } = ask()
  const exit = ask({ cookieStoreId: OTHER })
  await told(w, { cmd: 'setAllowLocal', on: false })
  assert.deepEqual([gate(d).said, gate(ask().d).said], [PASSES, PASSES])
  assert.deepEqual(gate(exit.d).told, [false, true, false, false])
})

test('at every step of a change Force direct is answered and passed only while the container is on it', LIMIT, async () => {
  /** @type {[string, string, any, (w: any) => Promise<unknown>, RegExp][]} */
  const changes = [
    ['chosen over no exit', 'direct', { containers: { [OTHER]: ON_EXIT } }, w => choose(w, 'Old'), /^(direct )+(nowhere )*(null )+$/],
    ['chosen over an exit', EXIT.host, {}, w => choose(w, 'Old'), /^(203\.0\.113\.5 )+(nowhere )*(null )+$/],
    ['an exit', 'null', onForced(), w => told(w, TO_EXIT), /^(null )+(nowhere )+(203\.0\.113\.9 )+$/],
    ['no exit', 'null', onForced(), w => told(w, { ...takeOffNew, name: 'Old' }), /^(null )+(direct )+$/],
    ['renamed', 'null', onForced(), (w) => {
      w.fire('identityUpdated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
      return w.eval('serialize(async () => null)')
    }, /^(nowhere )+$/],
    ['deleted', 'null', onForced(), (w) => {
      w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: SIX, name: 'Old' } })
      return w.eval('serialize(async () => null)')
    }, /^(nowhere )+$/],
    ['made anew', 'null', onForced(), (w) => {
      w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'Old' } })
      return w.eval('serialize(async () => null)')
    }, /^(nowhere )+$/]
  ]
  for (const [what, start, store, change, order] of changes) {
    const w = await session({ ...HAD, ...store }, listsOld())
    const gate = gateOn(w)
    const now = w.eval(`() => {
      if (removed.has('${SIX}')) return 'nowhere'
      const c = state.containers['${SIX}']
      return c === undefined ? 'direct' : c.provider === 'direct' ? 'null' : c.ip === '' ? 'nowhere' : c.ip
    }`)
    /** @type {{ type: string, d: any, a: any, id: string }[]} */
    const waiting = []
    let passed = 0
    const send = (/** @type {string} */ id, /** @type {string} */ type) => {
      const d = w.request({ cookieStoreId: id, type })
      const a = w.route(d)
      assert.equal(says(lastAnswer(w, d)), says(a), what)
      // the gate comes any number of steps later
      if (type !== 'speculative') for (let i = 0; i < 12; i++) waiting.push({ type, d: { ...d }, a, id })
      return says(a)
    }
    const judge = (/** @type {any} */ { d, a, id }) => {
      const { said } = gate(d, w.via(a))
      if (id !== SIX) return assert.match(said, /^allow (unmanaged|unchecked)$/, what)
      const mayPass = says(a) === now() && says(a) !== 'nowhere'
      if (said.startsWith('allow')) assert.ok(mayPass, `${what}: ${says(a)} passed as ${said} on ${now()}`)
      if (says(a) === 'null') assert.equal(said === PASSES, mayPass, `${what}: ${said}`)
      if (said === PASSES) passed++
      return undefined
    }
    send(SIX, 'image')
    assert.equal(now(), start, what)
    let seen = ''
    let done = false
    const over = () => {
      done = true
    }
    change(w).then(over, over)
    for (let i = 0, last = false; i < 5000 && !last; i++) {
      last = done
      const answer = send(SIX, 'xmlhttprequest')
      assert.equal(answer, now(), what)
      seen += `${answer} `
      assert.equal(send(SIX, 'speculative'), 'nowhere', what)
      assert.deepEqual([send(ID, 'image'), send(OTHER, 'image')], ['direct', EXIT.host], what)
      // one read twice by the gate is one from cache the second time
      const asked = new Set()
      for (let k = 0; k < waiting.length; k += 7) {
        if (asked.has(waiting[k].d.requestId) || !w.eval('id => bareAt.has(id) || routedAt.has(id) && !routedAt.get(id).gated')(waiting[k].d.requestId)) continue
        asked.add(waiting[k].d.requestId)
        judge(waiting.splice(k, 1)[0])
      }
      await null
    }
    assert.ok(done, what)
    assert.match(seen, order, what)
    const left = new Set()
    for (const one of waiting) {
      if (left.has(one.d.requestId) || !w.eval('id => bareAt.has(id) || routedAt.has(id) && !routedAt.get(id).gated')(one.d.requestId)) continue
      left.add(one.d.requestId)
      judge(one)
    }
    if (/^chosen|exit$/.test(what)) assert.ok(passed > 0, what)
  }
})

// notes of requests that never reach the gate, until the oldest are dropped
/** @param {any} w @param {number} n @param {string} [cookieStoreId] */
const flood = (w, n, cookieStoreId = 'firefox-container-9') => {
  for (let i = 0; i < n; i++) w.route(w.request({ type: 'image', cookieStoreId }))
}

test('a note of Force direct that was dropped still stops its request once the container is off it, and no request of another label', LIMIT, async () => {
  /** @type {[string, (w: any, list: Record<string, string>) => Promise<unknown>, string, string][]} */
  const ways = [
    ['still on it', async () => null, OLD_ROUTE, TAKEN],
    ['no exit', w => told(w, { ...takeOffNew, name: 'Old' }), OLD_ROUTE, OLD_ROUTE],
    ['an exit', w => told(w, TO_EXIT), OLD_ROUTE, TAKEN],
    ['deleted', (w, list) => drop(w, list, SIX, 'Old'), 'block no-proxy', 'block no-proxy']
  ]
  for (const [what, off, said, bareObject] of ways) {
    const list = listsOld()
    const w = await session(onForced(), list)
    const gate = gateOn(w)
    const before = w.request({ cookieStoreId: ID, type: 'image' })
    w.route(before)
    const unasked = w.request({ cookieStoreId: ID, type: 'image' })
    const sent = Array.from({ length: 3 }, () => w.request({ cookieStoreId: SIX, type: 'image' }))
    for (const d of sent) assert.equal(says(w.route(d)), 'null')
    const after = w.request({ cookieStoreId: SIX, type: 'image' })
    flood(w, MOST - 3)
    assert.deepEqual(w.eval('[bareAt.size, [...directFloor]]'), [KEEP, [[SIX, Number(sent[2].requestId)]]], what)
    await off(w, list)
    const [first, second, third] = [gate(sent[0]), gate(sent[1], { type: 'direct' }), gate(sent[2])]
    assert.deepEqual([first.said, first.told, third.said], [said, [false, true, false, true], said], what)
    // { type: 'direct' } is no proxy either
    assert.equal(second.said, what === 'still on it' ? OLD_ROUTE : bareObject, what)
    // another label's below the same number, noted then or not
    for (const d of [before, unasked]) assert.deepEqual([gate(d).said, gate({ ...d, cookieStoreId: undefined }).told[3]], ['allow unmanaged', false], what)
    // above it nothing of this label was dropped
    if (what === 'no exit') assert.deepEqual([gate(after).said, gate(w.request({ cookieStoreId: SIX, type: 'image' })).said], ['allow unmanaged', 'allow unmanaged'])
    if (what === 'still on it') assert.equal(gate(w.request({ cookieStoreId: SIX, type: 'image' })).said, PASSES)
  }
})

test('the number under which a dropped note of Force direct counts never falls, and an id that is no number raises it past all', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const gate = gateOn(w)
  const high = w.request({ cookieStoreId: SIX, type: 'image' })
  w.route(high)
  flood(w, MOST)
  const floor = () => w.eval(`directFloor.get('${SIX}')`)
  assert.equal(floor(), Number(high.requestId))
  // redirected, so its low id is noted anew
  w.route({ ...high, requestId: '7' })
  flood(w, MOST)
  assert.equal(floor(), Number(high.requestId))
  assert.equal(w.eval('directFloor.size'), 1)
  const strange = { ...high, requestId: 'own-1' }
  w.route(strange)
  flood(w, MOST)
  assert.equal(floor(), Infinity)
  await told(w, { ...takeOffNew, name: 'Old' })
  for (const d of [strange, high, w.request({ cookieStoreId: SIX, type: 'image' })]) assert.equal(gate(d).said, OLD_ROUTE)
  assert.equal(gate(w.request({ cookieStoreId: ID, type: 'image' })).said, 'allow unmanaged')
})

test('nobody who has nothing on Force direct has a number for it', LIMIT, async () => {
  const w = await session(HAD, listsOld())
  flood(w, MOST + 1)
  flood(w, MOST + 1, SIX)
  flood(w, MOST + 1, undefined)
  assert.ok(w.eval('notesFloor') > 0)
  assert.equal(w.eval('directFloor.size'), 0)
})

test('a tab that another proxy took from Force direct is clear again once its page went out with none, and not by a page from cache', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  w.tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }, { id: 5, cookieStoreId: SIX, url: 'https://example.com/' }]
  const gate = gateOn(w)
  const flagged = () => w.eval('[...rerouted.keys()]')
  const load = (/** @type {object} */ over = {}, /** @type {any} */ via = null, asked = true) => {
    const d = w.request({ cookieStoreId: SIX, ...over })
    if (asked) w.route(d)
    return gate(d, via).said
  }
  assert.equal(load({}, FOREIGN), TAKEN)
  assert.equal(load({ tabId: 5 }, FOREIGN), TAKEN)
  await w.advance(5)
  assert.deepEqual(flagged(), [4, 5])
  assert.deepEqual([load({}, null, false), flagged()], [PASSES, [4, 5]])
  assert.deepEqual([load({ type: 'image' }), flagged()], [PASSES, [4, 5]])
  assert.deepEqual([load({}, FOREIGN), flagged()], [TAKEN, [4, 5]])
  assert.deepEqual([load(), flagged()], [PASSES, [5]])
  // another container's page clears by its own exit alone
  assert.deepEqual([load({ cookieStoreId: ID, tabId: 5 }), flagged()], ['allow unmanaged', [5]])
  assert.deepEqual([load({ tabId: 5 }), flagged()], [PASSES, []])
})

test('through any order of choices, reports and requests, only a container that is on Force direct is given no proxy, and no exit is left', { timeout: 120_000 }, async () => {
  let given = 0
  let passed = 0
  for (let seed = 1; seed <= 40; seed++) {
    let x = seed * 2654435761 >>> 0
    const next = (/** @type {number} */ n) => {
      x = Math.imul(x ^ x >>> 15, 2246822519) + 0x9e3779b9 >>> 0
      return (x >>> 8) % n
    }
    const list = listsOld()
    let w = await session({ ...HAD, containers: seed % 2 ? { [OTHER]: ON_EXIT } : HAD.containers, strict: seed % 3 > 0 }, list)
    let gate = gateOn(w)
    /** @type {{ d: any, a: any }[]} */
    let sent = []
    /** @type {string[]} */
    const done = []
    for (let i = 0; i < 16; i++) {
      const here = list[SIX]
      const step = next(9)
      done.push(String(step))
      if (step < 2 && here !== undefined) await choose(w, here, next(2) ? 'only' : 'yes')
      else if (step === 2 && here !== undefined) await told(w, { ...TO_EXIT, name: here })
      else if (step === 3 && here !== undefined) await told(w, { ...takeOffNew, name: here })
      else if (step === 4) await make(w, list, SIX, next(2) ? 'Old' : 'New')
      else if (step === 5 && here !== undefined) await drop(w, list, SIX, here)
      else if (step === 6 && here !== undefined) await rename(w, list, next(2) ? 'Old' : 'New')
      else if (step === 7) await told(w, { cmd: 'setAllowLocal', on: next(2) === 1 })
      else if (step === 8) {
        w = await session(w.store, list, next(2) === 1)
        gate = gateOn(w)
        sent = []
      }
      const read = w.eval(`(id) => ({ local: state.allowLocal === true, shut: removed.has(id), entry: state.containers[id], record: kept[id], name: called.get(id), seen: judged.has(id) })`)
      const stands = (/** @type {string} */ id) => {
        const { local, shut, entry, record, name, seen } = read(id)
        const managed = shut || entry !== undefined
        const on = !shut && Boolean(entry) && entry.provider === 'direct' && Boolean(record) && ['only', 'yes'].includes(record.direct) && record.now === name && typeof name === 'string' && seen
        return { local, managed, on, exit: !shut && Boolean(entry) && entry.ip !== '' }
      }
      const label = `seed ${seed}: ${done.join(' ')}`
      for (const { d, a } of sent) {
        const at = stands(d.cookieStoreId)
        const { said } = gate(d, w.via(a))
        const loopback = d.url === LOCAL
        if (said === PASSES) {
          passed++
          assert.ok(at.on && a === null, label)
        }
        // no request the router was asked about leaves an exit bare
        if (at.exit && w.via(a) === null && !loopback) assert.match(said, /^block/, label)
      }
      sent = []
      for (const cookieStoreId of [SIX, ID, OTHER, 'firefox-default', undefined]) {
        const at = stands(String(cookieStoreId))
        for (const type of ['main_frame', 'image', 'xmlhttprequest', 'websocket', 'speculative']) {
          for (const url of ['https://example.com/', LOCAL]) {
            const d = w.request({ cookieStoreId, type, url, tabId: next(2) ? 4 : -1 })
            const a = w.route(d)
            for (const answer of [a, lastAnswer(w, d)]) {
              if (answer === null) {
                given++
                assert.ok((at.local && url === LOCAL && at.managed) || (at.on && type !== 'speculative'), `${label} ${type} ${cookieStoreId}`)
              } else if (at.managed) assert.equal(answer[0].type, 'socks', label)
              else assert.ok(['direct', 'nowhere'].includes(says(answer)), label)
            }
            if (type !== 'speculative') sent.push({ d, a })
          }
        }
      }
    }
  }
  assert.ok(given > 500 && passed > 100, `${given} ${passed}`)
})

/** @type {[string, string][]} */
const REPORTS = [['identityCreated', 'Old'], ['identityCreated', 'New'], ['identityUpdated', 'New'], ['identityRemoved', 'Old']]

// runs then() during the next write of the assignments, before or after they are stored
/** @param {any} w @param {boolean} stored @param {() => void} then */
const inWrite = (w, stored, then) => {
  const { local } = w.ctx.browser.storage
  const real = local.set
  local.set = async (/** @type {Record<string, unknown>} */ items) => {
    if (!('containers' in items)) return real(items)
    local.set = real
    if (!stored) then()
    await real(items)
    if (stored) then()
  }
}
/** @param {any} w */
const damage = async (w) => {
  await w.set({ containers: 'x' })
  await w.advance(50)
  assert.notEqual(w.eval('state.damaged'), '')
}
/** @param {any} w @param {string} event @param {string} name @param {string} [id] */
const report = (w, event, name, id = SIX) => w.fire(event, { contextualIdentity: { cookieStoreId: id, name } })

test('what Firefox reports while damaged assignments are being saved is stored as well, with the read after it failing or not', LIMIT, async () => {
  for (const [event, name] of REPORTS) {
    for (const stored of [false, true]) {
      for (const failing of [false, true]) {
        const label = `${event} ${name} ${stored} ${failing}`
        const w = await session(onForced(), listsOld())
        await damage(w)
        inWrite(w, stored, () => {
          report(w, event, name)
          if (failing) w.failReads = 99
        })
        assert.deepStrictEqual([await told(w, { cmd: 'saveAssignments' }), fares(w)], [{ ok: true }, 'nowhere'], label)
        await w.advance(50)
        // Bulkhead stops here, or once storage can be read again
        for (const wait of [0, 60_000]) {
          if (wait) w.failReads = 0
          await w.advance(wait)
          assert.deepStrictEqual([fares(w), 'direct' in w.store.kept[SIX]], ['nowhere', false], `${label} ${wait}`)
          assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, `${label} ${wait}`)
        }
      }
    }
  }
})

test('what Firefox reports after damaged assignments were saved and before they are read is stored at once', LIMIT, async () => {
  for (const [event, name] of REPORTS) {
    const w = await session(onForced(), listsOld())
    await damage(w)
    inWrite(w, true, () => {
      w.failReads = 99
    })
    assert.deepStrictEqual([await told(w, { cmd: 'saveAssignments' }), fares(w)], [{ ok: true }, 'forced'], event)
    report(w, event, name)
    await w.advance(50)
    assert.deepStrictEqual([fares(w), w.eval('state.damaged') !== '', 'direct' in w.store.kept[SIX]], ['nowhere', true, false], event)
    assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, event)
  }
})

test('a report during a save that storage does not take is stored by a later try, or by the next save', LIMIT, async () => {
  for (const [event, name] of REPORTS) {
    // the assignments are stored and the report is not
    for (const stored of [false, true]) {
      /** @type {() => void} */
      let mend = () => {}
      const w = await session(onForced(), listsOld())
      await damage(w)
      inWrite(w, stored, () => {
        report(w, event, name)
        mend = failWrites(w, Infinity)
      })
      assert.deepStrictEqual([await told(w, { cmd: 'saveAssignments' }), fares(w)], [{ ok: true }, 'nowhere'], event)
      mend()
      await w.advance(6000)
      assert.equal('direct' in w.store.kept[SIX], false, `${event} ${stored}`)
      assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT, `${event} ${stored}`)
    }

    // neither is
    const other = await session(onForced(), listsOld())
    await damage(other)
    const before = JSON.stringify(other.store)
    failWrites(other, 1)
    const pressed = told(other, { cmd: 'saveAssignments' })
    report(other, event, name)
    assert.equal((await pressed).ok, false, event)
    await other.advance(6000)
    // what is stored beside a damaged list stays as it is
    assert.deepStrictEqual([fares(other), JSON.stringify(other.store)], ['nowhere', before], event)
    assert.deepStrictEqual([await told(other, { cmd: 'saveAssignments' }), 'direct' in other.store.kept[SIX]], [{ ok: true }, false], event)
    assert.deepStrictEqual(await laterStarts(other, 'Old'), SHUT, event)
  }
})

test('a container made on the number of one with an exit while damaged assignments are being saved stays blocked after a restart', LIMIT, async () => {
  for (const stored of [false, true]) {
    const list = listsOld()
    const w = await session(HAD, list)
    await damage(w)
    inWrite(w, stored, () => report(w, 'identityCreated', 'New'))
    assert.deepStrictEqual([await told(w, { cmd: 'saveAssignments' }), fares(w)], [{ ok: true }, 'nowhere'])
    await w.advance(50)
    assert.deepStrictEqual(await laterStarts(w, 'New'), SHUT)
    assert.deepStrictEqual(await laterStarts(w, 'Old'), [EXIT.host, EXIT.host, EXIT.host])
  }
})

test('a container on Force direct that is renamed, deleted or replaced while a reset is written stays blocked after a restart', LIMIT, async () => {
  for (const [event, name] of REPORTS) {
    for (const stored of [false, true]) {
      for (const failing of [false, true]) {
        const label = `${event} ${name} ${stored} ${failing}`
        // the last one is blocked from the start, for its name
        const w = await session({ ...onForced(), containers: { [SIX]: FORCED, [ID]: FORCED, [OTHER]: ON_EXIT, [CLOSED]: ON_EXIT }, kept: { [SIX]: chose(), [ID]: chose('yes', 'Personal'), [CLOSED]: ENDED } }, { ...listsOld(), [CLOSED]: 'New' })
        assert.equal(fares(w, CLOSED), 'nowhere')
        await damage(w)
        inWrite(w, stored, () => {
          report(w, event, name)
          if (failing) w.failReads = 99
          // another one is renamed while that is being stored
          inWrite(w, true, () => report(w, 'identityUpdated', 'Home', ID))
        })
        assert.deepStrictEqual([await told(w, { cmd: 'resetAssignments' }), fares(w), fares(w, ID)], [{ ok: true }, 'nowhere', 'direct'], label)
        for (const wait of [50, 60_000]) {
          await w.advance(wait)
          assert.deepStrictEqual([fares(w), fares(w, ID), w.store.containers, w.store.kept], ['nowhere', 'direct', { [SIX]: MARK, [CLOSED]: MARK }, {}], `${label} ${wait}`)
          for (const next of ['Old', 'New']) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${label} ${wait} ${next}`)
          w.failReads = 0
        }
        assert.equal(fares(w, OTHER), 'direct', label)
      }
    }
  }
})

test('a name that is not known on either side does not vouch for Force direct', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  for (const none of ['null', 'undefined']) assert.equal(w.eval(`((id) => { kept[id].now = ${none}; called.set(id, ${none}); return vouched(id) })('${SIX}')`), false, none)
})

test('a way off Force direct keeps the record of a number Firefox has given out again', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const answer = `JSON.stringify(answered('${SIX}', 'Old', { provider: 'direct' }))`
  assert.equal(w.eval(answer), 'null')
  assert.deepStrictEqual(JSON.parse(w.eval(`made.add('${SIX}'); ${answer}`)), { ...ENDED, bare: 'yes' })
})

test('an entry for Force direct that no record vouches for is not in force for one step of the read that finds it', LIMIT, async () => {
  for (const [containers, order] of /** @type {[object, RegExp][]} */ ([
    [{ [SIX]: ON_EXIT, [OTHER]: ON_EXIT }, /^(203\.0\.113\.5 )+(nowhere )+$/],
    [{ [OTHER]: ON_EXIT }, /^(direct )+(nowhere )+$/]
  ])) {
    const w = await session({ ...HAD, containers }, listsOld())
    let done = false
    w.set({ containers: { [SIX]: FORCED, [OTHER]: ON_EXIT } }).then(() => w.eval('serialize(async () => null)')).then(() => {
      done = true
    })
    let seen = ''
    for (let i = 0; i < 5000 && !done; i++) {
      const d = w.request({ cookieStoreId: SIX, type: 'image' })
      const [first, last] = both(w, d)
      assert.equal(first, last)
      seen += `${first} `
      await null
    }
    assert.ok(done)
    assert.match(seen, order)
    // the word goes too, or it would not count as an entry nothing can use
    assert.equal(w.eval(`state.containers['${SIX}'].provider`), '')
  }
})

test('a preconnect of a container on Force direct to a port on this computer goes nowhere, whatever rule is asked first', LIMIT, async () => {
  const w = await session({ ...onForced(), allowLocal: true }, listsOld())
  const { refusesRoute } = w.ctx
  for (const stand of [refusesRoute, () => false]) {
    w.ctx.refusesRoute = stand
    for (const url of [LOCAL, 'https://example.com/']) {
      for (const tabId of [-1, 4]) assert.deepEqual(both(w, w.request({ cookieStoreId: SIX, type: 'speculative', url, tabId })), ['nowhere', 'nowhere'], url)
    }
    assert.deepEqual(both(w, w.request({ cookieStoreId: SIX, type: 'image', url: LOCAL })), ['null', 'null'])
  }
})

test('a flood of requests with no label drops no note under a container\'s number', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const gate = gateOn(w)
  for (const cookieStoreId of [undefined, '']) {
    const first = w.request({ type: 'image', cookieStoreId })
    assert.equal(says(w.route(first)), 'direct')
    for (let i = 0; i < MOST; i++) w.route(w.request({ type: 'image', cookieStoreId }))
    assert.ok(w.eval('notesFloor') >= Number(first.requestId))
    assert.equal(w.eval('directFloor.size'), 0)
    assert.deepEqual(gate(first).told, [false, true, false, false])
  }
  // one of the container's own that is older than what was dropped
  assert.deepEqual(gate(w.request({ cookieStoreId: SIX, type: 'image', requestId: '1' })).told, [false, true, false, false])
})

// what the router, the listener after it and the gate make of one request
/** @param {any} w @param {string} [id] @returns {[string, string, boolean]} */
const sentBy = (w, id = SIX) => {
  const d = w.request({ cookieStoreId: id, type: 'image' })
  const a = w.route(d)
  return [says(a), says(lastAnswer(w, d)), w.gate({ ...d, proxyInfo: w.via(a) }).cancel !== true]
}
const IN_FORCE = ['null', 'null', true]
const STOPPED = ['nowhere', 'nowhere', false]

test('the router answers for Force direct as it stands after a start, a report and a way off', LIMIT, async () => {
  for (const [name, says] of /** @type {[string | undefined, any][]} */ ([['Old', IN_FORCE], ['New', STOPPED], [undefined, STOPPED]])) {
    let w = await restarted({ store: onForced() }, name)
    for (const byFirefox of [false, true]) {
      assert.deepStrictEqual(sentBy(w), says, name)
      w = await restarted(w, name, byFirefox)
    }
    assert.deepStrictEqual(sentBy(await restarted(w, 'Old')), name === 'New' ? STOPPED : IN_FORCE, name)
  }
  for (const how of /** @type {const} */ (['refuses', 'never answers'])) {
    const { w, ff } = await listless({ containers: { [SIX]: FORCED }, kept: { [SIX]: chose() } }, how)
    assert.deepStrictEqual(sentBy(w), STOPPED, how)
    ff.list = { [SIX]: 'Old' }
    await w.advance(15_000)
    assert.deepStrictEqual(sentBy(w), IN_FORCE, how)
  }
  for (const [event, name] of [...REPORTS, ['identityUpdated', 'Old']]) {
    const says = event === 'identityUpdated' && name === 'Old' ? IN_FORCE : STOPPED
    const w = await session(onForced(), listsOld())
    report(w, event, name)
    assert.deepStrictEqual(sentBy(w), says, event)
    await w.advance(50)
    assert.deepStrictEqual([sentBy(w), sentBy(await restarted(w, 'Old')), sentBy(await restarted(w, 'Old', false))], [says, says, says], event)
  }
  for (const [what, msg, host, meanwhile] of WAYS_OFF) {
    const w = await beforeOff(what, 'only')
    at(w, 'written', () => {
      w.failReads = 99
    })
    await told(w, msg)
    assert.deepStrictEqual(sentBy(w), [meanwhile, meanwhile, meanwhile === 'direct'], what)
    w.failReads = 0
    await w.advance(60_000)
    assert.deepStrictEqual(sentBy(w).slice(0, 2), [host, host], what)
  }
})

test('the router answers for Force direct through damage, a save and reads that fail', LIMIT, async () => {
  const others = (/** @type {any} */ w) => [sentBy(w, ID)[0], sentBy(w, OTHER)[0]]
  for (const junk of ['x', null, 7]) {
    const w = await session(onForced(), listsOld())
    await w.set({ containers: junk })
    await w.advance(2000)
    // what was in force stays until the user decides
    assert.notEqual(w.eval('state.damaged'), '')
    assert.deepStrictEqual([sentBy(w), others(w)], [IN_FORCE, ['direct', EXIT.host]], String(junk))
    const start = await restarted(w, 'Old')
    assert.deepStrictEqual([sentBy(start), others(start)], [STOPPED, ['nowhere', 'nowhere']], String(junk))
    assert.deepStrictEqual(await told(w, { cmd: 'saveAssignments' }), { ok: true })
    for (const x of [w, await restarted(w, 'Old'), await restarted(w, 'Old', false)]) assert.deepStrictEqual([sentBy(x), others(x)], [IN_FORCE, ['direct', EXIT.host]], String(junk))
    assert.deepStrictEqual(sentBy(await restarted(w, 'New')), STOPPED, String(junk))
  }
  const w = await session(onForced(), listsOld())
  w.failReads = 4
  await w.set({ strict: false })
  await w.advance(20)
  assert.ok(w.failReads > 0)
  assert.deepStrictEqual(sentBy(w), IN_FORCE)
  await w.advance(60_000)
  assert.deepStrictEqual([w.failReads, sentBy(w)], [0, IN_FORCE])

  const first = world(JSON.parse(JSON.stringify(onForced())))
  first.ctx.browser.contextualIdentities.query = async () => Object.entries(listsOld()).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
  first.failReads = 2
  const early = first.request({ cookieStoreId: SIX, type: 'image' })
  const waits = first.route(early)
  await first.advance(20)
  assert.deepStrictEqual([says(await waits), sentBy(first)], ['nowhere', STOPPED])
  assert.equal(gateOn(first)(early).said, OLD_ROUTE)
  await first.advance(10_000)
  assert.deepStrictEqual(sentBy(first), IN_FORCE)
})

test('a request sent out for Force direct is stopped after a reset, also when the read after it fails', LIMIT, async () => {
  for (const type of ['main_frame', 'image', 'websocket']) {
    for (const failing of [false, true]) {
      const w = await beforeOff('a reset', 'only')
      const gate = gateOn(w)
      const sent = [null, FOREIGN, { type: 'direct' }].map((via) => {
        const d = w.request({ cookieStoreId: SIX, type })
        assert.equal(says(w.route(d)), 'null')
        return { d, via }
      })
      if (failing) {
        at(w, 'written', () => {
          w.failReads = 99
        })
      }
      assert.deepStrictEqual(await told(w, { cmd: 'resetAssignments' }), { ok: true })
      for (const { d, via } of sent) assert.equal(gate(d, via).said, OLD_ROUTE, `${type} ${failing} ${JSON.stringify(via)}`)
      const next = w.request({ cookieStoreId: SIX, type })
      assert.deepStrictEqual([says(w.route(next)), gate(next).said], ['direct', 'allow unmanaged'], type)
    }
  }
})

test('a check of the exit a container had goes nowhere once the container is on Force direct', LIMIT, async () => {
  const w = await session(HAD, listsOld())
  const gate = gateOn(w)
  const token = 'c'.repeat(32)
  w.eval(`state.issued.set('${token}', { kind: 'check', url: 'https://check.example/', id: '${SIX}', used: false })`)
  const check = () => w.request({ cookieStoreId: 'firefox-default', tabId: -1, type: 'xmlhttprequest', originUrl: w.SELF, documentUrl: w.SELF, url: `https://check.example/#bkh_probe=${token}` })
  assert.deepEqual(both(w, check()), [EXIT.host, EXIT.host])
  await choose(w, 'Old')
  assert.equal(fares(w), 'forced')
  const d = check()
  assert.deepEqual(both(w, d), ['nowhere', 'nowhere'])
  for (const via of [null, { type: 'direct' }]) assert.match(gate(d, via).said, /^block/)
})

test('a fault in the router sends a request of a container on Force direct nowhere', LIMIT, async () => {
  const w = await session({ ...onForced(), allowLocal: true }, listsOld())
  const gate = gateOn(w)
  for (const rule of ['strayCheck', 'refusesRoute', 'configOf', 'isLoopbackUrl']) {
    const real = w.ctx[rule]
    w.ctx[rule] = () => {
      throw new Error('fault')
    }
    const d = w.request({ cookieStoreId: SIX, type: 'image' })
    const got = both(w, d)
    w.ctx[rule] = real
    assert.deepEqual([got, gate(d).said], [['nowhere', 'nowhere'], OLD_ROUTE], rule)
  }
  assert.deepStrictEqual(sentBy(w), IN_FORCE)
})

test('a request with a note of its own is judged by that, not by an older one that was dropped', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const gate = gateOn(w)
  const low = w.request({ cookieStoreId: SIX, type: 'image' })
  w.route(w.request({ cookieStoreId: SIX, type: 'image' }))
  flood(w, MOST)
  assert.ok(w.eval(`directFloor.get('${SIX}')`) > Number(low.requestId))
  await told(w, { ...takeOffNew, name: 'Old' })
  // redirected, so its low id is noted anew
  assert.equal(says(w.route(low)), 'direct')
  const out = gate(low)
  assert.deepEqual([out.said, out.told], ['allow unmanaged', [false, true, false, false]])
})

test('a note of Force direct is gone once the gate has read it', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const gate = gateOn(w)
  const d = w.request({ cookieStoreId: SIX, type: 'image' })
  w.route(d)
  assert.equal(gate(d).said, PASSES)
  await told(w, { ...takeOffNew, name: 'Old' })
  // its next hop comes from cache, so the router is not asked
  const out = gate(d)
  assert.deepEqual([out.said, out.told, w.eval('bareAt.size')], ['allow unmanaged', [false, false, false, false], 0])
})

test('the router keeps to Force direct for a page load whose tab has moved by the redirect', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const load = w.request({ cookieStoreId: SIX, type: 'main_frame' })
  assert.equal(says(w.route(load)), 'null')
  const moved = { ...load, tabId: -1, url: 'https://example.com/next' }
  assert.deepEqual(both(w, moved), ['null', 'null'])
  // one that never had a tab is for a thumbnail
  assert.deepEqual(both(w, w.request({ cookieStoreId: SIX, type: 'main_frame', tabId: -1 })), ['nowhere', 'nowhere'])
})

const fs = require('node:fs')
const path = require('node:path')
const NO_BOX = 'firefox-default'
const PRIVATE = 'firefox-private'
const SETTLES = 3500
const TRIES = 5000
const TELL_FIRST = 'tell'

// Tabs as Firefox has them: a load is asked about at the router and a moment
// later at the gate, and a reload takes the place of one still on its way.
// `lines` are connections by label, for a forced reload to close.
/** @param {Record<string, unknown>} [storage] @param {{ windows?: any[], create?: number, load?: number, rig?: (b: any) => void }} [o] */
const onClock = async (storage = {}, o = {}) => {
  const w = world({ customExits: [EXIT, SPARE], ...storage }, [], o.rig, true)
  Object.assign(w, { createTakes: o.create ?? 3, loadTakes: o.load ?? 2, open: o.windows || [{ id: 1, type: 'normal', incognito: false, focused: true }], made: 0, lines: [], loads: [], calls: [], running: new Map(), writes: [], isolation: async () => ({ value: false }) })
  const b = w.ctx.browser
  const timer = w.ctx.setTimeout
  let last = 0
  w.ctx.setTimeout = (/** @type {Function} */ fn, ms = 0) => {
    const id = ++last
    // other things wait as long as a try does
    if (/settled|closeFailed/.test(String(fn))) w.running.set(id, ms)
    else w.running.set(id, 0)
    timer(() => {
      if (w.running.delete(id)) fn()
    }, ms)
    return id
  }
  w.ctx.clearTimeout = (/** @type {number} */ id) => w.running.delete(id)
  const wait = (/** @type {number} */ ms) => new Promise(resolve => timer(resolve, ms))
  const find = (/** @type {number} */ id) => w.helpers.find((/** @type {any} */ h) => h.id === id && !h.gone)
  const load = async (/** @type {any} */ tab, /** @type {string} */ kind) => {
    const turn = tab.turn = (tab.turn || 0) + 1
    const d = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: tab.cookieStoreId })
    const via = w.via(await w.routed(d))
    await wait(w.loadTakes)
    if (tab.turn !== turn) return
    w.loads.push(`${kind} ${w.now - w.t0}`)
    if (kind === 'forced' && via && via.host === 'bulkhead.invalid') {
      for (const c of w.lines) if (c.label === tab.cookieStoreId && !c.closed && w.now >= (c.up || 0)) c.closed = w.now
    }
    assert.deepEqual(w.gate({ ...d, proxyInfo: via }), { cancel: true })
  }
  b.windows.getAll = async () => w.open.map((/** @type {any} */ x) => ({ ...x }))
  b.privacy.websites.firstPartyIsolate.get = () => w.isolation()
  b.tabs.create = async (/** @type {any} */ o) => {
    w.calls.push(`create ${w.now - w.t0}`)
    if (w.refuses) throw new Error(w.refuses)
    const tab = { ...o, id: 9000 + w.made++, gone: false }
    await wait(w.createTakes)
    w.helpers.push(tab)
    load(tab, 'first')
    return { id: tab.id }
  }
  b.tabs.reload = async (/** @type {number} */ id, /** @type {any} */ how) => {
    w.calls.push(`reload ${id} ${how && how.bypassCache === true ? 'forced' : 'plain'} ${w.now - w.t0}`)
    const tab = find(id)
    if (!tab) throw new Error(`Invalid tab ID: ${id}`)
    if (!w.mute) load(tab, how && how.bypassCache === true ? 'forced' : 'plain')
  }
  b.tabs.remove = async (/** @type {number} */ id) => {
    w.calls.push(`remove ${id}`)
    const tab = find(id)
    if (!tab) throw new Error(`Invalid tab ID: ${id}`)
    tab.gone = true
    tab.turn++
  }
  const { set, remove } = b.storage.local
  b.storage.local.set = async (/** @type {any} */ x) => {
    if (w.failWrites) throw new Error('storage took nothing')
    w.writes.push(Object.keys(x))
    return set(x)
  }
  b.storage.local.remove = async (/** @type {string} */ k) => {
    if (w.failWrites) throw new Error('storage took nothing')
    w.writes.push([`- ${k}`])
    return remove(k)
  }
  w.t0 = w.now
  await w.advance(50)
  w.t0 = w.now
  return w
}

/** @param {any} w @param {string} [id] @returns {string} the step of a row, its cause and nothing else */
const stepOf = (w, id = ID) => w.eval(`(() => { const s = state.toClose.get('${id}'); return s ? s.why ? s.word + ' ' + s.why : s.word : 'none' })()`)
// where a request goes, and whether the gate lets it
/** @param {any} w @param {Record<string, unknown>} [over] @returns {string} */
const goes = (w, over = {}) => {
  const d = w.request({ type: 'xmlhttprequest', ...over })
  const a = w.route(d)
  const out = w.gate({ ...d, proxyInfo: w.via(a) })
  w.eval('blockLog').splice(0)
  return `${says(a)}${out.cancel ? ' blocked' : ''}`
}
const HELD_SHUT = 'nowhere blocked'
const firstExit = (over = {}) => ({ cmd: 'assign', cookieStoreId: ID, host: `custom:${EXIT.id}`, told: true, ...over })
const helpersLeft = (/** @type {any} */ w) => w.helpers.filter((/** @type {any} */ h) => !h.gone).length
// the two waits of a step, which nothing may leave running once it is over
const waitsLeft = (/** @type {any} */ w) => [...w.running.values()].filter(ms => ms > 0).length
const asPage = async (/** @type {any} */ w, id = ID) => {
  const c = (await w.message({ cmd: 'getState' }, SETTINGS)).containers[id]
  return c && [c.gate.open, c.gate.reason, c.closeWhy]
}
const opened = async (/** @type {any} */ w, id = ID, where = EXIT.host) => {
  assert.deepStrictEqual([stepOf(w, id), goes(w, { cookieStoreId: id }), helpersLeft(w), waitsLeft(w), 'toClose' in w.store], ['none', where, 0, 0, false])
}
const shutFor = (/** @type {any} */ w, /** @type {string} */ why, id = ID) => {
  assert.deepStrictEqual([stepOf(w, id), goes(w, { cookieStoreId: id }), goes(w, { cookieStoreId: id, type: 'main_frame' })], [why, HELD_SHUT, HELD_SHUT])
}

// every state a row can be in with no exit in force
/** @type {Record<string, [string, () => Record<string, unknown>]>} */
const WITHOUT = {
  'no entry': [ID, () => ({})],
  'an entry beside it': [ID, () => ({ containers: { [OTHER]: ON_EXIT } })],
  'allowed without an exit': [ID, () => ({ containers: { [ID]: MARK }, nameSalt: SALT, kept: { [ID]: by({ ask: [], now: ID, bare: 'yes', was: [] }) } })],
  'on Force direct': [ID, () => ({ containers: { [ID]: FORCED }, nameSalt: SALT, kept: { [ID]: chose('only', ID) } })],
  'a blocked number': [ID, () => ({ containers: { [ID]: MARK } })],
  'a blocked number with its exit stored': [ID, () => ({ containers: { [ID]: ON_SPARE }, nameSalt: SALT, kept: { [ID]: by({ ask: [], now: 'Old', was: [] }) } })],
  'an entry nothing can route': [ID, () => ({ containers: { [ID]: { provider: 'ivpn', ip: '10.0.0.1', port: 1080, host: 'x' } } })],
  'No container': [NO_BOX, () => ({})],
  'Private windows': [PRIVATE, () => ({})]
}
const EITHER = [`custom:${EXIT.id}`, 'tor:tor']
const ALL_WINDOWS = () => [{ id: 1, type: 'normal', incognito: false, focused: true }, { id: 5, type: 'normal', incognito: true, focused: false }]

test('a row without an exit that gets one stays blocked until the closing step is done, from every state and through both presses', LIMIT, async () => {
  for (const [name, [id, store]] of Object.entries(WITHOUT)) {
    for (const host of EITHER) {
      const w = await onClock(store(), { windows: ALL_WINDOWS() })
      const what = `${name}, ${host}`
      assert.deepEqual({ ...await w.message(firstExit({ cookieStoreId: id, host })) }, { ok: true }, what)
      assert.equal(stepOf(w, id), 'closing', what)
      assert.deepStrictEqual(w.store.toClose, [id], what)
      for (const [ms, tabs] of [[0, 0], [100, 1], [SETTLES - 102, 1]]) {
        await w.advance(ms)
        assert.equal(goes(w, { cookieStoreId: id }), HELD_SHUT, `${what} at ${w.now - w.t0}`)
        assert.equal(helpersLeft(w), tabs, `${what} at ${w.now - w.t0}`)
      }
      await w.advance(10)
      await opened(w, id, host === 'tor:tor' ? '127.0.0.1' : EXIT.host)
      const [tab] = w.helpers
      assert.deepEqual([w.helpers.length, tab.cookieStoreId, tab.windowId, tab.active, tab.index > 9999], [1, id, id === PRIVATE ? 5 : 1, false, true], what)
      assert.deepEqual(w.calls.map((/** @type {string} */ c) => c.replace(/ \d+$/, '')), ['create', 'reload 9000 forced', 'reload 9000 forced', 'remove'], what)
    }
  }
})

test('from one exit to another there is no closing step, no tab and no mark to give, in any health', LIMIT, async () => {
  for (const id of [ID, NO_BOX, PRIVATE]) {
    for (const check of ['off', 'reach', 'ipify']) {
      for (const health of ['up', 'reachable', 'unchecked', 'unknown', 'down', 'misrouted', 'taken', 'checkfail', 'pagesfail']) {
        const w = await onClock({ containers: { [id]: ON_EXIT }, customExits: [{ ...EXIT, check }, SPARE] })
        w.eval(`state.containers['${id}'].health = '${health}'`)
        assert.deepEqual({ ...await w.message(firstExit({ cookieStoreId: id, host: `custom:${SPARE.id}`, told: undefined })) }, { ok: true })
        assert.deepEqual([stepOf(w, id), goes(w, { cookieStoreId: id }), w.calls, 'toClose' in w.store], ['none', SPARE.host, [], false], `${id} ${check} ${health}`)
      }
    }
  }
})

test('before the first read the stored entry says whether a row has an exit', LIMIT, async () => {
  for (const [entry, steps] of /** @type {[any, boolean][]} */ ([[ON_SPARE, false], [undefined, true], [{ provider: 'ivpn' }, true]])) {
    const w = await onClock({ containers: entry ? { [ID]: entry } : {} }, { rig: (b) => {
      const { get } = b.storage.local
      let first = true
      b.storage.local.get = async (/** @type {any} */ k) => {
        if (first && Array.isArray(k) && k.includes('hardening')) {
          first = false
          throw new Error('storage did not answer')
        }
        return get(k)
      }
    } })
    assert.equal(w.eval('listTaken'), false)
    if (steps) {
      const out = await w.message(firstExit({ told: undefined }))
      assert.deepEqual([out.code, w.writes], [TELL_FIRST, []])
    }
    const said = w.message(firstExit(steps ? {} : { told: undefined }))
    await w.advance(20)
    assert.equal((await said).ok, true)
    assert.deepStrictEqual([stepOf(w), w.store.toClose], steps ? ['closing', [ID]] : ['none', undefined])
    await w.advance(5000)
    await opened(w)
  }
})

test('a press that opens a tab says the user was told, or it changes nothing', LIMIT, async () => {
  for (const [name, [id, store]] of Object.entries(WITHOUT)) {
    for (const host of [...EITHER, 'tor:gone']) {
      for (const mark of [undefined, false, null, 1, 'true', {}]) {
        const w = await onClock(store(), { windows: ALL_WINDOWS() })
        const before = JSON.stringify([w.store, w.webrtc, w.prediction, await w.message({ cmd: 'getState' }, SETTINGS)])
        const was = goes(w, { cookieStoreId: id })
        const out = await w.message(firstExit({ cookieStoreId: id, host, told: mark }))
        assert.deepEqual([out.ok, out.code], [false, TELL_FIRST], `${name} ${host} ${mark}`)
        await w.advance(10)
        assert.equal(JSON.stringify([w.store, w.webrtc, w.prediction, await w.message({ cmd: 'getState' }, SETTINGS)]), before, name)
        assert.deepEqual([w.writes, w.calls, stepOf(w, id), goes(w, { cookieStoreId: id })], [[], [], 'none', was], name)
      }
    }
  }
})

test('a call from inside that forgets to say so is refused too', LIMIT, async () => {
  const w = await onClock()
  for (const host of EITHER) assert.equal((await w.eval(`assign('${ID}', '${host}')`)).code, TELL_FIRST)
  assert.deepEqual([w.writes, w.calls], [[], []])
  assert.equal((await w.eval(`assign('${ID}', '${EITHER[0]}', undefined, true)`)).ok, true)
  assert.equal(stepOf(w), 'closing')
})

test('damaged settings, an early press and a container that is gone are told ahead of the mark', LIMIT, async () => {
  const damaged = await onClock({ containers: 'junk' })
  assert.equal((await damaged.message(firstExit({ told: undefined }))).code, 'damaged')
  const early = await onClock({ containers: { [ID]: MARK }, nameSalt: SALT, kept: { [ID]: by({ ask: [], now: ID, bare: 'yes', was: [] }) } }, { rig: (b) => {
    const { get } = b.storage.local
    b.storage.local.get = async (/** @type {any} */ k) => {
      if (Array.isArray(k) && k.includes('hardening')) throw new Error('storage did not answer')
      return get(k)
    }
  } })
  assert.equal((await early.message(firstExit({ told: undefined }))).code, 'starting')
  const w = await onClock()
  assert.equal((await w.message(firstExit({ cookieStoreId: 'firefox-container-77', told: undefined }))).code, 'gone')
})

test('while a step runs another exit needs no mark and does not open the row, and after a failed one it does', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(1000)
  assert.deepEqual({ ...await w.message(firstExit({ host: `custom:${SPARE.id}`, told: undefined })) }, { ok: true })
  assert.deepEqual([stepOf(w), goes(w), w.helpers.length], ['closing', HELD_SHUT, 1])
  await w.advance(2600)
  await opened(w, ID, SPARE.host)
  assert.equal(w.helpers.length, 1)

  const x = await onClock()
  await x.message(firstExit())
  await x.advance(100)
  await x.ctx.browser.tabs.remove(9000)
  await x.advance(4000)
  shutFor(x, 'close-failed closed')
  const other = { host: `custom:${SPARE.id}` }
  assert.equal((await x.message(firstExit({ ...other, told: undefined }))).code, TELL_FIRST)
  shutFor(x, 'close-failed closed')
  assert.equal((await x.message(firstExit(other))).ok, true)
  assert.equal(stepOf(x), 'closing')
  await x.advance(20)
  await opened(x, ID, SPARE.host)
})

test('at each turn of a first exit the row goes nowhere from the write on, and the list is in the same write as the exit', LIMIT, async () => {
  for (const [name, [id, store]] of Object.entries(WITHOUT)) {
    for (const host of EITHER) {
      const w = await onClock(store(), { windows: ALL_WINDOWS() })
      const was = goes(w, { cookieStoreId: id })
      let stored = false
      const { set } = w.ctx.browser.storage.local
      w.ctx.browser.storage.local.set = async (/** @type {any} */ x) => {
        if (x.containers && !stored) {
          assert.deepStrictEqual([...x.toClose], [id], name)
          await set(x)
          stored = true
          return
        }
        await set(x)
      }
      let answered = false
      w.message(firstExit({ cookieStoreId: id, host })).then(() => {
        answered = true
      })
      let after = 0
      for (let i = 0; i < 4000 && !answered; i++) {
        await null
        const now = goes(w, { cookieStoreId: id })
        const label = goes(w, { cookieStoreId: id, type: 'speculative' })
        // one turn is Firefox's own, between storage's word and Bulkhead's
        if (stored) after++
        if (after > 3) assert.deepEqual([now, label], [HELD_SHUT, HELD_SHUT], `${name} ${host} turn ${i}`)
        else assert.ok(now === was || now === HELD_SHUT, `${name} ${now}`)
        if (i % 50 === 49) await new Promise(resolve => setImmediate(resolve))
      }
      assert.ok(answered && after > 3, `${name} ${host}`)
      await w.advance(SETTLES - 50)
      assert.equal(goes(w, { cookieStoreId: id }), HELD_SHUT)
    }
  }
})

test('the hold puts nothing in the list of exits, and the listener last in line moves at the read of a first exit', LIMIT, async () => {
  const w = await onClock()
  const tries = () => w.logs.filter((/** @type {string} */ l) => l.includes('tail frame failed')).length
  const before = tries()
  const { get } = w.ctx.browser.storage.local
  let go = () => {}
  const hangs = new Promise((resolve) => {
    go = () => resolve(undefined)
  })
  w.ctx.browser.storage.local.get = async (/** @type {any} */ k) => {
    if (Array.isArray(k) && k.includes('hardening')) await hangs
    return get(k)
  }
  const said = w.message(firstExit())
  await w.advance(SETTLES + 100)
  assert.deepEqual([w.eval('Object.keys(state.containers).length'), tries(), stepOf(w)], [0, before, 'closing'])
  // seen at the gate and gone, with the exit still unread
  assert.equal(helpersLeft(w), 0)
  assert.equal(goes(w), HELD_SHUT)
  for (const cookieStoreId of [OTHER, NO_BOX]) for (const type of ['image', 'speculative']) assert.equal(goes(w, { cookieStoreId, type }), type === 'image' ? 'direct' : 'direct blocked')
  assert.equal((await w.message({ cmd: 'probe', cookieStoreId: ID })).ok, true)
  await w.advance(9000)
  assert.deepEqual([w.helpers.length, stepOf(w), goes(w)], [1, 'closing', HELD_SHUT])
  go()
  const seen = new Set()
  for (let i = 0; i < 1000; i++) {
    await null
    seen.add(`${w.eval(`'${ID}' in state.containers`)} ${stepOf(w)}`)
    if (i % 50 === 49) await new Promise(resolve => setImmediate(resolve))
  }
  assert.deepEqual([...seen], ['false closing', 'true none'])
  assert.equal((await said).ok, true)
  assert.equal(tries(), before + 1)
  await opened(w)
})

test('a row whose exit could not be read, or whose settings were found damaged, is released all the same', LIMIT, async () => {
  for (const how of ['fails', 'damaged']) {
    for (const late of [false, true]) {
      const w = await onClock({ containers: { [OTHER]: ON_EXIT } })
      const { get } = w.ctx.browser.storage.local
      let bad = true
      w.ctx.browser.storage.local.get = async (/** @type {any} */ k) => {
        if (!bad || !Array.isArray(k) || !k.includes('hardening')) return get(k)
        if (late) await new Promise(resolve => w.ctx.setTimeout(resolve, SETTLES + 200))
        if (how === 'fails') throw new Error('storage did not answer')
        return { ...await get(k), containers: 'junk' }
      }
      const said = w.message(firstExit())
      await w.advance(late ? SETTLES + 100 : 50)
      shutFor(w, 'closing')
      // the change of storage starts a read of its own ahead of the press's
      await w.advance(2 * SETTLES + 2000)
      assert.deepEqual([(await said).ok, stepOf(w), helpersLeft(w), goes(w, { cookieStoreId: OTHER })], [how === 'fails', 'none', 0, EXIT.host], `${how} ${late}`)
      assert.equal(goes(w), how === 'fails' ? HELD_SHUT : 'direct', `${how} ${late}`)
      bad = false
      await w.set({ containers: { [ID]: ON_EXIT, [OTHER]: ON_EXIT } })
      if (how === 'fails') {
        await w.advance(60_000)
        await opened(w)
      }
    }
  }
})

test('the two forced reloads come at once and when the wait is over, whatever the opening of the tab takes', LIMIT, async () => {
  for (const [create, calls] of /** @type {[number, string[]][]} */ ([
    [3, ['create 0', 'reload 9000 forced 3', 'reload 9000 forced 3500']],
    [2000, ['create 0', 'reload 9000 forced 2000', 'reload 9000 forced 3500']],
    [4000, ['create 0', 'reload 9000 forced 4000']],
    [8000, ['create 0', 'reload 9000 forced 8000']]
  ])) {
    const w = await onClock({}, { create })
    const early = { label: ID, up: 0 }
    const late = { label: ID, up: w.now + 3400 }
    const others = [{ label: OTHER, up: 0 }, { label: NO_BOX, up: 0 }]
    w.lines.push(early, late, ...others)
    await w.message(firstExit())
    await w.advance(SETTLES - 1)
    assert.equal(w.calls.filter((/** @type {string} */ c) => c.startsWith('reload')).length, create < SETTLES ? 1 : 0)
    shutFor(w, 'closing')
    await w.advance(create + 100)
    assert.deepEqual(w.calls.filter((/** @type {string} */ c) => !c.startsWith('remove')), calls)
    await opened(w)
    for (const c of /** @type {any[]} */ ([early, late])) assert.ok(c.closed > 0)
    for (const c of /** @type {any[]} */ (others)) assert.equal(c.closed, undefined)
  }
})

test('no clock is read for the wait: one that is behind, stands still or jumps opens the row all the same', LIMIT, async () => {
  for (const lag of [1, 5000, -3_600_000]) {
    const w = await onClock()
    w.lag = lag
    await w.message(firstExit())
    await w.advance(SETTLES + 10)
    await opened(w)
  }
  const w = await onClock()
  await w.message(firstExit())
  const still = w.now
  w.ctx.__now = () => still
  await w.advance(SETTLES + 10)
  await opened(w)
})

test('a try ends for want of a proof five seconds after its last reload, and not before', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  w.mute = true
  await w.advance(SETTLES + TRIES - 101)
  shutFor(w, 'closing')
  await w.advance(1)
  shutFor(w, 'close-failed failed')
  assert.deepEqual([helpersLeft(w), waitsLeft(w), w.helpers.length], [0, 0, 1])
  // by itself it tries no second time
  await w.advance(60_000)
  assert.equal(w.helpers.length, 1)
  w.mute = false
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(10)
  await opened(w)

  // both waits overdue at once, as after a sleep
  const x = await onClock()
  await x.message(firstExit())
  await x.advance(10)
  x.loadTakes = TRIES - 1
  await x.advance(SETTLES + TRIES - 20)
  shutFor(x, 'closing')
  await x.advance(20)
  await opened(x)
})

test('the end of an earlier try does not end the one after it', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(SETTLES + 1)
  // its last reload is called, and the tab is unloaded
  assert.equal(stepOf(w), 'closing')
  const [tab] = w.helpers
  w.listeners.tabUpdated[0](tab.id, { discarded: true }, { id: tab.id, cookieStoreId: ID })
  shutFor(w, 'close-failed failed')
  w.loadTakes = 4900
  await w.advance(2000)
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(4000)
  shutFor(w, 'closing')
  await w.advance(1000)
  await opened(w)
})

test('the helper\'s address goes nowhere under every label, before, during and after the step', LIMIT, async () => {
  const w = await onClock({ containers: { [SIX]: FORCED, [OTHER]: ON_EXIT }, nameSalt: SALT, kept: { [SIX]: chose('only', SIX) }, strict: false })
  const { create } = w.ctx.browser.tabs
  const everywhere = (/** @type {string} */ url) => {
    for (const cookieStoreId of [ID, OTHER, SIX, NO_BOX, PRIVATE, undefined]) {
      for (const type of ['main_frame', 'speculative']) {
        const d = w.request({ url, type, cookieStoreId, tabId: type === 'speculative' ? -1 : 4 })
        assert.deepEqual([says(w.route(d)), says(lastAnswer(w, d))], ['nowhere', 'nowhere'], `${cookieStoreId} ${type}`)
        // the first read is over long since, so nothing here waits
        assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true })
      }
      const image = w.request({ url, type: 'image', cookieStoreId })
      const plain = w.request({ url: 'https://bulkhead.invalid/', type: 'image', cookieStoreId })
      assert.equal(says(w.route(image)), says(w.route(plain)))
    }
  }
  let asked = ''
  w.ctx.browser.tabs.create = (/** @type {any} */ o) => {
    // Firefox can ask about the address before tabs.create answers
    asked = o.url
    everywhere(o.url)
    return create(o)
  }
  const moved = []
  w.ctx.browser.tabs.update = async (/** @type {any[]} */ ...a) => moved.push(a)
  await w.message(firstExit())
  await w.advance(10)
  assert.match(asked, /^https:\/\/bulkhead\.invalid\/[0-9a-f]{32}$/)
  everywhere(asked)
  await w.advance(SETTLES)
  assert.equal(stepOf(w), 'none')
  everywhere(asked)
  assert.deepEqual([moved, w.eval('blockLog.length'), w.eval('rerouted.size')], [[], 0, 0])

  // a page asking for an address like it is routed as usual
  for (const url of ['https://bulkhead.invalid/', `https://bulkhead.invalid/${'0a'.repeat(16)}`, `${asked}/`, `${asked}?x`]) {
    assert.deepEqual([OTHER, SIX, NO_BOX].map(cookieStoreId => says(w.route(w.request({ url, cookieStoreId })))), [EXIT.host, 'null', 'direct'], url)
  }
  const again = await onClock(w.store)
  assert.deepEqual([OTHER, SIX, NO_BOX].map(cookieStoreId => says(again.route(again.request({ url: asked, cookieStoreId })))), [EXIT.host, 'null', 'direct'])
  await w.message(firstExit({ cookieStoreId: 'firefox-container-3' }))
  await w.advance(10)
  assert.notEqual(w.helpers[1].url, w.helpers[0].url)
})

test('no tab is reloaded, closed or believed but the one the step opened', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(SETTLES - 100)
  const [tab] = w.helpers
  // the same address in tabs of the user's and in a copy another add-on made
  for (const [tabId, cookieStoreId] of /** @type {[number, string][]} */ ([[4, ID], [77, ID], [78, NO_BOX]])) {
    for (let i = 0; i < 2; i++) {
      const d = w.request({ url: tab.url, tabId, cookieStoreId })
      assert.deepEqual(w.gate({ ...d, proxyInfo: w.via(w.route(d)) }), { cancel: true })
    }
  }
  await w.advance(102)
  for (const tabId of [4, 77]) {
    for (let i = 0; i < 2; i++) {
      const d = w.request({ url: tab.url, tabId, cookieStoreId: ID })
      w.gate({ ...d, proxyInfo: w.via(w.route(d)) })
    }
  }
  assert.equal(stepOf(w), 'none', 'its own load had come by then')
  for (const c of w.calls.slice(1)) assert.match(c, /^(reload|remove) 9000/)
})

// what is no proof, each beside the load that would be one
/** @type {[string, (w: any, ask: (over?: object, proxy?: any) => void) => void][]} */
const NO_PROOF = [
  ['no proxy on it', (w, ask) => ask({}, null)],
  ['another proxy on it', (w, ask) => ask({}, FOREIGN)],
  ['another tab', (w, ask) => ask({ tabId: 4 })],
  ['another row', (w, ask) => ask({ cookieStoreId: OTHER })],
  ['no page load', (w, ask) => ask({ type: 'sub_frame' })],
  ['another address of the same host', (w, ask) => ask({ url: 'https://bulkhead.invalid/x' })]
]
test('the closing is believed only from a later load of its own tab that went nowhere', LIMIT, async () => {
  for (const [name, tries] of [...NO_PROOF, /** @type {[string, any]} */ (['a proof', (/** @type {any} */ w, /** @type {any} */ ask) => ask()])]) {
    const w = await onClock()
    await w.message(firstExit())
    await w.advance(100)
    w.mute = true
    await w.advance(SETTLES)
    const [tab] = w.helpers
    const ask = (over = {}, /** @type {any} */ proxy = undefined) => {
      const d = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: ID, ...over })
      const via = w.via(w.route(d))
      assert.equal(w.gate({ ...d, proxyInfo: proxy === undefined ? via : proxy }).cancel, true)
    }
    tries(w, ask)
    if (name === 'a proof') {
      await w.advance(1)
      await opened(w)
      continue
    }
    // a second one of its kind is no proof either
    tries(w, ask)
    assert.match(stepOf(w), /^clos/, name)
    assert.equal(goes(w), HELD_SHUT, name)
    await w.advance(TRIES)
    shutFor(w, 'close-failed failed')
    // and a load that comes once the time is up
    ask()
    assert.equal(goes(w), HELD_SHUT, name)
  }
})

test('the first load of the tab does not count, whenever it comes, nor does one asked about before the last reload', LIMIT, async () => {
  // a tab made late, whose first load is all there is after the only reload
  for (const [name, loads, opens] of /** @type {[string, string[], boolean][]} */ ([
    ['the first load alone', ['a>', '>a'], false],
    ['the first load after another was asked about', ['a>', 'b>', '>a'], false],
    ['a later one', ['a>', 'b>', '>b'], true]
  ])) {
    const w = await onClock({}, { create: 4000 })
    await w.message(firstExit())
    w.mute = true
    await w.advance(3999)
    // the rig asks about nothing by itself here
    w.routed = async () => undefined
    await w.advance(1)
    const [tab] = w.helpers
    /** @type {Record<string, any>} */
    const seen = {}
    for (const l of loads) {
      const k = l.replace('>', '')
      if (l.endsWith('>')) {
        seen[k] = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: ID })
        w.route(seen[k])
      } else w.gate({ ...seen[k], proxyInfo: w.via([{ type: 'socks', host: 'bulkhead.invalid', port: 1 }, null]) })
    }
    await w.advance(1)
    assert.equal(stepOf(w), opens ? 'none' : 'closing', name)
    assert.equal(goes(w), opens ? EXIT.host : HELD_SHUT, name)
  }

  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  const [tab] = w.helpers
  const old = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: ID })
  const via = w.via(w.route(old))
  w.mute = true
  await w.advance(SETTLES)
  // asked about again on its way, which makes it no newer
  w.route(old)
  w.gate({ ...old, proxyInfo: via })
  shutFor(w, 'closing')
})

test('the first forced reload opens nothing, and a load of a step that was replaced opens nothing either', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(1000)
  assert.deepEqual([w.loads, stepOf(w)], [['forced 5'], 'closing'])
  const [tab] = w.helpers
  await w.message({ cmd: 'unassign', cookieStoreId: ID, host: ON_EXIT.host })
  assert.deepEqual([stepOf(w), goes(w)], ['none', 'direct'])
  await w.message(firstExit())
  await w.advance(SETTLES - 500)
  for (let i = 0; i < 2; i++) {
    const d = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: ID })
    w.gate({ ...d, proxyInfo: w.via(w.route(d)) })
  }
  shutFor(w, 'closing')
  await w.advance(600)
  await opened(w)
})

test('a row that goes back to no exit is let go in the turn its exit is', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  let answered = false
  w.message({ cmd: 'unassign', cookieStoreId: ID, host: ON_EXIT.host }).then(() => {
    answered = true
  })
  const seen = new Set()
  for (let i = 0; i < 2000 && !answered; i++) {
    await null
    seen.add(`${w.eval(`'${ID}' in state.containers`)} ${stepOf(w)}`)
    if (i % 50 === 49) await new Promise(resolve => setImmediate(resolve))
  }
  assert.deepEqual([...seen], ['true closing', 'false none'])
})

test('a tab that is unloaded or taken to another address ends the try, and one taken away is left to who has it', LIMIT, async () => {
  for (const when of [100, SETTLES + 1]) {
    for (const how of ['unloaded', 'taken', 'closed']) {
      const w = await onClock()
      await w.message(firstExit())
      await w.advance(when)
      const [tab] = w.helpers
      if (how === 'unloaded') {
        w.listeners.tabUpdated[0](4, { discarded: true }, { id: 4, cookieStoreId: ID })
        w.listeners.tabUpdated[0](tab.id, { discarded: false }, { id: tab.id, cookieStoreId: ID })
        w.listeners.tabUpdated[0](tab.id, { status: 'complete' }, { id: tab.id, cookieStoreId: ID })
        assert.equal(stepOf(w), 'closing')
        w.listeners.tabUpdated[0](tab.id, { discarded: true }, { id: tab.id, cookieStoreId: ID })
      } else if (how === 'taken') {
        goes(w, { type: 'image', tabId: tab.id, url: 'https://a.example/' })
        goes(w, { type: 'main_frame', tabId: 4, url: 'https://a.example/' })
        assert.equal(stepOf(w), 'closing')
        assert.equal(goes(w, { type: 'main_frame', tabId: tab.id, url: 'https://a.example/' }), HELD_SHUT)
      } else {
        tab.gone = true
        tab.turn++
        await w.advance(how === 'closed' && when === 100 ? SETTLES : TRIES)
      }
      const why = how === 'closed' && when === 100 ? 'closed' : 'failed'
      shutFor(w, `close-failed ${why}`)
      assert.deepEqual(await asPage(w), [false, 'close-failed', why])
      const taken = w.calls.length
      await w.advance(20_000)
      assert.deepEqual([w.calls.length, waitsLeft(w), helpersLeft(w)], [taken, 0, how === 'taken' ? 1 : 0], how)
      if (how === 'taken') assert.ok(!w.calls.some((/** @type {string} */ c) => c.startsWith('remove')))
      await w.message({ cmd: 'probe', cookieStoreId: ID })
      await w.advance(10)
      assert.deepEqual([stepOf(w), goes(w)], ['none', EXIT.host])
    }
  }
})

test('with first-party isolation on or unreadable no tab is opened, and that stands until Bulkhead starts again', LIMIT, async () => {
  for (const [answers, why] of /** @type {[() => Promise<any>, string][]} */ ([
    [async () => ({ value: true }), 'isolation'],
    [async () => {
      throw new Error('no')
    }, 'unread'],
    [async () => undefined, 'unread'],
    [async () => ({ value: 'x' }), 'unread']
  ])) {
    const w = await onClock()
    w.isolation = answers
    assert.equal((await w.message(firstExit())).ok, true)
    await w.advance(1)
    shutFor(w, `close-failed ${why}`)
    w.isolation = async () => ({ value: false })
    await w.message({ cmd: 'probe', cookieStoreId: ID })
    await w.advance(9000)
    shutFor(w, `close-failed ${why}`)
    assert.equal((await w.message(firstExit({ host: `custom:${SPARE.id}` }))).ok, true)
    await w.advance(9000)
    shutFor(w, `close-failed ${why}`)
    assert.equal((await w.message(firstExit({ cookieStoreId: OTHER }))).ok, true)
    await w.advance(9000)
    shutFor(w, `close-failed ${why}`, OTHER)
    assert.deepEqual(await asPage(w), [false, 'close-failed', why])
    assert.deepEqual([w.calls, waitsLeft(w)], [[], 0])
    await w.message({ cmd: 'unassign', cookieStoreId: ID, host: `custom:${SPARE.id}` })
    assert.deepEqual([stepOf(w), goes(w)], ['none', 'direct'])
    const again = await onClock(w.store)
    await again.advance(SETTLES + 20)
    await opened(again, OTHER)
  }
  // what is seen too late for its own try counts for the next
  const w = await onClock()
  w.isolation = () => new Promise(resolve => w.ctx.setTimeout(() => resolve({ value: true }), 20_000))
  await w.message(firstExit())
  await w.advance(SETTLES + TRIES)
  shutFor(w, 'close-failed failed')
  await w.advance(20_000)
  w.isolation = async () => ({ value: false })
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(100)
  shutFor(w, 'close-failed isolation')
})

test('with Container Tabs off a container says so, and any other refusal of the tab is a plain failure', LIMIT, async () => {
  for (const [id, off, why] of /** @type {[string, boolean, string][]} */ ([[ID, true, 'tabs-off'], [ID, false, 'failed'], [NO_BOX, true, 'failed']])) {
    const w = await onClock()
    w.refuses = 'Contextual identities are currently disabled'
    if (off) w.identities = null
    assert.equal((await w.message(firstExit({ cookieStoreId: id }))).ok, true)
    await w.advance(10)
    shutFor(w, `close-failed ${why}`, id)
    await w.advance(20_000)
    assert.equal(w.calls.length, 1)
    w.refuses = ''
    w.identities = [ID]
    await w.message({ cmd: 'probe', cookieStoreId: id })
    await w.advance(20)
    await opened(w, id)
  }
})

const NORMAL = { id: 1, type: 'normal', incognito: false, focused: false }
const SECRET = { id: 5, type: 'normal', incognito: true, focused: true }
test('the tab opens in a window of the row\'s kind, the one in front if it is of that kind', LIMIT, async () => {
  const front = { ...NORMAL, id: 2, focused: true }
  for (const [windows, box, secret] of /** @type {[any[], number | null, number | null][]} */ ([
    [[SECRET, NORMAL], 1, 5],
    [[NORMAL, front], 2, null],
    [[{ ...NORMAL, id: 3, type: 'popup', focused: true }, NORMAL], 1, null],
    [[{ ...SECRET, id: 6, focused: false }, NORMAL, SECRET], 1, 5],
    [[{ ...NORMAL, id: 3, type: 'popup' }], null, null],
    [[SECRET], null, 5],
    [[], null, null]
  ])) {
    for (const [id, want] of /** @type {[string, number | null][]} */ ([[ID, box], [NO_BOX, box], [PRIVATE, secret]])) {
      const w = await onClock({}, { windows })
      await w.message(firstExit({ cookieStoreId: id }))
      await w.advance(10)
      assert.deepEqual(w.helpers.map((/** @type {any} */ h) => h.windowId), want === null ? [] : [want], `${id} ${JSON.stringify(windows)}`)
      assert.equal(stepOf(w, id), want === null ? 'closing window' : 'closing')
    }
  }
})

test('a row with no window of its kind waits for one, blocked, and goes on by itself when it opens', LIMIT, async () => {
  for (const [id, there, wrong, right] of /** @type {[string, any[], any, any][]} */ ([
    [PRIVATE, [NORMAL], { ...NORMAL, id: 8 }, SECRET],
    [NO_BOX, [SECRET], { ...SECRET, id: 8 }, NORMAL],
    [ID, [SECRET], { ...SECRET, id: 8 }, NORMAL],
    [ID, [], { ...NORMAL, id: 8, type: 'popup' }, NORMAL]
  ])) {
    const w = await onClock({}, { windows: there })
    await w.message(firstExit({ cookieStoreId: id }))
    await w.advance(120_000)
    shutFor(w, 'closing window', id)
    assert.deepEqual(await asPage(w, id), [false, 'closing', 'window'])
    assert.deepEqual([w.calls, waitsLeft(w), w.store.toClose], [[], 0, [id]])
    // the same exit again, or a look for a window that is not there
    assert.equal((await w.message(firstExit({ cookieStoreId: id, told: undefined }))).ok, true)
    await w.message({ cmd: 'probe', cookieStoreId: id })
    const open = async (/** @type {any} */ x) => {
      w.open.push(x)
      for (const fn of w.listeners.windowCreated) fn(x)
      await w.advance(20)
    }
    await open(wrong)
    shutFor(w, 'closing window', id)
    await open(right)
    assert.deepEqual(w.calls.map((/** @type {string} */ c) => c.replace(/ \d+$/, '')), ['create', 'reload 9000 forced', 'remove'])
    await opened(w, id)
  }
})

test('a window that opens while the step looks for one is not missed, and "Try again" finds one nobody reported', LIMIT, async () => {
  const w = await onClock({}, { windows: [] })
  const { getAll } = w.ctx.browser.windows
  let opens = false
  w.ctx.browser.windows.getAll = async () => {
    const seen = await getAll()
    if (opens) {
      opens = false
      w.open.push(NORMAL)
      for (const fn of w.listeners.windowCreated) fn(NORMAL)
    }
    return seen
  }
  await w.message(firstExit())
  await w.advance(SETTLES + 10)
  shutFor(w, 'closing window')
  opens = true
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(10)
  await opened(w)

  const x = await onClock({}, { windows: [] })
  await x.message(firstExit())
  await x.advance(10)
  x.open.push(NORMAL)
  await x.advance(10_000)
  shutFor(x, 'closing window')
  await x.message({ cmd: 'probe', cookieStoreId: ID })
  await x.advance(10)
  await opened(x)
})

test('"Try again" leaves a running step alone, and so does "Re-check all" a failed one', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  for (const ms of [0, 1, 100, 3000]) {
    await w.advance(ms)
    await w.message({ cmd: 'probe', cookieStoreId: ID })
  }
  assert.equal(w.helpers.length, 1)
  await w.advance(500)
  await opened(w)
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(500)
  assert.equal(w.helpers.length, 1)

  const x = await onClock()
  await x.message(firstExit())
  await x.advance(10)
  x.helpers[0].gone = true
  await x.advance(SETTLES)
  shutFor(x, 'close-failed closed')
  await x.message({ cmd: 'probeAll' })
  await x.advance(100)
  assert.equal(x.helpers.length, 1)
  const y = await onClock({ customExits: [{ ...EXIT, check: 'ipify' }, SPARE] })
  await y.message(firstExit())
  await y.advance(10)
  y.helpers[0].gone = true
  await y.advance(SETTLES)
  y.fetches.length = 0
  await y.message({ cmd: 'probeAll' })
  assert.deepEqual([y.fetches.length, y.helpers.length, stepOf(y)], [1, 1, 'close-failed closed'])
  // the blocked page in the row's own tab may ask, one in another tab may not
  const page = (/** @type {string} */ id) => ({ id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?x`, tab: { id: 4, cookieStoreId: id } })
  assert.equal((await x.message({ cmd: 'probe', cookieStoreId: ID }, page(OTHER))).ok, false)
  shutFor(x, 'close-failed closed')
  const own = await x.message({ cmd: 'getState' }, page(ID))
  assert.deepEqual([own.containers[ID].gate.reason, own.containers[ID].closeWhy], ['close-failed', 'closed'])
  assert.equal((await x.message({ cmd: 'probe', cookieStoreId: ID }, page(ID))).ok, true)
  await x.advance(20)
  await opened(x)
})

test('however a step ends its tab goes and nothing of it goes on', LIMIT, async () => {
  const off = (/** @type {any} */ w) => w.message({ cmd: 'unassign', cookieStoreId: ID, host: ON_EXIT.host })
  /** @type {Record<string, [(w: any) => any, string]>} */
  const ends = {
    'no exit': [off, 'direct'],
    'Force direct': [async w => w.set({ containers: { [ID]: FORCED }, nameSalt: SALT, kept: { [ID]: chose('only', ID) } }).then(() => w.eval(`kept['${ID}'] = ${JSON.stringify(chose('only', ID))}; judged.add('${ID}'); called.set('${ID}', kept['${ID}'].now)`)), 'null'],
    'a reset': [async (w) => {
      await w.set({ containers: 'junk' })
      await w.advance(10)
      await w.message({ cmd: 'resetAssignments' }, SETTINGS)
    }, 'direct']
  }
  for (const [name, [end, where]] of Object.entries(ends)) {
    for (const when of [0, 1, 100, SETTLES + 1]) {
      for (const create of [3, 4000]) {
        const w = await onClock({}, { create })
        await w.message(firstExit())
        await w.advance(when)
        assert.equal(stepOf(w), 'closing')
        await end(w)
        await w.advance(1)
        assert.deepEqual([stepOf(w), goes(w)], ['none', where], `${name} ${when} ${create}`)
        assert.equal(waitsLeft(w), 0, `${name} ${when}`)
        await w.advance(20_000)
        assert.deepEqual([helpersLeft(w), stepOf(w), goes(w), 'toClose' in w.store], [0, 'none', where, false], `${name} ${when} ${create}`)
        assert.ok(w.calls.filter((/** @type {string} */ c) => c.startsWith('reload')).length <= 2)
      }
    }
  }
})

test('a write that fails starts nothing, and a press that is undone puts the list back as it was', LIMIT, async () => {
  const w = await onClock()
  w.failWrites = true
  await assert.rejects(w.message(firstExit()))
  await w.advance(9000)
  assert.deepEqual([stepOf(w), goes(w), w.calls, 'toClose' in w.store], ['none', 'direct', [], false])
  w.failWrites = false

  for (const owed of [false, true]) {
    for (const host of EITHER) {
      const x = await onClock({ containers: { [ID]: MARK } }, { windows: [SECRET] })
      if (owed) await x.message(firstExit({ cookieStoreId: OTHER }))
      const { set } = x.ctx.browser.storage.local
      let once = true
      let undone = 0
      x.ctx.browser.storage.local.set = async (/** @type {any} */ o) => {
        await set(o)
        if (!o.containers) return
        if (!once) {
          assert.deepStrictEqual(o.toClose && [...o.toClose], owed ? [OTHER] : undefined)
          undone = x.writes.length
          return
        }
        once = false
        // Firefox gives the number to another container meanwhile
        x.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: ID } })
      }
      assert.equal((await x.message(firstExit({ host }))).code, 'gone')
      if (!owed) assert.deepEqual(x.writes[undone], ['- toClose'])
      await x.advance(10)
      assert.deepEqual([stepOf(x), goes(x), x.store.toClose], ['none', HELD_SHUT, owed ? [OTHER] : undefined], `${owed} ${host}`)
      if (owed) shutFor(x, 'closing window', OTHER)
    }
  }
})

test('a release that storage does not take is tried again, with the row open', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(SETTLES - 100)
  w.failWrites = true
  await w.advance(200)
  assert.deepEqual([stepOf(w), goes(w), w.store.toClose], ['none', EXIT.host, [ID]])
  w.failWrites = false
  await w.advance(5000)
  await opened(w)
})

test('Bulkhead started again closes from the beginning, and a start of Firefox has nothing to close', LIMIT, async () => {
  for (const [name, [id, store]] of Object.entries(WITHOUT)) {
    for (const when of [0, 5, 1000, SETTLES + 1, SETTLES + 3 + TRIES]) {
      const w = await onClock(store(), { windows: ALL_WINDOWS() })
      w.loadTakes = when > SETTLES + 3 ? 99_999 : 2
      await w.message(firstExit({ cookieStoreId: id }))
      await w.advance(when)
      assert.match(stepOf(w, id), when > SETTLES + 3 ? /^close-failed/ : /^closing/, name)
      const again = await onClock(w.store, { windows: ALL_WINDOWS() })
      assert.deepEqual([stepOf(again, id), goes(again, { cookieStoreId: id })], ['closing', HELD_SHUT], `${name} ${when}`)
      await again.advance(SETTLES - 100)
      assert.equal(goes(again, { cookieStoreId: id }), HELD_SHUT)
      await again.advance(200)
      await opened(again, id)

      for (const late of [false, true]) {
        const next = world(JSON.parse(JSON.stringify(w.store)), [], undefined, true)
        if (!late) next.fire('startup')
        await next.advance(2)
        if (late) {
          assert.equal(goes(next, { cookieStoreId: id }), HELD_SHUT)
          next.fire('startup')
        }
        assert.deepEqual([stepOf(next, id), goes(next, { cookieStoreId: id })], ['none', EXIT.host], `${name} late ${late}`)
        await next.advance(20)
        assert.deepEqual(['toClose' in next.store, next.helpers.filter((/** @type {any} */ h) => !h.gone).length], [false, 0])
      }
    }
  }
})

test('a row pressed since Firefox started stays when the start is reported late', LIMIT, async () => {
  const w = await onClock({ containers: { [OTHER]: ON_EXIT }, toClose: [OTHER] })
  await w.message(firstExit())
  w.fire('startup')
  assert.deepEqual([stepOf(w), stepOf(w, OTHER), goes(w), goes(w, { cookieStoreId: OTHER })], ['closing', 'none', HELD_SHUT, EXIT.host])
  await w.advance(10)
  assert.deepEqual(w.store.toClose, [ID])
  await w.advance(SETTLES)
  await opened(w)
})

test('a list of rows to close that cannot be read counts for every row with an exit', LIMIT, async () => {
  const exits = { [ID]: ON_EXIT, [OTHER]: ON_SPARE, [NO_BOX]: ON_EXIT }
  const extra = { [SIX]: FORCED, 'firefox-container-8': MARK }
  for (const toClose of [5, 'x', null, {}, [5], [ID, 'junk'], [ID, null], [[ID]]]) {
    const w = await onClock({ containers: { ...exits, ...extra }, nameSalt: SALT, kept: { [SIX]: chose('only', SIX) }, toClose })
    for (const id of Object.keys(exits)) shutFor(w, 'closing', id)
    assert.deepEqual([stepOf(w, SIX), goes(w, { cookieStoreId: SIX }), w.helpers.length], ['none', 'null', 3], JSON.stringify(toClose))
    await w.advance(SETTLES + 10)
    for (const id of Object.keys(exits)) assert.equal(stepOf(w, id), 'none')
    await opened(w)
  }
  for (const toClose of [[], undefined, [SIX], ['firefox-container-9']]) {
    const w = await onClock({ containers: { ...exits, ...extra }, nameSalt: SALT, kept: { [SIX]: chose('only', SIX) }, ...(toClose ? { toClose } : {}) })
    await w.advance(5)
    assert.equal(w.calls.length, 0, JSON.stringify(toClose))
    await opened(w)
  }
  // a press ahead of the first read adds to what storage held
  for (const [toClose, want] of /** @type {[any, string[]][]} */ ([[[OTHER], [OTHER, ID]], ['junk', [OTHER, ID]]])) {
    const w = await onClock({ containers: { [OTHER]: ON_EXIT }, toClose }, { rig: (b) => {
      const { get } = b.storage.local
      let first = true
      b.storage.local.get = async (/** @type {any} */ k) => {
        if (first && Array.isArray(k) && k.includes('hardening')) {
          first = false
          throw new Error('storage did not answer')
        }
        return get(k)
      }
    } })
    const said = w.message(firstExit())
    await w.advance(5)
    assert.equal((await said).ok, true)
    assert.deepEqual([...w.store.toClose].sort(), want.sort())
    await w.advance(20)
    for (const id of [ID, OTHER]) assert.equal(goes(w, { cookieStoreId: id }), HELD_SHUT)
    await w.advance(5000)
    await opened(w)
    await opened(w, OTHER)
  }
})

test('a row whose number is blocked keeps its place, and is closed first once the number is free', LIMIT, async () => {
  const store = { containers: { [SIX]: ON_EXIT }, customExits: [EXIT, SPARE], nameSalt: SALT, kept: { [SIX]: by({ ask: [], now: SIX, was: [] }) }, toClose: [SIX] }
  let lists = false
  const w = await onClock(store, { rig: (b) => {
    const { query } = b.contextualIdentities
    b.contextualIdentities.query = async () => {
      if (!lists) throw new Error('not yet')
      return query()
    }
  } })
  assert.deepEqual([w.eval(`removed.has('${SIX}')`), goes(w, { cookieStoreId: SIX }), w.calls, w.store.toClose], [true, HELD_SHUT, [], [SIX]])
  lists = true
  await w.advance(2000)
  assert.deepEqual([w.eval(`removed.has('${SIX}')`), stepOf(w, SIX), goes(w, { cookieStoreId: SIX })], [false, 'closing', HELD_SHUT])
  await w.advance(SETTLES + 10)
  await opened(w, SIX)

  // a deleted container says so and not that it waits
  const x = await onClock()
  await x.message(firstExit())
  await x.advance(10)
  x.identities = x.identities.filter((/** @type {string} */ i) => i !== ID)
  x.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID, name: ID } })
  const { said } = gateOn(x)(x.request({ type: 'image' }))
  assert.equal(said, 'block no-proxy')
  await x.advance(SETTLES + 10)
  assert.deepEqual([goes(x), helpersLeft(x)], [HELD_SHUT, 0])

  // what was open under the number since then is closed in a step of its own
  for (const windows of [[NORMAL], []]) {
    const y = await onClock({ containers: { [SIX]: ON_EXIT }, nameSalt: SALT, kept: { [SIX]: by({ ask: [], now: SIX, was: [] }) }, toClose: [SIX] }, { windows })
    y.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: SIX } })
    await y.advance(1000)
    const other = { cookieStoreId: SIX, host: `custom:${SPARE.id}` }
    assert.equal((await y.message(firstExit({ ...other, told: undefined }))).code, TELL_FIRST)
    y.open = [NORMAL]
    assert.equal((await y.message(firstExit(other))).ok, true)
    const began = y.now
    await y.advance(SETTLES - 100)
    shutFor(y, 'closing', SIX)
    assert.equal(helpersLeft(y), 1)
    await y.advance(110)
    assert.ok(y.now - began > SETTLES)
    await opened(y, SIX, SPARE.host)
  }
})

test('a window that opened while the number of a waiting row was blocked is found once it is free', LIMIT, async () => {
  const w = await onClock({ containers: { [SIX]: ON_EXIT }, nameSalt: SALT, kept: { [SIX]: by({ ask: [], now: SIX, was: [] }) }, toClose: [SIX] }, { windows: [] })
  shutFor(w, 'closing window', SIX)
  w.eval(`removed.add('${SIX}')`)
  w.open.push(NORMAL)
  for (const fn of w.listeners.windowCreated) fn(NORMAL)
  await w.advance(SETTLES)
  assert.equal(w.helpers.length, 0)
  w.eval(`removed.delete('${SIX}')`)
  await w.set({ strict: false })
  await w.advance(20)
  await opened(w, SIX)
})

test('damaged settings leave a step to end in memory, and a save stores what is still to close', LIMIT, async () => {
  const w = await onClock({}, { windows: [SECRET] })
  await w.message(firstExit())
  await w.set({ containers: 'junk' })
  await w.advance(10)
  shutFor(w, 'closing window')
  w.open.push(NORMAL)
  for (const fn of w.listeners.windowCreated) fn(NORMAL)
  const before = w.writes.length
  await w.advance(SETTLES + 100)
  assert.deepEqual([stepOf(w), goes(w), w.writes.length, w.store.toClose], ['none', EXIT.host, before, [ID]])
  assert.equal((await w.message({ cmd: 'saveAssignments' }, SETTINGS)).ok, true)
  await w.advance(10)
  await opened(w)
})

test('a save after everything stored was lost keeps the word that a row still has to be closed', LIMIT, async () => {
  for (const lost of ['the list', 'everything']) {
    const w = await onClock()
    w.isolation = async () => ({ value: true })
    await w.message(firstExit())
    await w.advance(10)
    shutFor(w, 'close-failed isolation')
    for (const k of Object.keys(w.store)) if (lost === 'everything' || k === 'containers') delete w.store[k]
    assert.equal((await w.message({ cmd: 'setStrict', on: true }, SETTINGS)).damaged, true)
    assert.deepEqual(await w.message({ cmd: 'saveAssignments' }, SETTINGS), { ok: true })
    await w.advance(10)
    shutFor(w, 'close-failed isolation')
    assert.deepStrictEqual([Object.keys(w.store.containers), w.store.toClose], [[ID], [ID]], lost)
    const again = await onClock(w.store)
    shutFor(again, 'closing')
    await again.advance(SETTLES + 100)
    assert.deepEqual([stepOf(again), again.calls.length > 0], ['none', true], lost)
  }
})

test('rows are closed side by side, and one that fails holds up none', LIMIT, async () => {
  const w = await onClock()
  const ids = Array.from({ length: 5 }, (_, i) => `firefox-container-${i + 1}`)
  const answers = await Promise.all(ids.map(cookieStoreId => w.message(firstExit({ cookieStoreId }))))
  assert.ok(answers.every((/** @type {any} */ a) => a.ok))
  await w.advance(20)
  assert.equal(w.helpers.length, 5)
  w.helpers.find((/** @type {any} */ h) => h.cookieStoreId === ids[2]).gone = true
  await w.advance(SETTLES)
  shutFor(w, 'close-failed closed', ids[2])
  assert.deepEqual(w.store.toClose, [ids[2]])
  for (const id of ids.filter(i => i !== ids[2])) assert.deepEqual([stepOf(w, id), goes(w, { cookieStoreId: id })], ['none', EXIT.host])
  for (let i = 0; i < 20; i++) {
    const cookieStoreId = `firefox-container-${6 + i % 10}`
    assert.equal((await w.message(firstExit({ cookieStoreId }))).ok, true)
    await w.advance(SETTLES + 10)
    assert.deepEqual([stepOf(w, cookieStoreId), goes(w, { cookieStoreId })], ['none', EXIT.host])
    await w.message({ cmd: 'unassign', cookieStoreId, host: ON_EXIT.host })
  }
  assert.equal(helpersLeft(w), 0)
})

test('while No container waits Bulkhead\'s own fetches fail quietly, and the checks of other exits go on', LIMIT, async () => {
  const w = await onClock({ containers: { [OTHER]: { ...ON_EXIT, host: `custom:${EXIT.id}` } }, customExits: [{ ...EXIT, check: 'ipify' }, SPARE] })
  await w.message(firstExit({ cookieStoreId: NO_BOX, host: `custom:${SPARE.id}` }))
  w.fetches.length = 0
  await w.eval('refreshRelays(true)').catch(() => null)
  assert.deepEqual(w.fetches.map((/** @type {any} */ f) => f.gate), ['cancelled'])
  w.fetches.length = 0
  w.answer = () => ({ status: 200, body: '{"ip":"198.51.100.4"}' })
  await w.eval(`probe('${OTHER}', { asked: true })`)
  assert.deepEqual(w.fetches.map((/** @type {any} */ f) => [f.via, f.gate]), [[`${EXIT.host}:1080`, 'allowed']])
  shutFor(w, 'closing', NO_BOX)
})

test('a waiting row lists no blocks and loads its blocked page, a failed one lists them', LIMIT, async () => {
  const w = await onClock({ allowLocal: true })
  /** @type {any[]} */
  const moved = []
  w.ctx.browser.tabs.update = async (/** @type {number} */ id, /** @type {any} */ to) => {
    moved.push([id, new URL(to.url).searchParams.get('reason')])
  }
  const meet = (over = {}) => {
    const d = w.request(over)
    return w.gate({ ...d, proxyInfo: w.via(w.route(d)) })
  }
  await w.message(firstExit())
  await w.advance(10)
  assert.deepEqual([meet(), meet({ type: 'image' }), w.eval('blockLog.length'), moved], [{ cancel: true }, { cancel: true }, 0, [[4, 'closing']]])
  // this computer stays open to it, as to any blocked container
  assert.deepEqual(meet({ type: 'image', url: LOCAL }), {})
  w.helpers[0].gone = true
  await w.advance(SETTLES)
  meet()
  assert.deepEqual([w.eval('blockLog.map(b => b.reason)').join(), moved.at(-1)], ['close-failed', [4, 'close-failed']])
})

test('a request sent out before the hold is stopped at the gate during it and after it', LIMIT, async () => {
  for (const [id, store] of [WITHOUT['no entry'], WITHOUT['on Force direct'], WITHOUT['No container']]) {
    const w = await onClock(store())
    const sent = [1, 2].map(() => {
      const d = w.request({ cookieStoreId: id, type: 'image' })
      assert.match(says(w.route(d)), /^(direct|null)$/)
      return d
    })
    await w.message(firstExit({ cookieStoreId: id }))
    const during = w.request({ cookieStoreId: id, type: 'image' })
    const via = w.via(w.route(during))
    assert.deepEqual(w.gate({ ...sent[0], proxyInfo: null }), { cancel: true })
    await w.advance(SETTLES + 10)
    await opened(w, id)
    assert.deepEqual(w.gate({ ...sent[1], proxyInfo: null }), { cancel: true })
    assert.equal(gateOn(w)(during, via).said, 'block not-ready')
  }
})

// a random walk on the rig above, so it tests Bulkhead's order and not Firefox
test('in a walk over the steps no row opens on an exit without a late forced reload of its own tab', LIMIT, async () => {
  let steps = 0
  let open = 0
  for (let seed = 1; seed <= 60; seed++) {
    let n = seed * 7919
    const next = (/** @type {number} */ of) => {
      n = Math.imul(n ^ n >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0
      return ((n ^ n >>> 12) >>> 0) % of
    }
    const rows = [ID, OTHER, NO_BOX, PRIVATE]
    let w = await onClock({}, { windows: ALL_WINDOWS() })
    /** @type {Map<string, { at: number, proof: boolean }>} */
    const since = new Map()
    const follow = () => {
      const { reload } = w.ctx.browser.tabs
      w.ctx.browser.tabs.reload = async (/** @type {number} */ id, /** @type {any} */ how) => {
        const tab = w.helpers.find((/** @type {any} */ h) => h.id === id && !h.gone)
        const s = tab && since.get(tab.cookieStoreId)
        if (s && how.bypassCache === true && w.now - s.at >= SETTLES) s.proof = true
        return reload(id, how)
      }
    }
    follow()
    const look = (/** @type {string} */ what) => {
      for (const id of rows) {
        const to = goes(w, { cookieStoreId: id })
        const s = since.get(id)
        if (to !== EXIT.host && to !== SPARE.host) continue
        assert.ok(s && s.proof, `seed ${seed} after ${what}: ${id} is open`)
        open++
      }
      steps++
    }
    for (let i = 0; i < 40; i++) {
      const id = rows[next(4)]
      const what = ['press', 'press', 'off', 'close', 'unload', 'window', 'fail', 'time', 'time', 'time', 'try', 'start'][next(12)]
      const mine = w.helpers.filter((/** @type {any} */ h) => !h.gone)
      const tab = mine[next(mine.length || 1)]
      if (what === 'press') {
        const had = w.eval(`usableProxy(configOf(state, '${id}'))`)
        const out = await w.message(firstExit({ cookieStoreId: id, host: `custom:${(next(2) ? EXIT : SPARE).id}` })).catch(() => ({ ok: false }))
        if (out.ok && !had && !since.has(id)) since.set(id, { at: w.now, proof: false })
      } else if (what === 'off') {
        const out = await w.message({ cmd: 'unassign', cookieStoreId: id }).catch(() => ({ ok: false }))
        if (out.ok && stepOf(w, id) === 'none' && !w.eval(`usableProxy(configOf(state, '${id}'))`)) since.delete(id)
      } else if (what === 'close' && tab) {
        tab.gone = true
        tab.turn++
      } else if (what === 'unload' && tab) w.listeners.tabUpdated[0](tab.id, { discarded: true }, { id: tab.id, cookieStoreId: tab.cookieStoreId })
      else if (what === 'window') {
        w.open = [[], [NORMAL], [SECRET], ALL_WINDOWS()][next(4)]
        for (const x of w.open) for (const fn of w.listeners.windowCreated) fn(x)
      } else if (what === 'fail') w[next(2) ? 'failWrites' : 'mute'] = next(3) === 0
      else if (what === 'time') await w.advance([1, 50, 1000, 3400, 3500, 9000][next(6)])
      else if (what === 'try') await w.message({ cmd: 'probe', cookieStoreId: id })
      else if (what === 'start') {
        w = await onClock(w.store, { windows: w.open })
        follow()
        for (const [row, s] of since) if (stepOf(w, row) !== 'none') Object.assign(s, { at: w.now - 50, proof: false })
      }
      look(what)
    }
  }
  assert.equal(steps, 60 * 40)
  assert.ok(open > 500, String(open))
})

test('first-party isolation that goes on during a step ends the try, and the row stays shut', LIMIT, async () => {
  const on = async () => ({ value: true })
  const odd = async () => {
    throw new Error('no')
  }
  for (const [name, at, answers, why] of /** @type {[string, number, () => Promise<any>, string][]} */ ([
    ['on early', 1000, on, 'isolation'],
    ['on just before the last reload', SETTLES - 1, on, 'isolation'],
    ['unreadable', 1000, odd, 'unread']
  ])) {
    const w = await onClock()
    await w.message(firstExit())
    await w.advance(at)
    w.isolation = answers
    await w.advance(SETTLES)
    shutFor(w, `close-failed ${why}`)
    assert.deepEqual([helpersLeft(w), waitsLeft(w)], [0, 0], name)
    // and it stands, as one seen before a try does
    w.isolation = async () => ({ value: false })
    await w.message({ cmd: 'probe', cookieStoreId: ID })
    await w.advance(9000)
    shutFor(w, `close-failed ${why}`)
    assert.equal(w.helpers.length, 1, name)
  }

  // the one reload of a later try is asked about as well
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(SETTLES - 100)
  w.helpers[0].gone = true
  await w.advance(200)
  shutFor(w, 'close-failed closed')
  let asked = 0
  w.isolation = async () => ({ value: ++asked > 1 })
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(100)
  shutFor(w, 'close-failed isolation')
  assert.deepEqual([asked, w.helpers.length, helpersLeft(w)], [2, 2, 0])
})

test('the row opens once isolation was answered as well, and an answer that does not come ends the try', LIMIT, async () => {
  for (const [takes, opens] of /** @type {[number, boolean][]} */ ([[300, true], [TRIES + 1000, false]])) {
    const w = await onClock()
    await w.message(firstExit())
    await w.advance(1000)
    w.isolation = () => new Promise(resolve => w.ctx.setTimeout(() => resolve({ value: false }), takes))
    await w.advance(SETTLES - 1000 + 200)
    shutFor(w, 'closing')
    // its load is through by then, so one more changes nothing
    await w.ctx.browser.tabs.reload(w.helpers[0].id, {})
    await w.advance(TRIES)
    if (opens) await opened(w)
    else shutFor(w, 'close-failed failed')
    await w.advance(20_000)
    assert.deepEqual([stepOf(w), helpersLeft(w)], [opens ? 'none' : 'close-failed failed', 0])
  }
})

test('with isolation on after a failed step "Try again" opens no tab', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  w.helpers[0].gone = true
  await w.advance(SETTLES)
  shutFor(w, 'close-failed closed')
  w.isolation = async () => ({ value: true })
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(10)
  shutFor(w, 'close-failed isolation')
  assert.equal(w.helpers.length, 1)
})

test('a last reload that comes to the gate on another route ends the try, and no later load makes up for it', LIMIT, async () => {
  for (const [name, route] of /** @type {[string, any][]} */ ([
    ['none', null],
    ['another proxy', FOREIGN],
    ['another host, the same port', { ...FOREIGN, port: 1 }],
    ['the same host by another kind', { ...FOREIGN, type: 'http', host: 'bulkhead.invalid', port: 1 }],
    ['the same host, another port', { ...FOREIGN, host: 'bulkhead.invalid', port: 2 }]
  ])) {
    const w = await onClock()
    await w.message(firstExit())
    await w.advance(SETTLES - 100)
    const { routed } = w
    w.routed = async (/** @type {any} */ d) => {
      await routed(d)
      return route && [route, null]
    }
    await w.advance(110)
    w.routed = routed
    // somebody reloads it, with the route it should have
    const [tab] = w.helpers
    if (!tab.gone) await w.ctx.browser.tabs.reload(tab.id, {})
    await w.advance(1000)
    shutFor(w, 'close-failed failed')
    assert.deepEqual([helpersLeft(w), waitsLeft(w), w.helpers.length], [0, 0, 1], name)
    await w.message({ cmd: 'probe', cookieStoreId: ID })
    await w.advance(10)
    await opened(w)
  }

  // the first reload is not the one that counts
  const w = await onClock()
  const { routed } = w
  w.routed = async (/** @type {any} */ d) => void await routed(d)
  await w.message(firstExit())
  await w.advance(1000)
  w.routed = routed
  shutFor(w, 'closing')
  await w.advance(SETTLES - 900)
  await opened(w)
})

test('only the first load asked about after the last reload can be the proof', LIMIT, async () => {
  const NOWHERE = [{ type: 'socks', host: 'bulkhead.invalid', port: 1, proxyDNS: true }, null]
  for (const [name, late, loads, says] of /** @type {[string, boolean, string[], string][]} */ ([
    ['it alone', false, ['b>', '>b'], 'none'],
    ['one that took its place', false, ['b>', 'c>', '>c'], 'close-failed failed'],
    ['under another label', false, ['x>', '>x'], 'close-failed failed'],
    // here the reload may have done no more than load the tab
    ['one after the tab\'s first load', true, ['a>', '>a', 'b>', '>b'], 'closing'],
    ['the same, asked about in time', true, ['a>', 'b>', '>a', '>b'], 'none']
  ])) {
    const w = await onClock({}, { create: late ? 4000 : 3 })
    await w.message(firstExit())
    await w.advance(100)
    w.mute = true
    // no load but those below
    if (late) Object.assign(w, { loadTakes: 60_000, routed: async () => undefined })
    await w.advance(late ? 4000 : SETTLES)
    const [tab] = w.helpers
    /** @type {Record<string, any>} */
    const seen = {}
    for (const l of loads) {
      const k = l.replace('>', '')
      if (l.endsWith('>')) {
        seen[k] = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: k === 'x' ? OTHER : ID })
        w.route(seen[k])
      } else w.gate({ ...seen[k], proxyInfo: w.via(NOWHERE) })
    }
    await w.advance(1)
    assert.equal(stepOf(w), says, name)
    assert.equal(goes(w), says === 'none' ? EXIT.host : HELD_SHUT, name)
    await w.advance(TRIES)
    assert.equal(stepOf(w), says === 'none' ? 'none' : 'close-failed failed', name)
  }
})

test('the loads of another tab with the address are no proof, however many come', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  const [tab] = w.helpers
  const ask = () => {
    const d = w.request({ url: tab.url, tabId: 4, cookieStoreId: ID })
    w.gate({ ...d, proxyInfo: w.via(w.route(d)) })
  }
  ask()
  w.mute = true
  await w.advance(SETTLES)
  ask()
  ask()
  await w.advance(1)
  shutFor(w, 'closing')
  await w.advance(TRIES)
  shutFor(w, 'close-failed failed')
})

test('a tab lost before Firefox has said which it is ends the try', LIMIT, async () => {
  for (const how of ['unloaded', 'taken', 'unloaded, then taken', 'taken, then unloaded', 'taken after the try was over']) {
    const w = await onClock({}, { create: 50 })
    const { create } = w.ctx.browser.tabs
    /** @type {any} */
    let tab
    w.ctx.browser.tabs.create = async (/** @type {any} */ o) => {
      const out = await create(o)
      tab = w.helpers.find((/** @type {any} */ h) => h.id === out.id)
      if (how.endsWith('over')) await w.message({ cmd: 'unassign', cookieStoreId: ID, host: ON_EXIT.host })
      if (how.startsWith('unloaded,')) w.listeners.tabUpdated[0](tab.id, { discarded: true }, { id: tab.id, cookieStoreId: ID })
      if (how.includes('taken')) goes(w, { type: 'main_frame', tabId: tab.id, url: 'https://a.example/' })
      if (how.endsWith('unloaded')) w.listeners.tabUpdated[0](tab.id, { discarded: true }, { id: tab.id, cookieStoreId: ID })
      return out
    }
    await w.message(firstExit())
    await w.advance(1000)
    const taken = how.includes('taken')
    assert.equal(stepOf(w), how.endsWith('over') ? 'none' : 'close-failed failed', how)
    assert.deepEqual([w.calls.filter((/** @type {string} */ c) => c.startsWith('reload')), tab.gone], [[], !taken], how)
    await w.advance(20_000)
    assert.deepEqual([w.helpers.length, tab.gone, waitsLeft(w)], [1, !taken, 0], how)
    // what is remembered of a tab goes with the answer
    w.ctx.browser.tabs.create = create
    await w.message(how.endsWith('over') ? firstExit() : { cmd: 'probe', cookieStoreId: ID })
    await w.advance(SETTLES + 100)
    assert.deepEqual([stepOf(w), goes(w)], ['none', EXIT.host], how)
    assert.deepEqual([w.eval('creating'), w.eval('lostTabs.size')], [0, 0], how)
  }
})

test('a later try whose tab does not come ends after its five seconds, and a tab that comes then goes', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  w.helpers[0].gone = true
  await w.advance(SETTLES)
  shutFor(w, 'close-failed closed')
  w.createTakes = 20_000
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(TRIES - 1)
  shutFor(w, 'closing')
  await w.advance(1)
  shutFor(w, 'close-failed failed')
  await w.advance(20_000)
  assert.deepEqual([w.helpers.length, helpersLeft(w), waitsLeft(w)], [2, 0, 0])
})

test('"Try again" on a step that has not begun begins it with both reloads and an end', LIMIT, async () => {
  for (const mute of [false, true]) {
    const w = await onClock({ containers: { [SIX]: ON_EXIT }, nameSalt: SALT, kept: { [SIX]: by({ ask: [], now: 'Old', was: [] }) }, toClose: [SIX] })
    assert.deepEqual([w.eval(`removed.has('${SIX}')`), stepOf(w, SIX), w.calls], [true, 'closing', []])
    const { get } = w.ctx.browser.storage.local
    // the read that would let go of it does not come
    w.ctx.browser.storage.local.get = async (/** @type {any} */ k) => {
      if (Array.isArray(k) && k.includes('hardening')) throw new Error('storage did not answer')
      return get(k)
    }
    await w.message({ cmd: 'allowBare', cookieStoreId: SIX, name: SIX }, SETTINGS)
    assert.equal(w.eval(`removed.has('${SIX}')`), false)
    w.mute = mute
    w.t0 = w.now
    await w.message({ cmd: 'probe', cookieStoreId: SIX })
    await w.advance(SETTLES - 10)
    shutFor(w, 'closing', SIX)
    await w.advance(20)
    assert.deepEqual(w.calls.filter((/** @type {string} */ c) => c.startsWith('reload')), ['reload 9000 forced 3', `reload 9000 forced ${SETTLES}`])
    await w.advance(TRIES)
    assert.deepEqual([stepOf(w, SIX), helpersLeft(w), waitsLeft(w)], [mute ? 'close-failed failed' : 'none', 0, 0])
    assert.notEqual(goes(w, { cookieStoreId: SIX }), EXIT.host)
  }
})

test('the step goes on while the first read still waits, and its tab\'s loads are told apart', LIMIT, async () => {
  /** @type {(x?: any) => void} */
  let answer = () => {}
  // a start of Bulkhead in the middle of a step, with a container on Tor beside it
  const w = await onClock({ containers: { [ID]: ON_EXIT, [OTHER]: TOR }, toClose: [ID] }, { rig: (b) => {
    const policy = b.privacy.network.webRTCIPHandlingPolicy
    const { get } = policy
    const out = new Promise((resolve) => {
      answer = resolve
    })
    policy.get = async () => out.then(get)
  } })
  assert.deepEqual([stepOf(w), w.eval('firstReadOver'), w.loads.length], ['closing', false, 1])
  const [tab] = w.helpers
  assert.equal(says(w.route(w.request({ url: tab.url, tabId: 4, cookieStoreId: ID }))), 'nowhere')
  assert.equal(typeof w.route(w.request()).then, 'function')
  await w.advance(SETTLES)
  assert.deepEqual([w.eval('firstReadOver'), stepOf(w), helpersLeft(w), w.loads.length], [false, 'none', 0, 2])
  answer()
  await w.advance(10)
  await opened(w)
})

test('a write ahead of the first read leaves the rows still to close in storage as they are', LIMIT, async () => {
  let reads = false
  const w = await onClock({ containers: { [OTHER]: ON_EXIT, [SIX]: ON_EXIT }, toClose: [OTHER] }, { rig: (b) => {
    const { get } = b.storage.local
    b.storage.local.get = async (/** @type {any} */ k) => {
      if (!reads && Array.isArray(k) && k.includes('hardening')) throw new Error('storage did not answer')
      return get(k)
    }
  } })
  w.message(firstExit())
  await w.advance(5)
  assert.deepEqual([...w.store.toClose].sort(), [ID, OTHER])
  // from exit to exit, so it owes nothing itself
  w.message(firstExit({ cookieStoreId: SIX, host: `custom:${SPARE.id}`, told: undefined }))
  await w.advance(5)
  assert.equal(w.store.containers[SIX].host, `custom:${SPARE.id}`)
  assert.deepEqual([...w.store.toClose].sort(), [ID, OTHER])
  reads = true
  await w.advance(6000)
  const [mine] = w.helpers.filter((/** @type {any} */ h) => h.cookieStoreId === OTHER)
  assert.ok(mine, 'the row from before gets its step')
  await w.advance(SETTLES)
  await opened(w, OTHER)
})

test('a Tor exit after a failed step starts a new one, and one refused for damaged settings holds nothing', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  w.helpers[0].gone = true
  await w.advance(SETTLES)
  shutFor(w, 'close-failed closed')
  assert.equal((await w.message(firstExit({ host: 'tor:tor' }))).ok, true)
  await w.advance(20)
  await opened(w, ID, '127.0.0.1')

  const x = await onClock({ containers: { [OTHER]: ON_EXIT } })
  const { get } = x.ctx.browser.storage.local
  x.ctx.browser.storage.local.get = async (/** @type {any} */ k) => {
    const out = await get(k)
    return Array.isArray(k) && k.includes('hardening') ? { ...out, containers: 'junk' } : out
  }
  const said = x.message(firstExit({ host: 'tor:tor' }))
  await x.advance(SETTLES + 200)
  assert.deepEqual([(await said).code, stepOf(x), goes(x), helpersLeft(x)], ['damaged', 'none', 'direct', 0])
})

test('a computer asleep over the wait calls the last reload when it wakes, with its five seconds from there', LIMIT, async () => {
  for (const create of [3, SETTLES + 61_000]) {
    const w = await onClock({}, { create })
    const timer = w.ctx.setTimeout
    let asleep = false
    /** @type {Function[]} */
    const due = []
    w.ctx.setTimeout = (/** @type {Function} */ fn, /** @type {number} */ ms) => timer(() => asleep ? due.push(fn) : fn(), ms)
    await w.message(firstExit())
    await w.advance(1000)
    asleep = true
    await w.advance(60_000)
    asleep = false
    w.loadTakes = TRIES - 1
    for (const fn of due.splice(0)) fn()
    const woke = w.now
    await w.advance(create > SETTLES ? 3500 : 0)
    const reloads = w.calls.filter((/** @type {string} */ c) => c.startsWith('reload'))
    assert.ok(Number(reloads.at(-1).split(' ').at(-1)) >= woke - w.t0, String(reloads))
    await w.advance(TRIES - 10)
    shutFor(w, 'closing')
    await w.advance(20)
    assert.deepEqual([stepOf(w), goes(w), helpersLeft(w)], ['none', EXIT.host, 0])
  }
})

test('the helper\'s load is stopped also when the look at it fails', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  w.mute = true
  await w.advance(SETTLES)
  const [tab] = w.helpers
  const d = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: ID })
  const via = w.via(w.route(d))
  w.eval(`state.toClose.get('${ID}').loads = null`)
  assert.deepEqual(w.gate({ ...d, proxyInfo: via }), { cancel: true })
  shutFor(w, 'closing')
})

test('the badge of a waiting row says it is blocked, and changes when the row opens', LIMIT, async () => {
  const w = await onClock()
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
  await w.message(firstExit())
  await w.advance(1000)
  const held = { ...w.badges[4] }
  assert.match(held.title, /block/i)
  await w.advance(SETTLES)
  await opened(w)
  const open = { ...w.badges[4] }
  assert.doesNotMatch(open.title, /block/i)
  await w.eval(`updateBadgesFor('${ID}')`)
  await w.advance(1)
  assert.deepEqual({ ...w.badges[4] }, open)
})

test('a press for an exit goes out from one place, and says so only from the button of its warning', LIMIT, () => {
  const src = path.join(__dirname, '..', '..', 'src')
  const pages = fs.readdirSync(src, { recursive: true }).map(String).filter(f => /\.js$/.test(f) && !/^(background|decide|providers|relays)\.js$/.test(f))
  const sends = pages.filter(f => /cmd: 'assign'/.test(fs.readFileSync(path.join(src, f), 'utf8')))
  assert.deepEqual(sends.map(f => f.replaceAll('\\', '/')), ['ui/parts.js'])
  const callers = pages.map(f => [f.replaceAll('\\', '/'), (fs.readFileSync(path.join(src, f), 'utf8').match(/parts\.giveExit\(/g) || []).length]).filter(([, n]) => n)
  assert.deepEqual(callers.sort(), [['options/options.js', 2], ['popup/popup.js', 1], ['ui/provider-picker.js', 1]])
})

test('the warning goes by what the page shows of the row', LIMIT, () => {
  const on = (/** @type {string} */ reason, over = {}) => ({ ...ON_EXIT, gate: { open: false, reason }, ...over })
  for (const [entry, tells] of /** @type {[any, boolean][]} */ ([
    [undefined, true], [{ ...FORCED_CONFIG, host: 'direct', gate: { open: true, reason: 'forced-direct' } }, true], [{ ...FORCED_CONFIG, gate: { open: false, reason: 'no-proxy' } }, true],
    [on('close-failed', { closeWhy: 'closed' }), true], [on('closing'), false], [on('closing', { closeWhy: 'window' }), false],
    [on('proxy-down'), false], [on('proxy-unverified'), false], [on('tor-down'), false], [{ ...ON_EXIT, gate: { open: true, reason: 'unchecked' } }, false]
  ])) assert.equal(fmt.tellsFirst(entry), tells, JSON.stringify(entry))
})

test('a reset with a container on Force direct reported meanwhile writes twice, and answers ok when the second fails', LIMIT, async () => {
  for (const failing of [false, true]) {
    const w = await session(onForced(), listsOld())
    await damage(w)
    const { set } = w.ctx.browser.storage.local
    let n = 0
    w.ctx.browser.storage.local.set = async (/** @type {any} */ o) => {
      if (!o.containers) return set(o)
      if (++n === 1) {
        await set(o)
        report(w, 'identityUpdated', 'New')
        return undefined
      }
      if (failing) throw new Error('storage took nothing')
      return set(o)
    }
    assert.deepStrictEqual(await told(w, { cmd: 'resetAssignments' }), { ok: true })
    assert.equal(n, 2)
    assert.deepStrictEqual(sentBy(w), STOPPED)
    assert.deepStrictEqual(sentBy(await restarted(w, 'New')).slice(0, 2), failing ? ['direct', 'direct'] : ['nowhere', 'nowhere'])
  }
})

test('one container on an exit that is reported while a reset is written makes it write once', LIMIT, async () => {
  const w = await session(HAD, listsOld())
  await damage(w)
  const { set } = w.ctx.browser.storage.local
  let n = 0
  w.ctx.browser.storage.local.set = async (/** @type {any} */ o) => {
    if (o.containers && ++n === 1) {
      await set(o)
      report(w, 'identityRemoved', 'Old')
      return undefined
    }
    return set(o)
  }
  assert.deepStrictEqual(await told(w, { cmd: 'resetAssignments' }), { ok: true })
  assert.equal(n, 1)
})

test('a reset that storage does not take leaves the settings as damaged as they were', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  await damage(w)
  failWrites(w, 1)
  assert.equal((await told(w, { cmd: 'resetAssignments' })).ok, false)
  const before = JSON.stringify(w.store)
  report(w, 'identityUpdated', 'New')
  await w.advance(20)
  assert.equal(JSON.stringify(w.store), before)
})

/** @param {string} [host] the word of the page @param {string} [name] @param {string} [id] */
const turnOn = (host = 'none', name = 'Old', id = SIX) => ({ cmd: 'forceDirect', cookieStoreId: id, name, host })
const TAKEN_OVER = { ok: false, code: 'exit', error: fmt.OTHER_EXIT }
const NOT_YET = { ok: false, code: 'starting', error: fmt.STARTING.text }
const ALONE = { ...HAD, containers: { [OTHER]: ON_EXIT } }
const RELAYED = { provider: 'mullvad', ...RELAY }

// what can stand for a number: the word for it, and the record the press leaves
/** @type {[string, string, any, string, string[]][]} */
const STANDING = [
  ['nothing', 'none', { ...HAD, containers: { [OTHER]: ON_EXIT } }, 'only', []],
  ['nothing in a profile with no salt', 'none', { containers: {} }, 'only', []],
  ['allowed without an exit', 'none', { ...HAD, containers: { [SIX]: MARK }, kept: { [SIX]: by({ ask: [], now: 'Old', bare: 'yes', was: [EXIT.host] }) } }, 'yes', [EXIT.host]],
  ['an exit', ON_EXIT.host, HAD, 'only', [ON_EXIT.host]],
  ['an exit on a used number', ON_EXIT.host, { ...HAD, kept: { [SIX]: ENDED } }, 'yes', [ON_EXIT.host]],
  ['a server', RELAY.host, { ...HAD, containers: { [SIX]: RELAYED } }, 'only', [RELAY.host]],
  ['Tor', TOR.host, { ...HAD, containers: { [SIX]: TOR } }, 'only', [TOR.host]],
  ['no provider', 'unreadable', { ...HAD, containers: { [SIX]: {} } }, 'only', []],
  ['text', 'unreadable', { ...HAD, containers: { [SIX]: 'direct' } }, 'only', []],
  ['the word with an address', 'unreadable', { ...HAD, containers: { [SIX]: { ...FORCED, ip: '203.0.113.5', port: 1080 } } }, 'only', []],
  ['the word with no record', 'unreadable', { ...HAD, containers: { [SIX]: FORCED } }, 'only', []],
  ['an exit called none', 'unreadable', { ...HAD, containers: { [SIX]: { ...ON_EXIT, host: 'none' } } }, 'only', ['none']],
  ['an exit called closed', 'unreadable', { ...HAD, containers: { [SIX]: { ...ON_EXIT, host: 'closed' } } }, 'only', ['closed']],
  ['a mark alone', 'closed', { ...HAD, containers: { [SIX]: MARK } }, 'yes', []],
  ['a record alone', 'closed', { ...HAD, containers: { [OTHER]: ON_EXIT }, kept: { [SIX]: ENDED } }, 'yes', []],
  ['blocked, its exit stored', 'closed', { ...HAD, kept: { [SIX]: by({ ask: ['Old'], now: 'Bank', was: [] }) } }, 'yes', [ON_EXIT.host]],
  ['blocked, was on Force direct', 'closed', { ...HAD, containers: { [SIX]: FORCED }, kept: { [SIX]: chose('only', 'Bank') } }, 'yes', []],
  ['Force direct', 'direct', onForced(), 'only', []],
  ['Force direct on a used number', 'direct', onForced('yes'), 'yes', []]
]
// as a page has it from getState
/** @param {any} w @param {string} [id] @returns {string} */
const wordOn = (w, id = SIX) => {
  if (w.eval(`removed.has('${id}')`)) return 'closed'
  const c = w.eval(`state.containers['${id}']`)
  return !c ? 'none' : c.provider === 'direct' ? 'direct' : ['', undefined, 'none', 'closed'].includes(c.host) ? 'unreadable' : c.host
}
const WORDS = ['closed', 'none', 'direct', 'unreadable', ON_EXIT.host, RELAY.host, TOR.host, '', undefined, null, 5, {}]

// answers, storage and what is held, to see that a refusal changed nothing
/** @param {any} w */
const allOf = w => JSON.stringify([w.store, sentBy(w), sentBy(w, OTHER), w.webrtc, w.prediction, w.eval('[[...removed], [...letGo], [...made], [...heldExit.keys()], [...state.toClose.keys()]]')])

test('Force direct is turned on by its press from everything that can stand for a container, in one write with its record', LIMIT, async () => {
  for (const [what, word, store, direct, was] of STANDING) {
    const w = await session(store, listsOld())
    const sets = writes(w)
    assert.deepStrictEqual(await told(w, turnOn(word)), { ok: true }, what)
    for (const ms of [0, 1, 3500, 6000]) {
      await w.advance(ms)
      assert.deepStrictEqual(sentBy(w), IN_FORCE, what)
    }
    assert.equal(sets.length, 1, what)
    assert.ok(sets[0].includes('kept') && (store.nameSalt || sets[0].includes('nameSalt')), what)
    const record = by({ ask: [], now: 'Old', was }, w.store.nameSalt)
    assert.deepStrictEqual([w.store.containers[SIX], w.store.kept[SIX]], [FORCED, { ...record, direct }], what)
    // no closing step on the way out of the proxies
    assert.deepStrictEqual([w.helpers, 'toClose' in w.store], [[], false], what)
    assert.deepStrictEqual([...await laterStarts(w, 'Old'), ...await laterStarts(w, 'New')], [...STAYS, ...SHUT], what)
  }
})

test('the record a press for Force direct leaves never allows as well, and is one that its reader takes', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    const w = await session(store, listsOld())
    await told(w, turnOn(word))
    const record = w.store.kept[SIX]
    assert.deepStrictEqual([Object.keys(record).sort(), 'bare' in w.eval(`kept['${SIX}']`)], [['ask', 'direct', 'now', 'was'], false], what)
    assert.deepStrictEqual({ ...w.ctx.providers.keptRecord(record) }.direct, record.direct, what)
    const { nameSalt } = w.store
    assert.deepStrictEqual(['Old', 'New'].map(name => w.ctx.providers.judgeRecord(record, FORCED, hashed(name, nameSalt))), ['stored', 'shut'], what)
  }
})

test('until the read after its press nothing leaves a container that had no exit, and one with an exit stays on it', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    const w = await session(store, listsOld())
    const before = meets(w, SIX)
    const meanwhile = before === 'direct' ? 'nowhere' : before
    const met = await during(w, SIX, w.message(turnOn(word), SETTINGS))
    assert.deepStrictEqual(met.filter((x, i) => x !== met[i - 1]), before === 'null' ? ['null'] : [...new Set([before, meanwhile]), 'null'], what)
    // the read fails, and a later one works
    const other = await session(store, listsOld())
    at(other, 'written', () => {
      other.failReads = 99
    })
    assert.deepStrictEqual([await told(other, turnOn(word)), meets(other, SIX)], [{ ok: true }, meanwhile], what)
    other.failReads = 0
    await other.advance(60_000)
    assert.deepStrictEqual([sentBy(other), ...await laterStarts(other, 'Old')], [IN_FORCE, ...STAYS], what)
  }
})

test('a press for Force direct says what its page showed there, and any other word changes nothing', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    for (const said of WORDS) {
      if (said === word) continue
      const w = await session(store, listsOld())
      const before = allOf(w)
      assert.deepStrictEqual(await told(w, { ...turnOn(), host: said }), TAKEN_OVER, `${what}: ${said}`)
      await w.advance(50)
      assert.equal(allOf(w), before, `${what}: ${said}`)
    }
  }
})

test('a blocked number is put on Force direct from Settings only, everything else from the popup too', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    const w = await session(store, listsOld())
    const before = allOf(w)
    const out = { ...await w.message(turnOn(word), POPUP) }
    if (word === 'closed') assert.deepStrictEqual([out, allOf(w)], [{ ok: false, error: 'refused' }, before], what)
    else assert.deepStrictEqual([out, sentBy(w)], [{ ok: true }, IN_FORCE], what)
  }
  // blocked while the press waits for its turn
  const list = listsOld()
  const w = await session(onForced(), list)
  const release = holdQueue(w)
  const out = w.message(turnOn('direct'), POPUP)
  await rename(w, list, 'New')
  list[SIX] = 'Old'
  release()
  assert.deepStrictEqual([{ ...await out }, sentBy(w)], [TAKEN_OVER, STOPPED])
})

test('a press for Force direct that cannot be taken says why and changes nothing', LIMIT, async () => {
  const ROW = { ok: false, error: 'bad assignment', code: 'row' }
  /** @param {string} what @param {any} w @param {any} msg @param {any} says */
  const refuses = async (what, w, msg, says) => {
    const before = allOf(w)
    assert.deepStrictEqual(await told(w, msg), says, what)
    await w.advance(50)
    assert.equal(allOf(w), before, what)
  }
  const w = await session(HAD, listsOld())
  for (const id of ['firefox-default', 'firefox-private', 'firefox-container-', 'firefox-container-6 ', 'firefox-container-x', '__proto__', '', 6, null, undefined, [SIX]]) {
    await refuses(`row ${id}`, w, { ...turnOn(), cookieStoreId: id }, ROW)
  }
  await refuses('gone', w, turnOn('none', 'Old', CLOSED), NOT_THERE)
  for (const name of ['New', 'old', '', undefined, null, 5]) await refuses(`changed ${name}`, w, { ...turnOn(ON_EXIT.host), name }, RENAMED)
  const { query } = w.ctx.browser.contextualIdentities
  for (const list of [async () => null, async () => {
    throw new Error('Contextual identities are currently disabled')
  }]) {
    w.ctx.browser.contextualIdentities.query = list
    await refuses('unsaid', w, turnOn(ON_EXIT.host), NOT_SAID)
  }
  // it answers the first look and not the one in the queue
  for (const [then, says] of /** @type {[any, any][]} */ ([[null, NOT_SAID], [[], NOT_THERE], [[{ cookieStoreId: SIX, name: 'New' }], RENAMED], [[{ cookieStoreId: SIX, name: 5 }], RENAMED]])) {
    let n = 0
    w.ctx.browser.contextualIdentities.query = async () => n++ ? then : query()
    await refuses(`then ${JSON.stringify(then)}`, w, turnOn(ON_EXIT.host), says)
  }
  w.ctx.browser.contextualIdentities.query = query
  await w.set({ containers: 'x' })
  await w.advance(50)
  await refuses('damaged', w, turnOn(ON_EXIT.host), REFUSED)

  // found by the press itself
  const late = await session(HAD, listsOld())
  late.store.containers = 'x'
  assert.deepStrictEqual([await told(late, turnOn(ON_EXIT.host)), late.store.containers], [REFUSED, 'x'])
})

test('Force direct is not turned on before the first read, nor before Firefox has listed its containers once', LIMIT, async () => {
  const early = world(JSON.parse(JSON.stringify(ALONE)))
  early.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'Old' }]
  early.failReads = 1
  const out = await told(early, turnOn())
  assert.deepStrictEqual([out, early.store.containers, early.store.kept], [NOT_YET, ALONE.containers, undefined])

  for (const how of ['refuses', 'no list']) {
    const w = world(JSON.parse(JSON.stringify(ALONE)))
    const answers = async () => [{ cookieStoreId: SIX, name: 'Old' }]
    w.ctx.browser.contextualIdentities.query = async () => {
      if (how === 'no list') return null
      throw new Error('Contextual identities are currently disabled')
    }
    await w.advance(50)
    w.ctx.browser.contextualIdentities.query = answers
    assert.deepStrictEqual([await told(w, turnOn()), w.store.containers], [NOT_YET, ALONE.containers], how)
    // asked again on the tick, until it answers
    w.fire('alarm', { name: 'tick' })
    await w.advance(50)
    let asked = 0
    w.ctx.browser.contextualIdentities.query = async () => {
      asked++
      return answers()
    }
    w.fire('alarm', { name: 'tick' })
    await w.advance(50)
    assert.equal(asked, 0, how)
    assert.deepStrictEqual([await told(w, turnOn()), sentBy(w)], [{ ok: true }, IN_FORCE], how)
  }
})

test('only the popup and Settings turn Force direct on, and neither does while the settings are damaged', LIMIT, async () => {
  const tab = { id: 4, cookieStoreId: SIX }
  const own = 'bulkhead@test'
  const REFUSES = { ok: false, error: 'refused' }
  /** @type {[string, any][]} */
  const others = [
    ['a page of a site', { id: own, url: 'https://example.com/', tab }],
    ['a page of a site with no tab', { id: own, url: 'https://example.com/' }],
    ['no address', { id: own, tab }],
    ['another extension', { id: 'other@test', url: 'moz-extension://11111111-2222-3333-4444-555555555555/popup.html' }],
    ['another extension, under an address of ours', { id: 'other@test', url: `${BASE}popup/popup.html` }],
    ['the blocked page', { id: own, url: `${BASE}blocked/blocked.html?reason=x`, tab }],
    ['the background page', { id: own, url: `${BASE}_generated_background_page.html` }],
    ['the popup, spelled another way', { id: own, url: `${BASE}popup//popup.html`, tab }],
    ['the popup in capitals', { id: own, url: `${BASE}popup/POPUP.html`, tab }],
    ['the tail', { id: own, url: `${BASE}tail.html`, tab }]
  ]
  const w = await session(ALONE, listsOld())
  const before = allOf(w)
  for (const [what, sender] of others) {
    assert.deepStrictEqual({ ...await w.message(turnOn(), sender) }, REFUSES, what)
    await w.advance(50)
    assert.equal(allOf(w), before, what)
  }
  // known by address, so in a tab they are what they are in the toolbar
  for (const url of [`${BASE}popup/popup.html?x#y`, `${BASE}popup/popup.html`, `${BASE}options/options.html`]) {
    const on = await session(ALONE, listsOld())
    assert.deepStrictEqual([{ ...await on.message(turnOn(), { id: own, url, tab }) }, sentBy(on)], [{ ok: true }, IN_FORCE], url)
  }
  await damage(w)
  // said ahead of anything about the row or its name
  for (const sender of [SETTINGS, POPUP]) {
    for (const over of [{}, { name: 'New' }, { cookieStoreId: 'firefox-default' }]) assert.deepStrictEqual({ ...await w.message({ ...turnOn(), ...over }, sender) }, REFUSED)
  }
  assert.equal(w.store.containers, 'x')
})

test('nothing in storage puts a container on Force direct with no press but its exact entry with the record of one', LIMIT, async () => {
  const entries = [FORCED, { ...FORCED, gone: true }, { provider: 'Direct' }, { provider: ['direct'] }, 'direct', { direct: true }, [FORCED]]
  const records = [undefined, chose('only', 'New'), { ...chose(), bare: 'yes' }, { ...chose(), direct: true }, { ...chose(), ask: [hashed('Old')] }, { ...chose(), now: null }]
  for (const entry of entries) {
    for (const record of records) {
      const label = JSON.stringify([entry, record])
      const w = await session({ ...HAD, containers: { [SIX]: entry }, ...(record ? { kept: { [SIX]: record } } : {}) }, listsOld())
      assert.notDeepStrictEqual(sentBy(w)[0], 'null', label)
      // and any other command leaves it so
      for (const msg of [{ cmd: 'probe', cookieStoreId: SIX }, { cmd: 'setStrict', on: false }, { cmd: 'assign', cookieStoreId: SIX, host: 'direct', name: 'Old' }, { cmd: 'setFlag', name: 'forceDirect', on: true }]) {
        await w.message(msg, SETTINGS)
        assert.notEqual(sentBy(w)[0], 'null', label)
      }
    }
  }
})

test('of two pages that press for one container the later is told that another thing is set there now', LIMIT, async () => {
  // both are drawn and pressed before either is stored
  const inTurn = async (/** @type {any} */ w, /** @type {any} */ first, /** @type {any} */ second) => {
    const release = holdQueue(w)
    const a = w.message(first, POPUP)
    await w.advance(0)
    const b = w.message(second, SETTINGS)
    await w.advance(0)
    release()
    return [{ ...await a }, { ...await b }]
  }
  const toExit = { cmd: 'assign', cookieStoreId: SIX, host: `custom:${SPARE.id}`, name: 'Old' }
  const off = (/** @type {string} */ host) => ({ cmd: 'unassign', cookieStoreId: SIX, gone: false, name: 'Old', host })
  let w = await session(ALONE, listsOld())
  assert.deepStrictEqual([await inTurn(w, turnOn(), turnOn()), sentBy(w)], [[{ ok: true }, TAKEN_OVER], IN_FORCE])
  w = await session(ALONE, listsOld())
  assert.deepStrictEqual([await inTurn(w, toExit, turnOn()), fares(w)], [[{ ok: true }, TAKEN_OVER], SPARE.host])
  // the exit was picked for a number that was new
  w = await session(ALONE, listsOld())
  assert.deepStrictEqual([await inTurn(w, turnOn(), toExit), sentBy(w)], [[{ ok: true }, NOT_THERE], IN_FORCE])
  w = await session(HAD, listsOld())
  assert.deepStrictEqual([await inTurn(w, toExit, turnOn(ON_EXIT.host)), fares(w)], [[{ ok: true }, TAKEN_OVER], SPARE.host])
  w = await session(HAD, listsOld())
  assert.deepStrictEqual([await inTurn(w, turnOn(ON_EXIT.host), off(ON_EXIT.host)), sentBy(w)], [[{ ok: true }, TAKEN_OVER], IN_FORCE])
  w = await session(HAD, listsOld())
  assert.deepStrictEqual([await inTurn(w, off(ON_EXIT.host), turnOn(ON_EXIT.host)), fares(w)], [[{ ok: true }, TAKEN_OVER], 'direct'])
  w = await session(onForced(), listsOld())
  assert.deepStrictEqual([await inTurn(w, toExit, off('direct')), fares(w)], [[{ ok: true }, TAKEN_OVER], SPARE.host])
  w = await session(onForced(), listsOld())
  assert.deepStrictEqual([await inTurn(w, off('direct'), turnOn('direct')), fares(w)], [[{ ok: true }, TAKEN_OVER], 'direct'])
})

test('Force direct is taken off to no exit only by a page that showed it, or that showed no word', LIMIT, async () => {
  const off = (/** @type {any} */ host) => ({ cmd: 'unassign', cookieStoreId: SIX, gone: false, name: 'Old', host })
  for (const [said, out, fared] of /** @type {[any, any, string][]} */ ([['direct', { ok: true }, 'direct'], ['', { ok: true }, 'direct'], [undefined, { ok: true }, 'direct'], [ON_EXIT.host, TAKEN_OVER, 'forced']])) {
    const w = await session(onForced(), listsOld())
    assert.deepStrictEqual([await told(w, off(said)), fares(w)], [out, fared], String(said))
  }
  const w = await session(HAD, listsOld())
  assert.deepStrictEqual([await told(w, off('direct')), fares(w)], [TAKEN_OVER, EXIT.host])
})

test('from Force direct to an exit the closing step runs, and from an exit or nothing to Force direct none does', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    const w = await session(store, listsOld())
    await told(w, turnOn(word))
    assert.deepStrictEqual([w.helpers.length, w.store.toClose], [0, undefined], what)
    if (!store.customExits) continue
    assert.deepStrictEqual(await told(w, { ...TO_EXIT, told: false }), { ok: false, error: 'not told', code: 'tell' }, what)
    assert.deepStrictEqual(sentBy(w), IN_FORCE, what)
    assert.deepStrictEqual([await told(w, TO_EXIT), fares(w), w.helpers.map((/** @type {any} */ h) => [h.cookieStoreId, h.forced, h.gone])], [{ ok: true }, SPARE.host, [[SIX, 2, true]]], what)
  }
})

test('a row that waits for its closing leaves it for Force direct, and its tab is closed', LIMIT, async () => {
  for (const failed of [false, true]) {
    const w = world(JSON.parse(JSON.stringify(ALONE)), [], undefined, true)
    w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'Old' }]
    w.answer = named
    w.isolated = failed
    await w.advance(50)
    await told(w, { ...TO_EXIT })
    await w.advance(100)
    assert.deepStrictEqual([sentBy(w), w.store.toClose], [STOPPED, [SIX]])
    assert.deepStrictEqual([await told(w, turnOn(TO_EXIT.host)), sentBy(w)], [{ ok: true }, IN_FORCE])
    await w.advance(20_000)
    assert.deepStrictEqual([sentBy(w), w.store.toClose, w.helpers.map((/** @type {any} */ h) => h.gone)], [IN_FORCE, undefined, failed ? [] : [true]])
  }
})

test('the listener that stays last is moved when Force direct is the first thing assigned', LIMIT, async () => {
  const w = await session({ containers: {} }, listsOld())
  await w.advance(1000)
  const before = w.eval('tailMovedAt')
  assert.deepStrictEqual(await told(w, turnOn()), { ok: true })
  assert.deepStrictEqual([before < w.now, w.eval('tailMovedAt')], [true, w.now])
})

/** @type {[string, (w: any, list: Record<string, string>) => void, any][]} */
const MEANWHILE = [
  ['made', (w, list) => {
    list[SIX] = 'New'
    report(w, 'identityCreated', 'New')
  }, NOT_THERE],
  ['made under the same name', w => report(w, 'identityCreated', 'Old'), NOT_THERE],
  ['deleted', (w, list) => {
    delete list[SIX]
    report(w, 'identityRemoved', 'Old')
  }, NOT_THERE],
  ['renamed', (w, list) => {
    list[SIX] = 'New'
    report(w, 'identityUpdated', 'New')
  }, RENAMED],
  ['renamed, and named back', (w) => {
    report(w, 'identityUpdated', 'New')
    report(w, 'identityUpdated', 'Old')
  }, RENAMED]
]

test('what Firefox reports while Force direct is being written undoes the press, whatever stood there', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    for (const [event, happens, says] of MEANWHILE) {
      for (const stored of [false, true]) {
        const label = `${what}, ${event}, ${stored}`
        const list = listsOld()
        const w = await session(store, list)
        const before = JSON.stringify(w.store.containers[SIX])
        inWrite(w, stored, () => happens(w, list))
        assert.deepStrictEqual(await told(w, turnOn(word)), says, label)
        assert.notEqual(sentBy(w)[0], 'null', label)
        await w.advance(50)
        assert.notEqual(sentBy(w)[0], 'null', label)
        if (event !== 'deleted') assert.equal(JSON.stringify(w.store.containers[SIX]), before, label)
        for (const next of ['Old', 'New', undefined]) {
          for (const fared of await laterStarts(w, next)) assert.notEqual(fared, 'forced', `${label} ${next}`)
        }
      }
    }
  }
  // one that is there since the start only, with no event
  for (const [, happens, says] of MEANWHILE) {
    const list = { ...LISTS }
    const w = await session(ALONE, list)
    list[SIX] = 'Old'
    inWrite(w, true, () => happens(w, list))
    assert.deepStrictEqual([await told(w, turnOn()), sentBy(w)[0], w.store.containers], [says, 'direct', ALONE.containers])
  }
  // a new colour is no other name
  const w = await session(ALONE, listsOld())
  inWrite(w, true, () => report(w, 'identityUpdated', 'Old'))
  assert.deepStrictEqual([await told(w, turnOn()), sentBy(w)], [{ ok: true }, IN_FORCE])
})

test('an undo that storage does not take leaves the container blocked, and the record of the press goes with the next write', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    for (const [event, happens] of MEANWHILE) {
      const label = `${what}, ${event}`
      const list = listsOld()
      const w = await session(store, list)
      inWrite(w, true, () => {
        happens(w, list)
        failWrites(w, 1)
      })
      const out = await told(w, turnOn(word)).catch(() => ({ ok: false }))
      assert.equal(out.ok, false, label)
      assert.notEqual(sentBy(w)[0], 'null', label)
      await w.advance(6000)
      assert.deepStrictEqual(sentBy(w), STOPPED, label)
      for (const next of ['Old', 'New', undefined]) {
        for (const fared of await laterStarts(w, next)) assert.notEqual(fared, 'forced', `${label} ${next}`)
      }
    }
  }
})

test('what Firefox reports between a press for Force direct and its read blocks the container for good', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    for (const [event, happens] of MEANWHILE) {
      const label = `${what}, ${event}`
      const list = listsOld()
      const w = await session(store, list)
      at(w, 'written', () => {
        w.failReads = 99
      })
      assert.deepStrictEqual(await told(w, turnOn(word)), { ok: true }, label)
      happens(w, list)
      assert.deepStrictEqual(sentBy(w), STOPPED, label)
      w.failReads = 0
      await w.advance(60_000)
      assert.deepStrictEqual([sentBy(w), Boolean((w.store.kept[SIX] || {}).direct)], [STOPPED, false], label)
      for (const next of ['Old', 'New', undefined]) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${label} ${next}`)
    }
  }
})

test('a press for Force direct that storage does not take leaves everything as it was, and the next one is taken', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    const w = await session(store, listsOld())
    const before = allOf(w)
    const mend = failWrites(w, Infinity)
    assert.equal(await w.message(turnOn(word), SETTINGS).then(() => 'taken', () => 'threw'), 'threw', what)
    assert.equal(allOf(w), before, what)
    mend()
    await w.advance(6000)
    assert.equal(allOf(w), before, what)
    const next = await laterStarts(w, 'Old')
    if (word !== 'direct') assert.equal(next.includes('forced'), false, what)
    assert.deepStrictEqual([await told(w, turnOn(word)), sentBy(w)], [{ ok: true }, IN_FORCE], what)
  }
})

/** @type {[string, any][]} */
const PRESSES_ON = [
  ['an exit', { ...TO_EXIT }], ['Tor', { ...TO_EXIT, host: 'tor:tor' }],
  ['no exit', { cmd: 'unassign', cookieStoreId: SIX, gone: false, host: 'direct' }], ['Force direct', turnOn('direct')]
]

test('a press that finds another name in Firefox\'s list ends Force direct, in storage too, whichever name its page showed', LIMIT, async () => {
  for (const [what, msg] of PRESSES_ON) {
    for (const direct of /** @type {const} */ (['only', 'yes'])) {
      for (const shown of ['Old', 'New']) {
        for (const failing of [false, true]) {
          const label = `${what}, ${direct}, ${shown}, ${failing}`
          const list = listsOld()
          const w = await session(onForced(direct), list)
          assert.deepStrictEqual(sentBy(w), IN_FORCE, label)
          list[SIX] = 'New'
          const mend = failing ? failWrites(w, Infinity) : () => {}
          const out = await told(w, { ...msg, name: shown }).catch(() => ({ ok: false, code: 'threw' }))
          const taken = shown === 'New' && msg.cmd === 'assign'
          const says = !taken ? shown === 'New' && msg.cmd === 'forceDirect' ? MADE : RENAMED : failing ? { ok: false, code: 'threw' } : { ok: true }
          assert.deepStrictEqual(out, says, label)
          if (!taken || failing) {
            assert.deepStrictEqual(sentBy(w), STOPPED, label)
            // Firefox still has the new name at the next start, and nothing was stored
            if (failing) assert.deepStrictEqual(await laterStarts(w, 'New'), SHUT, label)
            mend()
            await w.advance(6000)
            assert.deepStrictEqual([sentBy(w), Boolean(w.store.kept[SIX].direct), w.store.containers[SIX]], [STOPPED, false, FORCED], label)
            for (const next of ['New', 'Old']) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${label} ${next}`)
          } else assert.notEqual(sentBy(w)[0], 'null', label)
        }
      }
    }
  }
})

test('the first look at Firefox\'s list ends Force direct where it has another name than the start had', LIMIT, async () => {
  const w = world(JSON.parse(JSON.stringify(onForced())))
  let n = 0
  w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: n++ ? 'New' : 'Old' }]
  await w.advance(50)
  assert.deepStrictEqual([sentBy(w), Boolean(w.store.kept[SIX].direct)], [STOPPED, false])
  assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT)
})

test('a container with an exit whose number went to another one unseen is not put on Force direct under the new name', LIMIT, async () => {
  for (const kept of [undefined, { [SIX]: ENDED }]) {
    for (const shown of ['an event', 'a new colour of the new one', 'nothing']) {
      const label = `${shown} ${JSON.stringify(kept)}`
      const list = listsOld()
      const w = await session({ ...HAD, ...(kept ? { kept } : {}) }, list)
      list[SIX] = 'New'
      if (shown === 'an event') report(w, 'identityCreated', 'New')
      if (shown === 'a new colour of the new one') report(w, 'identityUpdated', 'New')
      await w.advance(50)
      const before = w.store.containers[SIX]
      const word = shown === 'an event' ? 'closed' : ON_EXIT.host
      assert.deepStrictEqual([await told(w, turnOn(word, 'New')), w.store.containers[SIX]], [MADE, before], label)
      assert.notEqual(sentBy(w)[0], 'null', label)
      // a reload of Bulkhead sees whatever is listed then, unless the creation was stored
      const reload = await restarted(w, 'New', false)
      const again = await told(reload, turnOn(fares(reload) === 'nowhere' ? 'closed' : ON_EXIT.host, 'New'))
      assert.deepStrictEqual(again, shown === 'an event' ? MADE : { ok: true }, label)
      const next = await restarted(w, 'New')
      assert.deepStrictEqual(await told(next, turnOn(fares(next) === 'nowhere' ? 'closed' : ON_EXIT.host, 'New')), { ok: true }, label)
      assert.deepStrictEqual([sentBy(next), ...await laterStarts(next, 'New'), ...await laterStarts(next, 'Old')], [IN_FORCE, ...STAYS, ...SHUT], label)
    }
  }
})

test('a container that never had an exit is put on Force direct under its new name, and one that had one waits for a restart', LIMIT, async () => {
  const list = listsOld()
  const w = await session(ALONE, list)
  await rename(w, list, 'New')
  assert.deepStrictEqual([await told(w, turnOn('none', 'New')), sentBy(w)], [{ ok: true }, IN_FORCE])
  // and again after the block of a rename
  await rename(w, list, 'Newer')
  assert.deepStrictEqual([sentBy(w), await told(w, turnOn('closed', 'Newer')), sentBy(w)], [STOPPED, { ok: true }, IN_FORCE])

  for (const taken of ['on it', 'taken off', 'reset']) {
    const named_ = listsOld()
    const had = await session(HAD, named_)
    if (taken === 'taken off') await told(had, { cmd: 'unassign', cookieStoreId: SIX, gone: false, name: 'Old' })
    if (taken === 'reset') {
      await damage(had)
      await told(had, { cmd: 'resetAssignments' })
    }
    await rename(had, named_, 'New')
    const word = taken === 'on it' ? ON_EXIT.host : 'none'
    const before = allOf(had)
    assert.deepStrictEqual([await told(had, turnOn(word, 'New')), allOf(had)], [MADE, before], taken)
    // back under the name it had, it is the one it was
    await rename(had, named_, 'Old')
    assert.deepStrictEqual([await told(had, turnOn(word)), sentBy(had)], [{ ok: true }, IN_FORCE], taken)
  }
  // one that is only held for a blocked number counts the same
  const held = listsOld()
  const shut = await session({ ...HAD, kept: { [SIX]: by({ ask: ['Old'], now: 'Bank', was: [] }) } }, held)
  await rename(shut, held, 'New')
  assert.deepStrictEqual([await told(shut, turnOn('closed', 'New')), sentBy(shut)], [MADE, STOPPED])
  // the exit goes with the press that is taken, since its tabs are direct by it
  const after = listsOld()
  const x = await session(HAD, after)
  await told(x, turnOn(ON_EXIT.host))
  await rename(x, after, 'New')
  assert.deepStrictEqual([await told(x, turnOn('closed', 'New')), sentBy(x)], [{ ok: true }, IN_FORCE])
})

test('a number given out twice since Bulkhead started is not put on Force direct before Firefox restarts', LIMIT, async () => {
  /** @type {[string, string, any, (w: any, list: Record<string, string>) => Promise<void>][]} */
  const twice = [
    ['nothing, deleted and made', 'none', ALONE, async (w, list) => {
      await drop(w, list, SIX, 'Old')
      await make(w, list, SIX, 'Old')
    }],
    ['nothing, made again', 'none', ALONE, (w, list) => make(w, list, SIX, 'Old')],
    ['an exit, made again', 'closed', HAD, (w, list) => make(w, list, SIX, 'Old')],
    ['an exit, deleted and made', 'closed', HAD, async (w, list) => {
      await drop(w, list, SIX, 'Old')
      await make(w, list, SIX, 'Old')
    }],
    ['Force direct, made again', 'closed', onForced(), (w, list) => make(w, list, SIX, 'Old')]
  ]
  for (const [what, word, store, happens] of twice) {
    const list = listsOld()
    const w = await session(store, list)
    await happens(w, list)
    const before = allOf(w)
    assert.deepStrictEqual([await told(w, turnOn(word)), allOf(w)], [MADE, before], what)
    // the note of it is stored where the number had something
    const reload = await restarted(w, 'Old', false)
    assert.deepStrictEqual(await told(reload, turnOn(word)), word === 'closed' ? MADE : { ok: true }, what)
    const next = await restarted(w, 'Old')
    assert.deepStrictEqual([await told(next, turnOn(word)), sentBy(next), ...await laterStarts(next, 'Old')], [{ ok: true }, IN_FORCE, ...STAYS], what)
  }
  // one made for the first time is new
  const list = { ...LISTS }
  const w = await session(ALONE, list)
  await make(w, list, SIX, 'New')
  assert.deepStrictEqual([await told(w, turnOn('none', 'New')), sentBy(w)], [{ ok: true }, IN_FORCE])
})

test('what Firefox reports before it has listed its containers counts for the press as well', LIMIT, async () => {
  for (const event of ['identityCreated', 'identityRemoved']) {
    const w = world(JSON.parse(JSON.stringify(ALONE)))
    /** @type {((list: any[]) => void)[]} */
    const waiting = []
    w.ctx.browser.contextualIdentities.query = () => new Promise(resolve => waiting.push(resolve))
    await w.advance(1100)
    report(w, event, 'New')
    // asked before the report, so it still has the one before
    for (const answer of waiting) answer([{ cookieStoreId: SIX, name: 'Old' }])
    await w.advance(50)
    w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'Old' }]
    assert.deepStrictEqual([await told(w, turnOn()), w.store.containers], [MADE, ALONE.containers], event)
  }
})

test('a container listed since the start only counts as new where nothing stands for its number', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    const list = { ...LISTS }
    const w = await session(store, list)
    // no event says so
    list[SIX] = 'Old'
    const fresh = word === 'none' && !store.kept
    assert.deepStrictEqual(await told(w, turnOn(wordOn(w))), fresh ? { ok: true } : MADE, what)
    assert.deepStrictEqual(sentBy(w)[0] === 'null', fresh, what)
  }
})

test('a container that was on an exit and is chosen for Force direct after a restart counts what it had before', LIMIT, async () => {
  for (const [had, word, on] of /** @type {[any, string, string][]} */ ([[ON_EXIT, ON_EXIT.host, 'exit'], [TOR, TOR.host, 'tor']])) {
    const list = listsOld()
    const w = await session({ ...HAD, containers: { [SIX]: had } }, list)
    await make(w, list)
    assert.equal(w.eval(`removedOn.get('${SIX}')`), on)
    assert.deepStrictEqual(await told(w, turnOn('closed', 'New')), MADE)
    const next = await restarted(w, 'New')
    assert.deepStrictEqual([await told(next, turnOn('closed', 'New')), sentBy(next), next.store.kept[SIX].was], [{ ok: true }, IN_FORCE, [word]])
    list[SIX] = 'New'
    report(next, 'identityRemoved', 'New')
    await next.advance(50)
    assert.deepStrictEqual(sentBy(next), STOPPED)
  }
})

test('pressing again for Force direct leaves it in force when the read after it fails, and a way off it is then in force at once', LIMIT, async () => {
  for (const direct of /** @type {const} */ (['only', 'yes'])) {
    const w = await session(onForced(direct), listsOld())
    at(w, 'written', () => {
      w.failReads = 99
    })
    assert.deepStrictEqual([await told(w, turnOn('direct')), sentBy(w)], [{ ok: true }, IN_FORCE])
    w.failReads = 0
    await w.advance(60_000)
    assert.deepStrictEqual([sentBy(w), w.store.kept[SIX].direct], [IN_FORCE, direct])
    // the record of a choice alone goes with it
    assert.deepStrictEqual([await told(w, { cmd: 'unassign', cookieStoreId: SIX, gone: false, name: 'Old', host: 'direct' }), fares(w), SIX in w.store.kept], [{ ok: true }, 'direct', direct === 'yes'])
  }
})

test('a container put on Force direct is still on it once damaged assignments are saved, and off it once they are reset', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    for (const cmd of ['saveAssignments', 'resetAssignments']) {
      const w = await session(store, listsOld())
      await told(w, turnOn(word))
      await damage(w)
      assert.deepStrictEqual(sentBy(w), IN_FORCE, what)
      assert.deepStrictEqual(await told(w, { cmd }), { ok: true }, what)
      await w.advance(50)
      const saved = cmd === 'saveAssignments'
      assert.deepStrictEqual([sentBy(w)[0], ...await laterStarts(w, 'Old')], saved ? ['null', ...STAYS] : ['direct', 'direct', 'direct', 'direct'], `${what} ${cmd}`)
    }
  }
})

test('Firefox is asked again for its containers where the read that follows its answer fails', LIMIT, async () => {
  const { w, ff } = await listless({ containers: { [SIX]: FORCED }, kept: { [SIX]: chose() } }, 'refuses')
  ff.list = { [SIX]: 'Old' }
  w.failReads = 1
  await w.advance(3000)
  assert.deepStrictEqual([w.failReads, sentBy(w)], [0, STOPPED])
  w.fire('alarm', { name: 'tick' })
  await w.advance(50)
  assert.deepStrictEqual(sentBy(w), IN_FORCE)
})

test('no name is kept in storage by a press for Force direct, and none of a deleted container in memory', LIMIT, async () => {
  const list = { ...LISTS, [SIX]: 'Zq hunter2' }
  const w = await session({ containers: {} }, list)
  await told(w, turnOn('none', 'Zq hunter2'))
  assert.deepStrictEqual(sentBy(w), IN_FORCE)
  assert.doesNotMatch(JSON.stringify(w.store), /Zq|hunter2/i)
  await drop(w, list, SIX, 'Zq hunter2')
  assert.doesNotMatch(w.eval('JSON.stringify([...seenAs])') + JSON.stringify(w.store), /Zq/)
})

test('through any order of presses, reports, faults, reloads and starts, Force direct is in force only for the container it was last pressed for', { timeout: 120_000 }, async () => {
  let inForce = 0
  let seen = 0
  /** @type {Record<string, number>} */
  const said = {}
  for (let seed = 1; seed <= 80; seed++) {
    let x = seed * 2654435761 >>> 0
    const next = (/** @type {number} */ n) => {
      x = Math.imul(x ^ x >>> 15, 2246822519) + 0x9e3779b9 >>> 0
      return (x >>> 8) % n
    }
    const NAMES = ['Work', 'Bank']
    const list = { ...LISTS, [SIX]: 'Work' }
    let w = await session({ ...HAD, containers: seed % 3 ? { [OTHER]: ON_EXIT } : HAD.containers }, list)
    // whose press still counts, by all Bulkhead was told
    /** @type {string | undefined} */
    let owner
    /** @type {string[]} */
    const done = []
    /** @param {string} step */
    const holdsUp = (step) => {
      done.push(step)
      seen++
      const at = `seed ${seed}: ${done.join(', ')}`
      const [routed, last, passed] = sentBy(w)
      if (routed !== 'null' && last !== 'null') {
        assert.ok(!passed || routed !== 'nowhere', at)
        return
      }
      inForce++
      assert.deepStrictEqual([owner !== undefined, owner], [true, list[SIX]], at)
    }
    const start = async (/** @type {boolean} */ byFirefox) => {
      w = await session(w.store, list, byFirefox)
      if (list[SIX] !== undefined && list[SIX] !== owner) owner = undefined
      holdsUp(byFirefox ? 'Firefox starts' : 'Bulkhead starts')
    }
    const event = () => {
      const what = next(4)
      const name = NAMES[next(2)]
      const here = list[SIX]
      if (here === undefined || what === 0) {
        list[SIX] = name
        report(w, 'identityCreated', name)
        owner = undefined
      } else if (what === 1) {
        delete list[SIX]
        report(w, 'identityRemoved', here)
        owner = undefined
      } else {
        list[SIX] = name
        report(w, 'identityUpdated', name)
        if (name !== here) owner = undefined
      }
      return `${what} ${name}`
    }
    for (let i = 0; i < 18; i++) {
      const here = list[SIX]
      if (i === 8) await start(false)
      if (i === 16) await start(true)
      switch (next(11)) {
        case 0: case 1: case 2: case 3: {
          if (here === undefined) break
          const words = [wordOn(w), 'none', 'closed', 'direct']
          const word = words[next(3) ? 0 : next(4)]
          // half of them meet a fault or a report on their way
          const how = next(6)
          let meanwhile = ''
          let changed = false
          const { local } = w.ctx.browser.storage
          const { set } = local
          if (how === 0) inWrite(w, next(2) === 1, () => {
            const was = list[SIX]
            meanwhile = event()
            changed = meanwhile[0] < '2' || list[SIX] !== was
          })
          if (how === 1) at(w, 'written', () => {
            w.failReads = 1 + next(3)
          })
          const mend = how === 2 ? failWrites(w, 1) : () => {}
          const before = owner
          const out = await told(w, turnOn(word, next(8) ? here : NAMES[next(2)])).catch(() => ({ ok: false, code: 'threw' }))
          said[out.ok ? 'ok' : out.code] = (said[out.ok ? 'ok' : out.code] || 0) + 1
          // one that met no write does not wait for a later one
          if (how < 2) local.set = set
          assert.ok(!(out.ok && changed), `seed ${seed}: taken over ${meanwhile}`)
          if (out.ok) owner = here
          else assert.equal(owner, changed ? undefined : before)
          holdsUp(`pressed for ${here} ${word} ${how} ${meanwhile} ${out.ok || out.code}`)
          await w.advance(6000)
          mend()
          holdsUp('later')
          break
        }
        case 4: {
          if (here === undefined) break
          const out = await told(w, { ...TO_EXIT, name: here, host: next(2) ? 'tor:tor' : TO_EXIT.host }).catch(() => ({ ok: false }))
          if (out.ok) owner = undefined
          holdsUp(`an exit for ${here}`)
          break
        }
        case 5: {
          if (here === undefined) break
          const out = await told(w, { ...takeOffNew, name: here }).catch(() => ({ ok: false }))
          if (out.ok) owner = undefined
          holdsUp(`no exit for ${here}`)
          break
        }
        case 6: case 7:
          holdsUp(event())
          await w.advance(50)
          holdsUp('later')
          break
        case 8:
          // with Bulkhead off
          if (next(3)) list[SIX] = NAMES[next(2)]
          else delete list[SIX]
          await start(next(2) === 1)
          break
        case 9:
          w.failReads = 1 + next(4)
          if (next(2)) await w.advance(60_000)
          holdsUp('reads fail')
          break
        default:
          await start(next(2) === 1)
      }
    }
  }
  assert.ok(inForce > seen / 10, `${inForce} of ${seen}`)
  for (const code of ['ok', 'exit', 'changed', 'gone', 'made', 'threw']) assert.ok(said[code] > 0, `${code} ${JSON.stringify(said)}`)
})

// what a page may find in a snapshot, and nothing else
const SNAPSHOT_KEYS = ['allowLocal', 'blockLog', 'circuits', 'closed', 'containers', 'cookieNoteOff', 'customExits', 'damaged', 'damagedSince', 'dohActive', 'favorites', 'heldDirect', 'hydrateError', 'locks', 'made', 'names', 'prefsAck', 'prefsAckOld', 'privateAllowed', 'ready', 'recents', 'recheckAll', 'relays', 'removed', 'renamed', 'rerouted', 'reroutedTabs', 'strict', 'tab', 'torAboutFolded', 'torEnabled', 'torNoticeDone', 'torPerSite', 'torPorts', 'unlisted', 'unsaved', 'updateWaiting', 'version', 'was', 'wasReset', 'webrtcUnmet']
const PAGE_KEYS = ['containers', 'damaged', 'damagedSince', 'hydrateError', 'locks', 'ready', 'relays', 'removed', 'reroutedTabs', 'torPerSite', 'torPorts', 'tunnelSuspect', 'wasReset']
const ON_DIRECT = { ...FORCED_CONFIG, host: 'direct', gate: { open: true, reason: 'forced-direct' } }
/** @param {string} id @param {number} [tabId] */
const blockedIn = (id, tabId = 4) => ({ id: 'bulkhead@test', url: `${BASE}blocked/blocked.html?container=${id}`, tab: { id: tabId, cookieStoreId: id } })
/** @param {any} w @param {string} id @param {number} [tabId] */
const snapshots = async (w, id, tabId = 4) => {
  const all = [await w.message({ cmd: 'getState' }, SETTINGS), await w.message({ cmd: 'getState', tabId }, POPUP), await w.message({ cmd: 'getState', tabId }, blockedIn(id, tabId))]
  return JSON.parse(JSON.stringify(all))
}
/** @param {any} w @param {string} id */
const tabIn = (w, id) => {
  w.tabs = [{ id: 4, cookieStoreId: id, url: 'https://example.com/' }]
}
const failedFor = {
  'closed': async (/** @type {any} */ w) => {
    await w.message(firstExit())
    await w.advance(10)
    w.helpers[0].gone = true
    await w.advance(SETTLES)
  },
  'isolation': async (/** @type {any} */ w) => {
    w.isolation = async () => ({ value: true })
    await w.message(firstExit())
    await w.advance(1)
  },
  'tabs-off': async (/** @type {any} */ w) => {
    w.refuses = 'Contextual identities are currently disabled'
    w.identities = null
    await w.message(firstExit())
    await w.advance(10)
  },
  'failed': async (/** @type {any} */ w) => {
    w.mute = true
    await w.message(firstExit())
    await w.advance(SETTLES + TRIES + 10)
  }
}

test('the pages are told how a row stands in every state it can be in, by the keys agreed on and no other', LIMIT, async () => {
  /** @type {[string, string, () => Promise<any>, { entry?: any[], direct?: boolean, taken?: boolean, closed?: boolean, held?: boolean, made?: boolean, unready?: boolean }][]} */
  const STATES = [
    ['no exit', SIX, () => session(ALONE, listsOld()), {}],
    ['allowed without an exit', SIX, () => session({ ...HAD, containers: { [SIX]: MARK }, kept: { [SIX]: by({ ask: [], now: 'Old', bare: 'yes', was: [EXIT.host] }) } }, listsOld()), {}],
    ['an exit', SIX, () => session(HAD, listsOld()), { entry: ['custom', ON_EXIT.host, true, 'unchecked'] }],
    ['Force direct', SIX, () => session(onForced(), listsOld()), { direct: true }],
    ['Force direct, taken', SIX, async () => {
      const w = await session(onForced(), listsOld())
      tabIn(w, SIX)
      w.eval(`noteReroute({ tabId: 4, type: 'main_frame', cookieStoreId: '${SIX}', proxyInfo: { type: 'socks', host: '192.0.2.1', port: 1080 } })`)
      return w
    }, { direct: true, taken: true }],
    ['switching', ID, async () => {
      const w = await onClock()
      await w.message(firstExit())
      await w.advance(1000)
      return w
    }, { entry: ['custom', ON_EXIT.host, false, 'closing'] }],
    ['switching from Force direct', ID, async () => {
      const w = await onClock({ containers: { [ID]: FORCED }, nameSalt: SALT, kept: { [ID]: chose('only', ID) } })
      await w.message(firstExit())
      return w
    }, { entry: ['custom', ON_EXIT.host, false, 'closing'] }],
    ['waiting for a window', ID, async () => {
      const w = await onClock({}, { windows: [] })
      await w.message(firstExit())
      await w.advance(10)
      return w
    }, { entry: ['custom', ON_EXIT.host, false, 'closing', 'window'] }],
    ...Object.entries(failedFor).map(([why, fail]) => /** @type {[string, string, () => Promise<any>, any]} */ ([`switching failed, ${why}`, ID, async () => {
      const w = await onClock()
      await fail(w)
      return w
    }, { entry: ['custom', ON_EXIT.host, false, 'close-failed', why] }])),
    ['was on Force direct, renamed', SIX, async () => {
      const list = listsOld()
      const w = await session(onForced(), list)
      await rename(w, list, 'New')
      return w
    }, { closed: true, held: true }],
    ['was on Force direct, a new one on the number', SIX, async () => {
      const list = listsOld()
      const w = await session(onForced(), list)
      await make(w, list)
      return w
    }, { closed: true, held: true, made: true }],
    ['was on Force direct, deleted and a new one on the number', SIX, async () => {
      const list = listsOld()
      const w = await session(onForced(), list)
      await drop(w, list, SIX, 'Old')
      await make(w, list)
      return w
    }, { closed: true, held: true, made: true }],
    ['was on Force direct, another name at a start', SIX, () => session(onForced(), { ...LISTS, [SIX]: 'New' }), { closed: true, held: true }],
    ['was on Force direct, not listed at a start', SIX, () => session(onForced(), { ...LISTS }), { closed: true, held: true }],
    ['was on an exit, a new one on the number', SIX, async () => (await reusedIn()).w, { closed: true, made: true }],
    ['was on an exit after Force direct', SIX, async () => {
      const list = listsOld()
      const w = await session(onForced(), list)
      await told(w, TO_EXIT)
      await make(w, list)
      return w
    }, { closed: true, made: true }],
    ['a mark alone', SIX, () => session({ ...HAD, containers: { [SIX]: MARK } }, listsOld()), { closed: true }],
    ['an entry that cannot be read', SIX, () => session({ ...HAD, containers: { [SIX]: 'direct' } }, listsOld()), { entry: ['', '', false, 'no-proxy'] }],
    ['Force direct with no record', SIX, () => session({ ...HAD, containers: { [SIX]: FORCED } }, listsOld()), { entry: ['', '', false, 'no-proxy'] }],
    ['damaged at a start', SIX, () => session({ containers: 'x' }, listsOld()), { unready: true }]
  ]
  for (const [what, id, make, is] of STATES) {
    const w = await make()
    tabIn(w, id)
    const [settings, popup, page] = await snapshots(w, id)
    assert.deepStrictEqual(Object.keys(settings).sort(), SNAPSHOT_KEYS.filter(k => k !== 'tab'), what)
    assert.deepStrictEqual(Object.keys(popup).sort(), SNAPSHOT_KEYS.filter(k => k !== 'tab' || 'tab' in popup), what)
    assert.deepStrictEqual(Object.keys(page).sort(), is.held ? [...PAGE_KEYS, 'heldDirect'].sort() : PAGE_KEYS, what)
    assert.deepStrictEqual([settings.closed.includes(id), popup.closed, page.removed, popup.removed], [is.closed === true, [], is.closed === true, is.closed === true], what)
    assert.deepStrictEqual([settings.heldDirect, popup.heldDirect, page.heldDirect], is.held ? [[id], [id], [id]] : [[], [], undefined], what)
    assert.deepStrictEqual([settings.made, popup.made], is.made ? [[id], [id]] : [[], []], what)
    assert.equal(settings.ready, is.unready !== true, what)
    for (const st of [settings, popup, page]) {
      const c = st.containers[id]
      if (is.direct) assert.deepStrictEqual(c, ON_DIRECT, what)
      else if (is.entry) {
        const [provider, host, open, reason, why] = is.entry
        assert.deepStrictEqual([c.provider, c.host, c.gate, c.closeWhy, 'closeWhy' in c], [provider, host, { open, reason }, why, why !== undefined], what)
      } else assert.equal(c, undefined, what)
      assert.deepStrictEqual(Object.keys(st.reroutedTabs), is.taken ? ['4'] : [], what)
    }
    assert.deepStrictEqual([settings.rerouted, popup.rerouted].map(r => Object.keys(r)), is.taken ? [[id], [id]] : [[], []], what)
  }
})

test('no other row says that it was on Force direct, and the popup and the blocked page hear of their own tab\'s alone', LIMIT, async () => {
  const list = listsOld()
  const w = await session({ ...onForced(), containers: { [SIX]: FORCED, [OTHER]: FORCED }, kept: { [SIX]: chose(), [OTHER]: chose('only', 'Bank') } }, list)
  w.tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }, { id: 5, cookieStoreId: OTHER, url: 'https://example.org/' }, { id: 6, cookieStoreId: ID, url: 'https://example.net/' }]
  assert.deepEqual((await w.message({ cmd: 'getState' }, SETTINGS)).heldDirect, [OTHER])
  await rename(w, list, 'New')
  assert.deepEqual([...(await w.message({ cmd: 'getState' }, SETTINGS)).heldDirect].sort(), [OTHER, SIX])
  for (const [tabId, id, held] of /** @type {[number, string, string[]][]} */ ([[4, SIX, [SIX]], [5, OTHER, [OTHER]], [6, ID, []]])) {
    const [, popup, page] = await snapshots(w, id, tabId)
    assert.deepEqual([popup.heldDirect, page.heldDirect || []], [held, held], id)
    const said = JSON.stringify(page)
    for (const other of [SIX, OTHER, ID]) if (other !== id) assert.ok(!said.includes(other), `${id} hears of ${other}`)
    for (const secret of ['Old', 'New', 'Bank', 'Work', SALT, w.store.kept[SIX].now, w.store.kept[OTHER].now, EXIT.host]) assert.ok(!said.includes(secret), `${id} hears ${secret}`)
  }
  // chosen again, and the word is gone with the block
  assert.deepStrictEqual(await told(w, turnOn('closed', 'New')), { ok: true })
  assert.deepEqual((await w.message({ cmd: 'getState' }, SETTINGS)).heldDirect, [OTHER])
})

test('a page is told nothing of the step but its word and its cause', LIMIT, async () => {
  for (const fail of [async (/** @type {any} */ w) => {
    await w.message(firstExit())
    await w.advance(100)
  }, ...Object.values(failedFor)]) {
    const w = await onClock({ customExits: [{ ...EXIT, username: 'exit-user', password: 'exit-pass' }, SPARE] })
    tabIn(w, ID)
    await fail(w)
    const all = await snapshots(w, ID)
    for (const st of all) {
      const said = JSON.stringify(st)
      assert.ok(!said.includes('bulkhead.invalid') && !said.includes('exit-pass') && !/toClose|helpers|settled/.test(said), said.slice(0, 200))
      assert.equal(st.containers[ID].username, st === all[2] ? undefined : 'exit-user')
    }
    assert.ok(!JSON.stringify(all[2]).includes('exit-user'))
  }
})

const GREY = '#5b6674'
const RED = '#c50042'
const YELLOW = '#8f6400'
const DIRECT_TITLE = 'Not protected: direct, no proxy is used here'
const BARE_TITLE = 'Not protected: no exit set here'
/** @param {any} w @param {number} [tab] */
const badgeOf = (w, tab = 4) => {
  const { text, color, title } = w.badges[tab] || {}
  return [text, text ? color : '', title]
}

test('the badge of a tab on Force direct is a grey arrow, also when nothing has an exit, and red only while another row is blocked', LIMIT, async () => {
  const alone = { containers: { [SIX]: FORCED }, customExits: [EXIT, SPARE], nameSalt: SALT, kept: { [SIX]: chose() } }
  const tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }, { id: 5, cookieStoreId: ID, url: 'https://example.org/' }]
  const w = await session(alone, listsOld())
  w.tabs = tabs
  await w.eval('updateAllBadges()')
  await w.advance(1)
  // the tab with no exit says nothing while no row has one
  assert.deepEqual([badgeOf(w), badgeOf(w, 5)], [['\u2192', GREY, DIRECT_TITLE], ['', '', 'Bulkhead']])
  w.badges = {}
  w.listeners.tabUpdated[0](4, {}, { ...tabs[0] })
  await w.advance(1)
  assert.deepEqual(badgeOf(w), ['\u2192', GREY, DIRECT_TITLE])

  const x = await session(onForced(), listsOld())
  x.tabs = tabs
  await x.eval('updateAllBadges()')
  await x.advance(1)
  assert.deepEqual([badgeOf(x), badgeOf(x, 5)], [['\u2192', GREY, DIRECT_TITLE], ['\u00b7', GREY, BARE_TITLE]])
  x.eval(`markHealth('${OTHER}', 'pagesfail', 'NS_ERROR_NET_RESET')`)
  await x.advance(1)
  assert.deepEqual([badgeOf(x), badgeOf(x, 5)], [['\u2192', RED, `${DIRECT_TITLE} \u00b7 blocked elsewhere: Work`], ['\u00b7', RED, `${BARE_TITLE} \u00b7 blocked elsewhere: Work`]].map(b => [b[0], b[1], b[2].replace('Work', x.eval(`names.get('${OTHER}')`))]))

  // taken by another proxy it is blocked, and the others say so
  const y = await session(alone, listsOld())
  y.tabs = tabs
  y.eval(`noteReroute({ tabId: 4, type: 'main_frame', cookieStoreId: '${SIX}', proxyInfo: { type: 'socks', host: '192.0.2.1', port: 1080 } })`)
  await y.advance(1)
  assert.deepEqual(badgeOf(y), ['!', RED, 'Blocked: another proxy (192.0.2.1:1080) tried to take this tab\'s traffic'])
  assert.match(badgeOf(y, 5)[2], /blocked elsewhere: /)

  // off again, and drawn at once
  const z = await session(alone, listsOld())
  z.tabs = tabs
  await z.eval('updateAllBadges()')
  await told(z, { cmd: 'unassign', cookieStoreId: SIX, name: 'Old', gone: false, host: 'direct' })
  await z.advance(1)
  assert.deepEqual(badgeOf(z), ['', '', 'Bulkhead'])
  assert.deepStrictEqual(await told(z, turnOn()), { ok: true })
  await z.advance(1)
  assert.deepEqual(badgeOf(z), ['\u2192', GREY, DIRECT_TITLE])
})

// as Firefox answers, which the fake browser does not
/** @param {any} w */
const byContainer = (w) => {
  w.ctx.browser.tabs.query = async (/** @type {{ cookieStoreId?: string }} */ { cookieStoreId }) => w.tabs.filter((/** @type {any} */ t) => !cookieStoreId || t.cookieStoreId === cookieStoreId)
}
const SWITCHING = 'Blocked: switching. Closing old connections. A tab opens and closes by itself.'
test('the badge of a row that is closing is a question mark that no other tab names, and one that could not be closed is named', LIMIT, async () => {
  const tabs = () => [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }, { id: 5, cookieStoreId: OTHER, url: 'https://example.org/' }]
  for (const exits of [[EXIT, SPARE], [{ ...EXIT, check: 'ipify' }, SPARE]]) {
    const w = await onClock({ containers: { [OTHER]: ON_SPARE }, customExits: exits })
    w.tabs = tabs()
    byContainer(w)
    // its exit is dead, and no badge says so while it is closing
    w.answer = () => ({ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' })
    await w.message(firstExit())
    await w.advance(1000)
    assert.deepEqual(badgeOf(w), ['?', YELLOW, SWITCHING])
    assert.doesNotMatch(badgeOf(w, 5)[2], /elsewhere/)
    w.helpers[0].gone = true
    await w.advance(SETTLES)
    assert.equal(stepOf(w), 'close-failed closed')
    assert.deepEqual(badgeOf(w), ['!', RED, 'Blocked: switching failed. The tab was closed too early, by you or another extension. Press Try again, or restart Firefox.'])
    assert.match(badgeOf(w, 5)[2], new RegExp(` \u00b7 blocked elsewhere: ${ID}$`))
    // the way out through no exit clears the other tab as well
    await w.message({ cmd: 'unassign', cookieStoreId: ID, host: ON_EXIT.host })
    await w.advance(5)
    assert.deepEqual([badgeOf(w), /elsewhere/.test(badgeOf(w, 5)[2])], [['\u00b7', GREY, BARE_TITLE], false])
  }
  // another try takes the name off the other tabs in the same moment
  const x = await onClock({ containers: { [OTHER]: ON_SPARE } })
  x.tabs = tabs()
  byContainer(x)
  await failedFor.closed(x)
  assert.match(badgeOf(x, 5)[2], /elsewhere/)
  x.loadTakes = 50
  await x.message({ cmd: 'probe', cookieStoreId: ID })
  await x.advance(5)
  assert.deepEqual([badgeOf(x), /elsewhere/.test(badgeOf(x, 5)[2])], [['?', YELLOW, SWITCHING], false])

  // an exit that was found dead meanwhile is named once the row is on it
  const z = await onClock({ containers: { [OTHER]: ON_SPARE }, customExits: [{ ...EXIT, check: 'ipify' }, SPARE] })
  z.tabs = tabs()
  byContainer(z)
  z.answer = () => ({ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' })
  await z.message(firstExit())
  await z.advance(SETTLES - 100)
  assert.deepEqual([stepOf(z), /elsewhere/.test(badgeOf(z, 5)[2])], ['closing', false])
  await z.advance(200)
  assert.deepEqual([stepOf(z), badgeOf(z).slice(0, 2), /elsewhere/.test(badgeOf(z, 5)[2])], ['none', ['!', RED], true])

  // a Firefox start reported late clears one that could not be closed
  const y = await onClock({ containers: { [ID]: ON_EXIT, [OTHER]: ON_SPARE }, toClose: [ID] })
  y.tabs = tabs()
  byContainer(y)
  await y.advance(10)
  y.helpers[0].gone = true
  await y.advance(SETTLES)
  assert.deepEqual([stepOf(y), /elsewhere/.test(badgeOf(y, 5)[2])], ['close-failed closed', true])
  y.fire('startup')
  await y.advance(5)
  assert.deepEqual([stepOf(y), badgeOf(y)[0], /elsewhere/.test(badgeOf(y, 5)[2])], ['none', '', false])
})

test('the badge says which window a row waits for, and that a row is closing before its exit is read', LIMIT, async () => {
  for (const [id, kind] of [[ID, 'normal'], [NO_BOX, 'normal'], [PRIVATE, 'private']]) {
    const w = await onClock({}, { windows: [] })
    w.tabs = [{ id: 4, cookieStoreId: id, url: 'https://example.com/' }]
    await w.message(firstExit({ cookieStoreId: id }))
    await w.advance(10)
    const waiting = ['?', YELLOW, `Blocked: switching. Waiting for a ${kind} window. Open one and the rest happens by itself.`]
    assert.deepEqual(badgeOf(w), waiting, id)
    // drawn once it is known, and not only with the read of the press
    await w.message({ cmd: 'unassign', cookieStoreId: id, host: ON_EXIT.host })
    w.ctx.browser.windows.getAll = () => new Promise(resolve => w.ctx.setTimeout(() => resolve([]), 100))
    await w.message(firstExit({ cookieStoreId: id }))
    await w.advance(50)
    assert.deepEqual(badgeOf(w), ['?', YELLOW, SWITCHING], id)
    await w.advance(60)
    assert.deepEqual(badgeOf(w), waiting, id)
  }
  let hangs = false
  const w = await onClock({}, { rig: (b) => {
    const { get } = b.storage.local
    b.storage.local.get = async (/** @type {any} */ k) => {
      if (hangs && Array.isArray(k) && k.includes('hardening')) return new Promise(() => {})
      return get(k)
    }
  } })
  hangs = true
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
  w.message(firstExit())
  await w.advance(20)
  assert.deepEqual([stepOf(w), w.eval('Object.keys(state.containers).length')], ['closing', 0])
  w.badges = {}
  w.listeners.tabUpdated[0](4, {}, { ...w.tabs[0] })
  await w.advance(1)
  assert.deepEqual(badgeOf(w), ['?', YELLOW, SWITCHING])
})

test('for two days nothing is asked, fetched or announced for a container on Force direct, whatever its pages run into', LIMIT, async () => {
  const w = await session({ containers: { [SIX]: FORCED }, nameSalt: SALT, kept: { [SIX]: chose() }, relayCache: listAged(72) }, listsOld())
  /** @type {string[]} */
  const notified = []
  w.ctx.browser.notifications.create = (/** @type {string} */ id) => notified.push(id)
  await w.message({ cmd: 'settingsOpened' }, SETTINGS)
  const before = JSON.stringify(w.store)
  for (let t = 0; t < 49 * HOUR; t += SLOW) {
    for (const error of ['NS_ERROR_PROXY_CONNECTION_REFUSED', 'NS_ERROR_NET_RESET', 'NS_ERROR_CONNECTION_REFUSED']) {
      w.fire('error', { ...w.request({ cookieStoreId: SIX }), proxyInfo: null, error })
    }
    w.fire('alarm', { name: 'slow' })
    w.fire('alarm', { name: 'tick' })
    await w.advance(SLOW)
  }
  await w.message({ cmd: 'probe', cookieStoreId: SIX }, SETTINGS)
  await w.message({ cmd: 'probeAll' }, SETTINGS)
  await w.advance(60_000)
  assert.deepEqual([w.fetches, notified], [[], []])
  assert.deepEqual([w.eval('nextProbeAt.size'), w.eval('lastErrorProbe.size'), w.eval('lastAsked.size'), w.eval('pageFails.size')], [0, 0, 0, 0])
  assert.deepEqual([fares(w), JSON.stringify(w.store)], ['forced', before])
  assert.deepStrictEqual((await snapshots(w, SIX))[0].containers, { [SIX]: ON_DIRECT })
})

test('"Re-check all" counts no container on Force direct, and leaves a row that is closing or could not be closed as it is', LIMIT, async () => {
  const list = listsOld()
  const w = await session({ ...onForced(), containers: { [SIX]: FORCED, [OTHER]: { ...ON_EXIT, check: 'ipify' } }, customExits: [{ ...EXIT, check: 'ipify' }, SPARE] }, list)
  await w.advance(1000)
  const asked = w.fetches.length
  const all = w.message({ cmd: 'probeAll' }, SETTINGS)
  assert.deepEqual({ ...(await w.message({ cmd: 'getState' }, SETTINGS)).recheckAll }, { i: 1, n: 1, id: OTHER })
  await w.advance(1000)
  await all
  assert.equal(w.fetches.length, asked + 1)
  const alone = await session({ containers: { [SIX]: FORCED }, nameSalt: SALT, kept: { [SIX]: chose() } }, listsOld())
  alone.message({ cmd: 'probeAll' }, SETTINGS)
  assert.equal(alone.eval('recheckJob.n'), 0)

  for (const [fail, check] of [undefined, ...Object.values(failedFor)].flatMap(f => /** @type {const} */ ([[f, 'off'], [f, 'ipify']]))) {
    const x = await onClock({ customExits: [{ ...EXIT, check }, SPARE] })
    if (fail) await fail(x)
    else await x.message(firstExit())
    const was = [stepOf(x), x.calls.length]
    await x.message({ cmd: 'probeAll' }, SETTINGS)
    x.fire('alarm', { name: 'tick' })
    x.fire('alarm', { name: 'slow' })
    await x.advance(1)
    assert.equal(stepOf(x), was[0])
    if (fail) {
      await x.advance(60_000)
      assert.deepEqual([stepOf(x), x.calls.length], was)
    }
  }
})

test('a blocked number whose exit is still in memory reads as blocked, for the gate, the pages and the badge', LIMIT, async () => {
  const { gateOf } = require('../../src/decide.js')
  for (const entry of [ON_EXIT, { ...RELAYED, check: 'mullvad', health: 'up' }, { ...TOR, health: 'unchecked' }, FORCED_CONFIG]) {
    for (const waits of [false, true]) {
      const state = { ready: true, strict: true, self: '', issued: new Map(), locks: { webrtc: true, prefetch: true }, containers: { [SIX]: { health: 'unchecked', ...entry } }, removed: new Set(), toClose: new Map(waits ? [[SIX, { word: 'closing' }]] : []) }
      const before = gateOf(/** @type {any} */ (state), SIX)
      state.removed.add(SIX)
      assert.deepEqual([before.open, gateOf(/** @type {any} */ (state), SIX)], [!waits || entry === FORCED_CONFIG, { open: false, reason: 'no-proxy' }], entry.provider)
    }
  }
  for (const store of [HAD, onForced()]) {
    const w = await session(store, listsOld())
    w.tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }]
    // between a report and the turn that takes its entry out
    w.eval(`removed.add('${SIX}')`)
    const [settings, popup, page] = await snapshots(w, SIX)
    for (const st of [settings, popup, page]) assert.deepEqual(st.containers[SIX].gate, { open: false, reason: 'no-proxy' })
    await w.eval('updateAllBadges()')
    await w.advance(1)
    assert.deepEqual(badgeOf(w).slice(0, 2), ['!', RED])
    assert.equal(meets(w, SIX), 'nowhere')
  }
})

test('a closing that failed can be tried again whatever the check of its exit is, and says so to every page', LIMIT, async () => {
  for (const check of ['off', 'ipify', 'reach']) {
    for (const [why, fail] of Object.entries(failedFor)) {
      const w = await onClock({ customExits: [{ ...EXIT, check }, SPARE] })
      tabIn(w, ID)
      w.answer = () => ({ status: 200, body: '203.0.113.5' })
      await fail(w)
      const all = await snapshots(w, ID)
      for (const st of all) {
        const said = fmt.status(st.containers[ID], { now: w.now })
        assert.deepEqual([said.pill, said.reason, said.retry], ['Blocked: switching failed', 'close-failed', why === 'isolation' ? '' : 'Try again'], `${check} ${why}`)
      }
      assert.deepEqual(fmt.blockedNext('close-failed', all[2], ID, true, 4, 'close-failed', false), { next: 'wait', show: 'close-failed' })
      Object.assign(w, { mute: false, refuses: '', identities: [ID] })
      const sender = check === 'off' ? SETTINGS : check === 'ipify' ? POPUP : blockedIn(ID)
      w.message({ cmd: 'probe', cookieStoreId: ID }, sender)
      await w.advance(SETTLES + 200)
      if (why === 'isolation') shutFor(w, 'close-failed isolation')
      else assert.deepEqual([stepOf(w), helpersLeft(w), waitsLeft(w), (await asPage(w) || [])[1] === 'close-failed'], ['none', 0, 0, false], `${check} ${why}`)
    }
  }
})

test('the line under the WebRTC switch does not count Force direct as an exit', LIMIT, async () => {
  const assigned = async (/** @type {any} */ store) => (await (await session(store, listsOld())).message({ cmd: 'getHardening' }, SETTINGS)).webRTC.assigned
  assert.deepEqual([
    await assigned({ containers: { [SIX]: FORCED }, nameSalt: SALT, kept: { [SIX]: chose() } }),
    await assigned(onForced()),
    await assigned(HAD),
    await assigned({ ...HAD, containers: { [SIX]: {} } }),
    await assigned({ containers: {} })
  ], [false, true, true, true, false])
})

const OFF = async () => ({ value: false })
const TURNED_ON = async () => ({ value: true })

test('first-party isolation that goes on before the last reload is at the gate ends the try, and only what is asked after that load opens the row', LIMIT, async () => {
  const unreadable = async () => {
    throw new Error('no')
  }
  for (const [name, at, answers, why] of /** @type {[string, number, () => Promise<any>, string][]} */ ([
    ['on', 20, TURNED_ON, 'isolation'],
    ['on just before the gate', 149, TURNED_ON, 'isolation'],
    ['unreadable', 20, unreadable, 'unread'],
    ['no answer', 20, () => new Promise(() => {}), 'failed']
  ])) {
    const w = await onClock()
    await w.message(firstExit())
    await w.advance(100)
    w.loadTakes = 150
    await w.advance(SETTLES - 100 + at)
    w.isolation = answers
    await w.advance(200 - at)
    assert.equal(w.loads.at(-1), `forced ${SETTLES + 150}`, name)
    shutFor(w, name === 'no answer' ? 'closing' : `close-failed ${why}`)
    await w.advance(TRIES)
    shutFor(w, `close-failed ${why}`)
    assert.deepEqual([helpersLeft(w), waitsLeft(w)], [0, 0], name)
  }

  // asked once before that load and once after it, answered in either order
  for (const [before, after, second, says] of /** @type {[number, number, boolean, [number, string][]][]} */ ([
    [300, 300, true, [[310, 'closing'], [460, 'close-failed isolation']]],
    [300, 300, false, [[310, 'closing'], [460, 'none']]],
    [600, 100, false, [[260, 'closing'], [610, 'none']]],
    [600, 100, true, [[260, 'close-failed isolation'], [610, 'close-failed isolation']]]
  ])) {
    const w = await onClock()
    await w.message(firstExit())
    await w.advance(100)
    w.loadTakes = 150
    let asked = 0
    w.isolation = () => {
      const late = asked++ > 0
      return new Promise(resolve => w.ctx.setTimeout(() => resolve({ value: late && second }), late ? after : before))
    }
    await w.advance(SETTLES - 100)
    let past = 0
    for (const [ms, step] of says) {
      await w.advance(ms - past)
      past = ms
      if (step === 'none') await opened(w)
      else shutFor(w, step)
    }
    assert.equal(asked, 2)
  }
})

test('first-party isolation that is on when the last reload is called ends the try, also where it is off again at the gate', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(SETTLES - 100)
  w.loadTakes = 150
  const { reload } = w.ctx.browser.tabs
  w.ctx.browser.tabs.reload = (/** @type {number} */ id, /** @type {any} */ how) => {
    w.isolation = TURNED_ON
    w.ctx.setTimeout(() => {
      w.isolation = OFF
    }, 20)
    return reload(id, how)
  }
  await w.advance(300)
  shutFor(w, 'close-failed isolation')
})

test('first-party isolation seen by the step of another row holds a row whose own look found it off', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(SETTLES - 100)
  w.loadTakes = 150
  await w.advance(110)
  w.isolation = TURNED_ON
  await w.message(firstExit({ cookieStoreId: OTHER }))
  await w.advance(10)
  shutFor(w, 'close-failed isolation', OTHER)
  shutFor(w, 'closing')
  w.isolation = OFF
  await w.advance(200)
  shutFor(w, 'close-failed isolation')
})

test('first-party isolation seen by a try that was replaced meanwhile counts for the next one', LIMIT, async () => {
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(SETTLES - 100)
  w.isolation = () => new Promise(resolve => w.ctx.setTimeout(() => resolve({ value: true }), 100))
  await w.advance(110)
  await w.message({ cmd: 'unassign', cookieStoreId: ID, host: ON_EXIT.host })
  w.isolation = OFF
  await w.message(firstExit())
  await w.advance(20)
  shutFor(w, 'closing')
  await w.advance(SETTLES + 100)
  shutFor(w, 'close-failed isolation')
})

test('a load that the router has no note of in that tab is no proof and ends the try', LIMIT, async () => {
  const NOWHERE = [{ type: 'socks', host: 'bulkhead.invalid', port: 1, proxyDNS: true }, null]
  // late: the tab comes when the wait is over, so its first load can pass for the reload's
  for (const late of [false, true]) {
    for (const noted of [false, true]) {
      const at = `${late ? 'the first load' : 'a later load'}, ${noted ? 'noted under no tab' : 'not noted'}`
      const w = await onClock({}, { create: late ? 4000 : 3 })
      await w.message(firstExit())
      await w.advance(100)
      w.mute = true
      if (late) Object.assign(w, { loadTakes: 60_000, routed: async () => undefined })
      await w.advance(late ? 4000 : SETTLES)
      const [tab] = w.helpers
      const d = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: ID })
      if (noted) w.route({ ...d, tabId: -1 })
      w.gate({ ...d, proxyInfo: w.via(NOWHERE) })
      await w.advance(1)
      assert.deepEqual([stepOf(w), goes(w), helpersLeft(w)], ['close-failed failed', HELD_SHUT, 0], at)
    }
  }
})

test('the first load of the tab ends nothing when it is at the gate after the last reload but was asked about before', LIMIT, async () => {
  const w = await onClock({}, { load: SETTLES + 20 })
  w.mute = true
  await w.message(firstExit())
  await w.advance(SETTLES + 50)
  assert.deepEqual(w.loads, [`first ${SETTLES + 23}`])
  shutFor(w, 'closing')
  const [tab] = w.helpers
  const d = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: ID })
  w.gate({ ...d, proxyInfo: w.via(w.route(d)) })
  await w.advance(1)
  await opened(w)
})

test('the pages are told that a row is closing from the write of its exit on, and its blocked page goes on waiting', LIMIT, async () => {
  for (const [id, windows] of /** @type {[string, any[]][]} */ ([[ID, [NORMAL]], [NO_BOX, [NORMAL]], [PRIVATE, [SECRET]], [ID, []]])) {
    const at = `${id}, ${windows.length}`
    let holds = false
    /** @type {() => void} */
    let release = () => {}
    const w = await onClock({ containers: { [OTHER]: ON_SPARE } }, { windows, rig: (b) => {
      const { get } = b.storage.local
      b.storage.local.get = async (/** @type {any} */ k) => {
        const out = await get(k)
        if (holds && Array.isArray(k) && k.includes('hardening')) {
          await new Promise((resolve) => {
            release = () => resolve(undefined)
          })
        }
        return out
      }
    } })
    tabIn(w, id)
    assert.ok((await snapshots(w, id)).every(st => !(id in st.containers)), at)
    holds = true
    const said = w.message(firstExit({ cookieStoreId: id }))
    await w.advance(20)
    assert.deepEqual([w.eval('Object.keys(state.containers)').join(), stepOf(w, id)], [OTHER, windows.length ? 'closing' : 'closing window'], at)
    const all = await snapshots(w, id)
    const why = windows.length ? undefined : 'window'
    for (const st of all) {
      const c = st.containers[id]
      assert.deepStrictEqual([c && c.gate, c && c.closeWhy], [{ open: false, reason: 'closing' }, why], at)
    }
    // shown, and still no exit to the other rows
    assert.equal(w.eval('Object.keys(state.containers)').join(), OTHER, at)
    const [, popup, page] = all
    assert.deepEqual([Object.keys(page.containers), Object.keys(popup.containers).sort()], [[id], [id, OTHER].sort()], at)
    for (const reason of ['closing', 'close-failed', 'not-ready', 'proxy-down']) {
      for (const managed of [false, true]) assert.deepEqual(fmt.blockedNext(reason, page, id, managed, 4, reason, false), { next: 'wait', show: 'closing' }, `${at} ${reason}`)
    }
    holds = false
    release()
    assert.deepEqual((await said).ok, true, at)
    for (const st of await snapshots(w, id)) assert.equal(st.containers[id].host, ON_EXIT.host, at)
    // off again in the same turn
    await w.message({ cmd: 'unassign', cookieStoreId: id, host: ON_EXIT.host })
    for (const st of await snapshots(w, id)) assert.equal(id in st.containers, false, at)
  }
  // a deleted one keeps its place among the rows to close, and has no entry
  const w = await onClock()
  await w.message(firstExit())
  await w.advance(100)
  report(w, 'identityRemoved', ID, ID)
  await w.advance(1)
  assert.deepEqual([w.eval('toClose.size'), w.eval(`removed.has('${ID}')`)], [1, true])
  for (const st of await snapshots(w, ID)) assert.equal(ID in st.containers, false)
})

test('a tab another proxy took is named nowhere while its row is closing, and no exit shows on the other tabs before one is read', LIMIT, async () => {
  const tabs = () => [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }, { id: 5, cookieStoreId: OTHER, url: 'https://example.org/' }]
  const w = await onClock({ containers: { [OTHER]: ON_SPARE } })
  w.tabs = tabs()
  byContainer(w)
  await w.message(firstExit())
  await w.advance(1000)
  w.eval(`noteReroute({ tabId: 4, type: 'main_frame', cookieStoreId: '${ID}', proxyInfo: { type: 'socks', host: '192.0.2.1', port: 1080 } })`)
  await w.eval('updateAllBadges()')
  await w.advance(1)
  assert.deepEqual([w.eval('rerouted.size'), badgeOf(w), /elsewhere/.test(badgeOf(w, 5)[2])], [1, ['?', YELLOW, SWITCHING], false])

  let hangs = false
  const x = await onClock({}, { rig: (b) => {
    const { get } = b.storage.local
    b.storage.local.get = async (/** @type {any} */ k) => hangs && Array.isArray(k) && k.includes('hardening') ? new Promise(() => {}) : get(k)
  } })
  x.tabs = tabs()
  hangs = true
  x.message(firstExit())
  await x.advance(20)
  x.eval('updateAllBadges()')
  await x.advance(1)
  assert.deepEqual([badgeOf(x), badgeOf(x, 5)], [['?', YELLOW, SWITCHING], ['', '', 'Bulkhead']])
})

test('an error clears what was noted of its request on Force direct too, and one on an entry nothing can use is looked into', LIMIT, async () => {
  const w = await session({ ...onForced(), containers: { [SIX]: FORCED, [OTHER]: {} } }, listsOld())
  const d = w.request({ cookieStoreId: SIX, type: 'image' })
  const via = w.via(w.route(d))
  const noted = () => w.eval(`[routedAt, bareAt, tabbed].filter(m => m.has('${d.requestId}')).length`)
  assert.ok(noted() > 0)
  w.fire('error', { ...d, proxyInfo: via, error: 'NS_ERROR_NET_RESET' })
  assert.equal(noted(), 0)
  assert.equal(w.eval('lastErrorProbe.size'), 0)
  w.fire('error', { ...w.request({ cookieStoreId: OTHER }), proxyInfo: null, error: 'NS_ERROR_PROXY_CONNECTION_REFUSED' })
  assert.deepEqual(w.eval('[...lastErrorProbe.keys()]').join(), OTHER)
})

test('"Re-check all" clears an exit with no check whose pages failed', LIMIT, async () => {
  const w = await session(HAD, listsOld())
  w.eval(`markHealth('${OTHER}', 'pagesfail', 'NS_ERROR_NET_RESET')`)
  const all = w.message({ cmd: 'probeAll' }, SETTINGS)
  assert.equal(w.eval('recheckJob.n'), 1)
  await all
  assert.equal(w.eval(`state.containers['${OTHER}'].health`), 'unchecked')
})

// then() runs while the nth look at Firefox's list is out, which has the list from before
/** @param {any} w @param {number} n @param {() => void} then */
const inLook = (w, n, then) => {
  const ids = w.ctx.browser.contextualIdentities
  const { query } = ids
  let asked = 0
  ids.query = async () => {
    const list = await query()
    if (++asked === n) {
      ids.query = query
      then()
    }
    return list
  }
}

test('what Firefox reports while a press for Force direct looks at its list again refuses the press, though that list is older', LIMIT, async () => {
  for (const [what, word, store] of STANDING) {
    for (const [event, happens, says] of MEANWHILE) {
      const label = `${what}, ${event}`
      const list = listsOld()
      const w = await session(store, list)
      inLook(w, 2, () => happens(w, list))
      assert.deepStrictEqual(await told(w, turnOn(word)), says, label)
      assert.notEqual(sentBy(w)[0], 'null', label)
      await w.advance(6000)
      assert.notEqual(sentBy(w)[0], 'null', label)
      for (const next of ['Old', 'New', undefined]) {
        for (const fared of await laterStarts(w, next)) assert.notEqual(fared, 'forced', `${label} ${next}`)
      }
    }
    // a new colour is no other name
    const w = await session(store, listsOld())
    inLook(w, 2, () => report(w, 'identityUpdated', 'Old'))
    const out = await told(w, turnOn(word))
    assert.deepStrictEqual([out, sentBy(w)], [{ ok: true }, IN_FORCE], what)
  }
})

test('a press whose second look finds another name ends Force direct, in storage too, with the old name on its page', LIMIT, async () => {
  for (const [what, msg] of PRESSES_ON) {
    for (const direct of /** @type {const} */ (['only', 'yes'])) {
      const label = `${what}, ${direct}`
      const list = listsOld()
      const w = await session(onForced(direct), list)
      inLook(w, 1, () => {
        list[SIX] = 'New'
      })
      assert.deepStrictEqual([await told(w, { ...msg, name: 'Old' }), sentBy(w)], [RENAMED, STOPPED], label)
      await w.advance(6000)
      assert.deepStrictEqual([sentBy(w), Boolean(w.store.kept[SIX].direct), w.store.containers[SIX]], [STOPPED, false, FORCED], label)
      for (const next of ['New', 'Old']) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${label} ${next}`)
    }
  }
})

test('"Allow without an exit" that finds another name ends a choice of Force direct kept for the number', LIMIT, async () => {
  for (const direct of /** @type {const} */ (['only', 'yes'])) {
    for (const pressed of [false, true]) {
      const list = { ...LISTS }
      const w = await session(onForced(direct), list)
      assert.deepStrictEqual([sentBy(w), w.store.kept[SIX].direct], [STOPPED, direct])
      Object.assign(list, { [SIX]: 'New' })
      if (pressed) assert.deepStrictEqual(await told(w, { ...ALLOWED, name: 'Old' }), RENAMED)
      await w.advance(50)
      assert.deepStrictEqual([sentBy(w), await laterStarts(w, 'Old')], [STOPPED, pressed ? SHUT : STAYS], `${direct} ${pressed}`)
    }
  }
})

test('a refused press for Force direct does not make the container the one that is known on its number', LIMIT, async () => {
  const w = await session(ALONE, listsOld())
  inWrite(w, true, () => report(w, 'identityCreated', 'Old'))
  assert.deepStrictEqual([await told(w, turnOn()), await told(w, turnOn()), sentBy(w)[0]], [NOT_THERE, MADE, 'direct'])
})

test('a container is known again at a start by the name Firefox has, whatever of it the pages show', LIMIT, async () => {
  for (const name of ['Wo\u202Erk', '\u05E2\u05D1', 'a\u0007b', ' Old ', 'x'.repeat(300)]) {
    const w = await session(ALONE, { ...LISTS, [SIX]: name })
    assert.deepStrictEqual([await told(w, turnOn('none', fmt.shown(name))), sentBy(w)], [{ ok: true }, IN_FORCE], name)
    assert.equal(w.store.kept[SIX].now, hashed(name, w.store.nameSalt), name)
    assert.deepStrictEqual(await laterStarts(w, name), STAYS, name)
    if (fmt.shown(name) !== name) assert.deepStrictEqual(await laterStarts(w, fmt.shown(name)), SHUT, name)
  }
})

// the 30 s tick and the two looks at Firefox's list it can lead to
/** @param {any} w @param {number} [ms] */
const ticks = async (w, ms = 2100) => {
  w.fire('alarm', { name: 'tick' })
  await w.advance(ms)
}
// what Firefox answers at each look from here on, the last one again and again
/** @param {any} w @param {...(Record<string, string> | null | 'silent')} answers @returns {{ asked: number }} */
const looksAt = (w, ...answers) => {
  const count = { asked: 0 }
  w.ctx.browser.contextualIdentities.query = async () => {
    const list = answers[Math.min(count.asked++, answers.length - 1)]
    if (list === 'silent') return new Promise(() => {})
    if (!list) throw new Error('Contextual identities are currently disabled')
    return Object.entries(list).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
  }
  return count
}
const FULL = { ...LISTS, [SIX]: 'Old' }
const OTHERS = { ...LISTS, [SIX]: 'New' }
/** @param {any} w */
const forcedNow = w => [sentBy(w), w.store.containers[SIX], w.store.kept[SIX]]

test('Force direct ends, in storage too, where two looks at Firefox\'s list miss the container it was chosen for', LIMIT, async () => {
  for (const direct of /** @type {const} */ (['only', 'yes'])) {
    for (const [what, first, second] of /** @type {[string, Record<string, string>, Record<string, string>][]} */ ([
      ['not listed', LISTS, LISTS], ['another name', OTHERS, OTHERS], ['one and then the other', LISTS, OTHERS], ['an empty list', {}, {}]
    ])) {
      const w = await session(onForced(direct), listsOld())
      looksAt(w, first, second)
      await ticks(w, 1900)
      assert.deepStrictEqual(forcedNow(w), [IN_FORCE, FORCED, chose(direct)], `${what}, after one look`)
      await w.advance(200)
      assert.deepStrictEqual(forcedNow(w), [STOPPED, FORCED, ENDED], what)
      assert.equal(meets(w, OTHER), EXIT.host, what)
      // a container of the old name on the number later is not the one
      for (const next of ['Old', 'New', undefined]) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${what} ${next}`)
      looksAt(w, FULL)
      await ticks(w)
      assert.deepStrictEqual(sentBy(w), STOPPED, `${what}, listed again`)
    }
  }
})

test('Force direct stays where Firefox lists the container, does not answer, or lists it again at the second look', LIMIT, async () => {
  for (const [what, ...answers] of /** @type {[string, ...(Record<string, string> | null | 'silent')[]][]} */ ([
    ['the same name', FULL], ['refused', null], ['no answer', 'silent'],
    ['a short list, then a full one', LISTS, FULL], ['another name, then its own', OTHERS, FULL],
    ['a short list, then refused', LISTS, null], ['a short list, then no answer', LISTS, 'silent']
  ])) {
    const w = await session(onForced(), listsOld())
    const before = JSON.stringify(w.store)
    const count = looksAt(w, ...answers)
    await ticks(w, 13_000)
    assert.equal(count.asked, answers.length, what)
    // each tick starts anew, so one bad look each time is never two
    looksAt(w, ...answers)
    await ticks(w, 13_000)
    assert.deepStrictEqual([sentBy(w), JSON.stringify(w.store)], [IN_FORCE, before], what)
    // nor is one bad look at the end of a tick and one at the start of the next
    looksAt(w, ...answers, FULL, LISTS, FULL)
    await ticks(w, 13_000)
    await ticks(w, 13_000)
    assert.deepStrictEqual([sentBy(w), JSON.stringify(w.store)], [IN_FORCE, before], what)
    // and a look that got nothing does not stop the later ones
    looksAt(w, OTHERS)
    await ticks(w)
    assert.deepStrictEqual(forcedNow(w), [STOPPED, FORCED, ENDED], what)
  }
})

test('a renamed default container that is back under its first name with no report is blocked by the next tick until it is chosen again', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = { [ID]: 'Mine', [OTHER]: 'Work' }
  const w = await session({ containers: {}, customExits: [EXIT] }, list)
  assert.deepStrictEqual([await told(w, turnOn('none', 'Mine', ID)), await told(w, turnOn('none', 'Work', OTHER))], [{ ok: true }, { ok: true }])
  await ticks(w)
  assert.deepStrictEqual([sentBy(w, ID), sentBy(w, OTHER)], [IN_FORCE, IN_FORCE])
  list[ID] = 'Personal'
  await ticks(w)
  assert.deepStrictEqual([sentBy(w, ID), sentBy(w, OTHER)], [STOPPED, IN_FORCE])
  assert.deepStrictEqual([w.store.containers[ID], 'direct' in w.store.kept[ID], w.store.kept[OTHER].direct], [FORCED, false, 'only'])
  for (const name of ['Personal', 'Mine']) {
    const reload = await session(w.store, { ...list, [ID]: name }, false)
    const start = await session(reload.store, { ...list, [ID]: name })
    const second = await session(start.store, { ...list, [ID]: name })
    for (const x of [reload, start, second]) assert.deepStrictEqual([sentBy(x, ID), sentBy(x, OTHER)], [STOPPED, IN_FORCE], name)
    assert.deepStrictEqual([await told(second, turnOn('closed', name, ID)), sentBy(second, ID)], [{ ok: true }, IN_FORCE], name)
  }
  // in the same session as well
  assert.deepStrictEqual([await told(w, turnOn('closed', 'Personal', ID)), sentBy(w, ID)], [{ ok: true }, IN_FORCE])
  await ticks(w)
  assert.deepStrictEqual(sentBy(w, ID), IN_FORCE)
})

test('a report between the two looks decides by itself, and the looks start over', LIMIT, async () => {
  for (const [event, name] of REPORTS) {
    const list = listsOld()
    const w = await session(onForced(), list)
    list[SIX] = 'New'
    await ticks(w, 1000)
    report(w, event, name)
    assert.deepStrictEqual(sentBy(w), STOPPED, `${event} ${name}`)
    await w.advance(5000)
    assert.deepStrictEqual([sentBy(w), 'direct' in w.store.kept[SIX]], [STOPPED, false], `${event} ${name}`)
    for (const next of ['Old', 'New']) assert.deepStrictEqual(await laterStarts(w, next), SHUT, `${event} ${name} ${next}`)
  }
  // a new colour under its own name, with a list that lacks it before and after
  const w = await session(onForced(), listsOld())
  looksAt(w, LISTS)
  await ticks(w, 1000)
  report(w, 'identityUpdated', 'Old')
  await w.advance(5000)
  assert.deepStrictEqual(forcedNow(w), [IN_FORCE, FORCED, chose()])
  await ticks(w)
  assert.deepStrictEqual(forcedNow(w), [STOPPED, FORCED, ENDED])
})

test('a container first missing at the second look is not ended by that one look', LIMIT, async () => {
  const seven = 'firefox-container-7'
  const store = onForced()
  store.containers[seven] = FORCED
  store.kept[seven] = chose('only', 'Seven')
  const w = await session(store, { ...FULL, [seven]: 'Seven' })
  looksAt(w, { ...LISTS, [seven]: 'Seven' }, LISTS, { ...FULL, [seven]: 'Seven' })
  await ticks(w)
  assert.deepStrictEqual([sentBy(w), sentBy(w, seven), w.store.kept[seven].direct], [STOPPED, IN_FORCE, 'only'])
  await ticks(w)
  assert.deepStrictEqual(sentBy(w, seven), IN_FORCE)
})

test('two ticks close together make no look count twice', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const count = looksAt(w, LISTS, FULL)
  w.fire('alarm', { name: 'tick' })
  await w.advance(1000)
  w.fire('alarm', { name: 'tick' })
  await w.advance(900)
  assert.deepStrictEqual([count.asked, sentBy(w)], [1, IN_FORCE])
  await w.advance(5000)
  assert.deepStrictEqual([count.asked, forcedNow(w)], [2, [IN_FORCE, FORCED, chose()]])
})

test('the look on the tick goes by the record, also where the press for Force direct is not read yet', LIMIT, async () => {
  const list = listsOld()
  const w = await session(HAD, list)
  w.failReads = 0
  at(w, 'written', () => {
    w.failReads = 1000
  })
  await told(w, turnOn(ON_EXIT.host)).catch(() => null)
  assert.deepStrictEqual([w.eval(`forcedDirect(state, '${SIX}')`), w.store.kept[SIX].direct], [false, 'only'])
  list[SIX] = 'New'
  await ticks(w)
  w.failReads = 0
  await w.advance(6000)
  await w.eval('readBack()')
  await w.advance(50)
  assert.deepStrictEqual([sentBy(w), w.store.containers[SIX], 'direct' in w.store.kept[SIX]], [STOPPED, FORCED, false])
  assert.deepStrictEqual(await laterStarts(w, 'Old'), SHUT)
})

test('a number that was not listed at the start keeps its choice through every tick', LIMIT, async () => {
  const w = await session(onForced(), { ...LISTS })
  const count = looksAt(w, LISTS)
  for (let i = 0; i < 4; i++) await ticks(w, 30_000)
  assert.deepStrictEqual([forcedNow(w), await laterStarts(w, 'Old')], [[STOPPED, FORCED, chose()], STAYS])
  // the title of a blocked number asks once a tick
  assert.equal(count.asked, 4)
})

test('the block of the look is stored by a later try where storage does not take it', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  const mend = failWrites(w, Infinity)
  looksAt(w, OTHERS)
  await ticks(w)
  assert.deepStrictEqual(forcedNow(w), [STOPPED, FORCED, chose()])
  mend()
  await w.advance(6000)
  assert.deepStrictEqual([forcedNow(w), await laterStarts(w, 'Old')], [[STOPPED, FORCED, ENDED], SHUT])
})

test('the tick asks for no list while nothing is on Force direct, and leaves an exit and a container with none alone', LIMIT, async () => {
  const seven = 'firefox-container-7'
  for (const store of [{ containers: {} }, HAD, ALONE, { ...HAD, kept: { [SIX]: ENDED } }, { ...HAD, containers: { ...HAD.containers, [SIX]: TOR } }]) {
    const w = await session(store, { ...FULL, [seven]: 'Seven' })
    const before = JSON.stringify(w.store)
    const count = looksAt(w, OTHERS)
    const was = [sentBy(w), sentBy(w, OTHER), sentBy(w, seven)]
    for (let i = 0; i < 3; i++) await ticks(w, 30_000)
    assert.deepStrictEqual([count.asked, JSON.stringify(w.store), [sentBy(w), sentBy(w, OTHER), sentBy(w, seven)]], [0, before, was], before)
  }
  // beside one on Force direct they stay as they are, whatever the list says of them
  const w = await session(onForced(), { ...FULL, [seven]: 'Seven' })
  const was = [sentBy(w, OTHER), sentBy(w, seven)]
  looksAt(w, { [SIX]: 'Old' }, { [SIX]: 'Old', [OTHER]: 'Another', [seven]: 'Another' })
  for (let i = 0; i < 2; i++) await ticks(w)
  assert.deepStrictEqual([sentBy(w), sentBy(w, OTHER), sentBy(w, seven)], [IN_FORCE, ...was])
  looksAt(w, {})
  await ticks(w)
  assert.deepStrictEqual([sentBy(w), sentBy(w, OTHER), sentBy(w, seven), w.store.containers[OTHER]], [STOPPED, ...was, ON_EXIT])
})

test('a container that had an exit in this session is not chosen anew under the name the look found', LIMIT, async () => {
  // only a file changed by hand has such a record beside an exit
  const w = await session({ ...HAD, kept: { [SIX]: chose() } }, listsOld())
  looksAt(w, OTHERS)
  await ticks(w)
  assert.deepStrictEqual([sentBy(w), await told(w, turnOn('closed', 'New')), sentBy(w)], [STOPPED, MADE, STOPPED])
})

test('the badge of a row whose number was given out twice does not offer to remove its exit, which is refused', LIMIT, async () => {
  for (const [value, says] of /** @type {[any, string][]} */ ([
    [true, 'First-party isolation was on in Firefox, so Bulkhead cannot finish switching. Restart Firefox'],
    ['x', 'Bulkhead could not find out whether first-party isolation is on in Firefox, so it cannot finish switching. Restart Firefox']
  ])) {
    for (const twice of [false, true]) {
      const w = await onClock()
      w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }]
      if (twice) {
        await w.message(firstExit())
        await w.advance(SETTLES + 20)
        await opened(w)
        w.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: ID } })
        await w.advance(20)
      }
      w.isolation = async () => ({ value })
      assert.equal((await w.message(firstExit())).ok, true)
      await w.advance(20)
      assert.equal(w.eval(`made.has('${ID}')`), twice)
      assert.equal(w.badges[4].title, `Blocked: switching failed. ${says}${twice ? '.' : ', or remove the exit.'}`)
      const out = await w.message({ cmd: 'unassign', cookieStoreId: ID, name: ID, gone: false, host: firstExit().host })
      assert.deepEqual([out.ok, out.code], twice ? [false, 'made'] : [true, undefined])
    }
  }
})

test('the look ends every container it missed twice, in the same turn', LIMIT, async () => {
  const seven = 'firefox-container-7'
  const eight = 'firefox-container-8'
  const store = onForced()
  Object.assign(store.containers, { [seven]: FORCED, [eight]: FORCED })
  Object.assign(store.kept, { [seven]: chose('only', 'Seven'), [eight]: chose('only', 'Eight') })
  const w = await session(store, { ...FULL, [seven]: 'Seven', [eight]: 'Eight' })
  looksAt(w, { ...LISTS, [seven]: 'New', [eight]: 'Eight' })
  await ticks(w)
  assert.deepStrictEqual([sentBy(w), sentBy(w, seven), sentBy(w, eight)], [STOPPED, STOPPED, IN_FORCE])
  assert.deepStrictEqual([SIX, seven, eight].map(id => w.store.kept[id].direct), [undefined, undefined, 'only'])
})

test('the look goes by the name Firefox has, and not by what the pages show of it', LIMIT, async () => {
  for (const [name, other] of [['Work', 'Work '], ['Work', 'Wo\u202Erk'], ['Wo\u202Erk', 'Work'], ['Wo\u202Erk', 'Wor\u202Ek']]) {
    assert.equal(fmt.shown(name).trim(), fmt.shown(other).trim())
    const w = await session({ ...onForced(), kept: { [SIX]: chose('only', name) } }, { ...LISTS, [SIX]: name })
    await ticks(w)
    assert.deepStrictEqual(sentBy(w), IN_FORCE, name)
    looksAt(w, { ...LISTS, [SIX]: other })
    await ticks(w)
    assert.deepStrictEqual([sentBy(w), 'direct' in w.store.kept[SIX]], [STOPPED, false], name)
  }
})

test('a look that breaks off does not stop the later ones', LIMIT, async () => {
  for (const at of [1, 2]) {
    const w = await session(onForced(), listsOld())
    let n = 0
    w.ctx.browser.contextualIdentities.query = async () => {
      const breaks = ++n === at
      return [{ cookieStoreId: SIX, get name () {
        if (breaks) throw new Error('no')
        return 'New'
      } }]
    }
    await ticks(w)
    assert.deepStrictEqual([n, sentBy(w)], [at, IN_FORCE])
    await ticks(w)
    assert.deepStrictEqual([sentBy(w), 'direct' in w.store.kept[SIX]], [STOPPED, false], String(at))
  }
})

test('a look that breaks off is logged, and a tick during its wait starts no second one', LIMIT, async () => {
  const w = await session(onForced(), listsOld())
  w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, get name () {
    throw new Error('no')
  } }]
  await ticks(w)
  assert.equal(w.logs.filter((/** @type {string} */ l) => l.includes('look at the containers failed: Error: no')).length, 1)
  const count = looksAt(w, OTHERS, OTHERS, FULL)
  await ticks(w, 1000)
  await ticks(w, 900)
  assert.deepStrictEqual([count.asked, sentBy(w)], [1, IN_FORCE])
  await w.advance(200)
  assert.deepStrictEqual([count.asked, sentBy(w)], [2, STOPPED])
})

const SOCKS_LIST_URL = 'https://api.mullvad.net/network/v1-beta1/socks-proxies'
const SOCKS_LIST = [
  { online: true, hostname: 'se-got-wg-socks5-001.relays.mullvad.net', ipv4_address: '10.124.0.20', port: 1080, weight: 100 },
  { online: true, hostname: 'se-got-wg-socks5-002.relays.mullvad.net', ipv4_address: '10.124.0.49', port: 1080, weight: 100 }
]
/** @param {string} [socks] @param {object} [value] @param {string} [levelOfControl] */
const setTo = (socks = '127.0.0.1:9', value = {}, levelOfControl = 'controllable_by_this_extension') => ({ levelOfControl, value: { proxyType: 'manual', proxyDNS: true, socksVersion: 5, http: '', ssl: '', passthrough: '', autoConfigUrl: '', ...value, socks } })
const socksAt = (port = 9, host = '127.0.0.1') => ({ type: 'socks', host, port, proxyDNS: true, username: '', connectionIsolationKey: '' })
const NO_LOOKUP = 'Could not look up se-got-wg-socks5-001.relays.mullvad.net.'
const APP_ADVICE = `${NO_LOOKUP} Check the Mullvad app is connected. These names only exist inside the tunnel.`

// A Firefox whose own proxy leads nowhere, and a Mullvad that answers whoever
// gets past it. asked() is each request to Mullvad's two lists and how it went.
/** @param {Record<string, unknown>} [storage] @param {{ list?: any, socks?: any }} [answers] @returns {any} */
function deadEnd (storage = {}, answers = {}) {
  const w = world(storage)
  w.proxySetting = setTo()
  w.ownProxy = socksAt()
  w.ctx.browser.dns.resolve = async () => {
    throw new Error('NS_ERROR_UNKNOWN_PROXY_HOST')
  }
  w.answer = (/** @type {{ url: string, via: string }} */ req) => {
    if (/^(127\.0\.0\.1|localhost):/.test(req.via)) return { error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }
    const url = req.url.split('#')[0]
    if (url === LIST_URL) return answers.list || { status: 200, body: API_LIST }
    if (url === SOCKS_LIST_URL) return answers.socks || { status: 200, body: JSON.stringify(SOCKS_LIST) }
    return url === NOTES_URL ? { status: 200, body: API_NOTES } : named(req)
  }
  w.tokens = []
  const issue = w.ctx.issueCheck
  w.ctx.issueCheck = (/** @type {any} */ what) => {
    if (what.kind !== 'check') w.tokens.push(what.url)
    return issue(what)
  }
  w.asked = () => w.fetches.filter((/** @type {any} */ f) => f.url.startsWith('https://api.mullvad.net/')).map((/** @type {any} */ f) => {
    const how = f.bare ? (f.gate === 'allowed' ? 'no proxy' : 'no proxy, stopped') : f.gate === 'allowed' ? f.via : `${f.via}, stopped`
    return `${f.url.startsWith(LIST_URL) ? 'list' : 'socks'}: ${how}`
  })
  w.pick = (id = ID) => w.message({ cmd: 'assign', cookieStoreId: id, host: 'se-got-wg-001' })
  w.left = () => w.eval('[[...state.issued.values()].filter(e => e.kind !== "check").length, trials.size]').join()
  return w
}
const TRIED = '127.0.0.1:9, stopped'
const AROUND = [`list: ${TRIED}`, 'list: no proxy', `socks: ${TRIED}`, 'socks: no proxy']

test('behind a proxy that leads nowhere on purpose a fresh profile gets the list, and a server is set by its address', LIMIT, async () => {
  const w = deadEnd()
  await w.advance(50)
  /** @type {any[]} */
  const inits = []
  const fetch = w.ctx.fetch
  w.ctx.fetch = (/** @type {string} */ url, /** @type {object} */ init) => {
    inits.push([url, init])
    return fetch(url, init)
  }
  /** @type {number[]} */
  const waits = []
  w.ctx.AbortSignal = { timeout: (/** @type {number} */ ms) => {
    waits.push(ms)
    return undefined
  } }
  assert.equal((await w.message({ cmd: 'getRelays' })).relays.length, 1)
  assert.deepEqual(w.asked(), AROUND.slice(0, 2))
  const out = await w.pick()
  assert.equal(out.ok, true)
  assert.equal(out.note, 'This exit stays blocked until its check passes, which needs the Mullvad app connected.')
  assert.deepEqual(w.asked(), AROUND)
  assert.deepEqual(w.tokens, [LIST_URL, SOCKS_LIST_URL])
  const own = inits.filter(([url]) => url.startsWith('https://api.mullvad.net/'))
  for (const [url, init] of own) assert.deepEqual([init.redirect, init.credentials, init.cache, init.referrer, init.method], ['error', 'omit', 'no-store', 'no-referrer', undefined], url)
  assert.deepEqual(waits.slice(0, 4), [2000, 8000, 2000, 8000])
  const c = w.store.containers[ID]
  assert.deepEqual([c.provider, c.ip, c.port, c.host, c.socksHost], ['mullvad', '10.124.0.20', 1080, 'se-got-wg-001', 'se-got-wg-socks5-001'])
  assert.equal(JSON.stringify(w.store).includes('10.124.0.49'), false, 'the SOCKS list is not kept')
  assert.equal(w.left(), '0,0')
  await w.advance(40_000)
  assert.deepEqual(w.asked(), AROUND)
})

test('a server set that way is blocked until its own check has passed', LIMIT, async () => {
  const w = deadEnd({ relayCache: listAged(1) })
  await w.advance(50)
  const up = w.answer
  w.answer = (/** @type {{ url: string, via: string }} */ req) => req.via.startsWith('10.') ? { error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' } : up(req)
  assert.equal((await w.pick()).ok, true)
  await w.advance(10_000)
  const sent = async () => {
    const d = w.request()
    const a = await w.route(d)
    return [a && a[0] && a[0].host, Boolean(w.gate({ ...d, proxyInfo: w.via(a) }).cancel)]
  }
  assert.deepEqual(await sent(), ['10.124.0.20', true])
  w.answer = up
  await w.message({ cmd: 'probe', cookieStoreId: ID })
  await w.advance(10_000)
  assert.deepEqual(await sent(), ['10.124.0.20', false])
})

test('a lookup that Firefox answers, or that fails with no such proxy set, goes as it did before', LIMIT, async () => {
  const none = setTo('', { proxyType: 'none' })
  for (const [label, setting, resolve, doh, error] of /** @type {[string, any, any, boolean, string][]} */ ([
    ['no proxy', none, ['10.124.0.20'], false, ''],
    ['no proxy, the app not connected', none, null, false, APP_ADVICE],
    ['a working proxy without Proxy DNS', setTo('127.0.0.1:1080', { proxyDNS: false }), ['10.124.0.20'], false, ''],
    ['the same at port 9', setTo('127.0.0.1:9', { proxyDNS: false }), null, false, APP_ADVICE],
    ['an HTTP proxy', setTo('', { http: '127.0.0.1:9', ssl: '127.0.0.1:9' }), null, false, APP_ADVICE],
    ['a PAC file', setTo('', { proxyType: 'autoConfig' }), null, false, APP_ADVICE],
    ['a PAC file, an address left in the field', setTo('127.0.0.1:9', { proxyType: 'autoConfig' }), null, false, APP_ADVICE],
    ['system settings', setTo('127.0.0.1:9', { proxyType: 'system' }), null, false, APP_ADVICE],
    ['Firefox does not say', null, null, false, APP_ADVICE],
    ['strict DNS-over-HTTPS', none, null, true, 'DNS-over-HTTPS is on, and at its strictest setting'],
    ['an answer from outside the tunnel', none, ['192.168.1.10'], false, 'was answered from outside the tunnel'],
    ['the same with the dead proxy', setTo(), ['192.168.1.10'], false, 'was answered from outside the tunnel']
  ])) {
    const w = deadEnd({ relayCache: listAged(1) })
    w.proxySetting = setting
    w.ownProxy = null
    w.ctx.browser.dns.resolve = async (/** @type {string} */ name) => {
      if (!name.endsWith('.relays.mullvad.net')) return { addresses: ['192.0.2.1'], isTRR: doh }
      if (!resolve) throw new Error('NS_ERROR_UNKNOWN_HOST')
      return { addresses: resolve, isTRR: false }
    }
    await w.advance(50)
    const out = await w.pick()
    if (error) {
      assert.equal(out.ok, false, label)
      assert.ok(out.error.includes(error), `${label}: ${out.error}`)
      assert.deepEqual(w.store.containers || {}, {}, label)
    } else assert.deepEqual(out, { ok: true }, label)
    assert.deepEqual([w.asked(), w.tokens], [[], []], label)
  }
})

test('another SOCKS proxy that Firefox hands names to is never gone around, and the message says what stops the lookup', LIMIT, async () => {
  for (const [label, setting] of /** @type {[string, any][]} */ ([
    ['port 1080', setTo('127.0.0.1:1080')],
    ['port 9050', setTo('127.0.0.1:9050')],
    ['port 90', setTo('127.0.0.1:90')],
    ['by name', setTo('localhost:9')],
    ['another host', setTo('192.168.1.10:9')],
    ['with a space', setTo(' 127.0.0.1:9')]
  ])) {
    const w = deadEnd({ relayCache: listAged(1) })
    w.proxySetting = setting
    await w.advance(50)
    const out = await w.pick()
    assert.equal(out.ok, false, label)
    assert.equal(out.error, `${NO_LOOKUP} Firefox's own proxy settings send name lookups to the SOCKS proxy at ${setting.value.socks}, so Firefox refuses this one. If that proxy is meant to lead nowhere, set it to 127.0.0.1 port 9. Bulkhead then gets the address from Mullvad with no proxy.`, label)
    assert.equal(fmt.failed('assign', out, true), out.error, label)
    assert.deepEqual([w.asked(), w.tokens, w.store.containers || {}], [[], [], {}], label)

    const fresh = deadEnd()
    fresh.proxySetting = setting
    await fresh.advance(50)
    assert.equal((await fresh.message({ cmd: 'getRelays' })).relays, undefined, label)
    assert.deepEqual([fresh.asked(), fresh.tokens], [['list: 127.0.0.1:9'], []], label)
  }
})

test('any other proxy on Bulkhead\'s own request, or none, means that nothing goes past it', LIMIT, async () => {
  for (const [via, went] of /** @type {[any, string][]} */ ([
    [socksAt(1080), '127.0.0.1:1080'],
    [socksAt(9, 'localhost'), 'localhost:9'],
    [socksAt(9, '127.0.0.2'), '127.0.0.2:9'],
    [{ ...socksAt(), type: 'http' }, '127.0.0.1:9'],
    [{ ...socksAt(), type: 'https' }, '127.0.0.1:9'],
    [{ ...socksAt(), type: 'socks4' }, '127.0.0.1:9'],
    [null, 'none']
  ])) {
    const w = deadEnd()
    w.ownProxy = via
    await w.advance(50)
    await w.message({ cmd: 'getRelays' }).catch(() => null)
    assert.deepEqual([w.asked(), w.tokens, w.left()], [[`list: ${went}, stopped`, `list: ${went}`], [], '0,0'], JSON.stringify(via))
  }
  // an extension registered after Bulkhead, whose answer stands over Bulkhead's
  const w = deadEnd({ relayCache: listAged(1) })
  await w.advance(50)
  w.listeners.proxy.push((/** @type {any} */ d) => d.url.startsWith('https://api.mullvad.net/') ? { type: 'socks', host: '127.0.0.1', port: 7777, proxyDNS: true } : undefined)
  const out = await w.pick()
  assert.equal(out.ok, false)
  assert.deepEqual([w.asked(), w.tokens], [['socks: 127.0.0.1:7777, stopped', 'socks: 127.0.0.1:7777'], []])
})

test('a proxy that another extension puts on after the trial stops the request', LIMIT, async () => {
  const w = deadEnd({ relayCache: listAged(1) })
  await w.advance(50)
  w.listeners.proxy.push((/** @type {any} */ d) => d.url.includes('bkh_probe') ? { type: 'socks', host: '127.0.0.1', port: 7777, proxyDNS: true } : undefined)
  assert.equal((await w.pick()).ok, false)
  assert.deepEqual([w.asked(), w.left()], [[`socks: ${TRIED}`, 'socks: 127.0.0.1:7777, stopped'], '0,0'])
})

test('a setting changed before the trial is seen by it', LIMIT, async () => {
  for (const [via, went] of /** @type {[any, string][]} */ ([[socksAt(1080), '127.0.0.1:1080'], [null, 'none']])) {
    const w = deadEnd({ relayCache: listAged(1) })
    await w.advance(50)
    const get = w.ctx.browser.proxy.settings.get
    w.ctx.browser.proxy.settings.get = async () => {
      const said = await get()
      w.ownProxy = via
      return said
    }
    await w.pick()
    assert.deepEqual([w.asked(), w.tokens], [[`socks: ${went}, stopped`, `socks: ${went}`], []])
  }
})

test('with No container on an exit both lists go through that exit, and with its exit not in force they go nowhere', LIMIT, async () => {
  const w = deadEnd({ containers: { 'firefox-default': ON_EXIT }, customExits: [EXIT] })
  await w.advance(50)
  assert.equal((await w.pick()).ok, true)
  assert.equal(w.store.containers[ID].ip, '10.124.0.20')
  const exit = `${ON_EXIT.ip}:1080`
  assert.deepEqual([w.asked(), w.tokens], [[`list: ${exit}, stopped`, `list: ${exit}`, `socks: ${exit}, stopped`, `socks: ${exit}`], []])

  for (const containers of [{ 'firefox-default': { ...ON_EXIT, check: 'mullvad' } }, { 'firefox-default': { ...ON_EXIT, ip: '' } }, { 'firefox-default': null }]) {
    const shut = deadEnd({ containers, customExits: [{ ...EXIT, check: 'mullvad' }], relayCache: listAged(1) })
    shut.answer = () => ({ error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' })
    await shut.advance(50)
    assert.equal((await shut.pick()).ok, false)
    assert.deepEqual(shut.tokens, [], JSON.stringify(containers))
    assert.ok(shut.asked().every((/** @type {string} */ how) => how.endsWith(', stopped') && !how.includes('no proxy')), shut.asked().join())
  }
})

test('an exit given to No container after the token was issued stops the request', LIMIT, async () => {
  const w = deadEnd({ relayCache: listAged(1) })
  await w.advance(50)
  const issue = w.ctx.issueCheck
  w.ctx.issueCheck = (/** @type {any} */ what) => {
    if (what.url === SOCKS_LIST_URL) w.eval(`state.containers['firefox-default'] = ${JSON.stringify(ON_EXIT)}`)
    return issue(what)
  }
  assert.equal((await w.pick()).ok, false)
  assert.equal(w.asked()[0], `socks: ${TRIED}`)
  assert.match(w.asked()[1], /^socks: bulkhead\.invalid:\d+, stopped$/)
  assert.equal(w.asked().length, 2)
})

test('the daily refresh, Refresh and a failing server never go around the proxy', LIMIT, async () => {
  for (const relayCache of [listAged(25), listAged(5), undefined]) {
    const w = deadEnd({ containers: { [ID]: RELAY }, ...(relayCache ? { relayCache } : {}) })
    await w.advance(40_000)
    await slowly(w, 26 * HOUR)
    w.eval(`markHealth('${ID}', 'down', 'NS_ERROR_PROXY_CONNECTION_REFUSED')`)
    await w.advance(20_000)
    w.eval(`markHealth('${ID}', 'up', '')`)
    await w.advance(20_000)
    await w.message({ cmd: 'settingsOpened' })
    await w.message({ cmd: 'getRelays', force: true }).catch(() => null)
    await w.advance(40_000)
    assert.ok(w.asked().length > 2)
    assert.deepEqual([...new Set(w.asked())], ['list: 127.0.0.1:9'])
    assert.deepEqual(w.tokens, [])
  }
})

test('a list under a day old is not asked for again, and one that is older is', LIMIT, async () => {
  for (const [hours, expected] of /** @type {[number, string[]][]} */ ([[23, AROUND.slice(2)], [25, AROUND]])) {
    const w = deadEnd({ relayCache: listAged(hours) })
    await w.advance(50)
    assert.equal((await w.pick()).ok, true)
    assert.deepEqual(w.asked(), expected, String(hours))
  }
})

test('nobody else gets out with the address of a request under way, and the request itself is answered once', LIMIT, async () => {
  const PAGE = 'https://shop.test/'
  const callers = {
    'a page': { tabId: 4, originUrl: PAGE, documentUrl: PAGE, cookieStoreId: 'firefox-default' },
    'a page in a container on an exit': { tabId: 4, originUrl: PAGE, documentUrl: PAGE, cookieStoreId: OTHER },
    'a page in a container with no exit': { tabId: 4, originUrl: PAGE, documentUrl: PAGE, cookieStoreId: 'firefox-container-3' },
    'a frame': { tabId: 4, frameId: 7, parentFrameId: 0, originUrl: PAGE, documentUrl: PAGE, cookieStoreId: 'firefox-container-3' },
    'a worker': { tabId: -1, originUrl: PAGE, documentUrl: PAGE, cookieStoreId: 'firefox-default' },
    'a private window': { tabId: 6, originUrl: PAGE, documentUrl: PAGE, cookieStoreId: 'firefox-private', incognito: true },
    'another extension': { tabId: -1, originUrl: 'moz-extension://77777777-0000-4000-8000-000000000000/_generated_background_page.html', documentUrl: 'moz-extension://77777777-0000-4000-8000-000000000000/_generated_background_page.html', cookieStoreId: 'firefox-default' },
    'a content script': { tabId: -1, frameId: -1, originUrl: undefined, documentUrl: undefined, cookieStoreId: 'firefox-default' },
    'the Settings page': { tabId: 1, originUrl: `${BASE}options/options.html`, documentUrl: `${BASE}options/options.html`, cookieStoreId: 'firefox-default' }
  }
  for (const [cmd, at] of /** @type {[string, string][]} */ ([['getRelays', LIST_URL], ['assign', SOCKS_LIST_URL]])) {
    let arrive = () => {}
    const held = new Promise((resolve) => {
      arrive = () => resolve({ status: 200, body: at === LIST_URL ? API_LIST : JSON.stringify(SOCKS_LIST) })
    })
    const w = deadEnd({ containers: { [OTHER]: ON_EXIT }, ...(cmd === 'assign' ? { relayCache: listAged(1) } : {}) }, { list: held, socks: held })
    await w.advance(50)
    const job = cmd === 'assign' ? w.pick() : w.message({ cmd })
    await w.advance(20)
    const url = w.fetches.at(-1).url
    assert.ok(url.startsWith(`${at}#`) && url.length > at.length + 20)
    const early = `${at}#bkh_probe=${w.eval(`issueCheck({ kind: 'look', url: '${at}' })`)}`
    for (const [who, over] of Object.entries(callers)) {
      for (const type of ['xmlhttprequest', 'main_frame', 'image']) {
        /** @param {string} copied */
        const answers = async (copied) => {
          const d = w.request({ url: copied, type, ...over })
          const a = await w.route(d)
          assert.notEqual(a, null, `${who} ${type}`)
          return [JSON.stringify(a), Boolean(w.gate({ ...d, proxyInfo: w.via(a) }).cancel), Boolean(w.gate({ ...d, proxyInfo: socksAt() }).cancel)]
        }
        assert.deepEqual((await answers(early)).slice(1), [true, true], `${who} ${type}, before the request has gone`)
        assert.deepEqual(await answers(url), await answers(at), `${who} ${type}, once it has: as without the token`)
      }
    }
    w.eval('for (const [token, e] of state.issued) if (e.kind === "look" && !e.used) releaseCheck(token)')
    const SELF = `${BASE}_generated_background_page.html`
    const mine = { tabId: -1, originUrl: SELF, documentUrl: SELF, cookieStoreId: 'firefox-default' }
    const again = w.request({ url, type: 'xmlhttprequest', ...mine })
    await w.route(again)
    assert.equal(w.gate({ ...again, proxyInfo: null }).cancel, true, 'the same token a second time')
    assert.ok(nowhere(await w.route(w.request({ url, type: 'speculative', ...mine }))))
    arrive()
    assert.ok(await job)
    const after = w.request({ url, type: 'xmlhttprequest', ...mine })
    assert.deepEqual({ ...await w.route(after) }, { type: 'direct' }, 'a token is over with its request')
  }
})

test('a trial the gate never saw is no sighting of the proxy, so nothing goes past it', LIMIT, async () => {
  const w = deadEnd({ relayCache: listAged(1) })
  await w.advance(50)
  const fetch = w.ctx.fetch
  let kept = 0
  w.ctx.fetch = (/** @type {string} */ url, /** @type {object} */ init) => {
    if (!w.eval('[...trials.keys()]').includes(url)) return fetch(url, init)
    kept++
    return Promise.reject(new Error('NetworkError when attempting to fetch resource.'))
  }
  assert.equal((await w.pick()).ok, false)
  assert.deepEqual([kept, w.asked(), w.tokens, w.left(), w.store.containers || {}], [1, ['socks: 127.0.0.1:9'], [], '0,0', {}])
})

test('a trial is read and stopped for Bulkhead alone', LIMIT, async () => {
  const w = deadEnd({ relayCache: listAged(1) })
  await w.advance(50)
  w.eval('trials.set("https://api.mullvad.net/www/relays/all/#abc", null)')
  const d = w.request({ url: 'https://api.mullvad.net/www/relays/all/#abc', type: 'xmlhttprequest', cookieStoreId: 'firefox-default', originUrl: 'https://shop.test/', documentUrl: 'https://shop.test/' })
  assert.deepEqual(w.gate({ ...d, proxyInfo: socksAt() }), {})
  assert.equal(w.eval('trials.get("https://api.mullvad.net/www/relays/all/#abc")'), null)
  w.eval('trials.clear()')
})

test('two choices at once: neither leaves a token or a trial behind, and nothing goes out in another way', LIMIT, async () => {
  const w = deadEnd({ relayCache: listAged(1) })
  await w.advance(50)
  const both = await Promise.all([w.pick(ID), w.pick('firefox-container-3')])
  assert.ok(both.some(out => out.ok))
  for (const out of both) if (!out.ok) assert.ok(out.error.startsWith(NO_LOOKUP), out.error)
  for (const how of w.asked()) assert.match(how, /^socks: (no proxy|127\.0\.0\.1:9(, stopped)?|bulkhead\.invalid:\d+, stopped)$/)
  assert.equal(w.left(), '0,0')
  if (!both[1].ok) assert.equal((await w.pick('firefox-container-3')).ok, true)
  assert.deepEqual([w.store.containers[ID].ip, w.store.containers['firefox-container-3'].ip], ['10.124.0.20', '10.124.0.20'])
})

test('a SOCKS list that is of no use sets nothing, and its token stands in no message', LIMIT, async () => {
  const [first, second] = SOCKS_LIST
  const body = (/** @type {unknown} */ list) => ({ status: 200, body: JSON.stringify(list) })
  for (const [label, socks] of /** @type {[string, any][]} */ ([
    ['no connection', { error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_NET_TIMEOUT' }],
    ['HTTP 503', { status: 503, body: '' }],
    ['HTTP 404 with a list', { ...body(SOCKS_LIST), status: 404 }],
    ['a redirect', { status: 302, location: 'https://example.com/' }],
    ['not JSON', { status: 200, body: '<!doctype html>' }],
    ['cut off', { status: 200, body: JSON.stringify(SOCKS_LIST).slice(0, -5) }],
    ['too large', { status: 200, body: `${JSON.stringify(SOCKS_LIST)}${' '.repeat(2 * 1024 * 1024)}` }],
    ['no list', body({ servers: SOCKS_LIST })],
    ['no entry', body([second])],
    ['the name twice', body([first, first])],
    ['outside the tunnel', body([{ ...first, ipv4_address: '192.168.1.10' }])],
    ['leading zeros', body([{ ...first, ipv4_address: '010.124.0.20' }])],
    ['the app\'s own server', body([{ ...first, ipv4_address: '10.64.0.1' }])]
  ])) {
    const w = deadEnd({ relayCache: listAged(1) }, { socks })
    await w.advance(50)
    const out = await w.pick()
    assert.equal(out.ok, false, label)
    assert.equal(out.error, `${NO_LOOKUP} Firefox's own proxy settings stop the lookup, and Bulkhead could not get the address from Mullvad either. Try again. If it still fails, check that network.trr.mode is 5, or choose another server.`, label)
    assert.equal(fmt.failed('assign', out, true), out.error, label)
    assert.deepEqual([w.store.containers || {}, w.left()], [{}, '0,0'], label)
    await w.advance(1000)
    assert.ok(![out.error, ...w.logs].some(text => text.includes('bkh_probe')), label)
  }
  const list = { status: 503, body: '' }
  const w = deadEnd({}, { list })
  await w.advance(50)
  const out = await w.pick()
  assert.equal(out.error, `Could not load the server list: ${LIST_URL}: HTTP 503.`)
  const old = deadEnd({ relayCache: listAged(25) }, { list })
  await old.advance(50)
  assert.equal((await old.message({ cmd: 'getRelays' })).relays.length, 1)
  assert.ok(old.logs.some((/** @type {string} */ l) => l.includes(`${LIST_URL}: HTTP 503`)))
  for (const text of [...w.logs, ...old.logs]) assert.ok(!text.includes('bkh_probe'), text)
})

test('while settings cannot be read nothing goes around the proxy', LIMIT, async () => {
  const w = deadEnd({ containers: 'damaged' })
  await w.advance(50)
  await w.message({ cmd: 'getRelays' }).catch(() => null)
  assert.deepEqual(w.tokens, [])
  assert.ok(w.asked().every((/** @type {string} */ how) => !how.includes('no proxy')), w.asked().join())
})

const LIST_BY_PROXY = 'Could not load the Mullvad server list. Firefox\'s own proxy settings send it through a proxy. If that proxy is meant to lead nowhere, make it SOCKS v5 at 127.0.0.1 port 9, with Proxy DNS ticked.'
const NOT_OURS = ['not_controllable', 'controlled_by_other_extensions']
/** @param {any} setting @param {any} [via] @param {object} [msg] @param {any} [w] @param {(w: any) => void} [then] @returns {Promise<any>} */
const askedList = async (setting, via = socksAt(), msg = {}, w = deadEnd(), then = () => {}) => {
  w.proxySetting = setting
  w.ownProxy = via
  await w.advance(50)
  then(w)
  const out = await w.message({ cmd: 'getRelays', ...msg }).then((/** @type {any} */ x) => JSON.parse(JSON.stringify(x)), () => 'failed')
  assert.deepEqual(w.tokens, [])
  return out
}

test('a list that does not come behind a manual proxy Bulkhead does not go past is answered with what would help', LIMIT, async () => {
  const at = '127.0.0.1:1080'
  const http = { ...socksAt(1080), type: 'http' }
  for (const [label, setting, via] of /** @type {[string, any, any][]} */ ([
    ['SOCKS v5', setTo(at), socksAt(1080)],
    ['SOCKS v5 without Proxy DNS', setTo(at, { proxyDNS: false }), socksAt(1080)],
    ['SOCKS v4', setTo(at, { socksVersion: 4, proxyDNS: false }), socksAt(1080)],
    ['port 9 by name', setTo('localhost:9'), socksAt(9, 'localhost')],
    ['port 9 by name, locked', setTo('localhost:9', {}, NOT_OURS[0]), socksAt(9, 'localhost')],
    ['port 9 by name, held', setTo('localhost:9', {}, NOT_OURS[1]), socksAt(9, 'localhost')],
    ['an IPv6 address', setTo('::1:1080'), socksAt(1080)],
    ['SOCKS v5, a port left in the HTTPS field', setTo(at, { ssl: ':8080' }), socksAt(1080)],
    ['port 9 without Proxy DNS', setTo('127.0.0.1:9', { proxyDNS: false }), socksAt()],
    ['port 9 as SOCKS v4', setTo('127.0.0.1:9', { socksVersion: 4 }), { ...socksAt(), type: 'socks4' }],
    ['port 9 as SOCKS v4, locked', setTo('127.0.0.1:9', { socksVersion: 4 }, NOT_OURS[0]), { ...socksAt(), type: 'socks4' }],
    ['port 9 without Proxy DNS, locked', setTo('127.0.0.1:9', { proxyDNS: false }, NOT_OURS[0]), socksAt()],
    ['an HTTP proxy', setTo('', { http: at, ssl: at, proxyDNS: false }), http],
    ['one for https alone', setTo('', { ssl: at }), http],
    ['one for https beside port 9', setTo('127.0.0.1:9', { ssl: at }), http],
    ['the same, locked', setTo('127.0.0.1:9', { ssl: at }, NOT_OURS[0]), http],
    ['SOCKS v5, locked', setTo(at, {}, NOT_OURS[0]), socksAt(1080)],
    ['SOCKS v5, held', setTo(at, {}, NOT_OURS[1]), socksAt(1080)]
  ])) assert.deepEqual(await askedList(setting, via), { noList: LIST_BY_PROXY }, label)
})

test('port 9 set by a policy or by another extension is gone past like one the user set', LIMIT, async () => {
  for (const by of NOT_OURS) {
    for (const more of [{}, { http: '127.0.0.1:1080' }, { ssl: ':8080' }]) {
      const w = deadEnd()
      w.proxySetting = setTo('127.0.0.1:9', more, by)
      await w.advance(50)
      const list = await w.message({ cmd: 'getRelays' })
      assert.deepEqual([list.relays?.length, 'noList' in list], [1, false], by)
      assert.deepEqual(w.asked(), AROUND.slice(0, 2), by)
      const out = await w.pick()
      assert.deepEqual([out.ok, out.error], [true, undefined], by)
      assert.deepEqual([w.asked(), w.tokens, w.left()], [AROUND, [LIST_URL, SOCKS_LIST_URL], '0,0'], by)
      assert.equal(w.store.containers[ID].ip, '10.124.0.20', by)
    }
    assert.equal(await askedList(setTo('127.0.0.1:9', {}, by), socksAt(1080)), 'failed', by)
  }
})

test('port 9 set by a policy or by another extension is not gone past where the trial shows another proxy, or none', LIMIT, async () => {
  for (const by of NOT_OURS) {
    for (const [via, went] of /** @type {[any, string][]} */ ([[socksAt(1080), '127.0.0.1:1080'], [{ ...socksAt(), type: 'http' }, '127.0.0.1:9'], [null, 'none']])) {
      const w = deadEnd({ relayCache: listAged(25) })
      w.proxySetting = setTo('127.0.0.1:9', {}, by)
      w.ownProxy = via
      await w.advance(50)
      const before = w.asked().length
      await w.message({ cmd: 'getRelays' })
      await w.pick()
      const asked = w.asked().slice(before)
      assert.ok(asked.includes(`list: ${went}, stopped`) && asked.includes(`socks: ${went}, stopped`), asked.join())
      assert.deepEqual([asked.filter((/** @type {string} */ how) => how.includes('no proxy')), w.tokens, w.left()], [[], [], '0,0'], `${by}, ${went}`)
    }
  }
})

test('a list that does not come fails as before where Bulkhead cannot say that a manual proxy is the reason', LIMIT, async () => {
  for (const [label, setting] of /** @type {[string, any][]} */ ([
    ['no proxy', setTo('', { proxyType: 'none' })],
    ['no proxy, an address left in the field', setTo('127.0.0.1:1080', { proxyType: 'none' })],
    ['a PAC address', setTo('', { proxyType: 'autoConfig', autoConfigUrl: 'http://127.0.0.1/pac' })],
    ['a PAC address, a proxy left in the field', setTo('127.0.0.1:1080', { proxyType: 'autoConfig' })],
    ['system settings', setTo('127.0.0.1:1080', { proxyType: 'system' })],
    ['found by itself', setTo('127.0.0.1:1080', { proxyType: 'autoDetect' })],
    ['manual with nothing filled in', setTo('')],
    ['the setting cannot be read', null],
    ['an answer with nothing in it', {}],
    ['an empty value', { levelOfControl: NOT_OURS[0], value: null }],
    ['a value that is no object', { levelOfControl: NOT_OURS[0], value: 'manual' }],
    ['addresses that are no text', { levelOfControl: NOT_OURS[0], value: { proxyType: 'manual', proxyDNS: true, socksVersion: 5, socks: 9, http: {}, ssl: true } }]
  ])) assert.equal(await askedList(setting), 'failed', label)
  for (const [label, setting] of /** @type {[string, any][]} */ ([
    ['an HTTP proxy for http alone', setTo('', { http: '127.0.0.1:1080' })],
    ['the same, locked', setTo('', { http: '127.0.0.1:1080' }, NOT_OURS[0])],
    ['a port with no host in the SOCKS field', setTo(':1080')],
    ['in the HTTPS field', setTo('', { ssl: ':8080' })],
    ['in every field', setTo(':9', { http: ':8080', ssl: ':8080' }, NOT_OURS[0])],
    ['a host with no port', setTo('127.0.0.1', { ssl: '127.0.0.1' })]
  ])) assert.equal(await askedList(setting, null, {}, deadEnd({}, { list: { status: 503, body: '' } })), 'failed', label)
  assert.equal(await askedList(setTo('127.0.0.1:1080'), socksAt(1080), { force: true }), 'failed', 'Refresh')
  const gone = deadEnd({}, { list: { status: 503, body: '' } })
  gone.proxySetting = setTo('127.0.0.1:9', { ssl: ':8080' })
  await gone.advance(50)
  assert.equal(await gone.message({ cmd: 'getRelays' }).then(() => 'answered', () => 'failed'), 'failed', 'past the proxy, and Mullvad does not answer')
  assert.deepEqual(gone.asked(), AROUND.slice(0, 2))
})

test('a stored list is given whatever the setting says', LIMIT, async () => {
  for (const hours of [1, 30]) {
    for (const setting of [setTo('127.0.0.1:1080'), setTo('', { http: '127.0.0.1:1080' }), setTo('127.0.0.1:9', {}, NOT_OURS[0]), setTo('', { proxyType: 'none' }), null]) {
      const w = deadEnd({ relayCache: listAged(hours) })
      w.proxySetting = setting
      await w.advance(50)
      const out = await w.message({ cmd: 'getRelays' })
      assert.deepEqual([out.relays.length, 'noList' in out], [1, false], `${hours} h, ${JSON.stringify(setting)}`)
    }
  }
})

test('a list that did not go by Firefox\'s own proxy never has that proxy named as the reason', LIMIT, async () => {
  const own = 'firefox-default'
  const at = `${ON_EXIT.ip}:1080`
  const nowhere = /^list: bulkhead\.invalid:\d+, stopped$/
  const row = { containers: { [own]: ON_EXIT }, customExits: [EXIT] }
  const unproven = { containers: { [own]: { ...ON_EXIT, check: 'mullvad' } }, customExits: [{ ...EXIT, check: 'mullvad' }] }
  const refused = { error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }
  for (const [label, storage, went, answer, then] of /** @type {[string, any, RegExp, any, ((w: any) => void)?][]} */ ([
    ['an exit that is up, and Mullvad answers with an error', row, new RegExp(`^list: ${at}$`), { status: 503, body: '' }],
    ['an exit whose proxy is gone', row, new RegExp(`^list: ${at}$`), refused],
    ['an exit that is down', unproven, new RegExp(`^list: ${at}, stopped$`), refused, w => w.eval(`markHealth('${own}', 'down', 'NS_ERROR_PROXY_CONNECTION_REFUSED')`)],
    ['an entry nothing can use', { containers: { [own]: { ...ON_EXIT, ip: '' } } }, nowhere, refused],
    ['blocked', {}, nowhere, refused, w => w.eval(`state.removed.add('${own}')`)],
    ['waiting for the step before its first exit', {}, nowhere, refused, w => w.eval(`state.toClose.set('${own}', 'closing')`)],
    ['settings that cannot be read', { containers: 'damaged' }, nowhere, refused]
  ])) {
    for (const setting of [setTo('127.0.0.1:1080'), setTo('', { ssl: '127.0.0.1:1080' }), setTo('127.0.0.1:9', {}, NOT_OURS[0])]) {
      const w = deadEnd(storage, { list: answer })
      assert.equal(await askedList(setting, socksAt(1080), {}, w, then), 'failed', label)
      // the trial goes ahead of it behind port 9
      assert.equal(w.asked().length, setting.value.socks === '127.0.0.1:9' ? 2 : 1, label)
      assert.match(w.asked().at(-1), went, label)
    }
  }
  for (const id of ['firefox-private', ID]) {
    const w = deadEnd({ containers: { [id]: ON_EXIT }, customExits: [EXIT] })
    assert.deepEqual(await askedList(setTo('127.0.0.1:1080'), socksAt(1080), {}, w), { noList: LIST_BY_PROXY }, id)
    assert.deepEqual(w.asked(), ['list: 127.0.0.1:1080'])
  }
})

test('the reason for a missing list is read once the list has failed', LIMIT, async () => {
  const w = deadEnd()
  w.proxySetting = setTo('127.0.0.1:1080')
  w.answer = () => {
    w.proxySetting = setTo('', { proxyType: 'none' })
    return { error: 'NetworkError when attempting to fetch resource.', code: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }
  }
  await w.advance(50)
  await assert.rejects(w.message({ cmd: 'getRelays' }))
})
