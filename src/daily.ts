import { Notice, query, claim, type Session } from './sign-api'

export function beijing(now = Date.now()) {
  const time = new Date(now + 8 * 3600000)
  return { day: time.toISOString().slice(0, 10), hour: time.getUTCHours() }
}

export type DailyOps = {
  check: typeof query
  submit: typeof claim
  save: (value: Session) => Promise<void>
  verify?: () => Promise<boolean>
  allowed: () => boolean
  now: () => number
}

export async function runDaily(session: Session, wantsClaim: boolean, ops: DailyOps) {
  const day = beijing(ops.now()).day
  let state = await ops.check(session)
  let submitted = false
  if (!state.checked && wantsClaim && session.attempted !== day && session.confirmed !== day) {
    if (ops.verify && !(await ops.verify())) throw new Notice('无法核对当前账号，已停止签到。')
    if (beijing(ops.now()).day !== day || !ops.allowed()) throw new Notice('状态已变化，请重新同步。')
    // Persist before POST. If the connection drops after the server receives it, a restart
    // or another button press may check again, but will never submit twice for this date.
    await ops.save({ ...session, attempted: day })
    if (!ops.allowed() || beijing(ops.now()).day !== day)
      throw new Notice('本次提交已停止，请同步状态。')
    try {
      await ops.submit(session)
      submitted = true
      state = await ops.check(session)
    } catch (e) {
      if (e instanceof Notice) throw e
      throw new Notice('领取结果未确认，今天不会自动重试。请稍后同步。')
    }
  }
  if (beijing(ops.now()).day !== day) throw new Notice('已跨日，请刷新今天的签到状态。')
  if (state.checked && session.confirmed !== day)
    await ops.save({ ...session, attempted: submitted ? day : session.attempted, confirmed: day })
  return { ...state, submitted, day }
}
