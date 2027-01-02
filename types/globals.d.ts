// Shared shapes, plus the cross-file globals of the MV2 background scripts.
// The scripts share one global scope at runtime, but the CommonJS guard the
// pure modules carry (so node --test can require them) makes tsc treat those
// files as modules and hide their exports -- the globals they attach are
// declared here instead.

type Provider = 'mullvad' | 'tor' | 'custom' | 'direct'

type CheckId = 'mullvad' | 'torproject' | 'reach' | 'wtfismyip' | 'identme' | 'ipify'
  | 'own'
  /** custom exits only */
  | 'off'
  /** Tor ports only */
  | 'local' | 'onion'

/** Each of the first three opens the exits whose check leaves it, see OPENS in decide.js. The rest block. */
type Health = 'up' | 'reachable' | 'unchecked'
  | 'unknown' | 'down' | 'misrouted' | 'taken'
  | 'checkfail' | 'nottor' | 'pagesfail'

/** The user's own address for a check, and how its answer is read */
interface OwnCheck {
  url: string
  rule: '2xx' | 'ip' | 'json'
  field: string
}

interface ContainerConfig {
  /** Kept as stored, so at runtime it can be a word that is none of these, which blocks */
  provider: Provider
  /** From the exit's or port's own record, never from storage's copy here. Absent when that record is missing, which blocks */
  check?: CheckId
  own?: OwnCheck
  /** Literal 10.124.x.x for relays; a custom exit may carry a hostname */
  ip: string
  port: number
  /** WireGuard hostname shown to the user (se-got-wg-001), custom:<id> or tor:<port id> */
  host: string
  /** First label of socks_name; what am.i.mullvad.net reports as the exit */
  socksHost: string
  city: string
  country: string
  cc: string
  /** Set on user-defined exits; skips misroute/offline checks */
  custom?: true
  label?: string
  username?: string
  password?: string
  health?: Health
  healthDetail?: string
  healthAt?: number
  exitIp?: string
}

interface CustomExit {
  id: string
  label: string
  host: string
  port: number
  username: string
  password: string
  /** Absent on an exit saved before 1.1.0, which reads as mullvad */
  check?: CheckId
  own?: OwnCheck
}

/** A Tor on this computer. Only the port is stored, never a host */
interface TorPort {
  /** tor and browser for the two built-in ports, 12 hex characters for one the user added */
  id: string
  port: number
  label: string
  check: CheckId
  /** Kept only while check is own */
  own?: OwnCheck
  user?: true
}

/** Whether an exit is open, and the gate's reason either way */
interface GateState {
  open: boolean
  reason: string
}

/** What Firefox reports will carry a request; absent for a direct one */
interface RouteInfo {
  type?: string
  host?: string
  port?: number
  proxyDNS?: boolean
  connectionIsolationKey?: string
  /** The SOCKS login's name. Firefox never reports the password */
  username?: string | null
}

interface GateRequest {
  url: string
  cookieStoreId?: string
  type?: string
  proxyInfo?: RouteInfo | null
  /** The router gave this request an exit */
  routed?: boolean
  /** When it routed this hop, on timeStamp's clock; Infinity if it has not yet */
  routedAt?: number
  /** The router saw this request and gave it no exit: direct, or refused. Or it is older than notes the router dropped, so what it was given is not known */
  unrouted?: boolean
  /** The router answered this request with no proxy because this container is on Force direct */
  forced?: boolean
  /** What the router answered is not known, and a dropped note of Force direct for this container could have been this request's */
  maybeForced?: boolean
  timeStamp?: number
  /** -1 for a request no tab made */
  tabId?: number
  originUrl?: string
  documentUrl?: string
}

/** A check in flight, or a look at a port on this computer, under its single-use token */
interface Issued {
  kind: 'check' | 'look'
  /** The one address the token is good for, as Firefox reports it without the fragment */
  url: string
  /** The container a check is for */
  id?: string
  /** On Tor, the site whose circuit carries the check. Absent for the container's own */
  site?: string
  /** The tab that site was read from, which holds the site's login from then on */
  tab?: number
  /** The gate let its request through, so the token opens nothing more */
  used?: boolean
}

/** Kept for a container number that was used before */
interface KeptRecord {
  /** Name hashes of containers made on it that nobody chose for */
  ask: string[]
  /** Name hash of the container the choice was for. null once it is gone, absent before any choice */
  now?: string | null
  /** Allowed without an exit */
  bare?: 'yes'
  /** Force direct was chosen: 'only' when the record exists for that alone, 'yes' when the number was used before */
  direct?: 'only' | 'yes'
  /** Hosts of its earlier exits, the oldest last */
  was: string[]
}

/** What a container number was since Bulkhead started */
interface SeenAs {
  /** As Firefox lists it, undefined where it lists none */
  name: unknown
  /** An exit was in force or held for it. A rename after that leaves the name as it was */
  exit: boolean
  /** Made or deleted since */
  twice: boolean
}

