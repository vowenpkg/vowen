import crypto from 'node:crypto'

// Homebrew's pinned CA formula excludes these keys: https://github.com/Homebrew/homebrew-core/blob/d02b8762f4a29859c47a635a0d2683223fea9812/Formula/c/ca-certificates.rb
export const DISTRUSTED_CA_SPKI_SHA256 = [
  '8d417db2dd8bf5e3084d1e3f196d583849d81bdd4c00c70b9d39369e96b8c782',
  'bd153ed7b0434f6886b17bce8bbe84ed340c7132d702a8f4fa318f756ecbd6f3',
  'c619e4780ed8e0abeda24ad732567de4383a7ea941338f6d1a7d1b49ac792fe9',
] as const

const DISTRUSTED_SPKI_SHA256 = new Set<string>(DISTRUSTED_CA_SPKI_SHA256)

const CERTIFICATE_PATTERN =
  /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g
const PRIVATE_KEY_PATTERN = /-----BEGIN [^-]*PRIVATE KEY-----/

export type FilteredTlsCertificates = {
  pem: string
  certificates: string[]
  rejectedFingerprints: string[]
}

export type TlsEnvironmentInspection = {
  ok: boolean
  conflicts: string[]
  errors: string[]
  warnings: string[]
}

function extractCertificatePems(
  body: string,
  options?: { requireNonEmpty?: boolean | undefined } | undefined,
): string[] {
  const config = { __proto__: null, ...options }
  if (PRIVATE_KEY_PATTERN.test(body)) {
    throw new Error(
      'TLS trust input contains private key material; provide public CA certificates only.',
    )
  }

  const certificates = body.match(CERTIFICATE_PATTERN) ?? []
  const residue = body
    .replace(CERTIFICATE_PATTERN, '')
    .split(/\r?\n/)
    .filter(line => line.trim() && !line.trimStart().startsWith('#'))
    .join('\n')
    .trim()
  if (residue) {
    throw new Error(
      'TLS trust input contains data outside PEM certificates; provide a public CA PEM bundle.',
    )
  }
  if (!certificates.length) {
    if (config.requireNonEmpty === false && !body.trim()) {
      return []
    }
    throw new Error(
      'TLS trust input has no PEM CA certificates; provide a valid public CA bundle.',
    )
  }
  return certificates
}

function parseTlsCertificate(
  pem: string,
  options?: { skipNonCa?: boolean | undefined } | undefined,
): {
  certificate?: crypto.X509Certificate | undefined
  rejectedFingerprint?: string | undefined
} {
  const config = { __proto__: null, ...options }
  let certificate: crypto.X509Certificate
  try {
    certificate = new crypto.X509Certificate(pem)
  } catch {
    throw new Error(
      'TLS trust input contains a malformed certificate; provide a valid public CA PEM bundle.',
    )
  }
  const spki = certificate.publicKey.export({ type: 'spki', format: 'der' })
  const fingerprint = crypto.createHash('sha256').update(spki).digest('hex')
  if (DISTRUSTED_SPKI_SHA256.has(fingerprint)) {
    return { rejectedFingerprint: fingerprint }
  }
  if (!certificate.ca) {
    if (config.skipNonCa) {
      return {}
    }
    throw new Error(
      'TLS trust input contains a non-CA certificate; provide CA certificates only.',
    )
  }
  return { certificate }
}

export function filterTlsCertificates(
  body: string,
  options: {
    requireNonEmpty?: boolean | undefined
    skipNonCa?: boolean | undefined
  } = {},
): FilteredTlsCertificates {
  const pems = extractCertificatePems(body, options)
  if (!pems.length) {
    return { pem: '', certificates: [], rejectedFingerprints: [] }
  }
  const accepted: string[] = []
  const rejectedFingerprints: string[] = []
  const seen = new Set<string>()
  for (const pem of pems) {
    const parsed = parseTlsCertificate(pem, { skipNonCa: options.skipNonCa })
    if (parsed.rejectedFingerprint) {
      rejectedFingerprints.push(parsed.rejectedFingerprint)
      continue
    }
    if (!parsed.certificate) {
      continue
    }
    const certificateFingerprint = crypto
      .createHash('sha256')
      .update(parsed.certificate.raw)
      .digest('hex')
    if (!seen.has(certificateFingerprint)) {
      seen.add(certificateFingerprint)
      accepted.push(pem.trim())
    }
  }

  if (!accepted.length && options.requireNonEmpty !== false) {
    throw new Error(
      'TLS trust input has no trusted CA certificates after policy filtering.',
    )
  }
  return {
    pem: accepted.length ? `${accepted.join('\n')}\n` : '',
    certificates: accepted,
    rejectedFingerprints,
  }
}

function optionTokens(value: string | undefined): string[] {
  if (!value) {
    return []
  }
  const tokens: string[] = []
  let token = ''
  let quote = ''
  let escaped = false
  for (const character of value) {
    if (escaped) {
      token += character
      escaped = false
    } else if (character === '\\' && quote !== "'") {
      escaped = true
    } else if (quote) {
      if (character === quote) {
        quote = ''
      } else {
        token += character
      }
    } else if (character === "'" || character === '"') {
      quote = character
    } else if (/\s/.test(character)) {
      if (token) {
        tokens.push(token)
        token = ''
      }
    } else {
      token += character
    }
  }
  if (token) {
    tokens.push(token)
  }
  return tokens
}

