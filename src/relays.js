'use strict'
// Parses Mullvad's relay list and the cache into one shape, plus helpers.
// No browser APIs so it can be unit tested. Fetching is in background.js.
//
// Canonical relay: { host, socksName, socksHost, socksPort, cc, country,
// city, active, owned, speed, messages }. socksHost is the first label of
// socks_name -- it is what am.i.mullvad.net reports as the exit hostname,
// and the only safe value to compare probes against. Comparing against
// `hostname` flags every container as misrouted.
//
// The relay list's daita flag is deliberately not carried over: DAITA is a
// property of the WireGuard entry link the Mullvad app negotiates, not of a
// SOCKS exit hop inside the tunnel, so surfacing it here would only suggest
// a protection this extension cannot influence.
;(function (root) {
  /** @param {unknown} x @returns {string} */
  const str = x => typeof x === 'string' ? x : ''
  /** @param {unknown} x @param {number} d @returns {number} */
  const num = (x, d) => typeof x === 'number' && Number.isFinite(x) ? x : d
  // A port outside this range cannot become a valid ProxyInfo, and Firefox
  // answers an invalid ProxyInfo with a direct connection.
  /** @param {unknown} x @returns {number} */
  const port = x => Number.isInteger(x) && Number(x) >= 1 && Number(x) <= 65535 ? Number(x) : 1080

  const HOST_RE = /^[a-z]{2}-[a-z0-9]+-wg-\d+$/
  const SOCKS_RE = /^[a-z]{2}-[a-z0-9]+-wg-socks5-\d+$/
  // socksName goes to dns.resolve, so the whole name has to be Mullvad's
  const SOCKS_DOMAIN = '.relays.mullvad.net'

  /** @param {unknown} m @returns {string} */
  function message (m) {
    if (typeof m === 'string') return m
    if (m && typeof m === 'object' && 'message' in m) return str(m.message)
    return ''
  }

  /**
   * The public relay list, https://api.mullvad.net/www/relays/all/.
   * @param {unknown} json
   * @returns {Relay[]}
   */
  function adaptPublic (json) {
    if (!Array.isArray(json)) throw new Error('relay list: expected an array')
    /** @type {Relay[]} */
    const out = []
    for (const r of json) {
      if (!r || typeof r !== 'object') continue
      const e = /** @type {Record<string, unknown>} */ (r)
      if (e.type !== 'wireguard') continue
      const socksName = str(e.socks_name)
      const host = str(e.hostname)
      const socksHost = socksName.split('.')[0]
      if (!HOST_RE.test(host) || !SOCKS_RE.test(socksHost) || socksName !== socksHost + SOCKS_DOMAIN) continue
      out.push({
        host,
        socksName,
        socksHost,
        socksPort: port(e.socks_port),
        cc: str(e.country_code).toLowerCase(),
        country: str(e.country_name),
        city: str(e.city_name),
        active: e.active === true,
        owned: e.owned === true,
        speed: num(e.network_port_speed, 0),
        messages: Array.isArray(e.status_messages) ? e.status_messages.map(message).filter(Boolean) : []
      })
    }
    if (!out.length) throw new Error('relay list: no usable relays')
    return sortRelays(out)
  }

  /**
   * The cached list: canonical already, but off disk and unchecked since it
   * was written, so every field is validated rather than trusted.
   * @param {unknown} json
   * @returns {Relay[]}
   */
  function fromCache (json) {
    if (!Array.isArray(json)) throw new Error('relay cache: expected an array')
    /** @type {Relay[]} */
    const out = []
    for (const r of json) {
      if (!r || typeof r !== 'object') continue
      const e = /** @type {Record<string, unknown>} */ (r)
      const host = str(e.host)
      const socksHost = str(e.socksHost)
      const socksName = str(e.socksName)
      if (!HOST_RE.test(host) || !SOCKS_RE.test(socksHost) || socksName !== socksHost + SOCKS_DOMAIN) continue
      out.push({
        host,
        socksName,
        socksHost,
        socksPort: port(e.socksPort),
        cc: str(e.cc).toLowerCase(),
        country: str(e.country),
        city: str(e.city),
        active: e.active === true,
        owned: e.owned === true,
        speed: num(e.speed, 0),
        messages: Array.isArray(e.messages) ? e.messages.map(message).filter(Boolean) : []
      })
    }
    if (!out.length) throw new Error('relay cache: no usable relays')
    return sortRelays(out)
  }

  /** @param {Relay[]} next @param {Relay[]} current @returns {boolean} */
  function lostMostActive (next, current) {
    return next.filter(r => r.active).length * 2 < current.filter(r => r.active).length
  }

  // no PAYMENT, and nothing we haven't seen yet
  const NOTICE_AREAS = new Set(['EVERYWHERE', 'SERVERS'])
  const NOTICE_MAX = 3
  const NOTICE_MAX_LEN = 500
  // entries can all point at one huge string, so don't read many
  const NOTICE_MAX_READ = 32

  /**
   * Status messages from mullvad.net's page data, the banner on /servers.
   * SvelteKit internals, no published API, so throws if the shape changes.
   * Values in `data` are indexes into `data` (devalue format).
   * @param {unknown} json
   * @returns {string[]} [] if no message is up
   */
  function adaptNotices (json) {
    const nodes = json && typeof json === 'object' && 'nodes' in json ? json.nodes : undefined
    if (!Array.isArray(nodes)) throw new Error('notices: expected page nodes')
    for (const node of nodes) {
      const data = node && typeof node === 'object' ? node.data : undefined
      if (!Array.isArray(data)) continue
      const root = data[0]
      if (!root || typeof root !== 'object' || !('statusMessages' in root)) continue
      /** @param {unknown} i @returns {unknown} */
      const at = i => Number.isInteger(i) && Number(i) >= 0 ? data[Number(i)] : undefined
      // devalue's undefined
      if (root.statusMessages === -1) return []
      const list = at(root.statusMessages)
      if (!Array.isArray(list)) throw new Error('notices: unrecognised shape')
      const out = []
      for (const i of list.slice(0, NOTICE_MAX_READ)) {
        const m = /** @type {Record<string, unknown>} */ (at(i) || {})
        const text = at(m.text)
        const area = at(m.display_area)
        if (typeof text !== 'string' || typeof area !== 'string') throw new Error('notices: unrecognised shape')
        const clean = text.trim()
        if (!clean || !NOTICE_AREAS.has(area)) continue
        out.push(clean.length > NOTICE_MAX_LEN ? `${clean.slice(0, NOTICE_MAX_LEN)}…` : clean)
      }
      return out.slice(0, NOTICE_MAX)
    }
    throw new Error('notices: no status messages in the page data')
  }

  /** @param {Relay[]} relays @returns {Relay[]} */
  function sortRelays (relays) {
    return relays.slice().sort((a, b) =>
      a.country.localeCompare(b.country) || a.city.localeCompare(b.city) || a.host.localeCompare(b.host))
  }

  /**
   * Active relays matching a text query and the picker filters.
   * @param {Relay[]} relays
   * @param {string} q
   * @param {{ ownedOnly?: boolean }} [f]
   * @returns {Relay[]}
   */
  function searchRelays (relays, q, f = {}) {
    const needle = q.trim().toLowerCase()
    return relays.filter(r => r.active
      && (!f.ownedOnly || r.owned)
      && (!needle
        || r.host.includes(needle)
        || r.cc === needle
        || r.city.toLowerCase().includes(needle)
        || r.country.toLowerCase().includes(needle)))
  }

  /**
   * Country -> city grouping that preserves sortRelays order.
   * @param {Relay[]} relays
   * @returns {{ cc: string, country: string, cities: { city: string, relays: Relay[] }[] }[]}
   */
  function groupByLocation (relays) {
    /** @type {{ cc: string, country: string, cities: { city: string, relays: Relay[] }[] }[]} */
    const groups = []
    for (const r of relays) {
      let g = groups[groups.length - 1]
      if (!g || g.cc !== r.cc) {
        g = { cc: r.cc, country: r.country, cities: [] }
        groups.push(g)
      }
      let c = g.cities[g.cities.length - 1]
      if (!c || c.city !== r.city) {
        c = { city: r.city, relays: [] }
        g.cities.push(c)
      }
      c.relays.push(r)
    }
    return groups
  }

  /** @param {Relay[]} relays @param {string} host @returns {Relay | undefined} */
  function findRelay (relays, host) {
    return relays.find(r => r.host === host)
  }

  /**
   * Replacement suggestion when a relay goes offline: same city first, then
   * same country, never a server in `taken`. A one-click move must not
   * quietly point two containers at the same exit.
   * @param {Relay[]} relays
   * @param {{ host: string, city: string, cc: string }} gone
   * @param {Set<string>} [taken] hosts to skip
   * @returns {Relay | undefined}
   */
  function alternativeFor (relays, gone, taken = new Set()) {
    const usable = relays.filter(r => r.active && r.host !== gone.host && !taken.has(r.host))
    return usable.find(r => r.cc === gone.cc && r.city === gone.city)
      || usable.find(r => r.cc === gone.cc)
  }

  /**
   * Hosts assigned to contexts other than `except`, and by whom. The tunnel
   * exit is left out: it follows the app's server and is shared by design.
   * So is Force direct, since it is no exit.
   * @param {Record<string, ContainerConfig>} containers
   * @param {string} [except] the context being edited
   * @returns {Map<string, string[]>} host -> cookieStoreIds
   */
  function assignedElsewhere (containers, except) {
    /** @type {Map<string, string[]>} */
    const out = new Map()
    for (const [id, c] of Object.entries(containers)) {
      if (id === except || !c || !c.host || c.host === 'mullvad-direct' || c.host === 'direct') continue
      const ids = out.get(c.host) || []
      ids.push(id)
      out.set(c.host, ids)
    }
    return out
  }

  /**
   * Managed containers whose assigned relay has vanished from the list or
   * gone inactive -- the case that actually bites. `listed` tells the two
   * apart: an inactive entry is Mullvad saying so, an absent one only says
   * the list changed, and whether it still answers is the probe's call.
   * Assignments that do not point at a listed relay (an empty socksHost
   * means "any Mullvad exit", i.e. the tunnel's own 10.64.0.1 endpoint)
   * have no offline state here.
   * @param {Record<string, ContainerConfig>} containers
   * @param {Relay[]} relays
   * @returns {OfflineAssignment[]}
   */
  function offlineAssigned (containers, relays) {
    const out = []
    // Grows with each suggestion, so two offline containers in one city are
    // not both sent to the same replacement.
    const taken = new Set(assignedElsewhere(containers).keys())
    for (const [cookieStoreId, c] of Object.entries(containers)) {
      if (!c.socksHost) continue
      const r = findRelay(relays, c.host)
      if (r && r.active) continue
      const alternative = alternativeFor(relays, r || { host: c.host, city: c.city, cc: c.cc }, taken)
      if (alternative) taken.add(alternative.host)
      out.push({ cookieStoreId, host: c.host, listed: Boolean(r), alternative })
    }
    return out
  }

  // what a verdict writes on a config in memory, none of it ever stored
  const VERDICT_FIELDS = /** @type {const} */ (['health', 'healthDetail', 'healthAt', 'exitIp'])

  /**
   * Rebuild the in-memory assignment map from storage while keeping the
   * probed health of containers whose config did not change. Re-hydrating
   * must not knock a healthy container back to its starting health just
   * because an unrelated one was edited. A stored health is never read.
   * @param {Record<string, ContainerConfig>} prev
   * @param {Record<string, ContainerConfig>} next
   * @param {(c: ContainerConfig) => Health} [starting]
   * @returns {{ containers: Record<string, ContainerConfig>, stale: string[] }}
   */
  function mergeAssignments (prev, next, starting = () => 'unknown') {
    /** @type {Record<string, ContainerConfig>} */
    const containers = Object.create(null)
    /** @type {string[]} */
    const stale = []
    for (const [id, raw] of Object.entries(next)) {
      // an entry that is no config still names a container that was given an
      // exit, so it stays as one nothing can route
      const n = /** @type {ContainerConfig} */ ({ ...(raw && typeof raw === 'object' ? raw : {}) })
      for (const left of VERDICT_FIELDS) delete n[left]
      const p = prev[id]
      if (p && configKey(p) === configKey(n)) {
        containers[id] = {
          ...n,
          health: p.health,
          healthDetail: p.healthDetail,
          healthAt: p.healthAt,
          exitIp: p.exitIp
        }
      } else {
        containers[id] = { ...n, health: starting(n) }
        stale.push(id)
      }
    }
    return { containers, stale }
  }

  /**
   * Mullvad's SOCKS relays live in 10.124.x.x and the tunnel's own endpoint
   * is 10.64.0.1, so a legitimate answer is always inside 10.64.0.0/10. An
   * answer outside it means the query was answered from outside the tunnel,
   * and routing traffic there would be exactly the leak this extension
   * exists to stop. The wider RFC 1918 ranges are deliberately rejected:
   * 192.168/16 and 172.16/12 are what a hostile or captive LAN hands back,
   * never what Mullvad answers.
   * @param {string} ip
   * @returns {boolean}
   */
  function isTunnelAddress (ip) {
    const m = typeof ip === 'string' && ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
    if (!m) return false
    const [a, b, c, d] = m.slice(1).map(Number)
    if ([a, b, c, d].some(n => n > 255)) return false
    return a === 10 && b >= 64 && b <= 127
  }

  /**
   * A server's address out of Mullvad's list of SOCKS servers,
   * https://api.mullvad.net/network/v1-beta1/socks-proxies.
   * @param {unknown} json
   * @param {string} socksName
   * @returns {string} '' unless one entry has that name and a server's address
   */
  function socksAddress (json, socksName) {
    const hits = Array.isArray(json) ? json.filter(e => e && typeof e === 'object' && e.hostname === socksName) : []
    const ip = hits.length === 1 ? hits[0].ipv4_address : ''
    if (!isTunnelAddress(ip) || ip === '10.64.0.1') return ''
    // a leading zero can be read as octal, which is an address outside the tunnel
    return ip.split('.').map(Number).join('.') === ip ? ip : ''
  }

  /**
   * Identity of the proxy an assignment points at. A probe result is only
   * meaningful for the config that was in place when it was issued.
   * @param {ContainerConfig | undefined} c
   * @returns {string}
   */
  function configKey (c) {
    // Never logged or persisted -- lives in in-memory maps only, so the
    // credentials can safely be part of the identity. A verdict answers for
    // one exit judged one way, so provider and check are in it too. An array,
    // since in a joined string a value holding the separator can pass for its
    // neighbour.
    if (!c) return ''
    const own = c.own || undefined
    return JSON.stringify([c.provider, c.check, own && own.url, own && own.rule, own && own.field,
      c.ip, c.port, c.socksHost, c.host, c.custom === true, c.username || '', c.password || ''])
  }

  /**
   * Whether an unexpected exit looks like a rename rather than a misroute:
   * the configured host has gone from the list, and the host that answered
   * is listed, active and in the same city. Only ever a hint for the user --
   * accepting a different exit automatically is what the misroute check
   * exists to prevent.
   * @param {ContainerConfig} c
   * @param {string} observedSocksHost
   * @param {Relay[]} relays
   * @returns {Relay | undefined} the relay it appears to have become
   */
  function renamedTo (c, observedSocksHost, relays) {
    if (!observedSocksHost || !relays.length) return undefined
    // Still listed under the configured name: a real misroute, not a rename.
    if (relays.some(r => r.socksHost === c.socksHost)) return undefined
    const seen = relays.find(r => r.socksHost === observedSocksHost)
    if (!seen || !seen.active) return undefined
    return seen.cc === c.cc && seen.city === c.city ? seen : undefined
  }

  const api = {
    adaptPublic,
    fromCache,
    lostMostActive,
    adaptNotices,
    searchRelays,
    groupByLocation,
    findRelay,
    alternativeFor,
    assignedElsewhere,
    offlineAssigned,
    mergeAssignments,
    isTunnelAddress,
    socksAddress,
    configKey,
    renamedTo
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else {
    root.relaylib = api
  }
})(globalThis)
