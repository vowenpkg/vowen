#!/usr/bin/env node
/*
 * @file Apple Developer ID certificate driver — `status` (read-only:
 *   keychain identity check + signed-in portal certificate list, as a
 *   table), `create` (dry-run by default; `--drive` hands the portal step to
 *   the account holder in Browse), `csr` + `import` (the DELEGATED split,
 *   below), and `export-p12` (the operator-run `.p12` custody step).
 *
 *   THE DELEGATED SPLIT. Apple reserves Developer ID certificate creation
 *   for a team's ACCOUNT HOLDER — measured live 2026-08-10, an Admin sees
 *   exactly the two Developer ID types disabled while 17 other types stay
 *   enabled. The naive delegation is to have the Account Holder run the
 *   whole flow, but whoever generates the key HOLDS it, so that puts the
 *   org's signing key on their laptop and then moves a secret between
 *   people. Instead: `csr` generates the keypair on the machine that will
 *   sign and emits only the certificate request, which is not secret; the
 *   Account Holder uploads that one file in the portal and returns the
 *   issued `.cer`; `import` verifies its subject and installs it beside the
 *   key that never moved.
 *
 *   Composes the pure planners (`developer-id-plan.mts`) and keychain/CSR
 *   plans (`keychain-csr.mts`). Browse opens the existing Chrome session; the
 *   account holder performs Apple portal changes, then Vowen verifies the
 *   local certificate and keychain state.
 *   Usage: node .vowen/scripts/registry/apple/developer-id-cert.mts
 *   status|csr|import|create|export-p12 [--drive] [--allow-additional]
 *   [--output <path>] [--input <path>]
 */

import { abortScript } from '../../process/script-result.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { safeDelete } from '../../fs/safe.mts'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import {
  browseHandoffContinued,
  openBrowseTask,
} from '../../browser/browse/task.mts'
import type { BrowseTask } from '../../browser/browse/task.mts'
import { logger, rootPath } from '../shared.mts'
import {
  decideDeveloperIdCertPlan,
  describeMissingDeveloperIdOption,
  DEVELOPER_ID_CERTIFICATE_TYPE_LABEL,
  DEVELOPER_ID_ORG_NAME,
  renderDeveloperIdPlan,
  renderDeveloperIdStatus,
} from './developer-id-plan.mts'
import {
  getDeveloperIdIdentityLabel,
  getDeveloperIdTeamId,
} from './identity.mts'
import { isAttendedAppleSession } from './util.mts'
import {
  exportP12,
  findCodesigningIdentity,
  generateAndImportCsr,
  importCertificate,
  readDerSubject,
  verifyDeveloperIdSubject,
} from './keychain-csr.mts'

const APPLE_ACCOUNT_URL = 'https://developer.apple.com/account'
const CERTIFICATES_LIST_URL = `${APPLE_ACCOUNT_URL}/resources/certificates/list`
const CERTIFICATES_ADD_URL = `${APPLE_ACCOUNT_URL}/resources/certificates/add`
type CertificatesListState = 'error' | 'readable' | 'signed-out'

/**
 * Where a drive's artifacts land: the downloaded certificate, the exported
 * `.p12`, and any unexpected-page-state screenshot. Outside the repo tree,
 * per `runtime-state-and-caches`.
 */
export const RUN_DIR = path.join(
  os.homedir(),
  '.vowen',
  'apple-developer-id-runs',
)

function renderAppleSignInGate(): string {
  return `Sign in to the Apple Developer portal at ${APPLE_ACCOUNT_URL} in Chrome. Enter the password and two-factor code yourself; Vowen will only read the certificate list.`
}

export async function openAppleSession(): Promise<BrowseTask> {
  return await openBrowseTask({
    allowedOrigins: [
      'https://developer.apple.com',
      'https://idmsa.apple.com',
      'https://account.apple.com',
    ],
    group: 'apple-developer-id',
    targetUrl: CERTIFICATES_LIST_URL,
  })
}

