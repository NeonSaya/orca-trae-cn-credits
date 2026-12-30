import { createHash } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { Notice, type Session } from './sign-api'
import { beijing } from './daily'

const AUTH = 'trae-authorization'
const ATTEMPTS = 'daily-attempts'
type Marker = { day: string; accounts: string[] }

export function createVault(api: OrcaWorkerApi, now: () => number = Date.now) {
  async function ensureSecure() {
    if ((await api.host.call('secrets.protection')).status !== 'os-keyring')
      throw new Notice('Orca 加密存储不可用，已暂停授权和签到。')
  }
  function fingerprint(day: string, owner: string) {
    return createHash('sha256')
      .update(day + '|' + owner)
      .digest('hex')
  }
  async function markers(): Promise<Marker> {
    const day = beijing(now()).day
    const raw = await api.secrets.get(ATTEMPTS)
    if (raw) {
      const saved = JSON.parse(raw)
      if (typeof saved?.day !== 'string' || !Array.isArray(saved.accounts))
        throw new Notice('无法核对今天的签到记录。')
      if (saved.day === day) return saved
      await api.secrets.delete(ATTEMPTS)
    }
    return { day, accounts: [] }
  }

  // Keep the one-day guard separate from the revocable OAuth grant. No account names or tokens.
  async function withMarker(session: Session) {
    await ensureSecure()
    const marker = await markers()
    return marker.accounts.includes(fingerprint(marker.day, session.owner))
      ? { ...session, attempted: marker.day }
      : session
  }
  async function load(): Promise<Session | null> {
    await ensureSecure()
    const raw = await api.secrets.get(AUTH)
    if (!raw) return null
    const session = JSON.parse(raw)
    if (
      !session?.owner ||
      !session.refresh ||
      !session.access ||
      !session.privateKey ||
      !session.publicKey ||
      !session.device
    )
      throw new Notice('签到授权不完整，请重新授权。')
    return withMarker(session)
  }
  async function save(session: Session) {
    await ensureSecure()
    const day = beijing(now()).day
    if (session.attempted === day || session.confirmed === day) {
      const marker = await markers()
      const id = fingerprint(day, session.owner)
      if (marker.day !== day) throw new Notice('日期已变化，请重新同步。')
      if (!marker.accounts.includes(id)) {
        marker.accounts.push(id)
        await api.secrets.set(ATTEMPTS, JSON.stringify(marker))
      }
    }
    await api.secrets.set(AUTH, JSON.stringify(session))
  }
  return { load, save, ensureSecure, withMarker, clear: () => api.secrets.delete(AUTH) }
}
