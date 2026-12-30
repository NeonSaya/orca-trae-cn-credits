import { assert, mockHost, mount, test, type TreeSnapshot } from 'orca/testing'
import * as panel from './panel'
import { defaults, initialSign, type View } from './protocol'

const fresh: View = {
  wallet: { balance: 1234.56, unlimited: false, plan: 'active', percent: 55, endsAt: 1800000000000 },
  config: defaults,
  updated: 1700000000000,
  fault: null,
  busy: false,
  changes: [],
  sign: initialSign
}

function meterBoxes(tree: TreeSnapshot | string | null): TreeSnapshot[] {
  if (tree === null || typeof tree === 'string') return []
  const children = (tree.children ?? []).flatMap(meterBoxes)
  return tree.type === 'Box' && tree.props?.height === 6 ? [tree, ...children] : children
}
test('shows wallet, refresh and optional login, no auto-claim', async () => {
  let count = 0
  const actions: string[] = []
  const host = mockHost({
    requests: {
      'credits.get': fresh,
      'credits.refresh': () => {
        count++
        return { ...fresh, busy: true }
      },
      'sign.action': ({ name }) => {
        actions.push(name)
        return { ...fresh, sign: { ...initialSign, waiting: name === 'connect' } }
      },
      'credits.interval': ({ minutes }) => ({
        ...fresh,
        config: { ...defaults, refreshMinutes: minutes }
      })
    }
  })
  const v = await mount(panel, { host })
  assert.ok(v.find({ text: '1,234.56' }))
  assert.ok(v.find({ text: '浏览器授权签到' }))
  assert.ok(v.find({ text: /读取本机设备标识.*www\.trae\.cn.*本机加密保存.*默认关闭/ }))
  assert.equal(v.find({ text: '立即签到' }), null)
  assert.deepEqual(actions, [])
  await v.press({ text: '浏览器授权签到' })
  assert.ok(v.find({ text: '等待授权' }))
  await v.press({ text: '取消授权请求' })
  assert.deepEqual(actions, ['connect', 'cancel'])
  await v.press({ text: '刷新积分' })
  assert.equal(count, 1)
  await v.post('credits.changed', {
    ...fresh,
    sign: { ...initialSign, connected: true, checked: true, auto: true },
    changes: [{ at: 1700000000000, delta: -5 }]
  })
  assert.ok(v.find({ text: '今日已签' }))
  await v.toggle({ label: '自动刷新与签到' })
  assert.ok(v.find({ label: '自动签到' }))
  assert.equal(v.find({ text: '立即签到' }), null)
  await v.select({ label: '积分自动刷新' }, '5')
  assert.deepEqual(v.errors, [])
  assert.deepEqual(v.warnings, [])
  assert.deepEqual(v.refusals, [])
  await v.unmount()
})
test('unavailable wallet is not a zero balance', async () => {
  const v = await mount(panel, {
    host: mockHost({ requests: { 'credits.get': { ...fresh, wallet: null, fault: 'login' } } })
  })
  assert.match(JSON.stringify(v.tree()), /trae-cli login/)
  assert.equal(v.find({ text: '0' }), null)
  assert.deepEqual(v.errors, [])
  await v.unmount()
})
test('wallet and group meters round their own used percentages in both themes', async () => {
  const name = '这是一个需要在窄侧栏截断的昵称'.repeat(12)
  for (const theme of ['light', 'dark'] as const) {
    const v = await mount(panel, { theme, host: mockHost({ requests: { 'credits.get': fresh } }) })
    try {
      for (const [spent, used] of [
        [0, 0],
        [0.25, 0],
        [41.51, 42],
        [100, 100]
      ]) {
        const details = {
          plan: 'Lite',
          total: 100,
          spent,
          at: 0,
          packs: [
            { label: '套餐', group: 'member' as const, total: 100, spent, expires: null, work: false }
          ]
        }
        await v.post('credits.changed', {
          ...fresh,
          wallet: { ...fresh.wallet!, name, balance: 100 - spent },
          details
        })
        assert.equal(v.find({ text: name })?.props.truncate, true)
        const boxes = meterBoxes(v.tree())
        const meters = boxes.filter((box) => box.props?.background === 'muted')
        assert.equal(meters.length, 2)
        assert.ok(meters.every((box) => box.props?.border === (used === 0)))
        const widths = boxes.filter((box) => box.props?.width === used + '%')
        assert.equal(widths.length, used === 0 ? 0 : 2)
        if (used > 0) assert.ok(boxes.some((box) => box.props?.background === 'success'))
      }
      assert.deepEqual(v.errors, [])
      assert.deepEqual(v.warnings, [])
    } finally {
      await v.unmount()
    }
  }
})

