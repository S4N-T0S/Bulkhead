'use strict'
// The background scripts, whole, in a vm context of their own: a browser that
// is only what they touch, storage in memory, a clock turned by hand, and a
// fetch that asks the router and then the gate as Firefox would.
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')

const SRC = path.join(__dirname, '..', '..', 'src')
const BASE = 'moz-extension://0b9d0c2e-7f5a-4c1d-9a55-3f0f6f2b8e11/'
const SELF = `${BASE}_generated_background_page.html`

/**
 * @param {Record<string, unknown>} [storage]
 * @param {{ id: number, incognito: boolean }[]} [windows]
 * @param {(browser: any) => void} [rig]
 * @returns {any}
 */
function world (storage = {}, windows = [], rig) {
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
    /** @type {{ url: string, via: string, gate: string }[]} */
    fetches: [],
    opened: 0,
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
      onChanged: ev('storage')
    },
    privacy: { network: { webRTCIPHandlingPolicy: webrtc, networkPredictionEnabled: prediction, httpsOnlyMode: { get: async () => ({ value: w.httpsOnly, levelOfControl: 'not_controllable' }) } } },
    proxy: { onRequest: ev('proxy') },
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
      update: async () => ({})
    },
    windows: { onRemoved: ev('windowRemoved'), onCreated: ev('windowCreated'), getAll: async () => w.windows.map(x => ({ ...x })) },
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
    runtime: { id: 'bulkhead@test', getManifest: () => ({ version: '0' }), getURL: (/** @type {string} */ p) => `${BASE}${p}`, onMessage: ev('message'), onInstalled: ev('installed'), onStartup: ev('startup'), openOptionsPage: async () => {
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
  ctx.fetch = async (/** @type {string} */ url, /** @type {{ redirect?: string }} */ init = {}) => {
    const d = { requestId: String(++rid), url: String(url), method: 'GET', type: 'xmlhttprequest', tabId: -1, frameId: 0, parentFrameId: -1, originUrl: SELF, documentUrl: SELF, cookieStoreId: 'firefox-default', incognito: false, timeStamp: now, frameAncestors: [] }
    const a = await routed(d)
    const info = Array.isArray(a) ? a[0] : a
    const via = info && info.type !== 'direct' ? { type: info.type, host: info.host, port: info.port, proxyDNS: info.proxyDNS, failoverTimeout: info.failoverTimeout, username: info.username ?? null, connectionIsolationKey: info.connectionIsolationKey ?? null } : null
    const rec = { url: d.url, via: via ? `${via.host}:${via.port}` : 'none', gate: 'allowed', password: info && info.password, redirect: init.redirect }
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
  w.message = (/** @type {object} */ msg, /** @type {object} */ sender = { id: 'bulkhead@test', url: `${BASE}options/options.html` }) => listeners.message[0](msg, sender)
  w.request = (/** @type {object} */ over = {}) => ({ requestId: String(++rid), url: 'https://example.com/', type: 'main_frame', method: 'GET', tabId: 4, frameId: 0, cookieStoreId: 'firefox-container-1', originUrl: undefined, documentUrl: undefined, frameAncestors: [], timeStamp: now, ...over })
  w.via = (/** @type {any} */ a) => {
    const info = Array.isArray(a) ? a[0] : a
    return info && info.type !== 'direct' ? { type: info.type, host: info.host, port: info.port, proxyDNS: info.proxyDNS, username: info.username ?? null, connectionIsolationKey: info.connectionIsolationKey ?? null } : null
  }
  return w
}

module.exports = { world, SELF, BASE }
