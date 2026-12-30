import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import { accountId, parseResponse } from './identity'
import { homedir, platform } from 'node:os'
import { parseLimits, QueryError } from './credits'
import type { Problem, Wallet } from './protocol'

export type Reading = { wallet: Wallet; owner: string }
const programs = () => join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs')
// A short lived CLI process. No terminal, conversation, or access to the IDE's login store.
export function readCli(signal: AbortSignal): Promise<Reading> {
  if (platform() !== 'win32') throw new QueryError('windows')
  const exe = join(programs(), 'TraeCLI', 'bin', 'traex.exe')
  if (!existsSync(exe)) throw new QueryError('missing')
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['app-server', '--stdio'], {
      cwd: join(programs(), 'TraeCLI', 'bin'),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      shell: false
    })
    let done = false,
      buf = '',
      owner = '',
      name = '',
      tier = ''
    let wallet: Wallet | undefined,
      havePlan = false
    let planTimer: ReturnType<typeof setTimeout> | undefined
    const stop = () => fail('timeout')
    const timer = setTimeout(stop, 25000)
    function close() {
      done = true
      clearTimeout(timer)
      clearTimeout(planTimer)
      signal.removeEventListener('abort', stop)
      child.stdin.end()
      const t = setTimeout(() => {
        if (child.exitCode === null) child.kill()
      }, 1200)
      t.unref?.()
      child.once('exit', () => clearTimeout(t))
    }
    function finish() {
      if (!done && wallet) {
        close()
        resolve({ wallet: { ...wallet, name, tier }, owner })
      }
    }
    function fail(reason: Problem) {
      if (!done) {
        close()
        reject(new QueryError(reason))
      }
    }
    function ask(id: number | undefined, method: string, params?: unknown) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    }
    child.on('error', () => fail('unavailable'))
    child.on('exit', () => fail('unavailable'))
    child.stdin.on('error', () => fail('unavailable'))
    child.stdout.setEncoding('utf8')
    child.stdout.on('error', () => fail('unavailable'))
    child.stdout.on('data', (chunk: string) => {
      if (done) return
      buf += chunk
      if (buf.length > 1048576) return fail('unavailable')
      let split
      while (!done && (split = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, split)
        buf = buf.slice(split + 1)
        try {
          if (!line.trim()) continue
          const msg = parseResponse(line)
          if (msg.method || ![1, 2, 3, 4].includes(msg.id)) continue
          if (msg.id === 4) {
            const tiers: Record<number, string> = {
              0: 'Free',
              1: 'Pro',
              3: 'Pro+',
              4: 'Ultra',
              5: 'Lite',
              100: 'Express'
            }
            if (msg.result && accountId(msg.result.userId) === owner)
              tier = tiers[msg.result.identity] || ''
            havePlan = true
            finish()
            continue
          }
          if (msg.error)
            return fail(
              /unauthenticated|not logged in|sign in|未登录/i.test(String(msg.error.message))
                ? 'login'
                : 'unavailable'
            )
          if (msg.id === 1) {
            ask(undefined, 'initialized')
            ask(2, 'account/read', { refreshToken: false })
          } else if (msg.id === 2) {
            const account = msg.result?.account
            if (!account) return fail('login')
            if (account.type !== 'trae' || account.accountKind !== 'personal') return fail('other')
            owner = accountId(account.userId)
            if (!owner) return fail('unavailable')
            const label = typeof account.displayName === 'string' ? account.displayName.trim() : ''
            name = label.includes('@')
              ? label.slice(0, 2) + '***'
              : label.replace(/(\d{3})\d{4}(\d{4})/g, '$1****$2').slice(0, 32)
            ask(3, 'account/rateLimits/read')
            ask(4, 'account/plan/read')
          } else if (owner) {
            wallet = parseLimits(msg.result)
            if (havePlan) finish()
            else planTimer = setTimeout(finish, 2500)
          }
        } catch {
          fail('unavailable')
        }
      }
    })
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    ask(1, 'initialize', {
      clientInfo: { name: 'orca_trae_credits', title: 'Orca TRAE CN Credits', version: '1.0.0' },
      capabilities: { experimentalApi: true }
    })
  })
}
