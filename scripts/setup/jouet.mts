#!/usr/bin/env node
// max-file-lines: standalone-installer: dependency-free Jouet bundle downloader, verifier, and installer.
// Install the pinned, repo-scoped Jouet bundle. Node.js 26+; built-ins only.
import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as constructs from '@optique/core/constructs'
import * as primitives from '@optique/core/primitives'
import * as modifiers from '@optique/core/modifiers'
import * as values from '@optique/core/valueparser'
import * as facade from '@optique/core/facade'

import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'

export const scriptMeta: ScriptMeta = {
  describe: 'Install the pinned, repo-scoped Jouet bundle',
  help: 'Usage: node scripts/setup/jouet.mts --agent <claude|codex|copilot|cursor|gemini> [--dry-run] [--json]',
  json: 'native',
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const DESCRIPTOR = path.join(
  REPO,
  'bundles/agent-workflow/jouet/runtime/bundle.json',
)
const VERIFY_MJS = path.join(HERE, 'vendor/packslip-verify.mjs')
const VERIFY = existsSync(VERIFY_MJS)
  ? VERIFY_MJS
  : path.join(HERE, 'vendor/packslip-verify.mts')
const VERIFY_SHA256 =
  '1579081be3ba141addbdafe311d33a12897394af75fdc36dc830b957ac693324'
const HARNESSES = ['claude', 'codex', 'copilot', 'cursor', 'gemini']
const TARGETS = {
  claude: [
    '.claude/settings.json',
    '.claude/skills/jouet-init/SKILL.md',
    '.claude/skills/jouet/SKILL.md',
  ],
  codex: [
    '.codex/hooks.json',
    '.agents/skills/jouet-init/SKILL.md',
    '.agents/skills/jouet/SKILL.md',
  ],
  copilot: [
    '.github/hooks/jouet.json',
    '.agents/skills/jouet-init/SKILL.md',
    '.agents/skills/jouet/SKILL.md',
  ],
  cursor: [
    '.cursor/hooks.json',
    '.agents/skills/jouet-init/SKILL.md',
    '.agents/skills/jouet/SKILL.md',
  ],
  gemini: [
    '.gemini/settings.json',
    '.agents/skills/jouet-init/SKILL.md',
    '.agents/skills/jouet/SKILL.md',
  ],
}
const PATHS = new Set([
  ...Object.values(TARGETS).flat(),
  '.vowen/.gitignore',
  '.vowen/tools.lock.json',
])

const cliFields = {
  agent: modifiers.optional(
    primitives.option('--agent', values.choice(HARNESSES)),
  ),
  root: modifiers.optional(primitives.option('--root', values.string())),
  dryRun: modifiers.withDefault(primitives.flag('--dry-run'), false),
  json: modifiers.withDefault(primitives.flag('--json'), false),
  describe: modifiers.withDefault(primitives.flag('--describe'), false),
}
const helpOption = primitives.flag('-h', '--help')

function fail(message) {
  throw new Error(message)
}
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
function lstatOrNull(file) {
  try {
    return lstatSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}
export function run(file, args, options = {}) {
  const result = spawnSync(file, args, { encoding: 'utf8', ...options })
  if (result.error) fail(`${file}: ${result.error.message}`)
  if (result.status !== 0)
    fail(
      `${file} ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout || '').trim()}`,
    )
  return result.stdout
}
export function platformKey(runtime = {}) {
  const platform = runtime.platform ?? process.platform
  const machine = runtime.arch ?? process.arch
  const arch = { arm64: 'aarch64', x64: 'x86_64' }[machine]
  if (!arch) fail(`Unsupported CPU architecture: ${machine}`)
  if (platform === 'darwin') {
    if (arch === 'x86_64')
      fail('Jouet v0.0.3 does not publish an x86_64 macOS binary.')
    return 'aarch64-apple-darwin'
  }
  if (platform === 'win32') return `${arch}-pc-windows-msvc`
  if (platform === 'linux') {
    const glibcVersionRuntime = Object.hasOwn(runtime, 'glibcVersionRuntime')
      ? runtime.glibcVersionRuntime
      : process.report?.getReport()?.header?.glibcVersionRuntime
    const libc = glibcVersionRuntime ? 'gnu' : 'musl'
    return `${arch}-unknown-linux-${libc}`
  }
  fail(`Unsupported operating system: ${platform}`)
}
export function versionAtLeast(actual, minimum) {
  const left = actual.split('.').map(Number)
  const right = minimum.split('.').map(Number)
  for (
    let index = 0, length = Math.max(left.length, right.length);
    index < length;
    index += 1
  ) {
    const a = left[index] || 0
    const b = right[index] || 0
    if (a !== b) return a > b
  }
  return true
}
export function checkPlatformRequirements(key, descriptor, runtime = {}) {
  const requirements = descriptor.runtimeRequirements?.[key] || {}
  if (requirements.glibcMin) {
    const actual = Object.hasOwn(runtime, 'glibcVersionRuntime')
      ? runtime.glibcVersionRuntime
      : process.report?.getReport()?.header?.glibcVersionRuntime
    if (!actual || !versionAtLeast(actual, requirements.glibcMin))
      fail(
        `Jouet ${key} requires glibc ${requirements.glibcMin} or newer; detected ${actual || 'no glibc runtime'}. Choose a compatible musl/OS build or upgrade glibc.`,
      )
  }
}
export function compareVersions(leftText, rightText) {
  const pattern =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/
  const left = leftText.match(pattern)
  const right = rightText.match(pattern)
  if (!left || !right)
    fail(
      `Unsupported semantic version in Jouet lock: ${leftText} or ${rightText}`,
    )
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(left[index]) - Number(right[index])
    if (difference) return Math.sign(difference)
  }
  if (left[4] === right[4]) return 0
  if (left[4] === undefined) return 1
  if (right[4] === undefined) return -1
  const a = left[4].split('.')
  const b = right[4].split('.')
  for (
    let index = 0, length = Math.max(a.length, b.length);
    index < length;
    index += 1
  ) {
    if (a[index] === undefined) return -1
    if (b[index] === undefined) return 1
    if (a[index] === b[index]) continue
    const aNumber = /^(0|[1-9]\d*)$/.test(a[index])
    const bNumber = /^(0|[1-9]\d*)$/.test(b[index])
    if (aNumber && bNumber)
      return Math.sign(Number(a[index]) - Number(b[index]))
    if (aNumber !== bNumber) return aNumber ? -1 : 1
    return a[index] < b[index] ? -1 : 1
  }
  return 0
}
export function existingTrustState(root, descriptor) {
  const lockPath = safeTarget(root, '.vowen/tools.lock.json')
  if (!existsSync(lockPath))
    return { lock: { schemaVersion: 1, bundles: {} }, hash: null, jouet: {} }
  const lock = readJson(lockPath, 'Vowen tools lock')
  if (
    lock.schemaVersion !== 1 ||
    !lock.bundles ||
    typeof lock.bundles !== 'object'
  )
    fail('Vowen tools lock has an unsupported schema')
  const jouet = lock.bundles['agent-workflow/jouet/repo'] || {}
  if (jouet.version && compareVersions(descriptor.version, jouet.version) < 0)
    fail(
      `Refusing Jouet downgrade from ${jouet.version} to ${descriptor.version}`,
    )
  const policy = descriptor.source.verificationPolicy
  for (const [field, expected] of [
    ['signer', policy.expectedCertificateIdentity],
    ['issuer', policy.expectedIssuer],
    ['project', policy.expectedProject],
  ]) {
    if (jouet[field] && jouet[field] !== expected)
      fail(
        `Refusing Jouet ${field} change from the trusted lock; review and approve a trust migration before setup`,
      )
  }
  return { lock, hash: sha256(readFileSync(lockPath)), jouet }
}
export function safeTarget(root, relative, allowMissing = true) {
  if (
    !PATHS.has(relative) ||
    path.isAbsolute(relative) ||
    relative.split(/[\\/]/).includes('..')
  )
    fail(`Refusing unexpected target path: ${relative}`)
  const target = path.join(root, relative)
  if (!target.startsWith(`${root}${path.sep}`))
    fail(`Target escapes repository: ${relative}`)
  let cursor = root
  for (const part of relative.split('/').slice(0, -1)) {
    cursor = path.join(cursor, part)
    const stat = lstatOrNull(cursor)
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink()))
      fail(`Refusing symlink or non-directory parent: ${cursor}`)
  }
  const stat = lstatOrNull(target)
  if (stat) {
    if (!stat.isFile() || stat.isSymbolicLink())
      fail(`Refusing non-regular target: ${target}`)
  } else if (!allowMissing) fail(`Expected file is missing: ${target}`)
  return target
}
export function safeDirectory(root, relative) {
  let cursor = root
  for (const part of relative.split('/')) {
    cursor = path.join(cursor, part)
    const stat = lstatOrNull(cursor)
    if (stat) {
      if (!stat.isDirectory() || stat.isSymbolicLink())
        fail(`Refusing symlink or non-directory: ${cursor}`)
    } else mkdirSync(cursor)
  }
  return cursor
}
export function safeLocalFile(file) {
  const stat = lstatOrNull(file)
  if (stat && (!stat.isFile() || stat.isSymbolicLink()))
    fail(`Refusing symlink or non-regular file: ${file}`)
}
export function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`${label}: ${error.message}`)
  }
}
export function parseCli(argv) {
  const values = facade.runParserSync(
    constructs.object({
      ...cliFields,
      help: modifiers.withDefault(helpOption, false),
    }),
    'vowen jouet setup',
    argv,
    {
      onError: () => {
        throw new Error(help())
      },
    },
  )
  if (values.help || values.describe)
    return { help: Boolean(values.help), describe: Boolean(values.describe) }
  if (!values.agent) fail(`Choose one --agent: ${HARNESSES.join(', ')}`)
  return {
    agent: values.agent,
    root: path.resolve(values.root || process.cwd()),
    dryRun: values.dryRun,
    json: values.json,
  }
}
function help() {
  return `Usage: node scripts/setup/jouet.mts --agent <${HARNESSES.join('|')}> [--root DIR] [--dry-run] [--json]\n       node scripts/setup/jouet.mts --describe\n\nInstalls Jouet v0.0.3 and its repo-shared hooks for one harness. Requires Node.js 26+, Git, and tar. Global settings are never changed.\n`
}
export function describeSetup() {
  return {
    schemaVersion: 1,
    type: 'command',
    name: 'setup/jouet',
    description:
      'Verify and install the pinned Jouet release and repo-shared hooks for one agent harness.',
    options: ['--agent', '--root', '--dry-run', '--json', '--describe'],
    mutates: true,
    globalEffects: false,
    runtime: 'Node.js 26+, Git, tar',
  }
}
export function validateRoot(root) {
  const realRoot = realpathSync(root)
  const gitRoot = realpathSync(
    run('git', ['rev-parse', '--show-toplevel'], { cwd: realRoot }).trim(),
  )
  if (realRoot !== gitRoot)
    fail(`Run setup at the repository root, or pass --root ${gitRoot}`)
  return realRoot
}
export function plan(root, agent, descriptor, key) {
  const paths = [
    ...new Set([
      ...TARGETS[agent],
      '.vowen/.gitignore',
      '.vowen/tools.lock.json',
    ]),
  ]
  for (const relative of paths) safeTarget(root, relative)
  return {
    schemaVersion: 1,
    type: 'preview',
    command: 'setup/jouet',
    root,
    version: descriptor.version,
    platform: key,
    agent,
    scope: 'repo-shared',
    signature:
      'Packslip keyless signature, exact issuer and certificate identity; Rekor inclusion proof; signed archive digest',
    steps: [
      'Verify pinned Jouet release statement and selected archive',
      'Install Jouet under .vowen/runtime/',
      'Preview and apply shared hooks in isolated staging',
      'Write repo-local hook wrappers and tool lock',
    ],
    targets: paths,
    globalEffects: false,
  }
}
export async function download(url, maxBytes, fetchImpl = fetch) {
  if (new URL(url).protocol !== 'https:')
    fail(`Refusing non-HTTPS download URL: ${url}`)
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(120_000),
      })
      if (new URL(response.url).protocol !== 'https:')
        fail(`Refusing non-HTTPS download redirect: ${response.url}`)
      if (response.status >= 500 && attempt < 2)
        throw new Error(`HTTP ${response.status}`)
      if (!response.ok) fail(`Download failed (${response.status}): ${url}`)
      const contentLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(contentLength) && contentLength > maxBytes)
        fail(`Download exceeds the ${maxBytes}-byte limit: ${url}`)
      const reader = response.body.getReader()
      const chunks = []
      let size = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) {
          await reader.cancel()
          fail(`Download exceeds the ${maxBytes}-byte limit: ${url}`)
        }
        chunks.push(Buffer.from(value))
      }
      return Buffer.concat(chunks, size)
    } catch (error) {
      lastError = error
      if (
        attempt === 2 ||
        error.message.includes('limit') ||
        error.message.includes('non-HTTPS') ||
        error.message.startsWith('Download failed')
      )
        break
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt))
    }
  }
  fail(
    `Download failed after 3 attempts: ${url}: ${lastError?.message || 'unknown error'}`,
  )
}
export function signedStatement(bundlePath, descriptor) {
  const bundle = readJson(bundlePath, 'Packslip bundle')
  const payload = Buffer.from(bundle.dsseEnvelope?.payload || '', 'base64')
  if (!payload.length) fail('Packslip bundle has no DSSE release statement')
  const statement = JSON.parse(payload.toString('utf8'))
  const policy = descriptor.source.verificationPolicy
  const source = statement.predicate?.source
  if (
    statement.predicateType !== policy.expectedPredicateType ||
    statement.predicate?.project !== policy.expectedProject ||
    statement.predicate?.version !== policy.expectedVersion ||
    source?.repo !== policy.expectedSourceRepo ||
    source?.tag !== policy.expectedSourceTag ||
    source?.commit !== policy.expectedSourceCommit
  )
    fail(
      'Signed release statement does not match the pinned Jouet source, tag, commit, or version',
    )
  const subjects = new Map(
    (statement.subject || []).map(subject => [
      subject.name,
      subject.digest?.sha256,
    ]),
  )
  const expected = Object.values(descriptor.artifacts).map(item => [
    path.basename(new URL(item.url).pathname),
    item.sha256,
  ])
  for (const [name, digest] of expected)
    if (subjects.get(name) !== digest)
      fail(`Signed release subject mismatch: ${name}`)
  const signedArchives = new Set(
    (statement.predicate?.artifacts || []).map(item => item.name),
  )
  for (const [name] of expected)
    if (!signedArchives.has(name))
      fail(`Signed release predicate omits archive: ${name}`)
  for (const [key, artifact] of Object.entries(descriptor.artifacts)) {
    const name = path.basename(new URL(artifact.url).pathname)
    const signed = statement.predicate.artifacts.find(
      item => item.name === name,
    )
    if (
      signed.url !== artifact.url ||
      signed.format !== artifact.format ||
      JSON.stringify(signed.bin) !== JSON.stringify(artifact.binaries)
    )
      fail(
        `Signed artifact metadata does not match the runtime descriptor: ${name}`,
      )
    const requirements = descriptor.runtimeRequirements?.[key] || {}
    const signedRequirements = signed.requires || {}
    const expectedLibraries = [...(requirements.libraries || [])].toSorted()
    const signedLibraries = [...(signedRequirements.libs || [])].toSorted()
    if (
      JSON.stringify(expectedLibraries) !== JSON.stringify(signedLibraries) ||
      (requirements.glibcMin || undefined) !==
        (signedRequirements.glibc_min || undefined)
    )
      fail(
        `Signed host requirements do not match the runtime descriptor: ${name}`,
      )
  }
  return statement
}
export function assertVerifierPin(bytes, expectedHash = VERIFY_SHA256) {
  const verifierHash = sha256(bytes)
  if (verifierHash !== expectedHash)
    fail('Vendored Packslip verifier hash does not match the reviewed pin')
  return verifierHash
}
export function assertArchiveMembers(archive, format, staging, binaryNames) {
  const verbose = run(
    'tar',
    format === 'tar.gz' ? ['-tvzf', archive] : ['-tvf', archive],
  )
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
  const names = verbose.map(line => {
    if (!line.startsWith('-'))
      fail(`Archive contains a non-regular member: ${line}`)
    return line.trim().split(/\s+/).at(-1)
  })
  const expected = new Set([...binaryNames, 'LICENSE', 'NOTICE'])
  if (
    names.length !== expected.size ||
    new Set(names).size !== names.length ||
    names.some(name => !expected.has(name))
  )
    fail(`Unexpected archive members: ${names.join(', ')}`)
  mkdirSync(staging, { recursive: true })
  run(
    'tar',
    format === 'tar.gz'
      ? [
          '-xzf',
          archive,
          '-C',
          staging,
          '--no-same-owner',
          '--no-same-permissions',
        ]
      : ['-xf', archive, '-C', staging],
  )
  for (const name of expected) {
    const file = path.join(staging, name)
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink())
      fail(`Archive member is not a regular file: ${name}`)
  }
}
export function installWrapper(root, platform, runtime) {
  const bin = safeDirectory(root, '.vowen/bin')
  if (platform === 'win32') {
    const wrapper = path.join(bin, 'jouet.cmd')
    safeLocalFile(wrapper)
    writeFileSync(
      wrapper,
      `@echo off\r\n"%~dp0\\..\\runtime\\tools\\jouet\\${path.basename(path.dirname(runtime))}\\${path.basename(path.dirname(path.dirname(runtime)))}\\jouet.exe" %*\r\n`,
    )
  } else {
    const wrapper = path.join(bin, 'jouet')
    safeLocalFile(wrapper)
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexec "$(dirname "$0")/../runtime/tools/jouet/${path.basename(path.dirname(runtime))}/${path.basename(path.dirname(path.dirname(runtime)))}/jouet" "$@"\n`,
    )
    chmodSync(wrapper, 0o755)
  }
}
export function normalizeVowenHookCommands(value) {
  if (Array.isArray(value))
    return value.map(item => normalizeVowenHookCommands(item))
  if (!value || typeof value !== 'object') return value
  for (const [key, child] of Object.entries(value)) {
    if (['command', 'bash'].includes(key) && typeof child === 'string') {
      const match = child.match(
        /exec "\$root\/\.vowen\/bin\/jouet" hook ([a-z-]+) ([a-z-]+)/,
      )
      if (match) {
        const fallback = child.includes('echo {}')
          ? 'command -v jouet >/dev/null 2>&1 || { echo {}; exit 0; };'
          : 'command -v jouet >/dev/null 2>&1 || exit 0;'
        value[key] =
          `sh -c '${fallback} exec jouet hook ${match[1]} ${match[2]}'`
      }
    } else if (
      ['commandWindows', 'powershell'].includes(key) &&
      typeof child === 'string'
    ) {
      const match = child.match(/jouet\.cmd'\) hook ([a-z-]+) ([a-z-]+)/)
      if (match) {
        const fallback = child.includes("else { '{}' }") ? " else { '{}' }" : ''
        value[key] =
          `if (Get-Command jouet -ErrorAction Ignore) { jouet hook ${match[1]} ${match[2]} }${fallback}`
      }
    } else value[key] = normalizeVowenHookCommands(child)
  }
  return value
}
export function rewriteHookCommands(value) {
  if (Array.isArray(value)) return value.map(item => rewriteHookCommands(item))
  if (!value || typeof value !== 'object') return value
  for (const [key, child] of Object.entries(value)) {
    if (['command', 'bash'].includes(key) && typeof child === 'string') {
      const match = child.match(
        /command -v jouet[\s\S]*?exec jouet hook ([a-z-]+) ([a-z-]+)/,
      )
      if (match) {
        const fallback = child.includes('echo {}')
          ? ' || { echo {}; exit 0; }'
          : ' || exit 0'
        value[key] =
          `sh -c 'root=$(git rev-parse --show-toplevel 2>/dev/null)${fallback}; test -x "$root/.vowen/bin/jouet"${fallback}; exec "$root/.vowen/bin/jouet" hook ${match[1]} ${match[2]}'`
      }
    } else if (
      ['commandWindows', 'powershell'].includes(key) &&
      typeof child === 'string'
    ) {
      const match = child.match(/jouet hook ([a-z-]+) ([a-z-]+)/)
      if (match) {
        const fallback = child.includes("'{}'") ? " else { '{}' }" : ''
        value[key] =
          `$root = git rev-parse --show-toplevel 2>$null; if ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $root '.vowen\\bin\\jouet.cmd'))) { & (Join-Path $root '.vowen\\bin\\jouet.cmd') hook ${match[1]} ${match[2]} }${fallback}`
      }
    } else value[key] = rewriteHookCommands(child)
  }
  return value
}
export function atomicWrite(root, relative, bytes, expectedBefore) {
  const target = safeTarget(root, relative)
  const before = existsSync(target) ? sha256(readFileSync(target)) : null
  if (before !== expectedBefore)
    fail(`Target changed during setup; refusing to overwrite: ${relative}`)
  mkdirSync(path.dirname(target), { recursive: true })
  safeTarget(root, relative)
  const temporary = `${target}.vowen-${process.pid}-${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 })
  const current = safeTarget(root, relative)
  const currentHash = existsSync(current) ? sha256(readFileSync(current)) : null
  if (currentHash !== expectedBefore) {
    rmSync(temporary, { force: true })
    fail(`Target changed during setup; refusing to overwrite: ${relative}`)
  }
  renameSync(temporary, target)
}
export async function main(argv = process.argv.slice(2), dependencies = {}) {
  if (process.versions.node.split('.')[0] < 26)
    fail('Node.js 26 or newer is required')
  const write = dependencies.write || (text => process.stdout.write(text))
  const options = parseCli(argv)
  if (options.help) {
    write(help())
    return
  }
  if (options.describe) {
    write(`${JSON.stringify(describeSetup(), null, 2)}\n`)
    return
  }
  const root = dependencies.root || validateRoot(options.root)
  const descriptor =
    dependencies.descriptor || readJson(DESCRIPTOR, 'Jouet runtime descriptor')
  const key = dependencies.key || platformKey()
  checkPlatformRequirements(key, descriptor)
  const trustState = existingTrustState(root, descriptor)
  const artifact = descriptor.artifacts[key]
  if (!artifact) fail(`No pinned Jouet artifact for ${key}`)
  const setupPlan = plan(root, options.agent, descriptor, key)
  if (options.dryRun) {
    write(
      options.json
        ? `${JSON.stringify(setupPlan, null, 2)}\n`
        : `Plan: install Jouet ${descriptor.version} for ${options.agent} (${key})\n${setupPlan.targets.map(target => `  ${target}`).join('\n')}\nNo files changed.\n`,
    )
    return
  }

  const verifierHash = assertVerifierPin(readFileSync(VERIFY))
  const cache = path.join(root, '.vowen/cache/jouet', descriptor.version)
  const runtimeDir = path.join(
    root,
    '.vowen/runtime/tools/jouet',
    descriptor.version,
    key,
  )
  safeDirectory(root, `.vowen/cache/jouet/${descriptor.version}`)
  safeDirectory(root, `.vowen/runtime/tools/jouet/${descriptor.version}/${key}`)
  const work = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-'))
  try {
    const archiveName = path.basename(new URL(artifact.url).pathname)
    const archive = path.join(cache, archiveName)
    safeLocalFile(archive)
    const signatureFile = path.join(work, 'packslip.sigstore.json')
    const fetchBytes = dependencies.download || download
    const signatureBytes = await fetchBytes(
      descriptor.source.signatureBundle,
      2 * 1024 * 1024,
    )
    writeFileSync(signatureFile, signatureBytes)
    const statement = dependencies.signedStatement
      ? dependencies.signedStatement(signatureFile, descriptor)
      : signedStatement(signatureFile, descriptor)
    const signedArtifact = statement.predicate.artifacts.find(
      item => item.name === archiveName,
    )
    if (!signedArtifact?.size)
      fail(`Signed release does not specify an asset size: ${archiveName}`)
    if (
      !existsSync(archive) ||
      sha256(readFileSync(archive)) !== artifact.sha256
    ) {
      const temporary = `${archive}.download-${process.pid}`
      safeLocalFile(temporary)
      writeFileSync(
        temporary,
        await fetchBytes(artifact.url, signedArtifact.size),
        { flag: 'wx', mode: 0o600 },
      )
      renameSync(temporary, archive)
    }
    if (sha256(readFileSync(archive)) !== artifact.sha256)
      fail('Downloaded archive SHA-256 does not match the pinned descriptor')
    const policy = descriptor.source.verificationPolicy
    const execute = dependencies.run || run
    if (dependencies.verifyArtifact) {
      dependencies.verifyArtifact({
        signatureFile,
        archive,
        descriptor,
        policy,
      })
    } else
      execute(process.execPath, [
        VERIFY,
        signatureFile,
        '--issuer',
        policy.expectedIssuer,
        '--identity',
        policy.expectedCertificateIdentity,
        '--project',
        policy.expectedProject,
        '--tag',
        policy.expectedSourceTag,
        '--artifact',
        archive,
      ])
    const extractDir = path.join(work, 'unpacked')
    const binaries = artifact.binaries
    assertArchiveMembers(archive, artifact.format, extractDir, binaries)
    const stagedJouet = path.join(
      extractDir,
      process.platform === 'win32' ? 'jouet.exe' : 'jouet',
    )
    const probe = execute(stagedJouet, ['--version']).trim()
    if (probe !== `jouet ${descriptor.version}`)
      fail(`Downloaded Jouet binary reported unexpected version: ${probe}`)
    mkdirSync(runtimeDir, { recursive: true })
    for (const binary of binaries) {
      const target = path.join(runtimeDir, binary)
      const temporary = `${target}.tmp-${process.pid}`
      safeLocalFile(target)
      writeFileSync(temporary, readFileSync(path.join(extractDir, binary)), {
        flag: 'wx',
        mode: 0o700,
      })
      chmodSync(temporary, 0o755)
      renameSync(temporary, target)
    }
    for (const license of ['LICENSE', 'NOTICE']) {
      const target = path.join(runtimeDir, license)
      safeLocalFile(target)
      copyFileSync(path.join(extractDir, license), target)
    }
    const jouetPath = path.join(
      runtimeDir,
      process.platform === 'win32' ? 'jouet.exe' : 'jouet',
    )
    installWrapper(root, process.platform, jouetPath)

    const stageRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-stage-'))
    try {
      const canonicalStageRoot = realpathSync(stageRoot)
      execute('git', ['init', '--quiet', stageRoot], { cwd: os.tmpdir() })
      for (const relative of TARGETS[options.agent]) {
        const source = safeTarget(root, relative)
        if (existsSync(source)) {
          const destination = safeTarget(stageRoot, relative)
          mkdirSync(path.dirname(destination), { recursive: true })
          if (relative.endsWith('.json')) {
            const content = JSON.parse(readFileSync(source, 'utf8'))
            const normalized = normalizeVowenHookCommands(content)
            writeFileSync(
              destination,
              `${JSON.stringify(normalized, null, 2)}\n`,
            )
          } else copyFileSync(source, destination)
        }
      }
      const previewText = execute(
        jouetPath,
        ['setup', options.agent, '--shared', '--dry-run', '--json'],
        { cwd: stageRoot },
      )
      const preview = JSON.parse(previewText)
      if (!Array.isArray(preview.files))
        fail('Jouet preview did not return a files list')
      for (const item of preview.files) {
        if (!['create', 'update', 'keep', 'unchanged'].includes(item.action))
          fail(`Unsupported Jouet setup action: ${item.action}`)
      }
      const paths = preview.files.map(item =>
        path
          .relative(canonicalStageRoot, path.resolve(item.path))
          .replaceAll(path.sep, '/'),
      )
      if (new Set(paths).size !== paths.length)
        fail('Jouet preview contains duplicate paths')
      for (const relative of paths)
        if (!PATHS.has(relative) || !TARGETS[options.agent].includes(relative))
          fail(
            `Jouet preview includes a path outside its repo allowlist: ${relative}`,
          )
      const before = new Map(
        paths.map(relative => {
          const target = safeTarget(root, relative)
          return [
            relative,
            existsSync(target) ? sha256(readFileSync(target)) : null,
          ]
        }),
      )
      execute(jouetPath, ['setup', options.agent, '--shared', '--json'], {
        cwd: stageRoot,
      })
      const applied = JSON.parse(
        execute(
          jouetPath,
          ['setup', options.agent, '--shared', '--dry-run', '--json'],
          { cwd: stageRoot },
        ),
      )
      if (!Array.isArray(applied.files))
        fail('Jouet post-setup preview did not return a files list')
      for (const item of applied.files) {
        if (!['create', 'update', 'keep', 'unchanged'].includes(item.action))
          fail(`Unsupported post-setup Jouet action: ${item.action}`)
        const relative = path
          .relative(canonicalStageRoot, path.resolve(item.path))
          .replaceAll(path.sep, '/')
        if (!paths.includes(relative))
          fail(`Jouet changed an unpreviewed path: ${relative}`)
        const stagedFile = safeTarget(stageRoot, relative, false)
        const content = readFileSync(stagedFile)
        if (relative.endsWith('.json')) {
          const data = rewriteHookCommands(JSON.parse(content.toString('utf8')))
          atomicWrite(
            root,
            relative,
            Buffer.from(`${JSON.stringify(data, null, 2)}\n`),
            before.get(relative),
          )
        } else atomicWrite(root, relative, content, before.get(relative))
      }
    } finally {
      rmSync(stageRoot, { recursive: true, force: true })
    }

    const gitignorePath = safeTarget(root, '.vowen/.gitignore')
    const oldGitignore = existsSync(gitignorePath)
      ? readFileSync(gitignorePath, 'utf8')
      : ''
    const requiredIgnores = ['/bin/', '/runtime/', '/cache/']
    const missingIgnores = requiredIgnores.filter(
      line => !oldGitignore.split(/\r?\n/).includes(line),
    )
    if (missingIgnores.length) {
      const separator = oldGitignore && !oldGitignore.endsWith('\n') ? '\n' : ''
      const updated = `${oldGitignore}${separator}${missingIgnores.join('\n')}\n`
      atomicWrite(
        root,
        '.vowen/.gitignore',
        Buffer.from(updated),
        oldGitignore ? sha256(Buffer.from(oldGitignore)) : null,
      )
    }
    const lockPath = safeTarget(root, '.vowen/tools.lock.json')
    const agents = [
      ...new Set([...(trustState.jouet.agents || []), options.agent]),
    ].toSorted()
    const lock = {
      schemaVersion: 1,
      bundles: {
        ...(trustState.lock.bundles || {}),
        'agent-workflow/jouet/repo': {
          version: descriptor.version,
          artifacts: Object.fromEntries(
            Object.entries(descriptor.artifacts).map(([platformKey, item]) => [
              platformKey,
              item.sha256,
            ]),
          ),
          signatureBundleSha256: sha256(signatureBytes),
          packslipVerifierSha256: verifierHash,
          issuer: descriptor.source.verificationPolicy.expectedIssuer,
          signer:
            descriptor.source.verificationPolicy.expectedCertificateIdentity,
          project: descriptor.source.verificationPolicy.expectedProject,
          sourceTag: descriptor.source.verificationPolicy.expectedSourceTag,
          predicateType: statement.predicateType,
          sourceCommit:
            descriptor.source.verificationPolicy.expectedSourceCommit,
          agents,
        },
      },
    }
    atomicWrite(
      root,
      '.vowen/tools.lock.json',
      Buffer.from(`${JSON.stringify(lock, null, 2)}\n`),
      trustState.hash,
    )
    const result = {
      status: 'installed',
      version: descriptor.version,
      platform: key,
      agent: options.agent,
      scope: 'repo-shared',
      verified: true,
      targets: setupPlan.targets,
      globalEffects: false,
    }
    write(
      options.json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Installed Jouet ${descriptor.version} for ${options.agent}; release signature verified.\nHooks are repo-shared and use .vowen/bin/jouet. Global settings were not changed.\n`,
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch(error => {
    process.stderr.write(`Jouet setup paused: ${error.message}\n`)
    process.exitCode = 1
  })
}
