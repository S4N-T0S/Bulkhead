'use strict'
/* global fmt, parts */
// The card at the top of the settings page while the stored assignments
// cannot be read. Each press only sends a message, and the answer is what
// gets shown.
;(function (root) {
  const { h, rich, focusQuiet } = parts
  const D = fmt.DAMAGE
  const COPIED_MS = 1200

  /** @type {HTMLElement} */
  let mount
  /** @type {HTMLElement} */
  let notices
  /** @type {HTMLFieldSetElement} */
  let lock
  /** @type {HTMLElement} */
  let why
  /** @type {HTMLInputElement} */
  let ack
  /** @type {(msg: object) => Promise<any>} */
  let send
  /** @type {() => Promise<unknown>} */
  let refresh
  /** @type {(what: 'reset' | 'saved') => void} */
  let after

  /** @type {StateSnapshot | null} */
  let snap = null
  let shown = ''
  let drawn = false
  /** @type {HTMLElement | null} */
  let card = null
  /** @type {HTMLElement} */
  let unsavedBox
  /** @type {HTMLElement} */
  let failedBox
  /** @type {HTMLElement} */
  let actions
  let firefox = ''
  const ui = { asking: false, askedAt: 0, busy: '', copied: false }
  /** @type {HTMLElement | null} */
  let notice = null
  /** @type {HTMLElement | null} */
  let found = null

  /** @param {string} key @returns {HTMLElement | null} */
  function byKey (key) {
    for (const el of card ? card.querySelectorAll('[data-k]') : []) {
      if (/** @type {HTMLElement} */ (el).dataset.k === key) return /** @type {HTMLElement} */ (el)
    }
    return null
  }

  /** @param {HTMLElement} box @param {string} kind @param {string} text */
  function alertIn (box, kind, text) {
    if (box.textContent === text) return
    box.textContent = ''
    if (text) box.append(h('div', { class: `banner ${kind}`, text }))
  }

  /** @param {string} text @param {boolean} [lookOver] */
  function say (text, lookOver) {
    const next = h('div', { class: 'banner' }, rich(text), lookOver ? D.lookOver : null)
    if (notice) notice.replaceWith(next)
    else notices.prepend(next)
    notice = next
  }

  /** @param {'reset' | 'save'} what */
  async function go (what) {
    if (ui.busy) return
    ui.busy = what
    alertIn(failedBox, 'danger', '')
    drawActions(what === 'reset' ? 'dmg-go' : 'dmg-save')
    const out = await send({ cmd: what === 'reset' ? 'resetAssignments' : 'saveAssignments' })
    ui.busy = ''
    if (!out || !out.ok) {
      ui.asking = false
      alertIn(failedBox, 'danger', fmt.damageFailed((out && typeof out.error === 'string' && out.error) || 'unknown error'))
      drawActions(what === 'reset' ? 'dmg-reset' : 'dmg-save')
      return
    }
    ui.asking = false
    if (out.already) say(D.already)
    else say(what === 'reset' ? D.wasReset : D.wasSaved, true)
    await refresh()
    after(what === 'reset' && !out.already ? 'reset' : 'saved')
  }

  async function copy () {
    if (!snap) return
    try {
      await navigator.clipboard.writeText(fmt.damageDetails(snap.version, firefox, snap.damaged))
    } catch {
      return
    }
    ui.copied = true
    drawActions('dmg-copy')
    setTimeout(() => {
      ui.copied = false
      if (card && !ui.asking) drawActions()
    }, COPIED_MS)
  }

  // The question's text pushes its buttons down, so the second click of a
  // double-click lands on text, and focus starts on the button that changes
  // nothing. The red one also ignores a click that comes that soon.
  /** @param {string} [focus] @param {boolean} [byPointer] */
  function drawActions (focus, byPointer) {
    if (!card) return
    const active = /** @type {HTMLElement | null} */ (document.activeElement)
    const was = active && actions.contains(active) ? active.dataset.k || '' : ''
    const running = shown === 'running'
    const words = running ? D.running : D.start
    /** @param {string} key @param {string} cls @param {string} idle @param {string} busy @param {(e: MouseEvent) => void} press @param {Record<string, unknown>} [more] */
    const button = (key, cls, idle, busy, press, more) => h('button', {
      type: 'button',
      class: cls,
      dataK: key,
      // aria-disabled, since disabled would drop the focus
      ariaDisabled: ui.busy ? 'true' : null,
      text: busy || idle,
      onclick: (/** @type {MouseEvent} */ e) => {
        if (ui.busy) return
        alertIn(unsavedBox, 'warn', '')
        press(e)
      },
      ...more
    })
    const copyButton = button('dmg-copy', 'quiet', ui.copied ? D.copied : D.copy, '', copy, { title: D.copyTip })
    if (ui.asking) {
      actions.replaceChildren(h('div', { class: 'banner warn', role: 'group', ariaLabel: D.ask, onkeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key !== 'Escape' || ui.busy) return
        e.preventDefault()
        ui.asking = false
        drawActions('dmg-reset')
      } },
      h('p', null, h('strong', { text: D.ask }), D.askText),
      h('div', { class: 'row wrap' },
        button('dmg-go', 'danger', D.reset, ui.busy === 'reset' ? D.resetting : '', (e) => {
          if (!fmt.bounced(e.detail, ui.askedAt, performance.now())) go('reset')
        }, { dataPress: 'takes' }),
        button('dmg-keep', 'quiet', words.keep, '', () => {
          ui.asking = false
          drawActions('dmg-reset')
        }))))
    } else {
      const ask = (/** @type {MouseEvent} */ e) => {
        ui.asking = true
        ui.askedAt = performance.now()
        drawActions('dmg-keep', e.detail > 0)
      }
      actions.replaceChildren(h('div', { class: 'row wrap' },
        running ? button('dmg-save', 'primary', D.save, ui.busy === 'save' ? D.saving : '', () => go('save'), { dataPress: 'acts' }) : null,
        button('dmg-reset', running ? 'danger' : 'primary', D.reset, '', ask, { dataPress: 'takes' }),
        copyButton))
    }
    const key = focus || was
    if (key && byPointer !== undefined) focusQuiet(() => byKey(key), byPointer)
    else if (key) byKey(key)?.focus({ preventScroll: true })
  }

  // built once and left alone by the timed redraw, so focus, an open question
  // and a selection stay where they are
  function build () {
    const words = shown === 'running' ? D.running : D.start
    unsavedBox = h('div', { role: 'alert' })
    failedBox = h('div', { role: 'alert' })
    actions = h('div')
    card = h('section', { class: 'card', id: 'damaged', ariaLabelledby: 'damaged-heading' },
      h('h2', { id: 'damaged-heading', tabIndex: -1, text: D.heading }),
      unsavedBox,
      h('div', { class: 'prose' }, words.what.map(text => h('p', null, rich(text)))),
      h('div', null, h('h3', { text: words.does }), h('dl', null, words.rows.map(([name, text]) => [h('dt', { text: name }), h('dd', { text })]))),
      h('div', null, h('h3', { text: D.causes.title }), h('p', { text: D.causes.lead }),
        h('ul', null, D.causes.items.map(text => h('li', { text })),
          h('li', null, D.causes.bug[0], h('a', { href: D.causes.report, target: '_blank', rel: 'noreferrer', text: D.causes.bug[1] }), D.causes.bug[2]))),
      failedBox,
      actions)
    ui.asking = false
    ui.copied = false
    mount.replaceChildren(/** @type {HTMLElement} */ (card))
    drawActions()
  }

  /** @param {StateSnapshot} snapshot */
  function render (snapshot) {
    snap = snapshot
    const since = snapshot.damaged ? snapshot.damagedSince : ''
    // one attribute, on a parent the cards' own redraw never touches
    lock.disabled = Boolean(since)
    ack.disabled = Boolean(since)
    why.hidden = !since
    why.textContent = since ? D.locked : ''
    if (since) lock.setAttribute('aria-describedby', why.id)
    else lock.removeAttribute('aria-describedby')
    if (since !== shown) {
      shown = since
      if (found) {
        found.remove()
        found = null
      }
      if (!since) {
        mount.textContent = ''
        card = null
      } else {
        build()
        if (drawn) {
          const line = h('span', { class: 'visually-hidden', text: D.found })
          notices.append(line)
          found = line
        }
      }
    }
    drawn = true
  }

  function unsaved () {
    if (!card) return
    ui.asking = false
    alertIn(unsavedBox, 'warn', D.unsaved)
    drawActions()
    land()
  }

  /** @returns {boolean} */
  function land () {
    const to = card ? document.getElementById('damaged-heading') : null
    if (!to) return false
    to.focus()
    to.scrollIntoView({ block: 'start' })
    return true
  }

  /** @param {{ mount: HTMLElement, notices: HTMLElement, lock: HTMLFieldSetElement, why: HTMLElement, ack: HTMLInputElement, send: (msg: object) => Promise<any>, refresh: () => Promise<unknown>, after: (what: 'reset' | 'saved') => void }} o */
  function init (o) {
    ({ mount, notices, lock, why, ack, send, refresh, after } = o)
    // asked for once, so "Copy details" can write to the clipboard in the same turn as its press
    browser.runtime.getBrowserInfo().then((info) => {
      firefox = info && typeof info.version === 'string' ? info.version : ''
    }, () => null)
  }

  root.resetCard = { init, render, unsaved, land, showing: () => Boolean(card) }
})(globalThis)
