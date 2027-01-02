'use strict'
/* global fmt, parts, providers, createProviderPicker, providerCards, resetCard */

;(() => {
  const { h, redraw, mark, pill, nameTag, muteBox, focusQuiet } = parts
  /** @param {string} id @returns {HTMLElement} */
  const $ = id => /** @type {HTMLElement} */ (document.getElementById(id))

  /** @type {StateSnapshot | null} */
  let snapshot = null
  /** @type {browser.contextualIdentities.ContextualIdentity[]} */
  let identities = []
  let listed = false
  let asked = 0
  /** @type {Promise<void>} */
  let latest = Promise.resolve()

  /** @returns {Promise<void>} */
  function refresh () {
    latest = load(++asked)
    return latest
  }

  /** @param {number} mine */
  async function load (mine) {
    const [st, ids] = await Promise.all([
      browser.runtime.sendMessage({ cmd: 'getState' }),
      // rejects outright when privacy.userContext.enabled is false; the page
      // still has work to do for the default and private contexts
      browser.contextualIdentities.query({}).catch(() => null)
    ])
    if (mine !== asked) return latest
    snapshot = st
    listed = Array.isArray(ids)
    identities = (ids || []).map(i => ({ ...i, name: fmt.shown(i.name) }))
    // one bad section should not blank the whole page
    for (const render of [renderReset, renderSetup, renderOffline, renderContainers, renderCards, renderLog]) {
      try {
        render()
      } catch (e) {
        console.error('bulkhead: render failed', e)
      }
    }
    const strict = /** @type {HTMLInputElement} */ ($('strict'))
    strict.checked = st.strict
    const allowLocal = /** @type {HTMLInputElement} */ ($('allow-local'))
    allowLocal.checked = st.allowLocal
    $('version').textContent = `v${st.version}`
    // assigning a server changes the WebRTC line
    renderHardening().catch(() => null)
    if (st.recheckAll || Object.values(st.containers).some(c => fmt.closingOf(c) === 'closing')) follow()
    sayClosing()
  }

  // for what is said, the table has its own
  /** @param {string} id @param {ContainerView | undefined} c */
  const statusOf = (id, c) => {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    return fmt.status(c, { now: Date.now(), port: providers.torPortOf(c, st0.torPorts), priv: id === 'firefox-private', made: st0.made.includes(id) })
  }

  // which containers were being switched when the page last looked
  /** @type {Set<string>} */
  let switching = new Set()
  function sayClosing () {
    if (!snapshot) return
    const nameOf = (/** @type {string} */ id) => (identities.find(i => i.cookieStoreId === id) || { name: contextName(id) }).name
    const now = new Set(Object.keys(snapshot.containers).filter(id => fmt.closingOf(containerOf(id)) === 'closing'))
    for (const id of switching) {
      const c = containerOf(id)
      if (now.has(id) || !c) continue
      sayTable(fmt.liveLine(nameOf(id), c, statusOf(id, c), ''))
    }
    switching = now
  }

  // while "Re-check all" runs the page asks more often, so the note beside
  // the button keeps up
  let following = 0
  function follow () {
    if (following) return
    following = window.setTimeout(() => {
      following = 0
      if (!dialog.open) refresh().catch(refreshFailed)
    }, 1000)
  }

  // Every message that can change something goes through here. A refusal for
  // damaged assignments nobody had noticed draws the page again.
  /** @param {object} msg @returns {Promise<any>} */
  async function send (msg) {
    const out = await browser.runtime.sendMessage(msg).catch(e => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
    if (out && out.damaged === true && !dialog.open) {
      await refresh().catch(refreshFailed)
      resetCard.unsaved()
    }
    return out
  }

  /** @param {string} key @returns {HTMLElement | null} */
  function inTable (key) {
    for (const el of $('overview-card').querySelectorAll('[data-k]')) {
      if (/** @type {HTMLElement} */ (el).dataset.k === key) return /** @type {HTMLElement} */ (el)
    }
    return null
  }

  // without scrolling, or the timed redraw could move the page between two presses
  /** @param {...string} keys */
  function focusTable (...keys) {
    for (const key of keys) {
      const el = inTable(key)
      if (!el) continue
      el.focus({ preventScroll: true })
      return
    }
  }

  function renderReset () {
    if (snapshot) resetCard.render(snapshot)
  }

  resetCard.init({
    mount: $('damaged-mount'),
    notices: $('notices'),
    lock: /** @type {HTMLFieldSetElement} */ ($('lock')),
    why: $('locked-why'),
    ack: /** @type {HTMLInputElement} */ ($('prefs-ack')),
    send: msg => browser.runtime.sendMessage(msg).catch(e => ({ ok: false, error: e instanceof Error ? e.message : String(e) })),
    refresh: () => refresh().catch(refreshFailed),
    after: (what) => {
      const first = [...$('container-rows').querySelectorAll('button')].find(b => (b.dataset.k || '').startsWith('ch:') && (what === 'reset') === !b.dataset.has)
        || [...$('container-rows').querySelectorAll('button')].find(b => (b.dataset.k || '').startsWith('ch:'))
      if (first) first.focus({ preventScroll: true })
    }
  })

  // -- setup gate

  let setupOpen = false

  function renderSetup () {
    if (!snapshot) return
    // DoH being observably on overrides the acknowledgement: the card stays
    // open until it is actually fixed.
    const done = snapshot.prefsAck && !snapshot.dohActive
    $('setup').classList.toggle('pending', !done)
    const body = $('setup-body')
    const ack = /** @type {HTMLInputElement} */ ($('prefs-ack'))
    ack.checked = snapshot.prefsAck
    $('setup-new').hidden = !snapshot.prefsAckOld
    $('setup-state').hidden = !done
    $('setup-toggle').hidden = !done
    body.hidden = done && !setupOpen
    $('setup-toggle').textContent = body.hidden ? 'Show' : 'Hide'

    // Only ever a warning. A quiet result is not proof DoH is off, so it
    // never claims one.
    const doh = $('doh-state')
    doh.textContent = ''
    if (snapshot.dohActive) {
      const mark = document.createElement('span')
      mark.className = 'badmark'
      mark.textContent = '✗ '
      doh.append(mark, document.createTextNode(
        'DNS-over-HTTPS is on. Firefox answered a lookup from a trusted recursive resolver, so this pref is not at 5.'
      ))
    } else {
      doh.textContent = 'No DoH seen on the last check. Firefox exposes no way to read this pref directly, so this does not confirm it is at 5.'
    }
  }

  $('setup-toggle').addEventListener('click', () => {
    setupOpen = !setupOpen
    renderSetup()
  })

  $('prefs-ack').addEventListener('change', async (e) => {
    const on = /** @type {HTMLInputElement} */ (e.target).checked
    await send({ cmd: 'ackPrefs', on })
    setupOpen = false
    await refresh()
  })

  for (const btn of document.querySelectorAll('button.copy')) {
    btn.addEventListener('click', async () => {
      const name = /** @type {HTMLElement} */ (btn).dataset.copy || ''
      await navigator.clipboard.writeText(name)
      const label = btn.textContent
      btn.textContent = 'Copied'
      setTimeout(() => {
        btn.textContent = label
      }, 1200)
    })
  }

  /** @param {string} id @returns {string} */
  function contextName (id) {
    if (id === 'firefox-default') return 'No container'
    if (id === 'firefox-private') return 'Private windows'
    return fmt.goneName(id, listed)
  }

  /** @param {string} id @returns {boolean} */
  function deleted (id) {
    return listed && id !== 'firefox-default' && id !== 'firefox-private' && !identities.some(i => i.cookieStoreId === id)
  }

  const REMOVE_BELOW = 'Remove its exit in the table below.'

  // -- offline warnings

  // The probe decides this, not the list: a server can drop off the list
  // and keep answering.
  /** @param {ContainerView | undefined} c @param {boolean} listed @returns {string} */
  function trafficNote (c, listed) {
    const health = c && c.health
    if (c && c.gate.open) return 'It still answers, so traffic is flowing for now.'
    if (health === 'unknown') return 'Its traffic is blocked while the check runs.'
    if (health === 'misrouted') return 'Its traffic is blocked: it came out at the wrong server.'
    if (health === 'taken') return 'Its traffic is blocked: another proxy took its check.'
    return listed ? 'Its traffic stays blocked until you move it.' : 'It is not answering, so its traffic is blocked.'
  }

  function renderOffline () {
    redraw($('offline-banner'), offlineBanners())
  }

  function offlineBanners () {
    /** @type {HTMLElement[]} */
    const box = []
    if (!snapshot) return box

    // Without the private-windows grant the listeners never fire there, so
    // an assignment would be a promise the extension cannot keep. Say so
    // where the user is already looking at their contexts.
    if (!snapshot.privateAllowed && snapshot.containers['firefox-private']) {
      const b = document.createElement('div')
      b.className = 'banner warn'
      b.textContent = 'Private windows have an exit set, but Bulkhead is not allowed to run in them, so they are browsing unprotected. Open about:addons → Bulkhead → Details and turn on "Run in Private Windows".'
      box.push(b)
    }

    // A server Mullvad renamed reads as "wrong exit" to the probe, which is
    // alarming and not what happened. Say which it is, and let the user
    // accept the new name -- never accept it for them.
    for (const [id, host] of Object.entries(snapshot.renamed || {})) {
      const c = snapshot.containers[id]
      if (!c || c.health !== 'misrouted') continue
      if (id === 'firefox-private' && !snapshot.privateAllowed) continue
      const ident = identities.find(i => i.cookieStoreId === id)
      const who = ident ? ident.name : contextName(id)
      const b = document.createElement('div')
      b.className = 'banner warn'
      // two containers can share a name, and their banners must not compare equal
      b.dataset.for = id
      const p = document.createElement('div')
      p.textContent = deleted(id)
        ? `A deleted container is still set to use ${c.host}, ${host ? `which Mullvad appears to have renamed to ${host}` : 'and its traffic came out at a different server'}. ${REMOVE_BELOW}`
        : host
          ? `Mullvad appears to have renamed ${c.host} to ${host}. Traffic for “${who}” is blocked until you confirm, because a different server name is also what a real misroute looks like.`
          : `“${who}” is blocked: traffic came out at a different server than ${c.host}. Its server may have been retired. Pick another to carry on.`
      b.append(p)
      if (deleted(id)) {
        box.push(b)
        continue
      }
      const row = document.createElement('div')
      row.className = 'row'
      if (host) {
        const accept = document.createElement('button')
        accept.textContent = `Move to ${host}`
        accept.dataset.press = 'acts'
        accept.addEventListener('click', async () => {
          accept.disabled = true
          const out = await parts.giveExit({ entry: containerOf(id), id, host, name: who, send })
          await refresh()
          if (out && out.code === 'tell') openPicker(id)
        })
        row.append(accept)
      }
      const pick = document.createElement('button')
      pick.className = 'quiet'
      pick.textContent = 'Choose another…'
      pick.addEventListener('click', () => openPicker(id))
      row.append(pick)
      b.append(row)
      box.push(b)
    }

    for (const o of snapshot.relays.offline) {
      if (o.cookieStoreId === 'firefox-private' && !snapshot.privateAllowed) continue
      const ident = identities.find(i => i.cookieStoreId === o.cookieStoreId)
      const who = ident ? ident.name : contextName(o.cookieStoreId)
      const c = snapshot.containers[o.cookieStoreId]
      const banner = document.createElement('div')
      banner.className = `banner ${c && c.gate.open ? 'warn' : 'danger'}`
      banner.dataset.for = o.cookieStoreId
      const p = document.createElement('div')
      const b = document.createElement('strong')
      b.textContent = o.host
      const gone = deleted(o.cookieStoreId)
      const whose = gone ? 'a deleted container' : `“${who}”`
      p.append(b, document.createTextNode((o.listed
        ? `: Mullvad has taken the server set for ${whose} out of service. `
        : `: the server set for ${whose} has left Mullvad's server list. `) + (gone ? REMOVE_BELOW : trafficNote(c, o.listed))))
      banner.append(p)
      if (gone) {
        box.push(banner)
        continue
      }

      const row = document.createElement('div')
      row.className = 'row'
      const pick = document.createElement('button')
      pick.textContent = 'Choose another…'
      pick.addEventListener('click', () => openPicker(o.cookieStoreId))
      if (o.alternative) {
        const move = document.createElement('button')
        move.textContent = `Move to ${o.alternative.host} (${o.alternative.city})`
        move.dataset.press = 'acts'
        move.addEventListener('click', async () => {
          move.disabled = true
          const out = await parts.giveExit({ entry: containerOf(o.cookieStoreId), id: o.cookieStoreId, host: o.alternative?.host, name: who, send })
          await refresh()
          if (out && out.code === 'tell') openPicker(o.cookieStoreId)
        })
        const free = document.createElement('span')
        free.className = 'sub'
        free.id = `free-${o.cookieStoreId}`
        free.textContent = 'nothing else uses it'
        move.setAttribute('aria-describedby', free.id)
        const pair = document.createElement('span')
        pair.className = 'row'
        pair.append(move, free)
        pick.className = 'quiet'
        row.append(pair, pick)
      } else {
        // the suggestion never shares an exit, so there may be none; the
        // picker is then the only way out
        p.append(document.createTextNode(' No free server nearby to move it to.'))
        row.append(pick)
      }
      banner.append(row)
      box.push(banner)
    }
    return box
  }

  // -- containers table

  /** @type {Record<string, string>} */
  const PROVIDER = { mullvad: 'Mullvad', tor: 'Tor', custom: 'Custom' }
  const CIRCUITS_SAID_MS = 12000
  // the table is rebuilt whole every few seconds, so what is open in it is kept here
  const ui = {
    stopAsk: '',
    stopMute: false,
    allowAsk: '',
    // the row as it read when the question was asked
    asked: { gone: false, name: '', host: '' },
    // a closed container has no row, so its id is kept in of
    failed: { id: '', text: '', of: '', at: '' },
    told: { id: '', text: '', at: '' },
    askedAt: 0,
    legend: false,
    /** @type {Record<string, boolean>} */
    busy: {},
    /** @type {Record<string, number>} */
    circ: {}
  }

  /** @param {string} id @returns {ContainerView | undefined} */
  function containerOf (id) {
    return snapshot && Object.hasOwn(snapshot.containers, id) ? snapshot.containers[id] : undefined
  }

  /** @param {string} id */
  const isDirect = id => fmt.onDirect(containerOf(id))

  /** @param {string} id @returns {string} what the row is set to */
  function setOn (id) {
    const c = containerOf(id)
    return c ? c.host : snapshot && snapshot.closed.includes(id) ? 'closed' : 'none'
  }

  function clearFailed () {
    ui.failed = { id: '', text: '', of: '', at: '' }
    sayTable('')
  }

  /** @param {string} text */
  function sayTable (text) {
    const said = $('table-said')
    if (said.textContent !== text) said.textContent = text
  }

  // always a mark and a word, since the mark alone says nothing to a screen reader
  /** @param {ContainerView} c @param {TorPortView | undefined} port @returns {HTMLElement} */
  function exitCell (c, port) {
    const p = c.provider
    /** @type {string} */
    let place
    /** @type {string} */
    let addr
    let yours = ''
    if (port) {
      place = fmt.torName(c)
      addr = `port ${c.port}`
      if (port.user && port.label && port.label !== `port ${port.port}`) yours = `your label: ${port.label}`
    } else if (p === 'custom') {
      place = c.label || 'Custom exit'
      addr = `${c.ip}:${c.port}`
    } else if (p === 'mullvad') {
      const tunnel = c.host === 'mullvad-direct'
      place = tunnel ? 'Mullvad tunnel exit' : c.city
      addr = tunnel ? c.ip : c.host
    } else {
      // a provider nobody knows is not drawn as a Mullvad server
      return h('td', { text: fmt.DAMAGE.exit })
    }
    const src = p === 'mullvad' ? fmt.flagSrc(c.cc) : ''
    return h('td', null, h('div', { class: 'exitcell' }, mark(p),
      h('span', { class: 'place' }, src ? h('img', { class: 'flag', src, alt: '' }) : null, place,
        h('span', { class: p === 'custom' ? 'hostname wraps' : 'hostname' }, h('span', { class: 'prov', text: PROVIDER[p] }), ' · ', h('span', { class: port ? '' : 'mono', text: addr })),
        yours ? h('span', { class: 'hostname yours', text: yours }) : null)))
  }

  /** @param {string} id @param {string} who @param {ContainerView | undefined} c @param {TorPortView | undefined} port @param {boolean} locked @returns {HTMLElement} */
  function checksCell (id, who, c, port, locked) {
    if (!c) return h('td', { class: 'checkscell' }, h('span', { ariaHidden: 'true', text: '—' }), h('span', { class: 'visually-hidden', text: isDirect(id) ? 'No checks, Force direct is on' : 'No checks, no exit is set' }))
    const ck = fmt.checksCell(c, port)
    let at = ''
    let name = ''
    let shared = ''
    if (port && port.id) {
      at = `checks:tor:${port.id}`
      name = `Change check for ${fmt.torName(c)} on port ${c.port}, used by ${who}`
      shared = 'Every container on this Tor shares its check.'
    } else if (c.provider === 'custom' && snapshot && snapshot.customExits.some(e => `custom:${e.id}` === c.host)) {
      at = `checks:${c.host}`
      name = `Change check for ${fmt.exitName(c)}, used by ${who}`
      shared = 'Every container on this exit shares its check.'
    }
    return h('td', { class: 'checkscell' },
      ck.fixed
        ? h('span', { class: 'who fixed' }, h('span', { ariaHidden: 'true', title: fmt.MULLVAD_FIXED, text: ck.who }), h('span', { class: 'visually-hidden', text: fmt.MULLVAD_FIXED }))
        : h('span', { class: ck.warn ? 'who warnword' : 'who', text: ck.who }),
      ck.when ? h('span', { class: 'sub', text: ck.when }) : null,
      // dataAt, since the words can stay the same while the target changes
      at && !locked ? h('button', { type: 'button', class: 'linkbtn', dataK: `ck:${id}`, dataAt: at, ariaLabel: name, title: shared, text: 'Change check', onclick: () => providerCards.land(at) }) : null)
  }

  /** @param {string} id @param {boolean} mute @param {{ gone: boolean, name: string, host: string }} row as the page showed it */
  async function stop (id, mute, row) {
    ui.failed = { id: '', text: '', of: '', at: '' }
    const out = await send({ cmd: 'unassign', cookieStoreId: id, ...row })
    if (!out || !out.ok) return refused(id, 'remove', out)
    if (mute) await send({ cmd: 'setFlag', name: 'cookieNoteOff', on: true })
    ui.stopAsk = ''
    ui.stopMute = false
    await refresh()
    focusTable(`ch:${id}`, 'ch:firefox-default')
  }

  /** @param {string} id @param {string} name */
  async function directOff (id, name) {
    ui.failed = { id: '', text: '', of: '', at: '' }
    const out = await send({ cmd: 'unassign', cookieStoreId: id, name, gone: false, host: 'direct' })
    if (!out || !out.ok) return refused(id, 'undirect', out)
    await refresh()
    focusTable(`ch:${id}`, 'ch:firefox-default')
    sayTable(fmt.DIRECT.saidOff(name, ''))
  }

  /** @param {string} id @param {boolean} mute @param {string} name as the page showed it */
  async function allow (id, mute, name) {
    ui.failed = { id: '', text: '', of: '', at: '' }
    const out = await send({ cmd: 'allowBare', cookieStoreId: id, name })
    if (out && out.code === 'gone') {
      ui.allowAsk = ''
      await refresh()
      // the row still reads blocked, so say why
      if (!snapshot || !snapshot.closed.includes(id) || !identities.some(i => i.cookieStoreId === id)) return
    }
    if (!out || !out.ok) return refused(id, 'allow', out)
    if (mute) await send({ cmd: 'setFlag', name: 'cookieNoteOff', on: true })
    ui.allowAsk = ''
    ui.stopMute = false
    await refresh()
    focusTable(`ch:${id}`, 'ch:firefox-default')
  }

  /** @param {string} id @param {'remove' | 'allow' | 'undirect'} what @param {any} out */
  async function refused (id, what, out) {
    if (out && out.damaged === true) return
    ui.failed = { id, text: fmt.failed(what, out), of: '', at: '' }
    ui.stopAsk = ''
    ui.allowAsk = ''
    await refresh()
    if (ui.failed.id === id) ui.failed.at = setOn(id)
    // closed, but the write failed, and it has no row to say so
    if (what === 'remove' && !ui.failed.id && !(out && out.code) && snapshot && snapshot.unsaved.includes(id)) {
      ui.failed = { id: '', text: fmt.UNSAVED, of: id, at: '' }
      renderContainers()
    }
    sayTable(ui.failed.text)
    if (what === 'remove') focusTable(`ch:${id}`, `re:${id}`, `ck:${id}`, 'ch:firefox-default')
    else focusTable(`${what === 'undirect' ? 'dx' : 'al'}:${id}`, `ch:${id}`)
  }

  /** @param {string} id @param {string} who */
  async function newCircuits (id, who) {
    sayTable('')
    const out = await send({ cmd: 'newCircuit', cookieStoreId: id })
    if (out && out.ok) {
      const at = Date.now()
      ui.circ[id] = at
      window.setTimeout(() => {
        if (ui.circ[id] !== at) return
        delete ui.circ[id]
        renderContainers()
      }, CIRCUITS_SAID_MS)
    }
    await refresh()
    if (out && out.ok && snapshot) sayTable(fmt.circuitsAsked(who, snapshot.torPerSite))
  }

  function renderContainers () {
    if (!snapshot) return
    const st0 = snapshot
    const tbody = $('container-rows')
    const active = /** @type {HTMLElement | null} */ (document.activeElement)
    const keep = active && $('overview-card').contains(active) ? active.dataset.k || '' : ''
    $('no-containers').hidden = identities.length > 0
    const unknown = st0.damagedSince === 'start'
    // "Follow Firefox" would be said of exits that are only not read yet
    const starting = !st0.ready && !unknown
    const blind = unknown || starting
    const locked = Boolean(st0.damaged) || starting
    const asking = ui.stopAsk || ui.allowAsk

    // the two built-in contexts first: the default one covers every tab
    // outside a container plus the extension's own requests, and private
    // windows are the one place traffic would otherwise always go direct
    const rows = fmt.tableRows(identities, st0.containers, listed, st0.closed)
    const offers = (/** @type {{ cookieStoreId: string, held?: boolean, gone?: boolean }} */ r) => fmt.rowOffers({ set: Boolean(containerOf(r.cookieStoreId)), held: r.held === true, gone: r.gone === true, made: st0.made.includes(r.cookieStoreId) })
    if (ui.stopAsk && !rows.some(r => r.cookieStoreId === ui.stopAsk && offers(r).remove)) ui.stopAsk = ''
    if (ui.allowAsk && !rows.some(r => r.cookieStoreId === ui.allowAsk && offers(r).allow)) ui.allowAsk = ''
    const about = rows.find(r => r.cookieStoreId === (ui.stopAsk || ui.allowAsk))
    if (about && (about.name !== ui.asked.name || (about.gone === true) !== ui.asked.gone || fmt.otherExit(ui.asked.host, containerOf(about.cookieStoreId)?.host))) ui.stopAsk = ui.allowAsk = ''
    if (ui.failed.id && (!rows.some(r => r.cookieStoreId === ui.failed.id) || (ui.failed.at && ui.failed.at !== setOn(ui.failed.id)))) clearFailed()
    let primaryUsed = false
    /** @type {HTMLElement[]} */
    const out = []
    for (const ident of rows) {
      const id = ident.cookieStoreId
      const who = ident.name
      const entry = blind ? undefined : containerOf(id)
      const straight = fmt.onDirect(entry)
      const c = straight ? undefined : entry
      const isPrivate = id === 'firefox-private'
      const shut = isPrivate && !st0.privateAllowed
      const port = providers.torPortOf(c, st0.torPorts)
      const tr = h('tr')

      // the container's own colour, drawn as a tab-style bar rather than a
      // circle: a small green dot beside a red health pill reads as a status
      // light and contradicts it
      const swatch = h('span', { class: `swatch${ident.colorCode ? '' : ' builtin'}` })
      if (ident.colorCode) swatch.style.background = ident.colorCode
      tr.append(h('td', null, h('div', { class: 'row' }, swatch, h('span', { text: who }), nameTag(id, who))))

      // do not wipe an assignment the user made; the status cell covers it
      if (shut && !c) tr.append(h('td', { text: '—' }))
      else if (unknown) tr.append(h('td', { text: fmt.DAMAGE.exit }))
      else if (starting) tr.append(h('td', { text: '—' }))
      else if (straight) tr.append(h('td', null, h('div', { class: 'exitcell' }, h('span', { class: 'pmark direct on' }, parts.glyph('direct')), h('span', { class: 'place' }, fmt.DIRECT.name, h('span', { class: 'hostname', text: fmt.DIRECT.cell })))))
      else tr.append(c ? exitCell(c, port) : h('td', { text: fmt.noExitName(id, st0) }))
      tr.append(blind ? h('td', { class: 'checkscell', text: '—' }) : checksCell(id, who, c, port, locked))

      // the exit checks out, but another proxy tried to take a tab's route
      const reroute = entry && !shut && entry.gate.open && Object.hasOwn(st0.rerouted || {}, id) ? st0.rerouted[id] : undefined
      // An exit stored for windows Bulkhead may not run in can pass its
      // check and still carries none of their traffic.
      const st = shut && entry
        ? { ...fmt.status(undefined, { now: Date.now() }), look: 'down' }
        : fmt.status(entry, { now: Date.now(), takeover: reroute, port, priv: isPrivate, made: st0.made.includes(id), perSite: st0.torPerSite })
      const early = unknown ? { look: 'down', pill: fmt.DAMAGE.pill } : { look: 'unknown', pill: fmt.STARTING.pill }
      const held = ident.held === true && !blind
      const statusCell = h('td', null, blind && !shut ? pill(early) : held ? pill({ look: 'down', pill: fmt.HELD.pill }) : pill(st))
      const may = offers(ident)
      const waits = held && !may.allow
      if (held) statusCell.append(h('span', { class: 'sub', text: `${fmt.heldWords(st0.was[id] || [], st0.heldDirect.includes(id))}${waits ? ` ${fmt.HELD.restart}` : ''}` }))
      const other = reroute ? `Turn off the other proxy, then reload the affected tab. ${reroute.via ? `Another proxy (${reroute.via}) tried to take its traffic.` : 'Another proxy setting tried to send its traffic direct.'}` : ''
      if (straight && reroute) statusCell.append(h('span', { class: 'sub', text: [`${other} ${fmt.DIRECT.tooTaken}`, fmt.timeAgo(reroute.at, Date.now())].filter(Boolean).join(' · ') }))
      if (straight && !shut && !may.remove) statusCell.append(h('span', { class: 'sub', text: fmt.DIRECT.made }))
      if (c && !shut) {
        statusCell.append(h('span', { class: 'sub', text: reroute
          ? [
              `${other} The exit is fine.`,
              fmt.timeAgo(reroute.at, Date.now())
            ].filter(Boolean).join(' · ')
          : [st.short && `${st.short} ${fmt.closingMore(c)}`.trim(), st.line].filter(Boolean).join(' · ') }))
        if (st.raw) statusCell.append(h('code', { class: 'sub', text: st.raw }))
        if (!may.remove) statusCell.append(h('span', { class: 'sub', text: fmt.MADE.line }))
      }
      if (shut) statusCell.append(h('span', { class: 'sub', text: 'Firefox hides private windows from extensions until you allow it.' }))
      tr.append(statusCell)

      const actions = h('div', { class: 'row rowacts' })
      if (c) {
        const fixed = !may.remove
        if (fmt.canRetry(c) && (!(c.provider === 'custom' && c.check === 'off') || st.retry)) {
          const word = st.retry || 'Re-check'
          // busy and still focusable, since disabled would drop the focus to the page
          actions.append(h('button', { type: 'button', dataK: `re:${id}`, ariaLabel: `${word} ${who}`, ariaDisabled: ui.busy[id] ? 'true' : null, text: word, onclick: async () => {
            if (ui.busy[id]) return
            ui.busy[id] = true
            renderContainers()
            await send({ cmd: 'probe', cookieStoreId: id })
            delete ui.busy[id]
            await refresh()
          } }))
        }
        if (!locked && may.choose) actions.append(h('button', { type: 'button', dataK: `ch:${id}`, dataHas: '1', ariaLabel: `Change exit for ${who}`, text: 'Change exit', onclick: () => openPicker(id) }))
        if (port && port.found !== false) {
          const words = fmt.circuitWords({ perSite: st0.torPerSite, scope: 'all', name: who, now: Date.now() })
          actions.append(h('button', { type: 'button', class: 'quiet', dataK: `nc:${id}`, ariaLabel: words.name, title: words.tip, text: words.button, onclick: () => newCircuits(id, who) }))
        }
        if (!locked) {
          actions.append(h('button', {
            type: 'button',
            class: ui.stopAsk === id ? 'quiet danger away' : 'quiet danger',
            dataK: `st:${id}`,
            dataPress: 'takes',
            ariaLabel: `${fmt.REMOVE} for ${who}`,
            ariaDisabled: fixed ? 'true' : null,
            ariaExpanded: fixed || st0.cookieNoteOff ? null : String(ui.stopAsk === id),
            title: fixed ? null : ident.gone ? fmt.GONE.stopTip : fmt.STOP_TIP,
            text: fmt.REMOVE,
            onclick: (/** @type {MouseEvent} */ e) => {
              if (fixed) return
              if (snapshot && snapshot.cookieNoteOff) return stop(id, false, { gone: ident.gone === true, name: who, host: c.host })
              ui.stopAsk = id
              ui.stopMute = false
              ui.allowAsk = ''
              ui.asked = { gone: ident.gone === true, name: who, host: c.host }
              ui.failed = { id: '', text: '', of: '', at: '' }
              ui.askedAt = performance.now()
              renderContainers()
              focusQuiet(() => inTable('leave-stay'), e.detail > 0)
            }
          }))
        }
      }
      if (shut) {
        // extensions cannot open about:addons, so hand over the address
        const copy = h('button', { type: 'button', dataK: 'copy-addons', text: 'Copy about:addons', onclick: async () => {
          await navigator.clipboard.writeText('about:addons')
          copy.textContent = 'Copied. Paste in a new tab'
          setTimeout(() => {
            copy.textContent = 'Copy about:addons'
          }, 4000)
        } })
        actions.append(copy)
      } else if (!c && !locked) {
        // one primary action per page, and not while the setup gate is open
        const ready = st0.prefsAck && !st0.dohActive
        actions.append(h('button', { type: 'button', class: ready && !primaryUsed && !straight ? 'primary' : '', dataK: `ch:${id}`, ariaLabel: `Choose exit for ${who}`, text: 'Choose exit…', onclick: () => openPicker(id) }))
        if (ready && !straight) primaryUsed = true
        if (straight) actions.append(h('button', { type: 'button', class: 'quiet', dataK: `dx:${id}`, dataPress: 'takes', title: may.remove ? fmt.DIRECT.offTip : null, ariaLabel: `${fmt.DIRECT.off} for ${who}`, ariaDisabled: may.remove ? null : 'true', text: fmt.DIRECT.off, onclick: () => {
          if (may.remove) directOff(id, who)
        } }))
        if (held && may.allow) {
          actions.append(h('button', {
            type: 'button',
            class: 'quiet danger',
            dataK: `al:${id}`,
            dataPress: 'takes',
            ariaLabel: fmt.allowWords(who).name,
            ariaExpanded: st0.cookieNoteOff ? null : String(ui.allowAsk === id),
            title: fmt.STOP_TIP,
            text: fmt.HELD.allow,
            onclick: (/** @type {MouseEvent} */ e) => {
              if (snapshot && snapshot.cookieNoteOff) return allow(id, false, who)
              ui.allowAsk = ui.allowAsk === id ? '' : id
              ui.stopAsk = ''
              ui.stopMute = false
              ui.asked = { gone: false, name: who, host: '' }
              ui.failed = { id: '', text: '', of: '', at: '' }
              ui.askedAt = performance.now()
              renderContainers()
              if (ui.allowAsk) focusQuiet(() => inTable('allow-stay'), e.detail > 0)
              else focusTable(`al:${id}`)
            }
          }))
        }
      }
      tr.append(h('td', null, actions))
      out.push(tr)

      if (c && port && Object.hasOwn(ui.circ, id)) {
        out.push(h('tr', { class: 'askrow' }, h('td', { colSpan: 5 }, h('span', { class: 'sub', text: fmt.circuitsAsked(who, st0.torPerSite) }))))
      }
      if (ui.failed.id === id) {
        out.push(h('tr', { class: 'askrow', dataFor: id }, h('td', { colSpan: 5 }, h('div', { class: 'banner danger', text: ui.failed.text }))))
      }
      if (ui.told.id === id && fmt.toldOf(ui.told, c)) {
        out.push(h('tr', { class: 'askrow', dataFor: id }, h('td', { colSpan: 5 }, h('div', { class: 'banner warn', text: ui.told.text }))))
      }
      if (held && !locked && ui.allowAsk === id) {
        const w = fmt.allowWords(who)
        out.push(h('tr', { class: 'askrow', dataFor: id }, h('td', { colSpan: 5 }, h('div', { class: 'banner warn', role: 'group', ariaLabel: w.group },
          h('span', { class: 'grow', text: w.text }),
          muteBox('allow-mute-row', ui.stopMute, (on) => {
            ui.stopMute = on
          }, fmt.MUTE),
          h('button', { type: 'button', class: 'danger', dataK: 'allow-go', dataPress: 'takes', ariaLabel: w.name, text: w.go, onclick: (/** @type {MouseEvent} */ e) => {
            if (!fmt.bounced(e.detail, ui.askedAt, performance.now())) allow(id, ui.stopMute, ui.asked.name)
          } }),
          h('button', { type: 'button', class: 'quiet', dataK: 'allow-stay', text: w.stay, onclick: () => {
            ui.allowAsk = ''
            ui.stopMute = false
            renderContainers()
            focusTable(`al:${id}`)
          } })))))
      }
      if (c && !locked && ui.stopAsk === id) {
        const w = fmt.stopWords(id, who, c, false, ident.gone === true)
        out.push(h('tr', { class: 'askrow', dataFor: id }, h('td', { colSpan: 5 }, h('div', { class: 'banner warn', role: 'group', ariaLabel: w.group },
          h('span', { class: 'grow', text: w.text }),
          ident.gone
            ? null
            : muteBox('leave-mute-row', ui.stopMute, (on) => {
                ui.stopMute = on
              }, fmt.MUTE),
          h('button', { type: 'button', class: 'danger', dataK: 'leave-go', dataPress: 'takes', ariaLabel: w.name, text: w.go, onclick: (/** @type {MouseEvent} */ e) => {
            if (!fmt.bounced(e.detail, ui.askedAt, performance.now())) stop(id, ui.stopMute, ui.asked)
          } }),
          h('button', { type: 'button', class: 'quiet', dataK: 'leave-stay', text: w.stay, onclick: () => {
            ui.stopAsk = ''
            ui.stopMute = false
            renderContainers()
            focusTable(`ch:${id}`, `re:${id}`, `ck:${id}`, 'ch:firefox-default')
          } })))))
      }
    }
    if (st0.unsaved.includes(ui.failed.of)) out.push(h('tr', { class: 'askrow' }, h('td', { colSpan: 5 }, h('div', { class: 'banner danger', text: ui.failed.text }))))
    redraw(tbody, out)

    const legend = h('details', { class: 'legend', open: ui.legend, ontoggle: (/** @type {Event} */ e) => {
      const box = /** @type {HTMLDetailsElement} */ (e.target)
      if (box.isConnected) ui.legend = box.open
    } },
    h('summary', { class: 'sub', dataK: 'legend', text: 'What the status words mean' }),
    h('dl', { class: 'sub' }, fmt.LEGEND.filter(e => st0.torEnabled || !e.tor).map(e => [h('dt', null, pill({ look: e.look, pill: e.pill })), h('dd', { text: e.text })])))
    const foot = $('overview-foot')
    // left where it is while nothing in it changed, focus and all
    if (!foot.firstElementChild || !foot.firstElementChild.isEqualNode(legend)) foot.replaceChildren(legend)

    const job = st0.recheckAll
    const all = $('recheck-all')
    const note = job && job.i > 0
      ? `Checking ${(rows.find(r => r.cookieStoreId === job.id) || { name: contextName(job.id) }).name}, ${job.i} of ${job.n}`
      : 'checks run one at a time'
    if ($('recheck-note').textContent !== note) $('recheck-note').textContent = note
    $('recheck-note').hidden = blind
    all.hidden = blind
    if (job) all.setAttribute('aria-disabled', 'true')
    else all.removeAttribute('aria-disabled')

    const down = fmt.mullvadAllDown(st0.containers) ? fmt.ALL_MULLVAD_DOWN : ''
    const wait = starting ? [fmt.STARTING.text, st0.hydrateError ? fmt.STARTING.failed(st0.hydrateError) : ''].filter(Boolean).join(' ') : ''
    const banner = $('mullvad-down')
    if (banner.textContent !== (wait || down)) {
      banner.replaceChildren(...(wait ? [h('div', { class: 'banner warn', text: wait })] : down ? [h('div', { class: 'banner danger' }, h('strong', { text: down }))] : []))
    }

    if (keep && !$('overview-card').contains(document.activeElement)) {
      // a question that closed by itself puts the focus where "Keep it" would
      const closed = asking && /^(leave|allow)-/.test(keep)
      focusTable(keep, ...(keep.startsWith('re:') ? [`ch:${keep.slice(3)}`] : closed ? [`ch:${asking}`, `re:${asking}`, `ck:${asking}`, 'ch:firefox-default'] : []))
    }
  }

  $('recheck-all').addEventListener('click', () => {
    if (!snapshot || snapshot.recheckAll) return
    send({ cmd: 'probeAll' }).then(() => refresh()).catch(refreshFailed)
    refresh().catch(refreshFailed)
  })

  // -- picker dialog

  const dialog = /** @type {HTMLDialogElement} */ ($('picker-dialog'))
  /** @type {{ el: HTMLElement, open(): void, update(): void, close(): void } | null} */
  let picker = null
  let pickingFor = ''
  let landAt = ''
  $('picker-close').addEventListener('click', () => dialog.close())
  // what the dialog changed is drawn now, without waiting for the timer
  dialog.addEventListener('close', async () => {
    parts.uncovered()
    if (picker) picker.close()
    picker = null
    $('picker-mount').textContent = ''
    $('picker-said').textContent = ''
    const id = pickingFor
    const at = landAt
    pickingFor = ''
    landAt = ''
    await refresh().catch(refreshFailed)
    if (at) providerCards.land(at)
    else if (id && (document.activeElement === document.body || !document.activeElement)) focusTable(`ch:${id}`)
  })

  /** @param {string} cookieStoreId */
  function openPicker (cookieStoreId) {
    if (!snapshot || snapshot.damaged) return
    const ident = identities.find(i => i.cookieStoreId === cookieStoreId)
    if (picker) picker.close()
    pickingFor = cookieStoreId
    const before = setOn(cookieStoreId)
    const made = createProviderPicker({
      where: 'dialog',
      store: cookieStoreId,
      name: ident ? ident.name : contextName(cookieStoreId),
      snapshot: () => /** @type {StateSnapshot} */ (snapshot),
      loadRelays: () => browser.runtime.sendMessage({ cmd: 'getRelays' }),
      send,
      refresh: () => refresh().catch(refreshFailed),
      webrtcOn: () => hardening ? hardening.webRTC.on === true : undefined,
      head: (title, now) => {
        $('picker-title').textContent = title
        $('picker-now').textContent = now
      },
      say: (text) => {
        if ($('picker-said').textContent !== text) $('picker-said').textContent = text
      },
      done: (note) => {
        if (ui.failed.id === cookieStoreId) clearFailed()
        ui.told = { id: cookieStoreId, text: note || '', at: '' }
        dialog.close()
        refresh().then(() => {
          const now = containerOf(cookieStoreId)
          const who = ident ? ident.name : contextName(cookieStoreId)
          if (setOn(cookieStoreId) === before) return
          if (fmt.closingOf(now) === 'closing') sayTable([fmt.closingSaid(who, /** @type {ContainerView} */ (now), statusOf(cookieStoreId, now).short), note].filter(Boolean).join(' '))
          else if (note) sayTable(note)
          else if (fmt.onDirect(now)) sayTable(fmt.DIRECT.saidOn(who))
          else if (before === 'direct') sayTable(fmt.DIRECT.saidOff(who, now ? fmt.exitName(now) : ''))
          else if (!now) sayTable(fmt.DIRECT.saidNone(who))
        }).catch(refreshFailed)
      },
      close: () => dialog.close(),
      toSettings: (at) => {
        landAt = at
        dialog.close()
      }
    })
    picker = made
    $('picker-mount').replaceChildren(made.el)
    dialog.showModal()
    made.open()
  }

  // -- protection

  $('strict').addEventListener('change', async (e) => {
    const on = /** @type {HTMLInputElement} */ (e.target).checked
    await send({ cmd: 'setStrict', on })
  })

  $('allow-local').addEventListener('change', async (e) => {
    const on = /** @type {HTMLInputElement} */ (e.target).checked
    await send({ cmd: 'setAllowLocal', on })
  })

  let hardeningShown = ''
  /** @type {any} */
  let hardening = null
  // clicks on the two switches still being applied
  let hardeningBusy = 0
  const STATE_MARKS = { warn: '! ', bad: '✗ ', off: '' }
  /** @type {Record<string, string>} */
  const stateShown = {}

  async function renderHardening () {
    drawHardening(await browser.runtime.sendMessage({ cmd: 'getHardening' }))
  }

  // Only shown when something is off. It's a live region, so it isn't
  // rewritten with the same text.
  /** @param {string} id @param {string} title @param {{ kind: 'warn' | 'bad' | 'off', text: string } | null} s */
  function drawState (id, title, s) {
    const shown = s ? s.kind + s.text : ''
    if (stateShown[id] === shown) return
    stateShown[id] = shown
    const line = $(id)
    line.hidden = !s
    line.textContent = ''
    if (!s) return
    const mark = document.createElement('span')
    mark.className = `${s.kind}mark`
    mark.setAttribute('aria-hidden', 'true')
    mark.textContent = STATE_MARKS[s.kind]
    // screen readers get this line alone, so name the switch
    const subject = document.createElement('span')
    subject.className = 'visually-hidden'
    subject.textContent = `${title}: `
    line.append(mark, subject, document.createTextNode(s.text))
  }

  // the background holds the settings and refuses a switch that goes off,
  // and this only shows it
  /** @param {string} id @param {HTMLInputElement} box @param {string} describedBy @param {'webrtc' | 'prefetch'} which @param {boolean} held @param {{ names: string[], stored: boolean, gone: boolean }} by */
  function drawLock (id, box, describedBy, which, held, by) {
    const line = $(id)
    line.hidden = !held
    line.textContent = ''
    box.setAttribute('aria-describedby', held ? `${id} ${describedBy}` : describedBy)
    if (!held) return
    const [lead, why] = fmt.lockWords(which, by)
    line.append(h('strong', { text: lead }), why)
  }

  /** @param {any} hd */
  function drawHardening (hd) {
    const key = JSON.stringify(hd)
    if (key === hardeningShown || hardeningBusy) return
    hardeningShown = key
    hardening = hd
    /** @param {unknown} list */
    const names = list => Array.isArray(list) ? list.filter(n => typeof n === 'string').map(n => fmt.shown(n)) : []
    const onTor = names(hd.webRTC.lockedBy)
    const kinds = hd.heldBy && typeof hd.heldBy === 'object' ? hd.heldBy : {}
    const by = { names: names(kinds.names), stored: kinds.stored === true, gone: kinds.gone === true }
    // nothing to show until settings are read
    const limit = /** @type {HTMLInputElement} */ ($('limit-webrtc'))
    limit.checked = hd.webRTC.on
    limit.disabled = !hd.ready || onTor.length > 0
    drawLock('webrtc-lock', limit, 'webrtc-state limit-webrtc-text', 'webrtc', onTor.length > 0, by)
    drawState('webrtc-state', 'Block WebRTC leaks', hd.ready ? fmt.webrtcState(hd.webRTC) : null)
    const held = names(hd.prediction.lockedBy)
    const box = /** @type {HTMLInputElement} */ ($('harden'))
    box.checked = hd.enabled || held.length > 0
    box.disabled = held.length > 0
    drawLock('harden-lock', box, 'harden-state harden-text', 'prefetch', held.length > 0, by)
    drawState('harden-state', 'Block prefetching', fmt.prefetchState({ ...hd.prediction, on: hd.enabled || held.length > 0 }))
  }

  /** @param {HTMLInputElement} box @param {string} cmd */
  async function applySwitch (box, cmd) {
    hardeningBusy++
    box.disabled = true
    // the reply carries the new settings
    const hd = await send({ cmd, on: box.checked })
    box.disabled = false
    hardeningBusy--
    hardeningShown = ''
    // the other switch's reply is newer, wait for it
    if (hardeningBusy) return
    if (hd && hd.webRTC) drawHardening(hd)
    else renderHardening().catch(refreshFailed)
  }

  $('harden').addEventListener('change', e => applySwitch(/** @type {HTMLInputElement} */ (e.target), 'setHardening'))
  $('limit-webrtc').addEventListener('change', e => applySwitch(/** @type {HTMLInputElement} */ (e.target), 'setLimitWebRTC'))

  function renderCards () {
    if (snapshot) providerCards.render(snapshot)
  }

  providerCards.init({
    mount: $('providers'),
    said: $('cards-said'),
    send,
    refresh: () => refresh().catch(refreshFailed),
    nameOf: (id) => {
      const ident = identities.find(i => i.cookieStoreId === id)
      return ident ? ident.name : contextName(id)
    },
    goneOf: deleted
  })

  async function land () {
    const out = await browser.runtime.sendMessage({ cmd: 'takeSettingsTarget' }).catch(() => null)
    if (out && typeof out.at === 'string' && out.at) providerCards.land(out.at)
  }

  // This is where the extension shows its work, so it gets the same
  // treatment as the tables above it rather than a console dump.
  function renderLog () {
    if (!snapshot) return
    const el = $('block-log')
    const names = new Map(identities.map(i => [i.cookieStoreId, i.name]))
    names.set('firefox-default', 'No container')
    names.set('firefox-private', 'Private windows')

    if (!snapshot.blockLog.length) {
      if (el.textContent !== 'Nothing blocked yet.') el.textContent = 'Nothing blocked yet.'
      el.className = 'sub'
      return
    }
    el.className = ''

    const table = document.createElement('table')
    const head = table.createTHead().insertRow()
    for (const h of ['Time', 'Why', 'Container', 'Type', 'Request']) {
      const th = document.createElement('th')
      th.textContent = h
      head.append(th)
    }
    const body = table.createTBody()
    for (const b of snapshot.blockLog) {
      const tr = body.insertRow()
      tr.insertCell().textContent = new Date(b.t).toLocaleTimeString()
      tr.insertCell().textContent = fmt.reasonLabel(b.reason)
      tr.insertCell().textContent = names.get(b.container) || (b.container ? contextName(b.container) : '—')
      tr.insertCell().textContent = b.type || ''
      const urlCell = tr.insertCell()
      urlCell.className = 'urlcell'
      urlCell.textContent = b.url
      urlCell.title = b.url
    }
    if (!el.firstElementChild || !el.firstElementChild.isEqualNode(table)) el.replaceChildren(table)
  }

  $('clear-log').addEventListener('click', async () => {
    await send({ cmd: 'clearBlockLog' })
    await refresh()
  })

  // Without this the page renders its empty skeleton and says nothing: the
  // tables, the version and the log all come from one call, so one rejection
  // takes the lot, and the per-section guards above never get to run.
  /** @param {unknown} e */
  function refreshFailed (e) {
    const box = $('offline-banner')
    box.textContent = ''
    const b = document.createElement('div')
    b.className = 'banner danger'
    b.setAttribute('role', 'alert')
    b.textContent = `Bulkhead could not read its own settings: ${e instanceof Error ? e.message : String(e)}`
    box.append(b)
    $('container-rows').replaceChildren()
  }

  const drawn = refresh().then(land).catch(refreshFailed)
  browser.runtime.onMessage.addListener((msg) => {
    if (msg && msg.cmd === 'settingsTarget') drawn.then(land)
  })
  browser.runtime.sendMessage({ cmd: 'settingsOpened' })
    .then(() => dialog.open ? undefined : refresh())
    .catch(() => null)
  // also behind the open dialog, where a status left standing would read as current
  setInterval(() => refresh().catch(refreshFailed), 5000)
})()
