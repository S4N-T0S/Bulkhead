// Shared shapes, plus the cross-file globals of the MV2 background scripts.
// The scripts share one global scope at runtime, but the CommonJS guard the
// pure modules carry (so node --test can require them) makes tsc treat those
// files as modules and hide their exports -- the globals they attach are
// declared here instead.

type Health = 'up' | 'down' | 'misrouted' | 'unknown' | 'taken'

interface ContainerConfig {
  /** Literal 10.124.x.x for relays; a custom exit may carry a hostname */
  ip: string
  port: number
  /** WireGuard hostname shown to the user (se-got-wg-001), or custom:<id> */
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
}

/** What Firefox reports will carry a request; absent for a direct one */
interface RouteInfo {
  type?: string
  host?: string
  port?: number
  proxyDNS?: boolean
  connectionIsolationKey?: string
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
  /** It is older than notes the router dropped before their gates ran, so what it was given is not known */
  unrouted?: boolean
  timeStamp?: number
  /** For a live probe, the container it is checking */
  probeFor?: string
}

interface KillswitchState {
  ready: boolean
  hydrateError?: string
  dohActive?: boolean
  strict: boolean
  allowLocal?: boolean
  limitWebRTC?: boolean
  containers: Record<string, ContainerConfig>
  /** Ids of containers Firefox reported removed in this session. Each is judged as an exit nothing can route */
  removed?: Set<string>
  probeTokens: Set<string>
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
declare function refusesRoute(state: KillswitchState, req: { type: string, tabId: number, cookieStoreId?: string }): boolean
declare function refusesPreconnect(state: KillswitchState, req: { type: string, tabId: number, cookieStoreId?: string }): boolean
declare function limitsWebRTC(state: KillswitchState): boolean | null
declare function refusesPreview(state: KillswitchState, req: { type: string, tabId: number, requestHeaders?: { name: string }[] }): boolean
declare function routedNowhere(via: RouteInfo | null | undefined): boolean
declare const UNROUTABLE_HOST: string
declare function probeToken(url: string): string | null
declare function isProbeUrl(url: string): boolean
declare function isLoopbackUrl(url: string): boolean
declare function neverProxied(url: string): boolean
declare function routedThrough(via: RouteInfo | null | undefined, c: ContainerConfig, cookieStoreId: string): boolean
declare function probeTraversed(via: { host?: string, port?: number } | null | undefined, c: ContainerConfig | undefined): boolean
declare function usableProxy(c: ContainerConfig | undefined): boolean
declare const R: {
  PROBE: string
  NOT_READY: string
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
  ERROR: string
  OK: string
}
declare const PROBE_MARKER: string
declare const PROBE_URL: string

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
  mergeAssignments(prev: Record<string, ContainerConfig>, next: Record<string, ContainerConfig>): { containers: Record<string, ContainerConfig>, stale: string[] }
  isTunnelAddress(ip: string): boolean
  configKey(c: ContainerConfig | undefined): string
  renamedTo(c: ContainerConfig, observedSocksHost: string, relays: Relay[]): Relay | undefined
}

// ui/fmt.js
declare var fmt: {
  timeAgo(ts: number | undefined, now: number): string
  healthLabel(health: string | undefined): string
  healthClass(health: string | undefined): string
  explainDetail(detail: string | undefined, custom?: boolean): string
  rawDetail(detail: string | undefined, custom?: boolean): string
  reasonLabel(reason: string): string
  rerouteText(via: string): string
  webrtcState(w: { value: string, levelOfControl: string, on: boolean, assigned: boolean }): { kind: 'warn' | 'bad' | 'off', text: string } | null
  prefetchState(p: { value: unknown, levelOfControl: string, on: boolean }): { kind: 'bad', text: string } | null
  REROUTED_PILL: string
  flagSrc(cc: string): string
  relayTags(r: Relay): string[]
  exitName(c: ContainerConfig): string
  tunnelSuspect(containers: Record<string, { custom?: boolean, health?: string }>, id: string): boolean
  tunnelHint(st: { containers: Record<string, { custom?: boolean, health?: string, healthAt?: number }>, relays: { offline: { cookieStoreId: string }[] } }, id: string, downAt: number | undefined, rechecked: boolean): boolean
  blockedNext(reason: string, st: { ready: boolean, containers: Record<string, { health?: string }>, reroutedTabs?: Record<string, { id: string }> }, id: string, wasManaged: boolean, tabId?: number, shown?: string, moved?: boolean): { next: 'wait' | 'go' | 'back' | 'stop', show: string }
  nameList(names: string[]): string
  usedBy(assigned: Map<string, string[]>, names: Record<string, string>): Record<string, string[]>
}

// ui/picker.js
interface PickerOptions {
  relays: Relay[]
  customExits: Omit<CustomExit, 'password'>[]
  recents: string[]
  favorites: string[]
  currentHost: string
  /** host -> names of the other contexts already using it */
  assigned?: Record<string, string[]>
  onPick(host: string): void
  onFavorite(host: string, on: boolean): void
}
declare function createPicker(opts: PickerOptions): { el: HTMLElement, focus(): void }

// What getState answers over runtime messaging
interface StateSnapshot {
  ready: boolean
  hydrateError: string
  dohActive: boolean
  strict: boolean
  allowLocal: boolean
  /** WebRTC should be limited and is not */
  webrtcUnmet: boolean
  /** Credentials are stripped before a config leaves the background page */
  containers: Record<string, Omit<ContainerConfig, 'password'>>
  blockLog: BlockEntry[]
  relays: { ts: number, count: number, offline: OfflineAssignment[], notices: string[] }
  renamed: Record<string, string>
  /** Where another proxy last took a container's request, '' for no proxy */
  rerouted: Record<string, { via: string, at: number }>
  /** The same, per tab, for the popup and the blocked page */
  reroutedTabs: Record<string, { id: string, via: string, at: number, main: boolean }>
  /** Context names as the badge titles them; filled a beat after hydrate */
  names: Record<string, string>
  privateAllowed: boolean
  prefsAck: boolean
  recents: string[]
  favorites: string[]
  customExits: Omit<CustomExit, 'password'>[]
  version: string
}

// Firefox background-window global; gone from lib.dom
declare function dump(s: string): void

// The CommonJS guard the dual-loaded modules carry
declare var module: { exports: unknown } | undefined
