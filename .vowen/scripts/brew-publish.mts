/*
 * @file Vowen-canonical Homebrew publish runner — the brew channel beside
 *   npm-publish.mts / cargo-publish.mts / go-publish.mts. A Homebrew formula
 *   is a content-addressed pointer at an already-published immutable GitHub
 *   Release's binaries (urls + sha256s). "Publish" here has two phases:
 *
 *     1. RENDER — Formula/<name>.rb from the tag + per-platform sha256s
 *        (pure; see registry/brew/shared.mts). Emitted to stdout in a
 *        dry run (read-only, zero side effects).
 *     2. TAP (--apply --tap owner/repo) — preflight-verify the upstream
 *        GitHub Release is published (non-draft) and asset digests match,
 *        clone the tap with full history, enforce Vowen's burn-forward /
 *        point-of-no-return policy (never overwrite a published version,
 *        never re-publish a reverted version, never downgrade), commit,
 *        push to main, and push an immutable annotated marker tag
 *        `<name>-<tag>`. Once landed on tap main, that version is past the
 *        point of no return — any subsequent fix burns that version and
 *        requires bumping to the next version.
 *
 *   DRY-RUN by default, `--apply` to act — matching the other channels'
 *   ergonomics. The tap push uses the operator's existing git credentials;
 *   rendering needs none.
 *
 *   Usage: node .vowen/scripts/brew-publish.mts --name vowen-cli --tag v1.2.3 \
 *     --release-repo vowenpkg/vowen \
 *     --sha macos-arm=<sha> --sha macos-intel=<sha> [--tap owner/repo] [--apply]
 */

import {
  getScriptArgs,
  scriptStdio,
  writeScriptStdout,
} from './process/script-output.mts'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseArgs } from 'node:util'
import { safeDeleteSync } from './fs/safe.mts'
import { spawn } from './process/child-process.mts'

import {
  compareSemver,
  compareSemverSafe,
  evaluateTapImmutability,
  extractFormulaVersion,
  formulaTapTag,
  maxSemverVersion,
  parseAssetChecksums,
  renderFormula,
  verifyPublishedRelease,
} from './registry/brew/shared.mts'
import type {
  FormulaSpec,
  HistoricalFormulaEntry,
  PublishedReleaseInfo,
} from './registry/brew/shared.mts'
import { assertGhAuth } from './registry/gh-auth.mts'
import { logger } from './registry/shared.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'

export {
  compareSemver,
  evaluateTapImmutability,
  extractFormulaVersion,
  formulaTapTag,
  parseAssetChecksums,
  renderFormula,
  verifyPublishedRelease,
}

interface BrewPublishArgs {
  apply: boolean
  caveats: string | undefined
  desc: string | undefined
  homepage: string | undefined
  license: string | undefined
  name: string
  releaseRepo: string
  shas: string[]
  tag: string
  tap: string | undefined
}

const LICENSE_IDS = new Set(['Apache-2.0', 'MIT', 'PolyForm-Shield-1.0.0'])
// require-regex-comment: anchored SemVer 2.0 tag format vX.Y.Z[-pre][+build].
const TAG_SEMVER_RE =
  /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
// require-regex-comment: safe Homebrew formula/binary identifier without path separators.
const FORMULA_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
// require-regex-comment: GitHub owner/repo slug format.
const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/

function validateBrewPublishArgs(args: {
  license: string
  name: string | undefined
  releaseRepo: string | undefined
  shas: string[]
  tag: string | undefined
  tap: string | undefined
}): { name: string; releaseRepo: string; tag: string } {
  const { license, name, releaseRepo, shas, tag, tap } = args
  if (!name || !tag || !releaseRepo) {
    throw new Error('--name, --tag, and --release-repo are required')
  }
  if (!FORMULA_NAME_RE.test(name)) {
    throw new Error(
      `--name must match ${FORMULA_NAME_RE.source}, got "${name}"`,
    )
  }
  if (!TAG_SEMVER_RE.test(tag)) {
    throw new Error(`--tag must look like vX.Y.Z, got "${tag}"`)
  }
  if (!GITHUB_REPO_RE.test(releaseRepo)) {
    throw new Error(
      `--release-repo must be in owner/repo format, got "${releaseRepo}"`,
    )
  }
  if (tap !== undefined && !GITHUB_REPO_RE.test(tap)) {
    throw new Error(`--tap must be in owner/repo format, got "${tap}"`)
  }
  if (!LICENSE_IDS.has(license)) {
    throw new Error(`--license must be one of ${[...LICENSE_IDS].join(', ')}`)
  }
  if (shas.length === 0) {
    throw new Error('at least one --sha <platform>=<hex> is required')
  }
  return { name, releaseRepo, tag }
}

