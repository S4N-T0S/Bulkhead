'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { createHash } = require('node:crypto')
const providers = require('../../src/providers.js')
const { readContainer, assignments, records, strings, clip, resolveCheck, torPorts, storedTorPorts, torConfig, readAnswer, keptHealth, parseCheckUrl, isIp, pageFailures, polls, floorFor, dueIn, errorProbeDue, timeoutFor, asksAgain, hiddenNet, checkAddress, lanesOf, createLanes, offers, looksLikeTor, createTorLogins, siteOf, alone, pageSite, checkList, sharedChecks, hostProblem, looksLikeName, asksCookieNote, alsoMatches, torPortOf, torCaption, torPick, openingTab, wantsList, isGone, goneMark, CHECKERS, CHECKS_FOR, sha256, nameHash } = providers
const { usableProxy, opensWith, startingHealth, exitState } = require('../../src/decide.js')

const RELAY = { ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001', city: 'Gothenburg', country: 'Sweden', cc: 'se' }
const TUNNEL = { ip: '10.64.0.1', port: 1080, host: 'mullvad-direct', socksHost: '', city: '', country: '', cc: '' }
const CUSTOM = { ip: '203.0.113.5', port: 1080, host: 'custom:ab12cd34ef56', socksHost: '', city: '', country: '', cc: '', custom: true, label: 'ssh box', username: 'u', password: 'p' }
const TOR = { provider: 'tor', ip: '127.0.0.1', port: 9050, host: 'tor:tor', socksHost: '', city: '', country: '', cc: '' }

const EXIT = { id: 'ab12cd34ef56', label: 'ssh box', host: '203.0.113.5', port: 1080, username: 'u', password: 'p' }
const PRESETS = [
  { id: 'tor', port: 9050, label: '', check: 'local' },
  { id: 'browser', port: 9150, label: '', check: 'local' }
]

test('readContainer gives a config saved by 1.0.10 its provider', () => {
  assert.deepEqual(readContainer(RELAY), { ...RELAY, provider: 'mullvad' })
  assert.deepEqual(readContainer(TUNNEL), { ...TUNNEL, provider: 'mullvad' })
  assert.deepEqual(readContainer(CUSTOM), { ...CUSTOM, provider: 'custom' })
  assert.equal(readContainer({ ...CUSTOM, custom: undefined }).provider, 'custom')
  assert.equal(readContainer({ ...CUSTOM, host: 'ssh' }).provider, 'custom')
  assert.equal(readContainer({ ...RELAY, custom: 'true' }).provider, 'mullvad')
  assert.equal(readContainer({}).provider, 'mullvad')
  const stored = { ...RELAY }
  const read = readContainer(stored)
  assert.notEqual(read, stored)
  assert.deepEqual(stored, RELAY)
  assert.equal('check' in read, false)
})

test('readContainer drops what is no object', () => {
  for (const raw of [undefined, null, '', 'mullvad', 0, 7, true, false]) {
    assert.equal(readContainer(raw), undefined, String(raw))
  }
})

test('readContainer keeps a provider that is there, known or not', () => {
  assert.equal(readContainer(TOR).provider, 'tor')
  for (const provider of ['mullvad', 'tor', 'custom', 'ivpn', '', '__proto__', null, 7, ['tor']]) {
    assert.deepEqual(readContainer({ ...CUSTOM, provider }).provider, provider, String(provider))
  }
  assert.equal(readContainer({ ...CUSTOM, provider: 'mullvad' }).provider, 'mullvad')
  assert.equal(readContainer({ ...RELAY, provider: 'custom' }).provider, 'custom')
})

test('the stored assignments are a map of containers, or they cannot be read', () => {
  assert.deepEqual(assignments(undefined), {})
  const stored = { 'firefox-container-1': RELAY, 'firefox-default': 'x' }
  assert.equal(assignments(stored), stored)
  for (const raw of [null, '', 'x', 0, 7, true, false, [], [RELAY], ['firefox-container-1']]) {
    assert.equal(assignments(raw), undefined, JSON.stringify(raw))
  }
})

test('a stored list is read as a list, whatever storage holds', () => {
  const exit = { ...EXIT }
  assert.deepEqual(records([exit, null, 'x', 7, undefined, true, exit]), [exit, exit])
  assert.deepEqual(strings(['se-got-wg-001', null, 7, {}, ['x'], '', 'us-nyc-wg-301']), ['se-got-wg-001', '', 'us-nyc-wg-301'])
  for (const raw of [undefined, null, '', 'x', 7, true, {}, { 0: exit, length: 1 }]) {
    assert.deepEqual(records(raw), [], JSON.stringify(raw))
    assert.deepEqual(strings(raw), [], JSON.stringify(raw))
  }
})

test('text kept from outside is a string of bounded length', () => {
  assert.equal(clip('ch-zrh-wg-401', 253), 'ch-zrh-wg-401')
  assert.equal(clip('x'.repeat(5000), 253), 'x'.repeat(253))
  assert.equal(clip('', 10), '')
  for (const raw of [undefined, null, 7, true, {}, ['ch-zrh-wg-401'], { toString: () => 'x' }]) {
    assert.equal(clip(raw, 253), '', JSON.stringify(raw))
  }
})

test('a Mullvad exit is always checked with Mullvad', () => {
  for (const c of [RELAY, TUNNEL]) {
    for (const check of [undefined, 'off', 'local', 'reach', 'weird']) {
      const full = { ...readContainer(c), check, own: { url: 'https://check.example/', rule: '2xx', field: '' } }
      assert.deepEqual(resolveCheck(full, [{ ...EXIT, check: 'off' }], PRESETS), { check: 'mullvad', own: undefined }, String(check))
    }
  }
})

test('a custom exit is checked the way its record says', () => {
  const c = readContainer(CUSTOM)
  for (const check of ['mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify']) {
    assert.equal(resolveCheck(c, [{ ...EXIT, check }], PRESETS).check, check)
  }
  assert.equal(resolveCheck({ ...c, check: 'off' }, [{ ...EXIT, check: 'off' }], PRESETS).check, 'off')
  assert.equal(resolveCheck(c, [EXIT], PRESETS).check, 'mullvad')
  const others = [{ ...EXIT, id: '000000000000', check: 'off' }, { ...EXIT, check: 'reach' }, { ...EXIT, id: 'ffffffffffff', check: 'off' }]
  assert.equal(resolveCheck(c, others, PRESETS).check, 'reach')
  for (const check of ['weird', 'local', 'onion', '__proto__', 'OFF']) {
    assert.equal(resolveCheck(c, [{ ...EXIT, check }], PRESETS).check, check)
  }
  for (const check of [null, undefined, 7, true, ['off'], { off: true }]) {
    assert.equal(resolveCheck(c, [{ ...EXIT, check }], PRESETS).check, '', JSON.stringify(check))
  }
})

test('the copy a container holds of its check is never the source', () => {
  const copies = [
    { check: 'off' },
    { check: 'local' },
    { check: 'reach' },
    { check: 'own', own: { url: 'https://check.example/', rule: '2xx', field: '' } }
  ]
  for (const copy of copies) {
    const label = JSON.stringify(copy)
    const custom = { ...readContainer(CUSTOM), ...copy }
    assert.deepEqual(resolveCheck(custom, [{ ...EXIT, check: 'mullvad' }], PRESETS), { check: 'mullvad', own: undefined }, label)
    assert.deepEqual(resolveCheck(custom, [EXIT], PRESETS), { check: 'mullvad', own: undefined }, label)
    const tor = { ...TOR, ...copy }
    assert.deepEqual(resolveCheck(tor, [], [{ ...PRESETS[0], check: 'torproject' }, PRESETS[1]]), { check: 'torproject', own: undefined }, label)
  }
})

test('a container whose record is missing has no check', () => {
  const none = { check: undefined, own: undefined }
  const copies = [{}, { check: 'off' }, { check: 'local' }, { check: 'mullvad' }, { check: 'own', own: { url: 'https://check.example/', rule: 'ip', field: '' } }]
  for (const copy of copies) {
    const label = JSON.stringify(copy)
    const custom = { ...readContainer(CUSTOM), ...copy }
    assert.deepEqual(resolveCheck(custom, [], PRESETS), none, label)
    assert.deepEqual(resolveCheck(custom, [{ ...EXIT, id: 'ffffffffffff', check: 'off' }], PRESETS), none, label)
    for (const exits of [undefined, null, 'x', {}, [null, 'x', 7, [], {}, { id: 7 }, { check: 'off' }]]) {
      assert.deepEqual(resolveCheck(custom, exits, PRESETS), none, `${label} ${JSON.stringify(exits)}`)
    }
    assert.deepEqual(resolveCheck({ ...TOR, host: 'tor:0123456789ab', ...copy }, [], PRESETS), none, label)
    assert.deepEqual(resolveCheck({ ...TOR, port: 9051, ...copy }, [], PRESETS), none, label)
    assert.deepEqual(resolveCheck({ ...TOR, host: 'tor', ...copy }, [], PRESETS), none, label)
    assert.deepEqual(resolveCheck({ ...TOR, ...copy }, [], []), none, label)
    assert.deepEqual(resolveCheck({ ...TOR, ...copy }, [], undefined), none, label)
    for (const provider of ['ivpn', '', undefined, null, '__proto__', ['tor'], ['custom']]) {
      assert.deepEqual(resolveCheck({ ...CUSTOM, provider, ...copy }, [{ ...EXIT, check: 'off' }], PRESETS), none, `${label} ${String(provider)}`)
      assert.deepEqual(resolveCheck({ ...TOR, provider, ...copy }, [], PRESETS), none, `${label} ${String(provider)}`)
    }
  }
  assert.deepEqual(resolveCheck(undefined, [EXIT], PRESETS), none)
})

test('a Tor container is checked the way its port says', () => {
  const local = { ...TOR, check: 'local' }
  assert.deepEqual(resolveCheck(local, [], torPorts(undefined)), { check: 'local', own: undefined })
  assert.deepEqual(resolveCheck({ ...local, host: 'tor:browser', port: 9150 }, [], torPorts(undefined)), { check: 'local', own: undefined })
  const stored = [{ id: 'tor', check: 'torproject' }, { id: '0123456789ab', port: 9051, label: 'second', check: 'onion' }]
  assert.equal(resolveCheck(TOR, [], torPorts(stored)).check, 'torproject')
  assert.equal(resolveCheck({ ...local, host: 'tor:browser', port: 9150 }, [], torPorts(stored)).check, 'local')
  assert.equal(resolveCheck({ ...TOR, host: 'tor:0123456789ab', port: 9051 }, [], torPorts(stored)).check, 'onion')
  assert.equal(resolveCheck(TOR, [{ ...EXIT, id: 'tor', check: 'off' }], torPorts(stored)).check, 'torproject')
})

test('no exit reads as unchecked unless its own record says so', () => {
  const exits = [undefined, [], [EXIT], [{ ...EXIT, check: 'mullvad' }], [{ ...EXIT, check: 'reach' }], [{ ...EXIT, check: null }], [{ ...EXIT, id: 'ffffffffffff', check: 'off' }]]
  const ports = [undefined, 'x', [], [{ id: 'tor', check: 'torproject' }, { id: 'browser', check: 'reach' }], [{ id: '0123456789ab', port: 9051, label: '', check: 'local' }], [{ id: '0123456789ab', port: 9051 }]]
  const containers = [
    RELAY, TUNNEL, CUSTOM, { ...CUSTOM, custom: undefined }, { ...CUSTOM, host: 'custom:000000000000' }, TOR,
    { ...TOR, host: 'tor:ffffffffffff', port: 9051 }, { ...TOR, port: 9151 }, { ...TOR, host: 'tor:0123456789ab', port: 9052 },
    { ...RELAY, provider: 'ivpn' }, { ...CUSTOM, provider: 'mullvad' }
  ]
  for (const raw of containers) {
    for (const copy of [{}, { check: 'off' }, { check: 'local' }]) {
      for (const e of exits) {
        for (const p of ports) {
          const c = { ...readContainer(raw), ...copy }
          const preset = c.provider === 'tor' && (c.host === 'tor:tor' || c.host === 'tor:browser') && c.check === 'local'
          const { check } = resolveCheck(c, e, torPorts(p))
          assert.ok(check !== 'off' && (check !== 'local' || preset), `${JSON.stringify(c)} ${JSON.stringify(e)} ${JSON.stringify(p)} read ${check}`)
        }
      }
    }
  }
  assert.equal(resolveCheck({ ...readContainer(CUSTOM), check: 'off' }, [{ ...EXIT, check: 'off' }], PRESETS).check, 'off')
  assert.equal(resolveCheck({ ...TOR, check: 'local', host: 'tor:0123456789ab', port: 9051 }, [], torPorts([{ id: '0123456789ab', port: 9051, label: '', check: 'local' }])).check, 'local')
})

test('an exit goes unasked only where its record and the container\'s own copy both say so', () => {
  const none = { check: undefined, own: undefined }
  const mine = [{ id: '0123456789ab', port: 9051, label: '', check: 'local' }]
  const chosen = { ...TOR, check: 'torproject' }
  for (const stored of [undefined, null, 'x', [], [{ id: 'tor' }], [{ id: 'tor', check: 'local' }], [{ id: 'browser', check: 'torproject' }]]) {
    assert.deepEqual(resolveCheck(chosen, [], torPorts(stored)), none, JSON.stringify(stored))
  }
  assert.deepEqual(resolveCheck(TOR, [], torPorts(undefined)), none)
  assert.deepEqual(resolveCheck({ ...TOR, host: 'tor:0123456789ab', port: 9051 }, [], torPorts(mine)), none)
  for (const check of [undefined, null, '', 'torproject', 'onion', 'mullvad', 'off', 'LOCAL', ' local', ['local'], 7, true]) {
    assert.deepEqual(resolveCheck({ ...TOR, check }, [], torPorts(undefined)), none, JSON.stringify(check))
    assert.deepEqual(resolveCheck({ ...TOR, check }, [], torPorts([{ id: 'tor', check: 'local' }])), none, JSON.stringify(check))
    assert.deepEqual(resolveCheck({ ...TOR, check, host: 'tor:0123456789ab', port: 9051 }, [], torPorts(mine)), none, JSON.stringify(check))
  }
  const custom = readContainer(CUSTOM)
  assert.deepEqual(resolveCheck(custom, [{ ...EXIT, check: 'off' }], PRESETS), none)
  for (const check of [undefined, null, '', 'mullvad', 'reach', 'local', 'OFF', 'off ', ['off'], 0, false]) {
    assert.deepEqual(resolveCheck({ ...custom, check }, [{ ...EXIT, check: 'off' }], PRESETS), none, JSON.stringify(check))
  }
  assert.deepEqual(resolveCheck({ ...TOR, check: 'local' }, [], torPorts(undefined)), { check: 'local', own: undefined })
  assert.deepEqual(resolveCheck({ ...TOR, check: 'local', host: 'tor:0123456789ab', port: 9051 }, [], torPorts(mine)), { check: 'local', own: undefined })
  assert.deepEqual(resolveCheck({ ...custom, check: 'off' }, [{ ...EXIT, check: 'off' }], PRESETS), { check: 'off', own: undefined })
  for (const c of [chosen, TOR, { ...custom, check: 'mullvad' }]) {
    const full = { ...c, ...resolveCheck(c, [{ ...EXIT, check: 'off' }], torPorts(undefined)) }
    assert.equal(usableProxy(full), true)
    assert.equal(opensWith(full), null)
    assert.equal(startingHealth(full), 'unknown')
    for (const health of ['unchecked', 'up', 'reachable', 'unknown']) assert.equal(exitState({ ...full, health }).open, false, health)
  }
  assert.equal(resolveCheck({ ...TOR, check: 'local' }, [], torPorts([{ id: 'tor', check: 'torproject' }])).check, 'torproject')
  assert.equal(resolveCheck({ ...custom, check: 'off' }, [{ ...EXIT, check: 'wtfismyip' }], PRESETS).check, 'wtfismyip')
})

test('torPorts always lists the two built-in ports first', () => {
  for (const raw of [undefined, null, '', 'x', 7, {}, [], [null, 'x', 7, [], {}]]) {
    assert.deepEqual(torPorts(raw), PRESETS, JSON.stringify(raw))
  }
  const mine = { id: '0123456789ab', port: 9051, label: 'second', check: 'torproject' }
  assert.deepEqual(torPorts([mine]), [...PRESETS, { ...mine, user: true }])
  assert.deepEqual(torPorts([mine, { id: 'browser', check: 'onion' }, { id: 'tor', check: 'reach' }]), [
    { ...PRESETS[0], check: 'reach' },
    { ...PRESETS[1], check: 'onion' },
    { ...mine, user: true }
  ])
})

test('torPorts takes nothing but the check from a stored built-in port', () => {
  const stored = [{ id: 'tor', port: 1234, host: '203.0.113.9', label: 'renamed', check: 'torproject', user: true }]
  assert.deepEqual(torPorts(stored), [{ ...PRESETS[0], check: 'torproject' }, PRESETS[1]])
  assert.deepEqual(torPorts([{ id: 'tor' }, { id: 'tor', check: 'onion' }]), PRESETS)
  assert.equal(torPorts([{ id: 'tor', check: 'weird' }])[0].check, 'weird')
  for (const check of [null, undefined, 7, ['local'], { local: true }]) {
    assert.equal(torPorts([{ id: 'tor', check }])[0].check, '', JSON.stringify(check))
  }
})

test('torPorts drops entries that could not be a port of the user\'s', () => {
  const ok = { id: '0123456789ab', port: 9051, label: 'second', check: 'local' }
  const bad = [
    { ...ok, id: '0123456789a' }, { ...ok, id: '0123456789abc' }, { ...ok, id: '0123456789AB' }, { ...ok, id: '0123456789ag' },
    { ...ok, id: 123456789012 }, { ...ok, id: undefined }, { ...ok, id: '__proto__' },
    { ...ok, port: 0 }, { ...ok, port: 65536 }, { ...ok, port: -1 }, { ...ok, port: 9051.5 }, { ...ok, port: '9051' }, { ...ok, port: NaN }, { ...ok, port: undefined },
    { ...ok, port: 9050 }, { ...ok, port: 9150 }
  ]
  for (const entry of bad) {
    assert.deepEqual(torPorts([entry]), PRESETS, JSON.stringify(entry))
  }
  const second = { id: 'ba9876543210', port: 9052, label: '', check: 'onion' }
  assert.deepEqual(torPorts([ok, { ...second, port: 9051 }, { ...second, id: ok.id }, second]), [...PRESETS, { ...ok, user: true }, { ...second, user: true }])
  assert.equal(torPorts([{ ...ok, port: 65535 }, { ...second, port: 1 }]).length, 4)
})

test('torPorts never takes a host, cuts a label, and makes up no check', () => {
  const [, , p] = torPorts([{ id: '0123456789ab', port: 9051, host: '203.0.113.9', ip: '203.0.113.9', label: 'x'.repeat(200), check: 'torproject', extra: 1 }])
  assert.deepEqual(p, { id: '0123456789ab', port: 9051, label: 'x'.repeat(60), check: 'torproject', user: true })
  for (const label of [undefined, null, 7, ['a'], {}]) {
    assert.equal(torPorts([{ id: '0123456789ab', port: 9051, label, check: 'local' }])[2].label, '', JSON.stringify(label))
  }
  assert.equal(torPorts([{ id: '0123456789ab', port: 9051, label: '' }])[2].check, '')
  for (const check of [null, 7, ['local'], { local: true }]) {
    assert.equal(torPorts([{ id: '0123456789ab', port: 9051, label: '', check }])[2].check, '', JSON.stringify(check))
  }
  assert.equal(torPorts([{ id: '0123456789ab', port: 9051, label: '', check: 'weird' }])[2].check, 'weird')
  assert.notEqual(torPorts(undefined)[0], torPorts(undefined)[0])
})

// answers as the services gave them on 2026-12-21, with a documentation address in place of the real one
const ANSWERS = {
  mullvad: '{"ip":"203.0.113.9","country":"Switzerland","city":"Zurich","longitude":8.55,"latitude":47.366667,"mullvad_exit_ip":true,"mullvad_exit_ip_hostname":"ch-zrh-wg-401","mullvad_server_type":"WireGuard","blacklisted":{"blacklisted":false,"results":[]},"organization":"DataPacket"}',
  torproject: '{"IsTor":false,"IP":"203.0.113.9"}',
  wtfismyip: '{"YourFuckingIPAddress":"2001:db8:85a3::8a2e:370:7334","YourFuckingLocation":"Zurich, ZH, Switzerland","YourFuckingHostname":"2001:db8:85a3::8a2e:370:7334","YourFuckingISP":"Datacamp Limited","YourFuckingTorExit":false,"YourFuckingCity":"Zurich","YourFuckingCountry":"Switzerland","YourFuckingCountryCode":"CH"}',
  identme: '{"asn":212238,"aso":"Datacamp Limited","cc":"CH","city":"Zurich","continent":"EU","country":"Switzerland","hostname":"unn-203-0-113-9.datapacket.com","ip":"203.0.113.9","latitude":47.3769,"longitude":8.54169,"postal":"8000","type":"hosting","tz":"Europe/Zurich","weather":"SZXX0033"}',
  ipify: '{"ip":"2001:db8::1"}',
  reach: 'success\n'
}
const SEEN = { mullvad: '203.0.113.9', torproject: '203.0.113.9', wtfismyip: '2001:db8:85a3::8a2e:370:7334', identme: '203.0.113.9', ipify: '2001:db8::1' }
const FAIL = { health: 'checkfail', ip: '' }

test('the checker table holds each service\'s one address', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(CHECKERS).map(([id, row]) => [id, row.url])), {
    mullvad: 'https://am.i.mullvad.net/json',
    torproject: 'https://check.torproject.org/api/ip',
    reach: 'https://detectportal.firefox.com/success.txt',
    wtfismyip: 'https://myip.wtf/json',
    identme: 'https://ident.me/json',
    ipify: 'https://api64.ipify.org/?format=json',
    onion: 'http://2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion/'
  })
  // as Firefox will report them, or the gate's whole-string compare never matches
  for (const row of Object.values(CHECKERS)) assert.equal(new URL(row.url).href, row.url)
  const cfg = (provider, check, own) => ({ provider, check, own, ip: '127.0.0.1', port: 1080 })
  assert.equal(checkAddress(cfg('mullvad', 'mullvad')), 'https://am.i.mullvad.net/json')
  assert.equal(checkAddress(cfg('custom', 'mullvad')), 'https://am.i.mullvad.net/json')
  assert.equal(checkAddress(cfg('custom', 'own', { url: 'https://check.example/ip', rule: 'ip', field: '' })), 'https://check.example/ip')
  for (const c of [cfg('custom', 'off'), cfg('tor', 'local'), cfg('custom', 'own'), cfg('custom', 'own', { url: 7 }), cfg('custom', 'weird'), cfg('custom', '__proto__'), cfg('custom', 'constructor'), cfg('custom', undefined), cfg('custom', ['mullvad']), undefined]) {
    assert.equal(checkAddress(c), null, JSON.stringify(c))
  }
})

