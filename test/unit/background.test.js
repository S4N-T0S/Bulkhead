'use strict'
const test = require('node:test')
const assert = require('node:assert')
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

test('a container Firefox creates on a number that has an exit keeps the exit and starts on a Tor login of its own', LIMIT, async () => {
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
  const withMade = (/** @type {string[]} */ ...madeOn) => JSON.stringify([{ ...stored, madeOn }, ...held])

  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: 'Fresh' } })
  const now = { one: await sent(ID), two: await sent(ID, 'https://example.org/') }
  for (const k of /** @type {('one' | 'two')[]} */ (['one', 'two'])) {
    assert.deepEqual([now[k].slice(0, 3), now[k][4]], [old[k].slice(0, 3), false], k)
    assert.match(String(now[k][3]), /^[0-9a-f]{32,64}$/, k)
    assert.notEqual(now[k][3], old[k][3], k)
  }
  assert.deepEqual([await sent(OTHER), await sent(THIRD)], [old.other, old.third])
  assert.deepEqual([w.eval(`state.containers['${ID}'].exitIp`), w.eval(`seenFor.has('${ID}')`), w.eval(`state.containers['${ID}'].health`)], ['', false, 'up'])
  await w.advance(50)
  assert.equal(w.badges[4].title, 'On Tor, port 9050')
  assert.equal((await w.message({ cmd: 'getState' })).names[ID], 'Fresh')
  assert.deepEqual([kept(w), w.eval('state.removed.size'), Object.keys(w.eval('state.containers'))], [withMade(ID), 0, [ID, OTHER, THIRD]])

  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: THIRD, name: 'Third' } })
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: 'firefox-container-9', name: 'Nine' } })
  for (const odd of [undefined, {}, { contextualIdentity: null }, { contextualIdentity: {} }, { contextualIdentity: { cookieStoreId: 7 } }]) w.fire('identityCreated', odd)
  await w.advance(50)
  assert.deepEqual([await sent(THIRD), await sent(ID), kept(w)], [old.third, now.one, withMade(ID, THIRD)])
  const names = (await w.message({ cmd: 'getState' })).names
  assert.deepEqual([names[THIRD], 'firefox-container-9' in names], ['Third', false])
  assert.deepEqual(await w.route(w.request({ cookieStoreId: 'firefox-container-9' })), { type: 'direct' })

  // a refused exit keeps its address, since the title names it
  w.eval(`markHealth('${ID}', 'nottor', '', '198.51.100.77')`)
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: 'Fresh' } })
  await w.advance(50)
  assert.match(w.badges[4].title, /^Blocked: not a Tor exit\. The Tor Project does not list 198\.51\.100\.77 /)
  const shut = w.request()
  assert.deepEqual(w.gate({ ...shut, proxyInfo: w.via(await w.route(shut)) }), { cancel: true })

  // settings aren't read yet, so there's no login to forget
  const early = world({ containers: { [ID]: TOR } })
  early.fire('identityCreated', { contextualIdentity: { cookieStoreId: ID, name: 'Early' } })
  assert.deepEqual([early.eval('state.ready'), early.eval('torLogins.ids().length')], [false, 0])
  await early.advance(50)
  const d = early.request()
  const a = await early.route(d)
  assert.deepEqual([a[0].host, a[0].port, early.gate({ ...d, proxyInfo: early.via(a) }), early.eval('state.removed.size'), Object.keys(early.store.containers)], ['127.0.0.1', 9050, {}, 0, [ID]])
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

