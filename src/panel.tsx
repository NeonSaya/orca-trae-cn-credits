import {
  atom,
  read,
  set,
  plugin,
  type PanelContext,
  Stack,
  Row,
  Box,
  Heading,
  Button,
  IconButton,
  Select,
  Text,
  Separator,
  Switch,
  Callout,
  Spinner,
  Collapsible
} from 'orca'
import { problems, intervals, type Details, type Pack, type View } from './protocol'
import { clock, points, showBalance, tone, usableDetails } from './credits'

const current = atom<View | null>(null)
const failed = atom(false)
const confirming = atom(false)
const openGroup = atom<Pack['group'] | null>(null)
const groupPage = atom(0)

function receive(value: View) {
  set(current, value)
  set(failed, false)
}

async function request(promise: Promise<View>) {
  try {
    receive(await promise)
  } catch {
    set(failed, true)
  }
}

const refresh = () => request(plugin.request('credits.refresh'))
const sign = (name: 'connect' | 'disconnect' | 'claim' | 'sync' | 'cancel') =>
  request(plugin.request('sign.action', { name }))

function history() {
  const v = read(current)
  if (v?.sign.connected && !v.sign.mismatch && !v.loadingRows) {
    return request(plugin.request('credits.history'))
  }
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('credits.changed', receive))
  void request(plugin.request('credits.get'))
}

const percent = (value: number, total: number) => Math.round((value / total) * 100)
const expiresSoon = (at: number, now: number) => at > now && at - now <= 7 * 86400000

function nextExpiry(packs: Pack[], now: number) {
  let next: { at: number; amount: number; label: string; count: number } | null = null
  for (const { expires, total, spent, label } of packs) {
    if (expires == null || expires <= now || total <= spent) continue
    if (!next || expires < next.at) {
      next = { at: expires, amount: total - spent, label, count: 1 }
    } else if (expires === next.at) {
      next.amount += total - spent
      next.count++
    }
  }
  return next
}

function Summary({ v, details }: { v: View | null; details: Details | null }) {
  const w = v?.wallet
  const tier = details?.plan || w?.tier
  const level = tone(w?.balance ?? null, v?.config.lowBalance ?? 0)
  const total = details?.total
  const spent = details?.spent
  const hasUsage = total != null && total > 0 && spent != null && spent >= 0 && spent <= total
  const remaining =
    total != null && total > 0 && w?.balance != null && w.balance >= 0 && w.balance <= total
      ? percent(w.balance, total)
      : null
  return (
    <Box background={w ? 'muted' : 'none'} radius="md" padding={w ? 'md' : 'none'} gap="sm">
      <Row justify="between" gap="xs" wrap>
        <Heading level={2}>TRAE CN 积分</Heading>
        <Button size="sm" variant="ghost" icon="refresh" disabled={v?.busy} onPress={refresh}>
          {v?.busy ? '刷新中' : '刷新积分'}
        </Button>
      </Row>
      {w ? (
        <Stack gap="sm">
          <Row justify="between" gap="sm">
            <Box grow minWidth={0}>
              <Text size="sm" weight="semibold" truncate>
                {w.name || 'TRAE CLI 个人账号'}
              </Text>
            </Box>
            <Box maxWidth="46%" shrink={false}>
              <Text size="xs" tone="accent" truncate>
                {tier
                  ? tier === 'Free'
                    ? '免费版'
                    : tier + ' 会员'
                  : w.plan === 'active'
                    ? '会员有效'
                    : '个人版'}
              </Text>
            </Box>
          </Row>
          <Row justify="between" align="end" gap="sm" wrap>
            <Stack gap="none">
              <Text size="xs" muted>
                {v?.fault ? '上次余额' : '剩余积分'}
              </Text>
              <Heading level={1}>{showBalance(w)}</Heading>
            </Stack>
            {remaining != null || level !== 'neutral' ? (
              <Box align="end">
                {remaining != null ? (
                  <Text size="sm" weight="semibold">
                    {'剩余 ' + remaining + '%'}
                  </Text>
                ) : null}
                {level !== 'neutral' ? (
                  <Text size="xs" tone={level}>
                    余额较低
                  </Text>
                ) : null}
              </Box>
            ) : null}
          </Row>
          {hasUsage ? <UsedBar spent={spent} total={total} /> : null}
          <Row justify="between" gap="xs" wrap>
            {total != null ? (
              <Text size="xs" muted>
                {spent == null
                  ? '总额 ' + points(total)
                  : '已用 ' + points(spent) + ' / ' + points(total)}
              </Text>
            ) : null}
            <Text size="xs" muted>
              {v?.updated ? '更新于 ' + clock(v.updated) : '尚未同步'}
            </Text>
          </Row>
        </Stack>
      ) : v?.busy ? (
        <Spinner label="正在查询个人积分" />
      ) : null}
    </Box>
  )
}