test('each service passes on its own answer and returns only the address', () => {
  for (const [check, text] of Object.entries(ANSWERS)) {
    const want = check === 'reach' ? { health: 'reachable', ip: '' } : { health: 'up', ip: SEEN[check] }
    assert.deepEqual(readAnswer(check, undefined, 200, text, false), want, check)
    assert.deepEqual(readAnswer(check, undefined, 204, text, false), want, check)
    if (check !== 'torproject') assert.deepEqual(readAnswer(check, undefined, 200, text, true), want, check)
  }
})

test('an answer that is not the service\'s own shape is no pass', () => {
  const bad = ['', ' ', 'null', 'true', '7', '"203.0.113.9"', '[]', '[{"ip":"203.0.113.9"}]', '{}', '{"ip":7}', '{"ip":null}', '{"ip":["203.0.113.9"]}',
    '{"ip":"not an address"}', '{"ip":"203.0.113.9 "}', '{"ip":"<b>203.0.113.9</b>"}', '{"ip":"999.1.1.1"}', '{"IP":"203.0.113.999","IsTor":true}', '{"YourFuckingIPAddress":""}',
    '<!doctype html><title>blocked</title>', '{"ip":"203.0.113.9"', 'success', 'SUCCESS', 'success!', 'succes']
  for (const check of ['mullvad', 'torproject', 'wtfismyip', 'identme', 'ipify', 'reach']) {
    for (const onTor of [true, false]) {
      for (const text of bad) {
        if (check === 'reach' && text === 'success') continue
        assert.deepEqual(readAnswer(check, undefined, 200, text, onTor), FAIL, `${check}: ${text}`)
      }
      for (const [other, text] of Object.entries(ANSWERS)) {
        const same = { mullvad: ['identme', 'ipify'], identme: ['mullvad', 'ipify'], ipify: ['mullvad', 'identme'] }[check] || []
        if (other === check || same.includes(other)) continue
        assert.deepEqual(readAnswer(check, undefined, 200, text, onTor), FAIL, `${check} given ${other}'s answer`)
      }
    }
  }
  assert.deepEqual(readAnswer('ipify', undefined, 200, '{"__proto__":{"ip":"203.0.113.9"}}', false), FAIL)
  for (const check of ['off', 'local', 'weird', '__proto__', 'constructor', 'toString', undefined, null, ['ipify']]) {
    assert.deepEqual(readAnswer(check, undefined, 200, ANSWERS.ipify, false), FAIL, String(check))
  }
})

test('the Tor Project\'s answer on a Tor port has to say Tor', () => {
  assert.deepEqual(readAnswer('torproject', undefined, 200, '{"IsTor":true,"IP":"203.0.113.9"}', true), { health: 'up', ip: '203.0.113.9' })
  assert.deepEqual(readAnswer('torproject', undefined, 200, '{"IsTor":false,"IP":"203.0.113.9"}', true), { health: 'nottor', ip: '203.0.113.9' })
  for (const text of ['{"IP":"203.0.113.9"}', '{"IsTor":"true","IP":"203.0.113.9"}', '{"IsTor":1,"IP":"203.0.113.9"}', '{"IsTor":null,"IP":"203.0.113.9"}', '{"IsTor":"false","IP":"203.0.113.9"}', '{"isTor":true,"IP":"203.0.113.9"}', '{"IsTor":true}', '{"IsTor":false}', '{"IsTor":true,"IP":"x"}', '{"IsTor":false,"IP":"x"}']) {
    assert.deepEqual(readAnswer('torproject', undefined, 200, text, true), FAIL, text)
  }
  for (const text of ['{"IsTor":false,"IP":"203.0.113.9"}', '{"IsTor":true,"IP":"203.0.113.9"}', '{"IP":"203.0.113.9"}']) {
    assert.deepEqual(readAnswer('torproject', undefined, 200, text, false), { health: 'up', ip: '203.0.113.9' }, text)
  }
})

test('reachability passes on the body, not on the status', () => {
  for (const text of ['success', 'success\n', ' success \r\n']) assert.deepEqual(readAnswer('reach', undefined, 200, text, false), { health: 'reachable', ip: '' })
  for (const text of ['', 'ok', '<html>Sign in to this network</html>', 'success success', '203.0.113.9']) assert.deepEqual(readAnswer('reach', undefined, 200, text, false), FAIL, text)
})

test('an HTTP error from a checker keeps a verdict and never gives a first one', () => {
  for (const check of ['mullvad', 'torproject', 'wtfismyip', 'identme', 'ipify', 'reach', 'own']) {
    for (const status of [100, 199, 300, 301, 304, 400, 403, 404, 429, 500, 503, 599, 0, -1, NaN, undefined, '200']) {
      for (const text of [ANSWERS[check] || '203.0.113.9', '']) {
        const own = { url: 'https://check.example/ip', rule: 'ip', field: '' }
        assert.deepEqual(readAnswer(check, own, status, text, false), { health: null, ip: '' }, `${check} ${status}`)
      }
    }
  }
  for (const prev of ['unknown', undefined, null, '', 7]) assert.equal(keptHealth(prev), 'checkfail', String(prev))
  for (const prev of ['up', 'reachable', 'down', 'misrouted', 'taken', 'checkfail', 'nottor', 'pagesfail']) assert.equal(keptHealth(prev), prev)
})

test('the onion address passes on any response at all', () => {
  for (const status of [200, 301, 404, 500]) assert.deepEqual(readAnswer('onion', undefined, status, '', true), { health: 'reachable', ip: '' }, String(status))
  for (const status of [0, undefined, NaN, '200']) assert.deepEqual(readAnswer('onion', undefined, status, '', true), FAIL, String(status))
})

test('parseCheckUrl takes an https address that is not on this computer', () => {
  assert.deepEqual(parseCheckUrl('https://check.example/ip'), { url: 'https://check.example/ip' })
  assert.deepEqual(parseCheckUrl('  https://Check.Example:8443/a/../ip?x=1  '), { url: 'https://check.example:8443/ip?x=1' })
  assert.deepEqual(parseCheckUrl('https://check.example/ip#frag'), { url: 'https://check.example/ip' })
  assert.deepEqual(parseCheckUrl('https://check.example/ip#bkh_probe=c0ffee00c0ffee00'), { url: 'https://check.example/ip' })
  assert.deepEqual(parseCheckUrl('https://check.example'), { url: 'https://check.example/' })
  assert.deepEqual(parseCheckUrl('https://192.0.2.7/ip'), { url: 'https://192.0.2.7/ip' })
  for (const text of ['http://check.example/ip', 'ftp://check.example/ip', 'check.example/ip', '//check.example/ip', 'javascript:alert(1)', 'data:text/plain,203.0.113.9', 'file:///c:/ip', 'moz-extension://x/ip', 'https://', '', ' ',
    'https://user@check.example/ip', 'https://user:pass@check.example/ip', 'https://:pass@check.example/ip', 'https://check.example@evil.test/ip']) {
    assert.deepEqual(parseCheckUrl(text), { error: 'scheme' }, text)
  }
  for (const text of [undefined, null, 7, {}, ['https://check.example/ip']]) assert.deepEqual(parseCheckUrl(text), { error: 'scheme' }, String(text))
  for (const text of ['https://localhost/ip', 'https://localhost:8443/ip', 'https://LOCALHOST/ip', 'https://localhost./ip', 'https://127.0.0.1/ip', 'https://127.1/ip', 'https://127.9.9.9:9050/', 'https://2130706433/ip', 'https://0x7f.1/ip', 'https://[::1]/ip', 'https://[0:0:0:0:0:0:0:1]/ip', 'https://app.localhost/ip', 'https://a.b.localhost./ip']) {
    assert.deepEqual(parseCheckUrl(text), { error: 'local' }, text)
  }
  assert.deepEqual(parseCheckUrl(`https://check.example/${'a'.repeat(300)}`), { error: 'long' })
  assert.equal(parseCheckUrl(`https://check.example/${'a'.repeat(300 - 'https://check.example/'.length)}`).error, undefined)
})

const ONION = `http://${'a2b3c4d5'.repeat(7)}.onion/`

test('a check address may use http only for a name inside I2P or Tor, and by whose exit it is', () => {
  const ok = [
    ['http://example.i2p/', 'http://example.i2p/'],
    ['  HTTP://Www.Example.I2P:8080/a/../ip?x=1#f ', 'http://www.example.i2p:8080/ip?x=1'],
    [`http://${'a2'.repeat(26)}.b32.i2p/`, `http://${'a2'.repeat(26)}.b32.i2p/`],
    ['http:example.i2p', 'http://example.i2p/'],
    ['http:\\\\example.i2p', 'http://example.i2p/'],
    ['http://example%2ei2p/', 'http://example.i2p/'],
    ['http://example.\uFF492\uFF50/', 'http://example.i2p/'],
    ['http://example.i2p\\@evil.example/', 'http://example.i2p/@evil.example/']
  ]
  for (const [text, url] of ok) {
    assert.deepEqual(parseCheckUrl(text, 'custom'), { url }, text)
    assert.deepEqual(parseCheckUrl(text, 'tor'), { error: 'i2p' }, text)
  }
  for (const provider of ['custom', 'tor']) {
    assert.deepEqual(parseCheckUrl(ONION, provider), { url: ONION })
    assert.deepEqual(parseCheckUrl(ONION.replace('http://', 'http://www.').toUpperCase(), provider), { url: ONION.replace('http://', 'http://www.') })
    assert.deepEqual(parseCheckUrl(`${ONION.slice(0, -1)}:81/x#y`, provider), { url: `${ONION.slice(0, -1)}:81/x` })
  }
  const long = 'a2b3c4d5'.repeat(7)
  for (const text of ['http://check.example/', 'http://192.0.2.7/', 'http://[2001:db8::1]/', 'http://localhost/', 'http://127.0.0.1/', 'http://example.i2p.example/', 'http://example.i2p%2eevil.example/',
    'http://evil.example/.i2p', 'http://evil.example/#.i2p', 'http://evil.example?x=.i2p', 'http://example.i2p@evil.example/', 'http://me@example.i2p/', 'http://:pw@example.i2p/', 'http://example.\u04562p/', 'http://example.i2\u03C1/', 'http://example.i2p1/', 'http://examplei2p/',
    'ws://example.i2p/', 'ftp://example.i2p/', 'example.i2p', `http://${long}.onion.example/`, `http://evil.example/${long}.onion`]) {
    assert.deepEqual(parseCheckUrl(text, 'custom'), { error: 'scheme' }, text)
    assert.equal(parseCheckUrl(text, 'tor').url, undefined, text)
  }
  const near = ['http://onion/', 'http://x.onion/', 'http://expyuzz4wqqyqhjn.onion/', `http://${long}.onion./`, `http://a${long}.onion/`, `http://${long.slice(1)}.onion/`, `http://${long.slice(1)}1.onion/`, `http://${long.slice(1)}-.onion/`]
  for (const text of near) for (const provider of ['custom', 'tor']) assert.deepEqual(parseCheckUrl(text, provider), { error: 'name' }, `${provider} ${text}`)
  for (const text of ['http://i2p/', 'http://.i2p/', 'http://example..i2p/', 'http://example.i2p./', 'http://example.i2p\u3002/']) assert.deepEqual([parseCheckUrl(text, 'custom'), parseCheckUrl(text, 'tor')], [{ error: 'name' }, { error: 'i2p' }], text)
  assert.deepEqual(parseCheckUrl('http://x.onion/'), { error: 'scheme' })
  for (const provider of [undefined, null, '', 'mullvad', 'ivpn', '__proto__', 'constructor', ['custom']]) {
    for (const text of ['http://example.i2p/', ONION]) assert.deepEqual(parseCheckUrl(text, provider), { error: 'scheme' }, `${String(provider)} ${text}`)
  }
  assert.deepEqual(parseCheckUrl(`http://example.i2p/${'a'.repeat(300)}`, 'custom'), { error: 'long' })
  // Tor can't reach one by any scheme
  for (const text of ['https://example.i2p/', 'https://example.i2p./', 'https://i2p/', 'https://EXAMPLE.I2P:8443/x']) {
    assert.deepEqual(parseCheckUrl(text, 'tor'), { error: 'i2p' }, text)
    assert.equal(parseCheckUrl(text, 'custom').url, new URL(text).href, text)
  }
  for (const provider of ['custom', 'tor']) {
    for (const text of ['https://check.example/ip', 'https://check.example./', 'https://i2p.example/', 'https://xi2p/', `https://${long}.onion/`, 'https://expyuzz4wqqyqhjn.onion/']) assert.deepEqual(parseCheckUrl(text, provider), { url: text }, `${provider} ${text}`)
    for (const text of ['https://localhost/', 'https://127.0.0.1/', 'https://app.localhost/']) assert.deepEqual(parseCheckUrl(text, provider), { error: 'local' }, text)
  }
})