function resolveOptions(): BrewPublishArgs {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      apply: { default: false, type: 'boolean' },
      caveats: { type: 'string' },
      desc: { type: 'string' },
      homepage: { type: 'string' },
      license: { default: 'PolyForm-Shield-1.0.0', type: 'string' },
      name: { type: 'string' },
      'release-repo': { type: 'string' },
      sha: { default: [], multiple: true, type: 'string' },
      tag: { type: 'string' },
      tap: { type: 'string' },
    },
  })

  const license = (values['license'] ?? 'PolyForm-Shield-1.0.0') as string
  const shas = (values['sha'] ?? []) as string[]
  const tap = values['tap'] as string | undefined
  const { name, releaseRepo, tag } = validateBrewPublishArgs({
    license,
    name: values['name'] as string | undefined,
    releaseRepo: values['release-repo'] as string | undefined,
    shas,
    tag: values['tag'] as string | undefined,
    tap,
  })
  return {
    apply: (values['apply'] ?? false) as boolean,
    caveats: values['caveats'] as string | undefined,
    desc: (values['desc'] ?? `${name} — published by Vowen`) as string,
    homepage: (values['homepage'] ?? 'https://example.invalid') as string,
    license,
    name,
    releaseRepo,
    shas,
    tag,
    tap,
  }
}

export function buildSpec(
  name: string,
  tag: string,
  releaseRepo: string,
  shas: string[],
  options?:
    | {
        caveats?: string | undefined
        desc?: string | undefined
        homepage?: string | undefined
        license?: string | undefined
      }
    | undefined,
): FormulaSpec {
  const opts = { __proto__: null, ...options } as {
    caveats?: string | undefined
    desc?: string | undefined
    homepage?: string | undefined
    license?: string | undefined
  }
  return {
    assets: parseAssetChecksums(name, shas),
    caveats: opts.caveats,
    desc: opts.desc ?? `${name} — published by Vowen`,
    homepage: opts.homepage ?? 'https://example.invalid',
    license: opts.license ?? 'PolyForm-Shield-1.0.0',
    name,
    releaseRepo,
    tag,
    version: tag.replace(/^v/, ''),
  }
}

async function inspectPublishedRelease(
  releaseRepo: string,
  tag: string,
): Promise<PublishedReleaseInfo | undefined> {
  const runView = (fields: string) =>
    spawn(
      'gh',
      ['release', 'view', tag, '--repo', releaseRepo, '--json', fields],
      { throws: false },
    )
  let result = await runView('tagName,isDraft,isImmutable,assets')
  if (result.code !== 0) {
    const stderr = String(result.stderr).trim()
    if (/unknown json field/i.test(stderr)) {
      result = await runView('tagName,isDraft,assets')
    }
  }
  if (result.code !== 0) {
    const stderr = String(result.stderr).trim()
    if (/release not found|\b404\b/i.test(stderr)) {
      return undefined
    }
    throw new Error(
      `Failed to inspect GitHub Release ${tag} in ${releaseRepo}: ${stderr || `gh exited ${String(result.code)}`}`,
    )
  }
  return JSON.parse(String(result.stdout)) as PublishedReleaseInfo
}