function Expiry({ v, details, now }: { v: View; details: Details | null; now: number }) {
  const next = nextExpiry(details?.packs ?? [], now)
  const soon = next && expiresSoon(next.at, now)
  return (
    <Stack gap="xs">
      <Row justify="between" gap="xs" wrap>
        <Heading level={2}>最近到期</Heading>
        {next ? (
          <Text size="sm" weight="semibold" tone={soon ? 'warning' : 'neutral'}>
            {points(next.amount)} 积分
          </Text>
        ) : null}
      </Row>
      {next ? (
        <Row justify="between" gap="xs" wrap>
          <Text size="xs" muted>
            {next.count > 1 ? next.count + ' 笔同一时间到期' : next.label}
          </Text>
          <Text size="xs" muted={!soon} tone={soon ? 'warning' : 'neutral'}>
            {clock(next.at, true)}
          </Text>
        </Row>
      ) : (
        <Text size="xs" muted>
          {details
            ? '暂无可显示的到期积分。'
            : v.sign.mismatch || v.sign.connected
              ? '暂无可用的积分包到期信息。'
              : '授权后显示积分包到期时间。'}
        </Text>
      )}
    </Stack>
  )
}

// The tint layering is adapted from WorkBuddy's usage meter. See THIRD_PARTY_NOTICES.md.
function UsedBar({ spent, total }: { spent: number; total: number }) {
  const used = percent(spent, total)
  // Orca's success surface is translucent. Layer its tint for a clear 6 px fill in both themes.
  let fill = <Box height={6} background="success" radius="full" />
  for (let layer = 1; layer < 8; layer++) {
    fill = (
      <Box height={6} background="success" radius="full">
        {fill}
      </Box>
    )
  }
  return (
    <Box height={6} radius="full" background="muted" border={used === 0}>
      {used > 0 ? (
        <Box height={6} width={`${used}%`}>
          {fill}
        </Box>
      ) : null}
    </Box>
  )
}

const groups = [
  { kind: 'member', title: '套餐基础积分' },
  { kind: 'bonus', title: '平台奖励积分' },
  { kind: 'other', title: '增购与其他积分' }
] as const
const pageSize = 5

