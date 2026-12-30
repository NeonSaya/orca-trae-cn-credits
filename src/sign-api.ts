import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import { release } from 'node:os'
import { Buffer } from 'node:buffer'
import { accountId, parseResponse } from './identity'

// Community-documented TRAE CN endpoints. Only a new browser grant for this plugin is accepted.
const ORIGIN = 'https://api.trae.cn'
const EXCHANGE = '/trae/api/v3/oauth/ExchangeToken'
const ACTION = '/trae/api/v2/ug/checkin_credits/'
const CLIENT = 'ono9krqynydwx5'
const version = '3.4.46'
const timeout = 15000
type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {})
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const hex = (n: number) => randomBytes(n).toString('hex')
export class Notice extends Error {}

export function localDevice() {
  try {
    const root = join(env.APPDATA!, 'Trae CN')
    const machine = readFileSync(join(root, 'machineid'), 'utf8').trim()
    const config = readFileSync(join(root, 'ahanet', 'tt_net_config.config'), 'utf8')
    const device = config.match(/device_id&#\*(\d{6,24})@\$/)?.[1]
    if (device && /^[a-zA-Z0-9-]{16,80}$/.test(machine)) return { device, machine }
  } catch {}
  throw new Notice('未找到本机 TRAE CN 设备记录。请确认已在这台电脑登录过国内版。')
}

type Device = ReturnType<typeof localDevice>
export type Session = {
  owner: string
  device: string
  privateKey: string
  publicKey: string
  access: string
  refresh: string
  expires: number
  attempted: string
  confirmed: string
}
export function newRequest(callback: string, ids: Device) {
  const verifier = hex(32)
  const trace = hex(16)
  const url = new URL('https://www.trae.cn/authorization')
  url.search = new URLSearchParams({
    login_version: '1',
    auth_from: 'trae',
    login_channel: 'native_ide',
    auth_type: 'local',
    client_id: CLIENT,
    plugin_version: '2.3.83560',
    redirect: '0',
    login_trace_id: trace,
    auth_callback_url: callback,
    machine_id: ids.machine,
    device_id: ids.device,
    x_device_id: ids.device,
    x_machine_id: ids.machine,
    x_device_type: 'Windows',
    x_device_brand: 'PC',
    x_os_version: release(),
    x_app_version: version,
    x_app_type: 'stable',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    channel_name: 'common'
  }).toString()
  return { url: url.href, verifier, trace }
}

export function callbackCode(query: URLSearchParams, trace: string): string {
  const traces = [...query.getAll('loginTraceID'), ...query.getAll('login_trace_id')]
  if (query.has('error') || traces.some((value) => value !== trace)) return ''
  let code = query.get('code') || query.get('AuthCode') || ''
  try {
    code = str(JSON.parse(query.get('authCodeInfo') || '{}').AuthCode) || code
  } catch {}
  return code && code.length < 8192 ? code : ''
}

async function post(path: string, body: Obj, headers: Record<string, string>) {
  const response = await fetch(ORIGIN + path, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: JSON.stringify(body)
  })
  if (response.status === 401 || response.status === 403)
    throw new Notice('签到授权失效或被拒绝，请重新授权。')
  if (!response.ok) throw new Notice('TRAE 暂时无法响应，请稍后同步签到状态。')
  return obj(parseResponse(await response.text()))
}
function info(ids: Device, publicKey: string) {
  return {
    DeviceID: ids.device,
    MachineID: ids.machine,
    PlatformCode: 'IDE_PC',
    DeviceType: 'PC',
    DeviceName: 'PC',
    DeviceModel: '',
    ClientVersion: version,
    DevicePublicKey: publicKey,
    DeviceBrand: '',
    DeviceCPU: '',
    OSInfo: 'Windows',
    OSVersion: release()
  }
}