async function inspectTapState(
  workdir: string,
  name: string,
  tag: string,
  version: string,
): Promise<{
  currentFormula: string | undefined
  historicalFormulasForVersion: HistoricalFormulaEntry[]
  highestPublishedVersion: string | undefined
  existingTapTagCommit: string | undefined
  existingTapTagFormula: string | undefined
}> {
  const formulaRelPath = `Formula/${name}.rb`
  const formulaAbsPath = path.join(workdir, formulaRelPath)
  const currentFormula = existsSync(formulaAbsPath)
    ? readFileSync(formulaAbsPath, 'utf8')
    : undefined

  const historicalFormulasForVersion: HistoricalFormulaEntry[] = []
  let highestPublishedVersion = maxSemverVersion(
    undefined,
    currentFormula ? extractFormulaVersion(currentFormula) : undefined,
  )
  const logResult = await spawn(
    'git',
    ['log', '--format=%H', '--', formulaRelPath],
    { cwd: workdir, throws: false },
  )
  const commits =
    logResult.code === 0
      ? String(logResult.stdout).trim().split(/\r?\n/).filter(Boolean)
      : []
  for (let i = 0, { length } = commits; i < length; i += 1) {
    const commit = commits[i]!
    const shown = await spawn('git', ['show', `${commit}:${formulaRelPath}`], {
      cwd: workdir,
      throws: false,
    })
    if (shown.code === 0) {
      const content = String(shown.stdout)
      const histVersion = extractFormulaVersion(content)
      highestPublishedVersion = maxSemverVersion(
        highestPublishedVersion,
        histVersion,
      )
      if (
        histVersion !== undefined &&
        (histVersion === version ||
          compareSemverSafe(histVersion, version) === 0)
      ) {
        historicalFormulasForVersion.push({ commit, content })
      }
    }
  }

  const tagPrefix = `${name}-v`
  const tagsResult = await spawn('git', ['tag', '-l', `${tagPrefix}*`], {
    cwd: workdir,
    throws: false,
  })
  const matchingTags =
    tagsResult.code === 0
      ? String(tagsResult.stdout).trim().split(/\r?\n/).filter(Boolean)
      : []
  for (let i = 0, { length } = matchingTags; i < length; i += 1) {
    const existingTag = matchingTags[i]!
    if (existingTag.startsWith(tagPrefix)) {
      highestPublishedVersion = maxSemverVersion(
        highestPublishedVersion,
        existingTag.slice(tagPrefix.length),
      )
    }
  }

  const tapTag = formulaTapTag(name, tag)
  let existingTapTagCommit: string | undefined
  let existingTapTagFormula: string | undefined
  const tagResult = await spawn(
    'git',
    ['rev-parse', '-q', '--verify', `refs/tags/${tapTag}^{commit}`],
    { cwd: workdir, throws: false },
  )
  const commit = tagResult.code === 0 ? String(tagResult.stdout).trim() : ''
  if (commit) {
    existingTapTagCommit = commit
    const shown = await spawn('git', ['show', `${tapTag}:${formulaRelPath}`], {
      cwd: workdir,
      throws: false,
    })
    if (shown.code === 0) {
      existingTapTagFormula = String(shown.stdout)
    }
  }

  return {
    currentFormula,
    historicalFormulasForVersion,
    highestPublishedVersion,
    existingTapTagCommit,
    existingTapTagFormula,
  }
}

