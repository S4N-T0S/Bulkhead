'use strict'
// What storage says about an exit: whose it is and who checks it. No browser
// APIs, so it can be unit tested. Whether an exit is open is decide.js's call.
;(function (root) {
  // no host is kept or read from storage, so a stored entry cannot point
  // Tor traffic at another machine
  const TOR_PRESETS = [{ id: 'tor', port: 9050 }, { id: 'browser', port: 9150 }]
  const TOR_ID_RE = /^[0-9a-f]{12}$/
  const LABEL_MAX = 60

  /** @param {unknown} x @returns {Record<string, unknown> | undefined} */
  const record = x => x && typeof x === 'object' ? /** @type {Record<string, unknown>} */ (x) : undefined

  // stored lists are read through these two, so a bad entry cannot make a reader throw
  /** @param {unknown} list @returns {Record<string, unknown>[]} */
  function records (list) {
    const out = []
    for (const x of Array.isArray(list) ? list : []) {
      const r = record(x)
      if (r) out.push(r)
    }
    return out
  }

  /** @param {unknown} list @returns {string[]} */
  function strings (list) {
    return (Array.isArray(list) ? list : []).filter(x => typeof x === 'string')
  }

  /** @param {unknown} x @param {number} max @returns {string} */
  function clip (x, max) {
    return typeof x === 'string' ? x.slice(0, max) : ''
  }

  // anything stored that is no map cannot be read as no assignments
  /**
   * @param {unknown} raw
   * @returns {Record<string, unknown> | undefined}
   */
  function assignments (raw) {
    if (raw === undefined) return {}
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? /** @type {Record<string, unknown>} */ (raw) : undefined
  }

  // an unknown word is kept, since the gate has no entry for it and blocks
  /** @param {Record<string, unknown>} r @param {string} absent @returns {string} */
  function storedCheck (r, absent) {
    if (!Object.hasOwn(r, 'check')) return absent
    return typeof r.check === 'string' ? r.check : ''
  }

  /** @returns {{ provider: 'direct' }} */
  function directMark () {
    return { provider: 'direct' }
  }

  /** @param {unknown} raw @returns {boolean} */
  function isDirect (raw) {
    const r = record(raw)
    if (!r || Array.isArray(r)) return false
    return Object.keys(r).join() === 'provider' && r.provider === 'direct'
  }

  // one saved by 1.0.10 has no provider and is a custom exit or a Mullvad server
  /**
   * @param {unknown} raw
   * @returns {ContainerConfig | undefined}
   */
  function readContainer (raw) {
    const r = record(raw)
    if (!r) return undefined
    if (r.provider === 'direct') return isDirect(r) ? { provider: 'direct', ip: '', port: 0, host: '', socksHost: '', city: '', country: '', cc: '' } : undefined
    if (Object.hasOwn(r, 'provider')) return /** @type {any} */ ({ ...r })
    const custom = r.custom === true || (typeof r.host === 'string' && r.host.startsWith('custom:'))
    return /** @type {any} */ ({ ...r, provider: custom ? 'custom' : 'mullvad' })
  }

  // stored in place of a deleted container's exit
  /** @returns {{ provider: '', gone: true }} */
  function goneMark () {
    return { provider: '', gone: true }
  }

  /** @param {unknown} raw @returns {boolean} */
  function isGone (raw) {
    const r = record(raw)
    return r ? Object.hasOwn(r, 'gone') && r.gone === true : false
  }

  const ASKED_KEPT = 8
  const EXITS_KEPT = 4
  const SALT_RE = /^[0-9a-f]{32}$/
  const HASH_RE = /^[0-9a-f]{64}$/

  // FIPS 180-4, 4.2.2
  const SHA_K = Uint32Array.of(
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2)

  // crypto.subtle is async, and names are compared within one event
  /** @param {Uint8Array} data @returns {string} hex */
  function sha256 (data) {
    const bytes = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64)
    bytes.set(data)
    bytes[data.length] = 0x80
    const view = new DataView(bytes.buffer)
    view.setUint32(bytes.length - 8, Math.floor(data.length / 2 ** 29))
    view.setUint32(bytes.length - 4, data.length * 8)
    const h = Uint32Array.of(0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19)
    const w = new Uint32Array(64)
    const turn = (/** @type {number} */ x, /** @type {number} */ n) => x >>> n | x << 32 - n
    for (let at = 0; at < bytes.length; at += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4)
      for (let i = 16; i < 64; i++) {
        const s0 = turn(w[i - 15], 7) ^ turn(w[i - 15], 18) ^ w[i - 15] >>> 3
        const s1 = turn(w[i - 2], 17) ^ turn(w[i - 2], 19) ^ w[i - 2] >>> 10
        w[i] = w[i - 16] + s0 + w[i - 7] + s1
      }
      let [a, b, c, d, e, f, g, last] = h
      for (let i = 0; i < 64; i++) {
        const t1 = last + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + (e & f ^ ~e & g) + SHA_K[i] + w[i]
        const t2 = (turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + (a & b ^ a & c ^ b & c)
        last = g
        g = f
        f = e
        e = d + t1 | 0
        d = c
        c = b
        b = a
        a = t1 + t2 | 0
      }
      for (const [i, x] of [a, b, c, d, e, f, g, last].entries()) h[i] += x
    }
    return Array.from(h, x => x.toString(16).padStart(8, '0')).join('')
  }

  // TextEncoder turns every lone surrogate into the same character
  /** @param {string} text @returns {number[]} */
  function utf8 (text) {
    const out = []
    for (const char of text) {
      const c = /** @type {number} */ (char.codePointAt(0))
      if (c < 0x80) out.push(c)
      else if (c < 0x800) out.push(c >> 6 | 0xc0, c & 63 | 0x80)
      else if (c < 0x10000) out.push(c >> 12 | 0xe0, c >> 6 & 63 | 0x80, c & 63 | 0x80)
      else out.push(c >> 18 | 0xf0, c >> 12 & 63 | 0x80, c >> 6 & 63 | 0x80, c & 63 | 0x80)
    }
    return out
  }

  /** @param {unknown} raw @returns {string} '' for none that can be used */
  function readSalt (raw) {
    return typeof raw === 'string' && SALT_RE.test(raw) ? raw : ''
  }

  /** @param {string} salt @param {string} name @returns {string} */
  function nameHash (salt, name) {
    return sha256(Uint8Array.from([...(salt.match(/../g) || []).map(x => parseInt(x, 16)), ...utf8(name)]))
  }

  /** @param {unknown} x @returns {x is 'only' | 'yes'} */
  const choseDirect = x => x === 'only' || x === 'yes'

  // a record that can't be read matches no container, so its number stays blocked
  /** @param {unknown} raw @returns {KeptRecord} */
  function keptRecord (raw) {
    const r = record(raw)
    const hash = (/** @type {unknown} */ x) => typeof x === 'string' && HASH_RE.test(x)
    if (!r || !Array.isArray(r.ask) || !r.ask.every(hash) || !Array.isArray(r.was) || strings(r.was).length < r.was.length || !(hash(r.now) || r.now === null || (r.now === undefined && r.ask.length))) return { ask: [], now: null, was: [] }
    if (r.bare !== undefined && r.bare !== 'yes') return { ask: [], now: null, was: [] }
    /** @type {KeptRecord} */
    const out = { ask: strings(r.ask), was: strings(r.was) }
    if (r.now !== undefined) out.now = /** @type {string | null} */ (r.now)
    if (r.bare) out.bare = r.bare
    else if (choseDirect(r.direct)) out.direct = r.direct
    return out
  }

  /** @param {string[]} ask @param {string} hash @returns {string[]} */
  function alsoAsked (ask, hash) {
    return [...ask, hash].slice(-ASKED_KEPT)
  }

  // the last one is the oldest container's exit, so it's never dropped
  /** @param {string[]} was @param {unknown} host @returns {string[]} */
  function usedBefore (was, host) {
    if (typeof host !== 'string' || !host || was.includes(host)) return was
    return was.length < EXITS_KEPT ? [host, ...was] : [host, ...was.slice(0, EXITS_KEPT - 2), was[was.length - 1]]
  }

  // only 'open' lets a marked number go direct
  /**
   * @param {KeptRecord} r
   * @param {unknown} entry what is stored for the number
   * @param {string | null | undefined} hash of the name Firefox lists, null for no text, undefined where it lists none
   * @returns {'shut' | 'stored' | 'open'}
   */
  function judgeRecord (r, entry, hash) {
    if (entry === undefined) return 'shut'
    const e = record(entry)
    if (e && e.provider === 'direct') return choseDirect(r.direct) && !r.bare && typeof hash === 'string' && r.now === hash && !r.ask.includes(hash) ? 'stored' : 'shut'
    if (hash === undefined) return 'stored'
    if (hash === null || r.ask.includes(hash)) return 'shut'
    if (r.now === undefined) return 'stored'
    if (r.now !== hash) return 'shut'
    if (!isGone(entry)) return 'stored'
    return r.bare === 'yes' ? 'open' : 'shut'
  }

  /** @param {string} check @param {unknown} raw @returns {{ own?: OwnCheck }} */
  function ownOf (check, raw) {
    const own = check === 'own' ? readOwn(raw, 'tor') : undefined
    return own ? { own } : {}
  }

  // storage decides only how a built-in port is checked
  /**
   * @param {unknown} raw
   * @returns {TorPort[]}
   */
  function torPorts (raw) {
    const stored = records(raw)
    /** @type {TorPort[]} */
    const out = TOR_PRESETS.map((p) => {
      const e = stored.find(e => e.id === p.id)
      const check = /** @type {CheckId} */ (e ? storedCheck(e, 'local') : 'local')
      return { id: p.id, port: p.port, label: '', check, ...ownOf(check, e && e.own) }
    })
    for (const e of stored) {
      const { id, port } = e
      if (typeof id !== 'string' || !TOR_ID_RE.test(id)) continue
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) continue
      if (out.some(p => p.id === id || p.port === port)) continue
      // no default, or a damaged entry would read as This computer only
      const check = /** @type {CheckId} */ (storedCheck(e, ''))
      out.push({
        id,
        port,
        label: typeof e.label === 'string' ? e.label.slice(0, LABEL_MAX) : '',
        check,
        ...ownOf(check, e.own),
        user: true
      })
    }
    return out
  }

  const TOR_HOST = '127.0.0.1'

  /** @param {TorPort} port @returns {ContainerConfig} */
  function torConfig (port) {
    return { provider: 'tor', host: `tor:${port.id}`, ip: TOR_HOST, port: port.port, socksHost: '', city: '', country: '', cc: '', check: port.check, ...ownOf(port.check, port.own) }
  }

  /** @param {TorPort[]} ports @returns {Record<string, unknown>[]} */
  function storedTorPorts (ports) {
    return ports.map(p => ({ id: p.id, ...(p.user ? { port: p.port, label: p.label } : {}), check: p.check, ...ownOf(p.check, p.own) }))
  }

  // only tor answers a web request on its SOCKS port this way
  /** @param {unknown} status @param {unknown} statusText @returns {boolean} */
  function looksLikeTor (status, statusText) {
    return status === 501 && statusText === 'Tor is not an HTTP Proxy'
  }

  const TOKEN_RE = /^[0-9a-f]{32}$/
  const TOKEN_DRAWS = 4
  const SITES_MAX = 500
  const SITES_TABLESS = 250
  const TAB_SITES_MAX = 2000
  const HOST_MAX = 253
  const SINGLES_MAX = 60
  const SINGLES_WINDOW_MS = 60 * 1000

  // Memory only. A password is the container's token, or that and the site's
  // own, so two containers never share one whatever the site is.
  /**
   * @param {() => string} random 16 random bytes as hex, new on every call
   * @param {() => number} [clock]
   * @param {unknown} [tabSite]
   */
  function createTorLogins (random, clock = Date.now, tabSite) {
    /** @type {Map<string, { token: string, since: number, single?: string, sites: Map<string, { nonce: string, since: number, owner: unknown }> }>} */
    const byId = new Map()
    // kept apart from byId, so new circuits for a container do not start the count again
    /** @type {Map<string, number[]>} */
    const singles = new Map()
    /** @type {Map<unknown, unknown>} */
    const shown = tabSite instanceof Map ? tabSite : new Map()
    /** @param {unknown} tab @param {string} site @returns {boolean} */
    const shows = (tab, site) => typeof tab === 'number' && shown.get(tab) === site

    // '' if the source gives none, and the router then sends the request nowhere
    /** @param {(t: string) => boolean} held @returns {string} */
    function draw (held) {
      for (let i = 0; i < TOKEN_DRAWS; i++) {
        let t
        try {
          t = random()
        } catch {
          return ''
        }
        if (typeof t === 'string' && TOKEN_RE.test(t) && !held(t)) return t
      }
      return ''
    }
    /** @param {string} [not] @returns {string} */
    const drawToken = not => draw(t => t === not || [...byId.values()].some(e => e.token === t))
    /** @param {{ sites: Map<string, { nonce: string }> }} e @param {string} [not] @returns {string} */
    const drawNonce = (e, not) => draw(t => t === not || [...e.sites.values()].some(s => s.nonce === t))

    const NO_TAB = 'no tab'
    /** @param {unknown} owner @returns {boolean} */
    const noTab = owner => owner === NO_TAB

    // tabs and requests with no tab have a share each, so a page walking through
    // hundreds of sites cannot push out a site another tab has open
    /** @param {{ sites: Map<string, { owner: unknown }> }} e */
    function trim (e) {
      if (e.sites.size <= SITES_TABLESS) return
      /** @type {Map<unknown, number> | undefined} */
      let open
      /** @param {string} site @returns {number | undefined} */
      const shower = (site) => {
        if (!open) {
          open = new Map()
          for (const [tab, host] of shown) if (typeof tab === 'number' && !open.has(host)) open.set(host, tab)
        }
        return open.get(site)
      }
      let tabless = 0
      for (const s of e.sites.values()) if (noTab(s.owner)) tabless++
      for (const [site, s] of e.sites) {
        if (tabless <= SITES_TABLESS) break
        if (!noTab(s.owner)) continue
        const tab = shower(site)
        if (tab === undefined) e.sites.delete(site)
        else s.owner = tab
        tabless--
      }
      if (e.sites.size - tabless <= SITES_MAX - SITES_TABLESS) return
      /** @type {Map<unknown, number>} */
      const held = new Map()
      for (const [site, s] of e.sites) {
        if (noTab(s.owner)) continue
        // a tab shows one site, so it is handed one entry at most
        s.owner = shower(site) ?? s.owner
        held.set(s.owner, (held.get(s.owner) || 0) + 1)
      }
      while (e.sites.size - tabless > SITES_MAX - SITES_TABLESS) {
        const most = Math.max(...held.values())
        /** @type {string | undefined} */
        let drop
        for (const [site, s] of e.sites) {
          if (noTab(s.owner) || held.get(s.owner) !== most) continue
          if (drop === undefined) drop = site
          if (shows(s.owner, site)) continue
          drop = site
          break
        }
        const s = drop === undefined ? undefined : e.sites.get(drop)
        if (!s) return
        held.set(s.owner, most - 1)
        e.sites.delete(/** @type {string} */ (drop))
      }
    }

    /** @param {unknown} id @returns {id is string} */
    const named = id => typeof id === 'string' && id !== ''
    /** @param {unknown} site @returns {site is string} */
    const sited = site => typeof site === 'string' && site !== '' && site.length <= HOST_MAX

    /** @param {string} id */
    function entry (id) {
      let e = byId.get(id)
      if (e) return e
      const token = drawToken()
      if (!token) return undefined
      e = { token, since: clock(), sites: new Map() }
      byId.set(id, e)
      return e
    }

    return {
      /**
       * @param {unknown} id
       * @param {unknown} [site]
       * @param {unknown} [owner]
       * @returns {string}
       */
      password (id, site, owner) {
        if (!named(id)) return ''
        const e = entry(id)
        if (!e) return ''
        if (!sited(site)) return e.token
        const tab = typeof owner === 'number' && owner >= 0 ? owner : NO_TAB
        let s = e.sites.get(site)
        if (s) {
          // most recently used last
          e.sites.delete(site)
          // the tab that uses it holds it from here on, unless its holder is still
          // open on this site
          if (!noTab(tab) && s.owner !== tab && !shows(s.owner, site)) s.owner = tab
        } else {
          const nonce = drawNonce(e)
          if (!nonce) return ''
          s = { nonce, since: clock(), owner: tab }
        }
        e.sites.set(site, s)
        trim(e)
        return e.token + s.nonce
      },
      // Not kept, so it can push no site's login out. A page decides how many
      // there are, so a container gets SINGLES_MAX in any SINGLES_WINDOW_MS.
      /** @param {unknown} id @returns {string} */
      single (id) {
        if (!named(id)) return ''
        const now = clock()
        for (const [other, times] of singles) {
          if (other !== id && !times.some(t => now - t < SINGLES_WINDOW_MS)) singles.delete(other)
        }
        // a time ahead of the clock counts until the clock has passed it
        const recent = (singles.get(id) || []).filter(t => now - t < SINGLES_WINDOW_MS)
        if (recent.length >= SINGLES_MAX) return ''
        const e = entry(id)
        const nonce = e ? drawNonce(e, e.single || e.token) : ''
        if (!e || !nonce) return ''
        e.single = nonce
        recent.push(now)
        singles.set(id, recent)
        return e.token + nonce
      },
      /** @param {unknown} id @param {unknown} [site] */
      renew (id, site) {
        if (!named(id)) return
        const e = byId.get(id)
        if (sited(site)) {
          const own = e || entry(id)
          if (!own) return
          const prev = own.sites.get(site)
          own.sites.delete(site)
          const nonce = drawNonce(own, prev && prev.nonce)
          if (!nonce) return
          own.sites.set(site, { nonce, since: clock(), owner: prev && prev.owner })
          trim(own)
          return
        }
        byId.delete(id)
        const token = drawToken(e && e.token)
        if (token) byId.set(id, { token, since: clock(), sites: new Map() })
      },
      /** @param {unknown} id */
      forget (id) {
        if (named(id)) byId.delete(id)
      },
      /** @param {unknown} id @param {unknown} [site] @returns {number | undefined} */
      since (id, site) {
        const e = named(id) ? byId.get(id) : undefined
        if (!e) return undefined
        if (!sited(site)) return e.since
        const s = e.sites.get(site)
        return s ? s.since : undefined
      },
      /** @returns {string[]} */
      ids: () => [...byId.keys()],
      /** @param {unknown} id @returns {number} */
      sites (id) {
        const e = named(id) ? byId.get(id) : undefined
        return e ? e.sites.size : 0
      }
    }
  }

  /** @param {unknown} url @returns {string} */
  function httpHost (url) {
    if (typeof url !== 'string') return ''
    try {
      const u = new URL(url)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
      return u.hostname.length <= HOST_MAX ? u.hostname : ''
    } catch {
      return ''
    }
  }

  /** @param {unknown} url @returns {string} */
  function documentHost (url) {
    return httpHost(typeof url === 'string' && url.startsWith('blob:') ? url.slice(5) : url)
  }

  // The site picks the circuit and never where a request is sent. The tab map
  // can run ahead of the page or behind it, so it is asked last.
  /**
   * @param {unknown} details
   * @param {unknown} tabSite
   * @param {unknown} perSite
   * @returns {string}
   */
  function siteOf (details, tabSite, perSite) {
    const d = record(details)
    if (perSite !== true || !d) return ''
    const tabId = d.tabId
    if (tabId === -1) return documentHost(d.documentUrl)
    if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) return ''
    const map = tabSite instanceof Map ? tabSite : undefined
    /** @param {string} host @returns {string} */
    const note = (host) => {
      if (!host || !map) return host
      map.delete(tabId)
      map.set(tabId, host)
      // a tab that closed before its last request was routed
      if (map.size > TAB_SITES_MAX) map.delete(map.keys().next().value)
      return host
    }
    const known = () => {
      const host = map ? map.get(tabId) : undefined
      return typeof host === 'string' ? host : ''
    }
    if (d.type === 'main_frame') return note(httpHost(d.url))
    const ancestors = Array.isArray(d.frameAncestors) ? d.frameAncestors : []
    if (ancestors.length) {
      // parent first, the page last
      const top = record(ancestors[ancestors.length - 1])
      return note(httpHost(top ? top.url : undefined)) || known()
    }
    const doc = documentHost(d.documentUrl)
    // only the exact 0 of the top frame, since Firefox 160 gives -1 where a
    // request has no frame
    if (d.frameId === 0 && doc) return note(doc)
    return known() || doc
  }

  // a shared worker started from a data: address names no site, and on the
  // container's circuit the same script on two sites would meet
  /**
   * @param {unknown} details
   * @param {unknown} perSite
   * @returns {boolean}
   */
  function alone (details, perSite) {
    const d = record(details)
    return perSite === true && Boolean(d) && /** @type {Record<string, unknown>} */ (d).tabId === -1
      && /** @type {Record<string, unknown>} */ (d).thirdParty === true
      && documentHost(/** @type {Record<string, unknown>} */ (d).documentUrl) === ''
  }

  // the blocked page names the page that was stopped in its own address
  /**
   * @param {unknown} url
   * @param {unknown} blockedPage
   * @returns {string}
   */
  function pageSite (url, blockedPage) {
    if (typeof url !== 'string') return ''
    if (typeof blockedPage !== 'string' || blockedPage === '' || !url.startsWith(`${blockedPage}?`)) return httpHost(url)
    try {
      return httpHost(new URL(url).searchParams.get('url'))
    } catch {
      return ''
    }
  }

  // Mullvad's address is here and nowhere else
  /** @type {Record<string, { url: string, floor: number, timeout: number }>} */
  const CHECKERS = {
    mullvad: { url: 'https://am.i.mullvad.net/json', floor: 0, timeout: 10000 },
    torproject: { url: 'https://check.torproject.org/api/ip', floor: 60000, timeout: 10000 },
    reach: { url: 'https://detectportal.firefox.com/success.txt', floor: 60000, timeout: 10000 },
    wtfismyip: { url: 'https://myip.wtf/json', floor: 60000, timeout: 10000 },
    identme: { url: 'https://ident.me/json', floor: 60000, timeout: 10000 },
    ipify: { url: 'https://api64.ipify.org/?format=json', floor: 60000, timeout: 10000 },
    // the Tor Project's own site, which has no https onion
    onion: { url: 'http://2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion/', floor: 0, timeout: 40000 }
  }

  const TIMING = {
    torTimeoutMs: 40000,
    torRetryMs: 2000,
    lookTimeoutMs: 8000,
    errorLookMs: 60000,
    blockedLookMs: 15000,
    ownTimeoutMs: 10000,
    i2pTimeoutMs: 40000,
    floorMs: 60000,
    gapMinMs: 2000,
    gapMaxMs: 6000
  }

  // in the order the lists show them
  /** @type {Record<string, string[]>} */
  const CHECKS_FOR = {
    custom: ['torproject', 'mullvad', 'reach', 'wtfismyip', 'identme', 'ipify', 'own', 'off'],
    tor: ['local', 'torproject', 'onion', 'mullvad', 'reach', 'wtfismyip', 'identme', 'ipify', 'own']
  }
  const OWN_SCHEMES = ['https:']
  // names whose own network encrypts the way there, so http is taken too
  const I2P_RE = /^(?:[a-z0-9-]+\.)+i2p$/
  const ONION_RE = /^(?:[a-z0-9-]+\.)*[a-z2-7]{56}\.onion$/
  const OWN_URL_MAX = 300
  const OWN_FIELD_MAX = 60
  const OWN_RULES = ['2xx', 'ip', 'json']
  const TOR_LANE = 'tor'
  const PAGE_FAIL_HOSTS = 3
  const PAGE_FAIL_WINDOW_MS = 5 * 60 * 1000
  // what a page load ends in on a dead exit that does not refuse outright
  const PAGE_ERRORS = ['NS_ERROR_NET_TIMEOUT', 'NS_ERROR_NET_RESET', 'NS_ERROR_CONNECTION_REFUSED', 'NS_ERROR_UNKNOWN_HOST']

  /** @param {unknown} provider @param {unknown} check @returns {boolean} */
  function offers (provider, check) {
    return typeof provider === 'string' && typeof check === 'string' && Object.hasOwn(CHECKS_FOR, provider) && CHECKS_FOR[provider].includes(check)
  }

  const LESSER = ['wtfismyip', 'identme', 'ipify']

  /**
   * @param {unknown} provider
   * @returns {{ first: string[], other: string[], last: string[] }}
   */
  function checkList (provider) {
    const all = typeof provider === 'string' && Object.hasOwn(CHECKS_FOR, provider) ? CHECKS_FOR[provider] : []
    const other = all.filter(id => LESSER.includes(id))
    const at = other.length ? all.indexOf(other[0]) : all.length
    return { first: all.slice(0, at), other, last: all.slice(at + other.length) }
  }

  // one browser asking about two exits lets a service tie them together, and
  // a Tor port is only asked while a container is on it
  /**
   * @param {unknown} kind
   * @param {unknown} check
   * @param {unknown} target
   * @param {unknown} world
   * @returns {{ exits: string[], mullvad: boolean, tor: boolean }}
   */
  function sharedChecks (kind, check, target, world) {
    /** @type {{ exits: string[], mullvad: boolean, tor: boolean }} */
    const none = { exits: [], mullvad: false, tor: false }
    // the onion address is reached inside Tor
    if (typeof check !== 'string' || !Object.hasOwn(CHECKERS, check) || check === 'onion') return none
    const w = record(world) || {}
    const held = record(w.containers)
    const containers = records(held && !Array.isArray(held) ? Object.values(held) : [])
    const exits = records(w.customExits)
      .filter(e => e.check === check && `custom:${e.id}` !== target && typeof e.label === 'string' && e.label !== '')
      .map(e => /** @type {string} */ (e.label))
    const mullvad = check === 'mullvad' && containers.some(c => c.provider === 'mullvad')
    const tor = kind === 'custom' && records(w.torPorts)
      .some(p => p.check === check && containers.some(c => c.provider === 'tor' && c.host === `tor:${p.id}`))
    return { exits, mullvad, tor }
  }

  /**
   * @param {unknown} text
   * @returns {'' | 'empty' | 'scheme' | 'port' | 'shape'}
   */
  function hostProblem (text) {
    if (typeof text !== 'string' || text === '') return 'empty'
    if (text.includes('://')) return 'scheme'
    if (/^[^:]+:\d+$/.test(text)) return 'port'
    const shape = text.includes(':') ? /^[0-9a-f:.]+$/i : /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?\.?$/i
    return shape.test(text) ? '' : 'shape'
  }

  /** @param {unknown} text @returns {boolean} */
  function looksLikeName (text) {
    if (typeof text !== 'string') return false
    const s = text.trim().toLowerCase()
    if (!s || 'localhost'.startsWith(s) || s.includes(':')) return false
    return /[g-z]/.test(s) || /\.[a-f]/.test(s)
  }

  /**
   * @param {unknown} from
   * @param {unknown} to
   * @param {unknown} noteOff
   * @returns {boolean}
   */
  function asksCookieNote (from, to, noteOff) {
    if (typeof from !== 'string' || from === '' || from === 'direct' || typeof to !== 'string' || to === '') return false
    return from !== to && noteOff !== true
  }

  const ALSO_MAX = 3
  const ALSO_NAME_MAX = 24

  /**
   * @param {unknown} typed
   * @param {unknown} world
   * @returns {{ tab: 'tor' | 'custom', text: string, host?: string }[]}
   */
  function alsoMatches (typed, world) {
    const q = typeof typed === 'string' ? typed.trim().toLowerCase() : ''
    if (q.length < 2) return []
    const w = record(world) || {}
    /** @type {{ tab: 'tor' | 'custom', text: string, host?: string }[]} */
    const hits = []
    // a label Bulkhead made up for an unnamed port is not searched
    const named = (/** @type {Record<string, unknown>} */ p) => p.user === true && typeof p.label === 'string' && p.label !== `port ${p.port}` && p.label.toLowerCase().includes(q)
    if (w.torEnabled === true && ('tor'.startsWith(q) || 'onion'.startsWith(q) || records(w.torPorts).some(p => named(p) || String(p.port).startsWith(q)))) {
      hits.push({ tab: 'tor', text: 'the Tor tab' })
    }
    for (const e of records(w.customExits)) {
      if (typeof e.id !== 'string' || e.id === '' || typeof e.label !== 'string') continue
      if (!e.label.toLowerCase().includes(q) && !(typeof e.host === 'string' && e.host.toLowerCase().includes(q))) continue
      const name = e.label.length > ALSO_NAME_MAX ? `${e.label.slice(0, ALSO_NAME_MAX - 1)}\u2026` : e.label
      hits.push({ tab: 'custom', text: `${name}, under Custom`, host: `custom:${e.id}` })
    }
    if ('custom'.startsWith(q) && !hits.some(x => x.tab === 'custom')) hits.push({ tab: 'custom', text: 'the Custom tab' })
    return hits.slice(0, ALSO_MAX)
  }

  /**
   * @param {unknown} c
   * @param {unknown} ports
   * @returns {TorPortView | undefined}
   */
  function torPortOf (c, ports) {
    const r = record(c)
    if (!r || r.provider !== 'tor') return undefined
    const own = records(ports).find(p => `tor:${p.id}` === r.host && p.port === r.port)
    if (own) return /** @type {any} */ (own)
    return /** @type {any} */ ({ id: '', port: r.port, label: '', check: typeof r.check === 'string' ? r.check : '' })
  }

  /** @param {unknown} c @param {unknown} ports @returns {Record<string, unknown> | undefined} */
  function likelyPort (c, ports) {
    const list = records(ports)
    return record(torPortOf(c, list)) || list.find(p => p.found === true) || list.find(p => p.found === null) || list.find(p => p.found === undefined)
  }

  // same test as onMullvad in background.js
  /** @param {Record<string, unknown>} c @returns {boolean} */
  function mullvadExit (c) {
    const { ip, port, username, password } = c
    return c.provider === 'mullvad'
      && typeof ip === 'string' && ip !== '' && !/[\s/]/.test(ip)
      && typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535
      && (username == null || typeof username === 'string')
      && (password == null || typeof password === 'string')
  }

  /**
   * @param {unknown} asked the tab the opener named
   * @param {unknown} mine the provider of this container's exit
   * @param {unknown} containers
   * @param {string[]} offered
   * @returns {string}
   */
  function openingTab (asked, mine, containers, offered) {
    for (const p of [asked, mine]) if (typeof p === 'string' && offered.includes(p)) return p
    const all = Object.values(record(containers) || {}).map(c => record(c) || {})
    if (all.some(mullvadExit)) return 'mullvad'
    const used = all.map(c => c.provider)
    // with nobody on Mullvad its tab would fetch the list for a user who came for Tor
    return ['tor', 'custom'].find(p => used.includes(p) && offered.includes(p)) || 'mullvad'
  }

  /** @param {unknown} tab @param {unknown} asked @returns {boolean} */
  function wantsList (tab, asked) {
    return tab === 'mullvad' && asked !== true
  }

  /**
   * @param {unknown} c
   * @param {unknown} ports
   * @returns {{ text: string, level: '' | 'warn' }}
   */
  function torCaption (c, ports) {
    const p = likelyPort(c, ports)
    if (!p || p.found === false) return { text: 'not found', level: 'warn' }
    return { text: `port ${p.port}`, level: '' }
  }

  // a look answers late, and may move the choice only while the user has touched nothing
  /**
   * @param {unknown} sel
   * @param {unknown} touched
   * @param {unknown} c
   * @param {unknown} ports
   * @returns {string}
   */
  function torPick (sel, touched, c, ports) {
    const list = records(ports).filter(p => typeof p.id === 'string' && p.id !== '')
    if (touched === true && list.some(p => p.id === sel)) return /** @type {string} */ (sel)
    // a container on a port with no record is on none of these
    const mine = torPortOf(c, list)
    const pick = likelyPort(mine && mine.id ? c : undefined, list) || list[0]
    return pick ? /** @type {string} */ (pick.id) : ''
  }

  /** @param {string} text @returns {boolean} */
  function isIpv4 (text) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
    return Boolean(m) && /** @type {string[]} */ (m).slice(1).every(n => Number(n) <= 255 && String(Number(n)) === n)
  }

  // the only thing ever taken out of a service's answer, so it is also what
  // keeps an answer off the screen
  /** @param {unknown} text @returns {boolean} */
  function isIp (text) {
    if (typeof text !== 'string' || text.length > 45) return false
    if (isIpv4(text)) return true
    if (!/^[0-9a-fA-F:.]+$/.test(text) || !text.includes(':')) return false
    const halves = text.split('::')
    if (halves.length > 2) return false
    const groups = halves.flatMap(h => h === '' ? [] : h.split(':'))
    let n = 0
    for (const [i, g] of groups.entries()) {
      if (g.includes('.')) {
        if (i !== groups.length - 1 || !isIpv4(g)) return false
        n += 2
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return false
        n++
      }
    }
    return halves.length === 2 ? n <= 7 : n === 8
  }

  // Firefox hands no proxy a request for these, so a check there would never
  // go through the exit
  /** @param {string} host @returns {boolean} */
  function onThisComputer (host) {
    const h = host.endsWith('.') ? host.slice(0, -1) : host
    return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  }

  /** @param {unknown} url @returns {'' | 'i2p' | 'onion'} */
  function hiddenNet (url) {
    const host = httpHost(url)
    return I2P_RE.test(host) ? 'i2p' : ONION_RE.test(host) ? 'onion' : ''
  }

  /** @param {{ check?: unknown, own?: OwnCheck }} port @returns {boolean} */
  function asksOnion (port) {
    return port.check === 'onion' || (port.check === 'own' && Boolean(port.own) && hiddenNet(/** @type {OwnCheck} */ (port.own).url) === 'onion')
  }

  /**
   * @param {unknown} text
   * @param {unknown} [provider]
   * @returns {{ url: string, error?: undefined } | { url?: undefined, error: 'scheme' | 'local' | 'long' | 'i2p' | 'name' }}
   */
  function parseCheckUrl (text, provider) {
    if (typeof text !== 'string') return { error: 'scheme' }
    let u
    try {
      u = new URL(text.trim())
    } catch {
      return { error: 'scheme' }
    }
    if (provider === 'tor' && /(^|\.)i2p\.?$/.test(u.hostname)) return { error: 'i2p' }
    if (u.username || u.password || !u.hostname) return { error: 'scheme' }
    const takesHttp = provider === 'custom' || provider === 'tor'
    if (!OWN_SCHEMES.includes(u.protocol) && !(takesHttp && hiddenNet(u.href))) {
      return { error: takesHttp && u.protocol === 'http:' && /(^|\.)(i2p|onion)\.?$/.test(u.hostname) ? 'name' : 'scheme' }
    }
    if (onThisComputer(u.hostname)) return { error: 'local' }
    // the token goes behind the #
    u.hash = ''
    const url = u.href
    if (url.includes('#')) return { error: 'scheme' }
    return url.length > OWN_URL_MAX ? { error: 'long' } : { url }
  }

  // HTTPS-Only Mode does this to an extension's request, save for .onion
  /** @param {unknown} asked @param {unknown} seen @returns {boolean} */
  function movedToHttps (asked, seen) {
    if (typeof asked !== 'string' || typeof seen !== 'string') return false
    try {
      return new URL(`https${asked.slice(4)}`).href === seen.split('#', 1)[0]
    } catch {
      return false
    }
  }

  /** @param {unknown} raw @param {unknown} [provider] @returns {OwnCheck | undefined} */
  function readOwn (raw, provider) {
    const r = record(raw)
    if (!r) return undefined
    const { url } = parseCheckUrl(r.url, provider)
    const rule = r.rule
    if (!url || typeof rule !== 'string' || !OWN_RULES.includes(rule)) return undefined
    // over http the exit could have written the answer itself
    if (rule !== '2xx' && url.startsWith('http:') && hiddenNet(url)) return undefined
    if (rule !== 'json') return { url, rule: /** @type {OwnCheck['rule']} */ (rule), field: '' }
    const field = r.field
    if (typeof field !== 'string' || field === '' || field.length > OWN_FIELD_MAX) return undefined
    return { url, rule, field }
  }

  /** @type {Record<string, string>} */
  const UNASKED = { custom: 'off', tor: 'local' }

  // an exit goes unasked only where the container's copy says so too, or a
  // lost record would open a container by default
  /**
   * @param {ContainerConfig | undefined} c
   * @param {unknown} exits
   * @param {TorPort[] | undefined} ports
   * @returns {{ check: CheckId | undefined, own: OwnCheck | undefined }}
   */
  function resolveCheck (c, exits, ports) {
    /** @type {{ check: CheckId | undefined, own: OwnCheck | undefined }} */
    const none = { check: undefined, own: undefined }
    if (!c) return none
    if (c.provider === 'mullvad') return { check: 'mullvad', own: undefined }
    if (c.provider === 'custom') {
      const exit = records(exits).find(e => typeof e.id === 'string' && `custom:${e.id}` === c.host)
      if (!exit) return none
      // saved before there was a choice, when Mullvad checked every exit
      const check = /** @type {CheckId} */ (storedCheck(exit, 'mullvad'))
      if (check === UNASKED.custom && c.check !== check) return none
      return { check, own: check === 'own' ? readOwn(exit.own, 'custom') : undefined }
    }
    if (c.provider === 'tor') {
      const port = (Array.isArray(ports) ? ports : []).find(p => `tor:${p.id}` === c.host && p.port === c.port)
      if (!port || (port.check === UNASKED.tor && c.check !== port.check)) return none
      return { check: port.check, own: ownOf(port.check, port.own).own }
    }
    return none
  }

  /** @param {ContainerConfig | undefined} c @returns {string | null} */
  function checkAddress (c) {
    if (!c || typeof c.check !== 'string') return null
    if (c.check === 'own') return c.own && typeof c.own === 'object' && typeof c.own.url === 'string' ? c.own.url : null
    return Object.hasOwn(CHECKERS, c.check) ? CHECKERS[c.check].url : null
  }

  /** @param {string} text @returns {Record<string, unknown> | undefined} */
  function jsonObject (text) {
    try {
      const j = JSON.parse(text)
      return j && typeof j === 'object' && !Array.isArray(j) ? j : undefined
    } catch {
      return undefined
    }
  }

  /** @type {Record<string, string>} */
  const IP_KEY = { mullvad: 'ip', torproject: 'IP', wtfismyip: 'YourFuckingIPAddress', identme: 'ip', ipify: 'ip' }

  // only an address is taken out of an answer, and a health of null is an HTTP
  // error, see keptHealth
  /**
   * @param {unknown} check
   * @param {OwnCheck | undefined} own
   * @param {unknown} status
   * @param {string} text
   * @param {boolean} onTor
   * @returns {{ health: Health | null, ip: string }}
   */
  function readAnswer (check, own, status, text, onTor) {
    /** @type {{ health: Health, ip: string }} */
    const fail = { health: 'checkfail', ip: '' }
    if (typeof check !== 'string' || typeof text !== 'string') return fail
    // any response at all came through tor from an onion service
    if (check === 'onion') return typeof status === 'number' && status >= 100 ? { health: 'reachable', ip: '' } : fail
    if (check !== 'own' && check !== 'reach' && !Object.hasOwn(IP_KEY, check)) return fail
    if (typeof status !== 'number' || !(status >= 200 && status <= 299)) return { health: null, ip: '' }
    if (check === 'reach') return text.trim() === 'success' ? { health: 'reachable', ip: '' } : fail
    if (check === 'own') {
      const o = record(own)
      if (!o) return fail
      if (o.rule === '2xx') return { health: 'reachable', ip: '' }
      if (o.rule === 'ip') return isIp(text.trim()) ? { health: 'up', ip: text.trim() } : fail
      if (o.rule !== 'json' || typeof o.field !== 'string' || o.field === '' || o.field.length > OWN_FIELD_MAX) return fail
      const j = jsonObject(text)
      const ip = j && Object.hasOwn(j, o.field) ? j[o.field] : undefined
      return isIp(ip) ? { health: 'up', ip: /** @type {string} */ (ip) } : fail
    }
    const j = jsonObject(text)
    const ip = j && Object.hasOwn(j, IP_KEY[check]) ? j[IP_KEY[check]] : undefined
    if (!j || !isIp(ip)) return fail
    const seen = /** @type {string} */ (ip)
    // only the Tor Project can say whether an address is a Tor exit
    if (check === 'torproject' && onTor) {
      const listed = Object.hasOwn(j, 'IsTor') ? j.IsTor : undefined
      return listed === true ? { health: 'up', ip: seen } : listed === false ? { health: 'nottor', ip: seen } : fail
    }
    return { health: 'up', ip: seen }
  }

  // a verdict earned in this session stays, and an error page is never an
  // exit's first pass
  /** @param {unknown} prev @returns {Health} */
  function keptHealth (prev) {
    return typeof prev === 'string' && prev !== '' && prev !== 'unknown' ? /** @type {Health} */ (prev) : 'checkfail'
  }

  // never for a Tor port, whose check runs when asked
  /** @param {ContainerConfig | undefined} c @returns {boolean} */
  function polls (c) {
    if (!c || (c.provider !== 'mullvad' && c.provider !== 'custom')) return false
    return checkAddress(c) !== null
  }

  /** @param {unknown} check @returns {number} */
  function floorFor (check) {
    return typeof check === 'string' && Object.hasOwn(CHECKERS, check) ? CHECKERS[check].floor : TIMING.floorMs
  }

  // the floor is applied after the jitter, or the low end of the jitter would undercut it
  /** @param {unknown} check @param {number} base @param {number} random @returns {number} */
  function dueIn (check, base, random) {
    return Math.max(floorFor(check), Math.round(base * (0.7 + random * 0.6)))
  }

  // for a service with a floor the wait counts from the last request of any kind to it
  /**
   * @param {unknown} check
   * @param {number} now
   * @param {number | undefined} lastError
   * @param {number | undefined} lastAsked
   * @param {number} cooldown
   * @returns {boolean}
   */
  function errorProbeDue (check, now, lastError, lastAsked, cooldown) {
    const floor = floorFor(check)
    if (!floor) return now - (lastError || 0) >= cooldown
    return now - Math.max(lastError || 0, lastAsked || 0) >= Math.max(cooldown, floor)
  }

  /** @param {ContainerConfig} c @param {unknown} address the one being asked @returns {number} */
  function timeoutFor (c, address) {
    if (c.provider === 'tor') return TIMING.torTimeoutMs
    if (typeof c.check === 'string' && Object.hasOwn(CHECKERS, c.check)) return CHECKERS[c.check].timeout
    const net = hiddenNet(address)
    return net === 'i2p' ? TIMING.i2pTimeoutMs : net === 'onion' ? TIMING.torTimeoutMs : TIMING.ownTimeoutMs
  }

  // a blocked container is asked again soon anyway, and a second try would hold the lane
  /** @param {ContainerConfig} c @param {unknown} address the one being asked @param {unknown} open @returns {boolean} */
  function asksAgain (c, address, open) {
    if (c.provider === 'tor') return true
    return open === true && hiddenNet(address) !== ''
  }

  // one lane per outside party, so none ever has two of this browser's checks
  // in flight, and one for Tor ports
  /** @param {ContainerConfig} c @returns {string[]} */
  function lanesOf (c) {
    const lanes = c.provider === 'tor' ? [TOR_LANE] : []
    if (c.check === 'mullvad' || typeof c.check !== 'string') return lanes
    if (c.check !== 'own') return [...lanes, `to:${c.check}`]
    let host = ''
    try {
      host = new URL(c.own ? c.own.url : '').hostname
    } catch {}
    return [...lanes, `to:own:${host}`]
  }

  // A job that found another ahead of it at a service waits a random gap
  // first, so the service does not see two exits in the same moment.
  /**
   * @param {{ wait: (ms: number) => Promise<unknown>, random: () => number }} clock
   * @returns {{ run: <T>(names: string[], job: () => T | Promise<T>) => Promise<T> }}
   */
  function createLanes ({ wait, random }) {
    /** @type {Map<string, { tail: Promise<unknown>, load: number }>} */
    const lanes = new Map()
    return {
      run (names, job) {
        /** @type {() => void} */
        let release = () => {}
        const mine = new Promise((resolve) => {
          release = () => resolve(undefined)
        })
        const ahead = []
        let gapped = false
        for (const name of names) {
          let lane = lanes.get(name)
          if (!lane) lanes.set(name, lane = { tail: Promise.resolve(), load: 0 })
          if (lane.load > 0 && name !== TOR_LANE) gapped = true
          lane.load++
          ahead.push(lane.tail)
          lane.tail = mine
        }
        const gap = () => wait(Math.round(TIMING.gapMinMs + random() * (TIMING.gapMaxMs - TIMING.gapMinMs)))
        const out = Promise.all(ahead).then(() => gapped ? gap() : undefined).then(job)
        const done = () => {
          for (const name of names) {
            const lane = lanes.get(name)
            if (lane && --lane.load === 0) lanes.delete(name)
          }
          release()
        }
        out.then(done, done)
        return out
      }
    }
  }

  // a page can cause these, so it can block its own container this way and
  // open nothing
  /**
   * @param {unknown} prev
   * @param {unknown} ev
   * @returns {{ record: { hosts: [string, number][] }, convict: boolean }}
   */
  function pageFailures (prev, ev) {
    const p = record(prev)
    /** @type {[string, number][]} */
    let hosts = (p && Array.isArray(p.hosts) ? p.hosts : [])
      .filter((/** @type {unknown} */ h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'number')
    const e = record(ev)
    if (!e) return { record: { hosts }, convict: false }
    if (e.kind === 'refused') return { record: { hosts }, convict: true }
    if (e.kind === 'response') {
      // only a response that came through the exit says it works
      return { record: { hosts: e.onRoute === true && e.fromCache === false ? [] : hosts }, convict: false }
    }
    const counts = e.kind === 'error' && e.type === 'main_frame' && typeof e.tabId === 'number' && e.tabId >= 0 && e.onRoute === true
      && typeof e.error === 'string' && PAGE_ERRORS.includes(e.error) && typeof e.host === 'string' && e.host !== '' && typeof e.at === 'number'
    if (!counts) return { record: { hosts }, convict: false }
    const at = /** @type {number} */ (e.at)
    const host = /** @type {string} */ (e.host).toLowerCase().replace(/\.$/, '')
    // I2P and Tor answer for a dead site as a dead exit would
    if (/(^|\.)(i2p|onion)$/.test(host)) return { record: { hosts }, convict: false }
    // one page load can fail twice, http and then https, so by host
    hosts = hosts.filter(h => h[0] !== host && at - h[1] <= PAGE_FAIL_WINDOW_MS)
    hosts.push([host, at])
    hosts = hosts.slice(-PAGE_FAIL_HOSTS)
    return { record: { hosts }, convict: hosts.length >= PAGE_FAIL_HOSTS }
  }

  const api = { CHECKERS, TIMING, CHECKS_FOR, OWN_SCHEMES, directMark, isDirect, readContainer, goneMark, isGone, ASKED_KEPT, sha256, readSalt, nameHash, keptRecord, alsoAsked, usedBefore, judgeRecord, assignments, records, strings, clip, torPorts, storedTorPorts, torConfig, looksLikeTor, createTorLogins, siteOf, alone, pageSite, resolveCheck, offers, checkList, sharedChecks, hostProblem, looksLikeName, asksCookieNote, alsoMatches, torPortOf, torCaption, torPick, openingTab, wantsList, isIp, hiddenNet, asksOnion, movedToHttps, parseCheckUrl, readOwn, checkAddress, readAnswer, keptHealth, polls, floorFor, dueIn, errorProbeDue, timeoutFor, asksAgain, lanesOf, createLanes, pageFailures }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else {
    root.providers = api
  }
})(globalThis)
