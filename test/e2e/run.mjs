// End-to-end run against a real Firefox: copies src/ into a build dir,
// appends a selftest to the background, launches web-ext on the
// project-local Developer Edition with a fresh temp profile, and asserts on
// the "[test] ..." lines the selftest dumps to stdout.
//
// Three suites, one after the other. "main" is selftest.js, the killswitch
// against real sites and, with a tunnel, live Mullvad relays. "tor" is
// selftest-tor.js, who checks an exit and how, against stand-ins on this
// machine. "direct" is selftest-direct.js, Force direct with a dead proxy in
// Firefox's own settings. Usage:
//   node test/e2e/run.mjs [--suite=main|tor|direct]   (MOZ_HEADLESS=1 for headless, set on CI)

import { createReadStream } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import net from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { socksServer } from './socks.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const buildDir = join(root, '.cache', 'e2e-src')
// Case J alone can spend a minute or more on a slow network; a budget that
// ends the run early surfaces as MISSING lines for whatever case happened
// to be last, which points the blame at the wrong place entirely.
const timeoutMs = 500_000
// listed through a test pref, so no downloaded lists are needed; a reserved
// name, so nothing ever answers for it
const TRACKER = 'tracker.bulkhead.example'
// the local exit carries this one to the canary
const REDIRECTOR = 'redirect.bulkhead.example'
// these resolve to the leak listener, so a connection there skipped the exit;
// the local exit carries them to the canary
const PRECONNECT = 'preconnect.bulkhead.example'
const TAIL_NAMES = ['tail-window', 'tail-moved', 'tail-load', 'tail-strip', 'tail-ws', 'tail-over', 'tail-other', 'tail-img', 'tail-frame', 'tail-bad']
const PRECONNECTS = ['update', 'create', 'page', 'reader', 'later', 'control', 'removed', 'first', 'idle', ...TAIL_NAMES].map(name => `${name}.${PRECONNECT}`)

const CHECKS = 'checks.bulkhead.example'
const PAGES = 'pages.bulkhead.example'
// names a check may ask over http, as the settings form takes them
const HIDDEN = { i2p: 'hidden.bulkhead.i2p', onion: `hidden.${'a2b3c4d5'.repeat(7)}.onion` }
const SERVICES = ['mullvad', 'torproject', 'reach', 'wtfismyip', 'identme', 'ipify', 'own', 'onion']
const EXITS = ['relay-a', 'relay-b', 'exit-1', 'exit-2', 'exit-3', 'exit-4', 'foreign']
const TORS = ['tor-1', 'tor-2']
// the exits carry page-* and sub-* to the canary, drop dead-* silently and refuse gone-*
const PAGE_HOSTS = [1, 2, 3, 4, 5, 6, 7, 8].flatMap(n => [`page-${n}.${PAGES}`, `dead-${n}.${PAGES}`, `gone-${n}.${PAGES}`])
const SUB_HOSTS = [...Array(30).keys()].map(n => `sub-${n + 1}.${PAGES}`)
const DEAD_I2P = [1, 2, 3, 4].map(n => `gone-${n}.bulkhead.i2p`)
const CLOSED_HOSTS = [1, 2, 3, 4].map(n => `shut-${n}.${PAGES}`)
// Firefox's own log of every socket and the proxy it was given
const SOCKET_LOG = join(root, '.cache', 'e2e-log')

const firefox = await firefoxBinary()
console.log(`e2e: firefox=${firefox}`)

const SUITES = { main: mainBench, tor: torBench, direct: directBench }
const only = (process.argv.find(a => a.startsWith('--suite=')) || '').slice('--suite='.length)
if (only && !Object.hasOwn(SUITES, only)) {
  console.error(`e2e: no suite "${only}", there is ${Object.keys(SUITES).join(', ')}`)
  process.exit(2)
}
let failed = 0
for (const name of only ? [only] : Object.keys(SUITES)) {
  if (!await runSuite(name)) failed++
}
process.exit(failed ? 1 : 0)

/** @param {string} name @returns {Promise<boolean>} */
async function runSuite (name) {
  console.log(`e2e: suite ${name}`)
  const bench = await SUITES[name]()

  await rm(buildDir, { recursive: true, force: true })
  await mkdir(buildDir, { recursive: true })
  await cp(join(root, 'src'), buildDir, { recursive: true })
  await cp(join(root, 'test', 'e2e', bench.selftest), join(buildDir, 'selftest.js'))
  await cp(join(root, 'test', 'e2e', 'foreign-first.js'), join(buildDir, 'foreign-first.js'))
  await writeFile(join(buildDir, 'test-config.js'), bench.config)

  const manifestPath = join(buildDir, 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  // foreign-first.js has to register its proxy listener before background.js
  // does, the way an extension that loaded earlier would
  const own = manifest.background.scripts
  manifest.background.scripts = bench.configFirst
    ? ['foreign-first.js', ...own.slice(0, -1), 'test-config.js', own.at(-1), 'selftest.js']
    : ['foreign-first.js', ...own, 'test-config.js', 'selftest.js']
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2))

  const args = [
    join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js'),
    'run',
    // verbose is what makes web-ext forward Firefox's stdout, where dump()
    // writes; without it the [test] lines never surface
    '--verbose',
    '--no-config-discovery',
    '--no-input',
    '--no-reload',
    `--source-dir=${buildDir}`,
    `--firefox=${firefox}`,
    '--pref=browser.dom.window.dump.enabled=true',
    '--pref=devtools.console.stdout.chrome=true',
    '--pref=network.proxy.failover_direct=false',
    '--pref=network.trr.mode=5',
    // so that a tab in the background gets its turn on a busy machine too
    '--pref=dom.ipc.processPriorityManager.enabled=false',
    ...bench.prefs
  ]

  const child = spawn(process.execPath, args, {
    cwd: root,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...bench.env }
  })

  /** @type {string[]} */
  const lines = []
  let finished = false
  /** @type {(passed: boolean) => void} */
  let settle = () => {}
  /** @type {Promise<boolean>} */
  const result = new Promise((resolve) => {
    settle = resolve
  })

  function onChunk (chunk) {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line) continue
      lines.push(line)
      if (line.includes('[test]') || line.includes('[bulkhead]')) console.log(line)
      if (line.includes('[test] done')) finish()
    }
  }
  child.stdout.on('data', onChunk)
  child.stderr.on('data', onChunk)

  const budget = Number(process.env.E2E_TIMEOUT_MS) || bench.timeoutMs
  const timer = setTimeout(() => {
    console.error(`e2e: timed out after ${budget}ms`)
    finish()
  }, budget)

  child.on('exit', () => {
    if (!finished) finish()
  })

  function killTree () {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      // Firefox's launcher process starts the browser and exits, so the browser
      // is not in that tree; find it by the profile web-ext made for it
      const m = lines.map(l => l.match(/Running Firefox with profile at (.+?)[\\/]?$/)).find(Boolean)
      if (m) {
        const ps = `Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${m[1].replace(/'/g, '\'\'')}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`
        spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
      }
    } else {
      try {
        process.kill(-child.pid, 'SIGINT')
        setTimeout(() => {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {}
        }, 5000).unref()
      } catch {}
    }
  }

  function finish () {
    if (finished) return
    finished = true
    clearTimeout(timer)
    // give trailing output a moment to flush before the tree goes down
    setTimeout(() => {
      killTree()
      setTimeout(evaluate, 1000)
    }, 500)
  }

  async function evaluate () {
    lines.push(...await bench.verdict(lines))
    const missing = bench.expected.filter(e => !lines.some(l => l.includes(e)))
    const failures = lines.filter(l => l.includes('[test] FAIL'))

    console.log('')
    if (!missing.length && !failures.length) {
      console.log(`e2e: PASS ${name} (${bench.expected.length} assertions${bench.note})`)
      return settle(true)
    }
    for (const f of failures) console.error(`e2e: ${f}`)
    for (const m of missing) console.error(`e2e: MISSING ${m}`)
    console.error(`e2e: FAIL ${name}, last 40 lines:`)
    for (const l of lines.slice(-40)) console.error(`  ${l}`)
    settle(false)
  }

  return result
}

