'use strict'
// Runtime wiring. decide() owns every allow/block rule and nothing here may
// re-implement one; this file's job is state, I/O, health and what the user
// sees. relays.js owns the relay-list logic.

/* global decide, configOf, refusesRoute, limitsWebRTC, refusesPreview, UNROUTABLE_HOST, probeToken, isProbeUrl, isLoopbackUrl, probeTraversed, usableProxy, R, PROBE_MARKER, PROBE_URL, relaylib, fmt */

// How long Firefox ignores this proxy after it fails -- a blacklist
// duration, not a grace period (nsIProtocolProxyService: "the length of time
// (in seconds) to ignore this proxy if this proxy fails"; MDN describes it
// wrongly). socksInfo leaves no failover path, so a blacklisted exit is
// tried again regardless. The floor keeps any proxy reconsidered
// immediately, so the gate, not the blacklist, decides what happens.
const FAILOVER_SECONDS = 1

const PROBE_TIMEOUT_MS = 10000
// A check that did not travel its own server, or came out at another, is
// re-run once a moment later, past FAILOVER_SECONDS, before any verdict.
// Only a mis-carry that repeats is evidence worth convicting on.
const RECHECK_DELAY_MS = FAILOVER_SECONDS * 1000 + 1000
const RELAY_TTL_MS = 24 * 60 * 60 * 1000
// the servers may really be gone, so don't refuse a short list forever
const RELAY_SHRINK_WAIT_MS = 7 * 24 * 60 * 60 * 1000
// Mullvad's in-tunnel SOCKS endpoint: exits at whatever server the app is
// connected to, unreachable when the app is off. An assignment to it stores
// an empty socksHost, which the probe reads as "any Mullvad exit is fine".
const MULLVAD_DIRECT = { host: 'mullvad-direct', ip: '10.64.0.1', port: 1080 }
const PUBLIC_RELAYS_URL = 'https://api.mullvad.net/www/relays/all/'
const RELAYS_MAX_BYTES = 2 * 1024 * 1024
// no API for the /servers banner, this is the page data the site loads
const NOTICES_URL = 'https://mullvad.net/en/__data.json'
const NOTICES_MAX_BYTES = 64 * 1024
const BLOCK_LOG_MAX = 200
const BLOCK_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

const HARD_PROXY_ERRORS = new Set([
  'NS_ERROR_PROXY_CONNECTION_REFUSED',
  'NS_ERROR_UNKNOWN_PROXY_HOST',
  'NS_ERROR_PROXY_BAD_GATEWAY',
  'NS_ERROR_PROXY_GATEWAY_TIMEOUT',
  'NS_ERROR_PROXY_AUTHENTICATION_FAILED',
  'NS_ERROR_SOCKS5_BAD_CONNECT'
])

// Failures that name no layer. A SOCKS listener that dies mid-connection
// reports NS_ERROR_NET_RESET, and one that answers CONNECT with a refusal
// reports NS_ERROR_CONNECTION_REFUSED -- but so does a website that resets
// or refuses on its own, and tripping the killswitch for one broken site
// would be a false alarm the user cannot argue with. Probe instead: the
// check goes through the same proxy and settles it either way.
//
// Aborts are deliberately absent. The gate's own cancel surfaces as one, so
// probing on it would mean a probe for every blocked request.
const AMBIGUOUS_ERRORS = new Set([
  'NS_ERROR_NET_TIMEOUT',
  'NS_ERROR_NET_RESET',
  'NS_ERROR_CONNECTION_REFUSED'
])
const ERROR_PROBE_COOLDOWN_MS = 15000
/** @type {Map<string, number>} */
const lastErrorProbe = new Map()

// Read synchronously on every request, so it lives in memory. Never a
// storage round-trip inside a listener: each async gap is a race.
/** @type {KillswitchState} */
const state = {
  ready: false,
  hydrateError: '',
  dohActive: false,
  strict: true,
  allowLocal: false,
  limitWebRTC: true,
  containers: Object.create(null),
  removed: new Set(),
  probeTokens: new Set()
}

const removed = /** @type {Set<string>} */ (state.removed)
// the two contexts that are no container never match, so neither can be taken for removed
const CONTAINER_ID = /^firefox-container-\d{1,15}$/
// past this many a removal is left alone and its assignment stays in force
const REMOVED_MAX = 1000

/** @type {Map<string, string>} */
const probeTargets = new Map()
// token -> the proxy the gate saw carrying that probe, or null for a request
// that travelled direct. A probe answers "did this reach the network", and
// only this says "through the server it was supposed to".
/** @type {Map<string, { host: string, port: number } | null>} */
const probeRoute = new Map()
// tokens of checks the gate stopped as off their route, so probe() can tell
// a taken check from a dead server
/** @type {Set<string>} */
const probeStopped = new Set()
// cookieStoreId -> the config fingerprint being probed, so a result that
// lands after the assignment changed can be recognised and discarded
/** @type {Map<string, string>} */
const probesInFlight = new Map()
// cookieStoreId -> the config fingerprint that got its follow-up check and
// when it was parked, so a mis-carried check gets its second look exactly
// once and a persistent mismatch still convicts without parking again.
// Cleared when the episode ends -- an 'up', or a hard failure -- so the
// next transient, months from now, earns its own retry.
/** @type {Map<string, { key: string, at: number }>} */
const rechecked = new Map()
/** @type {BlockEntry[]} */
const blockLog = []
// Set when blocked.html actually renders; how the e2e run proves the
// redirect survives, not just the cancellation.
/** @type {{ t: number, container: string, reason: string } | null} */
let lastBlockedPage = null
/** @type {Set<string>} */
const offlineNotified = new Set()
// cookieStoreId -> the host the configured server appears to have been
// renamed to, or '' when it looks like a genuine misroute
/** @type {Record<string, string>} */
const renamed = Object.create(null)
// cookieStoreId -> container name, so the badge can be titled synchronously
/** @type {Map<string, string>} */
const names = new Map()

/** @type {{ ts: number, relays: Relay[], offline: OfflineAssignment[] }} */
let relayMemo = { ts: 0, relays: [], offline: [] }
// memory only, so an old notice can't come back after a restart
/** @type {string[]} */
let relayNotices = []
let noticesAsked = false
// the settings tab we open on install doesn't count
let installOpened = false

// Mirrored to stdout when browser.dom.window.dump.enabled is set, so the
// e2e runner can capture decisions without a human at the Browser Console.
/** @param {...unknown} args */
function log (...args) {
  const line = args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')
  console.log(line)
  if (typeof dump === 'function') dump(line + '\n')
}

// Every mutation of storage.local runs through here. Without it, two
// read-modify-write cycles that overlap silently lose one of the writes --
// and a lost assignment leaves a container the user was told is proxied
// browsing direct instead.
/** @type {Promise<unknown>} */
let writeQueue = Promise.resolve()
/** @param {() => Promise<any>} fn @returns {Promise<any>} */
function serialize (fn) {
  const next = writeQueue.then(fn, fn)
  writeQueue = next.catch(() => {})
  return next
}

async function hydrate () {
  return serialize(async () => {
    const s = await browser.storage.local.get(['containers', 'strict', 'allowLocal', 'limitWebRTC'])
    state.strict = s.strict !== false
    state.allowLocal = s.allowLocal === true
    state.limitWebRTC = s.limitWebRTC !== false
    // Health survives for containers whose proxy config did not change;
    // everything else starts at 'unknown', which blocks until proven up.
    // Health is never persisted: a restarted browser trusts nothing.
    const { containers, stale } = relaylib.mergeAssignments(state.containers, s.containers || {})
    // a removed container's assignment can still be stored, and is not taken up again
    for (const id of removed) {
      if (!(id in containers)) continue
      delete containers[id]
      if (stale.includes(id)) stale.splice(stale.indexOf(id), 1)
      unassign(id, true).catch(() => null)
    }
    const wasInert = !Object.keys(state.containers).length
    state.containers = containers
    // The timer leaves it alone while nothing is assigned, so it can be far back.
    if (wasInert && Object.keys(containers).length) moveTail()
    for (const id of Object.keys(renamed)) {
      if (!(id in containers) || stale.includes(id)) delete renamed[id]
    }
    for (const [tabId, r] of rerouted) {
      if (!(r.id in containers) || stale.includes(r.id)) rerouted.delete(tabId)
    }
    for (const id of names.keys()) {
      if (!(id in containers)) names.delete(id)
    }
    // The recheck marker follows the config it judged. Left behind across a
    // reassignment, it would deny the new config the second look the old
    // one already spent -- a switch away and back would then convict on its
    // first transient, which is the exact false verdict it exists to stop.
    for (const id of rechecked.keys()) {
      if (!(id in containers) || stale.includes(id)) rechecked.delete(id)
    }
    state.ready = true
    state.hydrateError = ''
    log('[bulkhead] ready, managed:', Object.keys(containers))
    for (const id of stale) probe(id)
    Promise.all(Object.keys(containers).map(containerName)).then(updateAllBadges)
    checkAssignedOffline()
    checkDoh()
    syncWebRTC()
  })
}

// The router holds requests until settings have been read once, or this
// long. A read took 11 to 79 ms at browser start. Refusing them instead
// would open every restored tab on the blocked page.
const FIRST_READ_MAX_MS = 5000
let firstReadOver = false
/** @type {() => void} */
let endFirstRead = () => {}
/** @type {Promise<void>} */
const firstRead = new Promise((resolve) => {
  endFirstRead = () => {
    firstReadOver = true
    resolve()
  }
})
setTimeout(endFirstRead, FIRST_READ_MAX_MS)