interface ClosingStep {
  word: 'closing' | 'close-failed'
  /** window while it waits for one. closed, isolation, unread, tabs-off or failed once it has failed */
  why: string
  /** The try that is running, null for none */
  run: object | null
  /** Not begun, since its number was blocked when it was read from storage */
  idle: boolean
  /** Read from storage, and not from a press since */
  stored: boolean
  /** CLOSE_SETTLE_MS are over */
  settled: boolean
  /** The last reload of this try has been called */
  last: boolean
  /** That reload was seen at the gate */
  proved: boolean
  /** The exit of the latest press is not read yet */
  reading: boolean
  url: string
  tab: number | undefined
  /** Page loads of its address the router was asked about, by request id, in that order */
  loads: Map<string, { tab: number, last: boolean }>
  wait: number
  limit: number
}

interface KillswitchState {
  ready: boolean
  hydrateError?: string
  /** What kind of value stands where the stored assignments should be, '' while they read */
  damaged?: string
  /** The two settings a container on Tor needs. True only while in force, absent before the first read */
  locks?: { webrtc?: boolean, prefetch?: boolean }
  /** The user's own "Block prefetching" switch */
  hardening?: boolean
  dohActive?: boolean
  strict: boolean
  allowLocal?: boolean
  limitWebRTC?: boolean
  torEnabled?: boolean
  torPerSite?: boolean
  containers: Record<string, ContainerConfig>
  /** Ids of containers deleted while they had an exit, in this session or an earlier one. Each is judged as an exit nothing can route */
  removed?: Set<string>
  /** What each of those had: 'tor', 'direct' for Force direct, 'exit' for any other, 'unread' where nobody could say. One that had neither is not here */
  removedOn?: Map<string, string>
  /** Exits still stored for blocked container ids */
  heldExit?: Map<string, ContainerConfig>
  /** Rows given a first exit and blocked until connections from before it are closed */
  toClose?: Map<string, ClosingStep>
  /** Addresses given to the tabs opened for that, since Bulkhead started */
  helpers?: Set<string>
  /** The background page's own address, which its requests carry as origin and document */
  self: string
  /** Token to what it was issued for. Read by the router and the gate alike */
  issued: Map<string, Issued>
}

/** The SOCKS logins of containers on Tor, see createTorLogins in providers.js */
interface TorLogins {
  password(id: unknown, site?: unknown, owner?: unknown): string
  single(id: unknown): string
  renew(id: unknown, site?: unknown): void
  forget(id: unknown): void
  since(id: unknown, site?: unknown): number | undefined
  ids(): string[]
  sites(id: unknown): number
}

interface Verdict {
  verdict: 'allow' | 'block'
  reason: string
}

interface Relay {
  host: string
  socksName: string
  socksHost: string
  socksPort: number
  cc: string
  country: string
  city: string
  active: boolean
  owned: boolean
  speed: number
  messages: string[]
}

interface OfflineAssignment {
  cookieStoreId: string
  host: string
  /** Still in the list but inactive; false when it has gone from the list */
  listed: boolean
  alternative: Relay | undefined
}

interface BlockEntry {
  t: number
  url: string
  type: string
  container: string
  reason: string
}

// decide.js
declare function decide(state: KillswitchState, req: GateRequest): Verdict
declare function configOf(state: KillswitchState, id: string): ContainerConfig | undefined
declare function isHelper(state: KillswitchState, req: { url: string, type?: string }): boolean
declare function waitsForClose(state: KillswitchState, id: string | undefined): boolean
declare function closesFirst(state: KillswitchState, id: string): boolean
declare function forcedDirect(state: KillswitchState, id: string | undefined): boolean
declare function hasExit(state: KillswitchState): boolean
declare function exitState(c: ContainerConfig | undefined): GateState
declare function gateState(state: KillswitchState, c: ContainerConfig | undefined): GateState
declare function gateOf(state: KillswitchState, id: string): GateState
declare function torLock(state: KillswitchState, c: ContainerConfig | undefined): string
declare function webrtcLocked(setting: unknown): boolean
declare function prefetchOff(setting: unknown): boolean
declare function opensWith(c: ContainerConfig | undefined): Health | null
declare function startingHealth(c: ContainerConfig | undefined): Health
declare const OPENS: Record<string, Record<string, Health>>
declare const OPEN_REASONS: Set<string>
declare function refusesRoute(state: KillswitchState, req: { type: string, tabId: number, cookieStoreId?: string, originUrl?: string, documentUrl?: string }, hadTab?: boolean): boolean
declare function refusesPreconnect(state: KillswitchState, req: { type: string, tabId: number, cookieStoreId?: string }): boolean
declare function limitsWebRTC(state: KillswitchState): boolean | null
declare function removedHold(state: KillswitchState): { any: boolean, tor: boolean }
declare function refusesThumbnail(state: KillswitchState, req: { type?: string, tabId?: number, cookieStoreId?: string, documentUrl?: string }, hadTab?: boolean): boolean
declare function refusesPreview(state: KillswitchState, req: { type: string, tabId: number, requestHeaders?: { name: string }[] }): boolean
declare function refusesStatus(state: KillswitchState, req: { tabId: number, type?: string, method?: string, cookieStoreId?: string, originUrl?: string, documentUrl?: string, thirdParty?: boolean, requestHeaders?: { name: string, value?: string }[] }): boolean
declare function refusesPasskeyLookup(state: KillswitchState, req: { url: string, tabId: number, type?: string, method?: string, cookieStoreId?: string, originUrl?: string, documentUrl?: string, thirdParty?: boolean }, before?: boolean, maybe?: boolean): boolean
declare function routedNowhere(via: RouteInfo | null | undefined): boolean
declare const UNROUTABLE_HOST: string
declare function ours(state: KillswitchState, req: { tabId?: number, originUrl?: string, documentUrl?: string }): boolean
declare function issuedFor(issued: Map<string, Issued> | undefined, url: string): { token: string, entry: Issued, exact: boolean } | null
declare function strayCheck(state: KillswitchState, req: { url: string, tabId?: number, originUrl?: string, documentUrl?: string }): boolean
declare function ownLook(state: KillswitchState, req: { url: string, type?: string, tabId?: number, originUrl?: string, documentUrl?: string }): boolean
declare function isLoopbackUrl(url: string): boolean
declare function neverProxied(url: string): boolean
declare function routedThrough(via: RouteInfo | null | undefined, c: ContainerConfig, cookieStoreId: string): boolean
declare function probeTraversed(via: { host?: string, port?: number } | null | undefined, c: ContainerConfig | undefined): boolean
declare function usableProxy(c: ContainerConfig | undefined): boolean
declare const R: {
  PROBE: string
  NOT_READY: string
  DAMAGED: string
  LOOPBACK: string
  SPECULATIVE: string
  UNATTRIBUTED: string
  UNMANAGED: string
  NO_PROXY: string
  PROXY_DOWN: string
  NOT_VERIFIED: string
  MISROUTED: string
  REROUTED: string
  PRE_ROUTE: string
  CHECK_TAKEN: string
  PREVIEW: string
  CLOSING: string
  CLOSE_FAILED: string
  HELPER: string
  THUMBNAIL: string
  ERROR: string
  TOR_DOWN: string
  TOR_CHECKING: string
  TOR_NOT_EXIT: string
  TOR_CHECK_FAILED: string
  CHECK_FAILED: string
  PAGES_FAILING: string
  TOR_WEBRTC: string
  TOR_PREFETCH: string
  LOOK: string
  REACHABLE: string
  UNCHECKED: string
  FORCED: string
  OK: string
}
declare const PROBE_MARKER: string
declare const TOR_USERNAME: string

