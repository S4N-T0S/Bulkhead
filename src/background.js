'use strict'
// Runtime wiring. decide() owns every allow/block rule and nothing here may
// re-implement one; this file's job is state, I/O, health and what the user
// sees. relays.js owns the relay-list logic.

/* global decide, configOf, forcedDirect, hasExit, isHelper, waitsForClose, closesFirst, exitState, gateState, gateOf, webrtcLocked, prefetchOff, opensWith, startingHealth, OPEN_REASONS, refusesRoute, limitsWebRTC, removedHold, refusesPreview, refusesStatus, refusesPasskeyLookup, UNROUTABLE_HOST, ours, issuedFor, strayCheck, ownLook, isLoopbackUrl, probeTraversed, usableProxy, R, PROBE_MARKER, TOR_USERNAME, relaylib, providers, fmt */

// Any extension can open this page's address in a tab. That copy's router
// would register after the real one and win, from state of its own. First
// statement, since a listener added after the first turn misses requests.
if (isCopy()) throw new Error('bulkhead: not the background page')

// with a listener here Firefox installs an update at the next restart, so
// that containers keep their exit while Bulkhead updates
browser.runtime.onUpdateAvailable.addListener(({ version }) => {
  // Firefox says it once, and keeps this until it quits
  browser.storage.session.set({ updateWaiting: version }).catch(e => log('[bulkhead] could not note the waiting update:', String(e)))
})

// getBackgroundPage() can name a frame of the old document after a reload in
// place. A failed lookup stops nothing, since a throw here leaves no gate.
/** @returns {boolean} */
function isCopy () {
  if (window !== top || typeof browser === 'undefined') return true
  try {
    return /** @type {browser.extension.ViewType[]} */ (['tab', 'popup', 'sidebar']).some(type => browser.extension.getViews({ type }).includes(window))
  } catch (e) {
    log('[bulkhead] could not ask which view this is:', String(e))
    return false
  }
}

// How long Firefox ignores this proxy after it fails -- a blacklist
// duration, not a grace period (nsIProtocolProxyService: "the length of time
// (in seconds) to ignore this proxy if this proxy fails"; MDN describes it
// wrongly). socksInfo leaves no failover path, so a blacklisted exit is
// tried again regardless. The floor keeps any proxy reconsidered
// immediately, so the gate, not the blacklist, decides what happens.
const FAILOVER_SECONDS = 1

const CHECK_MAX_BYTES = 8 * 1024
// a failed check's error event can land after its fetch has settled
const CHECK_ERROR_WAIT_MS = 250
// A check that did not travel its own server, or came out at another, is
// re-run once a moment later, past FAILOVER_SECONDS, before any verdict.
// Only a mis-carry that repeats is evidence worth convicting on.
const RECHECK_DELAY_MS = FAILOVER_SECONDS * 1000 + 1000
// so a connection still being set up is there to be closed
const CLOSE_SETTLE_MS = 3500
const CLOSE_TRY_MS = 5000
// past the last tab, or the user's settings may put it beside the active one
const LAST_TAB = 1e6
const RELAY_TTL_MS = 24 * 60 * 60 * 1000
// the servers may really be gone, so don't refuse a short list forever
const RELAY_SHRINK_WAIT_MS = 7 * 24 * 60 * 60 * 1000
// Mullvad's in-tunnel SOCKS endpoint: exits at whatever server the app is
// connected to, unreachable when the app is off. An assignment to it stores
// an empty socksHost, which the probe reads as "any Mullvad exit is fine".
const MULLVAD_DIRECT = { host: 'mullvad-direct', ip: '10.64.0.1', port: 1080 }
const PUBLIC_RELAYS_URL = 'https://api.mullvad.net/www/relays/all/'
const SOCKS_LIST_URL = 'https://api.mullvad.net/network/v1-beta1/socks-proxies'
const RELAYS_MAX_BYTES = 2 * 1024 * 1024
// the discard port, where no proxy listens. One anywhere else may only be off for now
const DEAD_PROXY = '127.0.0.1:9'
// no API for the /servers banner, this is the page data the site loads
const NOTICES_URL = 'https://mullvad.net/en/__data.json'
const NOTICES_MAX_BYTES = 64 * 1024
const BLOCK_LOG_MAX = 200
const BLOCK_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const BLOCK_LOG_URL_MAX = 2048
const NAME_MAX = 253
const VIA_MAX = NAME_MAX + 6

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

/** @type {{ webrtc?: boolean, prefetch?: boolean }} */
const locks = {}
// counted so a read answered after a change can't open what the change shut
const lockEvents = { webrtc: 0, prefetch: 0 }

// Read synchronously on every request, so it lives in memory. Never a
// storage round-trip inside a listener: each async gap is a race.
/** @type {KillswitchState} */
const state = {
  ready: false,
  hydrateError: '',
  damaged: '',
  locks,
  dohActive: false,
  strict: true,
  allowLocal: false,
  limitWebRTC: true,
  containers: Object.create(null),
  removed: new Set(),
  removedOn: new Map(),
  heldExit: new Map(),
  self: location.href,
  issued: new Map(),
  toClose: new Map(),
  helpers: new Set()
}

const removed = /** @type {Set<string>} */ (state.removed)
const removedOn = /** @type {Map<string, 'tor' | 'exit' | 'direct' | 'unread'>} */ (state.removedOn)
// the two contexts that are no container never match, so neither can be taken for removed
const CONTAINER_ID = /^firefox-container-\d{1,15}$/
// past this many a removal is left alone and its assignment stays in force
const REMOVED_MAX = 1000
// ids with a mark in storage at the last read
/** @type {Set<string>} */
let marksRead = new Set()
// closed ids Firefox lists again, only for the toolbar title
/** @type {Set<string>} */
let reused = new Set()
// what each number was first seen as since Bulkhead started, a new object
// whenever it changes hands or name
/** @type {Map<string, SeenAs>} */
const seenAs = new Map()
let namesSeen = false
// cookieStoreId -> token for a press on it, dropped when Firefox reports a change
/** @type {Map<string, object>} */
const openable = new Map()
// ids with an exit or a mark that Firefox gave to a new container, until Firefox restarts
/** @type {Set<string>} */
const made = new Set()
/** @type {Set<string>} */
const madeNow = new Set()
let madeStored = ''
let madeRetry = 0
let listTaken = false
let appStarted = false
const toClose = /** @type {Map<string, ClosingStep>} */ (state.toClose)
const helpers = /** @type {Set<string>} */ (state.helpers)
let toCloseStored = ''
// why no try can succeed before Bulkhead restarts
let neverCloses = ''
let windowsOpened = 0
// the background page is private and no normal window was seen, so there is no closing step
let alwaysPrivate = false
let modeRead = false
let normalSeen = false
// how many tabs.create have not answered, and tabs lost meanwhile
let creating = 0
/** @type {Map<number, 'taken' | 'unloaded'>} */
const lostTabs = new Map()
// what Firefox reported before the first read
/** @type {['made' | 'gone' | 'renamed', string, unknown][]} */
let early = []
/** @type {Record<string, KeptRecord>} */
let kept = Object.create(null)
let keptStored = '{}'
// salts the hashes in kept, made with the first of them
let nameSalt = ''
// marked ids that aren't blocked, never in removed as well
/** @type {Set<string>} */
const letGo = new Set()
// ids in removed whose stored exit stays
/** @type {Set<string>} */
const onHold = new Set()
const heldExit = /** @type {Map<string, ContainerConfig>} */ (state.heldExit)
// cookieStoreId -> hash of the last name seen there
/** @type {Map<string, string | null | undefined>} */
const called = new Map()
/** @type {Set<string>} */
const judged = new Set()
// cookieStoreId -> hashes of names reported before it was judged
/** @type {Map<string, (string | null | undefined)[]>} */
const renames = new Map()
const JUDGE_MS = 1000
const LOOK_MS = 5000
const JUDGE_RETRY_MS = 2000
const JUDGE_TRIES = 5
let judgeTries = 0
let judging = false
// ids the first of two looks missed, dropped when Firefox reports a new name or colour
/** @type {Set<string>} */
const doubted = new Set()
let doubting = false

// token -> the proxy the gate saw carrying that probe, or null for a request
// that travelled direct. A probe answers "did this reach the network", and
// only this says "through the server it was supposed to".
/** @type {Map<string, { host: string, port: number } | null>} */
const probeRoute = new Map()
// tokens of checks the gate stopped as off their route, so probe() can tell
// a taken check from a dead server
/** @type {Set<string>} */
const probeStopped = new Set()
// request id -> token of the check it was taken for, kept until the request
// ends so a late error still reads as the check's own
/** @type {Map<string, string>} */
const checkRequests = new Map()
const CHECK_REQUESTS_CAP = 500
/** @type {Map<string, string>} */
const checkErrors = new Map()
/** @type {Map<string, (code: string) => void>} */
const checkErrorWaits = new Map()
// address of a trial request -> the proxy the gate saw on it, see leadsNowhere
/** @type {Map<string, RouteInfo | null | undefined>} */
const trials = new Map()
// cookieStoreId -> when its checker was last asked
/** @type {Map<string, number>} */
const lastAsked = new Map()
/** @type {Map<string, { hosts: [string, number][] }>} */
const pageFails = new Map()
// tabId -> host of the page it shows, for requests that name no page
/** @type {Map<number, string>} */
const tabSite = new Map()
// never stored, so a restart is new circuits everywhere
const torLogins = providers.createTorLogins(randomToken, Date.now, tabSite)
/** @type {TorPort[]} */
let torPortList = providers.torPorts(undefined)
// port -> true answers like Tor, false nothing listening, null can't tell
/** @type {Map<number, { found: boolean | null, at: number }>} */
const torSeen = new Map()
/** @type {Map<number, { pressed: boolean, done: Promise<boolean | null | undefined> }>} */
const looking = new Map()
/** @type {Map<number, number>} */
const lookedAt = new Map()
/** @type {Map<number, number>} */
const errorLookAt = new Map()
// cookieStoreId -> the site the exit address on show was seen from, '' for the container's own circuit
/** @type {Map<string, string>} */
const seenFor = new Map()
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
// kept beside the list so no page is sent the mark
/** @type {WeakSet<BlockEntry>} */
const privateBlocks = new WeakSet()
// declared above the gate, or a fault at load could leave the gate throwing
// before its cancel
/** @type {Set<number>} */
const privateWindows = new Set()
// until the open windows are counted nobody knows that none is private
let windowsCounted = false
// Set when blocked.html actually renders; how the e2e run proves the
// redirect survives, not just the cancellation.
/** @type {{ t: number, container: string, reason: string } | null} */
let lastBlockedPage = null
const SHOWN_MAX = 64
/** @type {Set<string>} */
const offlineNotified = new Set()
// cookieStoreId -> the host the configured server appears to have been
// renamed to, or '' when it looks like a genuine misroute
/** @type {Record<string, string>} */
const renamed = Object.create(null)
// cookieStoreId -> container name, so the badge can be titled synchronously
/** @type {Map<string, string>} */
const names = new Map()
// ids in names that Firefox doesn't list
/** @type {Set<string>} */
const unlisted = new Set()

/** @type {{ ts: number, relays: Relay[], offline: OfflineAssignment[] }} */
let relayMemo = { ts: 0, relays: [], offline: [] }
// memory only, so an old notice can't come back after a restart
/** @type {string[]} */
let relayNotices = []
let noticesAsked = false
// the settings tab we open on install doesn't count
let installOpened = false
// up here, or a fault at load would leave the timers below without them
const RELAY_RECHECK_MS = 60 * 60 * 1000
let relayRecheckAt = 0
let relayTriedAt = 0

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

function seeNormal () {
  if (normalSeen) return
  normalSeen = true
  alwaysPrivate = false
  // outlives a stop of Bulkhead's process, not Bulkhead being switched off
  const note = () => {
    browser.storage.session.set({ normalSeen }).catch(() => null)
  }
  if (state.ready) note()
  else afterRead.push(note)
}

// The background page is private where Firefox never remembers history. That
// can be switched on with normal windows open, so none may have been seen.
/** @returns {Promise<void> | null} */
function readMode () {
  modeRead = true
  try {
    if (browser.extension.inIncognitoContext === true) return onlyPrivate()
  } catch {}
  seeNormal()
  return null
}

async function onlyPrivate () {
  try {
    const [open, s] = await Promise.all([browser.windows.getAll(), browser.storage.session.get('normalSeen')])
    alwaysPrivate = !normalSeen && !s.normalSeen && open.every(w => w.incognito)
  } catch {}
  if (!alwaysPrivate) seeNormal()
}

/** @param {any[]} [given] a list to judge by */
async function hydrate (given) {
  return serialize(async () => {
    const asked = modeRead ? null : readMode()
    if (asked) await asked
    const s = await browser.storage.local.get(['containers', 'customExits', 'torPorts', 'torEnabled', 'torPerSite', 'strict', 'allowLocal', 'limitWebRTC', 'hardening', 'madeOn', 'kept', 'nameSalt', 'toClose'])
    const list = given || await listToJudge(s.kept)
    // Read as none, every container that had an exit would go direct. A list
    // that reads again after damage was put there by something else.
    const reads = lost(s.containers) ? undefined : providers.assignments(s.containers)
    if (!reads || (state.damaged && !mended)) {
      // once running, what is stored beside a damaged value may not loosen anything in force
      if (!state.ready) readSettings(s)
      if (!reads) damagedBy(s.containers)
      throw new Error(fmt.DAMAGE.read)
    }
    readSettings(s)
    // Health survives for containers whose config did not change. Everything
    // else starts where startingHealth says. Health is never persisted, so a
    // restarted browser trusts no earlier verdict.
    const { containers, stale } = relaylib.mergeAssignments(state.containers, readContainers(s), startingHealth)
    const marks = Object.keys(reads).filter(id => marked(id, reads[id]))
    marksRead = new Set(marks)
    if (!listTaken) {
      takeToClose(s.toClose, reads)
      takeMade(s, reads)
    }
    judge(list, reads)
    // only the first clean read says what a container removed before it had
    const settle = () => {
      if (state.ready || state.damaged) return
      for (const [id, on] of removedOn) if (on === 'unread' && !(id in containers)) removedOn.delete(id)
    }
    settle()
    // same turn as the list below, so no request sees a closed id as unmanaged
    for (const id of marks) if (!letGo.has(id)) removed.add(id)
    // a removed container's assignment can still be stored, and is not taken up again
    for (const id of removed) {
      if (!(id in containers)) continue
      if (onHold.has(id)) heldExit.set(id, containers[id])
      else noteRemovedOn(id, containers[id])
      delete containers[id]
      if (stale.includes(id)) stale.splice(stale.indexOf(id), 1)
      if (onHold.has(id)) continue
      unassign(id, true, true).catch(() => null)
    }
    for (const [id, c] of Object.entries(containers)) {
      if (c.provider === 'direct' && !vouched(id)) Object.assign(c, NO_EXIT)
    }
    const wasInert = !Object.keys(state.containers).length
    state.containers = containers
    seenOnExits()
    readToClose()
    // The timer leaves it alone while nothing is assigned, so it can be far back.
    if (wasInert && Object.keys(containers).length) moveTail()
    for (const id of Object.keys(renamed)) {
      if (!(id in containers) || stale.includes(id)) delete renamed[id]
    }
    for (const [tabId, r] of rerouted) {
      if (!(r.id in containers) || stale.includes(r.id)) rerouted.delete(tabId)
    }
    for (const id of names.keys()) {
      if (id in containers) continue
      names.delete(id)
      unlisted.delete(id)
    }
    // The recheck marker follows the config it judged. Left behind across a
    // reassignment, it would deny the new config the second look the old
    // one already spent -- a switch away and back would then convict on its
    // first transient, which is the exact false verdict it exists to stop.
    for (const id of rechecked.keys()) {
      if (!(id in containers) || stale.includes(id)) rechecked.delete(id)
    }
    for (const id of [...pageFails.keys(), ...lastAsked.keys()]) {
      if (!(id in containers) || stale.includes(id)) {
        pageFails.delete(id)
        lastAsked.delete(id)
      }
    }
    // a container that left Tor, or whose port or check changed, starts on unused circuits
    for (const id of new Set([...torLogins.ids(), ...seenFor.keys()])) {
      if (!(id in containers) || containers[id].provider !== 'tor' || stale.includes(id)) {
        torLogins.forget(id)
        seenFor.delete(id)
      }
    }
    for (const id of stale) {
      const c = containers[id]
      const seen = c.provider === 'tor' && usableProxy(c) ? torSeen.get(c.port) : undefined
      // nothing was listening there at the last look, so it does not start open
      if (seen && seen.found === false) Object.assign(c, { health: 'down', healthDetail: NOTHING_LISTENING, healthAt: seen.at })
    }
    watchResponses(Object.values(containers).some(unasked))
    // read before anything can pass, or Tor tabs restored at start would open
    // on the blocked page
    if (Object.values(containers).some(c => c.provider === 'tor')) await readLocks()
    settle()
    state.ready = true
    state.hydrateError = ''
    undamaged()
    log('[bulkhead] ready, managed:', Object.keys(containers))
    for (const id of stale) probe(id, { asked: true })
    Promise.all(Object.keys(containers).map(containerName)).then(lookReused).then(updateAllBadges)
    checkAssignedOffline()
    refreshWhenDue()
    checkDoh()
    for (const told of afterRead.splice(0)) told()
    syncWebRTC()
    syncPrefetch()
    judgeAgain()
  })
}

/** @type {(() => void)[]} */
const afterRead = []

/** @param {Record<string, any>} s */
function readSettings (s) {
  state.strict = s.strict !== false
  state.allowLocal = s.allowLocal === true
  state.limitWebRTC = s.limitWebRTC !== false
  state.hardening = s.hardening === true
  state.torEnabled = s.torEnabled !== false
  state.torPerSite = s.torPerSite !== false
  torPortList = providers.torPorts(s.torPorts)
}

// set for the read that follows a reset's or a save's own write
let mended = false

// Bulkhead never takes the key away, so nothing stored while a list is held
// here is damage. Read as no assignments, every container would go direct.
/** @param {unknown} raw @returns {boolean} */
function lost (raw) {
  return raw === undefined && state.ready && (Object.keys(state.containers).length > 0 || marksRead.size > 0)
}

/** @param {unknown} raw */
function damagedBy (raw) {
  // an earlier reset or save does not cover damage seen now
  mended = false
  const kind = fmt.damageKind(raw)
  if (state.damaged === kind) return
  state.damaged = kind
  log(`[bulkhead] the stored assignments cannot be read (${kind})`)
  updateAllBadges()
}

function undamaged () {
  if (!state.damaged) return
  state.damaged = ''
  updateAllBadges()
}

// one damaged value says the others may have been changed too
/** @returns {{ ok: false, damaged: true, code: string, error: string }} */
function refusedDamaged () {
  return { ok: false, damaged: true, code: 'damaged', error: fmt.DAMAGE.refusal }
}

/** @type {ContainerConfig} */
const NO_EXIT = Object.freeze({ provider: /** @type {Provider} */ (''), ip: '', port: 0, host: '', socksHost: '', city: '', country: '', cc: '' })

// The check comes from the exit's or port's own record. The copy on the
// container never decides, so a stale one can't leave an exit unchecked.
/** @param {Record<string, any>} s @returns {Record<string, ContainerConfig>} */
function readContainers (s) {
  const ports = providers.torPorts(s.torPorts)
  /** @type {Record<string, ContainerConfig>} */
  const out = Object.create(null)
  for (const [id, raw] of Object.entries(providers.assignments(s.containers) || {})) {
    if (marked(id, raw)) continue
    // An entry that is no config still names a container that was given an
    // exit, so it is kept as one nothing can route.
    const c = providers.readContainer(raw) || NO_EXIT
    if (c.provider === 'direct') {
      // only a container has a name to hold the choice to
      out[id] = CONTAINER_ID.test(id) ? c : NO_EXIT
      continue
    }
    const { check, own } = providers.resolveCheck(c, s.customExits, ports)
    const copied = Object.hasOwn(c, 'check') || Object.hasOwn(c, 'own')
    const full = { ...c, check, own }
    if (copied && relaylib.configKey(c) !== relaylib.configKey(full)) log(`[bulkhead] ${id}: the check stored with it differs from its exit's, using the exit's`)
    out[id] = full
  }
  return out
}

// Force direct is for the container it was chosen for, seen there since the start
/** @param {string} id @returns {boolean} */
function vouched (id) {
  const r = kept[id]
  return Boolean(r && r.direct) && judged.has(id) && typeof r.now === 'string' && r.now === called.get(id)
}