// Failing to read storage leaves the gate blocking everything, which is the
// right direction but a dead end without a retry: nothing would ever clear
// it and the popup would claim to be starting up forever.
async function hydrateWithRetry () {
  for (let attempt = 0; ; attempt++) {
    try {
      await hydrate()
      endFirstRead()
      return
    } catch (e) {
      state.hydrateError = e instanceof Error ? e.message : String(e)
      log('[bulkhead] hydrate failed:', state.hydrateError)
      endFirstRead()
      await new Promise(r => setTimeout(r, Math.min(30000, 1000 * 2 ** attempt)))
    }
  }
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if (changes.containers || changes.strict || changes.allowLocal || changes.limitWebRTC) hydrateWithRetry()
})

// proxy_only is the only policy that keeps the Mullvad app's exit address
// from a page. With disable_non_proxied_udp an about:blank frame still gets
// it. It applies to all of Firefox and stops WebRTC in every tab, so there
// is a switch, see limitsWebRTC. A later extension or a policy can outrank
// it, and the settings page and popup then say so.
// declared before the first hydrate, which ends in a sync
const WEBRTC_POLICY = 'proxy_only'
/** @type {Promise<unknown>} */
let webrtcQueue = Promise.resolve()
// wanted and not in effect
let webrtcUnmet = false
// last call made while outranked, so it isn't repeated
let webrtcShadow = ''

function syncWebRTC () {
  const next = webrtcQueue.then(async () => {
    const want = limitsWebRTC(state)
    if (want === null) return
    const policy = browser.privacy.network.webRTCIPHandlingPolicy
    let now = await policy.get({})
    const ours = now.levelOfControl === 'controlled_by_this_extension'
    const outranked = !ours && now.levelOfControl !== 'controllable_by_this_extension'
    if (!outranked) webrtcShadow = ''
    if (want && !(ours && now.value === WEBRTC_POLICY) && webrtcShadow !== 'set') {
      // if outranked, Firefox applies it once the other lets go
      await policy.set({ value: WEBRTC_POLICY })
      now = await policy.get({})
      if (outranked) webrtcShadow = 'set'
      log(now.levelOfControl === 'controlled_by_this_extension'
        ? '[bulkhead] WebRTC policy set'
        : `[bulkhead] WebRTC policy is held elsewhere (${now.levelOfControl}), left at ${now.value}`)
    } else if (!want && (ours || (outranked && webrtcShadow !== 'clear'))) {
      // ours can sit under another's, clear that too
      await policy.clear({})
      now = await policy.get({})
      if (outranked) webrtcShadow = 'clear'
      if (ours) log('[bulkhead] WebRTC policy cleared')
    }
    webrtcUnmet = want && now.value !== WEBRTC_POLICY
  })
  webrtcQueue = next.catch((e) => {
    // may not have applied, so warn
    webrtcUnmet = limitsWebRTC(state) === true
    log('[bulkhead] WebRTC policy failed:', String(e))
  })
  return webrtcQueue
}

// Router: picks the SOCKS exit for each request. Fires before webRequest,
// except on a request Firefox's classifier cancels, and cannot block -- an
// invalid return here means a direct connection, so it only ever assigns.
/** @param {browser.proxy._OnRequestDetails} d @param {boolean} [note] @returns {unknown} */
function route (d, note = true) {
  // Firefox waits for the promise before it goes on to the gate
  if (!firstReadOver) return firstRead.then(() => route(d, note))
  const token = probeToken(d.url)
  if (token) {
    const target = probeTargets.get(token)
    if (target !== undefined && isProbeUrl(d.url)) {
      const c = state.containers[target]
      // Probes originate from this background page, not the container, so
      // they are routed here by token to travel the container's own proxy.
      // If the target vanished mid-probe, send the request nowhere rather
      // than direct: a probe that escapes to the real connection is the
      // leak, and an unroutable proxy fails it closed instead.
      return usableProxy(c) ? socksInfo(c, target) : [UNROUTABLE, null]
    }
    // Unrecognised token: treat the request like any other. Giving it any
    // shortcut would let a web page opt out of the proxy by pasting the
    // marker into a URL.
  }
  if (refusesRoute(state, d)) return [UNROUTABLE, null]
  // Mirrors the gate's loopback opt-in. Under default prefs Firefox refuses
  // to proxy loopback anyway (network.proxy.allow_hijacking_localhost), so
  // this mostly states intent -- but on a profile that flipped that pref, a
  // 127.0.0.1 request would otherwise be handed to a SOCKS server and told
  // "connect to yourself". In a managed container, null rather than
  // direct: direct keeps an earlier listener's proxy, and a sign-in
  // callback carries a code. Anywhere else another proxy on loopback is not
  // Bulkhead's call.
  const id = d.cookieStoreId
  const c = id ? configOf(state, id) : undefined
  if (state.allowLocal && isLoopbackUrl(d.url)) return c ? null : { type: 'direct' }
  // direct would be the leak here, and reader view, the PDF viewer and
  // Firefox's own requests never reach the gate
  if (id && removed.has(id)) return [UNROUTABLE, null]
  // Same validity test the gate uses. If these two ever disagree, a config
  // the gate allows can produce an invalid ProxyInfo, and Firefox answers
  // that with a direct connection.
  if (!id || !usableProxy(c)) return { type: 'direct' }
  // A websocket is routed twice, on admission and for its channel, with the
  // classifier in between. Only the second call can come before a strip.
  if (note) noteRouted(d.requestId, d.type === 'websocket' && !routedAt.has(d.requestId) ? Infinity : d.timeStamp)
  return socksInfo(/** @type {ContainerConfig} */ (c), id)
}
browser.proxy.onRequest.addListener(d => route(d), { urls: ['<all_urls>'] })

// Firefox asks proxy listeners in the order they registered and the last answer
// stands, so an extension registered later can strip a route. The gate stops what
// that strips, except a preconnect, which never reaches it, and a websocket, which
// looks its name up first. So those two get asked here again, last in line. Adding
// the listener anew is the only way to the end of the line. The API doesn't promise
// this order; e2e case O fails if it changes.
const TAIL_FILTER = { urls: ['<all_urls>'], types: /** @type {browser.webRequest.ResourceType[]} */ (['speculative', 'websocket']) }
// How long an extension registered later gets.
const TAIL_PERIOD_MS = 5000
// A chain already running still calls the old listener, and one removed by then
// answers nothing: up to 11 preconnects in 1500 went direct that way at a 100 ms period.
const TAIL_OVERLAP_MS = 2000
// Firefox keeps about 1 KB for every listener ever added, until the page that
// added it closes: 15 MB a day at this period. So a frame adds them, and goes.
const TAIL_FRAME_MOVES = 120
const TAIL_FRAME_LOAD_MS = 10000
/** @type {{ api: any, fn: (d: browser.proxy._OnRequestDetails) => unknown } | null} */
let tail = null
let tailMovedAt = 0
/** @type {HTMLIFrameElement | null} */
let tailFrame = null
let tailFrameLoading = false
let tailFrameMoves = 0

// Made out here: in addTail's scope each would hold on to the one before it
// through `old`, and through that every frame there has been.
function tailListener () {
  return (/** @type {browser.proxy._OnRequestDetails} */ d) => route(d, false)
}

/** @param {HTMLIFrameElement} frame @returns {boolean} */
function addTail (frame) {
  const old = tail
  // Called from the gate and at startup, neither of which can afford a throw.
  try {
    const api = /** @type {any} */ (frame.contentWindow).browser.proxy.onRequest
    const fn = tailListener()
    api.addListener(fn, TAIL_FILTER)
    tail = { api, fn }
    tailFrameMoves++
  } catch (e) {
    log('[bulkhead] tail move failed:', String(e))
    return false
  }
  if (old) setTimeout(() => old.api.removeListener(old.fn), TAIL_OVERLAP_MS)
  return true
}

/** @param {HTMLIFrameElement} frame */
function useTailFrame (frame) {
  tailFrameLoading = false
  // The old frame holds the only listener, so it stays until this one has its own.
  if (!addTail(frame)) {
    frame.remove()
    return
  }
  const old = tailFrame
  tailFrame = frame
  tailFrameMoves = 1
  if (old) setTimeout(() => old.remove(), TAIL_OVERLAP_MS)
}

function moveTail () {
  tailMovedAt = Date.now()
  const moved = tailFrame !== null && addTail(tailFrame)
  if ((moved && tailFrameMoves < TAIL_FRAME_MOVES) || tailFrameLoading) return
  // As in addTail. Nothing is set until the frame is in, so the next move tries again.
  try {
    const frame = document.createElement('iframe')
    frame.src = 'tail.html'
    document.body.append(frame)
    tailFrameLoading = true
    const giveUp = setTimeout(() => {
      log('[bulkhead] tail frame did not load')
      frame.remove()
      tailFrameLoading = false
    }, TAIL_FRAME_LOAD_MS)
    frame.addEventListener('load', () => {
      clearTimeout(giveUp)
      useTailFrame(frame)
    }, { once: true })
  } catch (e) {
    log('[bulkhead] tail frame failed:', String(e))
  }
}

// Requests the router gave an exit, for the gate's route check (see
// decide.js). `at` is Infinity while the hop has no route of its own. A
// later proxy listener can hold a request, so its gate can come any time.
/** @type {Map<string, { at: number, gated: boolean }>} */
const routedAt = new Map()

