import type { OrcaWorkerApi } from 'orca/worker'
import { configFrom, QueryError, record, status, usableDetails } from './credits'
import { readCli } from './cli'
import { openDetails } from './panel-launch'
import { defaults, initialSign, intervals, type View, type SignView } from './protocol'
import { beijing, runDaily } from './daily'
import {
  localDevice,
  renew,
  query,
  claim,
  entitlements,
  recent,
  Notice,
  type Session
} from './sign-api'
import { parseDetails, parseRows } from './usage'
import { authorize } from './login'
import { createVault } from './vault'

const services = {
  localDevice,
  renew,
  query,
  claim,
  entitlements,
  recent,
  authorize,
  now: () => Date.now()
}
let stop: (() => void) | undefined

export async function start(api: OrcaWorkerApi, read = readCli, io = services) {
  const life = new AbortController()
  const vault = createVault(api, io.now)
  let login: AbortController | null = null
  let owner = '',
    grant: Session | null = null
  let day = beijing(io.now()).day,
    lastTry = 0,
    lastAuto = 0,
    epoch = 0
  let state: View = {
    wallet: null,
    updated: null,
    busy: false,
    fault: null,
    config: { ...defaults },
    changes: [],
    sign: { ...initialSign }
  }
  let reading: Promise<boolean> | null = null
  let sending = Promise.resolve()
  const active = () => !life.signal.aborted
  const matches = () => !!grant && owner === grant.owner && !state.fault && active()
  function setSign(patch: Partial<SignView>) {
    state = { ...state, sign: { ...state.sign, ...patch } }
  }
  function publish() {
    if (!active()) return
    api.panels.post('credits.changed', state)
    const item = status(state)
    sending = sending
      .then(async () => {
        if (active()) await api.host.call('statusBar.update', item)
      })
      .catch(() => api.log('暂时无法更新积分状态栏。'))
  }
  function resetAccount(next: string) {
    epoch++
    owner = next
    state = {
      ...state,
      details: null,
      rows: null,
      rowError: false,
      detailError: false,
      loadingRows: false,
      changes: []
    }
    const mismatch = !!grant && grant.owner !== owner
    setSign({
      checked: null,
      reward: null,
      held: false,
      mismatch,
      note: mismatch ? 'CLI 账号与签到授权不一致，已暂停同步。请解除授权后重新连接。' : ''
    })
  }
  function rollover() {
    const next = beijing(io.now()).day
    if (day === next) return
    day = next
    lastAuto = 0
    state = { ...state, rows: null }
    setSign({ checked: null, reward: null, held: false })
    publish()
  }
  async function settings() {
    const values = await api.settings.get()
    state = { ...state, config: configFrom(values) }
    const h = values.checkinHour
    setSign({
      auto: values.autoCheckin === true,
      hour: typeof h === 'number' && Number.isInteger(h) && h >= 0 && h < 24 ? h : 8
    })
  }
  async function save(next: Session) {
    if (!active() || owner !== next.owner) throw new Notice('当前账号已变化。')
    await vault.save(next)
    grant = next
    if (matches())
      setSign({
        connected: true,
        mismatch: false,
        held: next.attempted === day || next.confirmed === day
      })
  }
  function refresh(syncAfter = true): Promise<boolean> {
    if (reading) return reading
    state = { ...state, busy: true }
    lastTry = io.now()
    publish()
    reading = Promise.resolve()
      .then(() => read(life.signal))
      .then((result) => {
        if (!active()) return false
        const same = owner === result.owner
        if (!same) resetAccount(result.owner)
        state = record(state, result.wallet, io.now(), same)
        if (state.details && !usableDetails(state)) state = { ...state, details: null }
        return true
      })
      .catch((e) => {
        const fault = e instanceof QueryError ? e.code : 'unavailable'
        if (['login', 'other', 'missing', 'windows'].includes(fault)) {
          resetAccount('')
          state = { ...state, wallet: null, updated: null }
        }
        state = { ...state, busy: false, fault }
        return false
      })
      .finally(() => {
        reading = null
        publish()
        if (syncAfter && matches() && !state.sign.busy) void sync('read')
      })
    return reading
  }
  const explain = (e: unknown) => (e instanceof Notice ? e.message : '连接暂时失败，请检查网络后同步。')

  let packsRequest = 0
  async function loadPacks(session: Session) {
    const request = ++packsRequest,
      id = epoch
    const current = () => matches() && epoch === id && request === packsRequest
    try {
      const details = parseDetails(await io.entitlements(session), io.now())
      if (!current()) return
      state = { ...state, details, detailError: false }
      if (!usableDetails(state)) state = { ...state, details: null, detailError: true }
    } catch {
      if (!current()) return
      state = { ...state, details: null, detailError: true }
    }
    publish()
  }
  async function history() {
    if (!matches() || state.loadingRows || !grant) return
    const id = epoch
    state = { ...state, loadingRows: true, rowError: false }
    publish()
    try {
      await vault.ensureSecure()
      if (estimatedStale() && !(await refresh(false))) throw Error('CLI')
      if (!matches() || epoch !== id) return
      if (grant.expires <= io.now() + 300000 && !state.sign.busy) await sync('read')
      if (!matches() || epoch !== id || !grant || io.localDevice().device !== grant.device)
        throw Error('Account')
      const raw = await io.recent(grant, beijing(io.now() - 29 * 86400000).day, beijing(io.now()).day)
      if (matches() && epoch === id) state = { ...state, rows: parseRows(raw) }
    } catch {
      if (epoch === id) state = { ...state, rowError: true, rows: null }
    } finally {
      if (epoch === id) {
        state = { ...state, loadingRows: false }
        publish()
      }
    }
  }
  function estimatedStale() {
    return !!reading || !owner || !!state.fault || io.now() - (state.updated ?? 0) > 90000
  }

  async function sync(mode: 'read' | 'manual' | 'auto') {
    if (!grant || state.sign.busy || state.sign.waiting || !active()) return
    rollover()
    if (mode === 'auto') lastAuto = io.now()
    setSign({ busy: true, note: '' })
    publish()
    let id = epoch
    try {
      await vault.ensureSecure()
      if (mode !== 'read' || estimatedStale()) {
        if (!(await refresh(false))) throw new Notice('无法确认当前 CLI 账号，已暂停签到。')
      }
      if (!matches()) throw new Notice('签到授权与 CLI 账号不一致，请重新授权。')
      id = epoch
      const session = await io.renew(grant, io.localDevice())
      const current = () => matches() && id === epoch && owner === session.owner
      if (!current()) return
      if (session !== grant) await save(session)
      if (!current()) return
      if (mode === 'read') void loadPacks(session)
      const allowed = () =>
        current() &&
        !reading &&
        (mode !== 'auto' || (state.sign.auto && beijing(io.now()).hour >= state.sign.hour))
      const verify = async () => {
        if (!current() || !(await refresh(false))) return false
        await vault.ensureSecure()
        return allowed() && io.localDevice().device === session.device
      }
      const result = await runDaily(session, mode !== 'read', {
        now: io.now,
        check: io.query,
        submit: io.claim,
        save,
        allowed,
        verify
      })
      if (!current()) return
      const held = grant.attempted === result.day || grant.confirmed === result.day
      setSign({
        checked: result.checked,
        reward: result.reward,
        held,
        note: !result.checked && held ? '提交后尚未确认到账，请稍后同步。' : ''
      })
      if (result.submitted) void refresh()
      else if (mode !== 'read') void loadPacks(session)
    } catch (e) {
      if (id === epoch) setSign({ note: explain(e), checked: null, reward: null })
    } finally {
      setSign({ busy: false })
      publish()
    }
  }

  async function connect() {
    if (state.sign.busy || state.sign.waiting || grant) return
    const control = new AbortController()
    login = control
    setSign({ waiting: true, note: '' })
    publish()
    try {
      await vault.ensureSecure()
      if (!(await refresh(false))) throw new Notice('请先登录 TRAE CLI 个人账号。')
      if (control.signal.aborted) return
      const id = epoch
      const session = await io.authorize(owner, control.signal)
      if (control.signal.aborted || !active()) return
      if (!(await refresh(false)) || id !== epoch || session.owner !== owner)
        throw new Notice('CLI 账号已变化，未保存签到授权。')
      if (control.signal.aborted || !active()) return
      setSign({ busy: true, waiting: false })
      await api.settings.set('autoCheckin', false)
      setSign({ auto: false })
      await save(await vault.withMarker(session))
    } catch (e) {
      setSign({ note: explain(e) })
    } finally {
      login = null
      setSign({ waiting: false, busy: false })
      publish()
    }
    if (grant) void sync('read')
  }
  async function disconnect() {
    if (state.sign.busy || state.sign.waiting) return
    setSign({ busy: true })
    try {
      await api.settings.set('autoCheckin', false)
      await vault.clear()
      grant = null
      resetAccount(owner)
      setSign({ ...initialSign, hour: state.sign.hour })
    } finally {
      setSign({ busy: false })
      publish()
    }
  }
  function tick() {
    if (!active()) return
    rollover()
    const now = io.now(),
      s = state.sign
    const due =
      s.auto && beijing(now).hour >= s.hour && grant?.confirmed !== day && grant?.attempted !== day
    if (grant && due && !s.mismatch && !s.busy && !s.waiting && now - lastAuto >= 1800000)
      void sync('auto')
    const interval = state.config.refreshMinutes * 60000
    if (interval && !reading && now - lastTry >= interval) void refresh()
  }
  api.commands.register('traeCredits.open', openDetails)
  api.commands.register('traeCredits.refresh', () => {
    void refresh()
    return '正在刷新 TRAE CN 积分'
  })
  api.panels.handle('credits.get', () => state)
  api.panels.handle('credits.refresh', () => {
    void refresh()
    return state
  })
  api.panels.handle('credits.history', () => {
    void history()
    return state
  })
  api.panels.handle('credits.interval', async ({ minutes }) => {
    if (!intervals.includes(minutes)) throw new Error('不支持的刷新间隔')
    await api.settings.set('refreshMinutes', minutes)
    await settings()
    publish()
    return state
  })
  api.panels.handle('sign.settings', async ({ auto, hour }) => {
    if ((auto === true || hour !== undefined) && (!matches() || state.sign.busy || reading))
      return state
    if (typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour <= 23)
      await api.settings.set('checkinHour', hour)
    if (typeof auto === 'boolean') await api.settings.set('autoCheckin', auto)
    await settings()
    publish()
    return state
  })
  api.panels.handle('sign.action', async ({ name }) => {
    if (name === 'connect') void connect()
    if (name === 'cancel') login?.abort()
    if (name === 'disconnect') await disconnect()
    if (name === 'sync') void sync('read')
    if (name === 'claim' && matches()) void sync('manual')
    return state
  })
  await settings()
  try {
    grant = await vault.load()
    if (grant) setSign({ connected: true, held: grant.attempted === day || grant.confirmed === day })
  } catch (e) {
    setSign({ note: e instanceof Notice ? e.message : '无法读取加密授权，余额查询不受影响。' })
  }
  const changes = api.settings.onDidChange(() => {
    void settings()
      .then(publish)
      .catch(() => api.log('暂时无法读取插件设置。'))
  })
  void refresh()
  const timer = setInterval(tick, 30000)
  timer.unref?.()
  const dispose = () => {
    life.abort()
    login?.abort()
    changes.dispose()
    clearInterval(timer)
  }
  return Object.assign(dispose, { tick })
}
export default async function activate(api: OrcaWorkerApi) {
  stop?.()
  stop = await start(api)
}
export function deactivate() {
  stop?.()
  stop = undefined
}
