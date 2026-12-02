import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

import { browse, keepTab, openTab, requirePage } from './browse.mts'

const { values } = parseArgs({
  options: {
    browse: { type: 'boolean' },
    tab: { type: 'string' },
    session: { type: 'string' },
    cdp: { type: 'string' },
    name: { type: 'string' },
    repo: { type: 'string' },
    role: { type: 'string' },
    organization: { type: 'boolean' },
    open: { type: 'boolean' },
    submit: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
const usage =
  'register.mts [--repo OWNER/REPO --role pr|release] [--organization] [--name APP_NAME] [--browse [--tab ID] | --session SESSION] [--cdp ENDPOINT] [--open | --submit]'
if (values.help) {
  console.log(usage)
  process.exit(0)
}
let { repo, role, organization, name } = values
const interactive = !!process.stdin.isTTY && (!repo || !role)
if (interactive) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  })
  try {
    repo ??= (await prompt.question('GitHub repository (OWNER/REPO): ')).trim()
    role ??= (await prompt.question('Bot role (pr/release): '))
      .trim()
      .toLowerCase()
    if (organization === undefined) {
      const type = (
        await prompt.question('Owner type (personal/organization) [personal]: ')
      )
        .trim()
        .toLowerCase()
      if (!['', 'personal', 'organization'].includes(type))
        throw new Error('Expected personal or organization.')
      organization = type === 'organization'
    }
  } finally {
    prompt.close()
  }
}
if (
  !repo ||
  !/^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[\w.-]+$/i.test(repo) ||
  (role !== 'pr' && role !== 'release') ||
  (values.open && values.submit)
) {
  throw new Error(usage)
}
const owner = repo.split('/')[0]
name ??= `@${owner}/${role}-bot`
if (!name.trim() || name.length > 34)
  throw new Error('Use --name to supply an App name of 1–34 characters.')
const settings = organization
  ? `https://github.com/organizations/${owner}/settings/apps`
  : 'https://github.com/settings/apps'
const form = new URL(settings + '/new')
form.search = new URLSearchParams({
  name,
  url: 'https://github.com/' + repo,
  public: 'false',
  webhook_active: 'false',
  contents: 'write',
  ...(role === 'pr' ? { pull_requests: 'write' } : {}),
}).toString()

const tabLabel = 'register-' + owner.toLowerCase() + '-' + role
const existingSession = values.session ?? process.env.AGENT_BROWSER_SESSION
const session = existingSession ?? 'vowen-' + tabLabel
function browser(...args: string[]): string {
  const command = ['--session', session, ...args]
  return execFileSync('agent-browser', command, { encoding: 'utf8' }).trim()
}

if (
  (values.browse && (values.session || values.cdp)) ||
  (values.tab && !values.browse)
)
  throw new Error(usage)
if (values.browse && values.open) {
  const tab = openTab(form.href)
  keepTab(tab)
  console.log(
    `Review the registration in Chrome tab ${tab}. Complete any sign-in there. To submit, use --browse --tab ${tab} --submit with the same repository and role.`,
  )
} else if (values.browse && values.submit) {
  const tab = values.tab
  if (!tab) throw new Error('Pass the --tab ID printed by --open.')
  requirePage(tab, form.href)
  browse('click', { tab, selector: 'role=button[name="Create GitHub App"]' })
  browse('wait_for', { tab, text: 'App ID:' })
  console.log(browse('eval', { tab, expression: 'location.href' }))
} else if (values.submit) {
  browser('tab', tabLabel)
  if (browser('get', 'url') !== form.href) {
    throw new Error(
      'Open and review the registration form for this owner and role before submitting.',
    )
  }
  browser(
    'find',
    'role',
    'button',
    'click',
    '--name',
    'Create GitHub App',
    '--exact',
  )
  const registered = settings + '/*'
  console.log('Submitted the form. Checking GitHub for the registered App.')
  browser('wait', '--url', registered)
  browser('wait', '--text', 'App ID:')
  console.log(browser('get', 'url'))
  browser('tab', 'close', tabLabel)
  if (!existingSession) {
    const info = JSON.parse(browser('session', 'info', '--json')).data
    if (
      info.active &&
      info.session === session &&
      Number.isSafeInteger(info.pid) &&
      info.pid > 1
    )
      process.kill(info.pid, 'SIGTERM')
  }
} else if (values.open) {
  if (values.cdp) {
    browser('connect', values.cdp)
  } else if (
    !values.session &&
    !process.env.AGENT_BROWSER_SESSION &&
    !process.env.AGENT_BROWSER_CDP
  ) {
    browser('--auto-connect', 'get', 'url')
  }
  try {
    browser('tab', tabLabel)
  } catch {
    browser('tab', 'new', '--label', tabLabel)
  }
  browser('open', form.href)
  if (browser('get', 'url') !== form.href) {
    console.log(
      'In the browser, complete GitHub sign-in or verification using your password manager or passkey. Continue when the registration form appears.',
    )
  }
  console.log(
    'Review the owner, App name, private visibility, disabled webhook and repository permissions in GitHub.',
  )
} else {
  console.log(form.href)
}
