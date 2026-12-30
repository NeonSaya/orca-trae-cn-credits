export type Problem = 'windows' | 'missing' | 'login' | 'other' | 'timeout' | 'unavailable'
export type Plan = 'active' | 'unlimited' | 'noActiveSubscription' | 'unknown'
export type Pack = {
  label: string
  group: 'member' | 'bonus' | 'other'
  total: number
  spent: number
  expires: number | null
  reset?: number | null
  work: boolean
}
export type Details = {
  plan: string
  total: number | null
  spent: number | null
  packs: Pack[]
  at: number
}
export type Usage = { at: number | null; model: string; cost: number }
export type Wallet = {
  name?: string
  tier?: string
  balance: number | null
  unlimited: boolean
  plan: Plan
  percent: number | null
  endsAt: number | null
}
export type Config = { refreshMinutes: number; lowBalance: number }
export type View = {
  wallet: Wallet | null
  updated: number | null
  busy: boolean
  fault: Problem | null
  config: Config
  changes: { at: number; delta: number }[]
  sign: SignView
  details?: Details | null
  rows?: Usage[] | null
  rowError?: boolean
  detailError?: boolean
  loadingRows?: boolean
}
export const defaults: Config = { refreshMinutes: 10, lowBalance: 100 }
export const intervals = [0, 1, 3, 5, 10, 15, 30, 60]
export const problems: Record<Problem, string> = {
  windows: '此版本支持 Windows 桌面版 Orca。',
  missing: '未找到 TRAE CLI。请先安装 TRAE CN 的命令行工具。',
  login: '请在本机终端运行 trae-cli login，登录个人账号后刷新。',
  other: '当前登录的不是 TRAE 个人账号，无法显示个人积分。',
  timeout: '查询超时，请检查网络后重试。',
  unavailable: '暂时无法读取积分。请核对 TRAE CLI 中的 /status，再试一次。'
}

declare module 'orca' {
  interface PluginRequests {
    'credits.get': { output: View }
    'credits.refresh': { output: View }
    'credits.history': { output: View }
    'credits.interval': { input: { minutes: number }; output: View }
    'sign.action': {
      input: { name: 'connect' | 'cancel' | 'disconnect' | 'sync' | 'claim' }
      output: View
    }
    'sign.settings': { input: { auto?: boolean; hour?: number }; output: View }
  }
  interface PluginPanelEvents {
    'credits.changed': View
  }
}
export type SignView = {
  connected: boolean
  mismatch?: boolean
  waiting: boolean
  busy: boolean
  auto: boolean
  hour: number
  checked: boolean | null
  reward: number | null
  note: string
  held: boolean
}
export const initialSign: SignView = {
  connected: false,
  waiting: false,
  busy: false,
  auto: false,
  hour: 8,
  checked: null,
  reward: null,
  note: '',
  held: false
}
