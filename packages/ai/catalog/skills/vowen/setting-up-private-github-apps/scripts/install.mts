import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { browse, keepTab, openTab, requirePage } from './browse.mts'

const { values } = parseArgs({
  options: {
    repo: { type: 'string' },
    app: { type: 'string' },
    organization: { type: 'boolean' },
    tab: { type: 'string' },
    apply: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
const usage =
  'install.mts --repo OWNER/REPO --app APP_SLUG [--organization] [--tab ID] [--apply]'
if (values.help) {
  console.log(usage)
  process.exit(0)
}
const { repo, app } = values
if (
  !repo ||
  !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo) ||
  !app ||
  !/^[a-z0-9-]+$/i.test(app)
)
  throw new Error(usage)
const owner = repo.split('/')[0]
const start =
  'https://github.com/' +
  (values.organization ? 'organizations/' + owner + '/' : '') +
  'settings/apps/' +
  app +
  '/installations'
const formPath = '/apps/' + app + '/installations/new/permissions'
const tab = values.tab ?? openTab(start)
console.log('Installation tab:', tab)
requirePage(tab, start)
const existing = browse('eval', {
  tab,
  expression: `Array.from(document.links).find(a => /^\\d+$/.test(a.pathname.split('/').pop()) && a.pathname.startsWith(${JSON.stringify('/apps/' + app + '/installations/')}))?.href ?? null`,
})
if (typeof existing === 'string') {
  console.log('Already installed. Review repository access at', existing)
} else {
  const ownerId = execFileSync('gh', ['api', 'users/' + owner, '--jq', '.id'], {
    encoding: 'utf8',
  }).trim()
  if (!/^\d+$/.test(ownerId))
    throw new Error('Expected a numeric GitHub owner ID.')
  const href = browse('eval', {
    tab,
    expression: `Array.from(document.links).find(a => a.pathname === ${JSON.stringify(formPath)} && new URL(a.href).searchParams.get('target_id') === ${JSON.stringify(ownerId)})?.href ?? null`,
  })
  if (typeof href !== 'string')
    throw new Error('No installation link for the requested App owner.')
  const target = new URL(href)
  if (target.origin !== 'https://github.com' || target.pathname !== formPath)
    throw new Error('Unexpected installation link.')
  browse('navigate', { tab, url: href })
  requirePage(tab, href)
  browse('click', {
    tab,
    selector: 'role=radio[name="Only select repositories"]',
  })
  browse('click', { tab, selector: 'role=button[name="Select repositories"]' })
  browse('fill', {
    tab,
    selector: 'role=textbox[name="Search for a repository"]',
    value: repo.split('/')[1],
  })
  if (values.apply) {
    const targetRepo = JSON.parse(
      execFileSync('gh', ['api', 'repos/' + repo], { encoding: 'utf8' }),
    )
    const expectedName = targetRepo.full_name.toLowerCase()
    if (expectedName !== repo.toLowerCase())
      throw Error('Repository identity mismatch.')
    const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const option =
      'role=menuitem[name=/^' + escaped.replaceAll('/', '\\/') + '(?:\\s|$)/i]'
    browse('click', { tab, selector: option })
    const verified = browse('eval', {
      tab,
      expression: `(() => {
      const button = [...document.querySelectorAll('button,input[type=submit]')].find(b=>(b.textContent||b.value||'').trim()==='Install')
      if(!button?.form) return false
      const data=[...new FormData(button.form)]
      const ids=data.filter(([key])=>/repository_ids/.test(key)).map(([,v])=>String(v))
      return ids.length===1 && ids[0]===${JSON.stringify(String(targetRepo.id))} && data.some(([,v])=>v==='selected')
    })()`,
    })
    if (!verified) {
      keepTab(tab)
      throw Error(
        'Review the installation form in tab ' +
          tab +
          ': could not verify the exact selected repository.',
      )
    }
    browse('click', { tab, selector: 'role=button[name="Install"]' })
    browse('wait_for', {
      tab,
      urlRegex:
        '^https://github\\.com/(organizations/[^/]+/)?settings/installations/[0-9]+',
    })
    console.log(
      'Installed:',
      browse('eval', { tab, expression: 'location.href' }),
    )
  } else {
    keepTab(tab)
    console.log(
      'Choose ' +
        repo +
        ' in the filtered list, review the permissions and select Install.',
    )
  }
}
