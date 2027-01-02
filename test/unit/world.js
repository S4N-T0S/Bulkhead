'use strict'
// The background scripts, whole, in a vm context of their own: a browser that
// is only what they touch, storage in memory, a clock turned by hand, and a
// fetch that asks the router and then the gate as Firefox would.
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const { afterEach } = require('node:test')

const SRC = path.join(__dirname, '..', '..', 'src')
const BASE = 'moz-extension://0b9d0c2e-7f5a-4c1d-9a55-3f0f6f2b8e11/'
const SELF = `${BASE}_generated_background_page.html`

/** @type {any[]} */
const made = []
// a row that had no exit and is open on one needs both reloads seen at the gate
afterEach(() => {
  const open = made.splice(0).flatMap(w => w.unclosed)
  if (open.length) throw new Error(`a first exit opened with nothing closed: ${open.join(', ')}`)
})

/**
 * @param {Record<string, unknown>} [storage]
 * @param {{ id: number, incognito: boolean }[]} [windows]
 * @param {(browser: any) => void} [rig]
 * @param {boolean} [clocked] the wait of the closing step takes its time, and w.advance runs it
 * @returns {any}
 */
function world (storage = {}, windows = [], rig, clocked = false) {
  let now = 1_800_000_000_000
  /** @type {{ at: number, fn: Function }[]} */
  let timers = []
  /** @type {Record<string, Function[]>} */
  const listeners = {}
  /** @param {string} name */
  const ev = name => ({
    addListener: (/** @type {Function} */ fn) => {
      (listeners[name] ||= []).push(fn)
    },
    removeListener: (/** @type {Function} */ fn) => {
      listeners[name] = (listeners[name] || []).filter(f => f !== fn)
    },
    hasListener: (/** @type {Function} */ fn) => (listeners[name] || []).includes(fn)
  })
  const store = JSON.parse(JSON.stringify(storage))
  /** @type {string[]} */
  const logs = []
  const w = {
    SELF,
    BASE,
    store,
    // kept by Firefox while only Bulkhead starts again
    /** @type {Record<string, unknown>} */
    session: {},
    logs,
    listeners,
    webrtc: { value: 'default', levelOfControl: 'controllable_by_this_extension' },
    webrtcHeld: false,
    httpsOnly: 'never',
    prediction: { value: true, levelOfControl: 'controllable_by_this_extension' },
    predictionHeld: false,
    /** @type {Record<number, { text?: string, title?: string, color?: string }>} */
    badges: {},
    // how many of the next reads of storage fail
    failReads: 0,
    reads: 0,
    /** @type {{ id: number, cookieStoreId: string, url: string }[]} */
    tabs: [],
    windows: windows.map(x => ({ ...x })),
    // null for a Firefox that will not say
    /** @type {string[] | null} */
    identities: Array.from({ length: 20 }, (_, i) => `firefox-container-${i + 1}`),
    // { status, statusText, body } or { error, code }, or a promise of one
    answer: (/** @type {{ url: string, via: string }} */ req) => {
      void req
      return /** @type {any} */ ({ status: 200, body: '{}' })
    },
    /** @type {{ url: string, via: string, gate: string, bare: boolean }[]} */
    fetches: [],
    // what browser.proxy.settings.get answers, and the proxy Firefox or an
    // earlier extension has on a request that the router leaves to it
    /** @type {any} */
    proxySetting: null,
    /** @type {any} */
    ownProxy: null,
    // what Firefox labels Bulkhead's own requests with
    ownStore: 'firefox-default',
    opened: 0,
    isolated: false,
    // the tabs Bulkhead opened, and how each was reloaded
    /** @type {{ id: number, cookieStoreId: string, url: string, windowId: number, index: number, active: boolean, reloads: number, forced: number, gone: boolean }[]} */
    helpers: [],
    /** @type {Function[]} */
    waits: [],
    settleMs: -1,
    // rows given their first exit by a press, those closed first, and those open without it
    firsts: 0,
    closed: 0,
    /** @type {string[]} */
    unclosed: [],
    /** @type {unknown[]} */
    sent: [],
    // how far the scripts' clock reads behind the one the timers run on
    lag: 0,
    loadError: '',
    get now () {
      return now
    }
  }
  const webrtc = {
    get: async () => ({ ...w.webrtc }),
    set: async (/** @type {{ value: string }} */ { value }) => {
      if (!w.webrtcHeld) w.webrtc = { value, levelOfControl: 'controlled_by_this_extension' }
    },
    clear: async () => {
      if (!w.webrtcHeld) w.webrtc = { value: 'default', levelOfControl: 'controllable_by_this_extension' }
    },
    onChange: ev('webrtc')
  }
  const prediction = {
    get: async () => ({ ...w.prediction }),
    set: async (/** @type {{ value: boolean }} */ { value }) => {
      if (!w.predictionHeld) w.prediction = { value, levelOfControl: 'controlled_by_this_extension' }
    },
    clear: async () => {
      if (!w.predictionHeld) w.prediction = { value: true, levelOfControl: 'controllable_by_this_extension' }
    },
    onChange: ev('prediction')
  }
  /** @param {'text' | 'title' | 'color'} key */
  const badge = key => async (/** @type {any} */ d) => {
    (w.badges[d.tabId] ||= {})[key] = d[key]
  }
  const browser = {
    extension: { getViews: () => [], isAllowedIncognitoAccess: async () => false },
    storage: {
      local: {
        get: async (/** @type {string | string[]} */ keys) => {
          w.reads++
          // without a clock the closing step is over before the read that follows its press
          for (let i = 0; i < 100 && !clocked && (w.waits.length || w.helpers.some(h => !h.gone)); i++) await null
          if (w.failReads > 0) {
            w.failReads--
            throw new Error('storage did not answer')
          }
          /** @type {Record<string, unknown>} */
          const out = {}
          for (const k of [keys].flat()) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]))
          return out
        },
        set: async (/** @type {Record<string, unknown>} */ obj) => {
          /** @type {Record<string, unknown>} */
          const changes = {}
          for (const [k, v] of Object.entries(obj)) {
            store[k] = JSON.parse(JSON.stringify(v))
            changes[k] = { newValue: v }
          }
          for (const fn of listeners.storage || []) fn(changes, 'local')
        },
        remove: async (/** @type {string} */ k) => {
          delete store[k]
        }
      },
      session: {
        get: async (/** @type {string} */ k) => k in w.session ? { [k]: w.session[k] } : {},
        set: async (/** @type {Record<string, unknown>} */ obj) => {
          Object.assign(w.session, obj)
          for (const fn of listeners.storage || []) fn(Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, { newValue: v }])), 'session')
        }
      },
      onChanged: ev('storage')
    },
    privacy: { websites: { firstPartyIsolate: { get: async () => ({ value: w.isolated }) } }, network: { webRTCIPHandlingPolicy: webrtc, networkPredictionEnabled: prediction, httpsOnlyMode: { get: async () => ({ value: w.httpsOnly, levelOfControl: 'not_controllable' }) } } },
    proxy: { onRequest: ev('proxy'), settings: { get: async () => {
      if (!w.proxySetting) throw new Error('no answer')
      return JSON.parse(JSON.stringify(w.proxySetting))
    } } },
    webRequest: { onBeforeRequest: ev('gate'), onBeforeSendHeaders: ev('headers'), onCompleted: ev('completed'), onErrorOccurred: ev('error'), onResponseStarted: ev('response') },
    tabs: {
      onRemoved: ev('tabRemoved'),
      onUpdated: ev('tabUpdated'),
      query: async () => w.tabs.map(t => ({ ...t })),
      get: async (/** @type {number} */ id) => {
        const tab = w.tabs.find(t => t.id === id)
        if (!tab) throw new Error('no tab')
        return { ...tab }
      },
      update: async () => ({}),
      create: async (/** @type {any} */ o) => {
        const tab = { id: 9000 + w.helpers.length, cookieStoreId: o.cookieStoreId, url: o.url, windowId: o.windowId, index: o.index, active: o.active, reloads: 0, forced: 0, gone: false }
        w.helpers.push(tab)
        await loadIn(tab, '')
        return { id: tab.id }
      },
      reload: async (/** @type {number} */ id, /** @type {any} */ o) => {
        const tab = w.helpers.find(h => h.id === id && !h.gone)
        if (!tab) throw new Error(`Invalid tab ID: ${id}`)
        tab.reloads++
        await loadIn(tab, o && o.bypassCache === true ? 'forced' : 'plain')
        for (const over of w.waits.splice(0)) over()
      },
      remove: async (/** @type {number} */ id) => {
        const tab = w.helpers.find(h => h.id === id)
        if (tab) tab.gone = true
      }
    },
    windows: { onRemoved: ev('windowRemoved'), onCreated: ev('windowCreated'), getAll: async () => [{ id: 1, type: 'normal', incognito: false, focused: true }, ...w.windows.map(x => ({ type: 'normal', ...x }))] },
    alarms: { create () {}, onAlarm: ev('alarm') },
    contextualIdentities: {
      get: async (/** @type {string} */ id) => {
        if (!w.identities || !w.identities.includes(id)) throw new Error(`Invalid contextual identity: ${id}`)
        return { cookieStoreId: id, name: id }
      },
      query: async () => {
        if (!w.identities) throw new Error('Contextual identities are currently disabled')
        return w.identities.map(id => ({ cookieStoreId: id, name: id }))
      },
      onUpdated: ev('identityUpdated'),
      onCreated: ev('identityCreated'),
      onRemoved: ev('identityRemoved')
    },
    runtime: { id: 'bulkhead@test', getManifest: () => ({ version: '0' }), getURL: (/** @type {string} */ p) => `${BASE}${p}`, onMessage: ev('message'), onInstalled: ev('installed'), onStartup: ev('startup'), onUpdateAvailable: ev('updateAvailable'), openOptionsPage: async () => {
      w.opened++
    }, sendMessage: async (/** @type {unknown} */ msg) => {
      w.sent.push(msg)
    } },
    notifications: { create () {} },
    dns: { resolve: async () => ({ addresses: [], isTRR: false }) },
    browserAction: { setBadgeText: badge('text'), setBadgeBackgroundColor: badge('color'), setTitle: badge('title') }
  }
  const ctx = vm.createContext({
    browser,
    console: { log: (/** @type {unknown[]} */ ...a) => logs.push(a.join(' ')), warn () {}, error: (/** @type {unknown[]} */ ...a) => logs.push(`ERROR ${a.join(' ')}`) },
    URL,
    URLSearchParams,
    Response,
    Blob,
    AbortSignal,
    AbortController,
    TextEncoder,
    TextDecoder,
    structuredClone,
    queueMicrotask,
    crypto: require('node:crypto').webcrypto,
    setTimeout: (/** @type {Function} */ fn, ms = 0) => {
      if (!clocked && ms === w.settleMs) {
        w.waits.push(fn)
        return 0
      }
      timers.push({ at: now + ms, fn })
      return timers.length
    },
    clearTimeout () {},
    setInterval: () => 0,
    performance: { now: () => 1e9 },
    location: { href: SELF },
    document: {
      createElement () {
        throw new Error('no frames here')
      },
      body: {}
    },
    __now: () => now - w.lag
  })
  ctx.window = ctx
  ctx.top = ctx
  vm.runInContext('Date.now = () => __now(); Math.random = () => 0.5', ctx)
  // errors of the page's own realm, so they read there as they would in Firefox
  const mkErr = vm.runInContext('(m, n) => { const e = new (n === "TypeError" ? TypeError : Error)(m); if (n !== "TypeError") e.name = n; return e }', ctx)
  const parse = vm.runInContext('text => JSON.parse(text)', ctx)

  /** @param {string} name @param {unknown} d */
  const fire = (name, d) => {
    for (const fn of listeners[name] || []) fn(d)
  }
  // one that answers nothing leaves the answer before it standing, as in Firefox
  const routed = async (/** @type {object} */ d) => {
    let answer
    for (const fn of listeners.proxy) {
      const a = await fn(d)
      if (a !== undefined) answer = a
    }
    return answer
  }
  // one counter for every request, as in Firefox
  let rid = 100
  // The first load of a tab is asked about at the router only, since the
  // reload that follows at once takes its place.
  /** @param {any} tab @param {'' | 'plain' | 'forced'} reload */
  const loadIn = async (tab, reload) => {
    const d = w.request({ url: tab.url, tabId: tab.id, cookieStoreId: tab.cookieStoreId })
    const via = w.via(await routed(d))
    if (!reload) return
    const verdict = listeners.gate[0]({ ...d, proxyInfo: via })
    if (reload === 'forced' && verdict && verdict.cancel && via && via.host === 'bulkhead.invalid') tab.forced++
  }
  ctx.fetch = async (/** @type {string} */ url, /** @type {{ redirect?: string }} */ init = {}) => {
    const d = { requestId: String(++rid), url: String(url), method: 'GET', type: 'xmlhttprequest', tabId: -1, frameId: 0, parentFrameId: -1, originUrl: SELF, documentUrl: SELF, cookieStoreId: w.ownStore, incognito: w.ownStore === 'firefox-private', timeStamp: now, frameAncestors: [] }
    const a = await routed(d)
    const info = Array.isArray(a) ? a[0] : a
    const via = info && info.type !== 'direct' ? { type: info.type, host: info.host, port: info.port, proxyDNS: info.proxyDNS, failoverTimeout: info.failoverTimeout, username: info.username ?? null, connectionIsolationKey: info.connectionIsolationKey ?? null } : info && w.ownProxy ? { ...w.ownProxy } : null
    const rec = { url: d.url, via: via ? `${via.host}:${via.port}` : 'none', gate: 'allowed', bare: a === null, password: info && info.password, redirect: init.redirect }
    w.fetches.push(rec)
    const verdict = listeners.gate[0]({ ...d, proxyInfo: via })
    /** @param {string} code @param {string} message @param {string} [name] */
    const fail = (code, message, name = 'TypeError') => {
      // the event lands a moment after the fetch has settled
      timers.push({ at: now + 40, fn: () => fire('error', { ...d, proxyInfo: via, error: code }) })
      throw mkErr(message, name)
    }
    if (verdict && verdict.cancel) {
      rec.gate = 'cancelled'
      fail('NS_ERROR_ABORT', 'NetworkError when attempting to fetch resource.')
    }
    if (via && via.host === 'bulkhead.invalid') fail('NS_ERROR_UNKNOWN_PROXY_HOST', 'NetworkError when attempting to fetch resource.')
    const out = await w.answer({ url: d.url, via: rec.via })
    if (out.error) fail(out.code, out.error, out.name)
    if (out.location) {
      if (init.redirect === 'error') fail('NS_ERROR_ABORT', 'NetworkError when attempting to fetch resource.')
      if (init.redirect !== 'manual') return ctx.fetch(out.location, init)
    }
    timers.push({ at: now + 1, fn: () => fire('completed', { ...d, proxyInfo: via, statusCode: out.status, fromCache: false }) })
    const res = new Response(out.status === 501 ? null : out.body, { status: out.status, statusText: out.statusText || '' })
    res.json = async () => parse(await res.text())
    return res
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'))
  if (rig) rig(browser)
  for (const file of manifest.background.scripts) {
    try {
      vm.runInContext(fs.readFileSync(path.join(SRC, file), 'utf8'), ctx, { filename: path.join(SRC, file) })
    } catch (e) {
      if (!rig) throw e
      w.loadError = String(e)
    }
  }

  w.settleMs = vm.runInContext('typeof CLOSE_SETTLE_MS === "number" ? CLOSE_SETTLE_MS : -1', ctx)

  const flush = async () => {
    for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve))
  }
  w.advance = async (/** @type {number} */ ms) => {
    const until = now + ms
    for (;;) {
      await flush()
      const due = timers.filter(t => t.at <= until).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      timers = timers.filter(t => t !== due)
      now = Math.max(now, due.at)
      due.fn()
    }
    now = until
    await flush()
  }
  w.set = browser.storage.local.set
  w.eval = (/** @type {string} */ code) => vm.runInContext(code, ctx)
  w.ctx = ctx
  w.fire = fire
  w.route = (/** @type {object} */ d) => listeners.proxy[0](d)
  w.routed = routed
  w.gate = (/** @type {object} */ d) => listeners.gate[0](d)
  const inForce = vm.runInContext('id => usableProxy(configOf(state, id))', ctx)
  const usable = vm.runInContext('raw => usableProxy(providers.readContainer(raw))', ctx)
  const isRead = vm.runInContext('() => listTaken', ctx)
  const waits = vm.runInContext('id => state.toClose instanceof Map && state.toClose.has(id)', ctx)
  w.message = (/** @type {any} */ msg, /** @type {object} */ sender = { id: 'bulkhead@test', url: `${BASE}options/options.html` }) => {
    if (!msg || msg.cmd !== 'assign') return listeners.message[0](msg, sender)
    const id = msg.cookieStoreId
    const all = store.containers && typeof store.containers === 'object' ? /** @type {Record<string, unknown>} */ (store.containers) : {}
    const first = typeof id === 'string' && !inForce(id) && !(!isRead() && usable(all[id]))
    const before = w.helpers.length
    // as the pages send it once their warning was answered
    const out = listeners.message[0]({ told: true, ...msg }, sender)
    if (!clocked && first) {
      out.then((/** @type {any} */ a) => {
        if (!a || !a.ok) return
        w.firsts++
        if (w.helpers.slice(before).some(h => h.cookieStoreId === id && h.forced > 1)) w.closed++
        else if (inForce(id) && !waits(id)) w.unclosed.push(id)
      }, () => null)
    }
    return out
  }
  w.request = (/** @type {object} */ over = {}) => ({ requestId: String(++rid), url: 'https://example.com/', type: 'main_frame', method: 'GET', tabId: 4, frameId: 0, cookieStoreId: 'firefox-container-1', originUrl: undefined, documentUrl: undefined, frameAncestors: [], timeStamp: now, ...over })
  w.via = (/** @type {any} */ a) => {
    const info = Array.isArray(a) ? a[0] : a
    return info && info.type !== 'direct' ? { type: info.type, host: info.host, port: info.port, proxyDNS: info.proxyDNS, username: info.username ?? null, connectionIsolationKey: info.connectionIsolationKey ?? null } : null
  }
  made.push(w)
  return w
}

module.exports = { world, SELF, BASE }
