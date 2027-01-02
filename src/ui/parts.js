'use strict'
/* global fmt */
// Small pieces of page the views share. Text reaches the page as text or
// through a property, never as markup.
;(function (root) {
  // the rest are attributes, checked and open too, so two drawings of one state compare equal
  const PROPS = new Set(['value', 'id', 'type', 'placeholder', 'title', 'src', 'alt', 'tabIndex', 'name', 'maxLength', 'htmlFor', 'autocomplete', 'inputMode', 'label', 'noValidate', 'colSpan'])

  /** @param {Element} el @param {...unknown} kids @returns {any} */
  function put (el, ...kids) {
    for (const kid of kids.flat(3)) {
      if (kid != null && kid !== false && kid !== '') el.append(/** @type {Node | string} */ (kid))
    }
    return el
  }

  // a child that would come out the same is left, with the focus and any selection in it
  /** @param {Element} parent @param {HTMLElement[]} next */
  function redraw (parent, next) {
    const old = [...parent.children]
    next.forEach((el, i) => {
      const was = old[i]
      if (!was) {
        parent.append(el)
        return
      }
      if (was.isEqualNode(el)) return
      const active = /** @type {HTMLElement | null} */ (document.activeElement)
      const held = active && was.contains(active) ? active : null
      was.replaceWith(el)
      if (!held || /** @type {HTMLElement} */ (was).dataset.for !== el.dataset.for) return
      const key = held.dataset.k
      const to = /** @type {HTMLElement[]} */ ([...el.querySelectorAll(held.tagName)]).find(x => key ? x.dataset.k === key : !x.dataset.k && x.textContent === held.textContent)
      if (to) to.focus({ preventScroll: true })
    })
    for (const el of old.slice(next.length)) el.remove()
  }

  /**
   * @param {string} tag
   * @param {Record<string, unknown> | null} [props] class, text, on<event>, dataK and ariaLabel for data-k and aria-label, dataPress for a press that is guarded below, a property, or an attribute
   * @param {...unknown} kids
   * @returns {any}
   */
  function h (tag, props, ...kids) {
    const el = /** @type {any} */ (document.createElement(tag))
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue
      if (k === 'class') el.className = v
      else if (k === 'text') el.textContent = v
      else if (k === 'ariaLabel') el.ariaLabel = v
      else if (/^data[A-Z]/.test(k)) el.dataset[k[4].toLowerCase() + k.slice(5)] = v
      else if (/^aria[A-Z]/.test(k)) el.setAttribute(`aria-${k.slice(4).toLowerCase()}`, String(v))
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
      else if (PROPS.has(k)) el[k] = v
      else el.setAttribute(k, v === true ? '' : String(v))
    }
    return put(el, kids)
  }

  // A press cannot reach a page without the focus, so the page is not asked
  // whether it has it. A wrong answer would leave buttons dead.
  const front = fmt.frontClock()
  const arrived = () => front.see(document.visibilityState === 'visible', performance.now())
  arrived()
  for (const type of ['focus', 'pageshow', 'hashchange']) window.addEventListener(type, arrived)
  document.addEventListener('visibilitychange', arrived)
  // what a closing dialog or picker uncovers is as new to the user as a page
  // that has just opened
  const uncovered = arrived

  // Enter held down repeats its press on whatever has the focus by then
  let keyHeld = false
  document.addEventListener('keydown', (e) => {
    keyHeld = e.repeat && (e.key === 'Enter' || e.key === ' ')
    rest.hit = false
  }, true)
  document.addEventListener('keyup', () => {
    keyHeld = false
  }, true)

  // what is drawn under a resting pointer was never pointed at
  const rest = { x: NaN, y: NaN, key: /** @type {unknown} */ (null), hit: false }
  /** @param {EventTarget | null} target */
  const guarded = (target) => {
    if (!(target instanceof Element)) return null
    const el = /** @type {HTMLElement | null | undefined} */ (target.closest('[data-press]') || target.closest('label')?.control)
    return el && el.dataset.press !== undefined ? el : null
  }
  /** @param {HTMLElement | null} el */
  const keyOf = el => el && (el.dataset.k || el.dataset.host || el)
  /** @param {MouseEvent} e */
  const still = e => e.screenX === rest.x && e.screenY === rest.y
  /** @param {MouseEvent} e @param {boolean} hit */
  const land = (e, hit) => Object.assign(rest, { x: e.screenX, y: e.screenY, key: keyOf(guarded(e.target)), hit })
  // a page that opens draws itself under a pointer that is there already
  for (const type of /** @type {const} */ (['mousemove', 'mouseover'])) {
    document.addEventListener(type, (e) => {
      if (still(e)) return
      if (front.settled(performance.now())) land(e, false)
      else rest.x = NaN
    }, true)
  }
  document.addEventListener('wheel', () => {
    rest.x = NaN
  }, true)
  // after a press the page can scroll by itself
  document.addEventListener('scroll', () => {
    if (!rest.hit) rest.x = NaN
  }, true)

  // Ahead of every handler, for whatever carries data-press. A press that is
  // held is dropped whole, so a switch stays as it was.
  document.addEventListener('click', (e) => {
    const el = guarded(e.target)
    // a press by assistive technology comes with no pointer
    const pointed = e.detail > 0 && /** @type {PointerEvent} */ (e).pointerType !== ''
    const box = el instanceof HTMLInputElement && el.type === 'checkbox' ? el : null
    const held = el && fmt.pressHeld(el.dataset.press || '', {
      trusted: e.isTrusted,
      detail: e.detail,
      repeat: keyHeld && e.detail === 0,
      settled: front.settled(performance.now()),
      // a click on its label comes ahead of the change
      checked: box ? box.checked === (e.target === box) : undefined,
      came: pointed && still(e) && rest.key !== keyOf(el)
    })
    if (!held) {
      if (pointed) land(e, true)
      return
    }
    e.preventDefault()
    e.stopImmediatePropagation()
  }, true)

  // scrolling it into view at once could put the button beside it under a
  // pointer that is still double-clicking, so after a pointer press it waits
  /** @param {() => HTMLElement | null} find @param {boolean} byPointer */
  function focusQuiet (find, byPointer) {
    const el = find()
    if (!el) return
    el.focus({ preventScroll: true })
    const show = () => {
      const now = find()
      if (now && document.activeElement === now) now.scrollIntoView({ block: 'nearest' })
    }
    if (byPointer) setTimeout(show, fmt.BOUNCE_MS)
    else show()
  }

  // "**bold** rest" as nodes
  /** @param {string} text @returns {Node[]} */
  function rich (text) {
    return text.split('**').map((t, i) => i % 2 ? h('strong', { text: t }) : document.createTextNode(t))
  }

  /** @param {'custom' | 'down' | 'up' | 'out' | 'direct'} name @returns {HTMLElement} */
  function glyph (name) {
    return h('span', { class: `glyph glyph-${name}`, ariaHidden: 'true' })
  }

  // Tor's is the word until the Tor Project has allowed its logo
  /**
   * @param {string} provider
   * @param {number} [size]
   * @param {boolean} [besideName]
   * @returns {HTMLElement | null}
   */
  function mark (provider, size = 18, besideName = false) {
    const lg = size > 18 ? ' lg' : ''
    if (provider === 'tor') {
      if (besideName) return null
      return h('span', { class: `pmark word${lg}` }, h('span', { ariaHidden: 'true', text: 'Tor' }))
    }
    if (provider === 'direct') {
      if (besideName) return null
      return h('span', { class: `pmark direct${lg}` }, glyph('direct'))
    }
    if (provider === 'custom') return h('span', { class: `pmark custom${lg}` }, glyph('custom'))
    if (provider === 'mullvad') return h('span', { class: `pmark${lg}` }, h('img', { src: '/icons/mullvad.svg', alt: '' }))
    return null
  }

  /** @param {{ look: string, pill: string }} st @returns {HTMLElement} */
  function pill (st) {
    return h('span', { class: `pill ${st.look}`, text: st.pill })
  }

  /** @param {unknown} id @param {unknown} name @returns {HTMLElement | null} */
  function nameTag (id, name) {
    return fmt.likeBuiltin(id, name) ? h('span', { class: 'tag', text: 'container' }) : null
  }

  const TOR_GETS = [
    ['A circuit for each site, apart from every other container, as long as that Tor keeps its default settings. Bulkhead cannot inspect a Tor you set up yourself. Now and then two circuits still come out at the same address.',
      'Its own circuit, as long as that Tor keeps its default settings. Bulkhead cannot inspect a Tor you set up yourself. Now and then two containers still come out at the same address.'],
    'An exit that Tor picks and changes by itself. On a plain tor that is about every 10 minutes. Through Tor Browser\'s port one exit can last for hours while you keep using it. Bulkhead shows the last one it saw, if you choose a check that sees it.',
    'Names looked up through Tor. Onion addresses open only in a container on Tor.',
    `Its pages blocked when nothing answers on the port. ${fmt.NO_FALLBACK}`
  ]
  const TOR_LACKS = [
    'Tor Browser\'s defences. Bulkhead changes nothing about Firefox itself, so protection against fingerprinting is whatever your browser already has.',
    ['', 'A circuit per site, while that switch is off.'],
    'A choice of exit country or relay. Tor decides. For a fixed country, use a Mullvad server.',
    'Its own way into Tor. All your Tor containers enter through the same few relays, so whoever watches that side sees one Tor user.',
    'A check on what answers on the port. With "This computer only", Bulkhead does not notice another program that takes the port and answers the way Tor does.'
  ]
  const TOR_ALSO = [
    'With the Mullvad app connected, Tor traffic goes through the VPN first. Mullvad then sees that you use Tor, and the Tor entry relay sees a Mullvad address.',
    'With the Mullvad app off, Tor containers still work. Your internet provider can then see that you use Tor, and the Tor entry relay sees your own address.',
    'A site in any container can tell that a Tor is listening on this computer.',
    'A container keeps its cookies when it leaves Tor, unless your browser clears them. A site may then recognise the same session from the new address.'
  ]

  const TOR_SHORT = {
    gets: [
      ['A circuit for each site, while that Tor keeps its default settings. Names are looked up through Tor.',
        'Its own circuit, while that Tor keeps its default settings. Names are looked up through Tor.'],
      'An exit that Tor picks and changes by itself: about every 10 minutes on a plain tor, up to hours through Tor Browser\'s port.'
    ],
    lacks: [
      'Tor Browser\'s defences. Protection against fingerprinting is whatever your browser already has.',
      ['Its own way into Tor. All your Tor containers enter through the same few relays.', 'A circuit per site, or its own way into Tor. All your Tor containers enter through the same few relays.'],
      'A choice of exit country or relay.'
    ],
    also: [
      'With the Mullvad app off, Tor still works. Your internet provider can then see that you use Tor.',
      'It keeps its cookies if it later leaves Tor, unless your browser clears them.'
    ]
  }

  /** @param {boolean} perSite @param {boolean} [short] @returns {HTMLElement} */
  function torFacts (perSite, short) {
    /** @param {string} title @param {(string | string[])[]} items */
    const part = (title, items) => [
      h('h4', { text: title }),
      h('ul', null, items.map(t => Array.isArray(t) ? t[perSite ? 0 : 1] : t).filter(Boolean).map(t => h('li', { text: t })))
    ]
    return h('div', { class: 'facts' },
      part('A container on Tor gets', short ? TOR_SHORT.gets : TOR_GETS),
      part('It does not get', short ? TOR_SHORT.lacks : TOR_LACKS),
      part('Also true', short ? TOR_SHORT.also : TOR_ALSO))
  }

  /** @returns {HTMLElement} */
  function directRows () {
    return h('dl', { class: 'torrows pick' }, fmt.DIRECT.rows.map(([name, value, more]) => labelRow(name, h('b', { text: value }), null, more)))
  }

  /** @returns {HTMLElement} */
  function directFacts () {
    return h('div', { class: 'factsbox direct', role: 'group', ariaLabel: fmt.DIRECT.help },
      h('div', { class: 'facts' }, h('ul', null, fmt.DIRECT.facts.map(t => h('li', { text: t })))))
  }

  const TOR_NOTICE = [
    '**Bulkhead does not install or start Tor.** It uses a Tor that is already running on this computer.',
    '**Tor through Bulkhead is less safe than Tor Browser.** It changes nothing else about Firefox, so sites can still try to fingerprint it.'
  ]

  /** @param {() => void} dismiss @returns {HTMLElement} */
  function torNotice (dismiss) {
    return h('div', { class: 'banner warn tornote', role: 'group', ariaLabel: 'About Tor through Bulkhead' },
      h('button', { type: 'button', class: 'iconbtn dismiss', dataK: 'notice-x', ariaLabel: 'Dismiss this notice', title: 'Dismiss. This notice is not shown again.', text: '✕', onclick: dismiss }),
      TOR_NOTICE.map(text => h('p', null, rich(text))))
  }

  const CLEAR = 14

  // The focus goes to the box, so a second Enter does not answer what was not read
  /** @param {{ group: string, lead: string, text: string, go: string, stay: string }} words @param {{ look: string, busy: boolean, go: (e: MouseEvent) => void, back: () => void }} o @returns {HTMLElement} */
  function closeNote (words, o) {
    return h('div', { class: `${o.look} closenote`, role: 'group', tabIndex: -1, dataK: 'close-note', ariaLabel: words.group, ariaDescribedby: 'close-note-text' },
      h('p', { id: 'close-note-text' }, h('strong', { text: words.lead }), ` ${words.text}`),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'primary', dataK: 'close-go', dataPress: 'takes', ariaDisabled: o.busy ? 'true' : null, text: words.go, onclick: o.go }),
        h('button', { type: 'button', class: 'quiet', dataK: 'close-back', text: words.stay, onclick: o.back })))
  }

  // Brings the box into view with its buttons always below the point that was
  // pressed, so a slow second click there meets the row or the text
  /** @param {HTMLElement} box @param {number | null} at the pointer's height, null for the keyboard @param {number} limit how far down the popup or window goes */
  function settle (box, at, limit) {
    const acts = /** @type {HTMLElement} */ (box.querySelector('.row'))
    const top = () => acts.getBoundingClientRect().top
    if (at !== null && top() < at + CLEAR) acts.style.marginTop = `${Math.ceil(at + CLEAR - top())}px`
    const list = /** @type {HTMLElement | null} */ (box.closest('.picker-list'))
    const dialog = /** @type {HTMLElement | null} */ (box.closest('dialog'))
    const bottom = () => box.getBoundingClientRect().bottom - (list ? list.getBoundingClientRect().bottom - 1 : limit)
    if (list && bottom() > 0) {
      const room = limit - (dialog || document.body).getBoundingClientRect().bottom
      if (room > 0) list.style.maxHeight = `${list.offsetHeight + Math.min(Math.ceil(bottom()), Math.floor(room))}px`
    }
    const by = Math.min(bottom(), at === null ? Infinity : top() - at - CLEAR)
    if (by > 0) (list || dialog || document.documentElement).scrollTop += Math.floor(by)
  }

  /** @param {string} key @param {string} text @param {'' | 'down' | 'up' | 'out'} dir @param {() => void} press @param {Record<string, unknown>} [more] */
  function tact (key, text, dir, press, more) {
    return h('button', { type: 'button', class: 'tact', dataK: key, onclick: press, ...more }, text, dir ? glyph(dir) : null)
  }

  /** @param {string} name @param {unknown} value @param {unknown} action @param {unknown} [under] @returns {HTMLElement} */
  function labelRow (name, value, action, under) {
    return h('div', null, h('dt', { text: name }), h('dd', { class: 'v' }, value), h('dd', null, action), under ? h('dd', { class: 'v under' }, under) : null)
  }

  const CIRCUITS = {
    label: 'Circuits',
    perSite: 'One per site',
    perContainer: 'One per container',
    all: 'All Tor containers',
    changed: 'Changed for all Tor containers',
    ask: 'Change circuits for all Tor containers',
    toOff: 'The sites in a container would share one circuit.',
    toOn: ['Each site would take its own path through Tor. ', 'If you sign in to a site through another one, it may ask you again.'],
    yes: 'Change all Tor containers',
    no: 'Keep',
    /** @param {boolean} on */
    said: on => `All Tor containers now use one circuit per ${on ? 'site' : 'container'}.`
  }

  // the setting is every Tor container's, so it moves on the button that says
  // so, and focus starts on Keep
  /** @param {boolean} perSite @param {(e: MouseEvent) => void} yes @param {() => void} no @param {boolean} [labelled] @returns {HTMLElement} */
  function circQuestion (perSite, yes, no, labelled) {
    return h('div', { class: 'ask' }, h('dt', { class: labelled ? null : 'visually-hidden', text: CIRCUITS.label }),
      h('dd', null, h('div', { role: 'group', ariaLabel: `${CIRCUITS.ask}?` },
        h('span', null, perSite ? CIRCUITS.toOff : [CIRCUITS.toOn[0], h('strong', { text: CIRCUITS.toOn[1] })]),
        h('span', { class: 'row' },
          // sites sharing a circuit is the looser way round
          h('button', { type: 'button', dataK: 'circ-yes', dataPress: perSite ? 'takes' : 'acts', text: CIRCUITS.yes, onclick: yes }),
          h('button', { type: 'button', class: 'quiet', dataK: 'circ-no', text: CIRCUITS.no, onclick: no })))))
  }

  /** @param {string} key @param {boolean} on @param {(on: boolean) => void} set @param {{ label: string, tip: string }} words @returns {HTMLElement} */
  function muteBox (key, on, set, words) {
    return h('label', { class: 'mute', title: words.tip },
      h('input', { type: 'checkbox', dataK: key, checked: on, onchange: (/** @type {Event} */ e) => set(/** @type {HTMLInputElement} */ (e.target).checked) }), words.label)
  }

  /** @param {MouseEvent | undefined} e @returns {DOMStringMap} the marks of the control that was pressed */
  const pressed = e => /** @type {HTMLElement | null} */ (e && e.currentTarget)?.dataset || {}

  // The one way an exit is given to a row. One with none gets it only by the
  // button of the warning, and a caller without that press is told to show it.
  /** @param {{ entry: ContainerView | undefined, id: string, host: string | undefined, name?: string, always?: boolean, send: (msg: any) => Promise<any>, warned?: { event: MouseEvent, at: number } }} x @returns {Promise<any>} left when the press did not count */
  async function giveExit ({ entry, id, host, name, always, send, warned }) {
    const press = { cmd: 'assign', cookieStoreId: id, host, ...(name === undefined ? {} : { name }) }
    if (!warned) return fmt.tellsFirst(entry, always) ? { ok: false, code: 'tell' } : send(press)
    const on = pressed(warned.event)
    // a script of this page may press it, as it may every exit
    if (on.k !== 'close-go' || !fmt.mayPress({ trusted: true, kind: on.press, detail: warned.event?.detail, at: warned.at, now: performance.now() })) return { ok: false, left: true }
    return send({ ...press, told: true })
  }

  // The one way a container is put on Force direct
  /** @param {{ id: string, name: string, host: string, send: (msg: any) => Promise<any>, event: MouseEvent, at: number }} x host is the word for what the page showed @returns {Promise<any>} left when the press did not count */
  async function forceDirect ({ id, name, host, send, event, at }) {
    if (!event || !fmt.mayPress({ trusted: event.isTrusted, kind: pressed(event).press, detail: event.detail, at, now: performance.now() })) return { ok: false, left: true }
    return send({ cmd: 'forceDirect', cookieStoreId: id, name, host })
  }

  root.parts = { giveExit, forceDirect, h, put, redraw, rich, glyph, mark, pill, nameTag, focusQuiet, uncovered, torFacts, torNotice, closeNote, settle, directRows, directFacts, tact, labelRow, circQuestion, muteBox, CIRCUITS }
})(globalThis)
