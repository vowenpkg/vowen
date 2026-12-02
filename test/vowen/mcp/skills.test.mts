import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { SKILLS_GET_METHOD } from '@modelcontextprotocol/server/ext/skills'
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { SOURCE } from '../../../src/vowen/catalog.mts'
import { handler } from '../../../src/vowen/mcp/server.mts'
import {
  loadMcpSkills,
  skillFiles,
  skillsHandler,
} from '../../../src/vowen/mcp/skills.mts'

function temporaryDirectory(t: test.TestContext) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-skills-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('only the audited, explicit MCP skill opt-in is published', async () => {
  const skills = await loadMcpSkills()
  assert.deepEqual(
    skills.map(({ entry }) => entry.frontmatter.name),
    ['mcp-guidance', 'writing-disclosures'],
  )
  for (const { entry } of skills) {
    assert.equal(entry.frontmatter.metadata.internal, 'false')
    assert.equal(entry.frontmatter.metadata['mcp-expose'], 'true')
  }
  assert.ok(
    skills[0].entry.resources.some(resource =>
      resource.uri.endsWith('/references/mcp-extensions-checklist.md'),
    ),
  )
  const disclosures = skills[1]
  assert.equal(disclosures.entry.resources[0].uri, disclosures.entry.uri)
  assert.match(disclosures.entry.resources[0].digest, /^sha256:[a-f0-9]{64}$/)
  assert.equal(
    disclosures.entry.resources[0].size,
    Buffer.byteLength(
      readFileSync(
        path.join(
          SOURCE,
          'packages/ai/catalog/skills/vowen/writing-disclosures/SKILL.md',
        ),
      ),
    ),
  )
})

test('MCP skill inventory rejects symlinks and requires explicit string opt-in', async t => {
  const root = temporaryDirectory(t)
  mkdirSync(path.join(root, 'writing-disclosures'))
  writeFileSync(
    path.join(root, 'writing-disclosures/SKILL.md'),
    '---\nname: writing-disclosures\ndescription: test\nmetadata:\n  internal: "false"\n  mcp-expose: "true"\n---\nbody\n',
  )
  const outside = path.join(root, 'outside.md')
  writeFileSync(outside, 'outside')
  symlinkSync(outside, path.join(root, 'writing-disclosures/reference.md'))
  await assert.rejects(
    loadMcpSkills({ root, slugs: ['writing-disclosures'] }),
    /symlink/,
  )
  rmSync(path.join(root, 'writing-disclosures/reference.md'))
  writeFileSync(
    path.join(root, 'writing-disclosures/SKILL.md'),
    '---\nname: writing-disclosures\ndescription: test\nmetadata:\n  internal: "false"\n---\nbody\n',
  )
  await assert.rejects(
    loadMcpSkills({ root, slugs: ['writing-disclosures'] }),
    /explicit public opt-in/,
  )
})

test('MCP skill inventory rejects a symlinked root and a directory without SKILL.md', async t => {
  const root = temporaryDirectory(t)
  const target = temporaryDirectory(t)
  symlinkSync(target, path.join(root, 'linked-root'))
  await assert.rejects(
    loadMcpSkills({ root: path.join(root, 'linked-root') }),
    /root cannot be a symlink/,
  )
  mkdirSync(path.join(root, 'writing-disclosures'))
  await assert.rejects(
    loadMcpSkills({ root, slugs: ['writing-disclosures'] }),
    /has no SKILL.md/,
  )
})

test('MCP skill inventory rejects symlinked directories and special files', async t => {
  const root = temporaryDirectory(t)
  const outside = temporaryDirectory(t)
  symlinkSync(outside, path.join(root, 'writing-disclosures'))
  await assert.rejects(
    loadMcpSkills({ root, slugs: ['writing-disclosures'] }),
    /regular directory/,
  )
  rmSync(path.join(root, 'writing-disclosures'))

  const skill = path.join(root, 'writing-disclosures')
  mkdirSync(skill)
  writeFileSync(
    path.join(skill, 'SKILL.md'),
    '---\nname: writing-disclosures\ndescription: test\nmetadata:\n  internal: "false"\n  mcp-expose: "true"\n---\nbody\n',
  )
  const socketPath = path.join(skill, 'z-special')
  const server = net.createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, resolve)
  })
  t.after(() => server.close())
  await assert.rejects(
    loadMcpSkills({ root, slugs: ['writing-disclosures'] }),
    /special file/,
  )
})

test('MCP skill reader rejects a realpath escape after directory checks', t => {
  const root = temporaryDirectory(t)
  mkdirSync(path.join(root, 'writing-disclosures'))
  writeFileSync(
    path.join(root, 'writing-disclosures/SKILL.md'),
    '---\nname: writing-disclosures\ndescription: test\nmetadata:\n  internal: "false"\n  mcp-expose: "true"\n---\nbody\n',
  )
  const canonicalRoot = realpathSync(root)
  assert.throws(
    () =>
      skillFiles(root, 'writing-disclosures', {
        realpath: candidate =>
          candidate === root
            ? canonicalRoot
            : path.join(canonicalRoot, '..', 'outside'),
      }),
    /path escapes catalog/,
  )
})

