import {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { browse, openTab, requirePage } from './browse.mts'

// Chrome downloads on the machine where its paired extension runs.
export async function generateKey(
  settings: string,
  slug: string,
  downloads: string,
) {
  const dir = realpathSync(downloads)
  const before = new Set(readdirSync(dir))
  const url = settings + '/' + slug + '/key_pairs'
  const tab = openTab(url)
  requirePage(tab, url)
  browse('click', { tab, selector: 'role=button[name="New key"]' })
  for (let i = 0; i < 60; i++) {
    const files = readdirSync(dir).filter(
      f => !before.has(f) && f.startsWith(slug + '.') && f.endsWith('.pem'),
    )
    if (files.length > 1)
      throw Error(
        'Multiple PEM downloads detected. Rerun with the intended PEM path.',
      )
    if (files.length === 1) {
      const path = join(dir, files[0]!)
      if (!lstatSync(path).isFile())
        throw Error('Expected a downloaded regular file.')
      chmodSync(path, 0o600)
      if (readFileSync(path, 'utf8').includes('PRIVATE KEY-----')) {
        console.log('New private key downloaded to', path)
        return path
      }
    }
    await delay(1000)
  }
  throw Error(
    'Check Chrome downloads before generating another key. Resume with --pr-pem or --release-pem.',
  )
}
