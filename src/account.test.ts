import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { start } from './worker'
import { beijing } from './daily'
import { createVault } from './vault'
import type { Session } from './sign-api'
import type { OrcaWorkerApi } from 'orca/worker'
import type { View } from './protocol'

const at = Date.parse('2026-03-15T00:10:00Z')
const grant: Session = {
  owner: 'a',
  device: 'device',
  privateKey: 'fixture',
  publicKey: 'fixture',
  access: 'not-real',
  refresh: 'not-real',
  expires: at + 3600000,
  attempted: '',
  confirmed: ''
}
const sleep = () => new Promise<void>((done) => setTimeout(done, 3))
function deferred() {
  let resolve!: () => void
  const ready = new Promise<void>((done) => {
    resolve = done
  })
  return { ready, resolve }
}

async function fixture(secure = true) {
  const host = mockHost({
    settings: { refreshMinutes: 0, autoCheckin: false },
    results: { 'secrets.protection': { status: secure ? 'os-keyring' : 'unavailable' } },
    secrets: { 'trae-authorization': JSON.stringify(grant) }
  })
  const control = {
    at,
    owner: 'a',
    reads: 0,
    post: 0,
    status: 0,
    check: async () => ({ checked: false, reward: 25 }),
    pending: null as null | Promise<void>
  }
  let dispose!: Awaited<ReturnType<typeof start>>
  const worker = await mountWorker(
    {
      async default(api) {
        dispose = await start(
          api,
          async () => {
            control.reads++
            if (control.pending) await control.pending
            return {
              owner: control.owner,
              wallet: {
                name: 'example',
                balance: 50,
                percent: 100,
                plan: 'active',
                endsAt: null,
                unlimited: false
              }
            }
          },
          {
            now: () => control.at,
            localDevice: () => ({ device: 'device', machine: 'demo' }),
            renew: async (s) => s,
            query: async () => {
              control.status++
              return control.check()
            },
            claim: async () => {
              control.post++
            },
            entitlements: async () => ({ usage_summary: { total_amount: 100, consumed_amount: 50 } }),
            recent: async () => ({ items: [] }),
            authorize: async () => grant
          }
        )
      },
      deactivate: () => dispose()
    },
    { host }
  )
  const get = () => worker.request('credits.get')
  async function until(predicate: (v: View) => boolean) {
    for (let n = 0; n < 100; n++) {
      const v = await get()
      if (predicate(v)) return v
      await sleep()
    }
    throw Error('worker did not settle')
  }
  await until((v) => !!v.wallet && !v.busy && !v.sign.busy)
  return { worker, host, control, get, until, tick: dispose.tick }
}

test('an in-flight check cannot complete under a different CLI account', async () => {
  const { worker, control, until, host } = await fixture()
  const pending = deferred()
  try {
    control.check = async () => {
      await pending.ready
      return { checked: true, reward: 77 }
    }
    await worker.request('sign.action', { name: 'sync' })
    await until(() => control.status === 2)
    control.owner = 'b'
    await worker.request('credits.refresh')
    await until((v) => !!v.sign.mismatch)
    pending.resolve()
    const result = await until((v) => !v.sign.busy)
    assert.equal(result.sign.checked, null)
    assert.equal(result.sign.reward, null)
    assert.equal(result.details, null)
    await worker.request('sign.settings', { auto: true })
    assert.equal(host.data().settings.autoCheckin, false)
    assert.equal(control.post, 0)
  } finally {
    pending.resolve()
    await worker.deactivate()
  }
})
test('a submission waits for an overlapping wallet refresh and stops on account change', async () => {
  const { worker, control, until } = await fixture()
  const gate = deferred(),
    reload = deferred()
  try {
    control.check = async () => {
      await gate.ready
      return { checked: false, reward: 25 }
    }
    await worker.request('sign.action', { name: 'claim' })
    await until(() => control.status === 2)
    control.owner = 'b'
    control.pending = reload.ready
    await worker.request('credits.refresh')
    gate.resolve()
    await sleep()
    assert.equal(control.post, 0)
    reload.resolve()
    await until((v) => !v.busy && !v.sign.busy)
    assert.equal(control.post, 0)
  } finally {
    gate.resolve()
    reload.resolve()
    await worker.deactivate()
  }
})
test('a disabled timer makes no new reads while automatic check-in is off', async () => {
  const { worker, control, tick } = await fixture()
  try {
    const before = control.reads
    control.at += 45 * 60000
    tick()
    await sleep()
    assert.equal(control.reads, before)
    assert.equal(control.status, 1)
  } finally {
    await worker.deactivate()
  }
})
test('restoring a grant needs protected storage', async () => {
  const { worker, control, get } = await fixture(false)
  try {
    assert.equal((await get()).sign.connected, false)
    await worker.request('sign.action', { name: 'claim' })
    assert.equal(control.status, 0)
    assert.equal(control.post, 0)
  } finally {
    await worker.deactivate()
  }
})
test('a saved attempt survives clearing the login but cannot affect a different user or day', async () => {
  let clock = at
  const host = mockHost({ results: { 'secrets.protection': { status: 'os-keyring' } } })
  let vault!: ReturnType<typeof createVault>
  const worker = await mountWorker(
    {
      default(api: OrcaWorkerApi) {
        vault = createVault(api, () => clock)
      }
    },
    { host }
  )
  try {
    const day = beijing(clock).day
    await vault.save({ ...grant, attempted: day })
    await vault.clear()
    assert.equal(await vault.load(), null)
    assert.equal((await vault.withMarker(grant)).attempted, day)
    assert.equal((await vault.withMarker({ ...grant, owner: 'b' })).attempted, '')
    assert.ok(!JSON.stringify(host.data().secrets).includes('not-real'))
    clock += 86400000
    assert.equal((await vault.withMarker(grant)).attempted, '')
  } finally {
    await worker.deactivate()
  }
})

test('automatic check-in is opt-in, scheduled on Beijing time, and makes one confirmed submission', async () => {
  const { worker, control, tick, until } = await fixture()
  try {
    control.check = async () => ({ checked: control.post > 0, reward: 25 })
    await worker.request('sign.settings', { hour: 9, auto: true })
    tick()
    await sleep()
    assert.equal(control.post, 0)
    control.at = Date.parse('2026-03-15T02:30:00Z')
    tick()
    await until((v) => v.sign.checked === true && !v.sign.busy && !v.busy)
    assert.equal(control.post, 1)
    control.at += 3600000
    tick()
    await sleep()
    assert.equal(control.post, 1)
    assert.ok(!JSON.stringify(worker.posts).includes('not-real'))
  } finally {
    await worker.deactivate()
  }
})

test('removing protection before a claim prevents both submission and marker writes', async () => {
  const { worker, control, host, until } = await fixture()
  try {
    host.respond('secrets.protection', { status: 'unavailable' })
    await worker.request('sign.action', { name: 'claim' })
    const view = await until((v) => !v.sign.busy)
    assert.match(view.sign.note, /加密存储/)
    assert.equal(control.post, 0)
    assert.equal(host.data().secrets['daily-attempts'], undefined)
  } finally {
    await worker.deactivate()
  }
})
