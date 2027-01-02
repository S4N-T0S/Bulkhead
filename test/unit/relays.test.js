'use strict'
const test = require('node:test')
const assert = require('node:assert')
const {
  adaptPublic, fromCache, adaptNotices, searchRelays, groupByLocation, findRelay,
  alternativeFor, assignedElsewhere, offlineAssigned, mergeAssignments, isTunnelAddress, configKey, renamedTo
} = require('../../src/relays.js')
const { usableProxy, exitState } = require('../../src/decide.js')

function publicEntry (over = {}) {
  return {
    hostname: 'se-got-wg-001',
    country_code: 'SE',
    country_name: 'Sweden',
    city_code: 'got',
    city_name: 'Gothenburg',
    fqdn: 'se-got-wg-001.relays.mullvad.net',
    active: true,
    owned: true,
    provider: '31173',
    network_port_speed: 10,
    type: 'wireguard',
    status_messages: [],
    socks_name: 'se-got-wg-socks5-001.relays.mullvad.net',
    socks_port: 1080,
    daita: true,
    ...over
  }
}

test('adaptPublic maps the fields that matter', () => {
  const [r] = adaptPublic([publicEntry()])
  assert.deepEqual(r, {
    host: 'se-got-wg-001',
    socksName: 'se-got-wg-socks5-001.relays.mullvad.net',
    socksHost: 'se-got-wg-socks5-001',
    socksPort: 1080,
    cc: 'se',
    country: 'Sweden',
    city: 'Gothenburg',
    active: true,
    owned: true,
    speed: 10,
    messages: []
  })
})

test('adaptPublic keeps inactive relays but skips the unusable', () => {
  const out = adaptPublic([
    publicEntry(),
    publicEntry({ hostname: 'se-got-wg-002', socks_name: 'se-got-wg-socks5-002.relays.mullvad.net', active: false }),
    publicEntry({ hostname: 'se-got-ovpn-001', type: 'openvpn' }),
    publicEntry({ hostname: 'se-got-wg-003', socks_name: undefined }),
    publicEntry({ hostname: 'net<script>', socks_name: 'x.y' }),
    { unrelated: true }
  ])
  assert.deepEqual(out.map(r => [r.host, r.active]), [['se-got-wg-001', true], ['se-got-wg-002', false]])
})

test('adaptPublic normalises status messages in both observed shapes', () => {
  const [r] = adaptPublic([publicEntry({
    status_messages: ['maintenance tonight', { message: 'packet loss reported' }, { other: 'x' }]
  })])
  assert.deepEqual(r.messages, ['maintenance tonight', 'packet loss reported'])
})

test('adaptPublic rejects payloads that are not a usable list', () => {
  assert.throws(() => adaptPublic({ not: 'an array' }))
  assert.throws(() => adaptPublic([]))
  assert.throws(() => adaptPublic([publicEntry({ type: 'openvpn' })]))
})

const LIST = adaptPublic([
  publicEntry(),
  publicEntry({ hostname: 'se-got-wg-002', socks_name: 'se-got-wg-socks5-002.relays.mullvad.net', owned: false, daita: false, network_port_speed: 1 }),
  publicEntry({ hostname: 'se-sto-wg-001', socks_name: 'se-sto-wg-socks5-001.relays.mullvad.net', city_code: 'sto', city_name: 'Stockholm' }),
  publicEntry({ hostname: 'de-fra-wg-001', socks_name: 'de-fra-wg-socks5-001.relays.mullvad.net', country_code: 'DE', country_name: 'Germany', city_code: 'fra', city_name: 'Frankfurt', owned: false }),
  publicEntry({ hostname: 'de-fra-wg-002', socks_name: 'de-fra-wg-socks5-002.relays.mullvad.net', country_code: 'DE', country_name: 'Germany', city_code: 'fra', city_name: 'Frankfurt', active: false })
])

test('searchRelays matches country, city and hostname, active only', () => {
  assert.deepEqual(searchRelays(LIST, 'gothen').map(r => r.host), ['se-got-wg-001', 'se-got-wg-002'])
  assert.deepEqual(searchRelays(LIST, 'Germany').map(r => r.host), ['de-fra-wg-001'])
  assert.deepEqual(searchRelays(LIST, 'sto-wg').map(r => r.host), ['se-sto-wg-001'])
  assert.equal(searchRelays(LIST, '').length, 4)
  // de-fra-wg-002 matches but is inactive
  assert.deepEqual(searchRelays(LIST, 'frankfurt').map(r => r.host), ['de-fra-wg-001'])
})

