# Bulkhead

**Mullvad servers per Firefox container, with a kill switch.**

Bulkhead is a Firefox companion for the Mullvad VPN app. It gives each
Firefox container its own Mullvad server, so Work, Banking and Personal tabs
browse from different IP addresses at the same time. If a container's server
stops answering, or its traffic comes out at the wrong server, that
container is blocked until the server checks out again.

- All of Mullvad's servers, searchable, with favourites and recents
- Each Mullvad server verified with Mullvad's own exit check, not just pinged
- Tabs outside any container, and private windows, can be pinned too
- A container can also use Tor, through a Tor you already run, or your own
  SOCKS5 server

<p align="center">
  <a href="https://addons.mozilla.org/firefox/addon/bulkhead/"><img src="assets/get-the-addon.svg" alt="Get the add-on for Firefox" height="60"></a>
</p>

<p align="center">
  <img src="assets/containers-dark.png" width="860" alt="Bulkhead settings: a table of containers, each with its own exit and status, one of them blocked because its exit is not answering">
</p>

Unofficial. Not affiliated with Mullvad VPN AB or The Tor Project.

## Why not just set a proxy per container?

You can. Multi-Account Containers has a proxy field and a Mozilla VPN
location picker, and Sidebery and FoxyProxy can map containers to proxies.
All three hand Firefox a proxy and leave it there. Sidebery can look up a
container's IP when you ask; none of them block anything. MAC also skips
any request that has no tab, so a container's service workers go out
without its proxy. Bulkhead routes by container, tab or not.

| | Bulkhead | Proxy setting in MAC, Sidebery or FoxyProxy |
|---|:-:|:-:|
| Proxy per container | ✓ | ✓ |
| Mullvad's server list, kept current | ✓ | |
| Checks that traffic exits at the server you picked | every 10 min, and after errors | |
| Blocks a container whose server is down, unchecked or wrong | ✓ | |
| Blocks traffic another extension reroutes or sends direct | ✓ | |
| After a restart, blocks each container until its server is checked | ✓ | |
| Tells you which container was blocked and why | ✓ | |
| Warns when your server is retired, offers a nearby one | ✓ | |
| Detects DNS-over-HTTPS being switched back on | ✓ | |