function PackRows({ items }: { items: Pack[] }) {
  // Sort the whole group before paging. Packs without an expiry go last.
  const ordered = [...items].sort((a, b) => (b.expires ?? 0) - (a.expires ?? 0))
  const count = Math.ceil(ordered.length / pageSize)
  const page = Math.min(read(groupPage), count - 1)
  return (
    <Box background="muted" radius="sm" padding="sm" gap="sm">
      {ordered.slice(page * pageSize, (page + 1) * pageSize).map((p, i) => (
        <Stack key={i} gap="xs">
          {i > 0 ? <Separator /> : null}
          <Row justify="between" gap="xs" wrap>
            <Text size="sm" weight="medium">
              {p.label}
              {p.work ? ' · Work 专属' : ''}
            </Text>
            <Text size="xs" weight="semibold">
              {p.spent === p.total ? '已用完' : '剩余 ' + points(p.total - p.spent)}
            </Text>
          </Row>
          <Row justify="between" gap="xs" wrap>
            <Text size="xs" muted>
              {p.expires ? clock(p.expires, true) + ' 到期' : '未提供到期时间'}
            </Text>
            <Text size="xs" muted>
              已用 {points(p.spent)} / {points(p.total)}
            </Text>
          </Row>
        </Stack>
      ))}
      {count > 1 ? (
        <Row justify="between" gap="xs">
          <Button
            size="xs"
            variant="ghost"
            disabled={page === 0}
            onPress={() => set(groupPage, page - 1)}
          >
            上一页
          </Button>
          <Text size="xs" muted>
            {page + 1} / {count}
          </Text>
          <Button
            size="xs"
            variant="ghost"
            disabled={page + 1 >= count}
            onPress={() => set(groupPage, page + 1)}
          >
            下一页
          </Button>
        </Row>
      ) : null}
    </Box>
  )
}

function PackGroup({
  v,
  items,
  kind,
  title,
  now
}: {
  v: View
  items: Pack[]
  kind: Pack['group']
  title: string
  now: number
}) {
  const isMember = kind === 'member'
  const total = items.reduce((sum, p) => sum + p.total, 0)
  const spent = items.reduce((sum, p) => sum + p.spent, 0)
  const next = nextExpiry(items, now)
  const expires = next?.at ?? (isMember ? v.wallet?.endsAt : null)
  const reset = items
    .map((p) => p.reset)
    .filter((at): at is number => at != null && at > now)
    .sort((a, b) => a - b)[0]
  const expanded = read(openGroup) === kind
  const planPercent = isMember ? v.wallet?.percent : null

  return (
    <Stack gap="xs">
      <Row justify="between" gap="xs" wrap>
        <Text size="sm" weight="semibold">
          {title}
        </Text>
        {items.length ? (
          <Button
            key={kind}
            size="xs"
            variant="ghost"
            tooltip={(expanded ? '收起' : '查看') + title + '明细'}
            onPress={() => {
              set(groupPage, 0)
              set(openGroup, expanded ? null : kind)
            }}
          >
            {expanded ? '收起明细' : '查看明细'}
          </Button>
        ) : null}
      </Row>
      {total > 0 ? (
        <Stack gap="xs">
          <Row justify="between" gap="xs" wrap>
            <Text size="xs" muted>
              已用 {points(spent)} / {points(total)}
            </Text>
            <Text size="xs" weight="medium">
              {'剩余 ' + points(total - spent) + ' 积分 · ' + percent(total - spent, total) + '%'}
            </Text>
          </Row>
          <UsedBar spent={spent} total={total} />
        </Stack>
      ) : planPercent != null ? (
        <Stack gap="xs">
          <Row justify="between" gap="xs" wrap>
            <Text size="xs" muted>
              {'已用 ' + points(100 - planPercent) + '%'}
            </Text>
            <Text size="xs" weight="medium">
              {'剩余 ' + points(planPercent) + '%'}
            </Text>
          </Row>
          <UsedBar spent={100 - planPercent} total={100} />
        </Stack>
      ) : (
        <Text size="xs" muted>
          {v.sign.connected || v.sign.mismatch ? '暂无可用明细' : '授权后同步额度和到期时间'}
        </Text>
      )}
      {expires || reset ? (
        <Row justify="between" gap="xs" wrap>
          {expires ? (
            <Text size="xs" muted={!next || !expiresSoon(expires, now)} tone="warning">
              {isMember ? '本期到期 ' : '最近到期 '}
              {clock(expires, true)}
            </Text>
          ) : null}
          {reset ? (
            <Text size="xs" muted>
              下次刷新 {clock(reset, true)}
            </Text>
          ) : null}
          {!isMember && next ? (
            <Text size="xs" muted={!expiresSoon(next.at, now)} tone="warning">
              将到期 {points(next.amount)} 积分
            </Text>
          ) : null}
        </Row>
      ) : null}
      {expanded && items.length > 0 ? <PackRows items={items} /> : null}
    </Stack>
  )
}