// Many requests are routed and never reach the gate or end, so waiting
// notes are dropped. A dropped note must not read as "the router was not
// asked", or a later listener could hold a request until its note has gone
// and send it out bare. So the highest id dropped is remembered, and a
// request with no proxy, no note and an id not above it is stopped.
//
// A load from cache alone is first seen at the gate, so its id is among the
// newest and it passes. e2e case K flood fails first if ids stop rising.
const NOTES_MAX = 40000
const NOTES_KEEP = 20000
let notesFloor = 0

/** @param {unknown} requestId @returns {number} */
function idNumber (requestId) {
  const n = typeof requestId === 'string' && /^\d+$/.test(requestId) ? Number(requestId) : NaN
  return Number.isSafeInteger(n) ? n : NaN
}

/** @param {string} requestId @param {number} at */
function noteRouted (requestId, at) {
  routedAt.delete(requestId)
  routedAt.set(requestId, { at, gated: false })
  if (routedAt.size > NOTES_MAX) sweepNotes(routedAt)
}

// Notes whose gate has run go first and raise nothing, or the number would
// sit at the newest requests and stop loads from cache that must pass.
// Then the lowest ids go, by id and not by age, since a redirect notes an
// old id anew. An id that is no number sets it to Infinity.
/** @param {Map<string, { gated: boolean }>} notes */
function sweepNotes (notes) {
  for (const [id, n] of notes) {
    if (n.gated) notes.delete(id)
  }
  const over = notes.size - NOTES_KEEP
  if (over <= 0) return
  const waiting = Array.from(notes.keys(), (id) => {
    const n = idNumber(id)
    return { id, n: Number.isNaN(n) ? -1 : n }
  })
  waiting.sort((a, b) => a.n - b.n)
  for (const { id, n } of waiting.slice(0, over)) {
    notesFloor = Math.max(notesFloor, n < 0 ? Infinity : n)
    notes.delete(id)
  }
}

browser.webRequest.onCompleted.addListener(d => routedAt.delete(d.requestId), { urls: ['<all_urls>'] })

// A syntactically valid SOCKS proxy that cannot resolve, so a request routed
// here fails hard instead of falling through.
const UNROUTABLE = { type: 'socks', host: UNROUTABLE_HOST, port: 1, proxyDNS: true, failoverTimeout: 1 }

// The list ends in null, which Firefox reads as "no failover". Without it,
// whatever proxy was in place before this listener ran -- a system or PAC
// proxy, or another extension's -- becomes the exit's failover, and a
// refused exit is quietly retried through it. Measured on 142 and 160: with
// the null, a refused exit fails with NS_ERROR_PROXY_CONNECTION_REFUSED,
// the error onErrorOccurred trips health on. A real proxy as the tail
// turns that into NS_ERROR_ABORT.

/** @param {ContainerConfig} c @param {string} cookieStoreId @returns {[Record<string, unknown>, null]} */
function socksInfo (c, cookieStoreId) {
  /** @type {Record<string, unknown>} */
  const info = {
    type: 'socks', // SOCKS5 in ProxyInfo vocabulary
    // Mullvad configs store the 10.124.x.x literal -- a name here would
    // leak per-request DNS. A custom exit carries whatever the user typed;
    // the options page tells them what a hostname costs.
    host: c.ip,
    port: c.port || 1080,
    proxyDNS: true,
    failoverTimeout: FAILOVER_SECONDS,
    // A connection opened for one container must never be reused by another.
    connectionIsolationKey: cookieStoreId
  }
  // SOCKS credentials ride in ProxyInfo itself. proxyAuthorizationHeader is
  // for CONNECT proxies only, and its mere presence on a socks entry breaks
  // the request in a way nothing downstream can recover from.
  if (c.username) {
    info.username = c.username
    info.password = c.password || ''
  }
  return [info, null]
}

// Gate: the killswitch. Blocking listener, normally fires after the router,
// and its cancel wins -- this is the sole authority on what passes.
browser.webRequest.onBeforeRequest.addListener((d) => {
  const token = probeToken(d.url)
  const probing = Boolean(token && probeTargets.has(token) && isProbeUrl(d.url))
  // Route bookkeeping runs on every attempt at the probe endpoint, allowed
  // or not; should Firefox retry one, the last route seen wins. Firefox
  // attaches proxyInfo only to a proxied request, so its absence means
  // direct. Not in the type definitions; the API is Gecko-only.
  if (probing) {
    const via = /** @type {{ proxyInfo?: { type: string, host: string, port: number } }} */ (d).proxyInfo
    probeRoute.set(/** @type {string} */ (token), via && via.type !== 'direct' ? { host: via.host, port: via.port } : null)
  }
  const hop = routedAt.get(d.requestId)
  // No note, and notes up to this id were dropped before their gates. Written
  // so that an id that is no number is never above the number.
  const forgotten = hop === undefined && notesFloor > 0 && !(idNumber(d.requestId) > notesFloor)
  let out
  try {
    out = decide(state, {
      ...d,
      routed: hop !== undefined,
      routedAt: hop && hop.at,
      unrouted: forgotten,
      probeFor: probing ? probeTargets.get(/** @type {string} */ (token)) : undefined
    })
  } catch (e) {
    // A bug in the decision path must fail closed, not open.
    out = { verdict: 'block', reason: R.ERROR }
    log('[bulkhead] decide threw:', String(e))
  }
  // A route covers one hop. A redirect can only follow this answer and gets
  // its own router call, so no proxy ahead of that call is not a strip.
  if (hop) {
    hop.at = Infinity
    hop.gated = true
  }
  if (out.verdict === 'allow') {
    // A page's preconnects follow its response, so this goes ahead of them.
    if (d.type === 'main_frame' && out.reason === R.OK && Date.now() - tailMovedAt >= TAIL_OVERLAP_MS) moveTail()
    // Burn the token on use: proxy.onRequest has already taken its copy from
    // probeTargets, so the round trip is unaffected. What this closes is
    // replay of an observed token by anything else.
    if (out.reason === R.PROBE && token) state.probeTokens.delete(token)
    // a page that went out on its own exit: whatever took this tab's route
    // over has let go of it
    const routed = /** @type {{ proxyInfo?: RouteInfo | null }} */ (d).proxyInfo
    if (out.reason === R.OK && d.type === 'main_frame' && routed && rerouted.delete(d.tabId)) {
      log(`[bulkhead] ${d.cookieStoreId}: tab ${d.tabId} back on its own exit`)
      updateAllBadges()
    }
    return {}
  }

  log(`[bulkhead] BLOCKED ${out.reason} ${d.type} ${String(d.url).slice(0, 100)}`)
  // Firefox cancels these itself, and listing them would bury real blocks
  if (out.reason === R.PRE_ROUTE) return { cancel: true }
  // a taken check already shows on its container, and one every 30 s would
  // push real blocks out of the list
  if (!probing) recordBlock(d, out.reason)
  else if (out.reason === R.REROUTED) probeStopped.add(/** @type {string} */ (token))
  if (out.reason === R.REROUTED) noteReroute(d)

  // A bare cancel renders a blank network-error page, which teaches people
  // to ignore failures. Drive top-level documents to the explainer page
  // instead -- via tabs.update, because a redirectUrl into a non-web-
  // accessible extension page is silently dropped and the page never shows.
  if (d.type === 'main_frame' && d.tabId >= 0) {
    const q = new URLSearchParams({
      reason: out.reason,
      container: d.cookieStoreId || '',
      url: d.url
    })
    const page = browser.runtime.getURL('blocked/blocked.html')
    // Sent from a blocked page -- its retry, or one that continued on its
    // own -- and blocked again: replace that page rather than stack another
    // on top, or Back lands on the old one and it tries again.
    const again = String(d.originUrl || '').startsWith(page)
    browser.tabs.update(d.tabId, { url: `${page}?${q.toString()}`, loadReplace: again }).catch(() => null)
  }
  return { cancel: true }
}, { urls: ['<all_urls>'] }, ['blocking'])

// Link Preview's fetch has no container or tab on it, only a header, and
// this is the first event that shows headers. The filter keeps the listener
// off requests made by tabs.
browser.webRequest.onBeforeSendHeaders.addListener((d) => {
  let refuse = true
  try {
    refuse = refusesPreview(state, d)
  } catch (e) {
    log('[bulkhead] refusesPreview threw:', String(e))
  }
  if (!refuse) return {}
  log(`[bulkhead] BLOCKED ${R.PREVIEW} ${String(d.url).slice(0, 100)}`)
  recordBlock(d, R.PREVIEW)
  return { cancel: true }
}, { urls: ['<all_urls>'], types: ['main_frame'], tabId: -1 }, ['blocking', 'requestHeaders'])

// tabId -> the latest takeover seen in that tab: via is '' for no proxy,
// main means the page itself was stopped and a blocked page is showing.
// Per tab, since a proxy may match some sites only, and beside health
// rather than in it, since the exit still checks out. Display only. Tab-less
// requests are blocked but only logged.
/** @type {Map<number, { id: string, via: string, at: number, main: boolean }>} */
const rerouted = new Map()