// relays.js
declare var relaylib: {
  adaptPublic(json: unknown): Relay[]
  fromCache(json: unknown): Relay[]
  lostMostActive(next: Relay[], current: Relay[]): boolean
  adaptNotices(json: unknown): string[]
  searchRelays(relays: Relay[], q: string, f?: { ownedOnly?: boolean }): Relay[]
  groupByLocation(relays: Relay[]): { cc: string, country: string, cities: { city: string, relays: Relay[] }[] }[]
  findRelay(relays: Relay[], host: string): Relay | undefined
  alternativeFor(relays: Relay[], gone: { host: string, city: string, cc: string }, taken?: Set<string>): Relay | undefined
  assignedElsewhere(containers: Record<string, ContainerConfig>, except?: string): Map<string, string[]>
  offlineAssigned(containers: Record<string, ContainerConfig>, relays: Relay[]): OfflineAssignment[]
  mergeAssignments(prev: Record<string, ContainerConfig>, next: Record<string, ContainerConfig>, starting?: (c: ContainerConfig) => Health): { containers: Record<string, ContainerConfig>, stale: string[] }
  isTunnelAddress(ip: string): boolean
  socksAddress(json: unknown, socksName: string): string
  configKey(c: ContainerConfig | undefined): string
  renamedTo(c: ContainerConfig, observedSocksHost: string, relays: Relay[]): Relay | undefined
}

/** Who else a service already hears from: the other custom exits by name, the Mullvad containers, the Tor containers */
interface SharedChecks {
  exits: string[]
  mullvad: boolean
  tor: boolean
}

