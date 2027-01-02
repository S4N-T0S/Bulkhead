'use strict'
const test = require('node:test')
const assert = require('node:assert')
const {
  DAMAGE, damageKind, damageFailed, damageDetails, ORDINARY, LEGEND, cookieWords, nowWords, checksCell, checkWords, circuitWords, circuitsAsked, mullvadAllDown, lockWords, timeAgo, status, stopWords, explainDetail, rawDetail, reasonLabel, rerouteText, REROUTED_PILL, webrtcState, prefetchState, flagSrc, relayTags, exitName, tunnelSuspect, tunnelHint, blockedNext, nameList, usedBy,
  noExitWords, providerRows, liveLine, damagePopup, cardHead, cardCheck, torLabel, blockedWords, blockedExit, stillBlocked,
  plain, shown, likeBuiltin, frontClock, pressHeld, bounced, knownReason, MOVED, HTTPS_ONLY, MULLVAD_CHECK, MULLVAD_FIXED, STARTING, GONE, refusal, failed, REMOVE, NO_FALLBACK, STRIPS, tableRows, sharedNote, sharedLines, goneName, inUseWords, HELD, FULL, UNSAID, LISTED, CHANGED, MADE, OTHER_EXIT, UNSAVED, allowWords, heldWords, storedWords, checkedNow, otherExit
} = require('../../src/ui/fmt.js')
const { decide, exitState } = require('../../src/decide.js')

/** @param {string} [health] @param {object} [over] */
const seen = (health, over = {}) => {
  const c = { provider: 'mullvad', check: 'mullvad', ip: '10.124.0.1', port: 1080, health, ...over }
  return { ...c, gate: exitState(c) }
}

test('timeAgo covers every bucket and its boundaries', () => {
  const now = 1_000_000_000_000
  assert.equal(timeAgo(undefined, now), '')
  assert.equal(timeAgo(0, now), '')
  assert.equal(timeAgo(now, now), 'just now')
  assert.equal(timeAgo(now - 4_999, now), 'just now')
  assert.equal(timeAgo(now - 5_000, now), '5s ago')
  assert.equal(timeAgo(now - 59_000, now), '59s ago')
  assert.equal(timeAgo(now - 60_000, now), '1m ago')
  assert.equal(timeAgo(now - 59 * 60_000, now), '59m ago')
  assert.equal(timeAgo(now - 60 * 60_000, now), '1h ago')
  assert.equal(timeAgo(now - 23 * 3_600_000, now), '23h ago')
  assert.equal(timeAgo(now - 24 * 3_600_000, now), '1d ago')
  assert.equal(timeAgo(now + 60_000, now), 'just now', 'clock skew must not go negative')
})

const NOW = 1_700_000_000_000
const AT = NOW - 11_000

const RELAY = { provider: 'mullvad', check: 'mullvad', host: 'gb-lon-wg-002', ip: '10.124.0.1', port: 1080, socksHost: 'gb-lon-wg-socks5-002', city: 'London', country: 'UK', cc: 'gb' }
const TUNNEL = { provider: 'mullvad', check: 'mullvad', host: 'mullvad-direct', ip: '10.64.0.1', port: 1080, socksHost: '', city: '', country: '', cc: '' }
const OWN = { provider: 'custom', custom: true, check: 'wtfismyip', host: 'custom:ab12cd34ef56', ip: '198.51.100.24', port: 1080, label: 'ssh box', socksHost: '', city: '', country: '', cc: '' }
const TOR = { provider: 'tor', check: 'local', host: 'tor:tor', ip: '127.0.0.1', port: 9050, socksHost: '', city: '', country: '', cc: '' }
const TBB = { ...TOR, host: 'tor:browser', port: 9150 }

/** @param {boolean | null} [found] @param {object} [over] */
const port = (found, over = {}) => ({ id: 'tor', port: 9050, label: '', check: 'local', found, askedAt: NOW - 12_000, ...over })

/** @param {object} base @param {object} [over] */
const view = (base, over = {}) => {
  const c = { healthAt: AT, ...base, ...over }
  return /** @type {any} */ ({ ...c, gate: exitState(c) })
}

/** @param {object} base @param {object} [over] @param {object} [x] */
const read = (base, over, x = {}) => status(view(base, over), { now: NOW, locale: 'en-GB', zone: 'UTC', ...x })

/** @param {ReturnType<typeof status>} st */
const words = st => [st.pill, st.line, st.note, st.short, st.badge.title].join('\n')

const PROVIDERS = ['mullvad', 'tor', 'custom', undefined, 'ivpn']
const CHECKS = ['mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify', 'own', 'off', 'local', 'onion', undefined, 'weird', '__proto__']
const HEALTHS = ['up', 'reachable', 'unchecked', 'unknown', 'down', 'misrouted', 'taken', 'checkfail', 'nottor', 'pagesfail', undefined, 'weird']
const RULES = ['2xx', 'ip', 'json', 'x', undefined]
const DETAILS = ['', 'NS_ERROR_PROXY_CONNECTION_REFUSED', 'NS_ERROR_UNKNOWN_PROXY_HOST', 'NS_ERROR_PROXY_AUTHENTICATION_FAILED', 'expected a, got b', 'The operation timed out.']

function* everyView () {
  for (const provider of PROVIDERS) {
    for (const check of CHECKS) {
      for (const rule of check === 'own' ? RULES : [undefined]) {
        for (const health of HEALTHS) {
          for (const exitIp of ['', '203.0.113.9']) {
            for (const usable of [true, false]) {
              const base = provider === 'tor' ? TOR : provider === 'custom' ? OWN : RELAY
              yield view(base, { provider, check, own: rule && { url: 'https://example.com/ip', rule, field: 'ip' }, health, exitIp, ip: usable ? base.ip : '' })
            }
          }
        }
      }
    }
  }
}

const CONTEXTS = [
  {},
  { port: port(true) }, { port: port(false) }, { port: port(null) }, { port: port(undefined, { askedAt: undefined }) },
  { port: port(true), perSite: true, forSite: true }, { perSite: true, forSite: false }
]

test('the status table: pill, look and line of every state', () => {
  /** @type {[string, ReturnType<typeof status>, string, string, string][]} */
  const rows = [
    ['no exit', status(undefined, { now: NOW }), 'Not protected', 'off', ''],
    ['Mullvad, passed', read(RELAY, { health: 'up', exitIp: '185.213.154.68' }), 'Protected', 'up', 'address 185.213.154.68 · verified by Mullvad 11s ago'],
    ['the tunnel exit, passed', read(TUNNEL, { health: 'up', exitIp: '185.213.154.68' }), 'Protected', 'up', 'address 185.213.154.68 · verified by Mullvad 11s ago'],
    ['Mullvad, not answered yet', read(RELAY, { health: 'unknown' }), 'Blocked: checking', 'unknown', 'last checked 11s ago'],
    ['Mullvad, never checked', read(RELAY, { health: 'unknown', healthAt: undefined }), 'Blocked: checking', 'unknown', 'not checked yet'],
    ['Mullvad, down', read(RELAY, { health: 'down', healthDetail: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }), 'Blocked: exit not answering', 'down', 'last checked 11s ago'],
    ['custom, wtfismyip', read(OWN, { health: 'up', exitIp: '203.0.113.9' }), 'Protected', 'up', 'address 203.0.113.9 · verified by wtfismyip 11s ago'],
    ['custom, the Tor Project', read(OWN, { check: 'torproject', health: 'up', exitIp: '203.0.113.9' }), 'Protected', 'up', 'address 203.0.113.9 · verified by the Tor Project 11s ago'],
    ['custom, Mullvad', read(OWN, { check: 'mullvad', health: 'up', exitIp: '203.0.113.9' }), 'Protected', 'up', 'address 203.0.113.9 · verified by Mullvad 11s ago'],
    ['custom, ident.me', read(OWN, { check: 'identme', health: 'up', exitIp: '203.0.113.9' }), 'Protected', 'up', 'address 203.0.113.9 · verified by ident.me 11s ago'],
    ['custom, ipify', read(OWN, { check: 'ipify', health: 'up', exitIp: '203.0.113.9' }), 'Protected', 'up', 'address 203.0.113.9 · verified by ipify 11s ago'],
    ['custom, own URL that returns an address', read(OWN, { check: 'own', own: { url: 'https://example.com/ip', rule: 'ip', field: '' }, health: 'up', exitIp: '203.0.113.9' }), 'Protected', 'up', 'address 203.0.113.9 · verified by your URL 11s ago'],
    ['custom, reachability only', read(OWN, { check: 'reach', health: 'reachable' }), 'Routed: reachable', 'neutral', 'traffic passes · where it comes out is not known · checked 11s ago'],
    ['custom, own URL on any 2xx', read(OWN, { check: 'own', own: { url: 'https://example.com/', rule: '2xx', field: '' }, health: 'reachable' }), 'Routed: reachable', 'neutral', 'traffic passes · where it comes out is not known · checked 11s ago'],
    ['custom, checks off', read(OWN, { check: 'off', health: 'unchecked', healthAt: undefined }), 'Routed: not checked', 'neutral', 'checks are off · nothing has been verified since Firefox started'],
    ['custom, not answered yet', read(OWN, { health: 'unknown' }), 'Blocked: checking', 'unknown', 'last checked 11s ago'],
    ['custom, the service is silent', read(OWN, { health: 'checkfail' }), 'Blocked: check failed', 'down', 'last checked 11s ago'],
    ['custom, down', read(OWN, { health: 'down', healthDetail: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }), 'Blocked: exit not answering', 'down', 'last checked 11s ago'],
    ['custom, pages failing', read(OWN, { check: 'off', health: 'pagesfail' }), 'Blocked: pages failing', 'down', 'last page failed 11s ago'],
    ['Tor, Local only, answers like Tor', read(TOR, { health: 'unchecked' }, { port: port(true) }), 'Sent to Tor', 'neutral tor', 'Tor seems to be running on port 9050 · checked 12s ago'],
    ['Tor, Local only, cannot be asked', read(TOR, { health: 'unchecked' }, { port: port(null) }), 'Sent to port 9050', 'neutral tor', 'Bulkhead cannot see whether Tor is listening there.'],
    ['Tor, nothing listening', read(TOR, { health: 'down' }, { port: port(false) }), 'Blocked: Tor is not running', 'down', 'last checked 12s ago'],
    ['Tor, nothing listening, a chosen check', read(TOR, { check: 'torproject', health: 'down' }, { port: port(false) }), 'Blocked: Tor is not running', 'down', 'last checked 12s ago'],
    ['Tor, a chosen check not answered yet', read(TOR, { check: 'torproject', health: 'unknown' }, { port: port(true) }), 'Blocked: checking', 'unknown', ''],
    ['Tor Project check passed', read(TOR, { check: 'torproject', health: 'up', exitIp: '185.220.101.34' }, { port: port(true) }), 'On Tor', 'neutral tor seen', 'address last seen 185.220.101.34 · 11s ago · listed as a Tor exit'],
    ['Tor, Mullvad answered', read(TOR, { check: 'mullvad', health: 'up', exitIp: '185.220.101.34' }), 'On Tor', 'neutral tor seen', 'address last seen 185.220.101.34 · 11s ago'],
    ['Tor, wtfismyip answered', read(TOR, { check: 'wtfismyip', health: 'up', exitIp: '185.220.101.34' }), 'On Tor', 'neutral tor seen', 'address last seen 185.220.101.34 · 11s ago'],
    ['Tor, ident.me answered', read(TOR, { check: 'identme', health: 'up', exitIp: '185.220.101.34' }), 'On Tor', 'neutral tor seen', 'address last seen 185.220.101.34 · 11s ago'],
    ['Tor, ipify answered', read(TOR, { check: 'ipify', health: 'up', exitIp: '185.220.101.34' }), 'On Tor', 'neutral tor seen', 'address last seen 185.220.101.34 · 11s ago'],
    ['Tor, onion address reached', read(TOR, { check: 'onion', health: 'reachable' }), 'On Tor', 'neutral tor seen', 'reached an onion address 11s ago'],
    ['Tor, reachability only', read(TOR, { check: 'reach', health: 'reachable' }), 'On Tor', 'neutral tor seen', 'traffic passes · checked 11s ago'],
    ['Tor, new circuit since the check', read(TOR, { check: 'torproject', health: 'up', exitIp: '' }), 'On Tor', 'neutral tor seen', 'new circuit · its address has not been seen'],
    ['Tor, not a Tor exit', read(TOR, { check: 'torproject', health: 'nottor', exitIp: '198.51.100.77' }), 'Blocked: not a Tor exit', 'down', 'last checked 11s ago'],
    ['Tor, the chosen check is silent', read(TOR, { check: 'torproject', health: 'checkfail' }), 'Blocked: check failed', 'down', 'last checked 11s ago']
  ]
  for (const [name, st, pill, look, line] of rows) {
    assert.equal(st.pill, pill, name)
    assert.equal(st.look, look, name)
    assert.equal(st.line, line, name)
  }
})

test('the status table: the reason a stopped state gives, short and with advice', () => {
  const refused = 'Nothing answered at this exit. Usually that means the Mullvad app is not connected.'
  /** @type {[string, ReturnType<typeof status>, string, string][]} */
  const rows = [
    ['Mullvad, checking', read(RELAY, { health: 'unknown' }),
      'Checking this exit. Traffic here is blocked until the check passes.',
      'Checking this exit. Traffic here is blocked until the check passes.'],
    ['Mullvad, down', read(RELAY, { health: 'down', healthDetail: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }), refused, refused],
    ['Mullvad, down with nothing recorded', read(RELAY, { health: 'down' }), 'This exit is not answering.', 'This exit is not answering.'],
    ['custom, down', read(OWN, { health: 'down', healthDetail: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }),
      'Nothing answered at this exit. Check it is running, on that port.',
      'Nothing answered at this exit. Check it is running, on that port.'],
    ['custom, the service is silent', read(OWN, { health: 'checkfail' }),
      'wtfismyip did not answer through ssh box. Either the exit is down or that service is.',
      'wtfismyip did not answer through ssh box. Either the exit is down or that service is. Press Re-check, or choose another check.'],
    ['custom, own URL silent', read(OWN, { check: 'own', own: { url: 'https://example.com/ip', rule: 'ip', field: '' }, health: 'checkfail' }),
      'Your URL did not answer through ssh box. Either the exit is down or that service is.',
      'Your URL did not answer through ssh box. Either the exit is down or that service is. Press Re-check, or choose another check.'],
    ['custom, pages failing', read(OWN, { check: 'off', health: 'pagesfail' }),
      'pages stopped loading through it',
      'Pages stopped loading through ssh box. Its checks are off, so that is all Bulkhead knows. Check that it is running, then press Try again.'],
    ['Tor, nothing listening', read(TOR, { health: 'down' }, { port: port(false) }),
      'Nothing is listening on port 9050.',
      'Nothing is listening on port 9050. Start Tor on this computer, then press Re-check.'],
    ['Tor Browser, nothing listening', read(TBB, { health: 'down' }, { port: port(false, { id: 'browser', port: 9150 }) }),
      'Nothing is listening on port 9150. Tor Browser only keeps that port open while it is running.',
      'Nothing is listening on port 9150. Tor Browser only keeps that port open while it is running.'],
    ['Tor, a chosen check not answered yet', read(TOR, { check: 'torproject', health: 'unknown' }),
      'waiting for the Tor Project to answer through port 9050',
      'Waiting for the Tor Project to answer through port 9050. Traffic here is blocked until it does.'],
    ['Tor, waiting for the onion address', read(TOR, { check: 'onion', health: 'unknown' }),
      'waiting for the onion address to answer through port 9050',
      'Waiting for the onion address to answer through port 9050. Traffic here is blocked until it does.'],
    ['Tor, waiting for Mozilla', read(TOR, { check: 'reach', health: 'unknown' }),
      'waiting for Mozilla to answer through port 9050',
      'Waiting for Mozilla to answer through port 9050. Traffic here is blocked until it does.'],
    ['Tor, not a Tor exit', read(TOR, { check: 'torproject', health: 'nottor', exitIp: '198.51.100.77' }),
      'The Tor Project does not list 198.51.100.77 as a Tor exit. A new exit can take a while to be listed.',
      'The Tor Project does not list 198.51.100.77 as a Tor exit. A new exit can take a while to be listed.'],
    ['Tor, the chosen check is silent', read(TOR, { check: 'torproject', health: 'checkfail' }),
      'The Tor Project did not answer through port 9050. Either Tor has not connected or that service is down.',
      'The Tor Project did not answer through port 9050. Either Tor has not connected or that service is down. Press Re-check, or choose another check.'],
    ['Tor, ipify is silent', read(TOR, { check: 'ipify', health: 'checkfail' }),
      'ipify did not answer through port 9050. Either Tor has not connected or that service is down.',
      'ipify did not answer through port 9050. Either Tor has not connected or that service is down. Press Re-check, or choose another check.']
  ]
  for (const [name, st, short, note] of rows) {
    assert.equal(st.short, short, name)
    assert.equal(st.note, note, name)
  }

  assert.equal(read(RELAY, { health: 'down', healthDetail: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }).raw, 'NS_ERROR_PROXY_CONNECTION_REFUSED')
  assert.equal(read(RELAY, { health: 'up', healthDetail: 'gb-lon-wg-socks5-002' }).raw, '')
  assert.equal(read(OWN, { check: 'off', health: 'pagesfail' }).retry, 'Try again')
  assert.equal(read(TOR, { check: 'torproject', health: 'nottor', exitIp: '198.51.100.77' }).retry, 'Try again')
  assert.equal(read(TOR, { check: 'torproject', health: 'nottor', exitIp: '198.51.100.77' }).ip, '198.51.100.77')
  assert.equal(read(RELAY, { health: 'down' }).retry, '')
  assert.equal(read(RELAY, { health: 'unknown' }).warn, true)
  assert.equal(read(TOR, { check: 'torproject', health: 'unknown' }).warn, true)
  assert.equal(read(RELAY, { health: 'down' }).warn, false)
})

test('a wrong exit, a taken check and a check parked for its second look each have their words', () => {
  const wrong = read(RELAY, { health: 'misrouted', healthDetail: 'expected gb-lon-wg-socks5-002, got de-fra-wg-socks5-001' })
  assert.equal(wrong.pill, 'Blocked: wrong exit')
  assert.equal(wrong.note, 'Traffic came out at a different server than the one set for this container.')
  assert.equal(wrong.raw, 'expected gb-lon-wg-socks5-002, got de-fra-wg-socks5-001')
  const taken = read(RELAY, { health: 'taken', healthDetail: 'It took the check meant for this exit.' })
  assert.equal(taken.pill, 'Blocked: another proxy')
  assert.equal(taken.note, 'It took the check meant for this exit.')
  for (const st of [wrong, taken]) {
    assert.equal(st.look, 'down')
    assert.equal(st.line, 'last checked 11s ago')
    assert.equal(st.badge.text, '!')
  }
  const parked = read(RELAY, { health: 'unknown', healthDetail: 'The last check bypassed this exit. Checking again.' })
  assert.equal(parked.short, 'The last check bypassed this exit. Checking again.')
  assert.equal(parked.note, 'Checking this exit. Traffic here is blocked until the check passes.')
})

test('a takeover of this tab reads blocked over an exit that checks out', () => {
  const st = read(RELAY, { health: 'up', exitIp: '185.213.154.68' }, { takeover: { via: '127.0.0.1:9050' } })
  assert.equal(st.pill, REROUTED_PILL)
  assert.equal(st.look, 'down')
  assert.equal(st.reason, 'rerouted')
  assert.deepEqual(st.badge, { text: '!', title: 'Blocked: another proxy (127.0.0.1:9050) tried to take this tab\'s traffic' })
  assert.equal(st.line, 'address 185.213.154.68 · verified by Mullvad 11s ago')
  const down = read(RELAY, { health: 'down' }, { takeover: { via: '' } })
  assert.equal(down.pill, 'Blocked: exit not answering')
  assert.equal(down.reason, 'proxy-down')
})

test('the badge says what the pill says', () => {
  /** @type {[ReturnType<typeof status>, string, string][]} */
  const rows = [
    [status(undefined, { now: NOW }), '', 'Not protected: no exit set here'],
    [read(RELAY, { health: 'up', exitIp: '185.213.154.68' }), '', 'Protected: gb-lon-wg-002 · address 185.213.154.68 · checked at 22:13'],
    [read(TUNNEL, { health: 'up', exitIp: '185.213.154.68' }), '', 'Protected: Mullvad tunnel exit · address 185.213.154.68 · checked at 22:13'],
    [read(OWN, { label: 'VPS Helsinki', health: 'up', exitIp: '203.0.113.9', healthAt: NOW }), '', 'Protected: VPS Helsinki · address 203.0.113.9 · checked at 22:13'],
    [read(RELAY, { health: 'up', exitIp: '' }), '', 'Protected: gb-lon-wg-002 · checked at 22:13'],
    [read(RELAY, { health: 'up', exitIp: '2a03:1b20:5:f011::a09f', healthAt: undefined }), '', 'Protected: gb-lon-wg-002 · address 2a03:1b20:5:f011::a09f'],
    [read(OWN, { check: 'off', health: 'unchecked' }), '', 'Routed, not checked: ssh box'],
    [read(OWN, { check: 'reach', health: 'reachable' }), '', 'Routed, reachable: ssh box'],
    [read(TOR, { health: 'unchecked' }, { port: port(true) }), '', 'Sent to Tor, port 9050'],
    [read(TOR, { health: 'unchecked' }, { port: port(null) }), '', 'Sent to port 9050'],
    [read(TBB, { health: 'unchecked' }, { port: port(null, { id: 'browser', port: 9150 }) }), '', 'Sent to port 9150'],
    [read(TOR, { check: 'torproject', health: 'up', exitIp: '185.220.101.34', healthAt: NOW - 60_000 }, { perSite: true, forSite: true }), '', 'On Tor, port 9050 · address for this site last seen 185.220.101.34 at 22:12'],
    [read(TOR, { check: 'torproject', health: 'up', exitIp: '185.220.101.34', healthAt: NOW - 60_000 }), '', 'On Tor, port 9050 · address last seen 185.220.101.34 at 22:12'],
    [read(TOR, { check: 'onion', health: 'reachable' }), '', 'On Tor, port 9050'],
    [read(TOR, { check: 'torproject', health: 'up', exitIp: '' }), '', 'On Tor, port 9050'],
    [read(TOR, { health: 'down' }, { port: port(false) }), '!', 'Blocked: Tor is not running. Nothing is listening on port 9050.'],
    [read(TOR, { check: 'torproject', health: 'unknown' }), '?', 'Blocked: checking. Waiting for the Tor Project to answer through port 9050.'],
    [read(TOR, { check: 'torproject', health: 'nottor', exitIp: '198.51.100.77' }), '!', 'Blocked: not a Tor exit. The Tor Project does not list 198.51.100.77 as a Tor exit. A new exit can take a while to be listed.'],
    [read(TOR, { check: 'torproject', health: 'checkfail' }), '!', 'Blocked: check failed. The Tor Project did not answer through port 9050. Either Tor has not connected or that service is down.'],
    [read(OWN, { check: 'off', health: 'pagesfail' }), '!', 'Blocked: pages failing. Pages stopped loading through it.'],
    [read(RELAY, { health: 'down', healthDetail: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }), '!', 'Blocked: exit not answering. Nothing answered at this exit. Usually that means the Mullvad app is not connected.'],
    [read(RELAY, { health: 'unknown' }), '?', 'Blocked: checking. Checking this exit. Traffic here is blocked until the check passes.'],
    [read(OWN, { health: 'unknown' }), '?', 'Blocked: checking. Checking this exit. Traffic here is blocked until the check passes.']
  ]
  for (const [st, text, title] of rows) {
    assert.equal(st.badge.title, title)
    assert.equal(st.badge.text, text, title)
  }
})

