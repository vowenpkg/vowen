import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
const { values: v } = parseArgs({
  options: {
    repo: { type: 'string' },
    sha: { type: 'string' },
    workflow: { type: 'string', multiple: true },
    'wait-seconds': { type: 'string', default: '0' },
  },
})
if (
  !v.repo ||
  !/^\w[\w.-]*\/[\w.-]+$/.test(v.repo) ||
  !v.sha ||
  !/^[a-f0-9]{7,40}$/i.test(v.sha)
)
  throw new Error('Use --repo OWNER/REPO --sha COMMIT [--workflow NAME ...]')
function gh(...args: string[]) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
}
const sha = gh(
  'api',
  'repos/' + v.repo + '/commits/' + v.sha,
  '--jq',
  '.sha',
).trim()
type Run = {
  id: number
  name: string
  status: string
  conclusion: string | null
  html_url: string
}
const waitSeconds = Number(v['wait-seconds'])
if (!Number.isFinite(waitSeconds) || waitSeconds < 0)
  throw new Error('Expected nonnegative --wait-seconds.')
const deadline = Date.now() + waitSeconds * 1000
let runs: Run[] = [],
  missing: string[] = []
for (;;) {
  const pages: Array<{ workflow_runs: Run[] }> = JSON.parse(
    gh(
      'api',
      '--paginate',
      '--slurp',
      'repos/' + v.repo + '/actions/runs?per_page=100&head_sha=' + sha,
    ),
  )
  runs = pages
    .flatMap(p => p.workflow_runs)
    .filter(r => !v.workflow || v.workflow.includes(r.name))
  missing = v.workflow?.filter(w => !runs.some(r => r.name === w)) ?? []
  if (
    Date.now() >= deadline ||
    (runs.length &&
      !missing.length &&
      runs.every(r => r.status === 'completed'))
  )
    break
  await delay(Math.min(15000, deadline - Date.now()))
}
const receipts = runs.map(r => {
  let matches: string[] = []
  if (r.status === 'completed')
    try {
      const log = gh('run', 'view', String(r.id), '--repo', v.repo!, '--log')
      matches = log
        .split('\n')
        .filter(
          l =>
            !l.includes('[command]') &&
            !l.includes('##[group]Run') &&
            /(?:cache restored from key:|cache hit for:|cache not found for (?:input keys|key):)/i.test(
              l,
            ),
        )
        .map(l => l.trim().slice(0, 500))
    } catch {
      /* Logs may have expired. */
    }
  const warm = matches.some(l =>
      /cache restored from key:|cache hit for:/i.test(l),
    ),
    cold = matches.some(l => /cache not found/i.test(l))
  let runtimeBuild = 'indeterminate'
  const jobs: Array<{
    name: string
    url: string
    conclusion: string
    steps: Array<{ name: string; conclusion: string }>
  }> = JSON.parse(
    gh(
      'run',
      'view',
      String(r.id),
      '--repo',
      v.repo!,
      '--json',
      'jobs',
      '--jq',
      '.jobs',
    ),
  )
  const buildSteps = jobs
    .flatMap(j => j.steps ?? [])
    .filter(s => s.name === 'Build and verify the complete Aiah runtime')
  if (buildSteps.some(s => s.conclusion === 'success')) runtimeBuild = 'rebuilt'
  else if (
    buildSteps.length &&
    buildSteps.every(s => s.conclusion === 'skipped') &&
    matches.some(l => /Cache restored from key: aiah-runtime-/.test(l))
  )
    runtimeBuild = 'restored'
  const failedJobs = jobs
    .filter(j => j.conclusion === 'failure')
    .map(({ name, url }) => ({ name, url }))
  return {
    name: r.name,
    status: r.status,
    conclusion: r.conclusion,
    url: r.html_url,
    failedJobs,
    runtimeBuild,
    cache:
      warm && cold ? 'mixed' : warm ? 'hit' : cold ? 'miss' : 'indeterminate',
    evidence: matches,
  }
})
console.log(JSON.stringify({ sha, missing, runs: receipts }, null, 2))
if (
  !runs.length ||
  missing.length ||
  runs.some(r => r.conclusion !== 'success')
)
  process.exitCode = 1