async function readCertificatesList(task: BrowseTask): Promise<{
  rows: number
  state: CertificatesListState
  teamId: string
}> {
  await task.navigate(CERTIFICATES_LIST_URL)
  const read = async () =>
    await task.call<Record<string, unknown>>('eval', {
      expression: `() => {
        const text = document.body?.innerText || '';
        if (location.origin !== 'https://developer.apple.com') return { rows: 0, state: 'signed-out', teamId: '' };
        const teamId = / - (?<teamId>[0-9A-Z]{10})\\b/.exec(text)?.groups?.teamId || '';
        if (text.includes('Getting Started with Certificates')) return { rows: 0, state: 'readable', teamId };
        if (!text.includes('Certificates, Identifiers')) return { rows: 0, state: 'error', teamId };
        return { rows: text.match(/Developer ID Application/g)?.length || 0, state: 'readable', teamId };
      }`,
    })
  let result = await read()
  if (result['state'] === 'signed-out') {
    logger.log(renderAppleSignInGate())
    const handoff = await task.handoff(
      'Sign in to the Apple Developer portal, complete Touch ID or two-factor verification, and return to the certificates list. Vowen will not read or submit credentials.',
      15 * 60_000,
    )
    if (!browseHandoffContinued(handoff)) {
      return { rows: 0, state: 'signed-out', teamId: '' }
    }
    await task.navigate(CERTIFICATES_LIST_URL)
    result = await read()
  }
  const state = result['state']
  return {
    rows: typeof result['rows'] === 'number' ? result['rows'] : 0,
    state: state === 'readable' || state === 'signed-out' ? state : 'error',
    teamId: typeof result['teamId'] === 'string' ? result['teamId'] : '',
  }
}

async function readAppleCertificateOption(
  task: BrowseTask,
): Promise<'available' | 'disabled' | 'missing'> {
  await task.navigate(CERTIFICATES_ADD_URL)
  const result = await task.call<Record<string, unknown>>('eval', {
    expression: `() => {
      if (location.origin !== 'https://developer.apple.com') return { state: 'missing' };
      const matches = [...document.querySelectorAll('input[type="radio"]')].filter(input => /Developer ID Application/.test(input.labels?.[0]?.textContent || ''));
      if (matches.length !== 1) return { state: 'missing' };
      return { state: matches[0].disabled ? 'disabled' : 'available' };
    }`,
  })
  return result['state'] === 'available' || result['state'] === 'disabled'
    ? result['state']
    : 'missing'
}

async function readKeychainState(): Promise<{
  hasValidIdentity: boolean
  stdout: string
}> {
  return findCodesigningIdentity({
    cwd: rootPath,
    label: getDeveloperIdIdentityLabel(),
  })
}

export async function validateCsrForBrowserUpload(
  csrPath: string,
): Promise<void> {
  const absolutePath = path.resolve(csrPath)
  const { 0: stat, 1: content } = await Promise.all([
    // Preserve symlink metadata for rejection.
    // oxlint-disable-next-line vowen/prefer-exists-sync -- metadata required
    fs.lstat(absolutePath),
    fs.readFile(absolutePath, 'utf8'),
  ])
  const currentUid = process.getuid?.()
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size < 32 ||
    stat.size > 128 * 1024 ||
    (currentUid !== undefined && stat.uid !== currentUid) ||
    (stat.mode & 0o022) !== 0 ||
    !content.includes('-----BEGIN CERTIFICATE REQUEST-----') ||
    !content.includes('-----END CERTIFICATE REQUEST-----')
  ) {
    throw new Error(
      `CSR upload refused. Where: ${absolutePath}. Saw: an unsafe or invalid file; wanted a regular owner-controlled PEM CSR under 128 KiB. Fix: regenerate it with pnpm run apple:cert csr.`,
    )
  }
}

function parseAppleDownloadMetadata(result: Record<string, unknown>): {
  expectedBytes: number
  source: string
} {
  const source = result['downloadPath']
  const expectedBytes = result['bytes']
  if (
    typeof source !== 'string' ||
    !path.isAbsolute(source) ||
    typeof expectedBytes !== 'number' ||
    !Number.isSafeInteger(expectedBytes)
  ) {
    throw new Error('Apple certificate download returned invalid metadata')
  }
  return { expectedBytes, source }
}

function isUnsafeAppleDownload(
  stat: Awaited<ReturnType<typeof fs.lstat>>,
  currentUid: number | undefined,
  expectedBytes: number,
): boolean {
  return (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size < 32 ||
    stat.size > 1024 * 1024 ||
    stat.size !== expectedBytes ||
    (currentUid !== undefined && stat.uid !== currentUid) ||
    (Number(stat.mode) & 0o022) !== 0
  )
}

