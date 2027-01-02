'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const fmt = require('../../src/ui/fmt.js')
const { world, BASE } = require('./world.js')

const LIMIT = { timeout: 30_000 }
const SRC = path.join(__dirname, '..', '..', 'src')

test('updates are left for the next restart from the first listener on, so that containers keep their exit while Bulkhead updates', LIMIT, () => {
  const w = world()
  // nothing awaited since the scripts ran
  assert.equal(Object.keys(w.listeners)[0], 'updateAvailable')
  assert.equal(w.listeners.updateAvailable.length, 1)
})

test('no source file restarts Bulkhead by itself', () => {
  const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter(f => /\.(js|html)$/.test(f))
  assert.ok(files.includes('background.js'))
  const forms = [
    /\bruntime\b[^;\n]*\breload\b/,
    /\bruntime\s*(?:\?\.|\.)?\s*(?:\[\s*["'`])?reload\b/,
    /\{[^{}]*\breload\b[^{}]*\}\s*=\s*(?:\w+\s*\??\.\s*)*runtime\b/,
    /\bruntime\s*:\s*\{[^{}]*\breload\b/
  ]
  const calls = (/** @type {string} */ text) => forms.some(form => form.test(text))
  assert.deepEqual([
    'browser.runtime.reload()',
    'runtime?.reload()',
    'browser.runtime["reload"]()',
    'browser.runtime\n  .reload()',
    'browser.runtime.\n  reload()',
    'browser.runtime[\n  "reload"\n]()',
    'const { reload } = browser.runtime',
    'const {\n  id,\n  reload: again\n} = browser\n  .runtime',
    'const { runtime: { reload } } = browser',
    'const {\n  runtime: {\n    reload\n  }\n} = browser'
  ].filter(text => !calls(text)), [])
  assert.ok(!calls('browser.runtime.openOptionsPage()\nbrowser.tabs.reload(tab)'))
  assert.deepEqual(files.filter(f => calls(fs.readFileSync(path.join(SRC, f), 'utf8'))), [])
})

const POPUP = { id: 'bulkhead@test', url: `${BASE}popup/popup.html` }
const BLOCKED = { id: 'bulkhead@test', url: `${BASE}blocked/blocked.html`, tab: { id: 4, cookieStoreId: 'firefox-container-1' } }
/** @param {any} w */
const waiting = async w => (await w.message({ cmd: 'getState' }, POPUP)).updateWaiting

test('the popup is told the version that waits for the next restart, also after Bulkhead alone started again', LIMIT, async () => {
  const w = world()
  await w.advance(50)
  const before = JSON.stringify(w.store)
  const reads = w.reads
  assert.equal(await waiting(w), '')
  const each = w.reads - reads
  for (const version of ['1.1.3', '1.1.4']) {
    w.fire('updateAvailable', { version })
    await w.advance(0)
    assert.equal(await waiting(w), version)
  }
  assert.equal(JSON.stringify(w.store), before, 'nothing of it is stored with the settings')
  assert.equal(w.reads - reads, each * 3, 'and the settings are not read again for it')
  assert.ok(!('updateWaiting' in await w.message({ cmd: 'getState' }, BLOCKED)))

  const again = world()
  again.session = w.session
  await again.advance(50)
  assert.equal(await waiting(again), '1.1.4')
  again.session = {}
  assert.equal(await waiting(again), '')
})

test('a version that runs already does not wait, and a memory that fails hides the update and nothing else', LIMIT, async () => {
  const w = world()
  await w.advance(50)
  w.session = { updateWaiting: w.eval('VERSION') }
  assert.equal(await waiting(w), '')
  for (const odd of [7, null, {}, ['1.1.3']]) {
    w.session = { updateWaiting: odd }
    assert.equal(await waiting(w), '')
  }
  w.eval('browser.storage.session = { get: async () => { throw new Error("no answer") }, set: async () => { throw new Error("no answer") } }')
  w.fire('updateAvailable', { version: '1.1.3' })
  await w.advance(0)
  const st = await w.message({ cmd: 'getState' }, POPUP)
  assert.deepEqual([st.ready, st.updateWaiting], [true, ''])
})

test('the note about a waiting update names only what looks like a version', () => {
  for (const v of ['2', '1.2', '1.1.3', '1.10.0.12']) assert.equal(fmt.updateWords(v), `Bulkhead ${v} installs when you restart Firefox. Updating while Firefox runs would let containers connect without their exit for a moment.`)
  for (const v of ['', '0.0.0.0.1', '1.', '.1', '1..2', ' 1.2', '1.2\n', '1.2b1', '1.1.3 <b>', '1'.repeat(10), undefined]) assert.equal(fmt.updateWords(/** @type {any} */ (v)), '', String(v))
})
