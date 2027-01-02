'use strict'
// Small presentation helpers shared by the pages. Pure, so the time logic
// stays testable; callers pass the clock in.
;(function (root) {
  /** @param {number | undefined} ts @param {number} now @returns {string} */
  function timeAgo (ts, now) {
    if (!ts) return ''
    const s = Math.max(0, Math.floor((now - ts) / 1000))
    if (s < 5) return 'just now'
    if (s < 60) return `${s}s ago`
    const m = Math.floor(s / 60)
    if (m < 60) return `${m}m ago`
    const h = Math.floor(m / 60)
    if (h < 24) return `${h}h ago`
    return `${Math.floor(h / 24)}d ago`
  }

  // a title stays as it was drawn, so an age in it would go wrong
  /** @param {number | undefined} ts @param {StatusContext} x @returns {string} */
  function clockTime (ts, x) {
    if (!ts || !Number.isFinite(ts) || Math.abs(ts) > 8.64e15) return ''
    const day = new Intl.DateTimeFormat(x.locale, { timeZone: x.zone, day: 'numeric', month: 'short' })
    const time = new Intl.DateTimeFormat(x.locale, { timeZone: x.zone, timeStyle: 'short' }).format(ts)
    const on = day.format(ts)
    return on === day.format(x.now) ? `at ${time}` : `on ${on} at ${time}`
  }

  // Gecko error constants are for the issue tracker, not for someone whose
  // browsing just stopped. The code is kept, but demoted. Hedged, too: a
  // refused connection also covers a drained server or a closed port, and
  // Mullvad's SOCKS relays do not authenticate.
  //
  // Anything added here that mentions Mullvad needs its own entry in the
  // custom table below, which falls through to this one.
  /** @type {Record<string, string>} */
  const ERROR_TEXT = Object.assign(Object.create(null), {
    NS_ERROR_PROXY_CONNECTION_REFUSED: 'Nothing answered at this exit. Usually that means the Mullvad app is not connected.',
    NS_ERROR_UNKNOWN_PROXY_HOST: 'Could not find this exit\'s address. Usually that means the Mullvad app is not connected.',
    NS_ERROR_PROXY_BAD_GATEWAY: 'This exit answered with an error.',
    NS_ERROR_PROXY_GATEWAY_TIMEOUT: 'This exit did not answer in time.',
    NS_ERROR_NET_TIMEOUT: 'This exit did not answer in time.',
    NS_ERROR_PROXY_AUTHENTICATION_FAILED: 'This exit refused the connection. Usually that means Firefox reached it from outside the Mullvad tunnel.',
    NS_ERROR_SOCKS5_BAD_CONNECT: 'This exit rejected the connection.',
    NS_ERROR_NET_RESET: 'The connection to this exit was dropped part way through.',
    NS_ERROR_CONNECTION_REFUSED: 'This exit refused to open the connection.',
    NS_ERROR_ABORT: 'The connection to this exit ended before it finished.',
    NS_BINDING_ABORTED: 'The connection to this exit ended before it finished.'
  })

  // The same Gecko constants, read against a server the user runs. There is
  // no Mullvad app to blame, and a wrong password is a failure mode relays
  // cannot have -- Mullvad's SOCKS relays do not authenticate at all.
  /** @type {Record<string, string>} */
  const CUSTOM_ERROR_TEXT = Object.assign(Object.create(null), {
    NS_ERROR_PROXY_CONNECTION_REFUSED: 'Nothing answered at this exit. Check it is running, on that port.',
    NS_ERROR_UNKNOWN_PROXY_HOST: 'Could not find this exit\'s address. Check the hostname, or use an IP address.',
    NS_ERROR_PROXY_AUTHENTICATION_FAILED: 'This exit refused the username and password saved for it.',
    NS_ERROR_SOCKS5_BAD_CONNECT: 'This exit rejected the connection. If it needs a username and password, check them.',
    NS_ERROR_NET_RESET: 'The connection to this exit was dropped part way through. Check it is still running.',
    NS_ERROR_CONNECTION_REFUSED: 'This exit refused to open the connection. Check it is running, on that port.'
  })

  /**
   * Plain-language half of a health detail, or '' when there is nothing
   * worth saying beyond the raw value.
   * @param {string | undefined} detail
   * @param {boolean} [custom] the exit is the user's own, not a relay
   * @returns {string}
   */
  function explainDetail (detail, custom) {
    if (!detail) return ''
    if (custom && CUSTOM_ERROR_TEXT[detail]) return CUSTOM_ERROR_TEXT[detail]
    if (ERROR_TEXT[detail]) return ERROR_TEXT[detail]
    // no ", so it was blocked" here: this renders under a pill or heading
    // that already says Blocked, and saying it twice reads as a stutter
    if (detail.startsWith('expected ')) return 'Traffic came out at a different server than the one set for this container.'
    if (/timed out|timeout/i.test(detail)) return 'This exit did not answer in time.'
    if (/NetworkError|Failed to fetch/i.test(detail)) return 'This exit could not be reached.'
    // Every Gecko constant, not just the NS_ERROR ones: NS_BINDING_ABORTED
    // and its neighbours would otherwise be handed to the user as-is, and
    // rawDetail would then suppress the very line that explains them.
    if (/^NS_/.test(detail)) return 'The connection to this exit failed.'
    return detail
  }

  /** @param {string | undefined} detail @param {boolean} [custom] @returns {string} */
  function rawDetail (detail, custom) {
    return detail && explainDetail(detail, custom) !== detail ? detail : ''
  }

  // direction marks, embeddings, overrides and isolates
  const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g
  // letters that run right to left
  const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u

  // drawn without control characters and direction marks, so a name can't
  // turn the words around it
  /** @param {unknown} name @returns {string} */
  function plain (name) {
    return typeof name === 'string' ? name.replace(/\p{Cc}/gu, '').replace(BIDI, '') : ''
  }

  // a name that runs right to left is shut into an isolate, or a number after
  // it would be drawn before it
  /** @param {unknown} name @returns {string} */
  function shown (name) {
    const s = plain(name)
    return RTL.test(s) ? `\u2068${s}\u2069` : s
  }

  const BUILTIN_NAMES = ['no container', 'private windows']

  /** @param {unknown} id @param {unknown} name @returns {boolean} */
  function likeBuiltin (id, name) {
    if (typeof id !== 'string' || !id.startsWith('firefox-container-') || typeof name !== 'string') return false
    const looks = name.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
    return BUILTIN_NAMES.includes(looks)
  }

  /** @type {Record<string, string>} */
  const REASON_LABEL = Object.assign(Object.create(null), {
    'proxy-down': 'Exit not answering',
    'proxy-unverified': 'Checking',
    'closing': 'Switching',
    'close-failed': 'Switching failed',
    'misrouted': 'Came out at the wrong exit',
    'rerouted': 'Another proxy took over',
    'check-taken': 'Another proxy took the check',
    // Bulkhead's own startup, not the browser's: the same state shows up on
    // a plain extension reload, when Firefox never restarted.
    'not-ready': 'Bulkhead was still starting',
    'assignments-damaged': 'Saved settings damaged',
    // states of the blocked page, not ones the gate gives
    'no-exit-since-reset': 'No exit since the reset',
    'container-gone': 'Container deleted',
    'container-held': 'No exit chosen',
    'container-freed': 'No exit set',
    'container-direct': 'Force direct is on',
    'unattributed': 'No container given',
    'speculative': 'Speculative connection',
    'preview': 'Link preview',
    'no-proxy': 'No exit set',
    'tor-down': 'Tor is not running',
    'tor-checking': 'Checking',
    'tor-not-exit': 'Not a Tor exit',
    'tor-check-failed': 'Check failed',
    'check-failed': 'Check failed',
    'pages-failing': 'Pages failing',
    'tor-webrtc': 'WebRTC could leak',
    'tor-prefetch': 'Prefetching is on',
    'error': 'Bulkhead error, blocked to be safe'
  })

  /** @param {string} reason @returns {string} */
  function reasonLabel (reason) {
    return REASON_LABEL[reason] || reason
  }

  const PAGE_STATES = new Set(['no-exit-since-reset', 'container-gone', 'container-held', 'container-freed', 'container-direct'])

  // anyone can write the page's address, and the reason comes from it
  /** @param {unknown} reason @returns {boolean} */
  function knownReason (reason) {
    return typeof reason === 'string' && !PAGE_STATES.has(reason) && typeof REASON_LABEL[reason] === 'string'
  }

  // what is no sentence (`bad assignment`, `refused`) was never meant for a page to show
  /** @param {unknown} out @param {string} fallback @returns {string} */
  function refusal (out, fallback) {
    const error = out && typeof out === 'object' ? /** @type {{ error?: unknown }} */ (out).error : undefined
    return typeof error === 'string' && /^[A-Z][^]*\.$/.test(error) && error.includes(' ') ? error : fallback
  }

  /** @type {Record<string, string>} */
  const FAILED = {
    assign: 'Could not set this exit. Try again.',
    circuit: 'Could not start a new circuit. Try again.',
    remove: 'Could not remove this exit. Try again.',
    allow: 'Could not allow this container without an exit.',
    setting: 'Could not change this setting.',
    direct: 'Could not turn on Force direct. Try again.',
    undirect: 'Could not turn off Force direct. Try again.'
  }
  const NO_CONTAINER = 'This container no longer exists, so it cannot be given an exit.'
  const FULL = 'Bulkhead already keeps 1,000 deleted containers blocked and has no room for another. This exit stays set, and tabs still open in the container keep using it.'
  const UNSAID = 'Nothing was changed. Bulkhead could not find out whether this container still exists.'
  const LISTED = 'Nothing was changed. Firefox now lists a container here.'
  const CHANGED = 'Nothing was changed. Firefox now lists a container with another name here.'
  const MADE = {
    refusal: 'Nothing was changed. Firefox has given out this container\'s number more than once. Restart Firefox, then try again.',
    line: 'Firefox has given out this container\'s number more than once, so this exit cannot be removed until Firefox restarts.'
  }
  const OTHER_EXIT = 'Nothing was changed. Another exit is set here now.'
  const UNSAVED = 'The deleted container\'s exit is off for now, but Bulkhead may not have saved that. If the exit is back after a restart, remove it again.'

  // an exit with an unreadable host must stay removable
  /** @param {unknown} shown @param {unknown} now @returns {boolean} */
  function otherExit (shown, now) {
    return typeof shown === 'string' && typeof now === 'string' && shown !== '' && now !== '' && shown !== now
  }

  /**
   * @param {'assign' | 'circuit' | 'remove' | 'setting' | 'allow' | 'direct' | 'undirect'} what
   * @param {unknown} out
   * @param {boolean} [inTab]
   * @returns {string}
   */
  function failed (what, out, inTab) {
    const code = out && typeof out === 'object' ? /** @type {{ code?: unknown }} */ (out).code : undefined
    if (what === 'assign' && code === 'gone') return inTab ? `${NO_CONTAINER} Close this tab.` : NO_CONTAINER
    if ((what === 'direct' || what === 'undirect') && code === 'gone') return `This container no longer exists.${inTab ? ' Close this tab.' : ''}`
    if (what === 'direct' && code === 'row') return DIRECT.refusal
    // it stands for a renamed container too
    if (what === 'direct' && code === 'made') return DIRECT.restart
    return refusal(out, FAILED[what])
  }

  // lower case: it follows "Blocked: " in the badge title
  /** @param {string} via host:port, or '' when the request had no proxy at all @returns {string} */
  function rerouteText (via) {
    return via
      ? `another proxy (${plain(via)}) tried to take this tab's traffic`
      : 'another proxy setting tried to send this tab\'s traffic direct'
  }

  // the pill for an exit that checks out while another proxy holds the route
  const REROUTED_PILL = 'Blocked: another proxy'

  /** @param {{ host: string }} c @returns {string} */
  function torName (c) {
    return c.host === 'tor:browser' ? 'Tor Browser\'s Tor' : 'Tor'
  }

  // one added with no name was labelled by its port, and every surface says the port already
  /** @param {{ user?: unknown, label?: unknown, port?: unknown } | undefined} port @returns {string} */
  function torLabel (port) {
    if (!port || typeof port !== 'object' || port.user !== true || typeof port.label !== 'string') return ''
    return port.label !== `port ${port.port}` ? port.label : ''
  }

  // What to call an exit in prose: relays by hostname, the tunnel endpoint
  // by its role, custom exits by whatever the user named them, a Tor by its
  // port.
  /** @param {ContainerConfig} c @returns {string} */
  function exitName (c) {
    if (c.provider === 'tor') return `${torName(c)}, port ${c.port}`
    if (c.custom || c.provider === 'custom') return c.label || 'custom exit'
    if (c.host === 'mullvad-direct') return 'Mullvad tunnel exit'
    return c.host
  }

  // as the name reads inside a sentence
  /** @type {Record<string, string>} */
  const SERVICE = Object.assign(Object.create(null), {
    torproject: 'the Tor Project',
    mullvad: 'Mullvad',
    reach: 'Mozilla',
    wtfismyip: 'wtfismyip',
    identme: 'ident.me',
    ipify: 'ipify',
    own: 'your URL',
    onion: 'the onion address'
  })

  /** @param {{ check?: unknown }} c @returns {string} */
  function service (c) {
    return (typeof c.check === 'string' && SERVICE[c.check]) || ''
  }

  /** @param {string} name @returns {string} */
  function atStart (name) {
    return /^(the|your) /.test(name) ? name[0].toUpperCase() + name.slice(1) : name
  }

  const CHECKING = 'Checking this exit. Traffic here is blocked until the check passes.'
  const NOT_ANSWERING = 'This exit is not answering.'
  const NO_CHECK = 'No check is set for this exit. Choose one in Settings.'
  const MOVED = 'moved-to-https'
  const HTTPS_ONLY = 'https-only-mode'
  /** @type {Record<string, { short: string, fix: string, advice: string }>} */
  const MOVED_WORDS = Object.assign(Object.create(null), {
    [MOVED]: {
      short: 'Firefox changed the check address to https, so the check was not sent.',
      fix: 'Use the https:// address for this check, or choose another check.',
      advice: 'In Settings, use the https:// address for this check, or choose another check. Firefox changed the address to https, so the check was not sent.'
    },
    [HTTPS_ONLY]: {
      short: 'Firefox\'s HTTPS-Only Mode changed the check address to https, so the check was not sent.',
      fix: 'In Firefox\'s settings, add an exception for that address or turn the mode off.',
      advice: 'In Firefox\'s settings, add an exception for the check address or turn off HTTPS-Only Mode. Then press Re-check and retry. The mode changed the address to https, so the check was not sent.'
    }
  })
  const SEEN_STALE_MS = 10 * 60 * 1000

  /** @param {string} look @param {string} pill @param {string} line @param {string} title @param {string} [ip] @returns {Status} */
  function flowing (look, pill, line, title, ip = '') {
    return { look, pill, line, reason: '', note: '', short: '', raw: '', retry: '', badge: { text: '', title }, ip, warn: false }
  }

  /**
   * @param {string} reason
   * @param {string} pill
   * @param {string} line
   * @param {string} short
   * @param {{ note?: string, raw?: string, retry?: string, ip?: string, warn?: boolean }} [more]
   * @returns {Status}
   */
  function stopped (reason, pill, line, short, more = {}) {
    const warn = more.warn === true
    const said = short.endsWith('.') ? short : `${short[0].toUpperCase()}${short.slice(1)}.`
    return {
      look: warn ? 'unknown' : 'down',
      pill,
      line,
      reason,
      note: more.note || short,
      short,
      raw: more.raw || '',
      retry: more.retry || '',
      badge: { text: warn ? '?' : '!', title: `${pill}. ${said}` },
      ip: more.ip || '',
      warn
    }
  }

  // for a row that was given its first exit
  const CLOSING = {
    pill: 'Blocked: switching',
    failPill: 'Blocked: switching failed',
    runs: {
      short: 'Closing old connections. A tab opens and closes by itself.',
      note: 'Closing connections opened here before an exit was set. A tab opens and closes by itself, and pages load again in about four seconds.'
    },
    /** @type {Record<string, { short: string, note: string, made?: { short: string, note: string } }>} */
    fail: Object.assign(Object.create(null), {
      'failed': {
        short: 'Bulkhead could not finish closing old connections. Press Try again, restart Firefox or remove the exit.',
        note: 'Bulkhead could not finish closing connections opened here before an exit was set. Press Try again. If this stays blocked, restart Firefox or remove the exit.',
        made: {
          short: 'Bulkhead could not finish closing old connections. Press Try again, or restart Firefox.',
          note: 'Bulkhead could not finish closing connections opened here before an exit was set. Press Try again. If this stays blocked, restart Firefox.'
        }
      },
      'closed': {
        short: 'The tab was closed too early, by you or another extension. Press Try again, or restart Firefox.',
        note: 'The tab Bulkhead opened was closed too early, by you or another extension. Press Try again and leave the tab open. If this stays blocked, restart Firefox.'
      },
      'isolation': {
        short: 'First-party isolation was on in Firefox, so Bulkhead cannot finish switching. Restart Firefox, or remove the exit.',
        note: 'First-party isolation was on in Firefox, so Bulkhead cannot make sure that old connections are closed. Restart Firefox, or remove the exit.',
        made: {
          short: 'First-party isolation was on in Firefox, so Bulkhead cannot finish switching. Restart Firefox.',
          note: 'First-party isolation was on in Firefox, so Bulkhead cannot make sure that old connections are closed. Restart Firefox.'
        }
      },
      'unread': {
        short: 'Bulkhead could not find out whether first-party isolation is on in Firefox, so it cannot finish switching. Restart Firefox, or remove the exit.',
        note: 'Bulkhead could not find out whether first-party isolation is on in Firefox, so it cannot finish switching. Restart Firefox, or remove the exit.',
        made: {
          short: 'Bulkhead could not find out whether first-party isolation is on in Firefox, so it cannot finish switching. Restart Firefox.',
          note: 'Bulkhead could not find out whether first-party isolation is on in Firefox, so it cannot finish switching. Restart Firefox.'
        }
      },
      'tabs-off': {
        short: 'Container Tabs are off in Firefox, so Bulkhead cannot open its tab. Turn them on, then press Try again.',
        note: 'Container Tabs are off in Firefox, so Bulkhead cannot open the tab that closes old connections. Turn them on, then press Try again.'
      }
    }),
    other: 'If another extension also sets a proxy here, turn that off first.',
    again: 'Try again opens a tab here once more, and it closes by itself.',
    left: 'The exit was removed before Bulkhead finished switching. Open the page again to load it without an exit.'
  }

  // a number given out twice cannot go back to no exit
  /** @param {ContainerView} c @param {boolean} [priv] the row is Private windows @param {boolean} [made] @returns {{ pill: string, short: string, note: string, retry: string }} */
  function closingWords (c, priv, made) {
    if (c.gate.reason === 'close-failed') {
      const words = CLOSING.fail[c.closeWhy || ''] || CLOSING.fail.failed
      const { short, note } = (made && words.made) || words
      return { pill: CLOSING.failPill, short, note, retry: canRetry(c) ? 'Try again' : '' }
    }
    if (c.closeWhy !== 'window') return { pill: CLOSING.pill, ...CLOSING.runs, retry: '' }
    const short = `Waiting for a ${priv ? 'private' : 'normal'} window. Open one and the rest happens by itself.`
    return { pill: CLOSING.pill, short, note: `${short} Bulkhead needs it for the tab that closes old connections.`, retry: '' }
  }

  // stands beside "Try again"
  /** @param {ContainerView} c @returns {string} */
  function closingMore (c) {
    if (closingOf(c) !== 'close-failed' || !canRetry(c)) return ''
    const known = c.closeWhy !== 'failed' && Object.hasOwn(CLOSING.fail, c.closeWhy || '')
    return `${known ? '' : `${CLOSING.other} `}${CLOSING.again}`
  }

  /** @param {ContainerView} c @param {StatusContext} x @returns {TorPortView | undefined} */
  function looked (c, x) {
    return x.port && x.port.port === c.port ? x.port : undefined
  }

  /** @param {ContainerView} c @param {StatusContext} x @returns {Status} */
  function flowingStatus (c, x) {
    const when = timeAgo(c.healthAt, x.now)
    const name = exitName(c)
    const why = c.gate.reason

    if (onDirect(c)) {
      const st = flowing('direct', DIRECT.pill, '', DIRECT.badge)
      return { ...st, badge: { ...st.badge, text: '→' } }
    }
    if (c.provider === 'tor') {
      if (why === 'unchecked') {
        const port = looked(c, x)
        if (port && port.found === true) {
          const asked = timeAgo(port.askedAt, x.now)
          return flowing('neutral tor', 'Sent to Tor', `Tor seems to be running on port ${c.port}${asked ? ` · checked ${asked}` : ''}`, `Sent to ${name}`)
        }
        const line = port && port.found !== undefined
          ? 'Bulkhead cannot see whether Tor is listening there.'
          : 'Bulkhead has not looked for Tor since Firefox started.'
        return flowing('neutral tor', `Sent to port ${c.port}`, line, `Sent to port ${c.port}`)
      }
      const title = `On ${name}`
      if (why !== 'ok') {
        const line = c.check === 'onion' ? 'reached an onion address' : 'traffic passes · checked'
        return flowing('neutral tor seen', 'On Tor', when ? `${line} ${when}` : line, title)
      }
      // said only for a check made from this tab's site
      const site = x.perSite === true && x.forSite === true
      if (!c.exitIp) return flowing('neutral tor seen', 'On Tor', `new circuit${site ? ' for this site' : ''} · its address has not been seen`, title)
      const seen = `address ${site ? 'for this site ' : ''}last seen ${c.exitIp}`
      const at = clockTime(c.healthAt, x)
      const stale = x.now - (c.healthAt || 0) > SEEN_STALE_MS
      const line = `${seen}${when ? ` · ${when}` : ''}${c.check === 'torproject' ? ' · listed as a Tor exit' : ''}${stale ? ' · may have changed' : ''}`
      return flowing('neutral tor seen', 'On Tor', line, `${title} · ${seen}${at ? ` ${at}` : ''}`, c.exitIp)
    }

    // green is a check through the exit that returned its address, and
    // Mullvad's own answer names the server instead
    const by = c.provider === 'mullvad' ? 'Mullvad' : c.provider === 'custom' && c.exitIp ? service(c) : ''
    if (why === 'ok' && c.health === 'up' && by) {
      const at = clockTime(c.healthAt, x)
      const verified = `verified by ${by}${when ? ` ${when}` : ''}`
      return flowing('up', 'Protected', c.exitIp ? `address ${c.exitIp} · ${verified}` : verified, `Protected: ${name}${c.exitIp ? ` · address ${c.exitIp}` : ''}${at ? ` · checked ${at}` : ''}`, c.exitIp || '')
    }
    if (why === 'unchecked') return flowing('neutral', 'Routed: not checked', 'checks are off · nothing has been verified since Firefox started', `Routed, not checked: ${name}`)
    return flowing('neutral', 'Routed: reachable', `traffic passes · where it comes out is not known${when ? ` · checked ${when}` : ''}`, `Routed, reachable: ${name}`)
  }

  /** @param {ContainerView} c @param {StatusContext} x @returns {Status} */
  function stoppedStatus (c, x) {
    const why = c.gate && typeof c.gate.reason === 'string' && c.gate.reason ? c.gate.reason : 'error'
    const tor = c.provider === 'tor'
    const own = c.provider !== 'mullvad'
    const when = timeAgo(c.healthAt, x.now)
    const last = when ? `last checked ${when}` : 'not checked yet'
    const detail = explainDetail(c.healthDetail, own)
    const raw = rawDetail(c.healthDetail, own)
    const who = service(c)

    switch (why) {
      case 'closing':
      case 'close-failed': {
        const w = closingWords(c, x.priv, x.made)
        return stopped(why, w.pill, '', w.short, { note: w.note, retry: w.retry, warn: why === 'closing' })
      }
      case 'proxy-unverified':
        return stopped(why, 'Blocked: checking', last, detail || CHECKING, { note: CHECKING, raw, warn: true })
      case 'tor-checking':
        if (!who) break
        return stopped(why, 'Blocked: checking', '', `waiting for ${who} to answer through port ${c.port}`, {
          note: `Waiting for ${who} to answer through port ${c.port}. Traffic here is blocked until it does.`,
          warn: true
        })
      case 'proxy-down':
        if (c.health !== 'down') break
        return stopped(why, 'Blocked: exit not answering', last, detail || NOT_ANSWERING, { raw })
      case 'misrouted':
        return stopped(why, 'Blocked: wrong exit', last, detail || NOT_ANSWERING, { raw })
      case 'check-taken':
        return stopped(why, REROUTED_PILL, last, detail || NOT_ANSWERING, { raw })
      case 'tor-down': {
        const port = looked(c, x)
        const asked = timeAgo((port && port.askedAt) || c.healthAt, x.now)
        const line = asked ? `last checked ${asked}` : ''
        // alive again, but only a press may start the chosen check
        if (c.check !== 'local' && port && (port.found === true || port.found === null)) {
          return stopped(why, 'Blocked: check not run yet', line, `Something is listening on port ${c.port} again. Press Re-check.`)
        }
        if (c.port === 9150) return stopped(why, 'Blocked: Tor is not running', line, 'Nothing is listening on port 9150. Tor Browser only keeps that port open while it is running.')
        const short = `Nothing is listening on port ${c.port}.`
        return stopped(why, 'Blocked: Tor is not running', line, short, { note: `${short} Start Tor on this computer, then press Re-check.` })
      }
      case 'tor-not-exit':
        if (!c.exitIp) break
        return stopped(why, 'Blocked: not a Tor exit', last, `The Tor Project does not list ${c.exitIp} as a Tor exit. A new exit can take a while to be listed.`, { retry: 'Try again', ip: c.exitIp })
      case 'tor-check-failed':
      case 'check-failed': {
        // the gate gives the same reason for a check nobody can run
        const silent = c.health === 'checkfail' || (tor && c.health === 'misrouted')
        if (!who || !silent) return stopped(why, 'Blocked: check failed', last, NO_CHECK)
        const moved = MOVED_WORDS[c.healthDetail || '']
        if (moved) return stopped(why, 'Blocked: check failed', last, moved.short, { note: `${moved.short} ${moved.fix}` })
        const short = tor
          ? `${atStart(who)} did not answer through port ${c.port}. Either Tor has not connected or that service is down.`
          : `${atStart(who)} did not answer through ${exitName(c)}. Either the exit is down or that service is.`
        return stopped(why, 'Blocked: check failed', last, short, { note: `${short} Press Re-check, or choose another check.` })
      }
      case 'tor-webrtc': {
        const short = 'Something else controls WebRTC in Firefox, so a call from here would show your real or VPN address.'
        return stopped(why, 'Blocked: WebRTC could leak', '', short, { note: `${short} Switch that off, and this opens by itself.` })
      }
      case 'tor-prefetch': {
        const short = 'Something else keeps prefetching on in Firefox, so the name of a link could be looked up outside Tor.'
        return stopped(why, 'Blocked: prefetching is on', '', short, { note: `${short} Switch that off, and this opens by itself.` })
      }
      case 'pages-failing':
        return stopped(why, 'Blocked: pages failing', when ? `last page failed ${when}` : '', 'pages stopped loading through it', {
          note: `Pages stopped loading through ${exitName(c)}. Its checks are off, so that is all Bulkhead knows. Check that it is running, then press Try again.`,
          retry: 'Try again'
        })
    }
    // An unrecognised state must not render as the most reassuring label in
    // the set; fail loud instead.
    return stopped(why, 'Blocked: unknown state', last, detail || NOT_ANSWERING, { raw })
  }

  // The one place a status is put into words, so the popup, the table, the
  // blocked page and the badge can't disagree. Consequence first, cause
  // second. "Blocked" appears in every state where traffic is not moving, so
  // the meaning survives colour blindness, forced-colors and a screen reader.
  /**
   * @param {ContainerView | undefined} c
   * @param {StatusContext} x
   * @returns {Status}
   */
  function status (c, x) {
    if (!c) return flowing('off', 'Not protected', '', 'Not protected: no exit set here')
    if (!c.gate || c.gate.open !== true) return stoppedStatus(c, x)
    const st = flowingStatus(c, x)
    if (!x.takeover) return st
    return { ...st, look: 'down', pill: REROUTED_PILL, reason: 'rerouted', badge: { text: '!', title: `Blocked: ${rerouteText(x.takeover.via)}` } }
  }

  const STRAIGHT = 'your ordinary connection (the Mullvad app if it is connected, your internet provider if no VPN is)'
  // where traffic goes with no exit
  const ORDINARY = `a proxy if Firefox or another extension sets one, and otherwise ${STRAIGHT}`

  const DIRECT = {
    name: 'Force direct',
    tabName: 'No exit',
    pill: 'Not protected: direct',
    badge: 'Not protected: direct, no proxy is used here',
    cell: 'no proxy',
    tab: 'not protected',
    tabOn: 'in use',
    ways: 'Without an exit',
    follow: 'Follow Firefox',
    followText: 'Uses any proxy set in Firefox or by another extension.',
    text: 'Skips any proxy set in Firefox or by another extension.',
    foot: 'With no proxy, sites can see the Mullvad app\'s address if the app is connected, or your internet provider\'s if no VPN is.',
    /** @param {string} name */
    follows: name => `${plain(name).length > 18 ? 'This container' : name} follows Firefox now.`,
    what: 'Skips any proxy that is set.',
    on: 'Turn on Force direct',
    tooTaken: 'To use that proxy here, turn off Force direct.',
    rows: [
      ['Route', 'Your ordinary connection', 'The Mullvad app if it is connected, your internet provider if no VPN is.'],
      ['Proxy', 'None', 'Neither from Firefox\'s settings nor from another extension.']
    ],
    taken: 'Set to use no proxy',
    choose: 'Choose exit',
    off: 'Turn off Force direct',
    offTip: `With Force direct off, the container uses ${ORDINARY}.`,
    made: 'Firefox has given out this container\'s number more than once, so Force direct cannot be turned off until Firefox restarts.',
    refusal: 'Nothing was changed. Force direct is not available here.',
    restart: 'Nothing was changed. Restart Firefox, then turn on Force direct. This container was renamed, or Firefox has given out its number more than once.',
    help: 'What Force direct does',
    facts: [
      'Follow Firefox uses any proxy set in Firefox or by another extension. Force direct skips it.',
      'Useful when Firefox\'s proxy leads nowhere on purpose, to stop whatever has no exit.'
    ],
    /** @param {string} name */
    saidNone: name => `${name}: not protected. No exit is set.`,
    /** @param {string} name */
    saidOn: name => `${name}: not protected, direct. Force direct is on and no proxy is used.`,
    /** @param {string} name @param {string} exit */
    saidOff: (name, exit) => `${name}: Force direct is off. ${exit ? `Exit set: ${exit}.` : 'Not protected, no exit is set.'}`
  }

  /** @param {{ provider?: unknown } | undefined} c @returns {boolean} */
  const onDirect = c => c !== undefined && c.provider === 'direct'

  /** @param {string} name @returns {string} */
  const briefly = name => plain(name).length > 18 ? 'this container' : name

  /** @param {string} id @param {{ made: string[], unlisted: string[] }} snap @returns {boolean} */
  function mayDirect (id, snap) {
    return /^firefox-container-\d+$/.test(id) && !snap.made.includes(id) && !snap.unlisted.includes(id)
  }

  // the background takes a press for Force direct only with the word for what is there
  /** @param {{ host?: unknown } | undefined} c @param {boolean} closed @returns {string} */
  function wordFor (c, closed) {
    if (closed) return 'closed'
    if (!c) return 'none'
    return typeof c.host === 'string' && c.host ? c.host : 'unreadable'
  }

  /** @param {string} word @param {boolean | undefined} ticked "Do not show again" @returns {boolean} */
  function asksDirect (word, ticked) {
    return word !== 'none' && ticked !== true
  }

  /** @param {ContainerConfig} c @returns {string} */
  function onWords (c) {
    return onDirect(c) ? DIRECT.name : c.provider === 'tor' ? 'Tor' : c.provider === 'custom' ? exitName(c) : 'Mullvad'
  }

  /** @param {string} who @param {ContainerView} c @param {string} short what its status says @returns {string} */
  function closingSaid (who, c, short) {
    if (closingOf(c) !== 'closing') return `${who}: still blocked. ${short}`
    return `${who}: exit set${c.host ? `, ${exitName(c)}` : ''}. ${c.closeWhy ? `Blocked. ${short}` : 'Blocked for a few seconds while old connections are closed.'}`
  }

  // a step that runs ends by itself, and after these two another try ends the same way
  /** @param {ContainerView} c @returns {boolean} */
  function canRetry (c) {
    return closingOf(c) !== 'closing' && !(closingOf(c) === 'close-failed' && ['isolation', 'unread'].includes(c.closeWhy || ''))
  }

  // Whether an exit chosen now makes Bulkhead open its tab. The background
  // judges again and refuses with the code "tell" what this page got wrong.
  /** @param {{ provider?: unknown, host?: unknown, gate?: { open?: unknown, reason?: unknown } } | undefined} c @param {boolean} [always] every window is always private, so no tab is opened @returns {boolean} */
  function tellsFirst (c, always) {
    if (always) return false
    return !c || !c.host || c.host === 'direct' || closingOf(c) === 'close-failed'
  }

  /** @param {{ gate?: { open?: unknown, reason?: unknown } } | undefined} c @returns {'closing' | 'close-failed' | ''} */
  function closingOf (c) {
    const why = c && c.gate && c.gate.open !== true ? c.gate.reason : ''
    return why === 'closing' || why === 'close-failed' ? why : ''
  }

  // Settings can give private windows an exit while none is open
  /** @param {string} id @param {string} name @param {string} target @param {boolean} inSettings @returns {{ group: string, lead: string, text: string, go: string, stay: string }} */
  function closeWords (id, name, target, inSettings) {
    const [lead, whose, blocked] = id === 'firefox-private'
      ? [inSettings
          ? 'Bulkhead will open a private tab and close it again, now or when you next open a private window. Private windows then load nothing for about four seconds.'
          : 'Bulkhead will open a private tab and close it again, and private windows load nothing for about four seconds.', 'they opened before they had an exit', 'they stay']
      : id.startsWith('firefox-container-')
        ? ['Bulkhead will open a tab in this container and close it again, and the container loads nothing for about four seconds.', 'the container opened before it had an exit', 'it stays']
        : ['Bulkhead will open a tab outside containers and close it again, and nothing loads there for about four seconds.', 'opened there before an exit was set', 'tabs there stay']
    return {
      group: `Before ${name} uses ${target}`,
      lead,
      text: `This closes connections ${whose}. If that fails, ${blocked} blocked until you try again, remove the exit or restart Firefox. A page or download that is still loading finishes without the exit.`,
      go: `Use ${target}`,
      stay: 'Cancel'
    }
  }

  const REMOVE = 'Remove exit'
  const STOP_TIP = `With no exit, traffic here uses ${ORDINARY}.`
  const MUTE = { label: 'Do not show again', tip: 'Applies when you go ahead, for every container.' }

  // held together, so "Settings" never wraps onto a line of its own
  const TO_SETTINGS = 'Open\u00a0Settings'
  const STRIPS = {
    doh: `DNS-over-HTTPS is on, which links your containers back together. ${TO_SETTINGS}`,
    setup: `Setup is not finished. ${TO_SETTINGS}`,
    webrtc: `WebRTC leaks are not blocked. ${TO_SETTINGS}`
  }

  // it keeps its cookies, so a site may know it again
  /**
   * @param {string} name
   * @param {ContainerConfig} c
   * @param {string} target
   * @returns {{ group: string, lead: string, text: string, go: string, stay: string }}
   */
  function cookieWords (name, c, target) {
    const where = onWords(c)
    if (target === DIRECT.name) {
      const text = ' On Force direct it uses your ordinary connection. It keeps its cookies unless your browser clears them, so a site you opened there may recognise the same session.'
      if (!c.host) return { group: `${DIRECT.on} for ${name}?`, lead: `${name} has an exit that Bulkhead cannot read.`, text, go: DIRECT.on, stay: HELD.keep }
      return {
        group: `Move ${name} off ${where}?`,
        lead: `${name} is on ${where} now.`,
        text,
        go: `Move ${briefly(name)} to ${DIRECT.name}`,
        stay: `Stay on ${where}`
      }
    }
    return {
      group: `Move ${name} off ${where}?`,
      lead: `${name} is on ${where} now.`,
      text: ' It keeps its cookies when it moves, unless your browser clears them. A site you opened there may then recognise the same session from the new address.',
      go: `Move ${name} to ${target}`,
      stay: `Stay on ${where}`
    }
  }

  // a number Bulkhead keeps closed follows nothing until the user has chosen
  /** @param {string} id @param {{ closed: string[], unlisted: string[] }} snap @returns {string} */
  function noExitName (id, snap) {
    return snap.closed.includes(id) || snap.unlisted.includes(id) ? 'Not set' : DIRECT.follow
  }

  /** @param {ContainerConfig | undefined} c @param {string} [none] what noExitName says @returns {string} */
  function nowWords (c, none) {
    if (!c) return `now: ${none && none !== 'Not set' ? none : 'not set'}`
    if (onDirect(c)) return `now: ${DIRECT.name}`
    if (c.provider === 'tor') return `now: Tor, port ${c.port}`
    if (c.provider === 'custom') return `now: ${exitName(c)}`
    if (c.provider !== 'mullvad') return 'now: unknown'
    return c.host === 'mullvad-direct' ? 'now: Mullvad tunnel exit' : `now: ${c.host}`
  }

  /**
   * @param {string} id
   * @param {string} name
   * @param {ContainerConfig} c
   * @param {boolean} short
   * @param {boolean} [gone]
   * @returns {{ group: string, name: string, text: string, go: string, stay: string }}
   */
  function stopWords (id, name, c, short, gone) {
    if (gone) return { group: 'Remove the deleted container\'s exit?', name: `${REMOVE} for ${name}`, text: 'This container was deleted, but its exit is still set. If you remove it, tabs still open in the container will be blocked.', go: REMOVE, stay: 'Keep it' }
    const builtin = !id.startsWith('firefox-container-')
    const it = short && plain(name).length > 18 ? 'this container' : name
    const who = id === 'firefox-private' ? 'private windows' : builtin ? (short ? 'these tabs' : 'tabs outside any container') : it
    const where = onWords(c)
    return {
      group: `Remove the exit for ${name}?`,
      name: `${REMOVE} for ${name}`,
      text: `With no exit, ${who} ${builtin ? 'use' : 'uses'} ${ORDINARY}. ${builtin ? 'They keep their' : 'It keeps its'} cookies unless your browser clears them, so a site you opened there may recognise the same session.`,
      go: REMOVE,
      stay: `Keep ${builtin ? 'them' : 'it'} on ${where}`
    }
  }

  // as a name standing alone
  /** @type {Record<string, string>} */
  const CHECK_NAME = Object.assign(Object.create(null), {
    torproject: 'Tor Project',
    mullvad: 'Mullvad',
    reach: 'Mozilla',
    wtfismyip: 'wtfismyip',
    identme: 'ident.me',
    ipify: 'ipify',
    own: 'Your own URL',
    off: 'No checks',
    onion: 'Onion address'
  })
  /** @type {Record<string, string[]>} */
  const OWN_CHECKS = { tor: ['local', 'onion'], custom: ['off'] }

  // the same pairs as providers.CHECKS_FOR
  /** @param {unknown} kind @param {{ check?: unknown, own?: unknown }} target @returns {boolean} */
  function mayHave (kind, { check, own }) {
    if (typeof check !== 'string' || (kind !== 'tor' && kind !== 'custom') || (check === 'own' && !own)) return false
    if (OWN_CHECKS[kind].includes(check)) return true
    return Boolean(CHECK_NAME[check]) && !OWN_CHECKS.tor.includes(check) && !OWN_CHECKS.custom.includes(check)
  }

  const MULLVAD_CHECK = [
    'Checked with Mullvad, about every 10 minutes.',
    'This cannot be changed: you already trust Mullvad with this traffic, and only Mullvad can say which server it came out of. Bulkhead uses that to confirm the exit is the one you set.'
  ]
  const MULLVAD_FIXED = MULLVAD_CHECK.join(' ')

  /**
   * @param {{ provider?: unknown, check?: unknown, own?: unknown }} c
   * @param {{ found?: boolean | null }} [port]
   * @returns {{ who: string, when: string, warn: boolean, fixed: boolean }}
   */
  function checksCell (c, port) {
    if (c.provider === 'mullvad') return { who: 'Mullvad', when: '', warn: false, fixed: true }
    // a check that is none reads Not set, so it can't pass for one that was chosen
    if (!mayHave(c.provider, c)) return { who: 'Not set', when: '', warn: true, fixed: false }
    const check = /** @type {string} */ (c.check)
    if (check === 'local') {
      return port && port.found === null
        ? { who: 'Nothing', when: 'port cannot be asked', warn: true, fixed: false }
        : { who: 'This computer only', when: 'nothing leaves it', warn: false, fixed: false }
    }
    return { who: CHECK_NAME[check], when: check === 'reach' ? 'reachability only' : '', warn: check === 'off', fixed: false }
  }

  /**
   * @param {unknown} kind
   * @param {{ check?: unknown, own?: unknown, found?: boolean | null }} target
   * @returns {{ text: string, warn: boolean }}
   */
  function checkWords (kind, target) {
    const v = target.check
    if (!mayHave(kind, target)) return { text: kind === 'tor' ? 'No check is set for this Tor' : 'No check is set for this exit', warn: true }
    if (v === 'off') return { text: 'Checks are off', warn: true }
    if (v === 'local') return { text: target.found === null ? 'Nothing is checked: the port cannot be asked' : 'Checked on this computer only', warn: false }
    if (v === 'onion') return { text: 'Checked with an onion address', warn: false }
    if (v === 'reach') return { text: 'Checked for reachability only, with Mozilla', warn: false }
    if (v === 'own') return { text: 'Checked with your own URL', warn: false }
    return { text: `Checked with ${service({ check: v })}`, warn: false }
  }

  /**
   * @param {{ perSite: boolean, scope: 'site' | 'all', name: string, asked?: '' | 'site' | 'all', since?: number, now: number }} o
   * @returns {{ text: string, button: string, name: string, tip: string }}
   */
  function circuitWords (o) {
    const age = timeAgo(o.since, o.now)
    const started = age ? `, started ${age}` : ''
    if (!o.perSite) {
      return {
        text: o.asked ? 'Reload open pages to use a new circuit' : `Own circuit${started}`,
        button: 'New circuit',
        name: `New circuit for ${o.name}`,
        tip: 'Open pages keep the old circuit until you reload them.'
      }
    }
    const all = {
      text: o.asked ? 'Reload open pages to use new circuits' : 'A circuit for each site',
      button: 'New circuits',
      name: `New circuits for every site in ${o.name}`,
      tip: 'For every site in this container. Open pages keep the old circuits until you reload them.'
    }
    if (o.scope !== 'site') return all
    return {
      text: o.asked === 'site' ? 'Reload the page to use a new circuit for this site' : o.asked ? all.text : `This site's circuit${started}`,
      button: 'New circuit',
      name: 'New circuit for this site',
      tip: 'For the site in this tab. The page keeps the old circuit until you reload it.'
    }
  }

  /** @param {string} name @param {boolean} perSite @returns {string} */
  function circuitsAsked (name, perSite) {
    return `${name}: reload open pages to use ${perSite ? 'new circuits' : 'a new circuit'}.`
  }

  // tor: left out while Tor is not on offer
  /** @type {{ pill: string, look: string, text: string, tor?: true }[]} */
  const LEGEND = [
    { pill: 'Protected', look: 'up', text: 'A check through this exit passed and returned its address. For a Mullvad server, the server that answered is the one you set.' },
    { pill: 'Routed', look: 'neutral', text: 'Traffic is sent to this exit, and Bulkhead has not seen where it comes out. "Reachable" means a request got through. "Not checked" means nobody is asked.' },
    { pill: 'Sent to Tor', look: 'neutral tor', tor: true, text: 'Traffic is sent to the port where something answers like Tor. That Tor is checked on this computer only, so nothing outside it is asked. "Sent to port" and a number means Bulkhead has not asked that port, or could not.' },
    { pill: 'On Tor', look: 'neutral tor seen', tor: true, text: 'The check you chose for that Tor has passed. Until it does, the container reads "Blocked: checking". Tor picks the exit and changes it by itself.' },
    { pill: 'Blocked', look: 'down', text: 'Bulkhead sends nothing from this container. The words after it say why.' },
    { pill: CLOSING.pill, look: 'unknown', text: 'The container had no exit and was just given one. Bulkhead opens a tab in it and closes it again, to close connections the container opened before.' },
    { pill: CLOSING.failPill, look: 'down', text: 'Bulkhead could not finish that, so the container stays blocked. The line under it says what to do.' },
    { pill: 'Not protected', look: 'off', text: `No exit is set. Traffic uses ${ORDINARY}.` },
    { pill: DIRECT.pill, look: 'direct', text: 'Force direct is on. Traffic skips any proxy set in Firefox or by another extension and uses your ordinary connection.' }
  ]

  const ALL_MULLVAD_DOWN = 'None of your Mullvad servers is answering. Usually that means the Mullvad app is not connected.'

  /** @param {Record<string, { provider?: string, health?: string } | undefined>} containers @returns {boolean} */
  function mullvadAllDown (containers) {
    const mullvad = Object.values(containers).filter(c => c && c.provider === 'mullvad')
    return mullvad.length > 0 && mullvad.every(c => c && c.health === 'down')
  }

  /**
   * @param {'webrtc' | 'prefetch'} which
   * @param {{ names: string[], stored?: boolean, gone?: boolean }} by
   * @returns {[string, string]}
   */
  function lockWords (which, by) {
    const why = which === 'webrtc'
      ? ' Tor cannot carry calls, so a call would show your real or VPN address.'
      : ' With prefetching on, Firefox can look up the name of a link outside Tor.'
    if (by.names.length) return [`Locked on while ${nameList(by.names)} ${by.names.length === 1 ? 'is' : 'are'} on Tor.`, why]
    if (by.stored) return ['Locked on while a deleted container is still set to use Tor.', ` Remove its exit in the table above, and the lock ends when Firefox or Bulkhead next restarts.${why}`]
    return ['Locked on until Firefox or Bulkhead restarts, because a deleted container was on Tor.', why]
  }

  /** @param {{ exits: string[], mullvad: boolean, tor: boolean }} shared @returns {string[]} */
  function sharedWith (shared) {
    return [...shared.exits, shared.mullvad ? 'your Mullvad containers' : '', shared.tor ? 'your Tor containers' : ''].filter(Boolean)
  }

  /**
   * @param {unknown} check
   * @param {{ exits: string[], mullvad: boolean, tor: boolean }} shared
   * @returns {string}
   */
  function sharedNote (check, shared) {
    const who = service({ check })
    const also = sharedWith(shared)
    if (!who || !also.length) return ''
    const list = nameList(also)
    const start = shared.exits.length ? list : atStart(list)
    const many = also.length > 1 || !shared.exits.length
    return `${start} ${many ? 'are' : 'is'} checked with ${who} too, so it can tell this exit belongs to the same browser.`
  }

  /**
   * @param {unknown} kind
   * @param {unknown} check
   * @param {{ exits: string[], mullvad: boolean, tor: boolean }} shared
   * @returns {string[]}
   */
  function sharedLines (kind, check, shared) {
    const who = service({ check })
    if (!who) return []
    const many = shared.exits.length > 1
    const named = `${nameList(shared.exits)} ${many ? 'are' : 'is'} checked with ${who} too.`
    if (kind === 'tor') {
      return [
        shared.mullvad ? 'Your Mullvad containers are already checked with Mullvad. It can tell your Tor containers belong to the same browser.' : '',
        shared.exits.length ? `${named} It can tell ${many ? 'those exits' : 'that exit'} and your Tor containers belong to one browser.` : ''
      ].filter(Boolean)
    }
    const tells = 'It can tell this exit belongs to the same browser.'
    return [
      shared.exits.length ? `${named} That service can tell ${many ? 'these exits' : 'both exits'} belong to one browser. Bulkhead spreads the checks out in time, which makes that harder but does not prevent it.` : '',
      shared.mullvad ? `Your Mullvad containers ${shared.tor ? 'and your Tor containers ' : ''}are already checked with Mullvad. ${tells}` : '',
      shared.tor && !shared.mullvad ? `Your Tor containers are checked with ${who} too. ${tells}` : ''
    ].filter(Boolean)
  }

  // Every Mullvad exit down at once: the tunnel, or a Firefox outside it,
  // rather than one server. A single managed exit is trivially all of them,
  // which is why tunnelHint also waits for a repeat failure.
  /** @param {Record<string, { provider?: string, health?: string }>} containers @param {string} id @returns {boolean} */
  function tunnelSuspect (containers, id) {
    const c = Object.hasOwn(containers, id) ? containers[id] : undefined
    if (!c || c.provider !== 'mullvad') return false
    return Object.values(containers).every(o => !o || o.provider !== 'mullvad' || o.health === 'down')
  }

  // a hard error from a request already in flight restamps the verdict
  // within seconds; a failure this long after the first is a check of its own
  const HINT_AFTER_MS = 20000

  // Whether the blocked page should suggest Firefox itself is outside the
  // tunnel. One failed check is a reconnect or a dead server, so it takes a
  // second one -- the page's own Re-check, or a later scheduled check -- and
  // nothing else to blame.
  /**
   * @param {{ containers: Record<string, { provider?: string, health?: string, healthAt?: number }>, relays: { offline: { cookieStoreId: string }[] }, tunnelSuspect?: boolean }} st
   * @param {string} id
   * @param {number | undefined} downAt healthAt when the page first saw this exit down
   * @param {boolean} rechecked the page's own Re-check has failed since
   * @returns {boolean}
   */
  function tunnelHint (st, id, downAt, rechecked) {
    const c = Object.hasOwn(st.containers, id) ? st.containers[id] : undefined
    if (!c || c.health !== 'down' || downAt === undefined) return false
    if (!rechecked && !((c.healthAt || 0) - downAt >= HINT_AFTER_MS)) return false
    // a relay taken out of service already explains itself
    if (st.relays.offline.some(o => o.cookieStoreId === id)) return false
    // a page sent only its own container takes the background's answer for the rest
    return typeof st.tunnelSuspect === 'boolean' ? st.tunnelSuspect : tunnelSuspect(st.containers, id)
  }

  // a page tells the refusal by its `damaged: true`, never by these words
  const DAMAGE = {
    refusal: 'Nothing was changed. Bulkhead\'s saved settings are damaged. Deal with that first, at the top of Settings.',
    badge: 'Blocked: Bulkhead\'s saved settings are damaged. Open Settings.',
    read: 'the stored assignments are damaged',
    notHeld: 'There is no list in memory to save.',
    heading: 'Bulkhead\'s saved settings are damaged',
    pill: 'Blocked: settings damaged',
    exit: 'Unknown',
    open: 'Open Settings',
    strip: `Saved settings are damaged. ${TO_SETTINGS}`,
    start: {
      what: [
        'Bulkhead keeps a list of which container uses which exit. The saved list can no longer be read, so Bulkhead cannot tell which containers had an exit.',
        '**Everything is blocked until you reset the assignments**, in containers and outside them, because any of them may have had an exit.',
        'Other saved settings may have been changed too, so Bulkhead accepts no changes until you reset.'
      ],
      does: 'What Reset assignments does',
      rows: [
        ['Clears', 'The exit of every container, of No container and of Private windows, and Force direct where it is on. This cannot be undone.'],
        ['After that', `Until you choose an exit again, they all use ${ORDINARY}.`],
        ['Keeps', 'Your containers and their cookies, custom exits, Tor ports and every other setting.'],
        ['Blocked pages', 'Stay blocked until their container has an exit, or until you press Load without an exit on the page.']
      ],
      keep: 'Keep everything blocked'
    },
    running: {
      what: [
        'Bulkhead keeps a list of which container uses which exit. The saved list can no longer be read.',
        '**Your containers keep their exits for now.** Bulkhead still has the list in memory, and uses it until Firefox or Bulkhead restarts. After that, everything would be blocked.',
        'Other saved settings may have been changed too, so Bulkhead accepts no changes until you save the list again or reset it.'
      ],
      does: 'What you can do',
      rows: [
        ['Save the list again', 'Saves the list Bulkhead still has in memory. Every container keeps its exit.'],
        ['Reset assignments', 'Clears the exit of every container, of No container and of Private windows, and Force direct where it is on. This cannot be undone. Custom exits, Tor ports and every other setting stay.']
      ],
      keep: 'Keep the exits'
    },
    causes: {
      title: 'What can cause this',
      lead: 'Bulkhead cannot tell which of these it was.',
      items: [
        'Another program or a manual edit changed what Bulkhead had saved.',
        'The Firefox profile was copied, or restored from a backup, while Firefox was running.',
        'Firefox or the computer crashed during a save, or the disk was full or failing.'
      ],
      bug: ['A bug in Bulkhead. If nothing above fits, please ', 'report it on GitHub', '.'],
      report: 'https://github.com/S4N-T0S/Bulkhead/issues'
    },
    reset: 'Reset assignments',
    resetting: 'Resetting…',
    save: 'Save the list again',
    saving: 'Saving…',
    copy: 'Copy details for a report',
    copied: 'Copied',
    copyTip: 'Copies the versions of Bulkhead and Firefox and what kind of value was found, not the value itself.',
    ask: 'Reset all exit assignments?',
    askText: ` Until you choose an exit for it, every container then uses ${ORDINARY}. This cannot be undone.`,
    wasReset: `**Assignments were reset.** A container without an exit uses ${ORDINARY}. Choose exits below.`,
    wasSaved: '**Assignments were saved again.** Every container kept its exit.',
    lookOver: ' Bulkhead cannot tell whether your other settings were changed too, so look over your custom exits and Tor ports before you use them.',
    already: 'The saved list could be read again, so nothing was changed.',
    found: 'Bulkhead\'s saved settings are damaged. See the top of this page.',
    unsaved: 'Your last change was not saved.',
    locked: 'You can read what is below, but not change it yet. The reason is at the top of this page.'
  }

  /** @param {string} error @returns {string} */
  function damageFailed (error) {
    return `Nothing was changed, because Firefox could not save: ${error}`
  }

  // the kind of value comes from damageKind, so the value itself is never in it
  /** @param {string} bulkhead @param {string} firefox @param {string} kind @returns {string} */
  function damageDetails (bulkhead, firefox, kind) {
    return `Bulkhead ${bulkhead}, Firefox ${firefox || 'version unknown'}, stored assignments: ${kind}`
  }

  // its type and size only, since the value can hold a server's login
  /** @param {unknown} raw @returns {string} */
  function damageKind (raw) {
    if (raw === null) return 'null'
    if (typeof raw === 'string') return `text, ${raw.length} ${raw.length === 1 ? 'character' : 'characters'}`
    if (typeof raw === 'number') return 'a number'
    if (typeof raw === 'boolean') return 'true or false'
    if (Array.isArray(raw)) return `a list of ${raw.length} ${raw.length === 1 ? 'entry' : 'entries'}`
    return 'something else'
  }

  // reasons that clear by themselves, so a page opened on one loads when it does
  const WAITING = new Set(['not-ready', 'assignments-damaged', 'closing', 'close-failed', 'proxy-unverified', 'check-taken', 'tor-checking', 'tor-webrtc', 'tor-prefetch'])

  // What a blocked page does with a fresh snapshot. A page opened while the
  // gate was only waiting -- on its settings, or on a check -- follows the
  // exit and continues the navigation by itself; one opened on a failure
  // only reports the recovery, unless its screen has since moved on.
  /**
   * @param {string} reason what the gate opened the page with
   * @param {{ ready: boolean, damaged?: string, wasReset?: boolean, containers: Record<string, { provider?: unknown, gate?: { open?: unknown, reason?: unknown } }>, reroutedTabs?: Record<string, { id: string }> }} st
   * @param {string} id
   * @param {boolean} wasManaged the page has already seen a server set here
   * @param {number} [tabId] the page's own tab: a takeover is per tab
   * @param {string} [shown] the reason on screen
   * @param {boolean} [moved] the screen has left the reason the page opened with
   * @returns {{ next: 'wait' | 'go' | 'back' | 'stop', show: string }} show
   *   is the reason to display instead, or '' to leave the page as it is
   */
  function blockedNext (reason, st, id, wasManaged, tabId, shown, moved) {
    const early = reason === 'not-ready' || reason === 'assignments-damaged'
    if (!st.ready) return { next: 'wait', show: st.damaged && early ? 'assignments-damaged' : '' }
    const c = Object.hasOwn(st.containers, id) ? st.containers[id] : undefined
    if (!c) {
      // after a reset no container has an exit, and every tab stopped at start
      // would load over the ordinary connection in the same moment
      if (early && st.wasReset === true) return { next: 'wait', show: 'no-exit-since-reset' }
      // only the background's word says there was a reset, so without it the page claims none
      if (reason === 'assignments-damaged') return { next: 'stop', show: 'unknown' }
      // Stopped at startup with no server set: nothing is left to wait for.
      // Unassigned since is different -- no exit is coming back, and
      // loading the page bare is not the page's call.
      return { next: reason === 'not-ready' && !wasManaged ? 'go' : 'stop', show: '' }
    }
    // a snapshot without the gate's answer opens nothing
    const open = c.gate ? c.gate.open === true : false
    const why = c.gate && typeof c.gate.reason === 'string' ? c.gate.reason : ''
    // the gate would block again while another proxy holds this tab's route
    const tabs = st.reroutedTabs || {}
    const key = String(tabId)
    const held = tabId !== undefined && Object.hasOwn(tabs, key) && tabs[key].id === id
    if (open && held) return { next: 'wait', show: 'rerouted' }
    // a page that waited for an exit was not asked to load without one
    if (open && onDirect(c)) {
      if (reason === 'not-ready' && !wasManaged && st.wasReset !== true) return { next: 'go', show: '' }
      if (reason === 'rerouted' && !wasManaged) return { next: 'back', show: '' }
      return { next: 'stop', show: 'container-direct' }
    }
    // a page whose screen has moved on to a failed check promised, like a
    // waiting page, to load once one passes
    const waiting = WAITING.has(reason) || (moved === true && shown !== 'rerouted')
    if (open) return { next: waiting ? 'go' : 'back', show: '' }
    // A takeover page whose exit has since failed says so, rather than going
    // on calling the server fine. So does any page once another proxy holds
    // the checks, or its row is given a first exit: its own advice no longer
    // fits.
    if (!waiting && reason !== 'rerouted' && shown !== 'rerouted' && !['check-taken', 'closing', 'close-failed'].includes(why)) return { next: 'wait', show: '' }
    return { next: 'wait', show: why }
  }

  const SETTLE_MS = 700
  const BOUNCE_MS = 400

  // another extension can open one of these pages under a pointer that is
  // already on its way down, so a page counts as in front only after a moment
  /** @returns {{ see(front: boolean, now: number): void, settled(now: number): boolean }} */
  function frontClock () {
    let since = Infinity
    return {
      see (front, now) {
        since = front ? now : Infinity
      },
      settled: now => now - since >= SETTLE_MS
    }
  }

  // acts assigns or confirms, takes loosens or removes, on and off are a
  // switch that loosens when it goes that way
  /**
   * @param {string} kind
   * @param {{ trusted: boolean, detail: number, repeat: boolean, settled: boolean, checked?: boolean, came?: boolean }} p
   * @returns {boolean}
   */
  function pressHeld (kind, p) {
    // no other page or extension can make a press here, only a script of this page
    if (!p.trusted) return false
    if ((kind === 'on' || kind === 'off') && (kind === 'on') !== (p.checked === true)) return false
    // the second click of a double click lands on whatever the first one drew
    if (p.detail > 1 || p.repeat || (p.detail > 0 && p.came)) return true
    return kind !== 'acts' && !p.settled
  }

  // what came with an exit that was set is said until its row next changes
  /** @param {{ text: string, at: string }} told @param {ContainerView | undefined} c @returns {string} */
  function toldOf (told, c) {
    const at = c ? `${c.host} ${c.gate.reason}` : ''
    if (!c || c.gate.open || (told.at && told.at !== at)) told.text = ''
    told.at = at
    return told.text
  }

  /** @param {number} detail @param {number} openedAt @param {number} now @returns {boolean} */
  function bounced (detail, openedAt, now) {
    return detail > 1 || (detail > 0 && now - openedAt < BOUNCE_MS)
  }

  // for a press that takes protection away: a control that is marked wrongly
  // or does not say since when it is there does nothing
  /** @param {{ trusted: boolean, kind: unknown, detail: number, at: unknown, now: number }} p @returns {boolean} */
  function mayPress (p) {
    return p.trusted === true && p.kind === 'takes' && typeof p.at === 'number' && Number.isFinite(p.at) && !bounced(p.detail, p.at, p.now)
  }

  const STARTING = {
    pill: 'Blocked: starting',
    text: 'Starting up. Traffic stays blocked until settings load.',
    /** @param {string} error */
    failed: error => `Cannot read settings, retrying: ${error}`
  }

  const GONE = {
    name: 'Deleted container',
    pill: 'Blocked: container deleted',
    badge: 'Blocked: container deleted. Close this tab.',
    stopTip: 'Tabs still open in this container will be blocked.',
    text: 'This container was deleted. Bulkhead blocks the tabs that are still open in it, so close them.'
  }

  const HELD = {
    pill: 'Blocked: no exit chosen',
    badge: 'Blocked: no exit chosen. Choose one in Settings.',
    line: 'Bulkhead cannot tell this container from an earlier one that had an exit. It stays blocked until you choose.',
    popup: 'Bulkhead cannot tell this container from an earlier one that had an exit, so it is blocked until you choose in Settings.',
    popupDirect: 'Bulkhead cannot tell this container from an earlier one that was on Force direct, so it is blocked until you choose in Settings.',
    restart: 'To allow it without an exit or choose Force direct, restart Firefox first.',
    allow: 'Allow without an exit',
    keep: 'Keep blocked'
  }

  /** @param {string[]} was labels of the exits the number had @param {boolean} [direct] it was on Force direct @returns {string} */
  function heldWords (was, direct) {
    if (direct) return `Bulkhead cannot tell this container from ${was.length ? `earlier ones that used ${nameList(was.map(shown))} or were` : 'an earlier one that was'} on Force direct. It stays blocked until you choose.`
    if (!was.length) return HELD.line
    return `Bulkhead cannot tell this container from ${was.length > 1 ? 'earlier ones' : 'an earlier one'} that used ${nameList(was.map(shown))}. It stays blocked until you choose.`
  }

  // the presses the background takes for a container
  /** @param {{ set: boolean, held: boolean, gone: boolean, made: boolean }} x @returns {{ choose: boolean, remove: boolean, allow: boolean }} */
  function rowOffers (x) {
    return { choose: !x.gone, remove: x.set && (x.gone || !x.made), allow: x.held && !x.made }
  }

  /** @param {string} name @returns {{ group: string, name: string, text: string, go: string, stay: string }} */
  function allowWords (name) {
    return {
      group: `Allow ${name} without an exit?`,
      name: `Allow ${name} without an exit`,
      text: `Without an exit, ${name} uses ${ORDINARY}. So does any tab restored from the earlier container, and a site you opened there may recognise the same session if its cookies are still there.`,
      go: HELD.allow,
      stay: HELD.keep
    }
  }

  // the question of allowWords, for the other way out of a blocked number
  /** @param {string} name @returns {{ group: string, lead: string, text: string, go: string, stay: string }} */
  function directAllowWords (name) {
    return {
      group: `${DIRECT.on} for ${name}?`,
      lead: '',
      text: `On Force direct, ${name} uses ${STRAIGHT}. So does any tab restored from the earlier container, and a site you opened there may recognise the same session if its cookies are still there.`,
      go: DIRECT.on,
      stay: HELD.keep
    }
  }

  // without Firefox's list it may still exist, so show the id
  /** @param {string} id @param {boolean} listed @returns {string} */
  function goneName (id, listed) {
    return listed === true ? GONE.name : shown(id)
  }

  // An exit still set for a container Firefox does not list is in force, and
  // its row is the one place it can be taken off.
  /**
   * @param {{ cookieStoreId: string, name: string, colorCode: string }[]} identities
   * @param {unknown} assigned
   * @param {boolean} listed
   * @param {unknown} [closed] ids Bulkhead keeps closed
   * @returns {{ cookieStoreId: string, name: string, colorCode: string, gone?: boolean, held?: boolean }[]}
   */
  function tableRows (identities, assigned, listed, closed) {
    const known = new Set(['firefox-default', 'firefox-private', ...identities.map(i => i.cookieStoreId)])
    const left = assigned && typeof assigned === 'object' && !Array.isArray(assigned) ? Object.keys(assigned).filter(id => !known.has(id)) : []
    const shut = new Set(Array.isArray(closed) ? closed : [])
    return [
      { cookieStoreId: 'firefox-default', name: 'No container', colorCode: '' },
      { cookieStoreId: 'firefox-private', name: 'Private windows', colorCode: '' },
      ...identities.map(i => shut.has(i.cookieStoreId) ? { ...i, held: true } : i),
      ...left.map(id => listed === true ? { cookieStoreId: id, name: goneName(id, true), colorCode: '', gone: true } : { cookieStoreId: id, name: goneName(id, false), colorCode: '' })
    ]
  }

  /** @param {string} id @param {boolean} [gone] @returns {string} */
  function noExitWords (id, gone) {
    if (gone) return `${NO_CONTAINER} Close this tab.`
    const many = (/** @type {string} */ who) => `${who} have no exit. They use ${ORDINARY}. Once they have an exit, Bulkhead blocks them if that exit fails.`
    if (id === 'firefox-private') return many('Private windows')
    if (!id.startsWith('firefox-container-')) return many('Tabs outside any container')
    return `This container has no exit. It uses ${ORDINARY}. Once it has an exit, Bulkhead blocks it if that exit fails.`
  }

  /**
   * @param {{ torEnabled: unknown, mullvadDown: boolean, listFailed: boolean, torMissing: boolean, direct?: boolean }} o
   * @returns {{ id: string, name: string, what: string, state: string, level: '' | 'warn' | 'bad' }[]}
   */
  function providerRows (o) {
    /** @type {{ id: string, name: string, what: string, state: string, level: '' | 'warn' | 'bad' }[]} */
    const rows = [{
      id: 'mullvad',
      name: 'Mullvad',
      what: 'A Mullvad server you choose. Needs the Mullvad app connected.',
      state: o.mullvadDown ? 'Not answering. Check the Mullvad app is connected.' : o.listFailed ? 'The server list did not load.' : '',
      level: o.mullvadDown ? 'bad' : o.listFailed ? 'warn' : ''
    }]
    if (o.torEnabled === true) {
      rows.push({ id: 'tor', name: 'Tor', what: 'A Tor that is already running on this computer.', state: o.torMissing ? 'Not found on this computer right now.' : '', level: o.torMissing ? 'warn' : '' })
    }
    rows.push({ id: 'custom', name: 'Custom', what: 'Your own SOCKS5 server, such as an SSH tunnel or a VPS.', state: '', level: '' })
    if (o.direct === true) rows.push({ id: 'direct', name: DIRECT.name, what: DIRECT.what, state: '', level: '' })
    return rows
  }

  const NO_FALLBACK = 'Bulkhead does not use your ordinary connection instead.'

  /**
   * @param {string} who
   * @param {ContainerView | undefined} c
   * @param {Status} st
   * @param {'' | 'starting' | 'damaged' | 'gone' | 'held'} early
   * @returns {string}
   */
  function liveLine (who, c, st, early) {
    if (early === 'damaged') return `${who}: blocked, Bulkhead's saved settings are damaged. Nothing is being sent direct.`
    if (early === 'gone') return `${who}. ${GONE.pill}. ${NO_FALLBACK}`
    if (early === 'held') return `${who}. ${HELD.pill}. ${NO_FALLBACK}`
    if (early) return 'Bulkhead is starting up. All traffic is blocked until it finishes.'
    if (st.look === 'direct') return DIRECT.saidOn(who)
    if (!c) return `${who}: not protected. No exit is set.`
    if (st.reason === 'rerouted') return `${who}: blocked, another proxy tried to take this tab's traffic.`
    if (closingOf(c)) return closingSaid(who, c, st.short)
    if (st.reason) return `${who}. ${st.pill}. ${NO_FALLBACK}`
    if (c.provider !== 'tor') return `${who}: ${st.pill.toLowerCase().replace(':', ',')}, ${exitName(c)}.`
    return `${who}: ${st.pill[0].toLowerCase()}${st.pill.slice(1)}${st.pill.includes('port') ? '' : `, port ${c.port}`}.`
  }

  /**
   * @param {string} id
   * @param {string} name
   * @returns {{ text: string }}
   */
  function damagePopup (id, name) {
    const who = id === 'firefox-private' ? 'private windows' : !id.startsWith('firefox-container-') ? 'tabs outside any container' : plain(name).length > 18 ? 'this container' : name
    return { text: `Bulkhead's saved settings are damaged, so it cannot tell whether ${who} had an exit. Everything is blocked until you reset the assignments in Settings.` }
  }

  /** @param {{ label?: string, ip: string, port: number }} c @returns {{ name: string, at: string }} */
  function customParts (c) {
    const at = `${c.ip}:${c.port}`
    return { name: !c.label || c.label === c.ip || c.label === at ? '' : c.label, at }
  }

  /**
   * @param {ContainerView} c
   * @returns {{ place: string, addr: string, cc: string }}
   */
  function cardHead (c) {
    if (c.provider === 'tor') return { place: torName(c), addr: `${c.ip}:${c.port}`, cc: '' }
    if (c.provider === 'custom') {
      const { name, at } = customParts(c)
      return name ? { place: name, addr: at, cc: '' } : { place: at, addr: '', cc: '' }
    }
    if (c.provider !== 'mullvad') return { place: DAMAGE.exit, addr: '', cc: '' }
    if (c.host === 'mullvad-direct') return { place: exitName(c), addr: c.ip, cc: '' }
    return { place: `${c.city}, ${c.country}`, addr: c.host, cc: c.cc }
  }

  /**
   * @param {ContainerView} c
   * @returns {{ text: string, warn: boolean, link: string, name: string }}
   */
  function cardCheck (c) {
    if (c.provider === 'mullvad') return { text: 'Checked with Mullvad.', warn: false, link: '', name: '' }
    const words = checkWords('custom', c)
    return { text: `${words.text}.`, warn: words.warn, link: 'Change in Settings', name: `Change check for ${exitName(c)}, in Settings` }
  }

  /** @type {Record<string, string>} */
  const EXPLAIN = Object.assign(Object.create(null), {
    'proxy-unverified': 'Nothing to do. The page loads by itself once the check on this container\'s exit passes, usually within a second or two. This is normal right after Firefox starts or Mullvad reconnects.',
    'closing': 'Nothing to do. The page loads by itself in a few seconds. Bulkhead is closing connections opened here before an exit was set.',
    'close-failed': CLOSING.fail.failed.note,
    'proxy-down': 'Check that this container\'s exit is running, then press Re-check and retry. For a Mullvad server, check the Mullvad app is connected. Mullvad servers also go quiet for a few seconds on every reconnect, so this often clears by itself.',
    'misrouted': 'Press Re-check and retry. If it keeps happening, choose a different exit in Settings. The last check came out somewhere other than this container\'s exit.',
    'rerouted': 'Turn off the other proxy for this container, then press Try again. Another proxy, most likely another extension, took this request off this container\'s exit, so Bulkhead stopped it. The exit is fine. To use the other proxy here instead, remove this container\'s exit in Bulkhead.',
    'check-taken': 'Turn off any proxy another extension sets for all of Firefox or for requests outside containers, then press Re-check and retry. Once it is off, this page also loads by itself within about a minute. That proxy took the check on this container\'s exit, so Bulkhead cannot confirm where the container\'s traffic would go, and blocks it instead.',
    'not-ready': 'Nothing to do. The page loads by itself once Bulkhead has finished starting, usually within a second or two. Until its settings are loaded, Bulkhead blocks everything rather than guess which containers are protected.',
    'assignments-damaged': 'Open Settings to see what happened and reset the assignments. Bulkhead\'s saved settings are damaged and it cannot tell which containers had an exit, so it blocks everything.',
    'unattributed': 'If this keeps happening on a site you trust, turn off Strict mode in Settings. Firefox did not say which container this request belonged to, so there was no way to tell whether it came from a protected one.',
    'speculative': 'Nothing to do. This was not a page you asked for. Firefox was connecting to a site in advance, in case you clicked something. Those early connections do not reliably say which container they belong to, so Strict mode turns them away.',
    'no-proxy': 'Open Settings and choose an exit for this container. It is set to use one, but no working exit is saved for it, so there is nowhere for its traffic to go.',
    'tor-webrtc': 'Switch off whatever else controls WebRTC in Firefox, most likely another extension. This page then loads by itself. Tor cannot carry calls, so a call from this container would show your real or VPN address, and Bulkhead blocks the container until it can keep WebRTC to proxies again.',
    'tor-prefetch': 'Switch off whatever keeps prefetching on in Firefox, most likely another extension. This page then loads by itself. With prefetching on, Firefox can look up the name of a link outside Tor, so Bulkhead blocks this container until prefetching is off again.',
    'container-gone': 'Close this tab. This container was deleted, so Bulkhead blocks the tabs that are still open in it.',
    'container-held': 'Open Settings and choose what this container uses. Bulkhead cannot tell it from an earlier one that had an exit, so it is blocked until you choose.',
    'container-freed': 'This container is now allowed without an exit. Press Load without an exit to open the page.',
    'container-direct': 'This container is now on Force direct. Press Load without an exit to open the page over your ordinary connection.',
    'error': 'Press Re-check and retry. Something went wrong inside Bulkhead, so it blocked the request rather than let it through. If it keeps happening, "Recently blocked" in Settings has the details worth reporting.'
  })
  const HELD_DIRECT = 'Open Settings and choose what this container uses. Bulkhead cannot tell it from an earlier one that was on Force direct, so it is blocked until you choose.'
  const DIRECT_REROUTED = 'Turn off the other proxy for this container, then press Try again. Another proxy, most likely another extension, took this request, and Force direct allows none, so Bulkhead stopped it. To use that proxy here, turn off Force direct.'
  const UNRECORDED = 'Press Re-check and retry. Bulkhead blocked this request but did not record why.'
  const AFTER_RESET = `Choose an exit for this container in Settings. The page loads by itself once that exit works. The assignments were reset, so without an exit it would use ${ORDINARY}.`
  const AFTER_RESET_BARE = 'Press Load without an exit to try again. This request had no container, so there is no exit to choose for it.'
  // for a blocked page with no address to load
  /** @type {Record<string, string>} */
  const NO_TARGET = {
    'container-freed': 'This container is now allowed without an exit. Open the page again to load it.',
    'container-direct': 'This container is now on Force direct. Open the page again to load it over your ordinary connection.',
    'no-exit-since-reset': 'Open the page again. This request had no container, so there is no exit to choose for it.'
  }
  // a page opened on one of these loads by itself, so its box is no alarm
  const AMBER = new Set(['closing', 'proxy-unverified', 'tor-checking', 'no-exit-since-reset'])
  const TRY_AGAIN = new Set(['rerouted', 'close-failed', 'tor-not-exit', 'pages-failing'])

  // the reason is whatever the page's address says, so a detail is taken from
  // the container only where it is on that kind of exit now
  /** @param {string} reason @param {ContainerView | undefined} c @param {TorPortView | undefined} port @returns {string | undefined} */
  function exitAdvice (reason, c, port) {
    const tor = c && c.provider === 'tor' ? c : undefined
    const custom = c && c.provider === 'custom' ? c : undefined
    const who = c ? service(c) : ''
    const moved = c && MOVED_WORDS[c.healthDetail || '']
    const unset = (/** @type {ContainerView} */ on) => !who || (on.gate.reason === reason && !(on.health === 'checkfail' || (on === tor && on.health === 'misrouted')))
    switch (reason) {
      case 'tor-down':
        if (!tor) return ''
        if (tor.check !== 'local' && port && port.port === tor.port && (port.found === true || port.found === null)) return `Press Re-check and retry. Something is listening on port ${tor.port} again.`
        if (tor.port === 9150) return 'Start the Tor that listens on port 9150, then press Re-check and retry. Nothing is listening there. Tor Browser only keeps that port open while it is running.'
        return `Start Tor, then press Re-check and retry. Nothing is listening on port ${tor.port}, where this container's Tor should be.`
      case 'proxy-unverified':
        return custom && custom.slow ? 'Nothing to do. The page loads by itself once your URL has answered through this exit. Over I2P or Tor that can take a minute.' : undefined
      case 'tor-checking':
        return tor && who ? `Nothing to do. The page loads by itself once ${who} has answered through port ${tor.port}. That can take a while when Tor has just started.` : ''
      case 'tor-not-exit':
        // the address of a check that has since passed is one the Tor Project does list
        return tor && tor.gate.reason === reason && tor.exitIp ? `Press Try again, or New circuit for another exit. The Tor Project does not list ${tor.exitIp} as a Tor exit, and a new exit can take a while to be listed.` : ''
      case 'tor-check-failed':
        if (!tor) return ''
        if (unset(tor)) return NO_CHECK
        return moved ? moved.advice : `Press Re-check and retry. ${atStart(who)} did not answer through port ${tor.port}, so either Tor has not connected or that service is down. If Tor works, choose another check in Settings.`
      case 'check-failed':
        if (!custom) return ''
        if (unset(custom)) return NO_CHECK
        return moved ? moved.advice : `Press Re-check and retry. ${atStart(who)} did not answer through this exit, so either the exit is down or that service is. If the exit works, choose another check in Settings.`
      case 'pages-failing':
        return custom ? `Check that ${exitName(custom)} is running, then press Try again. Pages stopped loading through it. Its checks are off, so that is all Bulkhead knows.` : ''
    }
    return undefined
  }

  /**
   * @param {string} reason
   * @param {ContainerView | undefined} c
   * @param {{ container: boolean, port?: TorPortView, via?: string, target?: boolean, priv?: boolean, made?: boolean, heldDirect?: boolean, unset?: boolean }} x
   * @returns {{ label: string, advice: string, amber: boolean, retry: string, circuit: boolean, damaged: boolean, load: boolean, gone: boolean }}
   */
  function blockedWords (reason, c, x) {
    const reset = reason === 'no-exit-since-reset'
    const damaged = reason === 'assignments-damaged'
    const gone = reason === 'container-gone'
    const freed = reason === 'container-freed' || reason === 'container-direct'
    const step = c && c.gate && c.gate.reason === reason && (reason === 'close-failed' || c.closeWhy === 'window') ? closingWords(c, x.priv, x.made) : undefined
    const left = x.unset === true && (reason === 'closing' || reason === 'close-failed')
    const stuck = left || (reason === 'close-failed' && step !== undefined && !step.retry)
    const retry = reset || damaged || gone || freed || stuck || reason === 'container-held' ? '' : TRY_AGAIN.has(reason) ? 'Try again' : 'Re-check and retry'
    const own = left ? CLOSING.left : step ? step.note : exitAdvice(reason, c, x.port)
    let advice = own === undefined ? EXPLAIN[reason] || UNRECORDED : own || `Press ${retry}.`
    if (reason === 'close-failed' && retry) advice += ` ${(c && closingMore(c)) || CLOSING.again}`
    if (reason === 'rerouted' && onDirect(c)) advice = DIRECT_REROUTED
    if (reason === 'container-held' && x.heldDirect) advice = HELD_DIRECT
    if (reset) advice = x.container ? AFTER_RESET : AFTER_RESET_BARE
    if (x.target === false && (freed || (reset && !x.container))) advice = NO_TARGET[reason]
    if (reason === 'rerouted' && x.via !== undefined) advice += ` The other route: ${x.via || 'no proxy at all'}.`
    // the port answers again, so what stops the container is a check nobody has run
    const label = own !== undefined && own.startsWith('Press Re-check and retry. Something is listening') ? 'Tor check not run yet' : reasonLabel(reason)
    return { label, advice, amber: AMBER.has(reason), retry, circuit: reason === 'tor-not-exit' && Boolean(c) && /** @type {ContainerView} */ (c).provider === 'tor', damaged, load: reset || freed, gone }
  }

  /**
   * @param {ContainerView | undefined} c
   * @param {TorPortView | undefined} port
   * @param {{ container: boolean, ready: boolean, damaged: string, none?: string }} x
   * @returns {{ provider: string, lead: string, text: string }}
   */
  function blockedExit (c, port, x) {
    const bare = (/** @type {string} */ text) => ({ provider: '', lead: '', text })
    if (!x.ready) return bare(x.damaged ? DAMAGE.exit : '—')
    if (!x.container) return bare('—')
    if (!c) return bare(x.none || 'Not set')
    if (c.provider === 'mullvad') return { provider: 'mullvad', lead: 'Mullvad: ', text: exitName(c) }
    if (c.provider === 'tor') {
      const label = port && `tor:${port.id}` === c.host && port.port === c.port ? torLabel(port) : ''
      return { provider: 'tor', lead: '', text: `${exitName(c)}${label ? ` (your label: ${label})` : ''}` }
    }
    if (onDirect(c)) return bare(DIRECT.name)
    if (c.provider !== 'custom') return bare(DAMAGE.exit)
    const { name, at } = customParts(c)
    return { provider: 'custom', lead: 'Custom: ', text: name ? `${name}, ${at}` : at }
  }

  /** @param {Status} st @returns {string} */
  function stillBlocked (st) {
    if (st.warn || !st.line) return 'Still blocked.'
    return `Still blocked. ${st.line[0].toUpperCase()}${st.line.slice(1)}.`
  }

  // Names who holds a Firefox setting when Firefox says. Otherwise it may
  // be the user's own pref, so nobody is named.
  /** @param {string} level @returns {string} */
  function holderLine (level) {
    if (level === 'controlled_by_other_extensions') return ' Another extension controls this setting.'
    if (level === 'not_controllable') return ' A policy controls this setting.'
    return ''
  }

  // The line under the WebRTC switch, from the value Firefox reports. null
  // when it is working or nothing is assigned.
  /**
   * @param {{ value: string, levelOfControl: string, on: boolean, assigned: boolean, lockedBy?: string[], locked?: boolean }} w
   * @returns {{ kind: 'warn' | 'bad' | 'off', text: string } | null}
   */
  function webrtcState (w) {
    if (!w.assigned) return null
    // held at the same value by something else is not held for Tor
    if (w.lockedBy && w.lockedBy.length > 0 && w.locked === false) return { kind: 'bad', text: `Not working.${holderLine(w.levelOfControl)}` }
    const limited = w.value === 'proxy_only'
    if (w.on) return limited ? null : { kind: 'bad', text: `Not working.${holderLine(w.levelOfControl)}` }
    if (!limited) return { kind: 'warn', text: 'Sites can link your containers.' }
    return { kind: 'off', text: `Calls stay blocked.${holderLine(w.levelOfControl)}` }
  }

  /**
   * @param {{ value: unknown, levelOfControl: string, on: boolean }} p
   * @returns {{ kind: 'bad', text: string } | null}
   */
  function prefetchState (p) {
    return p.on && p.value !== false ? { kind: 'bad', text: `Not working.${holderLine(p.levelOfControl)}` } : null
  }

  /** @param {string} cc @returns {string} */
  function flagSrc (cc) {
    return /^[a-z]{2}$/.test(cc) ? `/flags/${cc}.svg` : ''
  }

  // Every relay in the fleet runs at 10 Gbps or better, so speed is only
  // worth a tag when it is out of the ordinary.
  /** @param {Relay} r @returns {string[]} */
  function relayTags (r) {
    const tags = []
    if (r.owned) tags.push('owned')
    if (r.speed >= 100) tags.push(`${r.speed}G`)
    return tags
  }

  /** @param {string[]} names @param {number} [gone] how many more are deleted containers @returns {string} */
  function nameList (names, gone = 0) {
    if (gone) return nameList([...names, gone > 1 ? `${gone} deleted containers` : 'a deleted container'])
    if (names.length < 2) return names[0] || ''
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  }

  // for the start of a sentence
  /** @param {string[]} names @param {number} gone @returns {string} */
  function withGone (names, gone) {
    return !names.length && gone === 1 ? 'A deleted container' : nameList(names, gone)
  }

  /** @param {string[]} names @param {number} gone @returns {string} */
  function checkedNow (names, gone) {
    return `${withGone(names, gone)} ${names.length + gone > 1 ? 'are checked one at a time' : 'is checked'} when you press the button.`
  }

  /**
   * @param {string[]} names
   * @param {number} gone how many more are deleted containers
   * @param {'exit' | 'port' | 'tor'} what
   * @param {boolean} [full] no room to close one more
   * @param {boolean} [restart] one of them keeps its exit until Firefox restarts
   * @returns {string}
   */
  function inUseWords (names, gone, what, full, restart) {
    const many = names.length + gone > 1
    const holds = what === 'tor' ? `${many ? 'are' : 'is'} on Tor` : `${many ? 'use' : 'uses'} this ${what === 'port' ? 'Tor' : 'exit'}`
    const said = `${withGone(names, gone)} ${holds}.`
    if (!gone) return restart ? `${said} Restart Firefox, then move ${many ? 'them' : 'it'} to another exit.` : `${said} Move ${many ? 'them' : 'it'} to another exit first.`
    const theirs = gone > 1 ? 'the deleted containers\' exits' : 'the deleted container\'s exit'
    if (full) return `${said} Bulkhead already keeps 1,000 deleted containers blocked and has no room for another, so ${names.length ? theirs : gone > 1 ? 'their exits' : 'its exit'} ${gone > 1 ? 'stay' : 'stays'} set.`
    if (!names.length) return restart ? `${said} Restart Firefox, then remove ${many ? 'their exits' : 'its exit'} in the table above.` : `${said} Remove ${many ? 'their exits' : 'its exit'} in the table above first.`
    if (restart) return `${said} Restart Firefox, then move ${nameList(names)} to another exit and remove ${theirs} in the table above.`
    return `${said} Move ${nameList(names)} to another exit first, and remove ${theirs} in the table above.`
  }

  /** @param {string[]} names of blocked containers @param {'exit' | 'port' | 'tor'} what @returns {string} */
  function storedWords (names, what) {
    const many = names.length > 1
    return `${what === 'exit' ? 'This exit' : what === 'port' ? 'This Tor' : 'Tor'} is kept while ${nameList(names)} ${many ? 'are' : 'is'} blocked. Choose another exit for ${many ? 'each of them' : names[0]} first.`
  }

  // Who else is on a host, by name. An id the badge cache has not named yet
  // was assigned moments ago, not deleted.
  /** @param {Map<string, string[]>} assigned @param {Record<string, string>} names @returns {Record<string, string[]>} */
  function usedBy (assigned, names) {
    return Object.fromEntries([...assigned].map(([host, ids]) => [host, ids.map(id => names[id] || 'another container')]))
  }

  /** @param {string} version @returns {string} '' for what does not look like one */
  function updateWords (version) {
    return /^\d{1,9}(\.\d{1,9}){0,3}$/.test(version) ? `Bulkhead ${version} installs when you restart Firefox. Updating while Firefox runs would let containers connect without their exit for a moment.` : ''
  }

  const api = { DIRECT, CLOSING, closeWords, tellsFirst, closingOf, closingWords, closingSaid, closingMore, canRetry, noExitName, directAllowWords, onDirect, briefly, mayDirect, wordFor, asksDirect, mayPress, plain, shown, likeBuiltin, knownReason, refusal, failed, REMOVE, NO_FALLBACK, STRIPS, GONE, HELD, FULL, UNSAID, LISTED, CHANGED, MADE, OTHER_EXIT, UNSAVED, allowWords, rowOffers, heldWords, storedWords, tableRows, frontClock, pressHeld, toldOf, bounced, BOUNCE_MS, STARTING, MOVED, HTTPS_ONLY, MULLVAD_CHECK, DAMAGE, damageKind, damageFailed, damageDetails, damagePopup, noExitWords, providerRows, liveLine, cardHead, cardCheck, torLabel, blockedWords, blockedExit, stillBlocked, ORDINARY, STOP_TIP, MUTE, MULLVAD_FIXED, ALL_MULLVAD_DOWN, LEGEND, timeAgo, status, stopWords, cookieWords, nowWords, onWords, checksCell, checkWords, circuitWords, circuitsAsked, mullvadAllDown, lockWords, explainDetail, rawDetail, reasonLabel, rerouteText, REROUTED_PILL, webrtcState, prefetchState, flagSrc, relayTags, exitName, torName, service, atStart, sharedNote, sharedLines, tunnelSuspect, tunnelHint, blockedNext, nameList, usedBy, goneName, inUseWords, checkedNow, otherExit, updateWords }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else {
    root.fmt = api
  }
})(globalThis)
