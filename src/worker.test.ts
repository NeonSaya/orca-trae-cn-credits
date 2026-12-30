import { assert, test, mockHost, mountWorker } from 'orca/testing'
import { beijing, runDaily, type DailyOps } from './daily'
import { parseLimits, tone, record, status } from './credits'
import { checkResult, callbackCode, newRequest, type Session } from './sign-api'
import { start } from './worker'
import { initialSign, defaults, type View } from './protocol'

const wallet = parseLimits({
  rateLimits: { limitId: 'trae_personal', credits: { balance: '1234.56' } },
  personalPlan: { type: 'active', remainingPercent: 100, endsAt: 1800000000 }
})
test('personal wallet has separate units and expiry', () => {
  assert.equal(wallet.balance, 1234.56)
  assert.equal(wallet.percent, 100)
  assert.equal(wallet.endsAt, 1800000000000)
  assert.equal(tone(45, 100), 'danger')
  assert.equal(tone(70, 100), 'warning')
  assert.equal(tone(0, 0), 'neutral')
  assert.equal(
    parseLimits({ rateLimitsByLimitId: { trae_personal: { credits: { balance: '0' } } } }).balance,
    0
  )
  assert.equal(
    parseLimits({ rateLimits: { limitId: 'trae_personal', credits: { unlimited: true } } }).balance,
    null
  )
  for (const balance of [undefined, '', null, 'NaN', '5%', '0.1usd']) {
    assert.throws(() => parseLimits({ rateLimits: { limitId: 'trae_personal', credits: { balance } } }))
  }
  assert.throws(() => parseLimits({ rateLimits: { limitId: 'another', credits: { balance: '88' } } }))
})
test('only consecutive readings of the same user are compared', () => {
  const v: View = {
    wallet,
    updated: 1,
    fault: null,
    busy: false,
    config: defaults,
    sign: initialSign,
    changes: []
  }
  const lower = record(v, { ...wallet, balance: 1234 }, 2, true)
  assert.deepEqual(lower.changes, [{ at: 2, delta: -0.56 }])
  assert.deepEqual(record(lower, wallet, 3, false).changes, [])
})
test('a wallet refresh updates the status item without storing profile data', async () => {
  let release!: () => void
  let calls = 0
  const host = mockHost({ settings: { refreshMinutes: 0 } })
  const worker = await mountWorker(
    {
      default: async (api) => {
        release = await start(api, async () => {
          calls++
          return { owner: 'test-private', wallet }
        })
      },
      deactivate: () => release()
    },
    { host }
  )
  try {
    await new Promise((r) => setTimeout(r, 40))
    const first = await worker.request('credits.get')
    assert.equal(first.wallet?.balance, 1234.56)
    assert.ok(!JSON.stringify(first).includes('test-private'))
    assert.match(JSON.stringify(host.callsOf('statusBar.update')), /1,234.56/)
    assert.equal(first.sign.auto, false)
    await worker.request('credits.refresh')
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(calls, 2)
    assert.deepEqual(host.data().storage, {})
    assert.deepEqual(host.refusals, [])
  } finally {
    await worker.deactivate()
  }
})
test('login is PKCE and does not accept returned tokens or a foreign trace', () => {
  const login = newRequest('http://127.0.0.1:12345/authorize', { device: 'test', machine: 'test' })
  const url = new URL(login.url)
  assert.equal(url.host, 'www.trae.cn')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(!login.url.includes(login.verifier))
  assert.equal(callbackCode(new URLSearchParams({ refreshToken: 'bad' }), login.trace), '')
  assert.equal(
    callbackCode(new URLSearchParams({ code: 'test', loginTraceID: 'other' }), login.trace),
    ''
  )
  assert.equal(
    callbackCode(
      new URLSearchParams({ authCodeInfo: JSON.stringify({ AuthCode: 'ok' }) }),
      login.trace
    ),
    'ok'
  )
})
test('missing status, throttling, blocked events and login failures are never eligible', () => {
  for (const data of [
    {},
    { checked_in: 'false' },
    { checked_in: false, enable: false },
    { code: 9074 },
    { code: 1001 },
    { code: 500, checked_in: false }
  ])
    assert.throws(() => checkResult(data))
  assert.equal(checkResult({ checked_in: true }).checked, true)
  assert.equal(checkResult({ code: 9095 }).checked, true)
  assert.equal(checkResult({ data: { checked_in: false } }).checked, false)
})
function harness() {
  let calls = 0,
    now = Date.parse('2026-12-30T15:59:59Z')
  let cached = { attempted: '', confirmed: '' } as Session
  const ops: DailyOps = {
    save: async (s) => {
      cached = s
    },
    now: () => now,
    allowed: () => true,
    submit: async () => {
      calls++
    },
    check: async () => ({ checked: calls > 0, reward: 50 })
  }
  return {
    ops,
    count: () => calls,
    read: () => cached,
    midnight: () => {
      now += 1000
    },
    run: (claim = true) => runDaily(cached, claim, ops)
  }
}
test('only submit on explicit request and re-read, never duplicate after restart', async () => {
  const h = harness()
  await h.run(false)
  assert.equal(h.count(), 0)
  assert.equal((await h.run()).checked, true)
  assert.equal(h.read().confirmed, '2026-12-30')
  h.ops.check = async () => ({ checked: false, reward: null })
  await h.run()
  assert.equal(h.count(), 1)
  h.midnight()
  assert.equal(beijing(h.ops.now()).day, '2026-12-31')
  await h.run()
  assert.equal(h.count(), 2)
})
test('a timeout after POST never triggers a second submission', async () => {
  const h = harness()
  h.ops.submit = async () => {
    throw new Error('timeout')
  }
  await assert.rejects(h.run(), /未确认/)
  assert.equal(h.read().attempted, '2026-12-30')
  h.ops.submit = async () => {
    assert.fail('duplicate')
  }
  await h.run()
})
test('confirmed status and failed reads or persistence always block submissions', async () => {
  const h = harness()
  h.ops.check = async () => {
    throw new Error('offline')
  }
  await assert.rejects(h.run())
  h.ops.check = async () => ({ checked: true, reward: 88 })
  await h.run()
  assert.equal(h.count(), 0)
  const j = harness()
  j.ops.save = async () => {
    throw new Error('offline')
  }
  await assert.rejects(j.run())
  assert.equal(j.count(), 0)
  const k = harness()
  k.ops.allowed = () => false
  await assert.rejects(k.run())
  assert.equal(k.count(), 0)
})
import { tokens } from './sign-api'
import { Buffer } from 'node:buffer'
test('mixed and lowercase grants are accepted only for the CLI user', () => {
  const id = '123456789123456789'
  const access = 'test.' + Buffer.from(JSON.stringify({ data: { id } })).toString('base64url') + '.mock'
  for (const form of [
    { Result: { Token: access }, refreshToken: 'demo' },
    { result: { accessToken: access, refreshToken: 'demo' } },
    { Result: { Token: access, RefreshToken: 'demo' } }
  ]) {
    assert.equal(tokens(form, id).access, access)
    assert.throws(() => tokens(form, 'wrong'), /不一致/)
  }
  assert.throws(
    () => tokens({ ResponseMetadata: { Error: { Code: 10101, Message: 'never print this' } } }, id),
    /10101/
  )
})