/** @param {{ tabId: number, type: string, cookieStoreId?: string, proxyInfo?: RouteInfo | null }} d */
function noteReroute (d) {
  const id = d.cookieStoreId
  // a speculative connection's route says little; never raise the alarm on one
  if (!id || d.tabId < 0 || d.type === 'speculative') return
  const p = d.proxyInfo
  const via = p && p.type !== 'direct' ? `${p.host}:${p.port}` : ''
  const prev = rerouted.get(d.tabId)
  rerouted.set(d.tabId, { id, via, at: Date.now(), main: d.type === 'main_frame' })
  if (!prev || prev.id !== id || prev.via !== via) {
    log(`[bulkhead] ${id}: another proxy took over tab ${d.tabId} (${via || 'no proxy'})`)
    updateAllBadges()
  }
  // an unload beacon can outlive its tab, and onRemoved has gone by then
  browser.tabs.get(d.tabId).catch(() => {
    if (rerouted.delete(d.tabId)) updateAllBadges()
  })
}

// The latest takeover seen in a container, from any of its tabs.
/** @param {string} id @returns {{ via: string, at: number } | undefined} */
function reroutedIn (id) {
  let last
  for (const r of rerouted.values()) {
    if (r.id === id && (!last || r.at > last.at)) last = r
  }
  return last && { via: last.via, at: last.at }
}

/** @param {string} id */
function clearReroutes (id) {
  let any = false
  for (const [tabId, r] of rerouted) {
    if (r.id === id) any = rerouted.delete(tabId) || any
  }
  if (any) updateAllBadges()
}

browser.tabs.onRemoved.addListener((tabId) => {
  if (rerouted.delete(tabId)) updateAllBadges()
})

/** @param {{ url: string, type: string, cookieStoreId?: string }} d @param {string} reason */
function recordBlock (d, reason) {
  const now = Date.now()
  blockLog.unshift({ t: now, url: d.url, type: d.type, container: d.cookieStoreId || '', reason })
  if (blockLog.length > BLOCK_LOG_MAX) blockLog.length = BLOCK_LOG_MAX
  // holds URLs, so it is never persisted; age it out too, for the machines
  // that stay awake for weeks
  const cutoff = now - BLOCK_LOG_MAX_AGE_MS
  while (blockLog.length && blockLog[blockLog.length - 1].t < cutoff) blockLog.pop()
}

browser.webRequest.onErrorOccurred.addListener((d) => {
  routedAt.delete(d.requestId)
  // A probe travels the proxy of the container it is checking, but it is
  // issued by this page, so it arrives here labelled firefox-default.
  // probe() draws its own conclusion from the failure; charging it here as
  // well would take down whichever exit the default context happens to be
  // using, for a fault that is not its own.
  const token = probeToken(d.url)
  if (token && probeTargets.has(token)) return

  const c = d.cookieStoreId ? state.containers[d.cookieStoreId] : undefined
  if (!c || !d.cookieStoreId) return

  if (HARD_PROXY_ERRORS.has(d.error)) {
    // A hard error names a broken proxy, but not whose. The label on this
    // event is the request's container, and the request may have been
    // carried by a different exit entirely: a probe for another container
    // whose token was already swept up by the time the event landed (the
    // fetch settles first when the race falls that way). Blaming this
    // container's exit for that took a healthy exit down for a refusal it
    // never issued.
    // proxyInfo names the proxy that actually failed, so the instant
    // verdict is reserved for a failure of this container's own exit;
    // anything else gets the check instead, which rides that exit and
    // settles it either way.
    const via = /** @type {{ proxyInfo?: { type: string, host: string, port: number } }} */ (d).proxyInfo
    if (probeTraversed(via && via.type !== 'direct' ? { host: via.host, port: via.port } : null, c)) {
      markHealth(d.cookieStoreId, 'down', d.error)
    } else {
      errorProbe(d.cookieStoreId)
    }
  } else if (AMBIGUOUS_ERRORS.has(d.error)) {
    errorProbe(d.cookieStoreId)
  }
}, { urls: ['<all_urls>'] })

// A page can produce probe-worthy failures at will -- a subresource aimed at
// a host that resets every connection is enough. Without a floor here it
// could drive one check per failure for as long as its tab is open, which is
// both a request the page gets to time and a way to earn a rate limit from
// the one endpoint this design has to trust.
/** @param {string} id */
function errorProbe (id) {
  const last = lastErrorProbe.get(id) || 0
  if (Date.now() - last < ERROR_PROBE_COOLDOWN_MS) return
  lastErrorProbe.set(id, Date.now())
  probe(id)
}