async function mainBench () {
  const tunnel = await detectTunnel()
  console.log(`e2e: mullvad tunnel ${tunnel ? 'detected — full run' : 'not detected — tunnel cases will SKIP'}`)
  // A canary on loopback, so the loopback case can assert a request actually
  // arrived rather than merely going unblocked. Bound to 127.0.0.1, so nothing
  // is exposed off the machine.
  /** @type {string[]} */
  const canaryHits = []
  const canary = createServer((req, res) => {
    canaryHits.push(String(req.url))
    if (String(req.url).startsWith('/to-tracker')) {
      res.writeHead(302, { location: `http://${TRACKER}${req.url}?bulkhead-tracker` })
      return res.end()
    }
    // trackers for tracking protection to cancel. Images reach the gate behind
    // the router on a busy page. Scripts and stylesheets are sent ahead of it,
    // so behind a redirect they still hold the first hop's route. Websockets
    // queue per host, which puts the gate well after their first router call.
    if (req.url === '/tracker-page') {
      res.writeHead(200, { 'content-type': 'text/html' })
      const direct = [...Array(6).keys()].map(i => `<img src="https://${TRACKER}/i${i}.gif?bulkhead-tracker">`).join('')
      const redirected = [...Array(3).keys()].map(i => `<script src="http://${REDIRECTOR}/to-tracker${i}"></script><link rel="stylesheet" href="http://${REDIRECTOR}/to-tracker-css${i}">`).join('')
      return res.end(`<!doctype html><body>${direct}${redirected}<script>for (let i = 0; i < 4; i++) new WebSocket('wss://${TRACKER}/' + i + '?bulkhead-tracker-ws').onerror = () => null</script>`)
    }
    // subresources for another proxy to strip, enough that a few miss the tie
    if (req.url === '/strip-page') {
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end(`<!doctype html><body>${[...Array(12).keys()].map(i => `<img src="https://strip.bulkhead.example/${i}.gif?bulkhead-strip-sub">`).join('')}`)
    }
    if (req.url === '/preconnect-page') {
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end(`<!doctype html><link rel="preconnect" href="http://page.${PRECONNECT}:${leakPort}/">`)
    }
    // does what its fragment says, so the selftest can act from a page already open
    if (req.url === '/tail-page') {
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end(`<!doctype html><script>
        function act () {
          const [kind, name] = location.hash.slice(1).split(':')
          const origin = '//' + name + '.${PRECONNECT}:${leakPort}/'
          if (kind === 'ws') new WebSocket('ws:' + origin + '?bulkhead-' + name).onerror = () => null
          if (kind === 'img') new Image().src = 'http:' + origin + '?bulkhead-' + name
        }
        onhashchange = act
        if (location.hash) act()
      </script>`)
    }
    if (req.url === '/removed-page') {
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end(`<!doctype html><script>
        let n = 0
        setInterval(() => fetch('/?bulkhead-removed-tick=' + n++).catch(() => null), 250)
        onhashchange = () => fetch('/removed-slow', { keepalive: true }).catch(() => null)
      </script>`)
    }
    if (req.url === '/removed-slow') {
      setTimeout(() => {
        res.writeHead(302, { location: '/?bulkhead-removed-hop' })
        res.end()
      }, 3000)
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    // the selftest's levers on the listeners below
    if (req.url === '/kill-exit') exit.kill()
    if (req.url === '/foreign-hits') return res.end(JSON.stringify(foreignHits))
    if (req.url === '/tail-hits') return res.end(JSON.stringify(canaryHits.filter(u => u.includes('bulkhead-tail'))))
    if (req.url === '/removed') return res.end(JSON.stringify({ ticks: canaryHits.filter(u => u.includes('bulkhead-removed-tick')).length, slow: canaryHits.includes('/removed-slow'), hop: canaryHits.some(u => u.includes('bulkhead-removed-hop')), nav: canaryHits.some(u => u.includes('bulkhead-removed-nav')), direct: leakConnections }))
    if (req.url === '/idle') return res.end(JSON.stringify({ open: idling }))
    if (req.url === '/first') return res.end(JSON.stringify({ early: canaryHits.filter(u => u.includes('bulkhead-first-early')).length, late: canaryHits.filter(u => u.includes('bulkhead-first-late')).length, direct: leakConnections }))
    if (req.url === '/later-hits') return res.end(JSON.stringify(canaryHits.filter(u => u.includes('bulkhead-later')).length))
    if (req.url === '/preconnects') return res.end(JSON.stringify({ direct: leakConnections, pages: canaryHits.filter(u => u.includes('bulkhead-preconnect')).length, page: canaryHits.includes('/preconnect-page') }))
    res.end('ok')
  })
  await new Promise(r => canary.listen(0, '127.0.0.1', r))
  const canaryPort = /** @type {{ port: number }} */ (canary.address()).port

  // ends no connection by itself while the suite runs
  const keeps = createServer((req, res) => {
    void req
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
    res.end('<!doctype html><title>idle</title>')
  })
  keeps.keepAliveTimeout = 600_000
  let idling = 0
  keeps.on('connection', (sock) => {
    idling++
    sock.on('close', () => idling--)
  })
  await new Promise(r => keeps.listen(0, '127.0.0.1', r))
  const keepsPort = /** @type {{ port: number }} */ (keeps.address()).port

  // A preconnect sends no request, so this counts connections, not hits.
  let leakConnections = 0
  const leak = createServer()
  leak.on('connection', () => leakConnections++)
  await new Promise(r => leak.listen(0, '127.0.0.1', r))
  const leakPort = /** @type {{ port: number }} */ (leak.address()).port

  // A local SOCKS exit that actually works, for the cases that need a healthy
  // custom assignment with or without a tunnel.
  const socks = socksServer(undefined, t => t.host === `idle.${PRECONNECT}` ? { host: '127.0.0.1', port: keepsPort } : t.host === REDIRECTOR || PRECONNECTS.includes(t.host) ? { host: '127.0.0.1', port: canaryPort } : t)
  await new Promise(r => socks.listen(0, '127.0.0.1', r))
  const socksPort = /** @type {{ port: number }} */ (socks.address()).port

  // A foreign proxy that records what it carries, and an exit the selftest
  // can kill while it is still marked up.
  /** @type {string[]} */
  const foreignHits = []
  const foreign = socksServer(target => foreignHits.push(target.host))
  await new Promise(r => foreign.listen(0, '127.0.0.1', r))
  const foreignPort = /** @type {{ port: number }} */ (foreign.address()).port
  const exit = socksServer()
  await new Promise(r => exit.listen(0, '127.0.0.1', r))
  const exitPort = /** @type {{ port: number }} */ (exit.address()).port

  const config = `globalThis.TEST_TUNNEL = ${tunnel}\nglobalThis.TEST_CANARY_PORT = ${canaryPort}\nglobalThis.TEST_SOCKS_PORT = ${socksPort}\n`
    + `globalThis.TEST_FOREIGN_PORT = ${foreignPort}\nglobalThis.TEST_EXIT_PORT = ${exitPort}\nglobalThis.TEST_LEAK_PORT = ${leakPort}\n`

  const expected = [
    '[test] inert ok=true',
    '[test] A blocked=true reason=proxy-down',
    '[test] A cancelled=true',
    '[test] A blockedpage shown=true',
    '[test] A hint elsewhere=true',
    '[test] Q webrtc inert=true assigned=true off=true on=true',
    '[test] harden apply=ok clear=ok',
    '[test] Q webrtc kept=true assigned=0 onrecord=exit',
    '[test] F loopback off blocked=true',
    '[test] F loopback on passed=true',
    '[test] F loopback narrow stillblocked=true',
    '[test] G custom dead health=down blocked=true',
    '[test] I interference clean=true',
    '[test] J recheck parked=true',
    '[test] J recheck stillparked=true',
    '[test] J recheck convicted=true',
    '[test] J recheck healed=true',
    '[test] J recheck rearmed=true',
    '[test] J recheck autohealed=true',
    '[test] K takeover blocked=true reason=rerouted',
    '[test] K takeover carried=0',
    '[test] K takeover blockedpage shown=true',
    '[test] K takeover health=up flagged=true',
    '[test] K stack depth=1 reasons=proxy-unverified,rerouted',
    '[test] K stripped blocked=true reason=rerouted completed=false',
    '[test] K stripped sub flagged=true completed=0',
    '[test] K probe taken health=taken carried=0 logged=false said=true',
    '[test] K released passed=true flagged=false',
    '[test] L fallback carried=0 completed=false health=down',
    '[test] L recheck soon=true',
    '[test] L later control=true hops=socks,direct blocked=rerouted completed=false direct=0',
    '[test] S removed open=true ticked=true slow=true late=0 hop=false nav=false direct=0 blocked=no-proxy stored={"provider":"","gone":true} listed=false',
    '[test] K flood ids=true kept=true swept=true dropped=true stopped=not-ready completed=false',
    '[test] M tracker early=true completed=false logged=false flagged=false ws=NS_ERROR_ABORT',
    '[test] N preconnect direct=0 pages=2 page=true',
    '[test] R reader direct=0 seen=true',
    '[test] O inert moved=false listening=true',
    '[test] O first moved=true',
    '[test] O window leaked=true seen=true ws=NS_ERROR_ABORT',
    '[test] O last direct=0 seen=true ws=true logged=false',
    '[test] O swap kept=true old=false current=true',
    '[test] O frame new=true kept=true restarted=true gone=true frames=1 direct=0 seen=true',
    '[test] O frame bad tried=true kept=true frames=1 direct=0 seen=true',
    '[test] O frame bad retried=true single=true',
    '[test] O frame dead replaced=true kept=true',
    '[test] O frame stuck started=true moved=true replaced=true single=true stayed=true',
    '[test] O frame throw threw=false loading=false replaced=true single=true',
    '[test] O overruled foreign=0 exit=true logged=false flagged=false',
    '[test] O unmanaged foreign=true',
    '[test] O load ws=true logged=false moved=true',
    '[test] O limit rate=true sub=true unmanaged=true',
    '[test] V first ok=true blocked=closing tabs=1 gone=true open=true early=0 late=1 direct=0',
    '[test] V closing container before=true after=0',
    '[test] V closing default before=true after=0',
    '[test] E race notup=true',
    '[test] P install tab=true reported=true asked=false',
    '[test] P notices carried=true requests=1 cookie=false origin=false logged=false',
    '[test] P settings once=true install=true notup=true notready=true spread=true',
    '[test] P page asked=true shown=true cleared=true',
    '[test] P unpinned=true'
  ]
  // the tunnel run raises exactly one offline warning, so pinning the total
  // proves the hook intercepts rather than just staying quiet
  if (tunnel) {
    expected.push(
      '[test] notifications stray=0 total=1',
      '[test] A relays refreshed=true triggered=true',
      '[test] D health=up passed=true',
      '[test] B health=up passed=true',
      '[test] C health=misrouted',
      '[test] H custom live health=up custom=true'
    )
  } else {
    expected.push(
      '[test] notifications stray=0 total=0',
      '[test] D health=down blocked=true reason=proxy-down',
      '[test] D cancelled=true',
      '[test] D blockedpage shown=true',
      '[test] D self-fetch blocked=true',
      '[test] D self-fetch notices=false',
      '[test] SKIP B (no tunnel)',
      '[test] SKIP C (no tunnel)',
      '[test] SKIP H (no tunnel)'
    )
  }
  return {
    selftest: 'selftest.js',
    config,
    configFirst: false,
    prefs: [
      '--pref=privacy.trackingprotection.enabled=true',
      `--pref=urlclassifier.trackingTable.testEntries=${TRACKER}`,
      `--pref=network.dns.localDomains=${PRECONNECTS.join(',')}`
    ],
    expected,
    env: {},
    timeoutMs,
    note: tunnel ? '' : ', 2 skipped cases',
    /** @param {string[]} lines @returns {string[]} */
    verdict (lines) {
      void lines
      canary.close()
      keeps.closeAllConnections()
      keeps.close()
      leak.close()
      socks.close()
      foreign.kill()
      exit.kill()
      if (canaryHits.some(u => u.includes('bulkhead-loopon'))) return []
      console.error('e2e: the loopback canary was never reached — the opt-in case proved nothing')
      return ['[test] FAIL loopback canary never reached']
    }
  }
}

// Every service is a stand-in here. Its name resolves to the leak listener,
// so a check that skipped its exit lands there.

async function torBench () {
  /** @param {import('node:net').Server} server @param {number} [port] @returns {Promise<number>} */
  const listen = (server, port = 0) => new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(/** @type {{ port: number }} */ (server.address()).port))
  })

  /** @type {{ host: string, url: string }[]} */
  const leaks = []
  let leakConnections = 0
  const leak = createServer((req, res) => {
    leaks.push({ host: String(req.headers.host), url: String(req.url) })
    res.end('leak')
  })
  leak.on('connection', () => leakConnections++)
  const leakPort = await listen(leak)

  // each exit reaches it on a port of its own, so the port says which exit
  // carried a request
  /** @type {{ service: string, exit: string, url: string, headers: string[], start: number, end: number }[]} */
  const asked = []
  /** @type {Map<string, { kind: string, ms: number, name: string }>} */
  const modes = new Map()
  /** @param {string} exitName @param {number} n */
  const standIn = (exitName, n) => createServer((req, res) => {
    const service = String(req.headers.host).split('.')[0]
    const rec = { service, exit: exitName, url: String(req.url), headers: req.rawHeaders, start: Date.now(), end: 0 }
    asked.push(rec)
    res.on('close', () => {
      rec.end = Date.now()
    })
    const mode = modes.get(service) || { kind: 'ok', ms: 0, name: '' }
    const ip = `203.0.113.${n + 1}`
    const answer = () => {
      if (mode.kind === 'stall') return
      if (mode.kind === 'close') return req.socket.destroy()
      if (mode.kind === 'banner') return req.socket.end('SSH-2.0-OpenSSH_9.6\r\n')
      if (mode.kind === '500') return res.writeHead(500).end('down for maintenance')
      if (mode.kind === 'redirect') return res.writeHead(302, { location: `http://${req.headers.host}/elsewhere` }).end()
      if (mode.kind === 'big') return res.writeHead(200).end(JSON.stringify({ ip, pad: 'x'.repeat(20000) }))
      if (mode.kind === 'junk') return res.writeHead(200).end('<!doctype html><title>Sign in to this network</title>')
      const body = {
        mullvad: JSON.stringify({ ip, country: 'Sweden', city: 'Gothenburg', mullvad_exit_ip: mode.kind !== 'elsewhere', mullvad_exit_ip_hostname: mode.name || `${exitName}-socks5`, mullvad_server_type: 'WireGuard' }),
        torproject: JSON.stringify({ IsTor: mode.kind === 'tor', IP: ip }),
        reach: 'success\n',
        wtfismyip: JSON.stringify({ YourFuckingIPAddress: ip, YourFuckingLocation: 'Gothenburg, Sweden', YourFuckingTorExit: false }),
        identme: JSON.stringify({ ip, cc: 'SE', type: 'hosting' }),
        ipify: JSON.stringify({ ip }),
        own: req.url === '/json' ? JSON.stringify({ addr: ip }) : `${ip}\n`,
        onion: '<!doctype html><title>an onion service</title>',
        hidden: '<!doctype html><title>a page</title>'.padEnd(20000)
      }[service]
      // a cookie it would like back, to show that none is kept
      res.writeHead(body === undefined ? 404 : 200, { 'set-cookie': 'standin=1' }).end(body || '')
    }
    if (mode.ms > 0) setTimeout(answer, mode.ms)
    else answer()
  })

  /** @type {string[]} */
  const pageHits = []
  /** @type {Record<string, { socks: ReturnType<typeof socksServer>, port: number, carried: string[] }>} */
  const exits = {}
  let canaryPort = 0
  /** @type {import('node:http').Server[]} */
  const standIns = []
  for (const [n, name] of EXITS.entries()) {
    const service = standIn(name, n)
    standIns.push(service)
    const servicePort = await listen(service)
    /** @type {string[]} */
    const carried = []
    const socks = socksServer(target => carried.push(target.host), (target) => {
      if (target.host.endsWith(`.${CHECKS}`) || Object.values(HIDDEN).includes(target.host)) return { host: '127.0.0.1', port: servicePort }
      if (target.host.startsWith('page-') && target.host.endsWith(`.${PAGES}`)) return { host: '127.0.0.1', port: canaryPort }
      if (target.host.startsWith('dead-')) return 'drop'
      return 'refuse'
    })
    exits[name] = { socks, port: await listen(socks), carried }
  }

  for (const [n, name] of TORS.entries()) {
    const service = standIn(name, EXITS.length + 1 + n)
    standIns.push(service)
    const servicePort = await listen(service)
    /** @type {string[]} */
    const carried = []
    const socks = socksServer(target => carried.push(target.host), (target) => {
      if (target.host.endsWith(`.${CHECKS}`) || Object.values(HIDDEN).includes(target.host)) return { host: '127.0.0.1', port: servicePort }
      if (/^(page|sub)-\d+\./.test(target.host) && target.host.endsWith(`.${PAGES}`)) return { host: '127.0.0.1', port: canaryPort }
      if (target.host.startsWith('dead-')) return 'drop'
      return 'refuse'
    }, { auth: 'optional', tor: true })
    exits[name] = { socks, port: await listen(socks), carried }
  }

  let on9050 = false
  try {
    const service = standIn('exit-9050', EXITS.length)
    standIns.push(service)
    const servicePort = await listen(service)
    const socks = socksServer(undefined, target => target.host.endsWith(`.${CHECKS}`) ? { host: '127.0.0.1', port: servicePort } : 'refuse')
    await listen(socks, 9050)
    exits['exit-9050'] = { socks, port: 9050, carried: [] }
    on9050 = true
  } catch {
    console.log('e2e: port 9050 is taken, the case that needs it will SKIP')
  }

  const shut = async () => {
    const closed = net.createServer()
    const port = await listen(closed)
    await new Promise(resolve => closed.close(resolve))
    return port
  }
  const closedPort = await shut()
  const shutPort = await shut()

  // do=kind:host[:host…], separated by commas
  const lab = `<!doctype html><title>lab</title><body><script>
    const at = (host, path = '/x') => 'http://' + host + '.${PAGES}:' + location.port + path
    const frame = (src, attrs = {}) => {
      const f = Object.assign(document.createElement('iframe'), attrs)
      if (src) f.src = src
      document.body.append(f)
      return f
    }
    const fetcher = host => 'fetch(' + JSON.stringify(at(host)) + ', { mode: "no-cors" }).catch(() => null)'
    for (const step of (new URLSearchParams(location.search).get('do') || '').split(',').filter(Boolean)) {
      const [kind, a, ...rest] = step.split(':')
      if (kind === 'img') new Image().src = at(a)
      if (kind === 'fetch') fetch(at(a), { mode: 'no-cors' }).catch(() => null)
      if (kind === 'ws') new WebSocket(at(a).replace('http:', 'ws:')).onerror = () => null
      if (kind === 'frame') frame(at(a, '/lab?do=' + rest.join(':')))
      if (kind === 'sandbox') frame(at(a, '/lab?do=' + rest.join(':')), { sandbox: 'allow-scripts' })
      if (kind === 'srcdoc') frame('', { srcdoc: '<img src="' + at(a) + '">' })
      if (kind === 'sandsrcdoc') frame('', { sandbox: 'allow-scripts', srcdoc: '<script>' + fetcher(a) + '</' + 'script>' })
      // from inside the blank frame, once it has the document it keeps
      if (kind === 'blank') {
        const blank = frame('')
        setTimeout(() => {
          const inner = blank.contentDocument
          inner.body.append(Object.assign(inner.createElement('img'), { src: at(a) }))
        }, 400)
      }
      if (kind === 'blobworker') new Worker(URL.createObjectURL(new Blob([fetcher(a)], { type: 'text/javascript' })))
      if (kind === 'dataworker') new Worker('data:text/javascript,' + encodeURIComponent(fetcher(a)))
      if (kind === 'shared') new SharedWorker('/worker.js?to=' + a)
      // send the tab to an address that never becomes a page, then load something from the page that stayed
      if (kind === 'away') {
        location.href = at(a, '/nothing')
        setTimeout(() => {
          new Image().src = at(rest[0])
        }, 900)
      }
      if (kind === 'sw') {
        try {
          navigator.serviceWorker.register('/worker.js?to=' + a).catch(e => new Image().src = '/sw-failed?' + encodeURIComponent(e))
        } catch (e) {
          new Image().src = '/sw-failed?' + encodeURIComponent(e)
        }
      }
    }
  </script>`

  const canary = createServer((req, res) => {
    const u = new URL(String(req.url), 'http://canary')
    const q = u.searchParams
    if (String(req.headers.host).endsWith(`.${PAGES}:${leakPort}`)) {
      pageHits.push(`${String(req.headers.host).split('.')[0]}${req.url}`)
      if (u.pathname === '/worker.js') {
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' })
        return res.end(`fetch('http://${String(q.get('to'))}.${PAGES}:${leakPort}/x', { mode: 'no-cors' }).catch(() => null)`)
      }
      if (u.pathname === '/nothing') return res.writeHead(204).end()
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
      const src = (/** @type {string} */ host) => `http://${host}.${PAGES}:${leakPort}/x?bulkhead-sub`
      if (u.pathname === '/frames') return res.end(`<!doctype html>${String(q.get('hosts')).split(',').map(h => `<iframe src="${src(h)}"></iframe>`).join('')}`)
      if (u.pathname === '/flood') return res.end(`<!doctype html>${[...Array(Number(q.get('n')))].map((_, i) => `<img src="${src(String(q.get('host')))}&i=${i}">`).join('')}`)
      if (u.pathname === '/lab') return res.end(lab)
      return res.end('<!doctype html><title>ok</title>ok')
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    if (u.pathname === '/mode') modes.set(String(q.get('service')), { kind: q.get('kind') || 'ok', ms: Number(q.get('ms')) || 0, name: q.get('name') || '' })
    if (u.pathname === '/kill') {
      const { socks } = exits[String(q.get('exit'))]
      if (!socks.listening) return res.end('{}')
      socks.once('close', () => res.end('{}'))
      return socks.kill()
    }
    if (u.pathname === '/revive') return exits[String(q.get('exit'))].socks.revive().then(() => res.end('{}'))
    if (u.pathname === '/asked') return res.end(JSON.stringify(asked))
    if (u.pathname === '/leaks') return res.end(JSON.stringify({ connections: leakConnections, hits: leaks }))
    if (u.pathname === '/pages') return res.end(JSON.stringify(pageHits))
    if (u.pathname === '/carried') return res.end(JSON.stringify(exits[String(q.get('exit'))].carried))
    if (u.pathname === '/tor') {
      const { logins, looks, connections } = exits[String(q.get('exit'))].socks
      return res.end(JSON.stringify({ logins, looks, connections }))
    }
    res.end('{}')
  })
  canaryPort = await listen(canary)

  const names = [...SERVICES.map(s => `${s}.${CHECKS}`), ...Object.values(HIDDEN), ...PAGE_HOSTS, ...DEAD_I2P, ...SUB_HOSTS, ...CLOSED_HOSTS]
  await rm(SOCKET_LOG, { recursive: true, force: true })
  await mkdir(SOCKET_LOG, { recursive: true })
  const ports = Object.fromEntries(Object.entries(exits).map(([name, e]) => [name, e.port]))
  // loaded ahead of background.js, so nothing there runs before the services
  // are stand-ins and the two ways out are shut
  const config = `globalThis.TEST = ${JSON.stringify({ canary: canaryPort, leak: leakPort, closed: closedPort, shut: shutPort, exits: ports, on9050, checks: CHECKS, pages: PAGES, hidden: HIDDEN })}
;(() => {
  const at = (service, path) => 'http://' + service + '.${CHECKS}:${leakPort}' + path
  const paths = { mullvad: '/json', torproject: '/api/ip', reach: '/success.txt', wtfismyip: '/json', identme: '/json', ipify: '/?format=json', onion: '/' }
  for (const [service, path] of Object.entries(paths)) Object.assign(providers.CHECKERS[service], { url: at(service, path), timeout: 3000 })
  providers.OWN_SCHEMES.push('http:')
  Object.assign(providers.TIMING, { ownTimeoutMs: 3000, i2pTimeoutMs: 3000, torTimeoutMs: 3000, torRetryMs: 300, gapMinMs: 300, gapMaxMs: 600 })
  globalThis.testLookups = []
  globalThis.testLookedOn = []
  browser.dns.resolve = (name) => {
    globalThis.testLookups.push(name)
    globalThis.testLookedOn.push(onMullvad())
    return Promise.resolve({ addresses: [], canonicalName: name, isTRR: false })
  }
  const realFetch = globalThis.fetch
  globalThis.testOutside = []
  globalThis.fetch = (input, init) => {
    let host = ''
    try {
      host = new URL(String(input)).hostname
    } catch {}
    if (host === '127.0.0.1' || host.endsWith('.bulkhead.example') || Object.values(TEST.hidden).includes(host)) return realFetch(input, init)
    globalThis.testOutside.push(String(input))
    return Promise.reject(new TypeError('e2e: a request to somewhere outside this machine'))
  }
})()
`

  const pass = 'up/203.0.113.3'
  const expected = [
    '[test] begin quiet=true',
    on9050
      ? '[test] S migrated kept=true read=mullvad/mullvad,custom/mullvad,custom/mullvad start=unknown,unknown,unknown early=proxy-unverified checked=up,up,up ips=203.0.113.1,203.0.113.3,203.0.113.8'
      : '[test] S migrated kept=true read=mullvad/mullvad,custom/mullvad start=unknown,unknown early=proxy-unverified checked=up,up ips=203.0.113.1,203.0.113.3',
    '[test] S migrated asked=true untouched=true',
    '[test] M own check early=unknown/proxy-unverified health=up ip=203.0.113.1 detail=relay-a-socks5 passed=1 direct=0',
    '[test] M answers error=up/true junk=down back=up elsewhere=down/true',
    '[test] M wrong server parked=unknown health=misrouted detail=expected relay-a-socks5, got relay-z-socks5',
    '[test] M taken health=taken carried=0 logged=false',
    '[test] M pasted reasons=rerouted,proxy-down,proxy-down health=down arrived=0 direct=0',
    '[test] R first 500=checkfail/true redirect=checkfail big=checkfail stall=checkfail junk=checkfail silent=checkfail',
    `[test] R pass ${pass} ${pass} ${pass} ${pass} ${pass} reachable/ agree=true`,
    '[test] R later error=reachable/true silent=checkfail',
    `[test] R own ip=${pass} json=${pass} any=reachable/none wrongfield=checkfail agree=true`,
    '[test] R own big any=reachable ip=checkfail json=checkfail',
    '[test] R refused no,no,no,no,no,no,no,no words=true stored=own/ip',
    '[test] H hidden refused=rule,scheme,i2p i2p=reachable/none/1 onion=reachable/none/1 closed=checkfail/1 banner=checkfail/1 redirect=checkfail/1/false back=reachable open=checkfail/2 direct=0',
    '[test] F due third=true mullvad=true',
    '[test] F flood third=0 mullvad=1 errors=true',
    '[test] C copy read=wtfismyip/unknown early=proxy-unverified then=up',
    '[test] N flows health=unchecked passed=1 asked=0 direct=0',
    '[test] N restart health=unchecked/unknown/unknown passed=1 asked=0',
    '[test] N pages frames=unchecked/0 two=unchecked/2 reset=unchecked/1 walk=unchecked>pagesfail',
    '[test] N try again stopped=pages-failing health=unchecked asked=0 passed=1',
    '[test] N dead sites i2p=unchecked/0/NS_ERROR_UNKNOWN_HOST ordinary=pagesfail',
    '[test] N refused health=pagesfail/NS_ERROR_PROXY_CONNECTION_REFUSED outcome=NS_ERROR_PROXY_CONNECTION_REFUSED direct=0 revived=unchecked/1 asked=0',
    '[test] E edit ok=true off=off/off/unchecked own=own/true/own/up label=off renamed mullvad=0 agree=true',
    '[test] E delete in use ok=false still=true/unchecked',
    '[test] E new exit unchosen=no,no,no words=true',
    '[test] Q start third=3 apart=true gapped=true mullvad=5 together=true health=up',
    '[test] Q recheck all asked=8 apart=true one=true progress=8/true over=true',
    '[test] X quiet default=up asked=0 errorcheck=false dead=down/NS_ERROR_PROXY_CONNECTION_REFUSED',
    '[test] L lookalike third health=up carried=1 elsewhere=0 page=none',
    '[test] L replay third page=failed/none/rerouted spent=answered/none ours=failed/true/rerouted failed/true/rerouted carried=0',
    '[test] L lookalike mullvad health=up carried=1 elsewhere=0 page=none',
    '[test] L replay mullvad page=failed/none/rerouted spent=answered/none ours=failed/true/rerouted failed/true/rerouted carried=0',
    '[test] U unusable route=nowhere blocked=no-proxy direct=0 passed=0',
    '[test] U hostile answers=exit n=10',
    `[test] T ports added=true listed=true check=local,local,local,local,local label=stand-in one/60 refused=no,no,no,no,no,no,no,no,no,no words=true`,
    '[test] T webrtc before=true order=policy>store:containers+limitWebRTC+torNoticeDone held=proxy_only/controlled_by_this_extension flags=true/true off=true/true storedoff=proxy_only/true/bh-tor-a elsewhere=no/true/true recents=true',
    '[test] T in use off=no/true remove=no/true still=true/unchecked/true listed=true',
    '[test] T locks open=1/none/1 late=1 webrtc=0/tor-webrtc/1 said=tor-webrtc/false back=1/none/1 prefetch=0/tor-prefetch/1 refused=no/true/true back=1/none/1 held=false/controlled_by_this_extension direct=0',
    '[test] T logins user=true pages=true embedded=true frame=true/true shared=true sw=true containers=true/true health=unchecked/unchecked asked=0 looks=0 direct=0',
    '[test] T restart health=unchecked/unchecked passed=1 asked=0 looks=0 fresh=true',
    '[test] T odd other=0 missing=0 site=14 container=0',
    '[test] T stays own=true target=false',
    '[test] T websocket wire=true tail=true',
    '[test] T per site off one=true',
    '[test] T new circuit ok=true/true site=true wire=true all=true health=unchecked/unchecked asked=0 looks=0 others=no,no,no,no state=true',
    '[test] T tail moved=true cleared=true gate=unchecked passed=1',
    '[test] T dies before=0 outcome=NS_ERROR_PROXY_CONNECTION_REFUSED/down/nothing listening/false direct=0 blocked=tor-down soon=false later=true/down back=unchecked passed=1 recheck=down>unchecked asked=0 stopped=true logins=true/true',
    '[test] T closed start=unchecked/unchecked then=down/pagesfail outcome=NS_ERROR_PROXY_CONNECTION_REFUSED/NS_ERROR_PROXY_CONNECTION_REFUSED passed=0 direct=0',
    '[test] T chosen true/unknown/tor-checking health=up ip=203.0.113.9 login=true passed=1 nottor=nottor/tor-not-exit/203.0.113.9 silent=checkfail/tor-check-failed/2/true renewed=up/1 onion=reachable/none/reachable back=up',
    '[test] T own refused=i2p,rule start=true/unknown/tor-checking health=reachable passed=1 asked=1 tor=true stored=own/none moved=checkfail/false direct=0',
    '[test] T quiet errors=true asked=0 due=false looks=0 health=up port=up>down unpressed=down/0/true pressed=up/1',
    '[test] T one at a time start=3 apart=true health=up,up,up mullvad=3 apart=true health=up,up,up',
    '[test] T look tor=true/1 socks=null quick=true closed=false unlisted=false view=closed:false,socks:null,tor:true',
    '[test] T look quiet default=up asked=0 errorcheck=false',
    '[test] T look pinned open=false/false seen=true page=stopped looks=2 logged=false',
    '[test] T hostile answers=exit n=12 ports=true',
    '[test] T switch relay=true tor=true/0 custom=true/0 none=0 health=up,up flags=true/true login=true>false arrived=3',
    '[test] T staged page other=true own=true',
    '[test] T first ok=true blocked=closing tabs=1 gone=true open=true early=0 late=1 login=true direct=0',
    '[test] T tor off ok=true assign=no/true/true looked=,,true,true connections=0 seen=true view=false',
    '[test] T released webrtc=true/true/0 back=proxy_only private=true',
    '[test] T closed sockets seen=true direct=0 other=0',
    '[test] G address http=true/false/false/2xx https=false/false/ip torbox=false>true form=true/true>false/false/json',
    '[test] G chooser draft=true stored=no asked=0 pressed=identme/up/true closed=true',
    '[test] G form redrawn=true same=true typed=true saved=false',
    '[test] G tor tab opened=tab:custom/false/0 mullvad=1 listed=true arrowed=true chosen=true onion=true stored=no pressed=true closed=true',
    '[test] G cookie note asked=true/true stayed=true moved=tor/true closed=true',
    '[test] Z copy loaded=true asked=0 managed=true',
    '[test] copy ready=0',
    '[test] W wire services=hidden,identme,ipify,mullvad,onion,own,reach,torproject,wtfismyip own=true marker=0 origin=0 referer=0 cookie=0 named=0',
    '[test] W lookups named=true mullvad=true plain=true outside=0 direct=0'
  ]
  if (!on9050) expected.push('[test] SKIP 9050')

  return {
    selftest: 'selftest-tor.js',
    config,
    configFirst: true,
    prefs: [
      `--pref=network.dns.localDomains=${names.join(',')}`,
      '--pref=dom.serviceWorkers.testing.enabled=true'
    ],
    expected,
    // append, or a background task of the same build would truncate the file
    env: { MOZ_LOG: 'append,sync,timestamp,nsSocketTransport:4', MOZ_LOG_FILE: join(SOCKET_LOG, 'sockets') },
    timeoutMs: 720_000,
    note: on9050 ? '' : ', 1 skipped case',
    /** @param {string[]} lines @returns {Promise<string[]>} */
    async verdict (lines) {
      canary.close()
      leak.close()
      for (const s of standIns) s.close()
      for (const e of Object.values(exits)) e.socks.kill()
      const from = lines.findIndex(l => l.includes('[test] copy opening'))
      const to = lines.findIndex(l => l.includes('[test] copy closed'))
      const ready = from < 0 || to < from ? -1 : lines.slice(from, to).filter(l => l.includes('[bulkhead] ready')).length
      // a socket with no proxy reads proxy=:0, and one that fell back from a proxy
      // to none reads proxy=:65535
      const sockets = { exit: 0, nowhere: 0, direct: 0, other: 0 }
      for (const file of await readdir(SOCKET_LOG)) {
        // by line, since Firefox's own downloads at start can take this log past what one string holds
        for await (const line of createInterface({ input: createReadStream(join(SOCKET_LOG, file), 'latin1') })) {
          const m = /nsSocketTransport::Init \[this=\S+ host=(\S+?):\d+ origin=\S+ proxy=([^\]]*)\]/.exec(line)
          if (!m || !CLOSED_HOSTS.includes(m[1])) continue
          if (m[2] === `127.0.0.1:${shutPort}`) sockets.exit++
          else if (m[2] === 'bulkhead.invalid:1') sockets.nowhere++
          else if (!/^[^:]+:\d+$/.test(m[2]) || m[2].endsWith(':0') || m[2].endsWith(':65535')) sockets.direct++
          else sockets.other++
        }
      }
      console.log(`e2e: sockets for the closed port: ${JSON.stringify(sockets)}`)
      await rm(SOCKET_LOG, { recursive: true, force: true }).catch(() => null)
      return [`[test] copy ready=${ready}`, `[test] T closed sockets seen=${sockets.exit > 0} direct=${sockets.direct} other=${sockets.other}`]
    }
  }
}

