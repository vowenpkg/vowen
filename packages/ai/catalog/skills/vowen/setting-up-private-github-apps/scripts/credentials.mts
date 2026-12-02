import { execFileSync } from 'node:child_process'
import { sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
const { values: v } = parseArgs({
  options: {
    repo: { type: 'string' },
    role: { type: 'string' },
    app: { type: 'string' },
    id: { type: 'string' },
    pem: { type: 'string' },
    prefix: { type: 'string' },
    apply: { type: 'boolean' },
  },
})
if (
  !v.repo ||
  !/^[-\w.]+\/[-\w.]+$/.test(v.repo) ||
  !['pr', 'release'].includes(v.role ?? '') ||
  !v.app ||
  !v.id ||
  !/^\d+$/.test(v.id) ||
  !v.pem ||
  !v.prefix ||
  !/^[A-Z][A-Z0-9_]*$/.test(v.prefix)
)
  throw Error(
    'Use --repo OWNER/REPO --role pr|release --app SLUG --id ID --pem FILE --prefix ENV_PREFIX [--apply]',
  )
const pem = readFileSync(v.pem)
const encode = (obj: unknown) =>
  Buffer.from(JSON.stringify(obj)).toString('base64url')
const now = Math.floor(Date.now() / 1000)
const data =
  encode({ alg: 'RS256', typ: 'JWT' }) +
  '.' +
  encode({ iat: now - 60, exp: now + 300, iss: v.id })
const jwt =
  data + '.' + sign('RSA-SHA256', Buffer.from(data), pem).toString('base64url')
async function api(path: string, token = jwt, method = 'GET') {
  const r = await fetch('https://api.github.com' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'User-Agent': 'vowen-app-setup',
    },
    signal: AbortSignal.timeout(20000),
  })
  if (!r.ok) throw Error(method + ' ' + path + ' returned HTTP ' + r.status)
  return r.status === 204 ? undefined : r.json()
}
const app = await api('/app')
if (
  app.slug !== v.app ||
  String(app.id) !== v.id ||
  app.owner.login.toLowerCase() !== v.repo.split('/')[0].toLowerCase()
)
  throw Error('Key, App or owner mismatch.')
const installation = await api('/repos/' + v.repo + '/installation')
const t = await api(
  '/app/installations/' + installation.id + '/access_tokens',
  jwt,
  'POST',
)
try {
  const repos = await api('/installation/repositories', t.token)
  if (
    installation.repository_selection !== 'selected' ||
    repos.total_count !== 1 ||
    repos.repositories[0].full_name.toLowerCase() !== v.repo.toLowerCase()
  )
    throw Error('Expected exactly the requested repository.')
  const permissions = t.permissions
  const expected = new Map([
    ['contents', 'write'],
    ['metadata', 'read'],
    ...(v.role === 'pr'
      ? [['pull_requests', 'write'] as [string, string]]
      : []),
  ] as [string, string][])
  if (
    Object.keys(permissions).length !== expected.size ||
    [...expected].some(([k, val]) => permissions[k] !== val)
  )
    throw Error('Installation permissions differ from the requested role.')
  console.log('Verified', app.slug, installation.id, v.repo, permissions)
} finally {
  await api('/installation/token', t.token, 'DELETE')
}
if (v.apply) {
  const base = v.prefix + '_' + v.role!.toUpperCase() + '_BOT'
  execFileSync(
    'gh',
    ['secret', 'set', base + '_PRIVATE_KEY', '--repo', v.repo],
    { input: pem },
  )
  execFileSync('gh', [
    'variable',
    'set',
    base + '_APP_ID',
    '--repo',
    v.repo,
    '--body',
    v.id,
  ])
  console.log('Configured repository credentials for', app.slug)
}