test('compact status matches the wallet total and confirmed check-in only', () => {
  const v: View = {
    wallet,
    updated: 1,
    fault: null,
    busy: false,
    config: defaults,
    sign: { ...initialSign, connected: true, checked: true },
    changes: [],
    details: { plan: 'Lite', total: 2500, spent: 1265.44, packs: [], at: 1 }
  }
  const item = status(v)
  assert.equal(item.text, '1,234.56')
  assert.equal(item.tooltip, 'TRAE CN · 剩余 1,234.56 积分（49%） · 今日已签到')
  const pending = status({ ...v, sign: { ...v.sign, checked: false } })
  assert.equal(pending.text, '1,234.56 · 未签到')
  assert.equal(pending.tooltip, 'TRAE CN · 剩余 1,234.56 积分（49%） · 今日未签到')
  const limited = status({ ...v, details: null, sign: initialSign })
  assert.equal(limited.tooltip, 'TRAE CN · 剩余 1,234.56 积分')
  assert.equal(
    status({ ...v, fault: 'timeout' }).tooltip,
    'TRAE CN · 剩余 1,234.56 积分（49%，缓存） · 今日已签到'
  )
  assert.equal(
    status({ ...v, wallet: null, details: null, fault: 'login' }).tooltip,
    'TRAE CN · 未登录'
  )
})