async function directBench () {
  /** @param {import('node:net').Server} server @returns {Promise<number>} */
  const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(/** @type {{ port: number }} */ (server.address()).port)))
  const page = `page-1.${PAGES}`
  // the page's name leads to the first, and the exit carries it to the second
  /** @type {Record<string, string[]>} */
  const arrived = { direct: [], exit: [] }
  const servers = Object.keys(arrived).map(way => createServer((req, res) => {
    if (req.url === '/arrived') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(arrived))
    arrived[way].push(String(req.url))
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end('<!doctype html><title>ok</title>ok')
  }))
  const [direct, behind] = await Promise.all(servers.map(listen))
  const socks = socksServer(undefined, target => target.host === page ? { host: '127.0.0.1', port: behind } : 'refuse')
  const exit = await listen(socks)

  return {
    selftest: 'selftest-direct.js',
    config: `globalThis.TEST = ${JSON.stringify({ direct, exit, page })}\n`,
    configFirst: false,
    prefs: [
      '--pref=network.proxy.type=1',
      '--pref=network.proxy.socks=127.0.0.1',
      // the one port that counts as a proxy that leads nowhere on purpose
      '--pref=network.proxy.socks_port=9',
      '--pref=network.proxy.socks_version=5',
      '--pref=network.proxy.socks_remote_dns=true',
      // with no proxy Mullvad's name leads to a closed port here
      `--pref=network.dns.localDomains=${page},api.mullvad.net`
    ],
    expected: [
      '[test] begin forced=true exit=true',
      '[test] D dead proxy forced=completed/1/0 bare=NS_ERROR_PROXY_CONNECTION_REFUSED/0/0 exit=completed/0/1 stopped=0',
      '[test] D then an exit before=completed/1/0 ok=true shut=NS_ERROR_ABORT/0/0/closing tabs=1 gone=true open=true after=completed/0/1',
      '[test] M chosen list=NS_ERROR_ABORT,NS_ERROR_CONNECTION_REFUSED server=NS_ERROR_ABORT,NS_ERROR_CONNECTION_REFUSED set=false said=true timer=NS_ERROR_PROXY_CONNECTION_REFUSED'
    ],
    env: {},
    timeoutMs: 300_000,
    note: '',
    /** @returns {string[]} */
    verdict () {
      for (const s of servers) {
        s.closeAllConnections()
        s.close()
      }
      socks.kill()
      return []
    }
  }
}

