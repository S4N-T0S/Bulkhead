'use strict'
// One popup for every tab; it branches on the active tab's container. The
// popup itself is an extension page, not part of any container.

/* global fmt, parts, providers, createProviderPicker */

;(() => {
  const { h, put, redraw, mark, pill, nameTag, labelRow, circQuestion, muteBox, closeNote, settle, glyph, directRows, directFacts, CIRCUITS } = parts
  const { DIRECT } = fmt
  const view = /** @type {HTMLElement} */ (document.getElementById('view'))
  const said = /** @type {HTMLElement} */ (document.getElementById('said'))
  const update = /** @type {HTMLElement} */ (document.getElementById('update'))
  const updateNote = /** @type {HTMLElement} */ (document.getElementById('update-note'))

  /** @type {Record<string, string>} */
  const NAME = { mullvad: 'Mullvad', tor: 'Tor', custom: 'Custom' }
  const TUNNEL_TIP = '10.64.0.1, which follows whatever server the Mullvad app is connected to'
  const CIRCUIT_SAID_MS = 12000
  // Firefox shows no more of a popup than this, and scrolls the rest
  const POPUP_MAX = 600

  /** @type {string} */
  let cookieStoreId = 'firefox-default'
  /** @type {number | undefined} */
  let tabId
  /** @type {{ cookieStoreId: string, name: string, colorCode: string } | null} */
  let identity = null
  /** @type {StateSnapshot | null} */
  let snapshot = null
  /** @type {number | undefined} */
  let refreshTimer
  /** @type {number | undefined} */
  let soon
  /** @type {{ webRTC: { on: boolean } } | null} */
  let hardening = null
  /** @type {{ el: HTMLElement, open(): void, update(): void, close(): void } | null} */
  let picker = null
  let gone = false
  // Firefox no longer lists the tab's container
  let left = false
  // Firefox still lists it
  let here = false

  // the view is rebuilt on a timer, so none of this lives in the view
  const ui = {
    stopAsk: false,
    stopMute: false,
    // the warning before the tunnel button gives a first exit
    noteAsk: false,
    /** @type {number | null} */
    noteAt: null,
    askedAt: 0,
    // the exit shown when the question was asked
    askedOn: '',
    circAsk: false,
    /** @type {'' | 'site' | 'all'} */
    circ: '',
    busy: false,
    error: '',
    told: { text: '', at: '' },
    facts: false,
    listFailed: false
  }

  /** @param {string} at */
  async function toSettings (at) {
    const out = await send({ cmd: 'openSettings', at })
    if (!out || !out.ok) await browser.runtime.openOptionsPage()
    window.close()
  }

  document.getElementById('open-options')?.addEventListener('click', () => {
    browser.runtime.openOptionsPage()
    window.close()
  })

  async function named () {
    const got = await browser.contextualIdentities.get(cookieStoreId).catch(() => null)
    // a container tab whose identity cannot be read still has a routable
    // cookieStoreId, so fall back to managing it by id rather than
    // pretending there is nothing here
    const listed = Boolean(got) || await browser.contextualIdentities.query({}).then(() => true, () => false)
    left = !got && listed
    here = Boolean(got)
    identity = got ? { cookieStoreId, name: fmt.shown(got.name), colorCode: got.colorCode } : { cookieStoreId, name: fmt.goneName(cookieStoreId, listed), colorCode: '' }
  }

  async function init () {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    cookieStoreId = tab?.cookieStoreId || 'firefox-default'
    tabId = tab?.id
    if (cookieStoreId.startsWith('firefox-container-')) await named()
    await refresh()
    // keep the health pill honest while the popup sits open
    refreshTimer = window.setInterval(() => refresh().catch(lost), 3000)
  }

  // a card left standing after a refresh failed would go on reading as current
  /** @param {unknown} e */
  function lost (e) {
    if (picker) return
    document.body.classList.remove('asking', 'tight')
    view.replaceChildren(msg(`Bulkhead could not load: ${e instanceof Error ? e.message : String(e)}`))
  }

  /** @param {object} msg @returns {Promise<any>} never rejects */
  function send (msg) {
    return browser.runtime.sendMessage(msg).catch(e => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
  }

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
    const st = await browser.runtime.sendMessage({ cmd: 'getState', tabId })
    if (mine !== asked) return latest
    // it can be deleted while the popup is open
    if (st.removed === true && identity) await named()
    if (mine !== asked) return latest
    const was = snapshot
    snapshot = st
    gone = st.removed === true
    if (gone && picker) {
      picker.close()
      picker = null
    }
    if (st.damaged) Object.assign(ui, { stopAsk: false, stopMute: false, circAsk: false, noteAsk: false })
    const words = fmt.updateWords(st.updateWaiting)
    update.hidden = !words
    update.ariaLabel = words
    updateNote.textContent = words
    if (!words) showNote({ over: false, kept: false })
    if (!picker) renderMain()
    else if (was && was.torEnabled !== st.torEnabled) picker.update()
    announce()
    // closing takes about four seconds, and the timer is nearly as long
    if (soon) window.clearTimeout(soon)
    if (fmt.closingOf(own()) === 'closing') soon = window.setTimeout(() => refresh().catch(lost), 1000)
  }

  const noteFor = { over: false, kept: false }
  /** @param {{ over?: boolean, kept?: boolean }} now */
  function showNote (now) {
    Object.assign(noteFor, now)
    updateNote.hidden = !(noteFor.over || noteFor.kept)
  }
  update.addEventListener('pointerenter', () => showNote({ over: true }))
  update.addEventListener('pointerleave', () => showNote({ over: false }))
  update.addEventListener('focus', () => showNote({ kept: true }))
  update.addEventListener('blur', () => showNote({ kept: false }))
  // a press does not focus a button on macOS
  update.addEventListener('click', () => showNote({ kept: true }))
  document.addEventListener('pointerdown', (e) => {
    if (!update.contains(/** @type {Node} */ (e.target))) showNote({ kept: false })
  })

  const who = () => gone && !here ? fmt.GONE.name : identity ? identity.name : contextLabel()

  /** @returns {ContainerView | undefined} */
  const own = () => snapshot && Object.hasOwn(snapshot.containers, cookieStoreId) ? snapshot.containers[cookieStoreId] : undefined

  const isDirect = () => fmt.onDirect(own())

  const fixed = () => Boolean(own()) && !fmt.rowOffers({ set: true, held: false, gone: left, made: Boolean(snapshot && snapshot.made.includes(cookieStoreId)) }).remove

  // The screen-reader summary. Only spoken when it actually changes, so the
  // timer refresh stays silent while nothing is happening.
  let announced = ''
  function announce () {
    if (!snapshot) return
    const c = own()
    const line = fmt.liveLine(who(), c, statusOf(c), snapshot.ready ? (gone ? (here ? 'held' : 'gone') : '') : snapshot.damaged ? 'damaged' : 'starting')
    if (line === announced) return
    announced = line
    const el = document.getElementById('status-line')
    if (el) el.textContent = line
  }

  // a live region reads out every write, changed or not
  /** @param {string} text */
  function say (text) {
    if (said.textContent !== text) said.textContent = text
  }

  /** @param {ContainerView | undefined} c @returns {Status} */
  function statusOf (c) {
    return fmt.status(c, {
      now: Date.now(),
      takeover: c && reroutedHere(c),
      priv: cookieStoreId === 'firefox-private',
      made: Boolean(snapshot && snapshot.made.includes(cookieStoreId)),
      port: snapshot ? providers.torPortOf(c, snapshot.torPorts) : undefined,
      perSite: snapshot ? snapshot.torPerSite : undefined,
      forSite: Boolean(snapshot && snapshot.tab && snapshot.tab.forSite)
    })
  }

  // This tab's own takeover, and only while the exit itself checks out;
  // otherwise health already blocks and says why.
  /** @param {ContainerView} c */
  function reroutedHere (c) {
    if (!snapshot || !c.gate.open || tabId === undefined) return undefined
    const r = Object.hasOwn(snapshot.reroutedTabs || {}, String(tabId)) ? snapshot.reroutedTabs[String(tabId)] : undefined
    return r && r.id === cookieStoreId ? r : undefined
  }

  /** @param {string} key @returns {HTMLElement | null} */
  function byKey (key) {
    for (const el of view.querySelectorAll('[data-k]')) {
      if (/** @type {HTMLElement} */ (el).dataset.k === key) return /** @type {HTMLElement} */ (el)
    }
    return null
  }

  /** @param {...string} keys */
  function focusOn (...keys) {
    for (const key of keys) {
      const el = byKey(key)
      if (!el) continue
      el.focus({ preventScroll: true })
      return
    }
  }

  function renderMain () {
    if (!snapshot || picker) return
    if (ui.stopAsk && (fixed() || fmt.otherExit(ui.askedOn, own()?.host))) Object.assign(ui, { stopAsk: false, stopMute: false })
    const active = /** @type {HTMLElement | null} */ (document.activeElement)
    const kept = active && view.contains(active) ? active.dataset.k || '' : ''
    document.body.classList.remove('picking')
    if (ui.noteAsk && own()) ui.noteAsk = false
    document.body.classList.toggle('asking', (ui.stopAsk && Boolean(own())) || ui.noteAsk)
    redraw(view, [...put(h('div'), build()).children])
    fit()
    const said = ui.noteAsk && byKey('close-note')
    if (said) settle(said, ui.noteAt, POPUP_MAX)
    if (kept) focusOn(kept, 'change', 'recheck', 'prow:mullvad', 'to-settings')
  }

  // what says least gives way first: the footer, then the strip the card's
  // own note covers, then the reminder Settings repeats
  function fit () {
    document.body.classList.remove('tight')
    const over = () => document.body.getBoundingClientRect().height > POPUP_MAX
    if (!over()) return
    document.body.classList.add('tight')
    for (const key of ['strip:webrtc', 'strip:setup']) {
      const strip = byKey(key)
      if (over() && strip) strip.hidden = true
    }
  }

  /** @returns {unknown[]} */
  function build () {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    if (!st0.ready) {
      if (st0.damaged) {
        return [
          containerRow({ look: 'down', pill: fmt.DAMAGE.pill }),
          h('p', { text: fmt.damagePopup(cookieStoreId, who()).text }),
          h('button', { type: 'button', class: 'primary', dataK: 'to-settings', text: fmt.DAMAGE.open, onclick: () => toSettings('damaged') })
        ]
      }
      return [
        msg(fmt.STARTING.text),
        // hydrate keeps retrying on its own; without this line a persistent
        // storage failure is indistinguishable from a slow start
        st0.hydrateError ? msg(fmt.STARTING.failed(st0.hydrateError)) : null
      ]
    }
    if (!identity && cookieStoreId !== 'firefox-default' && cookieStoreId !== 'firefox-private') {
      return [msg('Nothing to manage here. This page sits outside the container system.')]
    }
    if (gone && here) {
      return [
        containerRow({ look: 'down', pill: fmt.HELD.pill }),
        h('p', { text: st0.heldDirect.includes(cookieStoreId) ? fmt.HELD.popupDirect : fmt.HELD.popup }),
        h('button', { type: 'button', class: 'primary', dataK: 'to-settings', text: fmt.DAMAGE.open, onclick: () => {
          browser.runtime.openOptionsPage()
          window.close()
        } }),
        ...strips()
      ]
    }
    if (gone) return [containerRow({ look: 'down', pill: fmt.GONE.pill }), h('p', { text: fmt.GONE.text }), ui.error === fmt.UNSAVED && st0.unsaved.length ? errorLine() : null, ...strips()]
    const c = own()
    if (!isDirect()) ui.facts = false
    if (ui.facts) return aboutDirect()
    return [...(c && isDirect() ? direct(c) : c ? managed(c) : unassigned()), ...strips()]
  }

  // Reaches people who never open the options page, which is most of them.
  function strips () {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    // the question is the tallest thing the popup shows, and has the room to itself
    if ((ui.stopAsk && own()) || ui.noteAsk) return []
    /** @type {[string, string, () => void][]} */
    const all = []
    const settings = () => {
      browser.runtime.openOptionsPage()
      window.close()
    }
    if (st0.damaged) all.push(['damaged', fmt.DAMAGE.strip, () => toSettings('damaged')])
    if (st0.dohActive) all.push(['setup', fmt.STRIPS.doh, settings])
    else if (!st0.prefsAck) all.push(['setup', fmt.STRIPS.setup, settings])
    // its own strip, since a policy can keep it there for good
    if (st0.webrtcUnmet) all.push(['webrtc', fmt.STRIPS.webrtc, settings])
    return all.map(([key, text, press]) => h('button', { type: 'button', class: 'banner warn setup-strip', dataK: `strip:${key}`, text, onclick: press }))
  }

  /** @param {string} text */
  function msg (text) {
    return h('div', { class: 'msg', text })
  }

  /** @param {{ look: string, pill: string }} st */
  function containerRow (st) {
    // a bar, not a dot: a coloured circle beside the health pill reads as a
    // second status light and can contradict the real one
    const swatch = h('span', { class: identity ? 'swatch' : 'swatch builtin' })
    if (identity) swatch.style.background = identity.colorCode
    return h('div', { class: 'row container-row' }, swatch, h('span', { class: 'name grow', title: who(), text: who() }), nameTag(cookieStoreId, who()), pill(st))
  }

  function contextLabel () {
    return cookieStoreId === 'firefox-private' ? 'Private windows' : 'No container'
  }

  // no alert role, since the view is rebuilt on a timer and an alert is read
  // out every time it is put back
  /** @returns {HTMLElement | null} */
  function errorLine () {
    return ui.error ? h('div', { class: 'banner danger', text: ui.error }) : null
  }

  /** @param {any} out @param {'assign' | 'circuit' | 'remove' | 'setting' | 'undirect'} what */
  function refused (out, what) {
    ui.error = fmt.failed(what, out, true)
    say(ui.error)
  }

  /** @param {ContainerView} c */
  function direct (c) {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    const locked = Boolean(st0.damaged)
    const reroute = reroutedHere(c)
    const st = statusOf(c)
    const stuck = fixed()
    return [
      containerRow(st),
      h('div', { class: 'exit-wrap' },
        h('span', { class: 'pstub direct' }, glyph('direct'), h('span', { text: DIRECT.name })),
        st.look === 'direct'
          ? h('div', { class: 'exit-card bare' }, directRows())
          : h('div', { class: 'exit-card' }, h('div', { class: 'row' }, h('span', { class: 'place grow', text: DIRECT.taken })))),
      reroute ? rerouteNote(reroute, DIRECT.tooTaken) : null,
      errorLine(),
      stuck ? h('p', { class: 'sub', text: DIRECT.made }) : null,
      h('div', { class: 'row wrap directacts' },
        locked ? null : h('button', { type: 'button', dataK: 'change', text: DIRECT.choose, onclick: () => openPicker('') }),
        locked ? null : h('button', { type: 'button', class: 'quiet', dataK: 'direct-off', dataPress: 'takes', title: stuck ? null : DIRECT.offTip, ariaLabel: `${DIRECT.off} for ${who()}`, ariaDisabled: ui.busy || stuck ? 'true' : null, text: DIRECT.off, onclick: directOff }),
        h('button', { type: 'button', class: 'qbtn', dataK: 'facts', title: DIRECT.help, ariaLabel: DIRECT.help, text: '?', onclick: () => {
          ui.facts = true
          renderMain()
          focusOn('facts-back')
        } }))
    ]
  }

  function aboutDirect () {
    return [
      h('div', { class: 'row backbar pp-head' },
        h('button', { type: 'button', class: 'quiet', dataK: 'facts-back', text: '‹ Back', onclick: () => {
          ui.facts = false
          renderMain()
          focusOn('facts')
        } }),
        h('span', { class: 'sub title grow', text: DIRECT.help })),
      directFacts()
    ]
  }

  async function directOff () {
    if (ui.busy || fixed()) return
    ui.busy = true
    ui.error = ''
    say('')
    const out = await send({ cmd: 'unassign', cookieStoreId, name: identity ? identity.name : undefined, gone: false, host: 'direct' })
    ui.busy = false
    if (!out || !out.ok) refused(out, 'undirect')
    await refresh()
    focusOn('direct-off', 'prow:mullvad')
  }

  function unassigned () {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    const head = [containerRow(statusOf(undefined)), h('p', { class: 'sub', text: fmt.noExitWords(cookieStoreId, left) })]
    if (st0.damaged || left) return head
    const rows = fmt.providerRows({
      torEnabled: st0.torEnabled,
      mullvadDown: fmt.mullvadAllDown(st0.containers),
      listFailed: ui.listFailed,
      // what was last seen, and no look is made for it
      torMissing: providers.torCaption(undefined, st0.torPorts).level === 'warn',
      direct: fmt.mayDirect(cookieStoreId, st0)
    })
    const box = h('div', { class: 'prows', role: 'group', ariaLabel: `Choose exit for ${who()}` },
      rows.map(r => h('button', { type: 'button', class: 'prow', dataK: `prow:${r.id}`, onclick: () => openPicker(r.id) },
        mark(r.id, 22),
        h('span', { class: 'prow-body' },
          h('span', { class: 'prow-name', text: r.name }),
          h('span', { class: 'prow-what', text: r.what }),
          r.state ? h('span', { class: `prow-state ${r.level}` }, h('span', { ariaHidden: 'true', text: '! ' }), r.state) : null),
        h('span', { class: 'prow-go', ariaHidden: 'true', text: '›' }))))
    box.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const all = /** @type {HTMLElement[]} */ ([...box.querySelectorAll('.prow')])
      const next = all[all.indexOf(/** @type {HTMLElement} */ (document.activeElement)) + (e.key === 'ArrowDown' ? 1 : -1)]
      if (!next) return
      e.preventDefault()
      next.focus()
    })
    return [
      ...head,
      box,
      errorLine(),
      identity
        ? null
        : ui.noteAsk
          ? closeNote(fmt.closeWords(cookieStoreId, who(), 'the Mullvad tunnel exit', false), {
              look: 'banner warn',
              busy: ui.busy,
              go: (e) => {
                if (ui.busy || fmt.bounced(e.detail, ui.askedAt, performance.now())) return
                assignTunnel(e)
              },
              back: () => {
                ui.noteAsk = false
                renderMain()
                focusOn('tunnel')
              }
            })
          : h('div', { class: 'row wrap' }, h('button', { type: 'button', dataK: 'tunnel', dataPress: 'acts', title: TUNNEL_TIP, ariaDisabled: ui.busy ? 'true' : null, text: 'Use the Mullvad tunnel exit', onclick: useTunnel }))
    ]
  }

  /** @param {MouseEvent} e */
  function useTunnel (e) {
    if (ui.busy || !snapshot) return
    if (snapshot.alwaysPrivate) {
      assignTunnel(e)
      return
    }
    Object.assign(ui, { noteAsk: true, noteAt: e.detail > 0 ? e.clientY : null, askedAt: performance.now() })
    renderMain()
    byKey('close-note')?.focus({ preventScroll: true })
  }

  /** @param {MouseEvent} event */
  async function assignTunnel (event) {
    if (ui.busy) return
    ui.busy = true
    ui.error = ''
    say('')
    renderMain()
    const out = await parts.giveExit({ entry: own(), id: cookieStoreId, host: 'mullvad-direct', always: snapshot?.alwaysPrivate, send, ...(ui.noteAsk ? { warned: { event, at: ui.askedAt } } : {}) })
    if (out && out.left) {
      ui.busy = false
      return renderMain()
    }
    ui.noteAsk = false
    if (!out || !out.ok) refused(out, 'assign')
    // its button is on screen until the state is there
    await refresh().finally(() => {
      ui.busy = false
    })
    renderMain()
    focusOn('change', 'tunnel')
  }

  /** @param {ContainerView} c */
  function managed (c) {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    const reroute = reroutedHere(c)
    const st = statusOf(c)
    const tor = c.provider === 'tor'
    const port = providers.torPortOf(c, st0.torPorts)
    const locked = Boolean(st0.damaged)
    const head = fmt.cardHead(c)
    const flag = fmt.flagSrc(head.cc)
    const label = tor ? fmt.torLabel(port) : ''

    const card = h('div', { class: 'exit-card' },
      h('div', { class: 'row' },
        flag ? h('img', { class: 'flag', src: flag, alt: '' }) : null,
        h('span', { class: 'place grow', text: head.place }),
        head.addr ? h('span', { class: 'host mono', text: head.addr }) : null),
      label ? h('div', { class: 'sub oneline', title: `your label: ${label}`, text: `your label: ${label}` }) : null,
      st.line ? h('div', { class: 'sub', text: st.line }) : null,
      tor ? torRows(c, port, locked) : null,
      // a card that reads Protected has named who checked it in the line above
      !tor && st.look !== 'up' && Object.hasOwn(NAME, c.provider) ? checkLine(c, locked) : null,
      tor && !(port && port.found === false) ? circuitLine() : null)

    return [
      containerRow(st),
      h('div', { class: 'exit-wrap' },
        Object.hasOwn(NAME, c.provider) ? h('span', { class: 'pstub' }, mark(c.provider, 18, true), h('span', { text: NAME[c.provider] })) : null,
        card),
      ui.stopAsk ? null : note(st, fmt.closingMore(c)),
      ui.stopAsk || !reroute ? null : rerouteNote(reroute),
      fmt.toldOf(ui.told, c) ? h('div', { class: 'banner warn', text: ui.told.text }) : null,
      errorLine(),
      fixed() ? h('p', { class: 'sub', text: fmt.MADE.line }) : null,
      ui.stopAsk ? stopQuestion(c) : buttons(c, st, locked)
    ]
  }

  /** @param {Status} st @param {string} [more] */
  function note (st, more) {
    if (!st.note) return null
    return h('div', { class: `banner ${st.warn ? 'warn' : 'danger'}` },
      h('div', { text: more ? `${st.note} ${more}` : st.note }),
      st.raw && !st.warn ? h('div', { class: 'sub mono', text: st.raw }) : null)
  }

  /** @param {{ via: string, main: boolean }} reroute @param {string} [more] */
  function rerouteNote (reroute, more) {
    const what = fmt.rerouteText(reroute.via)
    return h('div', { class: 'banner danger', text: `Turn off the other proxy for this container, then ${reroute.main ? 'press Try again on the page' : 'reload the page'}. ${what[0].toUpperCase()}${what.slice(1)}, and Bulkhead stopped it.${more ? ` ${more}` : ''}` })
  }

  /** @param {ContainerView} c @param {boolean} locked */
  function checkLine (c, locked) {
    const ck = fmt.cardCheck(c)
    return h('span', { class: 'sub checksrow' },
      ck.warn ? h('span', { class: 'warnword', text: ck.text }) : ck.text,
      ck.link && !locked ? [' ', h('button', { type: 'button', class: 'linkbtn', dataK: 'ck', dataAt: c.host, ariaLabel: ck.name, text: ck.link, onclick: () => toSettings(`checks:${c.host}`) })] : null)
  }

  // Circuits is one setting for every container on Tor, so "Change" only opens a question
  /** @param {ContainerView} c @param {TorPortView | undefined} port @param {boolean} locked */
  function torRows (c, port, locked) {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    const ck = fmt.checksCell({ provider: 'tor', check: c.check, own: c.own }, port)
    const local = c.check === 'local' && !ck.warn
    return h('dl', { class: 'torrows' },
      labelRow('Check',
        [h('b', { class: ck.warn ? 'warnword' : null, text: ck.who }), local ? null : ck.when],
        port && port.id && !locked
          ? h('button', { type: 'button', class: 'linkbtn', dataK: 'ck', dataAt: port.id, ariaLabel: `Change check for ${fmt.torName(c)} on port ${c.port}, in Settings`, text: 'Change', onclick: () => toSettings(`checks:tor:${port.id}`) })
          : null),
      ui.circAsk && !locked
        ? circQuestion(st0.torPerSite, e => setCircuits(!st0.torPerSite, e), () => {
            ui.circAsk = false
            renderMain()
            focusOn('circ')
          })
        : labelRow(CIRCUITS.label,
            [h('b', { text: st0.torPerSite ? CIRCUITS.perSite : CIRCUITS.perContainer }), h('span', { class: 'alltor', text: CIRCUITS.all })],
            locked
              ? null
              : h('button', { type: 'button', class: 'linkbtn', dataK: 'circ', ariaLabel: CIRCUITS.ask, text: 'Change', onclick: () => {
                  Object.assign(ui, { circAsk: true, stopAsk: false, stopMute: false, askedAt: performance.now() })
                  renderMain()
                  byKey('circ-no')?.focus()
                } })))
  }

  /** @param {boolean} on @param {MouseEvent} e */
  async function setCircuits (on, e) {
    if (fmt.bounced(e.detail, ui.askedAt, performance.now())) return
    ui.error = ''
    say('')
    const out = await send({ cmd: 'setTorPerSite', on })
    ui.circAsk = false
    if (!out || !out.ok) refused(out, 'setting')
    await refresh()
    focusOn('circ')
    if (out && out.ok) say(CIRCUITS.said(on))
  }

  function circuitWords () {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    const site = Boolean(st0.tab)
    return fmt.circuitWords({
      perSite: st0.torPerSite,
      scope: site ? 'site' : 'all',
      name: who(),
      asked: ui.circ,
      since: st0.tab ? st0.tab.since : st0.circuits[cookieStoreId],
      now: Date.now()
    })
  }

  function circuitLine () {
    const words = circuitWords()
    return h('div', { class: 'line sub' },
      h('span', { class: 'grow', text: `${words.text}${ui.circ ? '.' : ''}` }),
      h('button', { type: 'button', dataK: 'newcirc', ariaLabel: words.name, title: words.tip, text: words.button, onclick: newCircuit }))
  }

  let circTimer = 0
  async function newCircuit () {
    const st0 = /** @type {StateSnapshot} */ (snapshot)
    ui.error = ''
    say('')
    const out = await send({ cmd: 'newCircuit', cookieStoreId, tabId })
    if (!out || !out.ok) {
      refused(out, 'circuit')
      await refresh()
      return
    }
    ui.circ = st0.torPerSite && st0.tab ? 'site' : 'all'
    window.clearTimeout(circTimer)
    circTimer = window.setTimeout(() => {
      ui.circ = ''
      renderMain()
    }, CIRCUIT_SAID_MS)
    await refresh()
    say(`${circuitWords().text}.`)
  }

  /** @param {ContainerView} c @param {Status} st @param {boolean} locked */
  function buttons (c, st, locked) {
    const unasked = !fmt.canRetry(c) || (c.provider === 'custom' && c.check === 'off' && !st.retry)
    return h('div', { class: 'row wrap' },
      unasked ? null : h('button', { type: 'button', dataK: 'recheck', ariaDisabled: ui.busy ? 'true' : null, text: ui.busy ? 'Checking…' : st.retry || 'Re-check', onclick: recheck }),
      locked || left ? null : h('button', { type: 'button', dataK: 'change', text: 'Change exit', onclick: () => openPicker('') }),
      locked
        ? null
        : h('button', { type: 'button', class: 'quiet danger', dataK: 'stop', dataPress: 'takes', ariaDisabled: fixed() ? 'true' : null, title: fixed() ? null : left ? fmt.GONE.stopTip : fmt.STOP_TIP, text: fmt.REMOVE, onclick: () => {
            if (fixed()) return
            // a redraw can keep this button, so c may be out of date
            const { host } = own() || c
            if (/** @type {StateSnapshot} */ (snapshot).cookieNoteOff) return stop(false, host)
            Object.assign(ui, { stopAsk: true, stopMute: false, circAsk: false, askedAt: performance.now(), askedOn: host })
            renderMain()
            byKey('leave-stay')?.focus()
          } }))
  }

  async function recheck () {
    if (ui.busy) return
    ui.busy = true
    ui.error = ''
    say('')
    renderMain()
    await send({ cmd: 'probe', cookieStoreId, tabId })
    ui.busy = false
    await refresh()
  }

  // it takes the exit away and leaves the cookies, so it asks first
  /** @param {ContainerView} c */
  function stopQuestion (c) {
    const w = fmt.stopWords(cookieStoreId, who(), c, true, left)
    return h('div', { class: 'banner warn', role: 'group', ariaLabel: w.group },
      h('div', { text: w.text }),
      left
        ? null
        : muteBox('leave-mute', ui.stopMute, (on) => {
            ui.stopMute = on
          }, fmt.MUTE),
      h('div', { class: 'row wrap asks' },
        h('button', { type: 'button', class: 'danger', dataK: 'leave-go', dataPress: 'takes', ariaLabel: w.name, text: w.go, onclick: (/** @type {MouseEvent} */ e) => {
          if (fmt.bounced(e.detail, ui.askedAt, performance.now())) return
          stop(ui.stopMute, ui.askedOn)
        } }),
        h('button', { type: 'button', class: 'quiet', dataK: 'leave-stay', text: w.stay, onclick: () => {
          Object.assign(ui, { stopAsk: false, stopMute: false })
          renderMain()
          focusOn('stop')
        } })))
  }

  /** @param {boolean} mute @param {string} host the exit the popup showed */
  async function stop (mute, host) {
    ui.error = ''
    say('')
    const out = await send({ cmd: 'unassign', cookieStoreId, gone: left, name: identity && !left ? identity.name : undefined, host })
    Object.assign(ui, { stopAsk: false, stopMute: false })
    if (!out || !out.ok) {
      if (out && (out.code === 'listed' || out.code === 'changed')) await named()
      refused(out, 'remove')
      await refresh()
      // closed, but the write failed
      if (gone && !(out && out.code)) {
        ui.error = fmt.UNSAVED
        say(ui.error)
        renderMain()
      }
      return
    }
    if (mute) await send({ cmd: 'setFlag', name: 'cookieNoteOff', on: true })
    await refresh()
    focusOn('prow:mullvad')
  }

  /** @param {string} tab */
  function openPicker (tab) {
    if (!snapshot || snapshot.damaged || picker || gone) return
    Object.assign(ui, { stopAsk: false, stopMute: false, circAsk: false, noteAsk: false, error: '' })
    say('')
    document.body.classList.remove('asking', 'tight')
    document.body.classList.add('picking')
    const made = createProviderPicker({
      where: 'popup',
      store: cookieStoreId,
      name: who(),
      tab: tab || undefined,
      tabId,
      snapshot: () => /** @type {StateSnapshot} */ (snapshot),
      loadRelays: async () => {
        const res = await browser.runtime.sendMessage({ cmd: 'getRelays' }).catch(() => ({}))
        ui.listFailed = !(res && Array.isArray(res.relays))
        return res
      },
      send,
      refresh: () => refresh().catch(() => null),
      webrtcOn: () => hardening ? hardening.webRTC.on === true : undefined,
      head: () => {},
      say,
      done: note => closePicker(true, note),
      close: () => closePicker(false),
      toSettings
    })
    picker = made
    view.replaceChildren(made.el)
    made.open()
    send({ cmd: 'getHardening' }).then((out) => {
      if (!out || !out.webRTC) return
      hardening = out
      if (picker === made) made.update()
    })
  }

  /** @param {boolean} assigned @param {string} [note] */
  async function closePicker (assigned, note) {
    if (!picker) return
    const open = /** @type {HTMLElement | null} */ (picker.el.querySelector('[role="tab"][aria-selected="true"]'))
    const tab = open && open.dataset.k ? open.dataset.k.slice('tab:'.length) : 'mullvad'
    picker.close()
    picker = null
    parts.uncovered()
    say('')
    const land = () => focusOn('change', `prow:${tab}`, 'prow:mullvad')
    if (assigned) ui.told = { text: note || '', at: '' }
    if (assigned) view.replaceChildren()
    else {
      renderMain()
      land()
    }
    await refresh().catch(() => renderMain())
    if (note) say(note)
    if (!view.contains(document.activeElement)) land()
  }

  init().catch(lost)

  window.addEventListener('unload', () => window.clearInterval(refreshTimer))
})()
