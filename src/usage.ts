import type { Details, Pack, Usage } from './protocol'
type Obj = Record<string, unknown>
const obj = (x: unknown): Obj => (x && typeof x === 'object' ? (x as Obj) : {})
function amount(x: unknown) {
  const v = typeof x === 'string' && /^\d+(\.\d+)?$/.test(x.trim()) ? Number(x) : x
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
}
function date(x: unknown) {
  const t = amount(x)
  return t && t < 1e14 ? (t >= 1e12 ? t : t * 1000) : null
}
function root(raw: unknown) {
  const r = obj(raw)
  if (Number(r.code ?? 0) !== 0 || obj(r.ResponseMetadata).Error) throw Error('Unavailable')
  return obj(r.data ?? r)
}
const label = (x: unknown) =>
  typeof x === 'string'
    ? x
        .trim()
        .replace(/[\x00-\x1f]/g, ' ')
        .slice(0, 60)
    : ''
export function parseDetails(raw: unknown, now = Date.now()): Details {
  const data = root(raw)
  if (data.is_credits_billing === false) throw Error('Not a credits account')
  const summary = obj(data.usage_summary)
  const total = amount(summary.total_amount),
    consumed = amount(summary.consumed_amount)
  const spent = total != null && consumed != null && consumed <= total ? consumed : null
  const packs: Pack[] = [],
    omitted: Pack[] = []
  const list = Array.isArray(data.user_entitlement_pack_list) ? data.user_entitlement_pack_list : []
  for (const item of list) {
    const p = obj(item),
      base = obj(p.entitlement_base_info)
    const limit = amount(obj(base.quota).credits_limit),
      used = amount(obj(p.usage).credits_amount)
    const expires = date(p.expire_time) ?? date(base.end_time)
    const usage = obj(p.usage)
    const reset = date(usage.reset_time) ?? date(p.reset_time) ?? date(p.next_refresh_time)
    if (
      !limit ||
      p.is_hide === true ||
      (expires && expires <= now) ||
      (date(base.start_time) ?? 0) > now ||
      (p.status != null && ![0, 1].includes(Number(p.status))) ||
      (used === null && usage.credits_amount != null) ||
      (used !== null && used > limit)
    )
      continue
    const desc =
      label(p.display_desc) ||
      label(obj(obj(base.product_extra).package_extra).package_name) ||
      label(p.group_name)
    const purchased = /加量|增购|加购|充值|额外购买|top.up|purchased/i.test(desc)
    const reward = /签到|礼[包品]|平台奖励|赠送|邀请|注册|活动|福利|奖励|bonus|reward|check.in/i.test(
      desc
    )
    const group = purchased
      ? 'other'
      : reward || p.group_type === 4
        ? 'bonus'
        : p.group_type === 0 || [1, 3, 4, 5, 6, 8, 9, 100].includes(Number(base.product_type))
          ? 'member'
          : base.product_type === 2
            ? 'bonus'
            : 'other'
    const target = used === null || Number(p.status) === 0 ? omitted : packs
    target.push({
      group,
      label: desc || (group === 'member' ? '会员积分' : group === 'bonus' ? '平台奖励' : '其他积分'),
      total: limit,
      spent: used ?? 0,
      expires,
      reset: reset && reset > now ? reset : null,
      work: base.available_endpoint === 1
    })
  }
  // TRAE can omit the zero usage field and include status=0 bonus packs in current totals.
  // Accept those packs only when both amounts agree with the account-wide summary.
  if (omitted.length && total !== null && spent !== null) {
    const all = [...packs, ...omitted]
    const capacity = all.reduce((n, p) => n + p.total, 0)
    const used = all.reduce((n, p) => n + p.spent, 0)
    if (Math.abs(capacity - total) < 0.005 && Math.abs(used - spent) < 0.005) packs.push(...omitted)
  }
  if (!packs.length && spent === null) throw Error('No credits summary')
  // Some billing revisions describe a pack's amount as what remains. Use the authoritative
  // summary for reconciliation only if every visible pack accounts for the total.
  const sum = packs.reduce((n, p) => n + p.total, 0)
  const measure = packs.reduce((n, p) => n + p.spent, 0)
  if (
    spent != null &&
    total != null &&
    Math.abs(sum - total) < 0.005 &&
    Math.abs(measure - spent) > 0.005 &&
    Math.abs(sum - measure - spent) < 0.005
  )
    for (const pack of packs) pack.spent = pack.total - pack.spent
  const plan = label(data.user_pay_identity_str) || label(data.plan_name)
  return {
    plan,
    total,
    spent,
    at: now,
    packs: packs.sort((a, b) => (a.expires ?? Infinity) - (b.expires ?? Infinity))
  }
}
export function parseRows(raw: unknown): Usage[] {
  const rows = root(raw).items
  if (!Array.isArray(rows)) throw Error('No usage rows')
  const seen = new Set<string>(),
    result: Usage[] = []
  for (const item of rows) {
    const row = obj(item),
      key = label(row.primary_aggregation_id),
      cost = amount(row.usage_amount)
    if (cost === null || (key && seen.has(key))) continue
    if (key) seen.add(key)
    const list = Array.isArray(row.models) ? row.models : []
    const names = list.map((x) => label(obj(x).model) || label(x)).filter(Boolean)
    result.push({
      at: date(row.last_occurred_at),
      model: names.join('、').slice(0, 95) || '未注明模型',
      cost
    })
  }
  if (rows.length && !result.length) throw Error('No valid usage amounts')
  return result.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 5)
}
