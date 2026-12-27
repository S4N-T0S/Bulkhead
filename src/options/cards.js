'use strict'
/* global fmt, parts, cardForms, resetCard */
// The provider cards of the settings page: Mullvad, Tor and Custom exits.
// A press on them only sends a message, and the answer is what gets shown.
;(function (root) {
  const { h, rich, mark, torFacts } = parts
  const { chooser, exitForm, torForm, checkLine, checkDraft } = cardForms

  const MULLVAD_NEEDS = 'Needs the Mullvad app connected. These servers only answer inside its tunnel, and the Mullvad tunnel exit follows whichever server the app is on.'
  const OFFER_ON = 'Lists Tor in the picker and looks for it on this computer.'
  const OFFER_OFF = 'Tor is off. It is not in the picker, and Bulkhead does not look for it on this computer.'
  const ABOUT = [
    '**Bulkhead does not install or start Tor.** It only uses a Tor that is already running on this computer: tor on port 9050, Tor Browser\'s Tor on port 9150 while Tor Browser is open, or a port you add below.',
    '**Tor through Bulkhead is less safe than Tor Browser.** Bulkhead routes a container through Tor and changes nothing else about Firefox. Sites can still try to fingerprint it, and how much they learn depends on how your Firefox is set up. Tor Browser is built so that its users look alike. If you need anonymity, use Tor Browser.'
  ]
  const PER_SITE = ['Each site in a Tor container takes its own path through Tor, called a circuit, as in Tor Browser. ', 'Sites see different addresses, so a site that signs you in through another site may ask you again.', ' With it off, the sites in a container share one circuit.']
  const TOR_CLOSING = [
    'Bulkhead looks for Tor by asking the port, and that request never leaves this computer. Each look leaves one warning line in Tor\'s own log, so it looks only when you open the Tor tab of a picker, when you press Look again or Re-check, after an error, and when it blocks a page because nothing was listening.',
    'Tor picks the exit. Bulkhead cannot set a country or a relay. The Tor Project\'s own advice for a fixed exit country is to use a VPN.',
    'Tor is a trademark of The Tor Project. Bulkhead is not affiliated with or endorsed by The Tor Project.'
  ]
  const CUSTOM_INTRO = 'Your own SOCKS5 servers, such as an SSH tunnel or a VPS. You choose who checks each one, or that nobody does.'

  /** @type {HTMLElement} */
  let mount
  /** @type {HTMLElement} */
  let said
  /** @type {(msg: object) => Promise<any>} */
  let send
  /** @type {() => Promise<unknown>} */
  let refresh
  /** @type {(id: string) => string} */
  let nameOf
  /** @type {(id: string) => boolean} */
  let goneOf
  /** @type {StateSnapshot | null} */
  let snap = null

  const ui = {
    tor: '',
    /** @type {{ label: string, port: string, error: string, busy: boolean } | null} */
    torDraft: null,
    /** @type {Record<string, any>} */
    drafts: {},
    add: false,
    /** @type {Set<string>} */
    edit: new Set(),
    /** @type {Set<string>} */
    checks: new Set(),
    /** @type {Record<string, string>} */
    flash: {},
    facts: false,
    /** @type {Record<string, boolean>} */
    busy: {},
    /** @type {Record<string, boolean>} */
    held: {}
  }
  // built once per opening and never replaced while open, so what was typed
  // and an open list outlive the redraws
  /** @type {Map<string, { el: HTMLElement, patch: () => void }>} */
  const forms = new Map()
  /** @type {Map<string, { el: HTMLElement, patch: () => void }>} */
  const choosers = new Map()

  const world = () => ({ snapshot: /** @type {StateSnapshot} */ (snap), nameOf, goneOf })
  const customOpen = () => ui.add || ui.edit.size > 0 || ui.checks.size > 0
  /** @param {string} name @param {boolean} stored */
  const held = (name, stored) => Object.hasOwn(ui.held, name) ? ui.held[name] : stored
  const exits = () => (snap ? snap.customExits : []).filter(e => typeof e.id === 'string' && e.id !== '')
  /** @param {string} key */
  const exitOf = key => exits().find(e => `custom:${e.id}` === key)
  /** @param {string} key */
  const portOf = key => (snap ? snap.torPorts : []).find(p => `tor:${p.id}` === key)

  // keys and names come from storage, so an element is found by comparing its
  // key and never by a selector built from one
  /** @param {string} key @returns {HTMLElement | null} */
  function byKey (key) {
    for (const el of mount.querySelectorAll('[data-k]')) {
      if (/** @type {HTMLElement} */ (el).dataset.k === key) return /** @type {HTMLElement} */ (el)
    }
    return null
  }

  /** @param {string | string[]} keys @param {boolean} [show] scroll to it, for what a press has just opened */
  function focusOn (keys, show) {
    for (const key of [keys].flat()) {
      const el = byKey(key)
      if (!el) continue
      el.focus({ preventScroll: !show })
      return el
    }
    return null
  }

  /** @param {string} text */
  function say (text) {
    if (said.textContent !== text) said.textContent = text
  }

  // Firefox has no event for a select's list opening, but it does say whether one is open
  /** @param {Element} el @returns {boolean} */
  function listOpen (el) {
    if (el.tagName !== 'SELECT') return false
    try {
      return el.matches(':open')
    } catch {
      return false
    }
  }

  function pruneTor () {
    if (!ui.tor) return
    if (!held('torEnabled', /** @type {StateSnapshot} */ (snap).torEnabled) || (ui.tor.startsWith('tor:') && !portOf(ui.tor))) closeTor()
  }

  function pruneCustom () {
    for (const key of [...ui.edit, ...ui.checks]) {
      if (!exitOf(key)) forget(key)
    }
  }

  /** @param {string} name @param {boolean} value */
  function release (name, value) {
    if (ui.held[name] === value) delete ui.held[name]
  }

  /** @param {string} key */
  function forget (key) {
    forms.delete(key)
    choosers.delete(key)
    ui.edit.delete(key)
    ui.checks.delete(key)
    delete ui.drafts[key]
    delete ui.flash[key]
  }

  function closeTor () {
    if (ui.tor.startsWith('tor:')) delete ui.drafts[ui.tor]
    ui.tor = ''
  }

  // The Custom exits card is left where it is while a form or a chooser is
  // open on it, unless the press was on that card itself.
  /** @param {{ keep?: boolean, cx?: boolean, sel?: string | string[], show?: boolean }} [focus] */
  function draw (focus = {}) {
    if (!snap || !mount) return
    const active = /** @type {any} */ (document.activeElement)
    const old = mount.children.length === 3 ? [...mount.children] : null
    const stay = old && !focus.cx && customOpen() ? old[2] : null
    const within = active && mount.contains(active) && !(stay && stay.contains(active)) ? active : null
    // replacing a select closes its list, so this waits while one is open
    if (focus.keep && within && listOpen(within)) return
    let caret = null
    try {
      if (within && typeof within.selectionStart === 'number') caret = [within.selectionStart, within.selectionEnd]
    } catch {}
    const key = within ? within.dataset.k : ''
    pruneTor()
    if (!stay) pruneCustom()
    const next = [cardMullvad(), cardTor(), stay || cardCustom()]
    if (!old) mount.replaceChildren(...next)
    else {
      next.forEach((card, i) => {
        // a card that would come out the same is left, focus and all
        if (card !== old[i] && !(focus.keep && old[i].isEqualNode(card))) old[i].replaceWith(card)
      })
    }
    for (const f of forms.values()) f.patch()
    for (const c of choosers.values()) c.patch()
    if (focus.sel) focusOn(focus.sel, focus.show)
    else if (key && !mount.contains(document.activeElement)) {
      const el = /** @type {any} */ (focusOn(key))
      if (el && caret) {
        try {
          el.setSelectionRange(caret[0], caret[1])
        } catch {}
      }
    }
  }

  /** @param {{ cx?: boolean, sel?: string | string[] }} focus */
  async function changed (focus) {
    await refresh()
    draw(focus)
  }

  /** @param {Event} e */
  function clearFlash (e) {
    const target = /** @type {Element} */ (e.target)
    const card = target.closest ? target.closest('section.card') : null
    if (!card || !target.closest('button, select, summary, input[type="checkbox"]')) return
    const prefix = card.id === 'card-tor' ? 'tor:' : card.id === 'card-custom' ? 'custom:' : ''
    if (!prefix) return
    for (const k of Object.keys(ui.flash)) {
      if (k.startsWith(prefix) || ((k === 'offer' || k === 'persite') && prefix === 'tor:')) delete ui.flash[k]
    }
    for (const line of card.querySelectorAll('[data-flash]')) line.remove()
  }

  /** @param {string} key @returns {HTMLElement | null} */
  function flashLine (key) {
    return ui.flash[key] ? h('div', { class: 'banner warn', role: 'alert', dataFlash: '', text: ui.flash[key] }) : null
  }

  /** @param {string} provider @param {string} title @param {string} state @param {...unknown} actions */
  function cardHead (provider, title, state, ...actions) {
    return h('div', { class: 'row cardhead' }, mark(provider, 22), h('h2', { text: title }), h('span', { class: 'sub grow', text: state }), actions)
  }

  /** @param {string} key @param {string} idle @param {string} busy @param {() => void} press */
  function busyButton (key, idle, busy, press) {
    // aria-disabled, since disabled would drop the button's focus
    return h('button', { type: 'button', dataK: key, ariaDisabled: ui.busy[key] ? 'true' : null, text: ui.busy[key] ? busy : idle, onclick: () => {
      if (!ui.busy[key]) press()
    } })
  }

  function cardMullvad () {
    const s = /** @type {StateSnapshot} */ (snap)
    const { count, ts, notices } = s.relays
    const age = fmt.timeAgo(ts, Date.now())
    const mullvad = Object.values(s.containers).filter(c => c.provider === 'mullvad')
    const down = mullvad.length > 0 && mullvad.every(c => c.health === 'down')
    // nbsp so a wrapped line doesn't start with a dot
    const state = ts || count
      ? [down ? 'not answering' : '', `${count} active servers`, 'via public API', age && `updated ${age}`].filter(Boolean).join('\u00a0· ')
      : 'Not fetched yet. Loads when you choose a server.'
    return h('section', { class: 'card', id: 'card-mullvad' },
      cardHead('mullvad', 'Mullvad', state, busyButton('refresh', 'Refresh', 'Refreshing…', async () => {
        ui.busy.refresh = true
        draw()
        await send({ cmd: 'getRelays', force: true })
        ui.busy.refresh = false
        await refresh()
      })),
      h('div', { id: 'relay-notices' }, notices.map(text => h('div', { class: 'banner' }, h('strong', { text: 'From Mullvad:' }), ` “${text}”`))),
      h('div', { class: 'exit-item' }, h('dl', { class: 'checkrow' }, h('dt', { text: 'Exit checks' }), h('dd', { text: fmt.MULLVAD_FIXED }))),
      h('p', { class: 'sub', text: MULLVAD_NEEDS }))
  }

  /** @param {TorPortView} p @returns {unknown[]} */
  function foundWords (p) {
    if (p.found === true) return [h('strong', { text: 'Found.' }), ` Tor seems to be running on port ${p.port}.`]
    if (p.found === null) return [h('strong', { text: 'Cannot tell.' }), ' Bulkhead could not ask this port. You can still use it.']
    if (p.found === undefined) return [h('strong', { text: 'Not checked yet.' }), ' Press Look again to ask this port.']
    return [h('strong', { text: 'Not found.' }), p.port === 9150
      ? ' Nothing is listening on port 9150. Tor Browser only keeps that port open while it is running.'
      : ` Nothing is listening on port ${p.port}. Start Tor, then look again.`]
  }

  /** @param {HTMLInputElement} box */
  async function setOffer (box) {
    const on = box.checked
    ui.held.torEnabled = on
    const out = await send({ cmd: 'setTorEnabled', on })
    if (!out || !out.ok) {
      release('torEnabled', on)
      ui.flash.offer = (out && typeof out.error === 'string' && out.error) || 'Could not change this setting.'
      draw({ sel: 'offer' })
      return
    }
    await refresh()
    release('torEnabled', on)
    draw({ sel: 'offer' })
  }

  /** @param {HTMLInputElement} box */
  async function setPerSite (box) {
    const on = box.checked
    ui.held.torPerSite = on
    say('')
    const out = await send({ cmd: 'setTorPerSite', on })
    if (!out || !out.ok) {
      release('torPerSite', on)
      ui.flash.persite = (out && typeof out.error === 'string' && out.error) || 'Could not change this setting.'
      draw({ sel: 'persite' })
      return
    }
    await refresh()
    release('torPerSite', on)
    draw({ sel: 'persite' })
    say(parts.CIRCUITS.said(on))
  }

  /** @param {HTMLDetailsElement} box */
  async function foldAbout (box) {
    // a fold that was replaced reports late, and one that was only drawn open reports too
    if (!box.isConnected || !snap) return
    const folded = !box.open
    if (folded === held('torAboutFolded', snap.torAboutFolded)) return
    ui.held.torAboutFolded = folded
    await send({ cmd: 'setFlag', name: 'torAboutFolded', on: folded })
    await refresh()
    release('torAboutFolded', folded)
  }

  async function lookAgain () {
    ui.busy.look = true
    say('')
    draw()
    // up to eight seconds for a port that does not answer, so the page is drawn first
    await send({ cmd: 'lookForTor', pressed: true })
    ui.busy.look = false
    await refresh()
    say('Checked each port just now.')
  }

  /** @param {string} key */
  async function removePort (key) {
    const port = portOf(key)
    if (!port) return
    const out = await send({ cmd: 'removeTorPort', id: port.id })
    if (!out || !out.ok) {
      ui.flash[key] = (out && typeof out.error === 'string' && out.error) || 'Could not remove this port.'
      draw({ sel: `chk:${key}` })
      return
    }
    if (ui.tor === key) closeTor()
    await changed({ sel: ['tor-add', 'tor-label'] })
  }

  /** @param {TorPortView} p */
  function portTile (p) {
    const key = `tor:${p.id}`
    const open = ui.tor === key
    const name = fmt.torName({ host: key })
    const line = checkLine('tor', p)
    const how = `How ${name} on port ${p.port} is checked`
    return h('div', { class: 'exit-item' },
      h('div', { class: 'row' },
        h('strong', { text: name }), h('code', { class: 'sub', text: `127.0.0.1:${p.port}` }),
        p.user ? (p.label && p.label !== `port ${p.port}` ? h('span', { class: 'sub name', text: `your label: ${p.label}` }) : null) : h('span', { class: 'tag', text: 'preset' }),
        h('span', { class: 'grow' }),
        p.user ? h('button', { type: 'button', class: 'quiet danger', dataK: `del:${key}`, dataPress: 'takes', ariaLabel: `Remove the Tor on port ${p.port}`, text: 'Remove', onclick: () => removePort(key) }) : null),
      h('div', { class: 'sub' }, foundWords(p)),
      h('div', { class: 'checkline' }, h('span', { class: line.warn ? 'warnword' : '', text: line.text }),
        h('button', { type: 'button', dataK: `chk:${key}`, ariaExpanded: String(open), ariaLabel: `Change check for ${name} on port ${p.port}`, text: 'Change check', onclick: () => {
          const was = ui.tor === key
          closeTor()
          if (!was) ui.tor = key
          draw({ sel: was ? `chk:${key}` : `chksel:${key}`, show: !was })
        } })),
      flashLine(key),
      open
        ? chooser({
          kind: 'tor',
          key,
          label: how,
          target: () => portOf(key),
          draft: ui.drafts[key] || (ui.drafts[key] = checkDraft(p)),
          world,
          send,
          refused: () => draw({ sel: `chkapply:${key}` }),
          done: async (applied) => {
            closeTor()
            if (applied) await changed({ sel: `chk:${key}` })
            else draw({ sel: `chk:${key}` })
          }
        }).el
        : null)
  }

  function cardTor () {
    const s = /** @type {StateSnapshot} */ (snap)
    const on = held('torEnabled', s.torEnabled)
    // a preference, so neither position is worded as the safer one
    const offer = h('label', { class: 'row offer' }, h('span', { id: 'offer-title', text: 'Offer Tor' }),
      h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: on, dataK: 'offer', ariaLabelledby: 'offer-title', ariaDescribedby: 'offer-text', onchange: (/** @type {Event} */ e) => setOffer(/** @type {HTMLInputElement} */ (e.target)) })))
    if (!on) {
      return h('section', { class: 'card', id: 'card-tor' },
        cardHead('tor', 'Tor', '', offer),
        h('p', { class: 'sub', id: 'offer-text', text: OFFER_OFF }))
    }
    const asked = s.torPorts.filter(p => p.found !== undefined)
    const found = asked.filter(p => p.found === true)
    const when = fmt.timeAgo(Math.max(0, ...asked.map(p => p.askedAt || 0)), Date.now())
    let state = 'not checked since Firefox started'
    if (found.length) state = `Tor seems to be running on port${found.length > 1 ? 's' : ''} ${fmt.nameList(found.map(p => String(p.port)))}`
    else if (asked.length) state = asked.every(p => p.found === null) ? 'Bulkhead cannot ask the ports from here' : 'nothing found'
    if (asked.length && when) state += `\u00a0· checked ${when}`
    const perSite = held('torPerSite', s.torPerSite)
    const adding = ui.tor === 'tor-add'
    return h('section', { class: 'card', id: 'card-tor' },
      cardHead('tor', 'Tor', state, busyButton('look', 'Look again', 'Looking…', lookAgain), offer),
      h('p', { class: 'sub', id: 'offer-text', text: OFFER_ON }),
      flashLine('offer'),
      h('details', { class: 'torabout', open: !held('torAboutFolded', s.torAboutFolded), ontoggle: (/** @type {Event} */ e) => foldAbout(/** @type {HTMLDetailsElement} */ (e.target)) },
        h('summary', { dataK: 'about', text: 'About Tor through Bulkhead' }),
        ABOUT.map(text => h('p', null, rich(text))),
        h('details', { open: ui.facts, ontoggle: (/** @type {Event} */ e) => {
          const box = /** @type {HTMLDetailsElement} */ (e.target)
          if (box.isConnected) ui.facts = box.open
        } }, h('summary', { dataK: 'facts', text: 'What a container on Tor gets, and what it does not' }), torFacts(perSite))),
      h('div', { class: 'exit-list' }, s.torPorts.map(portTile)),
      adding
        ? torForm({
            draft: ui.torDraft || (ui.torDraft = { label: '', port: '', error: '', busy: false }),
            send,
            redraw: key => draw({ sel: key }),
            added: async () => {
              ui.torDraft = null
              closeTor()
              await changed({ sel: 'tor-add' })
            },
            cancelled: () => {
              ui.torDraft = null
              closeTor()
              draw({ sel: 'tor-add' })
            }
          })
        : h('div', null, h('button', { type: 'button', dataK: 'tor-add', text: 'Add a Tor on another port', onclick: () => {
            closeTor()
            ui.tor = 'tor-add'
            draw({ sel: 'tor-label', show: true })
          } })),
      // on means more protection, a circuit for every site
      h('label', { class: 'row setting persite' },
        h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: perSite, dataK: 'persite', dataPress: 'off', ariaLabelledby: 'persite-title', ariaDescribedby: 'persite-text', onchange: (/** @type {Event} */ e) => setPerSite(/** @type {HTMLInputElement} */ (e.target)) })),
        h('span', { class: 'grow' }, h('strong', { id: 'persite-title', text: 'A circuit per site' }),
          h('span', { class: 'sub block', id: 'persite-text' }, PER_SITE[0], h('strong', { text: PER_SITE[1] }), PER_SITE[2]))),
      flashLine('persite'),
      TOR_CLOSING.map(text => h('p', { class: 'sub', text })))
  }

  /** @param {string} key @param {Omit<CustomExit, 'password'> | null} exit */
  function formFor (key, exit) {
    let form = forms.get(key)
    if (form) return form
    const fresh = !exit
    form = exitForm({
      key,
      exit,
      world,
      send,
      saved: async (id) => {
        forms.delete(key)
        if (fresh) ui.add = false
        else {
          ui.edit.delete(key)
          choosers.delete(key)
        }
        await changed({ cx: true, sel: fresh ? `ed:custom:${id}` : [`chksel:${key}`, `ed:${key}`] })
      },
      refused: () => {
        if (!ui.edit.has(key) || !ui.checks.has(key)) return
        closeChooser(key)
        draw({ cx: true })
      },
      cancelled: () => {
        forms.delete(key)
        if (fresh) ui.add = false
        else ui.edit.delete(key)
        draw({ cx: true, sel: fresh ? 'cx-new' : `ed:${key}` })
      }
    })
    forms.set(key, form)
    return form
  }

  /** @param {string} key */
  function closeChooser (key) {
    choosers.delete(key)
    ui.checks.delete(key)
    delete ui.drafts[key]
  }

  /** @param {string} key @param {{ label: string }} exit */
  function chooserFor (key, exit) {
    let c = choosers.get(key)
    if (c) return c
    c = chooser({
      kind: 'custom',
      key,
      label: `Who checks ${exit.label}`,
      target: () => exitOf(key),
      draft: ui.drafts[key] || (ui.drafts[key] = checkDraft(exit)),
      world,
      send,
      done: async (applied) => {
        closeChooser(key)
        const sel = [`chk:${key}`, `ed:${key}`]
        if (applied) await changed({ cx: true, sel })
        else draw({ cx: true, sel })
      }
    })
    choosers.set(key, c)
    return c
  }

  /** @param {string} key */
  async function deleteExit (key) {
    const exit = exitOf(key)
    if (!exit) return
    const out = await send({ cmd: 'customDelete', id: exit.id })
    if (!out || !out.ok) {
      ui.flash[key] = (out && typeof out.error === 'string' && out.error) || 'Could not delete this exit.'
      draw({ cx: true, sel: `ed:${key}` })
      return
    }
    forget(key)
    await changed({ cx: true, sel: ['cx-new', 'cx:new:host'] })
  }

  /** @param {Omit<CustomExit, 'password'>} e */
  function exitTile (e) {
    const key = `custom:${e.id}`
    const editing = ui.edit.has(key)
    const checking = ui.checks.has(key)
    const address = `${e.host}:${e.port}${e.username ? ' · credentials' : ''}`
    const unnamed = e.label === e.host || e.label === `${e.host}:${e.port}`
    const line = checkLine('custom', e)
    return h('div', { class: 'exit-item' },
      h('div', { class: 'row' },
        unnamed ? h('code', { class: 'name', text: address }) : [h('strong', { class: 'name', text: e.label }), h('code', { class: 'sub', text: address })],
        h('span', { class: 'grow' }),
        h('button', { type: 'button', class: 'quiet', dataK: `ed:${key}`, ariaExpanded: String(editing && !checking), ariaLabel: `Edit ${e.label}`, text: 'Edit', onclick: () => {
          if (ui.edit.has(key) && !ui.checks.has(key)) {
            forms.delete(key)
            ui.edit.delete(key)
            draw({ cx: true, sel: `ed:${key}` })
          } else {
            closeChooser(key)
            ui.edit.add(key)
            draw({ cx: true, sel: `cx:${key}:host`, show: true })
          }
        } }),
        h('button', { type: 'button', class: 'quiet danger', dataK: `del:${key}`, dataPress: 'takes', ariaLabel: `Delete ${e.label}`, text: 'Delete', onclick: () => deleteExit(key) })),
      flashLine(key),
      h('div', { class: 'checkline' }, h('span', { class: line.warn ? 'warnword' : '', text: line.text }),
        editing || checking || line.warn
          ? h('button', { type: 'button', dataK: `chk:${key}`, ariaExpanded: String(checking), ariaLabel: `Change check for ${e.label}`, text: 'Change check', onclick: () => {
              if (ui.checks.has(key)) {
                closeChooser(key)
                draw({ cx: true, sel: [`chk:${key}`, `ed:${key}`] })
              } else {
                ui.checks.add(key)
                draw({ cx: true, sel: `chksel:${key}`, show: true })
              }
            } })
          : null),
      checking ? chooserFor(key, e).el : editing ? formFor(key, e).el : null)
  }

  function cardCustom () {
    const list = exits()
    return h('section', { class: 'card', id: 'card-custom' },
      cardHead('custom', 'Custom exits', list.length ? (list.length === 1 ? '1 exit' : `${list.length} exits`) : 'none yet'),
      h('p', { class: 'sub', text: CUSTOM_INTRO }),
      list.length ? h('div', { class: 'exit-list' }, list.map(exitTile)) : null,
      ui.add
        ? formFor('new', null).el
        : h('div', null, h('button', { type: 'button', dataK: 'cx-new', text: 'Add a custom exit', onclick: () => {
            ui.add = true
            draw({ cx: true, sel: 'cx:new:host', show: true })
          } })))
  }

  /** @param {unknown} at */
  function land (at) {
    if (!snap || typeof at !== 'string' || !at) return
    // while the assignments cannot be read every card is locked, so the user
    // lands on the card that says why
    if (snap.damaged || at === 'damaged') {
      resetCard.land()
      return
    }
    const torOn = held('torEnabled', snap.torEnabled)
    /** @type {HTMLElement | null} */
    let to = null
    if (at === 'tor-add') {
      if (torOn) {
        closeTor()
        ui.tor = 'tor-add'
      }
      draw({ sel: ['tor-label', 'offer'] })
      to = document.getElementById('card-tor')
    } else if (at === 'custom') {
      if (!exits().length) ui.add = true
      draw({ cx: true, sel: ['cx:new:host', 'cx-new'] })
      to = document.getElementById('card-custom')
    } else if (at.startsWith('checks:tor:')) {
      const key = at.slice('checks:'.length)
      if (torOn && portOf(key) && ui.tor !== key) {
        closeTor()
        ui.tor = key
      }
      draw({ sel: [`chksel:${key}`, 'offer'] })
      to = byKey(`chksel:${key}`) || document.getElementById('card-tor')
    } else if (at.startsWith('checks:custom:')) {
      const key = at.slice('checks:'.length)
      if (exitOf(key)) ui.checks.add(key)
      draw({ cx: true, sel: [`chksel:${key}`, 'cx-new'] })
      to = byKey(`chksel:${key}`) || document.getElementById('card-custom')
    }
    if (to) to.scrollIntoView({ block: to.tagName === 'SELECT' ? 'center' : 'start' })
  }

  /** @param {{ mount: HTMLElement, said: HTMLElement, send: (msg: object) => Promise<any>, refresh: () => Promise<unknown>, nameOf: (id: string) => string, goneOf: (id: string) => boolean }} o */
  function init (o) {
    ({ mount, said, send, refresh, nameOf, goneOf } = o)
    mount.addEventListener('click', clearFlash, true)
    mount.addEventListener('change', clearFlash, true)
  }

  /** @param {StateSnapshot} snapshot @param {{ keep?: boolean, cx?: boolean, sel?: string | string[] }} [focus] */
  function render (snapshot, focus = { keep: true }) {
    snap = snapshot
    draw(focus)
  }

  root.providerCards = { init, render, land }
})(globalThis)