// providers.js
declare var providers: {
  directMark(): { provider: 'direct' }
  isDirect(raw: unknown): boolean
  readContainer(raw: unknown): ContainerConfig | undefined
  goneMark(): { provider: '', gone: true }
  isGone(raw: unknown): boolean
  keptRecord(raw: unknown): KeptRecord
  ASKED_KEPT: number
  sha256(data: Uint8Array): string
  readSalt(raw: unknown): string
  nameHash(salt: string, name: string): string
  alsoAsked(ask: string[], hash: string): string[]
  usedBefore(was: string[], host: unknown): string[]
  judgeRecord(r: KeptRecord, entry: unknown, hash: string | null | undefined): 'shut' | 'stored' | 'open'
  assignments(raw: unknown): Record<string, unknown> | undefined
  records(list: unknown): Record<string, unknown>[]
  strings(list: unknown): string[]
  clip(x: unknown, max: number): string
  torPorts(raw: unknown): TorPort[]
  resolveCheck(c: ContainerConfig | undefined, exits: unknown, ports: TorPort[] | undefined): { check: CheckId | undefined, own: OwnCheck | undefined }
  /** Read at the moment of use, so a test build can point a service somewhere else */
  CHECKERS: Record<string, { url: string, floor: number, timeout: number }>
  TIMING: { torTimeoutMs: number, torRetryMs: number, lookTimeoutMs: number, errorLookMs: number, blockedLookMs: number, ownTimeoutMs: number, i2pTimeoutMs: number, floorMs: number, gapMinMs: number, gapMaxMs: number }
  storedTorPorts(ports: TorPort[]): Record<string, unknown>[]
  torConfig(port: TorPort): ContainerConfig
  looksLikeTor(status: unknown, statusText: unknown): boolean
  createTorLogins(random: () => string, clock?: () => number, tabSite?: unknown): TorLogins
  siteOf(details: unknown, tabSite: unknown, perSite: unknown): string
  alone(details: unknown, perSite: unknown): boolean
  pageSite(url: unknown, blockedPage: unknown): string
  CHECKS_FOR: Record<string, string[]>
  OWN_SCHEMES: string[]
  offers(provider: unknown, check: unknown): boolean
  checkList(provider: unknown): { first: string[], other: string[], last: string[] }
  sharedChecks(kind: unknown, check: unknown, target: unknown, world: unknown): SharedChecks
  hostProblem(text: unknown): '' | 'empty' | 'scheme' | 'port' | 'shape'
  looksLikeName(text: unknown): boolean
  asksCookieNote(from: unknown, to: unknown, noteOff: unknown): boolean
  alsoMatches(typed: unknown, world: unknown): { tab: 'tor' | 'custom', text: string, host?: string }[]
  torPortOf(c: unknown, ports: unknown): TorPortView | undefined
  torCaption(c: unknown, ports: unknown): { text: string, level: '' | 'warn' }
  torPick(sel: unknown, touched: unknown, c: unknown, ports: unknown): string
  openingTab(asked: unknown, mine: unknown, containers: unknown, offered: string[]): string
  wantsList(tab: unknown, asked: unknown): boolean
  isIp(text: unknown): boolean
  hiddenNet(url: unknown): '' | 'i2p' | 'onion'
  asksOnion(port: { check?: unknown, own?: OwnCheck }): boolean
  movedToHttps(asked: unknown, seen: unknown): boolean
  parseCheckUrl(text: unknown, provider?: unknown): { url: string, error?: undefined } | { url?: undefined, error: 'scheme' | 'local' | 'long' | 'i2p' | 'name' }
  readOwn(raw: unknown, provider?: unknown): OwnCheck | undefined
  checkAddress(c: ContainerConfig | undefined): string | null
  readAnswer(check: unknown, own: OwnCheck | undefined, status: unknown, text: string, onTor: boolean): { health: Health | null, ip: string }
  keptHealth(prev: unknown): Health
  polls(c: ContainerConfig | undefined): boolean
  floorFor(check: unknown): number
  dueIn(check: unknown, base: number, random: number): number
  errorProbeDue(check: unknown, now: number, lastError: number | undefined, lastAsked: number | undefined, cooldown: number): boolean
  timeoutFor(c: ContainerConfig, address: unknown): number
  asksAgain(c: ContainerConfig, address: unknown, open: unknown): boolean
  lanesOf(c: ContainerConfig): string[]
  createLanes(clock: { wait: (ms: number) => Promise<unknown>, random: () => number }): { run<T>(names: string[], job: () => T | Promise<T>): Promise<T> }
  pageFailures(prev: unknown, ev: unknown): { record: { hosts: [string, number][] }, convict: boolean }
}

