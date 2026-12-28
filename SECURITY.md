# Reporting a vulnerability

Use GitHub's private vulnerability reporting on this repository
(Security → Report a vulnerability). Please don't open a public issue for
something that would put users at risk before there's a fix.

I'll acknowledge within a week. This is a one-person project, so I can't
promise a fix window, but I'll tell you what I find and when a release goes
out, and I'll credit you unless you'd rather I didn't.

## What I care about most

Anything where a managed context's request reaches the network without going
through its exit. That is the one property the extension exists to
provide, so a working proof of it is the most valuable thing you can send.
Concretely:

- A path where `decide()` returns `allow` for a managed context whose exit
  has not passed the check chosen for it, or where the gate is bypassed
  entirely. Two kinds of exit open with no check, because the user set them
  so: a custom exit on No checks, and Tor on This computer only.
- Forging or replaying a probe token, or otherwise getting a request routed
  as if it were a health probe.
- Making `proxy.onRequest` return `direct`, or an unusable `ProxyInfo`, for a
  context that has an exit.
- Traffic from one container leaving via another container's exit.
- A request from a container that was deleted while it had an exit, or from
  a new container Firefox gave its number, leaving on the ordinary
  connection before the user chose an exit for it, allowed it without one,
  or reset settings that were found damaged at a start.
- Two containers on Tor, or two sites with A circuit per site on, reaching
  Tor with the same login because of something Bulkhead did. Requests with
  no tab are the stated exception (see the README's Limits).
- A request from a container on Tor allowed while Bulkhead does not hold
  WebRTC to proxies, or while prefetching is on.
- The gate allowing a managed context's request onto any route but its
  exit: another extension's proxy, a failover proxy, or none. Loopback and
  cache-only loads, which never get a route, are exempt, and so are
  Mozilla's own sites (see the README's Limits).
- A health check that is credited to an exit which did not carry it: a
  reply obtained through a system proxy, a failover hop or a direct
  connection counting as proof that the container's exit is working.
- A check service receiving anything that names Bulkhead: a marker in the
  address, an `Origin`, a `Referer` or a cookie.
- A look for Tor on your computer that sends anything off it.
- A certificate status request (OCSP) that Bulkhead lets leave while a
  container is on Tor and No container has no exit. One that another proxy
  extension sends its own way is a stated limit.
- A page that Firefox loads again to make a thumbnail, while a container has
  an exit.
- A check over http that is credited wrongly: an address taken over http
  that is not an .i2p or .onion name, a rule other than Any 2xx answer
  applied over http, an answer that is not HTTP counted as a pass, or a
  check that Firefox or another extension moved to another address counting
  as passed or leaving outside the exit. That the exit itself can write an
  answer over http is a stated limit.
- Any way a web page can reach the extension's message handlers, read which
  exits are stored, or change settings.
- A second copy of Bulkhead's background scripts, outside its background
  page, that routes, checks or holds state.
- A stored setting changed, or an exit opened, while the saved list of exits
  is damaged and before the user has reset or saved it.
- A DNS lookup for a relay hostname escaping the tunnel.

Also in scope: the build tooling in `tools/`, since it runs on a machine that
signs releases.

## Out of scope

- The limits documented in the README under "Limits": requests that
  find an exit dead, DoH, requests issued before the background page is
  running, Mozilla's own sites, other extensions' DNS lookups, a Firefox
  launched outside the tunnel, a request another proxy extension holds
  while Bulkhead restarts, a certificate status request that goes through
  No container's exit or that another proxy extension sends its own way,
  Sync and Firefox's other own requests going by No container's route,
  the ones among them that Firefox sends again without a proxy while
  `network.proxy.failover_direct` or `network.proxy.allow_bypass` is at its
  default, the download check, passkeys shared between sites not working
  while any container has an exit, what a pass over http shows, containers
  waiting behind one silent check address,
  tabs left open in a deleted container that had no exit, a container
  Firefox makes on a used number while Bulkhead is off or has not started
  yet (it gets the old container's exit, and removing that can send the old
  container out on the ordinary connection), containers with the same name
  on a used number, WebRTC in a page of a deleted container once Bulkhead or
  Firefox has restarted, exits nobody checks, what a check service can
  learn, the gaps of a circuit per site, pages already open when a Tor lock
  is lost, and the extension being disabled.
  Those are known and stated; a report that restates them isn't a finding,
  though a report that makes one of them *worse than documented* is.
- Anything requiring an already-compromised browser profile or physical
  access to an unlocked machine.
- What a custom exit does with the traffic you send it. Adding one is a
  decision to trust that server; the extension can prove a check went
  through it, never where it comes out afterwards, and with No checks not
  even that. Its credentials are stored unencrypted in the profile, like
  every other extension's settings, and SOCKS5 sends them in the clear by
  design.
- What the Tor you run does, and any other program on your computer that
  listens on the port you gave Bulkhead for Tor. Fingerprinting a container
  on Tor is out of scope as well: Bulkhead changes its route and nothing
  else about Firefox.
- What a check service does with the exit addresses it sees. Choosing one
  is a decision to tell it.
- Mullvad's own infrastructure. Report that to Mullvad.

## Verifying a report yourself

You don't need a Mullvad account to exercise the killswitch: give any
container an exit at an unreachable address in Mullvad's SOCKS range (for
example `10.124.255.254`) and its traffic should be blocked within about
ten seconds. `npm run test:e2e` drives that path against a real Firefox.
Its second run covers Tor and custom exits with stand-ins on your own
machine, so it needs no Tor and no account:
`node test/e2e/run.mjs --suite=tor`.

For a report about Firefox's own requests (update checks, the lists it
downloads for itself, telemetry), set `network.proxy.failover_direct` and
`network.proxy.allow_bypass` to `false` first, and name the Firefox version.
With either at its default, Firefox sends some of them again without a proxy
when the proxy fails. The table is in the README under "Does a dead proxy
leak?". `npm start` sets both. The e2e profile sets only the first.
