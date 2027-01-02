'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { decide, configOf, refusesStatus, exitState, gateState, torLock, webrtcLocked, prefetchOff, opensWith, startingHealth, OPENS, OPEN_REASONS, ours, issuedFor, ownLook, refusesRoute, refusesPreconnect, limitsWebRTC, refusesPreview, refusesThumbnail, refusesPasskeyLookup, removedHold, routedNowhere, UNROUTABLE_HOST, isLoopbackUrl, neverProxied, probeTraversed, routedThrough, usableProxy, R, PROBE_MARKER, TOR_USERNAME } = require('../../src/decide.js')

// written out here, since read from the code these tests would follow
// whatever it came to ask
const MULLVAD_CHECK = 'https://am.i.mullvad.net/json'
const CHECK_ADDRESSES = [
  MULLVAD_CHECK,
  'https://check.torproject.org/api/ip',
  'https://detectportal.firefox.com/success.txt',
  'https://myip.wtf/json',
  'https://ident.me/json',
  'https://api64.ipify.org/?format=json',
  'https://check.example/ip?key=1',
  'http://2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion/'
]
const TOKEN = 'c0ffee00c0ffee00c0ffee00c0ffee00'
const LOOK_AT = 'http://127.0.0.1:9050/'
const PROBE = `${MULLVAD_CHECK}#bkh_probe=${TOKEN}`
const SELF = 'moz-extension://0b9d0c2e-7f5a-4c1d-9a55-3f0f6f2b8e11/_generated_background_page.html'
const OURS = { tabId: -1, originUrl: SELF, documentUrl: SELF }
const WEB = 'https://example.com/page'
const SETTINGS = SELF.replace('_generated_background_page.html', 'options/options.html')
const OTHER_EXTENSION = 'moz-extension://5a1c7e90-1111-4222-8333-444455556666/_generated_background_page.html'
const NOT_OURS = {
  'a web page': { tabId: 3, originUrl: WEB, documentUrl: WEB },
  'a web page with no tab': { tabId: -1, originUrl: WEB, documentUrl: WEB },
  'the settings page': { tabId: 3, originUrl: SETTINGS, documentUrl: SETTINGS },
  'the settings page with no tab': { tabId: -1, originUrl: SETTINGS, documentUrl: SETTINGS },
  'another extension': { tabId: -1, originUrl: OTHER_EXTENSION, documentUrl: OTHER_EXTENSION },
  'a copy of the background page in a tab': { tabId: 3, originUrl: SELF, documentUrl: SELF },
  'a copy opened with a fragment': { tabId: -1, originUrl: `${SELF}#x`, documentUrl: `${SELF}#x` },
  'our origin, another document': { tabId: -1, originUrl: SELF, documentUrl: WEB },
  'our document, another origin': { tabId: -1, originUrl: WEB, documentUrl: SELF },
  'no origin': { tabId: -1, originUrl: undefined, documentUrl: SELF },
  'no document': { tabId: -1, originUrl: SELF, documentUrl: undefined },
  'no tab id': { tabId: undefined, originUrl: SELF, documentUrl: SELF },
  'tab id 0': { tabId: 0, originUrl: SELF, documentUrl: SELF },
  'tab id as a string': { tabId: '-1', originUrl: SELF, documentUrl: SELF },
  'nothing at all': { tabId: undefined, originUrl: undefined, documentUrl: undefined }
}

