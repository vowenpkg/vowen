/**
 * @file Declarative rule packs (Passes 11–20): mobile, desktop, BaaS/ORM,
 *   notebooks, polyglot JVM/Haskell, and VPN security configs (Android, iOS,
 *   Tauri/Capacitor, Firebase, Supabase, Prisma, Drizzle/TypeORM, Jupyter,
 *   Scala/sbt, OpenVPN/WireGuard).
 */

import { defineJsoncChecker, defineLineChecker } from './rule-engine.mts'
import type { DeclarativeChecker } from './rule-engine.mts'

const HTTP_REMOTE_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

function asObj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export const PLATFORM_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'android-manifest',
    label: 'AndroidManifest.xml',
    target: { kind: 'names', names: new Set(['AndroidManifest.xml']) },
    commentStyle: 'xml',
    rules: [
      {
        rule: 'android-debuggable-true',
        re: /android:debuggable\s*=\s*"true"/u,
        message:
          'Never hardcode android:debuggable="true" in AndroidManifest.xml.',
      },
      {
        rule: 'android-allow-backup-true',
        re: /android:allowBackup\s*=\s*"true"/u,
        message:
          'Set android:allowBackup="false" unless encrypted backup rules are explicitly configured.',
      },
      {
        rule: 'android-cleartext-traffic',
        re: /android:usesCleartextTraffic\s*=\s*"true"/u,
        message:
          'Disallow cleartext HTTP traffic (android:usesCleartextTraffic="false").',
      },
    ],
  }),
  defineLineChecker({
    id: 'ios-info-plist',
    label: 'iOS Info.plist',
    target: { kind: 'names', names: new Set(['Info.plist']) },
    commentStyle: 'xml',
    rules: [
      {
        rule: 'ios-ats-arbitrary-loads',
        re: /<key>\s*NSAllowsArbitraryLoads(?:InWebContent)?\s*<\/key>/u,
        message:
          'Do not disable iOS App Transport Security via NSAllowsArbitraryLoads.',
      },
      {
        rule: 'ios-ats-insecure-http-exception',
        re: /<key>\s*NSExceptionAllowsInsecureHTTPLoads\s*<\/key>/u,
        message:
          'Avoid NSExceptionAllowsInsecureHTTPLoads in Info.plist; serve endpoints over HTTPS.',
      },
    ],
  }),
  defineJsoncChecker({
    id: 'tauri-capacitor-config',
    label: 'Tauri/Capacitor config',
    target: {
      kind: 'names',
      names: new Set(['tauri.conf.json', 'capacitor.config.json']),
    },
    invalidRule: 'invalid-desktop-mobile-config',
    rules: [
      {
        rule: 'tauri-csp-disabled',
        check: doc => {
          const sec =
            asObj(asObj(doc['tauri'])?.['security']) ??
            asObj(asObj(doc['app'])?.['security'])
          return sec && sec['csp'] === null
            ? 'Do not set security.csp: null in tauri.conf.json.'
            : undefined
        },
      },
      {
        rule: 'tauri-allowlist-all',
        check: doc => {
          const allowlist = asObj(asObj(doc['tauri'])?.['allowlist'])
          return allowlist?.['all'] === true
            ? 'Scope tauri.allowlist explicitly instead of allowlist.all: true.'
            : undefined
        },
      },
      {
        rule: 'capacitor-cleartext-enabled',
        check: doc => {
          const server = asObj(doc['server'])
          const android = asObj(doc['android'])
          return server?.['cleartext'] === true ||
            android?.['allowMixedContent'] === true
            ? 'Disallow cleartext/mixed HTTP content in capacitor.config.json.'
            : undefined
        },
      },
    ],
  }),
  defineLineChecker({
    id: 'firebase-rules',
    label: 'Firebase security rules',
    target: {
      kind: 'names',
      names: new Set([
        'firestore.rules',
        'storage.rules',
        'database.rules.json',
      ]),
    },
    commentStyle: 'slash',
    rules: [
      {
        rule: 'firebase-open-rules',
        re: /allow\s+(?:read|write|read\s*,\s*write)\s*:\s*if\s+true\b/u,
        message:
          'Never deploy wide-open Firebase rules ("if true"); require authentication/authorization.',
      },
      {
        rule: 'firebase-rtdb-open-rules',
        re: /"\.(?:read|write)"\s*:\s*(?:true|"true")/u,
        message:
          'Never set ".read": true or ".write": true in Firebase Realtime Database rules.',
      },
    ],
  }),
  defineLineChecker({
    id: 'supabase-config',
    label: 'Supabase config',
    target: { kind: 'exact', paths: ['supabase/config.toml'] },
    rules: [
      {
        rule: 'supabase-anonymous-signin',
        re: /^enable_anonymous_sign_ins\s*=\s*true\b/iu,
        message:
          'Keep enable_anonymous_sign_ins = false unless explicitly audited.',
      },
      {
        rule: 'supabase-unconfirmed-email-change',
        re: /^double_confirm_changes\s*=\s*false\b/iu,
        message: 'Keep double_confirm_changes = true in supabase/config.toml.',
      },
      {
        rule: 'supabase-hardcoded-jwt-secret',
        re: /^jwt_secret\s*=\s*"(?!env\()[^"]{8,}"/iu,
        message:
          'Reference env(...) for jwt_secret in supabase/config.toml instead of committing a literal.',
      },
    ],
  }),
  defineLineChecker({
    id: 'prisma-schema',
    label: 'Prisma schema',
    target: { kind: 'names', names: new Set(['schema.prisma']) },
    commentStyle: 'slash',
    rules: [
      {
        rule: 'prisma-hardcoded-database-url',
        re: /^url\s*=\s*"(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^"]+"/iu,
        message:
          'Use env("DATABASE_URL") instead of hardcoding database URLs in schema.prisma.',
      },
      {
        rule: 'prisma-ssl-disabled',
        re: /\bsslmode=disable\b/iu,
        message: 'Do not disable SSL (sslmode=disable) in schema.prisma.',
      },
    ],
  }),
  defineLineChecker({
    id: 'drizzle-typeorm-config',
    label: 'Drizzle/TypeORM config',
    target: {
      kind: 'root-match',
      pattern: /^(?:drizzle\.config\.(?:ts|mts|js|mjs)|ormconfig\.json)$/u,
    },
    commentStyle: 'slash',
    rules: [
      {
        rule: 'orm-synchronize-enabled',
        re: /"?synchronize"?\s*:\s*true\b/u,
        message:
          'Avoid synchronize: true in TypeORM config; use explicit migrations.',
      },
      {
        rule: 'orm-tls-disabled',
        re: /(?:"?rejectUnauthorized"?\s*:\s*false\b|"?ssl"?\s*:\s*false\b)/u,
        message:
          'Keep TLS verification enabled in Drizzle/TypeORM database config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'jupyter-config',
    label: 'Jupyter server config',
    target: {
      kind: 'names',
      names: new Set([
        'jupyter_notebook_config.py',
        'jupyter_server_config.py',
        'jupyter_lab_config.py',
      ]),
    },
    rules: [
      {
        rule: 'jupyter-allow-root',
        re: /\.allow_root\s*=\s*True\b/u,
        message: 'Do not set allow_root = True in Jupyter config.',
      },
      {
        rule: 'jupyter-empty-token',
        re: /\.token\s*=\s*['"]['"]/u,
        message: 'Never disable Jupyter authentication with an empty token.',
      },
      {
        rule: 'jupyter-xsrf-disabled',
        re: /\.disable_check_xsrf\s*=\s*True\b/u,
        message:
          'Keep Jupyter XSRF protection enabled (disable_check_xsrf = False).',
      },
    ],
  }),
  defineLineChecker({
    id: 'scala-sbt-config',
    label: 'Scala sbt / Haskell stack config',
    target: {
      kind: 'names',
      names: new Set(['build.sbt', 'plugins.sbt', 'stack.yaml']),
    },
    commentStyle: 'slash',
    rules: [
      {
        rule: 'sbt-plaintext-http-resolver',
        re: HTTP_REMOTE_RE,
        message: 'Use https:// for sbt/Stack repository and resolver URLs.',
      },
      {
        rule: 'sbt-insecure-protocol',
        re: /\ballowInsecureProtocol\b/u,
        message: 'Do not enable allowInsecureProtocol in build.sbt.',
      },
      {
        rule: 'sbt-snapshot-plugin',
        re: /addSbtPlugin\([^\n]*-SNAPSHOT"/u,
        message:
          'Pin sbt plugins to immutable releases instead of -SNAPSHOT versions.',
      },
    ],
  }),
  defineLineChecker({
    id: 'vpn-config',
    label: 'OpenVPN/WireGuard config',
    target: {
      kind: 'exts',
      exts: ['.ovpn', '.conf'],
      filter: name => name.endsWith('.ovpn') || /^wg\d+\.conf$/u.test(name),
    },
    rules: [
      {
        rule: 'vpn-weak-cipher',
        re: /^cipher\s+(?:BF-CBC|DES|RC2|NONE)\b/iu,
        message:
          'Use AEAD ciphers (AES-256-GCM / CHACHA20-POLY1305) in OpenVPN config.',
      },
      {
        rule: 'vpn-weak-digest',
        re: /^auth\s+(?:MD5|SHA1|none)\b/iu,
        message:
          'Use SHA256 or SHA512 digest authentication in OpenVPN config.',
      },
      {
        rule: 'vpn-weak-tls',
        re: /^tls-version-min\s+1\.[01]\b/iu,
        message: 'Require tls-version-min 1.2 or higher in OpenVPN config.',
      },
      {
        rule: 'wireguard-committed-private-key',
        re: /^PrivateKey\s*=\s*[A-Za-z0-9+/]{42,44}=?\s*$/u,
        message:
          'Never commit WireGuard PrivateKey material in repository configs.',
      },
    ],
  }),
]