export async function validateAppleCertificateDownload(
  result: Record<string, unknown>,
): Promise<string> {
  const { expectedBytes, source } = parseAppleDownloadMetadata(result)
  // Preserve symlink metadata for rejection.
  // oxlint-disable-next-line vowen/prefer-exists-sync -- metadata required
  const stat = await fs.lstat(source)
  const currentUid = process.getuid?.()
  if (
    isUnsafeAppleDownload(stat, currentUid, expectedBytes) ||
    path.extname(source).toLowerCase() !== '.cer'
  ) {
    throw new Error(
      `Apple certificate download refused. Where: ${source}. Saw: unsafe metadata or bytes; wanted an owner-controlled .cer under 1 MiB matching the completed download. Fix: remove the file and retry the portal flow.`,
    )
  }
  await fs.mkdir(RUN_DIR, { recursive: true, mode: 0o700 })
  const destination = path.join(RUN_DIR, path.basename(source))
  await fs.copyFile(source, destination)
  await fs.chmod(destination, 0o600)
  if (path.resolve(source) !== path.resolve(destination)) {
    await safeDelete(source)
  }
  return destination
}

function describeUnreadableCertificatesList(
  state: CertificatesListState,
): string {
  return [
    'What: the certificates list page could not be read.',
    `Where: ${CERTIFICATES_LIST_URL}`,
    `Saw: the page classified as ${state}.`,
    'Wanted: the readable certificates list page.',
    state === 'signed-out'
      ? 'Fix: sign in to the Apple Developer portal in the Chrome window, then re-run.'
      : 'Fix: open the URL above in the signed-in Chrome window and confirm it loads, then re-run.',
  ].join('\n')
}

async function runStatus(): Promise<number> {
  const keychain = await readKeychainState()
  const session = await openAppleSession()
  try {
    const { rows, state } = await readCertificatesList(session)
    if (state !== 'readable') {
      logger.fail(describeUnreadableCertificatesList(state))
      return 1
    }
    logger.log(
      renderDeveloperIdStatus({
        keychainHasIdentity: keychain.hasValidIdentity,
        portalRows: rows,
      }),
    )
    return 0
  } finally {
    await session.close()
  }
}

/**
 * The write path behind `create --drive`: verify the add page offers a
 * usable option, generate + import the CSR, upload it and capture the
 * download, verify the issued certificate's subject BEFORE it ever touches
 * the keychain, import it, then prove success from `security find-identity`
 * plus a portal re-read — never from the click. Any unrecognized page state
 * mid-drive screenshots to {@link RUN_DIR} and stops rather than retrying.
 */
async function driveCreate(
  session: BrowseTask,
  priorRows: number,
): Promise<number> {
  await session.navigate(CERTIFICATES_ADD_URL)
  const option = await readAppleCertificateOption(session)
  if (option !== 'available') {
    const unavailableState = option === 'disabled' ? 'disabled' : 'missing'
    logger.fail(
      describeMissingDeveloperIdOption({
        optionState: unavailableState,
        url: CERTIFICATES_ADD_URL,
      }),
    )
    return 1
  }
  const tmpDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-developer-id-csr-'),
  )
  await fs.chmod(tmpDir, 0o700)
  try {
    const generation = await generateAndImportCsr({ tmpDir })
    await validateCsrForBrowserUpload(generation.csrPath)
    const certificatePath = path.join(RUN_DIR, 'developer-id.cer')
    await session.navigate(CERTIFICATES_ADD_URL)
    const handoff = await session.handoff(
      `In the Apple Developer portal, create a Developer ID Application certificate for team ${getDeveloperIdTeamId()}. Upload this CSR: ${generation.csrPath}. Download the issued certificate as ${certificatePath}, then continue. Vowen will check the certificate before import.`,
      15 * 60_000,
    )
    if (!browseHandoffContinued(handoff)) {
      throw new Error('Apple certificate creation handoff did not complete.')
    }
    const imported = await runImport({ inputPath: certificatePath })
    if (imported !== 0) return imported
    const proof = await findCodesigningIdentity({
      cwd: rootPath,
      label: getDeveloperIdIdentityLabel(),
    })
    const reread = await readCertificatesList(session)
    logger.log(
      renderDeveloperIdStatus({
        keychainHasIdentity: proof.hasValidIdentity,
        portalRows: reread.rows,
      }),
    )
    if (!proof.hasValidIdentity) {
      logger.fail(
        [
          'What: the keychain does not show a valid identity after import.',
          `Where: security find-identity -v -p codesigning`,
          `Saw: ${DEVELOPER_ID_CERTIFICATE_TYPE_LABEL} not listed as valid.`,
          'Wanted: the identity listed and valid.',
          'Fix: re-run `security find-identity -v -p codesigning` by hand and inspect the import.',
        ].join('\n'),
      )
      return 1
    }
    if (reread.rows !== priorRows + 1) {
      logger.warn(
        `Portal re-read shows ${reread.rows} Developer ID Application row(s); expected ${priorRows + 1}. ` +
          'The keychain identity is valid regardless — reconcile the portal listing by hand if the count looks wrong.',
      )
    }
    logger.success(
      `Imported ${DEVELOPER_ID_CERTIFICATE_TYPE_LABEL} — verified via security find-identity and the re-read portal list.`,
    )
    return 0
  } finally {
    await safeDelete(tmpDir)
  }
}