test('the toolbar title of a protected exit has the address the table and the popup show, and no country', () => {
  for (const base of [RELAY, TUNNEL, OWN]) {
    const st = read(base, { health: 'up', exitIp: '185.213.154.68' })
    assert.equal(st.ip, '185.213.154.68')
    assert.ok(st.line.startsWith('address 185.213.154.68 · '), st.line)
    assert.match(st.badge.title, /^Protected: [^·]+ · address 185\.213\.154\.68 · checked at 22:13$/)
    assert.doesNotMatch(st.badge.title, /London|UK/)
  }
  const tor = read(TOR, { check: 'torproject', health: 'up', exitIp: '185.220.101.34', healthAt: NOW - 60_000 })
  const own = read(OWN, { health: 'up', exitIp: '185.220.101.34', healthAt: NOW - 60_000 })
  const facts = (/** @type {string} */ title) => title.replace(/(last seen \S+) at/, '$1 · at').split(' · ').map(part => part.replace(/^(On|Protected:) .*/, 'name').replace(/^address (last seen )?\S+$/, 'address').replace(/^(checked )?at 22:12$/, 'when'))
  assert.deepEqual(facts(own.badge.title), facts(tor.badge.title))
  assert.deepEqual(facts(own.badge.title), ['name', 'address', 'when'])
})

test('the toolbar title has the time of the check, with the day once it was not today', () => {
  const at = (/** @type {string} */ s) => Date.parse(s)
  const own = (/** @type {number} */ healthAt, /** @type {object} */ x) => read(OWN, { health: 'up', exitIp: '203.0.113.9', healthAt }, x).badge.title.replace('Protected: ssh box · address 203.0.113.9 · ', '')
  const tor = (/** @type {number} */ healthAt, /** @type {object} */ x) => read(TOR, { check: 'torproject', health: 'up', exitIp: '185.220.101.34', healthAt }, x).badge.title.replace('On Tor, port 9050 · address last seen ', '')
  const now = at('2026-12-27T00:30:00Z')
  assert.equal(own(at('2026-12-27T00:05:59Z'), { now }), 'checked at 00:05')
  assert.equal(own(at('2026-12-26T23:59:59Z'), { now }), 'checked on 26 Dec at 23:59')
  assert.equal(tor(at('2026-12-27T00:05:59Z'), { now }), '185.220.101.34 at 00:05')
  assert.equal(tor(at('2026-12-26T23:59:59Z'), { now }), '185.220.101.34 on 26 Dec at 23:59')
  // the day is the user's, and so is the way a time is written
  assert.equal(own(at('2026-12-26T23:59:59Z'), { now, zone: 'Europe/Zurich' }), 'checked at 00:59')
  assert.equal(own(at('2026-12-26T14:05:00Z'), { now, locale: 'en-US' }).replace('\u202f', ' '), 'checked on Dec 26 at 2:05 PM')
  const later = read(OWN, { health: 'up', exitIp: '203.0.113.9' }, { now: NOW + 3_600_000 })
  assert.equal(later.badge.title, read(OWN, { health: 'up', exitIp: '203.0.113.9' }).badge.title)
  assert.equal(later.line, 'address 203.0.113.9 · verified by wtfismyip 1h ago')
})

test('a time that cannot be written leaves the title without one', () => {
  const none = read(OWN, { health: 'up', exitIp: '203.0.113.9', healthAt: 0 }).badge.title
  for (const healthAt of [NaN, Infinity, -Infinity, 9e15, -9e15, '1700000000000', {}]) {
    assert.equal(read(OWN, { health: 'up', exitIp: '203.0.113.9', healthAt }).badge.title, none, String(healthAt))
  }
  assert.doesNotMatch(none, /checked|at \d/)
})

test('no toolbar title has an age in it', () => {
  for (const c of everyView()) {
    for (const x of CONTEXTS) assert.doesNotMatch(status(c, { now: NOW, locale: 'en-GB', zone: 'UTC', ...x }).badge.title, /\bago\b|just now/)
  }
})

test('every stopped state starts with "Blocked:"', () => {
  let stopped = 0
  for (const c of everyView()) {
    if (c.gate.open) continue
    for (const x of CONTEXTS) {
      for (const healthDetail of DETAILS) {
        const st = status({ ...c, healthDetail }, { now: NOW, ...x })
        const at = `${c.provider}/${c.check}/${c.health}/${c.gate.reason}`
        assert.match(st.pill, /^Blocked: \S/, at)
        assert.match(st.badge.title, /^Blocked: \S/, at)
        assert.ok(st.badge.text === '!' || st.badge.text === '?', at)
        assert.equal(st.reason, c.gate.reason, at)
        stopped++
      }
    }
  }
  assert.ok(stopped > 10_000)
})

test('an unrecognised state fails loud rather than reassuring', () => {
  // the dangerous regression is a future state rendering as "Not protected"
  // (grey, sounds inert) or worse as "Protected"
  const known = ['up', 'down', 'misrouted', 'unknown', 'taken'].map(h => read(RELAY, { health: h }).pill)
  for (const base of [RELAY, OWN, TOR]) {
    for (const health of ['weird', undefined, ...(base === OWN ? [] : ['pagesfail'])]) {
      const st = read(base, { check: 'mullvad', health })
      assert.equal(st.pill, 'Blocked: unknown state', `${base.provider}/${health}`)
      assert.equal(st.look, 'down')
      assert.ok(!known.includes(st.pill), 'must not borrow a known label')
    }
  }
  assert.equal(read(RELAY, { ip: '', health: 'up' }).pill, 'Blocked: unknown state')
  for (const gate of [undefined, null, {}, { open: 'yes' }, { open: 1, reason: 'ok' }]) {
    const st = status(/** @type {any} */ ({ ...RELAY, health: 'up', exitIp: '185.213.154.68', gate }), { now: NOW })
    assert.equal(st.pill, 'Blocked: unknown state', JSON.stringify(gate))
    assert.equal(st.look, 'down')
    assert.equal(st.badge.text, '!')
  }
  for (const [base, checks] of /** @type {[object, (string | undefined)[]][]} */ ([[OWN, [undefined, 'weird', 'own', 'onion', 'local']], [TOR, [undefined, 'weird', 'own', 'off']]])) {
    for (const check of checks) {
      const c = view(base, { check, health: 'unknown' })
      assert.equal(c.gate.open, false)
      const st = status(c, { now: NOW })
      assert.equal(st.pill, 'Blocked: check failed', `${c.provider}/${check}`)
      assert.equal(st.note, 'No check is set for this exit. Choose one in Settings.')
      assert.equal(st.short, st.note)
    }
  }
})

test('green needs an address, and Tor is never green', () => {
  let green = 0
  for (const c of everyView()) {
    for (const x of CONTEXTS) {
      const st = status(c, { now: NOW, ...x })
      const at = `${c.provider}/${c.check}/${c.health}/${c.exitIp}`
      assert.equal(st.look === 'up', st.pill === 'Protected', at)
      assert.equal(/protected/i.test(words(st)), st.look === 'up', at)
      if (st.look !== 'up') continue
      green++
      assert.equal(c.gate.open, true, at)
      assert.equal(c.health, 'up', at)
      assert.notEqual(c.provider, 'tor', at)
      assert.ok(c.exitIp || c.provider === 'mullvad', at)
    }
  }
  assert.ok(green > 0)

  for (const [base, over] of /** @type {[object, object][]} */ ([
    [OWN, { check: 'reach', health: 'reachable' }],
    [OWN, { check: 'off', health: 'unchecked' }],
    [OWN, { check: 'mullvad', health: 'up', exitIp: '' }],
    [TOR, { health: 'unchecked' }],
    [TOR, { check: 'onion', health: 'reachable' }],
    [TOR, { check: 'torproject', health: 'up', exitIp: '185.220.101.34' }],
    [TOR, { check: 'mullvad', health: 'up', exitIp: '185.220.101.34' }]
  ])) {
    const c = view(base, over)
    assert.equal(c.gate.open, true)
    const st = status(c, { now: NOW })
    assert.notEqual(st.look, 'up', JSON.stringify(over))
    assert.doesNotMatch(words(st), /protected|verified by/i, JSON.stringify(over))
  }
  for (const health of ['reachable', 'unchecked', 'unknown', undefined]) {
    const st = status(/** @type {any} */ ({ ...OWN, health, exitIp: '203.0.113.9', gate: { open: true, reason: 'ok' } }), { now: NOW })
    assert.notEqual(st.look, 'up', String(health))
    assert.notEqual(st.pill, 'Protected', String(health))
  }
  assert.equal(read(OWN, { check: 'mullvad', health: 'up', exitIp: '' }).pill, 'Routed: reachable')
  assert.equal(read(RELAY, { health: 'up', exitIp: '' }).pill, 'Protected')
  assert.equal(read(RELAY, { health: 'up', exitIp: '' }).line, 'verified by Mullvad 11s ago')
})

test('the words follow the gate', () => {
  const FLOWING = ['up', 'neutral', 'neutral tor', 'neutral tor seen']
  let open = 0
  for (const c of everyView()) {
    for (const x of CONTEXTS) {
      const st = status(c, { now: NOW, ...x })
      const at = `${c.provider}/${c.check}/${c.health}`
      if (c.gate.open) {
        open++
        assert.doesNotMatch(words(st), /blocked/i, at)
        assert.ok(FLOWING.includes(st.look), `${at}: ${st.look}`)
        assert.equal(st.badge.text, '', at)
        assert.equal(st.reason, '', at)
        assert.equal(st.note, '', at)
      } else {
        assert.ok(st.look === 'down' || st.look === 'unknown', `${at}: ${st.look}`)
        assert.doesNotMatch(st.pill, /^(Protected|Routed|Sent to|On Tor|Not protected)/, at)
      }
    }
  }
  assert.ok(open > 0)
})

test('a dead Tor port never reads "exit not answering" and never names the Mullvad app', () => {
  for (const check of CHECKS) {
    for (const healthDetail of ['', ...Object.keys(/** @type {any} */ ({ NS_ERROR_PROXY_CONNECTION_REFUSED: 1, NS_ERROR_UNKNOWN_PROXY_HOST: 1, NS_ERROR_PROXY_AUTHENTICATION_FAILED: 1, NS_ERROR_CONNECTION_REFUSED: 1 }))]) {
      for (const x of CONTEXTS) {
        const c = view(TOR, { check, health: 'down', healthDetail })
        const st = status(c, { now: NOW, ...x })
        const all = `${words(st)}\n${st.raw}`
        assert.doesNotMatch(all, /exit not answering|Mullvad app|outside the Mullvad tunnel/, `${check}/${healthDetail}: ${all}`)
        if (c.gate.reason === 'tor-down') assert.match(st.pill, /^Blocked: (Tor is not running|check not run yet)$/, String(check))
      }
    }
  }
  for (const c of everyView()) {
    if (c.provider !== 'tor') continue
    for (const healthDetail of DETAILS) {
      assert.doesNotMatch(words(status({ ...c, healthDetail }, { now: NOW })), /exit not answering|Mullvad app|outside the Mullvad tunnel/, `${c.check}/${c.health}`)
    }
  }
  const again = 'Something is listening on port 9050 again. Press Re-check.'
  for (const found of [true, null]) {
    const st = read(TOR, { check: 'torproject', health: 'down' }, { port: port(found) })
    assert.equal(st.note, again)
    assert.equal(st.short, again)
    assert.equal(st.pill, 'Blocked: check not run yet')
  }
  assert.equal(read(TOR, { check: 'torproject', health: 'down' }, { port: port(false) }).short, 'Nothing is listening on port 9050.')
})

test('the exit for this site is only said for a check made from this tab\'s site', () => {
  const seen = { check: 'torproject', health: 'up', exitIp: '185.220.101.34' }
  const site = 'address for this site last seen 185.220.101.34 · 11s ago · listed as a Tor exit'
  const whole = 'address last seen 185.220.101.34 · 11s ago · listed as a Tor exit'
  assert.equal(read(TOR, seen, { perSite: true, forSite: true }).line, site)
  assert.equal(read(TOR, seen, { perSite: true, forSite: false }).line, whole)
  assert.equal(read(TOR, seen, { perSite: true }).line, whole)
  assert.equal(read(TOR, seen, { perSite: false, forSite: true }).line, whole)
  assert.equal(read(TOR, seen, {}).line, whole)
  assert.equal(read(TOR, seen, { perSite: true, forSite: /** @type {any} */ ('yes') }).line, whole)

  const fresh = { check: 'torproject', health: 'up', exitIp: '' }
  assert.equal(read(TOR, fresh, { perSite: true, forSite: true }).line, 'new circuit for this site · its address has not been seen')
  assert.equal(read(TOR, fresh, { perSite: true, forSite: false }).line, 'new circuit · its address has not been seen')
  assert.equal(read(TOR, fresh, { perSite: false, forSite: true }).line, 'new circuit · its address has not been seen')

  const old = { ...seen, healthAt: NOW - 600_001 }
  assert.equal(read(TOR, old).line, 'address last seen 185.220.101.34 · 10m ago · listed as a Tor exit · may have changed')
  assert.equal(read(TOR, { ...old, check: 'ipify' }).line, 'address last seen 185.220.101.34 · 10m ago · may have changed')
  assert.equal(read(TOR, { ...seen, healthAt: NOW - 600_000 }).line, 'address last seen 185.220.101.34 · 10m ago · listed as a Tor exit')
})

test('a Tor port nobody has asked since Firefox started says so', () => {
  for (const p of [undefined, port(undefined, { askedAt: undefined })]) {
    const st = read(TOR, { health: 'unchecked' }, { port: p })
    assert.equal(st.pill, 'Sent to port 9050')
    assert.equal(st.look, 'neutral tor')
    assert.equal(st.line, 'Bulkhead has not looked for Tor since Firefox started.')
    assert.equal(st.badge.title, 'Sent to port 9050')
  }
  assert.equal(read(TOR, { health: 'unchecked' }, { port: port(true, { port: 9150 }) }).pill, 'Sent to port 9050')
})

test('a service is named the way a sentence needs', () => {
  const tp = read(OWN, { check: 'torproject', health: 'checkfail' })
  assert.equal(tp.short, 'The Tor Project did not answer through ssh box. Either the exit is down or that service is.')
  assert.equal(tp.badge.title, 'Blocked: check failed. The Tor Project did not answer through ssh box. Either the exit is down or that service is.')
  assert.equal(read(OWN, { check: 'torproject', health: 'up', exitIp: '203.0.113.9' }).line, 'address 203.0.113.9 · verified by the Tor Project 11s ago')
  for (const [check, name] of [['wtfismyip', 'wtfismyip'], ['identme', 'ident.me'], ['ipify', 'ipify']]) {
    const own = read(OWN, { check, health: 'checkfail' })
    assert.ok(own.short.startsWith(`${name} did not answer through ssh box.`), name)
    assert.ok(own.note.startsWith(`${name} did not answer`), name)
    assert.equal(own.badge.title, `Blocked: check failed. ${name} did not answer through ssh box. Either the exit is down or that service is.`)
    const tor = read(TOR, { check, health: 'checkfail' })
    assert.ok(tor.short.startsWith(`${name} did not answer through port 9050.`), name)
    assert.ok(tor.badge.title.startsWith(`Blocked: check failed. ${name} did not answer`), name)
  }
  assert.ok(read(OWN, { check: 'mullvad', health: 'checkfail' }).short.startsWith('Mullvad did not answer through ssh box.'))
  assert.ok(read(OWN, { check: 'reach', health: 'checkfail' }).short.startsWith('Mozilla did not answer through ssh box.'))
  assert.ok(read(TOR, { check: 'onion', health: 'checkfail' }).short.startsWith('The onion address did not answer through port 9050.'))
})

test('exitName names each kind of exit, also with nothing else to go by', () => {
  assert.equal(exitName(/** @type {any} */ (RELAY)), 'gb-lon-wg-002')
  assert.equal(exitName(/** @type {any} */ (TUNNEL)), 'Mullvad tunnel exit')
  assert.equal(exitName(/** @type {any} */ (OWN)), 'ssh box')
  assert.equal(exitName(/** @type {any} */ ({ ...OWN, label: '' })), 'custom exit')
  assert.equal(exitName(/** @type {any} */ (TOR)), 'Tor, port 9050')
  assert.equal(exitName(/** @type {any} */ (TBB)), 'Tor Browser\'s Tor, port 9150')
  assert.equal(exitName(/** @type {any} */ ({ ...TOR, host: 'tor:0123456789ab', port: 9055 })), 'Tor, port 9055')
  const lost = read({ ...TOR, host: 'tor:0123456789ab', port: 9055 }, { check: undefined, health: 'unknown' })
  assert.equal(lost.pill, 'Blocked: check failed')
  assert.equal(lost.badge.title, 'Blocked: check failed. No check is set for this exit. Choose one in Settings.')
})

test('the question before an exit is removed names who is asked about', () => {
  const ordinary = 'a proxy if Firefox or another extension sets one, and otherwise your ordinary connection (the Mullvad app if it is connected, your internet provider if no VPN is)'
  const one = 'It keeps its cookies unless your browser clears them, so a site you opened there may recognise the same session.'
  const many = 'They keep their cookies unless your browser clears them, so a site you opened there may recognise the same session.'

  assert.equal(REMOVE, 'Remove exit')
  assert.deepEqual(stopWords('firefox-container-3', 'Personal', /** @type {any} */ (RELAY), true), {
    group: 'Remove the exit for Personal?',
    name: 'Remove exit for Personal',
    text: `With no exit, Personal uses ${ordinary}. ${one}`,
    go: 'Remove exit',
    stay: 'Keep it on Mullvad'
  })
  assert.equal(stopWords('firefox-container-4', 'Research', /** @type {any} */ (TOR), false).stay, 'Keep it on Tor')
  assert.equal(stopWords('firefox-container-5', 'Work', /** @type {any} */ (OWN), false).stay, 'Keep it on ssh box')
  assert.equal(stopWords('firefox-container-3', 'Personal', /** @type {any} */ (TUNNEL), false).stay, 'Keep it on Mullvad')

  assert.deepEqual(stopWords('firefox-default', 'No container', /** @type {any} */ (RELAY), true), {
    group: 'Remove the exit for No container?',
    name: 'Remove exit for No container',
    text: `With no exit, these tabs use ${ordinary}. ${many}`,
    go: 'Remove exit',
    stay: 'Keep them on Mullvad'
  })
  assert.deepEqual(stopWords('firefox-default', 'No container', /** @type {any} */ (RELAY), false), {
    group: 'Remove the exit for No container?',
    name: 'Remove exit for No container',
    text: `With no exit, tabs outside any container use ${ordinary}. ${many}`,
    go: 'Remove exit',
    stay: 'Keep them on Mullvad'
  })
  for (const short of [true, false]) {
    const priv = stopWords('firefox-private', 'Private windows', /** @type {any} */ ({ ...OWN, label: 'VPS Helsinki' }), short)
    assert.equal(priv.group, 'Remove the exit for Private windows?')
    assert.equal(priv.text, `With no exit, private windows use ${ordinary}. ${many}`)
    assert.equal(priv.go, 'Remove exit')
    assert.equal(priv.stay, 'Keep them on VPS Helsinki')
  }
  assert.equal(stopWords('firefox-private', 'Private windows', /** @type {any} */ (TOR), true).stay, 'Keep them on Tor')

  const long = 'Research, long reads and reference material'
  const cut = stopWords('firefox-container-4', long, /** @type {any} */ (TOR), true)
  assert.equal(cut.group, `Remove the exit for ${long}?`)
  assert.equal(cut.name, `Remove exit for ${long}`)
  assert.equal(cut.text, `With no exit, this container uses ${ordinary}. ${one}`)
  assert.equal(stopWords('firefox-container-4', long, /** @type {any} */ (TOR), false).text, `With no exit, ${long} uses ${ordinary}. ${one}`)
  assert.match(stopWords('firefox-container-4', 'Eighteen chars lon', /** @type {any} */ (TOR), true).text, /^With no exit, Eighteen chars lon uses /)
  assert.match(stopWords('firefox-container-4', 'Nineteen chars long', /** @type {any} */ (TOR), true).text, /^With no exit, this container uses /)
  for (const [id, name] of [['firefox-container-3', 'Personal'], ['firefox-default', 'No container'], ['firefox-private', 'Private windows']]) {
    for (const short of [true, false]) {
      const w = stopWords(id, name, /** @type {any} */ (RELAY), short)
      assert.equal(w.go, REMOVE)
      assert.ok(w.name.startsWith(REMOVE))
    }
  }

  for (const short of [true, false]) {
    assert.deepEqual(stopWords('firefox-container-7', GONE.name, /** @type {any} */ (TOR), short, true), {
      group: 'Remove the deleted container\'s exit?',
      name: 'Remove exit for Deleted container',
      text: 'This container was deleted, but its exit is still set. If you remove it, tabs still open in the container will be blocked.',
      go: 'Remove exit',
      stay: 'Keep it'
    })
  }
  assert.equal(GONE.stopTip, 'Tabs still open in this container will be blocked.')
  assert.doesNotMatch(`${GONE.stopTip} ${stopWords('firefox-container-7', GONE.name, /** @type {any} */ (TOR), false, true).text}`, /ordinary connection/)
  assert.match(stopWords('firefox-container-7', GONE.name, /** @type {any} */ (TOR), false, false).text, /^With no exit, Deleted container uses /)
})

test('the block log has a label for every reason the gate gives', () => {
  assert.equal(reasonLabel('tor-down'), 'Tor is not running')
  assert.equal(reasonLabel('tor-checking'), 'Checking')
  assert.equal(reasonLabel('tor-not-exit'), 'Not a Tor exit')
  assert.equal(reasonLabel('tor-check-failed'), 'Check failed')
  assert.equal(reasonLabel('check-failed'), 'Check failed')
  assert.equal(reasonLabel('pages-failing'), 'Pages failing')
  for (const c of everyView()) {
    if (!c.gate.open) assert.notEqual(reasonLabel(c.gate.reason), c.gate.reason, c.gate.reason)
  }
})

test('explainDetail turns Gecko constants into something a person can act on', () => {
  assert.match(explainDetail('NS_ERROR_PROXY_CONNECTION_REFUSED'), /Mullvad app is not connected/)
  assert.match(explainDetail('NS_ERROR_NET_TIMEOUT'), /did not answer in time/)
  assert.match(explainDetail('expected se-got-wg-socks5-001, got de-fra-wg-socks5-002'), /different server/)
  assert.match(explainDetail('NS_ERROR_SOMETHING_NEW'), /connection to this exit failed/)
  assert.match(explainDetail('The operation timed out.'), /did not answer in time/)
  assert.equal(explainDetail(''), '')
  assert.equal(explainDetail(undefined), '')
  // already-plain text passes through untouched
  assert.equal(explainDetail('Traffic came out somewhere else.'), 'Traffic came out somewhere else.')
})

