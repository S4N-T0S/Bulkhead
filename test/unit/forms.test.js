'use strict'
const test = require('node:test')
const assert = require('node:assert')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const providers = require('../../src/providers.js')
const fmt = require('../../src/ui/fmt.js')

// learnsFrom draws nothing, so parts can be empty
const ctx = vm.createContext({ fmt, providers, parts: {} })
const file = path.join(__dirname, '..', '..', 'src', 'options', 'forms.js')
vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file })
const { learnsFrom } = ctx.cardForms

// real answers from 2026-12-21, with a documentation address swapped in
const ANSWERS = {
  mullvad: '{"ip":"203.0.113.9","country":"Switzerland","city":"Zurich","longitude":8.55,"latitude":47.366667,"mullvad_exit_ip":false,"mullvad_exit_ip_hostname":"","mullvad_server_type":"WireGuard","blacklisted":{"blacklisted":false,"results":[]},"organization":"DataPacket"}',
  torproject: '{"IsTor":false,"IP":"203.0.113.9"}',
  wtfismyip: '{"YourFuckingIPAddress":"203.0.113.9","YourFuckingLocation":"Zurich, ZH, Switzerland","YourFuckingHostname":"203.0.113.9","YourFuckingISP":"Datacamp Limited","YourFuckingTorExit":false,"YourFuckingCity":"Zurich","YourFuckingCountry":"Switzerland","YourFuckingCountryCode":"CH"}',
  identme: '{"asn":212238,"aso":"Datacamp Limited","cc":"CH","city":"Zurich","continent":"EU","country":"Switzerland","hostname":"unn-203-0-113-9.datapacket.com","ip":"203.0.113.9","latitude":47.3769,"longitude":8.54169,"postal":"8000","type":"hosting","tz":"Europe/Zurich","weather":"SZXX0033"}',
  ipify: '{"ip":"203.0.113.9"}'
}

test('what Settings says Bulkhead learns from a check is no more than it takes from the answer', () => {
  const ADDRESS = { health: 'up', ip: '203.0.113.9' }
  for (const [check, text] of Object.entries(ANSWERS)) {
    for (const kind of ['custom', 'tor']) {
      const onTor = kind === 'tor'
      const kept = providers.readAnswer(check, undefined, 200, text, onTor)
      const said = learnsFrom(kind, check)
      if (check === 'torproject' && onTor) {
        assert.deepEqual(kept, { health: 'nottor', ip: '203.0.113.9' })
        assert.equal(said, 'The exit address, and whether the Tor Project lists it as a Tor exit. No country.')
        continue
      }
      // the country and the "no Mullvad server" part are not read
      assert.deepEqual(kept, ADDRESS, `${kind} ${check}`)
      assert.equal(said, 'The exit address only.', `${kind} ${check}`)
    }
  }
})