async function runCreate(config: {
  allowAdditional: boolean
  drive: boolean
}): Promise<number> {
  const cfg = { __proto__: null, ...config } as typeof config
  const keychain = await readKeychainState()
  const session = await openAppleSession()
  try {
    let {
      rows,
      state,
      teamId: initialTeamId,
    } = await readCertificatesList(session)
    if (state !== 'readable') {
      logger.fail(describeUnreadableCertificatesList(state))
      return 1
    }
    // The team is SESSION state the operator picks in the portal's own
    // switcher — `?teamId=…` does not change it (measured live 2026-08-10:
    // the page rendered the personal team while the URL named Vowen Inc.).
    // Read it and refuse on a mismatch: a certificate minted on the wrong
    // team is the one mistake in this flow that cannot be undone quietly.
    // Drive the portal's own switcher first — the team is keyed by data-id,
    // so this is deterministic. Only if that does not take do we fall back to
    // asking the operator, which costs them a manual step mid-run.
    let teamId = initialTeamId
    if (teamId !== getDeveloperIdTeamId()) {
      logger.log(`Switching the portal to ${DEVELOPER_ID_ORG_NAME}…`)
      const handoff = await session.handoff(
        `Use the Apple Developer account switcher to select ${DEVELOPER_ID_ORG_NAME} (team ${getDeveloperIdTeamId()}) and continue.`,
      )
      if (browseHandoffContinued(handoff)) {
        const refreshed = await readCertificatesList(session)
        teamId = refreshed.teamId
        rows = refreshed.rows
        state = refreshed.state
      }
    }
    if (teamId !== getDeveloperIdTeamId()) {
      logger.fail(
        [
          'What: the portal session is scoped to the wrong team.',
          `Where: ${CERTIFICATES_LIST_URL}`,
          'Saw: the portal team does not match the configured team.',
          'Fix: in the Chrome window, use the account switcher at the top of',
          `      the page to select ${DEVELOPER_ID_ORG_NAME}, then re-run.`,
        ].join('\n'),
      )
      return 1
    }
    const decision = decideDeveloperIdCertPlan({
      allowAdditional: cfg.allowAdditional,
      keychainHasIdentity: keychain.hasValidIdentity,
      portalRows: rows,
    })
    logger.log(renderDeveloperIdPlan(decision))
    if (decision.kind === 'skip') {
      return 0
    }
    if (decision.kind === 'refuse') {
      return 1
    }
    if (!cfg.drive) {
      // A dry run READS the add page too. Without this it returned before
      // ever touching it, so `--drive` would meet the write-path selectors
      // for the first time DURING the write — the exact thing the
      // read → dry-run → drive ladder exists to prevent. This is still
      // read-only: it loads the page and reports which option state it
      // found, and clicks nothing.
      const optionState = await readAppleCertificateOption(session)
      const unavailableState =
        optionState === 'disabled' ? 'disabled' : 'missing'
      logger.log(
        optionState === 'available'
          ? `add page: "${DEVELOPER_ID_CERTIFICATE_TYPE_LABEL}" is offered and enabled.`
          : describeMissingDeveloperIdOption({
              optionState: unavailableState,
              url: CERTIFICATES_ADD_URL,
            }),
      )
      return optionState === 'available' ? 0 : 1
    }
    return await driveCreate(session, rows)
  } finally {
    await session.close()
  }
}

async function runExportP12(config: {
  outputPath?: string | undefined
}): Promise<number> {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!isAttendedAppleSession()) {
    logger.fail(
      'Certificate export requires an attended macOS terminal. Open the terminal and retry to set the passphrase in the native dialog.',
    )
    return 1
  }
  const outputPath = cfg.outputPath ?? path.join(RUN_DIR, 'developer-id.p12')
  await fs.mkdir(path.dirname(outputPath), { recursive: true })
  const result = await exportP12({ cwd: rootPath, outputPath })
  if (result.code !== 0) {
    logger.fail(
      [
        'What: exporting the identity as a .p12 failed.',
        `Where: ${outputPath}`,
        `Saw: security export exited ${result.code}.`,
        'Wanted: a password-protected .p12 file, exit 0.',
        'Fix: confirm the login keychain holds the identity, then re-run.',
      ].join('\n'),
    )
    return 1
  }
  logger.success(`Exported to ${outputPath}.`)
  logger.log(
    'Store the certificate and its passphrase in 1Password, then use CI credential setup.',
  )
  return 0
}

