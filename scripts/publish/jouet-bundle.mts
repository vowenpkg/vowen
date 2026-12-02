#!/usr/bin/env node
// max-file-lines: cli-orchestrator: cohesive Jouet OCI bundle builder, verifier, and publisher.
// Verify upstream Jouet v0.0.3 and publish a content-addressed OCI bundle.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { open } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'

export const scriptMeta: ScriptMeta = {
  describe:
    'Verify upstream Jouet v0.0.3 and publish a content-addressed OCI bundle',
  help: 'Usage: node scripts/publish/jouet-bundle.mts [--dry-run] [--output DIR] [--push] [--repository ghcr.io/OWNER/PACKAGE] [--json]',
  json: 'native',
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(SCRIPT_DIR, '../..')
const DESCRIPTORS = path.join(REPO, 'bundles/agent-workflow/jouet')
const RUNTIME_FILE = path.join(DESCRIPTORS, 'runtime/bundle.json')
const VERIFY = path.join(REPO, 'scripts/setup/vendor/packslip-verify.mts')
const VERIFY_SHA256 =
  '1579081be3ba141addbdafe311d33a12897394af75fdc36dc830b957ac693324'
const OCI_ARTIFACT_TYPE = 'application/vnd.vowen.bundle.v1+json'
const CLI_OPTIONS = {
  repository: { type: 'string' as const, default: 'ghcr.io/vowenpkg/vowen' },
  output: { type: 'string' as const },
  'dry-run': { type: 'boolean' as const, default: false },
  push: { type: 'boolean' as const, default: false },
  json: { type: 'boolean' as const, default: false },
  describe: { type: 'boolean' as const, default: false },
  help: { type: 'boolean' as const, short: 'h', default: false },
}

function fail(message) {
  throw new Error(message)
}
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}
export function assertVerifierPin(bytes, expectedHash = VERIFY_SHA256) {
  const verifierHash = sha256(bytes)
  if (verifierHash !== expectedHash)
    fail('Vendored Packslip verifier hash does not match its reviewed pin')
  return verifierHash
}
export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`${file}: ${error.message}`)
  }
}
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.error) fail(`${command}: ${result.error.message}`)
  if (result.status !== 0)
    fail(
      `${command} ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout || '').trim()}`,
    )
  return result.stdout
}
export function parseCli(argv) {
  let values
  try {
    ;({ values } = parseArgs({
      args: argv,
      options: CLI_OPTIONS,
      strict: true,
      allowPositionals: false,
    }))
  } catch {
    throw new Error(help())
  }
  if (values.help || values.describe)
    return { help: values.help, describe: values.describe }
  if (
    !/^ghcr\.io\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/i.test(
      values.repository,
    )
  )
    fail('Repository must be a GHCR name such as ghcr.io/owner/package')
  return {
    repository: values.repository,
    output: values.output && path.resolve(values.output),
    dryRun: values['dry-run'],
    push: values.push,
    json: values.json,
  }
}
export function help() {
  return `Usage: node scripts/publish/jouet-bundle.mts [--dry-run] [--output DIR] [--push] [--repository ghcr.io/OWNER/PACKAGE] [--json]\n\nVerifies all Jouet v0.0.3 platform archives and builds a content-addressed OCI bundle. --push publishes it with ORAS using your existing GHCR login.\n`
}
export function describe() {
  return {
    schemaVersion: 1,
    type: 'command',
    name: 'publish/jouet-bundle',
    description:
      'Verify all pinned Jouet release assets, build an OCI bundle, and optionally push it to GHCR.',
    options: [
      '--dry-run',
      '--output',
      '--push',
      '--repository',
      '--json',
      '--describe',
    ],
    mutates: true,
    network: true,
    pushRequiresExplicitFlag: true,
    runtime: 'Node.js 26+; ORAS 1.3+ only for --push',
  }
}
export async function fetchBytes(url, maxBytes) {
  if (new URL(url).protocol !== 'https:') fail(`Refusing non-HTTPS URL: ${url}`)
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(120_000),
      })
      if (new URL(response.url).protocol !== 'https:')
        fail(`Refusing non-HTTPS redirect: ${response.url}`)
      if (response.status >= 500 && attempt < 2)
        throw new Error(`HTTP ${response.status}`)
      if (!response.ok) fail(`Download failed (${response.status}): ${url}`)
      const contentLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(contentLength) && contentLength > maxBytes)
        fail(`Download exceeds ${maxBytes} bytes: ${url}`)
      const reader = response.body.getReader()
      const chunks = []
      let size = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) {
          await reader.cancel()
          fail(`Download exceeds ${maxBytes} bytes: ${url}`)
        }
        chunks.push(Buffer.from(value))
      }
      return Buffer.concat(chunks, size)
    } catch (error) {
      lastError = error
      if (
        attempt === 2 ||
        /exceeds|non-HTTPS|Download failed/.test(error.message)
      )
        break
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt))
    }
  }
  fail(
    `Download failed after 3 attempts: ${url}: ${lastError?.message || 'unknown error'}`,
  )
}
export function safeOutputFile(output, relative) {
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..'))
    fail(`Unsafe bundle output path: ${relative}`)
  const target = path.join(output, relative)
  if (!target.startsWith(`${output}${path.sep}`))
    fail(`Bundle output path escapes its directory: ${relative}`)
  let parent = output
  for (const part of path
    .dirname(relative)
    .split(path.sep)
    .filter(part => part && part !== '.')) {
    parent = path.join(parent, part)
    if (!existsSync(parent)) continue
    const stat = lstatSync(parent)
    if (!stat.isDirectory() || stat.isSymbolicLink())
      fail(`Refusing symlink or non-directory in bundle output: ${parent}`)
  }
  if (existsSync(target)) {
    const stat = lstatSync(target)
    if (!stat.isFile() || stat.isSymbolicLink())
      fail(`Refusing symlink or non-regular bundle file: ${target}`)
  }
  return target
}
export async function downloadAsset(url, destination, maxBytes, expectedHash) {
  const output = path.dirname(destination)
  const relative = path.basename(destination)
  safeOutputFile(output, relative)
  if (existsSync(destination)) {
    if (
      statSync(destination).size === maxBytes &&
      sha256(readFileSync(destination)) === expectedHash
    )
      return
    fail(`Existing bundle output does not match its pin: ${relative}`)
  }
  const partial = `${destination}.part`
  safeOutputFile(output, `${relative}.part`)
  let lastError
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const offset = existsSync(partial) ? statSync(partial).size : 0
      if (offset > maxBytes)
        fail(`Partial download exceeds signed size: ${relative}`)
      if (offset === maxBytes) {
        if (sha256(readFileSync(partial)) === expectedHash) {
          renameSync(partial, destination)
          return
        }
        rmSync(partial, { force: true })
        throw new Error(
          'complete partial did not match the pinned digest; downloading again',
        )
      }
      const headers = offset ? { range: `bytes=${offset}-` } : {}
      const response = await fetch(url, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(120_000),
      })
      if (new URL(response.url).protocol !== 'https:')
        fail(`Refusing non-HTTPS redirect: ${response.url}`)
      if (response.status === 416) {
        rmSync(partial, { force: true })
        throw new Error('server rejected resume range; restarting asset')
      }
      if (response.status >= 500 && attempt < 4)
        throw new Error(`HTTP ${response.status}`)
      if (!response.ok && response.status !== 206)
        fail(`Download failed (${response.status}): ${url}`)
      let start = offset
      let append = Boolean(offset)
      if (offset && response.status === 200) {
        start = 0
        append = false
      } else if (response.status === 206) {
        const range = response.headers
          .get('content-range')
          ?.match(/^bytes (\d+)-(\d+)\/(\d+)$/)
        if (
          !range ||
          Number(range[1]) !== offset ||
          Number(range[3]) !== maxBytes
        )
          fail(`Invalid range response while resuming ${relative}`)
      }
      const contentLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(contentLength) && contentLength > maxBytes - start)
        fail(`Download exceeds signed size: ${relative}`)
      const handle = await open(partial, append ? 'a' : 'w', 0o600)
      try {
        for await (const chunk of response.body) {
          const currentSize = statSync(partial).size
          if (currentSize + chunk.byteLength > maxBytes)
            fail(`Download exceeds signed size: ${relative}`)
          await handle.write(chunk)
        }
      } finally {
        await handle.close()
      }
      const receivedSize = statSync(partial).size
      if (receivedSize !== maxBytes)
        throw new Error(
          `truncated response (${receivedSize}/${maxBytes} bytes)`,
        )
      if (sha256(readFileSync(partial)) !== expectedHash)
        fail(`Downloaded asset SHA-256 mismatch: ${relative}`)
      renameSync(partial, destination)
      return
    } catch (error) {
      lastError = error
      if (
        attempt === 4 ||
        /non-HTTPS|exceeds signed size|Invalid range|SHA-256 mismatch|Download failed \(4/.test(
          error.message,
        )
      )
        break
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt))
    }
  }
  fail(
    `Download paused after 5 attempts: ${relative}: ${lastError?.message || 'unknown error'}`,
  )
}
export function verifyBundle(bundlePath, runtime, execute = run) {
  const policy = runtime.source.verificationPolicy
  if (runtime.version !== policy.expectedVersion)
    fail(
      'Runtime descriptor version does not match its pinned verification policy',
    )
  execute(process.execPath, [
    VERIFY,
    bundlePath,
    '--issuer',
    policy.expectedIssuer,
    '--identity',
    policy.expectedCertificateIdentity,
    '--project',
    policy.expectedProject,
    '--tag',
    policy.expectedSourceTag,
  ])
  const bundle = readJson(bundlePath)
  const statement = JSON.parse(
    Buffer.from(bundle.dsseEnvelope?.payload || '', 'base64').toString('utf8'),
  )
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
      'Verified statement does not match the pinned Jouet project, tag, commit, or version',
    )
  const subjects = new Map(
    (statement.subject || []).map(subject => [
      subject.name,
      subject.digest?.sha256,
    ]),
  )
  const predicateArtifacts = new Map(
    (statement.predicate?.artifacts || []).map(item => [item.name, item]),
  )
  for (const [key, artifact] of Object.entries(runtime.artifacts).toSorted(
    ([left], [right]) => left.localeCompare(right),
  )) {
    const name = path.basename(new URL(artifact.url).pathname)
    const signed = predicateArtifacts.get(name)
    if (subjects.get(name) !== artifact.sha256)
      fail(`Signed subject digest mismatch: ${name}`)
    if (
      !signed ||
      signed.url !== artifact.url ||
      signed.format !== artifact.format ||
      JSON.stringify(signed.bin) !== JSON.stringify(artifact.binaries)
    )
      fail(`Signed artifact metadata mismatch: ${key}`)
    const requirements = runtime.runtimeRequirements?.[key] || {}
    const signedRequirements = signed.requires || {}
    if (
      JSON.stringify([...(requirements.libraries || [])].toSorted()) !==
        JSON.stringify([...(signedRequirements.libs || [])].toSorted()) ||
      (requirements.glibcMin || undefined) !==
        (signedRequirements.glibc_min || undefined)
    )
      fail(`Signed host requirements mismatch: ${key}`)
  }
  return { statement, predicateArtifacts }
}
export function mediaType(file) {
  if (file.endsWith('.tar.gz'))
    return 'application/vnd.vowen.jouet.archive.v1+gzip'
  if (file.endsWith('.zip')) return 'application/vnd.vowen.jouet.archive.v1+zip'
  if (file.endsWith('.json')) return 'application/json'
  if (file.endsWith('.mjs')) return 'text/javascript'
  if (file.endsWith('.md')) return 'text/markdown'
  return 'text/plain'
}
export function checkOras(execute = run) {
  const versionText = execute('oras', ['version'])
  const match = versionText.match(/Version:\s*v?(\d+)\.(\d+)\.(\d+)/i)
  if (
    !match ||
    Number(match[1]) < 1 ||
    (Number(match[1]) === 1 && Number(match[2]) < 3)
  )
    fail(
      `ORAS 1.3.0 or newer is required for publishing; found ${versionText.trim()}`,
    )
}
export function pushWithOras(
  repository,
  tag,
  manifestHash,
  files,
  output,
  execute = run,
) {
  checkOras(execute)
  const args = [
    'push',
    '--artifact-type',
    OCI_ARTIFACT_TYPE,
    '--annotation',
    `org.opencontainers.image.version=0.0.3`,
    '--annotation',
    `org.opencontainers.image.source=https://github.com/vowenpkg/vowen`,
    '--annotation',
    'org.opencontainers.image.title=Vowen Jouet bundle',
    '--format',
    'json',
    `${repository}:${tag}`,
  ]
  for (const file of files)
    args.push(
      `${path.relative(output, file).replaceAll(path.sep, '/')}:${mediaType(file)}`,
    )
  const result = JSON.parse(execute('oras', args, { cwd: output }))
  const digest = result.digest || result.reference?.split('@')[1]
  if (!digest || !digest.startsWith('sha256:'))
    fail('ORAS did not return the published OCI manifest digest')
  return {
    digest,
    reference: `${repository}@${digest}`,
    tag,
    contentIndexSha256: manifestHash,
  }
}
export async function main(argv = process.argv.slice(2), dependencies = {}) {
  const options = parseCli(argv)
  const write = dependencies.write ?? (value => process.stdout.write(value))
  if (options.help) {
    write(help())
    return
  }
  if (options.describe) {
    write(`${JSON.stringify(describe(), null, 2)}\n`)
    return
  }
  const runtime = dependencies.runtime ?? readJson(RUNTIME_FILE)
  if (options.dryRun) {
    const plan = {
      schemaVersion: 1,
      type: 'preview',
      command: 'publish/jouet-bundle',
      source: runtime.source.release,
      version: runtime.version,
      repository: options.repository,
      push: options.push,
      assets: Object.entries(runtime.artifacts)
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([platform, item]) => ({
          platform,
          file: path.basename(new URL(item.url).pathname),
          sha256: item.sha256,
        })),
      steps: [
        'Verify the signed release statement',
        'Download and verify all seven platform archives',
        'Assemble the OCI bundle',
        ...(options.push ? ['Push the content-addressed bundle to GHCR'] : []),
      ],
    }
    write(
      options.json
        ? `${JSON.stringify(plan, null, 2)}\n`
        : `Plan: verify Jouet ${runtime.version} and assemble ${plan.assets.length} platform archives.\nRepository: ${options.repository}\nNo files changed and nothing published.\n`,
    )
    return
  }
  const fetch = dependencies.fetchBytes ?? fetchBytes
  const download = dependencies.downloadAsset ?? downloadAsset
  const verify = dependencies.verifyBundle ?? verifyBundle
  const execute = dependencies.run ?? run
  const ensureOras = dependencies.checkOras ?? checkOras
  const push = dependencies.pushWithOras ?? pushWithOras
  if (options.push) ensureOras()
  const verifierHash = assertVerifierPin(readFileSync(VERIFY))
  const work = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-publish-'))
  const output = options.output || path.join(work, 'bundle')
  try {
    if (
      existsSync(output) &&
      (!statSync(output).isDirectory() || lstatSync(output).isSymbolicLink())
    )
      fail(`Output path must be a real directory: ${output}`)
    mkdirSync(output, { recursive: true })
    const canonicalOutput = realpathSync(output)
    const stateName = '.vowen-publish-state.json'
    const statePath = safeOutputFile(canonicalOutput, stateName)
    const expectedState = {
      schemaVersion: 1,
      id: 'agent-workflow/jouet',
      version: runtime.version,
      sourceCommit: runtime.source.verificationPolicy.expectedSourceCommit,
      artifacts: Object.fromEntries(
        Object.entries(runtime.artifacts)
          .toSorted(([left], [right]) => left.localeCompare(right))
          .map(([platform, artifact]) => [platform, artifact.sha256]),
      ),
    }
    const artifactNames = Object.values(runtime.artifacts).map(item =>
      path.basename(new URL(item.url).pathname),
    )
    const allowedNames = new Set([
      stateName,
      'packslip.sigstore.json',
      'bundle.json',
      'index.json',
      'descriptors',
      'provenance',
      ...artifactNames,
      ...artifactNames.map(name => `${name}.part`),
    ])
    for (const name of readdirSync(canonicalOutput))
      if (!allowedNames.has(name))
        fail(`Unexpected file in publish output: ${name}`)
    if (existsSync(statePath)) {
      if (JSON.stringify(readJson(statePath)) !== JSON.stringify(expectedState))
        fail(
          'Existing publish progress file belongs to a different Jouet bundle',
        )
    } else
      writeFileSync(statePath, `${JSON.stringify(expectedState, null, 2)}\n`, {
        flag: 'wx',
        mode: 0o600,
      })
    const signatureName = 'packslip.sigstore.json'
    const signaturePath = safeOutputFile(canonicalOutput, signatureName)
    if (!existsSync(signaturePath))
      writeFileSync(
        signaturePath,
        await fetch(runtime.source.signatureBundle, 2 * 1024 * 1024),
        { flag: 'wx', mode: 0o600 },
      )
    const { statement, predicateArtifacts } = verify(signaturePath, runtime)
    const files = []
    for (const [platform, artifact] of Object.entries(
      runtime.artifacts,
    ).toSorted(([left], [right]) => left.localeCompare(right))) {
      const filename = path.basename(new URL(artifact.url).pathname)
      const signed = predicateArtifacts.get(filename)
      const maxBytes = signed?.size
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
        fail(`Signed release has no valid size for ${filename}`)
      const destination = safeOutputFile(canonicalOutput, filename)
      await download(artifact.url, destination, maxBytes, artifact.sha256)
      files.push({
        platform,
        name: filename,
        sha256: artifact.sha256,
        size: maxBytes,
        format: artifact.format,
      })
    }
    const artifactArgs = files.flatMap(file => [
      '--artifact',
      path.join(canonicalOutput, file.name),
    ])
    execute(process.execPath, [
      VERIFY,
      signaturePath,
      '--issuer',
      runtime.source.verificationPolicy.expectedIssuer,
      '--identity',
      runtime.source.verificationPolicy.expectedCertificateIdentity,
      '--project',
      runtime.source.verificationPolicy.expectedProject,
      '--tag',
      runtime.source.verificationPolicy.expectedSourceTag,
      ...artifactArgs,
    ])
    const descriptors = path.join(canonicalOutput, 'descriptors')
    mkdirSync(descriptors, { recursive: true })
    for (const [name, source] of [
      ['runtime.bundle.json', RUNTIME_FILE],
      ['repo.bundle.json', path.join(DESCRIPTORS, 'repo/bundle.json')],
      ['global.bundle.json', path.join(DESCRIPTORS, 'global/bundle.json')],
    ])
      copyFileSync(
        source,
        safeOutputFile(canonicalOutput, `descriptors/${name}`),
      )
    const docs = path.join(canonicalOutput, 'provenance')
    mkdirSync(docs, { recursive: true })
    copyFileSync(
      VERIFY,
      safeOutputFile(canonicalOutput, 'provenance/packslip-verify.mjs'),
    )
    copyFileSync(
      path.join(REPO, 'scripts/setup/vendor/packslip-LICENSE'),
      safeOutputFile(canonicalOutput, 'provenance/packslip-LICENSE'),
    )
    copyFileSync(
      path.join(DESCRIPTORS, 'README.md'),
      safeOutputFile(canonicalOutput, 'provenance/jouet-bundle-README.md'),
    )
    const bundleManifest = {
      schemaVersion: 1,
      id: 'agent-workflow/jouet',
      version: runtime.version,
      source: {
        project: runtime.source.verificationPolicy.expectedProject,
        repository: runtime.source.verificationPolicy.expectedSourceRepo,
        tag: runtime.source.verificationPolicy.expectedSourceTag,
        commit: runtime.source.verificationPolicy.expectedSourceCommit,
        predicateType: statement.predicateType,
        issuer: runtime.source.verificationPolicy.expectedIssuer,
        certificateIdentity:
          runtime.source.verificationPolicy.expectedCertificateIdentity,
        signatureBundle: signatureName,
        signatureBundleSha256: sha256(readFileSync(signaturePath)),
        packslipVerifierSha256: verifierHash,
      },
      capabilities: ['repo', 'global'],
      artifacts: files,
      descriptors: [
        'descriptors/runtime.bundle.json',
        'descriptors/repo.bundle.json',
        'descriptors/global.bundle.json',
      ],
      verifier: [
        'provenance/packslip-verify.mjs',
        'provenance/packslip-LICENSE',
      ],
    }
    const bundleManifestPath = safeOutputFile(canonicalOutput, 'bundle.json')
    writeFileSync(
      bundleManifestPath,
      `${JSON.stringify(bundleManifest, null, 2)}\n`,
    )
    const included = [
      bundleManifestPath,
      signaturePath,
      ...files.map(file => safeOutputFile(canonicalOutput, file.name)),
      ...readdirSync(descriptors).map(file =>
        safeOutputFile(canonicalOutput, `descriptors/${file}`),
      ),
      ...readdirSync(docs).map(file =>
        safeOutputFile(canonicalOutput, `provenance/${file}`),
      ),
    ].toSorted((left, right) =>
      path
        .relative(canonicalOutput, left)
        .localeCompare(path.relative(canonicalOutput, right)),
    )
    const indexBytes = Buffer.from(
      JSON.stringify(
        {
          schemaVersion: 1,
          files: included.map(file => ({
            name: path
              .relative(canonicalOutput, file)
              .replaceAll(path.sep, '/'),
            sha256: sha256(readFileSync(file)),
            size: statSync(file).size,
          })),
        },
        null,
        2,
      ) + '\n',
    )
    const indexPath = safeOutputFile(canonicalOutput, 'index.json')
    writeFileSync(indexPath, indexBytes)
    included.push(indexPath)
    const manifestHash = sha256(indexBytes)
    const contentTag = `jouet-sha256-${manifestHash}`
    const result = options.push
      ? push(
          options.repository,
          contentTag,
          manifestHash,
          included,
          canonicalOutput,
        )
      : {
          status: 'built',
          repository: options.repository,
          tag: contentTag,
          output: canonicalOutput,
          files: included.length,
          bundleManifestSha256: sha256(readFileSync(bundleManifestPath)),
          verified: true,
        }
    rmSync(statePath, { force: true })
    if (options.output) rmSync(work, { recursive: true, force: true })
    write(
      options.json
        ? `${JSON.stringify(result, null, 2)}\n`
        : options.push
          ? `Published verified Jouet bundle: ${result.reference}\nContent tag: ${result.tag}\n`
          : `Built verified Jouet bundle at ${output}\nContent tag: ${contentTag}\n`,
    )
  } catch (error) {
    rmSync(work, { recursive: true, force: true })
    throw error
  }
}

function isEntrypoint(): boolean {
  if (!process.argv[1]) return false
  try {
    return (
      realpathSync(path.resolve(process.argv[1])) ===
      realpathSync(fileURLToPath(import.meta.url))
    )
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  }
}

if (isEntrypoint()) {
  main().catch(error => {
    process.stderr.write(`Jouet bundle publish paused: ${error.message}\n`)
    process.exitCode = 1
  })
}