test('MCP skill reads support files only when they are in the published manifest', async t => {
  const root = temporaryDirectory(t)
  mkdirSync(path.join(root, 'writing-disclosures'))
  writeFileSync(
    path.join(root, 'writing-disclosures/SKILL.md'),
    '---\nname: writing-disclosures\ndescription: test\nmetadata:\n  internal: "false"\n  mcp-expose: "true"\n---\nbody\n',
  )
  writeFileSync(
    path.join(root, 'writing-disclosures/reference.md'),
    '# Guide\n',
  )
  writeFileSync(
    path.join(root, 'writing-disclosures/opaque.bin'),
    Buffer.from([0xff, 0xfe, 0x00]),
  )
  for (const [name, content] of [
    ['data.json', '{}\n'],
    ['image.svg', '<svg/>\n'],
    ['config.yaml', 'name: test\n'],
    ['config.yml', 'name: test\n'],
  ]) {
    writeFileSync(path.join(root, 'writing-disclosures', name), content)
  }
  mkdirSync(path.join(root, 'writing-disclosures/references'))
  writeFileSync(
    path.join(root, 'writing-disclosures/references/extra.md'),
    'Nested resource.\n',
  )
  const [skill] = await loadMcpSkills({ root, slugs: ['writing-disclosures'] })
  assert.equal(skill.entry.resources.length, 8)
  const handle = skillsHandler([skill])
  const guideUri = skill.entry.resources.find(resource =>
    resource.uri.endsWith('/reference.md'),
  ).uri
  assert.equal(
    handle('resources/read', { uri: guideUri }).contents[0].text,
    '# Guide\n',
  )
  assert.equal(handle('resources/read', { uri: `${guideUri}.bak` }), null)
  const binaryUri = skill.entry.resources.find(resource =>
    resource.uri.endsWith('/opaque.bin'),
  ).uri
  assert.deepEqual(handle('resources/read', { uri: binaryUri }).contents[0], {
    uri: binaryUri,
    mimeType: 'application/octet-stream',
    blob: Buffer.from([0xff, 0xfe, 0x00]).toString('base64'),
  })
  for (const [name, mimeType] of [
    ['data.json', 'application/json'],
    ['image.svg', 'image/svg+xml'],
    ['config.yaml', 'application/yaml'],
    ['config.yml', 'application/yaml'],
  ]) {
    const uri = skill.entry.resources.find(resource =>
      resource.uri.endsWith(`/${name}`),
    ).uri
    assert.equal(
      handle('resources/read', { uri }).contents[0].mimeType,
      mimeType,
    )
  }
  assert.equal(handle('unsupported/method', {}), undefined)
  assert.equal(
    handle('resources/read', {
      uri: skill.entry.resources.find(resource =>
        resource.uri.endsWith('/references/extra.md'),
      ).uri,
    }).contents[0].text,
    'Nested resource.\n',
  )
})

test('MCP skill methods expose a bounded, digest-backed manifest and reject unknown URIs', async () => {
  const skills = await loadMcpSkills()
  const handle = handler(
    {
      call() {
        throw new Error('unexpected tool call')
      },
    },
    { skills },
  )
  const discovery = await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'server/discover',
  })
  assert.ok(discovery.result.capabilities.resources)
  assert.ok(
    discovery.result.capabilities.extensions['io.modelcontextprotocol/skills'],
  )

  const stateless = {
    _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
  }
  const listing = await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'skills/list',
    params: stateless,
  })
  assert.equal(listing.result.ttlMs, 300_000)
  assert.equal(listing.result.cacheScope, 'public')
  assert.equal(listing.result.skills.length, 2)
  const uri = listing.result.skills[1].uri
  const fetched = await handle({
    jsonrpc: '2.0',
    id: 5,
    method: 'skills/get',
    params: { uri, ...stateless },
  })
  assert.equal(fetched.result.skill.uri, uri)
  assert.equal(
    skillsHandler(skills)(SKILLS_GET_METHOD, { uri: 'skill://vowen/missing' }),
    null,
  )
  const read = await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'resources/read',
    params: { uri, ...stateless },
  })
  assert.match(read.result.contents[0].text, /No sentence without a receipt/)
  assert.equal(read.result.contents[0].uri, uri)
  assert.equal(
    (
      await handle({
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/read',
        params: { uri: 'skill://vowen/other/SKILL.md', ...stateless },
      })
    ).error.code,
    -32_602,
  )
})

test('official MCP SkillsClient verifies the packaged server manifest and file read', async t => {
  const client = new Client(
    { name: 'vowen-skills-test', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      path.join(SOURCE, 'dist/bin/vowen-mcp.cjs'),
      '--home',
      temporaryDirectory(t),
    ],
    cwd: SOURCE,
    stderr: 'pipe',
  })
  t.after(async () => {
    await client.close().catch(() => {})
  })
  await client.connect(transport)
  const skills = new SkillsClient(client)
  assert.equal(skills.supported, true)
  assert.ok(
    (await client.listTools()).tools.some(
      tool => tool.name === 'discover_assets',
    ),
  )
  const { skills: entries, ttlMs, cacheScope } = await skills.list()
  assert.equal(ttlMs, 300_000)
  assert.equal(cacheScope, 'public')
  assert.equal(entries.length, 2)
  const disclosures = entries.find(
    entry => entry.frontmatter.name === 'writing-disclosures',
  )
  assert.ok(disclosures)
  const file = await skills.read(disclosures)
  assert.equal(file.verified, true)
  assert.match(
    file.text,
    /Dual-use packages must publish through 2FA-enforced paths/,
  )
  await assert.rejects(
    skills.read(disclosures, 'not-listed.md'),
    /listed|resource/i,
  )
})