const UP = { provider: 'mullvad', check: 'mullvad', ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001', health: 'up' }
const DOWN = { ...UP, health: 'down' }
const UNKNOWN = { ...UP, health: 'unknown' }
const MISROUTED = { ...UP, health: 'misrouted' }
const TAKEN = { ...UP, health: 'taken' }
const CUSTOM_UP = { provider: 'custom', check: 'mullvad', ip: '127.0.0.1', port: 1080, host: 'custom:ab12cd34ef56', socksHost: '', custom: true, label: 'ssh box', health: 'up' }
const CUSTOM_DOWN = { ...CUSTOM_UP, health: 'down' }
const TUNNEL_UP = { provider: 'mullvad', check: 'mullvad', ip: '10.64.0.1', port: 1080, host: 'mullvad-direct', socksHost: '', health: 'up' }
const TUNNEL_UNKNOWN = { ...TUNNEL_UP, health: 'unknown' }
// what Firefox reports for a request on UP's exit as the router built it,
// and on someone else's
// the login name tor takes, written out so the tests do not follow the code
const TOR_USER = '<torS0X>0'
/** @param {{ ip: string, port: number, provider?: string }} c @param {string} [id] */
const routeOf = (c, id = 'firefox-container-1') => ({ type: 'socks', host: c.ip, port: c.port, proxyDNS: true, connectionIsolationKey: id, ...(c.provider === 'tor' ? { username: TOR_USER } : {}) })
const ROUTE = routeOf(UP)
const FOREIGN = { type: 'socks', host: '127.0.0.1', port: 9050, proxyDNS: true }
// where the router sends what it refuses
const NOWHERE = { type: 'socks', host: UNROUTABLE_HOST, port: 1, proxyDNS: true }

/** @param {string} [url] @param {object} [over] */
const issued = (url = MULLVAD_CHECK, over = {}) => new Map([[TOKEN, { kind: 'check', url, id: 'firefox-container-1', ...over }]])

function st (over = {}) {
  return {
    ready: true,
    strict: true,
    containers: { 'firefox-container-1': UP },
    locks: { webrtc: true, prefetch: true },
    issued: issued(),
    self: SELF,
    ...over
  }
}

function rq (over = {}) {
  return {
    url: 'https://example.com/',
    cookieStoreId: 'firefox-container-1',
    type: 'main_frame',
    proxyInfo: ROUTE,
    ...over
  }
}

const verdict = (s, r) => decide(s, r).verdict
const reason = (s, r) => decide(s, r).reason

const probeReq = (over = {}) => rq({ url: PROBE, cookieStoreId: 'firefox-default', type: 'xmlhttprequest', ...OURS, ...over })

test('the check passes even when the container is down', () => {
  const s = st({ containers: { 'firefox-container-1': DOWN } })
  assert.equal(verdict(s, probeReq()), 'allow')
  assert.equal(reason(s, probeReq()), R.PROBE)
})

test('the check passes before hydration', () => {
  const s = st({ ready: false })
  assert.deepEqual(decide(s, probeReq()), { verdict: 'allow', reason: R.PROBE })
})

test('a check off its own route is stopped, not let through', () => {
  // routed by token rather than by container, so another proxy that grabs
  // tab-less requests would otherwise carry, or strip, the check itself
  const s = st({ containers: { 'firefox-container-1': DOWN } })
  for (const proxyInfo of [FOREIGN, null, undefined, { type: 'direct' }, { ...ROUTE, connectionIsolationKey: 'firefox-default' }, { ...ROUTE, proxyDNS: false }]) {
    assert.deepEqual(decide(s, probeReq({ proxyInfo })), { verdict: 'block', reason: R.REROUTED }, JSON.stringify(proxyInfo))
  }
  for (const id of ['firefox-container-9', undefined, null, '', '__proto__', 'constructor', ['firefox-container-1']]) {
    assert.deepEqual(decide(st({ issued: issued(MULLVAD_CHECK, { id }) }), probeReq()), { verdict: 'block', reason: R.REROUTED }, String(id))
  }
  assert.deepEqual(decide(st({ containers: {} }), probeReq()), { verdict: 'block', reason: R.REROUTED })
})

test('a token that was never issued is not a check', () => {
  const forged = `${MULLVAD_CHECK}#bkh_probe=${'d'.repeat(32)}`
  const down = st({ containers: { 'firefox-container-1': DOWN } })
  assert.deepEqual(decide(down, rq({ url: forged })), { verdict: 'block', reason: R.PROXY_DOWN })
  assert.deepEqual(decide(st(), rq({ url: forged })), { verdict: 'allow', reason: R.OK })
  assert.deepEqual(decide(st(), rq({ url: forged, proxyInfo: FOREIGN })), { verdict: 'block', reason: R.REROUTED })
  for (const strict of [true, false]) {
    const none = st({ strict, containers: {}, issued: new Map() })
    for (const url of [forged, `https://example.com/#bkh_probe=${'d'.repeat(32)}`, `https://example.com/?bkh_probe=${'d'.repeat(32)}`]) {
      assert.deepEqual(decide(none, rq({ url, cookieStoreId: 'firefox-default' })), { verdict: 'allow', reason: R.UNMANAGED }, url)
      assert.deepEqual(decide(none, rq({ url, cookieStoreId: undefined })), { verdict: strict ? 'block' : 'allow', reason: R.UNATTRIBUTED }, url)
    }
  }
})

test('a live token aimed anywhere but its own address is stopped', () => {
  const s = st({ containers: { 'firefox-container-1': DOWN } })
  for (const url of [
    'https://evil.test/json',
    'https://am.i.mullvad.net/jsonextra',
    'https://am.i.mullvad.net/json/',
    'https://am.i.mullvad.net/json/../secret',
    'https://am.i.mullvad.net/json?x=1',
    'https://am.i.mullvad.net/json?',
    'https://am.i.mullvad.net/',
    'https://am.i.mullvad.net.evil.test/json',
    'https://evil.test@am.i.mullvad.net.evil.test/json',
    'https://AM.I.MULLVAD.NET/json',
    'http://am.i.mullvad.net/json',
    'https://am.i.mullvad.net:8443/json',
    'https://am.i.mullvad.net:443/json',
    'https://myip.wtf/json',
    'http://127.0.0.1:9050/'
  ]) {
    for (const who of [OURS, ...Object.values(NOT_OURS)]) {
      for (const ready of [true, false]) {
        const out = decide({ ...s, ready }, probeReq({ url: `${url}#bkh_probe=${TOKEN}`, ...who }))
        assert.deepEqual(out, { verdict: 'block', reason: R.REROUTED }, `${url} ${JSON.stringify(who)}`)
      }
    }
  }
})

test('bkh_probe in a query or a path is no token', () => {
  const s = st({ containers: { 'firefox-container-1': DOWN } })
  const lax = st({ strict: false, containers: {} })
  for (const url of [
    `${MULLVAD_CHECK}?bkh_probe=${TOKEN}`,
    `${MULLVAD_CHECK}?x=1&bkh_probe=${TOKEN}`,
    `https://am.i.mullvad.net/bkh_probe=${TOKEN}`,
    `https://am.i.mullvad.net/json;bkh_probe=${TOKEN}`,
    `${MULLVAD_CHECK}#x&bkh_probe=${TOKEN}`,
    `${MULLVAD_CHECK}#bkh_probe=${TOKEN}&x=1`,
    `${MULLVAD_CHECK}#bkh_probe=${TOKEN}#bkh_probe=${TOKEN}`,
    `${MULLVAD_CHECK}#?bkh_probe=${TOKEN}`,
    `${MULLVAD_CHECK}#bkh_probe=${TOKEN.toUpperCase()}`,
    `${MULLVAD_CHECK}#bkh_probe=${TOKEN} `,
    `${MULLVAD_CHECK}#BKH_PROBE=${TOKEN}`,
    `${MULLVAD_CHECK}#bkh_probe=${TOKEN.slice(0, 15)}`,
    `${MULLVAD_CHECK}#bkh_probe=`,
    `${MULLVAD_CHECK}#${TOKEN}`
  ]) {
    assert.equal(issuedFor(s.issued, url), null, url)
    assert.deepEqual(decide(s, rq({ url })), { verdict: 'block', reason: R.PROXY_DOWN }, url)
    assert.deepEqual(decide(lax, rq({ url, cookieStoreId: 'firefox-default' })), { verdict: 'allow', reason: R.UNMANAGED }, url)
    assert.equal(verdict(s, probeReq({ url })), 'block', url)
    assert.notEqual(reason(st(), probeReq({ url })), R.PROBE, url)
  }
})

test('issuedFor reads the token behind the # and compares the whole address', () => {
  const map = issued('https://api64.ipify.org/?format=json')
  const entry = map.get(TOKEN)
  assert.deepEqual(issuedFor(map, `https://api64.ipify.org/?format=json#bkh_probe=${TOKEN}`), { token: TOKEN, entry, exact: true })
  for (const url of ['https://api64.ipify.org/', 'https://api64.ipify.org/?format=json&x=1', 'https://api64.ipify.org/?format=xml', 'https://api.ipify.org/?format=json', 'https://api64.ipify.org/x?format=json']) {
    assert.deepEqual(issuedFor(map, `${url}#bkh_probe=${TOKEN}`), { token: TOKEN, entry, exact: false }, url)
  }
  for (const n of [16, 32, 64]) {
    const t = 'a'.repeat(n)
    assert.equal(issuedFor(new Map([[t, entry]]), `${entry.url}#bkh_probe=${t}`).exact, true, String(n))
  }
  for (const n of [0, 1, 15, 65, 128]) {
    const t = 'a'.repeat(n)
    assert.equal(issuedFor(new Map([[t, entry]]), `${entry.url}#bkh_probe=${t}`), null, String(n))
  }
  assert.equal(issuedFor(map, `${entry.url}#bkh_probe=${'d'.repeat(32)}`), null)
  assert.equal(issuedFor(map, entry.url), null)
  for (const url of [undefined, null, 7, {}, '', '#', `#bkh_probe=${TOKEN}x`]) assert.equal(issuedFor(map, url), null, String(url))
  for (const none of [undefined, null, {}, new Set([TOKEN]), { [TOKEN]: entry }]) assert.equal(issuedFor(none, `${entry.url}#bkh_probe=${TOKEN}`), null)
  assert.equal(issuedFor(new Map([[TOKEN, undefined]]), `${entry.url}#bkh_probe=${TOKEN}`), null)
  assert.equal(issuedFor(new Map([[TOKEN, 'https://x/']]), `${entry.url}#bkh_probe=${TOKEN}`), null)
  assert.equal(PROBE_MARKER, 'bkh_probe')
})

test('a fragment token opens its own address only', () => {
  const variants = (/** @type {string} */ address) => {
    const u = new URL(address)
    return [
      `${address}${u.search ? '&' : '?'}x=1`,
      `${u.origin}${u.pathname}x${u.search}`,
      `${u.origin}/other${u.search}`,
      `${u.protocol}//${u.hostname}:8443${u.pathname}${u.search}`,
      `${u.protocol === 'https:' ? 'http:' : 'https:'}//${u.host}${u.pathname}${u.search}`,
      `${u.protocol}//${u.host}.evil.test${u.pathname}${u.search}`,
      `${u.origin}${u.pathname}`
    ].filter(v => v !== address)
  }
  for (const address of CHECK_ADDRESSES) {
    for (const c of [DOWN, CUSTOM_DOWN, { ...CUSTOM_UP, check: 'wtfismyip', health: 'checkfail' }]) {
      const s = st({ containers: { 'firefox-container-1': c, 'firefox-container-2': UP }, issued: issued(address) })
      const own = routeOf(c)
      const ask = (/** @type {string} */ url, over = {}) => decide(s, probeReq({ url: `${url}#bkh_probe=${TOKEN}`, proxyInfo: own, ...over }))
      assert.deepEqual(ask(address), { verdict: 'allow', reason: R.PROBE }, address)
      for (const other of [...CHECK_ADDRESSES.filter(a => a !== address), ...variants(address)]) {
        assert.deepEqual(ask(other), { verdict: 'block', reason: R.REROUTED }, `${address} token on ${other}`)
      }
      for (const proxyInfo of [routeOf(UP, 'firefox-container-2'), routeOf(c, 'firefox-container-2'), routeOf(c, 'firefox-default'), FOREIGN, NOWHERE, null, { ...own, proxyDNS: false }, { ...own, type: 'http' }, { ...own, port: own.port + 1 }]) {
        assert.deepEqual(ask(address, { proxyInfo }), { verdict: 'block', reason: R.REROUTED }, `${address} via ${JSON.stringify(proxyInfo)}`)
      }
      for (const cookieStoreId of ['firefox-default', 'firefox-container-1', 'firefox-container-2', undefined]) {
        assert.deepEqual(ask(address, { cookieStoreId }), { verdict: 'allow', reason: R.PROBE }, String(cookieStoreId))
      }
    }
    const gone = st({ containers: { 'firefox-container-2': UP }, issued: issued(address) })
    assert.deepEqual(decide(gone, probeReq({ url: `${address}#bkh_probe=${TOKEN}`, proxyInfo: routeOf(UP, 'firefox-container-2') })), { verdict: 'block', reason: R.REROUTED }, address)
  }
})

test('a token is nothing without our own page', () => {
  assert.equal(ours(st(), OURS), true)
  for (const [name, who] of Object.entries(NOT_OURS)) assert.equal(ours(st(), who), false, name)
  for (const self of [undefined, null, '', 7, {}]) {
    assert.equal(ours(st({ self }), OURS), false, String(self))
    assert.equal(ours(st({ self }), { tabId: -1, originUrl: self, documentUrl: self }), false, String(self))
  }
  for (const address of [MULLVAD_CHECK, 'https://myip.wtf/json']) {
    for (const [name, who] of Object.entries(NOT_OURS)) {
      for (const c of [UP, DOWN, UNKNOWN]) {
        for (const ready of [true, false]) {
          for (const strict of [true, false]) {
            const s = st({ ready, strict, containers: { 'firefox-container-1': c }, issued: issued(address) })
            for (const cookieStoreId of ['firefox-default', 'firefox-container-1', 'firefox-container-2', undefined]) {
              const req = probeReq({ url: `${address}#bkh_probe=${TOKEN}`, cookieStoreId, ...who })
              assert.deepEqual(decide(s, req), { verdict: 'block', reason: R.REROUTED }, `${name} ${address}`)
              const used = { ...s, issued: issued(address, { used: true }) }
              const out = decide(used, req)
              assert.notEqual(out.reason, R.PROBE, `${name} ${address} used`)
              assert.deepEqual(out, decide({ ...s, issued: new Map() }, req), `${name} ${address} used`)
            }
          }
        }
      }
    }
  }
})

test('a used token opens nothing', () => {
  for (const c of [UP, DOWN]) {
    const s = st({ containers: { 'firefox-container-1': c }, issued: issued(MULLVAD_CHECK, { used: true }) })
    assert.deepEqual(decide(s, probeReq()), { verdict: 'block', reason: R.REROUTED })
    assert.equal(verdict({ ...s, ready: false }, probeReq()), 'block')
  }
  for (const used of [false, undefined, null, 0, '']) {
    assert.equal(reason(st({ issued: issued(MULLVAD_CHECK, { used }) }), probeReq()), R.PROBE, String(used))
  }
  for (const used of [true, 1, 'yes', {}]) {
    assert.equal(verdict(st({ issued: issued(MULLVAD_CHECK, { used }) }), probeReq()), 'block', String(used))
  }
  for (const kind of [undefined, 'look', 'CHECK', '', ['check']]) {
    assert.equal(verdict(st({ containers: { 'firefox-container-1': DOWN }, issued: issued(MULLVAD_CHECK, { kind }) }), probeReq()), 'block', String(kind))
  }
})

/** @param {object} [over] */
const looking = (over = {}) => new Map([[TOKEN, { kind: 'look', url: LOOK_AT, ...over }]])
const LOOK = `${LOOK_AT}#bkh_probe=${TOKEN}`
const lookReq = (over = {}) => rq({ url: LOOK, cookieStoreId: 'firefox-default', type: 'xmlhttprequest', proxyInfo: null, ...OURS, ...over })
const TOR_LOCAL = { provider: 'tor', check: 'local', ip: '127.0.0.1', port: 9050, host: 'tor:tor', socksHost: '', health: 'unchecked' }

test('the look passes bare, once, to its port only', () => {
  for (const containers of [{}, { 'firefox-default': UP }, { 'firefox-default': DOWN }, { 'firefox-default': UNKNOWN }, { 'firefox-default': { ...UP, ip: '', port: 0 } }, { 'firefox-container-1': TOR_LOCAL }]) {
    for (const strict of [true, false]) {
      for (const allowLocal of [true, false]) {
        const s = st({ strict, allowLocal, containers, issued: looking() })
        assert.deepEqual(decide(s, lookReq()), { verdict: 'allow', reason: R.LOOK }, JSON.stringify(containers))
        assert.deepEqual(decide(s, lookReq({ proxyInfo: undefined })), { verdict: 'allow', reason: R.LOOK })
        for (const proxyInfo of [FOREIGN, ROUTE, routeOf(TOR_LOCAL), NOWHERE, { type: 'direct' }, {}]) {
          assert.deepEqual(decide(s, lookReq({ proxyInfo })), { verdict: 'block', reason: R.REROUTED }, JSON.stringify(proxyInfo))
        }
        for (const url of ['http://127.0.0.1:9150/', 'http://127.0.0.1/', 'http://localhost:9050/', 'http://127.0.0.2:9050/', 'http://[::1]:9050/', 'https://127.0.0.1:9050/', 'http://127.0.0.1:9050/x', 'http://127.0.0.1:9050/?x', 'http://127.0.0.1:9050', 'http://127.0.0.1.example:9050/', 'https://example.com/']) {
          assert.deepEqual(decide(s, lookReq({ url: `${url}#bkh_probe=${TOKEN}` })), { verdict: 'block', reason: R.REROUTED }, url)
        }
        for (const [name, who] of Object.entries(NOT_OURS)) {
          assert.deepEqual(decide(s, lookReq(who)), { verdict: 'block', reason: R.REROUTED }, name)
        }
        assert.deepEqual(decide({ ...s, ready: false }, lookReq()), { verdict: 'block', reason: R.NOT_READY })
        for (const used of [true, 1, 'yes']) {
          assert.deepEqual(decide({ ...s, issued: looking({ used }) }, lookReq()), { verdict: 'block', reason: R.REROUTED }, String(used))
        }
      }
    }
  }
  for (const url of ['http://localhost:9050/', 'http://[::1]:9050/', 'http://127.0.0.2:9050/', 'https://127.0.0.1:9050/', 'http://127.0.0.1:9050/x', 'http://127.0.0.1:99999/', 'https://example.com/', 'http://example.com/', '']) {
    const s = st({ containers: {}, issued: looking({ url }) })
    assert.equal(verdict(s, lookReq({ url: `${url}#bkh_probe=${TOKEN}` })), 'block', url)
    assert.equal(ownLook(s, lookReq({ url: `${url}#bkh_probe=${TOKEN}` })), false, url)
  }
  // port 80 has no port in its address
  const eighty = st({ containers: {}, issued: looking({ url: 'http://127.0.0.1/' }) })
  assert.deepEqual(decide(eighty, lookReq({ url: `http://127.0.0.1/#bkh_probe=${TOKEN}` })), { verdict: 'allow', reason: R.LOOK })
  assert.equal(reason(st({ containers: {}, issued: issued(LOOK_AT) }), lookReq()), R.REROUTED)
  assert.equal(reason(st({ issued: looking({ url: MULLVAD_CHECK, id: 'firefox-container-1' }) }), probeReq()), R.REROUTED)
})

test('the router and the gate agree on what a look is', () => {
  const s = st({ containers: {}, issued: looking() })
  assert.equal(ownLook(s, lookReq()), true)
  assert.equal(ownLook(st({ containers: {}, issued: looking({ used: true }) }), lookReq()), true)
  assert.equal(ownLook(s, lookReq({ proxyInfo: FOREIGN })), true)
  for (const [name, who] of Object.entries(NOT_OURS)) assert.equal(ownLook(s, lookReq(who)), false, name)
  for (const url of [LOOK_AT, `${LOOK_AT}#bkh_probe=${'d'.repeat(32)}`, `http://127.0.0.1:9150/#bkh_probe=${TOKEN}`, `${LOOK_AT}?bkh_probe=${TOKEN}`, undefined, 7]) {
    assert.equal(ownLook(s, lookReq({ url })), false, String(url))
  }
  assert.equal(ownLook(st({ containers: {}, issued: issued(LOOK_AT) }), lookReq()), false)
  assert.equal(ownLook(st({ containers: {}, issued: new Map() }), lookReq()), false)
})

test('the look opens nothing for a page', () => {
  for (const map of [looking(), looking({ used: true }), new Map()]) {
    for (const c of [DOWN, UNKNOWN, { ...CUSTOM_UP, check: 'off', health: 'pagesfail' }]) {
      for (const id of ['firefox-default', 'firefox-container-1']) {
        const s = st({ containers: { [id]: c }, issued: map })
        for (const who of [NOT_OURS['a web page'], NOT_OURS['the settings page'], NOT_OURS['another extension'], NOT_OURS['a copy of the background page in a tab']]) {
          for (const url of [LOOK_AT, 'http://127.0.0.1:9050/x', 'http://localhost:9050/']) {
            const out = decide(s, lookReq({ url, cookieStoreId: id, ...who }))
            assert.equal(out.verdict, 'block', `${url} ${c.health}`)
            assert.equal(out.reason, exitState(c).reason, `${url} ${c.health}`)
            assert.deepEqual(decide({ ...s, allowLocal: true }, lookReq({ url, cookieStoreId: id, ...who })), { verdict: 'allow', reason: R.LOOPBACK }, url)
          }
        }
      }
    }
  }
  for (const c of [DOWN, UNKNOWN]) {
    const s = st({ containers: { 'firefox-default': c }, issued: new Map() })
    assert.deepEqual(decide(s, lookReq({ url: LOOK_AT })), { verdict: 'block', reason: exitState(c).reason })
    assert.deepEqual(decide({ ...s, issued: looking() }, lookReq({ url: LOOK_AT })), { verdict: 'block', reason: R.REROUTED })
    assert.deepEqual(decide({ ...s, issued: looking(), allowLocal: true }, lookReq({ url: LOOK_AT })), { verdict: 'block', reason: R.REROUTED })
  }
})

test('a Tor route needs the Tor username', () => {
  assert.equal(TOR_USERNAME, TOR_USER)
  const key = 'firefox-container-1'
  const own = routeOf(TOR_LOCAL)
  assert.equal(own.username, TOR_USER)
  assert.equal(routedThrough(own, TOR_LOCAL, key), true)
  const others = [undefined, null, '', '<torS0X>', '<torS0X>1', '<torS0X>00', '<tors0x>0', ' <torS0X>0', '<torS0X>0 ', 'tor', 'user', 0, ['<torS0X>0']]
  for (const username of others) {
    const via = { ...own, username }
    assert.equal(routedThrough(via, TOR_LOCAL, key), false, String(username))
    for (const c of [TOR_LOCAL, { ...TOR_LOCAL, check: 'torproject', health: 'up' }, { ...TOR_LOCAL, check: 'onion', health: 'reachable' }]) {
      const s = st({ containers: { [key]: c } })
      assert.deepEqual(decide(s, rq({ proxyInfo: via, routed: true })), { verdict: 'block', reason: R.REROUTED }, String(username))
      assert.equal(verdict(s, rq({ proxyInfo: routeOf(c), routed: true })), 'allow')
      const checking = { ...s, issued: issued('https://check.torproject.org/api/ip') }
      const check = probeReq({ url: `https://check.torproject.org/api/ip#bkh_probe=${TOKEN}` })
      assert.deepEqual(decide(checking, { ...check, proxyInfo: via }), { verdict: 'block', reason: R.REROUTED }, String(username))
      assert.deepEqual(decide(checking, { ...check, proxyInfo: routeOf(c) }), { verdict: 'allow', reason: R.PROBE })
    }
  }
  for (const via of [{ ...own, port: 9150 }, { ...own, host: '127.0.0.2' }, { ...own, proxyDNS: false }, { ...own, connectionIsolationKey: 'firefox-container-2' }, { ...own, type: 'http' }]) {
    assert.equal(routedThrough(via, TOR_LOCAL, key), false, JSON.stringify(via))
  }
  const custom = { ...CUSTOM_UP, port: 9050 }
  assert.equal(routedThrough(routeOf(custom), custom, key), true)
})

test('our own stray request to a check\'s origin is stopped', () => {
  const strays = (/** @type {string} */ address) => {
    const u = new URL(address)
    return [
      address,
      `${address}#`,
      `${address}#bkh_probe=${'d'.repeat(32)}`,
      `${address}${u.search ? '&' : '?'}bkh_probe=${TOKEN}`,
      `${u.origin}/`,
      `${u.origin}/another/path?q=1`,
      `${u.origin}${u.pathname}`
    ]
  }
  for (const address of CHECK_ADDRESSES) {
    for (const used of [false, true]) {
      for (const containers of [{}, { 'firefox-container-1': UP }, { 'firefox-default': UP }, { 'firefox-default': DOWN }]) {
        for (const strict of [true, false]) {
          for (const allowLocal of [true, false]) {
            const s = st({ strict, allowLocal, containers, issued: issued(address, { used, id: Object.keys(containers)[0] }) })
            for (const url of strays(address)) {
              for (const proxyInfo of [null, routeOf(UP, 'firefox-default'), FOREIGN, NOWHERE]) {
                const req = rq({ url, cookieStoreId: 'firefox-default', type: 'xmlhttprequest', proxyInfo, ...OURS })
                assert.deepEqual(decide(s, req), { verdict: 'block', reason: R.REROUTED }, `${url} used=${used}`)
                assert.equal(verdict({ ...s, ready: false }, req), 'block', url)
                for (const who of [NOT_OURS['a web page'], NOT_OURS['the settings page'], NOT_OURS['another extension'], NOT_OURS['a copy of the background page in a tab']]) {
                  for (const cookieStoreId of ['firefox-default', 'firefox-container-1']) {
                    const theirs = { ...req, cookieStoreId, ...who }
                    assert.deepEqual(decide(s, theirs), decide({ ...s, issued: new Map() }, theirs), `${url} from a page`)
                  }
                }
              }
            }
            if (used) assert.deepEqual(decide(s, probeReq({ url: `${address}#bkh_probe=${TOKEN}` })), { verdict: 'block', reason: R.REROUTED }, address)
          }
        }
      }
    }
  }
  const s = st({ containers: {} })
  for (const url of ['http://am.i.mullvad.net/json', 'https://am.i.mullvad.net:8443/json', 'https://mullvad.net/json', 'https://i.mullvad.net/json', 'https://example.com/']) {
    assert.deepEqual(decide(s, rq({ url, cookieStoreId: 'firefox-default', proxyInfo: null, ...OURS })), { verdict: 'allow', reason: R.UNMANAGED }, url)
  }
  assert.deepEqual(decide(st({ containers: {}, issued: new Map() }), rq({ url: MULLVAD_CHECK, cookieStoreId: 'firefox-default', proxyInfo: null, ...OURS })), { verdict: 'allow', reason: R.UNMANAGED })
  for (const url of ['not a url', '', 'https://']) {
    assert.equal(reason(st({ containers: {}, strict: false }), rq({ url, cookieStoreId: 'firefox-default', proxyInfo: null, ...OURS })), R.UNMANAGED, url)
    assert.equal(reason(st({ containers: {}, issued: issued(url) }), rq({ url: MULLVAD_CHECK, cookieStoreId: 'firefox-default', proxyInfo: null, ...OURS })), R.UNMANAGED, url)
  }
})

test('our own request that carries a check\'s token to another origin is stopped, spent or not', () => {
  const asked = 'http://example.i2p/'
  const mark = `#bkh_probe=${TOKEN}`
  for (const used of [false, true]) {
    for (const strict of [true, false]) {
      for (const containers of [{}, { 'firefox-container-1': CUSTOM_UP }]) {
        const s = st({ strict, containers, issued: issued(asked, { used, id: 'firefox-container-1' }) })
        for (const url of ['https://example.i2p/', 'http://example.i2p:81/', 'https://other.example/', 'http://192.168.1.1/', 'http://127.0.0.1/']) {
          for (const proxyInfo of [null, FOREIGN, NOWHERE, routeOf(CUSTOM_UP)]) {
            for (const type of ['xmlhttprequest', 'main_frame', 'speculative']) {
              const req = rq({ url: `${url}${mark}`, cookieStoreId: 'firefox-default', type, proxyInfo, ...OURS })
              assert.deepEqual(decide({ ...s, allowLocal: true }, req), { verdict: 'block', reason: R.REROUTED }, `${url} used=${used}`)
            }
          }
          // a spent token on anyone else's request changes nothing
          if (!used) continue
          for (const who of [NOT_OURS['a web page'], NOT_OURS['the settings page'], NOT_OURS['another extension']]) {
            const theirs = rq({ url: `${url}${mark}`, cookieStoreId: 'firefox-default', proxyInfo: null, ...who })
            assert.deepEqual(decide(s, theirs), decide({ ...s, issued: new Map() }, theirs), url)
          }
        }
        const plain = rq({ url: `https://other.example/#bkh_probe=${'d'.repeat(32)}`, cookieStoreId: 'firefox-default', proxyInfo: null, ...OURS })
        assert.deepEqual(decide(s, plain), { verdict: 'allow', reason: R.UNMANAGED })
      }
    }
  }
})

test('blocks everything before storage is hydrated', () => {
  const s = st({ ready: false })
  assert.equal(verdict(s, rq()), 'block')
  assert.equal(reason(s, rq()), R.NOT_READY)
  // Pre-hydration nothing is known about which containers are managed, so
  // the unmanaged-allow shortcut must not apply yet.
  const none = st({ ready: false, containers: {} })
  assert.equal(verdict(none, rq({ cookieStoreId: 'firefox-default' })), 'block')
  assert.equal(reason(none, rq({ cookieStoreId: 'firefox-default' })), R.NOT_READY)
})

test('blocks speculative requests in strict mode', () => {
  assert.equal(verdict(st(), rq({ type: 'speculative' })), 'block')
  assert.equal(reason(st(), rq({ type: 'speculative' })), R.SPECULATIVE)
})

test('allows speculative requests when strict is off', () => {
  assert.equal(verdict(st({ strict: false }), rq({ type: 'speculative' })), 'allow')
})

test('blocks unattributable requests in strict mode', () => {
  for (const id of [undefined, null, '']) {
    assert.equal(verdict(st(), rq({ cookieStoreId: id })), 'block', String(id))
    assert.equal(reason(st(), rq({ cookieStoreId: id })), R.UNATTRIBUTED)
  }
})

test('allows unattributable requests when strict is off', () => {
  assert.equal(verdict(st({ strict: false }), rq({ cookieStoreId: undefined })), 'allow')
})

test('allows unmanaged containers', () => {
  const r = rq({ cookieStoreId: 'firefox-default' })
  assert.equal(verdict(st(), r), 'allow')
  assert.equal(reason(st(), r), R.UNMANAGED)
})

test('the default and private contexts are gated like any container', () => {
  // both can be pointed at a proxy; firefox-default also covers the
  // extension's own requests, and firefox-private is the one context that
  // would otherwise always go direct
  for (const id of ['firefox-default', 'firefox-private']) {
    const r = rq({ cookieStoreId: id, proxyInfo: routeOf(UP, id) })
    const down = st({ containers: { [id]: DOWN } })
    assert.equal(verdict(down, r), 'block', id)
    assert.equal(reason(down, r), R.PROXY_DOWN, id)
    assert.equal(reason(st({ containers: { [id]: UNKNOWN } }), r), R.NOT_VERIFIED, id)
    assert.equal(verdict(st({ containers: { [id]: UP } }), r), 'allow', id)
    // unmanaged, it browses normally, exactly like any other container
    assert.equal(reason(st({ containers: {} }), r), R.UNMANAGED, id)
  }
})

test('allows a managed container whose proxy is up', () => {
  assert.equal(verdict(st(), rq()), 'allow')
  assert.equal(reason(st(), rq()), R.OK)
})

test('blocks a managed container with no usable proxy config', () => {
  const bad = [
    { health: 'up' },
    { ip: '10.124.0.20', health: 'up' },
    { port: 1080, health: 'up' },
    // a port Firefox cannot turn into a ProxyInfo: the router would throw
    // and Firefox answers an invalid ProxyInfo with a direct connection, so
    // the gate has to reject exactly what the router rejects
    { ip: '10.124.0.20', port: 70000, health: 'up' },
    { ip: '10.124.0.20', port: 0, health: 'up' },
    { ip: '10.124.0.20', port: '1080', health: 'up' },
    { ip: '10.124.0.20', port: 1080.5, health: 'up' }
  ].map(c => ({ provider: 'mullvad', check: 'mullvad', ...c }))
  for (const c of bad) {
    const s = st({ containers: { 'firefox-container-1': c } })
    assert.equal(verdict(s, rq()), 'block', JSON.stringify(c))
    assert.equal(reason(s, rq()), R.NO_PROXY, JSON.stringify(c))
    assert.equal(usableProxy(c), false, JSON.stringify(c))
  }
  assert.equal(usableProxy({ provider: 'mullvad', ip: '10.124.0.20', port: 1080 }), true)
})

test('no request type slips through on a down proxy, with Strict on or off', () => {
  const types = [
    'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font',
    'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket',
    'beacon', 'speculative', 'other'
  ]
  // strict governs only the unattributable cases; the killswitch applies
  // regardless, or a convenience setting silently becomes a leak.
  for (const strict of [true, false]) {
    const s = st({ strict, containers: { 'firefox-container-1': DOWN } })
    for (const type of types) {
      assert.equal(verdict(s, rq({ type })), 'block', `${type}, strict ${strict}`)
    }
  }
})

// a function of its own, since inside the sweep's loop the same lines made
// the test take a minute
/**
 * @param {object[]} unlocked
 * @param {[unknown, string][]} lost
 * @param {object} req
 * @param {{ verdict: string, reason: string }} out
 * @param {boolean} tor
 * @returns {string}
 */
function lockFault (unlocked, lost, req, out, tor) {
  for (let k = 0; k < unlocked.length; k++) {
    const shut = decide(/** @type {any} */ (unlocked[k]), /** @type {any} */ (req))
    const same = shut.verdict === out.verdict && shut.reason === out.reason
    const shutFor = shut.verdict === 'block' && shut.reason === lost[k][1]
    const held = !tor ? same : OPEN_REASONS.has(out.reason) ? shutFor : same || shutFor
    if (!held) return `${JSON.stringify(shut)} for ${JSON.stringify(out)} with ${JSON.stringify(lost[k][0])}`
  }
  return ''
}

test('the only allow paths are a check, loopback, an open exit on its own route, and what Bulkhead does not manage', () => {
  // A sweep over the values listed below, not over everything a config can
  // hold: anything that returns allow must carry an expected reason, and a
  // managed container whose exit is not open must never be allowed. Catches
  // a new branch accidentally defaulting open.
  // R.SPECULATIVE is deliberately absent: it is only ever a block reason,
  // and listing it here would let a speculative allow through unnoticed.
  const allowed = new Set([R.PROBE, R.LOOK, R.UNMANAGED, R.OK, R.REACHABLE, R.UNCHECKED, R.UNATTRIBUTED, R.LOOPBACK])
  const THIRD = 'https://myip.wtf/json'
  const SPENT_AT = 'https://api64.ipify.org/?format=json'
  const T2 = 'beef0000beef0000beef0000beef0000'
  const T3 = 'feed0000feed0000feed0000feed0000'
  const T4 = 'ace00000ace00000ace00000ace00000'
  const T5 = 'dead0000dead0000dead0000dead0000'
  const SPENT_LOOK = `http://127.0.0.1:9151/#bkh_probe=${T5}`
  const inFlight = () => new Map([
    [TOKEN, { kind: 'check', url: MULLVAD_CHECK, id: 'firefox-container-1' }],
    [T2, { kind: 'check', url: THIRD, id: 'firefox-container-1' }],
    [T3, { kind: 'check', url: SPENT_AT, id: 'firefox-container-1', used: true }],
    [T4, { kind: 'look', url: LOOK_AT }],
    [T5, { kind: 'look', url: 'http://127.0.0.1:9151/', used: true }]
  ])
  // Asserting isLoopbackUrl(url) would only ask the mutated function the
  // question it just answered; the sweep has to hold its own list.
  const LOOPBACK_URLS = new Set(['http://127.0.0.1:8080/callback', LOOK_AT, SPENT_LOOK])
  // and its own list of what Firefox sends with no proxy at all
  const UNPROXIED_URLS = new Set([...LOOPBACK_URLS, 'http://evil.com.localhost/'])
  const URLS = [
    ['https://example.com/', 'plain'],
    [PROBE, 'check'],
    [`${THIRD}#bkh_probe=${T2}`, 'check'],
    [`${THIRD}#bkh_probe=${TOKEN}`, 'misaimed'],
    [`https://example.com/#bkh_probe=${T2}`, 'misaimed'],
    [`${MULLVAD_CHECK}?bkh_probe=${TOKEN}`, 'stray'],
    [`${SPENT_AT}#bkh_probe=${T3}`, 'stray'],
    [THIRD, 'stray'],
    [`${MULLVAD_CHECK}#bkh_probe=${'d'.repeat(32)}`, 'stray'],
    [`${LOOK_AT}#bkh_probe=${T4}`, 'look'],
    [`http://127.0.0.1:9150/#bkh_probe=${T4}`, 'mislook'],
    [`http://localhost:9050/#bkh_probe=${T4}`, 'mislook'],
    [`https://example.com/#bkh_probe=${T4}`, 'mislook'],
    [`${LOOK_AT}#bkh_probe=${TOKEN}`, 'misaimed'],
    [LOOK_AT, 'stray'],
    [SPENT_LOOK, 'stray'],
    ['http://127.0.0.1:8080/callback', 'plain'],
    ['http://evil.com.localhost/', 'plain']
  ]
  const WHO = [
    ['ours', OURS],
    ['page', NOT_OURS['a web page']],
    ['copy', NOT_OURS['a copy of the background page in a tab']],
    ['extension', NOT_OURS['another extension']],
    ['absent', { tabId: -1 }],
    ['mixed', NOT_OURS['our origin, another document']]
  ]
  const CONFIGS = [
    [UP, R.OK], [DOWN, ''], [UNKNOWN, ''], [MISROUTED, ''], [TAKEN, ''], [CUSTOM_UP, R.OK], [CUSTOM_DOWN, ''],
    [TUNNEL_UP, R.OK], [TUNNEL_UNKNOWN, ''],
    [{ ...CUSTOM_UP, check: 'off', health: 'unchecked' }, R.UNCHECKED],
    [{ ...CUSTOM_UP, check: 'reach', health: 'reachable' }, R.REACHABLE],
    [{ ...CUSTOM_UP, check: 'wtfismyip', health: 'checkfail' }, ''],
    [{ provider: 'tor', check: 'local', ip: '127.0.0.1', port: 9050, host: 'tor:tor', socksHost: '', health: 'unchecked' }, R.UNCHECKED],
    [{ provider: 'tor', check: 'torproject', ip: '127.0.0.1', port: 9050, host: 'tor:tor', socksHost: '', health: 'nottor' }, ''],
    [undefined, '']
  ]
  assert.equal(CONFIGS.length, 15)
  const LOCKS_LOST = [[{ webrtc: false, prefetch: true }, R.TOR_WEBRTC], [{ webrtc: true, prefetch: false }, R.TOR_PREFETCH], [undefined, R.TOR_WEBRTC]]
  let probes = 0
  let looks = 0
  let thumbs = 0
  for (const ready of [true, false]) {
    for (const strict of [true, false]) {
      for (const allowLocal of [true, false]) {
        for (const [c, opens] of CONFIGS) {
          const containers = c ? { 'firefox-container-1': c } : {}
          const issued = inFlight()
          // one shape for every state, or the sweep takes a minute
          const withLocks = (/** @type {unknown} */ locks) => ({ ready, strict, allowLocal, containers, locks, issued, self: SELF })
          const s = withLocks({ webrtc: true, prefetch: true })
          const quiet = { ...s, issued: new Map() }
          const onTor = Boolean(c) && c.provider === 'tor'
          const unlocked = LOCKS_LOST.map(lost => withLocks(lost[0]))
          for (const id of ['firefox-container-1', 'firefox-default', undefined]) {
            for (const type of ['main_frame', 'speculative', 'script']) {
              for (const [url, kind] of URLS) {
                for (const route of ['own', 'foreign', 'nowhere', 'none', 'stripped', 'unrouted', 'otherType', 'otherHost', 'otherPort', 'noKey', 'localDns']) {
                  const own = c ? routeOf(c) : ROUTE
                  const proxyInfo = {
                    own,
                    foreign: FOREIGN,
                    nowhere: NOWHERE,
                    none: null,
                    stripped: null,
                    unrouted: null,
                    otherType: { ...own, type: 'http' },
                    otherHost: { ...own, host: '10.9.9.9' },
                    otherPort: { ...own, port: own.port + 1 },
                    noKey: { ...own, connectionIsolationKey: undefined },
                    localDns: { ...own, proxyDNS: false }
                  }[route]
                  // none: the router never saw it. unrouted: it did, and gave it no exit
                  const routed = route !== 'none' && route !== 'unrouted'
                  const unrouted = route === 'unrouted'
                  // when Firefox stamped the request, against the router's call
                  for (const [timeStamp, routedAt] of [[undefined, undefined], [999, 1000], [1000, 1000], [1001, 1000], [1001, Infinity]]) {
                    for (const [who, from] of WHO) {
                      const req = { url, cookieStoreId: id, type, proxyInfo, routed, unrouted, timeStamp, routedAt: routed ? routedAt : undefined, ...from }
                      const out = decide(s, req)
                      const at = `${url} from ${who} in ${id} via ${route}`
                      const fault = lockFault(unlocked, LOCKS_LOST, req, out, onTor && id === 'firefox-container-1')
                      if (fault) assert.fail(`${at}: ${fault}`)
                      const passes = kind === 'check' && who === 'ours' && Boolean(c) && route === 'own'
                      if (passes) probes++
                      if (kind === 'check' || kind === 'misaimed') {
                        assert.deepEqual(out, passes ? { verdict: 'allow', reason: R.PROBE } : { verdict: 'block', reason: R.REROUTED }, at)
                        continue
                      }
                      assert.notEqual(out.reason, R.PROBE, at)
                      if (type === 'main_frame' && id === 'firefox-container-1' && who === 'absent' && (c || !ready)) {
                        thumbs++
                        assert.deepEqual(out, { verdict: 'block', reason: R.THUMBNAIL }, at)
                        continue
                      }
                      assert.notEqual(out.reason, R.THUMBNAIL, at)
                      if (kind === 'look' || kind === 'mislook') {
                        const sees = kind === 'look' && who === 'ours' && ready && proxyInfo === null
                        if (sees) looks++
                        assert.deepEqual(out, sees ? { verdict: 'allow', reason: R.LOOK } : { verdict: 'block', reason: ready ? R.REROUTED : R.NOT_READY }, at)
                        continue
                      }
                      assert.notEqual(out.reason, R.LOOK, at)
                      if (kind === 'stray' && who === 'ours') {
                        assert.deepEqual(out, { verdict: 'block', reason: ready ? R.REROUTED : R.NOT_READY }, at)
                        continue
                      }
                      assert.deepEqual(out, decide(quiet, req), at)
                      // only ever a block, on a bare, routed subresource stamped
                      // no later than its route
                      if (out.reason === R.PRE_ROUTE) {
                        assert.equal(out.verdict, 'block', 'pre-route allowed')
                        assert.ok(routed && proxyInfo === null && type !== 'main_frame', `pre-route on ${type} via ${route}`)
                        assert.ok(timeStamp !== undefined && routedAt !== undefined && timeStamp <= routedAt, `pre-route at ${timeStamp}/${routedAt}`)
                      }
                      // a page taken off its route raises the alarm, whenever it was stamped
                      if (id === 'firefox-container-1' && opens && ready && type === 'main_frame' && route !== 'own' && route !== 'none'
                        && route !== 'nowhere' && route !== 'unrouted' && !(route === 'stripped' && UNPROXIED_URLS.has(url)) && !(allowLocal && LOOPBACK_URLS.has(url) && proxyInfo === null)) {
                        assert.equal(out.reason, R.REROUTED, `page on route ${route} to ${url} at ${timeStamp}`)
                      }
                      if (id === 'firefox-container-1' && opens && ready && unrouted && !UNPROXIED_URLS.has(url)) {
                        assert.deepEqual(out, { verdict: 'block', reason: type === 'speculative' && strict ? R.SPECULATIVE : R.NOT_READY }, `unrouted ${type} to ${url}`)
                      }
                      // the router's own refusal stays blocked and raises no alarm
                      if (route === 'nowhere' && ready && type !== 'speculative') {
                        assert.deepEqual(out, { verdict: 'block', reason: R.NOT_READY }, `refused route in ${id} to ${url}`)
                      }
                      if (out.verdict !== 'allow') continue
                      assert.ok(allowed.has(out.reason), `allow via unexpected reason ${out.reason}`)
                      assert.ok(ready, `allowed before hydration: ${at}`)
                      if (out.reason === R.LOOPBACK) {
                        assert.ok(allowLocal === true, 'loopback allowed without the opt-in')
                        assert.ok(LOOPBACK_URLS.has(url), `loopback reason on ${url}`)
                        if (id === 'firefox-container-1' && c) assert.equal(proxyInfo, null, 'managed loopback allowed with a proxy on it')
                      }
                      if (out.reason === R.UNATTRIBUTED) assert.ok(id === undefined && !strict, at)
                      if (out.reason === R.UNMANAGED) assert.ok(id !== undefined && !(id === 'firefox-container-1' && c), at)
                      // A managed container lets a request through on three grounds only: the
                      // live check, opted-in loopback with no proxy, or an open exit with the
                      // request on its own route.
                      if (id === 'firefox-container-1' && c) {
                        const onRoute = route === 'own' || route === 'none' || ((route === 'stripped' || unrouted) && UNPROXIED_URLS.has(url))
                        const fine = (out.reason === R.LOOPBACK && LOOPBACK_URLS.has(url) && proxyInfo === null)
                          || (opens !== '' && out.reason === opens && onRoute)
                        assert.ok(fine, `managed request allowed via ${out.reason} on route ${route} to ${url}`)
                      } else {
                        assert.ok(!OPEN_REASONS.has(out.reason), at)
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  assert.equal(probes, 2 * 14 * 3 * 3 * 5 * 8)
  assert.equal(looks, 3 * 15 * 3 * 3 * 5 * 4)
  assert.equal(thumbs, (14 + 15) * 13 * 11 * 5 * 4)
})

const BASE = {
  mullvad: { ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001' },
  custom: { ip: '127.0.0.1', port: 1080, host: 'custom:ab12cd34ef56', socksHost: '', custom: true },
  tor: { ip: '127.0.0.1', port: 9050, host: 'tor:tor', socksHost: '' }
}
const PROVIDERS = ['mullvad', 'tor', 'custom', undefined, 'ivpn']
const CHECKS = ['mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify', 'own', 'off', 'local', 'onion', undefined, 'weird', '__proto__']
const HEALTHS = ['up', 'reachable', 'unchecked', 'unknown', 'down', 'misrouted', 'taken', 'checkfail', 'nottor', 'pagesfail', undefined, 'weird']
const OWN_RULES = ['2xx', 'ip', 'json', 'x', undefined]

// written out by hand, since read from the table in decide.js the sweep
// would agree with whatever that table came to say
const OPEN = new Map([
  ['mullvad/mullvad/up', 'ok'],
  ['tor/local/unchecked', 'unchecked'],
  ['tor/onion/reachable', 'reachable'],
  ['tor/reach/reachable', 'reachable'],
  ['tor/torproject/up', 'ok'],
  ['tor/mullvad/up', 'ok'],
  ['tor/wtfismyip/up', 'ok'],
  ['tor/identme/up', 'ok'],
  ['tor/ipify/up', 'ok'],
  ['tor/own:2xx/reachable', 'reachable'],
  ['tor/own:ip/up', 'ok'],
  ['tor/own:json/up', 'ok'],
  ['custom/off/unchecked', 'unchecked'],
  ['custom/reach/reachable', 'reachable'],
  ['custom/torproject/up', 'ok'],
  ['custom/mullvad/up', 'ok'],
  ['custom/wtfismyip/up', 'ok'],
  ['custom/identme/up', 'ok'],
  ['custom/ipify/up', 'ok'],
  ['custom/own:2xx/reachable', 'reachable'],
  ['custom/own:ip/up', 'ok'],
  ['custom/own:json/up', 'ok']
])

/** @param {string | undefined} provider @param {string | undefined} check @param {string | undefined} health @param {string} [rule] */
function cfg (provider, check, health, rule) {
  const c = { ...(Object.hasOwn(BASE, provider) ? BASE[provider] : BASE.mullvad), provider, check, health }
  if (rule !== undefined) c.own = { url: 'https://check.example/ip', rule, field: 'ip' }
  return c
}

function* pairings () {
  for (const provider of PROVIDERS) {
    for (const check of CHECKS) {
      for (const rule of OWN_RULES) {
        const name = `${provider}/${check}${check === 'own' ? `:${rule}` : ''}`
        yield { provider, check, rule, name }
      }
    }
  }
}

test('a managed container passes on exactly twenty-two pairings of provider, check and health', () => {
  assert.equal(OPEN.size, 22)
  const passed = new Set()
  for (const { provider, check, rule, name } of pairings()) {
    for (const health of HEALTHS) {
      const key = `${name}/${health}`
      const c = cfg(provider, check, health, rule)
      const own = routeOf(c)
      for (const strict of [true, false]) {
        for (const type of ['main_frame', 'script']) {
          const s = st({ strict, containers: { 'firefox-container-1': c } })
          for (const [proxyInfo, routed] of [[own, true], [null, false]]) {
            const out = decide(s, rq({ type, proxyInfo, routed }))
            if (OPEN.has(key)) {
              assert.deepEqual(out, { verdict: 'allow', reason: OPEN.get(key) }, `${key}, routed ${routed}`)
              passed.add(key)
            } else {
              assert.equal(out.verdict, 'block', `${key} passed as ${out.reason}, routed ${routed}`)
              assert.ok(!['ok', 'reachable', 'unchecked'].includes(out.reason), `${key} blocked as ${out.reason}`)
            }
          }
          for (const proxyInfo of [FOREIGN, { ...own, connectionIsolationKey: 'firefox-container-2' }, { ...own, proxyDNS: false }]) {
            const out = decide(s, rq({ type, proxyInfo, routed: true }))
            assert.equal(out.verdict, 'block', `${key} passed off its route`)
            if (OPEN.has(key)) assert.equal(out.reason, 'rerouted', key)
          }
          const stripped = decide(s, rq({ type, proxyInfo: null, routed: true, timeStamp: 1001, routedAt: 1000 }))
          assert.equal(stripped.verdict, 'block', `${key} passed stripped of its route`)
        }
      }
      if (OPEN.has(key)) assert.deepEqual(exitState(c), { open: true, reason: OPEN.get(key) }, key)
      else assert.equal(exitState(c).open, false, key)
    }
  }
  assert.deepEqual([...passed].sort(), [...OPEN.keys()].sort())
})

test('the table of opening values and the hand-written list name the same pairings', () => {
  // read from the code for once, to hold it against the list above
  const fromTable = new Map()
  for (const [provider, checks] of Object.entries(OPENS)) {
    assert.ok(PROVIDERS.includes(provider), `the sweeps do not list provider ${provider}`)
    for (const [check, health] of Object.entries(checks)) {
      assert.ok(CHECKS.includes(check), `the sweeps do not list check ${check}`)
      assert.ok(HEALTHS.includes(health), `the sweeps do not list health ${health}`)
      if (check !== 'own') {
        fromTable.set(`${provider}/${check}/${health}`, health)
        continue
      }
      for (const rule of OWN_RULES) {
        const opens = opensWith(cfg(provider, check, 'unknown', rule))
        if (opens !== null) fromTable.set(`${provider}/own:${rule}/${opens}`, opens)
      }
    }
  }
  assert.deepEqual([...fromTable.keys()].sort(), [...OPEN.keys()].sort())
  const why = { up: 'ok', reachable: 'reachable', unchecked: 'unchecked' }
  for (const [key, health] of fromTable) assert.equal(OPEN.get(key), why[health], key)
  assert.deepEqual([...new Set(fromTable.values())].sort(), ['reachable', 'unchecked', 'up'])
})

test('the tunnel\'s own endpoint is held to the check like any server', () => {
  for (const health of HEALTHS) {
    const c = { ...TUNNEL_UP, health }
    const s = st({ containers: { 'firefox-default': c } })
    for (const strict of [true, false]) {
      for (const type of ['main_frame', 'xmlhttprequest']) {
        const out = decide({ ...s, strict }, rq({ cookieStoreId: 'firefox-default', type, proxyInfo: routeOf(c, 'firefox-default') }))
        assert.deepEqual(out.verdict, health === 'up' ? 'allow' : 'block', `${health} ${type}`)
      }
    }
    assert.equal(exitState(c).open, health === 'up', String(health))
    assert.equal(startingHealth(c), 'unknown', String(health))
  }
  assert.equal(reason(st({ containers: { 'firefox-default': TUNNEL_UNKNOWN } }), rq({ cookieStoreId: 'firefox-default', proxyInfo: routeOf(TUNNEL_UNKNOWN, 'firefox-default') })), R.NOT_VERIFIED)
})

test('an opening value opens only its own pairing', () => {
  const blocked = (provider, check, health, rule) => {
    const c = cfg(provider, check, health, rule)
    return verdict(st({ containers: { 'firefox-container-1': c } }), rq({ proxyInfo: routeOf(c) })) === 'block'
  }
  assert.ok(blocked('tor', 'local', 'up'))
  assert.ok(blocked('custom', 'off', 'up'))
  assert.ok(blocked('tor', 'local', 'reachable'))
  assert.ok(blocked('custom', 'off', 'reachable'))
  const unchecked = []
  const reachable = []
  for (const { provider, check, rule, name } of pairings()) {
    if (!blocked(provider, check, 'unchecked', rule) && !unchecked.includes(name)) unchecked.push(name)
    if (!blocked(provider, check, 'reachable', rule) && !reachable.includes(name)) reachable.push(name)
  }
  assert.deepEqual(unchecked, ['tor/local', 'custom/off'])
  assert.deepEqual(reachable, ['tor/reach', 'tor/own:2xx', 'tor/onion', 'custom/reach', 'custom/own:2xx'])
  for (const check of ['mullvad', 'torproject', 'wtfismyip', 'identme', 'ipify']) {
    assert.ok(blocked('tor', check, 'reachable'), check)
    assert.ok(blocked('custom', check, 'reachable'), check)
  }
  assert.ok(blocked('mullvad', 'mullvad', 'reachable'))
  assert.ok(blocked('mullvad', 'mullvad', 'unchecked'))
  assert.ok(blocked('custom', 'own', 'reachable', 'ip'))
  assert.ok(blocked('custom', 'own', 'up', '2xx'))
})

test('an unknown provider or check blocks, whatever its health', () => {
  const pairs = [
    [undefined, 'mullvad'], ['ivpn', 'mullvad'], ['__proto__', 'mullvad'], ['constructor', 'mullvad'], ['MULLVAD', 'mullvad'],
    ['mullvad', undefined], ['mullvad', 'weird'], ['mullvad', '__proto__'],
    ['tor', undefined], ['tor', 'weird'], ['tor', '__proto__'], ['tor', 'constructor'], ['tor', ''],
    ['custom', undefined], ['custom', 'weird'], ['custom', '__proto__'], ['custom', 'toString'], ['custom', ''],
    ['tor', 'off'], ['custom', 'local'], ['custom', 'onion'],
    ['mullvad', 'torproject'], ['mullvad', 'reach'], ['mullvad', 'off'], ['mullvad', 'local'], ['mullvad', 'ipify'],
    ['custom', ['off']], ['tor', ['local']], [['tor'], 'local'], [['custom'], 'off'], ['custom', ['mullvad']]
  ]
  for (const [provider, check] of pairs) {
    for (const health of HEALTHS) {
      for (const rule of OWN_RULES) {
        const c = cfg(provider, check, health, rule)
        const label = `${JSON.stringify(provider)}/${JSON.stringify(check)}/${health}`
        const out = decide(st({ containers: { 'firefox-container-1': c } }), rq({ proxyInfo: routeOf(c) }))
        assert.equal(out.verdict, 'block', label)
        assert.equal(opensWith(c), null, label)
        assert.equal(startingHealth(c), 'unknown', label)
      }
    }
  }
  const bare = { ...BASE.mullvad, health: 'up' }
  assert.deepEqual(decide(st({ containers: { 'firefox-container-1': bare } }), rq()), { verdict: 'block', reason: 'no-proxy' })
  assert.deepEqual(exitState(cfg('custom', undefined, 'up')), { open: false, reason: 'check-failed' })
  assert.deepEqual(exitState(cfg('custom', 'local', 'unchecked')), { open: false, reason: 'check-failed' })
  assert.deepEqual(exitState(cfg('custom', 'own', 'up', 'x')), { open: false, reason: 'check-failed' })
  assert.deepEqual(exitState(cfg('custom', 'own', 'up')), { open: false, reason: 'check-failed' })
  assert.deepEqual(exitState(cfg('tor', 'off', 'unchecked')), { open: false, reason: 'tor-check-failed' })
  assert.deepEqual(exitState(cfg('tor', 'own', 'up', 'x')), { open: false, reason: 'tor-check-failed' })
  assert.deepEqual(exitState(cfg('tor', 'own', 'reachable')), { open: false, reason: 'tor-check-failed' })
  assert.deepEqual(exitState(cfg('tor', undefined, 'up')), { open: false, reason: 'tor-check-failed' })
  assert.deepEqual(exitState(cfg('mullvad', 'torproject', 'up')), { open: false, reason: 'no-proxy' })
  assert.deepEqual(exitState(cfg('ivpn', 'mullvad', 'up')), { open: false, reason: 'no-proxy' })
  assert.deepEqual(exitState(undefined), { open: false, reason: 'no-proxy' })
})

test('the router may only use a known provider, and Tor only on this computer', () => {
  for (const ip of ['127.0.0.2', '127.0.0.1.', 'localhost', '10.0.0.1', '::1', '[::1]', 'tor.example']) {
    for (const check of ['local', 'torproject']) {
      const c = { ...cfg('tor', check, check === 'local' ? 'unchecked' : 'up'), ip }
      assert.equal(usableProxy(c), false, ip)
      assert.deepEqual(decide(st({ containers: { 'firefox-container-1': c } }), rq({ proxyInfo: routeOf(c) })), { verdict: 'block', reason: 'no-proxy' }, ip)
    }
  }
  assert.equal(usableProxy(cfg('tor', 'local', 'unchecked')), true)
  assert.equal(usableProxy({ ...cfg('custom', 'mullvad', 'up'), ip: 'tor.example' }), true)
  for (const provider of [undefined, null, '', 'ivpn', '__proto__', 'constructor', ['tor'], 7]) {
    const c = { ...BASE.mullvad, provider, check: 'mullvad', health: 'up' }
    assert.equal(usableProxy(c), false, String(provider))
    assert.deepEqual(decide(st({ containers: { 'firefox-container-1': c } }), rq()), { verdict: 'block', reason: 'no-proxy' }, String(provider))
  }
})

test('a config Firefox would refuse as a proxy is not one the router may use', () => {
  const ok = cfg('custom', 'mullvad', 'up')
  const blocked = (c) => {
    assert.equal(usableProxy(c), false, JSON.stringify(c))
    assert.deepEqual(exitState(c), { open: false, reason: 'no-proxy' }, JSON.stringify(c))
    assert.deepEqual(decide(st({ containers: { 'firefox-container-1': c } }), rq({ proxyInfo: routeOf(c) })), { verdict: 'block', reason: 'no-proxy' }, JSON.stringify(c))
  }
  for (const ip of ['exit.example ', ' exit.example', 'exit example', 'exit\texample', 'exit\nexample', 'socks5://exit.example', 'exit.example/', '10.0.0.1/8', '/', ' ']) {
    blocked({ ...ok, ip })
    blocked({ ...cfg('mullvad', 'mullvad', 'up'), ip })
  }
  for (const bad of [7, 0, true, false, {}, [], ['alice'], { toString: () => 'alice' }]) {
    blocked({ ...ok, username: bad, password: 'pw' })
    blocked({ ...ok, username: 'alice', password: bad })
    blocked({ ...ok, password: bad })
  }
  for (const login of [{}, { username: 'alice', password: 'pw' }, { username: 'alice' }, { username: '', password: '' }, { username: undefined, password: undefined }, { username: null, password: null }]) {
    assert.equal(usableProxy({ ...ok, ...login }), true, JSON.stringify(login))
  }
  for (const ip of ['exit.example', 'EXIT.example', '203.0.113.5', '::1', '[2001:db8::1]', 'localhost', 'a'.repeat(255)]) {
    assert.equal(usableProxy({ ...ok, ip }), true, ip)
  }
})

test('a closed exit gives the reason for its provider and health', () => {
  // A freshly started browser must not pass traffic over an unverified
  // proxy, but it has not failed either, and saying so would be a lie
  // told on every restart.
  const table = {
    mullvad: { unknown: 'proxy-unverified', misrouted: 'misrouted', taken: 'check-taken', checkfail: 'proxy-down', nottor: 'proxy-down', pagesfail: 'proxy-down', down: 'proxy-down', other: 'proxy-unverified', weird: 'proxy-down' },
    custom: { unknown: 'proxy-unverified', misrouted: 'misrouted', taken: 'check-taken', checkfail: 'check-failed', nottor: 'proxy-down', pagesfail: 'pages-failing', down: 'proxy-down', other: 'proxy-unverified', weird: 'proxy-down' },
    tor: { unknown: 'tor-checking', misrouted: 'tor-check-failed', taken: 'check-taken', checkfail: 'tor-check-failed', nottor: 'tor-not-exit', pagesfail: 'proxy-down', down: 'tor-down', other: 'tor-checking', weird: 'proxy-down' }
  }
  const opening = { up: ['reachable', 'unchecked'], reachable: ['up', 'unchecked'], unchecked: ['up', 'reachable'] }
  const configs = {
    mullvad: [['mullvad', 'up']],
    custom: [['mullvad', 'up'], ['reach', 'reachable'], ['off', 'unchecked'], ['own', 'reachable', '2xx'], ['own', 'up', 'json']],
    tor: [['torproject', 'up'], ['onion', 'reachable'], ['local', 'unchecked'], ['own', 'reachable', '2xx'], ['own', 'up', 'ip']]
  }
  for (const provider of ['mullvad', 'custom', 'tor']) {
    for (const [check, opens, rule] of configs[provider]) {
      const expect = (health, why) => {
        const c = cfg(provider, check, health, rule)
        const label = `${provider}/${check}/${health}`
        assert.deepEqual(exitState(c), { open: false, reason: why }, label)
        for (const proxyInfo of [routeOf(c), FOREIGN, null]) {
          assert.deepEqual(decide(st({ containers: { 'firefox-container-1': c } }), rq({ proxyInfo, routed: true })), { verdict: 'block', reason: why }, label)
        }
      }
      for (const health of ['unknown', 'misrouted', 'taken', 'checkfail', 'nottor', 'pagesfail', 'down', 'weird']) expect(health, table[provider][health])
      for (const health of opening[opens]) expect(health, table[provider].other)
      for (const health of [undefined, null, '', '__proto__', 'constructor', ['unknown'], 7]) expect(health, 'proxy-down')
    }
  }
})

test('an unusable config sent nowhere reads no-proxy, not a slow start', () => {
  const unusable = [
    { ...cfg('mullvad', 'mullvad', 'up'), ip: '' },
    { ...cfg('mullvad', 'mullvad', 'unknown'), port: 0 },
    { ...cfg('custom', 'mullvad', 'up'), port: 70000 },
    { ...cfg('tor', 'local', 'unchecked'), ip: '10.0.0.1' },
    cfg('ivpn', 'mullvad', 'up'),
    cfg(undefined, 'mullvad', 'up')
  ]
  for (const c of unusable) {
    for (const strict of [true, false]) {
      for (const allowLocal of [true, false]) {
        const s = st({ strict, allowLocal, containers: { 'firefox-container-1': c } })
        for (const url of ['https://example.com/', 'http://127.0.0.1:8080/callback']) {
          for (const type of ['main_frame', 'xmlhttprequest']) {
            assert.deepEqual(decide(s, rq({ url, type, proxyInfo: NOWHERE })), { verdict: 'block', reason: 'no-proxy' }, `${JSON.stringify(c)} ${type} ${url}`)
          }
          assert.deepEqual(decide(s, rq({ url, type: 'speculative', proxyInfo: NOWHERE })), { verdict: 'block', reason: strict ? 'speculative' : 'no-proxy' }, `${JSON.stringify(c)} ${url}`)
        }
        assert.equal(reason(s, rq({ cookieStoreId: 'firefox-container-2', proxyInfo: NOWHERE })), 'not-ready')
      }
    }
    assert.equal(reason(st({ ready: false, containers: { 'firefox-container-1': c } }), rq({ proxyInfo: NOWHERE })), 'not-ready')
  }
  assert.equal(reason(st(), rq({ proxyInfo: NOWHERE })), 'not-ready')
  assert.equal(reason(st({ containers: { 'firefox-container-1': cfg('tor', 'local', 'unchecked') } }), rq({ proxyInfo: NOWHERE })), 'not-ready')
})

test('a config starts unchecked only where nobody is asked', () => {
  const unchecked = []
  for (const { provider, check, rule, name } of pairings()) {
    for (const health of HEALTHS) {
      const start = startingHealth(cfg(provider, check, health, rule))
      assert.ok(start === 'unchecked' || start === 'unknown', `${name} starts ${start}`)
      if (start === 'unchecked' && !unchecked.includes(name)) unchecked.push(name)
    }
  }
  assert.deepEqual(unchecked, ['tor/local', 'custom/off'])
  assert.equal(startingHealth(undefined), 'unknown')
  assert.equal(startingHealth({}), 'unknown')
})

test('three reasons say an exit is open', () => {
  assert.deepEqual([...OPEN_REASONS].sort(), ['ok', 'reachable', 'unchecked'])
})

test('loopback is blocked like anything else until the user opts in', () => {
  const s = st({ containers: { 'firefox-container-1': DOWN } })
  const r = rq({ url: 'http://127.0.0.1:8888/callback' })
  assert.equal(verdict(s, r), 'block')
  assert.equal(reason(s, r), R.PROXY_DOWN)
})

test('opted-in loopback passes every blocking state -- and only loopback', () => {
  // the router strips any proxy from opted-in loopback, so it arrives bare
  const lo = { proxyInfo: null }
  for (const c of [DOWN, UNKNOWN, MISROUTED, { ...UP, ip: '' }]) {
    const s = st({ allowLocal: true, containers: { 'firefox-container-1': c } })
    assert.equal(verdict(s, rq({ ...lo, url: 'http://127.0.0.1:8888/x' })), 'allow')
    assert.equal(reason(s, rq({ ...lo, url: 'http://localhost/x' })), R.LOOPBACK)
    // the hole is loopback-shaped; the same container stays shut otherwise
    assert.equal(verdict(s, rq()), 'block')
    // and a proxy someone else put back on a sign-in callback is no hole
    assert.equal(verdict(s, rq({ url: 'http://127.0.0.1:8888/x', proxyInfo: FOREIGN })), 'block')
  }
  // strict-mode refusals open for loopback too -- wherever the request came
  // from, its destination is this machine
  const s = st({ allowLocal: true })
  assert.equal(verdict(s, rq({ ...lo, url: 'http://[::1]:9000/', cookieStoreId: '' })), 'allow')
  assert.equal(verdict(s, rq({ ...lo, url: 'http://127.0.0.1/', type: 'speculative' })), 'allow')
})

test('outside a managed container, a proxy on opted-in loopback is not Bulkhead\'s call', () => {
  // the router leaves it alone there, so a mitmproxy on localhost keeps working
  const s = st({ allowLocal: true })
  for (const cookieStoreId of ['firefox-container-2', 'firefox-default', '']) {
    assert.equal(reason(s, rq({ url: 'http://127.0.0.1:8080/', cookieStoreId, proxyInfo: FOREIGN })), R.LOOPBACK, cookieStoreId)
    assert.equal(reason(s, rq({ url: 'http://localhost/', cookieStoreId, proxyInfo: FOREIGN, type: 'speculative' })), R.LOOPBACK, cookieStoreId)
  }
  assert.equal(reason(s, rq({ url: 'http://127.0.0.1:8080/', proxyInfo: FOREIGN })), R.REROUTED)
})

test('a check another proxy took blocks the container under its own reason', () => {
  const s = st({ containers: { 'firefox-container-1': TAKEN } })
  for (const route of [ROUTE, FOREIGN, null]) {
    assert.equal(reason(s, rq({ proxyInfo: route, routed: true })), R.CHECK_TAKEN)
  }
  // and the next check still gets through on its own route, so it can clear
  assert.equal(reason(s, probeReq()), R.PROBE)
  assert.equal(reason(s, probeReq({ proxyInfo: FOREIGN })), R.REROUTED)
})

test('the loopback toggle is not honoured before hydration', () => {
  const s = st({ ready: false, allowLocal: true })
  assert.equal(verdict(s, rq({ url: 'http://127.0.0.1/' })), 'block')
  assert.equal(reason(s, rq({ url: 'http://127.0.0.1/' })), R.NOT_READY)
})

test('isLoopbackUrl draws the line at real loopback', () => {
  for (const url of [
    'http://localhost/', 'http://localhost:3000/cb',
    'http://localhost./', 'http://127.0.0.1/', 'http://127.1.2.3:9999/',
    'http://127.1/', // the URL parser canonicalises IPv4 shorthand
    'http://0177.0.0.1/', 'http://2130706433/',
    'http://[::1]:8443/', 'http://[0:0:0:0:0:0:0:1]/'
  ]) {
    assert.equal(isLoopbackUrl(url), true, url)
  }
  for (const url of [
    'http://localhost.evil.com/', 'http://mylocalhost/', 'http://evil-localhost/',
    // *.localhost only stays on-machine while network.dns.offline-localhost
    // is at its default, and no API can read that
    'https://app.localhost/x', 'http://evil.com.localhost/',
    // userinfo is not the host, however much it looks like one
    'http://localhost@evil.com/', 'http://127.0.0.1@evil.com/',
    'http://128.0.0.1/', 'http://126.255.255.255/', 'http://10.0.0.1/',
    'http://192.168.1.1/', 'http://[::2]/', 'http://[::ffff:127.0.0.1]/',
    'http://127.0.0.1.evil.com/', 'not a url', ''
  ]) {
    assert.equal(isLoopbackUrl(url), false, url)
  }
})

test('a verified exit does not pass a request another proxy took over', () => {
  // a later listener's own proxy
  for (const proxyInfo of [
    FOREIGN,
    { type: 'direct' },
    { ...ROUTE, port: 1081 },
    { ...ROUTE, host: '10.124.0.21' },
    { ...ROUTE, type: 'http' },
    { host: UP.ip, port: UP.port },
    // the right server, answered by someone else: names would resolve
    // locally, or the connection would not be the container's own
    { ...ROUTE, proxyDNS: false },
    { ...ROUTE, proxyDNS: undefined },
    { ...ROUTE, connectionIsolationKey: 'firefox-container-2' },
    { ...ROUTE, connectionIsolationKey: undefined }
  ]) {
    const out = decide(st(), rq({ proxyInfo }))
    assert.equal(out.verdict, 'block', JSON.stringify(proxyInfo))
    assert.equal(out.reason, R.REROUTED, JSON.stringify(proxyInfo))
  }
  // the router gave it an exit and something took the proxy away: direct
  for (const proxyInfo of [null, undefined]) {
    assert.equal(reason(st(), rq({ proxyInfo, routed: true })), R.REROUTED, String(proxyInfo))
  }
  assert.equal(reason(st(), rq()), R.OK)
})

test('no route on a request the router never routed is not a strip', () => {
  // cache-only loads never get a route, so a bare one is not a strip
  for (const routed of [false, undefined]) {
    assert.equal(reason(st(), rq({ proxyInfo: null, routed })), R.OK, String(routed))
  }
  // which says nothing for a route someone else put there
  assert.equal(reason(st(), rq({ proxyInfo: FOREIGN, routed: false })), R.REROUTED)
})

test('a container on Tor is open only while both of its settings are in force', () => {
  const tor = { provider: 'tor', check: 'local', ip: '127.0.0.1', port: 9050, host: 'tor:tor', socksHost: '', health: 'unchecked' }
  const route = routeOf(tor)
  const on = (/** @type {unknown} */ locks, c = tor) => st({ containers: { 'firefox-container-1': c }, locks })
  assert.deepEqual(decide(on({ webrtc: true, prefetch: true }), rq({ proxyInfo: route })), { verdict: 'allow', reason: R.UNCHECKED })
  const lost = [
    [{ webrtc: false, prefetch: true }, R.TOR_WEBRTC], [{ webrtc: false, prefetch: false }, R.TOR_WEBRTC], [{ prefetch: true }, R.TOR_WEBRTC], [{}, R.TOR_WEBRTC], [undefined, R.TOR_WEBRTC], [null, R.TOR_WEBRTC],
    [{ webrtc: 'true', prefetch: true }, R.TOR_WEBRTC], [{ webrtc: 1, prefetch: true }, R.TOR_WEBRTC], [{ webrtc: {}, prefetch: true }, R.TOR_WEBRTC],
    [{ webrtc: true, prefetch: false }, R.TOR_PREFETCH], [{ webrtc: true }, R.TOR_PREFETCH], [{ webrtc: true, prefetch: 'true' }, R.TOR_PREFETCH], [{ webrtc: true, prefetch: 1 }, R.TOR_PREFETCH], [{ webrtc: true, prefetch: null }, R.TOR_PREFETCH]
  ]
  for (const [locks, why] of lost) {
    const at = JSON.stringify(locks)
    for (const type of ['main_frame', 'sub_frame', 'image', 'xmlhttprequest', 'websocket', 'beacon', 'other']) {
      assert.deepEqual(decide(on(locks), rq({ type, proxyInfo: route })), { verdict: 'block', reason: why }, `${type} ${at}`)
      assert.deepEqual(decide(on(locks), rq({ type, proxyInfo: null })), { verdict: 'block', reason: why }, `${type} ${at}`)
    }
    assert.equal(torLock(on(locks), tor), why, at)
    assert.deepEqual(gateState(on(locks), tor), { open: false, reason: why }, at)
    for (const health of ['unknown', 'down', 'nottor', 'checkfail']) {
      assert.equal(reason(on(locks, { ...tor, check: 'torproject', health }), rq({ proxyInfo: route })), why, health)
    }
    const s = on(locks)
    assert.deepEqual(decide(s, rq({ url: PROBE, cookieStoreId: 'firefox-default', proxyInfo: route, ...OURS })), { verdict: 'allow', reason: R.PROBE }, at)
    for (const c of [UP, CUSTOM_UP, TUNNEL_UP, { ...CUSTOM_UP, check: 'off', health: 'unchecked' }, { ...CUSTOM_UP, check: 'torproject' }]) {
      assert.deepEqual(decide(on(locks, c), rq({ proxyInfo: routeOf(c) })), { verdict: 'allow', reason: exitState(c).reason }, `${c.provider}/${c.check} ${at}`)
      assert.equal(torLock(on(locks, c), c), '')
      assert.deepEqual(gateState(on(locks, c), c), exitState(c))
    }
    assert.deepEqual(decide(on(locks), rq({ cookieStoreId: 'firefox-container-2', proxyInfo: null })), { verdict: 'allow', reason: R.UNMANAGED }, at)
  }
  assert.equal(torLock(on({ webrtc: true, prefetch: true }), tor), '')
  assert.deepEqual(gateState(on({ webrtc: true, prefetch: true }), tor), exitState(tor))
  assert.equal(torLock(on({}), undefined), '')
})

test('each of Tor\'s settings is in force only on Firefox\'s own word for it', () => {
  assert.equal(webrtcLocked({ value: 'proxy_only', levelOfControl: 'controlled_by_this_extension' }), true)
  for (const levelOfControl of ['controlled_by_other_extensions', 'not_controllable', 'controllable_by_this_extension', undefined, '']) {
    assert.equal(webrtcLocked({ value: 'proxy_only', levelOfControl }), false, String(levelOfControl))
  }
  for (const value of ['default', 'default_public_and_private_interfaces', 'disable_non_proxied_udp', 'PROXY_ONLY', '', undefined, true]) {
    assert.equal(webrtcLocked({ value, levelOfControl: 'controlled_by_this_extension' }), false, String(value))
  }
  for (const levelOfControl of ['controlled_by_this_extension', 'controlled_by_other_extensions', 'not_controllable', 'controllable_by_this_extension', undefined]) {
    assert.equal(prefetchOff({ value: false, levelOfControl }), true, String(levelOfControl))
    for (const value of [true, undefined, null, 0, '', 'false']) assert.equal(prefetchOff({ value, levelOfControl }), false, String(value))
  }
  for (const none of [undefined, null, 'proxy_only', false, 7, []]) {
    assert.equal(webrtcLocked(none), false)
    assert.equal(prefetchOff(none), false)
  }
})

test('while the stored assignments cannot be read nothing passes, and the reason says which', () => {
  for (const damaged of ['null', 'text, 3 characters', 'a list of 2 entries']) {
    for (const containers of [{}, { 'firefox-container-1': UP }]) {
      const s = st({ ready: false, damaged, containers, strict: false, allowLocal: true, issued: new Map() })
      for (const cookieStoreId of ['firefox-container-1', 'firefox-container-2', 'firefox-default', 'firefox-private', undefined]) {
        for (const over of [{}, { proxyInfo: null }, { url: 'http://127.0.0.1:8080/', proxyInfo: null }, { type: 'speculative' }, { type: 'image', proxyInfo: FOREIGN }]) {
          assert.deepEqual(decide(s, rq({ cookieStoreId, ...over })), { verdict: 'block', reason: R.DAMAGED }, `${cookieStoreId} ${JSON.stringify(over)}`)
        }
      }
    }
  }
  assert.equal(reason(st({ ready: false }), rq()), R.NOT_READY)
  assert.equal(reason(st({ ready: false, damaged: '' }), rq()), R.NOT_READY)
  assert.deepEqual(decide(st({ damaged: 'null' }), rq()), { verdict: 'allow', reason: R.OK })
})

test('a request the router answered with no exit does not pass once its container has one', () => {
  const open = [UP, CUSTOM_UP, TUNNEL_UP, cfg('tor', 'local', 'unchecked'), cfg('custom', 'off', 'unchecked'), cfg('custom', 'reach', 'reachable')]
  for (const c of open) {
    const s = st({ containers: { 'firefox-container-1': c } })
    for (const type of ['main_frame', 'sub_frame', 'xmlhttprequest', 'image', 'websocket', 'beacon']) {
      for (const proxyInfo of [null, undefined]) {
        const label = `${c.provider}/${c.check} ${type}`
        assert.deepEqual(decide(s, rq({ type, proxyInfo, routed: false, unrouted: true })), { verdict: 'block', reason: R.NOT_READY }, label)
        assert.equal(verdict(s, rq({ type, proxyInfo, routed: false })), 'allow', label)
        assert.equal(verdict(s, rq({ type, proxyInfo, routed: false, unrouted: false })), 'allow', label)
        for (const unrouted of ['true', 1, {}, null]) assert.equal(verdict(s, rq({ type, proxyInfo, routed: false, unrouted })), 'allow', label)
      }
      assert.equal(verdict(s, rq({ type, proxyInfo: routeOf(c), routed: true, unrouted: true })), 'allow')
      assert.equal(reason(s, rq({ type, proxyInfo: FOREIGN, unrouted: true })), R.REROUTED)
    }
    for (const url of ['http://localhost:8080/', 'http://127.0.0.1:8080/', 'http://app.localhost/']) {
      assert.equal(verdict(s, rq({ url, proxyInfo: null, routed: false, unrouted: true })), 'allow', url)
    }
  }
  assert.equal(reason(st({ containers: { 'firefox-container-1': DOWN } }), rq({ proxyInfo: null, unrouted: true })), R.PROXY_DOWN)
  assert.deepEqual(decide(st(), rq({ cookieStoreId: 'firefox-container-2', proxyInfo: null, unrouted: true })), { verdict: 'allow', reason: R.UNMANAGED })
  assert.deepEqual(decide(st({ strict: false }), rq({ cookieStoreId: undefined, proxyInfo: null, unrouted: true })), { verdict: 'allow', reason: R.UNATTRIBUTED })
})

test('a tracker Firefox cancelled before routing it is blocked without the alarm', () => {
  // tracking protection reports its cancels before proxy resolution, then the
  // router runs anyway
  const bare = { proxyInfo: null, routed: true, routedAt: 1000 }
  for (const type of ['xmlhttprequest', 'script', 'image', 'sub_frame', 'beacon', 'ping', 'websocket']) {
    for (const timeStamp of [990, 999, 1000]) {
      assert.deepEqual(decide(st(), rq({ ...bare, type, timeStamp })), { verdict: 'block', reason: R.PRE_ROUTE }, `${type} at ${timeStamp}`)
    }
    // a strip comes after the router
    assert.deepEqual(decide(st(), rq({ ...bare, type, timeStamp: 1001 })), { verdict: 'block', reason: R.REROUTED }, type)
    // a hop whose route is used up, or a websocket not routed for its channel yet
    assert.deepEqual(decide(st(), rq({ ...bare, type, routedAt: Infinity, timeStamp: 5000 })), { verdict: 'block', reason: R.PRE_ROUTE }, type)
    // Firefox may leave proxyInfo out rather than null it
    assert.equal(reason(st(), rq({ ...bare, type, proxyInfo: undefined, timeStamp: 999 })), R.PRE_ROUTE, type)
  }
  // tracking protection never blocks the page itself
  for (const timeStamp of [999, 1000, 1001]) {
    assert.equal(reason(st(), rq({ ...bare, timeStamp })), R.REROUTED, String(timeStamp))
  }
  assert.equal(reason(st(), rq({ ...bare, routedAt: Infinity, timeStamp: 999 })), R.REROUTED)
  // without both times there is nothing to tell it from a strip
  for (const times of [
    { timeStamp: 999, routedAt: undefined }, { timeStamp: undefined }, { timeStamp: NaN }, { routedAt: NaN, timeStamp: 999 },
    { timeStamp: null }, { timeStamp: '999' }, { routedAt: null, timeStamp: -1 }, { routedAt: '1000', timeStamp: 999 }
  ]) {
    assert.equal(reason(st(), rq({ ...bare, type: 'script', ...times })), R.REROUTED, JSON.stringify(times))
  }
  // a proxy someone else put there is a takeover whenever it was stamped
  for (const proxyInfo of [FOREIGN, { type: 'direct' }, { ...ROUTE, proxyDNS: false }]) {
    assert.equal(reason(st(), rq({ ...bare, proxyInfo, type: 'script', timeStamp: 999 })), R.REROUTED, JSON.stringify(proxyInfo))
  }
  // and the rules above the route check still come first
  assert.equal(reason(st({ containers: { 'firefox-container-1': DOWN } }), rq({ ...bare, type: 'script', timeStamp: 999 })), R.PROXY_DOWN)
  assert.equal(reason(st(), rq({ ...bare, url: 'http://app.localhost/', type: 'script', timeStamp: 999 })), R.OK)
  assert.equal(reason(st(), rq({ proxyInfo: null, routed: false, type: 'script', timeStamp: 999 })), R.OK)
})

test('the route check is about managed containers only', () => {
  // someone else's proxy in a container Bulkhead does not manage is that
  // extension's business, and a probe is routed by token, not by container
  assert.equal(reason(st(), rq({ cookieStoreId: 'firefox-container-2', proxyInfo: FOREIGN })), R.UNMANAGED)
  assert.equal(reason(st(), probeReq()), R.PROBE)
})

test('names Firefox never proxies are not mistaken for a takeover', () => {
  // these arrive with no proxy under default prefs; blocking them breaks
  // local dev servers and sign-in callbacks
  for (const url of [
    'http://127.0.0.1:8080/', 'http://localhost:3000/', 'http://[::1]/',
    'http://app.localhost/', 'http://a.b.localhost:8443/x', 'http://app.localhost./'
  ]) {
    assert.equal(reason(st(), rq({ url, proxyInfo: null, routed: true })), R.OK, url)
    // the exemption covers a missing route, never someone else's
    assert.equal(reason(st(), rq({ url, proxyInfo: FOREIGN })), R.REROUTED, url)
  }
  for (const url of ['http://localhost.evil.com/', 'http://127.0.0.1.evil.com/', 'http://example.com/']) {
    assert.equal(reason(st(), rq({ url, proxyInfo: null, routed: true })), R.REROUTED, url)
  }
})

test('neverProxied stops at the names Firefox itself keeps local', () => {
  for (const url of ['http://localhost/', 'http://127.4.5.6/', 'http://[::1]:80/', 'http://x.localhost/', 'http://X.LOCALHOST/', 'http://x.localhost./']) {
    assert.equal(neverProxied(url), true, url)
  }
  for (const url of ['http://localhost.example/', 'http://xlocalhost/', 'http://10.0.0.1/', 'http://[::2]/', 'not a url', '']) {
    assert.equal(neverProxied(url), false, url)
  }
})

test('routedThrough wants the exit itself, as the router built it', () => {
  assert.equal(routedThrough(ROUTE, UP, 'firefox-container-1'), true)
  const named = { ...CUSTOM_UP, ip: 'Proxy.Example' }
  assert.equal(routedThrough({ ...routeOf(named), host: 'proxy.example' }, named, 'firefox-container-1'), true)
  for (const via of [
    null, undefined, {}, FOREIGN,
    { ...ROUTE, type: 'socks4' }, { ...ROUTE, type: 'direct' },
    { ...ROUTE, proxyDNS: false }, { ...ROUTE, connectionIsolationKey: '' }
  ]) {
    assert.equal(routedThrough(via, UP, 'firefox-container-1'), false, JSON.stringify(via))
  }
  // the key is per container: one container's route is not another's
  assert.equal(routedThrough(ROUTE, UP, 'firefox-container-2'), false)
})

test('a route carries the exit\'s own login name, or none where the exit has none', () => {
  const id = 'firefox-container-1'
  const login = { ...CUSTOM_UP, username: 'alice', password: 'pw' }
  const own = { ...routeOf(login), username: 'alice' }
  assert.equal(routedThrough(own, login, id), true)
  assert.equal(reason(st({ containers: { [id]: login } }), rq({ proxyInfo: own })), R.OK)
  for (const username of ['bob', 'Alice', 'alice ', ' alice', 'alic', '', null, undefined, TOR_USER]) {
    const via = { ...own, username }
    assert.equal(routedThrough(via, login, id), false, String(username))
    assert.deepEqual(decide(st({ containers: { [id]: login } }), rq({ proxyInfo: via })), { verdict: 'block', reason: R.REROUTED }, String(username))
  }
  for (const c of [CUSTOM_UP, UP, TUNNEL_UP, { ...CUSTOM_UP, username: '' }, { ...CUSTOM_UP, username: undefined, password: 'pw' }]) {
    for (const username of [null, undefined, '']) {
      assert.equal(routedThrough({ ...routeOf(c), username }, c, id), true, `${c.host} ${String(username)}`)
    }
    for (const username of ['alice', ' ', TOR_USER]) {
      const via = { ...routeOf(c), username }
      assert.equal(routedThrough(via, c, id), false, `${c.host} ${username}`)
      assert.equal(reason(st({ containers: { [id]: c } }), rq({ proxyInfo: via })), R.REROUTED, `${c.host} ${username}`)
    }
  }
  // Firefox reports the name as the bytes it sends, UTF-8, one character
  // for each (measured on ESR 153 and 160)
  const wide = { ...CUSTOM_UP, username: 'us\u00e9r-\u0101-\ud83d\ude00', password: 'pw' }
  const sent = 'us\u00c3\u00a9r-\u00c4\u0081-\u00f0\u009f\u0098\u0080'
  assert.equal(routedThrough({ ...routeOf(wide), username: sent }, wide, id), true)
  assert.equal(routedThrough({ ...routeOf(wide), username: wide.username }, wide, id), false)
  const s = st({ containers: { [id]: { ...login, health: 'unknown' } } })
  assert.equal(verdict(s, probeReq({ proxyInfo: own })), 'allow')
  assert.deepEqual(decide(s, probeReq({ proxyInfo: { ...own, username: 'bob' } })), { verdict: 'block', reason: R.REROUTED })
  assert.deepEqual(decide(s, probeReq({ proxyInfo: routeOf(login) })), { verdict: 'block', reason: R.REROUTED })
})

test('a probe only counts when it travelled through the assigned server', () => {
  // Reachability is not proof: a refused SOCKS connection fails over, and
  // that failover answers 200 from the user's own address.
  const c = { ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 's', health: 'up' }
  assert.equal(probeTraversed({ host: '10.124.0.20', port: 1080 }, c), true)
  // went direct -- Firefox attaches no proxyInfo at all
  assert.equal(probeTraversed(null, c), false)
  assert.equal(probeTraversed(undefined, c), false)
  assert.equal(probeTraversed({}, c), false)
  // answered, but through something else
  assert.equal(probeTraversed({ host: '10.124.0.99', port: 1080 }, c), false)
  assert.equal(probeTraversed({ host: '10.124.0.20', port: 9050 }, c), false)
  assert.equal(probeTraversed({ host: '10.124.0.20', port: 1080 }, undefined), false)
  // a custom exit may carry a name, and Firefox echoes it back as it likes
  const named = { ip: 'Tunnel.Local', port: 9050, host: 'custom:x', socksHost: '', custom: true }
  assert.equal(probeTraversed({ host: 'tunnel.local', port: 9050 }, named), true)
  // the default port is implied on both sides or neither
  const noPort = { ip: '127.0.0.1', port: 1080, host: 'custom:y', socksHost: '', custom: true }
  assert.equal(probeTraversed({ host: '127.0.0.1', port: 1080 }, noPort), true)
})

test('the router refuses everything until settings are read', () => {
  const types = ['main_frame', 'sub_frame', 'xmlhttprequest', 'image', 'websocket', 'speculative', 'other']
  const labels = ['firefox-default', 'firefox-private', 'firefox-container-1', 'firefox-container-9', undefined]
  for (const strict of [true, false]) {
    for (const containers of [{}, { 'firefox-container-1': UP }, { 'firefox-default': UP }]) {
      for (const type of types) {
        for (const cookieStoreId of labels) {
          for (const tabId of [-1, 3]) {
            const req = { type, tabId, cookieStoreId }
            assert.equal(refusesRoute(st({ ready: false, strict, containers }), req), true, `${type} ${cookieStoreId}`)
            // once they are, only the preconnect and thumbnail rules are left
            const read = st({ strict, containers })
            const thumbnail = type === 'main_frame' && tabId === -1 && String(cookieStoreId).startsWith('firefox-container-') && Object.keys(containers).length > 0
            assert.equal(refusesRoute(read, req), refusesPreconnect(read, req) || thumbnail, `${type} ${cookieStoreId} ${tabId} read`)
            if (type !== 'speculative') assert.equal(refusesRoute(read, req), thumbnail, `${type} ${cookieStoreId} ${tabId} read`)
          }
        }
      }
    }
  }
})

test('a request the router refused is blocked as not ready, never as a takeover', () => {
  assert.equal(routedNowhere(NOWHERE), true)
  for (const via of [null, undefined, {}, ROUTE, FOREIGN, { ...NOWHERE, host: 'bulkhead.invalid.example' }]) {
    assert.equal(routedNowhere(via), false, JSON.stringify(via))
  }
  const nowhere = (over = {}) => rq({ proxyInfo: NOWHERE, ...over })
  // refused before settings were read, gated after the exit checked out
  assert.deepEqual(decide(st(), nowhere()), { verdict: 'block', reason: R.NOT_READY })
  assert.deepEqual(decide(st(), nowhere({ type: 'xmlhttprequest' })), { verdict: 'block', reason: R.NOT_READY })
  // unmanaged is blocked too, it would only hit a proxy error
  for (const strict of [true, false]) {
    assert.equal(reason(st({ strict, containers: {} }), nowhere()), R.NOT_READY)
    assert.equal(verdict(st({ strict, containers: {} }), nowhere({ cookieStoreId: 'firefox-default' })), 'block')
    assert.equal(verdict(st({ strict }), nowhere({ cookieStoreId: 'firefox-container-2' })), 'block')
    assert.equal(verdict(st({ strict }), nowhere({ cookieStoreId: undefined })), 'block')
  }
  // loopback on a profile that proxies it
  const local = { url: 'http://127.0.0.1:8080/callback' }
  assert.equal(reason(st({ allowLocal: true }), nowhere(local)), R.NOT_READY)
  assert.equal(reason(st({ allowLocal: true, containers: {} }), nowhere(local)), R.NOT_READY)
  // same for a container still waiting on its check
  assert.equal(reason(st({ containers: { 'firefox-container-1': UNKNOWN } }), nowhere()), R.NOT_READY)
  // a check sent nowhere stays a stopped check
  assert.deepEqual(decide(st(), probeReq({ proxyInfo: NOWHERE })), { verdict: 'block', reason: R.REROUTED })
})

test('a removed container\'s id is an exit nothing can route, whatever the assignments say', () => {
  const GONE = 'firefox-container-1'
  const gone = (over = {}) => st({ removed: new Set([GONE]), ...over })
  const held = [undefined, UP, DOWN, UNKNOWN, CUSTOM_UP, TOR_LOCAL, { ...UP, ip: '', port: 0 }]
  const routes = [ROUTE, null, undefined, FOREIGN, NOWHERE, routeOf(CUSTOM_UP), routeOf(TOR_LOCAL), { type: 'direct' }]
  const types = ['main_frame', 'sub_frame', 'xmlhttprequest', 'websocket', 'beacon', 'ping', 'image', 'speculative', 'other']
  let judged = 0
  for (const c of held) {
    for (const strict of [true, false]) {
      for (const allowLocal of [true, false]) {
        for (const proxyInfo of routes) {
          for (const type of types) {
            for (const notes of [{}, { routed: true, routedAt: 5, timeStamp: 9 }, { routed: true, routedAt: 9, timeStamp: 5 }, { unrouted: true }]) {
              const s = gone({ strict, allowLocal, containers: c ? { [GONE]: c } : {} })
              const out = decide(s, rq({ cookieStoreId: GONE, type, proxyInfo, ...notes }))
              const at = JSON.stringify([c && c.health, strict, allowLocal, proxyInfo, type, notes])
              assert.equal(out.verdict, 'block', at)
              const early = proxyInfo === NOWHERE && type !== 'speculative' ? R.NO_PROXY : type === 'speculative' && strict ? R.SPECULATIVE : R.NO_PROXY
              assert.equal(out.reason, early, at)
              judged++
            }
          }
        }
      }
    }
  }
  assert.equal(judged, held.length * 2 * 2 * routes.length * types.length * 4)
  const local = rq({ cookieStoreId: GONE, url: 'http://127.0.0.1:8080/callback', proxyInfo: null })
  assert.deepEqual(decide(gone({ allowLocal: true }), local), { verdict: 'allow', reason: R.LOOPBACK })
  assert.equal(verdict(gone(), local), 'block')
  assert.equal(verdict(gone({ allowLocal: true }), { ...local, proxyInfo: FOREIGN }), 'block')
  assert.equal(reason(gone({ ready: false }), rq({ cookieStoreId: GONE })), R.NOT_READY)
  assert.equal(usableProxy(configOf(gone(), GONE)), false)
  assert.equal(exitState(configOf(gone(), GONE)).reason, R.NO_PROXY)
  for (const strict of [true, false]) {
    for (const containers of [{}, { [GONE]: UP }, { 'firefox-container-2': UP }]) {
      for (const tabId of [-1, 4]) assert.equal(refusesPreconnect(gone({ strict, containers }), { type: 'speculative', tabId, cookieStoreId: GONE }), true)
    }
  }
  const beside = st({ removed: new Set([GONE]), containers: { 'firefox-container-2': UP } })
  assert.deepEqual(decide(beside, rq({ cookieStoreId: 'firefox-container-2', proxyInfo: routeOf(UP, 'firefox-container-2') })), { verdict: 'allow', reason: R.OK })
  assert.deepEqual(decide(beside, rq({ cookieStoreId: 'firefox-container-11', proxyInfo: null })), { verdict: 'allow', reason: R.UNMANAGED })
  assert.equal(configOf(beside, 'firefox-container-11'), undefined)
  for (const removed of [undefined, null, [GONE], { [GONE]: true }, GONE]) {
    assert.deepEqual(decide(st({ removed }), rq()), { verdict: 'allow', reason: R.OK }, String(removed))
    assert.equal(configOf(st({ removed }), GONE), UP)
  }
  const only = gone({ containers: {} })
  assert.equal(limitsWebRTC(only), false)
  assert.equal(refusesPreview(only, { type: 'main_frame', tabId: -1, requestHeaders: [{ name: 'X-Firefox-Ai' }] }), false)
  assert.equal(refusesPreconnect(only, { type: 'speculative', tabId: 3, cookieStoreId: 'firefox-default' }), true)
})

test('a preconnect under another label is refused while a number is closed, as while one has an exit', () => {
  const GONE = 'firefox-container-9'
  for (const containers of [{}, { 'firefox-container-2': { provider: 'mullvad', check: 'mullvad', ip: '10.124.0.1', port: 1080, health: 'up' } }]) {
    for (const removed of [new Set([GONE]), new Set([GONE, 'firefox-container-8'])]) {
      const closed = (/** @type {boolean} */ strict) => /** @type {any} */ ({ ready: true, strict, containers, removed, removedOn: new Map() })
      for (const cookieStoreId of ['firefox-default', 'firefox-private', 'firefox-container-3', undefined]) {
        assert.equal(refusesPreconnect(closed(true), { type: 'speculative', tabId: -1, cookieStoreId }), true, String(cookieStoreId))
        assert.equal(refusesPreconnect(closed(true), { type: 'speculative', tabId: 3, cookieStoreId }), true, String(cookieStoreId))
        assert.equal(refusesPreconnect(closed(false), { type: 'speculative', tabId: 3, cookieStoreId }), true, String(cookieStoreId))
        // allowed with Strict off and no tab, same as with an exit set
        assert.equal(refusesPreconnect(closed(false), { type: 'speculative', tabId: -1, cookieStoreId }), false, String(cookieStoreId))
        assert.equal(refusesPreconnect(closed(true), { type: 'main_frame', tabId: 3, cookieStoreId }), false, String(cookieStoreId))
      }
    }
  }
  // nothing assigned or closed, some of it malformed
  for (const removed of [new Set(), undefined, null, [GONE], { size: 1 }, GONE]) {
    assert.equal(refusesPreconnect(/** @type {any} */ ({ ready: true, strict: true, containers: {}, removed }), { type: 'speculative', tabId: 3, cookieStoreId: 'firefox-default' }), false, String(removed))
  }
})

test('what a removed container had goes on holding WebRTC and Link Preview while it is on record', () => {
  const GONE = 'firefox-container-1'
  const preview = { type: 'main_frame', tabId: -1, requestHeaders: [{ name: 'X-Firefox-Ai' }] }
  /** @param {unknown} had @param {object} [over] */
  const left = (had, over = {}) => st({ containers: {}, removed: new Set([GONE]), removedOn: new Map([[GONE, had]]), ...over })
  assert.equal(limitsWebRTC(left('exit')), true)
  assert.equal(limitsWebRTC(left('exit', { limitWebRTC: false })), false)
  assert.equal(refusesPreview(left('exit'), preview), true)
  assert.deepEqual(removedHold(left('exit')), { any: true, tor: false })
  for (const had of ['tor', 'unread', '', undefined, null, 7, 'EXIT', ['exit'], {}]) {
    for (const limitWebRTC of [true, false, undefined]) {
      assert.equal(limitsWebRTC(left(had, { limitWebRTC })), true, `${JSON.stringify(had)} ${limitWebRTC}`)
      for (const strict of [true, false]) assert.equal(refusesPreview(left(had, { limitWebRTC, strict }), preview), true, JSON.stringify(had))
    }
    assert.deepEqual(removedHold(left(had)), { any: true, tor: true }, JSON.stringify(had))
  }
  assert.equal(limitsWebRTC(st({ limitWebRTC: false })), false)
  assert.equal(limitsWebRTC(st({ limitWebRTC: false, removedOn: new Map([[GONE, 'tor']]) })), true)
  assert.equal(limitsWebRTC(st({ limitWebRTC: false, removedOn: new Map([[GONE, 'exit']]) })), false)
  assert.equal(limitsWebRTC(st({ removedOn: new Map([[GONE, 'exit']]) })), true)
  const many = new Map(Array.from({ length: 50 }, (_, i) => [`firefox-container-${i + 10}`, 'exit']))
  assert.deepEqual(removedHold(st({ removedOn: many })), { any: true, tor: false })
  assert.deepEqual(removedHold(st({ removedOn: new Map([...many, [GONE, 'tor']]) })), { any: true, tor: true })
  // an exit still kept for a blocked number holds as one in force does
  for (const [c, tor] of /** @type {[any, boolean][]} */ ([[{ provider: 'custom' }, false], [{ provider: 'tor' }, true]])) {
    for (const removedOn of [new Map(), undefined]) {
      const s = st({ containers: {}, removedOn, heldExit: new Map([[GONE, c]]) })
      assert.deepEqual([removedHold(s), limitsWebRTC(s), limitsWebRTC({ ...s, limitWebRTC: false }), refusesPreview(s, preview)], [{ any: true, tor }, true, tor, true])
    }
  }
  assert.equal(limitsWebRTC(left('tor', { ready: false })), null)
  assert.equal(refusesPreview(left('exit', { ready: false }), preview), true)
  for (const removedOn of [undefined, null, new Map(), [[GONE, 'tor']], { [GONE]: 'tor' }, new Set([GONE]), 'tor']) {
    const s = st({ containers: {}, removed: new Set([GONE]), removedOn })
    assert.equal(limitsWebRTC(s), false, String(removedOn))
    assert.equal(refusesPreview(s, preview), false, String(removedOn))
    assert.deepEqual(removedHold(s), { any: false, tor: false })
  }
  for (const had of ['tor', 'exit', 'unread']) {
    assert.equal(refusesPreconnect(left(had), { type: 'speculative', tabId: 3, cookieStoreId: 'firefox-default' }), true)
    assert.equal(refusesStatus(left(had), { tabId: -1, method: 'POST', type: 'other', cookieStoreId: 'firefox-default', requestHeaders: [{ name: 'Content-Type', value: 'application/ocsp-request' }] }), false)
    assert.deepEqual(decide(left(had), rq({ cookieStoreId: GONE, proxyInfo: null })), { verdict: 'block', reason: R.NO_PROXY })
  }
})

test('a certificate status request is refused only while a container is on Tor and its own label has no exit', () => {
  // as the proxy listener is shown one (measured on 153.6.0esr and 160.0b2)
  const TYPE = { name: 'Content-Type', value: 'application/ocsp-request' }
  const ask = (over = {}) => ({ url: 'http://ocsp.ca.example/', method: 'POST', type: 'other', tabId: -1, frameId: -1, parentFrameId: -1, cookieStoreId: 'firefox-default', incognito: false, originUrl: undefined, documentUrl: undefined, thirdParty: false, requestHeaders: [{ name: 'Host', value: 'ocsp.ca.example' }, { name: 'Accept', value: '*/*' }, TYPE, { name: 'Content-Length', value: '75' }], ...over })
  const TOR = 'firefox-container-5'
  const onTor = (over = {}) => st({ containers: { [TOR]: TOR_LOCAL, 'firefox-container-1': UP }, ...over })
  assert.equal(refusesStatus(onTor(), ask()), true)
  for (const tor of [TOR_LOCAL, { ...TOR_LOCAL, health: 'down' }, { ...TOR_LOCAL, check: 'torproject', health: 'unknown' }, { ...TOR_LOCAL, ip: '', port: 0 }]) {
    assert.equal(refusesStatus(st({ containers: { [TOR]: tor } }), ask()), true)
  }
  for (const own of [TUNNEL_UP, TUNNEL_UNKNOWN, CUSTOM_UP, CUSTOM_DOWN, TOR_LOCAL]) {
    assert.equal(refusesStatus(onTor({ containers: { [TOR]: TOR_LOCAL, 'firefox-default': own } }), ask()), false, own.host)
  }
  for (const own of [{ ...UP, ip: '' }, { ...UP, port: 0 }, { provider: '', ip: '', port: 0 }, {}]) {
    assert.equal(refusesStatus(onTor({ containers: { [TOR]: TOR_LOCAL, 'firefox-default': own } }), ask()), true)
  }
  for (const cookieStoreId of [undefined, null, '', 7, 'firefox-private', 'firefox-container-9', '__proto__']) assert.equal(refusesStatus(onTor(), ask({ cookieStoreId })), true, String(cookieStoreId))
  assert.equal(refusesStatus(onTor(), ask({ cookieStoreId: 'firefox-container-1' })), false)
  assert.equal(refusesStatus(onTor(), ask({ cookieStoreId: TOR })), false)
  assert.equal(refusesStatus(onTor({ removed: new Set(['firefox-container-1']) }), ask({ cookieStoreId: 'firefox-container-1' })), true)
  for (const containers of [{}, { 'firefox-container-1': UP }, { 'firefox-container-1': CUSTOM_UP, 'firefox-container-2': DOWN }, { 'firefox-container-1': { ...UP, provider: 'TOR' } }, { 'firefox-container-1': null }]) {
    for (const strict of [true, false]) assert.equal(refusesStatus(st({ containers, strict }), ask()), false, JSON.stringify(containers))
  }
  assert.equal(refusesStatus(st({ containers: {}, removed: new Set([TOR]) }), ask()), false)
  assert.equal(refusesStatus(onTor({ ready: false }), ask()), true)
  assert.equal(refusesStatus(st({ ready: false, containers: {} }), ask()), true)

  for (const h of [{ name: 'content-type', value: 'application/ocsp-request' }, { name: 'CONTENT-TYPE', value: 'Application/OCSP-Request' }, { name: 'Content-Type', value: ' application/ocsp-request ; charset=binary' }]) {
    assert.equal(refusesStatus(onTor(), ask({ requestHeaders: [h] })), true, JSON.stringify(h))
  }
  const not = [
    undefined, null, 'application/ocsp-request', {}, [],
    [{ name: 'Accept', value: 'application/ocsp-request' }],
    [{ name: 'Content-Type', value: 'application/ocsp-response' }],
    [{ name: 'Content-Type', value: 'application/ocsp-requests' }],
    [{ name: 'Content-Type', value: 'text/plain; application/ocsp-request' }],
    [{ name: 'Content-Type', value: 'application/json' }],
    [{ name: 'Content-Type' }], [{ name: 'Content-Type', value: 7 }], [{ value: 'application/ocsp-request' }], [null, 7, 'x'],
    [{ name: 'X-Content-Type', value: 'application/ocsp-request' }]
  ]
  for (const requestHeaders of not) assert.equal(refusesStatus(onTor(), ask({ requestHeaders })), false, JSON.stringify(requestHeaders))
  assert.equal(refusesStatus(onTor({ ready: false }), ask({ requestHeaders: [] })), false)
  for (const tabId of [0, 4, undefined, null, '-1']) assert.equal(refusesStatus(onTor(), ask({ tabId })), false, String(tabId))
  for (const method of ['GET', 'post', 'PUT', undefined, null]) assert.equal(refusesStatus(onTor(), ask({ method })), false, String(method))
  for (const none of [undefined, null, 'x', 7]) assert.equal(refusesStatus(onTor(), none), false)

  const LABELS = [['firefox-default', false], ['firefox-container-1', true], [undefined, false], ['firefox-private', false]]
  const SCRIPT = 'https://site.example/worker.js'
  const SENDERS = /** @type {[object, boolean][]} */ ([[{}, true], [{ type: 'xmlhttprequest', originUrl: SCRIPT, documentUrl: SCRIPT }, false], [{ type: 'xmlhttprequest', thirdParty: true }, false], [{ type: 'xmlhttprequest' }, false], [{ originUrl: SCRIPT }, false], [{ documentUrl: SCRIPT }, false], [{ thirdParty: true }, false]])
  let asked = 0
  for (const tor of [true, false]) {
    for (const pinned of [true, false]) {
      for (const ready of [true, false]) {
        for (const strict of [true, false]) {
          for (const allowLocal of [true, false]) {
            for (const marked of [true, false]) {
              for (const [cookieStoreId, exit] of LABELS) {
                for (const [sender, own] of SENDERS) {
                  const containers = { 'firefox-container-1': UP, ...(tor ? { [TOR]: TOR_LOCAL } : {}), ...(pinned ? { 'firefox-default': TUNNEL_UP } : {}) }
                  const has = exit || (cookieStoreId === 'firefox-default' && pinned)
                  const want = marked && own && (!ready || (tor && !has))
                  const out = refusesStatus(st({ containers, ready, strict, allowLocal }), ask({ cookieStoreId, ...sender, requestHeaders: marked ? [TYPE] : [{ name: 'Content-Type', value: 'application/json' }] }))
                  assert.equal(out, want, JSON.stringify({ tor, pinned, ready, strict, allowLocal, marked, cookieStoreId, sender }))
                  asked++
                }
              }
            }
          }
        }
      }
    }
  }
  assert.equal(asked, 256 * SENDERS.length)
})

test('a POST that a page or one of its workers dresses up as a certificate status request is none', () => {
  const TYPE = { name: 'content-type', value: 'application/ocsp-request' }
  const TOR = 'firefox-container-5'
  const onTor = (over = {}) => st({ containers: { [TOR]: TOR_LOCAL, 'firefox-container-1': UP }, ...over })
  const own = (over = {}) => ({ url: 'https://site.example/post', method: 'POST', type: 'other', tabId: -1, frameId: -1, parentFrameId: -1, cookieStoreId: 'firefox-default', incognito: false, originUrl: undefined, documentUrl: undefined, thirdParty: false, requestHeaders: [{ name: 'Host', value: 'site.example' }, TYPE, { name: 'Content-Length', value: '1' }], ...over })
  assert.equal(refusesStatus(onTor(), own()), true)
  // on 153.6.0esr Firefox's own comes with frame 0, so the frame tells nothing apart
  assert.equal(refusesStatus(onTor(), own({ frameId: 0 })), true)

  // as a proxy listener is shown each
  const PAGE = 'https://site.example/'
  const sent = {
    'a service worker': { type: 'xmlhttprequest', originUrl: `${PAGE}sw.js`, documentUrl: `${PAGE}sw.js` },
    'a shared worker': { type: 'xmlhttprequest', originUrl: `${PAGE}shared.js`, documentUrl: `${PAGE}shared.js` },
    'a shared worker with no address of its own': { type: 'xmlhttprequest', thirdParty: true },
    'a worker of a page': { type: 'xmlhttprequest', tabId: 4, frameId: 0, originUrl: `${PAGE}worker.js`, documentUrl: `${PAGE}worker.js` },
    'a page': { type: 'xmlhttprequest', tabId: 4, frameId: 0, originUrl: PAGE, documentUrl: PAGE },
    'a beacon': { type: 'beacon', tabId: 4, frameId: 0, originUrl: PAGE, documentUrl: PAGE }
  }
  for (const [who, shape] of Object.entries(sent)) {
    for (const cookieStoreId of ['firefox-default', 'firefox-container-9', 'firefox-private', undefined]) {
      for (const ready of [true, false]) {
        assert.equal(refusesStatus(onTor({ ready }), own({ ...shape, cookieStoreId })), false, `${who} ${cookieStoreId} ${ready}`)
      }
    }
  }

  for (const type of ['xmlhttprequest', 'beacon', 'ping', 'main_frame', 'sub_frame', 'script', 'image', 'websocket', 'csp_report', 'speculative', 'json', 'object', 'media', 'font', 'Other', 'OTHER', ' other', '', undefined, null, 1, ['other'], { type: 'other' }]) {
    assert.equal(refusesStatus(onTor(), own({ type })), false, `type ${JSON.stringify(type)}`)
    assert.equal(refusesStatus(onTor({ ready: false }), own({ type })), false, `type ${JSON.stringify(type)} unread`)
  }
  const from = [PAGE, `${PAGE}sw.js`, 'http://site.example/', SELF, OTHER_EXTENSION, 'moz-nullprincipal:{0b9d0c2e-7f5a-4c1d-9a55-3f0f6f2b8e11}', 'data:text/javascript,1', 'blob:https://site.example/0b9d0c2e', 'about:blank', 'null', 'x', ' ']
  for (const url of from) {
    assert.equal(refusesStatus(onTor(), own({ originUrl: url })), false, `origin ${url}`)
    assert.equal(refusesStatus(onTor(), own({ documentUrl: url })), false, `document ${url}`)
    assert.equal(refusesStatus(onTor(), own({ originUrl: url, documentUrl: url })), false, `both ${url}`)
    assert.equal(refusesStatus(onTor({ ready: false }), own({ originUrl: url })), false, `origin ${url} unread`)
    assert.equal(refusesStatus(onTor({ ready: false }), own({ documentUrl: url })), false, `document ${url} unread`)
  }
  for (const value of [0, 1, true, false, {}, [], Symbol.iterator]) {
    assert.equal(refusesStatus(onTor(), own({ originUrl: value })), false, `origin ${String(value)}`)
    assert.equal(refusesStatus(onTor(), own({ documentUrl: value })), false, `document ${String(value)}`)
  }
  for (const none of [undefined, null, '']) {
    assert.equal(refusesStatus(onTor(), own({ originUrl: none, documentUrl: none })), true, String(none))
  }
  assert.equal(refusesStatus(onTor(), own({ thirdParty: true })), false)
  assert.equal(refusesStatus(onTor({ ready: false }), own({ thirdParty: true })), false)
  for (const thirdParty of [false, undefined, null]) assert.equal(refusesStatus(onTor(), own({ thirdParty })), true, String(thirdParty))
  const bare = own()
  delete bare.originUrl
  delete bare.documentUrl
  delete bare.thirdParty
  assert.equal(refusesStatus(onTor(), bare), true)

  for (const shape of [sent['a service worker'], sent['a shared worker'], sent['a shared worker with no address of its own']]) {
    for (const cookieStoreId of ['firefox-default', 'firefox-container-9']) {
      assert.deepEqual(decide(onTor(), rq({ ...own({ ...shape, cookieStoreId }), proxyInfo: null })), { verdict: 'allow', reason: R.UNMANAGED }, cookieStoreId)
    }
  }
})

test('Firefox\'s own related-origin request is refused while anything is assigned, and a site\'s request to that address never', () => {
  // checked against 153.6.0esr and 160.0b2
  const ask = (over = {}) => ({ url: 'https://other.example/.well-known/webauthn', method: 'GET', type: 'xmlhttprequest', tabId: -1, frameId: -1, parentFrameId: -1, cookieStoreId: 'firefox-default', incognito: false, originUrl: undefined, documentUrl: undefined, thirdParty: false, ...over })
  const GONE = 'firefox-container-7'
  for (const strict of [true, false]) {
    for (const allowLocal of [true, false]) {
      for (const c of [UP, DOWN, UNKNOWN, CUSTOM_UP, TOR_LOCAL, { ...UP, ip: '', port: 0 }]) {
        for (const id of ['firefox-container-1', 'firefox-default', 'firefox-private']) {
          const s = st({ strict, allowLocal, containers: { [id]: c } })
          assert.equal(refusesPasskeyLookup(s, ask()), true, id)
          assert.equal(refusesPasskeyLookup(s, ask({ frameId: 0 })), true, id)
        }
      }
      assert.equal(refusesPasskeyLookup(st({ strict, allowLocal, containers: { 'firefox-container-1': DOWN, 'firefox-default': CUSTOM_UP } }), ask()), true)
      for (const removed of [undefined, new Set()]) assert.equal(refusesPasskeyLookup(st({ strict, allowLocal, containers: {}, removed }), ask()), false)
      // a blocked number is all that is left of a deleted container after a restart
      assert.equal(refusesPasskeyLookup(st({ strict, allowLocal, containers: {}, removed: new Set([GONE]), removedOn: new Map() }), ask()), true)
      // the rest of a request that was refused
      for (const containers of [{}, { 'firefox-container-1': UP }]) {
        const later = ask({ url: 'https://landed.example/any?x=1' })
        assert.equal(refusesPasskeyLookup(st({ strict, allowLocal, containers }), later, true), true)
        for (const before of [false, undefined]) assert.equal(refusesPasskeyLookup(st({ strict, allowLocal, containers }), later, before), false)
        // one that may have been refused, and is not known to be another's
        for (const over of [{}, { thirdParty: true }, { frameId: 0 }, { cookieStoreId: 'firefox-container-9' }, { cookieStoreId: undefined }]) assert.equal(refusesPasskeyLookup(st({ strict, allowLocal, containers }), { ...later, ...over }, false, true), true, JSON.stringify(over))
        for (const over of [{ tabId: 4 }, { method: 'POST' }, { type: 'main_frame' }, { type: 'other' }, { originUrl: 'https://site.example/' }, { documentUrl: 'https://site.example/' }]) assert.equal(refusesPasskeyLookup(st({ strict, allowLocal, containers }), { ...later, ...over }, false, true), false, JSON.stringify(over))
        for (const maybe of [false, undefined]) assert.equal(refusesPasskeyLookup(st({ strict, allowLocal, containers }), later, false, maybe), false)
      }
      assert.equal(refusesPasskeyLookup(st({ strict, containers: {}, removed: new Set([GONE]), removedOn: new Map([[GONE, 'exit']]) }), ask()), true)
      for (const containers of [{}, { 'firefox-container-1': UP }]) assert.equal(refusesPasskeyLookup(st({ strict, ready: false, containers }), ask()), true)
    }
  }

  const PAGE = 'https://site.example/'
  // each as a proxy listener is shown it, measured on the same builds
  const sent = {
    'a page': { tabId: 4, frameId: 0, originUrl: PAGE, documentUrl: PAGE },
    'a page asking another site': { tabId: 4, frameId: 0, originUrl: PAGE, documentUrl: PAGE, thirdParty: true },
    'a worker of a page': { tabId: 4, frameId: 0, originUrl: `${PAGE}w.js`, documentUrl: `${PAGE}w.js` },
    'a sandboxed frame or a worker with no address of its own': { tabId: 4, frameId: 0, thirdParty: true },
    'a shared or service worker': { originUrl: `${PAGE}sw.js`, documentUrl: `${PAGE}sw.js` },
    'a shared worker with no address of its own': { thirdParty: true },
    'a shared worker from a blob': { originUrl: PAGE, documentUrl: PAGE, thirdParty: true },
    'another extension': { originUrl: OTHER_EXTENSION, documentUrl: OTHER_EXTENSION },
    'this page': { originUrl: SELF, documentUrl: SELF }
  }
  for (const [who, shape] of Object.entries(sent)) {
    for (const cookieStoreId of ['firefox-default', 'firefox-container-1', 'firefox-container-9', 'firefox-private', undefined]) {
      for (const ready of [true, false]) assert.equal(refusesPasskeyLookup(st({ ready }), ask({ ...shape, cookieStoreId })), false, `${who} ${cookieStoreId} ${ready}`)
    }
  }

  const s = st()
  for (const cookieStoreId of ['firefox-container-1', 'firefox-container-9', 'firefox-private']) assert.equal(refusesPasskeyLookup(s, ask({ cookieStoreId })), false, cookieStoreId)
  // what can't be told goes nowhere
  for (const cookieStoreId of [undefined, null, '', 7]) assert.equal(refusesPasskeyLookup(s, ask({ cookieStoreId })), true, String(cookieStoreId))
  for (const tabId of [0, 4, undefined, null, '-1']) assert.equal(refusesPasskeyLookup(s, ask({ tabId })), false, String(tabId))
  for (const method of ['POST', 'HEAD', 'OPTIONS', 'get', undefined, null]) assert.equal(refusesPasskeyLookup(s, ask({ method })), false, String(method))
  for (const type of ['other', 'main_frame', 'sub_frame', 'script', 'image', 'json', 'beacon', 'speculative', 'XMLHttpRequest', '', undefined, null]) assert.equal(refusesPasskeyLookup(s, ask({ type })), false, String(type))
  for (const url of [PAGE, 'data:text/javascript,1', 'about:blank', 'null', 0, false]) {
    assert.equal(refusesPasskeyLookup(s, ask({ originUrl: url })), false, String(url))
    assert.equal(refusesPasskeyLookup(s, ask({ documentUrl: url })), false, String(url))
  }
  for (const none of [undefined, null, '']) assert.equal(refusesPasskeyLookup(s, ask({ originUrl: none, documentUrl: none })), true, String(none))
  for (const incognito of [true, undefined]) assert.equal(refusesPasskeyLookup(s, ask({ incognito })), true, String(incognito))
  assert.equal(refusesPasskeyLookup(s, ask({ thirdParty: true })), false)
  for (const thirdParty of [false, undefined, null]) assert.equal(refusesPasskeyLookup(s, ask({ thirdParty })), true, String(thirdParty))
  for (const url of ['https://a.b.example/.well-known/webauthn', 'https://xn--bcher-kva.example/.well-known/webauthn', 'https://localhost/.well-known/webauthn', 'https://[::1]/.well-known/webauthn', 'https://[2001:db8::7]/.well-known/webauthn', 'https://192.0.2.7/.well-known/webauthn', 'https://other.example./.well-known/webauthn', 'https://other.example:8443/.well-known/webauthn', 'https://user@other.example/.well-known/webauthn', 'https://other.example/.well-known/webauthn?x=1', 'https://other.example/.well-known/webauthn#x']) assert.equal(refusesPasskeyLookup(s, ask({ url })), true, url)
  for (const url of [
    'http://other.example/.well-known/webauthn', 'https://other.example/.well-known/webauthn/', 'https://other.example/.well-known/webauthn2',
    'https://other.example/x/.well-known/webauthn', 'https://other.example/?/.well-known/webauthn', 'https://other.example/#/.well-known/webauthn', 'https://other.example/.well-known/WebAuthn', 'https://other.example/xwell-known/webauthn',
    'https:///.well-known/webauthn', 'xhttps://other.example/.well-known/webauthn', 'https://other.example/', '', undefined, null, 7
  ]) assert.equal(refusesPasskeyLookup(s, ask({ url })), false, String(url))
  for (const none of [undefined, null, 'x', 7]) assert.equal(refusesPasskeyLookup(s, none), false)
})

test('WebRTC is limited while anything is assigned, unless it is switched off, and always while a container is on Tor', () => {
  // any assignment counts, a blocked container's pages can ask too
  for (const c of [UP, DOWN, UNKNOWN, MISROUTED, TAKEN, CUSTOM_UP, { ...UP, ip: '', port: 0 }]) {
    for (const id of ['firefox-container-1', 'firefox-default', 'firefox-private']) {
      for (const strict of [true, false]) {
        assert.equal(limitsWebRTC(st({ strict, containers: { [id]: c } })), true, `${id} ${c.health}`)
        assert.equal(limitsWebRTC(st({ strict, containers: { [id]: c }, limitWebRTC: true })), true, `${id} ${c.health} on`)
        assert.equal(limitsWebRTC(st({ strict, containers: { [id]: c }, limitWebRTC: false })), false, `${id} ${c.health} off`)
      }
    }
  }
  const tor = { provider: 'tor', check: 'local', ip: '127.0.0.1', port: 9050, host: 'tor:tor', socksHost: '', health: 'unchecked' }
  for (const c of [tor, { ...tor, health: 'down' }, { ...tor, check: 'torproject', health: 'unknown' }, { ...tor, ip: '10.0.0.1' }, { ...tor, port: 0 }, { ...tor, check: undefined }, { provider: 'tor' }]) {
    for (const limitWebRTC of [true, false, undefined]) {
      for (const id of ['firefox-container-1', 'firefox-default', 'firefox-private']) {
        assert.equal(limitsWebRTC(st({ containers: { [id]: c }, limitWebRTC })), true, `${JSON.stringify(c)} ${limitWebRTC}`)
        assert.equal(limitsWebRTC(st({ containers: { 'firefox-container-7': UP, [id]: c, 'firefox-container-8': CUSTOM_UP }, limitWebRTC })), true)
      }
      assert.equal(limitsWebRTC(st({ ready: false, containers: { 'firefox-container-1': c }, limitWebRTC })), null)
    }
  }
  for (const c of [{ ...CUSTOM_UP, port: 9050 }, { ...tor, provider: 'TOR' }, { ...tor, provider: ['tor'] }, { ...UP, host: 'tor:tor' }, null, undefined, 'tor']) {
    assert.equal(limitsWebRTC(st({ containers: { 'firefox-container-1': c }, limitWebRTC: false })), false, JSON.stringify(c))
  }
  // only an explicit off lifts it
  for (const limitWebRTC of [true, undefined, null, 'false', 0, '', {}]) {
    assert.equal(limitsWebRTC(st({ limitWebRTC })), true, String(limitWebRTC))
  }
  // loopback and Strict have no say
  assert.equal(limitsWebRTC(st({ allowLocal: true, strict: false })), true)
  // nothing assigned, so Firefox's setting is left alone
  assert.equal(limitsWebRTC(st({ containers: {} })), false)
  assert.equal(limitsWebRTC(st({ containers: {}, limitWebRTC: false })), false)
  // settings unread, so no change either way
  for (const containers of [{}, { 'firefox-container-1': UP }]) {
    for (const limitWebRTC of [true, false]) {
      assert.equal(limitsWebRTC(st({ ready: false, containers, limitWebRTC })), null)
    }
  }
})

test('a link preview is refused while anything is assigned', () => {
  const preview = (over = {}) => ({
    type: 'main_frame',
    tabId: -1,
    cookieStoreId: 'firefox-default',
    requestHeaders: [{ name: 'Accept', value: '*/*' }, { name: 'x-firefox-ai', value: '1' }],
    ...over
  })
  // any assignment in any state, Strict on or off
  for (const strict of [true, false]) {
    for (const c of [UP, DOWN, UNKNOWN, { ...UP, ip: '', port: 0 }]) {
      assert.equal(refusesPreview(st({ strict, containers: { 'firefox-container-1': c } }), preview()), true)
      assert.equal(refusesPreview(st({ strict, containers: { 'firefox-default': c } }), preview()), true)
      assert.equal(refusesPreview(st({ strict, containers: { 'firefox-private': c } }), preview()), true)
    }
    // settings not read yet: nothing can be told apart
    assert.equal(refusesPreview(st({ strict, ready: false, containers: {} }), preview()), true)
    // nothing assigned: inert
    assert.equal(refusesPreview(st({ strict, containers: {} }), preview()), false)
  }
  // header names compare without case
  assert.equal(refusesPreview(st(), preview({ requestHeaders: [{ name: 'X-Firefox-AI', value: '1' }] })), true)
  // other page loads with no tab, like a sidebar or a thumbnail
  assert.equal(refusesPreview(st(), preview({ requestHeaders: [{ name: 'Accept', value: '*/*' }] })), false)
  assert.equal(refusesPreview(st(), preview({ requestHeaders: [] })), false)
  assert.equal(refusesPreview(st(), preview({ requestHeaders: undefined })), false)
  assert.equal(refusesPreview(st({ ready: false }), preview({ requestHeaders: undefined })), false)
  assert.equal(refusesPreview(st(), preview({ requestHeaders: [null, {}, { name: 7 }] })), false)
  // a page can set the header on a fetch, but not on a page load with no tab
  for (const type of ['xmlhttprequest', 'sub_frame', 'script', 'beacon', 'websocket', 'other']) {
    assert.equal(refusesPreview(st(), preview({ type })), false, type)
    assert.equal(refusesPreview(st(), preview({ type, tabId: 4 })), false, type)
  }
  assert.equal(refusesPreview(st(), preview({ tabId: 4 })), false)
  assert.equal(refusesPreview(st(), preview({ tabId: undefined })), false)
})

test('a page load with a container and no tab is refused while anything is assigned, whatever the container\'s number', () => {
  // measured on 153.6.0esr and 160.0b2
  const load = (over = {}) => ({ url: 'https://example.com/a?token=1', type: 'main_frame', tabId: -1, cookieStoreId: 'firefox-container-5', originUrl: undefined, documentUrl: undefined, proxyInfo: null, ...over })
  const THUMBNAIL = { verdict: 'block', reason: R.THUMBNAIL }
  for (const strict of [true, false]) {
    for (const cookieStoreId of ['firefox-container-5', 'firefox-container-1', 'firefox-container-3', 'firefox-container-4294967295']) {
      for (const c of [UP, DOWN, UNKNOWN, CUSTOM_UP, { ...UP, ip: '', port: 0 }]) {
        for (const id of ['firefox-container-1', 'firefox-default', 'firefox-private']) {
          const s = st({ strict, containers: { [id]: c } })
          assert.equal(refusesThumbnail(s, load({ cookieStoreId })), true, `${cookieStoreId} ${id}`)
          assert.equal(refusesRoute(s, load({ cookieStoreId })), true, `${cookieStoreId} ${id}`)
          // whatever route it comes with
          for (const over of [{ proxyInfo: NOWHERE, unrouted: true }, {}, { unrouted: true }, { proxyInfo: FOREIGN }, { proxyInfo: ROUTE, routed: true }]) {
            assert.deepEqual(decide(s, load({ cookieStoreId, ...over })), THUMBNAIL, `${cookieStoreId} ${id} ${JSON.stringify(over)}`)
          }
        }
      }
      for (const containers of [{}, { 'firefox-container-1': UP }]) {
        for (const damaged of [true, false]) {
          const unread = st({ strict, ready: false, damaged, containers })
          assert.equal(refusesThumbnail(unread, load({ cookieStoreId })), true)
          assert.deepEqual(decide(unread, load({ cookieStoreId })), THUMBNAIL)
        }
      }
      // nothing assigned: inert
      const none = st({ strict, containers: {} })
      assert.equal(refusesThumbnail(none, load({ cookieStoreId })), false)
      assert.equal(refusesRoute(none, load({ cookieStoreId })), false)
      assert.deepEqual(decide(none, load({ cookieStoreId })), { verdict: 'allow', reason: R.UNMANAGED })
    }
    // what had an exit and is still on record holds, as for a link preview
    const GONE = 'firefox-container-7'
    assert.equal(refusesThumbnail(st({ strict, containers: {}, removed: new Set([GONE]), removedOn: new Map([[GONE, 'exit']]) }), load()), true)
    assert.equal(refusesThumbnail(st({ strict, containers: {}, removedOn: new Map(), heldExit: new Map([[GONE, CUSTOM_UP]]) }), load()), true)
    // a blocked number too, which is all that is left of it after a restart
    for (const removedOn of [new Map(), undefined]) {
      const s = st({ strict, containers: {}, removed: new Set([GONE]), removedOn })
      assert.equal(refusesThumbnail(s, load()), true)
      assert.deepEqual(decide(s, load()), THUMBNAIL)
      assert.equal(refusesPreview(s, load({ cookieStoreId: 'firefox-default', requestHeaders: [{ name: 'X-Firefox-Ai' }] })), false)
    }
    for (const removed of [new Set(), undefined, null, [GONE], GONE]) assert.equal(refusesThumbnail(st({ strict, containers: {}, removed }), load()), false)

    const s = st({ strict })
    // sidebars, popups and the chatbot load pages with no tab under No container's label
    for (const cookieStoreId of ['firefox-default', 'firefox-private', undefined, null, '', 5, ['firefox-container-5'], 'firefox-container-', 'firefox-container-x', 'xfirefox-container-5', 'firefox-container-5x']) {
      assert.equal(refusesThumbnail(s, load({ cookieStoreId })), false, String(cookieStoreId))
      assert.equal(refusesRoute(s, load({ cookieStoreId })), false, String(cookieStoreId))
      assert.notEqual(reason(s, load({ cookieStoreId })), R.THUMBNAIL, String(cookieStoreId))
    }
    assert.deepEqual(decide(s, load({ cookieStoreId: 'firefox-default' })), { verdict: 'allow', reason: R.UNMANAGED })
    // a service worker or reader view in a container has no tab either, but is no page load
    for (const type of ['sub_frame', 'script', 'xmlhttprequest', 'image', 'websocket', 'beacon', 'object', 'other', undefined]) {
      assert.equal(refusesThumbnail(s, load({ type })), false, type)
      assert.deepEqual(decide(s, load({ type })), { verdict: 'allow', reason: R.UNMANAGED }, type)
    }
    // a service worker's navigation preload, which names the page (measured on the same builds)
    const PAGE = 'https://example.com/a?token=1'
    for (const over of [{ originUrl: PAGE, documentUrl: PAGE }, { documentUrl: PAGE }]) {
      for (const cookieStoreId of ['firefox-container-1', 'firefox-container-5']) {
        assert.equal(refusesThumbnail(s, load({ cookieStoreId, ...over })), false, JSON.stringify(over))
        assert.equal(refusesRoute(s, load({ cookieStoreId, ...over })), false, JSON.stringify(over))
      }
      assert.deepEqual(decide(s, load(over)), { verdict: 'allow', reason: R.UNMANAGED }, JSON.stringify(over))
      assert.deepEqual(decide(s, load({ cookieStoreId: 'firefox-container-1', proxyInfo: ROUTE, routed: true, ...over })), { verdict: 'allow', reason: R.OK }, JSON.stringify(over))
    }
    for (const originUrl of [undefined, null, '', PAGE, 'https://other.example/']) {
      for (const documentUrl of [undefined, null, '']) {
        for (const cookieStoreId of ['firefox-container-1', 'firefox-container-5']) {
          assert.equal(refusesThumbnail(s, load({ cookieStoreId, originUrl, documentUrl })), true, String(originUrl))
          assert.equal(refusesRoute(s, load({ cookieStoreId, originUrl, documentUrl })), true, String(originUrl))
          for (const via of [{}, { proxyInfo: ROUTE, routed: true }]) assert.deepEqual(decide(s, load({ cookieStoreId, originUrl, documentUrl, ...via })), THUMBNAIL, String(originUrl))
        }
      }
    }
    for (const tabId of [0, 4, undefined, null, '-1']) {
      assert.equal(refusesThumbnail(s, load({ tabId })), false, String(tabId))
      assert.deepEqual(decide(s, load({ tabId })), { verdict: 'allow', reason: R.UNMANAGED }, String(tabId))
    }
  }
  // a tab moved to another window has none at the router when its page redirects
  assert.equal(refusesThumbnail(st(), load(), true), false)
  assert.equal(refusesRoute(st(), load(), true), false)
  assert.equal(refusesRoute(st({ ready: false }), load(), true), true)
  assert.equal(refusesRoute(st(), load({ type: 'speculative' }), true), true)
  for (const had of [false, undefined]) assert.equal(refusesRoute(st(), load(), had), true)
  // a site on this computer too, with the loopback switch on
  assert.deepEqual(decide(st({ allowLocal: true }), load({ url: 'http://127.0.0.1:8080/' })), THUMBNAIL)
})

test('the router refuses a preconnect it cannot place', () => {
  const spec = (over = {}) => ({ type: 'speculative', tabId: -1, cookieStoreId: 'firefox-default', ...over })
  const refuses = (s, r) => refusesPreconnect(s, r)
  const lax = st({ strict: false })

  // only preconnects
  for (const type of ['main_frame', 'sub_frame', 'xmlhttprequest', 'websocket', 'image']) {
    assert.equal(refuses(st(), spec({ type, tabId: 1 })), false, type)
  }
  // settings not read yet: nothing can be told apart
  assert.equal(refuses(st({ ready: false, containers: {} }), spec()), true)
  assert.equal(refuses(st({ ready: false, containers: {}, strict: false }), spec()), true)
  // labelled with a managed container, whatever its state and either way on Strict
  for (const c of [UP, DOWN, UNKNOWN, { ...UP, ip: '', port: 0 }]) {
    assert.equal(refuses(st({ containers: { 'firefox-container-1': c } }), spec({ cookieStoreId: 'firefox-container-1' })), true)
    assert.equal(refuses(st({ strict: false, containers: { 'firefox-container-1': c } }), spec({ cookieStoreId: 'firefox-container-1' })), true)
  }
  // the default label: tabs.update and tabs.create have a tab, the URL bar does not
  assert.equal(refuses(st(), spec({ tabId: 3 })), true)
  assert.equal(refuses(st(), spec()), true)
  assert.equal(refuses(lax, spec({ tabId: 3 })), true)
  // Strict off lets the tab-less ones use the ordinary connection
  assert.equal(refuses(lax, spec()), false)
  // no label at all
  assert.equal(refuses(st(), spec({ cookieStoreId: undefined })), true)
  assert.equal(refuses(lax, spec({ cookieStoreId: undefined })), false)
  // nothing assigned: inert
  for (const strict of [true, false]) {
    assert.equal(refuses(st({ strict, containers: {} }), spec()), false)
    assert.equal(refuses(st({ strict, containers: {} }), spec({ tabId: 3 })), false)
  }
})

const { forcedDirect, hasExit, gateOf } = require('../../src/decide.js')

// as the reader makes it, written out
const DIRECT = { provider: 'direct', ip: '', port: 0, host: '', socksHost: '', city: '', country: '', cc: '' }
const UNREADABLE = { ...DIRECT, provider: '' }
const X = 'firefox-container-7'
const Y = 'firefox-container-1'
const Z = 'firefox-container-3'
const TOR_ID = 'firefox-container-5'
const FORCED = { verdict: 'allow', reason: 'forced-direct' }
const PORT = 'http://127.0.0.1:8080/callback'
const block = (/** @type {string} */ why) => ({ verdict: 'block', reason: why })
const onDirect = (over = {}) => st({ containers: { [X]: DIRECT }, issued: new Map(), ...over })
const held = () => ({ removed: new Set([X]), removedOn: new Map([[X, 'direct']]), heldExit: new Map([[X, DIRECT]]) })
const five = () => ({
  'nothing': { containers: {} },
  'Force direct only': { containers: { [X]: DIRECT } },
  'exit only': { containers: { [Y]: UP } },
  'both': { containers: { [Y]: UP, [X]: DIRECT } },
  'X blocked': { containers: {}, ...held() }
})

test('Force direct is in force only for the exact config, on a container number that is not blocked, once settings are read', () => {
  assert.equal(forcedDirect(onDirect(), X), true)
  assert.equal(forcedDirect(onDirect({ containers: { [X]: { ...DIRECT, check: undefined, own: undefined, health: 'unknown' } } }), X), true)
  for (const over of [{ ip: '10.0.0.1' }, { ip: undefined }, { ip: null }, { port: 1080 }, { port: '0' }, { port: undefined }, { host: 'direct' }, { host: undefined }, { provider: '' }, { provider: 'Direct' }, { provider: ['direct'] }, { provider: undefined }, { provider: 'custom' }]) {
    assert.equal(forcedDirect(onDirect({ containers: { [X]: { ...DIRECT, ...over } } }), X), false, JSON.stringify(over))
  }
  for (const c of [undefined, null, 'direct', true, [], {}, { provider: 'direct' }, UNREADABLE, UP, TOR_LOCAL]) {
    assert.equal(forcedDirect(onDirect({ containers: { [X]: c } }), X), false, JSON.stringify(c))
  }
  for (const id of ['firefox-default', 'firefox-private', 'firefox-container-', 'firefox-container-7x', 'xfirefox-container-7', '__proto__', '']) {
    assert.equal(forcedDirect(onDirect({ containers: Object.fromEntries([[id, DIRECT]]) }), id), false, id)
  }
  for (const id of [undefined, null, 7, [X], Z]) assert.equal(forcedDirect(onDirect(), id), false, String(id))
  assert.equal(forcedDirect(onDirect({ containers: Object.create({ [X]: DIRECT }) }), X), false)
  for (const ready of [false, undefined, 1, 'yes']) assert.equal(forcedDirect(onDirect({ ready }), X), false, String(ready))
  assert.equal(forcedDirect(onDirect({ removed: new Set([X]) }), X), false)
  assert.equal(forcedDirect(onDirect({ removed: new Set([Y]) }), X), true)
})

test('a Force direct container passes only with no proxy on the request, on the router\'s note for it or on none at all', () => {
  const routes = [null, undefined, { type: 'direct', host: '', port: -1, proxyDNS: false, connectionIsolationKey: null }, FOREIGN, ROUTE, routeOf(UP, X), { type: 'http', host: '127.0.0.1', port: 8118 }, {}]
  const notes = [
    [{}, 'none'],
    [{ routed: false, unrouted: false, forced: false, maybeForced: false }, 'none'],
    [{ unrouted: true, forced: true }, 'direct'],
    [{ unrouted: true }, 'other'],
    [{ unrouted: true, maybeForced: true }, 'other'],
    [{ unrouted: true, forced: 'yes' }, 'other'],
    [{ routed: true, routedAt: 5, timeStamp: 9 }, 'other'],
    [{ routed: true, routedAt: 9, timeStamp: 5 }, 'other'],
    [{ routed: true, unrouted: true, forced: true }, 'other']
  ]
  let passed = 0
  for (const [name, over] of Object.entries(five())) {
    const on = Object.hasOwn(over.containers, X)
    for (const strict of [true, false]) {
      for (const allowLocal of [true, false]) {
        const s = st({ strict, allowLocal, issued: new Map(), ...over })
        for (const type of ['main_frame', 'sub_frame', 'xmlhttprequest', 'websocket', 'beacon', 'other']) {
          for (const proxyInfo of routes) {
            for (const [note, kind] of notes) {
              const out = decide(s, rq({ cookieStoreId: X, tabId: 4, type, proxyInfo, ...note }))
              const at = JSON.stringify([name, strict, allowLocal, type, proxyInfo, note])
              if (on) {
                assert.deepEqual(out, kind === 'other' ? block('not-ready') : proxyInfo == null ? FORCED : block('rerouted'), at)
                if (out.verdict === 'allow') passed++
              } else {
                assert.notEqual(out.reason, 'forced-direct', at)
                if (name === 'X blocked') assert.deepEqual(out, block('no-proxy'), at)
              }
            }
          }
        }
      }
    }
  }
  assert.equal(passed, 2 * 2 * 2 * 6 * 2 * 3)
  // sent nowhere by the router, which is no fault of an exit
  for (const type of ['main_frame', 'websocket']) assert.deepEqual(decide(onDirect(), rq({ cookieStoreId: X, type, proxyInfo: NOWHERE, unrouted: true })), block('not-ready'))
  assert.deepEqual(decide(onDirect({ removed: new Set([X]) }), rq({ cookieStoreId: X, proxyInfo: NOWHERE, unrouted: true })), block('no-proxy'))
  // whatever the exit of another container is doing
  for (const c of [DOWN, UNKNOWN, TOR_LOCAL, UNREADABLE, null]) {
    assert.deepEqual(decide(onDirect({ containers: { [Y]: c, [X]: DIRECT }, locks: undefined }), rq({ cookieStoreId: X, proxyInfo: null, unrouted: true, forced: true })), FORCED)
  }
})

test('a preconnect never passes for a Force direct container, Strict on or off', () => {
  for (const strict of [true, false]) {
    for (const proxyInfo of [null, undefined, FOREIGN, NOWHERE, { type: 'direct' }]) {
      for (const note of [{}, { unrouted: true, forced: true }, { unrouted: true }, { routed: true }]) {
        assert.deepEqual(decide(onDirect({ strict }), rq({ cookieStoreId: X, type: 'speculative', proxyInfo, ...note })), block('speculative'), JSON.stringify([strict, proxyInfo, note]))
      }
    }
    for (const tabId of [-1, 4]) {
      for (const f of [refusesPreconnect, refusesRoute]) assert.equal(f(onDirect({ strict }), { type: 'speculative', tabId, cookieStoreId: X }), true)
    }
  }
})

test('every refusal ahead of Force direct still comes first', () => {
  const pass = { cookieStoreId: X, proxyInfo: null, unrouted: true, forced: true }
  assert.deepEqual(decide(onDirect(), rq(pass)), FORCED)
  assert.deepEqual(decide(onDirect({ ready: false }), rq(pass)), block('not-ready'))
  assert.deepEqual(decide(onDirect({ ready: false, damaged: 'an array' }), rq(pass)), block('assignments-damaged'))
  // a thumbnail with its number, also with no exit anywhere
  const thumbnail = { ...pass, tabId: -1, documentUrl: undefined }
  assert.deepEqual(decide(onDirect(), rq(thumbnail)), block('thumbnail'))
  assert.equal(refusesThumbnail(onDirect(), rq(thumbnail)), true)
  assert.equal(refusesRoute(onDirect(), rq(thumbnail)), true)
  assert.equal(refusesThumbnail(onDirect(), rq({ ...thumbnail, cookieStoreId: Z })), false)
  assert.deepEqual(decide(onDirect(), rq({ ...thumbnail, documentUrl: WEB })), FORCED)
  // a check's token on its request, for it or for anyone
  for (const id of [X, Y]) {
    const s = onDirect({ issued: issued(MULLVAD_CHECK, { id }) })
    for (const from of [{}, OURS]) {
      for (const proxyInfo of [null, ROUTE, FOREIGN, routeOf(UP, X), { type: 'direct' }]) assert.deepEqual(decide(s, rq({ ...pass, ...from, url: PROBE, type: 'xmlhttprequest', proxyInfo })), block('rerouted'))
    }
    assert.deepEqual(decide(s, rq({ ...pass, ...OURS, url: MULLVAD_CHECK, type: 'xmlhttprequest' })), block('rerouted'))
  }
  const local = { ...pass, url: PORT }
  assert.deepEqual(decide(onDirect({ allowLocal: true }), rq(local)), { verdict: 'allow', reason: 'loopback' })
  assert.deepEqual(decide(onDirect({ allowLocal: true }), rq({ ...local, proxyInfo: FOREIGN })), block('rerouted'))
  assert.deepEqual(decide(onDirect(), rq(local)), FORCED)
})

test('a request sent out for Force direct is stopped once its container is off it', () => {
  const FAMILY = [[{ unrouted: true, forced: true }, 'known'], [{ unrouted: true, maybeForced: true }, 'dropped']]
  for (const strict of [true, false]) {
    for (const containers of [{}, { [Y]: UP }]) {
      const s = st({ strict, issued: new Map(), containers })
      for (const cookieStoreId of [X, undefined]) {
        for (const type of ['main_frame', 'xmlhttprequest', 'websocket', 'beacon']) {
          for (const [note, kind] of FAMILY) {
            const ask = (/** @type {object} */ over) => decide(s, rq({ cookieStoreId, type, tabId: 4, ...note, ...over }))
            const open = cookieStoreId ? { verdict: 'allow', reason: 'unmanaged' } : { verdict: strict ? 'block' : 'allow', reason: 'unattributed' }
            for (const proxyInfo of [null, undefined]) assert.deepEqual(ask({ proxyInfo }), block('not-ready'), `${kind} ${type}`)
            // on a proxy a dropped note proves nothing, and the container is not Bulkhead's
            assert.deepEqual(ask({ proxyInfo: FOREIGN }), kind === 'known' ? block('not-ready') : open, `${kind} ${type}`)
            for (const url of [PORT, 'http://evil.com.localhost/']) assert.deepEqual(ask({ proxyInfo: null, url }), open, `${kind} ${url}`)
          }
          for (const note of [{}, { unrouted: true }, { unrouted: true, forced: false, maybeForced: false }, { forced: 'yes', maybeForced: 1 }]) {
            assert.deepEqual(decide(s, rq({ cookieStoreId: Z, type, tabId: 4, proxyInfo: null, ...note })), { verdict: 'allow', reason: 'unmanaged' }, JSON.stringify(note))
          }
        }
      }
    }
    // given an exit, or blocked
    for (const [note] of FAMILY) {
      const sent = rq({ cookieStoreId: X, proxyInfo: null, tabId: 4, ...note })
      assert.deepEqual(decide(st({ strict, containers: { [X]: UP } }), sent), block('not-ready'))
      assert.deepEqual(decide(st({ strict, containers: { [X]: DOWN } }), sent), block('proxy-down'))
      assert.deepEqual(decide(st({ strict, containers: { [X]: UNREADABLE } }), sent), block('no-proxy'))
      assert.deepEqual(decide(st({ strict, containers: {}, ...held() }), sent), block('no-proxy'))
    }
  }
})

test('Force direct is no exit: it switches on none of what comes with one, and its own number is still known', () => {
  const spec = (/** @type {string | undefined} */ cookieStoreId, /** @type {number} */ tabId) => ({ type: 'speculative', tabId, cookieStoreId })
  const load = (/** @type {string} */ cookieStoreId) => ({ type: 'main_frame', tabId: -1, cookieStoreId })
  const preview = { type: 'main_frame', tabId: -1, requestHeaders: [{ name: 'X-Firefox-Ai' }] }
  const passkey = { url: 'https://other.example/.well-known/webauthn', method: 'GET', type: 'xmlhttprequest', tabId: -1, cookieStoreId: 'firefox-default' }
  const ask = (/** @type {any} */ s) => ({
    exit: hasExit(s),
    webrtc: limitsWebRTC(s),
    webrtcOff: limitsWebRTC({ ...s, limitWebRTC: false }),
    preview: refusesPreview(s, preview),
    passkey: refusesPasskeyLookup(s, passkey),
    thumbnail: refusesThumbnail(s, load(Z)),
    itsThumbnail: refusesThumbnail(s, load(X)),
    preconnect: refusesPreconnect(s, spec('firefox-default', 4)),
    preconnectNoTab: refusesPreconnect(s, spec(Z, -1)),
    preconnectLax: refusesPreconnect({ ...s, strict: false }, spec(undefined, 4)),
    preconnectLaxNoTab: refusesPreconnect({ ...s, strict: false }, spec(Z, -1)),
    itsPreconnect: refusesPreconnect({ ...s, strict: false }, spec(X, -1)),
    hold: removedHold(s)
  })
  const none = { any: false, tor: false }
  const nothing = { exit: false, webrtc: false, webrtcOff: false, preview: false, passkey: false, thumbnail: false, itsThumbnail: false, preconnect: false, preconnectNoTab: false, preconnectLax: false, preconnectLaxNoTab: false, itsPreconnect: false, hold: none }
  const exit = { exit: true, webrtc: true, webrtcOff: false, preview: true, passkey: true, thumbnail: true, itsThumbnail: true, preconnect: true, preconnectNoTab: true, preconnectLax: true, preconnectLaxNoTab: false, itsPreconnect: false, hold: none }
  const want = {
    'nothing': nothing,
    'Force direct only': { ...nothing, itsThumbnail: true, itsPreconnect: true },
    'exit only': exit,
    'both': { ...exit, itsPreconnect: true },
    'X blocked': { ...nothing, passkey: true, thumbnail: true, itsThumbnail: true, preconnect: true, preconnectNoTab: true, preconnectLax: true, itsPreconnect: true }
  }
  for (const [name, over] of Object.entries(five())) assert.deepEqual(ask(st(over)), want[name], name)
  for (const [name, over] of Object.entries(five())) assert.equal(configOf(st(over), X), name === 'X blocked' ? configOf(st({ removed: new Set([Z]) }), Z) : over.containers[X], name)
  const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`firefox-container-${i + 10}`, DIRECT]))
  assert.equal(hasExit(st({ containers: many })), false)
  // an entry nothing can use may have been an exit
  for (const c of [UNREADABLE, null, undefined, {}, 'direct', { provider: 'direct' }, { ...DIRECT, ip: '10.0.0.1' }, { ...DIRECT, port: 1080 }, { ...DIRECT, host: 'direct' }, DOWN, TOR_LOCAL]) {
    const s = st({ containers: { ...many, [X]: c } })
    assert.equal(hasExit(s), true, JSON.stringify(c))
    assert.equal(limitsWebRTC(s), true, JSON.stringify(c))
    assert.equal(refusesPreview(s, preview), true, JSON.stringify(c))
  }
  // a certificate status request with its label has no exit to go by
  const status = (/** @type {string} */ cookieStoreId) => ({ tabId: -1, method: 'POST', type: 'other', cookieStoreId, requestHeaders: [{ name: 'Content-Type', value: 'application/ocsp-request' }] })
  assert.equal(refusesStatus(onDirect(), status(X)), false)
  assert.equal(refusesStatus(onDirect(), status('firefox-default')), false)
  assert.equal(refusesStatus(onDirect({ containers: { [X]: DIRECT, [TOR_ID]: TOR_LOCAL } }), status(X)), true)
  // and it is an exit to nobody who asks for one
  assert.equal(usableProxy(DIRECT), false)
  assert.deepEqual(exitState(DIRECT), { open: false, reason: 'no-proxy' })
  assert.deepEqual(gateState(onDirect(), DIRECT), { open: false, reason: 'no-proxy' })
  assert.equal(OPEN_REASONS.has('forced-direct'), false)
})

test('a deleted or blocked number that was on Force direct holds nothing for an exit', () => {
  const none = { any: false, tor: false }
  for (const removedOn of [new Map([[X, 'direct']]), new Map([[X, 'direct'], [Z, 'direct']]), new Map(), undefined]) {
    for (const heldExit of [new Map([[X, DIRECT]]), new Map(), undefined]) {
      const s = st({ containers: {}, removed: new Set([X]), removedOn, heldExit })
      assert.deepEqual(removedHold(s), none)
      assert.equal(limitsWebRTC(s), false)
    }
  }
  // beside one that had an exit it changes nothing
  for (const [on, c, tor] of [['exit', UP, false], ['tor', TOR_LOCAL, true], ['unread', TOR_LOCAL, true]]) {
    assert.deepEqual(removedHold(st({ removedOn: new Map([[X, 'direct'], [Z, on]]) })), { any: true, tor })
    assert.deepEqual(removedHold(st({ heldExit: new Map([[X, DIRECT], [Z, c]]) })), { any: true, tor })
  }
  assert.deepEqual(removedHold(st({ heldExit: new Map([[X, UNREADABLE]]) })), { any: true, tor: false })
})

test('gateOf reads Force direct as open under its own reason, and anything else as the gate does', () => {
  for (const [name, over] of Object.entries(five())) {
    const s = st(over)
    const on = Object.hasOwn(over.containers, X)
    assert.deepEqual(gateOf(s, X), on ? { open: true, reason: 'forced-direct' } : { open: false, reason: 'no-proxy' }, name)
    for (const id of [Y, Z, 'firefox-default']) assert.deepEqual(gateOf(s, id), gateState(s, configOf(s, id)), `${name} ${id}`)
  }
  for (const c of [UP, DOWN, UNKNOWN, TAKEN, TOR_LOCAL, UNREADABLE, null]) {
    const s = st({ containers: { [Y]: c }, locks: undefined })
    assert.deepEqual(gateOf(s, Y), gateState(s, c), JSON.stringify(c))
  }
  assert.equal(gateOf(onDirect({ removed: new Set([X]) }), X).open, false)
  assert.equal(gateOf(onDirect({ ready: false }), X).open, false)
  assert.equal(gateOf(onDirect({ containers: { 'firefox-default': DIRECT } }), 'firefox-default').open, false)
})

test('a container on Force direct changes no rule for another label, and a blocked one only adds refusals', () => {
  const W = 'firefox-container-8'
  const ways = {
    'in force': { entry: DIRECT },
    'deleted': { mark: held },
    'deleted, nothing kept': { mark: () => ({ removed: new Set([X]), removedOn: new Map() }) },
    'its entry still in the list': { entry: DIRECT, mark: held },
    'unreadable': { entry: UNREADABLE },
    'extra key': { entry: { ...DIRECT, ip: '10.0.0.1' } }
  }
  const others = [
    {}, { removed: new Set([W]) }, { removed: new Set([W]), removedOn: new Map([[W, 'exit']]) }, { removed: new Set([W]), removedOn: new Map([[W, 'tor']]) },
    { removed: new Set([W]), removedOn: new Map(), heldExit: new Map([[W, UP]]) }
  ]
  const joined = (/** @type {any} */ a, /** @type {any} */ b) => ({
    ...a, ...b,
    removed: new Set([...(a.removed || []), ...(b.removed || [])]),
    removedOn: new Map([...(a.removedOn || []), ...(b.removedOn || [])]),
    heldExit: new Map([...(a.heldExit || []), ...(b.heldExit || [])])
  })
  const requests = []
  for (const cookieStoreId of [Y, Z, W, 'firefox-default', 'firefox-private', undefined]) {
    for (const tabId of [-1, 4]) {
      requests.push({ kind: 'preconnect', type: 'speculative', tabId, cookieStoreId })
      requests.push({ kind: 'page', type: 'main_frame', tabId, cookieStoreId })
      requests.push({ kind: 'page', type: 'main_frame', tabId, cookieStoreId, documentUrl: WEB })
      requests.push({ kind: 'preview', type: 'main_frame', tabId, cookieStoreId, requestHeaders: [{ name: 'X-Firefox-Ai' }] })
      requests.push({ kind: 'status', type: 'other', method: 'POST', tabId, cookieStoreId, requestHeaders: [{ name: 'Content-Type', value: 'application/ocsp-request' }] })
      requests.push({ kind: 'passkey', type: 'xmlhttprequest', method: 'GET', url: 'https://other.example/.well-known/webauthn', tabId, cookieStoreId })
      requests.push({ kind: 'fetch', type: 'xmlhttprequest', method: 'GET', url: WEB, tabId, cookieStoreId, originUrl: WEB, documentUrl: WEB })
    }
  }
  const may = { refusesPreconnect: ['preconnect'], refusesThumbnail: ['page', 'preview'], refusesRoute: ['preconnect', 'page', 'preview'], refusesPasskeyLookup: ['passkey'], refusesPreview: ['preview'], refusesStatus: [] }
  const rules = { refusesPreconnect, refusesThumbnail, refusesRoute, refusesPasskeyLookup, refusesPreview, refusesStatus }
  /** @type {Record<string, number>} */
  const added = {}
  let compared = 0
  for (const containers of [{}, { [Y]: UP }, { [Y]: DOWN }, { [Y]: TOR_LOCAL }, { 'firefox-default': CUSTOM_UP }, { [Y]: null }, { [Z]: DIRECT }]) {
    for (const other of others) {
      for (const ready of [true, false]) {
        for (const strict of [true, false]) {
          for (const limitWebRTC of [undefined, false]) {
            const without = st({ ready, strict, limitWebRTC, containers, ...joined(other, {}) })
            for (const [way, { entry, mark }] of Object.entries(ways)) {
              const s = st({ ready, strict, limitWebRTC, containers: entry ? { ...containers, [X]: entry } : containers, ...joined(other, mark ? mark() : {}) })
              const at = JSON.stringify([way, containers, ready, strict, limitWebRTC])
              const inForce = way === 'in force'
              const unusable = way === 'unreadable' || way === 'extra key'
              assert.deepEqual(removedHold(s), removedHold(without), at)
              const [now, was] = [limitsWebRTC(s), limitsWebRTC(without)]
              if (now !== was) assert.ok(unusable && was === false && now === true, at)
              for (const id of [Y, Z, W, 'firefox-default', 'firefox-private']) assert.deepEqual(gateOf(s, id), gateOf(without, id), `${at} ${id}`)
              for (const req of requests) {
                for (const [name, rule] of Object.entries(rules)) {
                  const [a, b] = [rule(s, req), rule(without, req)]
                  compared++
                  if (a === b) continue
                  assert.ok(!inForce && a === true && may[name].includes(req.kind) && (name !== 'refusesPreview' || unusable), `${name} ${JSON.stringify(req)} ${at}`)
                  added[name] = (added[name] || 0) + 1
                }
              }
            }
          }
        }
      }
    }
  }
  assert.equal(compared, 7 * 5 * 2 * 2 * 2 * 6 * requests.length * 6)
  for (const name of ['refusesPreconnect', 'refusesThumbnail', 'refusesRoute', 'refusesPasskeyLookup', 'refusesPreview']) assert.ok(added[name] > 0, name)
})

test('beside every state of the sweep, Force direct opens its own container only', () => {
  const THIRD = 'https://myip.wtf/json'
  const SPENT_AT = 'https://api64.ipify.org/?format=json'
  const [T2, T3, T4, T5] = ['beef', 'feed', 'ace0', 'dead'].map(x => x.repeat(8))
  const SPENT_LOOK = `http://127.0.0.1:9151/#bkh_probe=${T5}`
  const flight = new Map([
    [TOKEN, { kind: 'check', url: MULLVAD_CHECK, id: Y }],
    [T2, { kind: 'check', url: THIRD, id: Y }],
    [T3, { kind: 'check', url: SPENT_AT, id: Y, used: true }],
    [T4, { kind: 'look', url: LOOK_AT }],
    [T5, { kind: 'look', url: 'http://127.0.0.1:9151/', used: true }]
  ])
  const LOOPBACK_URLS = new Set([PORT, LOOK_AT, SPENT_LOOK])
  const URLS = [
    ['https://example.com/', 'plain'], [PROBE, 'check'], [`${THIRD}#bkh_probe=${T2}`, 'check'], [`${THIRD}#bkh_probe=${TOKEN}`, 'misaimed'],
    [`https://example.com/#bkh_probe=${T2}`, 'misaimed'], [`${MULLVAD_CHECK}?bkh_probe=${TOKEN}`, 'stray'], [`${SPENT_AT}#bkh_probe=${T3}`, 'stray'],
    [THIRD, 'stray'], [`${MULLVAD_CHECK}#bkh_probe=${'d'.repeat(32)}`, 'stray'], [`${LOOK_AT}#bkh_probe=${T4}`, 'look'],
    [`http://127.0.0.1:9150/#bkh_probe=${T4}`, 'mislook'], [`http://localhost:9050/#bkh_probe=${T4}`, 'mislook'], [`https://example.com/#bkh_probe=${T4}`, 'mislook'],
    [`${LOOK_AT}#bkh_probe=${TOKEN}`, 'misaimed'], [LOOK_AT, 'stray'], [SPENT_LOOK, 'stray'], [PORT, 'plain'], ['http://evil.com.localhost/', 'plain']
  ]
  const WHO = [['ours', OURS], ['page', NOT_OURS['a web page']], ['copy', NOT_OURS['a copy of the background page in a tab']], ['extension', NOT_OURS['another extension']], ['absent', { tabId: -1 }], ['mixed', NOT_OURS['our origin, another document']]]
  const CONFIGS = [
    UP, DOWN, UNKNOWN, MISROUTED, TAKEN, CUSTOM_UP, CUSTOM_DOWN, TUNNEL_UP, TUNNEL_UNKNOWN, { ...CUSTOM_UP, check: 'off', health: 'unchecked' },
    { ...CUSTOM_UP, check: 'reach', health: 'reachable' }, { ...CUSTOM_UP, check: 'wtfismyip', health: 'checkfail' }, TOR_LOCAL, { ...TOR_LOCAL, check: 'torproject', health: 'nottor' }, undefined
  ]
  const ROUTES = ['own', 'foreign', 'nowhere', 'none', 'stripped', 'unrouted', 'forced', 'maybe', 'otherType', 'otherHost', 'otherPort', 'noKey', 'localDns']
  // what decide() says to a request with X's label, rule by rule
  const wanted = (/** @type {any} */ q) => {
    if (q.kind === 'check' || q.kind === 'misaimed') return q.kind === 'check' && q.who === 'ours' && q.c && q.route === 'own' ? 'allow probe' : 'block rerouted'
    if (q.type === 'main_frame' && q.who === 'absent') return 'block thumbnail'
    if (!q.ready) return 'block not-ready'
    if (q.kind === 'look' || q.kind === 'mislook') return q.kind === 'look' && q.who === 'ours' && q.bare ? 'allow look' : 'block rerouted'
    if (q.kind === 'stray' && q.who === 'ours') return 'block rerouted'
    if (q.route === 'nowhere' && q.type !== 'speculative') return q.inForce ? 'block not-ready' : 'block no-proxy'
    if (q.allowLocal && q.bare && LOOPBACK_URLS.has(q.url)) return 'allow loopback'
    if (q.type === 'speculative' && (q.strict || q.inForce)) return 'block speculative'
    if (!q.inForce) return 'block no-proxy'
    if (q.route !== 'none' && q.route !== 'forced') return 'block not-ready'
    return 'allow forced-direct'
  }
  let direct = 0
  let stopped = 0
  for (const ready of [true, false]) {
    for (const strict of [true, false]) {
      for (const allowLocal of [true, false]) {
        for (const c of CONFIGS) {
          const base = c ? { [Y]: c } : {}
          // one shape for every state, as in the sweep above
          const shape = (/** @type {object} */ containers, /** @type {any} */ gone) => ({ ready, strict, allowLocal, containers, locks: { webrtc: true, prefetch: true }, issued: flight, self: SELF, removed: gone.removed, removedOn: gone.removedOn, heldExit: gone.heldExit })
          const without = shape(base, {})
          const on = shape({ ...base, [X]: DIRECT }, {})
          const blocked = [shape(base, held()), shape({ ...base, [X]: UNREADABLE }, {})]
          const own = c ? routeOf(c) : ROUTE
          const vias = { own, foreign: FOREIGN, nowhere: NOWHERE, otherType: { ...own, type: 'http' }, otherHost: { ...own, host: '10.9.9.9' }, otherPort: { ...own, port: own.port + 1 }, noKey: { ...own, connectionIsolationKey: undefined }, localDns: { ...own, proxyDNS: false } }
          for (const type of ['main_frame', 'speculative', 'script']) {
            for (const [url, kind] of URLS) {
              for (const route of ROUTES) {
                const proxyInfo = vias[route] || null
                const unrouted = route === 'unrouted' || route === 'forced' || route === 'maybe'
                const routed = route !== 'none' && !unrouted
                for (const timeStamp of [999, 1001]) {
                  for (const [who, from] of WHO) {
                    const req = { url, cookieStoreId: X, type, proxyInfo, routed, unrouted, forced: route === 'forced', maybeForced: route === 'maybe', timeStamp, routedAt: routed ? 1000 : undefined, ...from }
                    const at = () => `${url} from ${who} as ${type} via ${route}, ${JSON.stringify([ready, strict, allowLocal, c])}`
                    const q = { url, kind, who, c, route, type, ready, strict, allowLocal, bare: proxyInfo === null, inForce: true }
                    const out = decide(on, req)
                    if (`${out.verdict} ${out.reason}` !== wanted(q)) assert.fail(`${JSON.stringify(out)} for ${wanted(q)}: ${at()}`)
                    if (out.reason === 'forced-direct') direct++
                    q.inForce = false
                    for (const s of blocked) {
                      const shut = decide(s, req)
                      if (`${shut.verdict} ${shut.reason}` !== wanted(q)) assert.fail(`${JSON.stringify(shut)} for ${wanted(q)}, blocked: ${at()}`)
                    }
                    for (const id of [Y, 'firefox-default', undefined]) {
                      req.cookieStoreId = id
                      const was = decide(without, req)
                      const now = decide(on, req)
                      if (was.reason === 'forced-direct') assert.fail(`${id} on Force direct: ${at()}`)
                      if (now.verdict !== was.verdict || now.reason !== was.reason) assert.fail(`${id} got ${JSON.stringify(now)} for ${JSON.stringify(was)}: ${at()}`)
                      for (const s of blocked) {
                        const shut = decide(s, req)
                        if (shut.verdict === was.verdict && shut.reason === was.reason) continue
                        if (shut.reason !== 'thumbnail' || shut.verdict !== 'block' || type !== 'main_frame' || who !== 'absent' || id !== Y || c) assert.fail(`${id} got ${JSON.stringify(shut)} for ${JSON.stringify(was)}, blocked: ${at()}`)
                        stopped++
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  // settings read, Strict, loopback on or off, the config beside it, stamps
  const each = 2 * CONFIGS.length * 2
  // page and script by route none or forced. No token: two plain addresses
  // each way, and one on this computer while loopback is off
  const senders = 5 + 6
  const strays = 4 + 5
  assert.equal(direct, each * 2 * (2 * (2 * senders + 4 * strays) + senders + 2 * strays))
  assert.equal(stopped, 2 * 2 * 2 * 13 * 13 * 2)
})

test('off Force direct, a request whose note was dropped is stopped also when what is on it says direct', () => {
  const direct = { type: 'direct', host: '', port: -1, proxyDNS: false, connectionIsolationKey: null }
  for (const strict of [true, false]) {
    for (const containers of [{}, { [Y]: UP }]) {
      const s = st({ strict, issued: new Map(), containers })
      for (const type of ['main_frame', 'xmlhttprequest', 'websocket']) {
        for (const tabId of [4, -1]) {
          const ask = (/** @type {object} */ over) => decide(s, rq({ cookieStoreId: X, type, tabId, documentUrl: WEB, unrouted: true, ...over }))
          for (const proxyInfo of [direct, { type: 'direct' }, null]) {
            for (const note of [{ maybeForced: true }, { forced: true }]) assert.deepEqual(ask({ ...note, proxyInfo }), block('not-ready'), `${type} ${JSON.stringify(proxyInfo)}`)
            assert.deepEqual(ask({ proxyInfo }), { verdict: 'allow', reason: 'unmanaged' })
          }
          assert.deepEqual(ask({ maybeForced: true, proxyInfo: FOREIGN }), { verdict: 'allow', reason: 'unmanaged' })
          assert.deepEqual(ask({ maybeForced: true, proxyInfo: direct, url: PORT }), { verdict: 'allow', reason: 'unmanaged' })
        }
      }
    }
  }
})

test('the entry of a blocked number is passed over only when it is the exact one for Force direct', () => {
  assert.deepEqual(removedHold(st({ heldExit: new Map([[X, { ...DIRECT, health: 'unknown' }]]) })), { any: false, tor: false })
  for (const over of [{ ip: '10.0.0.1' }, { port: 1080 }, { host: 'direct' }]) {
    const s = st({ containers: {}, removed: new Set([X]), heldExit: new Map([[X, { ...DIRECT, ...over }]]) })
    assert.deepEqual([removedHold(s), limitsWebRTC(s)], [{ any: true, tor: false }, true], JSON.stringify(over))
  }
})

const { isHelper, waitsForClose, closesFirst } = require('../../src/decide.js')

const HELPER_AT = `https://bulkhead.invalid/${'ab'.repeat(16)}`
const CLOSING_FOR = (/** @type {string} */ word, id = X) => new Map([[id, { word, why: '' }]])

test('a helper\'s address is known by the whole of it, for page loads and preconnects, under every label', () => {
  const s = st({ helpers: new Set([HELPER_AT]) })
  for (const cookieStoreId of [X, Y, 'firefox-default', 'firefox-private', undefined]) {
    for (const type of ['main_frame', 'speculative']) assert.equal(isHelper(s, rq({ url: HELPER_AT, type, cookieStoreId })), true)
    for (const type of ['image', 'sub_frame', 'xmlhttprequest', 'websocket', 'other', undefined]) assert.equal(isHelper(s, rq({ url: HELPER_AT, type, cookieStoreId })), false)
  }
  for (const url of ['https://bulkhead.invalid/', `${HELPER_AT}/`, `${HELPER_AT}?a`, `${HELPER_AT}#a`, HELPER_AT.replace('https', 'http'), `https://bulkhead.invalid/${'ba'.repeat(16)}`, undefined]) assert.equal(isHelper(s, rq({ url, type: 'main_frame' })), false, url)
  for (const helpers of [undefined, null, [HELPER_AT], { has: () => true }]) assert.equal(isHelper(st({ helpers }), rq({ url: HELPER_AT, type: 'main_frame' })), false)
})

test('the gate stops a helper\'s address ahead of every other rule', () => {
  const helpers = new Set([HELPER_AT])
  for (const over of [{ ready: false }, { ready: false, damaged: 'x' }, { containers: { [X]: DIRECT } }, { containers: { [X]: UP } }, { containers: {} }, { removed: new Set([X]) }, { toClose: CLOSING_FOR('closing') }]) {
    for (const proxyInfo of [NOWHERE, null, FOREIGN, routeOf(UP, X)]) {
      for (const from of [{}, { tabId: -1 }, OURS]) assert.deepEqual(decide(st({ helpers, ...over }), rq({ url: HELPER_AT, type: 'main_frame', cookieStoreId: X, proxyInfo, ...from })), block('helper'))
    }
  }
})

test('a row waits for its closing whatever its entry says, unless it is blocked or on Force direct', () => {
  for (const id of [X, 'firefox-default', 'firefox-private']) {
    for (const entry of [undefined, UP, DOWN, UNREADABLE, null]) assert.equal(waitsForClose(st({ toClose: CLOSING_FOR('closing', id), containers: entry === undefined ? {} : { [id]: entry } }), id), true)
    assert.equal(waitsForClose(st({ toClose: CLOSING_FOR('closing', Y), containers: {} }), id), false)
  }
  assert.equal(waitsForClose(st({ toClose: CLOSING_FOR('closing'), containers: { [X]: DIRECT } }), X), false)
  assert.equal(waitsForClose(st({ toClose: CLOSING_FOR('closing'), ...held() }), X), false)
  for (const toClose of [undefined, null, new Set([X]), [X]]) assert.equal(waitsForClose(st({ toClose }), X), false)
})

test('a row is closed first when it has no exit in force, and only then', () => {
  for (const id of [X, 'firefox-default', 'firefox-private']) {
    for (const entry of [undefined, UNREADABLE, { ...UP, ip: '' }, { ...UP, port: 0 }]) assert.equal(closesFirst(st({ containers: entry ? { [id]: entry } : {} }), id), true)
    for (const entry of [UP, DOWN, UNKNOWN, MISROUTED, TAKEN, CUSTOM_DOWN, TOR_LOCAL]) assert.equal(closesFirst(st({ containers: { [id]: entry } }), id), false)
    assert.equal(closesFirst(st({ containers: { [id]: UP }, toClose: CLOSING_FOR('close-failed', id) }), id), true)
  }
  assert.equal(closesFirst(st({ containers: { [X]: DIRECT } }), X), true)
  assert.equal(closesFirst(st({ containers: {}, ...held() }), X), true)
})

test('the gate and the pages say that a row waits ahead of its exit\'s own state, and stop everything but loopback', () => {
  for (const word of ['closing', 'close-failed']) {
    for (const id of [X, 'firefox-default', 'firefox-private']) {
      for (const entry of [undefined, UP, DOWN, UNKNOWN, UNREADABLE, { ...TOR_LOCAL }]) {
        const s = st({ containers: { ...(entry ? { [id]: entry } : {}), [Y]: UP }, toClose: CLOSING_FOR(word, id), issued: new Map() })
        assert.deepEqual(gateOf(s, id), { open: false, reason: word })
        for (const proxyInfo of [null, NOWHERE, FOREIGN, routeOf(UP, id)]) {
          for (const note of [{}, { routed: true }, { unrouted: true }, { unrouted: true, forced: true }]) {
            for (const type of ['main_frame', 'image', 'websocket']) assert.deepEqual(decide(s, rq({ cookieStoreId: id, type, proxyInfo, ...note })), block(word), `${id} ${type}`)
          }
        }
        const open = { ...s, allowLocal: true }
        assert.deepEqual(decide(open, rq({ cookieStoreId: id, type: 'image', url: PORT, proxyInfo: null })), { verdict: 'allow', reason: 'loopback' })
        assert.deepEqual(decide({ ...s, ready: false }, rq({ cookieStoreId: id, type: 'image' })), block('not-ready'))
        // and no other row
        assert.deepEqual(decide(s, rq({ cookieStoreId: Y, type: 'image', proxyInfo: routeOf(UP, Y) })), { verdict: 'allow', reason: 'ok' })
        assert.deepEqual(decide(s, rq({ cookieStoreId: Z, type: 'image', proxyInfo: null })), { verdict: 'allow', reason: 'unmanaged' })
      }
    }
  }
})

const MULLVAD_LISTS = ['https://api.mullvad.net/www/relays/all/', 'https://api.mullvad.net/network/v1-beta1/socks-proxies']
const listReq = (/** @type {string} */ url, over = {}) => lookReq({ url: `${url}#bkh_probe=${TOKEN}`, ...over })

test('a look may ask for Mullvad\'s two lists, once, bare and as a fetch of this page', () => {
  for (const url of MULLVAD_LISTS) {
    for (const containers of [{}, { 'firefox-container-1': UP }, { 'firefox-container-1': DOWN }]) {
      for (const strict of [true, false]) {
        const s = st({ strict, containers, issued: looking({ url }) })
        assert.equal(ownLook(s, listReq(url)), true)
        assert.deepEqual(decide(s, listReq(url)), { verdict: 'allow', reason: R.LOOK })
        assert.deepEqual(decide({ ...s, ready: false }, listReq(url)), { verdict: 'block', reason: R.NOT_READY })
        assert.deepEqual(decide({ ...s, issued: looking({ url, used: true }) }, listReq(url)), { verdict: 'block', reason: R.REROUTED })
        for (const proxyInfo of [FOREIGN, ROUTE, NOWHERE, { type: 'direct' }, { type: 'socks', host: '127.0.0.1', port: 9, proxyDNS: true }]) {
          assert.deepEqual(decide(s, listReq(url, { proxyInfo })), { verdict: 'block', reason: R.REROUTED }, JSON.stringify(proxyInfo))
        }
        for (const type of ['speculative', 'main_frame', 'sub_frame', 'image', 'websocket', 'beacon', 'other', undefined]) {
          assert.equal(ownLook(s, listReq(url, { type })), false, String(type))
          assert.equal(verdict(s, listReq(url, { type })), 'block', String(type))
        }
        for (const [name, who] of Object.entries(NOT_OURS)) {
          assert.equal(ownLook(s, listReq(url, who)), false, name)
          assert.deepEqual(decide(s, listReq(url, who)), { verdict: 'block', reason: R.REROUTED }, name)
        }
      }
    }
    for (const kind of ['check', undefined, 'LOOK']) assert.equal(ownLook(st({ containers: {}, issued: looking({ url, kind }) }), listReq(url)), false, String(kind))
  }
})

test('the set of addresses a look may leave this computer for holds Mullvad\'s two lists and no third', (t) => {
  const has = t.mock.method(Set.prototype, 'has')
  for (const url of MULLVAD_LISTS) ownLook(st({ containers: {}, issued: looking({ url }) }), listReq(url))
  const sets = new Set(has.mock.calls.filter(c => MULLVAD_LISTS.includes(c.arguments[0])).map(c => c.this))
  has.mock.restore()
  assert.deepEqual([...sets].map(s => [...s]), [MULLVAD_LISTS])
})

test('a look for any other address outside this computer gets no way out, whatever it was issued for', () => {
  const [list, socks] = MULLVAD_LISTS
  for (const url of [list.slice(0, -1), `${list}x`, `${list}?`, `${list}?a=1`, list.replace('https:', 'http:'), list.replace('.net', '.net:443'), list.replace('.net', '.net:8443'), list.replace('api.', ''), list.replace('api.', 'api.evil.'), list.replace('.net', '.net.evil.test'), list.replace('https://', 'https://a@'), list.toUpperCase(), ` ${list}`, `${socks}/`, `${socks}?x`, socks.replace('v1-beta1', 'v1'), 'https://api.mullvad.net/', 'https://am.i.mullvad.net/json', 'https://example.com/']) {
    const s = st({ containers: {}, issued: looking({ url }) })
    assert.equal(ownLook(s, listReq(url)), false, url)
    assert.equal(verdict(s, listReq(url)), 'block', url)
  }
  // a token for the one list is none for the other
  for (const [a, b] of [[list, socks], [socks, list]]) assert.equal(ownLook(st({ containers: {}, issued: looking({ url: a }) }), listReq(b)), false)
  assert.equal(ownLook(st({ containers: {}, issued: looking({ url: list }) }), listReq(list, { url: list })), false)
})

test('a look for Mullvad\'s lists never goes past an exit of No container, and the one for a port still does', () => {
  const id = 'firefox-default'
  for (const url of MULLVAD_LISTS) {
    for (const over of [
      ...[UP, DOWN, UNKNOWN, MISROUTED, TAKEN, { ...UP, ip: '' }, {}, { provider: 'direct', ip: '', port: 0, host: 'direct' }].map(c => ({ containers: { [id]: c } })),
      { containers: {}, removed: new Set([id]) },
      { containers: {}, toClose: new Map([[id, { word: 'closing' }]]) },
      { containers: {}, toClose: new Map([[id, { word: 'close-failed' }]]) }
    ]) {
      const s = st({ ...over, issued: looking({ url }) })
      assert.equal(ownLook(s, listReq(url)), false, JSON.stringify(over))
      assert.deepEqual(decide(s, listReq(url)), { verdict: 'block', reason: R.REROUTED })
      assert.equal(ownLook({ ...s, issued: looking() }, lookReq()), true)
    }
  }
})