// container ids only, so No container and Private windows can't be closed
/** @param {string} id @param {unknown} raw @returns {boolean} */
function marked (id, raw) {
  return CONTAINER_ID.test(id) && providers.isGone(raw)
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

let hydrateRun = 0

// Failing to read storage leaves the gate blocking everything, which is the
// right direction but a dead end without a retry: nothing would ever clear
// it and the popup would claim to be starting up forever.
async function hydrateWithRetry () {
  const run = ++hydrateRun
  for (let attempt = 0; run === hydrateRun; attempt++) {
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
  if (changes.containers || changes.customExits || changes.torPorts || changes.torEnabled || changes.torPerSite
    || changes.strict || changes.allowLocal || changes.limitWebRTC || changes.hardening) hydrateWithRetry()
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
// above 0 while a container is being put on Tor, so both settings are in
// force before it is stored
let torHold = 0
// last call made while outranked, so it isn't repeated
let webrtcShadow = ''

function syncWebRTC () {
  const next = webrtcQueue.then(async () => {
    const want = torHold > 0 ? true : limitsWebRTC(state)
    if (want === null) return
    const policy = browser.privacy.network.webRTCIPHandlingPolicy
    const heard = lockEvents.webrtc
    let now = await policy.get({})
    const ours = now.levelOfControl === 'controlled_by_this_extension'
    const outranked = !ours && now.levelOfControl !== 'controllable_by_this_extension'
    if (!outranked) webrtcShadow = ''
    if (want && !webrtcLocked(now) && webrtcShadow !== 'set') {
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
    if (heard === lockEvents.webrtc) locks.webrtc = webrtcLocked(now)
  })
  webrtcQueue = next.catch((e) => {
    // may not have applied, so warn
    webrtcUnmet = torHold > 0 || limitsWebRTC(state) === true
    locks.webrtc = false
    log('[bulkhead] WebRTC policy failed:', String(e))
  })
  return webrtcQueue
}

// Held off while a container is on Tor or the user's switch is on, and
// otherwise given back wherever it is still ours. That goes by what Firefox
// reports, so a hold left by an earlier session is given back too.
/** @type {Promise<unknown>} */
let prefetchQueue = Promise.resolve()
// made while outranked, so it isn't repeated
let prefetchShadow = false

/** @returns {boolean} */
function torWanted () {
  return torHold > 0 || Object.values(state.containers).some(c => c && c.provider === 'tor') || removedHold(state).tor
}

function syncPrefetch () {
  const next = prefetchQueue.then(async () => {
    const setting = browser.privacy.network.networkPredictionEnabled
    const heard = lockEvents.prefetch
    let now = await setting.get({})
    const ours = now.levelOfControl === 'controlled_by_this_extension'
    const outranked = !ours && now.levelOfControl !== 'controllable_by_this_extension'
    if (!outranked) prefetchShadow = false
    const tor = torWanted()
    if (tor || (state.ready && state.hardening === true)) {
      // Ours with another value in force is a pref changed by hand, and the same
      // call puts it back. Outranked, it is made once.
      if (!(ours && now.value === false) && !prefetchShadow) {
        // a refusal leaves the read below to say what is in force
        await setting.set({ value: false }).catch(e => log('[bulkhead] prefetching could not be set:', String(e)))
        now = await setting.get({})
        if (outranked) prefetchShadow = true
        if (tor) log(prefetchOff(now) ? '[bulkhead] prefetching held off for Tor' : `[bulkhead] prefetching is held on elsewhere (${now.levelOfControl})`)
      }
    } else if (ours && state.ready && !state.damaged) {
      await setting.clear({})
      now = await setting.get({})
      log('[bulkhead] prefetching given back')
    }
    if (heard === lockEvents.prefetch) locks.prefetch = prefetchOff(now)
  })
  prefetchQueue = next.catch((e) => {
    locks.prefetch = false
    log('[bulkhead] prefetch setting failed:', String(e))
  })
  return prefetchQueue
}

// only reads, so it can run where nothing may be changed yet
async function readLocks () {
  try {
    const heard = { ...lockEvents }
    const [webrtc, prefetch] = await Promise.all([
      browser.privacy.network.webRTCIPHandlingPolicy.get({}),
      browser.privacy.network.networkPredictionEnabled.get({})
    ])
    if (heard.webrtc === lockEvents.webrtc) locks.webrtc = webrtcLocked(webrtc)
    if (heard.prefetch === lockEvents.prefetch) locks.prefetch = prefetchOff(prefetch)
    return { webrtc, prefetch }
  } catch (e) {
    locks.webrtc = false
    locks.prefetch = false
    log('[bulkhead] Tor\'s settings could not be read:', String(e))
    return null
  }
}

// Another extension taking or leaving either setting is reported within
// milliseconds. A pref changed by hand reports nothing, so each page load
// in a Tor container has both read. That change is seen one load late. It
// takes someone at this computer's own settings, so that is accepted.
function watchLocks () {
  readLocks().then((now) => {
    if (!now) return
    const mine = (/** @type {{ levelOfControl: string }} */ s) => s.levelOfControl === 'controlled_by_this_extension'
    if (mine(now.webrtc) && !webrtcLocked(now.webrtc)) syncWebRTC()
    if (mine(now.prefetch) && !prefetchOff(now.prefetch)) syncPrefetch()
  })
}

const GO_DIRECT = Object.freeze({})

// Router: picks the SOCKS exit for each request. Fires before webRequest,
// except on a request Firefox's classifier cancels, and cannot block -- an
// invalid return here means a direct connection, so it only ever assigns.
/** @param {browser.proxy._OnRequestDetails} d @param {boolean} [note] @returns {unknown} */
function route (d, note = true) {
  if (isHelper(state, d)) {
    if (note) helperRouted(d)
    return [UNROUTABLE, null]
  }
  // Firefox waits for the promise before it goes on to the gate
  if (!firstReadOver) return firstRead.then(() => route(d, note))
  if (d.type === 'main_frame' && d.tabId >= 0) noteId(tabbed, d.requestId)
  const answer = exitFor(d, note)
  // null takes any proxy off, { type: 'direct' } would leave it on
  if (answer === GO_DIRECT) {
    if (note) noteDirect(d.requestId, /** @type {string} */ (d.cookieStoreId))
    return null
  }
  // A request sent bare while its container had no exit could pass the gate
  // later as a load from cache, so anything but an exit is noted too.
  if (note && d.type !== 'speculative' && !(Array.isArray(answer) && answer[0] !== UNROUTABLE)) noteBare(d.requestId)
  return answer
}

/** @param {browser.proxy._OnRequestDetails} d @param {boolean} note @returns {unknown} */
function exitFor (d, note) {
  // Firefox answers a throw in a proxy listener with no proxy at all, so
  // whatever goes wrong below sends the request nowhere.
  try {
    const live = issuedFor(state.issued, d.url)
    if (live && ours(state, d)) {
      // Checks originate from this background page, not the container, so
      // they are routed here by token to travel the container's own proxy.
      // A token on any other address goes nowhere, since a check that escapes
      // to the real connection is the leak.
      if (live.exact && live.entry.kind === 'check') {
        const target = live.entry.id
        const c = typeof target === 'string' && Object.hasOwn(state.containers, target) ? state.containers[target] : undefined
        if (c && usableProxy(c)) return socksInfo(c, /** @type {string} */ (target), live.entry.site, live.entry.tab)
      }
      // A look must reach its port bare, and null strips any proxy an earlier
      // listener set. The gate asks the same again.
      if (state.ready && ownLook(state, d)) return null
      return [UNROUTABLE, null]
    }
    // A token on anyone else's request gets it no route of its own, or a page
    // could opt out of the proxy by pasting one into a URL. Our own request to
    // a check's origin that is not that check goes nowhere, as at the gate.
    if (strayCheck(state, d)) return [UNROUTABLE, null]
    // ahead of the next rule, so one refused while settings are unread is noted
    const maybe = lookupsFloor > 0 && !(idNumber(d.requestId) > lookupsFloor)
    if (refusesPasskeyLookup(state, d, lookups.has(d.requestId), maybe)) {
      lookupsFloor = Math.max(lookupsFloor, noteId(lookups, d.requestId))
      log(`[bulkhead] passkey lookup sent nowhere ${String(d.url).slice(0, 100)}`)
      return [UNROUTABLE, null]
    }
    if (refusesRoute(state, d, tabbed.has(d.requestId))) return [UNROUTABLE, null]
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
    const forced = forcedDirect(state, id)
    // its label can be another container's, see refusesPreconnect
    if (forced && d.type === 'speculative') return [UNROUTABLE, null]
    if (state.allowLocal && isLoopbackUrl(d.url)) return forced ? GO_DIRECT : c ? null : { type: 'direct' }
    if (waitsForClose(state, id)) return [UNROUTABLE, null]
    if (!id || !c) return { type: 'direct' }
    if (forced) return GO_DIRECT
    // Same validity test the gate uses. If these two ever disagree, a config
    // the gate allows can produce an invalid ProxyInfo, and Firefox answers
    // that with a direct connection. Sent nowhere, since reader view, the PDF
    // viewer and Firefox's own requests never reach the gate.
    if (!usableProxy(c)) return [UNROUTABLE, null]
    // A websocket is routed twice, on admission and for its channel, with the
    // classifier in between. Only the second call can come before a strip.
    if (note) noteRouted(d.requestId, d.type === 'websocket' && !routedAt.has(d.requestId) ? Infinity : d.timeStamp)
    // after the note, so a failure here can't leave a bare request looking
    // like one the router never saw
    const tor = c.provider === 'tor'
    const site = tor ? providers.siteOf(d, tabSite, state.torPerSite === true) : ''
    return socksInfo(c, id, site, d.tabId, tor && !site && providers.alone(d, state.torPerSite === true))
  } catch (e) {
    log('[bulkhead] route threw:', String(e))
    return [UNROUTABLE, null]
  }
}
browser.proxy.onRequest.addListener(d => route(d), { urls: ['<all_urls>'] })

// Certificate status requests, see refusesStatus. Added after the router so
// that its answer stands, and only for requests with no tab, since the mark
// is a header. A fault in the rule leaves the router's answer as it is.
browser.proxy.onRequest.addListener((d) => {
  let refuse = false
  try {
    refuse = refusesStatus(state, d)
  } catch (e) {
    log('[bulkhead] refusesStatus threw:', String(e))
  }
  if (!refuse) return undefined
  log(`[bulkhead] certificate status request sent nowhere ${String(d.url).slice(0, 100)}`)
  return [UNROUTABLE, null]
}, { urls: ['<all_urls>'], tabId: -1 }, ['requestHeaders'])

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
// requests the router answered with no exit, gone once the gate has read them.
// For Force direct the value is the container's label.
/** @type {Map<string, true | string>} */
const bareAt = new Map()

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
// the same for notes of Force direct, by container
/** @type {Map<string, number>} */
const directFloor = new Map()

/** @param {unknown} requestId @returns {number} */
function idNumber (requestId) {
  const n = typeof requestId === 'string' && /^\d+$/.test(requestId) ? Number(requestId) : NaN
  return Number.isSafeInteger(n) ? n : NaN
}

/** @param {string} requestId @param {number} at */
function noteRouted (requestId, at) {
  bareAt.delete(requestId)
  routedAt.delete(requestId)
  routedAt.set(requestId, { at, gated: false })
  if (routedAt.size > NOTES_MAX) sweepNotes(routedAt)
}

/** @param {string} requestId @param {true | string} [note] */
function noteBare (requestId, note = true) {
  bareAt.delete(requestId)
  bareAt.set(requestId, note)
  if (bareAt.size > NOTES_MAX) sweepNotes(bareAt)
}

// a redirect is judged by its latest answer
/** @param {string} requestId @param {string} label */
function noteDirect (requestId, label) {
  routedAt.delete(requestId)
  noteBare(requestId, label)
}

// Notes whose gate has run go first and raise nothing, or the number would
// sit at the newest requests and stop loads from cache that must pass.
// Then the lowest ids go, by id and not by age, since a redirect notes an
// old id anew. An id that is no number sets it to Infinity.
/** @param {Map<string, true | string | { gated: boolean }>} notes */
function sweepNotes (notes) {
  for (const [id, n] of notes) {
    if (typeof n === 'object' && n.gated) notes.delete(id)
  }
  const over = notes.size - NOTES_KEEP
  if (over <= 0) return
  const waiting = Array.from(notes.keys(), (id) => {
    const n = idNumber(id)
    return { id, n: Number.isNaN(n) ? -1 : n }
  })
  waiting.sort((a, b) => a.n - b.n)
  for (const { id, n } of waiting.slice(0, over)) {
    const at = n < 0 ? Infinity : n
    notesFloor = Math.max(notesFloor, at)
    const label = notes.get(id)
    if (typeof label === 'string') directFloor.set(label, Math.max(directFloor.get(label) || 0, at))
    notes.delete(id)
  }
}

// Page loads the router saw with a tab. A moved tab shows none there when its
// page redirects. Not every end is reported, so past this many the oldest go.
const IDS_MAX = 1000
/** @type {Set<string>} */
const tabbed = new Set()
// request ids refusesPasskeyLookup refused, for the rest of the request, and
// the highest one dropped, as notesFloor is for the notes
/** @type {Set<string>} */
const lookups = new Set()
let lookupsFloor = 0

/** @param {Set<string>} ids @param {string} requestId @returns {number} the id dropped for it, 0 for none */
function noteId (ids, requestId) {
  ids.delete(requestId)
  ids.add(requestId)
  if (ids.size <= IDS_MAX) return 0
  const [oldest] = ids
  ids.delete(oldest)
  const n = idNumber(oldest)
  return Number.isNaN(n) ? Infinity : n
}

browser.webRequest.onCompleted.addListener((d) => {
  routedAt.delete(d.requestId)
  bareAt.delete(d.requestId)
  tabbed.delete(d.requestId)
  checkRequests.delete(d.requestId)
}, { urls: ['<all_urls>'] })

// A syntactically valid SOCKS proxy that cannot resolve, so a request routed
// here fails hard instead of falling through.
const UNROUTABLE = { type: 'socks', host: UNROUTABLE_HOST, port: 1, proxyDNS: true, failoverTimeout: 1 }

// The list ends in null, which Firefox reads as "no failover". Without it,
// whatever proxy was in place before this listener ran -- a system or PAC
// proxy, or another extension's -- becomes the exit's failover, and a
// refused exit is quietly retried through it. Measured on 160: with
// the null, a refused exit fails with NS_ERROR_PROXY_CONNECTION_REFUSED,
// the error onErrorOccurred trips health on. A real proxy as the tail
// turns that into NS_ERROR_ABORT.

/**
 * @param {ContainerConfig} c
 * @param {string} cookieStoreId
 * @param {string} [site]
 * @param {number} [tabId]
 * @param {boolean} [alone]
 * @returns {[Record<string, unknown>, null]}
 */
function socksInfo (c, cookieStoreId, site, tabId, alone) {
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
  if (c.provider === 'tor') {
    // tor puts connections with no login on one circuit they all share, so a
    // Tor route is never built without one. The throw sends the request nowhere.
    const password = alone ? torLogins.single(cookieStoreId) : torLogins.password(cookieStoreId, site, tabId)
    if (typeof password !== 'string' || password === '') throw new Error('no Tor login')
    info.username = TOR_USERNAME
    info.password = password
  } else if (c.username) {
    info.username = c.username
    info.password = c.password || ''
  }
  return [info, null]
}

// Gate: the killswitch. Blocking listener, normally fires after the router,
// and its cancel wins -- this is the sole authority on what passes.
const BLOCKED_PAGE = browser.runtime.getURL('blocked/blocked.html')

browser.webRequest.onBeforeRequest.addListener((d) => {
  // ahead of the log and the blocked page, neither of which is for this tab
  if (isHelper(state, d)) {
    try {
      helperAtGate(d)
    } catch (e) {
      log('[bulkhead] closing step threw:', String(e))
    }
    return { cancel: true }
  }
  if (trials.has(d.url) && ours(state, d)) {
    trials.set(d.url, /** @type {{ proxyInfo?: RouteInfo | null }} */ (d).proxyInfo)
    return { cancel: true }
  }
  const live = issuedFor(state.issued, d.url)
  // only this page's own request with an unspent token is a check or a look,
  // so a lookalike can't change a verdict
  const mine = live !== null && !live.entry.used && (live.entry.kind === 'check' || live.entry.kind === 'look') && ours(state, d)
  const probing = live !== null && mine && live.entry.kind === 'check'
  // Route bookkeeping runs on every such attempt, allowed or not. Firefox
  // attaches proxyInfo only to a proxied request, so its absence means
  // direct. Not in the type definitions; the API is Gecko-only.
  if (live && probing) {
    const via = /** @type {{ proxyInfo?: { type: string, host: string, port: number } }} */ (d).proxyInfo
    probeRoute.set(live.token, via && via.type !== 'direct' ? { host: via.host, port: via.port } : null)
  }
  if (live && mine) noteCheckRequest(d.requestId, live.token)
  const hop = routedAt.get(d.requestId)
  const bare = bareAt.has(d.requestId)
  const forced = bare && bareAt.get(d.requestId) === d.cookieStoreId
  // No note, and notes up to this id were dropped before their gates. Written
  // so that an id that is no number is never above the number.
  const forgotten = hop === undefined && !bare && notesFloor > 0 && !(idNumber(d.requestId) > notesFloor)
  const floor = d.cookieStoreId ? directFloor.get(d.cookieStoreId) : undefined
  let out
  try {
    out = decide(state, {
      ...d,
      routed: hop !== undefined,
      routedAt: hop && hop.at,
      unrouted: bare || forgotten,
      forced,
      maybeForced: forgotten && floor !== undefined && !(idNumber(d.requestId) > floor)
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
  // read once, a later hop is routed anew or comes from cache
  bareAt.delete(d.requestId)
  if (d.type === 'main_frame') helperTaken(d.tabId)
  const on = d.cookieStoreId ? state.containers[d.cookieStoreId] : undefined
  if (d.type === 'main_frame' && on && on.provider === 'tor') watchLocks()
  if (out.verdict === 'allow') {
    // A page's preconnects follow its response, so this goes ahead of them.
    if (d.type === 'main_frame' && OPEN_REASONS.has(out.reason) && Date.now() - tailMovedAt >= TAIL_OVERLAP_MS) moveTail()
    // Spent on use, so an observed token cannot be replayed. The entry stays
    // until the check ends, so a second request to its origin is still stopped.
    if ((out.reason === R.PROBE || out.reason === R.LOOK) && live) live.entry.used = true
    // a page that went out on its own exit: whatever took this tab's route
    // over has let go of it
    const routed = /** @type {{ proxyInfo?: RouteInfo | null }} */ (d).proxyInfo
    if (OPEN_REASONS.has(out.reason) && d.type === 'main_frame' && routed && rerouted.delete(d.tabId)) {
      log(`[bulkhead] ${d.cookieStoreId}: tab ${d.tabId} back on its own exit`)
      updateAllBadges()
    }
    // a page from cache was never routed, so it proves nothing for the tab
    if (out.reason === R.FORCED && forced && d.type === 'main_frame' && rerouted.delete(d.tabId)) {
      log(`[bulkhead] ${d.cookieStoreId}: tab ${d.tabId} back on no proxy`)
      updateAllBadges()
    }
    return {}
  }

  log(`[bulkhead] BLOCKED ${out.reason} ${d.type} ${String(d.url).slice(0, 100)}`)
  // neither is the user's doing, and listing them would bury real blocks
  if (out.reason === R.PRE_ROUTE || out.reason === R.THUMBNAIL) return { cancel: true }
  // a taken check already shows on its container, and one every 30 s would
  // push real blocks out of the list
  if (!live || !mine) {
    // over in seconds, and a page asks for a lot in that time
    if (out.reason !== R.CLOSING) recordBlock(d, out.reason)
  } else if (probing && out.reason === R.REROUTED) probeStopped.add(live.token)
  if (out.reason === R.REROUTED) noteReroute(d)
  if (out.reason === R.TOR_DOWN && d.type === 'main_frame' && d.tabId >= 0) lookAfterBlock(d.cookieStoreId)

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
    // Sent from a blocked page -- its retry, or one that continued on its
    // own -- and blocked again: replace that page rather than stack another
    // on top, or Back lands on the old one and it tries again.
    const again = String(d.originUrl || '').startsWith(BLOCKED_PAGE)
    browser.tabs.update(d.tabId, { url: `${BLOCKED_PAGE}?${q.toString()}`, loadReplace: again }).catch(() => null)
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
  const via = p && p.type !== 'direct' ? providers.clip(`${p.host}:${p.port}`, VIA_MAX) : ''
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
  tabSite.delete(tabId)
  if (rerouted.delete(tabId)) updateAllBadges()
})

/** @param {{ url: string, type: string, tabId: number, originUrl?: string, documentUrl?: string, cookieStoreId?: string, incognito?: boolean }} d @param {string} reason */
function recordBlock (d, reason) {
  // a check moved to https already shows on its container, and one a minute
  // would push real blocks out
  const live = ours(state, d) && issuedFor(state.issued, d.url)
  if (live && providers.movedToHttps(live.entry.url, d.url)) return
  const now = Date.now()
  /** @type {BlockEntry} */
  const entry = { t: now, url: String(d.url).slice(0, BLOCK_LOG_URL_MAX), type: d.type, container: d.cookieStoreId || '', reason }
  if (d.incognito === true || d.cookieStoreId === 'firefox-private') {
    // a private window's request stopped after the last one closed would stay
    // listed until the next private session
    if (windowsCounted && privateWindows.size === 0) return
    privateBlocks.add(entry)
  }
  blockLog.unshift(entry)
  if (blockLog.length > BLOCK_LOG_MAX) blockLog.length = BLOCK_LOG_MAX
  // holds URLs, so it is never persisted; age it out too, for the machines
  // that stay awake for weeks
  const cutoff = now - BLOCK_LOG_MAX_AGE_MS
  while (blockLog.length && blockLog[blockLog.length - 1].t < cutoff) blockLog.pop()
}

browser.webRequest.onErrorOccurred.addListener((d) => {
  routedAt.delete(d.requestId)
  bareAt.delete(d.requestId)
  tabbed.delete(d.requestId)
  // A check is issued by this page, so its failure arrives labelled
  // firefox-default, and so does a look's. Charged here it would take down
  // whichever exit the default context uses. The code is kept, since it is how
  // probe() tells a dead exit from a silent service and look() a closed port.
  const noted = checkRequests.get(d.requestId)
  const live = issuedFor(state.issued, d.url)
  if (noted !== undefined || live) {
    checkRequests.delete(d.requestId)
    const token = noted !== undefined ? noted : live && ours(state, d) ? live.token : undefined
    if (token !== undefined && state.issued.has(token)) {
      const code = providers.movedToHttps(/** @type {Issued} */ (state.issued.get(token)).url, d.url) ? fmt.MOVED : d.error
      checkErrors.set(token, code)
      const tell = checkErrorWaits.get(token)
      if (tell) tell(code)
    }
    return
  }

  const c = d.cookieStoreId ? state.containers[d.cookieStoreId] : undefined
  if (!c || !d.cookieStoreId || c.provider === 'direct') return

  const via = /** @type {{ proxyInfo?: { type: string, host: string, port: number } }} */ (d).proxyInfo
  const own = probeTraversed(via && via.type !== 'direct' ? { host: via.host, port: via.port } : null, c)

  // pages failing are all that can show an exit nobody checks is dead
  if (unasked(c)) {
    pageFailed(d.cookieStoreId, c, d, own)
    return
  }
  // A site failing through Tor is common and a page can cause it at will, so
  // no page convicts a Tor port. Only a hard error from the port itself
  // starts a look.
  if (c.provider === 'tor') {
    if (own && HARD_PROXY_ERRORS.has(d.error)) lookAfterError(c.port)
    return
  }

  if (HARD_PROXY_ERRORS.has(d.error)) {
    // A hard error names a broken proxy, but not whose. The label on this
    // event is the request's container, and the request may have been
    // carried by a different exit entirely. Blaming this container's exit
    // for that took a healthy exit down for a refusal it never issued. So
    // the instant verdict is reserved for a failure of this container's own
    // exit; anything else gets the check instead, which rides that exit and
    // settles it either way.
    if (own) {
      markHealth(d.cookieStoreId, 'down', d.error)
    } else {
      errorProbe(d.cookieStoreId)
    }
  } else if (AMBIGUOUS_ERRORS.has(d.error)) {
    errorProbe(d.cookieStoreId)
  }
}, { urls: ['<all_urls>'] })

/** @param {string} requestId @param {string} token */
function noteCheckRequest (requestId, token) {
  checkRequests.set(requestId, token)
  if (checkRequests.size <= CHECK_REQUESTS_CAP) return
  for (const id of checkRequests.keys()) {
    if (checkRequests.size <= CHECK_REQUESTS_CAP / 2) break
    checkRequests.delete(id)
  }
}

/** @param {ContainerConfig | undefined} c @returns {boolean} */
function unasked (c) {
  return Boolean(c) && /** @type {ContainerConfig} */ (c).provider === 'custom' && opensWith(c) === 'unchecked'
}

/**
 * @param {string} id
 * @param {ContainerConfig} c
 * @param {{ url: string, type: string, tabId: number, error: string }} d
 * @param {boolean} own
 */
function pageFailed (id, c, d, own) {
  // already stopped, and only Try again opens it
  if (!exitState(c).open) return
  let host = ''
  try {
    host = new URL(d.url).hostname
  } catch {}
  const refused = own && HARD_PROXY_ERRORS.has(d.error)
  const out = providers.pageFailures(pageFails.get(id), refused
    ? { kind: 'refused' }
    : { kind: 'error', type: d.type, tabId: d.tabId, onRoute: own, error: d.error, host, at: Date.now() })
  pageFails.set(id, out.record)
  if (out.convict) markHealth(id, 'pagesfail', d.error)
}

// only a response that came through the exit says pages load on it again
/** @param {browser.webRequest._OnResponseStartedDetails} d */
function exitAnswered (d) {
  const id = d.cookieStoreId
  const rec = id ? pageFails.get(id) : undefined
  const c = id ? state.containers[id] : undefined
  if (!id || !rec || !rec.hosts.length || !c) return
  const via = /** @type {{ proxyInfo?: { type: string, host: string, port: number } }} */ (d).proxyInfo
  const own = probeTraversed(via && via.type !== 'direct' ? { host: via.host, port: via.port } : null, c)
  pageFails.set(id, providers.pageFailures(rec, { kind: 'response', onRoute: own, fromCache: d.fromCache }).record)
}

// one more event for every request in the browser, so only while an exit needs it
/** @param {boolean} on */
function watchResponses (on) {
  const ev = browser.webRequest.onResponseStarted
  if (on === ev.hasListener(exitAnswered)) return
  if (on) ev.addListener(exitAnswered, { urls: ['<all_urls>'] })
  else ev.removeListener(exitAnswered)
}

// A page can produce probe-worthy failures at will -- a subresource aimed at
// a host that resets every connection is enough. Without a floor here it
// could drive one check per failure for as long as its tab is open, which is
// both a request the page gets to time and a way to earn a rate limit from
// the one endpoint this design has to trust.
/** @param {string} id */
function errorProbe (id) {
  const c = state.containers[id]
  if (!c || !providers.errorProbeDue(c.check, Date.now(), lastErrorProbe.get(id), lastAsked.get(id), ERROR_PROBE_COOLDOWN_MS)) return
  lastErrorProbe.set(id, Date.now())
  probe(id)
}

/** @param {Issued} what @returns {string} */
function issueCheck (what) {
  const token = randomToken()
  state.issued.set(token, { ...what })
  return token
}

/** @param {string} token */
function releaseCheck (token) {
  state.issued.delete(token)
  probeRoute.delete(token)
  probeStopped.delete(token)
  checkErrors.delete(token)
  checkErrorWaits.delete(token)
}

/** @param {string} token @returns {Promise<string>} */
function checkError (token) {
  const seen = checkErrors.get(token)
  if (seen !== undefined) return Promise.resolve(seen)
  return new Promise((resolve) => {
    checkErrorWaits.set(token, resolve)
    setTimeout(() => resolve(''), CHECK_ERROR_WAIT_MS)
  })
}

const NOTHING_LISTENING = 'nothing listening'

// Each look leaves a line in tor's log, so nothing calls this on a timer, at
// start or to draw a page. None is made while "Offer Tor" is off.
/**
 * @param {number} port
 * @param {boolean} [pressed]
 * @returns {Promise<boolean | null | undefined>} true answers like Tor, false nothing listening, null cannot tell, undefined not asked
 */
function look (port, pressed = false) {
  if (!state.ready || state.torEnabled !== true) return Promise.resolve(undefined)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(undefined)
  const running = looking.get(port)
  if (running) {
    if (pressed) running.pressed = true
    return running.done
  }
  /** @type {{ pressed: boolean, done: Promise<boolean | null | undefined> }} */
  const job = { pressed, done: Promise.resolve(undefined) }
  looking.set(port, job)
  lookedAt.set(port, Date.now())
  job.done = (async () => {
    /** @type {boolean | null} */
    let found = null
    try {
      found = await askPort(port)
    } catch (e) {
      log('[bulkhead] look failed:', String(e))
    }
    looking.delete(port)
    torSeen.set(port, { found, at: Date.now() })
    log(`[bulkhead] port ${port}: ${found === true ? 'answers like Tor' : found === false ? NOTHING_LISTENING : 'cannot tell'}`)
    try {
      lookFound(port, found, job.pressed)
    } catch (e) {
      log('[bulkhead] look result not applied:', String(e))
    }
    return found
  })()
  return job.done
}

/** @param {number} port @returns {Promise<boolean | null>} */
async function askPort (port) {
  // as Firefox will report it, and for port 80 that is without the number
  const url = new URL(`http://127.0.0.1:${port}/`).href
  const token = issueCheck({ kind: 'look', url })
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), providers.TIMING.lookTimeoutMs)
  try {
    const res = await fetch(`${url}#${PROBE_MARKER}=${token}`, {
      cache: 'no-store',
      credentials: 'omit',
      referrer: 'no-referrer',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: stop.signal
    })
    // a SOCKS server that is not tor answers 200 with a body that never ends
    return providers.looksLikeTor(res.status, res.statusText) ? true : null
  } catch {
    // only the port refusing says nothing is there
    return await checkError(token) === 'NS_ERROR_CONNECTION_REFUSED' ? false : null
  } finally {
    clearTimeout(timer)
    stop.abort()
    releaseCheck(token)
  }
}

// A port with a chosen check is only checked again when someone pressed,
// since that check must not run on a page's errors.
/** @param {number} port @param {boolean | null} found @param {boolean} pressed */
function lookFound (port, found, pressed) {
  for (const [id, c] of Object.entries(state.containers)) {
    if (c.provider !== 'tor' || c.port !== port || !usableProxy(c)) continue
    // Whatever holds the port while tor is away is handed every login routed
    // there, so they go when the port is found dead and before one reopens.
    if (found === false || c.health === 'down') {
      torLogins.forget(id)
      seenFor.delete(id)
    }
    if (found === false) {
      if (c.health !== 'down') markHealth(id, 'down', NOTHING_LISTENING)
      else updateBadgesFor(id)
    } else if (c.health === 'down') {
      if (opensWith(c) === 'unchecked') markHealth(id, 'unchecked', '')
      else if (pressed) probe(id, { asked: true })
      else updateBadgesFor(id)
    } else {
      updateBadgesFor(id)
    }
  }
}

// a page cannot cause a proxy error from a Tor port
/** @param {number} port */
function lookAfterError (port) {
  const now = Date.now()
  if (now - (errorLookAt.get(port) || 0) < providers.TIMING.errorLookMs) return
  errorLookAt.set(port, now)
  look(port)
}

// asked again so the container comes back by itself once Tor is started.
// A closed port writes nothing to tor's log.
/** @param {string | undefined} id */
function lookAfterBlock (id) {
  // called from the gate, so it must not throw
  try {
    const c = id ? state.containers[id] : undefined
    if (!c || c.provider !== 'tor' || opensWith(c) !== 'unchecked' || !usableProxy(c)) return
    const seen = torSeen.get(c.port)
    if (!seen || seen.found !== false) return
    if (Date.now() - (lookedAt.get(c.port) || 0) < providers.TIMING.blockedLookMs) return
    look(c.port)
  } catch (e) {
    log('[bulkhead] look after a block failed:', String(e))
  }
}

/** @param {unknown} ports @param {boolean} pressed @returns {Promise<{ ok: boolean }>} */
async function lookForTor (ports, pressed) {
  // only ports on offer, so a page cannot have any other port of this computer asked
  const wanted = torPortList.filter(p => !Array.isArray(ports) || ports.includes(p.port))
  await Promise.all(wanted.map(p => look(p.port, pressed)))
  return { ok: true }
}

/**
 * @param {ContainerConfig} c
 * @param {string} id
 * @param {string} address
 * @param {boolean} wantCode
 * @param {string} [site]
 * @param {number} [tab]
 * @returns {Promise<{ kind: 'answer', status: number, text: string } | { kind: 'offroute', via: { host: string, port: number } | null } | { kind: 'stopped' } | { kind: 'silent', error: string, code: string, answered: boolean }>}
 */
async function askChecker (c, id, address, wantCode, site, tab) {
  const token = issueCheck(site ? { kind: 'check', id, url: address, site, tab } : { kind: 'check', id, url: address })
  lastAsked.set(id, Date.now())
  // any answer from an onion service passes
  const any = c.check === 'onion'
  let answered = false
  try {
    // The token rides behind the #, which Firefox never sends, so no service
    // is told who is asking. credentials: 'omit' keeps the default context's
    // cookies for the service from going along.
    const res = await fetch(`${address}#${PROBE_MARKER}=${token}`, {
      cache: 'no-store',
      credentials: 'omit',
      referrer: 'no-referrer',
      referrerPolicy: 'no-referrer',
      redirect: any ? 'manual' : 'error',
      signal: AbortSignal.timeout(providers.timeoutFor(c, address))
    })
    answered = true
    // Which proxy carried this, before anything is read out of the answer.
    // socksInfo leaves no failover list, but a check carried anywhere else,
    // down to a direct connection, answers with a 200 all the same. Taking
    // that as proof the server is alive would leave a dead exit certified
    // healthy and every request in the container leaving bare.
    // Only a Mullvad exit has the hostname compare behind this.
    const via = probeRoute.get(token)
    if (!probeTraversed(via, c)) return { kind: 'offroute', via: via || null }
    // a page can be longer than the cap, so where the status decides it is not read
    if (any || !res.ok || (c.check === 'own' && c.own && c.own.rule === '2xx')) {
      if (res.body) res.body.cancel().catch(() => null)
      // Firefox reads whatever is not HTTP as a 200 with no headers
      if (!any && res.ok && address.startsWith('http:') && ![...res.headers.keys()].length) return { kind: 'silent', error: 'The answer was not HTTP.', code: '', answered: false }
      // an unfollowed redirect reads as status 0 but is still a response
      return { kind: 'answer', status: res.type === 'opaqueredirect' ? 302 : res.status, text: '' }
    }
    return { kind: 'answer', status: res.status, text: await (await readCapped(res, CHECK_MAX_BYTES, 'The answer to the check was too long.')).text() }
  } catch (e) {
    if (probeStopped.has(token)) return { kind: 'stopped' }
    return { kind: 'silent', error: e instanceof Error ? e.message : String(e), code: wantCode ? await checkError(token) : '', answered }
  } finally {
    releaseCheck(token)
  }
}

const checkLanes = providers.createLanes({
  wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  random: Math.random
})

/** @type {Map<string, Promise<void>>} */
const probeJobs = new Map()

/**
 * @param {string} id
 * @param {{ asked?: boolean, site?: string, tab?: number, second?: object }} [opts]
 * @returns {Promise<void>}
 */
function probe (id, opts) {
  const c = state.containers[id]
  if (!usableProxy(c)) return Promise.resolve()
  // a Tor port's chosen check never runs from a timer or a page's errors, so
  // it is refused unless the caller says it was asked for
  if (c.provider === 'tor' && !(opts && opts.asked === true)) return Promise.resolve()
  if (c.check === 'local' || c.check === 'off') return Promise.resolve()
  const address = providers.checkAddress(c)
  if (address === null || opensWith(c) === null) return Promise.resolve()
  // The fingerprint of what is being probed. Re-probing the same config
  // while one is in flight is pointless; a different config must not be
  // suppressed, because that is how a freshly assigned relay ends up
  // inheriting the previous one's verdict.
  const key = relaylib.configKey(c)
  if (probesInFlight.get(id) === key) return probeJobs.get(id) || Promise.resolve()
  probesInFlight.set(id, key)
  const site = c.provider === 'tor' && opts && typeof opts.site === 'string' ? opts.site : ''
  const tab = site && opts && typeof opts.tab === 'number' ? opts.tab : undefined
  const second = opts && opts.second

  /** @type {Promise<void>} */
  const job = (async () => {
    const lanes = providers.lanesOf(c)
    if (lanes.length) await checkLanes.run(lanes, () => check(id, c, key, address, site, tab, second))
    else await check(id, c, key, address, site, tab, second)
  })().finally(() => {
    // its own entry only, since the exit can have been set to another and back
    if (probeJobs.get(id) === job) {
      probesInFlight.delete(id)
      probeJobs.delete(id)
    }
    const now = state.containers[id]
    if (now) scheduleProbe(id)
    else nextProbeAt.delete(id)
  })
  probeJobs.set(id, job)
  return job
}

/** @param {string} id @param {ContainerConfig} c @param {string} key @param {string} address @param {string} site @param {number} [tab] @param {object} [second] */
async function check (id, c, key, address, site, tab, second) {
  // it may have waited its turn, and the assignment changed meanwhile
  if (relaylib.configKey(state.containers[id]) !== key) return
  const mullvad = c.provider === 'mullvad'
  // When this probe began, which is what recheck() judges a repeat by: the
  // connection is made at the start of the fetch, so only the start says
  // whether it began inside the recheck window.
  const startedAt = Date.now()
  // Checked on a login nothing has seen. Whatever answers on the port while
  // tor is away is handed every login sent there.
  if (c.provider === 'tor' && !exitState(state.containers[id]).open) {
    torLogins.renew(id)
    seenFor.delete(id)
  }
  let a = await askChecker(c, id, address, !mullvad, site, tab)
  // tor can hold a request while it builds a circuit, and one circuit in a
  // few dozen is bad, so a check that got no answer at all is asked once more
  if (a.kind === 'silent' && !a.answered && !exitDead(c, a.code) && a.code !== fmt.MOVED && providers.asksAgain(c, address, exitState(state.containers[id]).open)) {
    await new Promise(resolve => setTimeout(resolve, providers.TIMING.torRetryMs))
    const now = state.containers[id]
    if (relaylib.configKey(now) !== key) return
    if (c.provider === 'tor' && !exitState(now).open) torLogins.renew(id)
    a = await askChecker(c, id, address, true, site, tab)
  }
  if (a.kind === 'silent' && a.code === fmt.MOVED) a = { ...a, error: await movedDetail() }
  // The assignment may have been replaced during the round trip. A verdict
  // computed against the old config says nothing about the new one.
  if (relaylib.configKey(state.containers[id]) !== key) return

  // A check the gate stopped says nothing about the server, and the fix is
  // in the other extension.
  if (a.kind === 'stopped') {
    markHealth(id, 'taken', 'Turn off any proxy another extension sets for all of Firefox or for requests outside containers. It took the check meant for this exit.')
    return
  }
  if (a.kind === 'offroute' && c.provider !== 'tor') {
    // A check carried by something else, or by nothing, is a misroute. Where
    // Mullvad answers, the first one gets the recheck. Another service would be
    // asked twice inside its floor, so there the first one convicts.
    if (c.check === 'mullvad' && recheck(id, key, startedAt, 'The last check bypassed this exit. Checking again.', second)) return
    delete renamed[id]
    markHealth(id, a.via ? 'misrouted' : 'down', a.via
      ? 'A different server carried the check.'
      : 'The check bypassed this exit entirely, so it is not carrying traffic.')
    return
  }
  // settings read since hand out a new object each time, and only the one in
  // state holds the verdict
  const live = state.containers[id]
  if (mullvad) judgeMullvad(id, live, key, startedAt, a, second)
  else judgeAnswer(id, live, a)
  if (c.provider !== 'tor') return
  const after = state.containers[id]
  if (!after || !after.exitIp) seenFor.delete(id)
  else if ((after.healthAt || 0) >= startedAt) seenFor.set(id, site)
}

/**
 * @param {string} id
 * @param {ContainerConfig} c
 * @param {string} key
 * @param {number} startedAt
 * @param {{ kind: 'answer', status: number, text: string } | { kind: 'offroute' } | { kind: 'silent', error: string }} a
 * @param {object} [second]
 */
function judgeMullvad (id, c, key, startedAt, a, second) {
  try {
    if (a.kind !== 'answer') throw new Error(a.kind === 'silent' ? a.error : 'no answer')
    // A rate limit or an error page is not evidence about the proxy -- and
    // the route check has already proved the exit carried the request, so
    // there is no reason to doubt it. Leave the previous verdict and its
    // timestamp alone, so the UI keeps saying how long ago the last real
    // answer was, and let the reschedule try again.
    if (a.status < 200 || a.status > 299) {
      log(`[bulkhead] ${id}: check inconclusive, am.i.mullvad.net answered HTTP ${a.status}`)
      return
    }
    const j = JSON.parse(a.text)
    // kept for show only, and the compare below reads the answer itself
    const name = providers.clip(j.mullvad_exit_ip_hostname, NAME_MAX)
    if (!j.mullvad_exit_ip) {
      // Honest evidence -- this probe travelled its own proxy -- so it also
      // ends whatever episode the recheck marker was holding open.
      rechecked.delete(id)
      markHealth(id, 'down', 'Traffic came out somewhere that is not a Mullvad server.')
    } else if (c.socksHost && j.mullvad_exit_ip_hostname !== c.socksHost) {
      // Answered, but from the wrong exit -- a failure either way, once it
      // repeats. A rename is worth reporting differently from traffic going
      // astray.
      if (recheck(id, key, startedAt, 'The last check came out at a different server. Checking again.', second)) return
      const became = relaylib.renamedTo(c, name, relayMemo.relays)
      renamed[id] = became ? became.host : ''
      markHealth(id, 'misrouted', `expected ${c.socksHost}, got ${name}`)
    } else {
      delete renamed[id]
      markHealth(id, 'up', name, providers.isIp(j.ip) ? j.ip : '')
    }
  } catch (e) {
    // The marker means "this mis-carry had its look", and a server that has
    // since failed outright makes the next mis-carry a new event, not a
    // repeat. Left standing through the outage, the marker would convict a
    // transient months after the episode it belongs to.
    rechecked.delete(id)
    markHealth(id, 'down', e instanceof Error ? e.message : String(e))
  }
}

// a stored HSTS entry moves a check to https as well
/** @returns {Promise<string>} */
async function movedDetail () {
  const mode = await browser.privacy.network.httpsOnlyMode.get({}).catch(() => null)
  return mode && mode.value === 'always' ? fmt.HTTPS_ONLY : fmt.MOVED
}

// only the exit refusing in so many words says it is dead and not the
// service, and for a Tor port only a closed one does
/** @param {ContainerConfig} c @param {string} code @returns {boolean} */
function exitDead (c, code) {
  return c.provider === 'tor' ? code === 'NS_ERROR_PROXY_CONNECTION_REFUSED' : HARD_PROXY_ERRORS.has(code)
}

// There is no "right" exit to compare against, so nothing here reads as a
// misroute. Nothing but an address is kept from an answer.
/**
 * @param {string} id
 * @param {ContainerConfig} c
 * @param {{ kind: 'answer', status: number, text: string } | { kind: 'offroute' } | { kind: 'silent', error: string, code: string }} a
 */
function judgeAnswer (id, c, a) {
  const tor = c.provider === 'tor'
  // any verdict here ends the episode a recheck was holding open
  rechecked.delete(id)
  delete renamed[id]
  if (a.kind === 'offroute') {
    markHealth(id, 'checkfail', 'The check did not go through this port.')
    return
  }
  if (a.kind === 'silent') {
    const dead = exitDead(c, a.code)
    markHealth(id, dead ? 'down' : 'checkfail', dead ? a.code : a.error)
    return
  }
  const out = providers.readAnswer(c.check, c.own, a.status, a.text, tor)
  if (out.health === null) {
    // A rate limit or an error page is not evidence about the proxy, so a
    // verdict earned in this session stays. It is never an exit's first pass.
    log(`[bulkhead] ${id}: check inconclusive, HTTP ${a.status}`)
    if (providers.keptHealth(c.health) !== c.health) markHealth(id, 'checkfail', `HTTP ${a.status}`)
    return
  }
  markHealth(id, out.health, out.health === 'checkfail' ? 'The answer was not one this check passes on.' : String(c.check), out.ip)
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
const DOH_CHECK_HOST = 'am.i.mullvad.net'
// with nothing on Mullvad, a name every Firefox looks up by itself
const DOH_CHECK_HOST_PLAIN = 'firefox.settings.services.mozilla.com'
// Firefox tests DNS with this name itself (network.connectivity-service.DNSv4.domain)
const DOH_CHECK_HOST_SECOND = 'example.org'

// unspecified or loopback, what a hosts file blocks a name with
/** @param {unknown} a @returns {boolean} */
function sinkhole (a) {
  if (typeof a !== 'string' || !/^[0-9a-f:.]+$/i.test(a)) return false
  if (!a.includes(':')) return a === '0.0.0.0' || /^127(\.\d{1,3}){3}$/.test(a)
  let host
  try {
    host = new URL(`http://[${a}]/`).hostname
  } catch {
    return false
  }
  if (host === '[::]' || host === '[::1]') return true
  const mapped = host.match(/^\[::ffff:([0-9a-f]+):([0-9a-f]+)\]$/)
  if (!mapped) return false
  const [high, low] = mapped.slice(1).map(x => parseInt(x, 16))
  return high >> 8 === 127 || high + low === 0
}

// undefined for an answer a hosts file could have given, since Firefox keeps those names off DoH
/** @param {{ isTRR?: unknown, addresses?: unknown }} rec @returns {boolean | undefined} */
function dohSeen (rec) {
  // the dns schema declares isTRR a string while the runtime returns a
  // boolean; accept both, so a correction either way does not quietly
  // turn this check off
  if (rec.isTRR === true || rec.isTRR === 'true') return true
  const all = Array.isArray(rec.addresses) ? rec.addresses : []
  return all.length && all.every(sinkhole) ? undefined : false
}

async function checkDoh () {
  /** @type {boolean | undefined} */
  let seen
  try {
    for (const name of [onMullvad() ? DOH_CHECK_HOST : DOH_CHECK_HOST_PLAIN, DOH_CHECK_HOST_SECOND]) {
      seen = dohSeen(await browser.dns.resolve(name, ['bypass_cache']))
      if (seen !== undefined) break
    }
  } catch {
    return
  }
  if (seen === undefined) return
  // A quiet answer is not proof DoH is off, but it is the only evidence
  // there is that the user acted on the warning -- latching this on for the
  // session would leave the setup card and the popup strip nagging about a
  // pref they already changed, which is how a warning gets ignored.
  if (!seen) {
    state.dohActive = false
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

// reasons for a closed exit that are no verdict on it
const NO_VERDICT = new Set([R.NOT_VERIFIED, R.TOR_CHECKING, R.CHECK_TAKEN, R.NO_PROXY])

/** @param {ContainerConfig | undefined} c @returns {boolean} */
function convicted (c) {
  const exit = exitState(c)
  return !exit.open && !NO_VERDICT.has(exit.reason)
}

// A verdict, or a check another proxy took: either way the container is
// blocked for a reason other tabs should hear about.
/** @param {ContainerConfig | undefined} c @returns {boolean} */
function failing (c) {
  return convicted(c) || exitState(c).reason === R.CHECK_TAKEN
}

// the same for a row, whose exit does not count before it is in use
/** @param {string} id @returns {boolean} */
function rowFailing (id) {
  return waitsForClose(state, id) ? gateOf(state, id).reason === R.CLOSE_FAILED : failing(configOf(state, id))
}

/** @returns {boolean} */
function relayStillDown () {
  return Object.values(state.containers).some(o => Boolean(o.socksHost) && convicted(o))
}

/** @param {string} id @param {Health} health @param {string} detail @param {string} [exitIp] */
function markHealth (id, health, detail, exitIp) {
  const c = state.containers[id]
  if (!c) return
  const prev = c.health
  const was = { open: exitState(c).open, convicted: convicted(c), failing: failing(c) }
  c.health = health
  c.healthDetail = detail
  c.healthAt = Date.now()
  const open = exitState(c).open
  c.exitIp = open || health === 'nottor' ? (exitIp || '') : ''
  // Deliberately no notification on a verdict: relays drop on every reconnect
  // and wake, a tunnel going down takes every container with it, and the
  // badge and blocked page already say so.
  if (prev !== health) {
    log(`[bulkhead] ${id}: ${prev} -> ${health} (${detail})`)
    if (open) rechecked.delete(id)
    // A takeover flag means something only while the exit checks out. Kept
    // past it, a blocked page that has since promised to load would meet it
    // on recovery and stop; the gate decides again on arrival anyway.
    if (was.open) clearReroutes(id)
    // A request can fail an exit between checks, and the next one is still on
    // the slow schedule.
    if (was.open) scheduleProbe(id)
    // A relay failing, or one recovering while another still fails: the two
    // moments a retired server would show.
    if (c.socksHost && convicted(c) && !was.convicted) refreshRelaysOnFailure(false)
    else if (c.socksHost && open && relayStillDown()) refreshRelaysOnFailure(true)
  }
  // A verdict or a taken check changes the hint on every other tab; a new
  // detail for the same state only changes this container's own title.
  if (was.failing !== failing(c)) updateAllBadges()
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

/** @param {string} id */
function scheduleProbe (id) {
  const c = state.containers[id]
  if (!providers.polls(c)) {
    nextProbeAt.delete(id)
    return
  }
  const base = exitState(c).open ? PROBE_INTERVAL_UP_MS : PROBE_INTERVAL_DOWN_MS
  nextProbeAt.set(id, Date.now() + providers.dueIn(c.check, base, Math.random()))
}

// Everything below the two listeners is optional to the killswitch, and a
// permission this profile has not granted makes one of these throw at load.
// Start hydrating first, so a failure here costs a feature rather than
// leaving state.ready false and every request blocked for the session with
// nothing on screen to explain it.
hydrateWithRetry()
const cacheRead = loadRelayCache().catch(e => log('[bulkhead] relay cache load failed:', String(e)))

moveTail()
setInterval(() => {
  // a removed container's preconnects are refused by the tail listener alone
  if (Object.keys(state.containers).length || removed.size) moveTail()
}, TAIL_PERIOD_MS)

let drawnOn = new Date(Date.now()).toDateString()
browser.alarms.create('tick', { periodInMinutes: 0.5 })
browser.alarms.create('slow', { periodInMinutes: 10 })
browser.alarms.onAlarm.addListener((a) => {
  if (!state.ready) return
  if (a.name === 'slow') {
    refreshWhenDue()
    checkDoh()
    // onChange doesn't fire for a pref changed by hand
    syncWebRTC()
    syncPrefetch()
  }
  if (a.name !== 'tick') return
  if (removed.size) retitle()
  judgeAgain()
  lookForced().catch(e => log('[bulkhead] look at the containers failed:', String(e)))

  const now = Date.now()
  const today = new Date(now).toDateString()
  if (drawnOn !== today) {
    drawnOn = today
    updateAllBadges()
  }
  for (const id of Object.keys(state.containers)) {
    const due = nextProbeAt.get(id)
    // also drops a due time left from before the exit's check was changed
    if (due === undefined || !providers.polls(state.containers[id])) {
      scheduleProbe(id)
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
  for (const id of lastAsked.keys()) {
    if (!(id in state.containers)) lastAsked.delete(id)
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
  const waits = waitsForClose(state, tab.cookieStoreId)
  const c = tab.cookieStoreId ? configOf(state, tab.cookieStoreId) || (waits ? NO_EXIT : undefined) : undefined
  const managing = hasExit(state)
  let text = ''
  let color = '#5b6674'
  let title = 'Bulkhead'

  // A tab can close between the query that found it and these three calls,
  // and each would reject with "Invalid tab ID" -- noise that would bury a
  // real error in a console this page keeps for weeks.
  const gone = () => null
  const show = () => {
    browser.browserAction.setBadgeText({ text, tabId: tab.id }).catch(gone)
    browser.browserAction.setBadgeBackgroundColor({ color, tabId: tab.id }).catch(gone)
    browser.browserAction.setTitle({ title, tabId: tab.id }).catch(gone)
  }
  if (state.damaged && !state.ready) {
    text = '!'
    color = '#c50042'
    title = fmt.DAMAGE.badge
    show()
    return
  }

  const gate = tab.cookieStoreId ? gateOf(state, tab.cookieStoreId) : gateState(state, c)
  const own = rerouted.get(tab.id)
  const reroute = c && gate.open && own && own.id === tab.cookieStoreId ? own : undefined
  // the same words the pill has, so the two can't disagree
  const tor = c && c.provider === 'tor' ? c : undefined
  const site = tor && state.torPerSite === true ? providers.pageSite(tab.url, BLOCKED_PAGE) : ''
  const st = fmt.status(c && { ...c, gate, ...(waits ? closeWhy(/** @type {string} */ (tab.cookieStoreId)) : {}) }, {
    now: Date.now(),
    takeover: reroute,
    priv: tab.cookieStoreId === 'firefox-private',
    made: made.has(/** @type {string} */ (tab.cookieStoreId)),
    port: tor && portView(tor),
    perSite: state.torPerSite === true,
    forSite: site !== '' && seenFor.get(/** @type {string} */ (tab.cookieStoreId)) === site
  })
  if (c) {
    text = st.badge.text
    const id = /** @type {string} */ (tab.cookieStoreId)
    title = !removed.has(id) ? st.badge.title : reused.has(id) ? fmt.HELD.badge : fmt.GONE.badge
    if (text && text !== '→') color = st.warn ? '#8f6400' : '#c50042'
  } else if (managing) {
    // managed elsewhere, but not here -- say so rather than look identical
    // to a verified tab
    text = '·'
    title = st.badge.title
  }

  // The badge is per tab, so a container whose only tab is in the background
  // would fail without a trace. Every other tab names it instead.
  const elsewhere = Object.keys(state.containers).filter((id) => {
    if (id === tab.cookieStoreId) return false
    return rowFailing(id) || (!waitsForClose(state, id) && (exitState(state.containers[id]).open || forcedDirect(state, id)) && reroutedIn(id) !== undefined)
  })
  if (elsewhere.length && !(c && tab.cookieStoreId && (rowFailing(tab.cookieStoreId) || reroute))) {
    const isGone = (/** @type {string} */ id) => unlisted.has(id) && names.get(id) === fmt.GONE.name
    // deleted containers share one name, so it's listed once
    const said = elsewhere.filter((id, i) => !isGone(id) || elsewhere.findIndex(isGone) === i).map(id => fmt.shown(names.get(id) || id))
    title += ` · blocked elsewhere: ${said.join(', ')}`
    if (text === '·' || text === '→') color = '#c50042'
  }

  show()
}

browser.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.discarded === true) helperUnloaded(tabId)
  if (Object.keys(state.containers).length || removed.size || toClose.size || state.damaged) badgeTab(tab)
  if (tab.cookieStoreId && removed.has(tab.cookieStoreId) && !reused.has(tab.cookieStoreId)) retitle()
})

/** @param {string} id @returns {Promise<string>} */
async function containerName (id) {
  let name
  unlisted.delete(id)
  // neither is a contextual identity, so the lookup below rejects and the
  // fallback would call the context deleted
  if (id === 'firefox-default') name = 'No container'
  else if (id === 'firefox-private') name = 'Private windows'
  else {
    try {
      name = (await browser.contextualIdentities.get(id)).name
    } catch {
      const gone = !(await listed(id))
      if (gone) unlisted.add(id)
      name = fmt.goneName(id, gone)
    }
  }
  names.set(id, name)
  return name
}

browser.contextualIdentities.onUpdated.addListener(({ contextualIdentity }) => {
  const id = contextualIdentity.cookieStoreId
  doubted.delete(id)
  const seen = seenAs.get(id)
  // tabs from its time on an exit may be another container's
  if (seen && seen.name !== contextualIdentity.name) noteSeen(id, seen.exit ? {} : { name: contextualIdentity.name })
  if (!listTaken) early.push(['renamed', id, contextualIdentity.name])
  else if (kept[id] || called.has(id)) renamedOn(id, hashOf(contextualIdentity.name))
  if (!(id in state.containers)) return
  names.set(id, contextualIdentity.name)
  unlisted.delete(id)
  updateAllBadges()
})

// a reused id must not ride the old container's circuits
browser.contextualIdentities.onCreated.addListener((created) => {
  const identity = created && created.contextualIdentity
  const id = identity && identity.cookieStoreId
  if (typeof id !== 'string') return
  torLogins.forget(id)
  seenFor.delete(id)
  // a waiting press was meant for the old container
  openable.delete(id)
  noteSeen(id, seenAs.has(id) ? { twice: true } : { name: identity.name })
  noteMade(id, identity.name)
  unlisted.delete(id)
  if (removed.has(id)) {
    reused.add(id)
    updateAllBadges()
  }
})

/** @param {string} id @param {Partial<SeenAs>} what */
function noteSeen (id, what) {
  if (CONTAINER_ID.test(id)) seenAs.set(id, { name: undefined, exit: false, twice: false, ...seenAs.get(id), ...what })
}

function seenOnExits () {
  for (const [id, c] of [...Object.entries(state.containers), ...heldExit]) {
    if (c.provider !== 'direct' && !seenAs.get(id)?.exit) noteSeen(id, { exit: true })
  }
}

/** @param {any[]} list the first Firefox gives after settings are read */
function takeNames (list) {
  if (namesSeen) return
  namesSeen = true
  for (const i of list) {
    if (!i || typeof i.cookieStoreId !== 'string') continue
    const seen = seenAs.get(i.cookieStoreId)
    // what was reported meanwhile is newer
    if (!seen || (seen.name === undefined && !seen.twice)) noteSeen(i.cookieStoreId, { name: i.name })
    endRenamed(i.cookieStoreId, i)
  }
}

/** @param {string} name @returns {string} */
function hashed (name) {
  if (!nameSalt) nameSalt = randomToken()
  return providers.nameHash(nameSalt, name)
}

/** @param {unknown} name @returns {string | null | undefined} undefined for none, null for no text */
function hashOf (name) {
  return typeof name === 'string' ? hashed(name) : name === undefined ? undefined : null
}

/** @param {string} id @param {unknown} name */
function noteMade (id, name) {
  if (!CONTAINER_ID.test(id) || (listTaken && !Object.hasOwn(state.containers, id) && !removed.has(id) && !kept[id])) return
  made.add(id)
  madeNow.add(id)
  // an id removed before the first read may have had no exit
  const stored = kept[id] || Object.hasOwn(state.containers, id) || marksRead.has(id) || removedOn.has(id) || heldExit.has(id)
  if (listTaken && stored) madeOver(id, name, state.containers[id])
  else if (!listTaken) early.push(['made', id, name])
  storeNotes()
}

/** @param {string} id @param {unknown} name @param {ContainerConfig} [had] */
function madeOver (id, name, had) {
  const r = kept[id] || { ask: [], was: [] }
  const hash = hashed(typeof name === 'string' ? name : '')
  kept[id] = { ...r, ask: providers.alsoAsked(r.ask, hash) }
  called.set(id, hash)
  judged.add(id)
  hold(id, had)
  delete kept[id].direct
}

/** @param {string} id @param {ContainerConfig} [had] */
function hold (id, had) {
  if (removed.has(id)) return
  shut(id, had)
  onHold.add(id)
  if (had) heldExit.set(id, had)
}

// for good, so no later start finds the old name and opens it
/** @param {string} id */
function endDirect (id) {
  hold(id, state.containers[id])
  delete kept[id].direct
  storeNotes()
}

// Firefox lists another name, and its event is still to come
/** @param {string} id @param {{ name?: unknown }} here @returns {boolean} */
function endRenamed (id, here) {
  const r = kept[id]
  if (!r || !r.direct || r.now === hashOf(here.name)) return false
  endDirect(id)
  return true
}

// a blocked number keeps its choice, since the list may have been wrong at the start
/** @returns {string[]} */
function forcedIds () {
  return Object.keys(kept).filter(id => kept[id].direct && !removed.has(id))
}

/** @returns {Promise<Map<string, { name?: unknown } | undefined>>} ids on Force direct that Firefox does not list or lists under another name, with what it lists */
async function notListed () {
  const list = await listWithin(LOOK_MS)
  const out = new Map()
  for (const id of list ? forcedIds() : []) {
    const here = /** @type {any[]} */ (list).find(i => i && i.cookieStoreId === id)
    if (!here || hashOf(here.name) !== kept[id].now) out.set(id, here)
  }
  return out
}

// A container reset sends no event. One list can be wrong, so it takes two.
async function lookForced () {
  if (doubting || !forcedIds().length) return
  doubting = true
  try {
    doubted.clear()
    for (const id of (await notListed()).keys()) doubted.add(id)
    if (doubted.size) {
      await new Promise(resolve => setTimeout(resolve, RETITLE_MS))
      for (const [id, here] of await notListed()) {
        if (!doubted.has(id)) continue
        // as for a rename, or no press could choose it again
        if (here && !seenAs.get(id)?.exit) noteSeen(id, { name: here.name })
        endDirect(id)
      }
    }
  } finally {
    doubting = false
  }
}

/** @param {string} id @param {ContainerConfig} [had] */
function shut (id, had) {
  letGo.delete(id)
  removed.add(id)
  if (had) noteRemovedOn(id, had)
  delete state.containers[id]
  torLogins.forget(id)
  seenFor.delete(id)
  updateAllBadges()
}

/** @param {string} id @param {unknown} name @param {ContainerConfig} [had] */
function goneFrom (id, name, had) {
  const r = kept[id]
  const hash = hashOf(name)
  let wasShut = removed.has(id)
  if (!judged.has(id)) {
    const verdict = providers.judgeRecord(r, had || providers.goneMark(), hash)
    // after a rename it may be one nobody chose for
    wasShut = verdict === 'shut' || (verdict === 'stored' && (!had || renames.has(id)))
  }
  judged.add(id)
  names.delete(id)
  const at = hash ? r.ask.indexOf(hash) : -1
  if (wasShut && (at >= 0 || !hash || r.now !== hash)) {
    hold(id, had)
    delete r.direct
    // a full list may have dropped another of that name
    if (at >= 0 && r.ask.length < providers.ASKED_KEPT) r.ask.splice(at, 1)
    if (!r.ask.length && r.now === undefined) delete kept[id]
  } else {
    kept[id] = { ask: r.ask, now: null, was: providers.usedBefore(r.was, had && had.host) }
    onHold.delete(id)
    heldExit.delete(id)
    shut(id, had)
    unassign(id, true).catch(() => null)
  }
  storeNotes()
}

/** @param {string} id @param {string | null | undefined} hash */
function renamedOn (id, hash) {
  const r = kept[id]
  if (r && !judged.has(id)) {
    renames.set(id, [...(renames.get(id) || []), hash])
    // another container may have had that name until now
    if (r.now === hash) delete r.bare
    delete r.direct
    storeNotes()
    return
  }
  const from = called.get(id)
  // By the record, since the entry may not be read yet. Never followed: a new
  // colour on a container made here unseen looks the same.
  if (r && r.direct && (r.now !== hash || from !== hash)) endDirect(id)
  if (from === hash) return
  called.set(id, hash)
  if (!r) return
  const at = removed.has(id) && from ? r.ask.indexOf(from) : -1
  if (at >= 0) r.ask[at] = hash || hashed('')
  if (!removed.has(id) && from && r.now === from) r.now = hash || null
  else if (r.now === hash) {
    // another container took the name the choice was for
    r.now = null
    delete r.bare
  }
  storeNotes()
}

/** @param {unknown} stored @returns {Promise<any[] | null>} */
async function listToJudge (stored) {
  const ids = Object.keys(listTaken ? kept : providers.assignments(stored) || {})
  return ids.every(id => judged.has(id)) ? null : listWithin(JUDGE_MS)
}

/** @param {number} ms @returns {Promise<any[] | null>} */
function listWithin (ms) {
  const asked = (async () => browser.contextualIdentities.query({}))().then(list => Array.isArray(list) ? list : null, () => null)
  return Promise.race([asked, new Promise(resolve => setTimeout(() => resolve(null), ms))])
}

function unjudged () {
  return Object.keys(kept).some(id => !judged.has(id))
}

// outside the queue, so a slow Firefox holds up no write
async function judgeAgain () {
  const waits = unjudged()
  if (judging || (namesSeen && !waits)) return
  judging = true
  const list = await listWithin(LOOK_MS)
  judging = false
  if (list) takeNames(list)
  if (!waits && !unjudged()) return
  if (list) await hydrate(list).catch(() => null)
  else if (judgeTries++ < JUDGE_TRIES) setTimeout(judgeAgain, JUDGE_RETRY_MS)
}

/** @param {any[] | null} list @param {Record<string, unknown>} assigned */
function judge (list, assigned) {
  for (const id of Object.keys(kept)) {
    const lacks = !Object.hasOwn(assigned, id)
    if (judged.has(id) && !lacks) continue
    const here = list && list.find(i => i && i.cookieStoreId === id)
    const hash = here ? hashOf(here.name) : undefined
    const hashes = (!judged.has(id) && renames.get(id)) || []
    const at = hash ? hashes.lastIndexOf(hash) : -1
    const r = kept[id]
    // the list already has the new name, so the old one can't be known
    if (hash && at >= 0 && r.now === undefined && !r.ask.includes(hash)) {
      r.ask = providers.alsoAsked(r.ask, hash)
      storeNotes()
    }
    const verdict = list ? providers.judgeRecord(kept[id], assigned[id], hash) : 'shut'
    letGo.delete(id)
    if (verdict === 'shut') {
      removed.add(id)
      onHold.add(id)
    } else unblock(id)
    if (verdict === 'open') letGo.add(id)
    if (!list) continue
    judged.add(id)
    renames.delete(id)
    if (!here) continue
    if (verdict === 'shut' && r.direct) {
      delete r.direct
      storeNotes()
    }
    called.set(id, hash)
    // renames newer than the list
    for (const later of hashes.slice(at + 1)) renamedOn(id, later)
  }
}

/** @param {Record<string, any>} s @returns {string} '' when none is stored */
function takeSalt (s) {
  const salt = providers.readSalt(s.nameSalt)
  nameSalt = nameSalt || salt
  return salt
}

/** @param {Record<string, any>} s @param {Record<string, unknown>} assigned */
function takeMade (s, assigned) {
  // records from presses before this read
  const pressed = kept
  kept = Object.create(null)
  const records = providers.assignments(s.kept)
  const salt = takeSalt(s)
  if (!records) log('[bulkhead] the records of used container numbers cannot be read')
  for (const id of Object.keys(records || {})) {
    if (!CONTAINER_ID.test(id)) continue
    const r = providers.keptRecord(/** @type {Record<string, unknown>} */ (records)[id])
    // without the salt no name can match
    kept[id] = salt ? r : { ask: [], now: null, was: r.was }
  }
  keptStored = JSON.stringify(kept)
  Object.assign(kept, pressed)
  for (const id of madeNow) {
    if (Object.hasOwn(assigned, id) || kept[id]) continue
    made.delete(id)
    madeNow.delete(id)
  }
  const before = providers.strings(s.madeOn).filter(id => CONTAINER_ID.test(id))
  madeStored = String(before)
  for (const id of appStarted ? [] : before) {
    made.add(id)
    // any removal so far was the new container's
    removed.delete(id)
    removedOn.delete(id)
  }
  listTaken = true
  takeEarly(assigned)
  storeNotes()
}

/** @param {Record<string, unknown>} assigned */
function takeEarly (assigned) {
  const reported = early
  early = []
  // goneFrom tells by name whose removal it was
  for (const [what, id] of reported) {
    if (what !== 'gone' || !kept[id]) continue
    removed.delete(id)
  }
  for (const [what, id, name] of reported) {
    const had = Object.hasOwn(assigned, id) && !marked(id, assigned[id]) ? providers.readContainer(assigned[id]) || NO_EXIT : undefined
    if (what === 'made' && made.has(id)) madeOver(id, name, had)
    if (what === 'made' || !kept[id]) continue
    if (what === 'renamed') {
      renamedOn(id, hashOf(name))
      continue
    }
    goneFrom(id, name, had)
  }
}

function storeNotes () {
  if (!listTaken) return
  // damaged settings are left alone until a reset or a save has written
  serialize(async () => state.damaged && !mended ? undefined : setNoted({})).catch(storeNotesLater)
}

function storeNotesLater () {
  clearTimeout(madeRetry)
  madeRetry = setTimeout(storeNotes, 5000)
}

// one write, so an exit is never stored without the record of whose it is, or
// a first exit without the note that its row still has to be closed
/** @param {Record<string, unknown>} items @param {Record<string, KeptRecord>} [records] @param {string[]} [owed] rows to close, those in memory if not given */
async function setNoted (items, records = kept, owed) {
  const madeOn = [...made]
  const text = JSON.stringify(records)
  const all = { ...items }
  if (listTaken && String(madeOn) !== madeStored) all.madeOn = madeOn
  if (listTaken && text !== keptStored) all.kept = JSON.parse(text)
  if (all.kept) all.nameSalt = text === '{}' ? '' : nameSalt
  // before the first read storage can hold more than is known here
  const rows = owed || (listTaken ? [...toClose.keys()] : undefined)
  const rowsText = rows && rows.length ? JSON.stringify(rows) : ''
  if (rowsText && rowsText !== toCloseStored) all.toClose = rows
  if (Object.keys(all).length) await browser.storage.local.set(all)
  if (all.madeOn) madeStored = String(madeOn)
  if (all.kept) keptStored = text
  if (all.toClose) toCloseStored = rowsText
  if (!rows || rowsText || !toCloseStored) return
  await browser.storage.local.remove('toClose').then(() => {
    toCloseStored = ''
  }, storeNotesLater)
}

/** @param {string} id @returns {boolean} */
function usedNumber (id) {
  return removed.has(id) || made.has(id) || Boolean(kept[id])
}

// a used number can't be judged before the first read
/** @param {string} id @param {Record<string, any>} s @param {Record<string, unknown>} containers @returns {{ ok: false, code: string, error: string } | null} */
function tooEarly (id, s, containers) {
  if (listTaken) return null
  // the press may hash a name before the first read
  takeSalt(s)
  const used = marked(id, containers[id])
    || Object.hasOwn(providers.assignments(s.kept) || {}, id)
    || (!appStarted && providers.strings(s.madeOn).includes(id))
    || (made.has(id) && Object.hasOwn(containers, id))
  return used ? { ok: false, code: 'starting', error: fmt.STARTING.text } : null
}

// the record a choice leaves, none for a number never used before, null where
// the one there was for Force direct alone and goes with it
/** @param {string} id @param {unknown} name @param {unknown} entry what is stored for it @param {string} [host] the exit chosen, none for no exit @returns {KeptRecord | null | undefined} */
function answered (id, name, entry, host) {
  if (!removed.has(id) && !kept[id] && entry === undefined) {
    made.delete(id)
    madeNow.delete(id)
    storeNotes()
    return undefined
  }
  if (!usedNumber(id)) return undefined
  const hash = hashOf(name)
  called.set(id, hash)
  if (!removed.has(id) && !made.has(id) && kept[id].direct === 'only' && providers.isDirect(entry)) return null
  const had = marked(id, entry) ? undefined : providers.readContainer(entry)
  const was = kept[id] ? kept[id].was : []
  /** @type {KeptRecord} */
  const r = { ask: [], now: hash || null, was }
  if (host === undefined) r.bare = 'yes'
  r.was = had && had.host !== host ? providers.usedBefore(was, had.host) : was
  return r
}

/** @param {string} id @param {KeptRecord | null | undefined} r from answered() @returns {Record<string, KeptRecord>} */
function keptWith (id, r) {
  const records = { ...kept }
  if (r) records[id] = r
  else if (r === null) delete records[id]
  return records
}

// only after the record is stored
/** @param {string} id @param {KeptRecord | null} r */
function take (id, r) {
  if (r) {
    kept[id] = { ...r, now: called.get(id) || null }
    judged.add(id)
  } else {
    delete kept[id]
    called.delete(id)
    judged.delete(id)
  }
  storeNotes()
}

// Once the write is done. Waiting for the read would leave the container
// direct if that read fails, after its page was told it is not.
/** @param {string} id @param {boolean} [toExit] */
function leaveDirect (id, toExit = false) {
  const c = state.containers[id]
  if (!c || c.provider !== 'direct') return
  if (toExit) state.containers[id] = { ...NO_EXIT }
  else delete state.containers[id]
  updateBadgesFor(id)
}

// A row that had no exit and is given one stays blocked until connections it
// opened before are closed. A forced reload of a tab in that row closes them,
// at once and again once CLOSE_SETTLE_MS are over. Going past the gate, the
// later one says it was done. No proof, no opening.

/** @typedef {{ came: boolean, off: number }} ClosingTry its last reload was seen at the gate, and how often isolation was off since that was called */

/** @param {string} id @returns {ClosingStep} */
function holdForClosing (id) {
  dropStep(id)
  /** @type {ClosingStep} */
  const step = { word: 'closing', why: '', run: null, idle: true, stored: false, settled: false, last: false, proved: false, reading: false, url: '', tab: undefined, loads: new Map(), wait: 0, limit: 0 }
  toClose.set(id, step)
  return step
}

/** @param {string} id @param {ClosingStep} step */
function startClosing (id, step) {
  step.idle = false
  step.wait = setTimeout(() => {
    if (toClose.get(id) !== step) return
    step.settled = true
    if (!step.run) return
    if (step.tab === undefined) limitTry(id, step)
    else reloadHelper(id, step)
  }, CLOSE_SETTLE_MS)
  tryClosing(id, step)
}

/** @param {string} id @param {ClosingStep} step */
async function tryClosing (id, step) {
  /** @type {ClosingTry} */
  const run = { came: false, off: 0 }
  const failed = step.word === 'close-failed'
  Object.assign(step, { run, word: 'closing', why: '', last: false, tab: undefined, url: '' })
  step.loads.clear()
  if (step.settled) limitTry(id, step)
  if (failed) updateAllBadges()
  else updateBadgesFor(id)
  const on = () => step.run === run
  try {
    const seen = await isolated()
    neverCloses = neverCloses || seen
    if (!on()) return
    if (neverCloses) {
      closeFailed(id, step, neverCloses)
      return
    }
    let opened
    let at
    do {
      opened = windowsOpened
      at = await windowFor(id)
      if (!on()) return
    } while (!at && opened !== windowsOpened)
    if (!at) {
      endTry(step)
      step.why = 'window'
      updateBadgesFor(id)
      return
    }
    const url = `https://${UNROUTABLE_HOST}/${randomToken()}`
    step.url = url
    // Firefox asks about a connection to it before the tab is there
    helpers.add(url)
    if (!creating++) lostTabs.clear()
    let tab
    try {
      tab = await browser.tabs.create({ url, cookieStoreId: id, windowId: at.id, index: LAST_TAB, active: false })
    } finally {
      creating--
    }
    const lost = lostTabs.get(/** @type {number} */ (tab.id))
    const tabId = lost === 'taken' ? undefined : tab.id
    if (!on()) {
      closeTab(tabId)
      return
    }
    step.tab = tabId
    if (lost) closeFailed(id, step, 'failed')
    else reloadHelper(id, step)
  } catch (e) {
    log(`[bulkhead] ${id}: closing step failed:`, String(e))
    const off = CONTAINER_ID.test(id) && await browser.contextualIdentities.query({}).then(() => false, () => true)
    if (on()) closeFailed(id, step, off ? 'tabs-off' : 'failed')
  }
}

// with first-party isolation on, the reload is no proof
/** @returns {Promise<string>} */
async function isolated () {
  try {
    const { value } = await browser.privacy.websites.firstPartyIsolate.get({})
    return value === false ? '' : value === true ? 'isolation' : 'unread'
  } catch {
    return 'unread'
  }
}

/** @param {string} id @returns {Promise<browser.windows.Window | undefined>} */
async function windowFor (id) {
  const open = (await browser.windows.getAll()).filter(w => w.type === 'normal' && w.incognito === (id === 'firefox-private'))
  return open.find(w => w.focused) || open[0]
}

/** @param {string} id @param {ClosingStep} step */
function reloadHelper (id, step) {
  const { tab } = step
  const run = /** @type {ClosingTry} */ (step.run)
  const last = step.last = step.settled
  if (last) limitTry(id, step)
  browser.tabs.reload(/** @type {number} */ (tab), { bypassCache: true }).then(() => {
    if (last) openIfOff(id, step, run)
  }, () => {
    if (step.run === run) closeFailed(id, step, 'closed')
  })
}

// isolation can be switched on after the try began, so it is read again when
// the last reload is called and when that reload is at the gate
/** @param {string} id @param {ClosingStep} step @param {ClosingTry} run */
async function openIfOff (id, step, run) {
  const seen = await isolated()
  neverCloses = neverCloses || seen
  if (step.run !== run) return
  if (neverCloses) closeFailed(id, step, neverCloses)
  else if (++run.off === 2) closingDone(id, step)
}

/** @param {string} id @param {ClosingStep} step */
function closingDone (id, step) {
  step.proved = true
  endTry(step)
  if (!step.reading) letGoOf(id)
}

/** @param {string} id @param {ClosingStep} step */
function limitTry (id, step) {
  const { run } = step
  clearTimeout(step.limit)
  const limit = step.limit = setTimeout(() => {
    if (step.run === run && step.limit === limit) closeFailed(id, step, 'failed')
  }, CLOSE_TRY_MS)
}

/** @param {number | undefined} tabId */
function closeTab (tabId) {
  if (tabId !== undefined) browser.tabs.remove(tabId).catch(() => null)
}

/** @param {ClosingStep} step */
function endTry (step) {
  const { tab } = step
  step.run = null
  step.tab = undefined
  clearTimeout(step.limit)
  closeTab(tab)
}

/** @param {string} id @param {ClosingStep} step @param {string} why */
function closeFailed (id, step, why) {
  endTry(step)
  step.word = 'close-failed'
  step.why = why
  log(`[bulkhead] ${id}: closing step failed (${why}), still blocked`)
  updateAllBadges()
}

/** @param {string} id */
function dropStep (id) {
  const step = toClose.get(id)
  if (!step) return
  clearTimeout(step.wait)
  endTry(step)
  toClose.delete(id)
}

/** @param {string} id */
function letGoOf (id) {
  const was = rowFailing(id)
  dropStep(id)
  storeNotes()
  if (was !== rowFailing(id)) updateAllBadges()
  else updateBadgesFor(id)
}

/** @param {(step: ClosingStep) => boolean} test @returns {[string, ClosingStep] | undefined} */
function runningStep (test) {
  for (const [id, step] of toClose) if (step.run && test(step)) return [id, step]
}

// a load asked about again on its way is no newer, so it keeps its first note
/** @param {browser.proxy._OnRequestDetails} d */
function helperRouted (d) {
  if (d.type !== 'main_frame') return
  const at = runningStep(step => step.url === d.url)
  if (at && !at[1].loads.has(d.requestId)) at[1].loads.set(d.requestId, { tab: d.tabId, last: at[1].last })
}

// The first load of the tab does not count, since a reload can come before it.
// Of the later ones only the first asked about after the last reload does.
/** @param {{ url: string, type: string, tabId: number, requestId: string, cookieStoreId?: string, proxyInfo?: RouteInfo | null }} d */
function helperAtGate (d) {
  if (d.type !== 'main_frame') return
  const at = runningStep(step => step.url === d.url)
  if (!at) return
  const [id, step] = at
  const run = /** @type {ClosingTry} */ (step.run)
  if (d.tabId !== step.tab || !step.last || run.came) return
  const ofTab = [...step.loads].filter(([, load]) => load.tab === d.tabId)
  const n = ofTab.findIndex(([requestId]) => requestId === d.requestId)
  if (n === 0) {
    // the last reload may have done no more than load it, so none after it counts
    if (ofTab[0][1].last && ofTab.length === 1) step.last = false
    return
  }
  if (n > 0 && !ofTab[n][1].last) return
  const via = d.proxyInfo
  const kept = via && via.type === UNROUTABLE.type && via.host === UNROUTABLE.host && via.port === UNROUTABLE.port
  if (n < 0 || n !== ofTab.findIndex(([, load], i) => i > 0 && load.last) || d.cookieStoreId !== id || !kept) {
    closeFailed(id, step, 'failed')
    return
  }
  run.came = true
  openIfOff(id, step, run)
}

// whoever took the tab somewhere else keeps it
/** @param {number} tabId */
function helperTaken (tabId) {
  if (creating) lostTabs.set(tabId, 'taken')
  const at = tabId >= 0 ? runningStep(step => step.tab === tabId) : undefined
  if (!at) return
  at[1].tab = undefined
  closeFailed(at[0], at[1], 'failed')
}

// a reload only wakes an unloaded tab
/** @param {number} tabId */
function helperUnloaded (tabId) {
  if (creating && !lostTabs.has(tabId)) lostTabs.set(tabId, 'unloaded')
  const at = runningStep(step => step.tab === tabId)
  if (at) closeFailed(at[0], at[1], 'failed')
}

const TELL = Object.freeze({ ok: false, error: 'not told', code: 'tell' })

// What a press for an exit owes, null for nothing. Asked before anything is changed.
/** @param {string} id @param {unknown} told @param {unknown} stored toClose in storage @param {Record<string, unknown>} containers @returns {{ told: boolean, fresh: boolean, before: string[], rows: string[] } | null} */
function owes (id, told, stored, containers) {
  if (alwaysPrivate) return null
  const inForce = listTaken || toClose.has(id) ? !closesFirst(state, id) : usableProxy(providers.readContainer(containers[id]))
  if (inForce) return null
  const step = waitsForClose(state, id) ? toClose.get(id) : undefined
  const before = [...new Set([...(listTaken ? [] : rowsToClose(stored, containers)), ...toClose.keys()])]
  return { told: told === true || (step !== undefined && step.word === 'closing'), fresh: !step, before, rows: [...new Set([...before, id])] }
}

// in the turn the write is done
/** @param {string} id @param {{ told: boolean, fresh: boolean }} owed @param {unknown} told */
function closeBefore (id, owed, told) {
  const step = owed.fresh ? holdForClosing(id) : toClose.get(id)
  // opened during the write, on the exit it had
  if (!step) return
  step.reading = true
  if (owed.fresh) startClosing(id, step)
  else if (step.word === 'close-failed' && told === true) tryClosing(id, step)
}

// the read after a press is over, whatever came of it
/** @param {string} id */
function readOver (id) {
  const step = toClose.get(id)
  if (!step) return
  step.reading = false
  if (step.proved) letGoOf(id)
}

/** @param {string} id */
function closeAgain (id) {
  const step = waitsForClose(state, id) ? toClose.get(id) : undefined
  if (!step || step.run || step.proved) return
  if (step.idle) startClosing(id, step)
  else tryClosing(id, step)
}

// a list that cannot be read counts for every row with an exit
/** @param {unknown} raw @param {Record<string, unknown>} containers as stored @returns {string[]} */
function rowsToClose (raw, containers) {
  if (raw === undefined) return []
  if (Array.isArray(raw) && raw.every(id => assignable(id))) return raw
  return Object.keys(containers).filter(id => assignable(id) && !marked(id, containers[id]) && usableProxy(providers.readContainer(containers[id])))
}

/** @param {unknown} raw @param {Record<string, unknown>} containers as stored */
function takeToClose (raw, containers) {
  toCloseStored = raw === undefined ? '' : JSON.stringify(raw)
  // a restart of Firefox leaves nothing to close
  if (appStarted || alwaysPrivate) return
  for (const id of rowsToClose(raw, containers)) if (!toClose.has(id)) holdForClosing(id).stored = true
}

// in the turn a new list is in force. A blocked number keeps its place.
function readToClose () {
  for (const [id, step] of toClose) {
    step.reading = false
    if (removed.has(id)) continue
    const c = state.containers[id]
    if (step.proved || !c || c.provider === 'direct') letGoOf(id)
    else if (step.idle) startClosing(id, step)
    // a window can have opened while the number was blocked
    else if (step.why === 'window') closeAgain(id)
  }
}

// doesn't fire when only Bulkhead reloads
browser.runtime.onStartup.addListener(() => {
  appStarted = true
  for (const id of made) if (!madeNow.has(id)) made.delete(id)
  for (const [id, step] of toClose) if (step.stored) letGoOf(id)
  storeNotes()
})

// in the same turn Firefox reports it, since a request can come in before
// the read that follows
/** @param {string} id @param {ContainerConfig} [had] @returns {boolean} false when there is no room */
function markRemoved (id, had) {
  if (!removed.has(id)) {
    if (removed.size >= REMOVED_MAX) {
      log(`[bulkhead] ${id} was removed, and too many were before it: its exit stays`)
      return false
    }
    removed.add(id)
    log(`[bulkhead] ${id} was removed, blocked from here on`)
  }
  noteRemovedOn(id, had || state.containers[id])
  delete state.containers[id]
  torLogins.forget(id)
  seenFor.delete(id)
  updateAllBadges()
  return true
}

// Tor is never taken back, nor an exit for Force direct, and unread only stands until something is read
/** @param {string} id @param {ContainerConfig | undefined} had */
function noteRemovedOn (id, had) {
  const was = removedOn.get(id)
  if (was === 'tor' || (!had && was)) return
  if (had && had.provider === 'direct') {
    if (was !== 'exit') removedOn.set(id, 'direct')
    return
  }
  removedOn.set(id, !had ? 'unread' : had.provider === 'tor' ? 'tor' : 'exit')
}

async function lookReused () {
  const list = removed.size ? await browser.contextualIdentities.query({}).catch(() => null) : null
  if (removed.size && !Array.isArray(list)) return
  const next = new Set((Array.isArray(list) ? list : []).map(i => i && i.cookieStoreId).filter(id => removed.has(id)))
  if (String([...next]) === String([...reused])) return
  reused = next
  updateAllBadges()
  // an event may have come in since the answer, so ask once more
  retitle()
}

// a page can retitle nonstop, and each look asks Firefox for the whole list
const RETITLE_MS = 2000
const retitling = { busy: false, again: false }

// a container reset sends no event, so the list has to be asked
async function retitle () {
  retitling.again = retitling.busy
  if (retitling.busy) return
  retitling.busy = true
  const pause = new Promise(resolve => setTimeout(resolve, RETITLE_MS))
  await Promise.race([lookReused(), new Promise(resolve => setTimeout(resolve, LOOK_MS))]).catch(() => null)
  await pause
  retitling.busy = false
  if (retitling.again) retitle()
}

browser.contextualIdentities.onRemoved.addListener(({ contextualIdentity }) => {
  const id = contextualIdentity && contextualIdentity.cookieStoreId
  if (typeof id !== 'string' || !CONTAINER_ID.test(id)) return
  openable.delete(id)
  noteSeen(id, { name: undefined, twice: true })
  if (reused.delete(id)) updateAllBadges()
  if (!listTaken) early.push(['gone', id, contextualIdentity.name])
  else if (kept[id]) {
    goneFrom(id, contextualIdentity.name, state.containers[id] || heldExit.get(id))
    return
  }
  if (made.has(id)) {
    containerName(id).then(updateAllBadges)
    return
  }
  // before settings are read nobody knows whether it had an exit, and one
  // with none is not kept
  if ((!state.ready || Object.hasOwn(state.containers, id)) && !markRemoved(id)) return
  unassign(id, true, false, { early: !listTaken }).catch(() => null)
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
  // a page shows this, so without a token
  const asked = url.split('#')[0]
  if (!res.ok || !res.body) throw new Error(`${asked}: HTTP ${res.status}`)
  return (await readCapped(res, maxBytes, `${asked}: over ${maxBytes} bytes`)).json()
}

/** @returns {Promise<Record<string, any> | null>} the manual proxy in Firefox's own settings */
async function manualProxy () {
  try {
    const { value } = await browser.proxy.settings.get({})
    return value.proxyType === 'manual' ? value : null
  } catch {
    return null
  }
}

// The SOCKS proxy that Firefox's own settings hand names to. With one set
// Firefox refuses every dns.resolve.
/** @returns {Promise<{ at: string, dead: boolean } | null>} dead when it leads nowhere on purpose */
async function namesProxy () {
  const p = await manualProxy()
  return p && p.proxyDNS === true && p.socks ? { at: p.socks, dead: p.socks === DEAD_PROXY } : null
}

/** @returns {Promise<string>} why the server list did not come, empty when Firefox's own proxy is not known to be the reason */
async function whyNoList () {
  // the row our own requests are labelled with, whose exit goes ahead of Firefox's proxy
  const own = alwaysPrivate ? 'firefox-private' : 'firefox-default'
  if (!state.ready || configOf(state, own) || waitsForClose(state, own)) return ''
  const p = await manualProxy()
  // Firefox ignores a field with no host or no port, and a port left behind reads as ":8080"
  const [ssl, socks] = [p?.ssl, p?.socks].map(at => typeof at === 'string' && /[^:].*:\d+$/.test(at))
  if (!p || (!ssl && !socks)) return ''
  // https goes to ssl first, and is not sent past that one
  if (!ssl && p.socks === DEAD_PROXY && p.socksVersion === 5 && p.proxyDNS === true) return ''
  return 'Could not load the Mullvad server list. Firefox\'s own proxy settings send it through a proxy. If that proxy is meant to lead nowhere, make it SOCKS v5 at 127.0.0.1 port 9, with Proxy DNS ticked.'
}

// The setting can't show a proxy that another extension puts on our requests,
// so the gate reads it off one that it always stops.
/** @param {string} url @returns {Promise<boolean>} */
async function leadsNowhere (url) {
  const names = await namesProxy()
  if (!names || !names.dead) return false
  const trial = `${url}#${randomToken()}`
  trials.set(trial, null)
  await fetch(trial, { cache: 'no-store', credentials: 'omit', referrer: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(2000) }).catch(() => null)
  const via = trials.get(trial)
  trials.delete(trial)
  return via != null && via.type === 'socks' && `${via.host}:${via.port}` === DEAD_PROXY
}

// Only for a user who is choosing a server, never from a timer.
/** @param {string} url @param {number} timeoutMs @returns {Promise<unknown>} */
async function askMullvad (url, timeoutMs) {
  if (!await leadsNowhere(url)) return fetchJson(url, timeoutMs, RELAYS_MAX_BYTES)
  const token = issueCheck({ kind: 'look', url })
  try {
    return await fetchJson(`${url}#${PROBE_MARKER}=${token}`, 8000, RELAYS_MAX_BYTES)
  } finally {
    releaseCheck(token)
  }
}

/** @param {Response} res @param {number} maxBytes @param {string} tooLong @returns {Promise<Response>} */
async function readCapped (res, maxBytes, tooLong) {
  if (!res.body) return new Response('')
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
      throw new Error(tooLong)
    }
    chunks.push(value)
  }
  return new Response(new Blob(chunks))
}

/** @param {boolean} force @param {boolean} [wait] wait for the status messages too @param {boolean} [own] no page asked for it @param {boolean} [choosing] @returns {Promise<typeof relayMemo>} */
async function refreshRelays (force, wait = false, own = false, choosing = false) {
  if (!force && !listStale()) return relayMemo

  let relays
  try {
    relays = relaylib.adaptPublic(await (choosing ? askMullvad(PUBLIC_RELAYS_URL, 20000) : fetchJson(PUBLIC_RELAYS_URL, 20000, RELAYS_MAX_BYTES)))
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
    // nothing is stored while the assignments cannot be read, a cache included
    if (!state.damaged) await browser.storage.local.set({ relayCache: { ts: relayMemo.ts, relays } })
  } catch (e) {
    log('[bulkhead] could not cache the relay list:', e instanceof Error ? e.message : String(e))
  }
  log(`[bulkhead] relay list: ${relays.length} servers`)
  checkAssignedOffline()
  // random delay so this can't be lined up with a relay check
  if (wait) await refreshNotices()
  else {
    setTimeout(() => {
      // the last container may have left Mullvad since
      if (!own || onMullvad()) refreshNotices()
    }, Math.random() * PROBE_SPREAD_MS)
  }
  return relayMemo
}

async function refreshNotices () {
  // would only get blocked, next try can ask again
  const def = state.containers['firefox-default']
  if (!state.ready || (def && !exitState(def).open)) return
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
  if (unjudged()) await readBack()
  if (installOpened) {
    installOpened = false
    return
  }
  // restored tab at browser start, don't fire with the startup checks
  if (performance.now() < PROBE_SPREAD_MS) await new Promise(resolve => setTimeout(resolve, Math.random() * PROBE_SPREAD_MS))
  if (!noticesAsked && onMullvad()) await refreshNotices()
}

// A relay failing may mean a retired server, which the daily refresh alone
// would report a day late. The hourly cap guards the drop, where every
// container fails at once and the attempt mostly cannot get out; a recovery
// is when it can, so that signal only needs the list to be stale. With the
// default context unmanaged the list is fetched bare from the user's own
// address: the request the daily refresh already makes, now timed to the drop.
/** @param {boolean} recovering */
function refreshRelaysOnFailure (recovering) {
  if (!onMullvad()) return
  const now = Date.now()
  if (now - relayMemo.ts < RELAY_RECHECK_MS) return
  if (!recovering && now - relayRecheckAt < RELAY_RECHECK_MS) return
  relayRecheckAt = now
  refreshRelays(true, false, true).catch(() => null)
}

// by the provider stored with each exit in force, never by its names
/** @returns {boolean} */
function onMullvad () {
  return Object.values(state.containers).some(c => Boolean(c) && c.provider === 'mullvad' && usableProxy(c))
}

/** @returns {boolean} */
function listStale () {
  const age = Date.now() - relayMemo.ts
  // dated ahead of the clock, it would never go stale
  return !relayMemo.relays.length || age >= RELAY_TTL_MS || age < 0
}

/** @returns {boolean} */
function listDue () {
  return onMullvad() && listStale()
}

async function refreshWhenDue () {
  await cacheRead
  if (!listDue()) return
  // random delay so this can't be lined up with a relay check
  setTimeout(() => {
    const def = state.containers['firefox-default']
    // would only get blocked, the slow alarm asks again
    if (!listDue() || (def && !exitState(def).open)) return
    const now = Date.now()
    // an hour after its own last try, and after the one a failing server made
    if ([relayRecheckAt, relayTriedAt].some(at => now >= at && now - at < RELAY_RECHECK_MS)) return
    relayTriedAt = now
    refreshRelays(false, false, true).catch(e => log('[bulkhead] relay refresh failed:', String(e)))
  }, Math.random() * PROBE_SPREAD_MS)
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
    // one notice per server, about a container that still exists if there is one
    const on = offline.filter(x => x.host === o.host).map(x => x.cookieStoreId)
    const here = await Promise.all(on.map(listed))
    const live = on.find((_, i) => here[i])
    const gone = live === undefined
    const what = `The server set for ${gone ? 'a deleted container' : `"${fmt.shown(await containerName(live))}"`} is ${o.listed ? 'out of service' : 'no longer listed'}.`
    // Absent from the list is not the same as dead: the probe keeps judging
    // the server, and traffic follows its verdict either way.
    browser.notifications.create(`bulkhead-offline-${o.host}`, {
      type: 'basic',
      title: o.listed ? `${o.host} is out of service` : `${o.host} has left Mullvad's server list`,
      message: gone
        ? `${what} Remove its exit in Bulkhead's settings.`
        : o.listed
          ? `${what} Pick another in Bulkhead's settings.`
          : `${what} It keeps working while it answers and is blocked if it stops; pick another in Bulkhead's settings when you can.`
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
  if (typeof id !== 'string') return false
  return id === 'firefox-default'
    || id === 'firefox-private'
    || id.startsWith('firefox-container-')
}

// An exit given to a container Firefox does not list would hold WebRTC and
// prefetching for one that is gone. Where Firefox won't say, the id is taken.
/** @param {string} id @returns {Promise<boolean>} */
async function listed (id) {
  if (id === 'firefox-default' || id === 'firefox-private') return true
  try {
    return (await browser.contextualIdentities.query({})).some(i => i.cookieStoreId === id)
  } catch {
    return true
  }
}

/** @param {string} cookieStoreId @param {string} host @param {unknown} [shown] the name the page showed @param {unknown} [told] true once the page has said that a first exit opens a tab @returns {Promise<{ ok: boolean, error?: string, code?: string }>} */
async function assign (cookieStoreId, host, shown, told) {
  const closed = usedNumber(cookieStoreId)
  // listed() answers yes when Firefox won't say, too lax for a used number
  const here = assignable(cookieStoreId) && typeof host === 'string' && await (closed ? firefoxLists : listed)(cookieStoreId)
  if (here === null) return unsaid()
  if (here && closed && shown !== undefined && !sameName(here, shown)) return otherName(cookieStoreId, here)
  if (!here) {
    const gone = typeof cookieStoreId === 'string' && cookieStoreId.startsWith('firefox-container-') && typeof host === 'string'
    return gone ? { ok: false, error: 'bad assignment', code: 'gone' } : { ok: false, error: 'bad assignment' }
  }

  const since = closed ? watch(cookieStoreId) : undefined

  /** @type {ContainerConfig} */
  let config
  let note = ''
  if (host === MULLVAD_DIRECT.host) {
    config = {
      provider: 'mullvad',
      ip: MULLVAD_DIRECT.ip,
      port: MULLVAD_DIRECT.port,
      host: MULLVAD_DIRECT.host,
      socksHost: '',
      city: '',
      country: '',
      cc: ''
    }
  } else if (host.startsWith('tor:')) {
    return assignTor(cookieStoreId, host, shown, told, since)
  } else if (host.startsWith('custom:')) {
    const s = await browser.storage.local.get('customExits')
    const exit = storedExits(s.customExits).find(e => `custom:${e.id}` === host)
    if (!exit) return { ok: false, error: 'That custom exit no longer exists.' }
    config = customConfig(exit)
  } else {
    let memo
    try {
      memo = await refreshRelays(false, false, false, true)
    } catch (e) {
      return { ok: false, error: `Could not load the server list: ${(e instanceof Error ? e.message : String(e)).replace(/\.+$/, '')}.` }
    }
    const relay = relaylib.findRelay(memo.relays, host)
    if (!relay) return { ok: false, error: `Unknown server ${host}.` }

    // Resolve once here, at assignment time, and store the literal address.
    // Resolving the hostname per request would tell the DNS resolver which
    // exit every container uses -- re-correlating what this separates.
    // disable_trr keeps that one lookup off DoH, which would otherwise send
    // the chosen exit's name to a third-party resolver over the main
    // connection, before any of this extension's checks can run.
    /** @type {string[]} */
    let answered = []
    try {
      answered = (await browser.dns.resolve(relay.socksName, ['disable_trr', 'bypass_cache'])).addresses || []
    } catch {}
    const names = answered.length ? null : await namesProxy()
    if (names) {
      // the whole list, so Mullvad isn't told which server it is for
      const ip = names.dead ? relaylib.socksAddress(await askMullvad(SOCKS_LIST_URL, 8000).catch(() => null), relay.socksName) : ''
      if (!ip) {
        const why = names.dead
          ? 'stop the lookup, and Bulkhead could not get the address from Mullvad either. Try again. If it still fails, check that network.trr.mode is 5, or choose another server.'
          : `send name lookups to the SOCKS proxy at ${providers.clip(names.at, VIA_MAX)}, so Firefox refuses this one. If that proxy is meant to lead nowhere, set it to 127.0.0.1 port 9. Bulkhead then gets the address from Mullvad with no proxy.`
        return { ok: false, error: `Could not look up ${relay.socksName}. Firefox's own proxy settings ${why}` }
      }
      answered = [ip]
      note = 'This exit stays blocked until its check passes, which needs the Mullvad app connected.'
    }
    if (!answered.length) {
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
    const ip = answered.find(a => relaylib.isTunnelAddress(a))
    if (!ip) {
      // An answer outside the tunnel's own range means the query escaped it;
      // routing there would be the exact leak this extension exists to stop.
      await checkDoh()
      return {
        ok: false,
        error: state.dohActive
          ? `The lookup for ${relay.socksName} was answered from outside the tunnel, so this server was refused. DNS-over-HTTPS is on. Set network.trr.mode to 5 (the setup card in Settings walks through it), then try again.`
          : `The lookup for ${relay.socksName} was answered from outside the tunnel, so this server was refused. Check the Mullvad app is connected.`
      }
    }

    config = {
      provider: 'mullvad',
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

  const out = await serialize(async () => {
    const s = await browser.storage.local.get(['containers', 'recents', 'madeOn', 'kept', 'nameSalt', 'toClose'])
    const containers = storedAssignments(s.containers)
    if (!containers) return refusedDamaged()
    const unread = tooEarly(cookieStoreId, s, containers)
    if (unread) return unread
    if (usedNumber(cookieStoreId) && !since) return NOT_THERE
    const owed = owes(cookieStoreId, told, s.toClose, containers)
    if (owed && !owed.told) return TELL
    /** @type {KeptRecord | null | undefined} */
    let record
    if (since) {
      const { here, name, no } = await lookAgain(cookieStoreId, shown, since)
      if (no || !here) return no || NOT_THERE
      if (typeof name !== 'string') return unsaid()
      record = answered(cookieStoreId, name, containers[cookieStoreId], config.host)
    }
    const was = { ...containers }
    containers[cookieStoreId] = config
    const recents = providers.strings(s.recents)
    // Quick picks are drawn from the relay list, so anything that is not a
    // relay would be recorded and then silently dropped at render -- costing
    // a real server its place in a list of six.
    const listed = config.provider === 'mullvad' && config.host !== MULLVAD_DIRECT.host
    await setNoted({
      containers,
      recents: listed ? [config.host, ...recents.filter(h => h !== config.host)].slice(0, 6) : recents
    }, keptWith(cookieStoreId, record), owed ? owed.rows : undefined)
    leaveDirect(cookieStoreId, true)
    if (since && openable.get(cookieStoreId) !== since) {
      await setNoted({ containers: was, recents }, kept, owed ? owed.before : undefined)
      return NOT_THERE
    }
    if (record !== undefined) take(cookieStoreId, record)
    if (closed) reopen(cookieStoreId)
    if (owed) closeBefore(cookieStoreId, owed, told)
    return { ok: true }
  })
  if (!out.ok) return out
  const said = await inForce(out, cookieStoreId)
  readOver(cookieStoreId)
  return said.ok && note ? { ...said, note } : said
}

// A page asks how things stand as soon as its change is answered, so the
// answer waits for the read. Outside the queue, since hydrate waits in it.
/** @returns {Promise<boolean>} */
function readBack () {
  return hydrate().then(() => true, () => false)
}

// a change the read found damaged is in force nowhere, and the page is told so
/**
 * @template {{ ok: boolean }} T
 * @param {T} out
 * @param {string} [given]
 * @returns {Promise<T | ReturnType<typeof refusedDamaged>>}
 */
async function inForce (out, given) {
  const read = await readBack()
  if (state.damaged) return refusedDamaged()
  if (!read && given !== undefined) holdShut(given)
  return out
}

const NOT_THERE = Object.freeze({ ok: false, error: 'bad assignment', code: 'gone' })

// its exit is stored but not read yet, so unheld it would go direct
/** @param {string} id */
function reopen (id) {
  unblock(id)
  letGo.delete(id)
  holdShut(id)
}

/** @param {string} id */
function unblock (id) {
  removed.delete(id)
  reused.delete(id)
  onHold.delete(id)
  heldExit.delete(id)
}

// A container given its first exit is in nobody's list until that is read,
// and would go on direct after its page was told it has one.
/** @param {string} id */
function holdShut (id) {
  if (Object.hasOwn(state.containers, id) || removed.has(id)) return
  state.containers[id] = { ...NO_EXIT }
  log(`[bulkhead] ${id}: its exit is stored and not read yet, blocked until it is`)
  updateBadgesFor(id)
}

const TOR_OFF = 'Tor is switched off in Settings.'
const PORT_GONE = 'That port is no longer in the list. It may have been removed in another tab.'
const WEBRTC_HELD = 'Another extension or a policy controls WebRTC here, so Bulkhead cannot block calls for Tor. Switch that off first.'
const PREFETCH_HELD = 'Another extension or a policy keeps prefetching on here, so Bulkhead cannot switch it off for Tor. Switch that off first.'

// Tor carries no UDP, so a call from such a container would leave beside it.
// The WebRTC policy has to be in force before the container routes anything,
// and where something else holds it the container is not put on Tor.
/** @param {string} cookieStoreId @param {string} host @param {unknown} shown @param {unknown} told @param {object} [since] only for a closed id @returns {Promise<{ ok: boolean, error?: string, code?: string }>} */
async function assignTor (cookieStoreId, host, shown, told, since) {
  /** @type {Promise<boolean> | undefined} */
  let read
  // read inside the queue, so "Offer Tor" going off in another page can't race this
  const out = await serialize(async () => {
    const s = await browser.storage.local.get(['containers', 'torPorts', 'torEnabled', 'limitWebRTC', 'torNoticeDone', 'madeOn', 'kept', 'nameSalt', 'toClose'])
    const containers = storedAssignments(s.containers)
    if (!containers) return refusedDamaged()
    const unread = tooEarly(cookieStoreId, s, containers)
    if (unread) return unread
    if (usedNumber(cookieStoreId) && !since) return NOT_THERE
    const owed = owes(cookieStoreId, told, s.toClose, containers)
    if (owed && !owed.told) return TELL
    if (s.torEnabled === false) return { ok: false, error: TOR_OFF }
    const port = providers.torPorts(s.torPorts).find(p => `tor:${p.id}` === host)
    if (!port) return { ok: false, error: PORT_GONE }
    const config = providers.torConfig(port)
    if (!usableProxy(config)) return { ok: false, error: 'Refused an unroutable proxy configuration.' }

    let stored = false
    torHold++
    try {
      await Promise.all([syncWebRTC(), syncPrefetch()])
      // read again after both, as the gate will
      const now = await readLocks()
      /** @type {unknown} */
      let name
      if (since) {
        const look = await lookAgain(cookieStoreId, shown, since)
        if (look.no || !look.here) return look.no || NOT_THERE
        if (typeof look.name !== 'string') return unsaid()
        name = look.name
      }
      if (!now || locks.webrtc !== true) return { ok: false, error: WEBRTC_HELD }
      if (locks.prefetch !== true) return { ok: false, error: PREFETCH_HELD }
      const record = since ? answered(cookieStoreId, name, containers[cookieStoreId], config.host) : undefined
      const was = { ...containers }
      containers[cookieStoreId] = config
      await setNoted({ containers, limitWebRTC: true, torNoticeDone: true }, keptWith(cookieStoreId, record), owed ? owed.rows : undefined)
      leaveDirect(cookieStoreId, true)
      if (since && openable.get(cookieStoreId) !== since) {
        await setNoted({ containers: was, limitWebRTC: s.limitWebRTC !== false, torNoticeDone: s.torNoticeDone === true }, kept, owed ? owed.before : undefined)
        return NOT_THERE
      }
      stored = true
      if (record !== undefined) take(cookieStoreId, record)
      if (since) reopen(cookieStoreId)
      if (owed) closeBefore(cookieStoreId, owed, told)
      return { ok: true }
    } finally {
      const release = () => {
        torHold--
        syncWebRTC()
        syncPrefetch()
      }
      if (stored) {
        read = hydrate().then(() => {
          release()
          return true
        }, () => {
          afterRead.push(release)
          return false
        })
      } else {
        release()
      }
    }
  })
  const took = await read
  if (!out.ok) return out
  if (!state.damaged && took === false) holdShut(cookieStoreId)
  readOver(cookieStoreId)
  return state.damaged ? refusedDamaged() : out
}

// An empty map written over what could not be read would turn "everything
// blocked" into "everything direct", so a writer that gets nothing here
// writes nothing.
/** @param {unknown} raw @returns {Record<string, any> | undefined} */
function storedAssignments (raw) {
  const map = lost(raw) ? undefined : providers.assignments(raw)
  if (!map) damagedBy(raw)
  return state.damaged ? undefined : map
}

/** @param {unknown} raw @returns {CustomExit[]} */
function storedExits (raw) {
  return /** @type {CustomExit[]} */ (/** @type {unknown} */ (providers.records(raw)))
}

// A stored list that is no list reads as empty, so whatever was on it is
// blocked. Only what the user adds starts the list again.
/** @param {unknown} raw @param {'custom exits' | 'Tor ports'} what @returns {{ ok: false, error: string } | null} */
function unreadList (raw, what) {
  if (raw === undefined || Array.isArray(raw)) return null
  return { ok: false, error: `Nothing was changed. Bulkhead cannot read its saved list of ${what}, and a change would replace the whole list.` }
}

/** @param {Record<string, any>} containers @param {string} host @returns {string[]} */
function onHost (containers, host) {
  return Object.keys(containers).filter(cid => containers[cid] && containers[cid].host === host && !marked(cid, containers[cid]))
}

/** @param {unknown} stored @returns {string[]} */
function onTor (stored) {
  const r = stored && typeof stored === 'object' ? /** @type {Record<string, unknown>} */ (stored) : {}
  return Object.keys(r).filter((id) => {
    const c = providers.readContainer(r[id])
    return Boolean(c) && /** @type {ContainerConfig} */ (c).provider === 'tor' && !marked(id, r[id])
  })
}

/** @param {string[]} ids @param {'exit' | 'port' | 'tor'} what @returns {Promise<string>} */
async function refusal (ids, what) {
  const here = await Promise.all(ids.map(listed))
  const live = ids.filter((_, i) => here[i])
  const blocked = live.filter(id => onHold.has(id))
  if (blocked.length) return fmt.storedWords((await Promise.all(blocked.map(containerName))).map(fmt.shown), what)
  const named = await Promise.all(live.map(containerName))
  return fmt.inUseWords(named.map(fmt.shown), ids.length - live.length, what, removed.size >= REMOVED_MAX, ids.some(id => onHold.has(id)))
}

/** @param {unknown} rawPort @param {unknown} rawLabel @param {unknown} rawCheck @returns {Promise<{ ok: boolean, error?: string, id?: string }>} */
async function addTorPort (rawPort, rawLabel, rawCheck) {
  const port = typeof rawPort === 'number' ? rawPort : NaN
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'Enter a port between 1 and 65535.' }
  // no default, the form says who checks the port, and it has no address box
  const check = rawCheck
  if (!providers.offers('tor', check) || check === 'own') return { ok: false, error: 'bad check' }
  const label = (typeof rawLabel === 'string' && rawLabel.trim().slice(0, 60)) || `port ${port}`
  const out = await serialize(async () => {
    const s = await browser.storage.local.get('torPorts')
    const ports = providers.torPorts(s.torPorts)
    if (ports.some(p => p.port === port)) return { ok: false, error: `Port ${port} is already in the list.` }
    const id = randomToken().slice(0, 12)
    const next = providers.torPorts([...providers.storedTorPorts(ports), { id, port, label, check }])
    if (!next.some(p => p.id === id && p.port === port && p.check === check)) return { ok: false, error: 'bad port' }
    await browser.storage.local.set({ torPorts: providers.storedTorPorts(next) })
    return { ok: true, id }
  })
  return out.ok ? inForce(out) : out
}

/** @param {unknown} id @returns {Promise<{ ok: boolean, error?: string }>} */
async function removeTorPort (id) {
  return serialize(async () => {
    const s = await browser.storage.local.get(['torPorts', 'containers'])
    const ports = providers.torPorts(s.torPorts)
    const port = ports.find(p => p.id === id)
    // the two built-in ports stay
    if (!port || !port.user) return (!port && unreadList(s.torPorts, 'Tor ports')) || { ok: false, error: port ? 'bad port' : PORT_GONE }
    const containers = storedAssignments(s.containers)
    if (!containers) return refusedDamaged()
    const using = onHost(containers, `tor:${port.id}`)
    if (using.length) return { ok: false, error: await refusal(using, 'port') }
    await browser.storage.local.set({ torPorts: providers.storedTorPorts(ports.filter(p => p !== port)) })
    return { ok: true }
  })
}

/** @param {boolean} on @returns {Promise<{ ok: boolean, error?: string }>} */
async function setTorEnabled (on) {
  const out = await serialize(async () => {
    if (!on) {
      const containers = storedAssignments((await browser.storage.local.get('containers')).containers)
      if (!containers) return refusedDamaged()
      const held = onTor(containers)
      if (held.length) return { ok: false, error: await refusal(held, 'tor') }
    }
    await browser.storage.local.set({ torEnabled: on })
    return { ok: true }
  })
  return out.ok ? inForce(out) : out
}

const FLAGS = ['torNoticeDone', 'torAboutFolded', 'cookieNoteOff']

// No tunnel-range gate here on purpose: that rule is a property of Mullvad's
// SOCKS names, which only answer inside the tunnel. A custom exit lives
// wherever the user says it does; the killswitch treats it exactly the same
// afterwards -- unverified until probed, blocked while down.
/** @param {CustomExit} e @returns {ContainerConfig} */
function customConfig (e) {
  /** @type {ContainerConfig} */
  const c = {
    provider: 'custom',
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
  // a copy, hydrate goes by the exit's own record
  return Object.assign(c, customConfigCheck(e))
}

/** @param {CustomExit} e @returns {{ check: CheckId | undefined, own?: OwnCheck }} */
function customConfigCheck (e) {
  const { check, own } = providers.resolveCheck({ provider: 'custom', ip: '', port: 0, host: `custom:${e.id}`, socksHost: '', city: '', country: '', cc: '', check: e.check }, [e], undefined)
  return own ? { check, own } : { check }
}

const REFUSED_ADDRESS = {
  scheme: 'Use an address that starts with https:// and has no username in it.',
  i2p: 'Tor cannot open .i2p addresses.',
  name: 'This is not a full .i2p or .onion address. An onion address has 56 characters before .onion.',
  local: 'Use an address that is not on this computer. A check there would not go through the exit.',
  long: 'Use an address of at most 300 characters.'
}

/** @param {unknown} raw @param {string} provider @returns {{ own: OwnCheck, error?: undefined } | { own?: undefined, error: string, field?: string, code?: string }} */
function readOwnCheck (raw, provider) {
  const r = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {}
  const parsed = providers.parseCheckUrl(r.url, provider)
  if (parsed.error) return { error: REFUSED_ADDRESS[parsed.error], field: 'url', code: parsed.error }
  if ((r.rule === 'ip' || r.rule === 'json') && parsed.url.startsWith('http:') && providers.hiddenNet(parsed.url)) return { error: 'With http://, choose "Any 2xx answer".', field: 'rule' }
  const field = typeof r.field === 'string' ? r.field.trim() : ''
  if (r.rule === 'json' && !field) return { error: 'Enter the field name.', field: 'field' }
  // read as a stored one is, so nothing is saved that would not be used
  const own = providers.readOwn({ url: parsed.url, rule: r.rule, field }, provider)
  return own ? { own } : { error: 'bad check' }
}

/** @param {{ error: string, field?: string, code?: string }} out @returns {{ ok: false, error: string, field?: string, code?: string }} */
function refusedOwn (out) {
  /** @type {{ ok: false, error: string, field?: string, code?: string }} */
  const reply = { ok: false, error: out.error }
  if (out.field) reply.field = out.field
  if (out.code) reply.code = out.code
  return reply
}

const LOGIN_MAX_BYTES = 255
const HALF_PAIR = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const LOGIN_REFUSED = {
  long: 'is too long. SOCKS takes at most 255 bytes, and a letter outside the basic alphabet counts for two or more.',
  broken: 'has a character that is not complete, such as half of an emoji. Type it again.'
}

// SOCKS5 carries at most 255 bytes of each, and Firefox sends nothing at
// all for a longer login. Half a surrogate pair is sent as another character.
/** @param {string} text @returns {'' | 'long' | 'broken'} */
function loginProblem (text) {
  if (HALF_PAIR.test(text)) return 'broken'
  return new TextEncoder().encode(text).length > LOGIN_MAX_BYTES ? 'long' : ''
}

/** @param {Record<string, unknown>} raw @returns {Promise<{ ok: boolean, error?: string, field?: string, code?: string, id?: string }>} */
async function saveCustomExit (raw) {
  // Only this extension's own pages can reach the RPC, so these are a shape
  // guarantee rather than a boundary -- but the label rides every getState
  // response and the badge title, so it does not get to be unbounded.
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 60) : ''
  const host = typeof raw.host === 'string' ? raw.host.trim().slice(0, 255) : ''
  const port = typeof raw.port === 'number' ? raw.port : NaN
  // never cut, a cut login is another login
  const username = typeof raw.username === 'string' ? raw.username : ''
  const password = typeof raw.password === 'string' ? raw.password : ''
  if (!host || /[\s/]/.test(host)) return { ok: false, error: 'A custom exit needs a host: an IP address or a name, nothing else.', field: 'host' }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'Port must be a number from 1 to 65535.', field: 'port' }
  // SOCKS5 has no password-only mode, so storing one would be a setting that
  // silently does nothing -- and a server that wanted it would refuse.
  if (password && !username) return { ok: false, error: 'A password needs a username too.', field: 'user' }
  for (const [text, field, what] of [[username, 'user', 'username'], [password, 'pass', 'password']]) {
    const code = loginProblem(text)
    if (code) return { ok: false, error: `The ${what} ${LOGIN_REFUSED[code]}`, field, code }
  }

  return serialize(async () => {
    const s = await browser.storage.local.get(['customExits', 'containers'])
    const containers = storedAssignments(s.containers)
    if (!containers) return refusedDamaged()
    // an edit has no entry to change in a list that cannot be read
    const unread = typeof raw.id === 'string' && raw.id ? unreadList(s.customExits, 'custom exits') : null
    if (unread) return unread
    const exits = storedExits(s.customExits)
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
      return { ok: false, error: 'The username changed, so the password has to be entered again.', field: 'pass' }
    }
    const kept = prev && !password && username ? prev.password : password
    /** @type {CustomExit} */
    const exit = { id, label: label || host, host, port, username, password: username ? kept : '' }
    if (prev) {
      // The edit form has no say in who checks an exit, so an edit keeps what it
      // has. One saved before there was a choice has none and reads as Mullvad.
      if (Object.hasOwn(prev, 'check')) exit.check = prev.check
      if (prev.own) exit.own = prev.own
    } else {
      if (!providers.offers('custom', raw.check)) return { ok: false, error: 'Choose who checks this exit. "No checks" is one of the choices.', field: 'check' }
      exit.check = /** @type {CheckId} */ (raw.check)
      if (exit.check === 'own') {
        const out = readOwnCheck(raw.own, 'custom')
        if (!out.own) return refusedOwn(out)
        exit.own = out.own
      }
    }
    const next = prev ? exits.map(e => e.id === id ? exit : e) : [...exits, exit]

    // Assignments freeze the exit's address at assign time, the same way
    // relay assignments do -- so an edit has to be pushed into every
    // container pointing at this exit. hydrate() then re-probes the ones
    // whose address or credentials actually changed.
    for (const cid of onHost(containers, `custom:${id}`)) containers[cid] = customConfig(exit)
    await browser.storage.local.set({ customExits: next, containers })
    return { ok: true, id }
  })
}

// written to the record and to every container on it in one go, so the two
// never disagree on disk
/** @param {unknown} target @param {unknown} check @param {unknown} rawOwn @returns {Promise<{ ok: boolean, error?: string, field?: string, code?: string }>} */
async function setCheck (target, check, rawOwn) {
  if (typeof target !== 'string') return { ok: false, error: 'bad check' }
  const provider = target.startsWith('custom:') ? 'custom' : target.startsWith('tor:') ? 'tor' : ''
  if (!providers.offers(provider, check)) return { ok: false, error: 'bad check' }
  const chosen = /** @type {CheckId} */ (check)
  /** @type {OwnCheck | undefined} */
  let own
  if (chosen === 'own') {
    const out = readOwnCheck(rawOwn, provider)
    if (!out.own) return refusedOwn(out)
    own = out.own
  }

  return serialize(async () => {
    const s = await browser.storage.local.get(['customExits', 'torPorts', 'containers'])
    const containers = storedAssignments(s.containers)
    if (!containers) return refusedDamaged()
    const on = onHost(containers, target)
    if (provider === 'custom') {
      const unread = unreadList(s.customExits, 'custom exits')
      if (unread) return unread
      const exits = storedExits(s.customExits)
      const prev = exits.find(e => `custom:${e.id}` === target)
      if (!prev) return { ok: false, error: 'That exit no longer exists. It may have been deleted in another tab.' }
      /** @type {CustomExit} */
      const exit = { ...prev, check: chosen }
      if (own) exit.own = own
      else delete exit.own
      for (const cid of on) containers[cid] = customConfig(exit)
      await browser.storage.local.set({ customExits: exits.map(e => e === prev ? exit : e), containers })
      return { ok: true }
    }
    const ports = providers.torPorts(s.torPorts)
    // of a list that cannot be read only the two built-in ports are left to name
    if (!ports.some(p => `tor:${p.id}` === target)) return unreadList(s.torPorts, 'Tor ports') || { ok: false, error: PORT_GONE }
    const torPorts = providers.storedTorPorts(ports.map(p => `tor:${p.id}` === target ? { ...p, check: chosen, own } : p))
    for (const cid of on) {
      if (containers[cid].provider !== 'tor') continue
      containers[cid] = { ...containers[cid], check: chosen }
      if (own) containers[cid].own = own
      else delete containers[cid].own
    }
    await browser.storage.local.set({ torPorts, containers })
    return { ok: true }
  })
}

/** @param {unknown} id @param {unknown} [tabId] @returns {Promise<void>} */
async function checkNow (id, tabId) {
  if (typeof id !== 'string' || !Object.hasOwn(state.containers, id)) return
  const c = state.containers[id]
  if (unasked(c)) {
    // nobody to ask, so Try again sets it back to unchecked
    pageFails.delete(id)
    if (c.health === 'pagesfail') markHealth(id, 'unchecked', '')
    return
  }
  if (c.provider !== 'tor') {
    await probe(id, { asked: true })
    return
  }
  if (!usableProxy(c)) return
  // the port first, since nothing listening is the answer by itself
  const key = relaylib.configKey(c)
  const found = await look(c.port, true)
  const now = state.containers[id]
  if (found === undefined || found === false || relaylib.configKey(now) !== key) return
  await probe(id, { asked: true, site: await siteOfTab(tabId, id), tab: /** @type {number} */ (tabId) })
}

/** @param {unknown} tabId @param {string} id @returns {Promise<string>} */
async function siteOfTab (tabId, id) {
  if (state.torPerSite !== true || typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) return ''
  try {
    const tab = await browser.tabs.get(tabId)
    if (tab.cookieStoreId !== id) return ''
    return providers.pageSite(tab.url, BLOCKED_PAGE)
  } catch {
    return ''
  }
}

// a verdict is about the port and who checks it, so a new circuit does not undo one
/** @param {unknown} id @param {unknown} [tabId] @returns {Promise<{ ok: boolean, error?: string }>} */
async function newCircuit (id, tabId) {
  if (typeof id !== 'string' || !Object.hasOwn(state.containers, id) || state.containers[id].provider !== 'tor') return { ok: false, error: 'bad assignment' }
  const key = relaylib.configKey(state.containers[id])
  const site = await siteOfTab(tabId, id)
  const c = state.containers[id]
  if (relaylib.configKey(c) !== key) return { ok: false, error: 'bad assignment' }
  if (site) torLogins.renew(id, site)
  else torLogins.renew(id)
  if (exitState(c).open) {
    c.exitIp = ''
    seenFor.delete(id)
    updateBadgesFor(id)
  } else if (c.health === 'nottor' || c.health === 'checkfail' || c.health === 'unknown') {
    probe(id, { asked: true, site, tab: /** @type {number} */ (tabId) })
  }
  return { ok: true }
}

// one exit after another, so no service is asked about two at once, and in
// the background so two settings tabs can't run two
/** @type {{ i: number, n: number, id: string, done: Promise<void> } | null} */
let recheckJob = null

/** @returns {Promise<void>} */
function recheckAll () {
  if (recheckJob) return recheckJob.done
  // an exit nobody checks is left out, unless Try again has something to clear
  const ids = Object.keys(state.containers).filter((id) => {
    const c = state.containers[id]
    return c.provider !== 'direct' && (!unasked(c) || c.health === 'pagesfail')
  })
  const job = { i: 0, n: ids.length, id: '', done: Promise.resolve() }
  recheckJob = job
  job.done = (async () => {
    for (const id of ids) {
      job.i++
      job.id = id
      await checkNow(id).catch(e => log('[bulkhead] re-check failed:', String(e)))
    }
  })().finally(() => {
    recheckJob = null
  })
  return job.done
}

/** @param {string} id @returns {Promise<{ ok: boolean, error?: string }>} */
async function deleteCustomExit (id) {
  return serialize(async () => {
    const s = await browser.storage.local.get(['customExits', 'containers'])
    const exits = storedExits(s.customExits)
    // Deleting an exit that containers still point at would leave them
    // routed to a proxy that no longer exists on any page of the UI.
    // Refusing is less code than orphan-handling and easier to explain.
    const containers = storedAssignments(s.containers)
    if (!containers) return refusedDamaged()
    const using = onHost(containers, `custom:${id}`)
    if (using.length) return { ok: false, error: await refusal(using, 'exit') }
    const unread = unreadList(s.customExits, 'custom exits')
    if (unread) return unread
    await browser.storage.local.set({ customExits: exits.filter(e => e.id !== id) })
    return { ok: true }
  })
}

/**
 * @param {string} cookieStoreId
 * @param {boolean} [gone]
 * @param {boolean} [still] only if the id is still closed when its turn comes
 * @param {{ host?: unknown, gone?: boolean, name?: unknown, since?: object, early?: boolean }} [press] what the page showed, and the id's token from watch()
 * @returns {Promise<{ ok: boolean, error?: string, code?: string }>}
 */
async function unassign (cookieStoreId, gone = false, still = false, press = {}) {
  let wrote = false
  const out = await serialize(async () => {
    const s = await browser.storage.local.get(listTaken ? 'containers' : ['containers', 'madeOn', 'kept'])
    const containers = storedAssignments(s.containers)
    if (!containers) return refusedDamaged()
    if (still && !removed.has(cookieStoreId)) return { ok: true }
    // the first read already settled this removal
    if (press.early && listTaken) return { ok: true }
    const unread = tooEarly(cookieStoreId, s, containers)
    if (unread) return unread
    // the page still showed the old container's exit
    if (onHold.has(cookieStoreId)) return NOT_THERE
    if (Object.hasOwn(containers, cookieStoreId) && !marked(cookieStoreId, containers[cookieStoreId])) {
      const was = { ...containers }
      const exit = providers.readContainer(was[cookieStoreId]) || NO_EXIT
      if (fmt.otherExit(press.host, hostOf(exit))) return { ok: false, code: 'exit', error: fmt.OTHER_EXIT }
      /** @type {KeptRecord | null | undefined} */
      let record
      if (press.since) {
        const { here, name, no, ended } = await lookAgain(cookieStoreId, press.name, press.since)
        if (here && press.gone) return listedAgain()
        if (no) return no
        if (ended) return changed()
        if (onHold.has(cookieStoreId)) return NOT_THERE
        gone = gone || !here
        if (!gone && !removed.has(cookieStoreId) && usedNumber(cookieStoreId)) {
          if (typeof name !== 'string') return unsaid()
          if (made.has(cookieStoreId)) return usedBefore()
          record = answered(cookieStoreId, name, was[cookieStoreId])
        }
      }
      // it can be removed while the press waits
      if (removed.has(cookieStoreId)) gone = true
      // its id goes on record first, or the assignment stays
      if (gone && !markRemoved(cookieStoreId, exit)) return { ok: false, code: 'full', error: fmt.FULL }
      if (gone && press.since) {
        const r = kept[cookieStoreId] || { ask: [], was: [] }
        kept[cookieStoreId] = { ask: r.ask, now: null, was: providers.usedBefore(r.was, exit.host) }
        judged.add(cookieStoreId)
      }
      if (gone || record) containers[cookieStoreId] = providers.goneMark()
      else delete containers[cookieStoreId]
      await setNoted({ containers }, keptWith(cookieStoreId, record))
      leaveDirect(cookieStoreId)
      if (press.since && !gone && openable.get(cookieStoreId) !== press.since) {
        await setNoted({ containers: was })
        // a removal is queued behind this and stores the mark
        if (!removed.has(cookieStoreId) || onHold.has(cookieStoreId)) return NOT_THERE
      } else if (press.since && !gone && onHold.has(cookieStoreId)) {
        // renamed meanwhile, which ends Force direct and blocks it
        await setNoted({ containers: was })
        return changed()
      } else if (record !== undefined) {
        take(cookieStoreId, record)
        if (record) letGo.add(cookieStoreId)
      }
      wrote = true
    }
    return { ok: true }
  })
  return wrote ? inForce(out) : out
}

// false if Firefox's list lacks it, null if Firefox won't say
/** @param {string} id @returns {Promise<{ name?: unknown } | false | null>} */
async function firefoxLists (id) {
  try {
    const list = await browser.contextualIdentities.query({})
    return Array.isArray(list) ? list.find(i => i && i.cookieStoreId === id) || false : null
  } catch {
    return null
  }
}

// the id can belong to another container by the time a question is answered
/** @param {{ name?: unknown } | boolean} here @param {unknown} shown @returns {boolean} */
function sameName (here, shown) {
  return typeof shown === 'string' && typeof here === 'object' && fmt.shown(here.name) === shown
}

/** @param {string} id @returns {object} */
function watch (id) {
  const since = openable.get(id) || {}
  openable.set(id, since)
  return since
}

// holds the write queue, so it can't wait on a Firefox that never answers
/** @param {string} id @param {unknown} shown @param {object} since @returns {Promise<{ here: boolean, name?: unknown, ended?: boolean, no?: { ok: false, code: string, error: string } }>} */
async function lookAgain (id, shown, since) {
  const here = await Promise.race([firefoxLists(id), new Promise(resolve => setTimeout(() => resolve(null), LOOK_MS))])
  if (here === null) return { here: false, no: unsaid() }
  if (!here) return { here: false }
  const ended = endRenamed(id, here)
  if (shown !== undefined && !sameName(here, shown)) return { here: true, no: changed() }
  return openable.get(id) === since ? { here: true, name: here.name, ended } : { here: true, no: NOT_THERE }
}

/** @returns {{ ok: false, code: string, error: string }} */
function listedAgain () {
  return { ok: false, code: 'listed', error: fmt.LISTED }
}

/** @returns {{ ok: false, code: string, error: string }} */
function changed () {
  return { ok: false, code: 'changed', error: fmt.CHANGED }
}

/** @param {string} id @param {{ name?: unknown } | boolean} here @returns {ReturnType<typeof changed>} */
function otherName (id, here) {
  if (typeof here === 'object') endRenamed(id, here)
  return changed()
}

// a tab or worker of the old container would go direct too
/** @returns {{ ok: false, code: string, error: string }} */
function usedBefore () {
  return { ok: false, code: 'made', error: fmt.MADE.refusal }
}

/** @returns {{ ok: false, code: string, error: string }} */
function unsaid () {
  return { ok: false, code: 'unsaid', error: fmt.UNSAID }
}

// An id Firefox doesn't list is closed instead of freed, or a tab still open
// in it would go direct.
/** @param {unknown} id @param {boolean} shownGone the page drew it as a deleted container @param {unknown} [shown] its name on the page @param {unknown} [host] its exit on the page @returns {Promise<{ ok: boolean, error?: string, code?: string }>} */
async function takeOff (id, shownGone, shown, host) {
  if (typeof id !== 'string') return { ok: false, error: 'bad assignment' }
  if (!CONTAINER_ID.test(id)) return unassign(id, false, false, { host })
  const here = await firefoxLists(id)
  if (here === null) return unsaid()
  // the question said the tabs would be blocked, and this would free them
  if (here && shownGone) return listedAgain()
  if (here && shown !== undefined && !sameName(here, shown)) return otherName(id, here)
  return unassign(id, !here, false, { host, gone: shownGone, name: shown, since: watch(id) })
}

// the one way a closed id goes without an exit, once its record is stored
/** @param {unknown} id @param {unknown} shown the name the question showed @returns {Promise<{ ok: boolean, error?: string, code?: string }>} */
async function allowBare (id, shown) {
  if (typeof id !== 'string' || !CONTAINER_ID.test(id) || !removed.has(id)) return NOT_THERE
  const here = await firefoxLists(id)
  if (here === null) return unsaid()
  if (!here) return NOT_THERE
  if (!sameName(here, shown)) return otherName(id, here)
  const since = watch(id)
  const out = await serialize(async () => {
    const containers = storedAssignments((await browser.storage.local.get('containers')).containers)
    if (!containers) return refusedDamaged()
    if (!listTaken || !removed.has(id) || (Object.hasOwn(containers, id) && !marked(id, containers[id]) && !onHold.has(id))) return NOT_THERE
    const { here, name, no } = await lookAgain(id, shown, since)
    if (no || !here) return no || NOT_THERE
    if (typeof name !== 'string') return unsaid()
    if (made.has(id)) return usedBefore()
    const record = answered(id, name, containers[id])
    if (!record) return NOT_THERE
    const was = { [id]: providers.goneMark(), ...containers }
    containers[id] = providers.goneMark()
    await setNoted({ containers }, { ...kept, [id]: record })
    if (openable.get(id) !== since) {
      await setNoted({ containers: was })
      return NOT_THERE
    }
    take(id, record)
    unblock(id)
    letGo.add(id)
    return { ok: true }
  })
  return out.ok ? inForce(out) : out
}

/** @param {ContainerConfig} c @returns {string} */
function hostOf (c) {
  return c.provider === 'direct' ? 'direct' : c.host
}

const NOT_HOSTS = ['closed', 'none', 'direct', 'unreadable']

// what is there now, in the word a page sends for what it showed
/** @param {string} id @param {Record<string, unknown>} containers as stored @returns {string} */
function wordFor (id, containers) {
  if (removed.has(id)) return 'closed'
  if (!Object.hasOwn(containers, id) || marked(id, containers[id])) return 'none'
  const c = providers.readContainer(containers[id]) || NO_EXIT
  if (c.provider === 'direct') return vouched(id) ? 'direct' : 'unreadable'
  return typeof c.host === 'string' && c.host && !NOT_HOSTS.includes(c.host) ? c.host : 'unreadable'
}

/** @param {unknown} id @param {unknown} shown the container's name on the page @param {unknown} word what the page showed there @param {boolean} settings @returns {Promise<{ ok: boolean, error?: string, code?: string }>} */
async function forceDirect (id, shown, word, settings) {
  if (typeof id !== 'string' || !CONTAINER_ID.test(id)) return { ok: false, error: 'bad assignment', code: 'row' }
  if (word === 'closed' && !settings) return { ok: false, error: 'refused' }
  const here = await firefoxLists(id)
  if (here === null) return unsaid()
  if (!here) return NOT_THERE
  if (!sameName(here, shown)) return otherName(id, here)
  const since = watch(id)
  const out = await serialize(async () => {
    const containers = storedAssignments((await browser.storage.local.get('containers')).containers)
    if (!containers) return refusedDamaged()
    if (!namesSeen) return { ok: false, code: 'starting', error: fmt.STARTING.text }
    if (word !== wordFor(id, containers)) return { ok: false, code: 'exit', error: fmt.OTHER_EXIT }
    const before = seenAs.get(id)
    const { here, name, no } = await lookAgain(id, shown, since)
    if (no || !here) return no || NOT_THERE
    if (seenAs.get(id) !== before) return changed()
    if (typeof name !== 'string') return unsaid()
    const used = usedNumber(id)
    if (!seenAs.has(id) && !used && !Object.hasOwn(containers, id)) noteSeen(id, { name })
    const seen = seenAs.get(id)
    if (made.has(id) || !seen || seen.twice || seen.name !== name) return usedBefore()

    const had = providers.readContainer(containers[id])
    // gone with the choice, if there is no other use for it
    const alone = !used || (!removed.has(id) && kept[id].direct === 'only' && providers.isDirect(containers[id]))
    /** @type {KeptRecord} */
    const record = { ask: [], now: hashed(name), was: providers.usedBefore(kept[id] ? kept[id].was : [], had && had.host), direct: alone ? 'only' : 'yes' }
    // a rename is noticed from here on
    called.set(id, record.now)
    const was = { ...containers }
    containers[id] = providers.directMark()
    await setNoted({ containers }, { ...kept, [id]: record })
    if (openable.get(id) !== since || seenAs.get(id) !== seen) {
      await setNoted({ containers: was }).catch((e) => {
        // without its record the entry stays blocked
        storeNotes()
        throw e
      })
      return openable.get(id) === since ? changed() : NOT_THERE
    }
    noteSeen(id, { name, exit: false, twice: false })
    // the read after this finds the list no longer empty
    if (!Object.keys(state.containers).length) moveTail()
    take(id, record)
    reopen(id)
    return { ok: true }
  })
  return out.ok ? inForce(out) : out
}

/** @param {unknown} assignments @returns {Promise<string[]>} */
async function torHolders (assignments) {
  const called = await Promise.all(onTor(assignments).map(containerName))
  return removedHold(state).tor ? [...called, fmt.GONE.name] : called
}

/** @param {unknown} assignments @returns {Promise<{ names: string[], stored: boolean, gone: boolean }>} */
async function torHeldBy (assignments) {
  const ids = onTor(assignments)
  const here = await Promise.all(ids.map(listed))
  const live = ids.filter((_, i) => here[i])
  return { names: await Promise.all(live.map(containerName)), stored: live.length < ids.length, gone: removedHold(state).tor }
}

async function getHardening () {
  const read = () => Promise.all([
    browser.privacy.network.webRTCIPHandlingPolicy.get({}),
    browser.privacy.network.networkPredictionEnabled.get({}),
    browser.storage.local.get('hardening')
  ])
  // wait out a sync started meanwhile, or the page gets a stale value
  let queues = [webrtcQueue, prefetchQueue]
  await Promise.all(queues)
  let [webrtc, prediction, stored] = await read()
  for (let i = 0; i < 2 && (queues[0] !== webrtcQueue || queues[1] !== prefetchQueue); i++) {
    queues = [webrtcQueue, prefetchQueue]
    await Promise.all(queues)
    ;[webrtc, prediction, stored] = await read()
  }
  const lockedBy = await torHolders(state.containers)
  return {
    ready: state.ready,
    enabled: stored.hardening === true,
    heldBy: await torHeldBy({ ...state.containers, ...Object.fromEntries(heldExit) }),
    webRTC: {
      value: webrtc.value,
      ok: webrtc.value === WEBRTC_POLICY,
      levelOfControl: webrtc.levelOfControl,
      on: state.limitWebRTC !== false || lockedBy.length > 0,
      assigned: hasExit(state) || removedHold(state).any,
      lockedBy,
      locked: webrtcLocked(webrtc)
    },
    prediction: {
      value: prediction.value,
      ok: prediction.value === false,
      levelOfControl: prediction.levelOfControl,
      lockedBy,
      locked: prefetchOff(prediction)
    }
  }
}

// Two private sessions must not share circuits, and the private context
// keeps its name across them. Its logins go when the last private window
// closes and again when the next one opens, since a request of the closed
// window can be routed after it has gone.
function endPrivateSession () {
  torLogins.forget('firefox-private')
  seenFor.delete('firefox-private')
  for (let i = blockLog.length - 1; i >= 0; i--) {
    if (privateBlocks.has(blockLog[i])) blockLog.splice(i, 1)
  }
}

try {
  browser.windows.onCreated.addListener((w) => {
    windowsOpened++
    for (const [id, step] of toClose) if (step.why === 'window') closeAgain(id)
    if (!w.incognito) seeNormal()
    if (!w.incognito || w.id === undefined) return
    if (privateWindows.size === 0) endPrivateSession()
    privateWindows.add(w.id)
  })
  browser.windows.onRemoved.addListener((id) => {
    privateWindows.delete(id)
    if (privateWindows.size === 0) endPrivateSession()
  })
  browser.windows.getAll().then((open) => {
    for (const w of open) if (w.incognito && w.id !== undefined) privateWindows.add(w.id)
    windowsCounted = true
    if (privateWindows.size === 0) endPrivateSession()
  }, () => null)
} catch (e) {
  log('[bulkhead] windows are not reported:', String(e))
}

// taken at once, so a container on Tor is shut in this same turn
try {
  browser.privacy.network.webRTCIPHandlingPolicy.onChange.addListener((now) => {
    lockEvents.webrtc++
    locks.webrtc = webrtcLocked(now)
    syncWebRTC()
    updateAllBadges()
  })
} catch (e) {
  log('[bulkhead] WebRTC policy changes are not reported:', String(e))
}
try {
  browser.privacy.network.networkPredictionEnabled.onChange.addListener((now) => {
    lockEvents.prefetch++
    locks.prefetch = prefetchOff(now)
    syncPrefetch()
    updateAllBadges()
  })
} catch (e) {
  log('[bulkhead] prefetch setting changes are not reported:', String(e))
}

// A global browser setting, not per-container, which is why the toggle is
// opt-in and clear() restores whatever the user had. networkPredictionEnabled
// covers DNS prefetch, prerender and preemptive TCP/TLS in one switch.
// syncPrefetch alone makes or gives back the setting, in its queue, so a
// sync for a Tor container leaving in the same moment can't undo the switch.
/** @param {boolean} on */
async function applyHardening (on) {
  await browser.storage.local.set({ hardening: on })
  state.hardening = on
  log(`[bulkhead] hardening ${on ? 'on' : 'off'}`)
  await syncPrefetch()
  return getHardening()
}

/** @param {boolean} on */
async function setLimitWebRTC (on) {
  const refused = await serialize(async () => {
    if (!on) {
      const containers = storedAssignments((await browser.storage.local.get('containers')).containers)
      if (!containers) return refusedDamaged()
      const held = await torHolders(containers)
      if (held.length) {
        const by = await torHeldBy(containers)
        return { ok: false, error: fmt.lockWords('webrtc', { ...by, names: by.names.map(fmt.shown) }).join('') }
      }
    }
    await browser.storage.local.set({ limitWebRTC: on })
    return null
  })
  // the page redraws from the reply
  if (!refused || !('damaged' in refused)) {
    await hydrate()
    await syncWebRTC()
  }
  const h = await getHardening()
  return refused ? { ...h, ...refused } : h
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

/** @param {ContainerConfig} c @returns {TorPortView} */
function portView (c) {
  // a container whose port entry is gone is drawn from what it holds itself
  const port = torPortList.find(p => `tor:${p.id}` === c.host && p.port === c.port)
    || { id: '', port: c.port, label: '', check: /** @type {CheckId} */ (c.check || '') }
  const seen = torSeen.get(port.port)
  return seen ? { ...port, found: seen.found, askedAt: seen.at } : { ...port }
}

/** @param {string} id @returns {{ closeWhy?: string }} */
function closeWhy (id) {
  const step = waitsForClose(state, id) ? toClose.get(id) : undefined
  return step && step.why ? { closeWhy: step.why } : {}
}

// a row that waits has no entry between the write of its exit and the read
/** @param {string} id @returns {ContainerConfig | undefined} */
function shownFor (id) {
  if (Object.hasOwn(state.containers, id)) return state.containers[id]
  return waitsForClose(state, id) ? NO_EXIT : undefined
}

/** @param {string} id @param {ContainerConfig} c */
function containerView (id, c) {
  const gate = gateOf(state, id)
  if (c.provider === 'direct') return { ...NO_EXIT, provider: c.provider, host: hostOf(c), gate }
  return { ...c, password: undefined, gate, ...closeWhy(id), slow: providers.hiddenNet(providers.checkAddress(c)) !== '' }
}

// blocked numbers whose last container was on Force direct, so that no page
// speaks of an earlier exit there
/** @returns {string[]} */
function heldDirect () {
  return [...removed].filter((id) => {
    const held = heldExit.get(id)
    return held ? held.provider === 'direct' : removedOn.get(id) === 'direct'
  })
}

/** @param {TorPort} p @returns {TorPortView} */
function portSeen (p) {
  const seen = torSeen.get(p.port)
  return seen ? { ...p, found: seen.found, askedAt: seen.at } : { ...p }
}

// A page of ours that is neither the popup nor Settings sits in a container
// tab, under an address anyone can open there. It is sent what the blocked
// page reads for its own tab's container and no more. A list, so a field
// added to getState is not sent here until someone adds it.
/** @param {{ id?: number, cookieStoreId?: string } | undefined} tab @returns {PageSnapshot} */
function pageState (tab) {
  const id = tab && typeof tab.cookieStoreId === 'string' ? tab.cookieStoreId : ''
  const c = id ? shownFor(id) : undefined
  const own = c && typeof c === 'object' ? c : undefined
  const held = tab && typeof tab.id === 'number' ? rerouted.get(tab.id) : undefined
  return {
    ready: state.ready,
    hydrateError: state.hydrateError || '',
    damaged: state.damaged || '',
    damagedSince: !state.damaged ? '' : state.ready ? 'running' : 'start',
    wasReset,
    locks: { webrtc: locks.webrtc ?? null, prefetch: locks.prefetch ?? null },
    // an exit's login name is of no use to the page
    containers: own ? Object.fromEntries([[id, { ...containerView(id, own), username: undefined }]]) : {},
    // one container cannot tell the page whether every Mullvad exit is down
    tunnelSuspect: own ? fmt.tunnelSuspect(state.containers, id) : false,
    relays: { offline: relayMemo.offline.filter(o => o.cookieStoreId === id) },
    reroutedTabs: held && tab ? { [String(tab.id)]: { id: held.id, via: held.via, at: held.at, main: held.main } } : {},
    torPerSite: state.torPerSite !== false,
    torPorts: own && own.provider === 'tor' ? torPortList.filter(p => p.port === own.port).map(portSeen) : [],
    removed: removed.has(id),
    ...(heldDirect().includes(id) ? { heldDirect: [id] } : {}),
    ...(toClose.has(id) && made.has(id) ? { made: [id] } : {})
  }
}

// stored beside the tick, so a tick made for fewer settings does not count
const SETUP_PREFS = 3

/** @param {unknown} [tabId] @param {boolean} [settings] */
async function getState (tabId, settings = false) {
  const s = await browser.storage.local.get(['prefsAck', 'prefsAckCount', 'recents', 'favorites', 'customExits', 'torNoticeDone', 'torAboutFolded', 'cookieNoteOff'])
  const { updateWaiting } = await browser.storage.session.get('updateWaiting').catch(() => ({ updateWaiting: '' }))
  // only these leave this page, never a site's name or a login
  /** @type {{ forSite: boolean, since?: number } | undefined} */
  let tab
  /** @type {string[]} */
  let gone = []
  /** @type {string[]} */
  let noted = []
  if (typeof tabId === 'number') {
    try {
      const id = (await browser.tabs.get(tabId)).cookieStoreId
      gone = id && removed.has(id) ? [id] : []
      noted = id && made.has(id) ? [id] : []
      const site = id ? await siteOfTab(tabId, id) : ''
      if (id && site) tab = { forSite: seenFor.get(id) === site, since: torLogins.since(id, site) }
    } catch {}
  }
  // Private windows are only reachable if the user ticked "Run in Private
  // Windows"; without it the listeners never fire there at all, so an
  // assignment would be a promise the extension cannot keep.
  const privateAllowed = await browser.extension.isAllowedIncognitoAccess()
  return {
    ready: state.ready,
    hydrateError: state.hydrateError || '',
    damaged: state.damaged || '',
    damagedSince: !state.damaged ? '' : state.ready ? 'running' : 'start',
    wasReset,
    locks: { webrtc: locks.webrtc ?? null, prefetch: locks.prefetch ?? null },
    dohActive: state.dohActive === true,
    strict: state.strict,
    allowLocal: state.allowLocal === true,
    webrtcUnmet,
    // A custom exit's config carries its credentials, for ProxyInfo. The
    // pages that render one need a name and an address and nothing else,
    // and blocked.html asks for this snapshot from inside a container.
    containers: Object.fromEntries([...new Set([...Object.keys(state.containers), ...toClose.keys()])]
      .flatMap((id) => {
        const c = shownFor(id)
        return c && typeof c === 'object' ? [[id, containerView(id, c)]] : []
      })),
    blockLog: blockLog.slice(0, 50),
    relays: {
      ts: relayMemo.ts,
      count: activeRelayCount(),
      offline: relayMemo.offline,
      notices: relayNotices
    },
    privateAllowed,
    ...(alwaysPrivate ? { alwaysPrivate } : {}),
    renamed: { ...renamed },
    // per container for the settings page, per tab for the popup and the
    // blocked page
    rerouted: Object.fromEntries(Object.keys(state.containers)
      .map(id => [id, reroutedIn(id)])
      .filter(([, r]) => r !== undefined)),
    reroutedTabs: Object.fromEntries([...rerouted].map(([tabId, r]) => [tabId, { id: r.id, via: r.via, at: r.at, main: r.main }])),
    names: Object.fromEntries(names),
    unlisted: [...unlisted].filter(id => names.get(id) === fmt.GONE.name),
    prefsAck: s.prefsAck === true && s.prefsAckCount === SETUP_PREFS,
    prefsAckOld: s.prefsAck === true && s.prefsAckCount !== SETUP_PREFS,
    recents: providers.strings(s.recents),
    favorites: providers.strings(s.favorites),
    // same rule as the containers above: no password leaves this page
    customExits: storedExits(s.customExits)
      .map(e => ({ id: e.id, label: e.label, host: e.host, port: e.port, username: e.username, ...customConfigCheck(e) })),
    recheckAll: recheckJob ? { i: recheckJob.i, n: recheckJob.n, id: recheckJob.id } : null,
    torEnabled: state.torEnabled !== false,
    torPerSite: state.torPerSite !== false,
    torPorts: torPortList.map(portSeen),
    circuits: Object.fromEntries(onTor(state.containers).map(id => [id, torLogins.since(id)]).filter(([, since]) => since !== undefined)),
    tab,
    removed: gone.length > 0,
    closed: settings ? [...removed] : [],
    heldDirect: heldDirect().filter(id => settings || gone.includes(id)),
    made: settings ? [...made] : noted,
    was: settings ? exitsBefore(s.customExits) : {},
    unsaved: (settings ? [...removed] : gone).filter(id => !marksRead.has(id) && !onHold.has(id)),
    torNoticeDone: s.torNoticeDone === true,
    torAboutFolded: s.torAboutFolded === true,
    cookieNoteOff: s.cookieNoteOff === true,
    version: VERSION,
    updateWaiting: typeof updateWaiting === 'string' && updateWaiting !== VERSION ? updateWaiting : ''
  }
}

// only labels, and only of exits that still exist
/** @param {unknown} exits @returns {Record<string, string[]>} */
function exitsBefore (exits) {
  /** @param {string} host */
  const label = (host) => {
    if (host.startsWith('custom:')) return (storedExits(exits).find(e => `custom:${e.id}` === host) || { label: '' }).label
    const port = torPortList.find(p => `tor:${p.id}` === host)
    if (host.startsWith('tor:')) return port ? fmt.exitName(providers.torConfig(port)) : ''
    return fmt.exitName({ ...NO_EXIT, provider: 'mullvad', host })
  }
  return Object.fromEntries([...removed].filter(id => kept[id]).map((id) => {
    const now = heldExit.get(id)
    return /** @type {[string, string[]]} */ ([id, [...new Set([now ? now.host : '', ...kept[id].was].filter(Boolean).map(label).filter(Boolean))]])
  }).filter(([, labels]) => labels.length))
}

const OPTIONS_PAGE = browser.runtime.getURL('options/options.html')
const POPUP_PAGE = browser.runtime.getURL('popup/popup.html')
const SETTINGS_PLACES = ['tor-add', 'custom', 'damaged']
const SETTINGS_PLACE_MAX = 64
const SETTINGS_PLACE_MS = 30 * 1000
// memory only, and never read from an address
/** @type {{ at: string, t: number } | null} */
let settingsTarget = null

/** @param {unknown} at @returns {Promise<string>} */
async function settingsPlace (at) {
  if (typeof at !== 'string' || at.length > SETTINGS_PLACE_MAX) return ''
  if (SETTINGS_PLACES.includes(at)) return at
  if (torPortList.some(p => at === `checks:tor:${p.id}`)) return at
  const exits = storedExits((await browser.storage.local.get('customExits')).customExits)
  return exits.some(e => typeof e.id === 'string' && at === `checks:custom:${e.id}`) ? at : ''
}

/** @param {unknown} at @returns {Promise<{ ok: boolean, error?: string }>} */
async function openSettings (at) {
  const place = await settingsPlace(at)
  if (!place) return { ok: false, error: 'bad place' }
  settingsTarget = { at: place, t: Date.now() }
  await browser.runtime.openOptionsPage()
  // a settings page that is already open does not load again, so it is told to ask
  browser.runtime.sendMessage({ cmd: 'settingsTarget' }).catch(() => null)
  return { ok: true }
}

/** @param {string} from @returns {{ at: string }} */
function takeSettingsTarget (from) {
  if (from !== OPTIONS_PAGE) return { at: '' }
  const target = settingsTarget
  settingsTarget = null
  // a target no page took must not steer a later visit
  return { at: target && Date.now() - target.t < SETTINGS_PLACE_MS ? target.at : '' }
}

// after a reset no container has an exit, and the blocked pages of this
// session must not take that for leave to load
let wasReset = false

// Closed ids stay closed through a reset or a save. One known to have had no
// exit is left out.
/** @returns {Record<string, Record<string, unknown>>} */
function closedMarks () {
  return Object.fromEntries([...[...removed].filter(id => marksRead.has(id) || removedOn.has(id) || onHold.has(id)), ...letGo].map(id => [id, providers.goneMark()]))
}

/** @returns {Promise<{ ok: boolean, already?: boolean, error?: string }>} */
async function resetAssignments () {
  const before = wasReset
  const out = await serialize(async () => {
    const s = await browser.storage.local.get(['containers', 'kept'])
    // A list that reads is never wiped, unless damage is on record and it came
    // from outside. One a save or reset of ours has just stored stays.
    if ((!state.damaged || mended) && providers.assignments(s.containers)) return { ok: true, already: true }
    wasReset = true
    mended = true
    const forced = Object.keys(state.containers).filter(id => state.containers[id].provider === 'direct')
    try {
      await setNoted({ containers: closedMarks(), ...(s.kept === undefined ? {} : { kept: {} }) }, {})
    } catch (e) {
      wasReset = before
      mended = false
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    for (const id of forced) leaveDirect(id)
    const marks = closedMarks()
    forgetUsed()
    // blocked meanwhile, and a restart would not know
    if (forced.some(id => removed.has(id))) await setNoted({ containers: marks }, {}).catch(() => null)
    return { ok: true }
  })
  // outside the queue, since hydrate waits in it
  if (out.ok) await hydrate().catch(() => null)
  return out
}

function forgetUsed () {
  for (const seen of [letGo, onHold, heldExit, called, judged, renames]) seen.clear()
  early = []
  kept = Object.create(null)
  keptStored = '{}'
  nameSalt = ''
}

// saving repairs no damaged entry
/** @param {ContainerConfig} c @returns {Record<string, unknown>} */
function storedDirect (c) {
  return c.ip === '' && c.port === 0 && c.host === '' ? providers.directMark() : { ...NO_EXIT }
}

/** @returns {Promise<{ ok: boolean, already?: boolean, error?: string }>} */
async function saveAssignments () {
  const out = await serialize(async () => {
    const s = await browser.storage.local.get('containers')
    if (storedAssignments(s.containers)) return { ok: true, already: true }
    // from a start there is no list to save, and only the reset writes an empty one
    if (!state.ready) return { ok: false, error: fmt.DAMAGE.notHeld }
    /** @type {Record<string, Record<string, unknown>>} */
    const containers = {}
    for (const [id, c] of [...Object.entries(state.containers), ...heldExit]) {
      containers[id] = c.provider === 'direct' ? storedDirect(c) : { ...c }
      // a verdict is never stored
      for (const left of ['health', 'healthDetail', 'healthAt', 'exitIp']) delete containers[id][left]
    }
    for (const [id, mark] of Object.entries(closedMarks())) if (!heldExit.has(id)) containers[id] = mark
    mended = true
    // the records may be damaged too
    if (Object.keys(kept).length) keptStored = ''
    if (toClose.size) toCloseStored = ''
    try {
      await setNoted({ containers })
    } catch (e) {
      mended = false
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    return { ok: true }
  })
  if (out.ok) await hydrate().catch(() => null)
  return out
}

// what a page that is neither the popup nor Settings may send, each still
// held to the container of its own tab
const OTHER_PAGES = new Set(['getState', 'probe', 'blockedShown', 'openSettings', 'newCircuit'])

// A list of what is allowed, so a command added later is refused until
// someone decides otherwise. None of these writes to storage.
const WHILE_DAMAGED = new Set(['getState', 'getRelays', 'getHardening', 'settingsOpened', 'openSettings', 'takeSettingsTarget', 'blockedShown',
  'resetAssignments', 'saveAssignments', 'probe', 'probeAll', 'newCircuit', 'lookForTor', 'clearBlockLog'])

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
  // Only the popup and the Settings page may name any container, and they
  // are known by their exact address. The blocked page can be opened by
  // another extension in any tab, under any spelling Firefox will serve, so
  // every other page speaks for the container and tab it is in.
  const page = sender.url.split(/[?#]/, 1)[0]
  const named = page === POPUP_PAGE || page === OPTIONS_PAGE
  if (!named) {
    if (!OTHER_PAGES.has(msg.cmd)) return { ok: false, error: 'refused' }
    const about = msg.cmd === 'blockedShown' ? msg.container : msg.cookieStoreId
    if (about !== undefined && about !== '' && !(sender.tab && sender.tab.cookieStoreId === about)) return { ok: false, error: 'refused' }
  }
  const tabId = named || (sender.tab && sender.tab.id === msg.tabId) ? msg.tabId : undefined
  if (state.damaged && !WHILE_DAMAGED.has(msg.cmd)) return refusedDamaged()
  switch (msg.cmd) {
    case 'getState':
      return named ? getState(tabId, page === OPTIONS_PAGE) : pageState(sender.tab)
    case 'resetAssignments':
      return page === OPTIONS_PAGE ? resetAssignments() : { ok: false, error: 'refused' }
    case 'saveAssignments':
      return page === OPTIONS_PAGE ? saveAssignments() : { ok: false, error: 'refused' }
    case 'settingsOpened':
      await settingsOpened()
      return { ok: true }
    case 'getRelays': {
      try {
        const memo = await refreshRelays(msg.force === true, msg.force === true, false, msg.force !== true)
        return { relays: memo.relays, ts: memo.ts }
      } catch (e) {
        const noList = msg.force === true ? '' : await whyNoList()
        if (noList) return { noList }
        throw e
      }
    }
    case 'assign':
      return assign(msg.cookieStoreId, msg.host, msg.name, msg.told)
    case 'unassign':
      return takeOff(msg.cookieStoreId, msg.gone === true, msg.name, msg.host)
    case 'allowBare':
      return page === OPTIONS_PAGE ? allowBare(msg.cookieStoreId, msg.name) : { ok: false, error: 'refused' }
    case 'forceDirect':
      return forceDirect(msg.cookieStoreId, msg.name, msg.host, page === OPTIONS_PAGE)
    // A passing check leaves the takeover flags alone: it carries no tab, so
    // it cannot see a takeover. A page loading on the exit clears them.
    case 'probe':
      closeAgain(msg.cookieStoreId)
      await checkNow(msg.cookieStoreId, tabId)
      return { ok: true }
    case 'probeAll':
      await recheckAll()
      return { ok: true }
    case 'setCheck':
      return setCheck(msg.target, msg.check, msg.own)
    case 'openSettings':
      return openSettings(msg.at)
    case 'takeSettingsTarget':
      return takeSettingsTarget(page)
    case 'newCircuit':
      return newCircuit(msg.cookieStoreId, tabId)
    case 'lookForTor':
      return lookForTor(msg.ports, msg.pressed === true)
    case 'addTorPort':
      return addTorPort(msg.port, msg.label, msg.check)
    case 'removeTorPort':
      return removeTorPort(msg.id)
    // anything but an explicit off keeps Tor on offer
    case 'setTorEnabled':
      return setTorEnabled(msg.on !== false)
    case 'setTorPerSite':
      await browser.storage.local.set({ torPerSite: msg.on !== false })
      return inForce({ ok: true })
    case 'setFlag':
      if (!FLAGS.includes(msg.name)) return { ok: false, error: 'bad flag' }
      await browser.storage.local.set({ [msg.name]: msg.on === true })
      return { ok: true }
    case 'getHardening':
      return getHardening()
    case 'setHardening':
      return applyHardening(msg.on === true)
    case 'setStrict':
      await browser.storage.local.set({ strict: msg.on === true })
      return inForce({ ok: true })
    case 'setAllowLocal':
      await browser.storage.local.set({ allowLocal: msg.on === true })
      return inForce({ ok: true })
    // anything but an explicit off keeps the limit
    case 'setLimitWebRTC':
      return setLimitWebRTC(msg.on !== false)
    case 'customSave':
      return saveCustomExit(msg.exit && typeof msg.exit === 'object' ? msg.exit : {})
    case 'customDelete':
      return deleteCustomExit(String(msg.id || ''))
    case 'ackPrefs':
      await browser.storage.local.set({ prefsAck: msg.on === true, prefsAckCount: SETUP_PREFS })
      return { ok: true }
    case 'favorite':
      return serialize(async () => {
        const favorites = providers.strings((await browser.storage.local.get('favorites')).favorites)
        const next = msg.on === true
          ? [...new Set([...favorites, String(msg.host)])]
          : favorites.filter(h => h !== msg.host)
        await browser.storage.local.set({ favorites: next })
        return { ok: true }
      })
    case 'blockedShown':
      lastBlockedPage = { t: Date.now(), container: providers.clip(msg.container, SHOWN_MAX), reason: providers.clip(msg.reason, SHOWN_MAX) }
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
  // The three prefs no extension can set are what close the remaining leak;
  // that conversation happens on install, not buried in a README.
  if (reason === 'install') {
    installOpened = true
    browser.runtime.openOptionsPage()
  }
})