function Breakdown({ v, details, now }: { v: View; details: Details | null; now: number }) {
  const packs = details?.packs ?? []
  const groupBalance = packs.reduce((sum, p) => sum + p.total - p.spent, 0)
  const balance = v.wallet?.balance
  const partial = packs.length > 0 && balance != null && Math.abs(groupBalance - balance) > 0.005
  return (
    <Stack gap="sm">
      <Heading level={2}>积分构成</Heading>
      {groups.map(({ kind, title }) => {
        const items = packs.filter((p) => p.group === kind)
        if (kind === 'other' && !items.length) return null
        return <PackGroup key={kind} v={v} items={items} kind={kind} title={title} now={now} />
      })}
      {partial ? (
        <Text size="xs" muted>
          积分包合计与总余额有差异，余额以 CLI 查询为准。
        </Text>
      ) : null}
      {!v.sign.mismatch && v.detailError ? (
        <Text size="xs" tone="warning">
          本次未能读取积分包，请稍后刷新。
        </Text>
      ) : null}
      {!v.sign.mismatch && !v.detailError && !details && v.details && !v.wallet?.unlimited ? (
        <Text size="xs" tone="warning">
          积分包与 CLI 余额暂未对齐，请稍后刷新。
        </Text>
      ) : null}
    </Stack>
  )
}

function Usage({ v }: { v: View }) {
  const { sign: s } = v
  return (
    <Collapsible
      title="消费记录"
      description="近 30 天 · 最近 5 笔"
      onChange={(open) => {
        if (open) void history()
      }}
    >
      <Stack gap="sm">
        {s.mismatch ? (
          <Text size="xs" muted>
            账号一致后可查询会话消耗。
          </Text>
        ) : !s.connected ? (
          <Text size="xs" muted>
            完成签到授权后可查询会话消耗、时间和模型。
          </Text>
        ) : (
          <Stack gap="sm">
            <Row justify="between" gap="xs">
              <Text size="sm" weight="semibold">
                会话消耗
              </Text>
              <IconButton
                icon="refresh"
                label="刷新消费记录"
                size="xs"
                disabled={v.loadingRows}
                onPress={history}
              />
            </Row>
            {v.loadingRows ? (
              <Spinner label="正在查询消费记录" />
            ) : v.rowError ? (
              <Text size="xs" tone="warning">
                暂时无法读取记录，请稍后刷新。
              </Text>
            ) : v.rows?.length ? (
              v.rows.map((r, i) => (
                <Stack key={i} gap="none">
                  <Row justify="between" gap="xs" wrap>
                    <Text size="sm" weight="medium">
                      {r.model}
                    </Text>
                    <Text size="sm">{points(r.cost)} 积分</Text>
                  </Row>
                  <Text size="xs" muted>
                    {r.at ? clock(r.at, true) : '时间未知'}
                  </Text>
                </Stack>
              ))
            ) : (
              <Text size="xs" muted>
                {v.rows ? '近 30 天暂无消费记录。' : '点击刷新查看消费记录。'}
              </Text>
            )}
          </Stack>
        )}
        <Separator />
        <Text size="sm" weight="semibold">
          近期余额变化
        </Text>
        {v.changes.length ? (
          v.changes.map((r, i) => (
            <Row key={i} justify="between" gap="xs" wrap>
              <Text size="xs" muted>
                {clock(r.at)}
              </Text>
              <Text size="sm" tone={r.delta > 0 ? 'success' : 'neutral'}>
                {r.delta > 0 ? '+' : ''}
                {points(r.delta)}
              </Text>
            </Row>
          ))
        ) : (
          <Text size="xs" muted>
            本次运行期间暂无变化。
          </Text>
        )}
        <Text size="xs" muted>
          查询间的余额净变化可能包含奖励、消费和过期。
        </Text>
      </Stack>
    </Collapsible>
  )
}