// ui/fmt.js
declare var fmt: {
  timeAgo(ts: number | undefined, now: number): string
  tellsFirst(entry: { host?: unknown, gate?: { open?: unknown, reason?: unknown } } | undefined, always?: boolean): boolean
  closeWords(id: string, name: string, target: string, inSettings: boolean): { group: string, lead: string, text: string, go: string, stay: string }
  closingOf(c: { gate?: { open?: unknown, reason?: unknown } } | undefined): 'closing' | 'close-failed' | ''
  closingWords(c: ContainerView, priv?: boolean, made?: boolean): { pill: string, short: string, note: string, retry: string }
  closingSaid(who: string, c: ContainerView, short: string): string
  closingMore(c: ContainerView): string
  canRetry(c: ContainerView): boolean
  DIRECT: {
    name: string, tabName: string, pill: string, badge: string, cell: string, tab: string, tabOn: string, ways: string, follow: string, followText: string, text: string, foot: string, what: string, on: string
    tooTaken: string, rows: string[][], taken: string, choose: string, off: string, offTip: string, made: string, refusal: string, restart: string, help: string, facts: string[]
    follows(name: string): string
    saidNone(name: string): string
    saidOn(name: string): string
    saidOff(name: string, exit: string): string
  }
  onDirect(c: { provider?: unknown } | undefined): boolean
  /** A long name reads "this container" */
  briefly(name: string): string
  mayDirect(id: string, snap: { made: string[], unlisted: string[] }): boolean
  /** What a press for Force direct says its page showed: closed, none, unreadable or the entry's host */
  wordFor(c: { host?: unknown } | undefined, closed: boolean): string
  asksDirect(word: string, ticked: boolean | undefined): boolean
  directAllowWords(name: string): { group: string, lead: string, text: string, go: string, stay: string }
  mayPress(p: { trusted: boolean, kind: unknown, detail: number, at: unknown, now: number }): boolean
  noExitName(id: string, snap: { closed: string[], unlisted: string[] }): string
  status(c: ContainerView | undefined, x: StatusContext): Status
  stopWords(id: string, name: string, c: ContainerConfig, short: boolean, gone?: boolean): { group: string, name: string, text: string, go: string, stay: string }
  explainDetail(detail: string | undefined, custom?: boolean): string
  rawDetail(detail: string | undefined, custom?: boolean): string
  DAMAGE: DamageWords
  damageKind(raw: unknown): string
  damageFailed(error: string): string
  damageDetails(bulkhead: string, firefox: string, kind: string): string
  ORDINARY: string
  STOP_TIP: string
  MUTE: { label: string, tip: string }
  MULLVAD_FIXED: string
  /** The details of a check Firefox changed to https, the second while HTTPS-Only Mode is on */
  MOVED: string
  HTTPS_ONLY: string
  MULLVAD_CHECK: string[]
  STARTING: { pill: string, text: string, failed(error: string): string }
  plain(name: unknown): string
  shown(name: unknown): string
  likeBuiltin(id: unknown, name: unknown): boolean
  knownReason(reason: unknown): boolean
  refusal(out: unknown, fallback: string): string
  failed(what: 'assign' | 'circuit' | 'remove' | 'setting' | 'allow' | 'direct' | 'undirect', out: unknown, inTab?: boolean): string
  FULL: string
  UNSAID: string
  LISTED: string
  CHANGED: string
  MADE: { refusal: string, line: string }
  OTHER_EXIT: string
  UNSAVED: string
  otherExit(shown: unknown, now: unknown): boolean
  updateWords(version: string): string
  REMOVE: string
  NO_FALLBACK: string
  STRIPS: { doh: string, setup: string, webrtc: string }
  GONE: { name: string, pill: string, badge: string, stopTip: string, text: string }
  HELD: { pill: string, badge: string, line: string, popup: string, popupDirect: string, restart: string, allow: string, keep: string }
  heldWords(was: string[], direct?: boolean): string
  storedWords(names: string[], what: 'exit' | 'port' | 'tor'): string
  rowOffers(x: { set: boolean, held: boolean, gone: boolean, made: boolean }): { choose: boolean, remove: boolean, allow: boolean }
  allowWords(name: string): { group: string, name: string, text: string, go: string, stay: string }
  goneName(id: string, listed: boolean): string
  tableRows(identities: { cookieStoreId: string, name: string, colorCode: string }[], assigned: unknown, listed: boolean, closed?: unknown): { cookieStoreId: string, name: string, colorCode: string, gone?: boolean, held?: boolean }[]
  nameList(names: string[], gone?: number): string
  frontClock(): { see(front: boolean, now: number): void, settled(now: number): boolean }
  pressHeld(kind: string, p: { trusted: boolean, detail: number, repeat: boolean, settled: boolean, checked?: boolean, came?: boolean }): boolean
  toldOf(told: { text: string, at: string }, c: ContainerView | undefined): string
  bounced(detail: number, openedAt: number, now: number): boolean
  BOUNCE_MS: number
  ALL_MULLVAD_DOWN: string
  LEGEND: { pill: string, look: string, text: string, tor?: true }[]
  cookieWords(name: string, c: ContainerConfig, target: string): { group: string, lead: string, text: string, go: string, stay: string }
  nowWords(c: ContainerConfig | undefined, none?: string): string
  onWords(c: ContainerConfig): string
  checksCell(c: { provider?: unknown, check?: unknown, own?: unknown }, port?: { found?: boolean | null }): { who: string, when: string, warn: boolean, fixed: boolean }
  checkWords(kind: unknown, target: { check?: unknown, own?: unknown, found?: boolean | null }): { text: string, warn: boolean }
  circuitWords(o: { perSite: boolean, scope: 'site' | 'all', name: string, asked?: '' | 'site' | 'all', since?: number, now: number }): { text: string, button: string, name: string, tip: string }
  circuitsAsked(name: string, perSite: boolean): string
  mullvadAllDown(containers: Record<string, { provider?: string, health?: string } | undefined>): boolean
  lockWords(which: 'webrtc' | 'prefetch', by: { names: string[], stored?: boolean, gone?: boolean }): [string, string]
  reasonLabel(reason: string): string
  rerouteText(via: string): string
  webrtcState(w: { value: string, levelOfControl: string, on: boolean, assigned: boolean, lockedBy?: string[], locked?: boolean }): { kind: 'warn' | 'bad' | 'off', text: string } | null
  prefetchState(p: { value: unknown, levelOfControl: string, on: boolean }): { kind: 'bad', text: string } | null
  REROUTED_PILL: string
  flagSrc(cc: string): string
  relayTags(r: Relay): string[]
  exitName(c: ContainerConfig): string
  torName(c: { host: string }): string
  /** Who answers a check, as the name reads inside a sentence. '' for a check nobody answers */
  service(c: { check?: unknown }): string
  atStart(name: string): string
  sharedNote(check: unknown, shared: SharedChecks): string
  sharedLines(kind: unknown, check: unknown, shared: SharedChecks): string[]
  tunnelSuspect(containers: Record<string, { provider?: string, health?: string }>, id: string): boolean
  tunnelHint(st: { containers: Record<string, { provider?: string, health?: string, healthAt?: number }>, relays: { offline: { cookieStoreId: string }[] }, tunnelSuspect?: boolean }, id: string, downAt: number | undefined, rechecked: boolean): boolean
  blockedNext(reason: string, st: { ready: boolean, damaged?: string, wasReset?: boolean, containers: Record<string, { provider?: unknown, gate?: { open?: unknown, reason?: unknown } }>, reroutedTabs?: Record<string, { id: string }> }, id: string, wasManaged: boolean, tabId?: number, shown?: string, moved?: boolean): { next: 'wait' | 'go' | 'back' | 'stop', show: string }
  noExitWords(id: string, gone?: boolean): string
  providerRows(o: { torEnabled: unknown, mullvadDown: boolean, listFailed: boolean, torMissing: boolean, direct?: boolean }): { id: string, name: string, what: string, state: string, level: '' | 'warn' | 'bad' }[]
  liveLine(who: string, c: ContainerView | undefined, st: Status, early: '' | 'starting' | 'damaged' | 'gone' | 'held'): string
  damagePopup(id: string, name: string): { text: string }
  cardHead(c: ContainerView): { place: string, addr: string, cc: string }
  cardCheck(c: ContainerView): { text: string, warn: boolean, link: string, name: string }
  torLabel(port: { user?: unknown, label?: unknown, port?: unknown } | undefined): string
  blockedWords(reason: string, c: ContainerView | undefined, x: { container: boolean, port?: TorPortView, via?: string, target?: boolean, priv?: boolean, made?: boolean, heldDirect?: boolean, unset?: boolean }): { label: string, advice: string, amber: boolean, retry: string, circuit: boolean, damaged: boolean, load: boolean, gone: boolean }
  blockedExit(c: ContainerView | undefined, port: TorPortView | undefined, x: { container: boolean, ready: boolean, damaged: string, none?: string }): { provider: string, lead: string, text: string }
  stillBlocked(st: Status): string
  inUseWords(names: string[], gone: number, what: 'exit' | 'port' | 'tor', full?: boolean, restart?: boolean): string
  checkedNow(names: string[], gone: number): string
  usedBy(assigned: Map<string, string[]>, names: Record<string, string>): Record<string, string[]>
}

