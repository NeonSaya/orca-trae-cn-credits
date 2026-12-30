import { assert, test } from 'orca/testing'
import { parseDetails, parseRows } from './usage'
import { mockHost, mount } from 'orca/testing'
import * as panel from './panel'
import { defaults, initialSign, type View } from './protocol'
import { clock } from './credits'

const now = 1780000000000
const parts = [
  {
    group_type: 0,
    display_desc: '套餐',
    entitlement_base_info: { product_type: 5, quota: { credits_limit: 500 }, end_time: 1800000000 },
    usage: { credits_amount: 10 }
  },
  {
    group_type: 4,
    entitlement_base_info: {
      product_type: 2,
      quota: { credits_limit: 80 },
      product_extra: { package_extra: { package_name: '活动赠送' } }
    },
    usage: { credits_amount: 0 }
  },
  {
    group_type: 4,
    expire_time: 1500000000,
    entitlement_base_info: { product_type: 2, quota: { credits_limit: 50 } },
    usage: { credits_amount: 0 }
  },
  {
    is_hide: true,
    entitlement_base_info: { product_type: 2, quota: { credits_limit: 50 } },
    usage: { credits_amount: 0 }
  }
]
const detail = parseDetails(
  {
    data: {
      user_pay_identity_str: 'Lite',
      usage_summary: { total_amount: 600, consumed_amount: '30.01' },
      user_entitlement_pack_list: parts
    }
  },
  now
)
test('summary and packs use their own scopes and skip hidden, expired and unknown data', () => {
  assert.equal(detail.packs.length, 2)
  assert.equal(detail.packs[0].group, 'member')
  assert.equal(detail.packs[1].label, '活动赠送')
  assert.equal(detail.total, 600)
  assert.equal(detail.spent, 30.01)
  assert.throws(() => parseDetails({ usage_summary: { total_amount: 99 } }))
  assert.throws(() => parseDetails({ code: 1001 }))
})
test('real usage rows expose only models, amounts and times', () => {
  const row = {
    primary_aggregation_id: 'id',
    usage_amount: 1.25,
    last_occurred_at: now,
    models: [{ model: 'Seed' }, { model: 'Kimi' }],
    name: 'should not appear'
  }
  assert.deepEqual(parseRows({ items: [row, row] }), [{ model: 'Seed、Kimi', at: now, cost: 1.25 }])
  assert.throws(() => parseRows({ items: [{}] }))
  assert.deepEqual(parseRows({ items: [] }), [])
})
test('authorized state displays membership, entitlement groups and on-demand history', async () => {
  const data: View = {
    wallet: {
      name: 'Sample',
      tier: 'Lite',
      balance: 569.99,
      unlimited: false,
      plan: 'active',
      percent: 98,
      endsAt: 1800000000000
    },
    config: defaults,
    updated: now,
    fault: null,
    busy: false,
    changes: [{ at: now, delta: -5 }],
    sign: { ...initialSign, connected: true, checked: false, reward: 150 },
    details: detail
  }
  let calls = 0
  const host = mockHost({
    requests: {
      'credits.get': data,
      'credits.history': () => {
        calls++
        return { ...data, rows: [{ at: now, cost: 5.2, model: 'Test model' }] }
      }
    }
  })
  const v = await mount(panel, { host })
  try {
    assert.ok(v.find({ text: 'Lite 会员' }))
    assert.ok(v.find({ text: '剩余 95%' }))
    assert.ok(v.find({ text: '已用 30.01 / 600' }))
    assert.ok(v.find({ text: '平台奖励积分' }))
    assert.ok(v.find({ text: '剩余 490 积分 · 98%' }))
    const tree = JSON.stringify(v.tree())
    const order = ['最近到期', '积分构成', '消费记录', '今日签到'].map((label) =>
      tree.indexOf('"' + label + '"')
    )
    assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])))
    assert.equal(calls, 0)
    await v.toggle({ label: '消费记录' })
    assert.equal(calls, 1)
    assert.ok(v.find({ text: 'Test model' }))
    assert.ok(v.find({ text: '5.2 积分' }))
    assert.ok(v.find({ text: '-5' }))
    await v.press({ label: '刷新消费记录' })
    assert.equal(calls, 2)
    await v.toggle({ label: '消费记录' })
    assert.equal(calls, 2)
    assert.deepEqual(v.errors, [])
    assert.deepEqual(v.warnings, [])
    assert.deepEqual(v.refusals, [])
  } finally {
    await v.unmount()
  }
})