test('no Gecko constant reaches the user as itself', () => {
  // The passthrough at the end of explainDetail means anything unrecognised
  // is shown verbatim, and rawDetail then suppresses the code line as a
  // duplicate -- so a constant that slips the net is all the user gets.
  for (const code of [
    'NS_ERROR_PROXY_CONNECTION_REFUSED', 'NS_ERROR_NET_RESET',
    'NS_ERROR_CONNECTION_REFUSED', 'NS_ERROR_ABORT', 'NS_BINDING_ABORTED',
    'NS_ERROR_UNKNOWN_HOST', 'NS_SOMETHING_UNSEEN'
  ]) {
    for (const custom of [false, true]) {
      const out = explainDetail(code, custom)
      assert.notEqual(out, code, `${code} (custom=${custom}) reached the user raw`)
      assert.match(out, /^[A-Z]/, code)
    }
  }
})

test('a custom exit is never told to check the Mullvad app', () => {
  // every relay-table entry that names Mullvad needs a custom-table twin
  for (const code of [
    'NS_ERROR_PROXY_CONNECTION_REFUSED',
    'NS_ERROR_UNKNOWN_PROXY_HOST',
    'NS_ERROR_PROXY_AUTHENTICATION_FAILED'
  ]) {
    assert.doesNotMatch(explainDetail(code, true), /Mullvad/, code)
  }
  assert.match(explainDetail('NS_ERROR_PROXY_CONNECTION_REFUSED', true), /Check it is running/)
  assert.match(explainDetail('NS_ERROR_PROXY_AUTHENTICATION_FAILED', true), /username and password/)
  // the relay wording is untouched for relays
  assert.match(explainDetail('NS_ERROR_PROXY_CONNECTION_REFUSED', false), /Mullvad app is not connected/)
})

test('rawDetail keeps the code only when it was replaced', () => {
  assert.equal(rawDetail('NS_ERROR_PROXY_CONNECTION_REFUSED'), 'NS_ERROR_PROXY_CONNECTION_REFUSED')
  assert.equal(rawDetail('Traffic came out somewhere else.'), '')
  assert.equal(rawDetail(undefined), '')
})

test('flagSrc only builds paths for sane codes', () => {
  assert.equal(flagSrc('se'), '/flags/se.svg')
  assert.equal(flagSrc('SE'), '')
  assert.equal(flagSrc('../x'), '')
  assert.equal(flagSrc(''), '')
})

test('relayTags marks ownership and only out-of-the-ordinary speed', () => {
  // 10G is the fleet minimum, so it earns no tag
  const base = { owned: false, speed: 10 }
  assert.deepEqual(relayTags(base), [])
  assert.deepEqual(relayTags({ ...base, owned: true }), ['owned'])
  assert.deepEqual(relayTags({ ...base, speed: 40 }), [])
  assert.deepEqual(relayTags({ owned: true, speed: 100 }), ['owned', '100G'])
})

test('tunnelSuspect needs every Mullvad exit down, and a Mullvad exit to ask about', () => {
  const down = { provider: 'mullvad', health: 'down' }
  /** @param {string} health */
  const relay = health => ({ provider: 'mullvad', health })
  assert.equal(tunnelSuspect({ a: down }, 'a'), true)
  assert.equal(tunnelSuspect({ a: down, b: down }, 'a'), true)
  // one exit answering proves Firefox is inside the tunnel; unknown and
  // misrouted prove nothing either way
  assert.equal(tunnelSuspect({ a: down, b: relay('up') }, 'a'), false)
  assert.equal(tunnelSuspect({ a: down, b: relay('unknown') }, 'a'), false)
  assert.equal(tunnelSuspect({ a: down, b: relay('misrouted') }, 'a'), false)
  // a taken check is another extension, not the tunnel
  assert.equal(tunnelSuspect({ a: down, b: relay('taken') }, 'a'), false)
  assert.equal(tunnelSuspect({ a: relay('taken') }, 'a'), false)
  assert.equal(tunnelSuspect({ a: relay('unknown') }, 'a'), false)
  // custom exits are not in the tunnel and say nothing about it
  assert.equal(tunnelSuspect({ a: down, b: { provider: 'custom', health: 'up' } }, 'a'), true)
  assert.equal(tunnelSuspect({ a: { provider: 'custom', health: 'down' }, b: down }, 'a'), false)
  assert.equal(tunnelSuspect({ a: down }, 'gone'), false)
  assert.equal(tunnelSuspect({}, ''), false)
  // inherited keys are not assignments, and a null entry is not a config
  assert.equal(tunnelSuspect({}, '__proto__'), false)
  assert.equal(tunnelSuspect({}, 'constructor'), false)
  assert.equal(tunnelSuspect(/** @type {any} */ ({ a: down, b: null }), 'a'), true)
})

test('tunnelSuspect ignores Tor', () => {
  const down = { provider: 'mullvad', health: 'down' }
  for (const health of ['unchecked', 'up', 'reachable', 'down', 'unknown', 'checkfail']) {
    assert.equal(tunnelSuspect({ a: down, t: { provider: 'tor', health } }, 'a'), true, health)
    assert.equal(tunnelSuspect({ a: { provider: 'mullvad', health: 'up' }, t: { provider: 'tor', health } }, 't'), false, health)
  }
  assert.equal(tunnelSuspect({ t: { provider: 'tor', health: 'down' } }, 't'), false)
  assert.equal(tunnelSuspect({ t: { provider: 'tor', health: 'down' }, u: { provider: 'tor', health: 'down' } }, 't'), false)
  assert.equal(tunnelSuspect(/** @type {any} */ ({ a: { health: 'down' } }), 'a'), false)
  assert.equal(tunnelSuspect({ a: down, b: { provider: 'ivpn', health: 'up' } }, 'a'), true)
  const st = { containers: { t: { provider: 'tor', health: 'down', healthAt: 5 } }, relays: { offline: [] } }
  assert.equal(tunnelHint(st, 't', 5, true), false)
})

test('tunnelHint waits for the exit to fail again before blaming the tunnel', () => {
  const at = 1_000_000
  /** @param {number} healthAt @param {Record<string, object>} [others] @param {string[]} [offline] */
  const st = (healthAt, others = {}, offline = []) => ({
    containers: { a: { provider: 'mullvad', health: 'down', healthAt }, ...others },
    relays: { offline: offline.map(cookieStoreId => ({ cookieStoreId })) }
  })

  assert.equal(tunnelHint(st(at), 'a', at, false), false)
  // a verdict restamped seconds later by a request already in flight is the
  // same outage, not a second check; a Re-check by the page counts at once
  assert.equal(tunnelHint(st(at + 5_000), 'a', at, false), false)
  assert.equal(tunnelHint(st(at + 19_999), 'a', at, false), false)
  assert.equal(tunnelHint(st(at + 20_000), 'a', at, false), true)
  assert.equal(tunnelHint(st(at), 'a', at, true), true)
  // an older snapshot arriving late
  assert.equal(tunnelHint(st(at - 60_000), 'a', at, false), false)
  assert.equal(tunnelHint(st(at + 60_000), 'a', undefined, true), false)

  // anything that already explains the failure
  assert.equal(tunnelHint(st(at, { b: { provider: 'mullvad', health: 'up' } }), 'a', at, true), false)
  assert.equal(tunnelHint(st(at, {}, ['a']), 'a', at, true), false)
  assert.equal(tunnelHint(st(at, {}, ['b']), 'a', at, true), true)
  assert.equal(tunnelHint({ containers: { a: { provider: 'mullvad', health: 'misrouted', healthAt: at } }, relays: { offline: [] } }, 'a', at, true), false)
  assert.equal(tunnelHint({ containers: { a: { provider: 'custom', health: 'down', healthAt: at } }, relays: { offline: [] } }, 'a', at, true), false)
  assert.equal(tunnelHint(st(at), '__proto__', at, true), false)
})

test('tunnelHint takes the background\'s word on the other Mullvad exits where the page is sent only its own', () => {
  const at = 1_000_000
  /** @param {boolean | undefined} tunnelSuspect @param {string[]} [offline] */
  const st = (tunnelSuspect, offline = []) => ({
    containers: { a: { provider: 'mullvad', health: 'down', healthAt: at } },
    relays: { offline: offline.map(cookieStoreId => ({ cookieStoreId })) },
    tunnelSuspect
  })
  assert.equal(tunnelHint(st(undefined), 'a', at, true), true)
  assert.equal(tunnelHint(st(false), 'a', at, true), false)
  assert.equal(tunnelHint(st(true), 'a', at, true), true)
  assert.equal(tunnelHint(st(true), 'a', at, false), false)
  assert.equal(tunnelHint(st(true), 'a', undefined, true), false)
  assert.equal(tunnelHint(st(true, ['a']), 'a', at, true), false)
  assert.equal(tunnelHint(st(true), 'b', at, true), false)
  assert.equal(tunnelHint({ ...st(true), containers: { a: { provider: 'mullvad', health: 'up', healthAt: at } } }, 'a', at, true), false)
  for (const odd of [null, 0, 1, 'false', 'true', {}]) assert.equal(tunnelHint(st(/** @type {any} */ (odd)), 'a', at, true), true, String(odd))
})

const REASONS = ['not-ready', 'proxy-unverified', 'check-taken', 'tor-checking', 'proxy-down', 'misrouted', 'no-proxy', 'error', 'unattributed', 'speculative', 'tor-down', 'tor-not-exit', 'tor-check-failed', 'check-failed', 'pages-failing', 'unknown', '']
const WAITING = ['not-ready', 'assignments-damaged', 'proxy-unverified', 'check-taken', 'tor-checking', 'tor-webrtc', 'tor-prefetch']

test('blockedNext continues a page that was only waiting, and nothing else', () => {
  /** @param {string} [health] @param {boolean} [ready] */
  const st = (health, ready = true) => ({ ready, containers: health ? { a: seen(health) } : {} })
  /** @param {string} reason @param {ReturnType<typeof st>} s @param {boolean} [managed] */
  const next = (reason, s, managed = false) => blockedNext(reason, s, 'a', managed)

  // before the settings are read a list means nothing, whatever it holds
  for (const reason of REASONS) {
    for (const health of [undefined, 'up', 'down']) {
      assert.deepEqual(next(reason, st(health, false)), { next: 'wait', show: '' }, `${reason}/${health}`)
    }
  }

  // stopped at startup with no server set: nothing left to wait for
  assert.deepEqual(next('not-ready', st()), { next: 'go', show: '' })
  // unassigned while the page sat open is not the same thing, and the page
  // must not be put back to a promise to load
  assert.deepEqual(next('not-ready', st(), true), { next: 'stop', show: '' })
  for (const reason of REASONS.filter(r => r !== 'not-ready')) {
    for (const managed of [true, false]) {
      assert.deepEqual(next(reason, st(), managed), { next: 'stop', show: '' }, `${reason}/${managed}`)
    }
  }

  for (const waiting of WAITING) {
    assert.deepEqual(next(waiting, st('up')), { next: 'go', show: '' }, waiting)
    assert.deepEqual(next(waiting, st('unknown')), { next: 'wait', show: 'proxy-unverified' }, waiting)
    // a failed check is shown for what it is, and the page keeps waiting
    assert.deepEqual(next(waiting, st('down')), { next: 'wait', show: 'proxy-down' }, waiting)
    assert.deepEqual(next(waiting, st('misrouted')), { next: 'wait', show: 'misrouted' }, waiting)
    assert.deepEqual(next(waiting, st('taken')), { next: 'wait', show: 'check-taken' }, waiting)
  }

  // opened on a failure: report the recovery, leave the loading to a click
  for (const failed of REASONS.filter(r => !WAITING.includes(r))) {
    assert.deepEqual(next(failed, st('up')), { next: 'back', show: '' }, failed)
    for (const h of ['down', 'misrouted', 'unknown']) {
      assert.deepEqual(next(failed, st(h)), { next: 'wait', show: '' }, `${failed}/${h}`)
    }
    // its advice is about the server, and another proxy holding the checks
    // is not that
    assert.deepEqual(next(failed, st('taken')), { next: 'wait', show: 'check-taken' }, failed)
  }

  // inherited keys are not containers
  assert.equal(blockedNext('proxy-down', st('up'), '__proto__', false).next, 'stop')
  assert.equal(blockedNext('proxy-unverified', st('up'), 'constructor', false).next, 'stop')
})

test('blockedNext follows the gate\'s answer, not a health value', () => {
  const at = (/** @type {any} */ c) => ({ ready: true, containers: { a: c }, reroutedTabs: {} })
  const wrong = seen('up', { provider: 'tor', check: 'local', ip: '127.0.0.1', port: 9050 })
  assert.equal(wrong.gate.open, false)
  for (const c of [wrong, { health: 'up' }, { health: 'up', gate: undefined }, { health: 'up', gate: {} }, { health: 'up', gate: { open: 'yes' } }]) {
    for (const reason of [...REASONS, 'rerouted']) {
      for (const moved of [true, false]) {
        assert.equal(blockedNext(reason, at(c), 'a', true, 7, 'proxy-down', moved).next, 'wait', `${reason}/${JSON.stringify(c.gate)}`)
      }
    }
    assert.notEqual(blockedNext('proxy-down', { ...at(c), reroutedTabs: { 7: { id: 'a' } } }, 'a', true, 7).show, 'rerouted')
  }
  for (const [health, over] of [
    ['unchecked', { provider: 'tor', check: 'local', ip: '127.0.0.1', port: 9050 }],
    ['reachable', { provider: 'custom', check: 'reach' }]
  ]) {
    const open = seen(health, over)
    assert.equal(open.gate.open, true)
    assert.deepEqual(blockedNext('proxy-unverified', at(open), 'a', false), { next: 'go', show: '' }, health)
    assert.deepEqual(blockedNext('proxy-down', at(open), 'a', true), { next: 'back', show: '' }, health)
    assert.deepEqual(blockedNext('proxy-unverified', { ...at(open), reroutedTabs: { 7: { id: 'a' } } }, 'a', false, 7), { next: 'wait', show: 'rerouted' }, health)
  }
})

test('blockedNext never continues into a route another proxy holds', () => {
  // The exit checks out the whole time, so health alone would read as
  // recovered; the gate would block the page again on arrival.
  const held = { 7: { id: 'a', via: '127.0.0.1:9050', at: 1 } }
  for (const reason of [...REASONS, 'rerouted']) {
    for (const managed of [true, false]) {
      assert.deepEqual(blockedNext(reason, { ready: true, containers: { a: seen('up') }, reroutedTabs: held }, 'a', managed, 7),
        { next: 'wait', show: 'rerouted' }, `${reason}/${managed}`)
    }
  }
  // a takeover is per tab: another tab's, or another container's, is not this page's
  const up = { ready: true, containers: { a: seen('up') } }
  assert.equal(blockedNext('proxy-unverified', { ...up, reroutedTabs: held }, 'a', false, 8).next, 'go')
  assert.equal(blockedNext('proxy-unverified', { ...up, reroutedTabs: { 7: { id: 'b' } } }, 'a', false, 7).next, 'go')
  assert.equal(blockedNext('proxy-unverified', { ...up, reroutedTabs: held }, 'a', false).next, 'go')
})

test('blockedNext stops calling the server fine once it fails', () => {
  // a page opened on one failure that came to show a takeover follows the
  // exit from there
  const down = { ready: true, containers: { a: seen('down') }, reroutedTabs: {} }
  assert.deepEqual(blockedNext('proxy-down', down, 'a', true, 7, 'rerouted'), { next: 'wait', show: 'proxy-down' })
  assert.deepEqual(blockedNext('proxy-down', down, 'a', true, 7, 'proxy-down'), { next: 'wait', show: '' })
})

test('blockedNext lets a takeover page go once the takeover is over', () => {
  /** @param {string} health */
  const st = health => ({ ready: true, containers: { a: seen(health) }, reroutedTabs: {} })
  // the other proxy let go: offered, never automatic
  assert.deepEqual(blockedNext('rerouted', st('up'), 'a', true), { next: 'back', show: '' })
  // the exit has failed since: say so rather than keep calling it fine
  assert.deepEqual(blockedNext('rerouted', st('down'), 'a', true), { next: 'wait', show: 'proxy-down' })
  assert.deepEqual(blockedNext('rerouted', st('unknown'), 'a', true), { next: 'wait', show: 'proxy-unverified' })
  assert.deepEqual(blockedNext('rerouted', st('misrouted'), 'a', true), { next: 'wait', show: 'misrouted' })
  assert.deepEqual(blockedNext('rerouted', st('taken'), 'a', true), { next: 'wait', show: 'check-taken' })
  // still showing the takeover when the exit came back: still a click
  assert.deepEqual(blockedNext('rerouted', st('up'), 'a', true, 7, 'rerouted'), { next: 'back', show: '' })
  assert.equal(blockedNext('rerouted', { ready: true, containers: {} }, 'a', true).next, 'stop')
})

test('a takeover page that went on to show a failed check loads once one passes', () => {
  // its screen said so; the gate decides again on arrival either way
  const up = { ready: true, containers: { a: seen('up') }, reroutedTabs: {} }
  for (const shown of ['proxy-down', 'proxy-unverified', 'misrouted', 'check-taken']) {
    assert.deepEqual(blockedNext('rerouted', up, 'a', true, 7, shown, true), { next: 'go', show: '' }, shown)
    // not while this tab's route is still held
    const held = { ...up, reroutedTabs: { 7: { id: 'a' } } }
    assert.deepEqual(blockedNext('rerouted', held, 'a', true, 7, shown, true), { next: 'wait', show: 'rerouted' }, shown)
  }
  // a failure page that showed a takeover, then its own failure again: the
  // screen promised a load the whole way
  assert.deepEqual(blockedNext('proxy-down', up, 'a', true, 7, 'proxy-down', true), { next: 'go', show: '' })
  // one that never moved keeps reporting the recovery only
  assert.deepEqual(blockedNext('proxy-down', up, 'a', true, 7, 'proxy-down', false), { next: 'back', show: '' })
  assert.deepEqual(blockedNext('proxy-down', up, 'a', true, 7, 'rerouted', true), { next: 'back', show: '' })
  assert.equal(reasonLabel('check-taken'), 'Another proxy took the check')
})

