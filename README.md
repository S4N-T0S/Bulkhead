# Bulkhead

**Mullvad servers per Firefox container, with a kill switch.**

Bulkhead is a Firefox companion for the Mullvad VPN app. It gives each
Firefox container its own Mullvad server, so Work, Banking and Personal tabs
browse from different IP addresses at the same time. If a container's server
stops answering, or its traffic comes out at the wrong server, that
container is blocked until the server checks out again.

A container's **exit** is where its traffic leaves for the internet: a Mullvad
server, Tor or your own SOCKS5 server. Your **ordinary connection** is what
anything without an exit uses: the Mullvad app's server while the app is
connected, your internet provider when it isn't.

- All of Mullvad's servers, searchable, with favourites and recents
- Each Mullvad server verified with Mullvad's own exit check, not just pinged
- Tabs outside any container, and private windows, can have an exit too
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

You can. Multi-Account Containers (MAC) has a proxy field and a Mozilla VPN
location picker, and Sidebery and FoxyProxy can map containers to proxies. All
three hand Firefox a proxy and leave it there. Sidebery can look up a
container's IP when you ask, but none of them block anything. MAC also skips
requests that don't come from a tab, so a site's background scripts (service
workers) go out without the container's proxy. Bulkhead routes by container,
whether a tab made the request or not.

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