/** @param {string} id @param {{ second?: object }} [opts] */
async function probe (id, opts) {
  const second = opts && opts.second
  const c = state.containers[id]
  if (!usableProxy(c)) return
  // The fingerprint of what is being probed. Re-probing the same config
  // while one is in flight is pointless; a different config must not be
  // suppressed, because that is how a freshly assigned relay ends up
  // inheriting the previous one's verdict.
  const key = relaylib.configKey(c)
  if (probesInFlight.get(id) === key) return
  probesInFlight.set(id, key)

  const token = randomToken()
  probeTargets.set(token, id)
  state.probeTokens.add(token)
  // When this probe began, which is what recheck() judges a repeat by: the
  // connection is made at the start of the fetch, so only the start says
  // whether it began inside the recheck window.
  const startedAt = Date.now()

  try {
    const res = await fetch(`${PROBE_URL}?${PROBE_MARKER}=${token}`, {
      cache: 'no-store',
      credentials: 'omit',
      referrer: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    // The assignment may have been replaced during the round trip. A verdict
    // computed against the old config says nothing about the new one.
    if (relaylib.configKey(state.containers[id]) !== key) return

    // Which proxy carried this, before anything is read out of the answer.
    // socksInfo leaves no failover list, but a check carried anywhere else,
    // down to a direct connection, answers with a 200 all the same. Taking
    // that as proof the server is alive would leave a dead exit certified
    // healthy and every request in the container leaving bare.
    // A Mullvad exit has another line of defence in the hostname compare
    // below; a custom exit has none, so this check is what stands in for it.
    const via = probeRoute.get(token)
    if (!probeTraversed(via, c)) {
      // Behind the gate, which already stops a check off its route. A check
      // carried by something else, or by nothing at all, is a misroute in
      // the plainest sense, so it gets the state whose label and advice
      // already fit: wrong exit, pick another. First time through it gets the
      // recheck instead, and 'unknown' blocks while the retry settles it.
      if (recheck(id, key, startedAt, 'The last check bypassed this server. Checking again.', second)) return
      delete renamed[id]
      markHealth(id, via ? 'misrouted' : 'down', via
        ? 'A different server carried the check.'
        : 'The check bypassed this server entirely, so it is not carrying traffic.')
      return
    }

    // A rate limit or an error page is not evidence about the proxy -- and
    // the check above has already proved the exit carried the request, so
    // there is no reason to doubt it. Leave the previous verdict and its
    // timestamp alone, so the UI keeps saying how long ago the last real
    // answer was, and let the reschedule try again.
    if (!res.ok) {
      log(`[bulkhead] ${id}: check inconclusive, am.i.mullvad.net answered HTTP ${res.status}`)
      if (c.custom) markHealth(id, 'up', 'reachable', c.exitIp || '')
      return
    }
    const j = await res.json()
    // Reading the body is an async gap like the fetch itself: the same
    // reassignment the guard above catches can also land here.
    if (relaylib.configKey(state.containers[id]) !== key) return

    if (c.custom) {
      // Reachability is all a foreign exit can prove: the round trip went
      // through the proxy, so it is passing traffic. Where that traffic
      // surfaces is whatever the user signed up for -- there is no "right"
      // exit to compare against, so no misroute state from the exit's own
      // answer. The check above still catches a check that took another
      // route entirely.
      delete renamed[id]
      const seen = typeof j.mullvad_exit_ip_hostname === 'string' ? j.mullvad_exit_ip_hostname : ''
      markHealth(id, 'up', seen || 'reachable', typeof j.ip === 'string' ? j.ip : '')
    } else if (!j.mullvad_exit_ip) {
      // Honest evidence -- this probe travelled its own proxy -- so it also
      // ends whatever episode the recheck marker was holding open.
      rechecked.delete(id)
      markHealth(id, 'down', 'Traffic came out somewhere that is not a Mullvad server.')
    } else if (c.socksHost && j.mullvad_exit_ip_hostname !== c.socksHost) {
      // Answered, but from the wrong exit -- a failure either way, once it
      // repeats. A rename is worth reporting differently from traffic going
      // astray.
      if (recheck(id, key, startedAt, 'The last check came out at a different server. Checking again.', second)) return
      const became = relaylib.renamedTo(c, j.mullvad_exit_ip_hostname, relayMemo.relays)
      renamed[id] = became ? became.host : ''
      markHealth(id, 'misrouted', `expected ${c.socksHost}, got ${j.mullvad_exit_ip_hostname}`)
    } else {
      delete renamed[id]
      markHealth(id, 'up', j.mullvad_exit_ip_hostname, typeof j.ip === 'string' ? j.ip : '')
    }
  } catch (e) {
    if (relaylib.configKey(state.containers[id]) !== key) return
    // A check the gate stopped says nothing about the server, and the fix is
    // in the other extension.
    if (probeStopped.has(token)) {
      markHealth(id, 'taken', 'Turn off any proxy another extension sets for all of Firefox or for requests outside containers. It took the check meant for this server.')
      return
    }
    // The marker means "this mis-carry had its look", and a server that has
    // since failed outright makes the next mis-carry a new event, not a
    // repeat. Left standing through the outage, the marker would convict a
    // transient months after the episode it belongs to.
    rechecked.delete(id)
    markHealth(id, 'down', e instanceof Error ? e.message : String(e))
  } finally {
    probeTargets.delete(token)
    probeRoute.delete(token)
    probeStopped.delete(token)
    state.probeTokens.delete(token)
    if (probesInFlight.get(id) === key) probesInFlight.delete(id)
    const now = state.containers[id]
    if (now) scheduleProbe(id, now.health)
    else nextProbeAt.delete(id)
  }
}

// The second look a mis-carried check gets, and the only one. True means
// the caller must return without a verdict: health is parked at 'unknown'
// -- which blocks, so nothing leaks while the answer is pending -- and the
// same config is probed again a moment later. False means this config
// already had its look, from a probe that began after the window, and
// whatever the caller saw is real.
//
// Judged on when the probe began, not on the marker alone: the parked
// container can be probed again at any moment -- a popup click, a stale
// timer -- and a probe that began inside the window would otherwise convict
// on the same moment the park was for.
//
// The probe this park's own timer starts is the second look by the marker
// it carries, since the clock can read a millisecond short of the delay.
/** @param {string} id @param {string} key @param {number} startedAt @param {string} detail @param {object} [second] @returns {boolean} */
function recheck (id, key, startedAt, detail, second) {
  const prev = rechecked.get(id)
  if (prev && prev.key === key && (second === prev || startedAt - prev.at >= RECHECK_DELAY_MS)) return false
  if (!prev || prev.key !== key) {
    const mark = { key, at: Date.now() }
    rechecked.set(id, mark)
    setTimeout(() => probe(id, { second: mark }), RECHECK_DELAY_MS)
  }
  markHealth(id, 'unknown', detail)
  return true
}

// No API reads network.trr.mode, but dns.resolve reports whether the answer
// came from a trusted recursive resolver. On 154: mode 5 gives isTRR false,
// modes 2 and 3 true.
//
// Only ever a warning. true proves DoH is on; false proves nothing, since a
// mode 2 lookup that falls back to the native resolver also reads false.
//
// The lookup itself does not go through any container's proxy, so unlike the
// probe -- which resolves the same name at the SOCKS server, via proxyDNS --
// it is visible to whoever answers for the ordinary connection. That is the
// cost of the only detection the platform offers, which is why it runs on a
// slow alarm rather than per request.
async function checkDoh () {
  try {
    const rec = await browser.dns.resolve(new URL(PROBE_URL).hostname, ['bypass_cache'])
    // the dns schema declares isTRR a string while the runtime returns a
    // boolean; accept both, so a correction either way does not quietly
    // turn this check off
    const trr = /** @type {unknown} */ (rec.isTRR)
    // A quiet answer is not proof DoH is off, but it is the only evidence
    // there is that the user acted on the warning -- latching this on for the
    // session would leave the setup card and the popup strip nagging about a
    // pref they already changed, which is how a warning gets ignored.
    if (trr !== true && trr !== 'true') {
      state.dohActive = false
      return
    }
  } catch {
    return
  }

  // Revoked on every observation, not just the first: the user may tick the
  // box after DoH was already detected, and an acknowledgement must never
  // outlive the thing it claims.
  const s = await browser.storage.local.get('prefsAck')
  if (s.prefsAck === true) await browser.storage.local.set({ prefsAck: false })

  // Everything below is once per session, so a recurring check does not
  // become a recurring notification.
  if (state.dohActive) return
  state.dohActive = true
  log('[bulkhead] DNS-over-HTTPS is active; network.trr.mode is not 5')
  browser.notifications.create('bulkhead-doh', {
    type: 'basic',
    title: 'DNS-over-HTTPS is on',
    message: 'Every container resolves names through one provider over your ordinary connection, which links them back together. Set network.trr.mode to 5 in about:config.'
  })
}

// A verdict against the exit. 'unknown' blocks as well, but is not one.
/** @param {Health | undefined} health @returns {boolean} */
function convicted (health) {
  return health === 'down' || health === 'misrouted'
}

// A verdict, or a check another proxy took: either way the container is
// blocked for a reason other tabs should hear about.
/** @param {Health | undefined} health @returns {boolean} */
function failing (health) {
  return convicted(health) || health === 'taken'
}

/** @returns {boolean} */
function relayStillDown () {
  return Object.values(state.containers).some(o => Boolean(o.socksHost) && convicted(o.health))
}

/** @param {string} id @param {Health} health @param {string} detail @param {string} [exitIp] */
function markHealth (id, health, detail, exitIp) {
  const c = state.containers[id]
  if (!c) return
  const prev = c.health
  c.health = health
  c.healthDetail = detail
  c.healthAt = Date.now()
  c.exitIp = health === 'up' ? (exitIp || '') : ''
  // Deliberately no notification on a verdict: relays drop on every reconnect
  // and wake, a tunnel going down takes every container with it, and the
  // badge and blocked page already say so.
  if (prev !== health) {
    log(`[bulkhead] ${id}: ${prev} -> ${health} (${detail})`)
    if (health === 'up') rechecked.delete(id)
    // A takeover flag means something only while the exit checks out. Kept
    // past it, a blocked page that has since promised to load would meet it
    // on recovery and stop; the gate decides again on arrival anyway.
    if (prev === 'up') clearReroutes(id)
    // A request can fail an exit between checks, and the next one is still on
    // the slow schedule.
    if (prev === 'up') scheduleProbe(id, health)
    // A relay failing, or one recovering while another still fails: the two
    // moments a retired server would show.
    if (c.socksHost && convicted(health) && !convicted(prev)) refreshRelaysOnFailure(false)
    else if (c.socksHost && health === 'up' && relayStillDown()) refreshRelaysOnFailure(true)
  }
  // A verdict or a taken check changes the hint on every other tab; a new
  // detail for the same state only changes this container's own title.
  if (failing(prev) !== failing(health)) updateAllBadges()
  else updateBadgesFor(id)
}

// Confirmed containers are re-checked slowly, to catch an exit that changed
// underneath; unconfirmed ones fast, since they are blocking traffic while
// they wait.
//
// Each keeps its own due time. Probing them on a shared tick would land one
// request per container on the same endpoint in the same millisecond, each
// from a different exit -- which links them by arrival time at the one
// endpoint this design has to trust.
const PROBE_INTERVAL_UP_MS = 10 * 60 * 1000
const PROBE_INTERVAL_DOWN_MS = 30 * 1000
// The tick fires every check that came due since the last one, so each waits
// a random part of the next 20 s. A check run during the wait moved the due
// time, so the timer skips.
const PROBE_SPREAD_MS = 20 * 1000

/** @type {Map<string, number>} */
const nextProbeAt = new Map()

/** @param {string} id @param {Health | undefined} health */
function scheduleProbe (id, health) {
  const base = health === 'up' ? PROBE_INTERVAL_UP_MS : PROBE_INTERVAL_DOWN_MS
  nextProbeAt.set(id, Date.now() + Math.round(base * (0.7 + Math.random() * 0.6)))
}

// Everything below the two listeners is optional to the killswitch, and a
// permission this profile has not granted makes one of these throw at load.
// Start hydrating first, so a failure here costs a feature rather than
// leaving state.ready false and every request blocked for the session with
// nothing on screen to explain it.
hydrateWithRetry()
loadRelayCache().catch(e => log('[bulkhead] relay cache load failed:', String(e)))

moveTail()
setInterval(() => {
  // a removed container's preconnects are refused by the tail listener alone
  if (Object.keys(state.containers).length || removed.size) moveTail()
}, TAIL_PERIOD_MS)

browser.alarms.create('tick', { periodInMinutes: 0.5 })
browser.alarms.create('slow', { periodInMinutes: 10 })
browser.alarms.create('relays', { periodInMinutes: 60 * 24 })
browser.alarms.onAlarm.addListener((a) => {
  if (!state.ready) return
  if (a.name === 'relays') {
    refreshRelays(true).catch(e => log('[bulkhead] relay refresh failed:', String(e)))
    return
  }
  if (a.name === 'slow') {
    checkDoh()
    // onChange doesn't fire for a pref changed by hand
    syncWebRTC()
  }
  if (a.name !== 'tick') return

  const now = Date.now()
  for (const id of Object.keys(state.containers)) {
    const due = nextProbeAt.get(id)
    if (due === undefined) {
      scheduleProbe(id, state.containers[id].health)
      continue
    }
    if (due > now) continue
    setTimeout(() => {
      if ((nextProbeAt.get(id) || Infinity) <= Date.now()) probe(id)
    }, Math.random() * PROBE_SPREAD_MS)
  }
  for (const id of nextProbeAt.keys()) {
    if (!(id in state.containers)) nextProbeAt.delete(id)
  }
  for (const id of lastErrorProbe.keys()) {
    if (!(id in state.containers)) lastErrorProbe.delete(id)
  }
  for (const id of rechecked.keys()) {
    if (!(id in state.containers)) rechecked.delete(id)
  }
})

/** @param {string} cookieStoreId */
async function updateBadgesFor (cookieStoreId) {
  const tabs = await browser.tabs.query({ cookieStoreId })
  for (const tab of tabs) badgeTab(tab)
}

async function updateAllBadges () {
  const tabs = await browser.tabs.query({})
  for (const tab of tabs) badgeTab(tab)
}

// The toolbar is the only surface a user sees without asking, so it has to
// distinguish "protected" from "not protected at all" -- an empty badge for
// both would make the good case and the absent case identical.
//
// It stays silent while nothing is managed: an extension that has been given
// no work should not decorate every tab.
/** @param {browser.tabs.Tab} tab */
function badgeTab (tab) {
  if (tab.id === undefined) return
  const c = tab.cookieStoreId ? configOf(state, tab.cookieStoreId) : undefined
  const managing = Object.keys(state.containers).length > 0
  let text = ''
  let color = '#5b6674'
  let title = 'Bulkhead'

  const own = rerouted.get(tab.id)
  const reroute = c && c.health === 'up' && own && own.id === tab.cookieStoreId ? own : undefined
  if (reroute) {
    text = '!'
    color = '#c50042'
    title = `Blocked: ${fmt.rerouteText(reroute.via)}`
  } else if (c && c.health === 'up') {
    // the check can be ten minutes old, so say when it was
    const where = c.custom
      ? fmt.exitName(c)
      : c.host === MULLVAD_DIRECT.host ? 'Mullvad tunnel exit' : `${c.host}, ${c.city}`
    const ago = fmt.timeAgo(c.healthAt, Date.now())
    title = `Protected: ${where}${ago ? ` · checked ${ago}` : ''}`
  } else if (c && c.health === 'unknown') {
    text = '?'
    color = '#8f6400'
    title = 'Blocked: checking this exit. Nothing is being sent direct.'
  } else if (c) {
    text = '!'
    color = '#c50042'
    const why = fmt.explainDetail(c.healthDetail, c.custom)
    title = `Blocked: ${c.health === 'misrouted' ? 'wrong exit' : c.health === 'taken' ? 'another proxy' : 'server down'}. ${why}`.trim()
  } else if (managing) {
    // managed elsewhere, but not here -- say so rather than look identical
    // to a verified tab
    text = '·'
    title = 'Not protected: no server set here'
  }

  // The badge is per tab, so a container whose only tab is in the background
  // would fail without a trace. Every other tab names it instead.
  const elsewhere = Object.keys(state.containers).filter((id) => {
    const h = state.containers[id].health
    return id !== tab.cookieStoreId && (failing(h) || (h === 'up' && reroutedIn(id) !== undefined))
  })
  if (elsewhere.length && !(c && (failing(c.health) || reroute))) {
    title += ` · blocked elsewhere: ${elsewhere.map(id => names.get(id) || id).join(', ')}`
    if (text === '·') color = '#c50042'
  }

  // A tab can close between the query that found it and these three calls,
  // and each would reject with "Invalid tab ID" -- noise that would bury a
  // real error in a console this page keeps for weeks.
  const gone = () => null
  browser.browserAction.setBadgeText({ text, tabId: tab.id }).catch(gone)
  browser.browserAction.setBadgeBackgroundColor({ color, tabId: tab.id }).catch(gone)
  browser.browserAction.setTitle({ title, tabId: tab.id }).catch(gone)
}

browser.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (Object.keys(state.containers).length || removed.size) badgeTab(tab)
})