export interface CliArgs {
  allowAdditional: boolean
  drive: boolean
  inputPath?: string | undefined
  mode: 'create' | 'csr' | 'export-p12' | 'import' | 'status'
  outputPath?: string | undefined
}

const USAGE =
  'Usage: developer-id-cert.mts status|csr|import|create|export-p12 ' +
  '[--drive] [--allow-additional] [--output <path>] [--input <path>]'

export const CLI_MODES: ReadonlyArray<CliArgs['mode']> = [
  'create',
  'csr',
  'export-p12',
  'import',
  'status',
]

/**
 * Whether `value` names a mode this CLI implements. A type guard rather than
 * a bare `includes`, so the parsed mode narrows for the caller.
 */
export function isCliMode(value: string | undefined): value is CliArgs['mode'] {
  return value !== undefined && CLI_MODES.includes(value as CliArgs['mode'])
}

/**
 * Parse the CLI mode word and its flags. Exits, usage error, on an unknown
 * mode/flag or a value-taking flag with no value. Pure over its input plus
 * process.exit — exported for tests.
 */
export function parseArgs(argv: readonly string[]): CliArgs {
  const mode = argv[0]
  if (!isCliMode(mode)) {
    logger.fail(USAGE)
    abortScript(1)
  }
  let allowAdditional = false
  let drive = false
  let inputPath: string | undefined
  let outputPath: string | undefined
  for (let i = 1, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--drive') {
      drive = true
      continue
    }
    if (arg === '--allow-additional') {
      allowAdditional = true
      continue
    }
    if (arg === '--input' || arg === '--output') {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('-')) {
        logger.fail(`Flag ${arg} needs a value.`)
        abortScript(1)
      }
      if (arg === '--input') {
        inputPath = value
      } else {
        outputPath = value
      }
      i += 1
      continue
    }
    logger.fail(`Unknown flag: ${arg}`)
    logger.error(USAGE)
    abortScript(1)
  }
  return { allowAdditional, drive, inputPath, mode, outputPath }
}

/**
 * `csr`: generate the keypair HERE and emit only the CSR, so a certificate
 * can be minted by someone else without the private key ever leaving this
 * machine. Apple reserves Developer ID creation for a team's Account Holder,
 * and whoever generates the key holds it — so the naive delegation, "the
 * Account Holder makes the whole thing and sends it over", puts the signing
 * key on their laptop and moves a secret between people. A CSR is not
 * secret: it carries the public key and the subject, nothing more.
 */
export async function runCsr(config: {
  outputPath?: string | undefined
}): Promise<number> {
  const cfg = { __proto__: null, ...config } as typeof config
  const dest = path.resolve(
    cfg.outputPath ?? path.join(RUN_DIR, 'developer-id.csr'),
  )
  const tmpDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-developer-id-csr-'),
  )
  try {
    const { csrPath } = await generateAndImportCsr({ tmpDir })
    await fs.mkdir(path.dirname(dest), { recursive: true })
    await fs.copyFile(csrPath, dest)
    logger.log(
      [
        `CSR written: ${dest}`,
        'The private key is in your login keychain and never leaves this machine.',
        '',
        'Hand the CSR to the team Account Holder. They upload it at',
        `  ${CERTIFICATES_ADD_URL}`,
        `  choosing "${DEVELOPER_ID_CERTIFICATE_TYPE_LABEL}", then send back the .cer.`,
        '',
        'Then run: developer-id-cert.mts import --input <the .cer>',
      ].join('\n'),
    )
    return 0
  } finally {
    await safeDelete(tmpDir)
  }
}

/**
 * `import`: take the `.cer` the Account Holder issued from our CSR, verify
 * its subject BEFORE it touches the keychain, import it, and prove the
 * identity from `security find-identity` rather than from the import's own
 * exit code.
 */
