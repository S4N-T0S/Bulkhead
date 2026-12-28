'use strict'
const test = require('node:test')
const assert = require('node:assert')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const providers = require('../../src/providers.js')
const fmt = require('../../src/ui/fmt.js')

// as much of an element as the forms touch
/** @param {string} tag @param {any} props @param {...any} kids @returns {any} */
function h (tag, props, ...kids) {
  /** @type {any} */
  const el = {
    tag, kids: [], on: {}, attrs: {}, k: '', hidden: false, disabled: false, value: '', text: '',
    get options () {
      return all(el).filter(x => x.tag === 'option')
    },
    get textContent () {
      return el.text
    },
    set textContent (v) {
      el.kids = []
      el.text = v
    },
    addEventListener: (/** @type {string} */ type, /** @type {Function} */ fn) => (el.on[type] = fn),
    setAttribute: (/** @type {string} */ k, /** @type {string} */ v) => (el.attrs[k] = v),
    removeAttribute: (/** @type {string} */ k) => delete el.attrs[k],
    closest: () => null,
    focus () {}
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'text') el.text = v
    else if (k === 'dataK') el.k = v
    else if (k.startsWith('on')) el.on[k.slice(2)] = v
    else el[k] = v
  }
  put(el, ...kids)
  if (tag === 'select') el.value = (el.options.find((/** @type {any} */ x) => x.selected) || el.options[0]).value
  return el
}
/** @param {any} el @param {...any} kids @returns {any} */
function put (el, ...kids) {
  el.kids.push(...kids.flat(Infinity).filter(x => x != null && x !== false))
  return el
}
/** @param {any} el @returns {any[]} */
const all = el => [el, ...el.kids.filter((/** @type {any} */ x) => typeof x === 'object').flatMap(all)]
/** @param {any} root @param {string} k */
const by = (root, k) => all(root).find(x => x.k === k)
/** @param {any} root @param {any} el @returns {boolean} */
const onShow = (root, el) => root === el || (!root.hidden && root.kids.some((/** @type {any} */ x) => typeof x === 'object' && onShow(x, el) && !x.hidden))
/** @param {any} el @param {string} type @param {string} value */
const change = (el, type, value) => {
  el.value = value
  el.on[type]()
}

const ctx = vm.createContext({ fmt, providers, parts: { h, put, pill: () => h('span', null) } })
const file = path.join(__dirname, '..', '..', 'src', 'options', 'forms.js')
vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file })
const { learnsFrom } = ctx.cardForms

// real answers from 2026-12-21, with a documentation address swapped in
const ANSWERS = {
  mullvad: '{"ip":"203.0.113.9","country":"Switzerland","city":"Zurich","longitude":8.55,"latitude":47.366667,"mullvad_exit_ip":false,"mullvad_exit_ip_hostname":"","mullvad_server_type":"WireGuard","blacklisted":{"blacklisted":false,"results":[]},"organization":"DataPacket"}',
  torproject: '{"IsTor":false,"IP":"203.0.113.9"}',
  wtfismyip: '{"YourFuckingIPAddress":"203.0.113.9","YourFuckingLocation":"Zurich, ZH, Switzerland","YourFuckingHostname":"203.0.113.9","YourFuckingISP":"Datacamp Limited","YourFuckingTorExit":false,"YourFuckingCity":"Zurich","YourFuckingCountry":"Switzerland","YourFuckingCountryCode":"CH"}',
  identme: '{"asn":212238,"aso":"Datacamp Limited","cc":"CH","city":"Zurich","continent":"EU","country":"Switzerland","hostname":"unn-203-0-113-9.datapacket.com","ip":"203.0.113.9","latitude":47.3769,"longitude":8.54169,"postal":"8000","type":"hosting","tz":"Europe/Zurich","weather":"SZXX0033"}',
  ipify: '{"ip":"203.0.113.9"}'
}

test('what Settings says Bulkhead learns from a check is no more than it takes from the answer', () => {
  const ADDRESS = { health: 'up', ip: '203.0.113.9' }
  for (const [check, text] of Object.entries(ANSWERS)) {
    for (const kind of ['custom', 'tor']) {
      const onTor = kind === 'tor'
      const kept = providers.readAnswer(check, undefined, 200, text, onTor)
      const said = learnsFrom(kind, check)
      if (check === 'torproject' && onTor) {
        assert.deepEqual(kept, { health: 'nottor', ip: '203.0.113.9' })
        assert.equal(said, 'The exit address, and whether the Tor Project lists it as a Tor exit. No country.')
        continue
      }
      // the country and the "no Mullvad server" part are not read
      assert.deepEqual(kept, ADDRESS, `${kind} ${check}`)
      assert.equal(said, 'The exit address only.', `${kind} ${check}`)
    }
  }
})

const world = () => ({ snapshot: { containers: {}, customExits: [], torPorts: [] }, nameOf: String, goneOf: () => false })
const dead = (/** @type {any} */ rule) => rule.options.filter((/** @type {any} */ o) => o.disabled).map((/** @type {any} */ o) => o.value)

test('"Your own URL" brings up the address box for a custom exit and for a Tor port, and no other check does', () => {
  for (const [kind, key] of [['custom', 'custom:a'], ['tor', 'tor:tor']]) {
    const target = { check: 'reach', port: 9050 }
    const { el } = ctx.cardForms.chooser({ kind, key, label: 'x', target: () => target, draft: ctx.cardForms.checkDraft(target), world, send: async () => ({ ok: true }), done () {} })
    const url = by(el, `chkurl:${key}`)
    const sel = by(el, `chksel:${key}`)
    assert.ok(sel.options.some((/** @type {any} */ o) => o.value === 'own'), kind)
    assert.equal(onShow(el, url), false, kind)
    change(sel, 'change', 'own')
    assert.equal(onShow(el, url), true, kind)
    change(sel, 'change', 'ipify')
    assert.equal(onShow(el, url), false, kind)
  }
})