/** @param {string} id @returns {Promise<string>} */
async function containerName (id) {
  let name
  // neither is a contextual identity, so the lookup below rejects and the
  // fallback would name the context after its own exit
  if (id === 'firefox-default') name = 'No container'
  else if (id === 'firefox-private') name = 'Private windows'
  else {
    try {
      name = (await browser.contextualIdentities.get(id)).name
    } catch {
      const c = state.containers[id]
      name = c ? fmt.exitName(c) : id
    }
  }
  names.set(id, name)
  return name
}

browser.contextualIdentities.onUpdated.addListener(({ contextualIdentity }) => {
  const id = contextualIdentity.cookieStoreId
  if (!(id in state.containers)) return
  names.set(id, contextualIdentity.name)
  updateAllBadges()
})

// in the same turn Firefox reports it, since a request can come in before
// the read that follows
/** @param {string} id @returns {boolean} false when there is no room */
function markRemoved (id) {
  if (!removed.has(id)) {
    if (removed.size >= REMOVED_MAX) {
      log(`[bulkhead] ${id} was removed, and too many were before it: its exit stays`)
      return false
    }
    removed.add(id)
    log(`[bulkhead] ${id} was removed, blocked from here on`)
  }
  delete state.containers[id]
  updateAllBadges()
  return true
}

browser.contextualIdentities.onRemoved.addListener(({ contextualIdentity }) => {
  const id = contextualIdentity && contextualIdentity.cookieStoreId
  if (typeof id !== 'string' || !CONTAINER_ID.test(id)) return
  // before settings are read nobody knows whether it had an exit, and one
  // with none is not kept
  if ((!state.ready || Object.hasOwn(state.containers, id)) && !markRemoved(id)) return
  unassign(id, true).catch(() => null)
})

/** @param {string} url @param {number} timeoutMs @param {number} maxBytes @returns {Promise<unknown>} */
async function fetchJson (url, timeoutMs, maxBytes) {
  const res = await fetch(url, {
    cache: 'no-store',
    credentials: 'omit',
    referrer: 'no-referrer',
    // same stance as the probe: a redirected list is somebody else's list
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`)
  // decoded size, so a gzip bomb stops here too
  const reader = res.body.getReader()
  const chunks = []
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxBytes) {
      reader.cancel().catch(() => null)
      throw new Error(`${url}: over ${maxBytes} bytes`)
    }
    chunks.push(value)
  }
  return new Response(new Blob(chunks)).json()
}

/** @param {boolean} force @param {boolean} [wait] wait for the status messages too @returns {Promise<typeof relayMemo>} */
async function refreshRelays (force, wait = false) {
  if (!force && relayMemo.relays.length && Date.now() - relayMemo.ts < RELAY_TTL_MS) return relayMemo

  let relays
  try {
    relays = relaylib.adaptPublic(await fetchJson(PUBLIC_RELAYS_URL, 20000, RELAYS_MAX_BYTES))
    // would flag most assigned servers as retired
    if (relaylib.lostMostActive(relays, relayMemo.relays) && Date.now() - relayMemo.ts < RELAY_SHRINK_WAIT_MS) {
      throw new Error(`relay list: ${relays.length} servers, most of the active ones gone`)
    }
  } catch (e) {
    // A cached list is better than no picker. This matters most when the
    // default context is itself proxied and its proxy is down: the fetch is
    // gated by our own killswitch, and without a fallback the user cannot
    // reach the UI that would let them switch to a working server.
    if (relayMemo.relays.length) {
      log('[bulkhead] relay refresh failed, using cached list:', e instanceof Error ? e.message : String(e))
      return relayMemo
    }
    throw e
  }
  relayMemo = { ts: Date.now(), relays, offline: [] }
  // The list is already live in memory; failing to cache it is not a failed
  // refresh, and reporting it as one sends the user to check a tunnel that
  // is working.
  try {
    await browser.storage.local.set({ relayCache: { ts: relayMemo.ts, relays } })
  } catch (e) {
    log('[bulkhead] could not cache the relay list:', e instanceof Error ? e.message : String(e))
  }
  log(`[bulkhead] relay list: ${relays.length} servers`)
  checkAssignedOffline()
  // random delay so this can't be lined up with a relay check
  if (wait) await refreshNotices()
  else setTimeout(refreshNotices, Math.random() * PROBE_SPREAD_MS)
  return relayMemo
}

async function refreshNotices () {
  // would only get blocked, next try can ask again
  const def = state.containers['firefox-default']
  if (!state.ready || (def && def.health !== 'up')) return
  noticesAsked = true
  try {
    relayNotices = relaylib.adaptNotices(await fetchJson(NOTICES_URL, 8000, NOTICES_MAX_BYTES))
  } catch (e) {
    // undocumented route, so just no banner
    relayNotices = []
    log('[bulkhead] no status messages:', e instanceof Error ? e.message : String(e))
  }
}

// banner is empty after a restart, so ask once when settings is opened
async function settingsOpened () {
  if (installOpened) {
    installOpened = false
    return
  }
  // restored tab at browser start, don't fire with the startup checks
  if (performance.now() < PROBE_SPREAD_MS) await new Promise(resolve => setTimeout(resolve, Math.random() * PROBE_SPREAD_MS))
  if (!noticesAsked) await refreshNotices()
}

// A relay failing may mean a retired server, which the daily refresh alone
// would report a day late. The hourly cap guards the drop, where every
// container fails at once and the attempt mostly cannot get out; a recovery
// is when it can, so that signal only needs the list to be stale. With the
// default context unmanaged the list is fetched bare from the user's own
// address: the request the daily refresh already makes, now timed to the drop.
const RELAY_RECHECK_MS = 60 * 60 * 1000
let relayRecheckAt = 0

/** @param {boolean} recovering */
function refreshRelaysOnFailure (recovering) {
  const now = Date.now()
  if (now - relayMemo.ts < RELAY_RECHECK_MS) return
  if (!recovering && now - relayRecheckAt < RELAY_RECHECK_MS) return
  relayRecheckAt = now
  refreshRelays(true).catch(() => null)
}

async function loadRelayCache () {
  const { relayCache } = await browser.storage.local.get('relayCache')
  if (relayCache === undefined) return
  // a truncated or hand-edited entry would otherwise reach the picker and
  // every page's snapshot
  let relays
  try {
    relays = relaylib.fromCache(relayCache.relays)
  } catch (e) {
    log('[bulkhead] discarding an unusable relay cache:', e instanceof Error ? e.message : String(e))
    await browser.storage.local.remove('relayCache')
    return
  }
  // a time in the future would never go stale
  const ts = Number.isFinite(relayCache.ts) && relayCache.ts <= Date.now() ? relayCache.ts : 0
  relayMemo = { ts, relays, offline: [] }
  checkAssignedOffline()
}

// An assigned exit going offline underneath you is the relay-list case that
// actually bites; say so once, prominently.
async function checkAssignedOffline () {
  if (!state.ready || !relayMemo.relays.length) return
  const offline = relaylib.offlineAssigned(state.containers, relayMemo.relays)
  relayMemo.offline = offline
  // kept until unassigned, or a host that leaves the list and comes back
  // notifies on every refresh
  const assigned = new Set(Object.values(state.containers).map(c => c.host))
  for (const host of offlineNotified) {
    if (!assigned.has(host)) offlineNotified.delete(host)
  }
  for (const o of offline) {
    if (offlineNotified.has(o.host)) continue
    offlineNotified.add(o.host)
    const name = await containerName(o.cookieStoreId)
    // Absent from the list is not the same as dead: the probe keeps judging
    // the server, and traffic follows its verdict either way.
    browser.notifications.create(`bulkhead-offline-${o.host}`, {
      type: 'basic',
      title: o.listed ? `${o.host} is out of service` : `${o.host} has left Mullvad's server list`,
      message: o.listed
        ? `The server assigned to "${name}" is out of service. Pick another in Bulkhead's settings.`
        : `The server assigned to "${name}" is no longer listed. It keeps working while it answers and is blocked if it stops; pick another in Bulkhead's settings when you can.`
    })
  }
}

