import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { browse, openTab, requirePage, keepTab } from './browse.mts'
import { openScratchRenderer } from '../../../../../../../.vowen/scripts/ai/browser/scratch-renderer.mts'

import { generateKey } from './new-key.mts'
const { values: v } = parseArgs({
  options: {
    repo: { type: 'string' },
    prefix: { type: 'string' },
    'pr-pem': { type: 'string' },
    'release-pem': { type: 'string' },
    apply: { type: 'boolean' },
    'generate-keys-in': { type: 'string' },
    help: { type: 'boolean' },
  },
})
const usage =
  'setup.mts --repo OWNER/REPO --prefix ENV_PREFIX [--pr-pem FILE] [--release-pem FILE] [--apply [--generate-keys-in CHROME_DOWNLOAD_DIRECTORY]]'
if (v.help) {
  console.log(usage)
  process.exit(0)
}
if (
  !v.repo ||
  !/^[-\w]+\/[\w.-]+$/.test(v.repo) ||
  !v.prefix ||
  !/^[A-Z][A-Z0-9_]*$/.test(v.prefix)
)
  throw Error(usage)
const repo = v.repo
const gh = (...args: string[]) =>
  execFileSync('gh', args, { encoding: 'utf8' }).trim()
const helper = (name: string, args: string[]) =>
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL(name + '.mts', import.meta.url)), ...args],
    { encoding: 'utf8' },
  ).trim()
const metadata = JSON.parse(gh('api', 'repos/' + repo))
const owner = metadata.owner.login
const org = metadata.owner.type === 'Organization'
const settings =
  'https://github.com/' +
  (org ? 'organizations/' + owner + '/' : '') +
  'settings/apps'
const list = openTab(settings)
const viewer = browse('eval', {
  tab: list,
  expression:
    'document.querySelector(\'meta[name="user-login"]\')?.content ?? null',
})
if (typeof viewer !== 'string' || !viewer) {
  keepTab(list)
  throw Error('Sign in to GitHub in tab ' + list + ' and rerun.')
}
if (
  viewer.toLowerCase() !== gh('api', 'user', '--jq', '.login').toLowerCase() ||
  (!org && viewer.toLowerCase() !== owner.toLowerCase())
)
  throw Error(
    'Browser identity, GitHub CLI identity or personal repository owner mismatch.',
  )
