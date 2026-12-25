'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { world } = require('./world.js')

const ID = 'firefox-container-1'
const OTHER = 'firefox-container-2'
const RELAY = { ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001', city: '', country: '', cc: '' }
const RELAY2 = { ...RELAY, ip: '10.124.0.21', host: 'se-sto-wg-001', socksHost: 'se-sto-wg-socks5-001' }

// a promise of the background's that never settles has to fail its test, not hold the run
const LIMIT = { timeout: 30_000 }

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
  const sizes = () => w.eval('[routedAt.size, 0, notesFloor]')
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
    for (let i = 0; i < MOST / 4; i++) w.route(w.request({ type: 'websocket', cookieStoreId: i % 3 ? ID : OTHER }))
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

test('whatever is routed, gated, ended and routed again, a route nobody judged is noted or under the number', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2 } })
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
  const holds = w.eval('(ids) => ids.filter(id => !(routedAt.has(id) || Number(id) <= notesFloor))')
  let floor = 0
  let dropped = false
  for (let step = 1; step <= 160000; step++) {
    const r = rnd()
    if (r < 0.62 || live.length < 50) {
      const d = w.request({ type: 'image', cookieStoreId: rnd() < 0.5 ? ID : OTHER })
      if (rnd() < 0.02) d.requestId = String(Number(d.requestId) - 1 - Math.floor(rnd() * 60))
      if (waiting.has(d.requestId) || live.some(x => x.requestId === d.requestId)) continue
      w.route(d)
      waiting.set(d.requestId, d)
      if (rnd() < 0.3) live.push(d)
    } else {
      const at = Math.floor(rnd() * live.length)
      const d = live[at]
      if (r < 0.8) {
        w.gate({ ...d, proxyInfo: { type: 'socks', host: d.cookieStoreId === ID ? RELAY.ip : RELAY2.ip, port: 1080, proxyDNS: true, username: null, connectionIsolationKey: d.cookieStoreId } })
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
      const [routed, now] = w.eval('[routedAt.size, notesFloor]')
      assert.ok(routed <= MOST, String(routed))
      assert.ok(now >= floor, `${now} ${floor}`)
      floor = now
      dropped ||= now > 0
      assert.deepEqual(holds([...waiting.keys()]), [], String(step))
    }
  }
  assert.ok(dropped && Number.isFinite(floor))
  let asked = 0
  for (const d of waiting.values()) {
    if (asked++ % 7) continue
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

const TUNNEL = { ip: '10.64.0.1', port: 1080, host: 'mullvad-direct', socksHost: '', city: '', country: '', cc: '' }
/** @param {unknown} a @returns {boolean} */
const nowhere = a => Array.isArray(a) && a.length === 2 && a[0].host === 'bulkhead.invalid' && a[1] === null

test('a container Firefox reports removed is blocked for the rest of the session, and its id is nobody\'s to go direct on', LIMIT, async () => {
  const THIRD = 'firefox-container-3'
  const w = world({ containers: { [ID]: RELAY, [OTHER]: RELAY2, [THIRD]: TUNNEL, 'firefox-default': TUNNEL, 'firefox-private': RELAY2 } })
  w.answer = named
  w.tabs = [{ id: 4, cookieStoreId: ID, url: 'https://example.com/' }, { id: 5, cookieStoreId: OTHER, url: 'https://example.org/' }]
  await w.advance(50)
  const judged = (/** @type {object} */ over = {}) => {
    const d = w.request(over)
    const a = w.route(d)
    return [nowhere(a) ? 'nowhere' : Array.isArray(a) ? a[0].host : a === null ? 'null' : a.type, w.gate({ ...d, proxyInfo: w.via(a) }).cancel === true]
  }
  const others = () => [judged({ cookieStoreId: OTHER }), judged({ cookieStoreId: THIRD }), judged({ cookieStoreId: 'firefox-default', tabId: 6 }), judged({ cookieStoreId: 'firefox-private', tabId: 7 })]
  const AS_SET = [[RELAY2.ip, false], [TUNNEL.ip, false], [TUNNEL.ip, false], [RELAY2.ip, false]]
  assert.deepEqual(judged(), [RELAY.ip, false])
  assert.deepEqual(others(), AS_SET)
  const under = w.request({ type: 'xmlhttprequest' })
  const underVia = w.via(w.route(under))
  const beacon = w.request({ type: 'beacon' })
  assert.deepEqual(w.gate({ ...beacon, proxyInfo: w.via(w.route(beacon)) }), {})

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
  assert.deepEqual(Object.keys(w.store.containers), [OTHER, THIRD, 'firefox-default', 'firefox-private'])
  assert.equal(w.eval(`'${ID}' in state.containers || names.has('${ID}')`), false)
  stopped()
  assert.deepEqual(others(), AS_SET)
  const st = await w.message({ cmd: 'getState' })
  assert.ok(!JSON.stringify({ ...st, blockLog: [] }).includes(ID))
  const before = JSON.stringify(w.store)
  assert.deepEqual(await w.message({ cmd: 'assign', cookieStoreId: ID, host: 'mullvad-direct' }), { ok: false, error: 'bad assignment' })
  assert.equal(JSON.stringify(w.store), before)
  await w.advance(20)
  assert.equal(w.badges[4].text, '!')
  assert.match(w.badges[4].title, /^Blocked/)
  assert.ok(!w.badges[5].title.includes('elsewhere'), w.badges[5].title)
  await w.advance(24 * 60 * 60 * 1000)
  stopped()
  await w.set({ containers: { ...w.store.containers, [ID]: RELAY } })
  stopped()
  await w.advance(50)
  stopped()
  assert.equal(w.eval(`'${ID}' in state.containers`), false)
  assert.ok(!(ID in w.store.containers))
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
  assert.ok(!(ID in w.store.containers))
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
})

test('the last container removed gives the WebRTC setting back as before, and stays blocked', LIMIT, async () => {
  const w = world({ containers: { [ID]: RELAY } })
  w.answer = named
  await w.advance(50)
  assert.deepEqual(w.webrtc, { value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' })
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: ID } })
  await w.advance(50)
  assert.deepEqual(w.webrtc, { value: 'default', levelOfControl: 'controllable_by_this_extension' })
  assert.deepEqual(w.store.containers, {})
  const d = w.request()
  assert.ok(nowhere(w.route(d)))
  assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true })
  assert.ok(nowhere(w.route(w.request({ type: 'speculative' }))))
  assert.deepEqual(w.route(w.request({ type: 'speculative', cookieStoreId: OTHER })), { type: 'direct' })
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
    assert.deepEqual(Object.keys(w.store.containers), [OTHER], String(failing))
    assert.equal(w.eval('Object.keys(state.containers).join()'), OTHER)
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
  assert.deepEqual(Object.keys(w.store.containers), [OTHER])
  assert.deepEqual(Object.keys((await w.message({ cmd: 'getState' })).containers), [OTHER])
  w.store.containers['firefox-container-3'] = RELAY
  w.fire('identityRemoved', { contextualIdentity: { cookieStoreId: 'firefox-container-3' } })
  await w.advance(50)
  assert.deepEqual(Object.keys(w.store.containers), [OTHER, 'firefox-container-3'])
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
  assert.deepEqual(Object.keys(w.store.containers), [OTHER])
  const d = w.request()
  assert.ok(nowhere(await w.route(d)))
  assert.deepEqual(w.gate({ ...d, proxyInfo: null }), { cancel: true })
})