test('an address read back from storage is judged as the form judged it', () => {
  const { readOwn } = providers
  const own = (url, rule, field = '') => ({ url, rule, field })
  for (const provider of ['custom', 'tor']) {
    for (const o of [own('https://check.example/ip', 'ip'), own('https://check.example/', '2xx'), own('https://check.example/j', 'json', 'ip'), own(ONION.replace('http:', 'https:'), 'ip'), own(ONION, '2xx')]) {
      assert.deepEqual(readOwn({ ...o, extra: 1 }, provider), o, `${provider} ${JSON.stringify(o)}`)
    }
    for (const o of [own(ONION, 'ip'), own(ONION, 'json', 'ip'), own('http://check.example/', '2xx'), own('http://example.i2p/', 'ip'), own('http://example.i2p/', 'json', 'ip'), own('http://example.i2p./', '2xx'), own('http://127.0.0.1/', '2xx')]) {
      assert.equal(readOwn(o, provider), undefined, `${provider} ${JSON.stringify(o)}`)
    }
  }
  const i2p = own('http://example.i2p/', '2xx')
  assert.deepEqual(readOwn(i2p, 'custom'), i2p)
  assert.equal(readOwn(i2p, 'tor'), undefined)
  assert.equal(readOwn(i2p, undefined), undefined)
  assert.equal(readOwn(own('https://example.i2p/', '2xx'), 'tor'), undefined)
  assert.deepEqual(resolveCheck(readContainer(CUSTOM), [{ ...EXIT, check: 'own', own: i2p }], PRESETS), { check: 'own', own: i2p })
  assert.deepEqual(resolveCheck(readContainer(CUSTOM), [{ ...EXIT, check: 'own', own: { ...i2p, rule: 'ip' } }], PRESETS), { check: 'own', own: undefined })
})

test('a Tor port keeps an address of the user\'s own only with the check that asks it', () => {
  const own = { url: ONION, rule: '2xx', field: '' }
  const at = (over = {}) => ({ id: '0123456789ab', port: 9051, label: 'second', check: 'own', own, ...over })
  const mine = { ...TOR, host: 'tor:0123456789ab', port: 9051 }
  assert.deepEqual(torPorts([{ id: 'tor', check: 'own', own: { ...own, extra: 1 } }, at()]), [{ ...PRESETS[0], check: 'own', own }, PRESETS[1], { ...at(), user: true }])
  const stored = [{ id: 'tor', check: 'own', own }, { id: 'browser', check: 'local' }, at()]
  assert.deepEqual(storedTorPorts(torPorts(stored)), stored)
  assert.deepEqual(torConfig(torPorts(stored)[0]), { provider: 'tor', host: 'tor:tor', ip: '127.0.0.1', port: 9050, socksHost: '', city: '', country: '', cc: '', check: 'own', own })
  assert.deepEqual(resolveCheck(mine, [], torPorts([at()])), { check: 'own', own })
  assert.equal(opensWith({ ...mine, ...resolveCheck(mine, [], torPorts([at()])) }), 'reachable')
  // left over from an earlier choice
  for (const check of ['local', 'onion', 'ipify']) {
    const [, , p] = torPorts([at({ check })])
    assert.equal('own' in p, false, check)
    assert.equal('own' in torConfig(p), false, check)
    assert.equal('own' in storedTorPorts([{ ...p, own }])[0], false, check)
    assert.equal(resolveCheck(mine, [], [{ ...p, own }]).own, undefined, check)
  }
  for (const bad of [undefined, null, ONION, {}, { ...own, rule: 'ip' }, { ...own, url: 'http://example.i2p/' }, { ...own, url: 'https://example.i2p/' }, { ...own, url: 'http://check.example/' }]) {
    const ports = torPorts([at({ own: bad })])
    assert.equal(ports[2].check, 'own')
    assert.equal('own' in ports[2], false, JSON.stringify(bad))
    // the container's own copy is not read in its place
    const c = { ...mine, check: 'own', own }
    assert.deepEqual(resolveCheck(c, [], ports), { check: 'own', own: undefined }, JSON.stringify(bad))
    assert.deepEqual(resolveCheck(c, [], [{ ...ports[2], own: /** @type {any} */ (bad) }]), { check: 'own', own: undefined }, JSON.stringify(bad))
    assert.equal(opensWith({ ...c, ...resolveCheck(c, [], ports) }), null)
  }
})

test('a Tor port asks an onion address when its check is one, whoever chose it', () => {
  const { asksOnion } = providers
  const own = url => ({ check: 'own', own: { url, rule: '2xx', field: '' } })
  for (const p of [{ check: 'onion' }, own(ONION), own(ONION.replace('http:', 'https:'))]) assert.equal(asksOnion(p), true, JSON.stringify(p))
  for (const p of [{ check: 'local' }, { check: 'torproject' }, { check: 'own' }, own('https://check.example/'), { ...own(ONION), check: 'ipify' }]) assert.equal(asksOnion(p), false, JSON.stringify(p))
})

test('a check Firefox changed to https is told from every other address', () => {
  const { movedToHttps } = providers
  for (const [asked, seen] of [['http://example.i2p/a?b=1', 'https://example.i2p/a?b=1#bkh_probe=c0ffee00c0ffee00'], ['http://example.i2p:81/', 'https://example.i2p:81/'], ['http://example.i2p:443/', 'https://example.i2p/']]) {
    assert.equal(movedToHttps(asked, seen), true, seen)
  }
  for (const [asked, seen] of [['http://example.i2p/', 'http://example.i2p/#x'], ['http://example.i2p/', 'https://other.i2p/'], ['http://example.i2p/', 'https://example.i2p/x'], ['http://example.i2p/', 'https://example.i2p:81/'],
    ['https://example.i2p/', 'https://example.i2p/'], ['http://example.i2p/', undefined], [undefined, 'https://example.i2p/'], ['http:', 'https:'], ['http://example.i2p/', '']]) {
    assert.equal(movedToHttps(asked, seen), false, `${asked} ${seen}`)
  }
})

test('a stored own URL that would be refused today blocks', () => {
  const exit = own => [{ ...EXIT, check: 'own', own }]
  const good = { url: 'https://check.example/ip', rule: 'ip', field: '' }
  assert.deepEqual(resolveCheck(readContainer(CUSTOM), exit(good), PRESETS), { check: 'own', own: good })
  assert.deepEqual(resolveCheck(readContainer(CUSTOM), exit({ url: 'https://check.example/j', rule: 'json', field: 'ip' }), PRESETS).own, { url: 'https://check.example/j', rule: 'json', field: 'ip' })
  assert.deepEqual(resolveCheck(readContainer(CUSTOM), exit({ url: 'https://Check.Example/ip#x', rule: '2xx', field: 'ip', extra: 1 }), PRESETS).own, { url: 'https://check.example/ip', rule: '2xx', field: '' })
  for (const own of [undefined, null, 'https://check.example/ip', [], {}, { ...good, url: 'http://check.example/ip' }, { ...good, url: 'https://127.0.0.1/ip' }, { ...good, url: 'https://u@check.example/ip' }, { ...good, url: 7 },
    { ...good, rule: 'x' }, { ...good, rule: undefined }, { ...good, rule: ['ip'] }, { ...good, rule: 'json' }, { ...good, rule: 'json', field: 7 }, { ...good, rule: 'json', field: 'a'.repeat(61) }]) {
    assert.deepEqual(resolveCheck(readContainer(CUSTOM), exit(own), PRESETS), { check: 'own', own: undefined }, JSON.stringify(own))
  }
  assert.deepEqual(resolveCheck(readContainer(CUSTOM), [{ ...EXIT, check: 'ipify', own: good }], PRESETS), { check: 'ipify', own: undefined })
})

test('the user\'s own URL is read by the rule they chose', () => {
  const own = (rule, field = '') => ({ url: 'https://check.example/ip', rule, field })
  for (const text of ['', 'anything', '<html>', '203.0.113.9']) assert.deepEqual(readAnswer('own', own('2xx'), 200, text, false), { health: 'reachable', ip: '' }, text)
  for (const text of ['203.0.113.9', ' 203.0.113.9\n', '2001:db8::1']) assert.deepEqual(readAnswer('own', own('ip'), 200, text, false), { health: 'up', ip: text.trim() }, text)
  for (const text of ['', 'my ip is 203.0.113.9', '{"ip":"203.0.113.9"}', '203.0.113.9\n203.0.113.10', '<b>203.0.113.9</b>']) assert.deepEqual(readAnswer('own', own('ip'), 200, text, false), FAIL, text)
  assert.deepEqual(readAnswer('own', own('json', 'addr'), 200, '{"addr":"203.0.113.9","note":"<script>"}', false), { health: 'up', ip: '203.0.113.9' })
  assert.deepEqual(readAnswer('own', own('json', '__proto__'), 200, '{"__proto__":"203.0.113.9"}', false), { health: 'up', ip: '203.0.113.9' })
  for (const [field, text] of [
    ['addr', '{"ip":"203.0.113.9"}'], ['addr', '{"addr":"nope"}'], ['addr', '{"addr":{"ip":"203.0.113.9"}}'], ['addr', '{"a":{"addr":"203.0.113.9"}}'], ['a.addr', '{"a":{"addr":"203.0.113.9"}}'],
    ['addr', '["203.0.113.9"]'], ['0', '["203.0.113.9"]'], ['addr', '203.0.113.9'], ['', '{"":"203.0.113.9"}'], ['toString', '{}'], ['__proto__', '{}'], ['constructor', '{}'],
    ['a'.repeat(61), `{"${'a'.repeat(61)}":"203.0.113.9"}`]
  ]) {
    assert.deepEqual(readAnswer('own', own('json', field), 200, text, false), FAIL, `${field}: ${text}`)
  }
  for (const o of [undefined, null, {}, own('x'), own(undefined), 'https://check.example/ip']) assert.deepEqual(readAnswer('own', o, 200, '203.0.113.9', false), FAIL, JSON.stringify(o))
})

test('isIp accepts an address and nothing else', () => {
  for (const ip of ['203.0.113.9', '0.0.0.0', '255.255.255.255', '10.64.0.1', '::', '::1', '2001:db8::1', '2001:db8:85a3:0:0:8a2e:370:7334', '2001:DB8::A', 'fe80::1', '::ffff:192.0.2.1', '2001:db8:1:2:3:4:5:6', '1::', '64:ff9b::192.0.2.33']) {
    assert.equal(isIp(ip), true, ip)
  }
  for (const ip of ['', ' ', '203.0.113', '203.0.113.9.1', '256.0.0.1', '1.2.3.4 ', ' 1.2.3.4', '1.2.3.4\n', '01.2.3.4', '1.2.3.4/24', '1.2.3.4:80', '0x7f.0.0.1', '1.2.3.-4', '1,2,3,4', 'a.b.c.d', '127.1', '2130706433',
    ':', ':::', '2001:db8', '2001:db8::1::2', '2001:db8:1:2:3:4:5:6:7', '2001:db8::g', '[::1]', '::1%eth0', 'fe80::1%25en0', '12345::1', '2001:db8::1 ', '::ffff:999.0.2.1', '::ffff:192.0.2', '1:2:3:4:5:6:7::8', '1:2:3:4:5:6:192.0.2.1:7',
    'example.com', '<img src=x>', 'a'.repeat(46), undefined, null, 7, {}, ['203.0.113.9']]) {
    assert.equal(isIp(ip), false, String(ip))
  }
})

test('a host fails only for main frames in tabs, on the exit, with an error a dead exit gives', () => {
  const fail = (over = {}) => ({ kind: 'error', type: 'main_frame', tabId: 3, onRoute: true, error: 'NS_ERROR_NET_TIMEOUT', host: 'a.example', at: 1000, ...over })
  const none = pageFailures(undefined, { kind: 'response', onRoute: true, fromCache: false, at: 0 })
  assert.deepEqual(none, { record: { hosts: [] }, convict: false })
  const one = pageFailures(undefined, fail())
  assert.deepEqual(one, { record: { hosts: [['a.example', 1000]] }, convict: false })
  for (const error of ['NS_ERROR_NET_TIMEOUT', 'NS_ERROR_NET_RESET', 'NS_ERROR_CONNECTION_REFUSED', 'NS_ERROR_UNKNOWN_HOST']) {
    assert.equal(pageFailures(undefined, fail({ error })).record.hosts.length, 1, error)
  }
  for (const over of [{ type: 'sub_frame' }, { type: 'xmlhttprequest' }, { type: 'image' }, { type: 'speculative' }, { tabId: -1 }, { tabId: undefined }, { onRoute: false }, { onRoute: undefined },
    { error: 'NS_ERROR_ABORT' }, { error: 'NS_BINDING_ABORTED' }, { error: 'NS_ERROR_PROXY_CONNECTION_REFUSED' }, { error: 'NS_ERROR_OFFLINE' }, { error: undefined }, { host: '' }, { host: undefined }, { host: 7 }]) {
    assert.deepEqual(pageFailures(one.record, fail({ host: 'b.example', ...over })), one, JSON.stringify(over))
  }
})

test('three different hosts failing within five minutes convict, and nothing less', () => {
  const fail = (host, at, over = {}) => ({ kind: 'error', type: 'main_frame', tabId: 3, onRoute: true, error: 'NS_ERROR_UNKNOWN_HOST', host, at, ...over })
  const run = events => events.reduce((r, ev) => pageFailures(r.record, ev), { record: undefined, convict: false })
  assert.equal(run([fail('a.example', 0), fail('b.example', 1000)]).convict, false)
  assert.equal(run([fail('a.example', 0), fail('b.example', 1000), fail('c.example', 2000)]).convict, true)
  assert.equal(run([fail('a.example', 0), fail('a.example', 10), fail('a.example', 20), fail('a.example', 30), fail('b.example', 40), fail('b.example', 50)]).convict, false)
  assert.equal(run([fail('a.example', 0), fail('A.Example', 10), fail('a.example.', 20)]).convict, false)
  assert.equal(run([fail('a.example', 0), fail('b.example', 1000), fail('c.example', 300000)]).convict, true)
  assert.equal(run([fail('a.example', 0), fail('b.example', 1000), fail('c.example', 300001)]).convict, false)
  assert.equal(run([fail('a.example', 0), fail('b.example', 1000), fail('c.example', 300001), fail('d.example', 300500)]).convict, true)
  const cleared = { kind: 'response', onRoute: true, fromCache: false, at: 1500 }
  assert.equal(run([fail('a.example', 0), fail('b.example', 1000), cleared, fail('c.example', 2000)]).convict, false)
  assert.deepEqual(run([fail('a.example', 0), fail('b.example', 1000), cleared]).record, { hosts: [] })
  for (const over of [{ fromCache: true }, { fromCache: undefined }, { onRoute: false }, { onRoute: undefined }]) {
    assert.equal(run([fail('a.example', 0), fail('b.example', 1000), { ...cleared, ...over }, fail('c.example', 2000)]).convict, true, JSON.stringify(over))
  }
  assert.equal(pageFailures(undefined, { kind: 'refused', at: 0 }).convict, true)
  const two = run([fail('a.example', 0), fail('b.example', 1000)])
  for (const ev of [undefined, null, {}, { kind: 'weird' }, 7]) assert.deepEqual(pageFailures(two.record, ev), two, JSON.stringify(ev))
  for (const prev of [null, 7, {}, { hosts: 'x' }, { hosts: [['a', 'b'], 7, ['x.example']] }]) assert.equal(pageFailures(prev, fail('a.example', 0)).record.hosts.length, 1, JSON.stringify(prev))
  let r = { record: undefined, convict: false }
  for (let i = 0; i < 500; i++) r = pageFailures(r.record, fail(`h${i}.example`, i))
  assert.ok(r.record.hosts.length <= 3)
})

test('dead .i2p and .onion sites say nothing about the exit, whatever else fails beside them', () => {
  const fail = (host, at, error = 'NS_ERROR_UNKNOWN_HOST') => ({ kind: 'error', type: 'main_frame', tabId: 3, onRoute: true, error, host, at })
  const run = events => events.reduce((r, ev) => pageFailures(r.record, ev), { record: undefined, convict: false })
  const onion = `${'a2b3c4d5'.repeat(7)}.onion`
  const hidden = ['a.i2p', 'B.I2P', 'c.i2p.', 'x.b32.i2p', onion, `www.${onion}`, `${onion}.`, 'old.onion', 'i2p']
  for (const error of ['NS_ERROR_NET_TIMEOUT', 'NS_ERROR_NET_RESET', 'NS_ERROR_CONNECTION_REFUSED', 'NS_ERROR_UNKNOWN_HOST']) {
    assert.deepEqual(run(hidden.map((host, i) => fail(host, i, error))), { record: { hosts: [] }, convict: false }, error)
  }
  const mixed = [fail('a.example', 0), fail('a.i2p', 1), fail('b.example', 2), fail(onion, 3)]
  assert.deepEqual(run(mixed), { record: { hosts: [['a.example', 0], ['b.example', 2]] }, convict: false })
  assert.equal(run([...mixed, fail('c.example', 4)]).convict, true)
  assert.equal(run(['a.i2p.example', 'xi2p', 'b.onion.example'].map((host, i) => fail(host, i))).convict, true)
  assert.equal(pageFailures(undefined, { kind: 'refused', host: 'a.i2p' }).convict, true)
})

