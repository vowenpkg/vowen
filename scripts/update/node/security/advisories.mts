/**
 * @file Fetch and parse structured Node.js release metadata (`dist/index.json`),
 *   Security WG vulnerability JSON (`nodejs/security-wg`), release EOL
 *   schedules (`Release/main/schedule.json`), and RSS feed titles
 *   (`vulnerability.xml`) without fetching or sniffing prose documents.
 */

import { compareNodeSemver, parseNodeSemver } from './state.mts'

import type {
  MajorLineIndex,
  NodeReleaseEntry,
  NodeScheduleEntry,
  NodeSecurityAdvisory,
  NodeSecurityData,
} from './state.mts'

export const NODE_DIST_INDEX_URL = 'https://nodejs.org/dist/index.json'
export const NODE_SECURITY_WG_INDEX_URL =
  'https://raw.githubusercontent.com/nodejs/security-wg/main/vuln/core/index.json'
export const NODE_VULNERABILITY_FEED_URL =
  'https://nodejs.org/en/feed/vulnerability.xml'
export const NODE_RELEASE_SCHEDULE_URL =
  'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json'

export type FetchText = (url: string) => Promise<string>

export interface RssItem {
  readonly title: string
  readonly link: string
  readonly pubDate: string
  readonly slug: string
}

const MONTHS: Readonly<Record<string, string>> = Object.freeze({
  january: '01',
  february: '02',
  march: '03',
  april: '04',
  may: '05',
  june: '06',
  july: '07',
  august: '08',
  september: '09',
  october: '10',
  november: '11',
  december: '12',
})

async function defaultFetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { 'user-agent': 'vowen-node-security-bot/1.0' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`)
  }
  return await response.text()
}

export function parseDistIndex(
  rawJson: string,
): ReadonlyMap<number, MajorLineIndex> {
  const parsed: unknown = JSON.parse(rawJson)
  if (!Array.isArray(parsed)) {
    throw new Error('Expected nodejs.org/dist/index.json to be an array.')
  }
  const byMajor = new Map<number, NodeReleaseEntry[]>()
  for (const item of parsed) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const rawVersion = Reflect.get(item, 'version')
    if (typeof rawVersion !== 'string') {
      continue
    }
    const semver = parseNodeSemver(rawVersion)
    if (!semver) {
      continue
    }
    const version = rawVersion.startsWith('v')
      ? rawVersion.slice(1)
      : rawVersion
    const entry: NodeReleaseEntry = {
      version,
      major: semver.major,
      date:
        typeof Reflect.get(item, 'date') === 'string'
          ? String(Reflect.get(item, 'date'))
          : '',
      lts:
        typeof Reflect.get(item, 'lts') === 'string'
          ? String(Reflect.get(item, 'lts'))
          : false,
      security: Reflect.get(item, 'security') === true,
      prerelease: semver.prerelease.length > 0,
    }
    const list = byMajor.get(semver.major) ?? []
    list.push(entry)
    byMajor.set(semver.major, list)
  }

  const index = new Map<number, MajorLineIndex>()
  for (const [major, list] of byMajor) {
    const sorted = list.toSorted((a, b) =>
      compareNodeSemver(b.version, a.version),
    )
    index.set(major, {
      major,
      latestStable: sorted.find(e => !e.prerelease),
      latestSecurityStable: sorted.find(e => !e.prerelease && e.security),
      latestPrerelease: sorted.find(e => e.prerelease),
      latestSecurityPrerelease: sorted.find(e => e.prerelease && e.security),
      allVersions: sorted,
    })
  }
  return index
}

export function parseReleaseSchedule(
  rawJson: string,
): ReadonlyMap<number, NodeScheduleEntry> {
  const parsed: unknown = JSON.parse(rawJson)
  const schedule = new Map<number, NodeScheduleEntry>()
  if (!parsed || typeof parsed !== 'object') {
    return schedule
  }
  for (const [key, value] of Object.entries(parsed)) {
    const majorMatch = /^v?(\d+)$/u.exec(key)
    if (!majorMatch || !value || typeof value !== 'object') {
      continue
    }
    const major = Number(majorMatch[1])
    const str = (field: string): string | undefined => {
      const raw = Reflect.get(value, field)
      return typeof raw === 'string' && raw.length > 0 ? raw : undefined
    }
    schedule.set(major, {
      major,
      start: str('start'),
      lts: str('lts'),
      maintenance: str('maintenance'),
      end: str('end'),
    })
  }
  return schedule
}

function parseSecurityWgEntry(id: string, value: object): NodeSecurityAdvisory {
  const patchedRaw = Reflect.get(value, 'patched')
  const vulnerableRaw = Reflect.get(value, 'vulnerable')
  const cveRaw = Reflect.get(value, 'cve')
  const refRaw = Reflect.get(value, 'ref')
  const sevRaw = Reflect.get(value, 'severity')
  const descRaw = Reflect.get(value, 'description')

  const fixedVersions = new Set<string>()
  if (typeof patchedRaw === 'string') {
    for (const m of patchedRaw.matchAll(
      /\^?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gu,
    )) {
      if (m[1]) {
        fixedVersions.add(m[1])
      }
    }
  }
  const majors = new Set<number>()
  if (typeof vulnerableRaw === 'string') {
    for (const m of vulnerableRaw.matchAll(/\b(\d+)\.x\b/gu)) {
      majors.add(Number(m[1]))
    }
  }
  for (const v of fixedVersions) {
    const sv = parseNodeSemver(v)
    if (sv) {
      majors.add(sv.major)
    }
  }
  const cves = Array.isArray(cveRaw)
    ? cveRaw.filter((c): c is string => typeof c === 'string').toSorted()
    : []
  const link = typeof refRaw === 'string' ? refRaw : ''
  const slugMatch = /\/([^/?#]+?)(?:\.html)?\/?$/u.exec(link)
  return {
    slug: `security-wg-${id}`,
    title:
      typeof descRaw === 'string' && descRaw
        ? descRaw
        : `Node.js Security WG #${id}`,
    link:
      link ||
      `https://github.com/nodejs/security-wg/blob/main/vuln/core/${id}.json`,
    pubDate: '',
    status: 'available',
    releaseDate: slugMatch?.[1],
    affectedMajors: [...majors].toSorted((a, b) => a - b),
    fixedVersions: [...fixedVersions].toSorted(compareNodeSemver),
    cves,
    severity: typeof sevRaw === 'string' ? sevRaw.toLowerCase() : undefined,
  }
}