async function firefoxBinary () {
  // Point at any build already in .cache/firefox to run the same suite
  // against another version without disturbing the one npm start uses.
  if (process.env.FIREFOX_BINARY) return process.env.FIREFOX_BINARY
  const current = join(root, '.cache', 'firefox', 'current.json')
  try {
    return JSON.parse(await readFile(current, 'utf8')).binary
  } catch {
    console.log('e2e: no local firefox yet, running setup')
    const setup = spawnSync(process.execPath, [join(root, 'tools', 'get-firefox.mjs')], { stdio: 'inherit' })
    if (setup.status !== 0) throw new Error('setup failed')
    return JSON.parse(await readFile(current, 'utf8')).binary
  }
}

// BULKHEAD_E2E_TUNNEL states what the environment is, rather than asking a
// third party. CI sets 0 because a runner has no Mullvad tunnel. Setting it
// wrongly does not weaken the run -- the assertions for the other state
// simply will not hold and the run fails -- so do not set it on a machine
// where the tunnel might be up.
async function detectTunnel () {
  if (process.env.BULKHEAD_E2E_TUNNEL === '0') return false
  if (process.env.BULKHEAD_E2E_TUNNEL === '1') return true
  try {
    const res = await fetch('https://am.i.mullvad.net/json', {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000)
    })
    if (!res.ok) return false
    const j = await res.json()
    return j.mullvad_exit_ip === true
  } catch {
    return false
  }
}
