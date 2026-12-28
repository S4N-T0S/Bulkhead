'use strict'
/* global fmt, providers, parts */
// What opens on the provider cards: the chooser of who checks an exit and
// the forms for a custom exit and a Tor port. Each edits a draft and sends
// it on a named button, and the background takes or refuses it.
;(function (root) {
  const { h, put, pill } = parts

  /** @type {Record<string, string>} */
  const NAME = { torproject: 'Tor Project', mullvad: 'Mullvad', reach: 'Reachability only', wtfismyip: 'wtfismyip', identme: 'ident.me', ipify: 'ipify', own: 'Your own URL', off: 'No checks' }
  /** @type {Record<string, string>} */
  const OPERATOR = { torproject: 'US non-profit', mullvad: 'Mullvad VPN AB, Sweden', reach: 'Mozilla, served by Fastly', wtfismyip: 'operator not named, US', identme: 'one person, Germany', ipify: 'open source project' }
  /** @type {Record<string, string>} */
  const TOR_OPTION = { local: 'This computer only · nothing leaves it', torproject: 'Tor Project check · says whether it is a Tor exit', onion: 'Onion address · no ordinary website' }
  /** @type {Record<string, string>} */
  const URL_HINT = {
    custom: 'Use https://. An .i2p or .onion address can also start with http://, and then any 2xx answer passes.',
    tor: 'Use https://. An .onion address can also start with http://, and then any 2xx answer passes.'
  }
  const OWN_RULES = [['2xx', 'Any 2xx answer'], ['ip', 'The answer is an IP address'], ['json', 'A JSON field holds an IP address']]
  /** @type {Record<string, string>} */
  const LEARNS = {
    local: 'That something answers like Tor on that port. Not whether Tor has connected, and no exit address.',
    onion: 'That Tor is connected and building circuits. No exit address.',
    torproject: 'The exit address only.',
    mullvad: 'The exit address only.',
    reach: 'That traffic passes through the exit. Nothing about where it comes out.',
    wtfismyip: 'The exit address only.',
    identme: 'The exit address only.',
    ipify: 'The exit address only.',
    own: 'What you set below. A server you do not control can answer anything.',
    off: 'Only that pages fail to load, once they do.'
  }
  const LEARNS_ON_TOR = 'The exit address, and whether the Tor Project lists it as a Tor exit. No country.'

  /** @param {string} kind @param {string} v @returns {string} */
  function learnsFrom (kind, v) {
    return kind === 'tor' && v === 'torproject' ? LEARNS_ON_TOR : LEARNS[v]
  }
  /** @type {Record<string, string>} */
  const HOST_WORDS = {
    empty: 'Enter a host or IP address.',
    scheme: 'Leave out the socks5:// part.',
    port: 'Put the port in its own box.',
    shape: 'This is not a host or IP address.'
  }
  const CHOOSE = 'Choose who checks this exit. "No checks" is one of the choices.'
  const LOGIN_NOTE = 'The login is stored unencrypted in this Firefox profile and sent to the server in the clear. SOCKS5 offers nothing better.'
  const CHECKS_OFF = ['With checks off, Bulkhead only notices when pages fail to load. Failed .i2p and .onion pages do not count.', 'It cannot tell if the exit starts sending your traffic somewhere else.', 'After a browser restart, traffic flows before anything has been checked.']

  // the background refuses the other rules for an http address
  /** @param {{ url: string }} d @returns {boolean} */
  const plain = d => /^\s*http:/i.test(d.url)
  // the draft keeps the rule chosen before, for when the address is https again
  /** @param {{ url: string, rule: string }} d @returns {string} */
  const ruleOf = d => plain(d) ? '2xx' : d.rule

  /** @param {any} rule @param {{ url: string, rule: string }} d */
  function limitRules (rule, d) {
    rule.value = ruleOf(d)
    for (const o of rule.options) o.disabled = plain(d) && o.value !== '2xx'
  }

  // read from the table the checks use, so the address shown is the one asked
  /** @param {string} check @param {boolean} [hostOnly] @returns {string} */
  function shownAt (check, hostOnly) {
    try {
      const u = new URL(providers.CHECKERS[check].url)
      return hostOnly || u.pathname === '/' ? u.host : `${u.host}${u.pathname}`
    } catch {
      return ''
    }
  }

  /** @param {string} kind @param {string} v @returns {string} */
  function answeredBy (kind, v) {
    switch (v) {
      case 'local': return 'Whatever listens on that port, on this computer.'
      case 'onion': return 'An onion service of the Tor Project, reached through Tor.'
      case 'torproject': return `The Tor Project, a US non-profit (${shownAt(v, kind === 'tor')}).`
      case 'mullvad': return `Mullvad VPN AB, Sweden (${shownAt(v)}).`
      case 'reach': return `Mozilla, served by Fastly (${shownAt(v)}).`
      case 'wtfismyip': return `wtfismyip (${shownAt(v)}). Operator not named, US. Open source, and says it does not log.`
      case 'identme': return `ident.me (${shownAt(v)}). Run by one person, hosted in Germany since 2012.`
      case 'ipify': return `ipify (${shownAt(v)}). Open source, and says it never logs visitors.`
      case 'own': return 'The server at the address you give.'
      case 'off': return 'Nobody.'
    }
    return ''
  }

  // in providers.checkList's order, the one the background takes too
  /** @param {string} kind @param {string} current @returns {unknown[]} */
  function checkOptions (kind, current) {
    const { first, other, last } = providers.checkList(kind)
    /** @param {string} id */
    const option = (id) => {
      const text = kind === 'tor' && TOR_OPTION[id] ? TOR_OPTION[id] : OPERATOR[id] ? `${NAME[id]} · ${OPERATOR[id]}` : NAME[id]
      return h('option', { value: id, text, selected: id === current })
    }
    return [first.map(option), other.length ? h('optgroup', { class: 'lesser', label: 'Other services' }, other.map(option)) : null, last.map(option)]
  }

  /** @param {string} kind @param {{ check?: unknown, own?: unknown, found?: boolean | null }} target @returns {{ text: string, warn: boolean }} */
  function checkLine (kind, target) {
    const v = typeof target.check === 'string' ? target.check : ''
    const who = fmt.service({ check: v })
    const often = kind === 'tor' ? '' : ', about every 10 minutes'
    if (kind === 'tor' && v === 'local') return { text: target.found === null ? 'Nothing is checked: the port cannot be asked.' : 'Checked on this computer only.', warn: false }
    if (kind === 'custom' && v === 'off') return { text: 'Checks are off.', warn: true }
    if (!providers.offers(kind, v) || !who || (v === 'own' && !target.own)) return { text: kind === 'tor' ? 'No check is set for this Tor.' : 'No check is set for this exit.', warn: true }
    if (v === 'onion') return { text: 'Checked with an onion address.', warn: false }
    if (v === 'reach') return { text: `Checked for reachability only, with Mozilla${often}.`, warn: false }
    if (v === 'own') return { text: `Checked with your own URL${often}.`, warn: false }
    return { text: `Checked with ${who}${kind === 'custom' ? ` (${OPERATOR[v]})` : ''}${often}.`, warn: false }
  }

  // from the one status function, so the preview can't disagree with the table
  /** @param {string} kind @param {any} d @param {any} target @returns {{ st: Status, after: string }} */
  function willRead (kind, d, target) {
    const v = d.value
    const x = { now: Date.now() }
    /** @type {any} */
    const c = { provider: kind, check: v, ip: '', port: target.port, host: '', socksHost: '', city: '', country: '', cc: '' }
    if (kind === 'tor') {
      if (v !== 'local') return { st: fmt.status({ ...c, health: 'up', gate: { open: true, reason: 'ok' } }, x), after: ' once the check has passed. Until then, "Blocked: checking".' }
      const found = target.found === false ? true : target.found
      return { st: fmt.status({ ...c, health: 'unchecked', gate: { open: true, reason: 'unchecked' } }, { ...x, port: { ...target, found } }), after: '' }
    }
    if (v === 'off') return { st: fmt.status({ ...c, health: 'unchecked', gate: { open: true, reason: 'unchecked' } }, x), after: '' }
    if (v === 'reach' || (v === 'own' && ruleOf(d) === '2xx')) return { st: fmt.status({ ...c, health: 'reachable', gate: { open: true, reason: 'reachable' } }, x), after: '' }
    return { st: fmt.status({ ...c, health: 'up', exitIp: '0.0.0.0', gate: { open: true, reason: 'ok' } }, x), after: '' }
  }

  /** @param {string} kind @param {string} v @returns {string} */
  function applyWords (kind, v) {
    if (kind === 'tor' && v === 'local') return 'Check on this computer only'
    if (kind === 'tor' && v === 'torproject') return 'Use the Tor Project check'
    if (v === 'onion') return 'Check with an onion address'
    if (v === 'off') return 'Turn checks off'
    if (v === 'reach') return 'Check reachability only'
    if (v === 'own') return 'Check with this URL'
    return `Check with ${fmt.service({ check: v })}`
  }

  /**
   * @param {string} kind
   * @param {string} v
   * @param {any} target
   * @param {string} key
   * @param {{ snapshot: StateSnapshot, nameOf: (id: string) => string, goneOf: (id: string) => boolean }} world
   * @returns {{ tone: string, lead: string, items: string[] }}
   */
  function costOf (kind, v, target, key, world) {
    const snap = world.snapshot
    const who = fmt.service({ check: v })
    const shared = fmt.sharedLines(kind, v, providers.sharedChecks(kind, v, key, snap))
    if (kind === 'tor') {
      if (v === 'local') {
        return { tone: '', lead: 'What this means', items: [
          'Bulkhead only asks the port on this computer, so nobody sees the exit address.',
          'Nothing holds a container back. It is sent to Tor as soon as you choose Tor for it.',
          target.found === null ? 'Bulkhead cannot ask this port from here, so "This computer only" checks nothing.' : ''
        ].filter(Boolean) }
      }
      const on = Object.keys(snap.containers).filter(id => snap.containers[id].provider === 'tor' && snap.containers[id].host === key)
      const live = on.filter(id => !world.goneOf(id)).map(world.nameOf)
      return { tone: 'warn', lead: 'What this costs', items: [
        `It runs when a container is put on this Tor, when Firefox starts and when you press Re-check. ${v === 'onion' ? 'Nobody sees the exit address, because an onion address is reached inside Tor.' : v === 'own' ? 'Each time, that server sees the exit address, unless your URL is an onion address. A server at home or on your own domain ties your Tor use to you.' : `Each time, ${who} sees the exit address.`}`,
        v === 'torproject' ? 'Containers on this Tor are blocked until it says the address is a Tor exit.' : `Containers on this Tor are blocked until ${who} has answered through the port.`,
        on.length && v !== target.check ? fmt.checkedNow(live, on.length - live.length) : '',
        ...shared
      ].filter(Boolean) }
    }
    if (v === 'off') return { tone: 'danger', lead: CHECKS_OFF[0], items: CHECKS_OFF.slice(1) }
    const them = v === 'own' ? 'that server' : who
    return { tone: 'warn', lead: 'What this costs', items: [
      v === 'own'
        ? 'About every 10 minutes that server sees this exit\'s address, and that the request came from Firefox. An .i2p or .onion site sees no IP address. A server at home or on your own domain ties the exit to you.'
        : `About every 10 minutes ${who} sees this exit's address, and that the request came from Firefox. It can link those visits over time.`,
      v === 'mullvad' ? 'Mullvad learns of a server that is not its own.' : '',
      `If ${them} stops answering, containers on this exit are blocked as "Blocked: check failed" until it answers or you choose another check.${v === 'wtfismyip' ? ' A failing exit is re-checked once a minute, as wtfismyip asks.' : ''}`,
      ...shared
    ].filter(Boolean) }
  }

  /** @param {any} target @returns {{ value: string, url: string, rule: string, field: string, error: string, busy: boolean }} */
  function checkDraft (target) {
    const own = target.own && typeof target.own === 'object' ? target.own : {}
    return {
      value: typeof target.check === 'string' ? target.check : '',
      url: typeof own.url === 'string' ? own.url : '',
      rule: typeof own.rule === 'string' ? own.rule : '2xx',
      field: typeof own.field === 'string' && own.field ? own.field : 'ip',
      error: '',
      busy: false
    }
  }

  // the select edits the draft only, since Firefox moves a closed select on
  // every arrow key
  /**
   * @param {{ kind: 'tor' | 'custom', key: string, label: string, target: () => any, draft: any, world: () => { snapshot: StateSnapshot, nameOf: (id: string) => string, goneOf: (id: string) => boolean }, send: (msg: object) => Promise<any>, done: (changed: boolean) => void, refused?: () => void }} o
   * @returns {{ el: HTMLElement, patch: () => void }}
   */
  function chooser (o) {
    const { kind, key, draft: d } = o
    /** @param {string} name */
    const k = name => `${name}:${key}`
    const sel = h('select', { class: 'bk', dataK: k('chksel') },
      // a check nobody knows is not shown as if the first choice were in force
      providers.offers(kind, d.value) ? null : h('option', { value: '', text: 'Choose', selected: true, disabled: true, hidden: true }),
      checkOptions(kind, d.value))
    const err = h('div', { role: 'alert' })
    const box = h('div', { class: 'cost banner', role: 'status' })
    let boxed = ''
    const answered = h('dd')
    const learns = h('dd')
    const facts = h('dl', { class: 'kv' }, h('dt', { text: 'Answered by' }), answered, h('dt', { text: 'Bulkhead learns' }), learns)
    const reads = h('div', { class: 'reads' })
    const buttons = h('div', { class: 'row' })

    // every part stays and is only rewritten, so a box keeps its focus and what was typed
    const url = h('input', { type: 'text', placeholder: 'https://', value: d.url, maxLength: 300, spellcheck: 'false', autocomplete: 'off', dataK: k('chkurl'), oninput: () => {
      d.url = url.value
      limitRules(rule, d)
      draw()
    } })
    const field = h('input', { type: 'text', value: d.field, maxLength: 60, spellcheck: 'false', autocomplete: 'off', dataK: k('chkfield'), oninput: () => {
      d.field = field.value
    } })
    const fieldLabel = h('label', { class: 'fld' }, 'Field name', field)
    const rule = h('select', { class: 'bk', dataK: k('chkrule'), onchange: () => {
      d.rule = rule.value
      draw()
    } }, OWN_RULES.map(([id, text]) => h('option', { value: id, text, selected: id === d.rule })))
    const ruleRow = h('div', null, h('label', { class: 'fld' }, 'It passes when', rule), fieldLabel)
    const own = h('div', { class: 'own' }, h('label', { class: 'fld' }, 'Check address, no redirects', url), h('p', { class: 'sub', text: URL_HINT[kind] }), ruleRow)
    limitRules(rule, d)

    /** @param {string} text */
    function fail (text) {
      d.error = text
      err.textContent = ''
      if (text) put(err, h('div', { class: 'banner danger', text }))
    }

    function cost () {
      const target = o.target()
      if (!target || !providers.offers(kind, d.value)) return
      const c = costOf(kind, d.value, target, key, o.world())
      const now = [c.tone, c.lead, ...c.items].join('\n')
      // a live region, so it is left alone while it says the same
      if (now === boxed) return
      boxed = now
      box.className = `cost banner ${c.tone}`
      box.textContent = ''
      put(box, h('p', null, h('strong', { text: c.lead })), h('ul', null, c.items.map(t => h('li', { text: t }))))
    }

    function draw () {
      const target = o.target()
      const v = d.value
      const known = Boolean(target) && providers.offers(kind, v)
      const cancel = h('button', { type: 'button', class: 'quiet', dataK: k('chkcancel'), text: 'Cancel', onclick: () => o.done(false) })
      facts.hidden = box.hidden = reads.hidden = !known
      own.hidden = !(known && v === 'own')
      buttons.textContent = ''
      if (!known) {
        put(buttons, cancel)
        return
      }
      answered.textContent = answeredBy(kind, v)
      learns.textContent = learnsFrom(kind, v)
      fieldLabel.hidden = ruleOf(d) !== 'json'
      ruleRow.className = ruleOf(d) === 'json' ? 'grid2' : ''
      cost()
      const { st, after } = willRead(kind, d, target)
      reads.textContent = ''
      put(reads, h('span', { class: 'sub', text: 'Status will read' }), pill(st), after ? h('span', { class: 'sub', text: after }) : null)
      // the user's own address can change while the choice stays, so that one always has its button
      if (v === target.check && v !== 'own') {
        put(buttons, h('button', { type: 'button', dataK: k('chkapply'), text: 'Close', onclick: () => o.done(false) }))
        return
      }
      put(buttons, h('button', { type: 'button', class: v === 'off' ? 'danger' : '', dataK: k('chkapply'), dataPress: v === 'off' || v === 'local' ? 'takes' : 'acts', ariaDisabled: d.busy ? 'true' : null, text: applyWords(kind, v), onclick: apply }), cancel)
    }

    /** @param {Event} e */
    async function apply (e) {
      if (d.busy) return
      const go = /** @type {HTMLElement} */ (e.currentTarget)
      d.busy = true
      go.setAttribute('aria-disabled', 'true')
      fail('')
      /** @type {Record<string, unknown>} */
      const msg = { cmd: 'setCheck', target: key, check: d.value }
      if (d.value === 'own') msg.own = { url: d.url, rule: ruleOf(d), field: d.field }
      const out = await o.send(msg)
      d.busy = false
      if (out && out.ok) {
        o.done(true)
        return
      }
      go.removeAttribute('aria-disabled')
      fail((out && typeof out.error === 'string' && out.error) || 'Could not change this check.')
      if (out && out.field === 'url') url.focus()
      else if (out && out.field === 'field') field.focus()
      else if (out && out.field === 'rule') rule.focus()
      if (o.refused) o.refused()
    }

    sel.addEventListener('change', () => {
      d.value = sel.value
      fail('')
      draw()
    })
    if (d.error) fail(d.error)
    draw()
    return {
      el: h('div', { class: 'chooser', role: 'group', ariaLabel: o.label },
        h('label', { class: 'fld' }, o.label, sel),
        h('p', { class: 'sub', text: 'A check asks a service what address this exit comes out at. Nothing changes until you press the button below.' }),
        h('div', { class: 'chooser-body' }, facts, own, box, reads, err, buttons)),
      patch: cost
    }
  }

  let made = 0

  // built once per opening and only patched after, so what was typed, the
  // caret and the undo history outlive every redraw
  /**
   * @param {{ key: string, exit: any, world: () => { snapshot: StateSnapshot, nameOf: (id: string) => string, goneOf: (id: string) => boolean }, send: (msg: object) => Promise<any>, saved: (id: string) => void, refused: () => void, cancelled: () => void }} o
   * @returns {{ el: HTMLElement, patch: () => void }}
   */
  function exitForm (o) {
    const exit = o.exit
    const n = ++made
    /** @param {string} f */
    const id = f => `cxf${n}-${f}`
    /** @param {string} f */
    const k = f => `cx:${o.key}:${f}`
    const named = exit && exit.label !== exit.host && exit.label !== `${exit.host}:${exit.port}`
    /** @type {any} */
    const d = exit
      ? { label: named ? exit.label : '', host: exit.host, port: String(exit.port), user: exit.username || '', pass: '', login: Boolean(exit.username) }
      : { label: '', host: '', port: '', user: '', pass: '', login: false, value: '', url: '', rule: '2xx', field: 'ip' }
    /** @type {Record<string, HTMLElement>} */
    const box = {}
    /** @type {Record<string, HTMLElement>} */
    const err = {}
    let busy = false

    /** @param {string} f @param {string} text */
    const fail = (f, text) => {
      err[f].textContent = text
      err[f].hidden = false
      box[f].setAttribute('aria-invalid', 'true')
    }
    /** @param {string} f */
    const clear = (f) => {
      if (err[f].hidden) return
      err[f].textContent = ''
      err[f].hidden = true
      box[f].removeAttribute('aria-invalid')
    }
    /** @param {string} f @param {string} name @param {HTMLElement} control @param {string} [note] */
    const wrap = (f, name, control, note) => {
      box[f] = control
      err[f] = h('div', { class: 'cxf-err', id: id(`${f}-err`), role: 'alert', hidden: true })
      return h('div', { class: `cxf-f ${f}` }, h('label', { htmlFor: id(f) }, name, note ? h('i', { text: ` ${note}` }) : null), control, err[f])
    }
    /** @param {string} f @param {string} name @param {Record<string, unknown>} props @param {string} [note] */
    const text = (f, name, props, note) => {
      const input = h('input', { type: 'text', id: id(f), dataK: k(f), value: d[f], spellcheck: 'false', autocomplete: 'off', ariaDescribedby: id(`${f}-err`), ...props })
      input.addEventListener('input', () => {
        d[f] = input.value
        clear(f)
        // decided while typing, since a line that appears on blur moves the button
        // out from under the click
        if (f === 'host') hostHint.hidden = !providers.looksLikeName(d.host)
        if (f === 'url') {
          limitRules(box.rule, d)
          clear('rule')
          patch()
        }
      })
      return wrap(f, name, input, note)
    }
    const hostHint = h('p', { class: 'cxf-hint', text: 'Your system looks this name up on every connection. An IP address avoids that.', hidden: !providers.looksLikeName(d.host) })

    /** @type {any} */
    let pick = null
    /** @type {any} */
    let fieldBox = null
    /** @type {any} */
    let ownRow = null
    if (!exit) {
      pick = h('select', { class: 'bk', id: id('check'), dataK: k('check'), ariaRequired: 'true', ariaDescribedby: `${id('check-err')} ${id('cost')}` },
        h('option', { value: '', text: 'Choose', selected: true, disabled: true, hidden: true }), checkOptions('custom', ''))
      pick.addEventListener('change', () => {
        d.value = pick.value
        clear('check')
        clear('url')
        patch()
      })
      const rule = h('select', { class: 'bk', id: id('rule'), dataK: k('rule') }, OWN_RULES.map(([v, t]) => h('option', { value: v, text: t, selected: v === d.rule })))
      rule.addEventListener('change', () => {
        d.rule = rule.value
        patch()
      })
      fieldBox = text('field', 'Field name', { maxLength: 60 })
      ownRow = h('div', { class: 'cxf-line', hidden: true }, text('url', 'Address', { placeholder: 'https://', maxLength: 300 }), wrap('rule', 'It passes when', rule), fieldBox)
    }
    const urlHint = h('p', { class: 'cxf-hint', text: URL_HINT.custom, hidden: true })
    const cost = h('div', { id: id('cost'), role: 'status' })
    let costs = ''
    const go = h('button', { type: 'submit', dataK: k('go'), dataPress: exit ? 'acts' : null, text: exit ? 'Save' : 'Add exit' })
    const foot = h('div', { role: 'alert' })

    function patch () {
      if (exit) return
      const v = d.value
      ownRow.hidden = urlHint.hidden = v !== 'own'
      fieldBox.hidden = ruleOf(d) !== 'json'
      const word = v === 'off' ? 'Add with no checks' : 'Add exit'
      if (go.textContent !== word) go.textContent = word
      let now = 'Whoever you choose sees this exit\'s address about every 10 minutes, so Bulkhead does not choose for you.'
      if (v === 'off') now = CHECKS_OFF.join(' ')
      else if (v === 'own') now = 'That server sees this exit\'s address about every 10 minutes. An .i2p or .onion site sees no IP address. A server at home or on your own domain ties the exit to you.'
      else if (v) {
        const learns = v === 'reach' ? 'that traffic passes, not where it comes out' : `${learnsFrom('custom', v)[0].toLowerCase()}${learnsFrom('custom', v).slice(1, -1)}`
        const also = fmt.sharedNote(v, providers.sharedChecks('custom', v, '', o.world().snapshot))
        now = `${fmt.atStart(fmt.service({ check: v }))} (${shownAt(v)}) sees this exit's address about every 10 minutes. Bulkhead learns ${learns}.${also ? ` ${also}` : ''}`
      }
      if (now === costs) return
      costs = now
      cost.textContent = ''
      put(cost, v === 'off'
        ? h('div', { class: 'banner warn' }, h('strong', { text: CHECKS_OFF[0] }), ` ${CHECKS_OFF.slice(1).join(' ')}`)
        : h('p', { class: 'cxf-hint', text: now }))
    }

    const loginLink = h('div', null, h('button', { type: 'button', class: 'linkbtn', dataK: k('login'), text: 'Add a username and password', onclick: () => {
      d.login = true
      showLogin()
      box.user.focus()
    } }))
    const loginRow = h('div', { class: 'cxf-line' }, text('user', 'Username', { maxLength: 255 }),
      text('pass', 'Password', { type: 'password', autocomplete: 'new-password', maxLength: 255, placeholder: exit && exit.username ? 'Unchanged' : '' }))
    const loginNote = h('p', { class: 'cxf-hint', text: exit && exit.username ? `${LOGIN_NOTE} Leave the password empty to keep the saved one. Clear the username to remove both.` : LOGIN_NOTE })
    const showLogin = () => {
      loginLink.hidden = d.login
      loginRow.hidden = loginNote.hidden = !d.login
    }

    /** @param {any} out */
    function refused (out) {
      o.refused()
      const said = (out && typeof out.error === 'string' && out.error) || 'Could not save this exit.'
      if (out && (out.field === 'user' || out.field === 'pass')) {
        d.login = true
        showLogin()
      }
      const f = out && typeof out.field === 'string' && Object.hasOwn(box, out.field) && !box[out.field].closest('[hidden]') ? out.field : ''
      if (!f) {
        put(foot, h('div', { class: 'banner danger', text: said }))
        go.focus({ preventScroll: true })
        return
      }
      fail(f, f === 'url' && out.code === 'scheme' ? 'Start with https://, with no username in it.' : said)
      box[f].focus()
    }

    async function save () {
      if (busy) return
      foot.textContent = ''
      const host = d.host.trim()
      const port = d.port.trim()
      /** @type {Record<string, string>} */
      const bad = {}
      const wrong = providers.hostProblem(host)
      if (wrong) bad.host = HOST_WORDS[wrong]
      if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) bad.port = 'Use 1 to 65535.'
      if (d.pass && !d.user) bad.user = 'Enter the username too.'
      if (!exit && !d.value) bad.check = CHOOSE
      for (const f of Object.keys(err)) bad[f] ? fail(f, bad[f]) : clear(f)
      if (bad.user) {
        d.login = true
        showLogin()
      }
      const first = ['host', 'port', 'check', 'user'].find(f => bad[f])
      if (first) {
        box[first].focus()
        return
      }
      /** @type {Record<string, unknown>} */
      const sent = { label: d.label.trim(), host, port: Number(port), username: d.user, password: d.pass }
      if (exit) sent.id = exit.id
      else {
        sent.check = d.value
        if (d.value === 'own') sent.own = { url: d.url, rule: ruleOf(d), field: d.field }
      }
      // a second press while the first is on its way would add the exit twice
      busy = true
      go.setAttribute('aria-disabled', 'true')
      const out = await o.send({ cmd: 'customSave', exit: sent })
      busy = false
      go.removeAttribute('aria-disabled')
      if (out && out.ok) o.saved(String(out.id))
      else refused(out)
    }

    const el = h('form', { class: `cxf${exit ? '' : ' inset'}`, noValidate: true, ariaLabel: exit ? `Edit ${exit.label}` : null, ariaLabelledby: exit ? null : id('title'), onsubmit: (/** @type {Event} */ e) => {
      e.preventDefault()
      save()
    } },
    exit ? null : h('h3', { id: id('title'), text: 'New exit' }),
    h('div', { class: 'cxf-line' },
      text('host', 'Host', { placeholder: 'such as 127.0.0.1', maxLength: 255, ariaRequired: 'true' }),
      text('port', 'Port', { inputMode: 'numeric', maxLength: 5, ariaRequired: 'true' }),
      text('label', 'Name', { maxLength: 60 }, 'optional'),
      exit ? null : wrap('check', 'Who checks this exit', pick)),
    hostHint, ownRow, exit ? null : urlHint, exit ? null : cost, loginLink, loginRow, loginNote, foot,
    h('div', { class: 'row' }, go, h('button', { type: 'button', class: 'quiet', dataK: k('cancel'), text: 'Cancel', onclick: () => o.cancelled() })))
    showLogin()
    patch()
    return { el, patch }
  }

  /**
   * @param {{ draft: { label: string, port: string, error: string, busy: boolean }, send: (msg: object) => Promise<any>, redraw: (key: string) => void, added: (id: string) => void, cancelled: () => void }} o
   * @returns {HTMLElement}
   */
  function torForm (o) {
    const d = o.draft
    const label = h('input', { type: 'text', maxLength: 60, placeholder: 'Your name for it, such as second Tor', ariaLabel: 'Your name for it', value: d.label, spellcheck: 'false', autocomplete: 'off', dataK: 'tor-label', oninput: () => {
      d.label = label.value
    } })
    const port = h('input', { type: 'text', class: 'port', inputMode: 'numeric', maxLength: 5, placeholder: 'Port', ariaLabel: 'Port on 127.0.0.1', value: d.port, autocomplete: 'off', dataK: 'tor-port', oninput: () => {
      d.port = port.value
    } })
    async function add () {
      if (d.busy) return
      const typed = d.port.trim()
      d.busy = true
      d.error = ''
      o.redraw('tor-save')
      const out = await o.send({ cmd: 'addTorPort', port: /^\d+$/.test(typed) ? Number(typed) : NaN, label: d.label, check: 'local' })
      d.busy = false
      if (out && out.ok) {
        o.added(String(out.id))
        return
      }
      d.error = (out && typeof out.error === 'string' && out.error) || 'Could not add this port.'
      o.redraw('tor-port')
    }
    return h('form', { class: 'torform', noValidate: true, ariaLabel: 'Add a Tor on another port', onsubmit: (/** @type {Event} */ e) => {
      e.preventDefault()
      add()
    } },
    h('h3', { text: 'Add a Tor on another port' }),
    h('div', { class: 'row wrap' }, label, h('code', { class: 'sub', text: '127.0.0.1 :' }), port),
    h('p', { class: 'sub', text: 'For a second Tor you set up yourself. Bulkhead shows your name for it and cannot check what that Tor does. It starts with the check "This computer only".' }),
    h('div', { role: 'alert' }, d.error ? h('div', { class: 'banner danger', text: d.error }) : null),
    h('div', { class: 'row' },
      h('button', { type: 'submit', dataK: 'tor-save', ariaDisabled: d.busy ? 'true' : null, text: 'Add this Tor' }),
      h('button', { type: 'button', class: 'quiet', dataK: 'tor-cancel', text: 'Cancel', onclick: () => o.cancelled() })))
  }

  root.cardForms = { chooser, exitForm, torForm, checkLine, checkDraft, learnsFrom }
})(globalThis)