test('a certificate status request goes nowhere while a container is on Tor, unless No container has an exit', LIMIT, async () => {
  // as Firefox 142.0, 153.6.0esr and 160.0b2 show one to a proxy listener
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
  assert.deepEqual([...new Set(seen)], ['nowhere marked', 'nowhere', 'direct'])
  assert.deepEqual([w.eval('state.removed.size'), Object.keys(w.store.containers), meets(w, ID)], [0, [ID], RELAY.ip])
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
    // the mark stays if it's caught before the write, and is put back if after
    assert.deepEqual([[...new Set(met)], met.at(-1), await pressed], [when === 'waiting' ? ['nowhere marked'] : ['nowhere marked', 'nowhere'], 'nowhere marked', when === 'waiting' && event === 'identityCreated' ? MADE : NOT_THERE], `${when} ${event}`)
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
  assert.deepEqual([meets(w, CLOSED), meets(w, EIGHT), meets(w, 'firefox-container-9'), JSON.stringify(w.store)], ['nowhere', 'nowhere', EXIT.host, JSON.stringify({ ...JSON.parse(before), madeOn: [EIGHT] })])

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
const besideNote = w => kept({ ...w, store: { ...w.store, madeOn: undefined } })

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
        const said = when === 'written' || name === null ? NOT_THERE : what === 'no exit' ? MADE : name === 'Bank' ? CHANGED : NOT_THERE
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
        const said = name === null ? { ok: true } : when === 'waiting' ? MADE : NOT_THERE
        assert.deepEqual(await pressed, said, label)
        await w.advance(50)
        const next = world(JSON.parse(JSON.stringify(w.store)))
        next.answer = named
        await next.advance(50)
        assert.deepEqual([seen.includes('direct'), meets(w, CLOSED), meets(next, CLOSED)], name === null ? [false, 'nowhere', 'nowhere'] : [false, EXIT.host, EXIT.host], label)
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
  assert.deepEqual(await made.message({ ...press, gone: true, name: 'Deleted container' }, POPUP), MADE)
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
  for (const w of [back, made, quiet, mute]) assert.deepEqual([meets(w, CLOSED), w.store.containers[CLOSED]], [EXIT.host, ON_EXIT])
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
    assert.deepEqual([await first, (await second).ok], [msg.host ? NOT_THERE : MADE, false], msg.host || msg.cmd)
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
const HAD = { containers: { [SIX]: ON_EXIT, [OTHER]: ON_EXIT }, customExits: [EXIT, SPARE] }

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
/** @param {any} w @param {Record<string, string>} list @param {string} [id] */
const make = async (w, list, id = SIX) => {
  list[id] = 'New'
  w.fire('identityCreated', { contextualIdentity: { cookieStoreId: id, name: 'New' } })
  await w.advance(50)
}
/** @param {any} w @param {Record<string, string>} list @param {string} [id] */
const drop = async (w, list, id = SIX) => {
  delete list[id]
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: id, name: 'New' } })
  await w.advance(50)
}
const takeOffNew = { cmd: 'unassign', cookieStoreId: SIX, gone: false, name: 'New' }
const changeNew = { cmd: 'assign', cookieStoreId: SIX, host: `custom:${SPARE.id}`, name: 'New' }
const allowNew = { cmd: 'allowBare', cookieStoreId: SIX, name: 'New' }

for (const reloaded of [false, true]) {
  const after = reloaded ? ', also once Bulkhead has reloaded' : ''

  test(`no press on a container made on the number of one Firefox failed to list reaches the old one${after}`, LIMIT, async () => {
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
      assert.deepEqual([w.store.containers, meets(w, SIX)], [HAD.containers, EXIT.host], what)
      const next = await session(w.store, { [ID]: 'Personal', [OTHER]: 'Work', [SIX]: 'Old' })
      assert.deepEqual([meets(next, SIX), meets(next, OTHER), out], [EXIT.host, EXIT.host, MADE], what)
    }
  })

  test(`deleting a container made on the number of one Firefox failed to list leaves the old one its exit${after}`, LIMIT, async () => {
    /** @type {Record<string, string>} */
    const list = { [ID]: 'Personal' }
    let w = await session(HAD, list)
    await make(w, list)
    if (reloaded) w = await session(w.store, list, false)
    await drop(w, list)
    assert.deepEqual([w.store.containers, meets(w, SIX)], [HAD.containers, EXIT.host])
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
  assert.deepEqual([w.store.madeOn, await w.message(takeOffNew, SETTINGS)], [[SIX], MADE])

  const next = await session(w.store, list)
  assert.deepEqual([next.store.madeOn, await next.message(changeNew, SETTINGS), meets(next, SIX)], [[], { ok: true }, SPARE.host])
  assert.deepEqual([await next.message(takeOffNew, SETTINGS), meets(next, SIX)], [{ ok: true }, 'direct'])

  const late = await session(w.store, list, false)
  assert.deepEqual(await late.message(takeOffNew, SETTINGS), MADE)
  late.fire('startup')
  await late.advance(50)
  assert.deepEqual([late.store.madeOn, await late.message(takeOffNew, SETTINGS)], [[], { ok: true }])
})