export function parseSecurityWgIndex(rawJson: string): NodeSecurityAdvisory[] {
  const parsed: unknown = JSON.parse(rawJson)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return []
  }
  const advisories: NodeSecurityAdvisory[] = []
  for (const [id, value] of Object.entries(parsed)) {
    if (value && typeof value === 'object') {
      advisories.push(parseSecurityWgEntry(id, value))
    }
  }
  return advisories
}

function extractXmlTag(block: string, tag: string): string {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(
    block,
  )
  if (!match?.[1]) {
    return ''
  }
  return match[1].replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/u, '$1').trim()
}

export function parseVulnerabilityRss(xml: string): RssItem[] {
  const items: RssItem[] = []
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/giu
  let match: RegExpExecArray | null
  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1] ?? ''
    const title = extractXmlTag(block, 'title')
    const link = extractXmlTag(block, 'link')
    const pubDate = extractXmlTag(block, 'pubDate')
    const slugMatch = /\/([^/?#]+?)(?:\.html)?\/?$/u.exec(link)
    const slug = slugMatch?.[1] ?? ''
    if (title && link && slug) {
      items.push({ title, link, pubDate, slug })
    }
  }
  return items
}

function parseTitleDate(title: string): string | undefined {
  const match =
    /(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/iu.exec(
      title,
    )
  if (!match) {
    return undefined
  }
  const month = MONTHS[match[1]!.toLowerCase()]
  if (!month) {
    return undefined
  }
  return `${match[3]}-${month}-${match[2]!.padStart(2, '0')}`
}

function activeNonEolMajors(
  index: ReadonlyMap<number, MajorLineIndex>,
  schedule: ReadonlyMap<number, NodeScheduleEntry>,
  todayIso: string,
): number[] {
  const majors = new Set<number>()
  for (const [major, entry] of schedule) {
    if (
      (!entry.start || entry.start <= todayIso) &&
      (!entry.end || entry.end > todayIso)
    ) {
      majors.add(major)
    }
  }
  if (majors.size === 0) {
    for (const major of index.keys()) {
      majors.add(major)
    }
  }
  return [...majors].toSorted((a, b) => a - b)
}

function hasReleaseOnDate(
  index: ReadonlyMap<number, MajorLineIndex>,
  dateIso: string,
): boolean {
  for (const line of index.values()) {
    if (line.allVersions.some(v => v.date === dateIso && v.security)) {
      return true
    }
  }
  return false
}

export function parseVulnerabilityRssAdvisories(
  rssItems: readonly RssItem[],
  index: ReadonlyMap<number, MajorLineIndex>,
  schedule: ReadonlyMap<number, NodeScheduleEntry>,
  todayIso: string,
): NodeSecurityAdvisory[] {
  const activeMajors = activeNonEolMajors(index, schedule, todayIso)
  const advisories: NodeSecurityAdvisory[] = []
  for (const item of rssItems) {
    const versionMatch =
      /\bNode\.js\s+v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/u.exec(item.title)
    if (versionMatch?.[1]) {
      const sv = parseNodeSemver(versionMatch[1])
      if (sv) {
        advisories.push({
          slug: item.slug,
          title: item.title,
          link: item.link,
          pubDate: item.pubDate,
          status: 'available',
          releaseDate: undefined,
          affectedMajors: [sv.major],
          fixedVersions: [versionMatch[1]],
          cves: [],
          severity: undefined,
        })
      }
      continue
    }

    const titleDate = parseTitleDate(item.title)
    if (
      titleDate &&
      (titleDate > todayIso ||
        (titleDate === todayIso && !hasReleaseOnDate(index, titleDate)))
    ) {
      advisories.push({
        slug: item.slug,
        title: item.title,
        link: item.link,
        pubDate: item.pubDate,
        status: 'upcoming',
        releaseDate: titleDate,
        affectedMajors: activeMajors,
        fixedVersions: [],
        cves: [],
        severity: undefined,
      })
    }
  }
  return advisories
}

export function mergeAdvisoryFixesIntoIndex(
  index: ReadonlyMap<number, MajorLineIndex>,
  advisories: readonly NodeSecurityAdvisory[],
): ReadonlyMap<number, MajorLineIndex> {
  const merged = new Map<number, MajorLineIndex>(index)
  for (const advisory of advisories) {
    if (advisory.status !== 'available') {
      continue
    }
    for (const fixed of advisory.fixedVersions) {
      const semver = parseNodeSemver(fixed)
      if (!semver) {
        continue
      }
      const line = merged.get(semver.major)
      if (!line) {
        continue
      }
      const matching = line.allVersions.find(v => v.version === fixed)
      if (!matching) {
        continue
      }
      if (matching.prerelease) {
        if (
          !line.latestSecurityPrerelease ||
          compareNodeSemver(
            matching.version,
            line.latestSecurityPrerelease.version,
          ) > 0
        ) {
          merged.set(semver.major, {
            ...line,
            latestSecurityPrerelease: { ...matching, security: true },
          })
        }
      } else if (
        !line.latestSecurityStable ||
        compareNodeSemver(matching.version, line.latestSecurityStable.version) >
          0
      ) {
        merged.set(semver.major, {
          ...line,
          latestSecurityStable: { ...matching, security: true },
        })
      }
    }
  }
  return merged
}

export async function fetchNodeSecurityData(
  options: {
    readonly fetchText?: FetchText | undefined
    readonly todayIso?: string | undefined
    readonly maxAdvisories?: number | undefined
  } = {},
): Promise<NodeSecurityData> {
  const fetchText = options.fetchText ?? defaultFetchText
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10)
  const maxAdvisories = options.maxAdvisories ?? 8

  const [distRaw, secWgRaw, feedRaw, scheduleRaw] = await Promise.all([
    fetchText(NODE_DIST_INDEX_URL),
    fetchText(NODE_SECURITY_WG_INDEX_URL).catch(() => '{}'),
    fetchText(NODE_VULNERABILITY_FEED_URL).catch(() => ''),
    fetchText(NODE_RELEASE_SCHEDULE_URL).catch(() => '{}'),
  ])

  const baseIndex = parseDistIndex(distRaw)
  const schedule = parseReleaseSchedule(scheduleRaw)
  const rssItems = parseVulnerabilityRss(feedRaw).slice(0, maxAdvisories)
  const rssAdvisories = parseVulnerabilityRssAdvisories(
    rssItems,
    baseIndex,
    schedule,
    todayIso,
  )
  const wgAdvisories = parseSecurityWgIndex(secWgRaw).slice(-20)
  const combined = [...rssAdvisories, ...wgAdvisories].toSorted((a, b) => {
    const dateCmp = (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '')
    return dateCmp !== 0 ? dateCmp : a.slug.localeCompare(b.slug)
  })

  return {
    index: mergeAdvisoryFixesIntoIndex(baseIndex, combined),
    advisories: combined,
    schedule,
  }
}
