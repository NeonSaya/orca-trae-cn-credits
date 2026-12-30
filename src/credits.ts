import { defaults, type Config, type Problem, type View, type Wallet } from './protocol'

type Data = Record<string, unknown>
const object = (x: unknown): Data =>
  typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Data) : {}
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
export function configFrom(raw: Data): Config {
  const { refreshMinutes: m, lowBalance: l } = raw
  return {
    refreshMinutes:
      finite(m) && Number.isInteger(m) && m >= 0 && m <= 1440 ? m : defaults.refreshMinutes,
    lowBalance: finite(l) && l >= 0 && l <= 1e8 ? l : defaults.lowBalance
  }
}
export class QueryError extends Error {
  readonly code: Problem
  constructor(code: Problem) {
    super(code)
    this.code = code
  }
}
// Only the personal wallet is denominated in TRAE CN points. Other buckets can be rate limits.
export function parseLimits(input: unknown): Wallet {
  const data = object(input)
  const personal = object(data.rateLimitsByLimitId).trae_personal
  const primary = object(data.rateLimits)
  const bucket = object(personal ?? (primary.limitId === 'trae_personal' ? primary : null))
  const credits = object(bucket.credits)
  const raw = typeof credits.balance === 'string' ? credits.balance.trim() : credits.balance
  const balance = typeof raw === 'string' && /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : raw
  const unlimited = credits.unlimited === true
  if (!unlimited && !finite(balance)) throw new QueryError('unavailable')
  const plan = object(data.personalPlan)
  const type =
    plan.type === 'active' || plan.type === 'noActiveSubscription' || plan.type === 'unlimited'
      ? plan.type
      : 'unknown'
  const pct = plan.remainingPercent
  const end = plan.endsAt
  return {
    balance: !unlimited && finite(balance) ? balance : null,
    unlimited,
    plan: type,
    percent: type === 'active' && finite(pct) && pct >= 0 && pct <= 100 ? pct : null,
    endsAt:
      (type === 'active' || type === 'unlimited') && finite(end) && end > 0 && end < 1e11
        ? Math.round(end * 1000)
        : null
  }
}
export const points = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 })
export const showBalance = (wallet: Wallet) =>
  wallet.unlimited ? '不限量' : wallet.balance === null ? '—' : points(wallet.balance)
const pad = (n: number) => String(n).padStart(2, '0')
export function clock(at: number, full = false): string {
  const d = new Date(at)
  return (
    (full ? d.getFullYear() + '-' : '') +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  )
}
export function tone(value: number | null, threshold: number) {
  if (value === null || threshold <= 0 || value >= threshold) return 'neutral'
  return value < threshold / 2 ? 'danger' : 'warning'
}
export const faultLabels = {
  windows: '仅限 Windows',
  login: '未登录',
  missing: '无 CLI',
  timeout: '超时',
  other: '非个人版',
  unavailable: '暂不可用'
}
export function usableDetails(v: View) {
  const d = v.details
  if (v.detailError || !d || !v.wallet || v.wallet.unlimited) return null
  if (
    d.total != null &&
    d.spent != null &&
    v.wallet.balance != null &&
    Math.abs(d.total - d.spent - v.wallet.balance) > 0.005
  )
    return null
  return d
}
export function status(v: View): {
  id: string
  text: string
  tooltip: string
  tone: 'neutral' | 'danger' | 'warning'
} {
  const w = v.wallet
  const label = w ? showBalance(w) : v.fault ? faultLabels[v.fault] : '…'
  const cached = !!(w && v.fault)
  const total = usableDetails(v)?.total
  // Only compare the full wallet with its own entitlement total, never with the plan's percent.
  const pct =
    w?.balance != null &&
    !w.unlimited &&
    total != null &&
    total > 0 &&
    w.balance >= 0 &&
    w.balance <= total
      ? Math.round((w.balance / total) * 100) + '%'
      : ''
  const tags = [pct, cached ? '缓存' : ''].filter(Boolean).join('，')
  const pending = w && v.sign.connected && v.sign.checked === false && !v.sign.held
  const today =
    w && v.sign.connected && v.sign.checked === true ? '今日已签到' : pending ? '今日未签到' : ''
  const info = !w
    ? v.fault
      ? label
      : '正在更新积分'
    : (w.unlimited ? '积分不限额' : '剩余 ' + label + ' 积分') + (tags ? '（' + tags + '）' : '')
  const text = [w?.unlimited ? '∞' : label, cached ? '缓存' : '', pending ? '未签到' : '']
    .filter(Boolean)
    .join(' · ')
  const tooltip = ['TRAE CN', info, today].filter(Boolean).join(' · ')
  return {
    id: 'credits',
    text,
    tooltip,
    tone: v.fault ? 'warning' : tone(w?.balance ?? null, v.config.lowBalance)
  }
}
// Deltas are two observations of the same account, never a per-request invoice.
export function record(v: View, wallet: Wallet, at: number, sameAccount: boolean): View {
  const prev = v.wallet?.balance
  const changes = sameAccount ? v.changes.slice() : []
  if (sameAccount && prev != null && wallet.balance != null) {
    const delta = Math.round((wallet.balance - prev) * 100) / 100
    if (delta) changes.unshift({ at, delta })
  }
  return { ...v, wallet, updated: at, busy: false, fault: null, changes: changes.slice(0, 5) }
}