test('a container made before the first read counts only if its number has an exit, and one deleted again by then changes nothing', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = { [SIX]: 'New', [CLOSED]: 'New' }
  const both = world(HAD)
  both.ctx.browser.contextualIdentities.query = async () => Object.entries(list).map(([cookieStoreId, name]) => ({ cookieStoreId, name }))
  for (const id of [SIX, CLOSED]) both.fire('identityCreated', { contextualIdentity: { cookieStoreId: id, name: 'New' } })
  both.fire('startup')
  await both.advance(50)
  assert.deepEqual([both.store.madeOn, await both.message(takeOffNew, SETTINGS)], [[SIX], MADE])
  // this id had no exit before, so nothing is kept for it
  const fresh = { cookieStoreId: CLOSED }
  assert.deepEqual([await both.message({ ...changeNew, ...fresh, host: `custom:${EXIT.id}` }, SETTINGS), meets(both, CLOSED)], [{ ok: true }, EXIT.host])
  assert.deepEqual([await both.message({ ...changeNew, ...fresh }, SETTINGS), meets(both, CLOSED)], [{ ok: true }, SPARE.host])
  assert.deepEqual([await both.message({ ...takeOffNew, ...fresh }, SETTINGS), meets(both, CLOSED)], [{ ok: true }, 'direct'])

  const brief = world(HAD)
  for (const event of ['identityCreated', 'identityRemoved']) brief.fire(event, { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
  await brief.advance(50)
  assert.deepEqual([brief.store.containers, meets(brief, SIX)], [HAD.containers, EXIT.host])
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
  assert.deepEqual([await other.message(allowNew, SETTINGS), meets(other, SIX)], [MADE, 'nowhere'])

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
    assert.deepEqual([await w.message(msg, SETTINGS), w.store.containers, meets(w, SIX)], [MADE, HAD.containers, EXIT.host], JSON.stringify(msg))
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
  assert.deepEqual(['madeOn' in w.store, await w.message(takeOffNew, SETTINGS), await w.message(changeNew, SETTINGS)], [false, MADE, MADE])
  await drop(w, list)
  assert.deepEqual(w.store.containers, HAD.containers)
})

test('only Settings is told which numbers were used again', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = {}
  const w = await session(HAD, list)
  assert.deepEqual((await w.message({ cmd: 'getState' }, SETTINGS)).made, [])
  await make(w, list)
  assert.deepEqual((await w.message({ cmd: 'getState' }, SETTINGS)).made, [SIX])
  w.tabs = [{ id: 4, cookieStoreId: SIX, url: 'https://example.com/' }]
  assert.deepEqual((await w.message({ cmd: 'getState', tabId: 4 }, POPUP)).made, [])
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

test('a container given its first exit before the first good read can change it, and one on a blocked number cannot', LIMIT, async () => {
  for (const [containers, out, meet] of /** @type {[object, object, string][]} */ ([[{}, { ok: true }, SPARE.host], [{ [SIX]: MARK }, MADE, EXIT.host]])) {
    const w = world({ ...HAD, containers })
    w.ctx.browser.contextualIdentities.query = async () => [{ cookieStoreId: SIX, name: 'New' }]
    w.failReads = 1
    await w.advance(50)
    w.fire('identityCreated', { contextualIdentity: { cookieStoreId: SIX, name: 'New' } })
    assert.deepEqual([w.eval('state.ready'), await w.message({ ...changeNew, host: `custom:${EXIT.id}` }, SETTINGS)], [false, { ok: true }])
    await w.advance(5000)
    assert.deepEqual([await w.message(changeNew, SETTINGS), meets(w, SIX)], [out, meet])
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
  assert.deepEqual([await w.message(takeOffNew, SETTINGS), w.store.madeOn], [{ ok: true }, []])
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
  assert.deepEqual(await next.message(takeOffNew, SETTINGS), MADE)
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

test('an exit that a container on a used number holds is refused with the restart first', LIMIT, async () => {
  /** @type {Record<string, string>} */
  const list = { [OTHER]: 'Work' }
  const w = await session(HAD, list)
  w.ctx.browser.contextualIdentities.get = async (/** @type {string} */ id) => {
    if (!list[id]) throw new Error(`Invalid contextual identity: ${id}`)
    return { cookieStoreId: id, name: list[id] }
  }
  const refused = async () => (await w.message({ cmd: 'customDelete', id: EXIT.id }, SETTINGS)).error
  await make(w, list)
  assert.equal(await refused(), 'New and Work use this exit. Restart Firefox, then move them to another exit.')
  await drop(w, list)
  // the picker shows these names
  assert.equal((await w.message({ cmd: 'getState' }, SETTINGS)).names[SIX], fmt.GONE.name)
  assert.equal(await refused(), 'Work and a deleted container use this exit. Restart Firefox, then move Work to another exit and remove the deleted container\'s exit in the table above.')
})