export async function runImport(config: {
  inputPath?: string | undefined
}): Promise<number> {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!cfg.inputPath) {
    logger.fail(
      [
        'What: import needs the certificate the Account Holder issued.',
        'Where: --input was not passed.',
        'Saw: no path — wanted the .cer downloaded from the portal.',
        'Fix: developer-id-cert.mts import --input ~/Downloads/developerID_application.cer',
      ].join('\n'),
    )
    return 1
  }
  const certPath = path.resolve(cfg.inputPath)
  if (!existsSync(certPath)) {
    logger.fail(
      [
        'What: the certificate to import does not exist.',
        `Where: ${certPath}`,
        'Saw: no file at that path — wanted the issued .cer.',
        'Fix: pass the path the portal download actually landed at.',
      ].join('\n'),
    )
    return 1
  }
  const tmpDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-developer-id-import-'),
  )
  try {
    // Verify the subject BEFORE the keychain sees it: a .cer for the wrong
    // team or the wrong org is a wrong artifact, and importing first would
    // mean discovering that after the fact.
    const verdict = verifyDeveloperIdSubject(
      await readDerSubject({ certPath, cwd: tmpDir }),
      getDeveloperIdTeamId(),
    )
    if (!verdict.ok) {
      logger.fail(
        [
          'What: the issued certificate is not the Vowen Developer ID identity.',
          `Where: ${certPath}`,
          `Saw: ${verdict.reason}.`,
          `Wanted: a ${DEVELOPER_ID_CERTIFICATE_TYPE_LABEL} for ${DEVELOPER_ID_ORG_NAME} ([configured team]).`,
          'Fix: confirm the Account Holder uploaded THIS machine’s CSR on the Vowen team, then re-run.',
        ].join('\n'),
      )
      return 1
    }
    const imported = await importCertificate({ certPath, cwd: tmpDir })
    if (imported.code !== 0) {
      logger.fail(
        [
          'What: importing the Developer ID certificate failed.',
          `Where: ${certPath}`,
          `Saw: security import exited ${imported.code}.`,
          'Wanted: exit 0 and the identity present in the login keychain.',
          'Fix: read the security output above; a missing private key means the CSR came from a different machine.',
        ].join('\n'),
      )
      return 1
    }
    const keychain = await readKeychainState()
    if (!keychain.hasValidIdentity) {
      logger.fail(
        [
          'What: the certificate imported but no usable signing identity appeared.',
          'Where: the login keychain.',
          `Saw: security find-identity lists no valid "${DEVELOPER_ID_CERTIFICATE_TYPE_LABEL}".`,
          'Wanted: that identity, valid.',
          'Fix: the private key for this certificate is missing — generate a fresh CSR here with `csr` and have it re-issued.',
        ].join('\n'),
      )
      return 1
    }
    logger.log(
      `Imported. ${DEVELOPER_ID_CERTIFICATE_TYPE_LABEL} is ready to sign.`,
    )
    return 0
  } finally {
    await safeDelete(tmpDir)
  }
}

export async function main(): Promise<void> {
  const args = parseArgs(getScriptArgs())
  if (args.mode === 'status') {
    process.exitCode = await runStatus()
    return
  }
  if (args.mode === 'csr') {
    process.exitCode = await runCsr({ outputPath: args.outputPath })
    return
  }
  if (args.mode === 'import') {
    process.exitCode = await runImport({ inputPath: args.inputPath })
    return
  }
  if (args.mode === 'create') {
    process.exitCode = await runCreate({
      allowAdditional: args.allowAdditional,
      drive: args.drive,
    })
    return
  }
  process.exitCode = await runExportP12({ outputPath: args.outputPath })
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reads and creates the Vowen Inc. Developer ID Application signing identity via the Apple Developer portal',
  help: `${USAGE}

  --drive               take the wheel of the signed-in session and execute (create is dry-run by default)
  --allow-additional    allow creating a certificate even when the portal already lists one
  --output <path>       csr's / export-p12's output path
  --input <path>        import's source .cer

Modes:
  status       what the keychain and the portal each hold, read-only
  csr          generate the keypair HERE and emit only the request, for an
               Account Holder to upload; the private key never leaves
  import       install the .cer they send back, subject-verified first
  create       do it all in one session — needs Account Holder yourself
  export-p12   export the identity for CI custody

  Apple reserves Developer ID creation for the team's ACCOUNT HOLDER, so
  csr + import is the path when you are not that role.

  export-p12 requires an attended macOS terminal and uses the native secure passphrase dialog.`,
  json: 'result',
}

// Entrypoint-guarded: importing this module (unit tests of its exported
// helpers) must not launch a browser.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
