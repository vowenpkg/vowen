import assert from 'node:assert/strict'
import test from 'node:test'

import {
  fetchNodeSecurityData,
  mergeAdvisoryFixesIntoIndex,
  parseDistIndex,
  parseReleaseSchedule,
  parseSecurityWgIndex,
  parseVulnerabilityRss,
  parseVulnerabilityRssAdvisories,
} from '../../../../../scripts/update/node/security/advisories.mts'

const SAMPLE_INDEX = JSON.stringify([
  {
    version: 'v27.0.0-alpha.0.4.0',
    date: '2026-12-17',
    lts: false,
    security: false,
  },
  { version: 'v26.15.1', date: '2026-12-17', lts: 'Lithium', security: false },
  { version: 'v26.15.0', date: '2026-12-07', lts: 'Lithium', security: true },
  { version: 'v26.12.0', date: '2026-10-14', lts: false, security: false },
  { version: 'v24.22.1', date: '2026-12-09', lts: 'Krypton', security: true },
  { version: 'v18.20.8', date: '2025-03-27', lts: 'Hydrogen', security: true },
])

const SAMPLE_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <item>
    <title><![CDATA[Node.js 26.15.1 fixes a critical vulnerability in JSON.parse]]></title>
    <link>https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability</link>
    <pubDate>Thu, 17 Dec 2026 00:00:00 GMT</pubDate>
  </item>
  <item>
    <title><![CDATA[Wednesday, December 23, 2026 Security Releases]]></title>
    <link>https://nodejs.org/en/blog/vulnerability/december-23-2026-security-releases</link>
    <pubDate>Wed, 16 Dec 2026 00:00:00 GMT</pubDate>
  </item>
</channel></rss>`

const SAMPLE_SECURITY_WG = JSON.stringify({
  '204': {
    cve: ['CVE-2026-111497'],
    vulnerable: '22.x || 24.x || 26.x',
    patched: '^22.23.4 || ^24.22.1 || ^26.12.1',
    ref: 'https://nodejs.org/en/blog/vulnerability/october-2026-security-releases',
    description: 'Brotli decoder out-of-bounds write',
    severity: 'high',
  },
})

const SAMPLE_SCHEDULE = JSON.stringify({
  v18: {
    start: '2022-04-19',
    lts: '2022-10-25',
    maintenance: '2023-10-18',
    end: '2025-04-30',
  },
  v24: { start: '2024-04-24', lts: '2024-10-29', end: '2027-04-30' },
  v26: { start: '2025-10-15', lts: '2026-10-27', end: '2028-04-30' },
})

test('parseDistIndex groups majors and separates prereleases', () => {
  const index = parseDistIndex(SAMPLE_INDEX)
  assert.equal(index.get(26)?.latestStable?.version, '26.15.1')
  assert.equal(index.get(26)?.latestSecurityStable?.version, '26.15.0')
  assert.equal(index.get(27)?.latestPrerelease?.version, '27.0.0-alpha.0.4.0')
  assert.equal(index.get(24)?.latestSecurityStable?.version, '24.22.1')
  assert.equal(index.get(18)?.latestSecurityStable?.version, '18.20.8')
})

test('parseSecurityWgIndex parses structured patched semver floors and CVEs', () => {
  const advisories = parseSecurityWgIndex(SAMPLE_SECURITY_WG)
  assert.equal(advisories.length, 1)
  assert.deepEqual(advisories[0]?.affectedMajors, [22, 24, 26])
  assert.deepEqual(advisories[0]?.fixedVersions, [
    '22.23.4',
    '24.22.1',
    '26.12.1',
  ])
  assert.deepEqual(advisories[0]?.cves, ['CVE-2026-111497'])
  assert.equal(advisories[0]?.severity, 'high')
})

test('parseVulnerabilityRssAdvisories handles title versions and upcoming dates without fetching markdown', () => {
  const index = parseDistIndex(SAMPLE_INDEX)
  const schedule = parseReleaseSchedule(SAMPLE_SCHEDULE)
  const items = parseVulnerabilityRss(SAMPLE_RSS)
  const advisories = parseVulnerabilityRssAdvisories(
    items,
    index,
    schedule,
    '2026-12-17',
  )

  assert.equal(advisories.length, 2)
  assert.equal(advisories[0]?.status, 'available')
  assert.deepEqual(advisories[0]?.fixedVersions, ['26.15.1'])

  assert.equal(advisories[1]?.status, 'upcoming')
  assert.equal(advisories[1]?.releaseDate, '2026-12-23')
  assert.deepEqual(advisories[1]?.affectedMajors, [24, 26])

  const merged = mergeAdvisoryFixesIntoIndex(index, advisories)
  assert.equal(merged.get(26)?.latestSecurityStable?.version, '26.15.1')
})

test('fetchNodeSecurityData fetches only structured feeds and never fetches .md or blog pages', async () => {
  const requestedUrls: string[] = []
  const data = await fetchNodeSecurityData({
    todayIso: '2026-12-17',
    fetchText: async url => {
      requestedUrls.push(url)
      if (url.includes('index.json') && url.includes('nodejs.org')) {
        return SAMPLE_INDEX
      }
      if (url.includes('security-wg')) {
        return SAMPLE_SECURITY_WG
      }
      if (url.includes('vulnerability.xml')) {
        return SAMPLE_RSS
      }
      if (url.includes('schedule.json')) {
        return SAMPLE_SCHEDULE
      }
      throw new Error(`Unexpected URL fetch: ${url}`)
    },
  })
  assert.equal(requestedUrls.length, 4)
  assert.equal(
    requestedUrls.some(u => u.endsWith('.md') || u.includes('/blog/')),
    false,
  )
  assert.equal(data.index.get(26)?.latestSecurityStable?.version, '26.15.1')
  assert.equal(data.advisories.length, 3)
})