test('unreconciled or failed details leave the wallet and member-period percentage visible', async () => {
  const details = {
    plan: 'Old plan',
    total: 2000,
    spent: 1,
    at: 0,
    packs: [
      {
        label: '旧积分包',
        group: 'other' as const,
        total: 80,
        spent: 0,
        expires: Date.now() + 86400000,
        work: false
      }
    ]
  }
  const data: View = { ...fresh, details, sign: { ...initialSign, connected: true } }
  const v = await mount(panel, { host: mockHost({ requests: { 'credits.get': data } }) })
  try {
    assert.ok(v.find({ text: '1,234.56' }))
    assert.ok(v.find({ text: '剩余 55%' }))
    assert.ok(v.find({ text: /与 CLI 余额暂未对齐/ }))
    assert.equal(v.find({ text: /Old plan|旧积分包|增购与其他积分|1 \/ 2,000/ }), null)
    await v.post('credits.changed', {
      ...data,
      details: { ...details, spent: 765.44 },
      detailError: true
    })
    assert.ok(v.find({ text: /未能读取积分包/ }))
    assert.equal(v.find({ text: /Old plan|旧积分包|增购与其他积分|765\.44 \/ 2,000/ }), null)
    assert.deepEqual(v.errors, [])
  } finally {
    await v.unmount()
  }
})

test('a held sign-in stays unconfirmed until the worker verifies it', async () => {
  const actions: string[] = []
  const data: View = { ...fresh, sign: { ...initialSign, connected: true, checked: false, reward: 20 } }
  const held = { ...data, sign: { ...data.sign, held: true, note: '提交后尚未确认到账。' } }
  const v = await mount(panel, {
    host: mockHost({
      requests: {
        'credits.get': data,
        'sign.action': ({ name }) => {
          actions.push(name)
          return name === 'claim' ? held : { ...held, sign: { ...held.sign, checked: true, note: '' } }
        }
      }
    })
  })
  try {
    assert.ok(v.find({ text: '今日未签' }))
    await v.press({ text: '立即签到' })
    assert.ok(v.find({ text: '签到待确认' }))
    assert.equal(v.find({ text: '立即签到' }), null)
    assert.equal(v.find({ text: /今日已签|今日可领/ }), null)
    await v.press({ text: '同步状态' })
    assert.ok(v.find({ text: '今日已签' }))
    assert.ok(v.find({ text: /今日奖励 20 积分/ }))
    assert.deepEqual(actions, ['claim', 'sync'])
    assert.deepEqual(v.errors, [])
    assert.deepEqual(v.warnings, [])
  } finally {
    await v.unmount()
  }
})

test('an account mismatch blocks authorization-backed queries and enabling auto sign-in', async () => {
  const actions: string[] = []
  const autoChanges: (boolean | undefined)[] = []
  let histories = 0
  const data: View = {
    ...fresh,
    sign: { ...initialSign, connected: true, mismatch: true, checked: true, reward: 77 },
    details: { plan: 'Old plan', total: 2000, spent: 765.44, packs: [], at: 0 },
    rows: [{ at: 1, cost: 77, model: 'Old model' }]
  }
  const v = await mount(panel, {
    host: mockHost({
      requests: {
        'credits.get': data,
        'credits.history': () => {
          histories++
          return data
        },
        'sign.settings': ({ auto }) => {
          autoChanges.push(auto)
          return data
        },
        'sign.action': ({ name }) => {
          actions.push(name)
          return fresh
        }
      }
    })
  })
  try {
    assert.ok(v.find({ text: /CLI 账号与签到授权不一致/ }))
    assert.equal(v.find({ text: /今日已签|立即签到|同步状态|Old plan|77 积分/ }), null)
    await v.toggle({ label: '消费记录' })
    assert.ok(v.find({ text: /账号一致后可查询/ }))
    assert.equal(v.find({ label: '刷新消费记录' }), null)
    assert.equal(v.find({ text: 'Old model' }), null)
    assert.equal(histories, 0)

    await v.toggle({ label: '自动刷新与签到' })
    assert.equal(v.find({ label: '自动签到' })?.disabled, true)
    assert.equal(v.find({ label: '签到时间（北京时间）' })?.disabled, true)
    await v.post('credits.changed', { ...data, sign: { ...data.sign, auto: true } })
    assert.equal(v.valueOf({ label: '自动签到' }), true)
    await v.toggle({ label: '自动签到' })
    assert.deepEqual(autoChanges, [false])
    assert.equal(v.find({ label: '自动签到' })?.disabled, true)

    await v.press({ text: '解除签到授权' })
    assert.ok(v.find({ text: /清除本机授权并关闭自动签到/ }))
    await v.press({ text: '取消' })
    assert.deepEqual(actions, [])
    await v.press({ text: '解除签到授权' })
    await v.press({ text: '删除本地授权' })
    assert.deepEqual(actions, ['disconnect'])
    assert.ok(v.find({ text: '浏览器授权签到' }))
    assert.deepEqual(v.errors, [])
    assert.deepEqual(v.warnings, [])
    assert.deepEqual(v.refusals, [])
  } finally {
    await v.unmount()
  }
})
