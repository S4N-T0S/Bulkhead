'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { world, BASE } = require('./world.js')

const LIMIT = { timeout: 30_000 }
const SETTINGS = { id: 'bulkhead@test', url: `${BASE}options/options.html`, tab: { id: 3, cookieStoreId: 'firefox-default' } }
const POPUP = { id: 'bulkhead@test', url: `${BASE}popup/popup.html` }

const page = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'options', 'options.html'), 'utf8')
const card = page.slice(page.indexOf('<section class="card" id="setup">'), page.indexOf('</section>', page.indexOf('id="setup"')))

/** @param {Record<string, unknown>} storage */
async function started (storage) {
  const w = world(storage)
  await w.advance(50)
  return w
}

/** @param {any} w @returns {Promise<boolean[][]>} */
async function seen (w) {
  const out = []
  for (const sender of [SETTINGS, POPUP]) {
    const st = await w.message({ cmd: 'getState' }, sender)
    out.push([st.prefsAck, st.prefsAckOld])
  }
  return out
}

test('the setup card asks for three settings, each with its value and a button that copies its name', () => {
  const rows = card.split('<div class="pref well">').slice(1)
  const asked = rows.map(row => [
    (row.match(/<code(?: class="grow")?>([^<]+)<\/code>/) || [])[1],
    (row.match(/<code class="want">([^<]+)<\/code>/) || [])[1],
    (row.match(/data-copy="([^"]+)">Copy name<\/button>/) || [])[1]
  ])
  assert.deepEqual(asked, [
    ['network.proxy.failover_direct', 'false', 'network.proxy.failover_direct'],
    ['network.proxy.allow_bypass', 'false', 'network.proxy.allow_bypass'],
    ['network.trr.mode', '5', 'network.trr.mode']
  ])
  for (const row of rows) assert.match(row, /<p class="sub">\s*\S/)
})

test('the setting that is new for someone who confirmed the card when it asked for less carries a tag, hidden until the page shows it', () => {
  const rows = card.split('<div class="pref well">').slice(1)
  const tags = rows.map(row => (row.match(/<span class="tag"[^>]*>[^<]*<\/span>/g) || []).join(''))
  assert.deepEqual(tags, ['', '<span class="tag" id="setup-new" hidden>new</span>', ''])
  assert.match(rows[1], /<code>network\.proxy\.allow_bypass<\/code>\s*<span class="tag" id="setup-new" hidden>new<\/span>\s*<span class="grow"><\/span>/)
})

test('the setup card counts as confirmed only once it was ticked for all three settings', LIMIT, async () => {
  for (const [label, storage, expected] of /** @type {[string, Record<string, unknown>, boolean[]][]} */ ([
    ['nothing stored', {}, [false, false]],
    ['ticked under 1.1.1', { prefsAck: true }, [false, true]],
    ['ticked for three', { prefsAck: true, prefsAckCount: 3 }, [true, false]],
    ['ticked for three, then cleared', { prefsAck: false, prefsAckCount: 3 }, [false, false]],
    ['a count with no tick', { prefsAckCount: 3 }, [false, false]],
    ['a count of two', { prefsAck: true, prefsAckCount: 2 }, [false, true]],
    ['a count that is no number', { prefsAck: true, prefsAckCount: '3' }, [false, true]],
    ['a tick that is no boolean', { prefsAck: 'true', prefsAckCount: 3 }, [false, false]]
  ])) {
    const w = await started(storage)
    assert.deepEqual(await seen(w), [expected, expected], label)
  }
})

test('ticking the card under this version confirms it for someone who ticked it under 1.1.1, and 1.1.1 still reads it as confirmed', LIMIT, async () => {
  const w = await started({ prefsAck: true })
  assert.deepEqual(await seen(w), [[false, true], [false, true]])
  assert.deepEqual(await w.message({ cmd: 'ackPrefs', on: true }, SETTINGS), { ok: true })
  assert.deepEqual(await seen(w), [[true, false], [true, false]])
  // all 1.1.1 reads
  assert.equal(w.store.prefsAck, true)
  assert.equal(w.store.prefsAckCount, 3)

  await w.message({ cmd: 'ackPrefs', on: false }, SETTINGS)
  assert.equal(w.store.prefsAck, false)
  assert.deepEqual(await seen(w), [[false, false], [false, false]])
})

test('DNS-over-HTTPS seen takes back a tick for three settings as it did one for two', LIMIT, async () => {
  for (const storage of [{ prefsAck: true, prefsAckCount: 3 }, { prefsAck: true }]) {
    const w = await started(storage)
    w.ctx.browser.dns.resolve = async () => ({ addresses: ['192.0.2.1'], isTRR: true })
    w.ctx.browser.notifications.create = () => null
    await w.eval('checkDoh()')
    assert.equal(w.store.prefsAck, false)
    assert.deepEqual(await seen(w), [[false, false], [false, false]])
    assert.equal((await w.message({ cmd: 'getState' }, POPUP)).dohActive, true)
  }
})