test('rerouteText is past tense, and names the other route', () => {
  assert.match(rerouteText('127.0.0.1:9050'), /another proxy \(127\.0\.0\.1:9050\) tried to take this tab's traffic/)
  assert.match(rerouteText(''), /tried to send this tab's traffic direct/)
  assert.doesNotMatch(rerouteText('x:1') + rerouteText(''), /is sending/)
  assert.equal(reasonLabel('rerouted'), 'Another proxy took over')
})

test('blockedNext shows a waiting page the reason the gate would give', () => {
  let stopped = 0
  for (const c of everyView()) {
    if (c.gate.open) continue
    const containers = { a: c }
    const gate = decide(
      /** @type {any} */ ({ ready: true, strict: true, containers, locks: { webrtc: true, prefetch: true }, issued: new Map(), self: '' }),
      { url: 'https://example.com/', cookieStoreId: 'a', type: 'main_frame' }
    )
    const at = `${c.provider}/${c.check}/${c.health}`
    stopped++
    assert.deepEqual(gate, { verdict: 'block', reason: c.gate.reason }, at)
    for (const reason of [...REASONS, 'rerouted']) {
      for (const managed of [true, false]) {
        for (const moved of [true, false]) {
          const out = blockedNext(reason, { ready: true, containers }, 'a', managed, 7, reason, moved)
          assert.equal(out.next, 'wait', `${reason}/${at}`)
          if (out.show) assert.equal(out.show, gate.reason, `${reason}/${at}`)
        }
      }
    }
    for (const waiting of WAITING) {
      assert.equal(blockedNext(waiting, { ready: true, containers }, 'a', false).show, gate.reason, `${waiting}/${at}`)
    }
  }
  assert.ok(stopped > 500)
})

test('blockedNext keeps every tab that was stopped at start where it is after a reset', () => {
  const none = { ready: true, damaged: '', wasReset: true, containers: {}, reroutedTabs: {} }
  const stay = { next: 'wait', show: 'no-exit-since-reset' }
  const damaged = { ready: false, damaged: 'null', wasReset: false, containers: {} }
  for (const reason of ['not-ready', 'assignments-damaged']) {
    assert.deepEqual(blockedNext(reason, damaged, 'a', false), { next: 'wait', show: 'assignments-damaged' }, reason)
    assert.deepEqual(blockedNext(reason, { ...damaged, damaged: '' }, 'a', false), { next: 'wait', show: '' }, reason)
  }
  for (const reason of REASONS.filter(r => r !== 'not-ready')) assert.deepEqual(blockedNext(reason, damaged, 'a', false), { next: 'wait', show: '' }, reason)
  for (const id of ['a', 'firefox-default', '']) {
    for (const managed of [true, false]) {
      for (const moved of [true, false]) {
        assert.deepEqual(blockedNext('assignments-damaged', none, id, managed, 7, 'assignments-damaged', moved), stay, id)
        assert.deepEqual(blockedNext('not-ready', none, id, managed, 7, 'assignments-damaged', moved), stay, id)
        for (const wasReset of [false, undefined, 'true', 1]) {
          assert.deepEqual(blockedNext('assignments-damaged', { ...none, wasReset }, id, managed), { next: 'stop', show: 'unknown' }, `${id}/${wasReset}`)
          assert.deepEqual(blockedNext('assignments-damaged', { ...none, wasReset }, id, managed, 7, 'unknown', moved), { next: 'stop', show: 'unknown' }, `${id}/${wasReset}`)
        }
      }
    }
  }
  for (const wasReset of [undefined, false, 'true', 1]) {
    assert.deepEqual(blockedNext('not-ready', { ...none, wasReset }, 'a', false), { next: 'go', show: '' }, String(wasReset))
  }
  for (const reason of REASONS.filter(r => r !== 'not-ready')) assert.deepEqual(blockedNext(reason, none, 'a', true), { next: 'stop', show: '' }, reason)
  const mullvad = { provider: 'mullvad', check: 'mullvad', ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001' }
  /** @param {string} health */
  const given = health => ({ ...none, containers: { a: seen(health, mullvad) } })
  for (const reason of ['assignments-damaged', 'not-ready']) {
    assert.deepEqual(blockedNext(reason, given('unknown'), 'a', false, 7, 'no-exit-since-reset', true), { next: 'wait', show: 'proxy-unverified' }, reason)
    assert.deepEqual(blockedNext(reason, given('down'), 'a', true, 7, 'proxy-unverified', true), { next: 'wait', show: 'proxy-down' }, reason)
    assert.deepEqual(blockedNext(reason, given('up'), 'a', true, 7, 'proxy-unverified', true), { next: 'go', show: '' }, reason)
  }
})

test('what is said about damaged assignments names the kind of value and never the value', () => {
  assert.equal(damageKind(null), 'null')
  assert.equal(damageKind('hunter2-is-my-login'), 'text, 19 characters')
  assert.equal(damageKind('x'), 'text, 1 character')
  assert.equal(damageKind(''), 'text, 0 characters')
  assert.equal(damageKind(7), 'a number')
  assert.equal(damageKind(NaN), 'a number')
  assert.equal(damageKind(false), 'true or false')
  assert.equal(damageKind([{ password: 'hunter2' }, 1, 2]), 'a list of 3 entries')
  assert.equal(damageKind(['x']), 'a list of 1 entry')
  for (const other of [undefined, {}, () => 1, Symbol('x')]) assert.equal(damageKind(other), 'something else')
  for (const key of ['refusal', 'badge', 'read', 'notHeld']) assert.ok(typeof DAMAGE[key] === 'string' && DAMAGE[key].length > 10 && !/[—–]/.test(DAMAGE[key]))
  assert.equal(reasonLabel('assignments-damaged'), 'Saved settings damaged')
  assert.equal(reasonLabel('no-exit-since-reset'), 'No exit since the reset')
})

test('a Tor container shut for one of its settings says which, and that the port is not at fault', () => {
  const tor = { provider: 'tor', check: 'local', ip: '127.0.0.1', port: 9050, host: 'tor:tor', health: 'unchecked' }
  for (const [reason, pill, word] of [['tor-webrtc', 'Blocked: WebRTC could leak', 'WebRTC'], ['tor-prefetch', 'Blocked: prefetching is on', 'prefetching']]) {
    const st = status({ ...tor, gate: { open: false, reason } }, { now: 0 })
    assert.deepEqual([st.look, st.pill, st.reason, st.badge.text, st.warn], ['down', pill, reason, '!', false])
    assert.ok(st.short.includes(word) && st.note.endsWith('this opens by itself.') && st.badge.title.startsWith(`${pill}. `))
    assert.ok(!/not answering|not running|Nothing is listening/.test(`${st.short} ${st.note}`))
    assert.notEqual(reasonLabel(reason), reason)
  }
})

test('blockedNext loads a page that waited for a Tor check once it has answered', () => {
  const tor = { provider: 'tor', check: 'torproject', ip: '127.0.0.1', port: 9050, host: 'tor:tor' }
  /** @param {string} health */
  const st = health => ({ ready: true, containers: { a: seen(health, tor) }, reroutedTabs: {} })
  assert.deepEqual(blockedNext('tor-checking', st('up'), 'a', false), { next: 'go', show: '' })
  assert.deepEqual(blockedNext('tor-checking', st('unknown'), 'a', false), { next: 'wait', show: 'tor-checking' })
  assert.deepEqual(blockedNext('tor-checking', st('checkfail'), 'a', false), { next: 'wait', show: 'tor-check-failed' })
  assert.deepEqual(blockedNext('tor-checking', st('nottor'), 'a', false), { next: 'wait', show: 'tor-not-exit' })
  assert.deepEqual(blockedNext('tor-checking', st('down'), 'a', false), { next: 'wait', show: 'tor-down' })
  for (const failed of ['tor-down', 'tor-not-exit', 'tor-check-failed', 'check-failed', 'pages-failing']) {
    assert.deepEqual(blockedNext(failed, st('up'), 'a', true), { next: 'back', show: '' }, failed)
    assert.deepEqual(blockedNext(failed, st('down'), 'a', true), { next: 'wait', show: '' }, failed)
  }
})

test('nameList reads as English for one, two and more names', () => {
  assert.equal(nameList([]), '')
  assert.equal(nameList(['Work']), 'Work')
  assert.equal(nameList(['Work', 'Banking']), 'Work and Banking')
  assert.equal(nameList(['Work', 'Banking', 'Shopping']), 'Work, Banking and Shopping')
  // they share one name, so they are counted
  assert.equal(nameList([], 1), 'a deleted container')
  assert.equal(nameList([], 2), '2 deleted containers')
  assert.equal(nameList(['Work'], 1), 'Work and a deleted container')
  assert.equal(nameList(['Work', 'Banking'], 2), 'Work, Banking and 2 deleted containers')
})

test('usedBy names the contexts on each host and never shows a raw id', () => {
  const assigned = new Map([['se-got-wg-001', ['firefox-container-1', 'firefox-container-9']], ['custom:abc', ['firefox-default']]])
  const names = { 'firefox-container-1': 'Work', 'firefox-default': 'No container' }
  assert.deepEqual(usedBy(assigned, names), {
    'se-got-wg-001': ['Work', 'another container'],
    'custom:abc': ['No container']
  })
  assert.deepEqual(usedBy(new Map(), names), {})
})

test('webrtcState is null unless something is off', () => {
  const OURS = 'controlled_by_this_extension'
  const FREE = 'controllable_by_this_extension'
  const OTHER = 'controlled_by_other_extensions'
  const POLICY = 'not_controllable'
  const w = (value, levelOfControl, on, assigned = true) => webrtcState({ value, levelOfControl, on, assigned })

  // on and working, whoever holds it
  for (const level of [OURS, FREE, OTHER, POLICY]) assert.equal(w('proxy_only', level, true), null)
  // on and not working
  assert.deepEqual(w('default_public_interface_only', OTHER, true), { kind: 'bad', text: 'Not working. Another extension controls this setting.' })
  assert.deepEqual(w('default', POLICY, true), { kind: 'bad', text: 'Not working. A policy controls this setting.' })
  assert.deepEqual(w('default', FREE, true), { kind: 'bad', text: 'Not working.' })
  // off
  assert.deepEqual(w('default', FREE, false), { kind: 'warn', text: 'Sites can link your containers.' })
  assert.deepEqual(w('disable_non_proxied_udp', OTHER, false), { kind: 'warn', text: 'Sites can link your containers.' })
  // off, and limited all the same
  assert.deepEqual(w('proxy_only', OTHER, false), { kind: 'off', text: 'Calls stay blocked. Another extension controls this setting.' })
  assert.deepEqual(w('proxy_only', POLICY, false), { kind: 'off', text: 'Calls stay blocked. A policy controls this setting.' })
  assert.deepEqual(w('proxy_only', FREE, false), { kind: 'off', text: 'Calls stay blocked.' })
  // also if Bulkhead could not give the setting back
  assert.deepEqual(w('proxy_only', OURS, false), { kind: 'off', text: 'Calls stay blocked.' })

  for (const value of ['default', 'default_public_and_private_interfaces', 'default_public_interface_only', 'disable_non_proxied_udp', 'proxy_only']) {
    for (const level of [OURS, FREE, OTHER, POLICY]) {
      for (const on of [true, false]) {
        // nothing assigned, no line
        assert.equal(w(value, level, on, false), null, `${value} ${level}`)
        const s = w(value, level, on)
        // on and assigned but not limited always gets a line
        if (on && value !== 'proxy_only') assert.equal(s && s.kind, 'bad', `${value} ${level}`)
        if (!s) continue
        // no raw setting values, and no holder unless Firefox names one
        assert.ok(!s.text.includes(value) && !s.text.includes(level), s.text)
        if (s.text.includes('Another extension')) assert.equal(level, OTHER, value)
        if (s.text.includes('A policy')) assert.equal(level, POLICY, value)
      }
    }
  }
})

test('prefetchState flags a switch that is on while prefetching is still on', () => {
  const p = (value, levelOfControl, on) => prefetchState({ value, levelOfControl, on })
  assert.equal(p(false, 'controlled_by_this_extension', true), null)
  assert.equal(p(true, 'controllable_by_this_extension', false), null)
  assert.equal(p(false, 'controlled_by_other_extensions', false), null)
  assert.deepEqual(p(true, 'controlled_by_other_extensions', true), { kind: 'bad', text: 'Not working. Another extension controls this setting.' })
  assert.deepEqual(p(true, 'not_controllable', true), { kind: 'bad', text: 'Not working. A policy controls this setting.' })
  assert.deepEqual(p(true, 'controllable_by_this_extension', true), { kind: 'bad', text: 'Not working.' })
})

test('a check with an address of the user\'s own reads the same on a Tor port as elsewhere, and http never reads as an address', () => {
  const own = (/** @type {string} */ url, rule = '2xx') => ({ url, rule, field: '' })
  const onion = own(`http://${'a2b3c4d5'.repeat(7)}.onion/`)
  const passed = read(TOR, { check: 'own', own: onion, health: 'reachable' })
  assert.deepEqual([passed.pill, passed.line, passed.ip], ['On Tor', 'traffic passes · checked 11s ago', ''])
  assert.equal(read(TOR, { check: 'own', own: own('https://check.example/', 'ip'), health: 'up', exitIp: '203.0.113.9' }).line, 'address last seen 203.0.113.9 · 11s ago')
  assert.equal(read(TOR, { check: 'own', own: onion, health: 'unknown' }).line, '')
  assert.equal(read(TOR, { check: 'own', own: onion, health: 'unknown' }).short, 'waiting for your URL to answer through port 9050')
  assert.equal(read(TOR, { check: 'own', own: onion, health: 'checkfail' }).short, 'Your URL did not answer through port 9050. Either Tor has not connected or that service is down.')
  assert.equal(read(OWN, { check: 'own', own: own('http://example.i2p/'), health: 'reachable' }).pill, 'Routed: reachable')
  assert.notEqual(read(OWN, { check: 'own', own: own('http://example.i2p/'), health: 'up', exitIp: '203.0.113.9' }).pill, 'Protected')
})

test('a check Firefox changed to https names HTTPS-Only Mode only where that mode is on', () => {
  const own = { url: 'http://example.i2p/', rule: '2xx', field: '' }
  /** @type {[string, string, string, string][]} */
  const cases = [
    [HTTPS_ONLY, 'Firefox\'s HTTPS-Only Mode changed the check address to https, so the check was not sent.',
      'In Firefox\'s settings, add an exception for that address or turn the mode off.',
      'In Firefox\'s settings, add an exception for the check address or turn off HTTPS-Only Mode. Then press Re-check and retry. The mode changed the address to https, so the check was not sent.'],
    [MOVED, 'Firefox changed the check address to https, so the check was not sent.',
      'Use the https:// address for this check, or choose another check.',
      'In Settings, use the https:// address for this check, or choose another check. Firefox changed the address to https, so the check was not sent.']
  ]
  for (const [base, reason] of /** @type {[object, string][]} */ ([[OWN, 'check-failed'], [TOR, 'tor-check-failed']])) {
    for (const [healthDetail, short, fix, advice] of cases) {
      const over = { check: 'own', own, health: 'checkfail', healthDetail }
      const st = read(base, over)
      assert.deepEqual([st.pill, st.short, st.note], ['Blocked: check failed', short, `${short} ${fix}`])
      assert.equal(blockedWords(reason, view(base, over), { container: true }).advice, advice)
    }
    for (const healthDetail of ['NetworkError when attempting to fetch resource.', 'HTTP 503', 'constructor', undefined]) {
      const over = { check: 'own', own, health: 'checkfail', healthDetail }
      assert.match(read(base, over).short, /^Your URL did not answer through /)
      assert.match(blockedWords(reason, view(base, over), { container: true }).advice, /^Press Re-check and retry\. Your URL did not answer/)
    }
  }
})

test('the blocked page promises seconds only where the check takes seconds', () => {
  const at = (/** @type {object} */ over) => blockedWords('proxy-unverified', view(OWN, { check: 'own', own: { url: 'http://example.i2p/', rule: '2xx', field: '' }, health: 'unknown', ...over }), { container: true }).advice
  assert.equal(at({ slow: true }), 'Nothing to do. The page loads by itself once your URL has answered through this exit. Over I2P or Tor that can take a minute.')
  for (const slow of [false, undefined]) assert.match(at({ slow }), /within a second or two/)
})

test('a check by the user\'s own URL with no URL kept reads as none', () => {
  for (const [base, kind, none] of /** @type {[any, string, string][]} */ ([[TOR, 'tor', 'No check is set for this Tor'], [OWN, 'custom', 'No check is set for this exit']])) {
    for (const own of [undefined, null]) {
      assert.equal(checksCell({ ...base, check: 'own', own }).who, 'Not set')
      assert.deepEqual(checkWords(kind, { check: 'own', own }), { text: none, warn: true })
    }
    assert.equal(read(base, { check: 'own', health: 'unknown' }).short, 'No check is set for this exit. Choose one in Settings.')
  }
})

test('the Checks column names who answers for an exit, and never makes up a check', () => {
  const fixed = { who: 'Mullvad', when: '', warn: false, fixed: true }
  assert.deepEqual(checksCell(RELAY), fixed)
  assert.deepEqual(checksCell(TUNNEL), fixed)
  assert.deepEqual(checksCell(TOR, { found: true }), { who: 'This computer only', when: 'nothing leaves it', warn: false, fixed: false })
  assert.deepEqual(checksCell(TOR, { found: false }), { who: 'This computer only', when: 'nothing leaves it', warn: false, fixed: false })
  assert.deepEqual(checksCell(TOR, {}), { who: 'This computer only', when: 'nothing leaves it', warn: false, fixed: false })
  assert.deepEqual(checksCell(TOR), { who: 'This computer only', when: 'nothing leaves it', warn: false, fixed: false })
  assert.deepEqual(checksCell(TOR, { found: null }), { who: 'Nothing', when: 'port cannot be asked', warn: true, fixed: false })
  const who = (/** @type {object} */ c, /** @type {string} */ check) => checksCell({ ...c, check, own: { url: 'https://check.example/', rule: '2xx', field: '' } })
  for (const [check, name] of [['torproject', 'Tor Project'], ['onion', 'Onion address'], ['mullvad', 'Mullvad'], ['wtfismyip', 'wtfismyip'], ['identme', 'ident.me'], ['ipify', 'ipify']]) {
    assert.deepEqual(who(TOR, check), { who: name, when: '', warn: false, fixed: false })
  }
  assert.deepEqual(who(TOR, 'reach'), { who: 'Mozilla', when: 'reachability only', warn: false, fixed: false })
  for (const [check, name] of [['torproject', 'Tor Project'], ['mullvad', 'Mullvad'], ['wtfismyip', 'wtfismyip'], ['identme', 'ident.me'], ['ipify', 'ipify'], ['own', 'Your own URL']]) {
    assert.deepEqual(who(OWN, check), { who: name, when: '', warn: false, fixed: false })
  }
  assert.deepEqual(who(OWN, 'reach'), { who: 'Mozilla', when: 'reachability only', warn: false, fixed: false })
  assert.deepEqual(who(OWN, 'off'), { who: 'No checks', when: '', warn: true, fixed: false })
  const unset = { who: 'Not set', when: '', warn: true, fixed: false }
  assert.deepEqual(who(TOR, 'own'), { who: 'Your own URL', when: '', warn: false, fixed: false })
  for (const check of ['off', '', 'weird', '__proto__', 'constructor', undefined, null, 7]) assert.deepEqual(who(TOR, check), unset, `tor ${String(check)}`)
  for (const check of ['local', 'onion', '', 'weird', '__proto__', 'toString', undefined, null, {}]) assert.deepEqual(who(OWN, check), unset, `custom ${String(check)}`)
  assert.deepEqual(checksCell({ provider: 'weird', check: 'mullvad' }), unset)
  assert.deepEqual(checksCell({ check: 'mullvad' }), unset)
})

test('a picker row says who checks an exit in the tile\'s words, without their full stop', () => {
  const line = (/** @type {string} */ kind, /** @type {unknown} */ check, /** @type {object} */ more = {}) => checkWords(kind, { check, own: { url: 'https://check.example/', rule: '2xx', field: '' }, ...more })
  assert.deepEqual(line('custom', 'off'), { text: 'Checks are off', warn: true })
  assert.deepEqual(line('custom', 'wtfismyip'), { text: 'Checked with wtfismyip', warn: false })
  assert.deepEqual(line('custom', 'torproject'), { text: 'Checked with the Tor Project', warn: false })
  assert.deepEqual(line('custom', 'reach'), { text: 'Checked for reachability only, with Mozilla', warn: false })
  assert.deepEqual(line('custom', 'own'), { text: 'Checked with your own URL', warn: false })
  assert.deepEqual(line('tor', 'local'), { text: 'Checked on this computer only', warn: false })
  assert.deepEqual(line('tor', 'local', { found: null }), { text: 'Nothing is checked: the port cannot be asked', warn: false })
  assert.deepEqual(line('tor', 'onion'), { text: 'Checked with an onion address', warn: false })
  assert.deepEqual(line('tor', 'mullvad'), { text: 'Checked with Mullvad', warn: false })
  for (const check of ['local', 'onion', '', undefined, 'weird']) assert.deepEqual(line('custom', check), { text: 'No check is set for this exit', warn: true })
  assert.deepEqual(line('tor', 'own'), { text: 'Checked with your own URL', warn: false })
  for (const check of ['off', '', undefined, 'weird']) assert.deepEqual(line('tor', check), { text: 'No check is set for this Tor', warn: true })
  assert.deepEqual(line('mullvad', 'mullvad'), { text: 'No check is set for this exit', warn: true })
})

test('the cookie note names where the container is and where it would go', () => {
  const tor = cookieWords('Research', TOR, 'VPS Helsinki')
  assert.equal(tor.group, 'Move Research off Tor?')
  assert.equal(tor.lead, 'Research is on Tor now.')
  assert.equal(tor.text, ' It keeps its cookies when it moves, unless your browser clears them. A site you opened there may then recognise the same session from the new address.')
  assert.equal(tor.go, 'Move Research to VPS Helsinki')
  assert.equal(tor.stay, 'Stay on Tor')
  for (const c of [RELAY, TUNNEL]) {
    const w = cookieWords('Personal', c, 'Tor on port 9050')
    assert.deepEqual([w.group, w.lead, w.go, w.stay], ['Move Personal off Mullvad?', 'Personal is on Mullvad now.', 'Move Personal to Tor on port 9050', 'Stay on Mullvad'])
  }
  const own = cookieWords('Work', OWN, 'the Mullvad tunnel exit')
  assert.deepEqual([own.group, own.lead, own.go, own.stay], ['Move Work off ssh box?', 'Work is on ssh box now.', 'Move Work to the Mullvad tunnel exit', 'Stay on ssh box'])
})

test('a picker says beside its title what the container is on now', () => {
  assert.equal(nowWords(undefined), 'now: not set')
  assert.equal(nowWords(RELAY), 'now: gb-lon-wg-002')
  assert.equal(nowWords(TUNNEL), 'now: Mullvad tunnel exit')
  assert.equal(nowWords(TOR), 'now: Tor, port 9050')
  assert.equal(nowWords(TBB), 'now: Tor, port 9150')
  assert.equal(nowWords(OWN), 'now: ssh box')
  assert.equal(nowWords({ ...OWN, label: '' }), 'now: custom exit')
  assert.equal(nowWords({ ...RELAY, provider: 'weird' }), 'now: unknown')
})

test('the circuit line and its button speak for the site in the popup and for the container in Settings', () => {
  const at = { name: 'Research', since: NOW - 120_000, now: NOW }
  assert.deepEqual(circuitWords({ ...at, perSite: true, scope: 'all' }), {
    text: 'A circuit for each site',
    button: 'New circuits',
    name: 'New circuits for every site in Research',
    tip: 'For every site in this container. Open pages keep the old circuits until you reload them.'
  })
  assert.deepEqual(circuitWords({ ...at, perSite: true, scope: 'site' }), {
    text: 'This site\'s circuit, started 2m ago',
    button: 'New circuit',
    name: 'New circuit for this site',
    tip: 'For the site in this tab. The page keeps the old circuit until you reload it.'
  })
  for (const scope of /** @type {const} */ (['site', 'all'])) {
    assert.deepEqual(circuitWords({ ...at, perSite: false, scope }), {
      text: 'Own circuit, started 2m ago',
      button: 'New circuit',
      name: 'New circuit for Research',
      tip: 'Open pages keep the old circuit until you reload them.'
    })
    assert.equal(circuitWords({ ...at, perSite: false, scope, asked: 'all' }).text, 'Reload open pages to use a new circuit')
  }
  assert.equal(circuitWords({ name: 'Research', now: NOW, perSite: false, scope: 'all' }).text, 'Own circuit')
  assert.equal(circuitWords({ name: 'Research', now: NOW, perSite: true, scope: 'site' }).text, 'This site\'s circuit')
  assert.equal(circuitWords({ ...at, perSite: true, scope: 'site', asked: 'site' }).text, 'Reload the page to use a new circuit for this site')
  assert.equal(circuitWords({ ...at, perSite: true, scope: 'site', asked: 'all' }).text, 'Reload open pages to use new circuits')
  assert.equal(circuitWords({ ...at, perSite: true, scope: 'all', asked: 'all' }).text, 'Reload open pages to use new circuits')
  assert.equal(circuitsAsked('Research', true), 'Research: reload open pages to use new circuits.')
  assert.equal(circuitsAsked('Research', false), 'Research: reload open pages to use a new circuit.')
})

test('the banner for every Mullvad server down counts Mullvad exits only, and needs one', () => {
  const down = { provider: 'mullvad', health: 'down' }
  assert.equal(mullvadAllDown({}), false)
  assert.equal(mullvadAllDown({ a: down }), true)
  assert.equal(mullvadAllDown({ a: down, b: down }), true)
  assert.equal(mullvadAllDown({ a: down, b: { provider: 'mullvad', health: 'up' } }), false)
  assert.equal(mullvadAllDown({ a: down, b: { provider: 'mullvad', health: 'unknown' } }), false)
  assert.equal(mullvadAllDown({ a: { provider: 'tor', health: 'down' }, b: { provider: 'custom', health: 'down' } }), false)
  assert.equal(mullvadAllDown({ a: down, b: { provider: 'tor', health: 'up' }, c: { provider: 'custom', health: 'unchecked' } }), true)
  assert.equal(mullvadAllDown({ a: down, b: undefined }), true)
})

test('a switch that containers on Tor hold on says who holds it and why', () => {
  const calls = ' Tor cannot carry calls, so a call would show your real or VPN address.'
  const links = ' With prefetching on, Firefox can look up the name of a link outside Tor.'
  assert.deepEqual(lockWords('webrtc', { names: ['Research'] }), ['Locked on while Research is on Tor.', calls])
  assert.deepEqual(lockWords('webrtc', { names: ['Research', 'Throwaway'] }), ['Locked on while Research and Throwaway are on Tor.', calls])
  assert.deepEqual(lockWords('prefetch', { names: ['Research'] }), ['Locked on while Research is on Tor.', links])
  assert.deepEqual(lockWords('prefetch', { names: ['A', 'B', 'C'] }), ['Locked on while A, B and C are on Tor.', links])
  const record = 'Locked on until Firefox or Bulkhead restarts, because a deleted container was on Tor.'
  assert.deepEqual(lockWords('webrtc', { names: [], stored: false, gone: true }), [record, calls])
  assert.deepEqual(lockWords('prefetch', { names: [], stored: false, gone: true }), [record, links])
  const stored = 'Locked on while a deleted container is still set to use Tor.'
  assert.deepEqual(lockWords('webrtc', { names: [], stored: true, gone: false }), [stored, ` Remove its exit in the table above, and the lock ends when Firefox or Bulkhead next restarts.${calls}`])
  assert.deepEqual(lockWords('prefetch', { names: [], stored: true, gone: true }), [stored, ` Remove its exit in the table above, and the lock ends when Firefox or Bulkhead next restarts.${links}`])
  for (const by of [{ names: ['Research'], stored: true, gone: true }, { names: ['Research'], stored: false, gone: true }, { names: ['Research'], stored: true, gone: false }]) {
    assert.deepEqual(lockWords('webrtc', by), ['Locked on while Research is on Tor.', calls])
  }
  for (const by of [{ names: [], stored: true, gone: true }, { names: [], gone: true }, { names: ['A'], stored: true, gone: true }]) {
    assert.doesNotMatch(lockWords('webrtc', by).join(''), /Deleted container|Tor, port| is on Tor is /)
  }
})

test('the WebRTC line says the block is not working while containers on Tor are not the ones holding it', () => {
  const held = { value: 'proxy_only', levelOfControl: 'controlled_by_other_extensions', on: true, assigned: true }
  assert.equal(webrtcState(held), null)
  assert.deepEqual(webrtcState({ ...held, lockedBy: ['Research'], locked: false }), { kind: 'bad', text: 'Not working. Another extension controls this setting.' })
  assert.deepEqual(webrtcState({ ...held, levelOfControl: 'not_controllable', lockedBy: ['Research'], locked: false }), { kind: 'bad', text: 'Not working. A policy controls this setting.' })
  assert.equal(webrtcState({ ...held, levelOfControl: 'controlled_by_this_extension', lockedBy: ['Research'], locked: true }), null)
  assert.equal(webrtcState({ ...held, lockedBy: [], locked: false }), null)
  assert.equal(webrtcState({ ...held, assigned: false, lockedBy: ['Research'], locked: false }), null)
})

test('the status legend leads each entry with a pill the status function can give, and names no port', () => {
  assert.deepEqual(LEGEND.map(e => e.pill), ['Protected', 'Routed', 'Sent to Tor', 'On Tor', 'Blocked', 'Blocked: switching', 'Blocked: switching failed', 'Not protected', 'Not protected: direct'])
  assert.deepEqual(LEGEND.filter(e => e.tor).map(e => e.pill), ['Sent to Tor', 'On Tor'])
  const looks = new Map(LEGEND.map(e => [e.pill, e.look]))
  assert.equal(looks.get('Protected'), status(seen('up', { exitIp: '185.213.154.68', healthAt: AT }), { now: NOW }).look)
  assert.equal(looks.get('Not protected'), status(undefined, { now: NOW }).look)
  assert.equal(looks.get('Blocked'), status(seen('down'), { now: NOW }).look)
  assert.equal(looks.get('Routed'), status(seen('unchecked', { ...OWN, check: 'off' }), { now: NOW }).look)
  assert.equal(looks.get('Sent to Tor'), status(seen('unchecked', TOR), { now: NOW, port: { port: 9050, found: true } }).look)
  assert.equal(looks.get('On Tor'), status(seen('up', { ...TOR, check: 'torproject', exitIp: '192.42.116.64' }), { now: NOW }).look)
  for (const e of LEGEND) assert.doesNotMatch(e.text, /\d{4}/, e.pill)
  assert.ok(LEGEND[7].text.includes(ORDINARY))
})

test('the reset card says only what is known, in two sets of words, and its report never holds the value', () => {
  assert.match(DAMAGE.start.what[1], /^\*\*Everything is blocked until you reset the assignments\*\*/)
  assert.match(DAMAGE.running.what[1], /^\*\*Your containers keep their exits for now\.\*\*/)
  assert.equal(DAMAGE.start.keep, 'Keep everything blocked')
  assert.equal(DAMAGE.running.keep, 'Keep the exits')
  assert.deepEqual(DAMAGE.start.rows.map(r => r[0]), ['Clears', 'After that', 'Keeps', 'Blocked pages'])
  assert.deepEqual(DAMAGE.running.rows.map(r => r[0]), [DAMAGE.save, DAMAGE.reset])
  assert.ok(DAMAGE.start.rows[1][1].includes(ORDINARY))
  assert.ok(DAMAGE.askText.includes(ORDINARY) && DAMAGE.askText.endsWith('This cannot be undone.'))
  assert.equal(DAMAGE.refusal, 'Nothing was changed. Bulkhead\'s saved settings are damaged. Deal with that first, at the top of Settings.')
  assert.equal(damageFailed('QuotaExceededError'), 'Nothing was changed, because Firefox could not save: QuotaExceededError')
  assert.equal(damageDetails('1.1.0', '160.0', damageKind('secret')), 'Bulkhead 1.1.0, Firefox 160.0, stored assignments: text, 6 characters')
  assert.equal(damageDetails('1.1.0', '', damageKind(null)), 'Bulkhead 1.1.0, Firefox version unknown, stored assignments: null')
  const said = JSON.stringify(DAMAGE)
  assert.doesNotMatch(said, /[\u2013\u2014]/)
})

test('an exit that is down or not checked yet has its label and its advice', () => {
  assert.equal(reasonLabel('proxy-unverified'), 'Checking')
  assert.equal(reasonLabel('proxy-down'), 'Exit not answering')
  const down = blockedWords('proxy-down', view(RELAY, { health: 'down' }), { container: true })
  assert.match(down.advice, /^Check that this container's exit is running, then press Re-check and retry\. For a Mullvad server, check the Mullvad app is connected\./)
  assert.match(blockedWords('proxy-unverified', view(RELAY, { health: 'unknown' }), { container: true }).advice, /^Nothing to do\. The page loads by itself once the check on this container's exit passes/)
})

test('a tab with no exit is told what that means, in its own number', () => {
  assert.equal(noExitWords('firefox-container-3'), `This container has no exit. It uses ${ORDINARY}. Once it has an exit, Bulkhead blocks it if that exit fails.`)
  assert.equal(noExitWords('firefox-private'), `Private windows have no exit. They use ${ORDINARY}. Once they have an exit, Bulkhead blocks them if that exit fails.`)
  assert.equal(noExitWords('firefox-default'), `Tabs outside any container have no exit. They use ${ORDINARY}. Once they have an exit, Bulkhead blocks them if that exit fails.`)
  assert.equal(noExitWords('firefox-container-3', true), 'This container no longer exists, so it cannot be given an exit. Close this tab.')
})

test('the provider rows of a tab with no exit speak up only when something is wrong', () => {
  const rows = providerRows({ torEnabled: true, mullvadDown: false, listFailed: false, torMissing: false })
  assert.deepEqual(rows.map(r => [r.id, r.name, r.state, r.level]), [['mullvad', 'Mullvad', '', ''], ['tor', 'Tor', '', ''], ['custom', 'Custom', '', '']])
  assert.deepEqual(rows.map(r => r.what), ['A Mullvad server you choose. Needs the Mullvad app connected.', 'A Tor that is already running on this computer.', 'Your own SOCKS5 server, such as an SSH tunnel or a VPS.'])
  assert.deepEqual(providerRows({ torEnabled: false, mullvadDown: false, listFailed: false, torMissing: true }).map(r => r.id), ['mullvad', 'custom'])
  assert.deepEqual(providerRows({ torEnabled: undefined, mullvadDown: false, listFailed: false, torMissing: false }).map(r => r.id), ['mullvad', 'custom'])
  const wrong = providerRows({ torEnabled: true, mullvadDown: true, listFailed: true, torMissing: true })
  assert.deepEqual(wrong.map(r => [r.state, r.level]), [['Not answering. Check the Mullvad app is connected.', 'bad'], ['Not found on this computer right now.', 'warn'], ['', '']])
  assert.deepEqual(providerRows({ torEnabled: true, mullvadDown: false, listFailed: true, torMissing: false }).map(r => [r.state, r.level])[0], ['The server list did not load.', 'warn'])
})

test('the popup\'s spoken line follows the pill, and says blocked for everything stopped', () => {
  const say = (/** @type {any} */ base, /** @type {object} */ over, x = {}) => {
    const c = view(base, over)
    return liveLine('Personal', c, status(c, { now: NOW, ...x }), '')
  }
  assert.equal(liveLine('Personal', undefined, status(undefined, { now: NOW }), ''), 'Personal: not protected. No exit is set.')
  assert.equal(say(RELAY, { health: 'up', exitIp: '185.213.154.68' }), 'Personal: protected, gb-lon-wg-002.')
  assert.equal(say(TUNNEL, { health: 'up' }), 'Personal: protected, Mullvad tunnel exit.')
  assert.equal(say(OWN, { health: 'up', exitIp: '203.0.113.9' }), 'Personal: protected, ssh box.')
  assert.equal(say(OWN, { check: 'off', health: 'unchecked' }), 'Personal: routed, not checked, ssh box.')
  assert.equal(say(OWN, { check: 'reach', health: 'reachable' }), 'Personal: routed, reachable, ssh box.')
  assert.equal(say(TOR, { check: 'torproject', health: 'up', exitIp: '192.42.116.64' }), 'Personal: on Tor, port 9050.')
  assert.equal(say(TOR, { health: 'unchecked' }, { port: port(true) }), 'Personal: sent to Tor, port 9050.')
  assert.equal(say(TOR, { health: 'unchecked' }, { port: port(null) }), 'Personal: sent to port 9050.')
  assert.equal(say(RELAY, { health: 'down' }), 'Personal. Blocked: exit not answering. Bulkhead does not use your ordinary connection instead.')
  assert.equal(say(TOR, { health: 'down' }), 'Personal. Blocked: Tor is not running. Bulkhead does not use your ordinary connection instead.')
  const up = view(RELAY, { health: 'up' })
  assert.equal(liveLine('Personal', up, status(up, { now: NOW, takeover: { via: '127.0.0.1:8080' } }), ''), 'Personal: blocked, another proxy tried to take this tab\'s traffic.')
  assert.equal(liveLine('Personal', undefined, status(undefined, { now: NOW }), 'starting'), 'Bulkhead is starting up. All traffic is blocked until it finishes.')
  assert.equal(liveLine('Personal', undefined, status(undefined, { now: NOW }), 'damaged'), 'Personal: blocked, Bulkhead\'s saved settings are damaged. Nothing is being sent direct.')
  for (const c of everyView()) {
    for (const x of CONTEXTS) {
      const st = status(c, { now: NOW, ...x })
      const line = liveLine('Work', c, st, '')
      assert.equal(/blocked/i.test(line), st.reason !== '', `${line} / ${JSON.stringify(c.gate)}`)
      assert.doesNotMatch(line, /undefined|null|\[object|[\u2013\u2014]/, line)
      if (c.provider === 'tor') assert.doesNotMatch(line, /protected/i, line)
    }
  }
})

test('the popup says the saved settings are damaged without naming an exit it cannot know', () => {
  const p = damagePopup('firefox-container-2', 'Personal')
  assert.equal(p.text, 'Bulkhead\'s saved settings are damaged, so it cannot tell whether Personal had an exit. Everything is blocked until you reset the assignments in Settings.')
  assert.equal(damagePopup('firefox-container-2', 'Nineteen chars long').text.includes('whether this container had an exit'), true)
  assert.equal(damagePopup('firefox-container-2', 'Eighteen chars lon').text.includes('whether Eighteen chars lon had an exit'), true)
  assert.equal(damagePopup('firefox-private', 'Private windows').text.includes('whether private windows had an exit'), true)
  assert.equal(damagePopup('firefox-default', 'No container').text.includes('whether tabs outside any container had an exit'), true)
  assert.equal(DAMAGE.strip, 'Saved settings are damaged. Open\u00a0Settings')
  assert.ok(DAMAGE.strip.length <= 42, String(DAMAGE.strip.length))
  assert.doesNotMatch(DAMAGE.strip, /[\u2192\u2014\u2013]/)
  assert.equal(DAMAGE.heading, 'Bulkhead\'s saved settings are damaged')
  assert.equal(DAMAGE.open, 'Open Settings')
  assert.equal(DAMAGE.pill, 'Blocked: settings damaged')
})

test('the card\'s first row says where the exit is, by its provider', () => {
  assert.deepEqual(cardHead(view(RELAY)), { place: 'London, UK', addr: 'gb-lon-wg-002', cc: 'gb' })
  assert.deepEqual(cardHead(view(TUNNEL)), { place: 'Mullvad tunnel exit', addr: '10.64.0.1', cc: '' })
  assert.deepEqual(cardHead(view(TOR)), { place: 'Tor', addr: '127.0.0.1:9050', cc: '' })
  assert.deepEqual(cardHead(view(TBB)), { place: 'Tor Browser\'s Tor', addr: '127.0.0.1:9150', cc: '' })
  assert.deepEqual(cardHead(view(OWN)), { place: 'ssh box', addr: '198.51.100.24:1080', cc: '' })
  for (const label of [undefined, '', '198.51.100.24', '198.51.100.24:1080']) assert.deepEqual(cardHead(view(OWN, { label })), { place: '198.51.100.24:1080', addr: '', cc: '' }, String(label))
  for (const provider of [undefined, 'ivpn', '__proto__']) assert.deepEqual(cardHead(view(RELAY, { provider })), { place: 'Unknown', addr: '', cc: '' }, String(provider))
})

test('the card names who checks an exit, and offers a change only where there is a choice', () => {
  assert.deepEqual(cardCheck(view(RELAY, { health: 'down' })), { text: 'Checked with Mullvad.', warn: false, link: '', name: '' })
  assert.deepEqual(cardCheck(view(OWN, { health: 'checkfail' })), { text: 'Checked with wtfismyip.', warn: false, link: 'Change in Settings', name: 'Change check for ssh box, in Settings' })
  assert.deepEqual(cardCheck(view(OWN, { check: 'off', health: 'unchecked' })), { text: 'Checks are off.', warn: true, link: 'Change in Settings', name: 'Change check for ssh box, in Settings' })
  assert.equal(cardCheck(view(OWN, { check: 'reach', health: 'reachable' })).text, 'Checked for reachability only, with Mozilla.')
  assert.equal(cardCheck(view(OWN, { check: 'own', own: { url: 'https://check.example/', rule: '2xx', field: '' }, health: 'unknown' })).text, 'Checked with your own URL.')
  assert.equal(cardCheck(view(OWN, { check: 'torproject', health: 'unknown' })).text, 'Checked with the Tor Project.')
  for (const check of [undefined, 'weird', 'local', 'onion', '__proto__']) assert.deepEqual([cardCheck(view(OWN, { check })).text, cardCheck(view(OWN, { check })).warn], ['No check is set for this exit.', true], String(check))
})

test('a Tor the user named shows that name as theirs, and one Bulkhead labelled shows none', () => {
  assert.equal(torLabel({ id: 'u1', port: 9060, label: 'second Tor', user: true }), 'second Tor')
  assert.equal(torLabel({ id: 'u1', port: 9060, label: 'port 9060', user: true }), '')
  assert.equal(torLabel({ id: 'u1', port: 9060, label: '', user: true }), '')
  assert.equal(torLabel({ id: 'tor', port: 9050, label: 'mine' }), '')
  for (const none of [undefined, null, 'x', 7, { user: true, label: 7 }]) assert.equal(torLabel(/** @type {any} */ (none)), '')
})

test('the blocked page has advice for every reason the gate gives, and its first sentence says what to do', () => {
  const at = (/** @type {string} */ reason, /** @type {any} */ c, x = {}) => blockedWords(reason, c, { container: true, ...x })
  const tor = (/** @type {object} */ over) => view(TOR, over)
  assert.equal(at('tor-down', tor({ health: 'down' })).advice, 'Start Tor, then press Re-check and retry. Nothing is listening on port 9050, where this container\'s Tor should be.')
  assert.equal(at('tor-down', view(TBB, { health: 'down' })).advice, 'Start the Tor that listens on port 9150, then press Re-check and retry. Nothing is listening there. Tor Browser only keeps that port open while it is running.')
  assert.equal(at('tor-checking', tor({ check: 'torproject', health: 'unknown' })).advice, 'Nothing to do. The page loads by itself once the Tor Project has answered through port 9050. That can take a while when Tor has just started.')
  assert.equal(at('tor-checking', tor({ check: 'onion', health: 'unknown' })).advice, 'Nothing to do. The page loads by itself once the onion address has answered through port 9050. That can take a while when Tor has just started.')
  assert.equal(at('tor-not-exit', tor({ check: 'torproject', health: 'nottor', exitIp: '198.51.100.77' })).advice, 'Press Try again, or New circuit for another exit. The Tor Project does not list 198.51.100.77 as a Tor exit, and a new exit can take a while to be listed.')
  assert.equal(at('tor-check-failed', tor({ check: 'torproject', health: 'checkfail' })).advice, 'Press Re-check and retry. The Tor Project did not answer through port 9050, so either Tor has not connected or that service is down. If Tor works, choose another check in Settings.')
  assert.equal(at('tor-check-failed', tor({ check: 'ipify', health: 'checkfail' })).advice, 'Press Re-check and retry. ipify did not answer through port 9050, so either Tor has not connected or that service is down. If Tor works, choose another check in Settings.')
  assert.equal(at('check-failed', view(OWN, { health: 'checkfail' })).advice, 'Press Re-check and retry. wtfismyip did not answer through this exit, so either the exit is down or that service is. If the exit works, choose another check in Settings.')
  assert.equal(at('check-failed', view(OWN, { check: 'torproject', health: 'checkfail' })).advice.slice(0, 55), 'Press Re-check and retry. The Tor Project did not answe')
  assert.equal(at('check-failed', view(OWN, { check: 'own', own: { url: 'https://example.com/', rule: 'ip' }, health: 'checkfail' })).advice.slice(0, 50), 'Press Re-check and retry. Your URL did not answer ')
  assert.equal(at('pages-failing', view(OWN, { check: 'off', health: 'pagesfail' })).advice, 'Check that ssh box is running, then press Try again. Pages stopped loading through it. Its checks are off, so that is all Bulkhead knows.')
  for (const c of [view(OWN, { check: 'weird', health: 'unknown' }), view(OWN, { check: 'own', own: { url: 'https://example.com/', rule: 'x' }, health: 'unknown' }), tor({ check: 'off', health: 'unknown' })]) {
    assert.equal(at(c.gate.reason, c).advice, 'No check is set for this exit. Choose one in Settings.', JSON.stringify(c.gate))
  }
  const again = at('tor-down', tor({ check: 'torproject', health: 'down' }), { port: port(true, { check: 'torproject' }) })
  assert.equal(again.advice, 'Press Re-check and retry. Something is listening on port 9050 again.')
  assert.equal(again.label, 'Tor check not run yet')
  assert.equal(at('tor-down', tor({ health: 'down' })).label, 'Tor is not running')
  assert.equal(at('tor-down', tor({ check: 'torproject', health: 'checkfail' }), { port: port(null, { check: 'torproject' }) }).advice, again.advice)
  assert.match(at('tor-down', tor({ check: 'torproject', health: 'down' }), { port: port(false, { check: 'torproject' }) }).advice, /^Start Tor/)
  assert.match(at('tor-down', tor({ health: 'down' }), { port: port(true) }).advice, /^Start Tor/)
  assert.match(at('tor-down', tor({ check: 'torproject', health: 'down' }), { port: port(true, { port: 9060 }) }).advice, /^Start Tor/)
  assert.equal(at('assignments-damaged', undefined).advice, 'Open Settings to see what happened and reset the assignments. Bulkhead\'s saved settings are damaged and it cannot tell which containers had an exit, so it blocks everything.')
  assert.equal(at('no-exit-since-reset', undefined).advice, `Choose an exit for this container in Settings. The page loads by itself once that exit works. The assignments were reset, so without an exit it would use ${ORDINARY}.`)
  assert.equal(blockedWords('no-exit-since-reset', undefined, { container: false }).advice, 'Press Load without an exit to try again. This request had no container, so there is no exit to choose for it.')
  assert.match(at('rerouted', view(RELAY, { health: 'up' }), { via: '127.0.0.1:8080' }).advice, / The other route: 127\.0\.0\.1:8080\.$/)
  assert.match(at('rerouted', view(RELAY, { health: 'up' }), { via: '' }).advice, / The other route: no proxy at all\.$/)
  assert.doesNotMatch(at('rerouted', view(RELAY, { health: 'up' })).advice, /The other route/)

  const FIRST = /^(Nothing to do|Check that|Start |Press |Open Settings|Choose an exit|Turn off|Switch off|If this keeps|No check is set)/
  for (const c of everyView()) {
    if (c.gate.open) continue
    for (const x of CONTEXTS) {
      const w = at(c.gate.reason, c, x)
      assert.match(w.advice, FIRST, `${c.gate.reason}: ${w.advice}`)
      assert.doesNotMatch(w.advice, /did not record why|undefined|null|\[object|[\u2013\u2014]/, `${c.gate.reason}: ${w.advice}`)
      if (c.gate.reason === 'tor-down') assert.doesNotMatch(w.advice, /server|Mullvad/, w.advice)
    }
  }
  for (const reason of ['not-ready', 'assignments-damaged', 'no-exit-since-reset', 'unattributed', 'speculative', 'no-proxy', 'rerouted', 'check-taken', 'misrouted', 'tor-webrtc', 'tor-prefetch', 'error']) {
    assert.match(at(reason, undefined).advice, FIRST, reason)
    assert.doesNotMatch(at(reason, undefined).advice, /did not record why/, reason)
  }
  for (const odd of ['', 'unknown', '__proto__', 'constructor', 'toString', '<img src=x>']) {
    assert.equal(at(odd, undefined).advice, 'Press Re-check and retry. Bulkhead blocked this request but did not record why.', odd)
    assert.equal(at(odd, view(TOR, { health: 'down' })).retry, 'Re-check and retry', odd)
  }
})

test('the blocked page never borrows another exit\'s details for the reason in its address', () => {
  const at = (/** @type {string} */ reason, /** @type {any} */ c, x = {}) => blockedWords(reason, c, { container: true, ...x })
  for (const reason of ['tor-down', 'tor-checking', 'tor-check-failed']) {
    for (const c of [undefined, view(RELAY, { health: 'down' }), view(OWN, { health: 'checkfail' })]) assert.equal(at(reason, c).advice, 'Press Re-check and retry.', reason)
  }
  for (const c of [undefined, view(RELAY, { health: 'down' }), view(TOR, { check: 'torproject', health: 'checkfail' })]) {
    assert.equal(at('tor-not-exit', c).advice, 'Press Try again.')
    assert.equal(at('pages-failing', c && c.provider === 'tor' ? c : undefined).advice, 'Press Try again.')
  }
  assert.equal(at('tor-not-exit', view(TOR, { check: 'torproject', health: 'up', exitIp: '185.220.101.34' })).advice, 'Press Try again.')
  assert.equal(at('tor-not-exit', view(TOR, { check: 'torproject', health: 'nottor', exitIp: '' })).advice, 'Press Try again.')
  assert.equal(at('check-failed', view(TOR, { check: 'torproject', health: 'checkfail' })).advice, 'Press Re-check and retry.')
  assert.equal(at('pages-failing', view(RELAY, { health: 'down' })).advice, 'Press Try again.')
  assert.equal(at('tor-checking', view(TOR, { health: 'unknown' })).advice, 'Press Re-check and retry.')
})

test('the blocked page offers only what its reason has a use for', () => {
  const at = (/** @type {string} */ reason, /** @type {any} */ c, container = true) => blockedWords(reason, c, { container })
  const nottor = view(TOR, { check: 'torproject', health: 'nottor', exitIp: '198.51.100.77' })
  assert.deepEqual([at('tor-not-exit', nottor).retry, at('tor-not-exit', nottor).circuit], ['Try again', true])
  assert.equal(at('tor-not-exit', view(RELAY, { health: 'down' })).circuit, false)
  assert.equal(at('tor-not-exit', undefined).circuit, false)
  assert.equal(at('pages-failing', view(OWN, { check: 'off', health: 'pagesfail' })).retry, 'Try again')
  assert.equal(at('rerouted', view(RELAY, { health: 'up' })).retry, 'Try again')
  for (const reason of ['assignments-damaged', 'no-exit-since-reset']) assert.equal(at(reason, undefined).retry, '', reason)
  assert.deepEqual([at('assignments-damaged', undefined).damaged, at('no-exit-since-reset', undefined).damaged, at('proxy-down', undefined).damaged], [true, false, false])
  assert.deepEqual([at('no-exit-since-reset', undefined).load, at('no-exit-since-reset', undefined, false).load, at('assignments-damaged', undefined).load, at('proxy-down', undefined).load], [true, true, false, false])
  const AMBER = ['proxy-unverified', 'tor-checking', 'no-exit-since-reset']
  for (const c of everyView()) {
    if (c.gate.open) continue
    const w = at(c.gate.reason, c)
    assert.equal(w.amber, AMBER.includes(c.gate.reason), c.gate.reason)
    assert.equal(w.circuit, c.gate.reason === 'tor-not-exit' && c.provider === 'tor', c.gate.reason)
    assert.ok(['Re-check and retry', 'Try again'].includes(w.retry), c.gate.reason)
    assert.equal(w.load, false)
  }
  assert.equal(at('assignments-damaged', undefined).amber, false)
  assert.equal(at('no-exit-since-reset', undefined).amber, true)
})

test('the blocked page\'s Exit row names the exit by its provider, and says so when nothing is known', () => {
  const on = { container: true, ready: true, damaged: '' }
  assert.deepEqual(blockedExit(view(RELAY, { host: 'de-fra-wg-001' }), undefined, on), { provider: 'mullvad', lead: 'Mullvad: ', text: 'de-fra-wg-001' })
  assert.deepEqual(blockedExit(view(TUNNEL), undefined, on), { provider: 'mullvad', lead: 'Mullvad: ', text: 'Mullvad tunnel exit' })
  assert.deepEqual(blockedExit(view(TOR), port(true), on), { provider: 'tor', lead: '', text: 'Tor, port 9050' })
  assert.deepEqual(blockedExit(view(TBB), undefined, on), { provider: 'tor', lead: '', text: 'Tor Browser\'s Tor, port 9150' })
  const mine = { ...TOR, host: 'tor:u1', port: 9060 }
  assert.equal(blockedExit(view(mine), { id: 'u1', port: 9060, label: 'second Tor', check: 'local', user: true }, on).text, 'Tor, port 9060 (your label: second Tor)')
  assert.equal(blockedExit(view(mine), { id: 'u1', port: 9060, label: 'port 9060', check: 'local', user: true }, on).text, 'Tor, port 9060')
  assert.equal(blockedExit(view(mine), { id: 'u1', port: 9070, label: 'second Tor', check: 'local', user: true }, on).text, 'Tor, port 9060')
  assert.equal(blockedExit(view(mine), { id: 'u2', port: 9070, label: 'third Tor', check: 'local', user: true }, on).text, 'Tor, port 9060')
  assert.deepEqual(blockedExit(view(OWN), undefined, on), { provider: 'custom', lead: 'Custom: ', text: 'ssh box, 198.51.100.24:1080' })
  assert.equal(blockedExit(view(OWN, { label: '198.51.100.24' }), undefined, on).text, '198.51.100.24:1080')
  assert.equal(blockedExit(view(OWN, { label: '198.51.100.24:1080' }), undefined, on).text, '198.51.100.24:1080')
  assert.deepEqual(blockedExit(view(RELAY, { provider: 'ivpn' }), undefined, on), { provider: '', lead: '', text: 'Unknown' })
  assert.deepEqual(blockedExit(undefined, undefined, on), { provider: '', lead: '', text: 'Not set' })
  assert.deepEqual(blockedExit(undefined, undefined, { container: true, ready: false, damaged: 'null' }), { provider: '', lead: '', text: 'Unknown' })
  assert.deepEqual(blockedExit(undefined, undefined, { container: false, ready: false, damaged: 'null' }), { provider: '', lead: '', text: 'Unknown' })
  assert.deepEqual(blockedExit(undefined, undefined, { container: true, ready: false, damaged: '' }), { provider: '', lead: '', text: '—' })
  assert.deepEqual(blockedExit(undefined, undefined, { container: false, ready: true, damaged: '' }), { provider: '', lead: '', text: '—' })
})

test('after a press that changed nothing the blocked page says when the exit was last asked', () => {
  const said = (/** @type {any} */ base, /** @type {object} */ over, x = {}) => stillBlocked(read(base, over, x))
  assert.equal(said(RELAY, { health: 'down' }), 'Still blocked. Last checked 11s ago.')
  assert.equal(said(OWN, { health: 'checkfail' }), 'Still blocked. Last checked 11s ago.')
  assert.equal(said(TOR, { health: 'down' }, { port: port(false) }), 'Still blocked. Last checked 12s ago.')
  assert.equal(said(OWN, { check: 'off', health: 'pagesfail' }), 'Still blocked. Last page failed 11s ago.')
  assert.equal(said(RELAY, { health: 'down', healthAt: undefined }), 'Still blocked. Not checked yet.')
  assert.equal(said(RELAY, { health: 'unknown' }), 'Still blocked.')
  assert.equal(said(TOR, { check: 'torproject', health: 'unknown' }), 'Still blocked.')
  for (const c of everyView()) {
    if (!c.gate.open) assert.match(stillBlocked(status(c, { now: NOW })), /^Still blocked\.( [A-Z][^.]*\.)?$/)
  }
})

test('the Mullvad check is said in one wording, which the picker folds after its first sentence', () => {
  assert.equal(MULLVAD_FIXED, 'Checked with Mullvad, about every 10 minutes. This cannot be changed: you already trust Mullvad with this traffic, and only Mullvad can say which server it came out of. Bulkhead uses that to confirm the exit is the one you set.')
  assert.equal(MULLVAD_CHECK.length, 2)
  assert.equal(MULLVAD_CHECK.join(' '), MULLVAD_FIXED)
  assert.equal(MULLVAD_CHECK[0], 'Checked with Mullvad, about every 10 minutes.')
})

test('while Bulkhead starts, the pages say blocked and never that nothing is set', () => {
  assert.match(STARTING.pill, /^Blocked: \S/)
  assert.match(STARTING.text, /blocked/i)
  assert.ok(STARTING.failed('quota').includes('quota'))
})

test('a name is drawn without the characters that could turn the words around it', () => {
  assert.equal(plain('Work'), 'Work')
  assert.equal(shown('Work'), 'Work')
  assert.equal(plain('a\u202Eb\u202Cc\u200Fd\u2066e\u2069f\u061Cg\u200E\u202A\u202B\u202D\u2067\u2068'), 'abcdefg')
  assert.equal(plain('one\ntwo\ttab\u0000\u0085\u007F'), 'onetwotab')
  assert.equal(plain('\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'), '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645')
  for (const odd of [undefined, null, 7, {}, ['x']]) assert.equal(plain(odd), '')
  for (const rtl of ['\u05E9\u05DC\u05D5\u05DD', 'Work \u0639\u0645\u0644', '\u{1E900}\u{1E901}', '\uFB1D', '\u0780']) {
    assert.equal(shown(rtl), `\u2068${rtl}\u2069`, rtl)
  }
  assert.equal(shown('\u2069\u202E\u05E9'), '\u2068\u05E9\u2069')
  assert.equal(shown('\u202Eevil'), 'evil')
  assert.equal(shown(shown('\u05E9')), shown('\u05E9'))
  assert.equal(plain(shown('Work \u0639')), 'Work \u0639')
  const long = `\u2068${'\u05E9'.repeat(18)}\u2069`
  assert.ok(stopWords('firefox-container-1', long, RELAY, true).text.includes(`${long} uses `))
  assert.ok(stopWords('firefox-container-1', `\u2068${'\u05E9'.repeat(19)}\u2069`, RELAY, true).text.startsWith('With no exit, this container uses '))
  assert.ok(damagePopup('firefox-container-1', long).text.includes(long))
  assert.equal(rerouteText('ex\u202Eample:1\n080'), 'another proxy (example:1080) tried to take this tab\'s traffic')
})

test('a container named like one of the two built-in rows is told apart', () => {
  for (const name of ['Private windows', 'private windows', ' Private  Windows ', 'No container', 'NO CONTAINER', 'Private\u200B windows', 'Private\u00A0windows', '\u202EPrivate windows', 'No\u00ADcontainer'.replace('\u00AD', ' \u00AD'), 'Ｐrivate windows']) {
    assert.equal(likeBuiltin('firefox-container-4', name), true, JSON.stringify(name))
  }
  for (const name of ['Private', 'Work', 'No containers', '', 'Private windows 2']) assert.equal(likeBuiltin('firefox-container-4', name), false, name)
  assert.equal(likeBuiltin('firefox-private', 'Private windows'), false)
  assert.equal(likeBuiltin('firefox-default', 'No container'), false)
  for (const odd of [undefined, null, 7]) {
    assert.equal(likeBuiltin(odd, 'Private windows'), false)
    assert.equal(likeBuiltin('firefox-container-4', odd), false)
  }
})

test('a page counts as in front of the user only once it has been there for a moment', () => {
  const c = frontClock()
  assert.equal(c.settled(0), false)
  assert.equal(c.settled(1e9), false)
  c.see(true, 1000)
  assert.equal(c.settled(1000), false)
  assert.equal(c.settled(1699), false)
  assert.equal(c.settled(1700), true)
  assert.equal(c.settled(60000), true)
  c.see(true, 5000)
  assert.equal(c.settled(5699), false)
  assert.equal(c.settled(5700), true)
  c.see(false, 6000)
  assert.equal(c.settled(6000), false)
  assert.equal(c.settled(1e9), false)
  c.see(true, 9000)
  assert.equal(c.settled(9700), true)
  assert.equal(frontClock().settled(9700), false)
})

test('a press that loosens something is held until the page has been in front, and a second click never acts', () => {
  const user = { trusted: true, detail: 1, repeat: false, settled: true }
  for (const kind of ['acts', 'takes', 'on', 'off']) {
    assert.equal(pressHeld(kind, { ...user, checked: kind === 'on' }), false, kind)
    assert.equal(pressHeld(kind, { ...user, detail: 0, checked: kind === 'on' }), false, kind)
    for (const detail of [2, 3]) assert.equal(pressHeld(kind, { ...user, detail, checked: kind === 'on' }), true, `${kind}/${detail}`)
    assert.equal(pressHeld(kind, { ...user, detail: 0, repeat: true, checked: kind === 'on' }), true, kind)
    for (const p of [{ detail: 2 }, { repeat: true }, { settled: false }]) assert.equal(pressHeld(kind, { ...user, ...p, trusted: false, checked: kind === 'on' }), false, kind)
  }
  for (const detail of [0, 1]) {
    assert.equal(pressHeld('takes', { ...user, detail, settled: false }), true)
    assert.equal(pressHeld('acts', { ...user, detail, settled: false }), false)
    assert.equal(pressHeld('off', { ...user, detail, settled: false, checked: false }), true)
    assert.equal(pressHeld('off', { ...user, detail, settled: false, checked: true }), false)
    assert.equal(pressHeld('on', { ...user, detail, settled: false, checked: true }), true)
    assert.equal(pressHeld('on', { ...user, detail, settled: false, checked: false }), false)
  }
  assert.equal(pressHeld('off', { ...user, detail: 2, checked: true }), false)
  assert.equal(pressHeld('on', { ...user, detail: 2, checked: false }), false)
  assert.equal(pressHeld('off', { ...user, detail: 2, checked: false }), true)
  assert.equal(pressHeld('', { ...user, settled: false }), true)
  assert.equal(pressHeld('nonsense', { ...user, detail: 2 }), true)
})

test('a control that came under a resting pointer takes no click, and a key press still works it', () => {
  const user = { trusted: true, detail: 1, repeat: false, settled: true, came: true }
  for (const kind of ['acts', 'takes', 'on', 'off']) {
    assert.equal(pressHeld(kind, { ...user, checked: kind === 'on' }), true, kind)
    assert.equal(pressHeld(kind, { ...user, came: false, checked: kind === 'on' }), false, kind)
    assert.equal(pressHeld(kind, { ...user, detail: 0, checked: kind === 'on' }), false, kind)
  }
  // the way that protects more is never held
  assert.equal(pressHeld('off', { ...user, checked: true }), false)
})

test('a click right after a question opened is the tail of a double click, and a key press never is', () => {
  assert.equal(bounced(1, 1000, 1000), true)
  assert.equal(bounced(1, 1000, 1399), true)
  assert.equal(bounced(1, 1000, 1400), false)
  assert.equal(bounced(1, 1000, 9000), false)
  assert.equal(bounced(2, 1000, 9000), true)
  assert.equal(bounced(3, 0, 9000), true)
  assert.equal(bounced(0, 1000, 1000), false)
  assert.equal(bounced(0, 1000, 1001), false)
})

test('a reason the blocked page was not given by the gate is no reason', () => {
  for (const reason of [...REASONS.filter(r => r && r !== 'unknown'), ...WAITING, 'rerouted', 'preview']) assert.equal(knownReason(reason), true, reason)
  for (const reason of ['', 'unknown', 'no-exit-since-reset', 'Your computer is at risk', '__proto__', 'constructor', 'toString', '<b>x</b>']) assert.equal(knownReason(reason), false, reason)
  for (const odd of [undefined, null, 7, {}]) assert.equal(knownReason(odd), false)
})

test('a tab left open in a deleted container is told so, and offered nothing', () => {
  assert.equal(GONE.name, 'Deleted container')
  assert.equal(GONE.pill, 'Blocked: container deleted')
  assert.equal(GONE.text, 'This container was deleted. Bulkhead blocks the tabs that are still open in it, so close them.')
  assert.equal(liveLine(GONE.name, undefined, status(undefined, { now: NOW }), 'gone'), 'Deleted container. Blocked: container deleted. Bulkhead does not use your ordinary connection instead.')
  assert.equal(knownReason('container-gone'), false)
  assert.equal(reasonLabel('container-gone'), 'Container deleted')
  for (const container of [true, false]) {
    const w = blockedWords('container-gone', undefined, { container })
    assert.equal(w.advice, 'Close this tab. This container was deleted, so Bulkhead blocks the tabs that are still open in it.')
    assert.deepEqual([w.label, w.retry, w.gone, w.load, w.damaged, w.circuit, w.amber], ['Container deleted', '', true, false, false, false, false])
  }
  for (const reason of [...REASONS, ...WAITING, 'no-exit-since-reset']) assert.equal(blockedWords(reason, undefined, { container: true }).gone, false, reason)
  assert.deepEqual(blockedExit(undefined, undefined, { container: true, ready: true, damaged: '' }), { provider: '', lead: '', text: 'Not set' })
})

test('a refusal that is no sentence is never shown as it came', () => {
  assert.equal(refusal({ ok: false, error: 'Tor is switched off in Settings.' }, 'Could not set this exit. Try again.'), 'Tor is switched off in Settings.')
  assert.equal(refusal({ ok: false, error: DAMAGE.refusal }, 'Could not set this exit. Try again.'), DAMAGE.refusal)
  for (const raw of ['bad assignment', 'bad message', 'refused', 'unknown command', 'bad check', 'bad port', 'bad flag', 'bad place', '', 'Bad thing', 'lower case.']) {
    assert.equal(refusal({ ok: false, error: raw }, 'Could not set this exit. Try again.'), 'Could not set this exit. Try again.', raw)
  }
  for (const odd of [undefined, null, {}, { error: 7 }, { error: null }, 'text']) assert.equal(refusal(odd, 'Could not change this setting.'), 'Could not change this setting.')
  assert.equal(refusal({ ok: false, error: 'Could not establish connection. Receiving end does not exist.' }, 'x'), 'Could not establish connection. Receiving end does not exist.')
})

test('the Settings table has a row for every exit that is set, also for a container Firefox no longer lists', () => {
  const NONE = { cookieStoreId: 'firefox-default', name: 'No container', colorCode: '' }
  const PRIVATE = { cookieStoreId: 'firefox-private', name: 'Private windows', colorCode: '' }
  const work = { cookieStoreId: 'firefox-container-1', name: 'Work', colorCode: '#37adff', icon: 'briefcase' }
  const play = { cookieStoreId: 'firefox-container-2', name: 'Play', colorCode: '#ff613d' }
  const gone = (/** @type {string} */ cookieStoreId) => ({ cookieStoreId, name: 'Deleted container', colorCode: '', gone: true })
  assert.deepEqual(tableRows([], {}, true), [NONE, PRIVATE])
  assert.deepEqual(tableRows([work, play], {}, true), [NONE, PRIVATE, work, play])
  assert.equal(tableRows([play, work], {}, true)[2], play)
  assert.deepEqual(tableRows([work, play], { 'firefox-default': RELAY, 'firefox-private': TOR, 'firefox-container-2': OWN }, true), [NONE, PRIVATE, work, play])
  assert.deepEqual(tableRows([work], { 'firefox-container-9': TOR, 'firefox-container-1': RELAY, 'firefox-container-7': OWN }, true),
    [NONE, PRIVATE, work, gone('firefox-container-9'), gone('firefox-container-7')])
  assert.deepEqual(tableRows([], { 'firefox-container-7': TOR }, true), [NONE, PRIVATE, gone('firefox-container-7')])
  assert.equal(GONE.name, 'Deleted container')
  for (const id of ['firefox-container-', 'firefox-container-x', 'firefox-container-07', ' firefox-container-1', 'FIREFOX-CONTAINER-1', 'firefox-default ', 'x', '', '__proto__', 'constructor', 'toString']) {
    const assigned = Object.assign(Object.create(null), { [id]: TOR })
    assert.deepEqual(tableRows([work], assigned, true), [NONE, PRIVATE, work, gone(id)], JSON.stringify(id))
  }
  assert.deepEqual(tableRows([work], {}, true), [NONE, PRIVATE, work])
  assert.deepEqual(tableRows([work], Object.create({ 'firefox-container-7': TOR }), true), [NONE, PRIVATE, work])
  assert.deepEqual(tableRows([], { 'firefox-container-7': TOR, 'firefox-default': RELAY, 'firefox-container-1': OWN }, false),
    [NONE, PRIVATE, { cookieStoreId: 'firefox-container-7', name: 'firefox-container-7', colorCode: '' }, { cookieStoreId: 'firefox-container-1', name: 'firefox-container-1', colorCode: '' }])
  assert.ok(!tableRows([], { 'firefox-container-7': TOR }, false).some(r => 'gone' in r))
  assert.equal(tableRows([], { 'firefox-\u202Econtainer-7': TOR }, false)[2].name, 'firefox-container-7')
  for (const listed of [undefined, null, 0, 1, 'true', [], {}]) assert.equal(tableRows([], { 'firefox-container-7': TOR }, /** @type {any} */ (listed))[2].name, 'firefox-container-7', String(listed))
  for (const odd of [undefined, null, 'firefox-container-7', 7, ['firefox-container-7'], true]) {
    assert.deepEqual(tableRows([work], odd, true), [NONE, PRIVATE, work], String(odd))
  }
  const list = [work]
  const assigned = { 'firefox-container-7': TOR }
  tableRows(list, assigned, true)
  assert.deepEqual([list, assigned], [[work], { 'firefox-container-7': TOR }])
})

test('a container Firefox does not list has one name on every screen, and goes by its id where Firefox gives no list', () => {
  assert.equal(goneName('firefox-container-7', true), 'Deleted container')
  assert.equal(goneName('firefox-container-7', true), GONE.name)
  assert.equal(goneName('firefox-container-7', false), 'firefox-container-7')
  assert.equal(goneName('firefox-\u202Econtainer-7', false), 'firefox-container-7')
  for (const listed of [undefined, null, 0, 1, 'true', [], {}]) assert.equal(goneName('firefox-container-7', /** @type {any} */ (listed)), 'firefox-container-7', String(listed))
  for (const listed of [true, false]) assert.equal(tableRows([], { 'firefox-container-7': TOR }, listed)[2].name, goneName('firefox-container-7', listed))
})

test('a refusal for an exit in use reads right for one, for several, and for containers that are deleted', () => {
  const lone = 'Remove its exit in the table above first.'
  /** @type {[string[], number, 'exit' | 'port' | 'tor', string][]} */
  const rows = [
    [['Work'], 0, 'exit', 'Work uses this exit. Move it to another exit first.'],
    [['Work', 'Banking'], 0, 'exit', 'Work and Banking use this exit. Move them to another exit first.'],
    [['Work'], 0, 'port', 'Work uses this Tor. Move it to another exit first.'],
    [['Work', 'Banking', 'Shopping'], 0, 'port', 'Work, Banking and Shopping use this Tor. Move them to another exit first.'],
    [['Work'], 0, 'tor', 'Work is on Tor. Move it to another exit first.'],
    [['Work', 'Banking'], 0, 'tor', 'Work and Banking are on Tor. Move them to another exit first.'],
    [[], 1, 'exit', `A deleted container uses this exit. ${lone}`],
    [[], 1, 'port', `A deleted container uses this Tor. ${lone}`],
    [[], 1, 'tor', `A deleted container is on Tor. ${lone}`],
    [[], 2, 'exit', '2 deleted containers use this exit. Remove their exits in the table above first.'],
    [[], 3, 'tor', '3 deleted containers are on Tor. Remove their exits in the table above first.'],
    [['Work'], 1, 'exit', 'Work and a deleted container use this exit. Move Work to another exit first, and remove the deleted container\'s exit in the table above.'],
    [['Work', 'Banking'], 1, 'port', 'Work, Banking and a deleted container use this Tor. Move Work and Banking to another exit first, and remove the deleted container\'s exit in the table above.'],
    [['Work'], 2, 'tor', 'Work and 2 deleted containers are on Tor. Move Work to another exit first, and remove the deleted containers\' exits in the table above.'],
    [['firefox-container-7'], 0, 'exit', 'firefox-container-7 uses this exit. Move it to another exit first.']
  ]
  for (const [names, gone, what, said] of rows) assert.equal(inUseWords(names, gone, what), said)
  for (const [names, gone, what] of rows) assert.doesNotMatch(inUseWords(names, gone, what), /Deleted container|undefined| {2}|\.\./)
})

test('a press that failed says what was pressed, and a pick for a container that is no more says that', () => {
  const said = { assign: 'Could not set this exit. Try again.', circuit: 'Could not start a new circuit. Try again.', remove: 'Could not remove this exit. Try again.', setting: 'Could not change this setting.' }
  for (const what of /** @type {('assign' | 'circuit' | 'remove' | 'setting')[]} */ (Object.keys(said))) {
    for (const out of [undefined, null, { ok: false }, { ok: false, error: 'bad assignment' }, { ok: false, error: 'refused' }]) {
      for (const inTab of [true, false]) assert.equal(failed(what, out, inTab), said[what])
    }
    assert.equal(failed(what, { ok: false, error: 'Tor is switched off in Settings.' }), 'Tor is switched off in Settings.')
    assert.equal(failed(what, { ok: false, damaged: true, code: 'damaged', error: DAMAGE.refusal }, true), DAMAGE.refusal)
  }
  const gone = { ok: false, error: 'bad assignment', code: 'gone' }
  assert.equal(failed('assign', gone, true), 'This container no longer exists, so it cannot be given an exit. Close this tab.')
  assert.equal(failed('assign', gone, false), 'This container no longer exists, so it cannot be given an exit.')
  assert.equal(failed('assign', gone), 'This container no longer exists, so it cannot be given an exit.')
  for (const what of /** @type {('circuit' | 'remove' | 'setting')[]} */ (['circuit', 'remove', 'setting'])) assert.equal(failed(what, gone, true), said[what])
  for (const text of [...Object.values(said), failed('assign', gone, true)]) assert.doesNotMatch(text, /assign/i)
  assert.equal(NO_FALLBACK, 'Bulkhead does not use your ordinary connection instead.')
})

test('every strip of the popup ends by saying where its press leads, in words that stay together', () => {
  assert.deepEqual(STRIPS, {
    doh: 'DNS-over-HTTPS is on, which links your containers back together. Open\u00a0Settings',
    setup: 'Setup is not finished. Open\u00a0Settings',
    webrtc: 'WebRTC leaks are not blocked. Open\u00a0Settings'
  })
  for (const text of [...Object.values(STRIPS), DAMAGE.strip]) {
    assert.match(text, /\. Open\u00a0Settings$/, text)
    assert.doesNotMatch(text, /[\u2190-\u21ff\u203a\u00bb\u2014\u2013>]/u, text)
    assert.doesNotMatch(text, /Open Settings/, text)
  }
})

test('what is said of a service that hears from another exit follows who it hears from', () => {
  assert.equal(sharedNote('ipify', { exits: [], mullvad: false, tor: false }), '')
  assert.equal(sharedNote('off', { exits: [], mullvad: false, tor: false }), '')
  assert.equal(sharedNote('wtfismyip', { exits: ['VPS Helsinki'], mullvad: false, tor: false }), 'VPS Helsinki is checked with wtfismyip too, so it can tell this exit belongs to the same browser.')
  assert.equal(sharedNote('wtfismyip', { exits: ['VPS Helsinki', 'home'], mullvad: false, tor: false }), 'VPS Helsinki and home are checked with wtfismyip too, so it can tell this exit belongs to the same browser.')
  assert.equal(sharedNote('mullvad', { exits: [], mullvad: false, tor: false }), '')
  assert.equal(sharedNote('mullvad', { exits: [], mullvad: true, tor: false }), 'Your Mullvad containers are checked with Mullvad too, so it can tell this exit belongs to the same browser.')
  assert.equal(sharedNote('mullvad', { exits: ['VPS Helsinki'], mullvad: true, tor: false }), 'VPS Helsinki and your Mullvad containers are checked with Mullvad too, so it can tell this exit belongs to the same browser.')
  assert.equal(sharedNote('torproject', { exits: [], mullvad: false, tor: false }), '')
  assert.equal(sharedNote('torproject', { exits: [], mullvad: false, tor: true }), 'Your Tor containers are checked with the Tor Project too, so it can tell this exit belongs to the same browser.')
  assert.equal(sharedNote('ipify', { exits: [], mullvad: false, tor: true }), 'Your Tor containers are checked with ipify too, so it can tell this exit belongs to the same browser.')
  assert.equal(sharedNote('mullvad', { exits: [], mullvad: true, tor: true }), 'Your Mullvad containers and your Tor containers are checked with Mullvad too, so it can tell this exit belongs to the same browser.')

  assert.deepEqual(sharedLines('custom', 'ipify', { exits: [], mullvad: false, tor: false }), [])
  assert.deepEqual(sharedLines('custom', 'ipify', { exits: [], mullvad: false, tor: true }), ['Your Tor containers are checked with ipify too. It can tell this exit belongs to the same browser.'])
  assert.deepEqual(sharedLines('custom', 'reach', { exits: [], mullvad: false, tor: true }), ['Your Tor containers are checked with Mozilla too. It can tell this exit belongs to the same browser.'])
  assert.deepEqual(sharedLines('custom', 'mullvad', { exits: [], mullvad: true, tor: true }), ['Your Mullvad containers and your Tor containers are already checked with Mullvad. It can tell this exit belongs to the same browser.'])
  assert.deepEqual(sharedLines('custom', 'mullvad', { exits: [], mullvad: false, tor: true }), ['Your Tor containers are checked with Mullvad too. It can tell this exit belongs to the same browser.'])
  assert.deepEqual(sharedLines('custom', 'wtfismyip', { exits: [], mullvad: false, tor: false }), [])
  assert.deepEqual(sharedLines('custom', 'wtfismyip', { exits: ['VPS Helsinki'], mullvad: false, tor: false }), ['VPS Helsinki is checked with wtfismyip too. That service can tell both exits belong to one browser. Bulkhead spreads the checks out in time, which makes that harder but does not prevent it.'])
  assert.deepEqual(sharedLines('custom', 'wtfismyip', { exits: ['VPS Helsinki', 'home'], mullvad: false, tor: false }), ['VPS Helsinki and home are checked with wtfismyip too. That service can tell these exits belong to one browser. Bulkhead spreads the checks out in time, which makes that harder but does not prevent it.'])
  assert.deepEqual(sharedLines('custom', 'mullvad', { exits: [], mullvad: false, tor: false }), [])
  assert.deepEqual(sharedLines('custom', 'mullvad', { exits: [], mullvad: true, tor: false }), ['Your Mullvad containers are already checked with Mullvad. It can tell this exit belongs to the same browser.'])
  assert.deepEqual(sharedLines('custom', 'torproject', { exits: [], mullvad: false, tor: false }), [])
  assert.deepEqual(sharedLines('custom', 'torproject', { exits: [], mullvad: false, tor: true }), ['Your Tor containers are checked with the Tor Project too. It can tell this exit belongs to the same browser.'])
  assert.deepEqual(sharedLines('tor', 'local', { exits: [], mullvad: false, tor: false }), [])
  assert.deepEqual(sharedLines('tor', 'mullvad', { exits: [], mullvad: false, tor: false }), [])
  assert.deepEqual(sharedLines('tor', 'mullvad', { exits: [], mullvad: true, tor: false }), ['Your Mullvad containers are already checked with Mullvad. It can tell your Tor containers belong to the same browser.'])
  assert.deepEqual(sharedLines('tor', 'wtfismyip', { exits: ['VPS Helsinki'], mullvad: false, tor: false }), ['VPS Helsinki is checked with wtfismyip too. It can tell that exit and your Tor containers belong to one browser.'])
  assert.deepEqual(sharedLines('tor', 'wtfismyip', { exits: ['VPS Helsinki', 'home'], mullvad: false, tor: false }), ['VPS Helsinki and home are checked with wtfismyip too. It can tell those exits and your Tor containers belong to one browser.'])
})

test('a press refused because Firefox gave no list of its containers says that nothing was changed', () => {
  assert.equal(UNSAID, 'Nothing was changed. Bulkhead could not find out whether this container still exists.')
  for (const inTab of [true, false]) assert.equal(failed('remove', { ok: false, code: 'unsaid', error: UNSAID }, inTab), UNSAID)
})

test('a container Bulkhead keeps closed reads as blocked with a way out, in the same words on every screen', () => {
  assert.equal(HELD.pill, 'Blocked: no exit chosen')
  assert.equal(HELD.line, 'Bulkhead cannot tell this container from an earlier one that had an exit. It stays blocked until you choose.')
  assert.equal(HELD.popup, 'Bulkhead cannot tell this container from an earlier one that had an exit, so it is blocked until you choose in Settings.')
  assert.equal(HELD.badge, 'Blocked: no exit chosen. Choose one in Settings.')
  assert.ok(HELD.badge.startsWith(`${HELD.pill}. `))
  assert.equal(liveLine('Work', undefined, status(undefined, { now: NOW }), 'held'), 'Work. Blocked: no exit chosen. Bulkhead does not use your ordinary connection instead.')
  assert.equal(reasonLabel('container-held'), 'No exit chosen')
  assert.ok(HELD.pill.endsWith(reasonLabel('container-held').toLowerCase()))
  for (const container of [true, false]) {
    const w = blockedWords('container-held', undefined, { container })
    assert.equal(w.advice, 'Open Settings and choose what this container uses. Bulkhead cannot tell it from an earlier one that had an exit, so it is blocked until you choose.')
    assert.deepEqual([w.label, w.retry, w.gone, w.load, w.damaged, w.circuit, w.amber], ['No exit chosen', '', false, false, false, false, false])
    const freed = blockedWords('container-freed', undefined, { container })
    assert.equal(freed.advice, 'This container is now allowed without an exit. Press Load without an exit to open the page.')
    assert.deepEqual([freed.label, freed.retry, freed.gone, freed.load, freed.damaged, freed.circuit, freed.amber], ['No exit set', '', false, true, false, false, false])
  }
  // neither can come from the page's address
  for (const state of ['container-held', 'container-freed']) assert.equal(knownReason(state), false, state)
  for (const text of [...Object.values(HELD), blockedWords('container-held', undefined, { container: true }).advice]) assert.doesNotMatch(text, /number|\u2014|\u2013|Deleted container/, text)
})

test('the Settings table marks a listed container whose id is closed, and asks before it is allowed without an exit', () => {
  const NONE = { cookieStoreId: 'firefox-default', name: 'No container', colorCode: '' }
  const PRIVATE = { cookieStoreId: 'firefox-private', name: 'Private windows', colorCode: '' }
  const work = { cookieStoreId: 'firefox-container-1', name: 'Work', colorCode: '#37adff' }
  const play = { cookieStoreId: 'firefox-container-2', name: 'Play', colorCode: '#ff613d' }
  assert.deepEqual(tableRows([work, play], {}, true, ['firefox-container-2', 'firefox-container-9']), [NONE, PRIVATE, work, { ...play, held: true }])
  // closed but not listed has no row
  assert.deepEqual(tableRows([work], { 'firefox-container-7': TOR }, true, ['firefox-container-9', 'firefox-default', 'firefox-private']),
    [NONE, PRIVATE, work, { cookieStoreId: 'firefox-container-7', name: 'Deleted container', colorCode: '', gone: true }])
  assert.equal(tableRows([play, work], {}, true, [])[2], play)
  for (const odd of [undefined, null, 'firefox-container-1', 7, {}, true]) assert.deepEqual(tableRows([work], {}, true, /** @type {any} */ (odd)), [NONE, PRIVATE, work], String(odd))
  const list = [work]
  tableRows(list, {}, true, ['firefox-container-1'])
  assert.deepEqual(list, [work])

  assert.deepEqual(allowWords('Work'), {
    group: 'Allow Work without an exit?',
    name: 'Allow Work without an exit',
    text: `Without an exit, Work uses ${ORDINARY}. So does any tab restored from the earlier container, and a site you opened there may recognise the same session if its cookies are still there.`,
    go: 'Allow without an exit',
    stay: 'Keep blocked'
  })
  assert.deepEqual([HELD.allow, HELD.keep], ['Allow without an exit', 'Keep blocked'])
})

test('a press refused at the limit, or because Firefox gave no list, says so and what stays', () => {
  assert.equal(FULL, 'Bulkhead already keeps 1,000 deleted containers blocked and has no room for another. This exit stays set, and tabs still open in the container keep using it.')
  for (const inTab of [true, false]) assert.equal(failed('remove', { ok: false, code: 'full', error: FULL }, inTab), FULL)
  assert.equal(UNSAID, 'Nothing was changed. Bulkhead could not find out whether this container still exists.')
  for (const what of /** @type {('assign' | 'remove' | 'allow')[]} */ (['assign', 'remove', 'allow'])) assert.equal(failed(what, { ok: false, code: 'unsaid', error: UNSAID }, true), UNSAID)
  assert.equal(LISTED, 'Nothing was changed. Firefox now lists a container here.')
  for (const inTab of [true, false]) assert.equal(failed('remove', { ok: false, code: 'listed', error: LISTED }, inTab), LISTED)
  assert.equal(CHANGED, 'Nothing was changed. Firefox now lists a container with another name here.')
  for (const what of /** @type {('assign' | 'remove' | 'allow')[]} */ (['assign', 'remove', 'allow'])) assert.equal(failed(what, { ok: false, code: 'changed', error: CHANGED }, true), CHANGED)
  assert.equal(OTHER_EXIT, 'Nothing was changed. Another exit is set here now.')
  for (const inTab of [true, false]) assert.equal(failed('remove', { ok: false, code: 'exit', error: OTHER_EXIT }, inTab), OTHER_EXIT)
  assert.equal(UNSAVED, 'The deleted container\'s exit is off for now, but Bulkhead may not have saved that. If the exit is back after a restart, remove it again.')
  assert.equal(failed('allow', { ok: false }), 'Could not allow this container without an exit.')
  assert.equal(failed('allow', { ok: false, error: 'bad assignment', code: 'gone' }), 'Could not allow this container without an exit.')
  assert.equal(failed('allow', { ok: false, damaged: true, code: 'damaged', error: DAMAGE.refusal }), DAMAGE.refusal)
})

test('an exit in use by a deleted container is not sent to "Remove exit" while there is no room to close one more', () => {
  const room = 'Bulkhead already keeps 1,000 deleted containers blocked and has no room for another, so'
  assert.equal(inUseWords([], 1, 'exit', true), `A deleted container uses this exit. ${room} its exit stays set.`)
  assert.equal(inUseWords([], 2, 'port', true), `2 deleted containers use this Tor. ${room} their exits stay set.`)
  assert.equal(inUseWords(['Work'], 1, 'tor', true), `Work and a deleted container are on Tor. ${room} the deleted container's exit stays set.`)
  assert.equal(inUseWords(['Work', 'Banking'], 2, 'exit', true), `Work, Banking and 2 deleted containers use this exit. ${room} the deleted containers' exits stay set.`)
  // the limit only matters for deleted ones
  assert.equal(inUseWords(['Work'], 0, 'exit', true), inUseWords(['Work'], 0, 'exit'))
})

test('the containers a new check starts with are named once each, and deleted ones are counted', () => {
  assert.equal(checkedNow(['Work'], 0), 'Work is checked when you press the button.')
  assert.equal(checkedNow(['Work', 'Banking'], 0), 'Work and Banking are checked one at a time when you press the button.')
  assert.equal(checkedNow([], 1), 'A deleted container is checked when you press the button.')
  assert.equal(checkedNow([], 2), '2 deleted containers are checked one at a time when you press the button.')
  assert.equal(checkedNow(['Work'], 1), 'Work and a deleted container are checked one at a time when you press the button.')
  assert.equal(checkedNow(['Work', 'Banking'], 2), 'Work, Banking and 2 deleted containers are checked one at a time when you press the button.')
})

test('the blocked page tells of "Load without an exit" only where it has the button', () => {
  for (const [reason, container, without] of /** @type {[string, boolean, string][]} */ ([
    ['container-freed', true, 'This container is now allowed without an exit. Open the page again to load it.'],
    ['no-exit-since-reset', false, 'Open the page again. This request had no container, so there is no exit to choose for it.']
  ])) {
    assert.equal(blockedWords(reason, undefined, { container, target: false }).advice, without)
    assert.match(blockedWords(reason, undefined, { container, target: true }).advice, /Press Load without an exit /)
  }
  const reset = blockedWords('no-exit-since-reset', undefined, { container: true })
  assert.equal(blockedWords('no-exit-since-reset', undefined, { container: true, target: false }).advice, reset.advice)
})

test('a shown exit counts as another than the one set only where both can be told', () => {
  assert.equal(otherExit('custom:a', 'custom:b'), true)
  assert.equal(otherExit('custom:a', 'custom:a'), false)
  for (const odd of [undefined, null, '', 0, false, 7, ['custom:a'], { a: 1 }]) {
    for (const [shown, now] of [[odd, 'custom:a'], ['custom:a', odd], [odd, odd], [odd, structuredClone(odd)]]) assert.equal(otherExit(shown, now), false, JSON.stringify([shown, now]))
  }
})

test('the row of a container on a number that was used before names the exits it had, and a press that waits for a restart says so', () => {
  assert.equal(heldWords([]), HELD.line)
  assert.equal(heldWords(['My I2P']), 'Bulkhead cannot tell this container from an earlier one that used My I2P. It stays blocked until you choose.')
  assert.equal(heldWords(['My I2P', 'Spare']), 'Bulkhead cannot tell this container from earlier ones that used My I2P and Spare. It stays blocked until you choose.')
  // the user names a custom exit
  assert.equal(heldWords(['Wo\u202Erk', '\u05E2\u05D1']), 'Bulkhead cannot tell this container from earlier ones that used Work and \u2068\u05E2\u05D1\u2069. It stays blocked until you choose.')
  assert.equal(failed('assign', { ok: false, code: 'starting', error: STARTING.text }), STARTING.text)
  assert.equal(MADE.refusal, 'Nothing was changed. Firefox has given out this container\'s number more than once. Restart Firefox, then try again.')
  for (const what of /** @type {('remove' | 'allow')[]} */ (['remove', 'allow'])) {
    for (const inTab of [true, false]) assert.equal(failed(what, { ok: false, code: 'made', error: MADE.refusal }, inTab), MADE.refusal)
  }
  assert.deepEqual([HELD.restart, MADE.line], ['To allow it without an exit or choose Force direct, restart Firefox first.', 'Firefox has given out this container\'s number more than once, so this exit cannot be removed until Firefox restarts.'])
})

test('an exit stored for a container that is blocked is refused with the choice that frees it', () => {
  assert.equal(storedWords(['Mail'], 'exit'), 'This exit is kept while Mail is blocked. Choose another exit for Mail first.')
  assert.equal(storedWords(['Mail', 'Games'], 'exit'), 'This exit is kept while Mail and Games are blocked. Choose another exit for each of them first.')
  assert.equal(storedWords(['Mail'], 'port'), 'This Tor is kept while Mail is blocked. Choose another exit for Mail first.')
  assert.equal(storedWords(['Mail'], 'tor'), 'Tor is kept while Mail is blocked. Choose another exit for Mail first.')
})

test('an exit whose holders wait for a restart is refused with the restart first', () => {
  assert.equal(inUseWords(['Mail'], 0, 'exit', false, true), 'Mail uses this exit. Restart Firefox, then move it to another exit.')
  assert.equal(inUseWords(['Mail', 'Games'], 0, 'port', false, true), 'Mail and Games use this Tor. Restart Firefox, then move them to another exit.')
  assert.equal(inUseWords([], 1, 'tor', false, true), 'A deleted container is on Tor. Restart Firefox, then remove its exit in the table above.')
  assert.equal(inUseWords([], 2, 'exit', false, true), '2 deleted containers use this exit. Restart Firefox, then remove their exits in the table above.')
  assert.equal(inUseWords(['Work'], 2, 'exit', false, true), 'Work and 2 deleted containers use this exit. Restart Firefox, then move Work to another exit and remove the deleted containers\' exits in the table above.')
  // with no room left a restart changes nothing
  assert.equal(inUseWords(['Work'], 1, 'tor', true, true), inUseWords(['Work'], 1, 'tor', true))
})

const FORCED = /** @type {any} */ ({ provider: 'direct', host: 'direct', ip: '', port: 0, socksHost: '', city: '', country: '', cc: '', gate: { open: true, reason: 'forced-direct' } })
/** @param {string} [closeWhy] @param {object} [over] @returns {any} */
const closing = (closeWhy, over = {}) => ({ ...view(OWN, { check: 'off', health: 'unchecked', ...over }), gate: { open: false, reason: 'closing' }, ...(closeWhy ? { closeWhy } : {}) })
/** @param {string} [closeWhy] @param {object} [over] @returns {any} */
const unclosed = (closeWhy, over = {}) => ({ ...closing(closeWhy, over), gate: { open: false, reason: 'close-failed' } })
const EVERY = [...new Set([...REASONS, ...WAITING, 'rerouted', 'preview', 'closing', 'close-failed', 'container-gone', 'container-held', 'container-freed', 'container-direct', 'no-exit-since-reset'])]

test('a blocked page whose container is on Force direct loads by itself only where Bulkhead was still starting', () => {
  const st = (over = {}) => ({ ready: true, containers: { a: FORCED }, ...over })
  const press = { next: 'stop', show: 'container-direct' }
  for (const reason of EVERY) {
    for (const [shown, moved] of /** @type {[string, boolean][]} */ ([[reason, false], ['proxy-down', true], ['rerouted', true], ['closing', true]])) {
      const at = `${reason} ${shown} ${moved}`
      const own = reason === 'not-ready' ? { next: 'go', show: '' } : reason === 'rerouted' ? { next: 'back', show: '' } : press
      assert.deepEqual(blockedNext(reason, st(), 'a', false, 7, shown, moved), own, at)
      // it has seen an exit here, so loading without one is up to a press
      assert.deepEqual(blockedNext(reason, st(), 'a', true, 7, shown, moved), press, at)
      assert.deepEqual(blockedNext(reason, st({ wasReset: true }), 'a', false, 7, shown, moved), reason === 'rerouted' ? own : press, at)
      for (const managed of [true, false]) {
        const held = st({ reroutedTabs: { 7: { id: 'a' } } })
        assert.deepEqual(blockedNext(reason, held, 'a', managed, 7, shown, moved), { next: 'wait', show: 'rerouted' }, at)
        assert.equal(blockedNext(reason, st({ reroutedTabs: { 8: { id: 'a' } } }), 'a', managed, 7, shown, moved).show === 'rerouted', false, at)
        // only the gate's answer says that it is on
        for (const gate of [undefined, {}, { open: false, reason: 'no-proxy' }, { open: 'yes', reason: 'forced-direct' }]) {
          assert.equal(blockedNext(reason, { ready: true, containers: { a: { ...FORCED, gate } } }, 'a', managed, 7, shown, moved).next, 'wait', at)
        }
        assert.equal(blockedNext(reason, { ...st(), ready: false }, 'a', managed, 7, shown, moved).next, 'wait', at)
      }
    }
  }
})

test('a blocked page waits while its row is closing or could not be closed, whatever the exit\'s check says, and loads once the gate opens', () => {
  for (const [name, make] of /** @type {[string, (why?: string, over?: object) => any][]} */ ([['closing', closing], ['close-failed', unclosed]])) {
    for (const over of [{}, { health: 'pagesfail' }, { check: 'ipify', health: 'up', exitIp: '203.0.113.9' }, { check: 'ipify', health: 'unknown' }, { check: 'ipify', health: 'down' }, { check: 'ipify', health: 'taken' }]) {
      const st = { ready: true, containers: { a: make(undefined, over) } }
      for (const reason of EVERY) {
        for (const managed of [true, false]) assert.deepEqual(blockedNext(reason, st, 'a', managed, 7, reason, false), { next: 'wait', show: name }, `${name} ${reason}`)
        assert.deepEqual(blockedNext(reason, st, 'a', true, 7, name, true), { next: 'wait', show: name }, `${name} ${reason}`)
      }
    }
    const open = { ready: true, containers: { a: view(OWN, { check: 'off', health: 'unchecked' }) } }
    assert.deepEqual(blockedNext(name, open, 'a', true, 7, name, false), { next: 'go', show: '' })
    assert.deepEqual(blockedNext('proxy-down', open, 'a', true, 7, name, true), { next: 'go', show: '' })
    assert.deepEqual(blockedNext(name, { ...open, reroutedTabs: { 7: { id: 'a' } } }, 'a', true, 7, name, false), { next: 'wait', show: 'rerouted' })
    // its exit failed the check meanwhile, or was taken off
    assert.deepEqual(blockedNext(name, { ready: true, containers: { a: seen('down') } }, 'a', true, 7, name, false), { next: 'wait', show: 'proxy-down' })
    assert.deepEqual(blockedNext(name, { ready: true, containers: {} }, 'a', true, 7, name, false), { next: 'stop', show: '' })
    assert.equal(knownReason(name), true)
  }
  assert.equal(knownReason('container-direct'), false)
})

test('a row that is closing or could not be closed says so in the pill and the badge, and offers another try whatever its check is', () => {
  const at = (/** @type {any} */ c, x = {}) => status(c, { now: NOW, ...x })
  const said = (/** @type {any} */ c, x = {}) => {
    const st = at(c, x)
    return [st.pill, st.look, st.badge.text, st.warn, st.retry, st.badge.title]
  }
  const CLOSES = 'Closing old connections. A tab opens and closes by itself.'
  for (const over of [{}, { check: 'ipify', health: 'up', exitIp: '203.0.113.9' }, { check: 'ipify', health: 'down' }, { check: 'ipify', health: 'unknown' }]) {
    for (const base of [closing(undefined, over), { ...closing(undefined, over), closeWhy: 'later' }]) {
      assert.deepEqual(said(base), ['Blocked: switching', 'unknown', '?', true, '', `Blocked: switching. ${CLOSES}`])
    }
    const waits = (/** @type {string} */ kind) => `Waiting for a ${kind} window. Open one and the rest happens by itself.`
    assert.deepEqual(said(closing('window', over)), ['Blocked: switching', 'unknown', '?', true, '', `Blocked: switching. ${waits('normal')}`])
    assert.equal(said(closing('window', over), { priv: true })[5], `Blocked: switching. ${waits('private')}`)
    for (const [why, retry, short] of /** @type {[string, string, RegExp][]} */ ([
      ['failed', 'Try again', /^Bulkhead could not finish closing old connections\. Press Try again, restart Firefox or remove the exit\.$/],
      ['closed', 'Try again', /^The tab was closed too early, by you or another extension\. Press Try again, or restart Firefox\.$/],
      ['tabs-off', 'Try again', /^Container Tabs are off in Firefox, so Bulkhead cannot open its tab\. Turn them on, then press Try again\.$/],
      ['isolation', '', /^First-party isolation was on in Firefox, so Bulkhead cannot finish switching\. Restart Firefox, or remove the exit\.$/],
      ['unread', '', /^Bulkhead could not find out whether first-party isolation is on in Firefox, so it cannot finish switching\. Restart Firefox, or remove the exit\.$/]
    ])) {
      const st = at(unclosed(why, over))
      assert.deepEqual([st.pill, st.look, st.badge.text, st.warn, st.retry, st.reason], ['Blocked: switching failed', 'down', '!', false, retry, 'close-failed'], why)
      assert.match(st.short, short)
      assert.equal(st.badge.title, `Blocked: switching failed. ${st.short}`)
      assert.equal(st.note.includes('Try again'), retry !== '', why)
    }
    for (const odd of [undefined, 'window', 'later', 'constructor', '__proto__']) assert.deepEqual(at(unclosed(odd, over)), at(unclosed('failed', over)), String(odd))
  }
})

test('Force direct reads not protected with an arrow on the badge, and blocked once another proxy takes the tab', () => {
  const st = status(FORCED, { now: NOW })
  assert.deepEqual([st.pill, st.reason, st.badge, st.warn, st.retry, st.ip], ['Not protected: direct', '', { text: '\u2192', title: 'Not protected: direct, no proxy is used here' }, false, '', ''])
  const taken = status(FORCED, { now: NOW, takeover: { via: '192.0.2.1:8080' } })
  assert.deepEqual([taken.pill, taken.look, taken.badge], [REROUTED_PILL, 'down', { text: '!', title: `Blocked: ${rerouteText('192.0.2.1:8080')}` }])
  for (const gate of [undefined, { open: false, reason: 'no-proxy' }]) assert.match(status({ ...FORCED, gate }, { now: NOW }).pill, /^Blocked: /)
})

test('the blocked page of a container on Force direct offers its press, and one that waits for the closing another try where that can help', () => {
  const at = (/** @type {string} */ reason, /** @type {any} */ c, x = {}) => blockedWords(reason, c, { container: true, ...x })
  const direct = at('container-direct', FORCED)
  assert.deepEqual([direct.label, direct.advice, direct.retry, direct.load, direct.amber, direct.gone, direct.circuit],
    ['Force direct is on', 'This container is now on Force direct. Press Load without an exit to open the page over your ordinary connection.', '', true, false, false, false])
  assert.equal(at('container-direct', FORCED, { target: false }).advice, 'This container is now on Force direct. Open the page again to load it over your ordinary connection.')
  assert.deepEqual(blockedExit(FORCED, undefined, { container: true, ready: true, damaged: '' }), { provider: '', lead: '', text: 'Force direct' })

  const runs = at('closing', closing())
  assert.deepEqual([runs.label, runs.advice, runs.retry, runs.load, runs.amber], ['Switching', 'Nothing to do. The page loads by itself in a few seconds. Bulkhead is closing connections opened here before an exit was set.', 'Re-check and retry', false, true])
  assert.match(at('closing', closing('window')).advice, /^Waiting for a normal window\. /)
  assert.match(at('closing', closing('window'), { priv: true }).advice, /^Waiting for a private window\. /)
  // the word in the address says nothing of a row that is past it
  assert.equal(at('closing', view(RELAY, { health: 'down' })).advice, runs.advice)
  assert.equal(at('closing', undefined).advice, runs.advice)

  const AGAIN = /Try again opens a tab here once more, and it closes by itself\.$/
  for (const why of ['failed', 'closed', 'tabs-off', undefined, 'later']) {
    const w = at('close-failed', unclosed(why))
    assert.deepEqual([w.label, w.retry, w.load, w.amber], ['Switching failed', 'Try again', false, false], String(why))
    assert.match(w.advice, AGAIN)
    assert.ok(w.advice.startsWith(status(unclosed(why), { now: NOW }).note), w.advice)
  }
  const stuck = at('close-failed', unclosed('isolation'))
  assert.deepEqual([stuck.retry, AGAIN.test(stuck.advice), stuck.advice.startsWith('First-party isolation was on in Firefox')], ['', false, true])
  assert.equal(at('close-failed', undefined).retry, 'Try again')
  const unread = at('close-failed', unclosed('unread'))
  assert.deepEqual([unread.retry, unread.advice], ['', 'Bulkhead could not find out whether first-party isolation is on in Firefox, so it cannot finish switching. Restart Firefox, or remove the exit.'])
  for (const w of [direct, runs, stuck, unread]) assert.doesNotMatch(w.advice, /undefined|null|[\u2013\u2014]/)
})

const fmt = require('../../src/ui/fmt.js')
const { BOUNCE_MS } = fmt
const BARE_WORDS = 'a proxy if Firefox or another extension sets one, and otherwise your ordinary connection (the Mullvad app if it is connected, your internet provider if no VPN is)'
const EXIT_UP = view(OWN, { check: 'off', health: 'unchecked' })

test('a press that needs its guard stands only as the first click of a marked control that says since when it is there', () => {
  const press = { trusted: true, kind: 'takes', detail: 1, at: 1000, now: 5000 }
  assert.equal(fmt.mayPress(press), true)
  assert.equal(fmt.mayPress({ ...press, detail: 0, now: 1000 }), true, 'the keyboard')
  assert.equal(fmt.mayPress({ ...press, now: 1000 + BOUNCE_MS }), true)
  for (const bad of [
    { trusted: false }, { trusted: undefined }, { kind: 'acts' }, { kind: 'on' }, { kind: '' }, { kind: undefined },
    { detail: 2 }, { now: 1000 + BOUNCE_MS - 1 }, { now: 900 },
    { at: undefined }, { at: null }, { at: NaN }, { at: Infinity }, { at: '1000' }
  ]) assert.equal(fmt.mayPress(/** @type {any} */ ({ ...press, ...bad })), false, JSON.stringify(bad))
  assert.equal(fmt.mayPress(/** @type {any} */ ({ ...press, detail: 0, at: undefined })), false)
})

test('the question before Force direct comes for everything but a container with no exit, and "Do not show again" silences it', () => {
  for (const word of ['closed', 'unreadable', OWN.host, RELAY.host, TOR.host]) {
    assert.equal(fmt.asksDirect(word, false), true, word)
    assert.equal(fmt.asksDirect(word, undefined), true, word)
    assert.equal(fmt.asksDirect(word, true), false, word)
  }
  for (const ticked of [true, false]) assert.equal(fmt.asksDirect('none', ticked), false)
})

test('the word a page sends for a row is the one for what it shows there', () => {
  for (const [entry, closed, word] of /** @type {[any, boolean, string][]} */ ([
    [undefined, false, 'none'], [undefined, true, 'closed'], [view(RELAY), false, RELAY.host], [EXIT_UP, true, 'closed'],
    [FORCED, false, 'direct'], [{ provider: '', host: '', gate: { open: false, reason: 'no-proxy' } }, false, 'unreadable'],
    [{ provider: 'custom', gate: { open: false, reason: 'no-proxy' } }, false, 'unreadable']
  ])) assert.equal(fmt.wordFor(entry, closed), word)
})

test('Force direct is offered for listed containers alone, and for none whose number was given out twice', () => {
  const free = { made: [], unlisted: [] }
  assert.equal(fmt.mayDirect('firefox-container-5', free), true)
  for (const id of ['firefox-default', 'firefox-private', '', 'firefox-container-', 'firefox-container-5x']) assert.equal(fmt.mayDirect(id, free), false, id)
  assert.equal(fmt.mayDirect('firefox-container-5', { made: ['firefox-container-5'], unlisted: [] }), false)
  assert.equal(fmt.mayDirect('firefox-container-5', { made: [], unlisted: ['firefox-container-5'] }), false)
  assert.deepEqual(providerRows({ torEnabled: true, mullvadDown: false, listFailed: false, torMissing: false, direct: true }).at(-1), { id: 'direct', name: 'Force direct', what: 'Skips any proxy that is set.', state: '', level: '' })
})

test('the warning before a first exit has words for a container, for No container and for private windows, and its button names the exit', () => {
  const at = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ exit, settings = false) => fmt.closeWords(id, name, exit, settings)
  assert.deepEqual(at('firefox-container-5', 'Shopping', 'ch-zrh-wg-006'), {
    group: 'Before Shopping uses ch-zrh-wg-006',
    lead: 'Bulkhead will open a tab in this container and close it again, and the container loads nothing for about four seconds.',
    text: 'This closes connections the container opened before it had an exit. If that fails, it stays blocked until you try again, remove the exit or restart Firefox. A page or download that is still loading finishes without the exit.',
    go: 'Use ch-zrh-wg-006',
    stay: 'Cancel'
  })
  const none = at('firefox-default', 'No container', 'the Mullvad tunnel exit')
  assert.equal(none.lead, 'Bulkhead will open a tab outside containers and close it again, and nothing loads there for about four seconds.')
  assert.equal(none.text, 'This closes connections opened there before an exit was set. If that fails, tabs there stay blocked until you try again, remove the exit or restart Firefox. A page or download that is still loading finishes without the exit.')
  assert.equal(none.go, 'Use the Mullvad tunnel exit')
  const priv = at('firefox-private', 'Private windows', 'x')
  assert.equal(priv.lead, 'Bulkhead will open a private tab and close it again, and private windows load nothing for about four seconds.')
  assert.equal(at('firefox-private', 'Private windows', 'x', true).lead, 'Bulkhead will open a private tab and close it again, now or when you next open a private window. Private windows then load nothing for about four seconds.')
  assert.equal(priv.text, 'This closes connections they opened before they had an exit. If that fails, they stay blocked until you try again, remove the exit or restart Firefox. A page or download that is still loading finishes without the exit.')
  for (const id of ['firefox-container-5', 'firefox-default']) assert.deepEqual(at(id, 'x', 'y', true), at(id, 'x', 'y'), id)
})

test('a row that switches has no button to check again, and a failed one says what another try does wherever it offers one', () => {
  for (const c of [closing(), closing('window')]) assert.deepEqual([fmt.canRetry(c), fmt.closingMore(c)], [false, ''])
  const again = 'Try again opens a tab here once more, and it closes by itself.'
  for (const why of ['isolation', 'unread']) assert.deepEqual([fmt.canRetry(unclosed(why)), fmt.closingMore(unclosed(why))], [false, ''], why)
  for (const why of ['closed', 'tabs-off']) assert.deepEqual([fmt.canRetry(unclosed(why)), fmt.closingMore(unclosed(why))], [true, again], why)
  for (const why of ['failed', undefined, 'later']) assert.deepEqual([fmt.canRetry(unclosed(why)), fmt.closingMore(unclosed(why))], [true, `If another extension also sets a proxy here, turn that off first. ${again}`], String(why))
  for (const c of [EXIT_UP, view(RELAY, { health: 'down' }), FORCED]) assert.deepEqual([fmt.canRetry(c), fmt.closingMore(c)], [true, ''])
  assert.ok(blockedWords('close-failed', unclosed('failed'), { container: true }).advice.endsWith(` ${fmt.closingMore(unclosed('failed'))}`))
})

test('a row whose number was given out twice is not told to remove its exit, which would be refused', () => {
  for (const why of ['isolation', 'unread', 'failed', undefined]) {
    const st = status(unclosed(why), { now: NOW, made: true })
    assert.doesNotMatch(`${st.short} ${st.note} ${st.badge.title}`, /remove/)
    const free = status(unclosed(why), { now: NOW })
    for (const text of [free.short, free.note, free.badge.title]) assert.match(text, / or remove the exit\.$/)
  }
  const failed = status(unclosed('failed'), { now: NOW, made: true })
  assert.deepEqual([failed.short, failed.note], ['Bulkhead could not finish closing old connections. Press Try again, or restart Firefox.', 'Bulkhead could not finish closing connections opened here before an exit was set. Press Try again. If this stays blocked, restart Firefox.'])
  assert.equal(status(unclosed('unread'), { now: NOW, made: true }).short, 'Bulkhead could not find out whether first-party isolation is on in Firefox, so it cannot finish switching. Restart Firefox.')
  for (const kind of ['normal', 'private']) {
    const st = status(closing('window'), { now: NOW, priv: kind === 'private' })
    assert.deepEqual([st.short, st.note], [`Waiting for a ${kind} window. Open one and the rest happens by itself.`, `Waiting for a ${kind} window. Open one and the rest happens by itself. Bulkhead needs it for the tab that closes old connections.`])
    assert.deepEqual(status(closing('window'), { now: NOW, priv: kind === 'private', made: true }), st)
  }
  assert.equal(status(unclosed('isolation'), { now: NOW, made: true }).short, 'First-party isolation was on in Firefox, so Bulkhead cannot finish switching. Restart Firefox.')
  assert.deepEqual(status(unclosed('closed'), { now: NOW, made: true }), status(unclosed('closed'), { now: NOW }))
})

test('what is spoken of a row that switches, that waits, that failed, and of Force direct', () => {
  const say = (/** @type {any} */ c, x = {}) => liveLine('Shopping', c, status(c, { now: NOW, ...x }), '')
  assert.equal(say(closing()), 'Shopping: exit set, ssh box. Blocked for a few seconds while old connections are closed.')
  assert.equal(say(closing('window'), { priv: true }), 'Shopping: exit set, ssh box. Blocked. Waiting for a private window. Open one and the rest happens by itself.')
  assert.equal(say(unclosed('closed')), 'Shopping: still blocked. The tab was closed too early, by you or another extension. Press Try again, or restart Firefox.')
  assert.equal(say(FORCED), 'Shopping: not protected, direct. Force direct is on and no proxy is used.')
  assert.equal(say(FORCED, { takeover: { via: '192.0.2.1:8080' } }), 'Shopping: blocked, another proxy tried to take this tab\'s traffic.')
  // for a moment the row has no exit to name yet
  assert.equal(say({ ...closing(), provider: '', host: '' }), 'Shopping: exit set. Blocked for a few seconds while old connections are closed.')
})

test('a row with no exit follows Firefox, and one that Bulkhead keeps blocked is not said to', () => {
  const snap = { closed: ['a'], unlisted: ['b'] }
  assert.deepEqual(['a', 'b', 'c'].map(id => fmt.noExitName(id, snap)), ['Not set', 'Not set', 'Follow Firefox'])
  assert.equal(nowWords(undefined, 'Follow Firefox'), 'now: Follow Firefox')
  assert.equal(nowWords(undefined, 'Not set'), 'now: not set')
  assert.equal(nowWords(FORCED), 'now: Force direct')
  assert.equal(blockedExit(undefined, undefined, { container: true, ready: true, damaged: '', none: 'Follow Firefox' }).text, 'Follow Firefox')
})

test('the questions before Force direct and before no exit say what the container uses then', () => {
  assert.deepEqual(cookieWords('Personal', RELAY, 'Force direct'), {
    group: 'Move Personal off Mullvad?',
    lead: 'Personal is on Mullvad now.',
    text: ' On Force direct it uses your ordinary connection. It keeps its cookies unless your browser clears them, so a site you opened there may recognise the same session.',
    go: 'Move Personal to Force direct',
    stay: 'Stay on Mullvad'
  })
  assert.equal(cookieWords('A name that is far too long', TOR, 'Force direct').go, 'Move this container to Force direct')
  const odd = cookieWords('Personal', { ...RELAY, provider: '', host: '' }, 'Force direct')
  assert.deepEqual([odd.group, odd.lead, odd.go, odd.stay], ['Turn on Force direct for Personal?', 'Personal has an exit that Bulkhead cannot read.', 'Turn on Force direct', 'Keep blocked'])
  const held = fmt.directAllowWords('Travel')
  assert.deepEqual([held.group, held.go, held.stay], ['Turn on Force direct for Travel?', 'Turn on Force direct', 'Keep blocked'])
  assert.equal(held.text, 'On Force direct, Travel uses your ordinary connection (the Mullvad app if it is connected, your internet provider if no VPN is). So does any tab restored from the earlier container, and a site you opened there may recognise the same session if its cookies are still there.')
  assert.ok(allowWords('Travel').text.startsWith(`Without an exit, Travel uses ${BARE_WORDS}. So does any tab restored`))
  assert.ok(stopWords('firefox-container-1', 'Personal', RELAY, true).text.startsWith(`With no exit, Personal uses ${BARE_WORDS}. It keeps`))
})

test('every text about no exit covers a proxy in Firefox, the Mullvad app and no VPN at all', () => {
  assert.equal(noExitWords('firefox-container-3'), `This container has no exit. It uses ${BARE_WORDS}. Once it has an exit, Bulkhead blocks it if that exit fails.`)
  assert.equal(noExitWords('firefox-default'), `Tabs outside any container have no exit. They use ${BARE_WORDS}. Once they have an exit, Bulkhead blocks them if that exit fails.`)
  assert.equal(noExitWords('firefox-private'), `Private windows have no exit. They use ${BARE_WORDS}. Once they have an exit, Bulkhead blocks them if that exit fails.`)
  const legend = Object.fromEntries(LEGEND.map(e => [e.pill, e.text]))
  for (const text of [legend['Not protected'], fmt.STOP_TIP, fmt.DIRECT.offTip, DAMAGE.start.rows[1][1], DAMAGE.askText, DAMAGE.wasReset, blockedWords('no-exit-since-reset', undefined, { container: true }).advice]) assert.ok(text.includes(BARE_WORDS), text)
  assert.deepEqual(Object.keys(legend).slice(-4), ['Blocked: switching', 'Blocked: switching failed', 'Not protected', 'Not protected: direct'])
  assert.equal(LEGEND.at(-1)?.look, 'direct')
  for (const text of [...DAMAGE.start.rows, ...DAMAGE.running.rows].map(r => r[1]).filter(t => /Private windows/.test(t))) assert.match(text, /and Force direct where it is on\. This cannot be undone\./)
})

test('a blocked number that was on Force direct is told so, and one with earlier exits as well', () => {
  assert.equal(heldWords([], true), 'Bulkhead cannot tell this container from an earlier one that was on Force direct. It stays blocked until you choose.')
  assert.equal(heldWords(['gb-lon-wg-008'], true), 'Bulkhead cannot tell this container from earlier ones that used gb-lon-wg-008 or were on Force direct. It stays blocked until you choose.')
  assert.equal(HELD.popupDirect, 'Bulkhead cannot tell this container from an earlier one that was on Force direct, so it is blocked until you choose in Settings.')
  assert.equal(blockedWords('container-held', undefined, { container: true, heldDirect: true }).advice, 'Open Settings and choose what this container uses. Bulkhead cannot tell it from an earlier one that was on Force direct, so it is blocked until you choose.')
})

test('the blocked page speaks of no exit where another proxy took Force direct, and of no other try once the exit is gone', () => {
  const taken = blockedWords('rerouted', FORCED, { container: true, via: '192.0.2.44:8080' })
  assert.equal(taken.advice, 'Turn off the other proxy for this container, then press Try again. Another proxy, most likely another extension, took this request, and Force direct allows none, so Bulkhead stopped it. To use that proxy here, turn off Force direct. The other route: 192.0.2.44:8080.')
  for (const reason of ['closing', 'close-failed']) {
    const left = blockedWords(reason, undefined, { container: true, unset: true })
    assert.deepEqual([left.advice, left.retry], ['The exit was removed before Bulkhead finished switching. Open the page again to load it without an exit.', ''], reason)
  }
  assert.equal(blockedWords('proxy-down', undefined, { container: true, unset: true }).advice, blockedWords('proxy-down', undefined, { container: true }).advice)
})

test('a refused press for Force direct says which press it was, and why in words that stand alone', () => {
  assert.equal(failed('direct', undefined), 'Could not turn on Force direct. Try again.')
  assert.equal(failed('undirect', { ok: false, error: 'refused' }), 'Could not turn off Force direct. Try again.')
  assert.equal(failed('direct', { ok: false, error: 'bad assignment', code: 'row' }), 'Nothing was changed. Force direct is not available here.')
  assert.equal(failed('direct', { ok: false, code: 'made', error: MADE.refusal }), 'Nothing was changed. Restart Firefox, then turn on Force direct. This container was renamed, or Firefox has given out its number more than once.')
  assert.equal(failed('undirect', { ok: false, code: 'made', error: MADE.refusal }), MADE.refusal)
  for (const what of /** @type {('direct' | 'undirect')[]} */ (['direct', 'undirect'])) {
    assert.equal(failed(what, { ok: false, code: 'gone', error: 'bad assignment' }), 'This container no longer exists.')
    assert.equal(failed(what, { ok: false, code: 'gone', error: 'bad assignment' }, true), 'This container no longer exists. Close this tab.')
    assert.equal(failed(what, { ok: false, code: 'changed', error: CHANGED }), CHANGED)
  }
})

test('the blocked page of a number given out twice does not name removing the exit, and says the rest as it does elsewhere', () => {
  const at = (/** @type {any} */ c, x = {}) => blockedWords('close-failed', c, { container: true, ...x })
  for (const why of ['failed', undefined, 'isolation', 'unread']) {
    assert.match(at(unclosed(why)).advice, / or remove the exit\./, String(why))
    const twice = at(unclosed(why), { made: true })
    assert.doesNotMatch(twice.advice, /remove/, String(why))
    assert.ok(twice.advice.startsWith(status(unclosed(why), { now: NOW, made: true }).note), twice.advice)
    assert.deepEqual({ ...twice, advice: '' }, { ...at(unclosed(why)), advice: '' })
  }
  for (const why of ['closed', 'tabs-off']) assert.deepEqual(at(unclosed(why), { made: true }), at(unclosed(why)), why)
})

test('the status legend draws a row that switches, and one that could not, with the look that row has', () => {
  for (const c of [closing(), unclosed('failed')]) {
    const st = status(c, { now: NOW })
    assert.deepEqual(LEGEND.filter(e => e.pill === st.pill).map(e => e.look), [st.look], st.pill)
  }
})
