// End-to-end run against a real Firefox: copies src/ into a build dir,
// appends the selftest to the background, launches web-ext on the
// project-local Developer Edition with a fresh temp profile, and asserts on
// the "[test] ..." lines the selftest dumps to stdout.
//
// Cases needing live Mullvad relays run only when a tunnel is detected;
// otherwise they are skipped and reported as such. Usage:
//   node test/e2e/run.mjs        (MOZ_HEADLESS=1 for headless, set on CI)

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { socksServer } from './socks.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const buildDir = join(root, '.cache', 'e2e-src')
// Case J alone can spend a minute or more on a slow network; a budget that
// ends the run early surfaces as MISSING lines for whatever case happened
// to be last, which points the blame at the wrong place entirely.
const timeoutMs = Number(process.env.E2E_TIMEOUT_MS) || 300_000
// listed through a test pref, so no downloaded lists are needed; a reserved
// name, so nothing ever answers for it
const TRACKER = 'tracker.bulkhead.example'
// the local exit carries this one to the canary
const REDIRECTOR = 'redirect.bulkhead.example'
// these resolve to the leak listener, so a connection there skipped the exit;
// the local exit carries them to the canary
const PRECONNECT = 'preconnect.bulkhead.example'
const TAIL_NAMES = ['tail-window', 'tail-moved', 'tail-load', 'tail-strip', 'tail-ws', 'tail-over', 'tail-other', 'tail-img', 'tail-frame', 'tail-bad']
const PRECONNECTS = ['update', 'create', 'page', 'reader', 'removed', ...TAIL_NAMES].map(name => `${name}.${PRECONNECT}`)

const firefox = await firefoxBinary()
const tunnel = await detectTunnel()
console.log(`e2e: firefox=${firefox}`)
console.log(`e2e: mullvad tunnel ${tunnel ? 'detected — full run' : 'not detected — tunnel cases will SKIP'}`)

await rm(buildDir, { recursive: true, force: true })
await mkdir(buildDir, { recursive: true })
await cp(join(root, 'src'), buildDir, { recursive: true })
await cp(join(root, 'test', 'e2e', 'selftest.js'), join(buildDir, 'selftest.js'))
await cp(join(root, 'test', 'e2e', 'foreign-first.js'), join(buildDir, 'foreign-first.js'))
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
  if (req.url === '/preconnects') return res.end(JSON.stringify({ direct: leakConnections, pages: canaryHits.filter(u => u.includes('bulkhead-preconnect')).length, page: canaryHits.includes('/preconnect-page') }))
  res.end('ok')
})
await new Promise(r => canary.listen(0, '127.0.0.1', r))
const canaryPort = /** @type {{ port: number }} */ (canary.address()).port

// A preconnect sends no request, so this counts connections, not hits.
let leakConnections = 0
const leak = createServer()
leak.on('connection', () => leakConnections++)
await new Promise(r => leak.listen(0, '127.0.0.1', r))
const leakPort = /** @type {{ port: number }} */ (leak.address()).port

// A local SOCKS exit that actually works, for the cases that need a healthy
// custom assignment with or without a tunnel.
const socks = socksServer(undefined, t => t.host === REDIRECTOR || PRECONNECTS.includes(t.host) ? { host: '127.0.0.1', port: canaryPort } : t)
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

await writeFile(join(buildDir, 'test-config.js'),
  `globalThis.TEST_TUNNEL = ${tunnel}\nglobalThis.TEST_CANARY_PORT = ${canaryPort}\nglobalThis.TEST_SOCKS_PORT = ${socksPort}\n`
  + `globalThis.TEST_FOREIGN_PORT = ${foreignPort}\nglobalThis.TEST_EXIT_PORT = ${exitPort}\nglobalThis.TEST_LEAK_PORT = ${leakPort}\n`)

const manifestPath = join(buildDir, 'manifest.json')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
// foreign-first.js has to register its proxy listener before background.js
// does, the way an extension that loaded earlier would
manifest.background.scripts = ['foreign-first.js', ...manifest.background.scripts, 'test-config.js', 'selftest.js']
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
  '--pref=privacy.trackingprotection.enabled=true',
  `--pref=urlclassifier.trackingTable.testEntries=${TRACKER}`,
  `--pref=network.dns.localDomains=${PRECONNECTS.join(',')}`
]

const child = spawn(process.execPath, args, {
  cwd: root,
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe']
})

/** @type {string[]} */
const lines = []
let finished = false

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

const timer = setTimeout(() => {
  console.error(`e2e: timed out after ${timeoutMs}ms`)
  finish()
}, timeoutMs)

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

function evaluate () {
  const expected = [
    '[test] inert ok=true',
    '[test] A blocked=true reason=proxy-down',
    '[test] A cancelled=true',
    '[test] A blockedpage shown=true',
    '[test] A hint elsewhere=true',
    '[test] Q webrtc inert=true assigned=true off=true on=true',
    '[test] harden apply=ok clear=ok',
    '[test] Q webrtc released=true',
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
    '[test] S removed open=true ticked=true slow=true late=0 hop=false nav=false direct=0 blocked=no-proxy stored=false listed=false',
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
  canary.close()
  leak.close()
  socks.close()
  foreign.kill()
  exit.kill()
  if (!canaryHits.some(u => u.includes('bulkhead-loopon'))) {
    console.error('e2e: the loopback canary was never reached — the opt-in case proved nothing')
    lines.push('[test] FAIL loopback canary never reached')
  }

  const missing = expected.filter(e => !lines.some(l => l.includes(e)))
  const failures = lines.filter(l => l.includes('[test] FAIL'))

  console.log('')
  if (!missing.length && !failures.length) {
    console.log(`e2e: PASS (${expected.length} assertions${tunnel ? '' : ', 2 skipped cases'})`)
    process.exit(0)
  }
  for (const f of failures) console.error(`e2e: ${f}`)
  for (const m of missing) console.error(`e2e: MISSING ${m}`)
  console.error('e2e: FAIL — last 40 lines:')
  for (const l of lines.slice(-40)) console.error(`  ${l}`)
  process.exit(1)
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