// Every context that can own cookies is assignable, not just containers.
// firefox-default covers tabs outside any container and the extension's own
// requests, so pointing it at a proxy also stops the relay-list fetches from
// leaving bare; firefox-private covers private windows, which would
// otherwise be the one place traffic goes direct with no gate at all.
/** @param {string} id @returns {boolean} */
function assignable (id) {
  if (typeof id !== 'string' || removed.has(id)) return false
  return id === 'firefox-default'
    || id === 'firefox-private'
    || id.startsWith('firefox-container-')
}

/** @param {string} cookieStoreId @param {string} host @returns {Promise<{ ok: boolean, error?: string }>} */
async function assign (cookieStoreId, host) {
  if (!assignable(cookieStoreId) || typeof host !== 'string') {
    return { ok: false, error: 'bad assignment' }
  }

  /** @type {ContainerConfig} */
  let config
  if (host === MULLVAD_DIRECT.host) {
    config = {
      ip: MULLVAD_DIRECT.ip,
      port: MULLVAD_DIRECT.port,
      host: MULLVAD_DIRECT.host,
      socksHost: '',
      city: '',
      country: '',
      cc: ''
    }
  } else if (host.startsWith('custom:')) {
    const s = await browser.storage.local.get('customExits')
    const exits = Array.isArray(s.customExits) ? s.customExits : []
    const exit = exits.find(e => `custom:${e.id}` === host)
    if (!exit) return { ok: false, error: 'That custom exit no longer exists.' }
    config = customConfig(exit)
  } else {
    let memo
    try {
      memo = await refreshRelays(false)
    } catch (e) {
      return { ok: false, error: `Could not load the server list: ${e instanceof Error ? e.message : String(e)}` }
    }
    const relay = relaylib.findRelay(memo.relays, host)
    if (!relay) return { ok: false, error: `Unknown server ${host}.` }

    // Resolve once here, at assignment time, and store the literal address.
    // Resolving the hostname per request would tell the DNS resolver which
    // exit every container uses -- re-correlating what this separates.
    // disable_trr keeps that one lookup off DoH, which would otherwise send
    // the chosen exit's name to a third-party resolver over the main
    // connection, before any of this extension's checks can run.
    let rec
    try {
      rec = await browser.dns.resolve(relay.socksName, ['disable_trr', 'bypass_cache'])
    } catch {
      // With network.trr.mode at 3 this fails with NS_ERROR_UNKNOWN_HOST
      // whatever flags are passed: strict DoH refuses the native resolver
      // and these names only answer inside the tunnel. Measured on 154.
      // Blaming the tunnel sends people to restart an app already running.
      await checkDoh()
      return {
        ok: false,
        error: state.dohActive
          ? `Could not look up ${relay.socksName}. DNS-over-HTTPS is on, and at its strictest setting Firefox will not ask Mullvad's resolver, so this name cannot be found. Set network.trr.mode to 5 (the setup card in Settings walks through it), then try again.`
          : `Could not look up ${relay.socksName}. Check the Mullvad app is connected. These names only exist inside the tunnel.`
      }
    }
    const ip = (rec.addresses || []).find(a => relaylib.isTunnelAddress(a))
    if (!ip) {
      // An answer outside the tunnel's own range means the query escaped it;
      // routing there would be the exact leak this extension exists to stop.
      await checkDoh()
      return {
        ok: false,
        error: state.dohActive
          ? `${relay.socksName} was answered from outside the tunnel, so it was refused. DNS-over-HTTPS is on. Set network.trr.mode to 5 (the setup card in Settings walks through it), then try again.`
          : `${relay.socksName} was answered from outside the tunnel, so it was refused. Check the Mullvad app is connected.`
      }
    }

    config = {
      ip,
      port: relay.socksPort,
      host: relay.host,
      socksHost: relay.socksHost,
      city: relay.city,
      country: relay.country,
      cc: relay.cc
    }
  }

  if (!usableProxy(config)) return { ok: false, error: 'Refused an unroutable proxy configuration.' }

  return serialize(async () => {
    const s = await browser.storage.local.get(['containers', 'recents'])
    const containers = s.containers || {}
    containers[cookieStoreId] = config
    /** @type {string[]} */
    const recents = s.recents || []
    // Quick picks are drawn from the relay list, so anything that is not a
    // relay would be recorded and then silently dropped at render -- costing
    // a real server its place in a list of six.
    const listed = config.host !== MULLVAD_DIRECT.host && !config.host.startsWith('custom:')
    await browser.storage.local.set({
      containers,
      recents: listed ? [config.host, ...recents.filter(h => h !== config.host)].slice(0, 6) : recents
    })
    return { ok: true }
  })
}

// No tunnel-range gate here on purpose: that rule is a property of Mullvad's
// SOCKS names, which only answer inside the tunnel. A custom exit lives
// wherever the user says it does; the killswitch treats it exactly the same
// afterwards -- unverified until probed, blocked while down.
/** @param {CustomExit} e @returns {ContainerConfig} */
function customConfig (e) {
  /** @type {ContainerConfig} */
  const c = {
    ip: e.host,
    port: e.port,
    host: `custom:${e.id}`,
    socksHost: '',
    city: '',
    country: '',
    cc: '',
    custom: true,
    label: e.label
  }
  if (e.username) {
    c.username = e.username
    c.password = e.password || ''
  }
  return c
}

/** @param {Record<string, unknown>} raw @returns {Promise<{ ok: boolean, error?: string, id?: string }>} */
async function saveCustomExit (raw) {
  // Only this extension's own pages can reach the RPC, so these are a shape
  // guarantee rather than a boundary -- but the label rides every getState
  // response and the badge title, so it does not get to be unbounded.
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 60) : ''
  const host = typeof raw.host === 'string' ? raw.host.trim().slice(0, 255) : ''
  const port = typeof raw.port === 'number' ? raw.port : NaN
  const username = typeof raw.username === 'string' ? raw.username.slice(0, 255) : ''
  const password = typeof raw.password === 'string' ? raw.password.slice(0, 255) : ''
  if (!host || /[\s/]/.test(host)) return { ok: false, error: 'A custom exit needs a host: an IP address or a name, nothing else.' }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'Port must be a number from 1 to 65535.' }
  // SOCKS5 has no password-only mode, so storing one would be a setting that
  // silently does nothing -- and a server that wanted it would refuse.
  if (password && !username) return { ok: false, error: 'A password needs a username too.' }

  return serialize(async () => {
    const s = await browser.storage.local.get(['customExits', 'containers'])
    const exits = Array.isArray(s.customExits) ? s.customExits : []
    const prev = typeof raw.id === 'string' ? exits.find(e => e.id === raw.id) : undefined
    // Editing something that has since been deleted -- a second options tab,
    // most likely. Saving it as a new entry would look like the edit worked
    // and leave an exit nothing points at.
    if (typeof raw.id === 'string' && raw.id && !prev) {
      return { ok: false, error: 'That exit no longer exists. It may have been deleted in another tab.' }
    }
    const id = prev ? prev.id : randomToken().slice(0, 12)
    // The form never receives the stored password back, so an empty box on
    // an edit means "leave it alone" rather than "clear it". Clearing the
    // username is how credentials are dropped -- but a *changed* username
    // must not silently inherit the old password, which is a login the user
    // never typed and cannot see to correct.
    if (prev && !password && username && username !== prev.username) {
      return { ok: false, error: 'The username changed, so the password has to be entered again.' }
    }
    const kept = prev && !password && username ? prev.password : password
    /** @type {CustomExit} */
    const exit = { id, label: label || `${host}:${port}`, host, port, username, password: username ? kept : '' }
    const next = prev ? exits.map(e => e.id === id ? exit : e) : [...exits, exit]

    // Assignments freeze the exit's address at assign time, the same way
    // relay assignments do -- so an edit has to be pushed into every
    // container pointing at this exit. hydrate() then re-probes the ones
    // whose address or credentials actually changed.
    const containers = s.containers || {}
    for (const cid of Object.keys(containers)) {
      if (containers[cid] && containers[cid].host === `custom:${id}`) containers[cid] = customConfig(exit)
    }
    await browser.storage.local.set({ customExits: next, containers })
    return { ok: true, id }
  })
}