/** What is said while the stored assignments cannot be read. start: found at a start, running: found while the list in memory is still in use */
interface DamageWords {
  refusal: string
  badge: string
  read: string
  notHeld: string
  heading: string
  pill: string
  exit: string
  open: string
  strip: string
  start: { what: string[], does: string, rows: string[][], keep: string }
  running: { what: string[], does: string, rows: string[][], keep: string }
  causes: { title: string, lead: string, items: string[], bug: string[], report: string }
  reset: string
  resetting: string
  save: string
  saving: string
  copy: string
  copied: string
  copyTip: string
  ask: string
  askText: string
  wasReset: string
  wasSaved: string
  lookOver: string
  already: string
  found: string
  unsaved: string
  locked: string
}

// ui/parts.js
declare var parts: {
  giveExit(x: { entry: ContainerView | undefined, id: string, host: string | undefined, name?: string, always?: boolean, send: (msg: any) => Promise<any>, warned?: { event: MouseEvent, at: number } }): Promise<any>
  forceDirect(x: { id: string, name: string, host: string, send: (msg: any) => Promise<any>, event: MouseEvent, at: number }): Promise<any>
  /** The warning before a first exit */
  closeNote(words: { group: string, lead: string, text: string, go: string, stay: string }, o: { look: string, busy: boolean, go: (e: MouseEvent) => void, back: () => void }): HTMLElement
  settle(box: HTMLElement, at: number | null, limit: number): void
  directRows(): HTMLElement
  directFacts(): HTMLElement
  /** props: class, text, on<event>, dataK, dataPress and ariaLabel, a property, or an attribute */
  h(tag: string, props?: Record<string, unknown> | null, ...kids: unknown[]): any
  put(el: Element, ...kids: unknown[]): any
  /** Replaces only the children that differ from the new ones */
  redraw(parent: Element, next: HTMLElement[]): void
  rich(text: string): Node[]
  glyph(name: 'custom' | 'down' | 'up' | 'out' | 'direct'): HTMLElement
  mark(provider: string, size?: number, besideName?: boolean): HTMLElement | null
  pill(st: { look: string, pill: string }): HTMLElement
  nameTag(id: unknown, name: unknown): HTMLElement | null
  focusQuiet(find: () => HTMLElement | null, byPointer: boolean): void
  uncovered(): void
  torFacts(perSite: boolean, short?: boolean): HTMLElement
  torNotice(dismiss: () => void): HTMLElement
  tact(key: string, text: string, dir: '' | 'down' | 'up' | 'out', press: () => void, more?: Record<string, unknown>): HTMLElement
  labelRow(name: string, value: unknown, action: unknown, under?: unknown): HTMLElement
  circQuestion(perSite: boolean, yes: (e: MouseEvent) => void, no: () => void, labelled?: boolean): HTMLElement
  muteBox(key: string, on: boolean, set: (on: boolean) => void, words: { label: string, tip: string }): HTMLElement
  CIRCUITS: { label: string, perSite: string, perContainer: string, all: string, changed: string, ask: string, toOff: string, toOn: string[], yes: string, no: string, said(on: boolean): string }
}