test('searchRelays applies the owned filter', () => {
  assert.deepEqual(searchRelays(LIST, '', { ownedOnly: true }).map(r => r.host), ['se-got-wg-001', 'se-sto-wg-001'])
})

test('groupByLocation groups sorted relays by country then city', () => {
  const groups = groupByLocation(LIST)
  assert.deepEqual(groups.map(g => g.country), ['Germany', 'Sweden'])
  assert.deepEqual(groups[1].cities.map(c => c.city), ['Gothenburg', 'Stockholm'])
  assert.deepEqual(groups[1].cities[0].relays.map(r => r.host), ['se-got-wg-001', 'se-got-wg-002'])
})

test('alternativeFor prefers the same city, then the same country', () => {
  const gone = findRelay(LIST, 'se-got-wg-002')
  assert.equal(alternativeFor(LIST, gone).host, 'se-got-wg-001')
  const stockholm = findRelay(LIST, 'se-sto-wg-001')
  assert.equal(alternativeFor(LIST, stockholm).host, 'se-got-wg-001')
  const onlyDe = LIST.filter(r => r.cc === 'de')
  assert.equal(alternativeFor(onlyDe, findRelay(LIST, 'se-got-wg-001')), undefined)
})

test('offlineAssigned flags inactive and vanished assignments with a replacement', () => {
  const containers = {
    'firefox-container-1': { ip: '10.124.0.1', port: 1080, host: 'de-fra-wg-002', socksHost: 'de-fra-wg-socks5-002', city: 'Frankfurt', country: 'Germany', cc: 'de' },
    'firefox-container-2': { ip: '10.124.0.2', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001', city: 'Gothenburg', country: 'Sweden', cc: 'se' },
    'firefox-container-3': { ip: '10.124.0.3', port: 1080, host: 'us-nyc-wg-999', socksHost: 'us-nyc-wg-socks5-999', city: 'New York', country: 'USA', cc: 'us' },
    // the tunnel's own endpoint has no relay-list identity and no offline
    // state; it must never be flagged
    'firefox-default': { ip: '10.64.0.1', port: 1080, host: 'mullvad-direct', socksHost: '', city: '', country: '', cc: '' }
  }
  const out = offlineAssigned(containers, LIST)
  assert.deepEqual(out.map(o => o.host), ['de-fra-wg-002', 'us-nyc-wg-999'])
  assert.equal(out[0].alternative.host, 'de-fra-wg-001')
  assert.equal(out[1].alternative, undefined)
  // inactive is Mullvad's word; absent says nothing about whether it answers
  assert.deepEqual(out.map(o => o.listed), [true, false])
})

test('mergeAssignments keeps health only where the proxy config is unchanged', () => {
  const prev = {
    a: { ip: '10.124.0.1', port: 1080, socksHost: 's-1', host: 'h-1', city: '', country: '', cc: '', health: 'up', healthAt: 5, exitIp: '1.2.3.4' },
    b: { ip: '10.124.0.2', port: 1080, socksHost: 's-2', host: 'h-2', city: '', country: '', cc: '', health: 'up' },
    gone: { ip: '10.124.0.9', port: 1080, socksHost: 's-9', host: 'h-9', city: '', country: '', cc: '', health: 'down' }
  }
  const next = {
    a: { ip: '10.124.0.1', port: 1080, socksHost: 's-1', host: 'h-1', city: '', country: '', cc: '' },
    b: { ip: '10.124.0.3', port: 1080, socksHost: 's-3', host: 'h-3', city: '', country: '', cc: '' },
    c: { ip: '10.124.0.4', port: 1080, socksHost: 's-4', host: 'h-4', city: '', country: '', cc: '' }
  }
  const { containers, stale } = mergeAssignments(prev, next)
  assert.equal(containers.a.health, 'up')
  assert.equal(containers.a.exitIp, '1.2.3.4')
  assert.equal(containers.b.health, 'unknown')
  assert.equal(containers.c.health, 'unknown')
  assert.ok(!('gone' in containers))
  assert.deepEqual(stale.sort(), ['b', 'c'])
})

test('isTunnelAddress accepts only Mullvad tunnel space', () => {
  // relays live in 10.124.x.x, the tunnel endpoint is 10.64.0.1
  for (const ip of ['10.124.0.1', '10.64.0.1', '10.64.0.0', '10.127.255.255']) {
    assert.equal(isTunnelAddress(ip), true, ip)
  }
  // the wider RFC 1918 ranges are what a hostile or captive LAN answers with
  for (const ip of ['192.168.1.1', '172.16.0.1', '172.31.255.255', '10.0.0.1', '10.63.255.255', '10.128.0.0']) {
    assert.equal(isTunnelAddress(ip), false, ip)
  }
  for (const ip of ['8.8.8.8', '10.0.0.256', 'fd00::1', '10.1.2', 'localhost', '']) {
    assert.equal(isTunnelAddress(ip), false, ip)
  }
})

test('renamedTo separates a renamed server from a real misroute', () => {
  const conf = {
    ip: '10.124.0.1',
    port: 1080,
    host: 'se-got-wg-009',
    socksHost: 'se-got-wg-socks5-009',
    city: 'Gothenburg',
    country: 'Sweden',
    cc: 'se'
  }
  // configured name gone, observed name present in the same city -> rename
  assert.equal(renamedTo(conf, 'se-got-wg-socks5-001', LIST).host, 'se-got-wg-001')

  // configured name still listed: traffic really did come out elsewhere
  const stillListed = { ...conf, host: 'se-got-wg-002', socksHost: 'se-got-wg-socks5-002' }
  assert.equal(renamedTo(stillListed, 'se-got-wg-socks5-001', LIST), undefined)

  // observed exit is in a different country -- never call that a rename
  assert.equal(renamedTo(conf, 'de-fra-wg-socks5-001', LIST), undefined)

  // observed exit is not in the list at all
  assert.equal(renamedTo(conf, 'xx-nowhere-wg-socks5-001', LIST), undefined)

  // an inactive replacement is not somewhere to send traffic
  const frankfurt = { ...conf, city: 'Frankfurt', cc: 'de', socksHost: 'de-fra-wg-socks5-009', host: 'de-fra-wg-009' }
  assert.equal(renamedTo(frankfurt, 'de-fra-wg-socks5-002', LIST), undefined)

  assert.equal(renamedTo(conf, '', LIST), undefined)
  assert.equal(renamedTo(conf, 'se-got-wg-socks5-001', []), undefined)
})

test('configKey distinguishes the things a probe verdict depends on', () => {
  const base = { ip: '10.124.0.1', port: 1080, socksHost: 'se-got-wg-socks5-001', host: 'se-got-wg-001' }
  assert.equal(configKey(base), configKey({ ...base, city: 'elsewhere' }))
  assert.notEqual(configKey(base), configKey({ ...base, ip: '10.124.0.2' }))
  assert.notEqual(configKey(base), configKey({ ...base, port: 1081 }))
  assert.notEqual(configKey(base), configKey({ ...base, socksHost: 'de-fra-wg-socks5-001' }))
  // the pair mergeAssignments singles out: a custom exit at the tunnel
  // endpoint's address is the same ip:port as mullvad-direct under
  // different rules, and one's verdict must not answer for the other
  assert.notEqual(configKey(base), configKey({ ...base, host: 'custom:abc' }))
  assert.notEqual(configKey({ ...base, host: 'x' }), configKey({ ...base, host: 'x', custom: true }))
  assert.notEqual(configKey(base), configKey({ ...base, username: 'u' }))
  assert.notEqual(configKey({ ...base, username: 'u' }), configKey({ ...base, username: 'u', password: 'p' }))
  assert.equal(configKey(undefined), '')
})

test('configKey names the whole config, so no two can share a key', () => {
  const base = { provider: 'custom', check: 'own', own: { url: 'https://check.example/ip', rule: 'json', field: 'ip' }, ip: '203.0.113.5', port: 1080, socksHost: '', host: 'custom:ab12cd34ef56', custom: true }
  const differs = over => assert.notEqual(configKey(base), configKey({ ...base, ...over }), JSON.stringify(over))
  differs({ provider: 'mullvad' })
  differs({ provider: 'tor' })
  differs({ provider: undefined })
  differs({ check: 'mullvad' })
  differs({ check: 'off' })
  differs({ check: undefined })
  differs({ own: { ...base.own, url: 'https://check.example/ip2' } })
  differs({ own: { ...base.own, rule: 'ip' } })
  differs({ own: { ...base.own, field: 'origin' } })
  differs({ own: undefined })
  assert.equal(configKey(base), configKey({ ...base, label: 'ssh box', health: 'up', healthAt: 5, exitIp: '198.51.100.7', city: 'x' }))
  const pairs = [
    [{ socksHost: 'a', host: 'b:c' }, { socksHost: 'a:b', host: 'c' }],
    [{ username: 'a:b', password: 'c' }, { username: 'a', password: 'b:c' }],
    [{ ip: 'h:1', port: 2 }, { ip: 'h', port: '1:2' }],
    [{ own: { url: 'https://a/', rule: 'ip', field: 'x","y' } }, { own: { url: 'https://a/', rule: 'ip","x', field: 'y' } }],
    [{ check: 'own', own: { url: 'https://a/?b=1', rule: 'ip', field: '' } }, { check: 'own,https://a/?b=1', own: undefined }],
    [{ provider: 'custom', check: 'mullvad' }, { provider: 'custom,mullvad', check: '' }]
  ]
  for (const sep of [':', ',', '|', '/', ' ', '\n', '\u0000', '"', '\\', '","', '']) {
    pairs.push([{ socksHost: `a${sep}b`, host: 'c' }, { socksHost: 'a', host: `b${sep}c` }])
    pairs.push([{ username: `a${sep}b`, password: 'c' }, { username: 'a', password: `b${sep}c` }])
    pairs.push([{ check: `own${sep}x`, own: undefined, ip: 'y' }, { check: 'own', own: undefined, ip: `x${sep}y` }])
  }
  for (const [one, other] of pairs) {
    assert.notEqual(configKey({ ...base, ...one }), configKey({ ...base, ...other }), JSON.stringify([one, other]))
  }
})

test('mergeAssignments drops the verdict when the check changes, and takes no health from storage', () => {
  const exit = { provider: 'custom', ip: '203.0.113.5', port: 1080, socksHost: '', host: 'custom:ab12cd34ef56', custom: true, city: '', country: '', cc: '' }
  const starting = c => c.check === 'off' ? 'unchecked' : 'unknown'
  const prev = {
    a: { ...exit, check: 'mullvad', health: 'up', healthAt: 5, exitIp: '198.51.100.7' },
    b: { ...exit, check: 'mullvad', health: 'up' },
    c: { ...exit, check: 'own', own: { url: 'https://check.example/', rule: 'ip', field: '' }, health: 'up' },
    d: { ...exit, check: 'off', health: 'pagesfail' },
    e: { ...exit, provider: 'mullvad', check: 'mullvad', health: 'up' }
  }
  const next = {
    a: { ...exit, check: 'mullvad', health: 'down' },
    b: { ...exit, check: 'off', health: 'up' },
    c: { ...exit, check: 'own', own: { url: 'https://check.example/', rule: '2xx', field: '' }, health: 'up' },
    d: { ...exit, check: 'off', health: 'unchecked' },
    e: { ...exit, provider: 'custom', check: 'mullvad', health: 'up' },
    f: { ...exit, check: 'off', health: 'up' },
    g: { ...exit, check: 'reach', health: 'reachable' }
  }
  const { containers, stale } = mergeAssignments(prev, next, starting)
  assert.equal(containers.a.health, 'up')
  assert.equal(containers.a.exitIp, '198.51.100.7')
  assert.equal(containers.b.health, 'unchecked')
  assert.equal(containers.c.health, 'unknown')
  assert.equal(containers.d.health, 'pagesfail')
  assert.equal(containers.e.health, 'unknown')
  assert.equal(containers.f.health, 'unchecked')
  assert.equal(containers.g.health, 'unknown')
  assert.deepEqual(stale.sort(), ['b', 'c', 'e', 'f', 'g'])
  const bare = mergeAssignments({}, next)
  for (const id of Object.keys(next)) assert.equal(bare.containers[id].health, 'unknown', id)
})

test('mergeAssignments takes nothing a verdict leaves behind from storage', () => {
  const exit = { provider: 'custom', check: 'mullvad', ip: '203.0.113.5', port: 1080, socksHost: '', host: 'custom:ab12cd34ef56', custom: true, city: '', country: '', cc: '' }
  const left = { health: 'up', healthDetail: 'a check that never ran', healthAt: 1700000000000, exitIp: '198.51.100.7' }
  for (const prev of [{}, { a: { ...exit, port: 1081, ...left } }]) {
    const { containers } = mergeAssignments(prev, { a: { ...exit, ...left } })
    assert.deepEqual(containers.a, { ...exit, health: 'unknown' })
  }
  const found = { health: 'down', healthDetail: 'NS_ERROR_PROXY_CONNECTION_REFUSED', healthAt: 5, exitIp: '' }
  assert.deepEqual(mergeAssignments({ a: { ...exit, ...found } }, { a: { ...exit, ...left } }).containers.a, { ...exit, ...found })
  assert.deepEqual(mergeAssignments({ a: { ...exit, health: 'unknown' } }, { a: { ...exit, ...left } }).containers.a,
    { ...exit, health: 'unknown', healthDetail: undefined, healthAt: undefined, exitIp: undefined })
})

test('mergeAssignments keeps an entry that is no config as one that cannot be routed', () => {
  const next = { a: 'x', b: 7, c: null, d: true, e: [], f: '', g: 0 }
  for (const prev of [{}, { a: { provider: 'mullvad', check: 'mullvad', ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 's', health: 'up' } }]) {
    const { containers } = mergeAssignments(prev, next, () => 'unchecked')
    assert.deepEqual(Object.keys(containers).sort(), Object.keys(next).sort())
    for (const id of Object.keys(next)) {
      assert.equal(usableProxy(containers[id]), false, id)
      assert.deepEqual(exitState(containers[id]), { open: false, reason: 'no-proxy' }, id)
    }
  }
})

test('adaptPublic refuses ports that cannot become a valid ProxyInfo', () => {
  // an out-of-range port makes proxy.onRequest throw inside Firefox, and
  // Firefox answers an invalid ProxyInfo with a direct connection
  for (const bad of [0, -1, 70000, 1.5, '1080', null]) {
    const [r] = adaptPublic([publicEntry({ socks_port: bad })])
    assert.equal(r.socksPort, 1080, String(bad))
  }
  const [ok] = adaptPublic([publicEntry({ socks_port: 1081 })])
  assert.equal(ok.socksPort, 1081)
})

test('mergeAssignments treats credentials as config', () => {
  const a = { ip: '127.0.0.1', port: 1080, socksHost: '', host: 'custom:x', city: '', country: '', cc: '', username: 'u', password: 'p', health: 'up' }
  const same = mergeAssignments({ c1: a }, { c1: { ...a } })
  assert.equal(same.containers.c1.health, 'up')
  const { containers, stale } = mergeAssignments({ c1: a }, { c1: { ...a, password: 'q' } })
  assert.equal(containers.c1.health, 'unknown')
  assert.deepEqual(stale, ['c1'])
})

test('alternativeFor skips servers that are taken', () => {
  const gone = findRelay(LIST, 'se-got-wg-002')
  assert.equal(alternativeFor(LIST, gone, new Set(['se-got-wg-001'])).host, 'se-sto-wg-001')
  assert.equal(alternativeFor(LIST, gone, new Set(['se-got-wg-001', 'se-sto-wg-001'])), undefined)
})

test('offlineAssigned never suggests a server another context already uses', () => {
  const got = { ip: '10.124.0.1', port: 1080, socksHost: 'x', city: 'Gothenburg', country: 'Sweden', cc: 'se' }
  const containers = {
    'firefox-container-1': { ...got, host: 'se-got-wg-009' },
    'firefox-container-2': { ...got, host: 'se-got-wg-001' }
  }
  const [o] = offlineAssigned(containers, LIST)
  assert.equal(o.cookieStoreId, 'firefox-container-1')
  assert.equal(o.alternative.host, 'se-got-wg-002')

  // the only same-country server is in use: no suggestion rather than a shared exit
  const fra = { ip: '10.124.0.1', port: 1080, socksHost: 'x', city: 'Frankfurt', country: 'Germany', cc: 'de' }
  const [only] = offlineAssigned({
    'firefox-container-1': { ...fra, host: 'de-fra-wg-002' },
    'firefox-container-2': { ...fra, host: 'de-fra-wg-001' }
  }, LIST)
  assert.equal(only.host, 'de-fra-wg-002')
  assert.equal(only.alternative, undefined)
})

test('offlineAssigned gives two offline containers different suggestions, in one city or on one lost server', () => {
  const got = { ip: '10.124.0.1', port: 1080, socksHost: 'x', city: 'Gothenburg', country: 'Sweden', cc: 'se' }
  const out = offlineAssigned({
    'firefox-container-1': { ...got, host: 'se-got-wg-008' },
    'firefox-container-2': { ...got, host: 'se-got-wg-009' }
  }, LIST)
  assert.deepEqual(out.map(o => o.alternative.host), ['se-got-wg-001', 'se-got-wg-002'])
  const same = offlineAssigned({
    'firefox-container-1': { ...got, host: 'se-got-wg-009' },
    'firefox-container-2': { ...got, host: 'se-got-wg-009' }
  }, LIST)
  assert.deepEqual(same.map(o => o.alternative.host), ['se-got-wg-001', 'se-got-wg-002'])
})

test('assignedElsewhere maps hosts to the other contexts using them', () => {
  const base = { ip: '10.124.0.1', port: 1080, socksHost: 'x', city: '', country: '', cc: '' }
  const containers = {
    a: { ...base, host: 'se-got-wg-001' },
    b: { ...base, host: 'se-got-wg-001' },
    c: { ...base, host: 'de-fra-wg-001' },
    d: { ...base, host: 'custom:abc', socksHost: '', custom: true },
    // shared by design, so never reported
    e: { ...base, host: 'mullvad-direct', socksHost: '' }
  }
  assert.deepEqual([...assignedElsewhere(containers)], [
    ['se-got-wg-001', ['a', 'b']],
    ['de-fra-wg-001', ['c']],
    ['custom:abc', ['d']]
  ])
  assert.deepEqual([...assignedElsewhere(containers, 'a')], [
    ['se-got-wg-001', ['b']],
    ['de-fra-wg-001', ['c']],
    ['custom:abc', ['d']]
  ])
  assert.equal(assignedElsewhere({}).size, 0)
})

test('assignedElsewhere skips entries without a host and tolerates an unknown except id', () => {
  const base = { ip: '10.124.0.1', port: 1080, socksHost: 'x', city: '', country: '', cc: '' }
  const containers = { a: { ...base, host: 'se-got-wg-001' }, b: { ...base, host: '' }, c: null }
  assert.deepEqual([...assignedElsewhere(containers, 'not-a-key')], [['se-got-wg-001', ['a']]])
})

test('fromCache takes back exactly what was cached and nothing looser', () => {
  assert.deepEqual(fromCache(LIST), LIST)
  // the cache holds the canonical shape, which the raw adapter cannot read
  assert.throws(() => adaptPublic(LIST))
  assert.throws(() => fromCache([publicEntry()]))
  assert.throws(() => fromCache('nope'))
  assert.deepEqual(fromCache([...LIST, null, { host: 'net<script>' }, { ...LIST[0], socksHost: 'bad' }, { ...LIST[0], socksName: '' }]), LIST)
})

function pageData (messages) {
  const data = [{ locale: 1, me: -1, settings: -1, metadata: -1, statusMessages: 2 }, 'en', []]
  for (const [text, area] of messages) {
    data[2].push(data.length)
    data.push({ text: data.length + 1, display_area: data.length + 2 }, text, area)
  }
  return { type: 'data', nodes: [null, { type: 'data', data, uses: { route: 1 } }, { type: 'data', data: [{ os: 1 }, 'windows'], uses: {} }] }
}

test('adaptNotices reads payloads captured from mullvad.net', () => {
  const home = JSON.parse('{"type":"data","nodes":[null,{"type":"data","data":[{"locale":1,"me":-1,"settings":-1,"metadata":-1,"statusMessages":2},"en",[3],{"text":4,"display_area":5},"Relays are being upgraded, it should be roughly 15 minutes of downtime per server.","SERVERS"],"uses":{"route":1}},{"type":"data","data":[{"os":1},"windows"],"uses":{}}]}')
  assert.deepEqual(adaptNotices(home), ['Relays are being upgraded, it should be roughly 15 minutes of downtime per server.'])
  const skipped = JSON.parse('{"type":"data","nodes":[{"type":"skip"},{"type":"data","data":[{"locale":1,"me":-1,"settings":-1,"metadata":-1,"statusMessages":2},"en",[3],{"text":4,"display_area":5},"Upgrading.","SERVERS"],"uses":{"route":1}},{"type":"skip"},{"type":"skip"}]}')
  assert.deepEqual(adaptNotices(skipped), ['Upgrading.'])
  const later = pageData([['Upgrading.', 'SERVERS']])
  later.nodes.reverse()
  assert.deepEqual(adaptNotices(later), ['Upgrading.'])
})

test('adaptNotices keeps EVERYWHERE and SERVERS only', () => {
  assert.deepEqual(adaptNotices(pageData([
    ['For everyone.', 'EVERYWHERE'],
    ['Card payments are down.', 'PAYMENT'],
    ['For the servers page.', 'SERVERS'],
    ['An area added later.', 'BLOG']
  ])), ['For everyone.', 'For the servers page.'])
})

test('adaptNotices returns [] for no message, throws on a broken route', () => {
  assert.deepEqual(adaptNotices(pageData([])), [])
  const none = pageData([])
  none.nodes[1].data[0].statusMessages = -1
  assert.deepEqual(adaptNotices(none), [])
  for (const bad of [
    null,
    'nope',
    [],
    {},
    { type: 'redirect', location: '/en/' },
    { type: 'data', nodes: 'x' },
    { type: 'data', nodes: [] },
    { type: 'data', nodes: [null, { type: 'skip' }] },
    { type: 'data', nodes: [{ type: 'data', data: [{ os: 1 }, 'windows'] }] }
  ]) assert.throws(() => adaptNotices(bad), /notices/, JSON.stringify(bad))
})

test('adaptNotices throws on bad indexes and values', () => {
  const drift = (fn) => {
    const p = pageData([['Upgrading.', 'SERVERS']])
    fn(p.nodes[1].data)
    return p
  }
  for (const fn of [
    (d) => { d[0].statusMessages = 99 },
    (d) => { d[0].statusMessages = -2 },
    (d) => { d[0].statusMessages = 1.5 },
    (d) => { d[0].statusMessages = '2' },
    (d) => { d[0].statusMessages = 1 },
    (d) => { d[2] = [99] },
    (d) => { d[2] = [1] },
    (d) => { d[2] = [null] },
    (d) => { d[3].text = 2 },
    (d) => { d[3].text = -1 },
    (d) => { d[3].display_area = 0 },
    (d) => { delete d[3].text },
    (d) => { d[4] = { nested: true } }
  ]) assert.throws(() => adaptNotices(drift(fn)), /notices/, fn.toString())
})

test('adaptNotices trims, caps and keeps markup as text', () => {
  assert.deepEqual(adaptNotices(pageData([['  Spaced.  ', 'SERVERS'], ['   ', 'SERVERS']])), ['Spaced.'])
  assert.deepEqual(adaptNotices(pageData([['<img src=x onerror=alert(1)>', 'SERVERS']])), ['<img src=x onerror=alert(1)>'])
  const [long] = adaptNotices(pageData([['x'.repeat(5000), 'SERVERS']]))
  assert.equal(long, `${'x'.repeat(500)}…`)
  assert.deepEqual(adaptNotices(pageData([['x'.repeat(500), 'SERVERS']])), ['x'.repeat(500)])
  assert.equal(adaptNotices(pageData([['1', 'SERVERS'], ['2', 'SERVERS'], ['3', 'SERVERS'], ['4', 'SERVERS']])).length, 3)
  const blanks = Array.from({ length: 32 }, () => [' ', 'SERVERS'])
  assert.deepEqual(adaptNotices(pageData([...blanks.slice(1), ['Last read.', 'SERVERS']])), ['Last read.'])
  assert.deepEqual(adaptNotices(pageData([...blanks, ['Too far.', 'SERVERS']])), [])
})

test('assignedElsewhere never reports Force direct, which any number of containers can be on', () => {
  const base = { ip: '', port: 0, socksHost: '', city: '', country: '', cc: '' }
  const containers = {
    a: { ...base, provider: 'direct', host: 'direct' },
    b: { ...base, provider: 'direct', host: 'direct' },
    c: { ...base, provider: 'direct', host: '' },
    d: { ...base, provider: 'custom', host: 'custom:abc', custom: true }
  }
  assert.deepEqual([...assignedElsewhere(containers)], [['custom:abc', ['d']]])
  assert.deepEqual([...assignedElsewhere(containers, 'a')], [['custom:abc', ['d']]])
})

test('"used by" leaves out the word for Force direct by itself, whatever comes with it, and no host that only has it inside', () => {
  const base = { ip: '', port: 0, socksHost: '', city: '', country: '', cc: '' }
  /** @type {any} */
  const containers = {
    a: { ...base, host: 'direct' },
    b: { ...base, provider: 'custom', host: 'custom:direct' },
    c: { ...base, provider: 'mullvad', host: 'direct-wg-001' },
    d: { ...base, provider: 'direct', host: 'custom:abc' }
  }
  assert.deepEqual([...assignedElsewhere(containers)], [['custom:direct', ['b']], ['direct-wg-001', ['c']], ['custom:abc', ['d']]])
})

const { socksAddress } = require('../../src/relays.js')
const SOCKS = 'se-got-wg-socks5-001.relays.mullvad.net'
const socksEntry = (over = {}) => ({ online: true, hostname: SOCKS, ipv4_address: '10.124.0.20', ipv6_address: 'fd00:aaaa::14', location: { city: 'Gothenburg', code: 'se-got' }, port: 1080, weight: 100, ...over })
const socksOther = { ...socksEntry(), hostname: 'se-got-wg-socks5-002.relays.mullvad.net', ipv4_address: '10.124.0.49' }

test('socksAddress gives the one address the list has for a server', () => {
  assert.equal(socksAddress([socksOther, socksEntry()], SOCKS), '10.124.0.20')
  assert.equal(socksAddress([socksOther, socksEntry()], socksOther.hostname), '10.124.0.49')
  assert.equal(socksAddress([null, 7, 'x', [], {}, socksEntry()], SOCKS), '10.124.0.20')
})

test('socksAddress gives nothing for a name that is missing or there twice', () => {
  for (const list of [[], [socksOther], [socksEntry(), socksEntry()], [socksEntry(), socksEntry({ ipv4_address: '10.124.0.21' })], [socksEntry(), socksEntry({ ipv4_address: null })], [socksEntry({ hostname: SOCKS.toUpperCase() })], [socksEntry({ hostname: [SOCKS] })], [socksEntry({ hostname: `${SOCKS}.` })]]) {
    assert.equal(socksAddress(list, SOCKS), '', JSON.stringify(list))
  }
  for (const json of [undefined, null, {}, 'x', 7, { [SOCKS]: '10.124.0.20' }, { length: 1, 0: socksEntry() }]) assert.equal(socksAddress(json, SOCKS), '', JSON.stringify(json))
})

test('socksAddress gives nothing for an address that is not a plain one of a server in the tunnel', () => {
  for (const ip of [
    '010.124.0.20', '10.124.00.20', '10.124.0.020', '10.0124.0.20', // zeros some parsers read as octal
    ' 10.124.0.20', '10.124.0.20 ', '10.124.0.20\n', '10.124.0.20:1080', '10.124.0', '10.124.0.20.1', '0x0a.124.0.20',
    '10.63.0.1', '10.128.0.1', '192.168.1.10', '8.8.8.8', '127.0.0.1', '10.124.0.256', 'fd00:aaaa::14', '', null, undefined, 175898644, ['10.124.0.20'],
    '10.64.0.1' // the app's own server, whichever that is
  ]) assert.equal(socksAddress([socksEntry({ ipv4_address: ip })], SOCKS), '', JSON.stringify(ip))
})
