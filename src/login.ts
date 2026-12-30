import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { env } from 'node:process'
import { callbackCode, newRequest, localDevice, exchange, Notice, type Session } from './sign-api'

// Private loopback receiver, one time and only during a user-initiated login. The callback
// never supplies a target API host or a token. Exchange the returned code with our PKCE verifier.
export function authorize(owner: string, signal: AbortSignal, launch = openBrowser): Promise<Session> {
  const ids = localDevice()
  return new Promise((resolve, reject) => {
    const server = createServer({ maxHeaderSize: 32768, requestTimeout: 8000, headersTimeout: 7000 })
    let finished = false
    const timeout = setTimeout(() => fail('授权超时，请重新登录。'), 300000)
    const cancel = () => fail('已取消授权。')
    function close() {
      finished = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      server.close()
      server.closeIdleConnections?.()
    }
    function fail(reason: string) {
      if (finished) return
      close()
      reject(new Notice(reason))
    }
    server.on('error', () => fail('本机授权回调不可用，请重试。'))
    server.maxConnections = 4
    server.listen(0, '127.0.0.1', () => {
      if (signal.aborted || finished) return cancel()
      signal.addEventListener('abort', cancel, { once: true })
      const loc = server.address()
      if (!loc || typeof loc === 'string') return fail('未能启动本地授权。')
      const host = '127.0.0.1:' + loc.port
      const request = newRequest('http://' + host + '/authorize', ids)
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('Content-Security-Policy', "default-src 'none'")
        res.setHeader('Connection', 'close')
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        if (
          finished ||
          req.method !== 'GET' ||
          req.headers.host !== host ||
          !req.url?.startsWith('/authorize?')
        ) {
          res.writeHead(404).end()
          return
        }
        const code = callbackCode(new URL(req.url, 'http://' + host).searchParams, request.trace)
        if (!code) {
          res.writeHead(400).end('未收到有效授权码，请返回 Orca 重试。')
          return
        }
        res.end('已收到授权码，请返回 Orca 查看 TRAE CN 积分面板。可以关闭此页。')
        close()
        void exchange(owner, ids, code, request.verifier).then(resolve, reject)
      })
      void launch(request.url).catch(() => fail('无法启动默认浏览器。'))
    })
  })
}
function openBrowser(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const exe = join(env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe')
    const p = spawn(exe, ['url.dll,FileProtocolHandler', url], { windowsHide: true, stdio: 'ignore' })
    p.once('error', reject)
    p.once('spawn', () => {
      p.unref()
      resolve()
    })
  })
}