// options/forms.js
interface CardWorld {
  snapshot: StateSnapshot
  nameOf(id: string): string
  /** True when Firefox no longer lists it */
  goneOf(id: string): boolean
}
interface CardEditor {
  el: HTMLElement
  /** Rewrites what follows from the snapshot and leaves every box alone */
  patch(): void
}
declare var cardForms: {
  chooser(o: { kind: 'tor' | 'custom', key: string, label: string, target: () => any, draft: any, world: () => CardWorld, send: (msg: object) => Promise<any>, done: (changed: boolean) => void, refused?: () => void }): CardEditor
  exitForm(o: { key: string, exit: Omit<CustomExit, 'password'> | null, world: () => CardWorld, send: (msg: object) => Promise<any>, saved: (id: string) => void, refused: () => void, cancelled: () => void }): CardEditor
  torForm(o: { draft: { label: string, port: string, error: string, busy: boolean }, send: (msg: object) => Promise<any>, redraw: (key: string) => void, added: (id: string) => void, cancelled: () => void }): HTMLElement
  checkLine(kind: string, target: { check?: unknown, own?: unknown, found?: boolean | null }): { text: string, warn: boolean }
  checkDraft(target: any): { value: string, url: string, rule: string, field: string, error: string, busy: boolean }
  learnsFrom(kind: string, v: string): string
}

// options/cards.js
declare var providerCards: {
  init(o: { mount: HTMLElement, said: HTMLElement, send: (msg: object) => Promise<any>, refresh: () => Promise<unknown>, nameOf: (id: string) => string, goneOf: (id: string) => boolean }): void
  /** keep: a redraw nobody pressed for, which leaves an open list and an open form alone */
  render(snapshot: StateSnapshot, focus?: { keep?: boolean, cx?: boolean, sel?: string | string[] }): void
  /** A place from openSettings: tor-add, custom, damaged, checks:tor:<id> or checks:custom:<id> */
  land(at: unknown): void
}

// options/reset.js
declare var resetCard: {
  init(o: { mount: HTMLElement, notices: HTMLElement, lock: HTMLFieldSetElement, why: HTMLElement, ack: HTMLInputElement, send: (msg: object) => Promise<any>, refresh: () => Promise<unknown>, after: (what: 'reset' | 'saved') => void }): void
  render(snapshot: StateSnapshot): void
  /** A press on the page met damage nobody had noticed */
  unsaved(): void
  land(): boolean
  showing(): boolean
}

// ui/picker.js
interface PickerOptions {
  relays: Relay[]
  /** Links to what the typed words match under the other tabs. While it returns any, Enter goes to the first and picks no server */
  onQuery?(q: string): HTMLElement[]
  recents: string[]
  favorites: string[]
  currentHost: string
  /** host -> who else uses it, worded to follow "used by", and how many */
  assigned?: Record<string, { who: string, n: number }>
  /** row is the one pressed, e is missing where Enter in the search box picked it */
  onPick(host: string, row: HTMLElement, e?: MouseEvent): void
  /** The list was drawn again and the warning under a row went with it */
  onDrop(): void
  onFavorite(host: string, on: boolean): void
}
declare function createPicker(opts: PickerOptions): { el: HTMLElement, list: HTMLElement, tell(row: HTMLElement, box: HTMLElement): void, untell(): void, focus(): void }

// ui/provider-picker.js
interface ProviderPickerOptions {
  /** The popup draws its own back bar. The dialog has a head of its own and gets its words through head() */
  where: 'popup' | 'dialog'
  /** cookieStoreId of the container the exit is for */
  store: string
  name: string
  /** The provider whose tab opens, where it is not the one the container is on */
  tab?: string
  /** The popup's tab, whose site a new circuit is then for */
  tabId?: number
  /** The last snapshot. Read again at every drawing */
  snapshot(): StateSnapshot
  /** noList: what to show instead of the picker's own sentence when the list did not come */
  loadRelays(): Promise<{ relays?: Relay[], noList?: string }>
  send(msg: object): Promise<any>
  /** Resolves once snapshot() answers with a newer one */
  refresh(): Promise<unknown>
  /** "Block WebRTC leaks" as it stands, undefined while unknown */
  webrtcOn(): boolean | undefined
  head(title: string, now: string): void
  /** A line for a screen reader, written only when it changes */
  say(text: string): void
  /** An exit was assigned, with what the background has to say of it */
  done(note?: string): void
  close(): void
  /** A place on the Settings page, as openSettings takes it */
  toSettings(at: string): void
}
declare function createProviderPicker(o: ProviderPickerOptions): { el: HTMLElement, open(): void, update(): void, close(): void }

/** A container as the pages get it: no password, and the gate's answer, which they never work out themselves */
type ContainerView = Omit<ContainerConfig, 'password'> & {
  gate: GateState
  /** With the gate's reason closing: window. With close-failed: closed, isolation, unread, tabs-off or failed, and any other value reads as failed */
  closeWhy?: string
  /** Its check asks inside I2P or Tor, which takes its time */
  slow?: boolean
}

/** A Tor port with what the last look at it found. true answers like Tor, false is nothing listening, null could not be told, absent is not asked since Firefox started */
type TorPortView = TorPort & { found?: boolean | null, askedAt?: number }