function inspectNodeOptions(
  args: string[],
): Pick<TlsEnvironmentInspection, 'conflicts' | 'errors'> {
  const conflicts: string[] = []
  const errors: string[] = []
  const conflictingFlags = args.filter(argument => {
    // The alternatives detect the OpenSSL opt-out, bundled CA, and system CA flags.
    return /^--(?:no[-_]use[-_]openssl[-_]ca|use[-_]bundled[-_]ca|use[-_]system[-_]ca)(?:=|$)/.test(
      argument,
    )
  })
  if (conflictingFlags.length) {
    conflicts.push(...conflictingFlags)
    errors.push(
      `Node TLS startup flags conflict with the filtered CA policy: ${conflictingFlags.join(', ')}.`,
    )
  }
  if (!args.some(argument => /^--use[-_]openssl[-_]ca$/.test(argument))) {
    errors.push('Node startup options must include --use-openssl-ca.')
  }
  const rejectUnauthorizedIndex = args.findIndex(argument =>
    /^--tls-reject[-_]unauthorized(?:=|$)/.test(argument),
  )
  const rejectUnauthorizedFlag = args[rejectUnauthorizedIndex]
  if (
    rejectUnauthorizedIndex >= 0 &&
    rejectUnauthorizedFlag !== undefined &&
    (/^--tls-reject[-_]unauthorized=0$/.test(rejectUnauthorizedFlag) ||
      args[rejectUnauthorizedIndex + 1] === '0')
  ) {
    conflicts.push(rejectUnauthorizedFlag)
    errors.push('Node startup options disable TLS certificate checks.')
  }
  return { conflicts, errors }
}

function inspectVerificationEnvironment(
  env: NodeJS.ProcessEnv,
): Pick<TlsEnvironmentInspection, 'conflicts' | 'errors'> {
  const conflicts: string[] = []
  const errors: string[] = []
  if (env['NODE_TLS_REJECT_UNAUTHORIZED'] === '0') {
    conflicts.push('NODE_TLS_REJECT_UNAUTHORIZED=0')
    errors.push(
      'NODE_TLS_REJECT_UNAUTHORIZED=0 disables TLS certificate checks.',
    )
  }
  if (env['NODE_USE_SYSTEM_CA'] === '1') {
    conflicts.push('NODE_USE_SYSTEM_CA=1')
    errors.push(
      'NODE_USE_SYSTEM_CA=1 adds system roots outside the filtered CA bundle.',
    )
  }
  const gitVerify = env['GIT_SSL_NO_VERIFY']
  if (
    gitVerify !== undefined &&
    !/^(?:0|false|no|off)$/i.test(gitVerify.trim())
  ) {
    conflicts.push('GIT_SSL_NO_VERIFY disables certificate checks')
    errors.push('GIT_SSL_NO_VERIFY disables TLS certificate checks.')
  }
  if (/^(?:0|false)$/i.test(env['CARGO_HTTP_SSL_VERIFY']?.trim() ?? '')) {
    conflicts.push('CARGO_HTTP_SSL_VERIFY disables certificate checks')
    errors.push('CARGO_HTTP_SSL_VERIFY disables TLS certificate checks.')
  }
  if (env['UV_INSECURE_HOST'] !== undefined) {
    conflicts.push('UV_INSECURE_HOST disables certificate checks for a host')
    errors.push('UV_INSECURE_HOST bypasses TLS verification for a host.')
  }
  return { conflicts, errors }
}

function inspectCertificateDirectory(
  env: NodeJS.ProcessEnv,
  controlledSslCertDir: string | undefined,
): Pick<TlsEnvironmentInspection, 'conflicts' | 'errors' | 'warnings'> {
  const conflicts: string[] = []
  const errors: string[] = []
  const warnings: string[] = []
  const sslCertDir = env['SSL_CERT_DIR']
  if (!sslCertDir) {
    errors.push(
      'SSL_CERT_DIR must point to the managed empty certificate directory.',
    )
  } else if (controlledSslCertDir && sslCertDir !== controlledSslCertDir) {
    conflicts.push('SSL_CERT_DIR is not the managed empty directory')
    errors.push(
      'SSL_CERT_DIR does not point to the managed empty certificate directory.',
    )
  } else if (!controlledSslCertDir) {
    conflicts.push('SSL_CERT_DIR is not verified empty')
    warnings.push(
      'SSL_CERT_DIR requires validation as an empty certificate directory.',
    )
  }
  return { conflicts, errors, warnings }
}

export function inspectTlsEnvironment(
  env: NodeJS.ProcessEnv,
  options: {
    platform?: string | undefined
    execArgv?: string[] | undefined
    controlledSslCertDir?: string | undefined
  } = {},
): TlsEnvironmentInspection {
  const config = { __proto__: null, ...options }
  const args = [
    ...optionTokens(env['NODE_OPTIONS']),
    ...(config.execArgv ?? []),
  ]
  const parts = [inspectNodeOptions(args), inspectVerificationEnvironment(env)]
  const conflicts = parts.flatMap(part => part.conflicts)
  const errors = parts.flatMap(part => part.errors)
  const directory = inspectCertificateDirectory(
    env,
    config.controlledSslCertDir,
  )
  conflicts.push(...directory.conflicts)
  errors.push(...directory.errors)
  const warnings = [...directory.warnings]
  if (config.platform === 'win32') {
    warnings.push(
      'Windows TLS trust persistence needs runtime-specific verification before it can be reported as enforced.',
    )
  }
  return {
    ok: errors.length === 0 && conflicts.length === 0,
    conflicts,
    errors,
    warnings,
  }
}