requirePage(list, settings)
console.log('Chrome and gh authenticated as', viewer)
const variables = JSON.parse(
  gh('variable', 'list', '-R', repo, '--json', 'name,value'),
) as { name: string; value: string }[]
const secrets = JSON.parse(
  gh('secret', 'list', '-R', repo, '--json', 'name'),
) as { name: string }[]
const dir = mkdtempSync(join(tmpdir(), 'vowen-bots-'))
const png = join(dir, 'badge.png')
async function logoMatches(id: string, placement: string) {
  const url =
    'https://avatars.githubusercontent.com/in/' + id + '?s=200&v=' + Date.now()
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!response.ok)
    throw Error('Cannot verify served App image: HTTP ' + response.status)
  const actual =
    'data:image/png;base64,' +
    Buffer.from(await response.arrayBuffer()).toString('base64')
  const expected =
    'data:image/png;base64,' + readFileSync(png).toString('base64')
  const session = await openScratchRenderer()
  try {
    await session.page.goto('about:blank')
    return await session.page.evaluate(
      async ({ sources, top }: { sources: string[]; top: number }) => {
        const pixels = []
        for (const src of sources) {
          const im = new Image()
          im.src = src
          await im.decode()
          const c = document.createElement('canvas')
          c.width = c.height = 200
          const ctx = c.getContext('2d')!
          ctx.drawImage(im, 0, 0, 200, 200)
          pixels.push(ctx.getImageData(0, 0, 200, 200).data)
        }
        // Compare the robot region independently so a matching portrait cannot hide stale artwork.
        let total = 0
        for (let y = top; y < top + 124; y++)
          for (let x = 68; x < 192; x++)
            for (let k = 0; k < 3; k++) {
              const i = 4 * (y * 200 + x) + k
              total += Math.abs(pixels[0][i] - pixels[1][i])
            }
        if (total / (124 * 124 * 3) > 4) return false
        let sum = 0
        for (let i = 0; i < pixels[0].length; i++)
          sum += Math.abs(pixels[0][i] - pixels[1][i])
        return sum / pixels[0].length <= 4
      },
      { sources: [expected, actual], top: placement === 'top-right' ? 4 : 72 },
    )
  } finally {
    await session.close()
  }
}
try {
  const [placement, color] = helper('prepare-badge', [
    '--owner',
    owner,
    '--out',
    png,
  ])
    .split(' ')
    .slice(-2)
  for (const role of ['pr', 'release'] as const) {
    const slug = owner.toLowerCase() + '-' + role + '-bot',
      url = settings + '/' + slug
    const formArgs = [
      '--repo',
      repo,
      '--role',
      role,
      ...(org ? ['--organization'] : []),
    ]
    const listed = browse('eval', {
      tab: list,
      expression: `Array.from(document.links).some(a=>a.href===${JSON.stringify(url)})`,
    })
    if (!listed) {
      if (!v.apply) {
        console.log(slug, 'needs registration')
        continue
      }
      const tab = openTab(helper('register', formArgs))
      helper('register', [
        ...formArgs,
        '--browse',
        '--tab',
        String(tab),
        '--submit',
      ])
    }
    const tab = openTab(url)
    requirePage(tab, url)
    const id = browse('eval', {
      tab,
      expression:
        'document.body.innerText.match(/App ID:\\s*(\\d+)/)?.[1] ?? null',
    })
    if (typeof id !== 'string') throw Error('Could not read App ID for ' + slug)
    const installArgs = [
      '--repo',
      repo,
      '--app',
      slug,
      ...(org ? ['--organization'] : []),
    ]
    if (v.apply) console.log(helper('install', [...installArgs, '--apply']))
    const badgeArgs = [
      '--app',
      slug,
      '--tab',
      String(tab),
      ...(org ? ['--organization', owner] : []),
    ]
    let matches = await logoMatches(id, placement)
    let saved = browse('eval', {
      tab,
      expression:
        'document.querySelector("#integration_bgcolor")?.value ?? null',
    })
    if (v.apply && (!matches || saved !== color)) {
      console.log(
        helper('badge', [
          ...badgeArgs,
          '--apply',
          '--png',
          png,
          '--color',
          color,
        ]),
      )
      matches = await logoMatches(id, placement)
      saved = browse('eval', {
        tab,
        expression:
          'document.querySelector("#integration_bgcolor")?.value ?? null',
      })
    }
    const prefix = v.prefix + '_' + role.toUpperCase() + '_BOT'
    const configured =
      variables.some(x => x.name === prefix + '_APP_ID' && x.value === id) &&
      secrets.some(x => x.name === prefix + '_PRIVATE_KEY')
    let pem = v[role === 'pr' ? 'pr-pem' : 'release-pem']
    if (!pem && v.apply && v['generate-keys-in'] && !configured) {
      if (secrets.some(x => x.name === prefix + '_PRIVATE_KEY'))
        throw Error(
          'Partial existing credential configuration. Supply the matching PEM to recover.',
        )
      pem = await generateKey(settings, slug, v['generate-keys-in'])
    }
    if (pem)
      console.log(
        helper('credentials', [
          '--repo',
          repo,
          '--role',
          role,
          '--app',
          slug,
          '--id',
          id,
          '--prefix',
          v.prefix,
          '--pem',
          pem,
          ...(v.apply && !configured ? ['--apply'] : []),
        ]),
      )
    console.log(
      JSON.stringify({
        slug,
        id,
        artwork: matches ? 'verified' : 'pending',
        background: saved === color ? 'verified' : 'pending',
        bindings: configured
          ? 'present'
          : v.apply && pem
            ? 'written'
            : 'missing',
        installation: pem
          ? 'verified with supplied key'
          : 'requires PEM verification',
      }),
    )
    if (v.apply && (!matches || saved !== color || !pem)) process.exitCode = 1
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