/** @param {string} id @returns {Promise<{ ok: boolean, error?: string }>} */
async function deleteCustomExit (id) {
  return serialize(async () => {
    const s = await browser.storage.local.get(['customExits', 'containers'])
    const exits = Array.isArray(s.customExits) ? s.customExits : []
    const containers = s.containers || {}
    // Deleting an exit that containers still point at would leave them
    // routed to a proxy that no longer exists on any page of the UI.
    // Refusing is less code than orphan-handling and easier to explain.
    if (Object.keys(containers).some(cid => containers[cid] && containers[cid].host === `custom:${id}`)) {
      return { ok: false, error: 'This exit is still in use. Move its containers to another server first.' }
    }
    await browser.storage.local.set({ customExits: exits.filter(e => e.id !== id) })
    return { ok: true }
  })
}

/** @param {string} cookieStoreId @param {boolean} [gone] @returns {Promise<{ ok: boolean }>} */
async function unassign (cookieStoreId, gone = false) {
  return serialize(async () => {
    const s = await browser.storage.local.get('containers')
    const containers = s.containers || {}
    if (cookieStoreId in containers) {
      // its id goes on record first, or the assignment stays
      if (gone && !markRemoved(cookieStoreId)) return { ok: false }
      delete containers[cookieStoreId]
      await browser.storage.local.set({ containers })
    }
    return { ok: true }
  })
}

async function getHardening () {
  const read = () => Promise.all([
    browser.privacy.network.webRTCIPHandlingPolicy.get({}),
    browser.privacy.network.networkPredictionEnabled.get({}),
    browser.storage.local.get('hardening')
  ])
  // wait out a sync started meanwhile, or the page gets a stale value
  let queue = webrtcQueue
  await queue
  let [webrtc, prediction, stored] = await read()
  for (let i = 0; i < 2 && queue !== webrtcQueue; i++) {
    queue = webrtcQueue
    await queue
    ;[webrtc, prediction, stored] = await read()
  }
  return {
    ready: state.ready,
    enabled: stored.hardening === true,
    webRTC: {
      value: webrtc.value,
      ok: webrtc.value === WEBRTC_POLICY,
      levelOfControl: webrtc.levelOfControl,
      on: state.limitWebRTC !== false,
      assigned: Object.keys(state.containers).length > 0
    },
    prediction: {
      value: prediction.value,
      ok: prediction.value === false,
      levelOfControl: prediction.levelOfControl
    }
  }
}

// another extension taking the setting or letting go of it
try {
  browser.privacy.network.webRTCIPHandlingPolicy.onChange.addListener(() => {
    syncWebRTC()
  })
} catch (e) {
  log('[bulkhead] WebRTC policy changes are not reported:', String(e))
}

// A global browser setting, not per-container, which is why the toggle is
// opt-in and clear() restores whatever the user had. networkPredictionEnabled
// covers DNS prefetch, prerender and preemptive TCP/TLS in one switch.
/** @param {boolean} on */
async function applyHardening (on) {
  if (on) await browser.privacy.network.networkPredictionEnabled.set({ value: false })
  else await browser.privacy.network.networkPredictionEnabled.clear({})
  await browser.storage.local.set({ hardening: on })
  log(`[bulkhead] hardening ${on ? 'applied' : 'cleared'}`)
  return getHardening()
}

/** @param {boolean} on */
async function setLimitWebRTC (on) {
  await browser.storage.local.set({ limitWebRTC: on })
  // the page redraws from the reply
  await hydrate()
  await syncWebRTC()
  return getHardening()
}

// getManifest() hands back a fresh deep copy of the whole manifest, and the
// relay count would rebuild a 600-element array -- both on a call the pages
// make every few seconds, one of them per open blocked tab.
const VERSION = browser.runtime.getManifest().version
function activeRelayCount () {
  let n = 0
  for (const r of relayMemo.relays) if (r && r.active) n++
  return n
}

async function getState () {
  const s = await browser.storage.local.get(['prefsAck', 'recents', 'favorites', 'customExits'])
  // Private windows are only reachable if the user ticked "Run in Private
  // Windows"; without it the listeners never fire there at all, so an
  // assignment would be a promise the extension cannot keep.
  const privateAllowed = await browser.extension.isAllowedIncognitoAccess()
  return {
    ready: state.ready,
    hydrateError: state.hydrateError || '',
    dohActive: state.dohActive === true,
    strict: state.strict,
    allowLocal: state.allowLocal === true,
    webrtcUnmet,
    // A custom exit's config carries its credentials, for ProxyInfo. The
    // pages that render one need a name and an address and nothing else,
    // and blocked.html asks for this snapshot from inside a container.
    containers: Object.fromEntries(Object.entries(state.containers)
      .filter(([, c]) => c && typeof c === 'object')
      .map(([id, c]) => [id, { ...c, password: undefined }])),
    blockLog: blockLog.slice(0, 50),
    relays: {
      ts: relayMemo.ts,
      count: activeRelayCount(),
      offline: relayMemo.offline,
      notices: relayNotices
    },
    privateAllowed,
    renamed: { ...renamed },
    // per container for the settings page, per tab for the popup and the
    // blocked page
    rerouted: Object.fromEntries(Object.keys(state.containers)
      .map(id => [id, reroutedIn(id)])
      .filter(([, r]) => r !== undefined)),
    reroutedTabs: Object.fromEntries([...rerouted].map(([tabId, r]) => [tabId, { id: r.id, via: r.via, at: r.at, main: r.main }])),
    names: Object.fromEntries(names),
    prefsAck: s.prefsAck === true,
    recents: Array.isArray(s.recents) ? s.recents : [],
    favorites: Array.isArray(s.favorites) ? s.favorites : [],
    // same rule as the containers above: no password leaves this page
    customExits: (Array.isArray(s.customExits) ? s.customExits : [])
      .filter((/** @type {unknown} */ e) => e && typeof e === 'object')
      .map((/** @type {CustomExit} */ e) => ({ id: e.id, label: e.label, host: e.host, port: e.port, username: e.username })),
    version: VERSION
  }
}

browser.runtime.onMessage.addListener(async (msg, sender) => {
  // Only this extension's own pages may drive the RPC. There are no content
  // scripts and nothing externally connectable, so this is belt and braces
  // -- but the commands behind it change global browser settings and
  // routing, and blocked.html runs inside a container tab.
  if (sender.id !== browser.runtime.id) return { ok: false, error: 'refused' }
  if (!sender.url || !sender.url.startsWith(browser.runtime.getURL(''))) {
    return { ok: false, error: 'refused' }
  }
  if (!msg || typeof msg.cmd !== 'string') return { ok: false, error: 'bad message' }
  switch (msg.cmd) {
    case 'getState':
      return getState()
    case 'settingsOpened':
      await settingsOpened()
      return { ok: true }
    case 'getRelays': {
      const memo = await refreshRelays(msg.force === true, msg.force === true)
      return { relays: memo.relays, ts: memo.ts }
    }
    case 'assign':
      return assign(msg.cookieStoreId, msg.host)
    case 'unassign':
      return unassign(msg.cookieStoreId)
    // A passing check leaves the takeover flags alone: it carries no tab, so
    // it cannot see a takeover. A page loading on the exit clears them.
    case 'probe':
      await probe(msg.cookieStoreId)
      return { ok: true }
    case 'probeAll':
      await Promise.all(Object.keys(state.containers).map(id => probe(id)))
      return { ok: true }
    case 'getHardening':
      return getHardening()
    case 'setHardening':
      return applyHardening(msg.on === true)
    case 'setStrict':
      await browser.storage.local.set({ strict: msg.on === true })
      return { ok: true }
    case 'setAllowLocal':
      await browser.storage.local.set({ allowLocal: msg.on === true })
      return { ok: true }
    // anything but an explicit off keeps the limit
    case 'setLimitWebRTC':
      return setLimitWebRTC(msg.on !== false)
    case 'customSave':
      return saveCustomExit(msg.exit && typeof msg.exit === 'object' ? msg.exit : {})
    case 'customDelete':
      return deleteCustomExit(String(msg.id || ''))
    case 'ackPrefs':
      await browser.storage.local.set({ prefsAck: msg.on === true })
      return { ok: true }
    case 'favorite':
      return serialize(async () => {
        const s = /** @type {{ favorites?: string[] }} */ (await browser.storage.local.get('favorites'))
        const favorites = s.favorites || []
        const next = msg.on === true
          ? [...new Set([...favorites, String(msg.host)])]
          : favorites.filter(h => h !== msg.host)
        await browser.storage.local.set({ favorites: next })
        return { ok: true }
      })
    case 'blockedShown':
      lastBlockedPage = { t: Date.now(), container: String(msg.container || ''), reason: String(msg.reason || '') }
      log(`[bulkhead] blocked page shown (${lastBlockedPage.reason}) in ${lastBlockedPage.container}`)
      return { ok: true }
    case 'clearBlockLog':
      blockLog.length = 0
      return { ok: true }
    default:
      return { ok: false, error: 'unknown command' }
  }
})

/** @returns {string} */
function randomToken () {
  const a = new Uint8Array(16)
  crypto.getRandomValues(a)
  return Array.from(a, b => b.toString(16).padStart(2, '0')).join('')
}

browser.runtime.onInstalled.addListener(({ reason }) => {
  // The two prefs no extension can set are what close the remaining leak;
  // that conversation happens on install, not buried in a README.
  if (reason === 'install') {
    installOpened = true
    browser.runtime.openOptionsPage()
  }
})