test('nothing on a timer for Tor or for an exit nobody checks', () => {
  const cfg = (provider, check) => ({ provider, check, ip: '127.0.0.1', port: 1080 })
  for (const check of ['local', 'onion', 'torproject', 'mullvad', 'reach', 'wtfismyip', 'identme', 'ipify', undefined, 'weird']) assert.equal(polls(cfg('tor', check)), false, `tor/${check}`)
  assert.equal(polls({ ...cfg('tor', 'own'), own: { url: ONION, rule: '2xx', field: '' } }), false)
  assert.equal(polls(cfg('custom', 'off')), false)
  assert.equal(polls(cfg('custom', 'local')), false)
  for (const check of ['mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify']) assert.equal(polls(cfg('custom', check)), true, check)
  assert.equal(polls({ ...cfg('custom', 'own'), own: { url: 'https://check.example/ip', rule: 'ip', field: '' } }), true)
  assert.equal(polls(cfg('mullvad', 'mullvad')), true)
  for (const c of [undefined, null, {}, cfg('custom', undefined), cfg('custom', 'weird'), cfg('custom', 'own'), cfg('ivpn', 'mullvad'), cfg(undefined, 'mullvad'), cfg('custom', '__proto__')]) assert.equal(polls(c), false, JSON.stringify(c))
})

test('a service with a floor is never asked again inside it', () => {
  assert.equal(floorFor('mullvad'), 0)
  for (const check of ['torproject', 'reach', 'wtfismyip', 'identme', 'ipify', 'own']) assert.equal(floorFor(check), 60000, check)
  assert.equal(floorFor('onion'), 0)
  for (const check of [undefined, 'weird', '__proto__', 'constructor']) assert.equal(floorFor(check), 60000, String(check))
  const FAST = 30000
  const SLOW = 600000
  for (const check of ['torproject', 'reach', 'wtfismyip', 'identme', 'ipify', 'own']) {
    // the jitter runs from 0.7 to 1.3, so a floor applied before it would come out at 42 s
    for (const random of [0, 0.001, 0.25, 0.5, 0.999]) {
      assert.ok(dueIn(check, FAST, random) >= 60000, `${check} at ${random}`)
      assert.equal(dueIn(check, SLOW, random), Math.round(SLOW * (0.7 + random * 0.6)), `${check} slow`)
    }
    assert.equal(dueIn(check, FAST, 0), 60000)
  }
  for (const random of [0, 0.25, 0.5, 0.999]) {
    assert.equal(dueIn('mullvad', FAST, random), Math.round(FAST * (0.7 + random * 0.6)))
    assert.equal(dueIn('mullvad', SLOW, random), Math.round(SLOW * (0.7 + random * 0.6)))
  }
  assert.equal(dueIn('mullvad', FAST, 0), 21000)
})

test('page errors start a check no sooner than the floor after the last request to that service', () => {
  const COOL = 15000
  assert.equal(errorProbeDue('mullvad', 100000, 0, 0, COOL), true)
  assert.equal(errorProbeDue('mullvad', 100000, 85001, 0, COOL), false)
  assert.equal(errorProbeDue('mullvad', 100000, 85000, 0, COOL), true)
  assert.equal(errorProbeDue('mullvad', 100000, 85000, 99999, COOL), true)
  assert.equal(errorProbeDue('mullvad', 100000, undefined, undefined, COOL), true)
  for (const check of ['torproject', 'reach', 'wtfismyip', 'identme', 'ipify', 'own']) {
    assert.equal(errorProbeDue(check, 100000, 0, 0, COOL), true, check)
    assert.equal(errorProbeDue(check, 100000, undefined, undefined, COOL), true, check)
    assert.equal(errorProbeDue(check, 100000, 0, 40001, COOL), false, check)
    assert.equal(errorProbeDue(check, 100000, 0, 40000, COOL), true, check)
    assert.equal(errorProbeDue(check, 100000, 40001, 0, COOL), false, check)
    assert.equal(errorProbeDue(check, 100000, 85000, 0, COOL), false, check)
  }
})

test('a check through a Tor port gets longer to answer', () => {
  const cfg = (provider, check) => ({ provider, check, ip: '127.0.0.1', port: 1080 })
  for (const check of ['mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify', 'own']) assert.equal(timeoutFor(cfg('custom', check)), 10000, check)
  assert.equal(timeoutFor(cfg('mullvad', 'mullvad')), 10000)
  for (const check of ['onion', 'mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify']) assert.equal(timeoutFor(cfg('tor', check)), 40000, check)
})

test('an address inside I2P or Tor gets the time its network needs, and a second try only while the container is open', () => {
  const cfg = (provider, check = 'own') => ({ provider, check, ip: '127.0.0.1', port: 1080 })
  const site = 'https://check.example/ip'
  const i2p = ['http://example.i2p/', 'http://example.i2p:8080/x', 'https://example.i2p/']
  const onion = [ONION, ONION.replace('http:', 'https:')]
  assert.equal(providers.TIMING.i2pTimeoutMs, 40000)
  for (const url of [...i2p, ...onion]) assert.equal(timeoutFor(cfg('custom'), url), 40000, url)
  for (const url of [site, undefined, '', 'https://i2p.example/', 'https://check.example/x.i2p', 'https://expyuzz4wqqyqhjn.onion/']) assert.equal(timeoutFor(cfg('custom'), url), 10000, String(url))
  for (const url of [site, ...i2p, ...onion]) assert.equal(timeoutFor(cfg('tor'), url), 40000, url)
  for (const check of ['mullvad', 'reach', 'ipify']) assert.equal(timeoutFor(cfg('custom', check), CHECKERS[check].url), 10000, check)

  for (const url of [...i2p, ...onion]) {
    assert.equal(asksAgain(cfg('custom'), url, true), true, url)
    for (const open of [false, undefined, 'yes']) assert.equal(asksAgain(cfg('custom'), url, open), false, `${url} ${open}`)
  }
  for (const open of [true, false]) {
    assert.equal(asksAgain(cfg('custom'), site, open), false)
    for (const check of ['mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify']) assert.equal(asksAgain(cfg('custom', check), CHECKERS[check].url, open), false, check)
    assert.equal(asksAgain(cfg('mullvad', 'mullvad'), CHECKERS.mullvad.url, open), false)
    for (const [check, url] of [['own', ONION], ['own', site], ['onion', CHECKERS.onion.url], ['ipify', CHECKERS.ipify.url]]) assert.equal(asksAgain(cfg('tor', check), url, open), true, `tor ${check}`)
  }
  for (const [url, net] of [...i2p.map(u => [u, 'i2p']), ...onion.map(u => [u, 'onion']), [site, ''], ['ws://example.i2p/', ''], ['example.i2p', ''], [undefined, ''], [7, '']]) assert.equal(hiddenNet(url), net, String(url))
})

test('a check takes its service\'s lane, and a Tor port\'s takes the Tor lane first', () => {
  const cfg = (provider, check, own) => ({ provider, check, own, ip: '127.0.0.1', port: 1080 })
  assert.deepEqual(lanesOf(cfg('mullvad', 'mullvad')), [])
  assert.deepEqual(lanesOf(cfg('custom', 'mullvad')), [])
  assert.deepEqual(lanesOf(cfg('tor', 'mullvad')), ['tor'])
  for (const check of ['torproject', 'reach', 'wtfismyip', 'identme', 'ipify']) {
    assert.deepEqual(lanesOf(cfg('custom', check)), [`to:${check}`])
    assert.deepEqual(lanesOf(cfg('tor', check)), ['tor', `to:${check}`])
  }
  assert.deepEqual(lanesOf(cfg('tor', 'onion')), ['tor', 'to:onion'])
  assert.deepEqual(lanesOf(cfg('custom', 'own', { url: 'https://check.example/a', rule: 'ip', field: '' })), ['to:own:check.example'])
  assert.deepEqual(lanesOf(cfg('custom', 'own', { url: 'https://check.example:8443/b?c', rule: '2xx', field: '' })), ['to:own:check.example'])
  assert.deepEqual(lanesOf(cfg('custom', 'own', { url: 'https://other.example/a', rule: 'ip', field: '' })), ['to:own:other.example'])
  assert.deepEqual(lanesOf(cfg('custom', 'own', { url: 'http://example.i2p:81/a', rule: '2xx', field: '' })), ['to:own:example.i2p'])
  assert.deepEqual(lanesOf(cfg('tor', 'own', { url: 'https://check.example/a', rule: 'ip', field: '' })), ['tor', 'to:own:check.example'])
})

function lanesBench (random = 0.5) {
  const waits = []
  const lanes = createLanes({
    random: () => random,
    wait: ms => new Promise(resolve => waits.push({ ms, resolve }))
  })
  const events = []
  const jobs = new Map()
  const start = (name, lanesNames) => lanes.run(lanesNames, () => new Promise((resolve) => {
    events.push(`${name} starts`)
    jobs.set(name, () => {
      events.push(`${name} ends`)
      resolve(name)
    })
  }))
  const turn = () => new Promise(resolve => setImmediate(resolve))
  return { waits, events, jobs, start, turn }
}

test('two checks in one lane never overlap, and wait out a gap between them', async () => {
  const b = lanesBench(0.5)
  const first = b.start('a', ['to:wtfismyip'])
  b.start('b', ['to:wtfismyip'])
  b.start('c', ['to:wtfismyip'])
  await b.turn()
  assert.deepEqual(b.events, ['a starts'])
  assert.equal(b.waits.length, 0)
  b.jobs.get('a')()
  assert.equal(await first, 'a')
  await b.turn()
  assert.deepEqual(b.events, ['a starts', 'a ends'])
  assert.deepEqual(b.waits.map(w => w.ms), [4000])
  b.waits[0].resolve()
  await b.turn()
  assert.deepEqual(b.events, ['a starts', 'a ends', 'b starts'])
  assert.equal(b.waits.length, 1)
  b.jobs.get('b')()
  await b.turn()
  assert.equal(b.waits.length, 2)
  b.waits[1].resolve()
  await b.turn()
  assert.deepEqual(b.events, ['a starts', 'a ends', 'b starts', 'b ends', 'c starts'])
  b.jobs.get('c')()
  await b.turn()
  b.start('d', ['to:wtfismyip'])
  await b.turn()
  assert.equal(b.events.at(-1), 'd starts')
  assert.equal(b.waits.length, 2)
})

test('the gap is 2 to 6 s', async () => {
  for (const [random, ms] of [[0, 2000], [0.25, 3000], [0.999, 5996]]) {
    const b = lanesBench(random)
    b.start('a', ['to:ipify'])
    b.start('b', ['to:ipify'])
    await b.turn()
    b.jobs.get('a')()
    await b.turn()
    assert.deepEqual(b.waits.map(w => w.ms), [ms])
  }
})

test('lanes of different services do not hold each other', async () => {
  const b = lanesBench()
  b.start('a', ['to:wtfismyip'])
  b.start('b', ['to:ipify'])
  b.start('c', ['to:own:check.example'])
  b.start('d', [])
  b.start('e', [])
  await b.turn()
  assert.deepEqual([...b.events].sort(), ['a starts', 'b starts', 'c starts', 'd starts', 'e starts'])
  assert.equal(b.waits.length, 0)
})

test('a Tor check holds the Tor lane and its service\'s lane', async () => {
  const b = lanesBench()
  b.start('tor1', ['tor', 'to:wtfismyip'])
  b.start('custom', ['to:wtfismyip'])
  b.start('tor2', ['tor'])
  b.start('tor3', ['tor', 'to:ipify'])
  await b.turn()
  assert.deepEqual(b.events, ['tor1 starts'])
  b.jobs.get('tor1')()
  await b.turn()
  assert.deepEqual(b.events, ['tor1 starts', 'tor1 ends', 'tor2 starts'])
  assert.deepEqual(b.waits.map(w => w.ms), [4000])
  b.waits[0].resolve()
  await b.turn()
  assert.deepEqual(b.events, ['tor1 starts', 'tor1 ends', 'tor2 starts', 'custom starts'])
  b.jobs.get('tor2')()
  await b.turn()
  assert.deepEqual(b.events, ['tor1 starts', 'tor1 ends', 'tor2 starts', 'custom starts', 'tor2 ends', 'tor3 starts'])
  assert.equal(b.waits.length, 1)
})

test('a check that throws does not hold its lane', async () => {
  const lanes = createLanes({ random: () => 0, wait: () => Promise.resolve() })
  await assert.rejects(lanes.run(['tor', 'to:ipify'], () => Promise.reject(new Error('x'))), /x/)
  await assert.rejects(lanes.run(['to:ipify'], () => {
    throw new Error('y')
  }), /y/)
  assert.equal(await lanes.run(['tor', 'to:ipify'], () => 'ran'), 'ran')
})

test('each provider is offered its own checks and takes no other', () => {
  for (const check of ['torproject', 'mullvad', 'reach', 'wtfismyip', 'identme', 'ipify', 'own', 'off']) assert.equal(offers('custom', check), true, check)
  for (const check of ['local', 'onion', 'torproject', 'mullvad', 'reach', 'wtfismyip', 'identme', 'ipify', 'own']) assert.equal(offers('tor', check), true, check)
  for (const check of ['local', 'onion', undefined, '', 'weird', '__proto__', 'constructor', ['off'], 7]) assert.equal(offers('custom', check), false, String(check))
  for (const check of ['off', undefined, '', 'weird', '__proto__', ['local']]) assert.equal(offers('tor', check), false, String(check))
  for (const check of ['mullvad', 'off', 'torproject']) assert.equal(offers('mullvad', check), false, check)
  for (const provider of [undefined, 'ivpn', '__proto__', 'constructor', ['custom']]) assert.equal(offers(provider, 'mullvad'), false, String(provider))
})

test('the timings for Tor are the ones that were decided and measured', () => {
  const T = providers.TIMING
  assert.equal(T.torRetryMs, 2000)
  assert.equal(T.errorLookMs, 60000)
  assert.equal(T.blockedLookMs, 15000)
  assert.ok(T.lookTimeoutMs > 6400 && T.lookTimeoutMs <= 10000, String(T.lookTimeoutMs))
})

test('only tor\'s own answer to a web request reads as Tor', () => {
  assert.equal(looksLikeTor(501, 'Tor is not an HTTP Proxy'), true)
  for (const [status, text] of [
    [200, 'OK'], [200, ''], [200, 'Tor is not an HTTP Proxy'], [501, 'Not Implemented'], [501, ''], [501, 'tor is not an http proxy'],
    [501, 'Tor is not an HTTP Proxy '], [501, undefined], [502, 'Tor is not an HTTP Proxy'], ['501', 'Tor is not an HTTP Proxy'],
    [0, ''], [undefined, undefined], [null, null], [501, ['Tor is not an HTTP Proxy']]
  ]) {
    assert.equal(looksLikeTor(status, text), false, `${status} ${text}`)
  }
})

function counter () {
  let n = 0
  return () => (++n).toString(16).padStart(32, '0')
}
const HEX = /^[0-9a-f]+$/

test('Tor logins keep containers and sites apart', () => {
  const logins = createTorLogins(counter())
  const a = logins.password('firefox-container-1')
  const b = logins.password('firefox-container-2')
  assert.notEqual(a, b)
  assert.equal(logins.password('firefox-container-1'), a)
  assert.equal(logins.password('firefox-container-1', ''), a)
  assert.equal(logins.password('firefox-container-1', undefined), a)
  const one = logins.password('firefox-container-1', 'one.example')
  const two = logins.password('firefox-container-1', 'two.example')
  assert.notEqual(one, two)
  assert.notEqual(one, a)
  assert.equal(logins.password('firefox-container-1', 'one.example'), one)
  const seen = new Map()
  for (const id of ['firefox-container-1', 'firefox-container-2', 'firefox-default', 'firefox-private']) {
    for (const site of [undefined, 'one.example', 'two.example', 'ONE.example', 'one.example.', 'a|b', 'x'.repeat(253)]) {
      const pw = logins.password(id, site)
      assert.match(pw, HEX, `${id} ${site}`)
      assert.ok(Buffer.byteLength(pw) < 255, `${id} ${site}`)
      assert.ok(!seen.has(pw) || seen.get(pw) === `${id} ${site || ''}`, `${id} ${site} shares a login with ${seen.get(pw)}`)
      seen.set(pw, `${id} ${site || ''}`)
      assert.ok(pw.startsWith(logins.password(id)), `${id} ${site}`)
    }
  }
  assert.ok(!logins.password('firefox-container-2', 'one.example').startsWith(a))
  assert.ok(!logins.password('firefox-container-1', 'deadbeef.example').includes('deadbeef'))
  for (const site of [null, 7, {}, ['one.example']]) assert.equal(logins.password('firefox-container-1', site), a, String(site))
})