test('CN grants in status zero and omitted zero spend reconcile against the live summary', () => {
  const pack = (
    product_type: number,
    group_type: number,
    status: number,
    credits_limit: number,
    credits_amount?: number
  ) => ({
    status,
    group_type,
    entitlement_base_info: { product_type, quota: { credits_limit } },
    usage: credits_amount == null ? {} : { credits_amount }
  })
  const result = parseDetails({
    usage_summary: { total_amount: 500, consumed_amount: 113.21 },
    user_entitlement_pack_list: [
      pack(8, 0, 1, 200),
      pack(2, 9, 0, 200, 100),
      pack(2, 1, 1, 50, 13.211),
      pack(2, 1, 1, 50)
    ]
  })
  assert.equal(result.packs.length, 4)
  assert.equal(result.packs.find((p) => p.group === 'member')?.spent, 0)
  assert.equal(
    result.packs.filter((p) => p.group === 'bonus').reduce((n, p) => n + p.total, 0),
    300
  )
})
test('detail expiry descends across pages, undated last, overview still shows the next expiry', async () => {
  const day = 86400000
  const soon = Date.now() + 2 * day
  const packs = [3, 1, 6, 4, 0, 5, 2].map((i) => ({
    ...detail.packs[1],
    label: '奖励包-' + i,
    expires: i === 6 ? null : soon + i * day
  }))
  packs.push({ ...detail.packs[0], total: 20, spent: 0, expires: soon, work: true })
  packs.push({ ...detail.packs[0], group: 'other', total: 15, spent: 15, expires: soon - day })
  const data: View = {
    wallet: {
      name: 'Sample',
      tier: 'Lite',
      balance: 580,
      unlimited: false,
      plan: 'active',
      percent: 100,
      endsAt: soon
    },
    config: defaults,
    updated: now,
    fault: null,
    busy: false,
    changes: [],
    sign: { ...initialSign, connected: true, checked: true },
    details: { ...detail, total: 595, spent: 15, packs }
  }
  const v = await mount(panel, { host: mockHost({ requests: { 'credits.get': data } }) })
  try {
    assert.ok(v.find({ text: '最近到期' }))
    assert.equal(v.find({ text: '100 积分' })?.props.tone, 'warning')
    assert.ok(v.find({ text: '2 笔同一时间到期' }))
    assert.ok(v.find({ text: clock(soon, true) }))
    await v.press({ type: 'Button', testId: 'bonus' })
    const page = () => v.findAll({ type: 'Text', text: /^奖励包-\d$/ }).map((item) => item.text)
    assert.deepEqual(page(), ['奖励包-5', '奖励包-4', '奖励包-3', '奖励包-2', '奖励包-1'])
    await v.press({ text: '下一页' })
    assert.deepEqual(page(), ['奖励包-0', '奖励包-6'])
    assert.equal(v.find({ text: '下一页' })?.disabled, true)
    assert.ok(v.find({ text: '未提供到期时间' }))
    assert.equal(v.find({ text: '100 积分' })?.props.tone, 'warning')
    await v.press({ type: 'Button', testId: 'member' })
    assert.ok(v.find({ text: '套餐 · Work 专属' }))
    await v.press({ type: 'Button', testId: 'bonus' })
    assert.equal(v.find({ text: '上一页' })?.disabled, true)
    assert.deepEqual(v.errors, [])
    assert.deepEqual(v.warnings, [])
  } finally {
    await v.unmount()
  }
})
