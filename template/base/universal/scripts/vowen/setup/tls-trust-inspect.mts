import crypto from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import os from 'node:os'
import process from 'node:process'
import { readTlsPlatformRoots } from '../process/tls-platform-roots.mts'
import {
  filterTlsCertificates,
  inspectTlsEnvironment,
} from '../process/tls-policy.mts'
import { CA_SOURCE_KEYS, readTlsTrustFile } from './tls-trust-bundles.mts'
import type { TlsTrustState } from './tls-trust-bundles.mts'
import { getTlsTrustPaths } from './tls-trust-paths.mts'
import { isTlsTrustDisabledCaDirectorySafe } from './tls-trust-disabled-ca-directory.mts'
import { hasPrivateTlsPermissions } from './tls-trust-permissions.mts'
import { managedShellBlock } from './tls-trust-shell.mts'
import {
  runtimeTlsTrustReady,
  TLS_RUNTIME_DIRECTORY_KEY,
} from './tls-trust-runtime.mts'
import {
  inheritedTlsExecArgv,
  readTlsTrustState,
  tlsTrustFinding,
} from './tls-trust-state.mts'
import type { TlsTrustFinding } from './tls-trust-state.mts'

export async function inspectTlsTrust(
  options: {
    env?: NodeJS.ProcessEnv | undefined
    homeDir?: string | undefined
  } = {},
): Promise<{ findings: TlsTrustFinding[]; state?: TlsTrustState | undefined }> {
  const env = options.env ?? process.env
  const paths = getTlsTrustPaths({ homeDir: options.homeDir ?? os.homedir() })
  const findings: TlsTrustFinding[] = []
  const state = await readTlsTrustState(paths.statePath, paths.trustDirectory)
  if (!state) {
    findings.push(
      tlsTrustFinding(
        'Persistent filtered CA state is missing or unreadable.',
        paths.statePath,
        'repair',
      ),
    )
    return { findings }
  }
  let managedEnv = env
  if (env[TLS_RUNTIME_DIRECTORY_KEY]) {
    if (await runtimeTlsTrustReady(env, state.bundlePaths)) {
      managedEnv = { ...env, ...state.bundlePaths }
    } else {
      findings.push(
        tlsTrustFinding(
          'Active firewall trust does not match the filtered persistent sources.',
          env[TLS_RUNTIME_DIRECTORY_KEY]!,
          'review',
        ),
      )
    }
  }
  findings.push(...(await inspectManagedTlsBundles(managedEnv, state)))
  findings.push(...(await inspectManagedTlsDirectory(state)))
  findings.push(...(await inspectTlsSources(state, paths)))
  findings.push(
    ...(await inspectManagedTlsEnvironment(managedEnv, state, paths)),
  )
  findings.push(...(await inspectManagedTlsShell(state, paths)))
  return { findings, state }
}

async function inspectManagedTlsBundles(
  env: NodeJS.ProcessEnv,
  state: TlsTrustState,
): Promise<TlsTrustFinding[]> {
  const findings: TlsTrustFinding[] = []
  for (const [name, bundlePath] of Object.entries(state.bundlePaths)) {
    try {
      const filtered = filterTlsCertificates(await readTlsTrustFile(bundlePath))
      if (filtered.rejectedFingerprints.length) {
        findings.push(
          tlsTrustFinding(
            'Managed CA bundle contains blocked certificate keys.',
            bundlePath,
            'repair',
          ),
        )
      }
      const info = await lstat(bundlePath)
      if (!info.isFile() || !hasPrivateTlsPermissions(info.mode)) {
        findings.push(
          tlsTrustFinding(
            'Managed CA bundle permissions are not private.',
            bundlePath,
            'repair',
          ),
        )
      }
      if (env[name] !== bundlePath) {
        findings.push(
          tlsTrustFinding(
            `${name} does not point to its managed filtered bundle.`,
            name,
            'repair',
          ),
        )
      }
    } catch {
      findings.push(
        tlsTrustFinding(
          'Managed CA bundle is missing, unsafe, or invalid.',
          bundlePath,
          'repair',
        ),
      )
    }
  }
  return findings
}

async function inspectManagedTlsDirectory(
  state: TlsTrustState,
): Promise<TlsTrustFinding[]> {
  const findings: TlsTrustFinding[] = []
  if (!(await isTlsTrustDisabledCaDirectorySafe(state.emptyDirectoryPath))) {
    findings.push(
      tlsTrustFinding(
        'Managed disabled CA directory is missing, unsafe, or contains unrecognized files.',
        state.emptyDirectoryPath,
        'review',
      ),
    )
  }
  return findings
}

