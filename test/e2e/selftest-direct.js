'use strict'
// Appended to background.scripts by test/e2e/run.mjs --suite=direct, never
// shipped. Firefox's own settings hold a SOCKS5 proxy that leads nowhere, so
// only a container on Force direct or on an exit of its own loads anything.

/* global browser, state, blockLog, lastBlockedPage, saveCustomExit, forceDirect, refreshRelays, relayMemo, log, TEST, CLOSE_SETTLE_MS */

;(() => {
  /** @param {string} line */
  const t = line => log(`[test] ${line}`)
  /** @param {number} ms */
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

  // only ends a run that is stuck
  const STUCK_MS = 60000

  /** @type {Map<string, string>} */
  const outcomes = new Map()
  browser.webRequest.onCompleted.addListener(d => outcomes.set(d.url, 'completed'), { urls: ['<all_urls>'] })
  browser.webRequest.onErrorOccurred.addListener(d => outcomes.set(d.url, d.error), { urls: ['<all_urls>'] })

  /** @param {() => unknown} cond may be a promise @param {number} ms */
  async function waitFor (cond, ms) {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (await cond()) return true
      await sleep(100)
    }
    return Boolean(await cond())
  }

  /** @param {string} id */
  const waits = id => /** @type {Map<string, { word: string, why: string }>} */ (state.toClose).get(id)
  // a step that failed does not open the row by itself
  /** @param {string} id @returns {Promise<boolean>} */
  const opens = async (id) => {
    await waitFor(() => !waits(id) || /** @type {{ word: string }} */ (waits(id)).word === 'close-failed', STUCK_MS)
    return !waits(id)
  }

  // the row cannot open before the caller has looked at it, however slow the machine
  const holdClosing = () => {
    const timer = globalThis.setTimeout
    let letGo = () => {}
    const looked = new Promise((resolve) => {
      letGo = () => resolve(undefined)
    })
    globalThis.setTimeout = /** @type {any} */ ((/** @type {() => void} */ fn, /** @type {number} */ ms) => timer(ms === CLOSE_SETTLE_MS ? () => looked.then(fn) : fn, ms))
    return () => {
      globalThis.setTimeout = timer
      letGo()
    }
  }

  /** @param {number[]} ids */
  const allGone = async ids => (await Promise.all(ids.map(id => browser.tabs.get(id).then(() => false, () => true)))).every(Boolean)

  // gives an exit as the pages do, then waits for its closing step
  const giveExit = globalThis.assign
  /** @param {string} id @param {string} host */
  const assign = async (id, host) => {
    const out = await giveExit(id, host, undefined, true)
    if (out.ok && !await opens(id)) t(`FAIL closing step of ${id}: ${JSON.stringify(waits(id))}`)
    return out
  }

  // how each of Bulkhead's own requests to Mullvad ended, for one job
  /** @type {string[]} */
  const ends = []
  browser.webRequest.onErrorOccurred.addListener(d => ends.push(d.error), { urls: ['https://api.mullvad.net/*'], tabId: -1 })
  /** @param {() => Promise<unknown>} job @param {number} n how many are due @returns {Promise<string>} */
  async function asks (job, n) {
    ends.length = 0
    await job().catch(() => null)
    await waitFor(() => ends.length >= n, STUCK_MS)
    await sleep(300)
    return ends.join()
  }

  /** @param {string} name */
  const container = async name => (await browser.contextualIdentities.create({ name, color: 'blue', icon: 'circle' })).cookieStoreId
  /** @param {string} way */
  const arrived = async way => (await (await fetch(`http://127.0.0.1:${TEST.direct}/arrived`, { cache: 'no-store' })).json())[way]

  // the tabs load() opened
  /** @type {Set<number | undefined>} */
  const mine = new Set()
  // how the load ended, and how often it arrived with no proxy and through the exit
  /** @param {string} id @param {string} marker @returns {Promise<string>} */
  async function load (id, marker) {
    const url = `http://${TEST.page}:${TEST.direct}/?bulkhead-${marker}`
    const tab = await browser.tabs.create({ url, cookieStoreId: id, active: false })
    mine.add(tab.id)
    await waitFor(() => outcomes.has(url), STUCK_MS)
    if (outcomes.get(url) === 'NS_ERROR_ABORT') await waitFor(() => lastBlockedPage && lastBlockedPage.container === id, STUCK_MS)
    await waitFor(() => browser.tabs.get(Number(tab.id)).then(now => now.status === 'complete', () => true), STUCK_MS)
    // time for one that should not arrive
    await sleep(500)
    if (tab.id !== undefined) await browser.tabs.remove(tab.id).catch(() => null)
    const times = async (/** @type {string} */ way) => (await arrived(way)).filter((/** @type {string} */ u) => u.endsWith(`?bulkhead-${marker}`)).length
    return `${outcomes.get(url) || 'none'}/${await times('direct')}/${await times('exit')}`
  }

  async function run () {
    await waitFor(() => state.ready, STUCK_MS)
    const forced = await container('bh-forced')
    const bare = await container('bh-bare')
    const exited = await container('bh-exited')
    const saved = await saveCustomExit({ label: 'e2e exit', host: '127.0.0.1', port: TEST.exit, check: 'off' })
    const given = await assign(exited, `custom:${saved.id}`)
    const on = await forceDirect(forced, 'bh-forced', 'none', true)
    t(`begin forced=${on.ok} exit=${given.ok}`)

    const loads = `forced=${await load(forced, 'forced')} bare=${await load(bare, 'bare')} exit=${await load(exited, 'exited')}`
    t(`D dead proxy ${loads} stopped=${blockLog.length}`)

    // blocked from the press on, one tab of Bulkhead's own that goes again, and open by itself
    const before = await load(forced, 'before')
    /** @type {number[]} */
    const tabs = []
    /** @param {browser.tabs.Tab} tab */
    const seen = (tab) => {
      if (tab.cookieStoreId === forced) tabs.push(Number(tab.id))
    }
    browser.tabs.onCreated.addListener(seen)
    const letGo = holdClosing()
    const moved = await giveExit(forced, `custom:${saved.id}`, undefined, true)
    const shut = await load(forced, 'shut')
    const reason = lastBlockedPage && lastBlockedPage.container === forced ? lastBlockedPage.reason : 'none'
    letGo()
    const open = await opens(forced)
    browser.tabs.onCreated.removeListener(seen)
    const helpers = tabs.filter(id => !mine.has(id))
    const gone = await waitFor(() => allGone(helpers), STUCK_MS)
    t(`D then an exit before=${before} ok=${moved.ok} shut=${shut}/${reason} tabs=${helpers.length} gone=${gone} open=${open} after=${await load(forced, 'after')}`)

    // both lists go past the dead proxy for a server being chosen, after a trial
    // that the gate stops, and the daily refresh meets the proxy
    const list = await asks(() => refreshRelays(false, false, false, true), 2)
    const timer = await asks(() => refreshRelays(true, false, true), 1)
    const name = 'se-got-wg-socks5-001'
    Object.assign(relayMemo, { ts: Date.now(), relays: [{ host: 'se-got-wg-001', socksName: `${name}.relays.mullvad.net`, socksHost: name, socksPort: 1080, cc: 'se', country: 'Sweden', city: 'Gothenburg', active: true, owned: true, speed: 10, messages: [] }] })
    /** @type {any} */
    let out = {}
    const server = await asks(async () => {
      out = await assign(bare, 'se-got-wg-001')
    }, 2)
    t(`M chosen list=${list} server=${server} set=${Object.hasOwn(state.containers, bare)} said=${/^Could not look up \S+ Firefox's own proxy settings stop the lookup/.test(out.error)} timer=${timer}`)

    for (const id of [forced, bare, exited]) await browser.contextualIdentities.remove(id).catch(() => null)
    t('done')
  }

  setTimeout(() => {
    run().catch((e) => {
      log(`[test] FAIL ${e && e.stack ? e.stack : e}`)
      log('[test] done')
    })
  }, 3000)
})()
