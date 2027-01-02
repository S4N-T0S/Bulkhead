'use strict'
/* global fmt, parts */
;(() => {
  const { h, mark, nameTag } = parts
  // everything in this page's address can be chosen by another extension or
  // a redirect, so each part is only compared, looked up or shown as text
  const q = new URLSearchParams(location.search)
  const asked = q.get('reason') || ''
  const reason = fmt.knownReason(asked) ? asked : 'unknown'
  let container = q.get('container') || ''
  const url = q.get('url') || ''
  // The target came in via a query parameter; only ever navigate somewhere
  // that plainly came out of the address bar.
  const safeTarget = /^https?:\/\//i.test(url) ? url : ''

  // states that are no failed check, or where no check comes by itself
  const QUIET = new Set(['closing', 'close-failed', 'container-direct', 'proxy-unverified', 'check-taken', 'tor-checking', 'assignments-damaged', 'tor-webrtc', 'tor-prefetch', 'tor-down', 'tor-not-exit', 'tor-check-failed', 'pages-failing', 'unknown'])
  let early = reason === 'not-ready' || reason === 'assignments-damaged'

  const HINT = 'If the Mullvad app is connected and this keeps failing, close Firefox completely and open it yourself. None of your Mullvad servers is answering, which is what a Firefox outside the tunnel looks like: one opened by an app that Mullvad\'s split tunnelling excludes (a link clicked in Steam, say). Tabs with no exit set are then on your real connection.'

  /** @param {string} id @returns {HTMLElement} */
  const $ = id => /** @type {HTMLElement} */ (document.getElementById(id))
  const retry = $('retry')
  const circuit = $('circuit')
  const options = $('options')
  const load = $('load')

  /** @param {HTMLElement} el @param {string} text */
  const write = (el, text) => {
    if (el.textContent !== text) el.textContent = text
  }

  let opened = reason
  // the reason on screen; a page opened on a wait keeps up with the exit,
  // so this can differ from the one in the URL
  let shown = reason
  // the screen has left that reason at some point, and from then on follows
  // the exit like a page opened on a wait
  let moved = false
  // where the other proxy wanted to take this tab's traffic, once known
  /** @type {string | undefined} */
  let via
  /** @type {StateSnapshot | null} */
  let last = null
  let busy = false
  let back = false
  let name = ''
  // the advice names the exit, so it waits for the first snapshot
  let known = !(container || early)

  /** @param {StateSnapshot} st */
  const own = st => Object.hasOwn(st.containers, container) ? st.containers[container] : undefined
  /** @param {StateSnapshot} st @param {ContainerView | undefined} c */
  const portOf = (st, c) => c && c.provider === 'tor' ? st.torPorts.find(p => p.port === c.port) : undefined

  /** @param {ContainerView | undefined} c */
  const onDirect = c => c !== undefined && c.provider === 'direct'

  let exitDrawn = ''
  function draw () {
    const c = last ? own(last) : undefined
    const port = last ? portOf(last, c) : undefined
    const words = fmt.blockedWords(shown, c, {
      container: container !== '',
      port,
      via: shown === 'rerouted' ? via : undefined,
      target: safeTarget !== '',
      priv: container === 'firefox-private',
      made: Boolean(last && last.made && last.made.includes(container)),
      heldDirect: Boolean(last && last.heldDirect && last.heldDirect.includes(container)),
      unset: Boolean(last && last.ready && !last.removed && !c)
    })
    // keep the slug for bug reports, but it is not an explanation
    write($('reason'), words.label)
    $('reason').title = shown
    const box = $('explain')
    box.className = `banner ${words.amber ? 'warn' : 'danger'}`
    if (!back || onDirect(c) || !box.textContent) write(box, words.advice)
    box.hidden = !known

    retry.hidden = !words.retry
    write(retry, busy ? 'Checking…' : back && !onDirect(c) ? (safeTarget ? 'Exit is back: reload page' : 'Exit is back') : words.retry)
    if (busy) retry.setAttribute('aria-disabled', 'true')
    else retry.removeAttribute('aria-disabled')
    circuit.hidden = !words.circuit
    if (words.circuit && last) {
      const w = fmt.circuitWords({ perSite: last.torPerSite, scope: 'site', name: name || container, now: Date.now() })
      circuit.title = w.tip
      circuit.ariaLabel = w.name
    }
    options.hidden = words.gone
    write(options, words.retry ? 'Settings' : fmt.DAMAGE.open)
    load.hidden = !(words.load && safeTarget)
    const loads = shown === 'container-direct' && !load.hidden
    options.classList.toggle('primary', !words.retry && !loads)
    load.classList.toggle('primary', loads)

    const e = last
      ? fmt.blockedExit(c, port, { container: container !== '', ready: last.ready, damaged: last.damaged, none: last.removed ? 'Not set' : fmt.DIRECT.follow })
      : { provider: '', lead: '', text: '—' }
    const key = [e.provider, e.lead, e.text].join('\n')
    if (key === exitDrawn) return
    exitDrawn = key
    $('exit').replaceChildren(...[mark(c && onDirect(c) ? 'direct' : e.provider), e.lead ? h('span', { class: 'visually-hidden', text: e.lead }) : null, h('span', { text: e.text })].filter(Boolean))
  }

  /** @param {string} r */
  function render (r) {
    shown = r
    if (r !== opened) moved = true
    draw()
  }

  write($('url'), url || '—')
  // as the address has it, since the background holds a page to its own tab's container
  browser.runtime.sendMessage({ cmd: 'blockedShown', container, reason: !asked || asked === 'no-exit-since-reset' ? 'unknown' : asked }).catch(() => null)

  function nameIt () {
    if (container === 'firefox-default') {
      name = 'No container'
    } else if (container === 'firefox-private') {
      name = 'Private windows'
    } else if (container) {
      browser.contextualIdentities.get(container).then((ident) => {
        name = fmt.shown(ident.name)
        $('container').replaceChildren(...[h('span', { text: name }), nameTag(container, name)].filter(Boolean))
      }, async () => {
        const listed = await browser.contextualIdentities.query({}).then(() => true, () => false)
        if (gone) return
        name = fmt.goneName(container, listed)
        write($('container'), name)
      })
    }
    if (name) write($('container'), name)
  }

  // a server has been seen set here since the page opened
  let managed = false
  // healthAt when this page first saw the exit down, and whether its own
  // Re-check has failed since
  /** @type {number | undefined} */
  let downAt
  let rechecked = false
  let poll = 0
  // a click and a poll tick can both find the exit up; navigate once
  let leaving = false
  // healthAt when a new circuit was asked for, until the check that follows has ended
  /** @type {number | undefined} */
  let circuitAt

  function leave () {
    leaving = true
    clearInterval(poll)
    location.replace(safeTarget)
  }

  // a takeover is per tab, so this page reads its own
  /** @type {number | undefined} */
  let tabId
  // Where the container in the address is not the tab's own, the page speaks
  // for its tab and nothing loads by itself.
  let foreign = false
  let gone = false
  // blocked as deleted, but Firefox lists the container
  let here = false
  /** @param {string} mine */
  const settle = (mine) => {
    if (!container || container === mine) return
    foreign = true
    container = mine
    opened = shown = 'unknown'
    early = false
    known = !container
  }
  const ownTab = browser.tabs.getCurrent().then((t) => {
    tabId = t && t.id
    settle((t && t.cookieStoreId) || '')
  }, () => settle(''))

  /** @param {StateSnapshot} st @returns {'wait' | 'go' | 'back' | 'stop'} */
  function follow (st) {
    last = st
    known = true
    const was = gone
    gone = st.removed === true
    if (gone) {
      const state = here ? 'container-held' : 'container-gone'
      if (here && shown !== state) nameIt()
      if (!here) {
        name = fmt.GONE.name
        write($('container'), name)
      }
      opened = shown = state
      back = false
      draw()
      write($('status'), '')
      return 'wait'
    }
    if (was) {
      // allowed without an exit or put on Force direct, so it only loads on a press
      opened = shown = foreign || onDirect(own(st)) ? 'unknown' : own(st) ? reason : 'container-freed'
      moved = false
      nameIt()
    }
    const step = fmt.blockedNext(opened, st, container, managed, tabId, shown, moved)
    // a page that was not stopped in this container leaves the loading to a press
    if (foreign && step.next === 'go') step.next = 'back'
    const c = own(st)
    if (c && !onDirect(c)) managed = true
    if (!c || c.health !== 'down') {
      downAt = undefined
      rechecked = false
    } else if (downAt === undefined) {
      downAt = c.healthAt
    }
    const mine = tabId !== undefined && Object.hasOwn(st.reroutedTabs || {}, String(tabId)) ? st.reroutedTabs[String(tabId)] : undefined
    const seen = mine && mine.id === container ? mine.via : undefined
    if (seen !== undefined) via = seen
    back = step.next === 'back'
    if (step.show && step.show !== shown) {
      render(step.show)
      // unlike a page opened on the failure this one still loads by itself,
      // unless another proxy holds the route
      write($('status'), step.show === 'no-exit-since-reset'
        ? 'The assignments were reset.'
        : QUIET.has(step.show)
          ? ''
          : step.show === 'rerouted'
            ? 'This page will not load by itself while the other proxy holds the route.'
            : 'The check failed. This page will still load by itself once one passes.')
    } else {
      draw()
    }
    return step.next
  }

  /** @param {StateSnapshot} st */
  function hint (st) {
    const text = shown === 'proxy-down' && fmt.tunnelHint(st, container, downAt, rechecked) ? HINT : ''
    // a live region reads out every write, changed or not
    write($('hint'), text)
  }

  /** @param {StateSnapshot} st @returns {Status} */
  const statusOf = st => fmt.status(own(st), { now: Date.now(), port: portOf(st, own(st)) })

  // after the user's own press the page says what stops the container now,
  // and still leaves the loading to a click
  /** @param {StateSnapshot} st */
  function catchUp (st) {
    const c = own(st)
    if (c && c.gate.open !== true && typeof c.gate.reason === 'string' && c.gate.reason !== shown && shown !== 'rerouted') {
      shown = c.gate.reason
      draw()
    }
  }

  options.addEventListener('click', async () => {
    if (shown === 'assignments-damaged') {
      const out = await browser.runtime.sendMessage({ cmd: 'openSettings', at: 'damaged' }).catch(() => null)
      if (out && out.ok) return
    }
    browser.runtime.openOptionsPage()
  })

  load.addEventListener('click', () => {
    if (safeTarget && !leaving) leave()
  })

  circuit.addEventListener('click', async () => {
    if (busy || !container) return
    await ownTab
    const before = last ? own(last) : undefined
    const out = await browser.runtime.sendMessage({ cmd: 'newCircuit', cookieStoreId: container, tabId }).catch(() => null)
    if (leaving) return
    if (out && out.ok) {
      circuitAt = before ? before.healthAt : undefined
      write($('status'), 'Checking again on a new circuit.')
    }
    tick().catch(() => null)
  })

  async function look () {
    /** @type {StateSnapshot} */
    const st = await browser.runtime.sendMessage({ cmd: 'getState', tabId })
    if (st.removed === true && container) here = await browser.contextualIdentities.get(container).then(() => true, () => false)
    return st
  }

  retry.addEventListener('click', async () => {
    if (busy) return
    if (shown === 'rerouted') {
      busy = true
      const st = await Promise.race([look().catch(() => null), new Promise(resolve => setTimeout(resolve, 1000))])
      busy = false
      if (leaving) return
      // the page still speaks of the exit, so what the container is on now is shown first
      if (st && managed && last && !onDirect(own(last)) && onDirect(own(st))) follow(st)
      else if (safeTarget) leave()
      return
    }
    busy = true
    circuitAt = undefined
    draw()
    /** @type {StateSnapshot} */
    let st
    try {
      await ownTab
      if (container) await browser.runtime.sendMessage({ cmd: 'probe', cookieStoreId: container, tabId })
      st = await look()
    } catch (e) {
      // a background that cannot answer would otherwise leave a dead button
      busy = false
      draw()
      write($('status'), `Bulkhead did not answer: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    if (leaving) return
    const next = follow(st)
    if ((next === 'go' || next === 'back') && safeTarget) {
      leave()
      return
    }
    busy = false
    const c = own(st)
    if (c && c.health === 'down') rechecked = true
    if (!st.ready && st.damaged) {
      opened = shown = 'assignments-damaged'
      moved = false
      draw()
      write($('status'), '')
      return
    }
    catchUp(st)
    draw()
    // with no container there is nothing to re-check
    write($('status'), !st.ready
      ? `Bulkhead is still starting. ${st.hydrateError ? `It cannot read its settings: ${st.hydrateError}` : ''}`.trim()
      : c
        ? shown === 'container-direct' ? '' : fmt.stillBlocked(statusOf(st))
        : container
          ? 'This container no longer has an exit set.'
          : 'This request had no container, so there is nothing to re-check. Turn off Strict mode in Settings if you need it through.')
    hint(st)
  })

  // The background probes on its own schedule; when the exit comes back, say
  // so instead of leaving a stale error page. A page that was only waiting
  // continues the navigation the user already asked for.
  async function tick () {
    await ownTab
    const st = await look()
    if (leaving || busy) return
    const next = follow(st)
    hint(st)
    const c = own(st)
    if (circuitAt !== undefined && c && c.healthAt !== circuitAt) {
      circuitAt = undefined
      catchUp(st)
      write($('status'), c.gate.open === true ? '' : fmt.stillBlocked(statusOf(st)))
    }
    if (next === 'wait') return
    clearInterval(poll)
    if (!container) return
    if (next === 'go' && safeTarget) {
      leave()
      return
    }
    if (next === 'stop') {
      // a page that was waiting must not go on promising to load
      write($('status'), shown === 'container-freed' || shown === 'container-direct' ? '' : 'This container no longer has an exit set.')
      return
    }
    if (!managed) return
    // the button carries the news; a second announcement next to it would
    // just compete, and any stale "Still blocked" line is now wrong
    write($('status'), '')
  }

  // a page with no container can only learn that it was stopped for damaged
  // settings, so only one stopped that early asks
  ownTab.then(() => {
    nameIt()
    draw()
    if (!(container || early)) return
    poll = setInterval(() => tick().catch(() => null), 2000)
    // a background that does not answer must not leave the page without its advice
    const show = () => {
      known = true
      draw()
    }
    const soon = setTimeout(show, 1000)
    tick().catch(() => null).then(() => {
      clearTimeout(soon)
      show()
    })
  })

  // Back can restore this page from the cache mid-leave. Its button has
  // to work again, but it must not leave by itself: that is a Back trap.
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted || !leaving) return
    leaving = false
    busy = false
    draw()
    write($('status'), retry.hidden
      ? ''
      : retry.textContent === 'Try again' ? 'Press Try again to load the page.' : 'Press Re-check and retry to load the page.')
  })
})()
