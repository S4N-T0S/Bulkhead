// A minimal SOCKS5 listener that genuinely connects out, so the suite can
// hold a working custom exit without a tunnel. CONNECT only; the runner
// binds it to 127.0.0.1, so nothing is exposed off the machine. With options
// it stands in for tor, taking a login and answering a request that is not
// SOCKS the way tor does.
import net from 'node:net'

const TOR_501 = 'HTTP/1.0 501 Tor is not an HTTP Proxy\r\n'
  + 'Content-Type: text/html; charset=iso-8859-1\r\n\r\n'
  + '<html>\n<head>\n<title>This is a SOCKS Proxy, Not An HTTP Proxy</title>\n</head>\n<body>\n'
  + '<h1>This is a SOCKs proxy, not an HTTP proxy.</h1>\n</body>\n</html>\n'
const TOR_USER = '<torS0X>0'

/** @param {Buffer} buf @returns {{ host: string, port: number } | null | undefined} undefined while more bytes are needed */
function parseConnect (buf) {
  if (buf.length < 5) return undefined
  if (buf[0] !== 0x05) return null
  const atyp = buf[3]
  let host, off
  if (atyp === 0x01) {
    if (buf.length < 8) return undefined
    host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`
    off = 8
  } else if (atyp === 0x03) {
    const len = buf[4]
    if (buf.length < 5 + len) return undefined
    host = buf.subarray(5, 5 + len).toString('utf8')
    off = 5 + len
  } else {
    return null
  }
  if (buf.length < off + 2) return undefined
  return { host, port: buf.readUInt16BE(off) }
}

/** @param {Buffer} buf @returns {{ user: string, pass: string, length: number } | undefined} */
function parseLogin (buf) {
  if (buf.length < 2) return undefined
  const ulen = buf[1]
  if (buf.length < 3 + ulen) return undefined
  const plen = buf[2 + ulen]
  if (buf.length < 3 + ulen + plen) return undefined
  return {
    user: buf.subarray(2, 2 + ulen).toString('utf8'),
    pass: buf.subarray(3 + ulen, 3 + ulen + plen).toString('utf8'),
    length: 3 + ulen + plen
  }
}

/**
 * @param {(target: { host: string, port: number }, login?: { user: string, pass: string }) => void} [onConnect] sees
 *   every destination this listener is asked to carry
 * @param {(target: { host: string, port: number }) => { host: string, port: number } | 'refuse' | 'drop'} [resolve]
 *   where to really connect, for names that exist only in the test
 * @param {{ auth?: 'none' | 'optional' | 'required', tor?: boolean }} [opts] tor: answer what is not SOCKS as tor does
 */
export function socksServer (onConnect, resolve = target => target, opts = {}) {
  const auth = opts.auth || 'none'
  /** @type {Set<net.Socket>} */
  const live = new Set()
  let port = 0
  const server = net.createServer((sock) => {
    out.connections++
    live.add(sock)
    sock.on('close', () => live.delete(sock))
    sock.on('error', () => {})
    /** @type {'greet' | 'login' | 'connect' | 'carry'} */
    let stage = 'greet'
    let buf = Buffer.alloc(0)
    /** @type {{ user: string, pass: string } | undefined} */
    let login

    /** @param {{ host: string, port: number }} target */
    const carry = (target) => {
      stage = 'carry'
      if (login) out.logins.push({ ...login, host: target.host, port: target.port })
      if (onConnect) onConnect(target, login)
      const to = resolve(target)
      if (to === 'drop') return sock.destroy()
      if (to === 'refuse') return sock.end(Buffer.from([0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
      const go = () => {
        if (sock.destroyed) return
        const up = net.connect(to.port, to.host, () => {
          sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
          sock.pipe(up)
          up.pipe(sock)
        })
        up.on('error', () => sock.destroy())
        sock.on('close', () => up.destroy())
      }
      if (out.delay > 0) setTimeout(go, out.delay)
      else go()
    }

    const step = () => {
      if (stage === 'greet') {
        if (buf.length < 2) return
        if (opts.tor && buf[0] !== 0x05) {
          if (!'GHPC'.includes(String.fromCharCode(buf[0]))) return sock.destroy()
          out.looks++
          return sock.end(TOR_501)
        }
        let methods = Buffer.alloc(0)
        if (buf[0] === 0x05) {
          if (buf.length < 2 + buf[1]) return
          methods = buf.subarray(2, 2 + buf[1])
          buf = buf.subarray(2 + buf[1])
        } else {
          buf = Buffer.alloc(0)
        }
        const offered = methods.includes(0x02)
        if (auth === 'required' && !offered) return sock.end(Buffer.from([0x05, 0xff]))
        if (auth !== 'none' && offered) {
          sock.write(Buffer.from([0x05, 0x02]))
          stage = 'login'
        } else {
          sock.write(Buffer.from([0x05, 0x00]))
          stage = 'connect'
        }
      }
      if (stage === 'login') {
        const got = parseLogin(buf)
        if (!got) return
        buf = buf.subarray(got.length)
        if (got.user.startsWith('<torS0X>') && got.user !== TOR_USER) return sock.end(Buffer.from([0x01, 0x01]))
        login = { user: got.user, pass: got.pass }
        sock.write(Buffer.from([0x01, 0x00]))
        stage = 'connect'
      }
      if (stage === 'connect') {
        const target = parseConnect(buf)
        if (target === undefined) return
        if (target === null) return sock.end()
        buf = Buffer.alloc(0)
        carry(target)
      }
    }
    sock.on('data', (chunk) => {
      if (stage === 'carry') return
      buf = Buffer.concat([buf, chunk])
      step()
    })
  })
  server.on('listening', () => {
    port = /** @type {{ port: number }} */ (server.address()).port
  })

  const extra = {
    /** @type {{ user: string, pass: string, host: string, port: number }[]} */
    logins: [],
    looks: 0,
    connections: 0,
    // how long a CONNECT waits for its answer, in ms
    delay: 0,
    // Stop listening and drop every open connection, so the port refuses
    // outright instead of a kept-alive connection carrying on.
    kill () {
      server.close()
      for (const s of live) s.destroy()
    },
    /** @returns {Promise<void>} */
    revive () {
      return new Promise((resolve, reject) => {
        const listen = () => {
          server.once('error', reject)
          server.listen(port, '127.0.0.1', () => {
            server.off('error', reject)
            resolve()
          })
        }
        if (server.listening) resolve()
        else setTimeout(listen, 50)
      })
    }
  }
  const out = Object.assign(server, extra)
  return out
}