test('a container with no name gets no login, and a weak source of tokens joins nobody', () => {
  const logins = createTorLogins(counter())
  for (const id of [undefined, null, '', 7, {}, ['firefox-container-1']]) {
    assert.equal(logins.password(id), '', String(id))
    assert.equal(logins.password(id, 'one.example'), '', String(id))
  }
  assert.match(logins.password('firefox-container-99'), HEX)
  assert.match(logins.password('__proto__'), HEX)
  assert.notEqual(logins.password('__proto__'), logins.password('constructor'))
  const broken = () => {
    throw new Error('no entropy')
  }
  const stuck = createTorLogins(() => '0'.repeat(32))
  assert.equal(stuck.password('firefox-container-1'), '0'.repeat(32))
  assert.equal(stuck.password('firefox-container-2'), '')
  assert.equal(stuck.password('firefox-container-2', 'one.example'), '')
  assert.equal(stuck.password('firefox-container-1', 'one.example'), '0'.repeat(64))
  assert.equal(stuck.password('firefox-container-1', 'two.example'), '')
  for (const bad of [() => 'abc', () => 'g'.repeat(32), () => '0'.repeat(31), () => '0'.repeat(33), () => '', () => undefined, () => 7, () => 'A'.repeat(32), broken]) {
    const none = createTorLogins(bad)
    assert.equal(none.password('firefox-container-1'), '', String(bad))
    assert.equal(none.password('firefox-container-1', 'one.example'), '', String(bad))
    none.renew('firefox-container-1')
    none.renew('firefox-container-1', 'one.example')
    assert.equal(none.password('firefox-container-1'), '', String(bad))
  }
  const one = ['a'.repeat(32)]
  const dry = createTorLogins(() => one.shift())
  assert.equal(dry.password('firefox-container-1'), 'a'.repeat(32))
  assert.equal(dry.password('firefox-container-1', 'one.example'), '')
  assert.equal(dry.password('firefox-container-1'), 'a'.repeat(32))
  const draws = ['a'.repeat(32), 'a'.repeat(32), 'b'.repeat(32), 'b'.repeat(32), 'a'.repeat(32), 'c'.repeat(32)]
  const repeating = createTorLogins(() => draws.shift())
  assert.equal(repeating.password('firefox-container-1'), 'a'.repeat(32))
  assert.equal(repeating.password('firefox-container-2'), 'b'.repeat(32))
  assert.equal(repeating.password('firefox-container-3'), 'c'.repeat(32))
  const again = ['a'.repeat(32), 'b'.repeat(32), 'a'.repeat(32), 'c'.repeat(32), 'b'.repeat(32), 'b'.repeat(32), 'd'.repeat(32)]
  const renewing = createTorLogins(() => again.shift())
  assert.equal(renewing.password('firefox-container-1', 'one.example'), 'a'.repeat(32) + 'b'.repeat(32))
  renewing.renew('firefox-container-1')
  assert.equal(renewing.password('firefox-container-1'), 'c'.repeat(32))
  assert.equal(renewing.password('firefox-container-1', 'one.example'), 'c'.repeat(32) + 'b'.repeat(32))
  renewing.renew('firefox-container-1', 'one.example')
  assert.equal(renewing.password('firefox-container-1', 'one.example'), 'c'.repeat(32) + 'd'.repeat(32))
})

test('renew changes one site or the whole container, and forget drops it', () => {
  let now = 1000
  const logins = createTorLogins(counter(), () => now)
  const id = 'firefox-container-1'
  const base = logins.password(id)
  const one = logins.password(id, 'one.example')
  const two = logins.password(id, 'two.example')
  const other = logins.password('firefox-container-2', 'one.example')
  assert.equal(logins.since(id), 1000)
  assert.equal(logins.since(id, 'one.example'), 1000)
  assert.equal(logins.since(id, 'never.example'), undefined)
  assert.equal(logins.since('firefox-container-9'), undefined)
  now = 2000
  logins.renew(id, 'one.example')
  assert.notEqual(logins.password(id, 'one.example'), one)
  assert.equal(logins.password(id, 'two.example'), two)
  assert.equal(logins.password(id), base)
  assert.equal(logins.password('firefox-container-2', 'one.example'), other)
  assert.equal(logins.since(id, 'one.example'), 2000)
  assert.equal(logins.since(id, 'two.example'), 1000)
  assert.equal(logins.since(id), 1000)
  logins.renew(id, 'three.example')
  assert.equal(logins.since(id, 'three.example'), 2000)
  now = 3000
  const three = logins.password(id, 'three.example')
  logins.renew(id)
  assert.notEqual(logins.password(id), base)
  assert.notEqual(logins.password(id, 'two.example'), two)
  assert.notEqual(logins.password(id, 'three.example'), three)
  assert.equal(logins.since(id), 3000)
  assert.equal(logins.password('firefox-container-2', 'one.example'), other)
  const again = logins.password(id)
  assert.deepEqual(logins.ids().sort(), ['firefox-container-1', 'firefox-container-2'])
  logins.forget(id)
  assert.deepEqual(logins.ids(), ['firefox-container-2'])
  assert.equal(logins.since(id), undefined)
  assert.notEqual(logins.password(id), again)
  logins.renew('firefox-container-7')
  logins.forget('firefox-container-8')
  logins.renew(undefined)
  assert.deepEqual(logins.ids().sort(), ['firefox-container-1', 'firefox-container-2', 'firefox-container-7'])
})

test('a container keeps 250 sites for its tabs, and the tab that floods loses its own first', () => {
  const logins = createTorLogins(counter())
  const id = 'firefox-container-1'
  const quiet = logins.password(id, 'bank.example', 1)
  const mail = logins.password(id, 'mail.example', 2)
  const first = logins.password(id, 'flood-0.example', 9)
  for (let i = 1; i < 700; i++) logins.password(id, `flood-${i}.example`, 9)
  assert.equal(logins.sites(id), 250)
  assert.equal(logins.password(id, 'bank.example', 1), quiet)
  assert.equal(logins.password(id, 'mail.example', 2), mail)
  assert.equal(logins.sites(id), 250)
  assert.notEqual(logins.password(id, 'flood-0.example', 9), first)
  const plain = createTorLogins(counter())
  const keep = plain.password(id, 'site-0.example')
  const lose = plain.password(id, 'site-1.example')
  for (let i = 2; i < 250; i++) plain.password(id, `site-${i}.example`)
  assert.equal(plain.password(id, 'site-0.example'), keep)
  plain.password(id, 'site-250.example')
  assert.equal(plain.sites(id), 250)
  assert.equal(plain.password(id, 'site-0.example'), keep)
  assert.notEqual(plain.password(id, 'site-1.example'), lose)
  const second = plain.password('firefox-container-2', 'site-2.example')
  for (let i = 0; i < 600; i++) plain.password(id, `more-${i}.example`)
  assert.equal(plain.password('firefox-container-2', 'site-2.example'), second)
  assert.equal(plain.sites('firefox-container-2'), 1)
  const base = logins.password(id)
  for (let i = 0; i < 600; i++) logins.password(id, `late-${i}.example`, 3)
  assert.equal(logins.password(id), base)
})

test('the sites of requests with no tab have a share of their own, and cannot push a tab\'s site out', () => {
  const logins = createTorLogins(counter())
  const id = 'firefox-container-1'
  const tabs = ['bank', 'mail', 'news', 'shop', 'forum'].map((name, i) => logins.password(id, `${name}.example`, i + 1))
  const left = logins.password(id, 'left.example', 2)
  const now = logins.password(id, 'mail.example', 2)
  const own = logins.password(id, 'bank.example', -1)
  assert.equal(own, tabs[0])
  const early = logins.password(id, 'w0.flood.example', -1)
  for (let i = 1; i < 599; i++) logins.password(id, `w${i}.flood.example`, -1)
  const late = logins.password(id, 'w599.flood.example', -1)
  for (const [i, name] of ['bank', 'mail', 'news', 'shop', 'forum'].entries()) assert.equal(logins.password(id, `${name}.example`, i + 1), tabs[i], name)
  assert.equal(now, tabs[1])
  assert.equal(logins.password(id, 'left.example', 2), left)
  assert.equal(logins.sites(id), 6 + 250)
  assert.equal(logins.password(id, 'w599.flood.example', -1), late)
  assert.notEqual(logins.password(id, 'w0.flood.example', -1), early)
  assert.equal(logins.sites(id), 6 + 250)
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 600; i++) logins.password(id, `r${round}-${i}.flood.example`, -1)
    assert.equal(logins.password(id, 'left.example', 2), left)
    assert.equal(logins.password(id, 'forum.example', 5), tabs[4])
  }
  const kept = logins.password(id, 'r2-599.flood.example', -1)
  for (let i = 0; i < 700; i++) logins.password(id, `walk-${i}.example`, 9)
  assert.equal(logins.sites(id), 500)
  assert.equal(logins.password(id, 'r2-599.flood.example', -1), kept)
  assert.equal(logins.password(id, 'r2-599.flood.example'), kept)
  assert.equal(logins.password(id, 'bank.example', 1), tabs[0])
})

/** @param {any} logins @param {Map<number, string> | undefined} shown @param {string} id */
function asker (logins, shown, id) {
  return (/** @type {number} */ tab, /** @type {string} */ site) => {
    if (shown && tab >= 0) shown.set(tab, site)
    return logins.password(id, site, tab)
  }
}

test('a login made by another tab\'s dropped load is the tab\'s that uses it, and that other tab\'s flood cannot push it out', () => {
  const id = 'firefox-container-1'
  for (const shown of [new Map(), undefined]) {
    const logins = createTorLogins(counter(), Date.now, shown)
    const ask = asker(logins, shown, id)
    const bank = ask(9, 'bank.example')
    ask(9, 'evil.example')
    assert.equal(ask(1, 'bank.example'), bank)
    const first = ask(9, 'walk-0.example')
    for (let i = 1; i < 300; i++) ask(9, `walk-${i}.example`)
    assert.equal(logins.sites(id), 250)
    assert.equal(logins.password(id, 'bank.example', 1), bank, String(shown))
    assert.notEqual(logins.password(id, 'walk-0.example', 9), first)
    for (let round = 0; round < 3; round++) {
      assert.equal(ask(9, 'bank.example'), bank)
      if (!shown) ask(1, 'bank.example')
      for (let i = 0; i < 300; i++) ask(9, `round-${round}-${i}.example`)
      assert.equal(logins.sites(id), 250)
    }
    assert.equal(logins.password(id, 'bank.example', 1), bank, String(shown))
  }
})

test('a login made by a check or a worker is the tab\'s that uses it, and a flood of worker sites cannot push it out', () => {
  const id = 'firefox-container-1'
  for (const maker of [undefined, -1]) {
    for (const shown of [new Map(), undefined]) {
      const logins = createTorLogins(counter(), Date.now, shown)
      const ask = asker(logins, shown, id)
      const bank = logins.password(id, 'bank.example', maker)
      assert.equal(ask(1, 'bank.example'), bank)
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < 300; i++) logins.password(id, `w${round}-${i}.flood.example`, -1)
        assert.equal(logins.sites(id), 1 + 250)
      }
      assert.equal(logins.password(id, 'bank.example', 1), bank, `${maker} ${shown}`)
      assert.equal(logins.password(id, 'bank.example', -1), bank)
      for (let i = 0; i < 300; i++) logins.password(id, `late-${i}.flood.example`, -1)
      assert.equal(logins.password(id, 'bank.example', 1), bank, `${maker} ${shown}`)
    }
  }
  const logins = createTorLogins(counter())
  const checked = logins.password(id, 'bank.example', 1)
  for (let i = 0; i < 300; i++) logins.password(id, `w-${i}.flood.example`, -1)
  assert.equal(logins.password(id, 'bank.example'), checked)
})

test('a site an open tab shows keeps its login from a tab that only used it', () => {
  const id = 'firefox-container-1'
  const flood = (/** @type {(tab: number, site: string) => string} */ ask, /** @type {string} */ name, /** @type {number} */ tab) => {
    for (let i = 0; i < 300; i++) ask(tab, `${name}-${i}.example`)
  }
  {
    const shown = new Map()
    const logins = createTorLogins(counter(), Date.now, shown)
    const ask = asker(logins, shown, id)
    const bank = ask(9, 'bank.example')
    assert.equal(ask(1, 'bank.example'), bank)
    flood(ask, 'walk', 9)
    assert.equal(logins.sites(id), 250)
    assert.equal(logins.password(id, 'bank.example', 1), bank)
  }
  {
    const shown = new Map()
    const logins = createTorLogins(counter(), Date.now, shown)
    const ask = asker(logins, shown, id)
    const bank = ask(1, 'bank.example')
    assert.equal(ask(9, 'bank.example'), bank)
    shown.set(1, 'cdn.example')
    flood(ask, 'walk', 9)
    assert.equal(logins.password(id, 'bank.example', 1), bank)
  }
  {
    const shown = new Map()
    const logins = createTorLogins(counter(), Date.now, shown)
    const ask = asker(logins, shown, id)
    const bank = ask(9, 'bank.example')
    ask(9, 'evil.example')
    assert.equal(ask(1, 'bank.example'), bank)
    shown.set(1, 'cdn.example')
    flood(ask, 'walk', 9)
    assert.equal(logins.password(id, 'bank.example', 1), bank)
  }
  {
    const shown = new Map()
    const logins = createTorLogins(counter(), Date.now, shown)
    const ask = asker(logins, shown, id)
    const bank = ask(9, 'bank.example')
    ask(1, 'bank.example')
    for (let i = 0; i < 300; i++) logins.password(id, `closed-${i}.example`, 2000 + i)
    assert.equal(logins.sites(id), 250)
    assert.equal(logins.password(id, 'bank.example', 1), bank)
  }
  {
    const shown = new Map()
    const logins = createTorLogins(counter(), Date.now, shown)
    const ask = asker(logins, shown, id)
    ask(1, 'bank.example')
    logins.renew(id)
    const bank = logins.password(id, 'bank.example', -1)
    for (let i = 0; i < 300; i++) logins.password(id, `w-${i}.flood.example`, -1)
    assert.equal(logins.sites(id), 1 + 250)
    assert.equal(logins.password(id, 'bank.example', 1), bank)
  }
  {
    const shown = new Map()
    const logins = createTorLogins(counter(), Date.now, shown)
    const ask = asker(logins, shown, id)
    const gone = ask(1, 'gone.example')
    shown.delete(1)
    assert.equal(ask(9, 'gone.example'), gone)
    flood(ask, 'walk', 9)
    assert.equal(logins.sites(id), 250)
    assert.notEqual(logins.password(id, 'gone.example', 1), gone)
  }
})

test('the cap on a container\'s sites holds when every one of them is on show', () => {
  const id = 'firefox-container-1'
  const shown = new Map()
  const logins = createTorLogins(counter(), Date.now, shown)
  const ask = asker(logins, shown, id)
  const first = ask(1000, 'site-0.example')
  for (let i = 1; i < 300; i++) ask(1000 + i, `site-${i}.example`)
  const last = logins.password(id, 'site-299.example', 1299)
  assert.equal(logins.sites(id), 250)
  assert.equal(logins.password(id, 'site-299.example', 1299), last)
  assert.notEqual(logins.password(id, 'site-0.example', 1000), first)
  for (let i = 0; i < 600; i++) logins.password(id, `w-${i}.flood.example`, -1)
  assert.equal(logins.sites(id), 500)
  for (const odd of [null, {}, [], 'x', 7]) {
    const plain = createTorLogins(counter(), Date.now, /** @type {any} */ (odd))
    const kept = plain.password(id, 'bank.example', 1)
    for (let i = 0; i < 300; i++) plain.password(id, `walk-${i}.example`, 9)
    assert.equal(plain.sites(id), 250)
    assert.equal(plain.password(id, 'bank.example', 1), kept)
  }
})

test('a login for one request is new every time and is not kept', () => {
  let now = 1_800_000_000_000
  const logins = createTorLogins(counter(), () => now)
  const id = 'firefox-container-1'
  const own = logins.password(id)
  const site = logins.password(id, 'shop.example', 4)
  const seen = new Set([own, site])
  for (let i = 0; i < 1000; i++) {
    // slower than the limit on them, since that has a test of its own
    now += 1001
    const pw = logins.single(id)
    assert.match(pw, /^[0-9a-f]{64}$/)
    assert.ok(pw.startsWith(own) && !seen.has(pw))
    seen.add(pw)
  }
  assert.equal(logins.sites(id), 1)
  assert.equal(logins.password(id, 'shop.example', 4), site)
  assert.equal(logins.password(id), own)
  assert.ok(logins.single('firefox-container-2').startsWith(logins.password('firefox-container-2')))
  for (const none of ['', undefined, null, 7]) assert.equal(logins.single(none), '')
  const stuck = createTorLogins(() => 'ab'.repeat(16))
  assert.equal(stuck.single(id), '')
  assert.equal(createTorLogins(() => {
    throw new Error('no entropy')
  }).single(id), '')
})

test('a container is given sixty logins for one request in any minute, and then none', () => {
  let now = 1_800_000_000_000
  const logins = createTorLogins(counter(), () => now)
  const a = 'firefox-container-1'
  const b = 'firefox-container-2'
  const own = logins.password(a)
  const site = logins.password(a, 'shop.example', 4)
  const given = new Set()
  const ask = (/** @type {string} */ id, /** @type {number} */ n) => {
    let got = 0
    for (let i = 0; i < n; i++) {
      const pw = logins.single(id)
      if (pw === '') continue
      assert.match(pw, /^[0-9a-f]{64}$/)
      assert.ok(pw.startsWith(logins.password(id)) && !given.has(pw))
      given.add(pw)
      got++
    }
    return got
  }
  assert.equal(ask(a, 5000), 60)
  assert.equal(ask(b, 61), 60)
  now += 59_999
  logins.password(a, 'other.example', 5)
  logins.renew(a, 'shop.example')
  assert.equal(ask(a, 100), 0)
  logins.renew(a)
  assert.equal(ask(a, 100), 0)
  logins.forget(a)
  assert.equal(ask(a, 100), 0)
  now += 1
  assert.equal(ask(a, 5000), 60)
  now += 60_000
  assert.equal(ask(a, 30), 30)
  now += 30_000
  assert.equal(ask(a, 100), 30)
  now += 29_999
  assert.equal(ask(a, 100), 0)
  now += 1
  assert.equal(ask(a, 100), 30)
  now += 30_000
  assert.equal(ask(a, 100), 30)
  now += 60_000
  assert.equal(ask(a, 100), 60)
  now -= 3_600_000
  assert.equal(ask(a, 100), 0)
  assert.equal(logins.sites(b), 0)
  assert.notEqual(logins.password(a, 'shop.example', 4), site)
  assert.notEqual(logins.password(a), own)
  assert.equal(given.size, 60 * 3 + 30 * 4 + 60)
})

