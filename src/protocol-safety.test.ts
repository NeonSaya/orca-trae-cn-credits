import { assert, test } from 'orca/testing'
import { status, usableDetails } from './credits'
import { runDaily, type DailyOps } from './daily'
import { accountId, parseResponse } from './identity'
import { panelKeys } from './panel-launch'
import { defaults, initialSign, type View } from './protocol'
import { callbackCode, checkResult, Notice, type Session } from './sign-api'

test('JSON preserves long account IDs and leaves nested numeric values numeric', () => {
  const parsed = parseResponse(String.raw`{
    "UserID": 9007199254740993,
    "data": [
      {"user_id": 18446744073709551615, "id": 42, "balance": 1234.56},
      {"counter": 9007199254740991, "samples": [0, -2.5, 1e3]}
    ],
    "note": "quoted field: \"id\": 9007199254740993, end"
  }`)
  assert.deepEqual(parsed, {
    UserID: '9007199254740993',
    data: [
      { user_id: '18446744073709551615', id: 42, balance: 1234.56 },
      { counter: 9007199254740991, samples: [0, -2.5, 1000] }
    ],
    note: 'quoted field: "id": 9007199254740993, end'
  })
  assert.equal(accountId(parsed.UserID), '9007199254740993')
  assert.equal(accountId(9007199254740992), '')
})

test('a mismatch in entitlement totals leaves the displayed wallet balance intact', () => {
  const details = { plan: 'Fixture', total: 2000, spent: 799.751, packs: [], at: 1 }
  const view: View = {
    wallet: { balance: 1200.25, unlimited: false, plan: 'active', percent: 17, endsAt: null },
    updated: 1,
    busy: false,
    fault: null,
    config: defaults,
    changes: [],
    sign: initialSign,
    details
  }
  assert.equal(usableDetails(view), details)

  const stale = { ...view, details: { ...details, spent: 799.74 } }
  assert.equal(usableDetails(stale), null)
  const item = status(stale)
  assert.equal(item.text, '1,200.25')
  assert.equal(item.tooltip, 'TRAE CN · 剩余 1,200.25 积分')
})

const isNotice = (error: unknown) => error instanceof Notice

test('check-in status rejects metadata errors even with a successful result body', () => {
  assert.throws(
    () =>
      checkResult({
        code: 0,
        ResponseMetadata: { Error: { Code: 'Unavailable' } },
        data: { checked_in: false, credits: 25 }
      }),
    isNotice
  )
})

test('check-in status rejects a metadata error object with a zero code', () => {
  assert.throws(
    () =>
      checkResult({
        code: 0,
        ResponseMetadata: { Error: { Code: 0, Message: 'fixture error' } },
        data: { checked_in: false }
      }),
    isNotice
  )
})

test('check-in status rejects conflicting flags in the envelope and body', () => {
  assert.throws(
    () =>
      checkResult({
        code: 0,
        checked_in: false,
        data: { today_checked_in: true }
      }),
    isNotice
  )
})

test('check-in status rejects conflicting flags even with code 9095', () => {
  assert.throws(
    () =>
      checkResult({
        code: 9095,
        checked_in: false,
        data: { today_checked_in: true }
      }),
    isNotice
  )
})

test('wrapped callbacks reject a foreign trace or an authorization error', () => {
  const trace = 'fixture-trace'
  const authCodeInfo = JSON.stringify({ AuthCode: 'fixture-code' })
  assert.equal(
    callbackCode(new URLSearchParams({ authCodeInfo, login_trace_id: trace }), trace),
    'fixture-code'
  )
  assert.equal(
    callbackCode(new URLSearchParams({ authCodeInfo, login_trace_id: 'foreign-trace' }), trace),
    ''
  )
  assert.equal(
    callbackCode(
      new URLSearchParams({ authCodeInfo, login_trace_id: trace, error: 'access_denied' }),
      trace
    ),
    ''
  )
})

test('panel resolution prefers the key of the installed community or local plugin', () => {
  const community = 'neonsaya.trae-cn-credits'
  const local = 'local.trae-cn-credits'
  assert.deepEqual(panelKeys(`C:/plugins/${community}/worker.js`), [community, local])
  assert.deepEqual(panelKeys(`C:\\plugins\\${local.toUpperCase()}\\worker.js`), [local, community])
  assert.deepEqual(panelKeys(`C:/projects/${local}-sample/worker.js`), [community, local])
})

const midnight = Date.parse('2026-03-16T00:00:00+08:00')
const session: Session = {
  owner: 'fixture-owner',
  device: 'fixture-device',
  privateKey: '',
  publicKey: '',
  access: '',
  refresh: '',
  expires: 0,
  attempted: '',
  confirmed: ''
}

function dailyFixture() {
  const control = { now: midnight - 1, allowed: true, submitted: 0, saved: [] as Session[] }
  const ops: DailyOps = {
    now: () => control.now,
    allowed: () => control.allowed,
    check: async () => ({ checked: false, reward: 25 }),
    save: async (value) => {
      control.saved.push(value)
    },
    submit: async () => {
      control.submitted++
    }
  }
  return { control, ops }
}

test('failed account verification blocks the claim before saving an attempt', async () => {
  const { control, ops } = dailyFixture()
  ops.verify = async () => false
  await assert.rejects(runDaily(session, true, ops), /无法核对当前账号/)
  ops.verify = async () => {
    throw new Error('fixture verification failed')
  }
  await assert.rejects(runDaily(session, true, ops), /fixture verification failed/)
  assert.deepEqual(control.saved, [])
  assert.equal(control.submitted, 0)
})

for (const [reason, change] of [
  ['eligibility is revoked', { allowed: false }],
  ['the Beijing date changes', { now: midnight }]
] as const) {
  test(`claim stops before saving when ${reason} during verification`, async () => {
    const { control, ops } = dailyFixture()
    ops.verify = async () => {
      Object.assign(control, change)
      return true
    }
    await assert.rejects(runDaily(session, true, ops), /状态已变化/)
    assert.deepEqual(control.saved, [])
    assert.equal(control.submitted, 0)
  })

  test(`claim stops before submitting when ${reason} while saving the attempt`, async () => {
    const { control, ops } = dailyFixture()
    const save = ops.save
    ops.save = async (value) => {
      await save(value)
      Object.assign(control, change)
    }
    await assert.rejects(runDaily(session, true, ops), /本次提交已停止/)
    assert.deepEqual(control.saved, [{ ...session, attempted: '2026-03-15' }])
    assert.equal(control.submitted, 0)
  })
}
