import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { env } from 'node:process'
import { fileURLToPath } from 'node:url'

const panel = 'trae-cn-credits'
const publishedKey = 'neonsaya.' + panel
const localKey = 'local.' + panel

export function panelKeys(location: string) {
  const segments = location.toLowerCase().split(/[\\/]/)
  return segments.includes(localKey) ? [localKey, publishedKey] : [publishedKey, localKey]
}

function cliPath() {
  const guesses = [
    env.ORCA_CLI_COMMAND,
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
    env.ProgramFiles && join(env.ProgramFiles, 'Orca', 'resources', 'bin', 'orca.exe')
  ]
  return guesses.find(
    (s): s is string =>
      !!s && isAbsolute(s) && /[\\/]resources[\\/]bin[\\/]orca\.exe$/i.test(s) && existsSync(s)
  )
}

function open(cli: string, key: string): Promise<'opened' | 'missing' | 'failed'> {
  return new Promise((resolve) =>
    execFile(
      cli,
      ['plugin', 'open', key, '--panel', panel, '--json'],
      {
        windowsHide: true,
        timeout: 9000,
        shell: false
      },
      (err, out) => {
        if (!err) return resolve('opened')
        try {
          const code = JSON.parse(out).error?.code
          if (code === 'plugin_not_found' || code === 'plugin_unknown' || code === 'not_found')
            return resolve('missing')
        } catch {}
        resolve('failed')
      }
    )
  )
}

export async function openDetails(): Promise<string> {
  const cli = cliPath()
  if (cli) {
    const location = import.meta.url?.startsWith('file:') ? fileURLToPath(import.meta.url) : ''
    for (const key of panelKeys(location)) {
      const result = await open(cli, key)
      if (result === 'opened') return '已打开 TRAE CN 积分'
      if (result !== 'missing') break
    }
  }
  return '请从右侧栏打开 TRAE CN 积分。'
}