test('only a third-party request with no tab and no site rides alone, and only with a circuit per site', () => {
  // as a shared worker started from a data: address sends them (measured on ESR 153 and 160)
  const worker = (over = {}) => ({ url: 'https://api.example/x', type: 'xmlhttprequest', tabId: -1, frameId: -1, parentFrameId: -1, thirdParty: true, incognito: false, cookieStoreId: 'firefox-container-1', ...over })
  assert.equal(alone(worker(), true), true)
  for (const documentUrl of [undefined, null, '', 'data:text/javascript,x', 'about:blank', 'blob:null/5c1d', 'not a url']) assert.equal(alone(worker({ documentUrl }), true), true, String(documentUrl))
  for (const perSite of [false, undefined, 'true', 1]) assert.equal(alone(worker(), perSite), false, String(perSite))
  for (const thirdParty of [false, undefined, null, 'true', 1]) assert.equal(alone(worker({ thirdParty }), true), false, String(thirdParty))
  for (const documentUrl of ['https://shop.example/worker.js', 'blob:https://shop.example/5c1d', 'http://shop.example/']) assert.equal(alone(worker({ documentUrl }), true), false, documentUrl)
  for (const tabId of [0, 4, undefined, '-1', null]) assert.equal(alone(worker({ tabId }), true), false, String(tabId))
  for (const none of [undefined, null, 'x', 7, []]) assert.equal(alone(none, true), false)
})

const TOP = 'https://top.example/page.html'
const tab = (over = {}) => ({ url: 'https://cdn.example/x.png', type: 'image', tabId: 4, frameId: 0, documentUrl: TOP, originUrl: TOP, frameAncestors: [], ...over })

test('the site of a request is the page the tab shows', () => {
  const site = (d, map = new Map()) => siteOf(d, map, true)
  assert.equal(site(tab({ type: 'main_frame', url: TOP, documentUrl: undefined, originUrl: undefined })), 'top.example')
  assert.equal(site(tab({ type: 'main_frame', url: 'https://hop.example/next', documentUrl: undefined })), 'hop.example')
  assert.equal(site(tab({ type: 'main_frame', url: 'http://TOP.example:8080/a?b#c', documentUrl: 'https://opener.example/' })), 'top.example')
  assert.equal(site(tab()), 'top.example')
  assert.equal(site(tab({ type: 'websocket', url: 'wss://live.example/' })), 'top.example')
  const framed = [{ frameId: 0, url: TOP }]
  assert.equal(site(tab({ type: 'sub_frame', url: 'https://mid.example/frame', frameId: 7, frameAncestors: framed })), 'top.example')
  assert.equal(site(tab({ frameId: 7, documentUrl: 'https://mid.example/frame', frameAncestors: framed })), 'top.example')
  const nested = [{ frameId: 7, url: 'https://mid.example/frame' }, { frameId: 0, url: TOP }]
  assert.equal(site(tab({ frameId: 9, documentUrl: 'https://leaf.example/', frameAncestors: nested })), 'top.example')
  for (const documentUrl of [TOP, undefined, 'about:blank', 'about:srcdoc', 'blob:https://top.example/0b0e', 'data:text/html,x']) {
    assert.equal(site(tab({ frameId: 7, documentUrl, frameAncestors: framed })), 'top.example', String(documentUrl))
  }
  assert.equal(site(tab({ type: 'xmlhttprequest', documentUrl: 'https://top.example/worker.js' })), 'top.example')
  assert.equal(site(tab({ type: 'xmlhttprequest', documentUrl: 'blob:https://top.example/5c1d-22' })), 'top.example')
  assert.equal(site(tab({ type: 'xmlhttprequest', documentUrl: 'blob:http://top.example:8080/5c1d-22' })), 'top.example')
})

test('the tab map stands in where a request names no page, or only a frame', () => {
  const map = new Map()
  const site = d => siteOf(d, map, true)
  assert.equal(site(tab({ documentUrl: undefined })), '')
  assert.equal(site(tab({ type: 'main_frame', url: TOP, documentUrl: undefined })), 'top.example')
  assert.equal(map.get(4), 'top.example')
  assert.equal(site(tab({ type: 'xmlhttprequest', documentUrl: undefined })), 'top.example')
  assert.equal(site(tab({ type: 'xmlhttprequest', documentUrl: undefined, frameId: 7 })), 'top.example')
  for (const documentUrl of ['blob:https://mid.example/77aa', 'https://mid.example/worker.js']) {
    assert.equal(site(tab({ type: 'xmlhttprequest', documentUrl, frameId: 7 })), 'top.example', documentUrl)
    for (const frameId of [1, 7, 2147483647, -1, undefined, null, '0', 0.5]) {
      assert.equal(site(tab({ type: 'xmlhttprequest', documentUrl, frameId })), 'top.example', `${documentUrl} ${frameId}`)
    }
  }
  assert.equal(map.get(4), 'top.example')
  assert.equal(siteOf(tab({ type: 'xmlhttprequest', documentUrl: 'https://mid.example/worker.js', frameId: 7 }), new Map(), true), 'mid.example')
  const underNoPage = tab({ frameId: 7, documentUrl: 'https://mid.example/frame', frameAncestors: [{ frameId: 0, url: 'about:blank' }] })
  assert.equal(siteOf(underNoPage, new Map(), true), '')
  assert.equal(siteOf(underNoPage, map, true), 'top.example')
  assert.equal(site(tab({ tabId: 5, documentUrl: undefined })), '')
})

test('a page that stays while the tab is sent elsewhere keeps its own site', () => {
  const map = new Map()
  const site = d => siteOf(d, map, true)
  site(tab({ type: 'main_frame', url: TOP, documentUrl: undefined }))
  assert.equal(site(tab({ type: 'main_frame', url: 'https://files.example/big.zip', documentUrl: TOP })), 'files.example')
  assert.equal(map.get(4), 'files.example')
  assert.equal(site(tab({ type: 'beacon', url: 'https://stats.example/unload' })), 'top.example')
  assert.equal(map.get(4), 'top.example')
  assert.equal(site(tab({ type: 'main_frame', url: 'https://next.example/', documentUrl: TOP })), 'next.example')
  assert.equal(site(tab({ frameId: 7, documentUrl: 'https://mid.example/frame', frameAncestors: [{ frameId: 0, url: TOP }] })), 'top.example')
  assert.equal(map.get(4), 'top.example')
  map.set(4, 'next.example')
  assert.equal(site(tab()), 'top.example')
})

test('a request with no tab belongs to the site of the worker that made it', () => {
  const map = new Map([[4, 'top.example'], [-1, 'never.example']])
  const site = d => siteOf(tab({ tabId: -1, frameAncestors: undefined, ...d }), map, true)
  // a shared worker and a service worker name their own script, or what they
  // were started from (measured on ESR 153 and 160)
  for (const frameId of [0, -1, undefined]) {
    assert.equal(site({ type: 'xmlhttprequest', frameId, documentUrl: 'https://shop.example/worker.js?v=2' }), 'shop.example')
    assert.equal(site({ type: 'xmlhttprequest', frameId, documentUrl: 'blob:https://shop.example/5c1d-22' }), 'shop.example')
    assert.equal(site({ type: 'xmlhttprequest', frameId, documentUrl: 'http://shop.example:8080/' }), 'shop.example')
    assert.equal(site({ type: 'script', frameId, url: 'https://cdn.example/lib.js', documentUrl: 'https://shop.example/sw.js' }), 'shop.example')
  }
  for (const documentUrl of [undefined, null, '', 'about:blank', 'data:text/javascript,x', 'blob:null/5c1d', 'moz-extension://0b9d0c2e/_generated_background_page.html', 'resource://pdf.js/web/viewer.html', 'not a url', 7]) {
    assert.equal(site({ type: 'xmlhttprequest', documentUrl }), '', String(documentUrl))
  }
  assert.equal(site({ type: 'main_frame', url: TOP, documentUrl: undefined }), '')
  assert.equal(site({ type: 'xmlhttprequest', url: 'https://tracker.example/x', documentUrl: undefined }), '')
  assert.deepEqual([...map], [[4, 'top.example'], [-1, 'never.example']])
})

test('one circuit per container, or a tab id that is none, gives no site', () => {
  const map = new Map([[4, 'top.example'], [-1, 'never.example']])
  for (const tabId of [-2, undefined, null, '4', '-1', 4.5, NaN, Infinity]) {
    for (const frameId of [0, -1, 7, undefined]) {
      assert.equal(siteOf(tab({ tabId, frameId }), map, true), '', `${tabId} ${frameId}`)
      assert.equal(siteOf(tab({ tabId, frameId, type: 'main_frame', url: TOP }), map, true), '', `${tabId} ${frameId}`)
      assert.equal(siteOf(tab({ tabId, frameId, frameAncestors: [{ frameId: 0, url: TOP }] }), map, true), '', `${tabId} ${frameId}`)
    }
  }
  for (const perSite of [false, undefined, null, 'true', 1]) {
    const m = new Map()
    assert.equal(siteOf(tab(), m, perSite), '', String(perSite))
    assert.equal(siteOf(tab({ type: 'main_frame', url: TOP }), m, perSite), '', String(perSite))
    assert.equal(siteOf(tab({ tabId: -1, documentUrl: 'https://shop.example/sw.js' }), m, perSite), '', String(perSite))
    assert.equal(m.size, 0)
  }
  assert.equal(map.size, 2)
})

test('the site never throws, whatever a request says', () => {
  const long = `${'a'.repeat(5000)}.example`
  const odd = [
    {}, { tabId: 4 }, tab({ url: 'not a url', type: 'main_frame' }), tab({ url: undefined, type: 'main_frame' }), tab({ url: 7, type: 'main_frame' }),
    tab({ documentUrl: 'not a url' }), tab({ documentUrl: 7 }), tab({ documentUrl: {} }), tab({ documentUrl: 'blob:' }), tab({ documentUrl: 'blob:not a url' }),
    tab({ documentUrl: 'blob:blob:https://top.example/x' }), tab({ documentUrl: 'moz-extension://0b9d0c2e/page.html' }), tab({ documentUrl: 'file:///C:/x.html' }),
    tab({ documentUrl: 'about:blank' }), tab({ documentUrl: 'resource://pdf.js/web/viewer.html' }), tab({ documentUrl: 'ftp://top.example/' }),
    tab({ frameAncestors: [{}] }), tab({ frameAncestors: [null] }), tab({ frameAncestors: [{ url: 7 }] }), tab({ frameAncestors: [{ frameId: 0 }] }),
    tab({ frameAncestors: 'x' }), tab({ frameAncestors: { length: 1 } }), tab({ frameAncestors: [{ url: 'about:blank' }] }), tab({ frameAncestors: [{ url: TOP }, undefined] }),
    tab({ url: `https://${long}/`, type: 'main_frame' }), tab({ documentUrl: `https://${long}/` }), tab({ frameAncestors: [{ url: `https://${long}/` }] }),
    tab({ type: 7 }), tab({ type: undefined }), tab({ tabId: 2 ** 40 }),
    tab({ tabId: -1, documentUrl: 'blob:' }), tab({ tabId: -1, documentUrl: {} }), tab({ tabId: -1, documentUrl: `https://${long}/` }), tab({ tabId: -1, frameAncestors: [null] })
  ]
  for (const d of odd) {
    for (const map of [new Map(), new Map([[4, 'top.example']]), undefined, null, {}, 'x']) {
      let out
      assert.doesNotThrow(() => {
        out = siteOf(d, map, true)
      }, JSON.stringify(d).slice(0, 200))
      assert.ok(typeof out === 'string' && out.length <= 253, JSON.stringify(d).slice(0, 200))
      assert.ok(out === '' || out === 'top.example', `${JSON.stringify(d).slice(0, 200)} gave ${out}`)
    }
  }
  assert.doesNotThrow(() => siteOf(undefined, new Map(), true))
  assert.doesNotThrow(() => siteOf(null, new Map(), true))
  assert.equal(siteOf(undefined, new Map(), true), '')
  const map = new Map()
  assert.equal(siteOf(tab({ url: `https://${long}/`, type: 'main_frame' }), map, true), '')
  assert.equal(map.size, 0)
  assert.equal(siteOf(tab({ frameAncestors: [{ url: 'about:blank' }], documentUrl: undefined }), map, true), '')
  assert.equal(map.size, 0)
})

test('the tab map holds no more tabs than it is given room for', () => {
  const map = new Map()
  for (let i = 0; i < 5000; i++) siteOf(tab({ tabId: i, type: 'main_frame', url: `https://site-${i}.example/` }), map, true)
  assert.ok(map.size <= 2000, String(map.size))
  assert.equal(map.get(4999), 'site-4999.example')
  assert.equal(map.has(0), false)
})