export function tokens(raw: Obj, owner: string, oldRefresh = '') {
  const metaError = obj(obj(raw.ResponseMetadata).Error)
  const errCode = metaError.Code ?? metaError.StandardCode ?? raw.code ?? raw.Code
  const tag = String(errCode ?? '').match(/^[a-zA-Z0-9_.-]{1,32}$/)?.[0]
  if (tag && tag !== '0' && tag !== '200' && tag !== 'Success') {
    const kind = oldRefresh ? '续期' : '换取授权'
    throw new Notice(
      'TRAE ' +
        kind +
        '未通过（' +
        tag +
        '）。' +
        (['20403', '20405'].includes(tag)
          ? '官网未确认设备，请检查账号的授权设备。'
          : '请核对官网授权状态。')
    )
  }
  const nodes: Obj[] = [raw]
  for (let i = 0; i < nodes.length && i < 16; i++) {
    const node = nodes[i]
    for (const key of [
      'Result',
      'result',
      'Data',
      'data',
      'UserJwt',
      'userJwt',
      'UserJWT',
      'TokenInfo',
      'tokenInfo',
      'TokenData',
      'tokenData',
      'Token',
      'token'
    ]) {
      if (node[key] && typeof node[key] === 'object') nodes.push(obj(node[key]))
    }
  }
  const take = (keys: string[]) =>
    nodes.flatMap((node) => keys.map((k) => str(node[k]))).find(Boolean) || ''
  const access = take([
    'AccessToken',
    'accessToken',
    'access_token',
    'Token',
    'token',
    'JWT',
    'Jwt'
  ]).replace(/^(Cloud-IDE-JWT|Bearer)\s+/i, '')
  const refresh = take(['RefreshToken', 'refreshToken', 'refresh_token']) || oldRefresh
  if (!access || !refresh) {
    const field = !access && !refresh ? '访问与续期信息' : !access ? '访问授权' : '续期信息'
    throw new Notice('TRAE 回调完成，但返回中缺少' + field + '。请核对账号登录方式。')
  }
  let meta: Obj = {}
  try {
    const payload = Buffer.from(access.split('.')[1], 'base64url').toString()
    meta = obj(parseResponse(payload))
  } catch {}
  const userId = (n: Obj) => n.UserID ?? n.UserId ?? n.userId ?? n.user_id ?? n.uid ?? n.UID
  let data = obj(meta.data)
  if (typeof meta.data === 'string') {
    try {
      data = obj(parseResponse(meta.data))
    } catch {}
  }
  const uid =
    data.id ??
    userId(data) ??
    userId(meta) ??
    userId(obj(meta.UserInfo)) ??
    nodes.flatMap((x) => [userId(x), userId(obj(x.UserInfo)), userId(obj(x.userInfo))]).find(Boolean) ??
    meta.sub
  if (!uid) throw new Notice('已获得官网授权，但无法核对账号。未保存登录。')
  if (!accountId(uid) || accountId(uid) !== owner)
    throw new Notice('授权账号与 CLI 账号不一致，请在官网选择相同的账号。')
  const exp = Number(
    meta.exp ??
      meta.TokenExpireAt ??
      nodes.map((n) => n.TokenExpireAt ?? n.expiresAt ?? n.expire_at).find(Boolean)
  )
  const expires = exp > 1e12 ? exp : exp > 0 ? exp * 1000 : Date.now() + 3600000
  return { access, refresh, expires }
}
const exchangeHeaders = (ids: Device) => ({
  'x-device-id': ids.device,
  'x-platform-code': 'IDE_PC',
  'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
  'x-cloudide-token': '',
  'x-plugin-channel': 'icube-ai'
})
export async function exchange(
  owner: string,
  ids: Device,
  code: string,
  verifier: string
): Promise<Session> {
  const keys = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
    publicKeyEncoding: { format: 'pem', type: 'spki' }
  })
  const response = await post(
    EXCHANGE,
    {
      ClientID: CLIENT,
      AuthCode: code,
      CodeVerifier: verifier,
      DeviceInfo: info(ids, keys.publicKey),
      IDEVersion: version
    },
    exchangeHeaders(ids)
  )
  return {
    owner,
    device: ids.device,
    ...keys,
    ...tokens(response, owner),
    attempted: '',
    confirmed: ''
  }
}
export async function renew(session: Session, ids: Device): Promise<Session> {
  if (session.device !== ids.device) throw new Notice('设备发生变化，请重新授权签到。')
  if (session.expires > Date.now() + 300000) return session
  const Timestamp = Math.floor(Date.now() / 1000),
    Nonce = hex(16)
  const message = ['POST', EXCHANGE, CLIENT, session.refresh, Timestamp, Nonce].join('\n')
  const Signature = sign('sha256', Buffer.from(message), session.privateKey).toString('base64')
  const response = await post(
    EXCHANGE,
    {
      ClientID: CLIENT,
      RefreshToken: session.refresh,
      ClientSecret: '',
      DeviceInfo: info(ids, session.publicKey),
      DeviceProof: { Timestamp, Nonce, Signature },
      IDEVersion: version
    },
    exchangeHeaders(ids)
  )
  return { ...session, ...tokens(response, session.owner, session.refresh) }
}
// Treat error envelopes and contradictory states as unknown, even with HTTP 200.
export function checkResult(raw: Obj) {
  const data = obj(raw.data ?? raw)
  const error = obj(raw.ResponseMetadata).Error
  const codes = [raw.code, raw.Code, data.code, data.Code].filter((v) => v !== undefined)
  if (
    error ||
    obj(data.ResponseMetadata).Error ||
    raw.Error ||
    data.Error ||
    raw.error ||
    data.error ||
    codes.some((v) => !(typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))))
  )
    throw new Notice('签到状态响应异常，已停止提交。')
  const nonZero = codes.map(Number).filter((v) => v !== 0)
  if (nonZero.includes(9074)) throw new Notice('TRAE 暂未接受请求，请到官网核对账户或稍后同步。')
  if (nonZero.includes(1001)) throw new Notice('授权已过期，请重新授权。')
  if (nonZero.some((v) => v !== 9095)) throw new Notice('签到服务未确认请求，请稍后同步。')
  const flags = [raw, data]
    .flatMap((x) => [x.checked_in, x.today_checked_in, x.is_checked_in, x.did_checked_in])
    .filter((v) => v !== undefined)
  if (nonZero.includes(9095)) {
    if (flags.some((v) => v !== true)) throw new Notice('签到状态不一致，请稍后同步。')
    return { checked: true, reward: null }
  }
  const checked = flags[0]
  if (
    typeof checked !== 'boolean' ||
    flags.some((v) => v !== checked) ||
    (!checked && [raw.enable, data.enable].some((v) => v !== undefined && v !== true))
  )
    throw new Notice('暂时无法确认签到状态或活动尚未开放。')
  const credits = data.credits ?? data.daily_credit
  const reward =
    typeof credits === 'number' && Number.isFinite(credits) && credits >= 0 ? credits : null
  return { checked, reward }
}
async function action(s: Session, name: 'status' | 'claim') {
  return post(
    ACTION + name,
    { req_source: 1 },
    {
      Authorization: 'Cloud-IDE-JWT ' + s.access,
      'x-device-id': s.device,
      'x-device-type': 'Windows',
      'x-os-version': release(),
      'x-app-version': version,
      'X-User-Region': 'CN'
    }
  )
}
export async function query(s: Session) {
  return checkResult(await action(s, 'status'))
}
export async function claim(s: Session) {
  const response = await action(s, 'claim')
  const code = Number(response.code ?? response.Code ?? -1)
  if (obj(response.ResponseMetadata).Error || response.error || (code !== 0 && code !== 9095))
    throw new Notice('领取结果未确认，请同步状态。')
}
export function entitlements(s: Session) {
  return post(
    '/trae/api/v2/pay/user_current_entitlement_list',
    { require_usage: true, full_data: true },
    {
      Authorization: 'Cloud-IDE-JWT ' + s.access,
      'x-device-id': s.device,
      'X-User-Region': 'CN'
    }
  )
}
export function recent(s: Session, from: string, to: string) {
  return post(
    '/trae/api/v1/pay/query_user_usage_primary',
    { start_date: from, end_date: to, sort_order: 'desc', page_size: 10 },
    {
      Authorization: 'Cloud-IDE-JWT ' + s.access,
      'X-User-Region': 'CN',
      Origin: 'https://www.trae.cn',
      Referer: 'https://www.trae.cn/'
    }
  )
}
