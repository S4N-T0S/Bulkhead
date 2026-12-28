'use strict'
/* global fmt, parts, providers, relaylib, createPicker */
// The exit picker of the popup and of the Settings dialog, a tab for each
// provider. An exit is assigned only by a press that names it, and every
// such press goes through choose().
;(function (root) {
  const { h, put, mark, tact, labelRow, circQuestion, muteBox, torFacts, torNotice, CIRCUITS } = parts

  /** @type {Record<string, string>} */
  const NAME = { mullvad: 'Mullvad', tor: 'Tor', custom: 'Custom' }
  const FACTS = 'What you get, and what you do not'
  const NO_LIST = 'Could not load the Mullvad server list. Check the Mullvad app is connected.'
  const NO_EXITS = 'No custom exits yet. A custom exit is your own SOCKS5 server, such as an SSH tunnel or a VPS.'
  const LOOK_TIP = 'Asks each port on this computer. Nothing leaves it.'
  const WEBRTC = ['This also turns on Block WebRTC leaks. ', 'Video calls stop working in every tab.']
  const CIRCUIT_SAID_MS = 12000

  /** @param {string} s */
  const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s

  /** @param {ProviderPickerOptions} o */
  function createProviderPicker (o) {
    const inPopup = o.where === 'popup'
    const prefix = inPopup ? 'pop' : 'dlg'
    // written only when it changes, so a redraw does not say it again
    const errors = h('div', { class: 'pp-error', role: 'alert' })
    const body = h('div', { class: 'pp-body' })
    const el = h('div', { class: 'ppick' }, errors, body)

    let snap = o.snapshot()
    let closed = false
    /** @type {{ el: HTMLElement, focus(): void } | null} */
    let servers = null

    const pk = {
      tab: 'mullvad',
      sel: '',
      touched: false,
      ports: false,
      listTop: 0,
      circAsk: false,
      circDone: false,
      facts: false,
      why: false,
      looking: false,
      looked: false,
      asked: false,
      listAsked: false,
      noticeGone: false,
      ask: '',
      /** @type {{ host: string, provider: string, label: string } | null} */
      leave: null,
      mute: false,
      openedAt: 0,
      busy: false,
      /** @type {'' | 'site' | 'all'} */
      circ: '',
      // undefined until the list has answered, null when it did not come
      /** @type {Relay[] | null | undefined} */
      relays: undefined
    }

    /** @returns {ContainerView | undefined} */
    const current = () => Object.hasOwn(snap.containers, o.store) ? snap.containers[o.store] : undefined
    const offered = () => snap.torEnabled ? ['mullvad', 'tor', 'custom'] : ['mullvad', 'custom']
    const exits = () => snap.customExits.filter(e => typeof e.id === 'string' && e.id !== '')
    const perSite = () => snap.torPerSite
    /** @returns {Record<string, { who: string, n: number }>} */
    const usedBy = () => {
      const names = Object.fromEntries(Object.entries(snap.names).map(([id, name]) => [id, fmt.shown(name)]))
      return Object.fromEntries([...relaylib.assignedElsewhere(snap.containers, o.store)].map(([host, ids]) => {
        const live = ids.filter(id => !snap.unlisted.includes(id))
        return [host, { who: fmt.nameList(fmt.usedBy(new Map([[host, live]]), names)[host], ids.length - live.length), n: ids.length }]
      }))
    }
    /** @param {string} host */
    const others = host => usedBy()[host] || { who: '', n: 0 }

    // names and ids come from storage, so nothing is found by a selector built from one
    /** @param {string} key @returns {HTMLElement | null} */
    function byKey (key) {
      for (const node of el.querySelectorAll('[data-k]')) {
        if (/** @type {HTMLElement} */ (node).dataset.k === key) return /** @type {HTMLElement} */ (node)
      }
      return null
    }

    /** @param {string} text */
    function setError (text) {
      if (errors.textContent === text) return
      errors.textContent = ''
      if (text) errors.append(h('div', { class: 'banner danger', text }))
    }

    /** @param {MouseEvent} e */
    const bounced = e => fmt.bounced(e.detail, pk.openedAt, performance.now())

    // a container that moves to another provider keeps its cookies, so that
    // move is confirmed first
    /** @param {{ host: string, provider: string, label: string }} next */
    function choose (next) {
      const cur = current()
      if (providers.asksCookieNote(cur && cur.provider, next.provider, snap.cookieNoteOff)) {
        Object.assign(pk, { leave: next, mute: false, ask: '', ports: false, circAsk: false, openedAt: performance.now() })
        draw({ sel: 'leave-stay', show: true })
        return
      }
      assign(next, false)
    }

    /** @param {{ host: string }} next @param {boolean} mute */
    async function assign (next, mute) {
      if (pk.busy) return
      pk.busy = true
      setError('')
      const out = await o.send({ cmd: 'assign', cookieStoreId: o.store, host: next.host, name: o.name })
      pk.busy = false
      if (closed) return
      if (!out || !out.ok) {
        setError(fmt.failed('assign', out, inPopup))
        await o.refresh()
        if (!closed) draw({ keep: true })
        return
      }
      if (mute) await o.send({ cmd: 'setFlag', name: 'cookieNoteOff', on: true })
      o.done()
    }

    /** @param {string} p @returns {{ text: string, level: string }} */
    function caption (p) {
      if (p === 'tor') return providers.torCaption(current(), snap.torPorts)
      if (p === 'custom') {
        const n = exits().length
        return { text: n ? (n === 1 ? '1 exit' : `${n} exits`) : 'none yet', level: '' }
      }
      if (pk.relays === null) return { text: 'no list', level: 'warn' }
      if (fmt.mullvadAllDown(snap.containers)) return { text: 'no answer', level: 'bad' }
      const n = pk.relays ? pk.relays.filter(r => r.active).length : snap.relays.count
      // a list never fetched is not one that did not load
      return { text: n || pk.relays ? `${n} servers` : pk.listAsked ? 'loading…' : 'not loaded yet', level: '' }
    }

    /** @param {string} p @param {{ tab?: boolean, sel?: string, show?: boolean, initial?: boolean }} [focus] */
    function selectTab (p, focus) {
      Object.assign(pk, { tab: p, sel: '', touched: false, ports: false, circAsk: false, facts: false, ask: '', leave: null, mute: false })
      draw(focus || { tab: true })
      if (p === 'tor') firstLook()
    }

    function tabStrip () {
      const ids = offered()
      const cur = current()
      const strip = h('div', { class: `ptabs${inPopup ? '' : ' roomy'}`, role: 'tablist', ariaLabel: 'Exit provider' })
      for (const p of ids) {
        const c = caption(p)
        const mine = Boolean(cur) && /** @type {ContainerView} */ (cur).provider === p
        put(strip, h('button', {
          type: 'button',
          class: `ptab ${c.level}`,
          role: 'tab',
          id: `${prefix}-tab-${p}`,
          dataK: `tab:${p}`,
          ariaSelected: String(p === pk.tab),
          ariaControls: `${prefix}-panel`,
          tabIndex: p === pk.tab ? 0 : -1,
          onclick: () => selectTab(p)
        },
        h('span', { class: 'ptab-top' }, mark(p, 18, true), h('span', { class: 'ptab-name', text: NAME[p] })),
        h('span', { class: 'ptab-cap' },
          mine ? h('span', { class: 'cur', ariaHidden: 'true', text: '✓ ' }) : null,
          c.level ? h('span', { ariaHidden: 'true', text: '! ' }) : null,
          c.text),
        mine ? h('span', { class: 'visually-hidden', text: ', in use here' }) : null))
      }
      strip.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
        const i = ids.indexOf(pk.tab)
        /** @type {Record<string, string>} */
        const to = { ArrowRight: ids[(i + 1) % ids.length], ArrowLeft: ids[(i + ids.length - 1) % ids.length], Home: ids[0], End: ids[ids.length - 1] }
        if (!Object.hasOwn(to, e.key)) return
        e.preventDefault()
        selectTab(to[e.key])
      })
      return strip
    }

    function serverList () {
      if (servers) return servers
      const cur = current()
      servers = createPicker({
        relays: pk.relays || [],
        recents: snap.recents,
        favorites: snap.favorites,
        currentHost: cur && cur.provider === 'mullvad' ? cur.host : '',
        assigned: usedBy(),
        onFavorite: (host, on) => {
          o.send({ cmd: 'favorite', host, on })
        },
        onPick: host => choose({ host, provider: 'mullvad', label: host === 'mullvad-direct' ? 'the Mullvad tunnel exit' : host }),
        onQuery: q => providers.alsoMatches(q, snap).map(x => h('button', { type: 'button', class: 'linkbtn', text: x.text, onclick: () => selectTab(x.tab, x.host ? { sel: `row:${x.host}`, show: true } : { tab: true }) }))
      })
      return servers
    }

    function mullvadPanel () {
      const panel = h('div', { class: 'ppanel' })
      const down = fmt.mullvadAllDown(snap.containers)
      if (down) {
        panel.classList.add('tight')
        put(panel, h('div', { class: 'banner danger', text: fmt.ALL_MULLVAD_DOWN }))
      }
      if (pk.relays === undefined) {
        put(panel, h('div', { class: 'picker-empty', text: 'Loading server list…' }))
        return { el: panel, focus: null }
      }
      // with every server down the banner above has said what to look at
      if (pk.relays === null && !down) put(panel, h('div', { class: 'banner danger', text: NO_LIST }))
      const list = serverList()
      put(panel, list.el, h('div', { class: 'checkline' },
        h('details', { open: pk.why, ontoggle: (/** @type {Event} */ e) => {
          const box = /** @type {HTMLDetailsElement} */ (e.target)
          if (box.isConnected) pk.why = box.open
        } }, h('summary', { dataK: 'why', text: fmt.MULLVAD_CHECK[0] }), h('p', { text: fmt.MULLVAD_CHECK[1] }))))
      return { el: panel, focus: () => list.focus() }
    }

    // asking a port leaves a line in tor's own log, so the tab asks once and
    // after that only when the user says so
    function firstLook () {
      if (pk.asked) return
      pk.asked = true
      look(false)
    }

    /** @param {boolean} pressed */
    async function look (pressed) {
      if (pk.looking || !snap.torEnabled) return
      pk.looking = true
      if (pressed) o.say('')
      draw({ keep: true })
      // a press may start a port's chosen check, and this button says nothing
      // leaves the computer, so it is not sent as one
      await o.send({ cmd: 'lookForTor' })
      pk.looking = false
      if (pressed) pk.looked = true
      await o.refresh()
      if (closed) return
      draw({ keep: true })
      if (pressed) o.say('Checked each port just now.')
    }

    /** @param {TorPortView} p @returns {string} */
    function portName (p) {
      if (!p.user) return p.id === 'browser' ? fmt.torName({ host: 'tor:browser' }) : ''
      // one added with no name was labelled by its port, and the row says the port already
      return p.label && p.label !== `port ${p.port}` ? p.label : ''
    }

    /** @param {TorPortView} p @returns {unknown[] | null} */
    function named (p) {
      const name = portName(p)
      if (!name) return null
      return p.user ? [h('span', { class: 'visually-hidden', text: 'your label: ' }), h('span', { class: 'yours', text: name })] : [name]
    }

    /** @param {TorPortView} p @returns {{ text: string, bad: boolean }} */
    function seen (p) {
      if (p.found === true) return { text: 'answers like Tor', bad: false }
      // a closed Tor Browser is the ordinary case, so red is for a Tor that containers wait for
      if (p.found === false) return { text: pk.looked ? 'still nothing listening' : 'nothing listening', bad: others(`tor:${p.id}`).n > 0 }
      return { text: p.found === undefined && pk.looking ? 'asking…' : 'cannot tell', bad: false }
    }

    /** @param {'site' | 'all'} scope @param {ContainerView} cur */
    function circuitBlock (scope, cur) {
      const mine = providers.torPortOf(cur, snap.torPorts)
      const dead = Boolean(mine) && /** @type {TorPortView} */ (mine).found === false
      const site = scope === 'site'
      const words = fmt.circuitWords({
        perSite: perSite(),
        scope,
        name: o.name,
        asked: pk.circ,
        since: site && snap.tab ? snap.tab.since : snap.circuits[o.store],
        now: Date.now()
      })
      return h('div', { class: 'curblock row' },
        h('span', { class: 'grow', text: `${words.text}.` }),
        h('button', { type: 'button', dataK: 'newcirc', ariaLabel: words.name, ariaDisabled: dead ? 'true' : null, title: words.tip, text: words.button, onclick: async () => {
          if (dead) return
          setError('')
          const out = await o.send({ cmd: 'newCircuit', cookieStoreId: o.store, ...(o.tabId === undefined ? {} : { tabId: o.tabId }) })
          if (closed) return
          if (!out || !out.ok) {
            setError(fmt.failed('circuit', out))
            return
          }
          pk.circ = site && perSite() ? 'site' : 'all'
          setTimeout(() => {
            pk.circ = ''
            if (!closed) draw({ keep: true })
          }, CIRCUIT_SAID_MS)
          await o.refresh()
          if (closed) return
          draw({ sel: 'newcirc' })
          o.say(`${fmt.circuitWords({ perSite: perSite(), scope, name: o.name, asked: pk.circ, now: Date.now() }).text}.`)
        } }))
    }

    function torPanel () {
      const cur = current()
      const ports = snap.torPorts
      pk.sel = providers.torPick(pk.sel, pk.touched, cur, ports)
      const chosen = ports.find(p => p.id === pk.sel)
      const onTor = Boolean(cur) && /** @type {ContainerView} */ (cur).provider === 'tor'
      const own = providers.torPortOf(cur, ports)
      /** @param {TorPortView} p */
      const mine = p => Boolean(own) && /** @type {TorPortView} */ (own).id !== '' && /** @type {TorPortView} */ (own).id === p.id
      const noticed = snap.torNoticeDone || pk.noticeGone || onTor
      const panel = h('div', { class: `ppanel torpanel${noticed ? '' : ' first'}` })
      if (!noticed) put(panel, torNotice(dismissNotice))
      if (!chosen) return { el: panel, focus: null }

      const acting = !onTor || !mine(chosen)
      const moving = onTor && acting
      const it = fmt.plain(o.name).length > 18 ? 'this container' : o.name
      // these lines wrap inside the box, so a name gets less room than on the button
      const short = o.store.startsWith('firefox-container-') && fmt.plain(o.name).length <= 12
      /** @param {string} rest @param {string} [is] */
      const held = (rest, is) => short ? `${o.name} ${is || (acting ? 'will be' : 'stays')} blocked ${rest}` : `Blocked ${rest}`
      const lost = ports.every(p => p.found === false)
      const rtcLine = acting && o.webrtcOn() === false
      if (rtcLine) panel.classList.add('tight')
      if (!inPopup) {
        put(panel, h('p', { class: 'sub' }, 'Tor picks the exit. For a fixed country: ',
          h('button', { type: 'button', class: 'linkbtn', dataK: 'to-mullvad', text: 'Mullvad servers', onclick: () => selectTab('mullvad', { initial: true }) })))
      }

      const lookAgain = () => look(true)
      let torRow
      if (pk.ports) {
        const shut = () => {
          pk.ports = false
          draw({ sel: 'port' })
        }
        // more ports than fit scroll inside the list, so a port added in Settings
        // never pushes the button out of the popup
        const fits = !inPopup ? 6 : noticed ? 3 : rtcLine ? 1 : 2
        const group = h('div', { class: `portlist${ports.length > fits ? ` capped${['', ' one', ' two'][fits] || ''}` : ''}`, role: 'radiogroup', ariaLabel: 'Which Tor' })
        for (const p of ports) {
          const f = seen(p)
          const name = named(p)
          put(group, h('button', {
            type: 'button',
            class: 'portrow',
            role: 'radio',
            ariaChecked: String(p.id === pk.sel),
            tabIndex: p.id === pk.sel ? 0 : -1,
            dataK: `row:tor:${p.id}`,
            title: p.user && portName(p) ? `your label: ${p.label}` : null,
            onclick: () => {
              pk.sel = p.id
              shut()
            }
          },
          h('b', { text: `Port ${p.port}` }), ' ',
          h('span', { class: 'nm' }, name, mine(p) ? `${name ? ' · ' : ''}in use here` : null), ' ',
          h('span', { class: `st${f.bad ? ' bad' : ''}`, text: f.text })))
        }
        group.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
          const i = ports.findIndex(p => p.id === pk.sel)
          /** @type {Record<string, number>} */
          const to = { ArrowDown: (i + 1) % ports.length, ArrowUp: (i + ports.length - 1) % ports.length, Home: 0, End: ports.length - 1 }
          if (!Object.hasOwn(to, e.key)) return
          e.preventDefault()
          pk.sel = ports[to[e.key]].id
          draw({ sel: `row:tor:${pk.sel}`, show: true })
        })
        const top = pk.listTop
        const atEnd = () => group.classList.toggle('end', group.scrollTop + group.clientHeight >= group.scrollHeight - 1)
        group.addEventListener('scroll', () => {
          pk.listTop = group.scrollTop
          atEnd()
        })
        // a redraw must not lose the place in a list that scrolls, nor hide the chosen row
        queueMicrotask(() => {
          group.scrollTop = top
          const on = /** @type {HTMLElement | null} */ (group.querySelector('[aria-checked="true"]'))
          if (on && on.offsetTop < group.scrollTop) group.scrollTop = on.offsetTop
          else if (on && on.offsetTop + on.offsetHeight > group.scrollTop + group.clientHeight) group.scrollTop = on.offsetTop + on.offsetHeight - group.clientHeight
          atEnd()
        })
        torRow = labelRow('Tor', h('b', { text: 'Which port' }), tact('port', 'Close', 'up', shut, { ariaLabel: 'Close the list of ports', ariaExpanded: 'true' }))
        put(torRow, h('dd', { class: 'ports' }, group,
          h('div', { class: 'porttail' },
            tact('look', 'Look again', '', lookAgain, { title: LOOK_TIP, ariaDisabled: pk.looking ? 'true' : null }),
            tact('tor-add', 'Add a port', 'out', () => o.toSettings('tor-add'), { ariaLabel: 'Add a port, in Settings' }))))
      } else {
        const unknown = chosen.found === null || (chosen.found === undefined && !pk.looking)
        const words = unknown ? 'cannot tell if Tor is there' : chosen.found === undefined ? 'asking the port…' : seen(chosen).text
        const then = chosen.found === false
          ? held(`until ${chosen.id === 'browser' ? 'Tor Browser is open' : 'a Tor runs there'}.`)
          : unknown && acting ? held('if nothing is listening.', 'is') : ''
        const name = named(chosen)
        torRow = labelRow('Tor', h('b', { text: `Port ${chosen.port}` }),
          tact('port', 'Change', 'down', () => {
            pk.ports = true
            pk.circAsk = false
            draw({ sel: `row:tor:${pk.sel}`, show: true })
          }, { ariaLabel: 'Change which Tor', ariaExpanded: 'false' }),
          [h('span', { id: `${prefix}-torline`, title: chosen.user && portName(chosen) ? `your label: ${chosen.label}` : null },
            name ? [name, `, ${words}`] : cap(words), mine(chosen) ? ' · in use here' : '', then ? `. ${then}` : ''),
          lost && (noticed || !pk.circAsk)
            ? h('div', null, h('button', { type: 'button', dataK: 'look', title: LOOK_TIP, ariaDisabled: pk.looking ? 'true' : null, text: 'Look again', onclick: lookAgain }))
            : null])
      }

      const ck = fmt.checksCell({ provider: 'tor', check: chosen.check, own: chosen.own }, chosen)
      const local = chosen.check === 'local'
      const sees = providers.asksOnion(chosen) ? 'No ordinary website is contacted.' : 'It sees the exit address.'
      let under = `${acting ? `${held('until it answers.')} ` : ''}${sees}`
      if (ck.who === 'Not set') under = `${fmt.checkWords('tor', chosen).text}.`
      else if (local) under = chosen.found === null ? 'Bulkhead cannot ask this port.' : 'Nothing leaves it.'
      const checkRow = labelRow('Check',
        [h('b', { class: ck.warn ? 'warnword' : null, text: ck.who }), ck.when && !local ? [' ', h('span', { class: 'when', text: ck.when })] : null],
        chosen.id
          ? tact(`chk:tor:${chosen.id}`, 'Change', 'out', () => o.toSettings(`checks:tor:${chosen.id}`), { ariaLabel: `Change check for ${fmt.torName({ host: `tor:${chosen.id}` })} on port ${chosen.port}, in Settings` })
          : null,
        under)

      const per = perSite()
      const circRow = pk.circAsk
        ? circQuestion(per, e => setCircuits(!per, e), () => {
            pk.circAsk = false
            draw({ sel: 'circ' })
          }, true)
        : labelRow(CIRCUITS.label, h('b', { text: per ? CIRCUITS.perSite : CIRCUITS.perContainer }),
            tact('circ', 'Change', 'down', () => {
              pk.circAsk = true
              pk.openedAt = performance.now()
              pk.ports = false
              draw({ sel: 'circ-no', show: true })
            }, { ariaLabel: CIRCUITS.ask }),
            h('span', { class: 'alltor', text: pk.circDone ? CIRCUITS.changed : CIRCUITS.all }))
      put(panel, h('dl', { class: 'torrows pick' }, torRow, checkRow, circRow))

      if (rtcLine) put(panel, h('p', { class: 'sub' }, WEBRTC[0], h('strong', { text: WEBRTC[1] })))
      // the port on the button is the one it was drawn with, whatever a late look says
      const target = { host: `tor:${chosen.id}`, provider: 'tor', label: `Tor on port ${chosen.port}` }
      put(panel, h('div', { class: 'gorow' },
        acting
          ? h('button', {
              type: 'button',
              class: 'primary',
              dataK: 'tor-yes',
              dataPress: 'acts',
              ariaLabel: moving ? `Move ${o.name} to ${fmt.torName({ host: target.host })}, port ${chosen.port}` : `Use Tor for ${o.name}`,
              ariaDescribedby: chosen.found === false && !pk.ports ? `${prefix}-torline` : null,
              ariaDisabled: pk.busy ? 'true' : null,
              text: moving ? `Move ${it} to port ${chosen.port}` : `Use Tor for ${it}`,
              onfocus: () => {
                pk.touched = true
              },
              onclick: () => choose(target)
            })
          : circuitBlock(inPopup && snap.tab ? 'site' : 'all', /** @type {ContainerView} */ (cur)),
        h('button', { type: 'button', class: 'qbtn', dataK: 'facts', title: FACTS, ariaLabel: FACTS, text: '?', onclick: () => {
          pk.facts = true
          draw()
        } })))
      return { el: panel, focus: () => {
        const to = byKey('port')
        if (to) to.focus()
      } }
    }

    async function dismissNotice () {
      pk.noticeGone = true
      draw({ sel: pk.leave ? 'leave-stay' : 'tor-yes' })
      await o.send({ cmd: 'setFlag', name: 'torNoticeDone', on: true })
    }

    /** @param {boolean} on @param {MouseEvent} e */
    async function setCircuits (on, e) {
      if (bounced(e)) return
      setError('')
      o.say('')
      const out = await o.send({ cmd: 'setTorPerSite', on })
      if (closed) return
      pk.circAsk = false
      if (!out || !out.ok) {
        setError(fmt.failed('setting', out))
        draw({ sel: 'circ' })
        return
      }
      pk.circDone = true
      await o.refresh()
      if (closed) return
      draw({ sel: 'circ' })
      o.say(CIRCUITS.said(on))
    }

    function customPanel () {
      const panel = h('div', { class: 'ppanel' })
      const cur = current()
      const list = exits()
      if (!list.length) {
        put(panel, h('div', { class: 'picker-empty' }, h('p', { text: NO_EXITS })))
      } else {
        put(panel, h('div', { class: 'picker-city', text: 'Your exits' }))
        const rows = h('div', { class: 'pp-list' })
        for (const e of list) {
          const host = `custom:${e.id}`
          const shared = others(host)
          const isCur = Boolean(cur) && /** @type {ContainerView} */ (cur).host === host
          const asking = pk.ask === host
          const needAsk = shared.n > 0 && !isCur
          const check = fmt.checkWords('custom', e)
          const target = { host, provider: 'custom', label: e.label }
          put(rows, h('div', { class: `picker-rowwrap${asking ? ' open' : ''}` },
            h('button', {
              type: 'button',
              class: 'picker-row two',
              dataK: `row:${host}`,
              dataPress: 'acts',
              ariaCurrent: isCur ? 'true' : null,
              ariaExpanded: needAsk ? String(asking) : null,
              ariaControls: asking ? `${prefix}-share` : null,
              onclick: (/** @type {MouseEvent} */ ev) => {
                if (!needAsk) return choose(target)
                if (asking && bounced(ev)) return
                pk.ask = asking ? '' : host
                pk.openedAt = performance.now()
                draw({ sel: asking ? `row:${host}` : 'share-keep', show: !asking })
              }
            },
            h('span', { class: 'l1' }, isCur ? h('span', { ariaHidden: 'true', text: '✓' }) : null, h('span', { class: 'nm', text: e.label }), h('span', { class: 'addr', text: `${e.host}:${e.port}` })),
            h('span', { class: 'l2' }, check.warn ? h('span', { class: 'warnword', text: check.text }) : check.text),
            shared.n ? h('span', { class: 'l2', text: `used by ${shared.who}` }) : null)))
          if (asking) {
            put(rows, h('div', { class: 'picker-confirm', id: `${prefix}-share`, role: 'group', ariaLabel: `Share ${e.label}?` },
              h('p', { text: `Already used by ${shared.who}. Share it and ${shared.n > 1 ? 'all of them' : 'both'} come out at the same address, which links them together.` }),
              h('div', { class: 'row' },
                h('button', { type: 'button', dataK: 'share-keep', text: 'Keep looking', onclick: () => {
                  pk.ask = ''
                  draw({ sel: `row:${host}` })
                } }),
                h('button', { type: 'button', class: 'quiet', dataK: 'share-go', dataPress: 'takes', text: 'Share anyway', onclick: (/** @type {MouseEvent} */ ev) => {
                  if (!bounced(ev)) choose(target)
                } }))))
          }
        }
        rows.addEventListener('keydown', (/** @type {KeyboardEvent} */ ev) => {
          if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return
          const all = /** @type {HTMLElement[]} */ ([...rows.querySelectorAll('.picker-row')])
          const active = /** @type {HTMLElement} */ (document.activeElement)
          let i = all.indexOf(active)
          if (active.closest('.picker-confirm')) {
            i = all.findIndex(r => r.dataset.k === `row:${pk.ask}`)
            ev.preventDefault()
            const to = ev.key === 'ArrowDown' && all[i + 1] ? all[i + 1] : all[i]
            pk.ask = ''
            draw({ sel: to ? to.dataset.k : undefined, show: true })
            return
          }
          if (i === -1) return
          ev.preventDefault()
          const next = all[ev.key === 'ArrowDown' ? i + 1 : i - 1]
          if (next) next.focus()
        })
        put(panel, rows)
      }
      const words = inPopup
        ? (list.length ? 'Add or edit in Settings' : 'Add one in Settings')
        : (list.length ? 'Add or edit custom exits' : 'Add a custom exit')
      put(panel, h('div', null, h('button', { type: 'button', class: list.length ? 'quiet' : '', dataK: 'cx-add', text: words, onclick: () => o.toSettings('custom') })))
      return { el: panel, focus: () => {
        const to = /** @type {HTMLElement | null} */ (panel.querySelector('.picker-row[aria-current="true"]')) || /** @type {HTMLElement | null} */ (panel.querySelector('.picker-row')) || byKey('cx-add')
        if (to) to.focus()
      } }
    }

    /** @param {ContainerView} cur @param {{ host: string, provider: string, label: string }} next */
    function leavePanel (cur, next) {
      const words = fmt.cookieWords(o.name, cur, next.label)
      const first = pk.tab === 'tor' && !(snap.torNoticeDone || pk.noticeGone)
      return h('div', { class: `ppanel${first ? ' torpanel first' : ''}` },
        first ? torNotice(dismissNotice) : null,
        h('div', { class: 'pp-edit ask', role: 'group', ariaLabel: words.group },
          h('p', null, h('strong', { text: words.lead }), words.text),
          muteBox('leave-mute', pk.mute, (on) => {
            pk.mute = on
          }, fmt.MUTE),
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'primary', dataK: 'leave-go', dataPress: 'takes', ariaDisabled: pk.busy ? 'true' : null, text: words.go, onclick: (/** @type {MouseEvent} */ ev) => {
              if (!bounced(ev)) assign(next, pk.mute)
            } }),
            h('button', { type: 'button', class: 'quiet', dataK: 'leave-stay', text: words.stay, onclick: () => {
              pk.leave = null
              pk.mute = false
              draw(pk.tab === 'tor' ? { sel: 'tor-yes' } : { tab: true })
            } }))))
    }

    /** @param {{ tab?: boolean, sel?: string, show?: boolean, initial?: boolean, keep?: boolean }} [focus] */
    function draw (focus = {}) {
      if (closed) return
      snap = o.snapshot()
      // "Offer Tor" went off under an open Tor tab
      if (!offered().includes(pk.tab)) Object.assign(pk, { tab: 'mullvad', sel: '', touched: false, ports: false, circAsk: false, facts: false, leave: null, mute: false })
      if (providers.wantsList(pk.tab, pk.listAsked)) loadList(focus.initial === true)
      const active = /** @type {HTMLElement | null} */ (document.activeElement)
      const inside = Boolean(active) && body.contains(active)
      const was = focus.keep && inside ? /** @type {HTMLElement} */ (active).dataset.k || '' : ''
      // the list of servers is the same node across redraws, with what was typed into its search
      const kept = focus.keep && inside && servers && servers.el.contains(active) ? active : null
      const cur = current()
      // the exit it would have left has gone meanwhile, and a first exit is not asked about
      if (pk.leave && !cur) pk.leave = null
      if (!inPopup) o.head(`Exit for ${o.name}`, fmt.nowWords(cur))

      if (pk.facts && pk.tab === 'tor' && !pk.leave) {
        body.replaceChildren(
          h('div', { class: 'row backbar pp-head' },
            h('button', { type: 'button', class: 'quiet', dataK: 'facts-back', text: '‹ Back', onclick: () => {
              pk.facts = false
              draw({ sel: 'facts' })
            } }),
            h('span', { class: 'sub title grow', text: FACTS })),
          h('div', { class: `pp${inPopup ? '' : ' in-dialog'}` },
            h('div', { class: 'factsbox', role: 'group', ariaLabel: FACTS }, torFacts(perSite(), inPopup),
              h('p', { class: 'sub', text: inPopup ? 'The full list is on the Tor card in Settings.' : 'The same list stays on the Tor card in Settings.' }))))
        const back = byKey('facts-back')
        if (back && !was) back.focus()
        else if (back && was) (byKey(was) || back).focus({ preventScroll: true })
        return
      }

      /** @type {{ el: HTMLElement, focus: (() => void) | null }} */
      let panel
      if (pk.leave && cur) panel = { el: leavePanel(cur, pk.leave), focus: null }
      else if (pk.tab === 'tor') panel = torPanel()
      else if (pk.tab === 'custom') panel = customPanel()
      else panel = mullvadPanel()
      panel.el.id = `${prefix}-panel`
      panel.el.tabIndex = -1
      panel.el.setAttribute('role', 'tabpanel')
      panel.el.setAttribute('aria-labelledby', `${prefix}-tab-${pk.tab}`)

      body.replaceChildren(...[
        inPopup
          ? h('div', { class: 'row backbar pp-head' },
              h('button', { type: 'button', class: 'quiet', dataK: 'back', text: '‹ Back', onclick: () => o.close() }),
              h('span', { class: 'sub title grow', text: `Exit for ${o.name}`, title: o.name }),
              h('span', { class: 'sub now', text: fmt.nowWords(cur) }))
          : null,
        h('div', { class: `pp${inPopup ? '' : ' in-dialog'}` }, tabStrip(), panel.el)
      ].filter(Boolean))

      const tab = byKey(`tab:${pk.tab}`)
      /** @param {HTMLElement | null} to @param {boolean} [show] */
      const go = (to, show) => (to || tab || panel.el).focus({ preventScroll: !show })
      if (focus.tab) go(null)
      else if (focus.sel) go(byKey(focus.sel), focus.show)
      else if (focus.initial) panel.focus ? panel.focus() : go(null, true)
      else if (kept) kept.focus({ preventScroll: true })
      else if (was) {
        const to = byKey(was)
        if (to) to.focus({ preventScroll: true })
      }
      if (inside && !el.contains(document.activeElement)) go(null)
    }

    // A look that answers late must not move a choice the user has touched. A
    // click counts too, since a press made by other software can come without
    // the pointer or the key.
    for (const type of ['pointerdown', 'keydown', 'click']) {
      body.addEventListener(type, (/** @type {Event} */ e) => {
        const at = /** @type {Element} */ (e.target)
        if (pk.tab === 'tor' && at.closest && at.closest('[role="tabpanel"]')) pk.touched = true
      }, true)
    }

    const cur = current()
    pk.tab = providers.openingTab(o.tab, cur && cur.provider, snap.containers, offered())

    // asked for by the Mullvad tab alone, so a picker opened on Tor fetches nothing
    /** @param {boolean} opening */
    function loadList (opening) {
      pk.listAsked = true
      o.loadRelays().then(res => res && Array.isArray(res.relays) ? res.relays : null, () => null).then((relays) => {
        if (closed) return
        pk.relays = relays
        servers = null
        const waiting = opening && pk.tab === 'mullvad' && !pk.leave && document.activeElement === byKey('tab:mullvad')
        draw(waiting ? { initial: true } : { keep: true })
      })
    }

    return {
      el,
      open () {
        draw({ initial: true })
        if (pk.tab === 'tor') firstLook()
      },
      update () {
        draw({ keep: true })
      },
      close () {
        closed = true
      }
    }
  }

  root.createProviderPicker = createProviderPicker
})(globalThis)