test('the site of a tab, for a new circuit asked from the popup or the blocked page', () => {
  const blocked = 'moz-extension://0b9d0c2e-7f5a-4c1d-9a55-3f0f6f2b8e11/blocked/blocked.html'
  assert.equal(pageSite('https://Top.example/a?b#c', blocked), 'top.example')
  assert.equal(pageSite('http://top.example:8080/', blocked), 'top.example')
  const q = new URLSearchParams({ reason: 'tor-down', container: 'firefox-container-1', url: 'https://wanted.example/path?x=1' })
  assert.equal(pageSite(`${blocked}?${q}`, blocked), 'wanted.example')
  assert.equal(pageSite(`${blocked}?reason=tor-down`, blocked), '')
  assert.equal(pageSite(`${blocked}?url=not%20a%20url`, blocked), '')
  assert.equal(pageSite(`${blocked}?url=${encodeURIComponent(`${blocked}?url=https://inner.example/`)}`, blocked), '')
  assert.equal(pageSite(`moz-extension://5a1c7e90-1111-4222-8333-444455556666/blocked/blocked.html?${q}`, blocked), '')
  assert.equal(pageSite(blocked.replace('blocked/blocked.html', `options/options.html?${q}`), blocked), '')
  assert.equal(pageSite(`${blocked}x?${q}`, blocked), '')
  for (const url of [undefined, null, '', 7, 'about:blank', 'about:newtab', 'file:///C:/x.html', 'not a url', `https://${'a'.repeat(5000)}.example/`]) {
    assert.equal(pageSite(url, blocked), '', String(url))
    assert.equal(pageSite(url, undefined), '', String(url))
  }
})

test('a container on Tor is stored with its port and nothing that could send it elsewhere', () => {
  const ports = torPorts([{ id: 'tor', check: 'torproject' }, { id: 'aaaaaaaaaaaa', port: 9999, label: 'mine', check: 'onion' }])
  assert.deepEqual(torConfig(ports[0]), { provider: 'tor', host: 'tor:tor', ip: '127.0.0.1', port: 9050, socksHost: '', city: '', country: '', cc: '', check: 'torproject' })
  assert.deepEqual(torConfig(ports[1]), { provider: 'tor', host: 'tor:browser', ip: '127.0.0.1', port: 9150, socksHost: '', city: '', country: '', cc: '', check: 'local' })
  assert.deepEqual(torConfig(ports[2]), { provider: 'tor', host: 'tor:aaaaaaaaaaaa', ip: '127.0.0.1', port: 9999, socksHost: '', city: '', country: '', cc: '', check: 'onion' })
  for (const p of ports) {
    const c = torConfig(p)
    assert.equal(usableProxy(c), true)
    assert.ok(!('username' in c) && !('password' in c) && !('custom' in c))
    assert.deepEqual(resolveCheck(readContainer(c), [], ports), { check: p.check, own: undefined })
  }
  assert.equal(torConfig({ id: 'tor', port: 9050, label: '', check: 'local', host: 'tor.example', ip: '10.0.0.1' }).ip, '127.0.0.1')
  assert.equal(opensWith({ ...torConfig(ports[0]), health: 'up' }), 'up')
})

test('the Tor ports are stored as the list reads them back', () => {
  const stored = [{ id: 'tor', check: 'torproject' }, { id: 'browser', check: 'local' }, { id: 'aaaaaaaaaaaa', port: 9999, label: 'mine', check: 'onion' }]
  assert.deepEqual(storedTorPorts(torPorts(stored)), stored)
  assert.deepEqual(torPorts(storedTorPorts(torPorts(stored))), torPorts(stored))
  assert.deepEqual(storedTorPorts(torPorts(undefined)), [{ id: 'tor', check: 'local' }, { id: 'browser', check: 'local' }])
  for (const e of storedTorPorts(torPorts([{ id: 'tor', port: 1, host: 'x', check: 'local' }])).slice(0, 2)) assert.deepEqual(Object.keys(e), ['id', 'check'])
})

test('the checker list has one order per provider, and a Tor port is not offered no checks', () => {
  assert.deepEqual(checkList('custom'), { first: ['torproject', 'mullvad', 'reach'], other: ['wtfismyip', 'identme', 'ipify'], last: ['own', 'off'] })
  assert.deepEqual(checkList('tor'), { first: ['local', 'torproject', 'onion', 'mullvad', 'reach'], other: ['wtfismyip', 'identme', 'ipify'], last: ['own'] })
  for (const provider of ['custom', 'tor']) {
    const { first, other, last } = checkList(provider)
    const listed = [...first, ...other, ...last]
    assert.deepEqual(listed, CHECKS_FOR[provider], provider)
    assert.equal(new Set(listed).size, listed.length, provider)
    for (const check of listed) assert.equal(offers(provider, check), true, `${provider} ${check}`)
  }
  const forTor = Object.values(checkList('tor')).flat()
  assert.equal(forTor.includes('off'), false)
  assert.equal(offers('tor', 'off'), false)
  const forCustom = Object.values(checkList('custom')).flat()
  for (const check of ['local', 'onion']) {
    assert.equal(forCustom.includes(check), false, check)
    assert.equal(offers('custom', check), false, check)
  }
  for (const provider of ['mullvad', 'ivpn', '', undefined, '__proto__', 'constructor', ['custom']]) {
    assert.deepEqual(checkList(provider), { first: [], other: [], last: [] }, String(provider))
  }
  checkList('custom').first.push('off')
  assert.deepEqual(checkList('custom').first, ['torproject', 'mullvad', 'reach'])
})

test('a service is said to hear from another exit only while it does', () => {
  const SSH = { id: 'ab12cd34ef56', label: 'ssh box', host: '127.0.0.1', port: 1080, username: '', check: 'off' }
  const VPS = { id: 'cd34ef56ab12', label: 'VPS Helsinki', host: '198.51.100.24', port: 1080, username: 'me', check: 'wtfismyip' }
  const HOME = { id: 'ef56ab12cd34', label: 'home', host: '198.51.100.9', port: 1080, username: '', check: 'wtfismyip' }
  const MINE = { id: '0123456789ab', label: 'mine', host: '198.51.100.7', port: 1080, username: '', check: 'own', own: { url: 'https://check.example/', rule: '2xx', field: '' } }
  const ports = (/** @type {string} */ tor, /** @type {string} */ browser = 'local') => [{ id: 'tor', port: 9050, label: '', check: tor }, { id: 'browser', port: 9150, label: '', check: browser }]
  const onMullvad = { provider: 'mullvad', host: 'se-got-wg-001' }
  const onTor = { provider: 'tor', host: 'tor:tor', port: 9050 }
  const nothing = { exits: [], mullvad: false, tor: false }
  const world = (/** @type {object} */ over = {}) => ({ customExits: [SSH, VPS], torPorts: ports('local'), containers: {}, ...over })

  assert.deepEqual(sharedChecks('custom', 'wtfismyip', '', world()), { ...nothing, exits: ['VPS Helsinki'] })
  assert.deepEqual(sharedChecks('custom', 'wtfismyip', `custom:${VPS.id}`, world()), nothing)
  assert.deepEqual(sharedChecks('custom', 'wtfismyip', `custom:${SSH.id}`, world({ customExits: [SSH, VPS, HOME] })), { ...nothing, exits: ['VPS Helsinki', 'home'] })
  assert.deepEqual(sharedChecks('custom', 'ipify', '', world()), nothing)
  for (const check of ['off', 'own', 'local', 'onion', '', undefined, 'weird', '__proto__']) {
    assert.deepEqual(sharedChecks('custom', check, '', world({ customExits: [SSH, MINE, { ...MINE, id: 'aaaaaaaaaaaa' }], containers: { a: onMullvad, b: onTor }, torPorts: ports('onion', 'onion') })), nothing, String(check))
  }

  assert.deepEqual(sharedChecks('custom', 'mullvad', '', world()), nothing)
  assert.deepEqual(sharedChecks('custom', 'mullvad', '', world({ containers: { a: onMullvad } })), { ...nothing, mullvad: true })
  assert.deepEqual(sharedChecks('custom', 'mullvad', '', world({ containers: { a: onTor } })), nothing)
  assert.deepEqual(sharedChecks('custom', 'torproject', '', world({ containers: { a: onMullvad } })), nothing)

  assert.deepEqual(sharedChecks('custom', 'torproject', '', world({ containers: { a: onTor } })), nothing)
  assert.deepEqual(sharedChecks('custom', 'torproject', '', world({ containers: { a: onTor }, torPorts: ports('torproject') })), { ...nothing, tor: true })
  assert.deepEqual(sharedChecks('custom', 'torproject', '', world({ torPorts: ports('torproject') })), nothing)
  assert.deepEqual(sharedChecks('custom', 'torproject', '', world({ containers: { a: onTor }, torPorts: ports('local', 'torproject') })), nothing)
  assert.deepEqual(sharedChecks('custom', 'torproject', '', world({ containers: { a: { provider: 'tor', host: 'tor:browser', port: 9150 } }, torPorts: ports('local', 'torproject') })), { ...nothing, tor: true })

  for (const check of ['torproject', 'mullvad', 'reach', 'wtfismyip', 'identme', 'ipify']) {
    const lone = { customExits: [SSH], containers: { a: onTor } }
    assert.deepEqual(sharedChecks('custom', check, '', world({ ...lone, torPorts: ports(check) })), { ...nothing, tor: true }, check)
    assert.deepEqual(sharedChecks('custom', check, '', world({ ...lone, torPorts: ports('local', check) })), nothing, check)
    assert.deepEqual(sharedChecks('custom', check, '', world({ customExits: [SSH], torPorts: ports(check) })), nothing, check)
    assert.equal(sharedChecks('tor', check, 'tor:browser', world({ ...lone, torPorts: ports(check) })).tor, false, check)
  }
  assert.deepEqual(sharedChecks('custom', 'mullvad', '', world({ containers: { a: onMullvad, b: onTor }, torPorts: ports('mullvad') })), { exits: [], mullvad: true, tor: true })

  assert.deepEqual(sharedChecks('tor', 'wtfismyip', 'tor:tor', world({ containers: { a: onTor } })), { ...nothing, exits: ['VPS Helsinki'] })
  assert.deepEqual(sharedChecks('tor', 'mullvad', 'tor:tor', world({ containers: { a: onMullvad } })), { ...nothing, mullvad: true })
  assert.deepEqual(sharedChecks('tor', 'torproject', 'tor:tor', world({ containers: { a: onTor }, torPorts: ports('torproject') })), nothing)
  assert.deepEqual(sharedChecks('tor', 'local', 'tor:tor', world({ containers: { a: onMullvad, b: onTor } })), nothing)

  for (const bad of [undefined, null, 'x', 7, {}, { customExits: 'x', torPorts: {}, containers: [null, 'x'] }, { customExits: [null, 7, { check: 'mullvad' }, { check: 'mullvad', label: 9 }], containers: null }]) {
    assert.deepEqual(sharedChecks('custom', 'mullvad', '', /** @type {any} */ (bad)), nothing, JSON.stringify(bad))
  }
})

test('a host typed into an exit\'s form is told apart from an address with more in it', () => {
  for (const host of ['127.0.0.1', '10.0.0.1', '::1', 'fe80::1', '2001:db8::7', 'example.com', 'my-box.example.', 'localhost', 'box_1', 'a']) assert.equal(hostProblem(host), '', host)
  for (const host of ['', undefined, null, 7]) assert.equal(hostProblem(host), 'empty', String(host))
  for (const host of ['socks5://127.0.0.1', 'http://example.com', 'socks5h://box:1080']) assert.equal(hostProblem(host), 'scheme', host)
  for (const host of ['127.0.0.1:1080', 'example.com:9050']) assert.equal(hostProblem(host), 'port', host)
  for (const host of ['two words', 'example.com/path', '-box', 'box-', 'bo$x', '[::1]', 'gg::1', 'user@box']) assert.equal(hostProblem(host), 'shape', host)

  for (const host of ['example.com', 'box', 'my-vps.net', 'tunnel.a']) assert.equal(looksLikeName(host), true, host)
  for (const host of ['', '127.0.0.1', '10.0', '::1', 'fe80::1', 'abc', 'l', 'local', 'localhost', 'LOCALHOST', undefined, 7]) assert.equal(looksLikeName(host), false, String(host))
})

/** @param {unknown} a @param {unknown} b @param {...object} more */
const seenPorts = (a, b, ...more) => [
  { ...PRESETS[0], ...(a === undefined ? {} : { found: a }) },
  { ...PRESETS[1], ...(b === undefined ? {} : { found: b }) },
  ...more
]
const SECOND = { id: '0123456789ab', port: 9060, label: 'second Tor', check: 'torproject', user: true }

test('the cookie note is asked when a container moves to another provider, and at no other time', () => {
  const all = ['mullvad', 'tor', 'custom']
  for (const from of all) {
    for (const to of all) assert.equal(asksCookieNote(from, to, false), from !== to, `${from} to ${to}`)
  }
  for (const to of all) {
    assert.equal(asksCookieNote(undefined, to, false), false)
    assert.equal(asksCookieNote('', to, false), false)
  }
  for (const from of all) {
    for (const to of all) assert.equal(asksCookieNote(from, to, true), false)
  }
  assert.equal(asksCookieNote('mullvad', 'tor', 'true'), true)
  assert.equal(asksCookieNote('mullvad', 'tor', 1), true)
  assert.equal(asksCookieNote('mullvad', 'tor', undefined), true)
  assert.equal(asksCookieNote('weird', 'mullvad', false), true)
  assert.equal(asksCookieNote({}, 'mullvad', false), false)
  assert.equal(asksCookieNote('mullvad', undefined, false), false)
  assert.equal(asksCookieNote('mullvad', '', false), false)
})

test('a search of Mullvad servers also says what the same words match under the other tabs', () => {
  const world = {
    torEnabled: true,
    torPorts: seenPorts(true, false, SECOND, { id: 'ba9876543210', port: 9070, label: 'port 9070', check: 'local', user: true }),
    customExits: [
      { id: 'ab12cd34ef56', label: 'ssh box', host: '203.0.113.5', port: 1080 },
      { id: 'ab12cd34ef57', label: 'VPS Helsinki with a name that runs on', host: 'vps.example', port: 1080 }
    ]
  }
  const tabs = (/** @type {string} */ q) => alsoMatches(q, world).map(x => x.text)
  assert.deepEqual(tabs('to'), ['the Tor tab'])
  assert.deepEqual(tabs('TOR '), ['the Tor tab'])
  assert.deepEqual(tabs('o'), [])
  assert.deepEqual(tabs('t'), [])
  assert.deepEqual(tabs(''), [])
  assert.deepEqual(tabs('ro'), [])
  assert.deepEqual(tabs('toronto'), [])
  assert.deepEqual(tabs('onion'), ['the Tor tab'])
  assert.deepEqual(tabs('cu'), ['the Custom tab'])
  const bare = { torEnabled: true, torPorts: seenPorts(), customExits: [] }
  assert.deepEqual(alsoMatches('or', bare), [])
  assert.deepEqual(alsoMatches('nion', bare), [])
  assert.deepEqual(alsoMatches('us', bare), [])
  assert.deepEqual(alsoMatches('tom', bare), [])
  assert.deepEqual(tabs('90'), ['the Tor tab'])
  assert.deepEqual(tabs('915'), ['the Tor tab'])
  assert.deepEqual(tabs('50'), [])
  assert.deepEqual(tabs('cond'), ['the Tor tab'])
  assert.deepEqual(tabs('port'), [])
  assert.deepEqual(alsoMatches('ssh', world), [{ tab: 'custom', text: 'ssh box, under Custom', host: 'custom:ab12cd34ef56' }])
  assert.deepEqual(alsoMatches('113.5', world), [{ tab: 'custom', text: 'ssh box, under Custom', host: 'custom:ab12cd34ef56' }])
  assert.deepEqual(alsoMatches('helsinki', world), [{ tab: 'custom', text: 'VPS Helsinki with a nam\u2026, under Custom', host: 'custom:ab12cd34ef57' }])
  assert.equal('VPS Helsinki with a nam\u2026'.length, 24)
  assert.equal(alsoMatches('exactly twenty-four chrs', { customExits: [{ id: 'a', label: 'exactly twenty-four chrs', host: 'h', port: 1 }] })[0].text, 'exactly twenty-four chrs, under Custom')
  assert.deepEqual(alsoMatches('cus', { customExits: [{ id: 'a', label: 'custom one', host: 'h', port: 1 }] }).map(x => x.text), ['custom one, under Custom'])
  const many = { torEnabled: true, torPorts: seenPorts(), customExits: ['a', 'b', 'c', 'd'].map(id => ({ id, label: `tor box ${id}`, host: 'h', port: 1 })) }
  assert.deepEqual(alsoMatches('tor', many).map(x => x.text), ['the Tor tab', 'tor box a, under Custom', 'tor box b, under Custom'])
  assert.deepEqual(alsoMatches('tor', { ...world, torEnabled: false }), [])
  assert.deepEqual(alsoMatches('90', { ...world, torEnabled: false }), [])
  assert.deepEqual(alsoMatches('tor', { torPorts: world.torPorts }), [])
  assert.deepEqual(alsoMatches('ssh', { torEnabled: true, torPorts: 'x', customExits: { 0: world.customExits[0] } }), [])
  assert.deepEqual(alsoMatches('ssh', { customExits: [null, 7, { id: 5, label: 'ssh', host: 'h' }, { id: 'ok', label: 9, host: 'ssh.example' }] }), [])
  assert.deepEqual(alsoMatches('ssh', undefined), [])
  assert.deepEqual(alsoMatches(7, world), [])
})

test('the Tor port a container is on is found by its record, or drawn from what the container holds', () => {
  const ports = seenPorts(true, false, SECOND)
  assert.equal(torPortOf(TOR, ports), ports[0])
  assert.equal(torPortOf({ ...TOR, host: 'tor:0123456789ab', port: 9060 }, ports), ports[2])
  assert.deepEqual(torPortOf({ ...TOR, host: 'tor:ffffffffffff', port: 9999, check: 'local' }, ports), { id: '', port: 9999, label: '', check: 'local' })
  assert.deepEqual(torPortOf({ ...TOR, port: 9051 }, ports), { id: '', port: 9051, label: '', check: '' })
  assert.equal(torPortOf(RELAY, ports), undefined)
  assert.equal(torPortOf(undefined, ports), undefined)
  assert.deepEqual(torPortOf(TOR, 'x'), { id: '', port: 9050, label: '', check: '' })
})

test('the Tor tab names one port and claims nothing about it, and says so when nothing is there', () => {
  const none = undefined
  assert.deepEqual(torCaption({ ...TOR, host: 'tor:browser', port: 9150 }, seenPorts(true, true)), { text: 'port 9150', level: '' })
  assert.deepEqual(torCaption({ ...TOR, host: 'tor:browser', port: 9150 }, seenPorts(true, false)), { text: 'not found', level: 'warn' })
  assert.deepEqual(torCaption(none, seenPorts(false, true)), { text: 'port 9150', level: '' })
  assert.deepEqual(torCaption(RELAY, seenPorts(null, true)), { text: 'port 9150', level: '' })
  assert.deepEqual(torCaption(none, seenPorts(false, null)), { text: 'port 9150', level: '' })
  assert.deepEqual(torCaption(none, seenPorts(false, undefined)), { text: 'port 9150', level: '' })
  assert.deepEqual(torCaption(none, seenPorts()), { text: 'port 9050', level: '' })
  assert.deepEqual(torCaption(none, seenPorts(false, false, { ...SECOND, found: null })), { text: 'port 9060', level: '' })
  assert.deepEqual(torCaption(none, seenPorts(false, false)), { text: 'not found', level: 'warn' })
  assert.deepEqual(torCaption(none, []), { text: 'not found', level: 'warn' })
  assert.deepEqual(torCaption(none, 'x'), { text: 'not found', level: 'warn' })
  assert.deepEqual(torCaption({ ...TOR, host: 'tor:ffffffffffff', port: 9999 }, seenPorts(true, true)), { text: 'port 9999', level: '' })
})

test('the port the Tor tab opens on follows what is known, and a later answer does not move a choice the user has touched', () => {
  const none = undefined
  assert.equal(torPick('', false, { ...TOR, host: 'tor:browser', port: 9150 }, seenPorts(true, false)), 'browser')
  assert.equal(torPick('', false, none, seenPorts(false, true)), 'browser')
  assert.equal(torPick('', false, RELAY, seenPorts(false, false, { ...SECOND, found: null })), '0123456789ab')
  assert.equal(torPick('', false, none, seenPorts(false, undefined)), 'browser')
  assert.equal(torPick('', false, none, seenPorts(null, undefined)), 'tor')
  assert.equal(torPick('', false, none, seenPorts(false, false)), 'tor')
  assert.equal(torPick('', false, none, seenPorts()), 'tor')
  assert.equal(torPick('tor', false, none, seenPorts(false, true)), 'browser')
  assert.equal(torPick('tor', true, none, seenPorts(false, true)), 'tor')
  assert.equal(torPick('browser', true, TOR, seenPorts(true, false)), 'browser')
  assert.equal(torPick('0123456789ab', true, none, seenPorts(false, true)), 'browser')
  assert.equal(torPick(7, true, none, seenPorts(true, true)), 'tor')
  assert.equal(torPick('', false, { ...TOR, host: 'tor:ffffffffffff', port: 9999 }, seenPorts(false, true)), 'browser')
  assert.equal(torPick('tor', true, none, []), '')
  assert.equal(torPick('', false, none, 'x'), '')
})

test('a picker opens on the tab it was asked for, then on the container\'s own, then on what the other containers use', () => {
  const ALL = ['mullvad', 'tor', 'custom']
  const on = (/** @type {string[]} */ ...list) => Object.fromEntries(list.map((provider, i) => [`firefox-container-${i + 1}`, { provider, ip: '10.124.0.20', port: 1080 }]))
  for (const [asked, mine, containers, offered, tab] of /** @type {[unknown, unknown, unknown, string[], string][]} */ ([
    ['tor', 'custom', on('mullvad'), ALL, 'tor'],
    ['custom', undefined, on('tor'), ALL, 'custom'],
    ['mullvad', 'tor', on('tor'), ALL, 'mullvad'],
    ['tor', 'custom', on('tor', 'custom'), ['mullvad', 'custom'], 'custom'],
    ['', 'tor', on('tor', 'mullvad'), ALL, 'tor'],
    [undefined, 'custom', on('custom', 'mullvad'), ALL, 'custom'],
    [undefined, 'mullvad', on('mullvad', 'tor'), ALL, 'mullvad'],
    [undefined, 'tor', on('tor'), ['mullvad', 'custom'], 'mullvad'],
    [undefined, undefined, {}, ALL, 'mullvad'],
    [undefined, undefined, undefined, ALL, 'mullvad'],
    [undefined, undefined, 'x', ALL, 'mullvad'],
    [undefined, undefined, on('mullvad'), ALL, 'mullvad'],
    [undefined, undefined, on('tor', 'mullvad', 'custom'), ALL, 'mullvad'],
    [undefined, undefined, on('tor'), ALL, 'tor'],
    [undefined, undefined, on('custom'), ALL, 'custom'],
    [undefined, undefined, on('custom', 'tor'), ALL, 'tor'],
    [undefined, undefined, on('custom', 'tor'), ['mullvad', 'custom'], 'custom'],
    [undefined, undefined, on('tor'), ['mullvad', 'custom'], 'mullvad'],
    [undefined, undefined, on('', 'unknown'), ALL, 'mullvad'],
    [undefined, undefined, { a: null, b: 'x', c: 7 }, ALL, 'mullvad'],
    ['unknown', 'unknown', on('tor'), ALL, 'tor']
  ])) assert.equal(openingTab(asked, mine, containers, offered), tab, JSON.stringify([asked, mine, containers, offered]))
})

test('a container that says Mullvad and has no usable address does not open a picker on Mullvad', () => {
  const { usableProxy } = require('../../src/decide.js')
  const ALL = ['mullvad', 'tor', 'custom']
  const SERVER = { provider: 'mullvad', ip: '10.124.0.20', port: 1080 }
  const TOR = { provider: 'tor', ip: '127.0.0.1', port: 9050 }
  const CUSTOM = { provider: 'custom', ip: '203.0.113.5', port: 1080 }
  for (const [entry, counts] of /** @type {[any, boolean][]} */ ([
    [SERVER, true],
    [{ ...SERVER, port: 1 }, true],
    [{ ...SERVER, port: 65535 }, true],
    [{ ...SERVER, ip: 'se-got-wg-socks5-001.relays.mullvad.net' }, true],
    [{ ...SERVER, username: 'u', password: 'p', health: 'down' }, true],
    [{ ...SERVER, username: null, password: undefined }, true],
    [{ provider: 'mullvad' }, false],
    [{ provider: 'mullvad', host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001' }, false],
    [{ ...SERVER, ip: '' }, false],
    [{ ...SERVER, ip: undefined }, false],
    [{ ...SERVER, ip: null }, false],
    [{ ...SERVER, ip: 7 }, false],
    [{ ...SERVER, ip: '10.124.0.20 ' }, false],
    [{ ...SERVER, ip: '10.124.0.20/8' }, false],
    [{ ...SERVER, port: undefined }, false],
    [{ ...SERVER, port: 0 }, false],
    [{ ...SERVER, port: 65536 }, false],
    [{ ...SERVER, port: 1080.5 }, false],
    [{ ...SERVER, port: '1080' }, false],
    [{ ...SERVER, username: 7 }, false],
    [{ ...SERVER, password: 7 }, false],
    [{ ...SERVER, provider: 'Mullvad' }, false],
    [{ ...SERVER, provider: '' }, false],
    [{ ip: '10.124.0.20', port: 1080 }, false],
    [null, false],
    ['mullvad', false]
  ])) {
    const label = JSON.stringify(entry)
    assert.equal(Boolean(entry) && entry.provider === 'mullvad' && usableProxy(entry), counts, label)
    assert.equal(openingTab(undefined, undefined, { a: TOR, b: entry }, ALL), counts ? 'mullvad' : 'tor', label)
    assert.equal(openingTab(undefined, undefined, { a: entry, b: CUSTOM }, ALL), counts ? 'mullvad' : 'custom', label)
    assert.equal(openingTab(undefined, undefined, { a: entry, b: TOR, c: SERVER }, ALL), 'mullvad', label)
    assert.equal(openingTab(undefined, undefined, { a: entry }, ALL), 'mullvad', label)
    assert.equal(openingTab(undefined, undefined, { a: entry, b: TOR }, ['mullvad', 'custom']), 'mullvad', label)
    assert.equal(openingTab('tor', 'mullvad', { a: entry, b: CUSTOM }, ALL), 'tor', label)
    assert.equal(openingTab(undefined, 'mullvad', { a: entry, b: TOR }, ALL), 'mullvad', label)
  }
  assert.equal(openingTab(undefined, undefined, { a: { provider: 'tor' }, b: { provider: 'custom' } }, ALL), 'tor')
  assert.equal(openingTab(undefined, undefined, { a: { provider: 'custom' } }, ALL), 'custom')
})

test('the list is asked for by the Mullvad tab alone, and once', () => {
  assert.equal(wantsList('mullvad', false), true)
  assert.equal(wantsList('mullvad', undefined), true)
  assert.equal(wantsList('mullvad', true), false)
  for (const tab of ['tor', 'custom', '', undefined, 'Mullvad', 'mullvad ']) {
    for (const asked of [false, true]) assert.equal(wantsList(tab, asked), false, String(tab))
  }
})

test('the mark left for a container deleted with an exit is known by its flag, and routes nowhere', () => {
  assert.deepEqual(goneMark(), { provider: '', gone: true })
  assert.notEqual(goneMark(), goneMark())
  assert.equal(isGone(goneMark()), true)
  assert.equal(isGone(JSON.parse(JSON.stringify(goneMark()))), true)
  // a full config with the flag counts too, to err on blocking
  assert.equal(isGone({ ...TOR, gone: true }), true)
  for (const raw of [undefined, null, '', 'gone', 0, 1, true, false, [], [true], {}, { gone: false }, { gone: 'true' }, { gone: 1 }, { provider: '' }, RELAY, TOR, CUSTOM, Object.create({ gone: true })]) {
    assert.equal(isGone(raw), false, JSON.stringify(raw))
  }
  const read = /** @type {any} */ (readContainer(goneMark()))
  assert.equal(usableProxy(read), false)
  assert.equal(exitState({ ...read, health: 'up' }).open, false)
})

test('a name is hashed with SHA-256 over the salt and its UTF-8 bytes', () => {
  const bytes = (/** @type {string} */ text) => new Uint8Array(Buffer.from(text, 'utf8'))
  // FIPS 180-4 and NIST's examples
  for (const [text, digest] of [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0']
  ]) assert.equal(sha256(bytes(text)), digest, text.slice(0, 60))
  // padding differs by length
  for (let n = 0; n < 200; n++) {
    const data = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255)
    assert.equal(sha256(data), createHash('sha256').update(data).digest('hex'), String(n))
  }
  const salt = '00ff10a55a3c7e81900b0c0d0e0f1f2e'
  for (const name of ['', 'Work', 'Caf\u00E9', '\u05E2\u05D1\u05D5\u05D3\u05D4', '\u4ED5\u4E8B', '\u{1F9E6} socks', '\u0000', '\u007F\u0080\u07FF\u0800\uFFFF\u{10000}\u{10FFFF}', '\u4ED5x'.repeat(3000)]) {
    assert.equal(nameHash(salt, name), createHash('sha256').update(Buffer.from(salt, 'hex')).update(name, 'utf8').digest('hex'), name.slice(0, 20))
  }
  // lone surrogates have no UTF-8 of their own
  assert.equal(new Set(['\uD800', '\uD801', '\uDC00', '\uFFFD'].map(name => nameHash(salt, name))).size, 4)
  assert.notEqual(nameHash(salt, 'Work'), nameHash(salt.replace('00', '01'), 'Work'))
})

const DIRECT = { provider: 'direct', ip: '', port: 0, host: '', socksHost: '', city: '', country: '', cc: '' }
// what is stored with the provider word and is not the one right entry
const ALMOST_DIRECT = [
  { provider: 'direct', ip: '203.0.113.5', port: 1080 },
  { provider: 'direct', ip: '', port: 0 },
  { provider: 'direct', host: 'custom:ab12cd34ef56' },
  { provider: 'direct', check: 'off' },
  { provider: 'direct', health: 'up' },
  { provider: 'direct', gone: true },
  { provider: 'direct', direct: true },
  { provider: 'direct', extra: undefined },
  { ...CUSTOM, provider: 'direct' },
  { ...TOR, provider: 'direct' },
  Object.assign([], { provider: 'direct' })
]
const NOT_DIRECT = [
  undefined, null, '', 'direct', 0, 7, true, false, [], ['direct'], [{ provider: 'direct' }], {}, { direct: true },
  { provider: 'Direct' }, { provider: 'DIRECT' }, { provider: 'direct ' }, { provider: '' }, { provider: true }, { provider: null },
  { provider: ['direct'] }, { provider: { toString: () => 'direct' } }, { provider: 'mullvad-direct' }, { provider: 'custom', direct: true }, Object.create({ provider: 'direct' }), Object.assign(Object.create({ provider: 'direct' }), { ip: '' }),
  goneMark(), RELAY, TUNNEL, CUSTOM, TOR
]

test('Force direct is stored as one exact entry, and nothing near it is taken for it', () => {
  assert.deepEqual(providers.directMark(), { provider: 'direct' })
  assert.notEqual(providers.directMark(), providers.directMark())
  assert.equal(providers.isDirect(providers.directMark()), true)
  assert.equal(providers.isDirect(JSON.parse(JSON.stringify(providers.directMark()))), true)
  assert.equal(isGone(providers.directMark()), false)
  for (const raw of [...ALMOST_DIRECT, ...NOT_DIRECT]) assert.equal(providers.isDirect(raw), false, JSON.stringify(raw))
})

test('a Force direct entry is read as a config of its own with no address, and a damaged one as nothing', () => {
  const read = /** @type {any} */ (readContainer(providers.directMark()))
  assert.deepEqual(read, DIRECT)
  assert.notEqual(readContainer(providers.directMark()), read)
  for (const raw of ALMOST_DIRECT) assert.equal(readContainer(raw), undefined, JSON.stringify(raw))
  // only the exact provider word counts
  assert.deepEqual(readContainer({ provider: 'Direct' }), { provider: 'Direct' })
  assert.deepEqual(readContainer({ direct: true }), { direct: true, provider: 'mullvad' })
  assert.deepEqual(readContainer({ ...CUSTOM, provider: 'custom', direct: true }), { ...CUSTOM, provider: 'custom', direct: true })
})

test('a Force direct config is no exit: it has no proxy, no check and no verdict that opens it', () => {
  const read = /** @type {any} */ (readContainer(providers.directMark()))
  assert.equal(usableProxy(read), false)
  assert.deepEqual(resolveCheck(read, [EXIT], PRESETS), { check: undefined, own: undefined })
  assert.equal(polls(read), false)
  assert.equal(checkAddress(read), null)
  for (const health of ['up', 'reachable', 'unchecked', 'unknown']) assert.equal(exitState({ ...read, health }).open, false, health)
  // it leaves no host behind among the exits a number had
  assert.deepEqual(providers.usedBefore([CUSTOM.host], read.host), [CUSTOM.host])
})

const HASH = nameHash('00ff10a55a3c7e81900b0c0d0e0f1f2e', 'Work')
const OTHER_HASH = nameHash('00ff10a55a3c7e81900b0c0d0e0f1f2e', 'Shop')
const JUNK_DIRECT = ['', 'no', 'Only', 'YES', 'only ', 'direct', true, false, 0, 1, null, {}, [], ['only'], ['yes'], { toString: () => 'only' }]

test('a record keeps the word for Force direct when it is one of the two, and never beside an allowance', () => {
  for (const direct of ['only', 'yes']) {
    assert.deepEqual(providers.keptRecord({ ask: [OTHER_HASH], now: HASH, was: [CUSTOM.host], direct }), { ask: [OTHER_HASH], now: HASH, was: [CUSTOM.host], direct })
    assert.deepEqual(providers.keptRecord({ ask: [], now: HASH, was: [], bare: 'yes', direct }), { ask: [], now: HASH, was: [], bare: 'yes' })
    // a record that can't be read brings no word along
    for (const raw of [{ ask: 'x', now: HASH, was: [], direct }, { ask: [], now: 'Work', was: [], direct }, { ask: [], was: [], direct }, { ask: [], now: HASH, was: [7], direct }, { ask: [], now: HASH, was: [], bare: 'no', direct }, { direct }]) {
      assert.deepEqual(providers.keptRecord(raw), { ask: [], now: null, was: [] }, JSON.stringify(raw))
    }
  }
  assert.equal('direct' in providers.keptRecord({ ask: [], now: HASH, was: [] }), false)
})

test('junk in the word for Force direct leaves the rest of the record as it was', () => {
  for (const direct of JUNK_DIRECT) {
    const label = JSON.stringify(direct)
    for (const plain of [{ ask: [OTHER_HASH], now: HASH, was: [CUSTOM.host] }, { ask: [], now: HASH, was: [], bare: 'yes' }, { ask: [], now: null, was: [] }, { ask: [OTHER_HASH], was: [] }]) {
      const read = providers.keptRecord({ ...plain, direct })
      assert.deepEqual(read, plain, label)
      // beside an exit it changes nothing, beside Force direct the word is missing
      for (const hash of [HASH, OTHER_HASH, null, undefined]) {
        for (const entry of [RELAY, CUSTOM, TOR, goneMark(), undefined]) assert.equal(providers.judgeRecord(read, entry, hash), providers.judgeRecord(plain, entry, hash), label)
        assert.equal(providers.judgeRecord(read, providers.directMark(), hash), 'shut', label)
      }
    }
    // also when it was never read through keptRecord
    assert.equal(providers.judgeRecord(/** @type {any} */ ({ ask: [], now: HASH, was: [], direct }), providers.directMark(), HASH), 'shut', label)
  }
})

test('at a start Force direct stands only for the container it was chosen for', () => {
  const entry = providers.directMark()
  for (const direct of ['only', 'yes']) {
    const good = { ask: [], now: HASH, was: [], direct }
    /** @type {[string, any, any, string | null | undefined, string][]} */
    const rows = [
      ['listed under its name', good, entry, HASH, 'stored'],
      ['another was made on it since and is gone', { ...good, ask: [OTHER_HASH] }, entry, HASH, 'stored'],
      ['listed under another name', good, entry, OTHER_HASH, 'shut'],
      ['listed with a name that is no text', good, entry, null, 'shut'],
      ['not listed', good, entry, undefined, 'shut'],
      ['a new one of the same name was made on it', { ...good, ask: [HASH] }, entry, HASH, 'shut'],
      ['a new one of another name was made on it', { ...good, ask: [OTHER_HASH] }, entry, OTHER_HASH, 'shut'],
      ['deleted, the entry left behind', { ...good, now: null }, entry, HASH, 'shut'],
      ['deleted, and no name to compare', { ...good, now: null }, entry, null, 'shut'],
      ['the record names no one', { ask: [OTHER_HASH], was: [], direct }, entry, HASH, 'shut'],
      ['the record names no one, and it is not listed', { ask: [OTHER_HASH], was: [], direct }, entry, undefined, 'shut'],
      ['the word is gone from the record', { ask: [], now: HASH, was: [] }, entry, HASH, 'shut'],
      ['the record is of an allowance', { ask: [], now: HASH, was: [], bare: 'yes' }, entry, HASH, 'shut'],
      ['the record cannot be read, or its salt is lost', { ask: [], now: null, was: [] }, entry, HASH, 'shut'],
      ['a record and no entry', good, undefined, HASH, 'shut'],
      ['deleted while Bulkhead ran, the mark stored', { ask: [], now: null, was: [] }, goneMark(), HASH, 'shut']
    ]
    for (const [what, r, stored, hash, verdict] of rows) assert.equal(providers.judgeRecord(providers.keptRecord(r), stored, hash), verdict, what)
    // a damaged entry has no better right to it
    for (const raw of ALMOST_DIRECT) for (const hash of [OTHER_HASH, null, undefined]) assert.equal(providers.judgeRecord(/** @type {any} */ (good), raw, hash), 'shut', JSON.stringify(raw))
  }
})

test('an exit and an allowance are judged as before, whatever the record says of Force direct', () => {
  for (const direct of [undefined, 'only', 'yes']) {
    const r = /** @type {any} */ ({ ask: [OTHER_HASH], now: HASH, was: [], ...(direct ? { direct } : {}) })
    for (const entry of [RELAY, CUSTOM, TOR, null, 'direct', {}, { provider: 'Direct' }]) {
      assert.deepEqual([HASH, OTHER_HASH, null, undefined].map(hash => providers.judgeRecord(r, entry, hash)), ['stored', 'shut', 'shut', 'stored'], JSON.stringify(entry))
    }
    assert.deepEqual([HASH, OTHER_HASH, undefined].map(hash => providers.judgeRecord(r, goneMark(), hash)), ['shut', 'shut', 'stored'])
    assert.equal(providers.judgeRecord({ ...r, bare: 'yes' }, goneMark(), HASH), 'open')
  }
})

test('each field of the Force direct config has its own type, and the word is taken from the entry itself', () => {
  assert.deepStrictEqual(readContainer(providers.directMark()), DIRECT)
  // a list that holds the word is no word, and is copied like any other
  assert.deepStrictEqual(readContainer({ provider: ['direct'] }), { provider: ['direct'] })
  const inherited = Object.create({ provider: 'direct' })
  assert.strictEqual(readContainer(inherited), undefined)
  assert.strictEqual(readContainer(Object.assign(inherited, { ip: '' })), undefined)
})

test('Force direct is judged by the exact word in the entry, and by no record that allows as well', () => {
  const good = { ask: [], now: HASH, was: [], direct: /** @type {const} */ ('only') }
  assert.strictEqual(providers.judgeRecord(good, { provider: ['direct'] }, undefined), 'stored')
  assert.strictEqual(providers.judgeRecord({ ...good, bare: 'yes' }, providers.directMark(), HASH), 'shut')
  // a damaged entry is unreadable, not the choice of another container
  for (const raw of ALMOST_DIRECT) assert.strictEqual(providers.judgeRecord(good, raw, HASH), 'stored', JSON.stringify(raw))
})

test('no cookie note is shown when a container leaves Force direct, and every other move asks as before', () => {
  const all = ['mullvad', 'tor', 'custom', 'direct']
  for (const to of [...all, 'weird', '', undefined]) {
    for (const off of [false, true, undefined, 1]) assert.equal(asksCookieNote('direct', to, off), false, `${to} ${off}`)
  }
  for (const from of ['mullvad', 'tor', 'custom', 'weird', 'Direct']) {
    for (const to of all) assert.equal(asksCookieNote(from, to, false), from !== to, `${from} to ${to}`)
  }
})