/** What a page knows beside the container when it asks for its status */
interface StatusContext {
  now: number
  /** For the clock time in a title. Left out, it is the user's own */
  locale?: string
  zone?: string
  /** The Tor port the container is on */
  port?: TorPortView
  /** "A circuit per site" is on */
  perSite?: boolean
  /** The exit last seen was seen from the site of the tab that is asking */
  forSite?: boolean
  /** The row is Private windows */
  priv?: boolean
  /** Its number was given out twice, so it cannot go back to no exit */
  made?: boolean
  /** Another proxy holds this tab's route, or one of the container's tabs' */
  takeover?: { via: string }
}

/** A container's status in words, from fmt.status */
interface Status {
  /** The pill's class: off, up, unknown (amber), down, neutral, neutral tor, neutral tor seen */
  look: string
  pill: string
  /** The line under the pill */
  line: string
  /** Why it is stopped, as the gate names it, or rerouted. '' while traffic flows */
  reason: string
  /** The reason with what to do about it, for the popup */
  note: string
  /** The reason alone, for the table and the tooltip */
  short: string
  /** The Firefox error behind the reason, when the words replaced one */
  raw: string
  /** What the re-check button reads when it is not "Re-check" */
  retry: string
  badge: { text: string, title: string }
  /** The exit's address, where the words name one */
  ip: string
  /** Stopped only until a check answers */
  warn: boolean
}

// What getState answers over runtime messaging
interface StateSnapshot {
  ready: boolean
  hydrateError: string
  /** The kind of value found where the assignments should be, '' while they read */
  damaged: string
  /** '' for no damage, 'start' when everything is blocked, 'running' while the list in memory is still used */
  damagedSince: '' | 'start' | 'running'
  /** The assignments were reset since Bulkhead started */
  wasReset: boolean
  /** Whether each setting a container on Tor needs is in force, null before it was read */
  locks: { webrtc: boolean | null, prefetch: boolean | null }
  dohActive: boolean
  strict: boolean
  allowLocal: boolean
  /** WebRTC should be limited and is not */
  webrtcUnmet: boolean
  /** Credentials are stripped before a config leaves the background page */
  containers: Record<string, ContainerView>
  blockLog: BlockEntry[]
  relays: { ts: number, count: number, offline: OfflineAssignment[], notices: string[] }
  renamed: Record<string, string>
  /** Where another proxy last took a container's request, '' for no proxy */
  rerouted: Record<string, { via: string, at: number }>
  /** The same, per tab, for the popup and the blocked page */
  reroutedTabs: Record<string, { id: string, via: string, at: number, main: boolean }>
  /** Context names as the badge titles them; filled a beat after hydrate */
  names: Record<string, string>
  /** Ids in names that Firefox doesn't list */
  unlisted: string[]
  privateAllowed: boolean
  /** Every window is private for as long as Firefox runs. Only there when it is so */
  alwaysPrivate?: boolean
  /** The setup card was ticked while it asked for the settings it asks for now */
  prefsAck: boolean
  /** It was ticked while it asked for fewer */
  prefsAckOld: boolean
  recents: string[]
  favorites: string[]
  customExits: Omit<CustomExit, 'password'>[]
  /** "Re-check all" while it runs: which exit of how many it is on */
  recheckAll: { i: number, n: number, id: string } | null
  /** "Offer Tor" and "A circuit per site" */
  torEnabled: boolean
  torPerSite: boolean
  torPorts: TorPortView[]
  /** When each Tor container's own circuit was started */
  circuits: Record<string, number>
  /** For the tab that asked, if its page has a site: whether the exit on show was seen from it, and when its circuit was started */
  tab?: { forSite: boolean, since?: number }
  /** The asking tab's container id is closed, so the tab is blocked */
  removed: boolean
  /** Every closed id. Empty in the popup */
  closed: string[]
  /** Those of the closed ids whose last container was on Force direct. The popup only gets its own tab's */
  heldDirect: string[]
  /** Ids given to a new container while they had an exit or were closed. The popup only gets its own tab's */
  made: string[]
  /** Per closed number with a record, labels of the exits it had. Settings only */
  was: Record<string, string[]>
  /** Closed ids that need a mark and have none in storage. The popup only gets its own tab's */
  unsaved: string[]
  torNoticeDone: boolean
  torAboutFolded: boolean
  cookieNoteOff: boolean
  version: string
  /** The version Firefox installs at its next start, as it gave it, '' for none */
  updateWaiting: string
}

// What getState answers a page that is neither the popup nor Settings: the container of its own tab and no other
type PageSnapshot = Pick<StateSnapshot, 'ready' | 'hydrateError' | 'damaged' | 'damagedSince' | 'wasReset' | 'locks' | 'containers' | 'reroutedTabs' | 'torPerSite' | 'torPorts' | 'removed'> & {
  relays: { offline: OfflineAssignment[] }
  /** Every Mullvad exit is down, that container's own among them. False for a container that is on none */
  tunnelSuspect: boolean
  /** Its own id, and only there if that is closed and was on Force direct */
  heldDirect?: string[]
  /** Its own id, and only there if that waits for its closing and was given to a new container while it had an exit or was closed */
  made?: string[]
}

// Firefox background-window global; gone from lib.dom
declare function dump(s: string): void

// The CommonJS guard the dual-loaded modules carry
declare var module: { exports: unknown } | undefined