async function inspectTlsSources(
  state: TlsTrustState,
  paths: ReturnType<typeof getTlsTrustPaths>,
): Promise<TlsTrustFinding[]> {
  const findings: TlsTrustFinding[] = []
  for (const source of state.sources) {
    if (source.kind !== 'file' || !source.path) {
      if (source.kind === 'node-ca') {
        const current = filterTlsCertificates(
          await readTlsPlatformRoots(source.name as 'bundled' | 'system', {
            environment:
              source.name === 'system' ? source.environment : undefined,
          }),
          { requireNonEmpty: false, skipNonCa: true },
        ).pem
        if (
          crypto.createHash('sha256').update(current).digest('hex') !==
          source.sha256
        ) {
          findings.push(
            tlsTrustFinding(
              'Node platform CA source changed since the bundle was built.',
              paths.bundlePath,
              'repair',
            ),
          )
        }
      }
      continue
    }
    try {
      const current = await readTlsTrustFile(source.path, {
        optional: source.sha256 === 'missing',
      })
      if (
        source.sha256 === 'missing'
          ? current !== undefined
          : current === undefined ||
            crypto.createHash('sha256').update(current).digest('hex') !==
              source.sha256
      ) {
        findings.push(
          tlsTrustFinding(
            `TLS source changed: ${source.path}`,
            source.path,
            'repair',
          ),
        )
      }
    } catch (error) {
      findings.push(
        tlsTrustFinding(
          `TLS source is no longer readable: ${source.path}`,
          source.path,
          'repair',
        ),
      )
    }
  }
  return findings
}

async function inspectManagedTlsEnvironment(
  env: NodeJS.ProcessEnv,
  state: TlsTrustState,
  paths: ReturnType<typeof getTlsTrustPaths>,
): Promise<TlsTrustFinding[]> {
  const findings: TlsTrustFinding[] = []
  const envCheck = inspectTlsEnvironment(env, {
    platform: process.platform,
    execArgv: [...process.execArgv, ...inheritedTlsExecArgv(env)],
    controlledSslCertDir: paths.emptyDirectoryPath,
  })
  for (const issue of envCheck.errors) {
    findings.push(
      tlsTrustFinding(
        issue,
        'current process environment',
        envCheck.conflicts.includes(issue) ? 'review' : 'repair',
      ),
    )
  }
  for (const name of CA_SOURCE_KEYS) {
    if (env[name] && env[name] !== state.bundlePaths[name]) {
      findings.push(
        tlsTrustFinding(
          `${name} points to an unfiltered trust source.`,
          name,
          'repair',
        ),
      )
    }
  }
  if (
    env['GIT_SSL_CAPATH'] &&
    env['GIT_SSL_CAPATH'] !== state.emptyDirectoryPath
  ) {
    findings.push(
      tlsTrustFinding(
        'GIT_SSL_CAPATH names an unmanaged CA directory.',
        'GIT_SSL_CAPATH',
        'review',
      ),
    )
  } else if (env['GIT_SSL_CAPATH'] !== state.emptyDirectoryPath) {
    findings.push(
      tlsTrustFinding(
        'GIT_SSL_CAPATH does not point to the managed disabled CA directory.',
        'GIT_SSL_CAPATH',
        'repair',
      ),
    )
  }
  if (env['SSL_CERT_FILE'] !== state.bundlePaths['SSL_CERT_FILE']) {
    findings.push(
      tlsTrustFinding(
        'SSL_CERT_FILE does not point to the managed filtered replacement bundle.',
        'SSL_CERT_FILE',
        'repair',
      ),
    )
  }
  if (env['NODE_EXTRA_CA_CERTS'] && !state.bundlePaths['NODE_EXTRA_CA_CERTS']) {
    findings.push(
      tlsTrustFinding(
        'NODE_EXTRA_CA_CERTS remains an unfiltered extra bundle.',
        'NODE_EXTRA_CA_CERTS',
        'repair',
      ),
    )
  }
  if (env['SSL_CERT_DIR'] !== paths.emptyDirectoryPath) {
    findings.push(
      tlsTrustFinding(
        'SSL_CERT_DIR does not point to the managed disabled CA directory.',
        'SSL_CERT_DIR',
        'repair',
      ),
    )
  }
  return findings
}

async function inspectManagedTlsShell(
  state: TlsTrustState,
  paths: ReturnType<typeof getTlsTrustPaths>,
): Promise<TlsTrustFinding[]> {
  const findings: TlsTrustFinding[] = []
  const expectedBlock = paths.rcPath
    ? managedShellBlock(state.emptyDirectoryPath, state.bundlePaths)
    : undefined
  if (expectedBlock && paths.rcPath) {
    try {
      const rc = await readFile(paths.rcPath, 'utf8')
      if (!rc.includes(expectedBlock)) {
        findings.push(
          tlsTrustFinding(
            'Managed shell trust block is missing or has changed.',
            paths.rcPath,
            'repair',
          ),
        )
      }
    } catch {
      findings.push(
        tlsTrustFinding(
          'Managed shell trust file is missing or unreadable.',
          paths.rcPath,
          'repair',
        ),
      )
    }
  } else if (!expectedBlock) {
    findings.push(
      tlsTrustFinding(
        'Persistent shell trust is not supported for this shell.',
        'user shell startup',
        'review',
      ),
    )
  }
  if (process.platform === 'win32') {
    findings.push(
      tlsTrustFinding(
        'Windows shell persistence is not implemented; only this bootstrap process can use the filtered bundle.',
        'Windows user shell',
        'review',
      ),
    )
  }
  return findings
}
