'use strict'
// Appended to background.scripts by test/e2e/run.mjs --suite=tor, never
// shipped. Every service here is a stand-in on this machine. test-config.js,
// loaded ahead of background.js, points the checker table at names the
// runner's exits carry to it and refuses anything that would leave.

/* global state, blockLog, unassign, probe, checkNow, recheckAll, recheckJob, setCheck, saveCustomExit, deleteCustomExit, hydrate, route, issueCheck, releaseCheck, probesInFlight, nextProbeAt, lastErrorProbe, pageFails, routedAt, providers, relayMemo:writable, relayRecheckAt:writable, onMullvad, testLookedOn, noticesAsked:writable, fetchJson:writable, log, TEST, testLookups, testOutside, UNROUTABLE_HOST, RECHECK_DELAY_MS, CLOSE_SETTLE_MS */
/* global lastBlockedPage, lastAsked, siteOfTab, addTorPort, removeTorPort, setTorEnabled, setLimitWebRTC, getHardening, getState, syncWebRTC, syncPrefetch, newCircuit, lookForTor, look, lookAfterError, looking, lookedAt, torLogins, torSeen, torPortList, tabSite, tail, tailMovedAt:writable, rerouted, scheduleProbe, exitState, TOR_USERNAME */

;(() => {
  // case Z opens a copy of this page, and every script here runs again in it
  if (browser.extension.getViews({ type: 'tab' }).includes(window)) return

  /** @param {string} line */
  const t = line => log(`[test] ${line}`)
  /** @param {number} ms */
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

  // nothing in this suite asks Mullvad for its list or its notices
  relayMemo = { ts: Date.now(), relays: [], offline: [] }
  relayRecheckAt = Date.now()
  noticesAsked = true
  let listAsks = 0
  fetchJson = async () => {
    listAsks++
    throw new Error('e2e: no list in this suite')
  }

  /** @type {Map<string, string>} */
  const outcomes = new Map()
  /** @param {string} marker @returns {string} */
  const outcomeOf = (marker) => {
    for (const [url, o] of outcomes) if (url.includes(marker)) return o
    return 'none'
  }
  browser.webRequest.onCompleted.addListener(d => outcomes.set(d.url, 'completed'), { urls: ['<all_urls>'] })
  browser.webRequest.onErrorOccurred.addListener(d => outcomes.set(d.url, d.error), { urls: ['<all_urls>'] })
  /** @type {Map<string, string>} */
  const routes = new Map()
  browser.webRequest.onBeforeRequest.addListener((d) => {
    const via = /** @type {{ proxyInfo?: { host: string, port: number } | null }} */ (d).proxyInfo
    routes.set(d.url, via ? `${via.host}:${via.port}` : 'none')
  }, { urls: ['<all_urls>'] })
  /** @type {Map<string, number>} */
  const tailAges = new Map()
  browser.webRequest.onBeforeRequest.addListener((d) => {
    if (d.url.includes('bulkhead-tail-')) tailAges.set(d.url, Date.now() - tailMovedAt)
  }, { urls: ['<all_urls>'] })
  /** @param {string} marker @returns {string} */
  const routeOf = (marker) => {
    for (const [url, r] of routes) if (url.includes(marker)) return r
    return 'unseen'
  }

  // the stand-ins' clock can run some milliseconds behind this one, so the
  // moment has to be well over before anything is asked
  const stamp = async () => {
    const at = Date.now()
    await sleep(40)
    return at
  }

  /** @param {() => unknown} cond @param {number} ms */
  async function waitFor (cond, ms) {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (cond()) return true
      await sleep(100)
    }
    return Boolean(cond())
  }

  // only ends a run that is stuck
  const STUCK_MS = 60000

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
  /** @param {() => Promise<boolean>} cond */
  async function until (cond) {
    const end = Date.now() + STUCK_MS
    while (Date.now() < end && !await cond()) await sleep(100)
    return cond()
  }

  // gives an exit as the pages do, then waits for its closing step
  const giveExit = globalThis.assign
  /** @param {string} id @param {string} host */
  const assign = async (id, host) => {
    const out = await giveExit(id, host, undefined, true)
    if (out.ok && !await opens(id)) t(`FAIL closing step of ${id}: ${JSON.stringify(waits(id))}`)
    return out
  }

  /** @param {string} path */
  const ctl = async path => (await fetch(`http://127.0.0.1:${TEST.canary}${path}`, { cache: 'no-store' })).json()
  /** @param {string} service @param {string} [kind] @param {number} [ms] @param {string} [name] */
  const mode = (service, kind = 'ok', ms = 0, name = '') => ctl(`/mode?service=${service}&kind=${kind}&ms=${ms}&name=${name}`)
  /** @param {string} [service] @param {string} [exit] @param {number} [since] */
  const asked = async (service, exit, since = 0) => (await ctl('/asked'))
    .filter((/** @type {any} */ r) => (!service || r.service === service) && (!exit || r.exit === exit) && r.start >= since)
  /** @param {string} marker */
  const direct = async marker => (await ctl('/leaks')).hits.filter((/** @type {any} */ h) => h.url.includes(marker)).length
  /** @param {string} marker */
  const arrived = async marker => (await ctl('/pages')).filter((/** @type {string} */ u) => u.includes(marker)).length
  /** @param {number} n @param {string} [path] */
  const page = (n, path = '/ok') => `http://page-${n}.${TEST.pages}:${TEST.leak}${path}`
  /** @param {number} n @param {string} marker */
  const dead = (n, marker) => `http://dead-${n}.${TEST.pages}:${TEST.leak}/?${marker}`
  /** @param {string} service */
  const address = service => providers.CHECKERS[service].url
  /** @param {string} name */
  const container = async name => (await browser.contextualIdentities.create({ name, color: 'blue', icon: 'circle' })).cookieStoreId
  /** @param {string} id */
  const cfg = id => state.containers[id]
  /** @param {string} id */
  const health = id => cfg(id) && cfg(id).health
  /** @param {string} id @param {number} [ms] */
  const settled = (id, ms = 12000) => waitFor(() => cfg(id) && cfg(id).health !== 'unknown' && !probesInFlight.has(id), ms)
  /** @param {string} id */
  const blockedAs = (id) => {
    const hit = blockLog.find(b => b.container === id)
    return hit ? hit.reason : 'none'
  }
  /** @param {string} marker */
  const blockReason = (marker) => {
    const hit = blockLog.find(b => b.url.includes(marker))
    return hit ? hit.reason : 'none'
  }

  /** @param {string} label @param {string} exit @param {string} check @param {object} [own] @returns {Promise<string>} */
  async function exitOn (label, exit, check, own) {
    const out = await saveCustomExit({ label, host: '127.0.0.1', port: TEST.exits[exit], check, own })
    if (!out.ok) t(`FAIL save ${label}: ${out.error}`)
    return String(out.id)
  }

  /** @param {string} id @param {string} host */
  async function put (id, host) {
    const out = await assign(id, host)
    if (!out.ok) t(`FAIL assign ${host}: ${out.error}`)
    await waitFor(() => cfg(id) && cfg(id).host === host, 5000)
  }

  /** @param {string} exit */
  const relay = exit => ({ ip: '127.0.0.1', port: TEST.exits[exit], host: `test-${exit}`, socksHost: `${exit}-socks5`, city: 'Gothenburg', country: 'Sweden', cc: 'se' })

  /** @param {Record<string, unknown>} add */
  async function store (add) {
    const s = await browser.storage.local.get('containers')
    await browser.storage.local.set({ containers: { ...(s.containers || {}), ...add } })
    await waitFor(() => Object.keys(add).every(id => id in state.containers), 5000)
  }

  /** @param {string} id @param {string} url @param {number} [ms] */
  async function load (id, url, ms = 2000) {
    const tab = await browser.tabs.create(id ? { url, cookieStoreId: id, active: false } : { url, active: false })
    await sleep(ms)
    if (tab.id !== undefined) await browser.tabs.remove(tab.id).catch(() => null)
  }

  /** @param {unknown} x @returns {string} */
  const canon = x => JSON.stringify(x, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v)

  async function agree () {
    const s = await browser.storage.local.get(['containers', 'customExits'])
    for (const [id, c] of Object.entries(s.containers || {})) {
      if (!String(c.host).startsWith('custom:')) continue
      const record = (s.customExits || []).find((/** @type {any} */ e) => `custom:${e.id}` === c.host)
      const want = record && (record.check === undefined ? 'mullvad' : record.check)
      if (!record || c.check !== want || !cfg(id) || cfg(id).check !== want) return false
      if (canon(c.own) !== canon(record.own) || canon(cfg(id).own) !== canon(record.own)) return false
    }
    return true
  }

  async function run () {
    t(`begin quiet=${relayMemo.relays.length === 0 && relayRecheckAt > 0 && noticesAsked === true && fetchJson.length === 0}`)
    await waitFor(() => state.ready, 8000)
    await sleep(1500)
    // cookies the default context holds for every service, and no check may send them
    for (const service of ['mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify', 'own', 'onion']) {
      await browser.cookies.set({ url: `http://${service}.${TEST.checks}:${TEST.leak}/`, name: 'bulkhead_e2e', value: '1' })
    }
    for (const host of Object.values(TEST.hidden)) await browser.cookies.set({ url: `http://${host}:${TEST.leak}/`, name: 'bulkhead_e2e', value: '1' })

    // S: storage as 1.0.10 left it. Each container keeps its exit and nothing
    // is written back.
    const oldRelay = await container('bh-old-relay')
    const oldCustom = await container('bh-old-custom')
    const oldTor = await container('bh-old-tor')
    const customShape = (/** @type {string} */ exitId, /** @type {number} */ port, /** @type {string} */ label) => ({ ip: '127.0.0.1', port, host: `custom:${exitId}`, socksHost: '', city: '', country: '', cc: '', custom: true, label })
    const exitShape = (/** @type {string} */ id, /** @type {number} */ port, /** @type {string} */ label) => ({ id, label, host: '127.0.0.1', port, username: '', password: '' })
    /** @type {{ containers: Record<string, any>, customExits: any[] }} */
    const old = {
      containers: {
        [oldRelay]: relay('relay-a'),
        [oldCustom]: customShape('aaaaaaaaaaaa', TEST.exits['exit-1'], 'old exit')
      },
      customExits: [exitShape('aaaaaaaaaaaa', TEST.exits['exit-1'], 'old exit')]
    }
    if (TEST.on9050) {
      old.containers[oldTor] = customShape('bbbbbbbbbbbb', 9050, 'old tor')
      old.customExits.push(exitShape('bbbbbbbbbbbb', 9050, 'old tor'))
    } else {
      t('SKIP 9050')
    }
    const oldIds = Object.keys(old.containers)
    await mode('mullvad', 'ok', 1500)
    const oldSince = await stamp()
    await browser.storage.local.set(old)
    await waitFor(() => oldIds.every(id => id in state.containers), 5000)
    const oldKept = oldIds.every(id => cfg(id).ip === '127.0.0.1' && cfg(id).port === old.containers[id].port && cfg(id).host === old.containers[id].host)
    const oldRead = `${cfg(oldRelay).provider}/${cfg(oldRelay).check},${oldIds.slice(1).map(id => `${cfg(id).provider}/${cfg(id).check}`).join(',')}`
    const oldStart = oldIds.map(health).join(',')
    await load(oldCustom, `${page(1)}?bulkhead-old-early`, 700)
    await Promise.all(oldIds.map(id => settled(id)))
    const oldAsked = await asked(undefined, undefined, oldSince)
    const oldAfter = await browser.storage.local.get(['containers', 'customExits'])
    t(`S migrated kept=${oldKept} read=${oldRead} start=${oldStart} early=${blockReason('bulkhead-old-early')} checked=${oldIds.map(health).join(',')} ips=${oldIds.map(id => cfg(id).exitIp).join(',')}`)
    t(`S migrated asked=${oldAsked.length === oldIds.length && oldAsked.every((/** @type {any} */ r) => r.service === 'mullvad')} untouched=${canon(oldAfter) === canon(old)}`)
    await mode('mullvad')
    await browser.storage.local.set({ containers: {}, customExits: [] })
    await waitFor(() => !Object.keys(state.containers).length, 5000)
    for (const id of [oldCustom, oldTor]) await browser.contextualIdentities.remove(id).catch(() => null)

    // M: Mullvad's own check of a Mullvad-shaped server, with the token behind the #.
    const relayId = oldRelay
    await mode('mullvad', 'ok', 1500)
    await store({ [relayId]: relay('relay-a') })
    await load(relayId, `${page(1)}?bulkhead-m-early`, 700)
    const mEarly = `${health(relayId)}/${blockReason('bulkhead-m-early')}`
    await settled(relayId)
    await mode('mullvad')
    await load(relayId, `${page(1)}?bulkhead-m-open`)
    t(`M own check early=${mEarly} health=${health(relayId)} ip=${cfg(relayId).exitIp} detail=${cfg(relayId).healthDetail} passed=${await arrived('bulkhead-m-open')} direct=${await direct('bulkhead-m-')}`)
    const mAt = cfg(relayId).healthAt
    await mode('mullvad', '500')
    await probe(relayId)
    const mKept = `${health(relayId)}/${cfg(relayId).healthAt === mAt}`
    await mode('mullvad', 'junk')
    await probe(relayId)
    const mJunk = health(relayId)
    await mode('mullvad')
    await probe(relayId)
    const mBack = health(relayId)
    await mode('mullvad', 'elsewhere')
    await probe(relayId)
    const mElsewhere = `${health(relayId)}/${/not a Mullvad server/.test(cfg(relayId).healthDetail || '')}`
    t(`M answers error=${mKept} junk=${mJunk} back=${mBack} elsewhere=${mElsewhere}`)
    await mode('mullvad', 'ok', 0, 'relay-z-socks5')
    await probe(relayId)
    const mParked = health(relayId)
    await sleep(RECHECK_DELAY_MS + 300)
    await waitFor(() => health(relayId) === 'misrouted', 8000)
    t(`M wrong server parked=${mParked} health=${health(relayId)} detail=${cfg(relayId).healthDetail}`)
    await mode('mullvad')
    await probe(relayId)
    await waitFor(() => health(relayId) === 'up', 8000)
    /** @param {browser.proxy._OnRequestDetails} d */
    const taker = d => d.tabId === -1 && d.url.includes(`mullvad.${TEST.checks}`) ? { type: 'socks', host: '127.0.0.1', port: TEST.exits.foreign, proxyDNS: true } : undefined
    browser.proxy.onRequest.addListener(taker, { urls: ['<all_urls>'] })
    const takenSince = await stamp()
    await probe(relayId)
    browser.proxy.onRequest.removeListener(taker)
    t(`M taken health=${health(relayId)} carried=${(await asked('mullvad', undefined, takenSince)).length} logged=${blockLog.some(b => b.url.includes(`mullvad.${TEST.checks}`))}`)
    await mode('mullvad', 'elsewhere')
    await probe(relayId)
    const pasteToken = issueCheck({ kind: 'check', id: relayId, url: address('mullvad') })
    const pasteSince = await stamp()
    await load(relayId, `${address('mullvad')}#bkh_probe=${pasteToken}`, 1200)
    await load(relayId, `${address('mullvad')}?made-up#bkh_probe=${'d'.repeat(32)}`, 1200)
    await load(relayId, `${address('mullvad')}?bkh_probe=${pasteToken}`, 1200)
    const pasted = `${blockReason(`#bkh_probe=${pasteToken}`)},${blockReason('?made-up')},${blockReason(`?bkh_probe=${pasteToken}`)}`
    releaseCheck(pasteToken)
    t(`M pasted reasons=${pasted} health=${health(relayId)} arrived=${(await asked('mullvad', undefined, pasteSince)).length} direct=${await direct('bkh_probe') + await direct('made-up')}`)
    await mode('mullvad')

    // R: what each service's answer is worth on a first check. Changing who
    // checks the exit makes every one of these a first check.
    const rulesId = await container('bh-rules')
    await mode('wtfismyip', '500')
    const rulesExit = await exitOn('rules', 'exit-1', 'wtfismyip')
    const rulesTarget = `custom:${rulesExit}`
    await put(rulesId, rulesTarget)
    await settled(rulesId)
    const first500 = `${health(rulesId)}/${blockedAs(rulesId) === 'none'}`
    await mode('wtfismyip')
    /** @param {string} service @param {string} kind @param {object} [own] */
    const first = async (service, kind, own) => {
      const name = own ? 'own' : service
      await mode(name, kind)
      const out = await setCheck(rulesTarget, service, own)
      if (!out.ok) t(`FAIL setCheck ${service}: ${out.error}`)
      await waitFor(() => cfg(rulesId).check === service && (!own || (cfg(rulesId).own && cfg(rulesId).own.url === /** @type {any} */ (own).url && cfg(rulesId).own.rule === /** @type {any} */ (own).rule && cfg(rulesId).own.field === (/** @type {any} */ (own).field || ''))), 5000)
      await settled(rulesId)
      await mode(name)
      return health(rulesId)
    }
    t(`R first 500=${first500} redirect=${await first('identme', 'redirect')} big=${await first('ipify', 'big')} stall=${await first('torproject', 'stall')} junk=${await first('wtfismyip', 'junk')} silent=${await first('identme', 'close')}`)
    const rulesPass = []
    for (const service of ['torproject', 'mullvad', 'wtfismyip', 'identme', 'ipify', 'reach']) rulesPass.push(`${await first(service, 'ok')}/${cfg(rulesId).exitIp}`)
    t(`R pass ${rulesPass.join(' ')} agree=${await agree()}`)
    const rulesAt = cfg(rulesId).healthAt
    await mode('reach', '500')
    await probe(rulesId, { asked: true })
    const rulesKept = `${health(rulesId)}/${cfg(rulesId).healthAt === rulesAt}`
    await mode('reach', 'close')
    await probe(rulesId, { asked: true })
    t(`R later error=${rulesKept} silent=${health(rulesId)}`)
    await mode('reach')
    const ownAt = (/** @type {string} */ path) => `http://own.${TEST.checks}:${TEST.leak}${path}`
    const ownIp = await first('own', 'ok', { url: ownAt('/ip'), rule: 'ip' })
    const ownIpSeen = cfg(rulesId).exitIp
    const ownJson = await first('own', 'ok', { url: ownAt('/json'), rule: 'json', field: 'addr' })
    const ownJsonSeen = cfg(rulesId).exitIp
    const ownAny = await first('own', 'ok', { url: ownAt('/anything'), rule: '2xx' })
    const ownMiss = await first('own', 'ok', { url: ownAt('/json'), rule: 'json', field: 'ip' })
    t(`R own ip=${ownIp}/${ownIpSeen} json=${ownJson}/${ownJsonSeen} any=${ownAny}/${cfg(rulesId).exitIp || 'none'} wrongfield=${ownMiss} agree=${await agree()}`)
    const bigAny = await first('own', 'big', { url: ownAt('/big'), rule: '2xx' })
    t(`R own big any=${bigAny} ip=${await first('own', 'big', { url: ownAt('/big'), rule: 'ip' })} json=${await first('own', 'big', { url: ownAt('/big'), rule: 'json', field: 'ip' })}`)
    // the validator as it ships takes https only, and refuses this
    const widened = providers.OWN_SCHEMES.splice(1)
    const refusals = [
      await setCheck(rulesTarget, 'own', { url: ownAt('/ip'), rule: 'ip' }),
      await setCheck(rulesTarget, 'own', { url: 'https://127.0.0.1:8443/ip', rule: 'ip' }),
      await setCheck(rulesTarget, 'own', { url: 'https://app.localhost/ip', rule: 'ip' }),
      await setCheck(rulesTarget, 'own', { url: 'https://user@check.example/ip', rule: 'ip' }),
      await setCheck(rulesTarget, 'own', { url: 'https://check.example/ip', rule: 'json', field: '' }),
      await setCheck(rulesTarget, 'local'),
      await setCheck(rulesTarget, 'weird'),
      await setCheck('custom:nobody', 'ipify')
    ]
    providers.OWN_SCHEMES.push(...widened)
    const rulesStored = (await browser.storage.local.get('customExits')).customExits.find((/** @type {any} */ e) => e.id === rulesExit)
    t(`R refused ${refusals.map(r => r.ok ? 'TAKEN' : 'no').join(',')} words=${/starts with https/.test(refusals[0].error) && /not on this computer/.test(refusals[1].error) && /not on this computer/.test(refusals[2].error) && /no username/.test(refusals[3].error) && /field name/.test(refusals[4].error)} stored=${rulesStored.check}/${rulesStored.own.field}`)

    // H: the user's own address inside I2P or Tor over http, by the validator as it ships.
    const unwidened = providers.OWN_SCHEMES.splice(1)
    const hiddenAt = (/** @type {'i2p' | 'onion'} */ net, path = '/') => `http://${TEST.hidden[net]}:${TEST.leak}${path}`
    const hiddenRefused = [
      await setCheck(rulesTarget, 'own', { url: hiddenAt('i2p'), rule: 'ip' }),
      await setCheck(rulesTarget, 'own', { url: ownAt('/ip'), rule: '2xx' }),
      await setCheck('tor:tor', 'own', { url: hiddenAt('i2p'), rule: '2xx' })
    ].map(r => r.ok ? 'TAKEN' : r.code || r.field)
    /** @param {'i2p' | 'onion'} net @param {string} path @param {string} [kind] */
    const hidden = async (net, path, kind) => {
      await mode('hidden', kind)
      const since = await stamp()
      const url = hiddenAt(net, path)
      const out = await setCheck(rulesTarget, 'own', { url, rule: '2xx' })
      if (!out.ok) t(`FAIL setCheck ${url}: ${out.error}`)
      await waitFor(() => cfg(rulesId).own && cfg(rulesId).own.url === url, 5000)
      await settled(rulesId)
      return since
    }
    const viaI2p = await hidden('i2p', '/')
    const sawI2p = `${health(rulesId)}/${cfg(rulesId).exitIp || 'none'}/${(await asked('hidden', 'exit-1', viaI2p)).length}`
    const viaOnion = await hidden('onion', '/')
    const sawOnion = `${health(rulesId)}/${cfg(rulesId).exitIp || 'none'}/${(await asked('hidden', 'exit-1', viaOnion)).length}`
    const viaClosed = await hidden('i2p', '/closed', 'stall')
    const sawClosed = `${health(rulesId)}/${(await asked('hidden', 'exit-1', viaClosed)).length}`
    const viaBanner = await hidden('i2p', '/banner', 'banner')
    const sawBanner = `${health(rulesId)}/${(await asked('hidden', 'exit-1', viaBanner)).length}`
    const viaRedirect = await hidden('i2p', '/moved', 'redirect')
    const redirected = await asked('hidden', undefined, viaRedirect)
    const sawRedirect = `${health(rulesId)}/${redirected.length}/${redirected.some((/** @type {any} */ r) => r.url === '/elsewhere')}`
    await hidden('i2p', '/back')
    const sawBack = health(rulesId)
    await mode('hidden', 'stall')
    const viaOpen = await stamp()
    await probe(rulesId, { asked: true })
    const sawOpen = `${health(rulesId)}/${(await asked('hidden', 'exit-1', viaOpen)).length}`
    await mode('hidden')
    providers.OWN_SCHEMES.push(...unwidened)
    t(`H hidden refused=${hiddenRefused.join(',')} i2p=${sawI2p} onion=${sawOnion} closed=${sawClosed} banner=${sawBanner} redirect=${sawRedirect} back=${sawBack} open=${sawOpen} direct=${(await ctl('/leaks')).hits.filter((/** @type {any} */ h) => h.host.startsWith('hidden.')).length}`)

    // F: a service with a floor is not asked again inside it.
    await first('wtfismyip', '500')
    const dueThird = (nextProbeAt.get(rulesId) || 0) - Date.now()
    await first('mullvad', '500')
    const dueMullvad = (nextProbeAt.get(rulesId) || 0) - Date.now()
    t(`F due third=${dueThird >= 58500} mullvad=${dueMullvad >= 20000 && dueMullvad <= 39000} ms=${dueThird}/${dueMullvad}`)
    await first('wtfismyip', 'ok')
    let floodSince = await stamp()
    await load(rulesId, page(2, '/flood?host=dead-1&n=30'), 3500)
    const floodThird = (await asked('wtfismyip', 'exit-1', floodSince)).length
    const floodErrors = [...outcomes].filter(([u, o]) => u.includes('dead-1.') && o !== 'completed').length
    await first('mullvad', 'ok')
    floodSince = await stamp()
    await load(rulesId, page(2, '/flood?host=dead-2&n=30'), 3500)
    t(`F flood third=${floodThird} mullvad=${(await asked('mullvad', 'exit-1', floodSince)).length} errors=${floodErrors >= 30} error=${outcomeOf('dead-1.')} health=${health(rulesId)}`)

    // C: the check on a container is its exit's, whatever its own copy says.
    await first('wtfismyip', 'ok')
    const liedId = await container('bh-lied')
    const liedCopy = { ...(await browser.storage.local.get('containers')).containers[rulesId], check: 'off' }
    await mode('wtfismyip', 'ok', 1200)
    await store({ [liedId]: liedCopy })
    const lied = `${cfg(liedId).check}/${health(liedId)}`
    await load(liedId, `${page(1)}?bulkhead-lied`, 700)
    const liedEarly = blockReason('bulkhead-lied')
    await settled(liedId)
    await mode('wtfismyip')
    t(`C copy read=${lied} early=${liedEarly} then=${health(liedId)}`)
    await unassign(liedId)
    await browser.contextualIdentities.remove(liedId).catch(() => null)

    // N: an exit nobody checks. Only pages failing on it, or the exit refusing,
    // stop it.
    const offId = await container('bh-off')
    const offExit = await exitOn('off', 'exit-4', 'off')
    const offSince = await stamp()
    await put(offId, `custom:${offExit}`)
    const offStart = health(offId)
    await load(offId, `${page(3)}?bulkhead-off-first`)
    t(`N flows health=${offStart} passed=${await arrived('bulkhead-off-first')} asked=${(await asked(undefined, 'exit-4', offSince)).length} direct=${await direct('bulkhead-off-')}`)
    // what a restart leaves: nothing in memory, storage read again
    state.containers = Object.create(null)
    await hydrate()
    const offRestart = `${health(offId)}/${health(rulesId)}/${health(relayId)}`
    await load(offId, `${page(3)}?bulkhead-off-restart`)
    t(`N restart health=${offRestart} passed=${await arrived('bulkhead-off-restart')} asked=${(await asked(undefined, 'exit-4', offSince)).length}`)
    await settled(rulesId)
    await settled(relayId)
    await load(offId, page(3, '/frames?hosts=dead-1,dead-2,dead-3,dead-4'), 2500)
    const offFrames = `${health(offId)}/${(pageFails.get(offId) || { hosts: [] }).hosts.length}`
    await load(offId, dead(1, 'bulkhead-off-d1'), 1500)
    await load(offId, dead(2, 'bulkhead-off-d2'), 1500)
    const offTwo = `${health(offId)}/${pageFails.get(offId).hosts.length}`
    await load(offId, `${page(3)}?bulkhead-off-reset`, 1500)
    await load(offId, dead(3, 'bulkhead-off-d3'), 1500)
    const offReset = `${health(offId)}/${pageFails.get(offId).hosts.length}`
    await load(offId, `${page(3)}?bulkhead-off-again`, 1500)
    const walker = await browser.tabs.create({ url: dead(4, 'bulkhead-off-d4'), cookieStoreId: offId, active: false })
    await sleep(1500)
    await browser.tabs.update(Number(walker.id), { url: dead(5, 'bulkhead-off-d5') })
    await sleep(1500)
    const offWalkTwo = health(offId)
    await browser.tabs.update(Number(walker.id), { url: dead(6, 'bulkhead-off-d6') })
    await waitFor(() => health(offId) === 'pagesfail', 4000)
    await browser.tabs.remove(Number(walker.id)).catch(() => null)
    t(`N pages frames=${offFrames} two=${offTwo} reset=${offReset} walk=${offWalkTwo}>${health(offId)} error=${outcomeOf('bulkhead-off-d4')}`)
    await load(offId, `${page(3)}?bulkhead-off-stopped`, 1500)
    const tryNobody = (await asked(undefined, 'exit-4')).length
    await checkNow(offId)
    const offTried = health(offId)
    await load(offId, `${page(3)}?bulkhead-off-tried`)
    t(`N try again stopped=${blockReason('bulkhead-off-stopped')} health=${offTried} asked=${(await asked(undefined, 'exit-4')).length - tryNobody} passed=${await arrived('bulkhead-off-tried')}`)
    for (const n of [1, 2, 3, 4]) await load(offId, `http://gone-${n}.bulkhead.i2p:${TEST.leak}/?bulkhead-off-i2p`, 1500)
    const offI2p = `${health(offId)}/${pageFails.get(offId).hosts.length}/${outcomeOf('bulkhead-off-i2p')}`
    for (const n of [1, 2, 3]) await load(offId, `http://gone-${n}.${TEST.pages}:${TEST.leak}/?bulkhead-off-gone`, 1500)
    t(`N dead sites i2p=${offI2p} ordinary=${health(offId)}`)
    await checkNow(offId)
    await ctl('/kill?exit=exit-4')
    // a closed port takes a few seconds to refuse
    const refusedTab = await browser.tabs.create({ url: `${page(3)}?bulkhead-off-refused`, cookieStoreId: offId, active: false })
    await waitFor(() => health(offId) === 'pagesfail', 15000)
    await browser.tabs.remove(Number(refusedTab.id)).catch(() => null)
    const offRefused = `${health(offId)}/${cfg(offId).healthDetail}`
    await ctl('/revive?exit=exit-4')
    await checkNow(offId)
    await load(offId, `${page(3)}?bulkhead-off-revived`)
    t(`N refused health=${offRefused} outcome=${outcomeOf('bulkhead-off-refused')} direct=${await direct('bulkhead-off-')} revived=${health(offId)}/${await arrived('bulkhead-off-revived')} asked=${(await asked(undefined, 'exit-4', offSince)).length}`)

    // E: an edit keeps the exit's check, and deleting an exit in use is refused.
    const ownExit = await exitOn('mine', 'exit-2', 'own', { url: ownAt('/ip'), rule: 'ip' })
    const ownId = await container('bh-own')
    await put(ownId, `custom:${ownExit}`)
    await settled(ownId)
    const editSince = await stamp()
    const edits = [
      await saveCustomExit({ id: offExit, label: 'off renamed', host: '127.0.0.1', port: TEST.exits['exit-4'], check: 'mullvad' }),
      await saveCustomExit({ id: ownExit, label: 'mine renamed', host: '127.0.0.1', port: TEST.exits['exit-3'], check: 'mullvad', own: { url: 'https://elsewhere.example/', rule: '2xx' } })
    ]
    await waitFor(() => cfg(ownId).port === TEST.exits['exit-3'], 5000)
    await settled(ownId)
    const editStored = (await browser.storage.local.get('customExits')).customExits
    const editRecord = (/** @type {string} */ id) => editStored.find((/** @type {any} */ e) => e.id === id)
    t(`E edit ok=${edits.every(e => e.ok)} off=${editRecord(offExit).check}/${cfg(offId).check}/${health(offId)} own=${editRecord(ownExit).check}/${editRecord(ownExit).own.url === ownAt('/ip')}/${cfg(ownId).check}/${health(ownId)} label=${editRecord(offExit).label} mullvad=${(await asked('mullvad', undefined, editSince)).filter((/** @type {any} */ r) => r.exit !== 'relay-a' && r.exit !== 'exit-1').length} agree=${await agree()}`)
    const refusedDelete = await deleteCustomExit(offExit)
    t(`E delete in use ok=${refusedDelete.ok} still=${cfg(offId).host === `custom:${offExit}`}/${health(offId)}`)
    const unchosen = [await saveCustomExit({ label: 'x', host: '127.0.0.1', port: 9 }), await saveCustomExit({ label: 'x', host: '127.0.0.1', port: 9, check: 'local' }), await saveCustomExit({ label: 'x', host: '127.0.0.1', port: 9, check: 'own' })]
    t(`E new exit unchosen=${unchosen.map(u => u.ok ? 'SAVED' : 'no').join(',')} words=${/Choose who checks this exit/.test(String(unchosen[0].error))}`)
    await unassign(ownId)
    await browser.contextualIdentities.remove(ownId).catch(() => null)

    // Q: one service never has two of this browser's checks at once.
    await unassign(offId)
    await unassign(rulesId)
    await waitFor(() => !cfg(offId) && !cfg(rulesId), 5000)
    /** @type {string[]} */
    const queued = []
    for (const [i, exit] of ['exit-1', 'exit-2', 'exit-3'].entries()) {
      const third = await container(`bh-queue-${i}`)
      const viaMullvad = await container(`bh-queue-m${i}`)
      await put(third, `custom:${await exitOn(`queue ${i}`, exit, 'ipify')}`)
      await put(viaMullvad, `custom:${await exitOn(`queue m${i}`, exit, 'mullvad')}`)
      queued.push(third, viaMullvad)
    }
    const relayB = await container('bh-relay-b')
    await store({ [relayB]: relay('relay-b') })
    queued.push(relayId, relayB)
    await Promise.all(queued.map(id => settled(id)))
    await mode('ipify', 'ok', 500)
    await mode('mullvad', 'ok', 500)
    let queueSince = await stamp()
    state.containers = Object.create(null)
    await hydrate()
    await Promise.all(queued.map(id => settled(id)))
    /** @param {any[]} rs */
    const apart = (rs) => {
      const sorted = [...rs].sort((a, b) => a.start - b.start)
      return sorted.every((r, i) => i === 0 || r.start >= sorted[i - 1].end)
    }
    /** @param {any[]} rs */
    const gaps = (rs) => {
      const sorted = [...rs].sort((a, b) => a.start - b.start)
      return sorted.slice(1).map((r, i) => r.start - sorted[i].end)
    }
    const startThird = await asked('ipify', undefined, queueSince)
    const startMullvad = await asked('mullvad', undefined, queueSince)
    const together = Math.max(...startMullvad.map((/** @type {any} */ r) => r.start)) < Math.min(...startMullvad.map((/** @type {any} */ r) => r.end))
    t(`Q start third=${startThird.length} apart=${apart(startThird)} gapped=${gaps(startThird).every(g => g >= 250)} mullvad=${startMullvad.length} together=${together} health=${[...new Set(queued.map(health))].join(',')} gaps=${gaps(startThird).join('/')}`)
    queueSince = await stamp()
    const job = recheckAll()
    const again = recheckAll()
    await sleep(700)
    const progress = recheckJob ? `${recheckJob.n}/${recheckJob.i > 0 && recheckJob.i <= recheckJob.n}` : 'none'
    await job
    const jobAsked = await asked(undefined, undefined, queueSince)
    t(`Q recheck all asked=${jobAsked.length} apart=${apart(jobAsked)} one=${job === again} progress=${progress} over=${recheckJob === null} who=${jobAsked.map((/** @type {any} */ r) => `${r.service}@${r.exit}`).join(',')}`)
    await mode('ipify')
    await mode('mullvad')

    // X: a failed check of another container starts none for No container.
    await put('firefox-default', `custom:${await exitOn('default', 'exit-4', 'mullvad')}`)
    await settled('firefox-default')
    const deadId = await container('bh-dead')
    const deadExit = await saveCustomExit({ label: 'closed', host: '127.0.0.1', port: TEST.closed, check: 'ipify' })
    const quietSince = await stamp()
    // a closed port takes over 4 s to refuse
    const ipifyTimeout = providers.CHECKERS.ipify.timeout
    providers.CHECKERS.ipify.timeout = 9000
    await put(deadId, `custom:${deadExit.id}`)
    await settled(deadId)
    for (let i = 0; i < 3; i++) await probe(deadId, { asked: true })
    providers.CHECKERS.ipify.timeout = ipifyTimeout
    await sleep(1000)
    t(`X quiet default=${health('firefox-default')} asked=${(await asked('mullvad', 'exit-4', quietSince)).length} errorcheck=${lastErrorProbe.has('firefox-default')} dead=${health(deadId)}/${cfg(deadId).healthDetail}`)
    await unassign('firefox-default')
    await unassign(deadId)
    await waitFor(() => !cfg('firefox-default') && !cfg(deadId), 5000)

    // L: a lookalike of a check in flight is no part of it.
    let spentDirect = 0
    const thirdId = queued[0]
    for (const [name, id, service] of [['third', thirdId, 'ipify'], ['mullvad', relayId, 'mullvad']]) {
      const exit = name === 'third' ? 'exit-1' : 'relay-a'
      await mode(service, 'ok', 1500)
      const since = await stamp()
      const pending = probe(id, { asked: true })
      await waitFor(() => [...state.issued.values()].some(e => e.id === id && e.used), 3000)
      const token = [...state.issued].find(([, e]) => e.id === id)
      await load('', `${address(service)}${service === 'ipify' ? '&' : '?'}bulkhead-look-${name}`, 500)
      await load('', `${address(service)}${service === 'ipify' ? '&' : '?'}bulkhead-look-${name}-spent#bkh_probe=${token ? token[0] : 'none'}`, 500)
      await pending
      await mode(service)
      t(`L lookalike ${name} health=${health(id)} carried=${(await asked(service, exit, since)).length} elsewhere=${(await asked(service, undefined, since)).length - (await asked(service, exit, since)).length} page=${routeOf(`bulkhead-look-${name}`)} token=${Boolean(token)} all=${(await asked(undefined, undefined, since)).map((/** @type {any} */ r) => `${r.service}@${r.exit}`).join(',')}`)

      const replay = issueCheck({ kind: 'check', id, url: address(service) })
      const replayed = `${address(service)}#bkh_probe=${replay}`
      const settings = await browser.tabs.create({ url: browser.runtime.getURL('options/options.html'), active: false })
      await waitFor(() => browser.extension.getViews({ tabId: settings.id }).some(v => v.document.readyState === 'complete'), 8000)
      const view = browser.extension.getViews({ tabId: settings.id })[0]
      const replaySince = await stamp()
      /** @param {string} url */
      const from = url => view.fetch(url, { cache: 'no-store' }).then(() => 'answered', () => 'failed')
      /** @param {string} url */
      const seen = url => waitFor(() => routeOf(url) !== 'unseen', 2000)
      const first = await from(replayed)
      await seen(replayed)
      const before = `${first}/${routeOf(replayed)}/${blockReason(replayed)}`
      state.issued.get(replay).used = true
      routes.delete(replayed)
      const second = await from(replayed)
      await seen(replayed)
      const after = `${second}/${routeOf(replayed)}`
      if (after.startsWith('answered')) spentDirect++
      const bare = `${address(service)}${service === 'ipify' ? '&' : '?'}bulkhead-stray-${name}`
      const inQuery = `${bare}&bkh_probe=${replay}`
      /** @param {string} url */
      const own = async (url) => {
        const got = await fetch(url).then(() => 'answered', () => 'failed')
        await seen(url)
        return `${got}/${routeOf(url).startsWith(UNROUTABLE_HOST)}/${blockReason(url)}`
      }
      const stray = `${await own(bare)} ${await own(inQuery)}`
      releaseCheck(replay)
      await browser.tabs.remove(Number(settings.id)).catch(() => null)
      t(`L replay ${name} page=${before} spent=${after} ours=${stray} carried=${(await asked(service, exit, replaySince)).length}`)
    }

    // U: a config that can't be routed sends nothing anywhere, tab or no tab.
    const badId = await container('bh-bad')
    await store({ [badId]: { provider: 'mullvad', ip: '', port: 0, host: 'test-bad', socksHost: 'bad-socks5', city: '', country: '', cc: '' } })
    const answer = (/** @type {any} */ d) => {
      try {
        const out = route(d)
        return Array.isArray(out) && out.length === 2 && out[1] === null ? (out[0].host === UNROUTABLE_HOST ? 'nowhere' : 'exit') : `OTHER ${JSON.stringify(out)}`
      } catch (e) {
        return `THREW ${e}`
      }
    }
    const tabless = answer({ url: page(1), cookieStoreId: badId, tabId: -1, type: 'xmlhttprequest', requestId: 'e2e-bad' })
    await load(badId, `${page(1)}?bulkhead-bad`, 1500)
    t(`U unusable route=${tabless} blocked=${blockReason('bulkhead-bad')} direct=${await direct('bulkhead-bad')} passed=${await arrived('bulkhead-bad')}`)
    const live = issueCheck({ kind: 'check', id: thirdId, url: address('ipify') })
    const hostile = [
      { url: 'not a url' }, { url: '' }, { url: undefined }, { url: 7 }, { url: `https://${'a'.repeat(5000)}.example/` },
      { url: `${address('ipify')}#bkh_probe=${live}`, originUrl: 7, documentUrl: {} },
      { url: `${address('ipify')}#bkh_probe=${live}`, documentUrl: 'not a url', originUrl: 'not a url' },
      { url: page(1), documentUrl: `https://${'a'.repeat(5000)}/`, frameAncestors: [{}, { url: 7 }, null] },
      { url: page(1), frameAncestors: 'x', tabId: 'x', type: 7, requestId: undefined },
      { url: `#bkh_probe=${live}` }
    ].map(d => answer({ cookieStoreId: thirdId, tabId: 3, type: 'main_frame', requestId: 'e2e-hostile', ...d }))
    releaseCheck(live)
    routedAt.delete('e2e-hostile')
    routedAt.delete('e2e-bad')
    routedAt.delete(/** @type {any} */ (undefined))
    t(`U hostile answers=${[...new Set(hostile)].sort().join(',')} n=${hostile.length}`)
    await unassign(badId)
    await waitFor(() => !cfg(badId), 5000)
    await sleep(1500)

    await torCases(relayId, thirdId)
    await pageCases()

    // Z: a second copy of this page, opened in a tab, runs none of it.
    const copySince = await stamp()
    t('copy opening')
    const copy = await browser.tabs.create({ url: browser.runtime.getURL('_generated_background_page.html'), active: false })
    await sleep(3000)
    const copyView = browser.extension.getViews({ tabId: copy.id })[0]
    const copyLoaded = Boolean(copyView) && copyView.document.scripts.length >= 5 && typeof (/** @type {any} */ (copyView).providers) === 'object'
    await browser.tabs.remove(Number(copy.id)).catch(() => null)
    t('copy closed')
    t(`Z copy loaded=${copyLoaded} asked=${(await asked(undefined, undefined, copySince)).length} managed=${Object.keys(state.containers).length > 3}`)

    // W: what the services were sent, over everything above.
    const all = await asked()
    /** @param {(name: string, value: string) => boolean} test */
    const sent = test => all.filter((/** @type {any} */ r) => r.headers.some((/** @type {string} */ h, /** @type {number} */ i) => i % 2 === 0 && test(h.toLowerCase(), String(r.headers[i + 1])))).length
    const marked = all.filter((/** @type {any} */ r) => r.url.includes('bkh_probe') || r.url.includes('#')).length + sent((n, v) => v.includes('bkh_probe'))
    const named = sent((n, v) => v.includes('moz-extension') || v.includes(location.host))
    const services = [...new Set(all.map((/** @type {any} */ r) => r.service))].sort().join(',')
    const ownServer = all.filter((/** @type {any} */ r) => r.service === 'mullvad' && r.exit.startsWith('relay-')).length > 0
    t(`W wire services=${services} own=${ownServer} marker=${marked} origin=${sent(n => n === 'origin')} referer=${sent(n => n === 'referer')} cookie=${sent(n => n === 'cookie')} named=${named} n=${all.length}`)
    const meant = (/** @type {any} */ h) => h.url.includes('bulkhead-look-') || h.url.includes('bulkhead-direct-ok') || h.url === '/favicon.ico'
    const lookedOn = testLookedOn.filter(Boolean).length
    t(`W lookups named=${testLookups.length > 0 && testLookups.every((/** @type {string} */ n, /** @type {number} */ i) => n === (testLookedOn[i] ? 'am.i.mullvad.net' : 'firefox.settings.services.mozilla.com'))} mullvad=${lookedOn > 0} plain=${lookedOn < testLookups.length} outside=${testOutside.length} direct=${(await ctl('/leaks')).hits.filter((/** @type {any} */ h) => !meant(h)).length - spentDirect}${testOutside.length ? ` ${testOutside.join(' ')}` : ''}`)
    t('done')
  }

  // G: the settings page itself, through its own window.
  async function pageCases () {
    const id = await container('bh-page')
    const exit = await exitOn('page box', 'exit-4', 'off')
    const key = `custom:${exit}`
    await put(id, key)
    await waitFor(() => health(id) === 'unchecked', 5000)
    const tab = await browser.tabs.create({ url: browser.runtime.getURL('options/options.html'), active: false })
    /** @returns {any} */
    const view = () => browser.extension.getViews({ tabId: tab.id })[0]
    /** @param {string} k @returns {any} */
    const by = k => view() ? [...view().document.querySelectorAll('[data-k]')].find(e => e.dataset.k === k) : undefined
    /** @param {any} el @param {string} type */
    const fire = (el, type) => el.dispatchEvent(new (view().Event)(type, { bubbles: true }))
    await waitFor(() => by(`chk:${key}`), 10000)

    by(`chk:${key}`).click()
    await waitFor(() => by(`chksel:${key}`), 3000)
    const kept = ['customExits', 'containers', 'torPorts']
    const before = canon(await browser.storage.local.get(kept))
    const since = await stamp()
    const sel = by(`chksel:${key}`)
    sel.value = 'own'
    fire(sel, 'change')
    const rules = () => [...by(`chkrule:${key}`).options].map((/** @type {any} */ o) => o.disabled)
    /** @param {string} url */
    const typeUrl = (url) => {
      by(`chkurl:${key}`).value = url
      fire(by(`chkurl:${key}`), 'input')
    }
    by(`chkrule:${key}`).value = 'ip'
    fire(by(`chkrule:${key}`), 'change')
    typeUrl('http://example.i2p/')
    const [any, ip, json] = rules()
    const overHttp = `${ip && json}/${any}/${by(`chkfield:${key}`).closest('label').hidden === false}/${by(`chkrule:${key}`).value}`
    typeUrl('https://check.example/')
    const httpsRules = `${rules()[1]}/${rules()[2]}/${by(`chkrule:${key}`).value}`
    const boxShown = () => by('chkurl:tor:tor') && !by('chkurl:tor:tor').closest('[hidden]')
    by('chk:tor:tor').click()
    await waitFor(() => by('chksel:tor:tor'), 3000)
    const torBox = boxShown()
    by('chksel:tor:tor').value = 'own'
    fire(by('chksel:tor:tor'), 'change')
    const torBoxOwn = boxShown()
    by('chkcancel:tor:tor').click()
    by('cx-new').click()
    await waitFor(() => by('cx:new:check'), 3000)
    by('cx:new:check').value = 'own'
    fire(by('cx:new:check'), 'change')
    by('cx:new:rule').value = 'json'
    fire(by('cx:new:rule'), 'change')
    const formRules = (/** @type {string} */ url) => {
      by('cx:new:url').value = url
      fire(by('cx:new:url'), 'input')
      return [...by('cx:new:rule').options].slice(1).map((/** @type {any} */ o) => o.disabled).join('/')
    }
    const formHttp = formRules('http://example.i2p/')
    const formHttps = `${formRules('https://check.example/')}/${by('cx:new:rule').value}`
    by('cx:new:cancel').click()
    t(`G address http=${overHttp} https=${httpsRules} torbox=${torBox}>${torBoxOwn} form=${formHttp}>${formHttps}`)
    // as arrow keys on a closed select would move it
    for (const v of ['ipify', 'wtfismyip', 'mullvad', 'own', 'identme']) {
      sel.value = v
      fire(sel, 'change')
      await sleep(150)
    }
    await sleep(5600)
    const drafted = by(`chksel:${key}`) === sel && sel.value === 'identme' && by(`chkapply:${key}`).textContent === 'Check with ident.me'
    const stored = canon(await browser.storage.local.get(kept)) === before && cfg(id).check === 'off' && health(id) === 'unchecked'
    const early = (await asked('identme', 'exit-4', since)).length + (lastAsked.has(id) ? 1 : 0)
    by(`chkapply:${key}`).click()
    await waitFor(() => cfg(id) && cfg(id).check === 'identme', 5000)
    await settled(id)
    /** @returns {Promise<any[]>} */
    const records = async () => (await browser.storage.local.get('customExits')).customExits || []
    const record = (await records()).find(e => e.id === exit)
    t(`G chooser draft=${drafted} stored=${stored ? 'no' : 'CHANGED'} asked=${early} pressed=${record && record.check}/${health(id)}/${(await asked('identme', 'exit-4', since)).length > 0} closed=${!by(`chksel:${key}`)}`)

    by('cx-new').click()
    await waitFor(() => by('cx:new:host'), 3000)
    const host = by('cx:new:host')
    const name = by('cx:new:label')
    host.focus()
    host.value = 'box.example'
    fire(host, 'input')
    name.value = 'typed and not saved'
    fire(name, 'input')
    const doc = view().document
    const torCard = doc.getElementById('card-tor')
    const customCard = doc.getElementById('card-custom')
    // something the Tor card shows changes, so the next redraw has to replace it
    const perSite = state.torPerSite
    await browser.storage.local.set({ torPerSite: !perSite })
    const redrawn = await waitFor(() => doc.getElementById('card-tor') !== torCard, 12000)
    const same = by('cx:new:host') === host && by('cx:new:label') === name && host.isConnected && doc.getElementById('card-custom') === customCard
    const typed = host.value === 'box.example' && name.value === 'typed and not saved' && doc.activeElement === host
    await browser.storage.local.set({ torPerSite: perSite })
    t(`G form redrawn=${redrawn} same=${same} typed=${typed} saved=${(await records()).some(e => e.host === 'box.example')}`)

    const pickId = await container('bh-pick')
    await waitFor(() => by(`ch:${pickId}`), 9000)
    /** @returns {any} */
    const dlg = () => view().document.getElementById('picker-dialog')
    // the page behind the dialog has keys of the same name
    /** @param {string} k @returns {any} */
    const inDlg = k => [...dlg().querySelectorAll('[data-k]')].find(e => e.dataset.k === k)
    const assignments = async () => canon((await browser.storage.local.get('containers')).containers)
    const second = /** @type {any} */ (torPortList.find(p => p.port === TEST.exits['tor-2']))
    await setCheck(`tor:${second.id}`, 'own', { url: `http://${TEST.hidden.onion}:${TEST.leak}/pick`, rule: '2xx' })
    // off Mullvad for this case, or the dialog opens on Mullvad's tab and asks for the list
    const allExits = (await browser.storage.local.get('containers')).containers
    const onIt = Object.keys(allExits).filter(c => cfg(c) && cfg(c).provider === 'mullvad')
    await browser.storage.local.set({ containers: Object.fromEntries(Object.entries(allExits).filter(([c]) => !onIt.includes(c))) })
    await waitFor(() => !onMullvad(), 5000)
    // the page reads the exits again every 5 s
    await sleep(6500)
    const askedBefore = listAsks
    by(`ch:${pickId}`).click()
    await waitFor(() => dlg().open && inDlg('tab:tor'), 5000)
    const held = await assignments()
    await sleep(500)
    const opened = `${dlg().querySelector('[role=tab][aria-selected=true]').dataset.k}/${onMullvad()}/${listAsks - askedBefore}`
    const askedOpen = listAsks
    inDlg('tab:mullvad').click()
    await waitFor(() => listAsks > askedOpen, 3000)
    await sleep(300)
    const askedMullvad = listAsks - askedOpen
    const lookStart = Date.now()
    inDlg('tab:tor').click()
    await waitFor(() => inDlg('port'), 3000)
    inDlg('port').click()
    await waitFor(() => inDlg(`row:tor:${second.id}`), 3000)
    const listed = dlg().querySelectorAll('[role=radio]').length === torPortList.length
    const on = () => dlg().querySelector('[aria-checked=true]').dataset.k
    const first = on()
    dlg().querySelector('[role=radiogroup]').dispatchEvent(new (view().KeyboardEvent)('keydown', { key: 'ArrowDown', bubbles: true }))
    await sleep(150)
    const arrowed = on() !== first
    inDlg(`row:tor:${second.id}`).click()
    await sleep(300)
    // the look the tab started asks closed ports too, and those take seconds
    await waitFor(() => looking.size === 0 && Number(lookedAt.get(TEST.shut)) >= lookStart, 15000)
    await sleep(400)
    const chosen = dlg().querySelector('.torrows b').textContent === `Port ${second.port}` && !dlg().querySelector('[role=radiogroup]')
    const onionLine = dlg().querySelector('.torrows').textContent.includes('No ordinary website is contacted.')
    const untouched = (await assignments()) === held && !cfg(pickId)
    inDlg('tor-yes').click()
    // a first exit, so the page says first what happens
    await waitFor(() => inDlg('close-go'), STUCK_MS)
    await sleep(500)
    if (inDlg('close-go')) inDlg('close-go').click()
    await waitFor(() => cfg(pickId), STUCK_MS)
    await waitFor(() => !dlg().open, STUCK_MS)
    if (!await opens(pickId)) t('FAIL closing step of bh-pick')
    t(`G tor tab opened=${opened} mullvad=${askedMullvad} listed=${listed} arrowed=${arrowed} chosen=${chosen} onion=${onionLine} stored=${untouched ? 'no' : 'CHANGED'} pressed=${cfg(pickId) && cfg(pickId).host === `tor:${second.id}`} closed=${!dlg().open}`)
    const after = (await browser.storage.local.get('containers')).containers
    await browser.storage.local.set({ containers: { ...after, ...Object.fromEntries(onIt.map(c => [c, allExits[c]])) } })
    for (const c of onIt) await settled(c)

    const noteOff = async () => (await browser.storage.local.get('cookieNoteOff')).cookieNoteOff === true
    await waitFor(() => by(`ch:${id}`), 9000)
    by(`ch:${id}`).click()
    await waitFor(() => dlg().open && inDlg('tab:mullvad'), 5000)
    const asIs = await assignments()
    inDlg('tab:mullvad').click()
    await waitFor(() => dlg().querySelector('.picker-tunnel'), 8000)
    dlg().querySelector('.picker-tunnel').click()
    await waitFor(() => inDlg('leave-stay'), 3000)
    await sleep(300)
    const askedFirst = Boolean(inDlg('leave-go')) && (await assignments()) === asIs && cfg(id).host === key
    inDlg('leave-mute').click()
    inDlg('leave-stay').click()
    await sleep(300)
    const stayed = (await assignments()) === asIs && !(await noteOff()) && !inDlg('leave-go')
    inDlg('tab:tor').click()
    await waitFor(() => inDlg('tor-yes'), 3000)
    inDlg('tor-yes').click()
    await waitFor(() => inDlg('leave-go'), 3000)
    await sleep(300)
    const askedAgain = (await assignments()) === asIs && cfg(id).host === key && inDlg('leave-mute').checked === false
    inDlg('leave-mute').click()
    inDlg('leave-go').click()
    await waitFor(() => cfg(id) && cfg(id).provider === 'tor', 5000)
    await waitFor(() => !dlg().open, 3000)
    await sleep(300)
    t(`G cookie note asked=${askedFirst}/${askedAgain} stayed=${stayed} moved=${cfg(id).provider}/${await noteOff()} closed=${!dlg().open}`)

    if (tab.id !== undefined) await browser.tabs.remove(tab.id)
    await browser.storage.local.remove('cookieNoteOff')
    for (const c of [id, pickId]) await unassign(c)
    await waitFor(() => !cfg(id) && !cfg(pickId), 5000)
    await deleteCustomExit(exit)
    await browser.contextualIdentities.remove(pickId).catch(() => null)
  }

  // T: containers on a Tor of this computer, played by the two stand-ins.
  /** @param {string} relayId @param {string} customId */
  async function torCases (relayId, customId) {
    const torSince = await stamp()
    /** @param {string} exit @returns {Promise<{ logins: { user: string, pass: string, host: string, port: number }[], looks: number, connections: number }>} */
    const tor = exit => ctl(`/tor?exit=${exit}`)
    /** @param {string} exit @param {string} label @param {number} [from] */
    const passwords = async (exit, label, from = 0) => [...new Set((await tor(exit)).logins.slice(from).filter(l => l.host.startsWith(`${label}.`)).map(l => l.pass))]
    /** @param {string[]} a @param {string[]} b */
    const same = (a, b) => a.length === b.length && a.every(x => b.includes(x))
    /** @param {number} n */
    const site = n => `page-${n}.${TEST.pages}`
    /** @param {string} id @param {number} [n] */
    const pw = (id, n) => torLogins.password(id, n === undefined ? undefined : site(n))
    /** @param {number} n @param {string} steps */
    const lab = (n, steps) => page(n, `/lab?do=${steps}`)
    const everyone = () => Promise.all(Object.keys(state.containers).map(id => settled(id, 40000)))
    const P1 = TEST.exits['tor-1']
    const P2 = TEST.exits['tor-2']
    const policy = browser.privacy.network.webRTCIPHandlingPolicy

    const torA = await container('bh-tor-a')
    const torB = await container('bh-tor-b')
    const torC = await container('bh-tor-c')

    const added = [await addTorPort(P1, '  stand-in one  ', 'local'), await addTorPort(P2, 'x'.repeat(80), 'local'), await addTorPort(TEST.shut, undefined, 'local')]
    await waitFor(() => torPortList.length === 5, 5000)
    const [hostA, hostB, hostShut] = added.map(a => `tor:${a.id}`)
    const notAdded = [await addTorPort(P1, undefined, 'local'), await addTorPort(9050, undefined, 'local'), await addTorPort(0, undefined, 'local'), await addTorPort(65536, undefined, 'local'), await addTorPort('9051', undefined, 'local'), await addTorPort(4444, 'x', 'off'), await addTorPort(4444, 'x', 'own'), await addTorPort(4444, 'x'), await removeTorPort('tor'), await removeTorPort('nobody')]
    const portWords = /Port \d+ is already in the list\./.test(String(notAdded[0].error)) && /already in the list/.test(String(notAdded[1].error)) && /between 1 and 65535/.test(String(notAdded[2].error))
    t(`T ports added=${added.every(a => a.ok)} listed=${torPortList.map(p => p.port).join(',') === `9050,9150,${P1},${P2},${TEST.shut}`} check=${torPortList.map(p => p.check).join(',')} label=${torPortList[2].label}/${torPortList[3].label.length} refused=${notAdded.map(r => r.ok ? 'TAKEN' : 'no').join(',')} words=${portWords}`)

    // torA has an exit first, so that the press below is from one to another
    const plainFirst = await exitOn('tor first', 'exit-1', 'off')
    await put(torA, `custom:${plainFirst}`)
    await setLimitWebRTC(false)
    /** @type {string[]} */
    const order = []
    const realSet = policy.set
    const realGet = policy.get
    const realStore = browser.storage.local.set
    policy.set = (/** @type {any} */ a) => {
      order.push('policy')
      return realSet.call(policy, a)
    }
    browser.storage.local.set = (/** @type {any} */ items) => {
      if ('containers' in items) order.push(`store:${Object.keys(items).sort().join('+')}`)
      return realStore.call(browser.storage.local, items)
    }
    const recentsBefore = canon((await browser.storage.local.get('recents')).recents)
    const before = await realGet.call(policy, {})
    await put(torA, hostA)
    policy.set = realSet
    browser.storage.local.set = realStore
    const inForce = await policy.get({})
    const flags = await browser.storage.local.get(['limitWebRTC', 'torNoticeDone', 'recents'])
    const switchedOff = await setLimitWebRTC(false)
    const afterRefusal = (await browser.storage.local.get('limitWebRTC')).limitWebRTC
    // written past the refusal, as damaged storage would have it
    await browser.storage.local.set({ limitWebRTC: false })
    await waitFor(() => state.limitWebRTC === false, 5000)
    await syncWebRTC()
    const storedOff = `${(await policy.get({})).value}/${(await getHardening()).webRTC.on}/${(await getHardening()).webRTC.lockedBy.join('+')}`
    await browser.storage.local.set({ limitWebRTC: true })
    await waitFor(() => state.limitWebRTC === true, 5000)
    policy.get = async () => ({ value: 'default', levelOfControl: 'controlled_by_other_extensions' })
    const heldElsewhere = await assign(torB, hostA)
    policy.get = realGet
    await syncWebRTC()
    const notStored = !cfg(torB) && !(torB in (await browser.storage.local.get('containers')).containers)
    t(`T webrtc before=${before.value !== 'proxy_only'} order=${order.join('>')} held=${inForce.value}/${inForce.levelOfControl} flags=${flags.limitWebRTC}/${flags.torNoticeDone} off=${switchedOff.ok === false && /^Locked on while bh-tor-a is on Tor\./.test(switchedOff.error)}/${afterRefusal} storedoff=${storedOff} elsewhere=${heldElsewhere.ok ? 'TAKEN' : 'no'}/${/controls WebRTC here/.test(String(heldElsewhere.error))}/${notStored} recents=${canon(flags.recents) === recentsBefore}`)

    const offInUse = await setTorEnabled(false)
    const removeInUse = await removeTorPort(added[0].id)
    t(`T in use off=${offInUse.ok ? 'TAKEN' : 'no'}/${/^bh-tor-a is on Tor\. Move it to another exit first\.$/.test(String(offInUse.error))} remove=${removeInUse.ok ? 'TAKEN' : 'no'}/${/^bh-tor-a uses this Tor\. Move it to another exit first\.$/.test(String(removeInUse.error))} still=${cfg(torA).host === hostA}/${health(torA)}/${state.torEnabled} listed=${torPortList.some(p => p.id === added[0].id)}`)

    // there is no second extension in this suite, so what Firefox answers is
    // replaced, and the sync is called where its event would be
    const lockExit = await exitOn('lock plain', 'exit-1', 'off')
    const plain = await container('bh-lock-plain')
    await put(plain, `custom:${lockExit}`)
    const prefetch = browser.privacy.network.networkPredictionEnabled
    const realPrefetch = prefetch.get
    /** @param {string} marker */
    const both = async (marker) => {
      await load(torA, `${page(1)}?${marker}-tor`)
      await load(plain, `${page(1)}?${marker}-plain`)
      return `${await arrived(`${marker}-tor`)}/${blockReason(`${marker}-tor`)}/${await arrived(`${marker}-plain`)}`
    }
    const lockOpen = await both('lock-0')
    policy.get = async () => ({ value: 'default', levelOfControl: 'controlled_by_other_extensions' })
    await load(torA, `${page(1)}?lock-late`)
    const lockWebrtc = await both('lock-1')
    const lockSaid = `${(await getState()).containers[torA].gate.reason}/${(await getHardening()).webRTC.locked}`
    policy.get = realGet
    await syncWebRTC()
    const lockBack = await both('lock-2')
    prefetch.get = async () => ({ value: true, levelOfControl: 'controlled_by_other_extensions' })
    await syncPrefetch()
    const lockPrefetch = await both('lock-3')
    const lockRefused = await assign(torC, hostA)
    prefetch.get = realPrefetch
    await syncPrefetch()
    const lockBoth = await both('lock-4')
    const lockHeld = await prefetch.get({})
    t(`T locks open=${lockOpen} late=${await arrived('lock-late')} webrtc=${lockWebrtc} said=${lockSaid} back=${lockBack} prefetch=${lockPrefetch} refused=${lockRefused.ok ? 'TAKEN' : 'no'}/${/keeps prefetching on here/.test(String(lockRefused.error))}/${!cfg(torC)} back=${lockBoth} held=${lockHeld.value}/${lockHeld.levelOfControl} direct=${await direct('lock-')}`)
    await unassign(plain)
    await browser.contextualIdentities.remove(plain).catch(() => null)
    await deleteCustomExit(lockExit)

    await put(torB, hostA)
    await load(torA, lab(1, 'img:sub-1,frame:sub-2:img:sub-3,shared:sub-4'), 3000)
    await load(torA, lab(2, 'img:sub-1'), 2500)
    await load(torB, lab(1, 'img:sub-6'), 2500)
    await load(torA, lab(7, 'sw:sub-5'), 4000)
    const first = await tor('tor-1')
    const users = [...new Set(first.logins.map(l => l.user))]
    const mine = { a: pw(torA), a1: pw(torA, 1), a2: pw(torA, 2), a7: pw(torA, 7), b: pw(torB), b1: pw(torB, 1) }
    const apartAll = new Set(Object.values(mine)).size === 6 && Object.values(mine).every(p => /^[0-9a-f]{32,64}$/.test(p))
    t(`T logins user=${users.length === 1 && users[0] === '<torS0X>0' && users[0] === TOR_USERNAME} pages=${(await passwords('tor-1', 'page-1')).includes(mine.a1) && (await passwords('tor-1', 'page-1')).includes(mine.b1) && (await passwords('tor-1', 'page-2')).includes(mine.a2)} embedded=${same(await passwords('tor-1', 'sub-1'), [mine.a1, mine.a2])} frame=${same(await passwords('tor-1', 'sub-2'), [mine.a1])}/${same(await passwords('tor-1', 'sub-3'), [mine.a1])} shared=${same(await passwords('tor-1', 'sub-4'), [mine.a1])} sw=${same(await passwords('tor-1', 'sub-5'), [mine.a7])} containers=${same(await passwords('tor-1', 'sub-6'), [mine.b1])}/${apartAll} health=${health(torA)}/${health(torB)} asked=${(await asked(undefined, 'tor-1', torSince)).length} looks=${first.looks} direct=${await direct('/lab') + await direct('/x')} failed=${(await ctl('/pages')).filter((/** @type {string} */ u) => u.includes('sw-failed')).join(' ')}`)

    state.containers = Object.create(null)
    await hydrate()
    const restarted = `${health(torA)}/${health(torB)}`
    await load(torA, `${page(1)}?bulkhead-tor-restart`)
    await everyone()
    t(`T restart health=${restarted} passed=${await arrived('bulkhead-tor-restart')} asked=${(await asked(undefined, 'tor-1', torSince)).length} looks=${(await tor('tor-1')).looks} fresh=${pw(torA) !== mine.a && pw(torA, 1) !== mine.a1 && pw(torB) !== mine.b}`)

    const oddTab = await browser.tabs.create({ url: lab(3, 'blobworker:sub-7,frame:sub-8:frame:sub-9:img:sub-10,blank:sub-11,srcdoc:sub-12,sandbox:sub-13:img:sub-14,dataworker:sub-15,frame:sub-16:blobworker:sub-17,sandsrcdoc:sub-18,sandbox:sub-19:blobworker:sub-20'), cookieStoreId: torA, active: false })
    // frames in frames and their workers take a while, more so on the oldest build
    for (let i = 0; i < 30; i++) {
      await sleep(500)
      const arrivedAt = new Set((await tor('tor-1')).logins.map(l => l.host.split('.')[0]))
      if ([...Array(14).keys()].every(n => arrivedAt.has(`sub-${n + 7}`))) break
    }
    await browser.tabs.remove(Number(oddTab.id)).catch(() => null)
    const odd = { site: 0, container: 0, other: 0, missing: 0 }
    /** @type {string[]} */
    const oddWhere = []
    for (let n = 7; n <= 20; n++) {
      const seen = await passwords('tor-1', `sub-${n}`)
      if (!seen.length) {
        odd.missing++
        oddWhere.push(`sub-${n}:missing`)
      }
      for (const p of seen) {
        const kind = p === pw(torA, 3) ? 'site' : p === pw(torA) ? 'container' : 'other'
        odd[kind]++
        if (kind !== 'site') oddWhere.push(`sub-${n}:${kind}`)
      }
    }
    t(`T odd other=${odd.other} missing=${odd.missing} site=${odd.site} container=${odd.container} ${oddWhere.join(' ')}`)

    await load(torA, lab(5, 'away:page-6:sub-24'), 3500)
    const stayed = await passwords('tor-1', 'sub-24')
    t(`T stays own=${same(stayed, [pw(torA, 5)])} target=${stayed.includes(pw(torA, 6))} asked=${await arrived('/nothing')}`)

    await load(torA, lab(4, 'ws:sub-21'), 2500)
    const wsd = { url: `ws://sub-21.${TEST.pages}:${TEST.leak}/x`, type: 'websocket', tabId: 77001, frameId: 0, cookieStoreId: torA, requestId: 'e2e-ws', documentUrl: lab(4, ''), originUrl: lab(4, ''), frameAncestors: [], timeStamp: Date.now() }
    const byRouter = /** @type {any} */ (route(/** @type {any} */ (wsd)))
    const byTail = /** @type {any} */ (tail ? tail.fn(/** @type {any} */ (wsd)) : null)
    const tailSame = Array.isArray(byRouter) && Array.isArray(byTail) && byRouter[0].password === pw(torA, 4) && byTail[0].password === pw(torA, 4) && byTail[0].username === TOR_USERNAME && byTail[1] === null
    routedAt.delete('e2e-ws')
    tabSite.delete(77001)
    t(`T websocket wire=${same(await passwords('tor-1', 'sub-21'), [pw(torA, 4)])} tail=${tailSame}`)

    await browser.storage.local.set({ torPerSite: false })
    await waitFor(() => state.torPerSite === false, 5000)
    const flatFrom = (await tor('tor-1')).logins.length
    await load(torA, lab(5, 'img:sub-22'), 2500)
    await load(torA, lab(6, 'img:sub-22'), 2500)
    const flat = [await passwords('tor-1', 'page-5', flatFrom), await passwords('tor-1', 'page-6', flatFrom), await passwords('tor-1', 'sub-22', flatFrom)]
    await browser.storage.local.set({ torPerSite: true })
    await waitFor(() => state.torPerSite === true, 5000)
    t(`T per site off one=${flat.every(seen => same(seen, [pw(torA)]))} sites=${torLogins.sites(torA)}`)

    const circuitTab = await browser.tabs.create({ url: lab(1, 'img:sub-23'), cookieStoreId: torA, active: false })
    await sleep(2500)
    const old = { a: pw(torA), a1: pw(torA, 1), a2: pw(torA, 2), b1: pw(torB, 1) }
    const circuitSince = await stamp()
    const looksBefore = (await tor('tor-1')).looks
    const forTab = await newCircuit(torA, circuitTab.id)
    const siteOnly = pw(torA, 1) !== old.a1 && pw(torA, 2) === old.a2 && pw(torA) === old.a && pw(torB, 1) === old.b1
    await browser.tabs.reload(Number(circuitTab.id), { bypassCache: true })
    await sleep(2500)
    const onWire = same(await passwords('tor-1', 'sub-23'), [old.a1, pw(torA, 1)])
    const view = await getState(circuitTab.id)
    const told = JSON.stringify(view)
    const quiet = ![old.a, old.a1, pw(torA), pw(torA, 1), pw(torB)].some(p => told.includes(p)) && canon(Object.keys(view.tab || {})) === canon(['forSite', 'since']) && typeof view.circuits[torA] === 'number'
    const forAll = await newCircuit(torA)
    const whole = pw(torA) !== old.a && pw(torA, 2) !== old.a2 && pw(torB, 1) === old.b1
    const noCircuit = [await newCircuit(relayId), await newCircuit(customId), await newCircuit('firefox-container-99999'), await newCircuit(undefined)]
    await browser.tabs.remove(Number(circuitTab.id)).catch(() => null)
    t(`T new circuit ok=${forTab.ok}/${forAll.ok} site=${siteOnly} wire=${onWire} all=${whole} health=${health(torA)}/${health(torB)} asked=${(await asked(undefined, 'tor-1', circuitSince)).length} looks=${(await tor('tor-1')).looks - looksBefore} others=${noCircuit.map(r => r.ok ? 'TAKEN' : 'no').join(',')} state=${quiet}`)

    const tailTab = await browser.tabs.create({ url: `${page(2)}?bulkhead-first`, cookieStoreId: torA, active: false })
    await sleep(2000)
    rerouted.set(Number(tailTab.id), { id: torA, via: '', at: Date.now(), main: false })
    tailMovedAt = 0
    await browser.tabs.update(Number(tailTab.id), { url: `${page(2)}?bulkhead-tail-open` })
    await sleep(2000)
    const tailAge = [...tailAges].find(([u]) => u.includes('bulkhead-tail-open'))
    await browser.tabs.remove(Number(tailTab.id)).catch(() => null)
    t(`T tail moved=${Boolean(tailAge) && /** @type {any} */ (tailAge)[1] < 500} cleared=${!rerouted.has(Number(tailTab.id))} gate=${exitState(cfg(torA)).reason} passed=${await arrived('bulkhead-tail-open')}`)

    await put(torB, hostB)
    await load(torB, `${page(7)}?bulkhead-tor-alive`)
    const aliveLooks = (await tor('tor-2')).looks
    const livedOn = pw(torB)
    await ctl('/kill?exit=tor-2')
    const deadTab = await browser.tabs.create({ url: `${page(7)}?bulkhead-tor-dead`, cookieStoreId: torB, active: false })
    await waitFor(() => health(torB) === 'down', 25000)
    await browser.tabs.remove(Number(deadTab.id)).catch(() => null)
    const died = `${outcomeOf('bulkhead-tor-dead')}/${health(torB)}/${cfg(torB).healthDetail}/${torSeen.get(P2) && torSeen.get(P2).found}`
    const meanwhile = pw(torB)
    const lastLook = lookedAt.get(P2)
    const stoppedTab = await browser.tabs.create({ url: `${page(7)}?bulkhead-tor-blocked`, cookieStoreId: torB, active: false })
    await sleep(1500)
    const soon = lookedAt.get(P2) !== lastLook
    const stoppedSite = await siteOfTab(stoppedTab.id, torB) === site(7) && await siteOfTab(stoppedTab.id, torA) === ''
    await browser.tabs.remove(Number(stoppedTab.id)).catch(() => null)
    lookedAt.set(P2, Date.now() - 16000)
    await load(torB, `${page(7)}?bulkhead-tor-later`, 1000)
    const later = Date.now() - Number(lookedAt.get(P2)) < 5000
    await waitFor(() => !looking.has(P2), 9000)
    const stillDown = health(torB)
    await ctl('/revive?exit=tor-2')
    lookedAt.set(P2, Date.now() - 16000)
    await load(torB, `${page(7)}?bulkhead-tor-back`, 1500)
    await waitFor(() => health(torB) === 'unchecked', 6000)
    const back = health(torB)
    const freshLogins = `${meanwhile !== livedOn}/${pw(torB) !== meanwhile && pw(torB) !== livedOn}`
    await load(torB, `${page(7)}?bulkhead-tor-open`)
    await ctl('/kill?exit=tor-2')
    await checkNow(torB)
    const pressedDead = health(torB)
    await ctl('/revive?exit=tor-2')
    await checkNow(torB)
    t(`T dies before=${aliveLooks} outcome=${died} direct=${await direct('bulkhead-tor-')} blocked=${blockReason('bulkhead-tor-blocked')} soon=${soon} later=${later}/${stillDown} back=${back} passed=${await arrived('bulkhead-tor-open')} recheck=${pressedDead}>${health(torB)} asked=${(await asked(undefined, 'tor-2', torSince)).length} stopped=${stoppedSite} logins=${freshLogins}`)

    await put(torC, hostShut)
    const shutExit = await saveCustomExit({ label: 'never open', host: '127.0.0.1', port: TEST.shut, check: 'off' })
    const shutId = await container('bh-shut')
    await put(shutId, `custom:${shutExit.id}`)
    const shutStart = `${health(torC)}/${health(shutId)}`
    const shutTabs = [
      await browser.tabs.create({ url: `http://shut-1.${TEST.pages}:${TEST.leak}/ok?bulkhead-shut`, cookieStoreId: torC, active: false }),
      await browser.tabs.create({ url: `http://shut-2.${TEST.pages}:${TEST.leak}/ok?bulkhead-shut`, cookieStoreId: shutId, active: false })
    ]
    await waitFor(() => health(torC) === 'down' && health(shutId) === 'pagesfail', 25000)
    for (const tab of shutTabs) await browser.tabs.remove(Number(tab.id)).catch(() => null)
    t(`T closed start=${shutStart} then=${health(torC)}/${health(shutId)} outcome=${outcomeOf('shut-1.')}/${outcomeOf('shut-2.')} passed=${await arrived('bulkhead-shut')} direct=${await direct('bulkhead-shut')}`)
    await unassign(shutId)
    await browser.contextualIdentities.remove(shutId).catch(() => null)

    await mode('torproject', 'tor', 1500)
    const chosenFrom = (await tor('tor-1')).logins.length
    const chose = await setCheck(hostA, 'torproject')
    await waitFor(() => cfg(torA).check === 'torproject', 5000)
    const chosenStart = health(torA)
    await load(torA, `${page(1)}?bulkhead-chosen-early`, 700)
    await settled(torA)
    const chosenLogin = same(await passwords('tor-1', 'torproject', chosenFrom), [pw(torA)])
    await load(torA, `${page(1)}?bulkhead-chosen-open`)
    const chosen = `${chose.ok}/${chosenStart}/${blockReason('bulkhead-chosen-early')} health=${health(torA)} ip=${cfg(torA).exitIp} login=${chosenLogin} passed=${await arrived('bulkhead-chosen-open')}`
    await mode('torproject')
    await checkNow(torA)
    await load(torA, `${page(1)}?bulkhead-chosen-nottor`, 700)
    const notExit = `${health(torA)}/${blockReason('bulkhead-chosen-nottor')}/${cfg(torA).exitIp}`
    await mode('torproject', 'stall')
    const silentSince = await stamp()
    const silentFrom = (await tor('tor-1')).logins.length
    const silentOld = pw(torA)
    await checkNow(torA)
    await load(torA, `${page(1)}?bulkhead-chosen-silent`, 700)
    const silentSeen = await passwords('tor-1', 'torproject', silentFrom)
    const silent = `${health(torA)}/${blockReason('bulkhead-chosen-silent')}/${(await asked('torproject', 'tor-1', silentSince)).length}/${pw(torA) !== silentOld && silentSeen.includes(pw(torA)) && !silentSeen.includes(silentOld) && silentSeen.length <= 2}`
    await mode('torproject', 'tor')
    const heldSince = await stamp()
    await newCircuit(torA)
    await waitFor(() => health(torA) === 'up', 8000)
    const renewed = `${health(torA)}/${(await asked('torproject', 'tor-1', heldSince)).length}`
    await setCheck(hostA, 'onion')
    await waitFor(() => cfg(torA).check === 'onion', 5000)
    await settled(torA)
    const onion = `${health(torA)}/${cfg(torA).exitIp || 'none'}/${exitState(cfg(torA)).reason}`
    await setCheck(hostA, 'torproject')
    await waitFor(() => cfg(torA).check === 'torproject', 5000)
    await settled(torA)
    t(`T chosen ${chosen} nottor=${notExit} silent=${silent} renewed=${renewed} onion=${onion} back=${health(torA)}`)

    const narrowed = providers.OWN_SCHEMES.splice(1)
    const ownOnion = `http://${TEST.hidden.onion}:${TEST.leak}/tor`
    const torRefused = [await setCheck(hostA, 'own', { url: `http://${TEST.hidden.i2p}/`, rule: '2xx' }), await setCheck(hostA, 'own', { url: ownOnion, rule: 'json', field: 'ip' })].map(r => r.ok ? 'TAKEN' : r.code || r.field)
    await mode('hidden', 'ok', 1500)
    const torOwnSince = await stamp()
    const torOwn = await setCheck(hostA, 'own', { url: ownOnion, rule: '2xx' })
    await waitFor(() => cfg(torA).check === 'own', 5000)
    const torOwnStart = health(torA)
    await load(torA, `${page(1)}?bulkhead-own-early`, 700)
    await settled(torA)
    await load(torA, `${page(1)}?bulkhead-own-open`)
    const torOwnAsked = await asked('hidden', undefined, torOwnSince)
    const torOwnSaw = `start=${torOwn.ok}/${torOwnStart}/${blockReason('bulkhead-own-early')} health=${health(torA)} passed=${await arrived('bulkhead-own-open')} asked=${torOwnAsked.length} tor=${torOwnAsked.every((/** @type {any} */ r) => r.exit === 'tor-1')}`
    const portRecord = async () => (await browser.storage.local.get('torPorts')).torPorts.find((/** @type {any} */ p) => `tor:${p.id}` === hostA)
    const torOwnStored = (await portRecord()).own.url === ownOnion ? 'own' : 'OTHER'
    await mode('hidden', 'redirect')
    const torMovedSince = await stamp()
    await setCheck(hostA, 'own', { url: `${ownOnion}-moved`, rule: '2xx' })
    await waitFor(() => cfg(torA).own && cfg(torA).own.url === `${ownOnion}-moved`, 5000)
    await settled(torA)
    const torMoved = `${health(torA)}/${(await asked('hidden', undefined, torMovedSince)).some((/** @type {any} */ r) => r.url === '/elsewhere')}`
    await mode('hidden')
    providers.OWN_SCHEMES.push(...narrowed)
    await setCheck(hostA, 'torproject')
    await waitFor(() => cfg(torA).check === 'torproject', 5000)
    await settled(torA)
    t(`T own refused=${torRefused.join(',')} ${torOwnSaw} stored=${torOwnStored}/${(await portRecord()).own ? 'KEPT' : 'none'} moved=${torMoved} direct=${await direct('bulkhead-own-')}`)

    const stillSince = await stamp()
    const stillLooks = (await tor('tor-1')).looks
    await load(torA, page(2, '/flood?host=dead-3&n=20'), 3500)
    const tabErrors = [...outcomes].filter(([u, o]) => u.includes('dead-3.') && o !== 'completed').length
    await probe(torA)
    nextProbeAt.set(torA, Date.now() - 1)
    scheduleProbe(torA)
    const due = nextProbeAt.has(torA)
    await hydrate()
    await sleep(RECHECK_DELAY_MS + 500)
    const still = `errors=${tabErrors >= 20} asked=${(await asked(undefined, 'tor-1', stillSince)).length} due=${due} looks=${(await tor('tor-1')).looks - stillLooks} health=${health(torA)}`
    await setCheck(hostB, 'torproject')
    await waitFor(() => cfg(torB).check === 'torproject', 5000)
    await settled(torB)
    const otherUp = health(torB)
    await ctl('/kill?exit=tor-2')
    await look(P2)
    const otherDead = health(torB)
    await ctl('/revive?exit=tor-2')
    const unpressedSince = await stamp()
    await look(P2)
    await sleep(700)
    const unpressed = `${health(torB)}/${(await asked(undefined, 'tor-2', unpressedSince)).length}/${torSeen.get(P2) && torSeen.get(P2).found}`
    await lookForTor([P2], true)
    await settled(torB)
    t(`T quiet ${still} port=${otherUp}>${otherDead} unpressed=${unpressed} pressed=${health(torB)}/${(await asked('torproject', 'tor-2', unpressedSince)).length}`)

    await put(torB, hostA)
    await put(torC, hostA)
    await everyone()
    await mode('torproject', 'tor', 500)
    await mode('mullvad', 'ok', 500)
    /** @param {any[]} rs */
    const apart = (rs) => {
      const sorted = [...rs].sort((a, b) => a.start - b.start)
      return sorted.every((r, i) => i === 0 || r.start >= sorted[i - 1].end)
    }
    let turnSince = await stamp()
    state.containers = Object.create(null)
    await hydrate()
    await everyone()
    const atStart = await asked('torproject', 'tor-1', turnSince)
    const startHealth = [torA, torB, torC].map(health).join(',')
    turnSince = await stamp()
    await setCheck(hostA, 'mullvad')
    await waitFor(() => [torA, torB, torC].every(id => cfg(id).check === 'mullvad'), 5000)
    await everyone()
    const byMullvad = await asked('mullvad', 'tor-1', turnSince)
    await mode('torproject', 'tor')
    await mode('mullvad')
    t(`T one at a time start=${atStart.length} apart=${apart(atStart)} health=${startHealth} mullvad=${byMullvad.length} apart=${apart(byMullvad)} health=${[torA, torB, torC].map(health).join(',')} ips=${new Set([torA, torB, torC].map(id => cfg(id).exitIp)).size}`)

    const morePorts = [await addTorPort(TEST.closed, 'closed', 'local'), await addTorPort(TEST.exits['exit-2'], 'not tor', 'local')]
    await waitFor(() => torPortList.length === 7, 5000)
    await put('firefox-default', `custom:${await exitOn('default again', 'exit-4', 'mullvad')}`)
    await settled('firefox-default')
    const lookSince = await stamp()
    const lookFrom = (await tor('tor-1')).looks
    const lookStart = Date.now()
    await lookForTor([TEST.exits['exit-2'], P1], false)
    const lookTook = Date.now() - lookStart
    const sawTor = torSeen.get(P1)
    const sawSocks = torSeen.get(TEST.exits['exit-2'])
    await lookForTor([TEST.closed], false)
    const sawClosed = torSeen.get(TEST.closed)
    await lookForTor([TEST.canary, 1, '9050', null], true)
    await sleep(1000)
    const listed = (await getState()).torPorts.map((/** @type {any} */ p) => `${p.port === P1 ? 'tor' : p.port === TEST.closed ? 'closed' : p.port === TEST.exits['exit-2'] ? 'socks' : 'other'}:${p.found}`).filter((/** @type {string} */ x) => !x.startsWith('other')).sort().join(',')
    t(`T look tor=${sawTor && sawTor.found}/${(await tor('tor-1')).looks - lookFrom} socks=${sawSocks && sawSocks.found} quick=${lookTook < 3000} closed=${sawClosed && sawClosed.found} unlisted=${torSeen.has(TEST.canary) || torSeen.has(1)} view=${listed}`)
    t(`T look quiet default=${health('firefox-default')} asked=${(await asked('mullvad', 'exit-4', lookSince)).length} errorcheck=${lastErrorProbe.has('firefox-default')}`)
    const pinnedTo = await saveCustomExit({ label: 'closed again', host: '127.0.0.1', port: TEST.closed, check: 'mullvad' })
    await put('firefox-default', `custom:${pinnedTo.id}`)
    await waitFor(() => health('firefox-default') !== 'unknown' && !probesInFlight.has('firefox-default'), 15000)
    const pinned = `${exitState(cfg('firefox-default')).open}/${state.allowLocal}`
    const pinnedAt = Number(torSeen.get(P1) && /** @type {any} */ (torSeen.get(P1)).at)
    await sleep(20)
    await lookForTor([P1], false)
    const throughGate = Boolean(torSeen.get(P1)) && /** @type {any} */ (torSeen.get(P1)).found === true && /** @type {any} */ (torSeen.get(P1)).at > pinnedAt
    await load('', `http://127.0.0.1:${P1}/?bulkhead-port-page`, 1500)
    const pageAsked = ['check-failed', 'proxy-down'].includes(blockReason('bulkhead-port-page')) ? 'stopped' : blockReason('bulkhead-port-page')
    await unassign('firefox-default')
    await waitFor(() => !cfg('firefox-default'), 5000)
    t(`T look pinned open=${pinned} seen=${throughGate} page=${pageAsked} looks=${(await tor('tor-1')).looks - lookFrom} logged=${blockLog.some(b => b.url.includes('bkh_probe') && b.url.includes('127.0.0.1'))}`)
    const gone = [await removeTorPort(morePorts[0].id), await removeTorPort(morePorts[1].id)]
    await waitFor(() => torPortList.length === 5, 5000)

    const answer = (/** @type {any} */ d) => {
      try {
        const out = /** @type {any} */ (route(d))
        if (!Array.isArray(out) || out.length !== 2 || out[1] !== null) return `OTHER ${JSON.stringify(out)}`
        if (out[0].host === UNROUTABLE_HOST) return 'nowhere'
        return out[0].port === P1 && out[0].username === TOR_USERNAME && /^[0-9a-f]{32,64}$/.test(out[0].password) ? 'exit' : `OTHER ${JSON.stringify(out)}`
      } catch (e) {
        return `THREW ${e}`
      }
    }
    const long = `https://${'a'.repeat(5000)}.example/`
    const hostile = [
      { url: 'not a url' }, { url: '' }, { url: undefined }, { url: 7 }, { url: long },
      { url: page(1), documentUrl: 'not a url', originUrl: 'not a url', type: 'image' },
      { url: page(1), documentUrl: long, frameAncestors: [{}, { url: 7 }, null], type: 'image' },
      { url: page(1), frameAncestors: [{ frameId: 0 }], type: 'image' },
      { url: page(1), frameAncestors: [{ url: long }], documentUrl: 7, type: 'image' },
      { url: page(1), frameAncestors: 'x', tabId: 'x', type: 7, requestId: undefined },
      { url: page(1), documentUrl: 'blob:', frameId: 'x', type: 'xmlhttprequest' },
      { url: page(1), tabId: 2 ** 40, frameId: null, documentUrl: {}, type: 'websocket' }
    ].map(d => answer({ cookieStoreId: torA, tabId: 3, type: 'main_frame', requestId: 'e2e-hostile', ...d }))
    routedAt.delete('e2e-hostile')
    routedAt.delete(/** @type {any} */ (undefined))
    tabSite.delete(3)
    tabSite.delete(2 ** 40)
    t(`T hostile answers=${[...new Set(hostile)].sort().join(',')} n=${hostile.length} ports=${gone.every(g => g.ok)}`)

    const mover = await container('bh-mover')
    /** @param {string} exit */
    const carried = async exit => (await ctl(`/carried?exit=${exit}`)).filter((/** @type {string} */ h) => h.startsWith('page-8.')).length
    await store({ [mover]: relay('relay-b') })
    await settled(mover)
    await load(mover, `${page(8)}?bulkhead-move-1`)
    const viaRelay = await carried('relay-b')
    await put(mover, hostA)
    await settled(mover)
    await load(mover, `${page(8)}?bulkhead-move-2`)
    const viaTor = await carried('tor-1')
    const leftRelay = await carried('relay-b') - viaRelay
    const moverFlags = await browser.storage.local.get(['limitWebRTC', 'torNoticeDone'])
    const hadLogin = torLogins.ids().includes(mover)
    await put(mover, `custom:${await exitOn('mover', 'exit-3', 'mullvad')}`)
    await settled(mover)
    await load(mover, `${page(8)}?bulkhead-move-3`)
    const viaCustom = await carried('exit-3')
    const leftTor = await carried('tor-1') - viaTor
    await unassign(mover)
    await waitFor(() => !cfg(mover), 5000)
    await load(mover, `${page(8)}?bulkhead-direct-ok`)
    t(`T switch relay=${viaRelay > 0} tor=${viaTor > 0}/${leftRelay} custom=${viaCustom > 0}/${leftTor} none=${await carried('exit-3') - viaCustom} health=${[health(torA), health(torB)].join(',')} flags=${moverFlags.limitWebRTC}/${moverFlags.torNoticeDone} login=${hadLogin}>${torLogins.ids().includes(mover)} arrived=${await arrived('bulkhead-move-')}`)
    await browser.contextualIdentities.remove(mover).catch(() => null)

    const shownBefore = lastBlockedPage
    /** @param {string} named @param {string} reason */
    const stage = async (named, reason) => {
      const tab = await browser.tabs.create({ url: `${browser.runtime.getURL('blocked/blocked.html')}?reason=${reason}&container=${encodeURIComponent(named)}&url=${encodeURIComponent(page(3))}`, cookieStoreId: torA, active: false })
      for (let i = 0; i < 80 && (await browser.tabs.get(Number(tab.id))).status !== 'complete'; i++) await sleep(100)
      await sleep(1200)
      await browser.tabs.remove(Number(tab.id)).catch(() => null)
    }
    await stage(torB, 'proxy-down')
    const unheard = lastBlockedPage === shownBefore
    await stage(torA, 'x'.repeat(500))
    const heard = lastBlockedPage !== shownBefore && lastBlockedPage !== null && lastBlockedPage.container === torA && lastBlockedPage.reason === 'x'.repeat(64)
    t(`T staged page other=${unheard} own=${heard}`)

    const newcomer = await container('bh-tor-first')
    const loginsBefore = await passwords('tor-1', 'page-7')
    const newcomerAt = Date.now()
    /** @type {number[]} */
    const newcomerTabs = []
    /** @param {browser.tabs.Tab} tab */
    const newcomerSeen = (tab) => {
      if (tab.cookieStoreId === newcomer) newcomerTabs.push(Number(tab.id))
    }
    browser.tabs.onCreated.addListener(newcomerSeen)
    const newcomerLetGo = holdClosing()
    const newcomerOut = await giveExit(newcomer, hostA, undefined, true)
    const earlyTab = await browser.tabs.create({ url: page(7, '/ok?bulkhead-tor-first-early'), cookieStoreId: newcomer, active: false })
    await waitFor(() => outcomeOf('bulkhead-tor-first-early') === 'completed' || (lastBlockedPage && lastBlockedPage.container === newcomer), STUCK_MS)
    await browser.tabs.remove(Number(earlyTab.id)).catch(() => null)
    const newcomerReason = lastBlockedPage && lastBlockedPage.container === newcomer ? lastBlockedPage.reason : 'NONE-LEAKED'
    newcomerLetGo()
    const newcomerOpen = await opens(newcomer)
    const newcomerTook = Date.now() - newcomerAt
    browser.tabs.onCreated.removeListener(newcomerSeen)
    const newcomerHelpers = newcomerTabs.filter(id => id !== earlyTab.id)
    const newcomerGone = await until(() => allGone(newcomerHelpers))
    const lateTab = await browser.tabs.create({ url: page(7, '/ok?bulkhead-tor-first-late'), cookieStoreId: newcomer, active: false })
    await waitFor(() => outcomeOf('bulkhead-tor-first-late') !== 'none', STUCK_MS)
    // time for one that should not arrive
    await sleep(500)
    await browser.tabs.remove(Number(lateTab.id)).catch(() => null)
    const newLogins = (await passwords('tor-1', 'page-7')).filter(l => !loginsBefore.includes(l))
    t(`T first ok=${newcomerOut.ok} blocked=${newcomerReason} tabs=${newcomerHelpers.length} gone=${newcomerGone} open=${newcomerOpen} early=${await arrived('bulkhead-tor-first-early')} late=${await arrived('bulkhead-tor-first-late')} login=${newLogins.length === 1 && newLogins[0] === pw(newcomer, 7)} direct=${await direct('bulkhead-tor-first')} took=${newcomerTook}`)
    await unassign(newcomer)
    await browser.contextualIdentities.remove(newcomer).catch(() => null)

    for (const id of [torA, torB, torC]) await unassign(id)
    await waitFor(() => !cfg(torA) && !cfg(torB) && !cfg(torC), 5000)
    const switched = await setTorEnabled(false)
    await waitFor(() => state.torEnabled === false, 5000)
    const connections = async () => (await tor('tor-1')).connections + (await tor('tor-2')).connections
    const connectedBefore = await connections()
    const seenBefore = canon([...torSeen])
    const whileOff = await assign(torA, hostA)
    const notLooked = [await look(P1, true), await look(P2), (await lookForTor(undefined, true)).ok, (await lookForTor([P1, P2], false)).ok]
    lookAfterError(P1)
    await recheckAll()
    await sleep(1000)
    t(`T tor off ok=${switched.ok} assign=${whileOff.ok ? 'TAKEN' : 'no'}/${/^Tor is switched off in Settings\.$/.test(String(whileOff.error))}/${!cfg(torA)} looked=${notLooked.join(',')} connections=${await connections() - connectedBefore} seen=${canon([...torSeen]) === seenBefore} view=${(await getState()).torEnabled}`)
    await setTorEnabled(true)
    await waitFor(() => state.torEnabled === true, 5000)

    const released = await setLimitWebRTC(false)
    const afterRelease = `${released.ok !== false}/${(await policy.get({})).value !== 'proxy_only'}/${released.webRTC.lockedBy.length}`
    await setLimitWebRTC(true)
    torLogins.password('firefox-private')
    const extra = await browser.windows.create({ url: 'about:blank' })
    await sleep(700)
    await browser.windows.remove(Number(extra.id))
    await waitFor(() => !torLogins.ids().includes('firefox-private'), 4000)
    t(`T released webrtc=${afterRelease} back=${(await policy.get({})).value} private=${!torLogins.ids().includes('firefox-private')} logins=${torLogins.ids().length}`)
    for (const id of [torA, torB, torC]) await browser.contextualIdentities.remove(id).catch(() => null)
  }

  setTimeout(() => {
    run().catch((e) => {
      log(`[test] FAIL ${e && e.stack ? e.stack : e}`)
      log('[test] done')
    })
  }, 3000)
})()