function Daily({ v }: { v: View }) {
  const s = v.sign
  const disabled = s.busy || !!v.fault || !v.wallet
  const status = s.mismatch
    ? '账号不一致'
    : s.waiting
      ? '等待授权'
      : s.busy
        ? '同步中'
        : !s.connected
          ? '未授权'
          : s.checked === true
            ? '今日已签'
            : s.held
              ? '签到待确认'
              : s.checked === false
                ? '今日未签'
                : '状态待同步'
  const statusTone =
    s.mismatch || (s.connected && s.checked !== true && (s.held || s.checked === false))
      ? 'warning'
      : s.connected && s.checked === true && !s.busy
        ? 'success'
        : 'neutral'

  return (
    <Stack gap="xs">
      <Row justify="between" wrap>
        <Heading level={2}>今日签到</Heading>
        <Text size="xs" tone={statusTone}>
          {status}
        </Text>
      </Row>
      {s.mismatch ? (
        <Text size="xs" muted>
          请在下方解除旧授权，再用当前 CLI 账号授权。
        </Text>
      ) : s.waiting ? (
        <Stack gap="xs">
          <Text size="xs" muted>
            请在 TRAE 官网选择与 CLI 相同的个人账号。
          </Text>
          <Button variant="outline" size="sm" onPress={() => sign('cancel')}>
            取消授权请求
          </Button>
        </Stack>
      ) : s.connected ? (
        <Stack gap="xs">
          {s.reward != null ? (
            <Text size="xs" muted>
              {s.checked === true
                ? '今日奖励'
                : s.checked === false && !s.held
                  ? '今日可领'
                  : '奖励额度'}{' '}
              {points(s.reward)} 积分
            </Text>
          ) : null}
          <Row gap="xs" wrap>
            {s.checked !== true && !s.held ? (
              <Button size="sm" disabled={disabled} onPress={() => sign('claim')}>
                立即签到
              </Button>
            ) : null}
            <Button
              icon="refresh"
              size="sm"
              variant="ghost"
              disabled={s.busy}
              onPress={() => sign('sync')}
            >
              同步状态
            </Button>
          </Row>
        </Stack>
      ) : (
        <Stack gap="xs">
          <Text size="xs" muted>
            授权需读取本机设备标识，并跳转 TRAE
            官网（www.trae.cn）。授权凭据仅在本机加密保存，自动签到默认关闭。
          </Text>
          <Button
            icon="open-external"
            size="sm"
            variant="outline"
            disabled={disabled}
            onPress={() => sign('connect')}
          >
            浏览器授权签到
          </Button>
        </Stack>
      )}
      {!s.mismatch && s.note ? (
        <Text size="xs" tone="warning">
          {s.note}
        </Text>
      ) : null}
    </Stack>
  )
}