async function publishToTap(
  spec: FormulaSpec,
  tap: string,
  formula: string,
): Promise<void> {
  // The tap push IS the publish (point of no return).
  assertGhAuth({ flow: 'brew:publish', requiredScopes: [] })
  const releaseInfo = await inspectPublishedRelease(spec.releaseRepo, spec.tag)
  verifyPublishedRelease(spec.releaseRepo, spec.tag, spec.assets, releaseInfo)

  const workdir = mkdtempSync(path.join(os.tmpdir(), 'brew-tap-'))
  try {
    await spawn('git', ['clone', `https://github.com/${tap}.git`, workdir], {
      stdio: scriptStdio('inherit'),
    })
    mkdirSync(path.join(workdir, 'Formula'), { recursive: true })
    const tapState = await inspectTapState(
      workdir,
      spec.name,
      spec.tag,
      spec.version,
    )
    const verdict = evaluateTapImmutability({
      name: spec.name,
      tag: spec.tag,
      version: spec.version,
      tap,
      newFormula: formula,
      ...tapState,
    })
    if (verdict.action === 'reject') {
      throw new Error(verdict.reason)
    }

    const tapTag = formulaTapTag(spec.name, spec.tag)
    if (verdict.action === 'noop') {
      if (verdict.needsTag) {
        await spawn(
          'git',
          ['tag', '-a', tapTag, '-m', `${spec.name} ${spec.tag}`],
          { cwd: workdir, stdio: scriptStdio('inherit') },
        )
        await spawn('git', ['push', 'origin', tapTag], {
          cwd: workdir,
          stdio: scriptStdio('inherit'),
        })
        logger.log(
          `Formula/${spec.name}.rb already current in ${tap}; created missing immutable marker tag ${tapTag}`,
        )
      } else {
        logger.log(`Formula/${spec.name}.rb already current in ${tap}`)
      }
      return
    }

    writeFileSync(path.join(workdir, 'Formula', `${spec.name}.rb`), formula)
    await spawn('git', ['add', `Formula/${spec.name}.rb`], {
      cwd: workdir,
      stdio: scriptStdio('inherit'),
    })
    await spawn('git', ['commit', '-m', `${spec.name} ${spec.tag}`], {
      cwd: workdir,
      stdio: scriptStdio('inherit'),
    })
    await spawn('git', ['push', 'origin', 'main'], {
      cwd: workdir,
      stdio: scriptStdio('inherit'),
    })
    await spawn(
      'git',
      ['tag', '-a', tapTag, '-m', `${spec.name} ${spec.tag}`],
      { cwd: workdir, stdio: scriptStdio('inherit') },
    )
    await spawn('git', ['push', 'origin', tapTag], {
      cwd: workdir,
      stdio: scriptStdio('inherit'),
    })
    logger.log(
      `Formula/${spec.name}.rb pushed to ${tap} and marked with immutable tag ${tapTag}`,
    )
  } finally {
    safeDeleteSync(workdir)
  }
}

async function main(): Promise<void> {
  const options = resolveOptions()
  const spec = buildSpec(
    options.name,
    options.tag,
    options.releaseRepo,
    options.shas,
    {
      caveats: options.caveats,
      desc: options.desc,
      homepage: options.homepage,
      license: options.license,
    },
  )
  const formula = renderFormula(spec)

  if (!options.apply || !options.tap) {
    // Dry run (or render-only flow): emit the formula to stdout with zero
    // remote mutations.
    writeScriptStdout(formula)
    if (!options.tap) {
      logger.log(
        '(no --tap: emitted only; pass --apply --tap to publish to a Homebrew tap)',
      )
    }
    return
  }

  await publishToTap(spec, options.tap, formula)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'render a Homebrew formula for a release and, with --apply --tap, push it to the tap — the tap push IS the publish',
  help: `Usage: node .vowen/scripts/brew-publish.mts --name <formula> --tag vX.Y.Z --release-repo owner/repo --sha <platform>=<hex> [flags]
  --name <formula>        formula/binary name (asset names follow <name>-<os>-<arch>)
  --tag vX.Y.Z            the release tag the assets hang off (must already be cut)
  --release-repo o/r      GitHub project whose releases host the binaries
  --sha <platform>=<hex>  per-platform sha256; platforms: macos-arm macos-intel linux-arm linux-intel. Repeatable
  --tap owner/repo        tap to update (with --apply); omit to emit the formula to stdout only
  --caveats <text>        extra caveats paragraph (e.g. an ad-hoc-signature quarantine note)
  --desc <text>           formula description (default: "<name> — published by Vowen")
  --homepage <url>        formula homepage (default: https://example.invalid)
  --license <id>          Apache-2.0 | MIT | PolyForm-Shield-1.0.0 (default)
  --apply                 publish for real (push to the tap); without it the run is a dry run`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