The table describes Mullvad servers. For Tor and custom exits, what is
checked and when depends on the check you choose. A custom exit on No
checks, and Tor on This computer only (its default), are not blocked as
unchecked and carry traffic right after a restart. See [Checks](#checks).

## Requirements

- Firefox 142 or later, desktop.
- For Mullvad servers: a Mullvad account and the app connected. The
  per-server SOCKS5 proxies only exist inside the tunnel. Tor and custom
  exits need neither.
- For Tor: a Tor already running on your computer.
- Two `about:config` settings, which the settings page walks you through:
  `network.proxy.failover_direct = false` and `network.trr.mode = 5`
  (DNS-over-HTTPS off, so names resolve through each container's exit).

## Works with Multi-Account Containers

Use [Multi-Account Containers] (MAC) to choose which sites open in which
container, and Bulkhead to choose where each container exits. MAC's site
assignments only move tabs between containers, so the two work together.

Don't also give a Bulkhead container a proxy or a Mozilla VPN location in
MAC. When two extensions proxy the same container, the one that loaded
last wins:

- **MAC last:** Bulkhead blocks the container's traffic as "another proxy",
  since it would no longer leave through your server.
- **Bulkhead last:** its route wins and MAC's proxy plays no part.
- **MAC's proxy permission alone**, with no proxy set, changes nothing.
- **FoxyProxy and Sidebery** use the same proxy API and behave the same way.
- **A proxy for all of Firefox**, or for requests outside containers, set
  by any extension that loaded after Bulkhead, also takes Bulkhead's
  checks. A container whose check is taken stays blocked as "another proxy"
  until that proxy is off.

[Multi-Account Containers]: https://addons.mozilla.org/firefox/addon/multi-account-containers/

## Features

<p align="center">
  <img src="assets/popup-dark.png" height="290" alt="the toolbar popup: the Personal container on a Mullvad server, Protected">
  &nbsp;
  <img src="assets/blocked-page-dark.png" height="290" alt="the page shown instead of a site when a container's exit is not answering">
</p>

- **Toolbar popup** for the current tab: its exit, its status, the exit IP
  where a check returned one, and a quick switcher. Exits another container
  already uses are marked, since two containers on one exit share an IP.
- **Status words.** Protected, in green, means a check through the exit
  returned its address. Routed is a custom exit carrying traffic on less
  than that. Sent to Tor means that Tor is checked on your computer only,
  and On Tor that the check you chose for it has passed. Blocked is followed
  by the reason. "What the status words mean" in settings has the full list.
- **Toolbar badge**: nothing while the tab's exit carries traffic, `?` while
  a check is awaited, `!` when blocked, and `·` on a tab with no exit while
  another container has one.
- **Kill switch.** A container is blocked while its exit is down, has not
  passed its check, or comes out somewhere else. Strict mode (on by default)
  also blocks requests Firefox can't tie to a container, and once any
  container has an exit, the connections Firefox opens ahead of a page in
  any tab.
- **Blocked page** naming the container, its exit, the reason and the
  requested address, instead of a blank network error.
- **Mullvad tunnel exit.** Set a container to `10.64.0.1` to follow whichever
  server the Mullvad app is connected to. It's unreachable the moment the
  app disconnects.
- **Tor**, through a Tor that is already running on your computer. Each
  container gets its own circuit, and each site in it too. See [Tor](#tor).
- **Custom exits**: your own SOCKS5 servers (an SSH tunnel, a VPS). You
  choose who checks each one, or that nobody does. See [Checks](#checks).
- **No container and private windows** can each get an exit, or stay
  direct. Giving No container an exit is recommended: what Firefox loads
  outside any tab, such as a website in the sidebar, then uses that exit
  instead of your ordinary connection. So do Bulkhead's own server-list and
  status-message fetches. Private windows need Run in Private Windows
  allowed in about:addons.
- **WebRTC leaks blocked** while any container has an exit, so sites can't link
  your containers through WebRTC. Video calls stop working in every tab. A
  switch turns it off, except while a container is on Tor.
- **Block prefetching** (off by default): Firefox stops connecting to links
  before you click them. Held on while a container is on Tor.
- **Allow loopback** (off by default) for sign-in flows that hand a token to
  an app on 127.0.0.1.
- **Retired servers.** If your server leaves Mullvad's list, you get a
  warning and a one-click move to an unused one in the same city or country.
  While a container is on a Mullvad server or the Mullvad tunnel exit,
  Bulkhead refreshes the list once it is a day old, restarts of Firefox
  included, and tries again within the hour if that fails. The list is also
  refreshed when one of your servers stops answering (at most once an hour).
- **With no container on Mullvad**, Bulkhead asks Mullvad for nothing: it
  fetches neither the server list nor the status messages and looks up no
  Mullvad name. The list loads when you open the Mullvad tab of a picker or
  press Refresh in settings, and the status messages with it. An exit you
  chose to have checked with Mullvad still asks Mullvad's check, through
  that exit.
- **Notices from Mullvad**: settings shows Mullvad's status messages about
  its servers, labelled From Mullvad. They're fetched with each list refresh
  and, while a container is on Mullvad, once a session when settings opens.
  Mullvad has no published API for them, so they may stop appearing if its
  site changes.
- **Reset assignments.** If the saved list of which container uses which
  exit can't be read when Firefox starts, Bulkhead blocks everything, since
  any container may have had an exit. Reset assignments clears the list and
  keeps custom exits, Tor ports and other settings. If the damage is found
  while Firefox is running, containers keep their exits and Save the list
  again stores the list Bulkhead has in memory.

## Tor

Bulkhead does not install, start or configure Tor. It points a container at
a Tor that is already listening on your computer: tor on port 9050, Tor
Browser's Tor on port 9150 while Tor Browser is open, or a port you add.

- **It is not Tor Browser.** Bulkhead routes a container through Tor and
  changes nothing else about Firefox. Protection against fingerprinting is
  whatever your Firefox already has, and Tor Browser is built so that its
  users look alike. If you need anonymity, use Tor Browser.
- **A circuit per container.** Each container on Tor sends its own SOCKS
  login, and Tor gives each login its own circuit, a path through its
  network. New circuit asks for another one.
- **A circuit per site** (on by default, one switch for every container on
  Tor). Each site in a Tor container gets a circuit of its own as well, as in
  Tor Browser. Sites then see different addresses, so a site that signs you
  in through another site may ask you again.
- **No country choice.** Tor picks the exit and changes it by itself. Its
  country setting belongs to a whole Tor process, which an extension can't
  reach. For a fixed country, use a Mullvad server.
- **Two Firefox settings are held on** while any container is on Tor. Block
  WebRTC leaks, because Tor can't carry calls and a call would show your
  real or VPN address. Block prefetching, so Firefox can't look up the name
  of a link outside Tor. If another extension or a policy holds the WebRTC
  setting, or keeps prefetching on, containers on Tor are blocked until
  that ends.
- **Certificate status requests** (OCSP) are sent nowhere while a container
  is on Tor, unless No container has an exit. See [Limits](#limits).
- **Onion addresses** open in a container on Tor.
- **Looking for Tor.** Bulkhead asks the port what it is, and that request
  never leaves your computer. Each look leaves one warning line in Tor's
  own log, so there is no timer. Bulkhead looks when you open the Tor tab of
  a picker, press Look again or Re-check, after a connection error, and when
  it blocks a page because nothing was listening.
- **Offer Tor** is a switch in settings. Off, Tor is in no picker and
  Bulkhead never asks a port.

## Checks

A check is a request Bulkhead sends through an exit to a service that
answers with what it saw. Who is asked depends on the exit.

| Exit | Who checks it | When |
|---|---|---|
| Mullvad server or the Mullvad tunnel exit | Mullvad, always | about every 10 minutes, and after errors |
| Tor port | This computer only, unless you choose a service | a chosen service: when a container is put on that Tor, when Firefox starts, on Re-check |
| Custom exit | whoever you choose when you add it | about every 10 minutes, and after errors |

Nothing is preselected for a custom exit. These are the choices:

| Check | Answered by | Bulkhead learns |
|---|---|---|
| Tor Project | The Tor Project, a US non-profit | the exit address, and for a Tor port whether it is a Tor exit |
| Mullvad | Mullvad VPN AB, Sweden | the exit address, and for a Mullvad server which server it is |
| Reachability only | Mozilla, served by Fastly | that traffic passes, not where it comes out |
| wtfismyip | operator not named, US | the exit address only |
| ident.me | one person, Germany | the exit address only |
| ipify | an open source project | the exit address only |
| Your own URL (custom exits) | a server you name, HTTPS only | what you set: any 2xx answer, an IP address, or a JSON field |
| Onion address (Tor ports) | the Tor Project's onion site | that Tor is connected, and no address |
| This computer only (Tor ports) | whatever listens on the port | that something answers like Tor |
| No checks (custom exits) | nobody | only that pages fail to load, once they do |

- **This computer only**, the default for Tor, holds nothing back. A container is
  sent to Tor as soon as you choose Tor for it, and again after a restart.
  If nothing is listening on the port the connection is refused, nothing
  goes direct, and the container reads Blocked: Tor is not running.
- **A check you choose for a Tor port** blocks every container on that port
  until it has answered through the port. The Tor Project's check must also
  say the address is a Tor exit, and a new exit can take a while to be
  listed. These checks never run on a timer or after page errors.
- **No checks** means traffic flows at once, also after a restart. Bulkhead
  only notices pages failing: three different sites within five minutes, with
  no page loading in between, block the container as Blocked: pages failing
  until you press Try again.
- **A service that stops answering** blocks the containers it checks as
  Blocked: check failed, since either the exit or the service may be at
  fault. A custom exit is blocked on the first missed answer, a Tor port
  after two.
- **What the service sees.** The exit's address each time it is asked, and
  that the request came from Firefox. No check, Mullvad's included, carries
  anything that names Bulkhead. Checks to one outside service run one at a
  time, a few seconds apart, which makes it harder to link your exits but
  does not prevent it. Settings says what a choice costs before you apply it.
- **Your own URL** must be HTTPS and not on your computer. Redirects are
  refused, and the answer is read up to 8 KB and never shown as a page.
- An outside service is asked about a failing exit at most once a minute.

## Limits

### With any exit

- **Bulkhead disabled, crashed or uninstalled.** Nothing protects you then.
- **Video calls in a tab** (Meet, Jitsi, Discord) don't work while WebRTC
  leaks are blocked. Firefox has no per-container setting, so it covers
  every tab. Switch Block WebRTC leaks off to get them back. Sites can then
  find the address the Mullvad app exits at, the same for every container.
  A site you give your camera or microphone also sees your computer's own
  network addresses.
- **What Firefox loads outside a tab.** A website in the sidebar (Firefox's
  chatbot, another extension's panel) and a page Firefox reads in the
  background carry neither a tab nor your container, so Bulkhead can't send
  them through a container's exit. They use No container's exit if you gave
  it one, and your ordinary connection if not. The thumbnails Firefox makes
  of pages use your ordinary connection either way.
- **Certificate status requests (OCSP).** Firefox asks a certificate
  authority about a site's certificate outside every container, and the
  authority learns which site you opened. The request uses No container's
  exit, even for a site opened on Tor, or your ordinary connection if it has
  none. While a container is on Tor, Bulkhead sends it nowhere instead of
  over your ordinary connection. If Firefox is set to require an answer
  (`security.OCSP.require`, off by default), pages then show a certificate
  warning. Another proxy extension that starts after Bulkhead can still send
  these requests its own way.
- **Mozilla's own sites.** Firefox hides addons.mozilla.org and the other
  sites it restricts from extensions' request checks. Bulkhead routes them
  through the container's exit but can't block them, so they go out through
  that exit even while the container is blocked. Another proxy extension
  that starts after Bulkhead can send them out without the container's exit,
  and Bulkhead can't see or block that. Reader view's fetch of an article and
  the PDF viewer's requests behave the same way.
- **Requests that find an exit dead.** They were sent while the exit
  still checked out, so they end in a network error instead of the blocked
  page. Nothing leaks: Firefox doesn't fall back to direct, and no other
  proxy sits behind the exit.
- **Firefox launched by an app excluded from Mullvad's split tunnel** (say,
  a Steam link with Firefox closed) is outside the tunnel too. Every Mullvad
  exit stays blocked, and anything unmanaged uses your real connection.
  Close Firefox and start it yourself.
- **Link previews** show an error while any container has an exit. Firefox
  fetches a previewed link with no container and no tab on it, so it would
  leave outside that tab's exit, and Bulkhead cancels it.
- **DNS-over-HTTPS.** Bulkhead can't switch it off for you. It notices
  within ten minutes when DoH starts answering lookups and marks the setup
  incomplete, but it can't prove DoH is off. To notice, it has your
  computer's resolver look up one name every ten minutes, and also when
  Firefox starts, when you change an exit or a setting, and when the lookup
  for a Mullvad server you pick fails or is refused. The name is
  `am.i.mullvad.net` while a container is on Mullvad, and otherwise
  `firefox.settings.services.mozilla.com`, which Firefox looks up by itself.
  If your hosts file blocks the name, the answer says nothing about DoH, so
  Bulkhead looks up `example.org` as well. If that is blocked too, Bulkhead
  can't tell and keeps what it last saw.
- **Exits nobody checks.** With No checks, or Tor on This computer only,
  traffic flows after a restart before anything has been checked, and
  Bulkhead can't tell if the exit starts sending it somewhere else. On This
  computer only, it also doesn't notice another program that takes the port
  and answers the way Tor does.
- **Pages failing.** On a No checks exit, three sites that are down for
  their own reasons count the same as a dead exit, and a page can cause the
  failures that block its own container. It can't open anything that way.
- **What a check service can learn.** It sees the exit's address every time
  it is asked and can link those visits over time. One service asked about
  several of your exits, or about an exit and your Tor port, can tell they
  belong to the same browser.
- **Container numbers can come back.** Firefox knows each container by a
  number, and Bulkhead stores exits under that number. Firefox can hand a
  number out again: after Container Tabs was switched off, or after the file
  that lists the containers went missing, could not be read or was replaced
  by an older copy. A new container can then get the number of an old one.
  When Bulkhead sees that, it blocks the new container until you choose an
  exit for it or allow it without one, and keeps the old exit stored. If
  Firefox only lost its list for a while and lists the old container again,
  that one is back on its own exit. If you had already chosen for the new
  one, the old one is blocked until you choose for it too. Firefox's four
  default containers get their numbers back after every such reset, so they
  keep their exits. Look over the table in Settings afterwards.
- **A new container on a used number needs an exit at first.** Until Firefox
  restarts, you can give it an exit and change that exit, but you can't
  remove the exit or allow the container without one. A page of the old
  container may still be running, and would use your ordinary connection
  too. The restart counts only if Bulkhead was installed and switched on
  before it. If Firefox is set to never remember history, no restart counts,
  so give the container an exit, or delete it and make another.
- **Your choice on a used number goes by the container's name.** To
  recognise a container again, Bulkhead stores a scrambled mark of its name
  and not the name. Two containers with the same name look alike to it, so
  your choice for one can apply to the other. If you allowed one without an
  exit and an older copy of Firefox's file brings the other back, that one
  uses your ordinary connection. If you rename such a container while
  Bulkhead is off, it is blocked until you choose again, or uses the old
  one's exit if you hadn't chosen for it yet. Bulkhead keeps the marks of
  the last eight containers you haven't chosen for on one number. One from
  before those uses the old exit if it comes back.
- **A used number while Firefox gives no list.** If Firefox doesn't give
  Bulkhead its list of containers as it starts, containers with a used
  number stay blocked until it does. While Firefox doesn't list a container
  with that number, tabs still open in it use the exit stored for it, if
  there is one.
- **A used number Bulkhead didn't see.** Bulkhead can't see a container that
  was made while it was off or before it had started, for example by another
  extension as Firefox starts. That one uses the old one's exit and not your
  ordinary connection, and the old container isn't protected. Removing the
  new one's exit can leave the old one on your ordinary connection, and
  changing it changes the old one's too. Deleting the new one can cost the
  old one its exit, and Bulkhead blocks it.
- **Tabs left open in a deleted container.** If the container had an exit
  and Bulkhead was running when it was deleted, its tabs are blocked, also
  after a restart, so close them. WebRTC leaks stay blocked as they were
  until Bulkhead or Firefox restarts, and prefetching stays off if the
  container was on Tor. After that restart only the tabs are blocked.
  Removing the exit before you delete the container avoids the hold on
  WebRTC and prefetching, but tabs left open then use your ordinary
  connection. So do tabs of a deleted container that had no exit.
- **Deleted containers that still have an exit.** A container deleted while
  Bulkhead was off keeps its exit. Settings lists it as "Deleted container".
  Its tabs use that exit until you remove it there, and are blocked
  afterwards. The hold on WebRTC, and on prefetching if it was on Tor, lasts
  until Bulkhead or Firefox restarts after you remove the exit. A container
  that was blocked because its number was used before stays blocked when you
  delete it. The old exit stays stored, and tabs still open in the container
  use it after a restart.
- **A new container on a blocked number.** If a new container gets the
  number of a deleted one that is blocked, it is blocked too, until you
  choose an exit for it in Settings or allow it without one. If Bulkhead saw
  it being made, you can allow it only after Firefox restarts. Bulkhead
  keeps up to 1,000 deleted containers blocked, and forgets them if its
  saved settings are found damaged at a start and you reset them. While one
  is blocked, Bulkhead refuses preconnects the same way it does while a
  container has an exit.
- **WebRTC controlled by something else.** An extension installed later or
  a policy can hold Firefox's WebRTC setting. Bulkhead can't change it
  then, and the settings page and the popup say so.
- **Strict mode off.** A preconnect (a connection Firefox opens ahead of a
  page) with no tab, and no container that has an exit on its label, uses
  your ordinary connection. That covers the URL bar on a system page such as
  `about:preferences`, and a tab another extension closes as it opens it.
- **Startup.** Bulkhead doesn't see requests Firefox makes before its
  background page runs.
- **Other extensions' DNS lookups.** `dns.resolve()` bypasses every proxy.
  uBlock Origin's CNAME uncloaking was the known case, fixed in uBO 1.60.0.
  On older uBO, untick "Uncloak canonical names".
- **Damaged settings are remembered in memory only.** While the saved list
  of exits can't be read, everything is blocked until you reset it. If
  whatever damaged the list then removes it or writes an empty one, and
  Firefox restarts, Bulkhead finds no exits and every container uses your
  ordinary connection.
- **A load from cache can be stopped once.** If over 20,000 newer requests
  overtake a page that comes from cache alone (Back to a form's result, say),
  it can be blocked as "Bulkhead was still starting". The page asks again by
  itself and loads.

### On Tor

- **Pages already open when a setting is lost.** When something else takes
  the WebRTC or the prefetch setting, new requests from containers on Tor
  are blocked at once. A page that is already open stays on screen and its
  scripts keep running. If WebRTC was just set free, a page of a site you
  have allowed your microphone or camera can still start a call, and that
  call does not go through Tor. Bulkhead does not reload or close tabs.
- **Those settings changed by hand.** Firefox tells extensions nothing when
  a pref is edited in `about:config`. Bulkhead reads the WebRTC setting again
  at the next page load in a Tor container and puts it back. For
  prefetching, one of the prefs behind the setting changed by itself can't
  be seen at all.
- **A new circuit is not a new identity.** The site can still recognise the
  browser, by the container's cookies and by a TLS session Firefox resumes
  with it. With a circuit per site, a third party embedded in two sites sees
  two addresses and can still tie the two visits together through a resumed
  TLS session.
- **A circuit per site has gaps.** Firefox doesn't say which page a worker
  or a request with no tab belongs to, so Bulkhead goes by the request's
  own document. A worker that a framed third party starts, such as a
  tracker's shared or service worker, uses that third party's circuit on
  every site that frames it. So does a beacon a frame sends as its tab
  closes. A page with no tab, such as one in the sidebar, uses the circuit
  of its own address. A page can also move the workers of its frames onto
  another site's circuit, by sending its tab to an address that never
  becomes a page. None of this crosses containers. "Site" is the page's
  host name, since extensions have no list of public suffixes.
- **Circuits are kept for 250 sites** in each container's tabs, and for 250
  more for requests with no tab. When a share is full, sites no tab has open
  are dropped first, and a dropped site gets a new circuit on its next visit.
  A restart starts new circuits, and so does Re-check on a stopped Tor
  container.
- **Tor checks wait in line.** The checks chosen for Tor ports run one
  container at a time. A service that never answers holds the line for
  about 80 seconds for each container it checks.
- **Onion addresses outside Tor.** Opened in a container that is not on
  Tor, an onion address is sent to that container's exit as a name to look
  up, and fails there.
- **A site can tell that a Tor is listening** on your computer, from any
  container, by timing a request to the port.

### With another proxy extension

- **Its first seconds.** Bulkhead's request check never sees a preconnect,
  so Bulkhead answers preconnects and websockets again after other
  extensions, by re-adding a listener every 5 seconds and on page loads in a
  managed container. For up to 5 seconds after an extension registers, its
  `null` or uppercase `DIRECT` still sends a preconnect out on your ordinary
  connection: a DNS lookup and a TLS connection naming the site, with no
  HTTP request. A websocket it strips in that time does the DNS lookup
  before it's blocked. An extension that keeps re-adding its own listener
  keeps getting that time, and so does one stripping a preconnect made
  before Bulkhead's background page runs. One that takes more than 2 seconds
  to answer can get through at any time. Anything else it strips in the
  container is blocked. Firefox doesn't promise this order.
- **A request held while Bulkhead restarts.** If the extension holds a
  request back while Bulkhead restarts (an update, or being switched off and
  on), that request can leave without its container's exit.
- **Tor circuits.** An extension that starts after Bulkhead and answers with
  the same Tor port and login name can put two Tor containers, or two sites,
  on the same circuit. Firefox reports a request's proxy without its
  password, and the password is what picks the circuit, so Bulkhead can't
  see it happen.

### Does a dead proxy leak?

Not on current Firefox, for extension-set proxies. The widely repeated
fallback to DIRECT
([bug 1528873](https://bugzilla.mozilla.org/show_bug.cgi?id=1528873)) is
gated behind `network.proxy.failover_direct`, a build flag and
`LoadBeConservative()`, which Firefox sets on its own internal requests, not
on page loads. Black-holed and refusing proxies, with the pref on and off,
let nothing escape; see `test/e2e/transition.mjs`. Setting the pref to
`false` is still cheap insurance, but Bulkhead doesn't rely on it.

There is no "leak test" button. Every detector tried gave the same answer
with the pref on and off, and a check that can say "safe" while you leak is
worse than none.

## How it works

```
proxy.onRequest        container -> [SOCKS5 ProxyInfo, null] from an
                       in-memory map. Runs first. Can assign, cannot block.
                       A second listener answers preconnects and websockets
                       again, re-added every 5 s and on page loads to run last.

webRequest.onBefore    decide(state, request + route) -> allow | block.
                       Blocking listener, the only authority.

webRequest.onError     hard proxy errors mark the exit down at once;
                       timeouts, resets and refusals schedule a check.

alarms                 re-check failed exits every 30 s (60 s for an
                       outside service), healthy ones every 10 min,
                       refresh a server list over a day old while a
                       container is on Mullvad.
```

The allow/block rules are pure functions in [`src/decide.js`](src/decide.js),
with no I/O, clock or browser APIs, so they can be tested exhaustively.

- **Health is never saved.** After a restart every exit starts unchecked,
  which blocks. Only a custom exit on No checks and Tor on This computer
  only start open.
- **One table says what opens an exit.** For each provider and check it
  names the single health value that does, so a verdict earned one way can't
  pass for another.
- **Nothing is routed until settings load.** The router holds every
  request until they are read, tens of milliseconds at browser start, so
  session restore can't slip out direct. If they can't be read, every
  request is blocked and routed to a proxy that doesn't exist, Firefox's own
  included, until they can. A saved list of exits that isn't one counts as
  a failed read, never as "no exit set".
- **An exit that can't be routed goes nowhere.** If the router can't
  produce a container's own exit, or throws, the request is sent to a proxy
  that doesn't exist. Firefox would otherwise send it direct.
- **Nothing sits behind the exit.** The proxy list ends in `null`, so a
  refused exit fails outright instead of falling back to a system, PAC or
  other extension's proxy.
- **Mullvad's check compares exit names.** `am.i.mullvad.net` reports which
  relay answered (`se-got-wg-socks5-001`). Any other relay, or none, blocks
  the container.
- **Every request extensions can see is route-checked** against the proxy
  Firefox reports for it. Anything but the container's own exit is
  blocked as `rerouted`, including no proxy at all. Loopback and cache-only
  loads never get one, so they are exempt. A request Firefox reports before
  it has a route, as tracking protection does with what it cancels, is
  blocked but not flagged or listed. A takeover in the same millisecond as
  Bulkhead's routing looks the same for that one request. Checks carry
  no tab, so they can't see a takeover that only touches tabs.
- **A check counts only if it used the exit under test**, judged by the
  route Firefox reports for it. A check another proxy took blocks the
  container as "another proxy", not as a dead exit.
- **Checks can't be forged.** A check is recognised by a single-use token
  for one exact address, and only when the request comes from Bulkhead's
  own background page with no tab. The token sits behind the `#` of the
  address, which Firefox never sends.
- **A Tor login is a fixed username and a random password**, one per
  container, and one per site with A circuit per site on. The site's name
  goes into nothing that is sent. Logins are never saved.
- **Mullvad proxy hosts are IP literals** (`10.124.x.x`), resolved once
  when you choose one, so your resolver never learns which container uses
  which server. A custom exit given by name is looked up by your system on
  every connection.
- **`proxyDNS` and a per-container `connectionIsolationKey`** on every
  request.
- **No runtime dependencies and no build step.** `src/` is what ships.

## Development

Node 24 or later, and npm. On Windows, also 7-Zip on PATH
(`scoop install 7zip`): `npm run setup` unpacks the Firefox installer
instead of running it, after checking Mozilla's published SHA-256.

```
npm install
npm run setup        # Firefox Developer Edition into .cache/firefox/
npm start            # web-ext on that Firefox, fresh temp profile
```

`npm start` always uses a fresh profile. A reused profile keeps the old
permission grants, so a permission added to the manifest later stays
silently missing. The temp profile also gets `failover_direct=false` and
`trr.mode=5`.

| script | |
|---|---|
| `npm test` | unit tests (`node:test`) |
| `npm run test:coverage` | unit tests with coverage |
| `npm run test:e2e` | real Firefox, real relays |
| `npm run lint` | eslint |
| `npm run lint:amo` | addons-linter, must be 0 errors, warnings and notices |
| `npm run typecheck` | tsc over JSDoc, no emit |
| `npm run build` | `dist/bulkhead-<version>.zip` |

## Testing

Unit tests cover `decide()` exhaustively, including a sweep over every
combination of startup state, strict mode, provider, check, health,
attribution, request type and route, asserting nothing defaults to allow.

`npm run test:e2e` drives a real Firefox with a self-test appended to the
background page, in two runs. Cases that need live relays detect the
Mullvad tunnel and skip without it, which is how CI runs them. The second
run needs no tunnel: Tor, the check services and the custom exits are
local stand-ins. Among the cases:

- a dead or wrong exit blocks the container, and an exit changed mid-check
  is checked afresh
- when another extension takes or strips a container's route, the request is
  blocked, and nothing reaches the other proxy or goes direct
- when another extension takes Bulkhead's own check, the check is stopped
  before it connects
- a change in the order Firefox asks proxy extensions fails the run
- two containers, two sites and a worker on Tor each arrive with their own
  login
- a container on Tor is blocked while something else holds the WebRTC or
  prefetch setting
- check services receive no marker, `Origin`, `Referer` or cookie

To test the declared minimum, point it at another build:

```
FIREFOX_CHANNEL=release FIREFOX_VERSION=142.0 npm run setup
FIREFOX_BINARY=.cache/firefox/142.0-win64/core/firefox.exe npm run test:e2e
```

`node test/e2e/transition.mjs --failover-direct=true` is a manual check of
the moment a tunnel drops: it streams exit checks, disconnects through the
`mullvad` CLI and counts any request that escapes. It needs the CLI and a
logged-in app, and puts the tunnel back as it found it.

By hand: give two containers different servers and confirm on
`https://am.i.mullvad.net/json` that they differ. Disconnect Mullvad and
reload; you should get the blocked page. Finish with a look at
`about:networking#dns` for lookups that shouldn't be there.

## Security

See [SECURITY.md](SECURITY.md). Anything that gets a managed container's
traffic onto the network without its exit is the report I most
want.

## Credits

By [S4N-T0S](https://s4nt0s.eu). Flags from
[circle-flags](https://github.com/HatScripts/circle-flags) (MIT), vendored in
`src/flags/`. Mullvad icon from
[mullvadvpn-app](https://github.com/mullvad/mullvadvpn-app) (GPL-3.0-or-later),
unmodified, in `src/icons/mullvad.svg`.

The Mullvad name and icon belong to Mullvad VPN AB, and Tor is a trademark of
The Tor Project. Bulkhead uses the names to say what it works with and the
icon to mark the Mullvad server list. It is not affiliated with or endorsed by
either.

## License

GPL-3.0-only. See [LICENSE](LICENSE).