function Settings({ v }: { v: View }) {
  const { refreshMinutes: mins, lowBalance } = v.config
  const s = v.sign
  const hasGrant = s.connected || !!s.mismatch
  const blocked = !!s.mismatch || !v.wallet || !!v.fault || v.busy
  const choices = intervals.includes(mins) ? intervals : [...intervals, mins].sort((a, b) => a - b)
  const hour = String(s.hour).padStart(2, '0') + ':00'
  const autoLabel =
    s.auto && hasGrant ? (s.mismatch ? '自动签到已暂停' : '每日 ' + hour + ' 签到') : '自动签到关闭'

  return (
    <Collapsible
      title="自动刷新与签到"
      description={(mins ? '每 ' + mins + ' 分钟刷新' : '仅手动刷新') + ' · ' + autoLabel}
    >
      <Stack gap="sm">
        <Select
          label="积分自动刷新"
          value={String(mins)}
          options={choices.map((m) => ({ label: m ? '每 ' + m + ' 分钟' : '关闭', value: String(m) }))}
          onChange={(value) => request(plugin.request('credits.interval', { minutes: Number(value) }))}
        />
        <Switch
          label="自动签到"
          checked={s.auto && hasGrant}
          disabled={!hasGrant || s.busy || (blocked && !s.auto)}
          onChange={(auto) => {
            if (!auto || !blocked) void request(plugin.request('sign.settings', { auto }))
          }}
        />
        {hasGrant ? (
          <Select
            label="签到时间（北京时间）"
            value={String(s.hour)}
            disabled={blocked || s.busy}
            options={Array.from({ length: 24 }, (_, i) => ({
              value: String(i),
              label: String(i).padStart(2, '0') + ':00'
            }))}
            onChange={(h) => request(plugin.request('sign.settings', { hour: Number(h) }))}
          />
        ) : null}
        <Text size="xs" muted>
          {hasGrant
            ? '启用后，Orca 运行时每天尝试一次，错过整点当天补签。无需打开 TRAE CN 客户端。'
            : '用与 CLI 相同的 TRAE 账号授权后可开启自动签到。'}
        </Text>
        <Text size="xs" muted>
          {lowBalance
            ? '低于 ' + points(lowBalance) + ' 积分时提醒，可在插件设置中调整。'
            : '低余额提醒已关闭。'}
        </Text>
      </Stack>
    </Collapsible>
  )
}

function Authorization({ v }: { v: View }) {
  const s = v.sign
  if (!s.connected && !s.mismatch) {
    return (
      <Text size="xs" muted>
        {v.wallet ? '余额来自本机 TRAE CLI' : '等待 TRAE CLI 连接'}
      </Text>
    )
  }

  return read(confirming) ? (
    <Stack gap="xs">
      <Text size="xs" tone="warning">
        解除后会清除本机授权并关闭自动签到。TRAE CLI 仍保留登录。
      </Text>
      <Row gap="xs" wrap>
        <Button
          size="sm"
          variant="outline"
          tone="danger"
          disabled={s.busy || s.waiting}
          onPress={() => {
            set(confirming, false)
            return sign('disconnect')
          }}
        >
          删除本地授权
        </Button>
        <Button size="sm" variant="ghost" onPress={() => set(confirming, false)}>
          取消
        </Button>
      </Row>
    </Stack>
  ) : (
    <Row justify="between" gap="xs" wrap>
      <Text size="xs" muted>
        {s.mismatch ? '旧授权已暂停' : '已连接 TRAE CN'}
      </Text>
      <Button
        size="sm"
        variant="ghost"
        disabled={s.busy || s.waiting}
        onPress={() => set(confirming, true)}
      >
        解除签到授权
      </Button>
    </Row>
  )
}

export default function Panel() {
  const v = read(current)
  const details = v && !v.sign.mismatch ? usableDetails(v) : null
  const now = Date.now()
  return (
    <Stack gap="sm">
      <Summary v={v} details={details} />
      {read(failed) ? <Callout tone="warning">无法连接插件，请点击刷新重试。</Callout> : null}
      {v?.fault ? <Callout tone="warning">{problems[v.fault]}</Callout> : null}
      {v ? (
        <Stack gap="md">
          {v.sign.mismatch ? (
            <Callout tone="warning">CLI 账号与签到授权不一致，授权功能已暂停。</Callout>
          ) : null}
          {v.wallet ? (
            <Stack gap="md">
              <Expiry v={v} details={details} now={now} />
              <Separator />
              <Breakdown v={v} details={details} now={now} />
              <Usage v={v} />
            </Stack>
          ) : null}
          <Separator />
          <Daily v={v} />
          <Settings v={v} />
          <Separator />
          <Authorization v={v} />
        </Stack>
      ) : null}
    </Stack>
  )
}
