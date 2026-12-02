import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { browse, openTab, requirePage } from './browse.mts'

const { values } = parseArgs({
  options: {
    app: { type: 'string' },
    organization: { type: 'string' },
    tab: { type: 'string' },
    png: { type: 'string' },
    color: { type: 'string' },
    apply: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
const usage =
  'badge.mts --app APP_SLUG [--organization OWNER] [--tab ID] [--apply --png FILE --color "#rrggbb"]'
if (values.help) {
  console.log(usage)
  process.exit(0)
}
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i
if (
  !values.app ||
  !slug.test(values.app) ||
  (values.organization && !slug.test(values.organization))
)
  throw new Error(usage)
const url =
  'https://github.com/' +
  (values.organization ? 'organizations/' + values.organization + '/' : '') +
  'settings/apps/' +
  values.app
const tab = values.tab ?? openTab(url)
console.log('App settings tab:', tab)
requirePage(tab, url)
const colorInput = '#integration_bgcolor'
const currentColor = () =>
  browse('eval', {
    tab,
    expression: 'document.querySelector("#integration_bgcolor")?.value ?? null',
  })
if (values.apply) {
  if (!values.png || !values.color || !/^#[0-9a-f]{6}$/i.test(values.color))
    throw new Error(usage)
  const png = resolve(values.png)
  const data = readFileSync(png)
  if (
    data.length >= 1_000_000 ||
    data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
  )
    throw new Error('Expected a PNG under 1 MB.')
  browse('upload', { tab, selector: '#upload-app-logo', files: [png] })
  const cropButton = 'role=dialog >> role=button[name="Set new avatar"]'
  browse('wait_for', { tab, selector: cropButton, state: 'visible' })
  browse('click', { tab, selector: cropButton })
  try {
    browse('wait_for', { tab, text: 'Your avatar has been updated' })
  } catch {
    // GitHub can leave the crop dialog open while the upload initializes.
    browse('wait_for', { tab, selector: cropButton, state: 'visible' })
    browse('click', { tab, selector: cropButton })
    browse('wait_for', { tab, text: 'Your avatar has been updated' })
  }
  browse('fill', { tab, selector: colorInput, value: values.color })
  browse('press', { tab, key: 'Tab' })
  browse('wait_for', { tab, text: 'Saved', exact: true })
  for (let attempt = 0; attempt < 6; attempt++) {
    await delay(1000)
    browse('navigate', { tab, url })
    requirePage(tab, url)
    browse('wait_for', { tab, selector: colorInput, state: 'visible' })
    if (String(currentColor()).toLowerCase() === values.color.toLowerCase())
      break
  }
  if (String(currentColor()).toLowerCase() !== values.color.toLowerCase())
    throw new Error('GitHub did not persist the requested badge color.')
}
console.log('Badge background:', currentColor())
