'use strict'
// The killswitch decision function. Pure: state in, verdict out. No browser
// APIs, no storage, no network, no clock. Everything security-critical lives
// here so it can be tested exhaustively without a browser, and nothing
// outside this file may re-implement an allow/block rule.
//
// Loaded both as an MV2 background script (attaches to globalThis) and by
// node --test (module.exports).
;(function (root) {
  const ALLOW = 'allow'
  const BLOCK = 'block'

  // Reasons are surfaced on the blocked page and in the log, so the user can
  // always tell why something was stopped.
  const R = {
    PROBE: 'probe',
    NOT_READY: 'not-ready',
    DAMAGED: 'assignments-damaged',
    LOOPBACK: 'loopback',
    SPECULATIVE: 'speculative',
    UNATTRIBUTED: 'unattributed',
    UNMANAGED: 'unmanaged',
    NO_PROXY: 'no-proxy',
    PROXY_DOWN: 'proxy-down',
    // Distinct from proxy-down on purpose. Health is never persisted, so
    // every browser start begins here; telling those users their proxy
    // failed would be false, and it is the most-seen state in daily use.
    NOT_VERIFIED: 'proxy-unverified',
    MISROUTED: 'misrouted',
    // The exit checks out, but this request is not on it: another proxy
    // took over the route.
    REROUTED: 'rerouted',
    // Firefox reported the request before it had a route, as tracking
    // protection does with the ones it cancels. Blocked, but not flagged or
    // listed.
    PRE_ROUTE: 'pre-route',
    // The exit could not be checked at all: another proxy took the check.
    CHECK_TAKEN: 'check-taken',
    // Link Preview's fetch of a linked page, see refusesPreview.
    PREVIEW: 'preview',
    // A row that got its first exit, blocked until connections from before
    // it are closed, or because that could not be done.
    CLOSING: 'closing',
    CLOSE_FAILED: 'close-failed',
    // The tab Bulkhead reloads for that.
    HELPER: 'helper',
    // See refusesThumbnail. Blocked, but not flagged or listed.
    THUMBNAIL: 'thumbnail',
    ERROR: 'error',
    TOR_DOWN: 'tor-down',
    TOR_CHECKING: 'tor-checking',
    TOR_NOT_EXIT: 'tor-not-exit',
    TOR_CHECK_FAILED: 'tor-check-failed',
    CHECK_FAILED: 'check-failed',
    PAGES_FAILING: 'pages-failing',
    // a Firefox setting a container on Tor needs is not in force, see torLock
    TOR_WEBRTC: 'tor-webrtc',
    TOR_PREFETCH: 'tor-prefetch',
    // asking a port on this computer whether Tor is there, or Mullvad for one
    // of its lists past a proxy that leads nowhere
    LOOK: 'look',
    // open on a check that passed and returned no address
    REACHABLE: 'reachable',
    // open with nobody asked, by the user's own choice
    UNCHECKED: 'unchecked',
    // no proxy at all, by the user's own choice
    FORCED: 'forced-direct',
    OK: 'ok'
  }

  // the token sits behind the #, which Firefox shows to both listeners and never sends
  const PROBE_MARKER = 'bkh_probe'
  const TOKEN_RE = /^bkh_probe=([0-9a-f]{16,64})$/
  // The router sends what it refuses to this proxy. .invalid is reserved
  // by RFC 2606 and never resolves.
  const UNROUTABLE_HOST = 'bulkhead.invalid'
  const PREVIEW_HEADER = 'x-firefox-ai'

  // The token is the whole fragment, since a page can put the marker in a
  // query or a path. Whole strings are compared, since a prefix admits
  // /jsonextra and /json/.. and this decides what may skip the gate.
  /**
   * @param {Map<string, Issued> | undefined} issued
   * @param {string} url
   * @returns {{ token: string, entry: Issued, exact: boolean } | null}
   */
  function issuedFor (issued, url) {
    if (!(issued instanceof Map) || typeof url !== 'string') return null
    const hash = url.indexOf('#')
    if (hash < 0) return null
    const m = TOKEN_RE.exec(url.slice(hash + 1))
    if (!m) return null
    const entry = issued.get(m[1])
    if (!entry || typeof entry !== 'object') return null
    return { token: m[1], entry, exact: url.slice(0, hash) === entry.url }
  }

  // No tab, and both origin and document are this page's address. A web page
  // cannot produce the three, and a copy of this page in a tab has a tab id.
  /** @param {KillswitchState} state @param {GateRequest} req @returns {boolean} */
  function ours (state, req) {
    const self = state.self
    return typeof self === 'string' && self !== '' && req.tabId === -1 && req.originUrl === self && req.documentUrl === self
  }

  /** @param {unknown} url @returns {string | null} */
  function originOf (url) {
    if (typeof url !== 'string') return null
    try {
      const origin = new URL(url).origin
      return origin === 'null' ? null : origin
    } catch {
      return null
    }
  }

  // by origin, so a changed path or query counts too
  /** @param {Map<string, Issued> | undefined} issued @param {string} url @returns {boolean} */
  function atIssuedOrigin (issued, url) {
    if (!(issued instanceof Map) || issued.size === 0) return false
    const origin = originOf(url)
    if (origin === null) return false
    for (const entry of issued.values()) {
      if (entry && typeof entry === 'object' && originOf(entry.url) === origin) return true
    }
    return false
  }

  // The caller has already found that it is not that check. One that carries a
  // token is stopped at any origin, since Firefox can send a check on to https.
  /** @param {KillswitchState} state @param {GateRequest} req @returns {boolean} */
  function strayCheck (state, req) {
    return ours(state, req) && (atIssuedOrigin(state.issued, req.url) || issuedFor(state.issued, req.url) !== null)
  }

  const LOOK_RE = /^http:\/\/127\.0\.0\.1(:\d{1,5})?\/$/
  const MULLVAD_LISTS = new Set(['https://api.mullvad.net/www/relays/all/', 'https://api.mullvad.net/network/v1-beta1/socks-proxies'])

  // the gate judges whether the token is spent and whether a proxy is on the request
  /** @param {KillswitchState} state @param {GateRequest} req @returns {boolean} */
  function ownLook (state, req) {
    const live = issuedFor(state.issued, req.url)
    if (live === null || live.entry.kind !== 'look' || !live.exact || !ours(state, req)) return false
    // these leave the computer, so never past an exit of No container
    if (MULLVAD_LISTS.has(live.entry.url)) return req.type === 'xmlhttprequest' && !configOf(state, 'firefox-default') && !waitsForClose(state, 'firefox-default')
    return LOOK_RE.test(live.entry.url) && isLoopbackUrl(req.url)
  }

  // Addresses that cannot leave this machine and cannot be redirected
  // anywhere by anyone: the literal loopback range, plus the one name for it
  // Firefox resolves internally. Deliberately narrower than "private
  // address" -- 192.168/16 and friends are real networks with real leak
  // potential -- and narrower than RFC 6761, which would also admit
  // *.localhost: those names only stay on-machine while
  // network.dns.offline-localhost holds its default, and a pref this cannot
  // read is not something to hang an exemption on. The URL parser has
  // already normalised IPv4 spellings (127.1, octal) and IPv6 forms by the
  // time hostname is read.
  /** @param {string} url @returns {boolean} */
  function isLoopbackUrl (url) {
    if (typeof url !== 'string') return false
    let host
    try {
      host = new URL(url).hostname
    } catch {
      return false
    }
    if (host.endsWith('.')) host = host.slice(0, -1)
    if (host === 'localhost') return true
    if (host === '[::1]') return true
    const m = host.match(/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
    return !!m && m.slice(1).every(n => Number(n) <= 255)
  }

  // Whether the proxy Firefox reports having carried a request is the one
  // the assignment asks for. Reachability alone proves nothing: a check
  // carried anywhere else, a direct connection included, answers a perfectly
  // good 200. Firefox echoes back the ProxyInfo it was given, so compare
  // hostnames the way hostnames compare.
  /**
   * @param {{ host?: string, port?: number } | null | undefined} via
   * @param {ContainerConfig | undefined} c
   * @returns {boolean}
   */
  function probeTraversed (via, c) {
    if (!via || !c || typeof via.host !== 'string') return false
    return via.host.toLowerCase() === String(c.ip).toLowerCase() && via.port === (c.port || 1080)
  }

  // Names Firefox never hands to a proxy under default prefs
  // (network.proxy.allow_hijacking_localhost): loopback, plus *.localhost,
  // which it resolves to loopback itself. A request to one arrives at the
  // gate with no proxy at all, however the container is routed. Wider than
  // isLoopbackUrl on purpose -- this decides only whether a missing route is
  // suspicious, never whether to open a blocked container.
  /** @param {string} url @returns {boolean} */
  function neverProxied (url) {
    if (isLoopbackUrl(url)) return true
    try {
      return /\.localhost\.?$/.test(new URL(url).hostname)
    } catch {
      return false
    }
  }

  // Whether the proxy Firefox will use for a request is this container's
  // exit, exactly as the router built it. Firefox runs every extension's
  // proxy.onRequest in turn and the last answer wins, so the route
  // webRequest reports is the final one. Same server is not enough: an
  // answer without remote DNS sends every name to the local resolver, and
  // the isolation key is the container's own, which nothing else has reason
  // to set.
  /**
   * @param {RouteInfo | null | undefined} via
   * @param {ContainerConfig} c
   * @param {string} cookieStoreId
   * @returns {boolean}
   */
  function routedThrough (via, c, cookieStoreId) {
    return Boolean(via && via.type === 'socks' && via.proxyDNS === true
      && via.connectionIsolationKey === cookieStoreId && probeTraversed(via, c)
      // Without the login every Tor container would be on one circuit. Firefox
      // reports the name and never the password, so the circuit can't be told here.
      && (via.username == null ? '' : via.username) === loginName(c))
  }

  // as Firefox reports it back, the UTF-8 bytes as one character each
  /** @param {ContainerConfig} c @returns {string} */
  function loginName (c) {
    if (c.provider === 'tor') return TOR_USERNAME
    if (typeof c.username !== 'string' || c.username === '') return ''
    return Array.from(new TextEncoder().encode(c.username), b => String.fromCharCode(b)).join('')
  }

  // the only shape of login name tor takes, and the password beside it picks the circuit
  const TOR_USERNAME = '<torS0X>0'

  // Whether a stored assignment can actually be routed. Both listeners must
  // agree on this: a config the gate accepts but proxy.onRequest cannot turn
  // into a valid ProxyInfo takes Firefox's invalid-proxy path, which is a
  // direct connection.
  /** @param {ContainerConfig | undefined} c @returns {boolean} */
  function usableProxy (c) {
    if (!c) return false
    return typeof c.provider === 'string'
      && Object.hasOwn(OPENS, c.provider)
      // Tor is only ever the one on this computer
      && (c.provider !== 'tor' || c.ip === TOR_HOST)
      && typeof c.ip === 'string'
      && c.ip !== ''
      // what the settings form refuses in a host, and Firefox in a proxy
      && !/[\s/]/.test(c.ip)
      && Number.isInteger(c.port)
      && c.port >= 1
      && c.port <= 65535
      && (c.username == null || typeof c.username === 'string')
      && (c.password == null || typeof c.password === 'string')
  }

  const TOR_HOST = '127.0.0.1'

  // an exit nothing can route
  /** @type {ContainerConfig} */
  const REMOVED = Object.freeze({ provider: /** @type {Provider} */ (''), ip: '', port: 0, host: '', socksHost: '', city: '', country: '', cc: '' })

  // A removed container's id still comes, on a request under way or from a
  // page another extension left open. Read as unmanaged those would leave
  // direct, so the id goes nowhere until the user gives it an exit or allows
  // it without one. Firefox can reuse the id for a later container.
  /** @param {KillswitchState} state @param {string} id @returns {ContainerConfig | undefined} */
  function configOf (state, id) {
    if (state.removed instanceof Set && state.removed.has(id)) return REMOVED
    return state.containers[id]
  }

  /** @param {ContainerConfig | undefined} c @returns {boolean} */
  function isForced (c) {
    return Boolean(c) && typeof c === 'object' && c.provider === 'direct' && c.ip === '' && c.port === 0 && c.host === ''
  }

  // asked by the router and the gate alike
  /** @param {KillswitchState} state @param {string | undefined} id @returns {boolean} */
  function forcedDirect (state, id) {
    if (state.ready !== true || typeof id !== 'string' || !CONTAINER_LABEL.test(id)) return false
    if (state.removed instanceof Set && state.removed.has(id)) return false
    return Object.hasOwn(state.containers, id) && isForced(state.containers[id])
  }

  // The tab opened to close a row's connections is known by its whole
  // address, since a page can ask for that host too.
  const HELPED = new Set(['main_frame', 'speculative'])
  /** @param {KillswitchState} state @param {{ url: string, type?: string }} req @returns {boolean} */
  function isHelper (state, req) {
    return typeof req.type === 'string' && HELPED.has(req.type) && state.helpers instanceof Set && state.helpers.has(req.url)
  }

  // A blocked number keeps its own reason.
  /** @param {KillswitchState} state @param {string | undefined} id @returns {boolean} */
  function waitsForClose (state, id) {
    if (typeof id !== 'string' || !(state.toClose instanceof Map) || !state.toClose.has(id)) return false
    if (state.removed instanceof Set && state.removed.has(id)) return false
    return !forcedDirect(state, id)
  }

  // whether an exit given to this row now is its first
  /** @param {KillswitchState} state @param {string} id @returns {boolean} */
  function closesFirst (state, id) {
    return waitsForClose(state, id) || !usableProxy(configOf(state, id))
  }

  /** @param {KillswitchState} state @param {string} id @returns {string} */
  function closeReason (state, id) {
    const step = state.toClose instanceof Map ? state.toClose.get(id) : undefined
    return step && step.word === R.CLOSE_FAILED ? R.CLOSE_FAILED : R.CLOSING
  }

  // an entry nothing can use counts, since it may have been an exit
  /** @param {KillswitchState} state @returns {boolean} */
  function hasExit (state) {
    return Object.values(state.containers).some(c => !isForced(c))
  }

  // The one health value that opens an exit, by who vouches for it. Any other
  // pairing blocks, so a verdict earned one way can't pass for another.
  /** @type {Record<string, Record<string, Health>>} */
  const OPENS = {
    mullvad: { mullvad: 'up' },
    tor: { local: 'unchecked', onion: 'reachable', reach: 'reachable', torproject: 'up', mullvad: 'up', wtfismyip: 'up', identme: 'up', ipify: 'up', own: 'up' },
    custom: { off: 'unchecked', reach: 'reachable', torproject: 'up', mullvad: 'up', wtfismyip: 'up', identme: 'up', ipify: 'up', own: 'up' }
  }

  // both must be strings and own keys, so an inherited key or an array that
  // reads as one word names nothing
  /** @param {ContainerConfig | undefined} c @returns {Health | null} */
  function opensWith (c) {
    if (!c || typeof c.provider !== 'string' || typeof c.check !== 'string') return null
    if (!Object.hasOwn(OPENS, c.provider) || !Object.hasOwn(OPENS[c.provider], c.check)) return null
    if (c.check === 'own') {
      // the user's own address opens on what its rule can prove
      const rule = c.own && typeof c.own === 'object' ? c.own.rule : undefined
      return rule === '2xx' ? 'reachable' : rule === 'ip' || rule === 'json' ? 'up' : null
    }
    return OPENS[c.provider][c.check]
  }

  // only an exit nobody is asked about starts open
  /** @param {ContainerConfig | undefined} c @returns {Health} */
  function startingHealth (c) {
    return opensWith(c) === 'unchecked' ? 'unchecked' : 'unknown'
  }

  /** @type {Record<string, string>} */
  const OPEN_REASON = { up: R.OK, reachable: R.REACHABLE, unchecked: R.UNCHECKED }
  const OPEN_REASONS = new Set(Object.values(OPEN_REASON))

  // an opening value that is not this config's reads as still waiting, and
  // anything not listed as down
  /** @type {Record<string, Record<string, string>>} */
  const CLOSED_REASON = {
    mullvad: { unknown: R.NOT_VERIFIED, misrouted: R.MISROUTED, taken: R.CHECK_TAKEN },
    custom: { unknown: R.NOT_VERIFIED, misrouted: R.MISROUTED, taken: R.CHECK_TAKEN, checkfail: R.CHECK_FAILED, pagesfail: R.PAGES_FAILING },
    tor: { unknown: R.TOR_CHECKING, misrouted: R.TOR_CHECK_FAILED, taken: R.CHECK_TAKEN, checkfail: R.TOR_CHECK_FAILED, nottor: R.TOR_NOT_EXIT, down: R.TOR_DOWN }
  }

  // the gate, the timers and every page read this one answer
  /** @param {ContainerConfig | undefined} c @returns {{ open: boolean, reason: string }} */
  function exitState (c) {
    // Managed but misconfigured -- never fall through to direct.
    if (!c || !usableProxy(c)) return { open: false, reason: R.NO_PROXY }
    const opens = opensWith(c)
    // no check anyone could run, so nobody is asked and nothing opens it
    if (opens === null) return { open: false, reason: c.provider === 'custom' ? R.CHECK_FAILED : c.provider === 'tor' ? R.TOR_CHECK_FAILED : R.NO_PROXY }
    // Anything other than this config's own opening value blocks, including
    // 'unknown': a freshly started browser must not pass traffic over an
    // unverified proxy.
    if (c.health === opens) return { open: true, reason: OPEN_REASON[opens] }
    if (typeof c.health !== 'string') return { open: false, reason: R.PROXY_DOWN }
    const why = CLOSED_REASON[c.provider]
    const health = Object.hasOwn(OPEN_REASON, c.health) ? 'unknown' : c.health
    return { open: false, reason: Object.hasOwn(why, health) ? why[health] : R.PROXY_DOWN }
  }

  // WebRTC has to be held at proxy_only by this extension. Another extension
  // or a policy holding it there can change it at any moment. The value is
  // compared too, since after a pref changed by hand Firefox still names us
  // the holder.
  /** @param {unknown} setting @returns {boolean} */
  function webrtcLocked (setting) {
    const s = setting && typeof setting === 'object' ? /** @type {Record<string, unknown>} */ (setting) : {}
    return s.value === 'proxy_only' && s.levelOfControl === 'controlled_by_this_extension'
  }

  // off is enough whoever holds it, since other extensions commonly do
  /** @param {unknown} setting @returns {boolean} */
  function prefetchOff (setting) {
    const s = setting && typeof setting === 'object' ? /** @type {Record<string, unknown>} */ (setting) : {}
    return s.value === false
  }

  // Tor carries no UDP, so with WebRTC free a call leaves beside it, and a
  // prefetch lookup would ask the local resolver for a name a page links to.
  // Only a plain true opens, so a setting nobody has read yet blocks.
  /** @param {KillswitchState} state @param {ContainerConfig | undefined} c @returns {string} */
  function torLock (state, c) {
    if (!c || c.provider !== 'tor') return ''
    const locks = state.locks
    if (!locks || locks.webrtc !== true) return R.TOR_WEBRTC
    if (locks.prefetch !== true) return R.TOR_PREFETCH
    return ''
  }

  // the lock first, then the exit
  /** @param {KillswitchState} state @param {ContainerConfig | undefined} c @returns {{ open: boolean, reason: string }} */
  function gateState (state, c) {
    const lock = torLock(state, c)
    return lock ? { open: false, reason: lock } : exitState(c)
  }

  // for the badge and the pages
  /** @param {KillswitchState} state @param {string} id @returns {{ open: boolean, reason: string }} */
  function gateOf (state, id) {
    if (waitsForClose(state, id)) return { open: false, reason: closeReason(state, id) }
    return forcedDirect(state, id) ? { open: true, reason: R.FORCED } : gateState(state, configOf(state, id))
  }

  /**
   * @param {KillswitchState} state
   * @param {GateRequest} req
   * @returns {Verdict}
   */
  function decide (state, req) {
    if (isHelper(state, req)) return v(BLOCK, R.HELPER)

    // 0. A health check must never be blocked by health; if it were, a
    //    container marked down could never be observed recovering and the
    //    killswitch would latch shut for good. Only a token this session
    //    issued counts, once, behind the # of its own address, and only on
    //    this page's own request. Neither is enough alone, since another
    //    extension can read a token. A check off its container's route would
    //    leak and vouch for nothing, and anything else carrying a live token
    //    is stopped.
    const live = issuedFor(state.issued, req.url)
    if (live && live.entry.kind === 'check' && !live.entry.used) {
      const target = live.entry.id
      const pc = typeof target === 'string' && Object.hasOwn(state.containers, target) ? state.containers[target] : undefined
      if (!live.exact || !ours(state, req) || !pc || !routedThrough(req.proxyInfo, pc, /** @type {string} */ (target))) return v(BLOCK, R.REROUTED)
      return v(ALLOW, R.PROBE)
    }

    //    Ahead of the rest, or it would be listed as not ready.
    if (refusesThumbnail(state, req)) return v(BLOCK, R.THUMBNAIL)

    // 1. Until storage is hydrated every container would read as unmanaged
    //    and go direct -- a window that lands exactly on session restore,
    //    when a pile of tabs reloads at once. Fail closed through it.
    //    The same while the stored assignments cannot be read.
    if (!state.ready) return v(BLOCK, state.damaged ? R.DAMAGED : R.NOT_READY)

    //    A look belongs to No container, so with that on an exit that is down
    //    the rules below would stop it, and Tor could never be seen coming
    //    back. It passes once, from this page, to the address its token was
    //    issued for, and only with no proxy on it. Nothing here opens the port
    //    to a page.
    if (live && live.entry.kind === 'look' && !live.entry.used) {
      return ownLook(state, req) && req.proxyInfo == null ? v(ALLOW, R.LOOK) : v(BLOCK, R.REROUTED)
    }

    //    Our own request to the origin of a check in flight that is not that
    //    check. If Firefox ever dropped the fragment, the check would otherwise
    //    leave as an ordinary No container request.
    if (strayCheck(state, req)) return v(BLOCK, R.REROUTED)

    const id = req.cookieStoreId
    const known = typeof id === 'string' && id !== ''
    const c = known ? configOf(state, id) : undefined
    const waits = known && waitsForClose(state, id)

    //    The router sent this nowhere. Letting it on ends in a proxy error, or
    //    in a false takeover alarm if the container has checked out since.
    if (routedNowhere(req.proxyInfo) && req.type !== 'speculative') return v(BLOCK, waits ? closeReason(state, id) : c && !usableProxy(c) && !forcedDirect(state, id) ? R.NO_PROXY : R.NOT_READY)

    // 2. Loopback, once the user has opted in. Sits above the speculative
    //    and unattributed rules on purpose: whoever issued this request, its
    //    destination is this machine, and blocking it breaks every sign-in
    //    flow that hands a token to an app listening on a local port. After
    //    the ready check, so the toggle is only honoured once it has
    //    actually been read. In a managed container only with no proxy on
    //    it: the router strips any there, so one there was put back by
    //    someone else.
    if (state.allowLocal === true && isLoopbackUrl(req.url) && (req.proxyInfo == null || !c)) return v(ALLOW, R.LOOPBACK)

    // 3. Speculative connections carry unreliable tab information, so their
    //    cookieStoreId cannot be trusted. A preconnect never gets here, so the
    //    router uses refusesPreconnect; this is only a backstop.
    if (req.type === 'speculative' && state.strict) return v(BLOCK, R.SPECULATIVE)

    //    Force direct. Only with no proxy on the request, and only if that was
    //    the router's answer for it. One without a note is a load from cache, one
    //    from before Bulkhead reloaded, or one reported before it had a route.
    if (forcedDirect(state, id)) {
      if (req.type === 'speculative') return v(BLOCK, R.SPECULATIVE)
      if (req.routed === true || (req.unrouted === true && req.forced !== true)) return v(BLOCK, R.NOT_READY)
      return req.proxyInfo == null ? v(ALLOW, R.FORCED) : v(BLOCK, R.REROUTED)
    }

    //    Ahead of the exit's own state, and also with no exit read yet.
    if (waits) return v(BLOCK, closeReason(state, id))

    // 4. A container we manage. Deliberately checked before the strict-mode
    //    branches, so relaxing strict can never re-open a container whose
    //    proxy is down; strict governs only the unattributable cases below.
    if (c) {
      const exit = gateState(state, c)
      if (!exit.open) return v(BLOCK, exit.reason)

      // An open exit says nothing about this request's route. Another
      // proxy extension registered after this one can swap in its own proxy,
      // or answer null and strip the proxy altogether -- a direct connection
      // from a container the popup calls protected. Probes never see it:
      // they carry no tab, and extensions that route by tab leave them
      // alone.
      //
      // No proxy at all is a strip only if the router gave the request one.
      // Firefox asks for no route for a load it will serve from cache alone,
      // and never hands loopback to a proxy; neither leaves the machine.
      //
      // A bare request the router did see and gave no exit is neither. Its
      // container was given this exit before the gate ran, so the request is
      // on its way out direct. `unrouted` is also set for a request older than
      // notes the router had to drop (sweepNotes in background.js).
      const via = req.proxyInfo
      if (via == null && req.unrouted === true && !neverProxied(req.url)) return v(BLOCK, R.NOT_READY)
      const offRoute = via == null
        ? req.routed === true && !neverProxied(req.url)
        : !routedThrough(via, c, /** @type {string} */ (id))
      if (!offRoute) return v(ALLOW, exit.reason)
      // Tracking protection reports a request it cancels before routing it,
      // and the router still runs afterwards, so a bare request stamped no
      // later than its route is not a strip. Pages are never cancelled that
      // way. A strip can tie to the millisecond and go unflagged, but it is
      // blocked all the same.
      const early = typeof req.timeStamp === 'number' && typeof req.routedAt === 'number' && req.timeStamp <= req.routedAt
      if (via == null && early && req.type !== 'main_frame') return v(BLOCK, R.PRE_ROUTE)
      return v(BLOCK, R.REROUTED)
    }

    //    Sent out for Force direct, and its container is off it since.
    if (!neverProxied(req.url) && (req.forced === true || (req.maybeForced === true && (req.proxyInfo == null || req.proxyInfo.type === 'direct')))) return v(BLOCK, R.NOT_READY)

    // 5. No container identity at all. It cannot be proven that this did not
    //    originate in a managed container, so strict mode refuses it rather
    //    than let it take the default route.
    if (!known) return state.strict ? v(BLOCK, R.UNATTRIBUTED) : v(ALLOW, R.UNATTRIBUTED)

    // 6. A container we do not manage. Not our business -- this is what
    //    keeps the extension inert for ordinary browsing.
    return v(ALLOW, R.UNMANAGED)
  }

  // For the router, since a preconnect never reaches the gate. Firefox makes
  // none on a proxy answer. A preconnect's label can't be trusted: tabs.update
  // and tabs.create give the caller's context, and the URL bar on a system page
  // gives the default one. With no exit and nothing closed, only a container
  // on Force direct is refused its own.
  /** @param {KillswitchState} state @param {{ type: string, tabId: number, cookieStoreId?: string }} req @returns {boolean} */
  function refusesPreconnect (state, req) {
    if (req.type !== 'speculative') return false
    if (!state.ready) return true
    if (req.cookieStoreId && configOf(state, req.cookieStoreId)) return true
    const closed = state.removed instanceof Set && state.removed.size > 0
    if (!hasExit(state) && !closed) return false
    return state.strict || req.tabId >= 0
  }

  // For the router, ahead of everything but a server check. Reader view,
  // the PDF viewer and Firefox's own requests never reach the gate, so only
  // the router can stop them while settings are unread. No label is let
  // through, since a pinned No container isn't known yet either.
  /** @param {KillswitchState} state @param {{ type: string, tabId: number, cookieStoreId?: string, originUrl?: string, documentUrl?: string }} req @param {boolean} [hadTab] @returns {boolean} */
  function refusesRoute (state, req, hadTab) {
    return !state.ready || refusesPreconnect(state, req) || refusesThumbnail(state, req, hadTab)
  }

  // A tab of a removed container loads nothing, but its page runs, and WebRTC
  // goes by one setting for every tab. So what was held for its exit stays
  // held while its id is on record. Anything not noted as another exit counts
  // as Tor, since one removed before settings were read may have been.
  /** @param {KillswitchState} state @returns {{ any: boolean, tor: boolean }} */
  function removedHold (state) {
    const had = state.removedOn instanceof Map ? [...state.removedOn.values()].filter(on => on !== 'direct') : []
    // a blocked number's stored exit counts like one in force
    if (state.heldExit) for (const c of state.heldExit.values()) if (!isForced(c)) had.push(c.provider === 'tor' ? 'tor' : 'exit')
    return { any: had.length > 0, tor: had.some(on => on !== 'exit') }
  }

  // Whether WebRTC is kept to proxies. Firefox can only do that for every
  // tab at once. null while settings are unread, and then the setting is left alone.
  /** @param {KillswitchState} state @returns {boolean | null} */
  function limitsWebRTC (state) {
    if (!state.ready) return null
    const left = removedHold(state)
    // Tor carries no UDP, so the switch has no say while a container is on
    // Tor, usable or not.
    for (const c of Object.values(state.containers)) {
      if (c && typeof c === 'object' && c.provider === 'tor') return true
    }
    if (left.tor) return true
    if (state.limitWebRTC === false) return false
    return hasExit(state) || left.any
  }

  // while settings are unread too, since nothing can be told apart then
  /** @param {KillswitchState} state @returns {boolean} */
  function anyExit (state) {
    return !state.ready || hasExit(state) || removedHold(state).any
  }

  // a blocked number is all a restart leaves of a deleted container's exit
  /** @param {KillswitchState} state @returns {boolean} */
  function anyExitOrBlock (state) {
    return anyExit(state) || (state.removed instanceof Set && state.removed.size > 0)
  }

  // Firefox's page loads for thumbnails, stopped while any container has an exit
  // or the one they are labelled with is on Force direct.
  // At the router too, since not every load reaches the gate.
  const CONTAINER_LABEL = /^firefox-container-\d+$/
  /** @param {KillswitchState} state @param {{ type?: string, tabId?: number, cookieStoreId?: string, documentUrl?: string }} req @param {boolean} [hadTab] @returns {boolean} */
  function refusesThumbnail (state, req, hadTab) {
    if (req.type !== 'main_frame' || req.tabId !== -1 || hadTab === true) return false
    if (!unnamed(req.documentUrl)) return false
    return typeof req.cookieStoreId === 'string' && CONTAINER_LABEL.test(req.cookieStoreId) && (anyExitOrBlock(state) || forcedDirect(state, req.cookieStoreId))
  }

  // Link Preview fetches the linked page with no container and no tab on
  // it, whichever tab asked, so it would take the default route. Only its
  // header marks it. Refused with Strict off too, since only the preview
  // card needs it.
  /** @param {KillswitchState} state @param {{ type: string, tabId: number, requestHeaders?: { name: string }[] }} req @returns {boolean} */
  function refusesPreview (state, req) {
    if (req.type !== 'main_frame' || req.tabId !== -1) return false
    const marked = Array.isArray(req.requestHeaders)
      && req.requestHeaders.some(h => h && typeof h.name === 'string' && h.name.toLowerCase() === PREVIEW_HEADER)
    return marked && anyExit(state)
  }

  // Firefox asks a certificate authority about a site's certificate with a
  // request of its own (OCSP). It carries no tab and No container's label,
  // whichever container the site was opened in. For a site opened on Tor that
  // tells the authority which site, from the real or VPN address. No
  // webRequest listener is shown it, so the router asks this.
  //
  // A site's worker can send the same content type, and a refusal would tell
  // it that some container is on Tor. So only a request no page or worker can
  // make is refused: no tab, type other, no origin, no document and nobody's
  // third party, as ESR 153 and 160 show their own.
  const STATUS_TYPE = 'application/ocsp-request'
  /** @param {unknown} url @returns {boolean} */
  const unnamed = url => url === undefined || url === null || url === ''
  /** @param {KillswitchState} state @param {{ tabId: number, type?: string, method?: string, cookieStoreId?: string, originUrl?: string, documentUrl?: string, thirdParty?: boolean, requestHeaders?: { name: string, value?: string }[] }} req @returns {boolean} */
  function refusesStatus (state, req) {
    if (!req || typeof req !== 'object' || req.tabId !== -1 || req.method !== 'POST') return false
    if (req.type !== 'other' || !unnamed(req.originUrl) || !unnamed(req.documentUrl) || req.thirdParty === true) return false
    const marked = Array.isArray(req.requestHeaders) && req.requestHeaders.some(h => h && typeof h.name === 'string' && typeof h.value === 'string'
      && h.name.toLowerCase() === 'content-type' && h.value.split(';')[0].trim().toLowerCase() === STATUS_TYPE)
    if (!marked) return false
    if (!state.ready) return true
    if (!Object.values(state.containers).some(c => c && typeof c === 'object' && c.provider === 'tor')) return false
    const id = req.cookieStoreId
    return !usableProxy(typeof id === 'string' && id !== '' ? configOf(state, id) : undefined)
  }

  const PASSKEY_PATH = '/.well-known/webauthn'
  /** @param {string} url @returns {boolean} */
  function atPasskeyPath (url) {
    try {
      const { protocol, pathname } = new URL(url)
      return protocol === 'https:' && pathname === PASSKEY_PATH
    } catch {
      return false
    }
  }

  // Firefox's own request for a site's list of related origins for passkeys.
  // The router sends it nowhere while any container has an exit. One refused
  // before stays so, and so does one that may have been.
  /** @param {KillswitchState} state @param {{ url: string, tabId: number, type?: string, method?: string, cookieStoreId?: string, originUrl?: string, documentUrl?: string, thirdParty?: boolean }} req @param {boolean} [before] @param {boolean} [maybe] @returns {boolean} */
  function refusesPasskeyLookup (state, req, before, maybe) {
    if (before === true) return true
    if (!req || typeof req !== 'object' || req.tabId !== -1 || req.method !== 'GET' || req.type !== 'xmlhttprequest') return false
    if (!unnamed(req.originUrl) || !unnamed(req.documentUrl)) return false
    if (maybe === true) return true
    if (req.thirdParty === true) return false
    const id = req.cookieStoreId
    if (typeof id === 'string' && id !== '' && id !== 'firefox-default') return false
    return atPasskeyPath(req.url) && anyExitOrBlock(state)
  }

  /** @param {RouteInfo | null | undefined} via @returns {boolean} */
  function routedNowhere (via) {
    return Boolean(via && via.host === UNROUTABLE_HOST)
  }

  /** @param {'allow' | 'block'} verdict @param {string} reason @returns {Verdict} */
  function v (verdict, reason) {
    return { verdict, reason }
  }

  const api = { decide, configOf, isHelper, waitsForClose, closesFirst, forcedDirect, hasExit, exitState, gateState, gateOf, torLock, webrtcLocked, prefetchOff, opensWith, startingHealth, OPENS, OPEN_REASONS, refusesRoute, refusesPreconnect, limitsWebRTC, removedHold, refusesThumbnail, refusesPreview, refusesStatus, refusesPasskeyLookup, routedNowhere, UNROUTABLE_HOST, ours, issuedFor, strayCheck, ownLook, isLoopbackUrl, neverProxied, probeTraversed, routedThrough, usableProxy, R, PROBE_MARKER, TOR_USERNAME, ALLOW, BLOCK }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else {
    Object.assign(root, api)
  }
})(globalThis)