The table is about Mullvad servers. For Tor and custom exits, you choose what
is checked. Two choices let traffic through before anything is checked, also
after a restart: `No checks` on a custom exit, and `This computer only`, the
default for Tor. See [Checks](#checks).

## Requirements

- Firefox 153 or later, desktop.
- For Mullvad servers: a Mullvad account, with the Mullvad app connected. The
  servers' proxies can only be reached through the VPN. Tor and custom exits
  need neither.
- For Tor: a Tor already running on your computer.
- Three settings in `about:config`, which Bulkhead's settings page walks you
  through: `network.proxy.failover_direct = false`,
  `network.proxy.allow_bypass = false` and `network.trr.mode = 5`. The first
  two stop some of Firefox's own services from trying again without the proxy
  when it fails (see [Does a dead proxy leak?](#does-a-dead-proxy-leak)). The
  third turns DNS-over-HTTPS off, so that each container's exit looks up the
  names of its own sites.

## Works with Multi-Account Containers

Use [Multi-Account Containers] (MAC) to choose which sites open in which
container, and Bulkhead to choose where each container exits. MAC's site
assignments only move tabs between containers, so the two work together.

Don't also give a Bulkhead container a proxy or a Mozilla VPN location in
MAC. When two extensions proxy the same container, the one that loaded
last wins:

- **MAC last:** Bulkhead blocks the container's traffic as `another proxy`,
  since it would no longer leave through your server.
- **Bulkhead last:** its route wins and MAC's proxy plays no part.
- **MAC's proxy permission alone**, with no proxy set, changes nothing.
- **FoxyProxy and Sidebery** use the same proxy API and behave the same way.
- **A proxy for all of Firefox**, or for requests outside containers, also
  catches Bulkhead's own checks if the extension that set it loaded after
  Bulkhead. A container whose check is caught stays blocked as `another proxy`
  until you turn that proxy off.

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
- **Status words**, with the full list under `What the status words mean` in
  settings:
  - `Protected`, in green: a check through the exit came back with its address.
  - `Routed`: a custom exit is carrying traffic, but no check has returned its
    address.
  - `Sent to Tor`: something on your computer answers like Tor. Nothing past
    that was checked.
  - `On Tor`: the check you chose for Tor has passed.
  - `Blocked`: always followed by the reason.
  - `Not protected`: no exit is set, so traffic uses your ordinary connection.
- **Toolbar badge.** There is no badge while the tab's exit is carrying
  traffic, or when nothing has an exit. `?` is waiting for a check, `!` is
  blocked, and `·` means this tab has no exit but another container does.
- **Kill switch.** A container is blocked while its exit is down, hasn't passed
  its check, or comes out somewhere else. Strict mode (on by default) also
  blocks requests when Firefox doesn't say which container they belong to. Once
  any container has an exit, Strict mode also stops the connections Firefox
  opens before you load a page, in every tab.
- **Blocked page** with the container, its exit, the reason and the address you
  asked for, instead of a blank network error.
- **Mullvad tunnel exit.** Choose this (`10.64.0.1`) to use whichever server
  the Mullvad app is connected to. It stops working the moment the app
  disconnects.
- **Tor**, through a Tor that is already running on your computer. Each
  container gets its own circuit, and each site in it too. See [Tor](#tor).
- **Custom exits**: your own SOCKS5 servers (an SSH tunnel, a VPS). You
  choose who checks each one, or that nobody does. See [Checks](#checks).
- **No container and private windows** can each get an exit, or stay on your
  ordinary connection. `No container` is the row for everything outside a
  container, except private windows. Giving it an exit is recommended, because
  it also covers what Firefox loads outside any tab, such as a website in the
  sidebar or Firefox Sync, and Bulkhead's own downloads of the server list and
  status messages. What happens to Firefox's own requests when that exit fails
  is under [Does a dead proxy leak?](#does-a-dead-proxy-leak). Private windows
  need `Run in Private Windows` allowed in `about:addons`.
- **WebRTC leaks blocked** while any container has an exit. Browsers use WebRTC
  for video calls, and sites can use it to link your containers. Blocking it
  stops video calls in every tab. You can switch the block off, except while a
  container is on Tor.
- **Block prefetching** (off by default) stops Firefox connecting to links
  before you click them. It is always on while a container is on Tor.
- **Allow loopback** (off by default) lets a container reach your own computer
  (127.0.0.1) even while it is blocked. Some apps need this to finish a
  sign-in.
- **Retired servers.** If your server leaves Mullvad's list, you get a warning
  and a one-click move to an unused one in the same city or country. While a
  container uses Mullvad, the list is refreshed daily.
- **With no container on Mullvad**, Bulkhead asks Mullvad for nothing by
  itself: no server list, no status messages, no name lookups. The list and the
  messages load when you open the Mullvad tab while choosing an exit, or press
  `Refresh` in settings. If you chose Mullvad to check another exit, that check
  still goes to Mullvad, through that exit.
- **Notices from Mullvad.** Settings shows Mullvad's status messages about its
  servers, labelled `From Mullvad`. They load with the server list and, while a
  container is on Mullvad, once a session when you open settings. Mullvad has
  no published API for them, so they may stop appearing if its site changes.
- **Reset assignments.** Bulkhead saves which container uses which exit. If it
  can't read that list when Firefox starts, it blocks everything, since any
  container may have had an exit. `Reset assignments` clears the list and keeps
  custom exits, Tor ports and other settings. If the list is damaged while
  Firefox is running, containers keep their exits, and `Save the list again`
  saves it from memory.

## Tor

Bulkhead does not install, start or configure Tor. It points a container at
a Tor that is already listening on your computer: tor on port 9050, Tor
Browser's Tor on port 9150 while Tor Browser is open, or a port you add.

- **It is not Tor Browser.** Bulkhead routes a container through Tor and
  changes nothing else about Firefox. Protection against fingerprinting is
  whatever your Firefox already has, and Tor Browser is built so that its
  users look alike. If you need anonymity, use Tor Browser.
- **A circuit per container.** Each container on Tor connects with its own
  login, and Tor gives each login its own circuit, a path through its network.
  `New circuit` asks for another one.
- **A circuit per site** (on by default, one switch for every container on
  Tor). Each site in a Tor container gets a circuit of its own as well, as in
  Tor Browser. Sites then see different addresses, so a site that signs you
  in through another site may ask you again.
- **No country choice.** Tor picks where your traffic comes out, and changes it
  by itself. Its country setting belongs to a whole Tor process, which an
  extension can't reach. For a fixed country, use a Mullvad server.
- **Two protections stay on** while any container is on Tor.
  `Block WebRTC leaks`, because Tor can't carry calls, so a call would show
  your real or VPN address. `Block prefetching`, because Firefox could
  otherwise look up the name of a link outside Tor. If another extension or a
  company policy controls the WebRTC setting, or keeps prefetching on,
  containers on Tor are blocked until that ends.
- **Certificate status requests** (OCSP), where Firefox asks whether a site's
  certificate is still valid, are dropped while a container is on Tor, unless
  `No container` has an exit. See [Limits](#limits).
- **Onion addresses** open in a container on Tor.
- **Looking for Tor.** To see whether Tor is running, Bulkhead asks the port on
  your computer, and that request never leaves it. Tor writes a warning in its
  log each time, so Bulkhead never does this on a timer. It looks when you open
  the Tor tab while choosing an exit, when you press `Look again` or
  `Re-check`, after a connection error, and when it blocks a page because
  nothing was listening.
- **Offer Tor** is a switch in settings. Turn it off to hide Tor when you
  choose an exit. Bulkhead then never looks for it either.

## Checks

A check is a small request that shows whether an exit works. Most checks go
through the exit to a service that answers with the address it saw. Who is
asked depends on the exit.

| Exit | Who checks it | When |
|---|---|---|
| Mullvad server or the Mullvad tunnel exit | Mullvad, always | about every 10 minutes, and after errors |
| Tor port | `This computer only`, unless you choose a service | a service is asked when a container is put on that Tor, when Firefox starts, and on `Re-check` |
| Custom exit | whoever you choose when you add it | about every 10 minutes, and after errors |

Nothing is preselected for a custom exit. These are the choices:

| Check | Answered by | Bulkhead learns |
|---|---|---|
| `Tor Project` | The Tor Project, a US non-profit | the exit address, and for a Tor port whether it is a Tor exit |
| `Mullvad` | Mullvad VPN AB, Sweden | the exit address, and for a Mullvad server which server it is |
| `Reachability only` | Mozilla, served by Fastly | that traffic passes, not where it comes out |
| `wtfismyip` | operator not named, US | the exit address only |
| `ident.me` | one person, Germany | the exit address only |
| `ipify` | an open source project | the exit address only |
| `Your own URL` | a server you name | what you set: any 2xx answer, an IP address, or a JSON field |
| `Onion address` (Tor ports) | the Tor Project's onion site | that Tor is connected, and no address |
| `This computer only` (Tor ports) | whatever listens on the port | that something answers like Tor |
| `No checks` (custom exits) | nobody | only that pages fail to load, once they do |

- **This computer only**, the default for Tor, doesn't hold traffic back. A
  container is sent to Tor as soon as you choose Tor for it, and again right
  after a restart. If nothing is listening on the port, the connection fails,
  nothing goes direct, and the container reads `Blocked: Tor is not running`.
- **Any other check on a Tor port** blocks every container on that port until
  the check passes. `Tor Project` must also confirm that the address is a Tor
  exit, and a new exit can take a while to be listed. These checks never run on
  a timer or after page errors.
- **No checks** lets traffic through at once, also after a restart. Bulkhead
  only notices when pages fail. If the exit refuses the connection, or three
  different sites fail within five minutes with no page loading in between, the
  container reads `Blocked: pages failing` until you press `Try again`. Failed
  `.i2p` and `.onion` pages are not counted.
- **A service that stops answering** blocks the containers it checks as
  `Blocked: check failed`, since either the exit or the service may be at
  fault. A custom exit is blocked on the first missed answer, a Tor port after
  two. A custom exit checked by an `.i2p` or `.onion` address of yours is also
  asked a second time, if its container was open and the exit did not refuse
  the connection.
- **What the service sees.** The exit's address each time it is asked, and that
  the request came from Firefox. An `.i2p` or `.onion` site sees no IP address.
  Nothing in a check names Bulkhead. Checks to one outside service run one at a
  time, a few seconds apart. That makes it harder for the service to link your
  exits, but does not prevent it. Settings says what a choice tells that
  service before you apply it.
- **Your own URL** is an address you name, for a custom exit or a Tor port. It
  can't be on your computer. Redirects are refused, and the answer is never
  shown as a page.
  - The address starts with `https://`. An `.onion` address can also start with
    `http://`, and on a custom exit an `.i2p` address can too. A Tor port takes
    no `.i2p` address.
  - Over `https://` you choose what passes: `Any 2xx answer`, an IP address, or
    a JSON field that holds one. Over `http://` only `Any 2xx answer` is
    offered. With that rule the status decides and the rest of the answer is
    not read. The other two read up to 8 KB.
  - A pass over `http://` shows that something answered through the exit. The
    exit could have written that answer itself, so it doesn't show that the
    exit leads into I2P or Tor. An answer with no headers at all is not
    counted, because Firefox reads anything that isn't HTTP as a 200 without
    headers.
  - An ordinary address on a custom exit has 10 seconds to answer. An `.i2p` or
    `.onion` address has 40, and so has any address on a Tor port.
  - Firefox's HTTPS-Only Mode changes an `http://` address ending in `.i2p` to
    https, so the check is never sent. The container stays blocked and its
    status names the cause. Turn the mode off, or add an exception for the
    address in Firefox's settings. `.onion` addresses are left alone.
- An outside service is asked about a failing exit at most once a minute.

## Limits

### With any exit

- **Bulkhead disabled, crashed or uninstalled.** Nothing protects you then.
- **Video calls in a tab** (Meet, Jitsi, Discord) don't work while WebRTC leaks
  are blocked. Firefox has no per-container setting, so it covers every tab.
  Switch `Block WebRTC leaks` off to get them back. Sites can then find the
  address the Mullvad app exits at, the same for every container. A site you
  give your camera or microphone also sees your computer's own network
  addresses.
- **What Firefox loads outside a tab.** A website in the sidebar (Firefox's
  chatbot, another extension's panel) and a page Firefox reads in the
  background carry neither a tab nor your container, so Bulkhead can't send
  them through a container's exit. They use `No container`'s exit if you gave
  it one, and your ordinary connection if not. While any container has an
  exit, Bulkhead stops Firefox from loading pages again to make thumbnails.
- **Firefox Sync** goes the same way: through `No container`'s exit, or over
  your ordinary connection if that row has none. Bulkhead doesn't look whether
  Sync is on and doesn't warn about it. While that exit is down, Sync fails.
- **Firefox's update checks, the lists it downloads for itself and its
  telemetry** go that way too. Some of them try again without the exit when it
  fails: see [Does a dead proxy leak?](#does-a-dead-proxy-leak).
- **Passkeys shared between sites.** While any container has an exit, a passkey
  made for one site can't be used on another site of the same company, in any
  tab. A passkey used on the site it was made for works as before.
- **Download checks.** When you download a program, Firefox can ask Google
  whether the file is known to be harmful. The request names the file's
  address and the page it came from. It carries no container, so it uses
  `No container`'s exit, or your ordinary connection if that row has none.
- **Certificate status requests (OCSP).** Firefox can ask a certificate
  authority whether a site's certificate is still valid, so the authority
  learns which site you opened. Firefox sends this outside every container,
  even for a site opened on Tor. It uses `No container`'s exit, or your
  ordinary connection if that row has none. While a container is on Tor,
  Bulkhead drops the request instead of letting it use your ordinary
  connection. If Firefox is set to require an answer (`security.OCSP.require`,
  off by default), pages then show a certificate warning. Another proxy
  extension that starts after Bulkhead can still send these requests its own
  way.
- **Mozilla's own sites.** Firefox doesn't let extensions block requests to
  addons.mozilla.org and the other sites it protects. Bulkhead still sends them
  through the container's exit, even while the container is blocked. Another
  proxy extension that starts after Bulkhead can send them out without that
  exit, and Bulkhead can't see or block that. The same goes for an article that
  Reader view fetches, and for the PDF viewer's requests.
- **The first requests after an exit dies** end in a network error instead of
  the blocked page, because Bulkhead doesn't know yet that the exit is down.
  A container's requests don't fall back to a direct connection, and no other
  proxy sits behind the exit. Some of Firefox's own requests do fall back when
  the dead exit is `No container`'s: see
  [Does a dead proxy leak?](#does-a-dead-proxy-leak).
- **Firefox started by an app you excluded from the VPN** with Mullvad's split
  tunneling is outside the VPN too. This happens, for example, when Steam is
  excluded and you click a link in it while Firefox is closed. Every Mullvad
  exit stays blocked, and tabs without an exit use your real connection. Close
  Firefox and start it yourself.
- **Link previews** show an error while any container has an exit. Firefox
  fetches a preview outside the tab's container, so it would skip the exit, and
  Bulkhead cancels it.
- **DNS-over-HTTPS (DoH).** Bulkhead can't switch it off for you or prove that
  it's off. It notices within ten minutes when DoH starts answering lookups,
  and marks the setup incomplete. To notice, it looks up one name through your
  computer's resolver every ten minutes, and also when Firefox starts, when you
  change an exit or a setting, and when the lookup for a Mullvad server you
  pick fails or is refused. The name is `am.i.mullvad.net` while a container is
  on Mullvad, and otherwise `firefox.settings.services.mozilla.com`, which
  Firefox looks up by itself. If your hosts file blocks the name it uses,
  Bulkhead tries `example.org`. If that is blocked too, it can't tell and keeps
  its last answer.
- **Exits nobody checks.** With `No checks`, or Tor on `This computer only`,
  Bulkhead can't tell if the exit starts sending traffic somewhere else. On
  `This computer only`, it also doesn't notice another program that takes the
  port and answers the way Tor does.
- **Pages failing.** On a `No checks` exit, Bulkhead can't tell three broken
  sites from a dead exit. A page can also cause such failures itself, but that
  only blocks its own container and never opens anything. Failed `.i2p` and
  `.onion` pages aren't counted, since a site that is down there fails the way
  a dead exit does. So an exit you use only for such sites can stop reaching
  them and never read `Blocked: pages failing`, unless it refuses the
  connection. A check by an `.i2p` or `.onion` address of your own notices it.
- **Several containers checked by one address of yours.** Checks to one address
  run one at a time. If an `.i2p` or `.onion` address stops answering, the
  first open container it checks reads `Blocked: check failed` after about 80
  seconds, the second after about 170 and the third after about 250. Until
  then each container's traffic still goes only to its own exit.
- **What a check service can learn.** It sees the exit's address every time
  it is asked and can link those visits over time. One service asked about
  several of your exits, or about an exit and your Tor port, can tell they
  belong to the same browser.
- **WebRTC controlled by something else.** An extension installed later or a
  company policy can hold Firefox's WebRTC setting. Bulkhead can't change it
  then, and the settings page and the popup say so.
- **Strict mode off.** Some connections that Firefox opens before you load a
  page then use your ordinary connection. They come from the URL bar on a
  system page such as `about:preferences`, and from a tab another extension
  closes as it opens it. Connections labelled with a container that has an exit
  are still stopped.
- **Startup.** Bulkhead doesn't see requests Firefox makes before Bulkhead
  itself has started.
- **Other extensions' DNS lookups.** An extension that looks names up with
  `dns.resolve()` bypasses every proxy. uBlock Origin did this to see through
  renamed tracker domains (CNAME uncloaking), fixed in uBO 1.60.0. On older
  uBO, untick `Uncloak canonical names`.
- **Damaged settings you don't reset.** While the saved list of exits can't be
  read, everything is blocked until you reset it, but Bulkhead only remembers
  that while it is running. If whatever damaged the list then removes it or
  writes an empty one, and Firefox restarts, Bulkhead finds no exits and every
  container uses your ordinary connection.

### Deleted containers

- **Tabs left open when you delete a container** are blocked, also after a
  restart, if it had an exit and Bulkhead was running. Close them. Until
  Bulkhead or Firefox restarts, WebRTC leaks stay blocked as they were, and
  prefetching stays off if the container was on Tor. Removing the exit before
  you delete the container avoids the hold on WebRTC and prefetching, but tabs
  left open then use your ordinary connection. So do tabs of a deleted
  container that had no exit.
- **After you delete a container that had an exit**, passkeys shared between
  sites stay refused, also when nothing has an exit any more. That lasts for
  as long as Bulkhead keeps the deleted container blocked: until a new
  container gets its number and you choose for that one, so usually for good.
- **A row called `Deleted container`** is a deleted container whose exit is
  still in force, usually because you deleted it while Bulkhead was off. Tabs
  still open in it use that exit. Remove the exit there to block them. WebRTC
  leaks then stay blocked as they were, and prefetching stays off if it was on
  Tor, until Bulkhead or Firefox restarts.

### Reused container numbers

Firefox gives each container a number, and Bulkhead stores exits under that
number. Firefox can start counting again after Container Tabs was switched off,
or after the file that lists the containers went missing, could not be read or
was replaced by an older copy. A new container can then get the number of an
old one. If any of that happened, look over the table in Settings.

- **A new container reads `Blocked: no exit chosen`.** Its number still has an
  old container's exit stored. Choose an exit for it. To use it without one,
  restart Firefox and then press `Allow without an exit`. Until that restart
  you can change the exit you chose but not remove it, because a page of the
  old container may still be running and would use your ordinary connection
  too. The restart counts only if Bulkhead was installed and switched on before
  it. If Firefox is set to never remember history, no restart counts, so give
  the container an exit, or delete it and make another.
- **The old container comes back.** If Firefox only lost its list for a while,
  the old container is back on its own exit. If you had already chosen for the
  new one, the old one is blocked until you choose for it too.
- **Firefox's four default containers** get their numbers back each time
  Firefox starts counting again, so they keep their exits.
- **Deleting a container that reads `Blocked: no exit chosen`** keeps its tabs
  blocked until Bulkhead or Firefox restarts. The old exit stays stored, and
  after that restart tabs still open in the container use it.
- **A new container on the number of a deleted, blocked one** is blocked too,
  until you choose an exit for it in Settings or allow it without one. If
  Bulkhead saw it being made, you can allow it only after Firefox restarts.
  Bulkhead keeps up to 1,000 deleted containers blocked. It forgets them only
  if its settings are found damaged as it starts and you reset them. While one
  is blocked, Bulkhead also refuses the connections Firefox opens before a page
  loads, as it does while a container has an exit.
- **A container made while Bulkhead was off**, or before it had started, can
  get an old number without Bulkhead seeing it. It then uses the old
  container's exit and not your ordinary connection, and the two share it, so
  the old one is no longer separate. Changing it for the new one changes it for
  the old one, and removing it can leave the old one on your ordinary
  connection. Deleting the new one can cost the old one its exit, and Bulkhead
  then blocks it.
- **Two containers with the same name** can't be told apart if they get the
  same number. Bulkhead recognises a container by a scrambled mark of its name,
  and never stores the name. Your choice for one can then apply to the other:
  if you allowed one without an exit and an older copy of Firefox's file brings
  the other back, that one uses your ordinary connection.
- **Renaming a container on a used number while Bulkhead is off** blocks it
  until you choose again. If you hadn't chosen for it yet, it uses the old
  one's exit instead.
- **If Firefox gives Bulkhead no list of containers as it starts**, containers
  on a used number stay blocked until it does. While Firefox doesn't list a
  container with that number, tabs still open in it use the exit stored for it,
  if there is one.

### On Tor

- **Pages already open when a protection is lost.** If something else takes
  over the WebRTC or the prefetch setting, new requests from containers on Tor
  are blocked at once. A page that is already open stays on screen and its
  scripts keep running. If it was the WebRTC setting, a site you have allowed
  your microphone or camera can still start a call, and that call does not go
  through Tor. Bulkhead does not reload or close tabs.
- **Those settings changed by hand.** Firefox doesn't tell extensions when you
  edit a setting in `about:config`. Bulkhead reads the WebRTC setting again at
  the next page load in a Tor container and puts it back. Prefetching is
  several settings in one, and if only one of them is changed, Bulkhead can't
  see it.
- **A new circuit is not a new identity.** A site can still recognise the
  browser by the container's cookies, or by an encrypted (TLS) session Firefox
  resumes with it. With a circuit per site, a third party embedded in two sites
  sees two addresses, but can still link the two visits through such a session.
- **A circuit per site has gaps.** Firefox doesn't say which page a background
  script (a worker) or a request with no tab belongs to, so Bulkhead goes by
  the address of the script or document that made it.
  - A worker started by an embedded third party, such as a tracker, uses that
    third party's circuit on every site that embeds it. So does a beacon an
    embedded frame sends as its tab closes.
  - A page with no tab, such as one in the sidebar, uses the circuit of its own
    address.
  - A page can move the workers of its frames onto another site's circuit, by
    sending its tab to an address that never becomes a page, such as a
    download.
  - "Site" means the full host name, since extensions have no list of public
    suffixes. None of these gaps crosses containers.
- **Circuits are kept for 250 sites** in each container's tabs, and for 250
  more for requests with no tab. Past that, a site gets a new circuit on its
  next visit. So does every site after a restart.
- **Tor checks wait in line.** The checks chosen for Tor ports run one
  container at a time. A service that never answers holds the line for
  about 80 seconds for each container it checks.
- **Onion addresses outside Tor** don't load. In a container that is not on
  Tor, the name is sent to its exit to look up, and fails there.
- **A site can tell that a Tor is listening** on your computer, from any
  container, by timing a request to the port.

### With another proxy extension

- **Its first seconds.** Before a page loads, Firefox can open a connection to
  its site early (a preconnect). For up to 5 seconds after another proxy
  extension begins answering Firefox's proxy requests, usually when it starts,
  a preconnect it sends direct goes out on your ordinary connection: a DNS
  lookup and a TLS connection that name the site, with no HTTP request. A
  websocket it sends direct in that time gets as far as the DNS lookup before
  it's blocked. Anything else it sends direct in the container is blocked.
- **Why those seconds exist.** Bulkhead's request check never sees a
  preconnect, so Bulkhead has to be the last extension Firefox asks. It moves
  itself to the end every 5 seconds and on page loads in a container with an
  exit. Firefox doesn't promise this order. An extension that keeps moving
  itself to the end keeps getting those seconds, and so does one that sends
  direct a preconnect made before Bulkhead has started. One that takes more
  than 2 seconds to answer can get through at any time.
- **A request held while Bulkhead restarts.** If the extension holds a
  request back while Bulkhead restarts (an update, or being switched off and
  on), that request can leave without its container's exit.
- **Tor circuits.** An extension that starts after Bulkhead and answers with
  the same Tor port and login name can put two Tor containers, or two sites,
  on the same circuit. Firefox reports a request's proxy without its
  password, and the password is what picks the circuit, so Bulkhead can't
  see it happen.

### Does a dead proxy leak?

A container's traffic doesn't. With its exit refusing connections or silent,
nothing a page asked for arrived anywhere: pages, images, scripts, fetches,
websockets and workers, with `network.proxy.failover_direct` on and off.

Some of Firefox's own requests do. They carry no container, so they use
`No container`'s exit, or a proxy set in Firefox's own connection settings.
When that proxy fails, Firefox sends these again over your ordinary
connection:

| Firefox's own request | Goes direct past a dead proxy unless |
|---|---|
| Update checks for Firefox, add-ons and media plugins | `network.proxy.failover_direct` is `false` |
| The lists Firefox downloads for itself, such as its add-on blocklist and revoked certificates, and part of its telemetry | `network.proxy.failover_direct` and `network.proxy.allow_bypass` are both `false` |

- **A working exit is not enough for the second row.** With `No container` on
  a working exit, a request for those lists or that telemetry that failed at
  the server's end was sent again without the proxy. Only
  `network.proxy.allow_bypass = false` stopped that.
- **With both `false`**, nothing went direct past a refusing or a silent proxy.
  The lists and the update checks then wait for as long as the proxy is down.
- **Never direct, whatever the two settings:** tabs outside containers, Sync,
  Safe Browsing updates, the captive portal check and certificate status
  requests. They fail while the proxy is down.
- **Bulkhead can't read or change either setting**, and no extension is shown
  these retries. The setup card takes your word that you set them.

The fallback is how Firefox treats some of its own services (bugs
[1720221](https://bugzilla.mozilla.org/show_bug.cgi?id=1720221) and
[1732792](https://bugzilla.mozilla.org/show_bug.cgi?id=1732792)).
[Bug 1528873](https://bugzilla.mozilla.org/show_bug.cgi?id=1528873), often
quoted for it, is about something else: Firefox connects directly when an
extension answers with a proxy it can't use. No setting changes that, and
[How it works](#how-it-works) says what Bulkhead does about it.

Nothing Bulkhead promises for a container depends on the two settings. They
decide whether `No container`'s exit also holds for Firefox itself.

### A dead proxy in Firefox's own settings

Some people go further: a SOCKS5 proxy that leads nowhere in Firefox's
connection settings, so that everything outside their containers fails, and
exits for the containers in Bulkhead. This was measured on Firefox 153 ESR, 160
and 162, with the exits on `No checks`:

- **Containers keep their exits.** Everything a container's page loaded used
  that container's exit, also in a tab restored after a restart. Once the exit
  was stopped, none of it arrived anywhere.
- **With the two settings above `false`**, no TCP connection went direct. At
  their defaults the requests in the table still did, the lists from about the
  first second after a start.
- **What still leaves directly:** one name lookup that Bulkhead makes for its
  DNS-over-HTTPS check (see [Limits](#limits)), and WebRTC from tabs outside
  containers while `Block WebRTC leaks` is off or no container has an exit.
- **Keep `Proxy DNS when using SOCKS v5` ticked.** Unticked, Firefox looked up
  through your computer's resolver every name that a tab outside containers or
  one of its own services asked for.
- **What it breaks:** everything outside a container with an exit. That is
  ordinary tabs, Sync, Safe Browsing updates, certificate status requests, and
  Bulkhead's own download of Mullvad's server list and status messages. With
  the two settings `false`, Firefox and your add-ons, Bulkhead included, also
  stop updating, and the lists Firefox downloads for itself go stale.
- **It doesn't catch everything.** Firefox's background update task and the
  Windows service that can download its updates run outside the browser, so
  Bulkhead neither sees nor routes what they send.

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

- **Health is never saved.** After a restart every exit starts unchecked, which
  blocks. Only a custom exit on `No checks` and Tor on `This computer only`
  start open.
- **Nothing is routed until settings load.** The router holds every
  request until they are read, tens of milliseconds at browser start, so
  session restore can't slip out direct. If they can't be read, every
  request is sent to a proxy that doesn't exist until they can. A saved list
  of exits that isn't one counts as a failed read, never as "no exit set".
- **A request whose exit can't be used is sent to a proxy that doesn't
  exist.** That is what happens if the router can't produce a container's own
  exit, or throws. Firefox would otherwise send it direct.
- **Nothing sits behind the exit.** The proxy list ends in `null`, so a
  refused exit never falls back to a system, PAC or other extension's proxy.
  A container's request fails there. Some of Firefox's own requests are sent
  again with no proxy at all: see
  [Does a dead proxy leak?](#does-a-dead-proxy-leak).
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
- **A check counts only if it used the exit under test**, judged by the route
  Firefox reports for it. A check another proxy took blocks the container as
  `another proxy`, not as a dead exit.
- **Checks can't be forged.** A check is recognised by a single-use token
  for one exact address, and only when the request comes from Bulkhead's
  own background page with no tab. The token sits behind the `#` of the
  address, which Firefox never sends.
- **A Tor login is a fixed username and a random password**, one per container,
  and one per site with `A circuit per site` on. The site's name goes into
  nothing that is sent. Logins are never saved.
- **Mullvad proxy hosts are IP literals** (`10.124.x.x`), resolved once
  when you choose one, so your resolver never learns which container uses
  which server. A custom exit given by name is looked up by your system on
  every connection.

## Contributing

Setup, scripts and tests are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

See [SECURITY.md](SECURITY.md). The report I most want is anything that lets a
container's traffic out without its exit.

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