test('what a check costs a Tor port names who sees the exit address, also when it is the user\'s own URL', () => {
  const said = (/** @type {string} */ check) => {
    const target = { check, port: 9050 }
    const { el } = ctx.cardForms.chooser({ kind: 'tor', key: 'tor:tor', label: 'x', target: () => target, draft: ctx.cardForms.checkDraft(target), world, send: async () => ({ ok: true }), done () {} })
    return all(el).filter(x => typeof x.text === 'string' && x.text.startsWith('It runs when')).map(x => x.text.split('. ').slice(1).join('. '))
  }
  assert.deepEqual(said('own'), ['Each time, that server sees the exit address, unless your URL is an onion address. A server at home or on your own domain ties your Tor use to you.'])
  assert.deepEqual(said('onion'), ['Nobody sees the exit address, because an onion address is reached inside Tor.'])
  assert.deepEqual(said('torproject'), ['Each time, the Tor Project sees the exit address.'])
})

test('"No checks" says which failed pages Bulkhead does not go by, in the chooser and in the add-exit form', () => {
  const said = 'With checks off, Bulkhead only notices when pages fail to load. Failed .i2p and .onion pages do not count.'
  const target = { check: 'reach', port: 1080 }
  const chooser = ctx.cardForms.chooser({ kind: 'custom', key: 'c', label: 'x', target: () => target, draft: ctx.cardForms.checkDraft(target), world, send: async () => ({ ok: true }), done () {} })
  const form = ctx.cardForms.exitForm({ key: 'new', exit: null, world, send: async () => ({ ok: true }), saved () {}, refused () {}, cancelled () {} })
  for (const [el, sel] of [[chooser.el, 'chksel:c'], [form.el, 'cx:new:check']]) {
    change(by(el, sel), 'change', 'off')
    assert.ok(all(el).some(x => x.tag === 'strong' && x.text === said), sel)
  }
})

test('an http address leaves only "Any 2xx answer" to choose, and the rule chosen before comes back with https', async () => {
  const target = { check: 'own', port: 9050, own: { url: 'https://check.example/', rule: 'json', field: 'addr' } }
  /** @type {any} */
  let sent
  const send = async (/** @type {any} */ msg) => {
    sent = msg.own || msg.exit.own
    return { ok: false }
  }
  const chooser = ctx.cardForms.chooser({ kind: 'custom', key: 'c', label: 'x', target: () => target, draft: ctx.cardForms.checkDraft(target), world, send, done () {} })
  const form = ctx.cardForms.exitForm({ key: 'new', exit: null, world, send, saved () {}, refused () {}, cancelled () {} })
  change(by(form.el, 'cx:new:check'), 'change', 'own')
  change(by(form.el, 'cx:new:host'), 'input', '127.0.0.1')
  change(by(form.el, 'cx:new:port'), 'input', '4447')
  change(by(form.el, 'cx:new:rule'), 'change', 'json')
  for (const [name, el, url, rule, field, go] of [
    ['chooser', chooser.el, 'chkurl:c', 'chkrule:c', 'chkfield:c', async () => by(chooser.el, 'chkapply:c').on.click({ currentTarget: h('button', null) })],
    ['form', form.el, 'cx:new:url', 'cx:new:rule', 'cx:new:field', async () => form.el.on.submit({ preventDefault () {} })]
  ]) {
    change(by(el, url), 'input', 'https://check.example/')
    assert.deepEqual([dead(by(el, rule)), by(el, rule).value, onShow(el, by(el, field))], [[], 'json', true], name)
    for (const text of ['http://example.i2p/', '  HTTP://example.i2p/']) {
      change(by(el, url), 'input', text)
      assert.deepEqual([dead(by(el, rule)), by(el, rule).value, onShow(el, by(el, field))], [['ip', 'json'], '2xx', false], name)
    }
    await go()
    assert.equal(sent.rule, '2xx', name)
    change(by(el, url), 'input', 'https://example.i2p/')
    assert.deepEqual([dead(by(el, rule)), by(el, rule).value, onShow(el, by(el, field))], [[], 'json', true], name)
    await new Promise(resolve => setImmediate(resolve))
    await go()
    assert.equal(sent.rule, 'json', name)
  }
})

test('the add-exit form says what is wrong with an address in one short line', async () => {
  let code = 'scheme'
  const form = ctx.cardForms.exitForm({ key: 'new', exit: null, world, send: async () => ({ ok: false, field: 'url', code, error: 'the long one' }), saved () {}, refused () {}, cancelled () {} })
  change(by(form.el, 'cx:new:check'), 'change', 'own')
  change(by(form.el, 'cx:new:host'), 'input', '127.0.0.1')
  change(by(form.el, 'cx:new:port'), 'input', '4447')
  for (const [next, said] of [['scheme', 'Start with https://, with no username in it.'], ['name', 'the long one']]) {
    code = next
    form.el.on.submit({ preventDefault () {} })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(all(form.el).some(x => x.text === said), next)
  }
})

test('a check with no URL kept reads as none on the cards too', () => {
  const own = { url: 'https://check.example/', rule: '2xx', field: '' }
  for (const [kind, none] of [['tor', 'No check is set for this Tor.'], ['custom', 'No check is set for this exit.']]) {
    assert.equal(ctx.cardForms.checkLine(kind, { check: 'own' }).text, none)
    assert.match(ctx.cardForms.checkLine(kind, { check: 'own', own }).text, /^Checked with your own URL/)
  }
})
