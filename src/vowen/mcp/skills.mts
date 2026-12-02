import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import {
  SKILLS_GET_METHOD,
  SKILLS_LIST_METHOD,
  skillEntry,
} from '@modelcontextprotocol/server/ext/skills'
import { SOURCE } from '../catalog.mts'

export const MCP_SKILL_CACHE = Object.freeze({
  ttlMs: 300_000,
  cacheScope: 'public',
})

const CURATED_SKILLS = Object.freeze(['mcp-guidance', 'writing-disclosures'])
const SKILLS_ROOT = path.join(SOURCE, 'packages/ai/catalog/skills/vowen')

export function skillFiles(root, slug, { realpath = realpathSync } = {}) {
  const directory = path.join(root, slug)
  const rootPath = realpath(root)
  const directoryInfo = lstatSync(directory)
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    throw new Error(`MCP skill must be a regular directory: ${slug}`)
  }
  const files = {}
  function visit(relativeDirectory) {
    const current = path.join(directory, relativeDirectory)
    for (const name of readdirSync(current).toSorted()) {
      const relative = path.posix.join(relativeDirectory, name)
      const candidate = path.join(directory, relative)
      const info = lstatSync(candidate)
      if (info.isSymbolicLink()) {
        throw new Error(`MCP skill contains a symlink: ${slug}/${relative}`)
      }
      if (info.isDirectory()) {
        visit(relative)
        continue
      }
      if (!info.isFile()) {
        throw new Error(
          `MCP skill contains a special file: ${slug}/${relative}`,
        )
      }
      const realFile = realpath(candidate)
      if (!realFile.startsWith(`${rootPath}${path.sep}`)) {
        throw new Error(`MCP skill path escapes catalog: ${slug}/${relative}`)
      }
      files[relative] = readFileSync(realFile)
    }
  }
  visit('')
  if (!Object.hasOwn(files, 'SKILL.md')) {
    throw new Error(`MCP skill has no SKILL.md: ${slug}`)
  }
  return files
}

export async function loadMcpSkills({
  root = SKILLS_ROOT,
  slugs = CURATED_SKILLS,
} = {}) {
  if (lstatSync(root).isSymbolicLink()) {
    throw new Error('MCP skills root cannot be a symlink')
  }
  const skills = []
  for (const slug of slugs) {
    const fileContents = skillFiles(root, slug)
    const entry = await skillEntry(`vowen/${slug}`, fileContents)
    if (
      entry.frontmatter?.metadata?.internal !== 'false' ||
      entry.frontmatter?.metadata?.['mcp-expose'] !== 'true'
    ) {
      throw new Error(`MCP skill lacks explicit public opt-in: ${slug}`)
    }
    skills.push({
      entry,
      files: new Map(
        entry.resources.map(resource => [
          resource.uri,
          fileContents[
            decodeURIComponent(
              resource.uri.slice(`skill://vowen/${slug}/`.length),
            )
          ],
        ]),
      ),
    })
  }
  return skills
}

export function skillsCapability() {
  return {
    resources: {},
    extensions: { 'io.modelcontextprotocol/skills': {} },
  }
}

export function skillsHandler(skills) {
  const bySkillUri = new Map(skills.map(item => [item.entry.uri, item]))
  const byResourceUri = new Map(
    skills.flatMap(item =>
      item.entry.resources.map(resource => [resource.uri, item]),
    ),
  )
  return function handleSkillRequest(method, params = {}) {
    if (method === SKILLS_LIST_METHOD) {
      return {
        skills: skills.map(({ entry }) => entry),
        ...MCP_SKILL_CACHE,
      }
    }
    if (method === SKILLS_GET_METHOD) {
      const item = bySkillUri.get(params.uri)
      return item ? { skill: item.entry, ...MCP_SKILL_CACHE } : null
    }
    if (method === 'resources/read') {
      const item = byResourceUri.get(params.uri)
      const bytes = item?.files.get(params.uri)
      if (!bytes) {
        return null
      }
      const extension = path.extname(new URL(params.uri).pathname).toLowerCase()
      const mimeType =
        extension === '.md'
          ? 'text/markdown'
          : extension === '.json'
            ? 'application/json'
            : extension === '.svg'
              ? 'image/svg+xml'
              : extension === '.yaml' || extension === '.yml'
                ? 'application/yaml'
                : 'application/octet-stream'
      const buffer = Buffer.from(bytes)
      let text
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      } catch {
        // Non-UTF-8 binary asset falls back to base64 blob encoding below.
      }
      return {
        contents: [
          {
            uri: params.uri,
            mimeType,
            ...(text === undefined
              ? { blob: buffer.toString('base64') }
              : { text }),
          },
        ],
      }
    }
    return undefined
  }
}
