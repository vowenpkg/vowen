/**
 * @file Declarative rule packs (App Frameworks, Auth, AI Agents & QA — Passes
 *   11–20): Spring Boot, Django, Rails, PHP ini, Keycloak, LiteLLM/Ollama,
 *   LangGraph/CrewAI/AutoGen, Docusaurus/MkDocs, Fastlane, and
 *   SonarQube/CodeQL.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { DeclarativeChecker } from './rule-engine.mts'

const HTTP_REMOTE_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u

export const APP_SECURITY_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'spring-boot-config',
    label: 'Spring Boot config',
    target: {
      kind: 'exts',
      exts: ['.properties', '.yml', '.yaml'],
      filter: name =>
        /^application(?:-[a-z0-9_-]+)?\.(?:properties|ya?ml)$/u.test(name),
    },
    rules: [
      {
        rule: 'spring-actuator-wildcard',
        re: /management\.endpoints\.web\.exposure\.include\s*[:=]\s*['"]?\*['"]?/u,
        message:
          'Expose only specific Spring Actuator endpoints instead of "*".',
      },
      {
        rule: 'spring-h2-console-enabled',
        re: /spring\.h2\.console\.enabled\s*[:=]\s*true\b/iu,
        message:
          'Keep spring.h2.console.enabled=false in committed Spring configs.',
      },
      {
        rule: 'spring-ssl-disabled',
        re: /server\.ssl\.enabled\s*[:=]\s*false\b/iu,
        message: 'Do not disable server.ssl.enabled in Spring Boot config.',
      },
      {
        rule: 'spring-hardcoded-password',
        re: /spring\.security\.user\.password\s*[:=]\s*(?!\$\{)[^\s#]+/u,
        message:
          'Use ${...} placeholders instead of literal Spring Security passwords.',
      },
    ],
  }),
  defineLineChecker({
    id: 'django-settings',
    label: 'Django settings',
    target: {
      kind: 'names',
      names: new Set(['settings.py', 'prod.py', 'production.py']),
    },
    rules: [
      {
        rule: 'django-wildcard-allowed-hosts',
        re: /^ALLOWED_HOSTS\s*=\s*\[\s*['"]\*['"]\s*\]/u,
        message:
          'Restrict Django ALLOWED_HOSTS to explicit domain names instead of ["*"].',
      },
      {
        rule: 'django-cors-allow-all',
        re: /^CORS_(?:ALLOW_ALL_ORIGINS|ORIGIN_ALLOW_ALL)\s*=\s*True\b/u,
        message:
          'Configure explicit CORS_ALLOWED_ORIGINS instead of allowing all origins.',
      },
      {
        rule: 'django-insecure-cookie',
        re: /^(?:SESSION|CSRF)_COOKIE_SECURE\s*=\s*False\b/u,
        message:
          'Keep SESSION_COOKIE_SECURE and CSRF_COOKIE_SECURE enabled in Django.',
      },
      {
        rule: 'django-hardcoded-insecure-secret',
        re: /^SECRET_KEY\s*=\s*['"]django-insecure-/u,
        message:
          'Load Django SECRET_KEY from environment; never commit django-insecure-* keys.',
      },
    ],
  }),
  defineLineChecker({
    id: 'rails-config',
    label: 'Rails production config',
    target: {
      kind: 'exact',
      paths: [
        'config/environments/production.rb',
        'config/initializers/cors.rb',
      ],
    },
    rules: [
      {
        rule: 'rails-force-ssl-disabled',
        re: /\bconfig\.force_ssl\s*=\s*false\b/u,
        message: 'Keep config.force_ssl = true in Rails production config.',
      },
      {
        rule: 'rails-local-errors-exposed',
        re: /\bconfig\.consider_all_requests_local\s*=\s*true\b/u,
        message:
          'Keep config.consider_all_requests_local = false in Rails production.',
      },
      {
        rule: 'rails-csrf-disabled',
        re: /\ballow_forgery_protection\s*=\s*false\b/u,
        message: 'Never disable allow_forgery_protection in Rails.',
      },
      {
        rule: 'rails-ssl-verify-none',
        re: /\bOpenSSL::SSL::VERIFY_NONE\b/u,
        message: 'Never set OpenSSL::SSL::VERIFY_NONE in Rails config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'php-ini-config',
    label: 'PHP ini config',
    target: { kind: 'names', names: new Set(['php.ini', '.user.ini']) },
    commentStyle: 'hash-semi',
    rules: [
      {
        rule: 'php-display-errors-on',
        re: /^display_errors\s*=\s*(?:On|1|true)\b/iu,
        message:
          'Set display_errors = Off in php.ini to avoid leaking stack traces.',
      },
      {
        rule: 'php-expose-php-on',
        re: /^expose_php\s*=\s*(?:On|1|true)\b/iu,
        message: 'Set expose_php = Off in php.ini.',
      },
      {
        rule: 'php-allow-url-include-on',
        re: /^allow_url_include\s*=\s*(?:On|1|true)\b/iu,
        message: 'Disable allow_url_include (Off) in php.ini to prevent RFI.',
      },
      {
        rule: 'php-insecure-session-cookie',
        re: /^session\.cookie_(?:secure|httponly)\s*=\s*(?:Off|0|false)\b/iu,
        message:
          'Enable session.cookie_secure and session.cookie_httponly in php.ini.',
      },
    ],
  }),
  defineLineChecker({
    id: 'keycloak-config',
    label: 'Keycloak config',
    target: {
      kind: 'names',
      names: new Set(['keycloak.conf', 'keycloak.json', 'realm-export.json']),
    },
    rules: [
      {
        rule: 'keycloak-ssl-none',
        re: /(?:"(?:sslRequired|ssl-required)"\s*:\s*"none"|hostname-strict\s*=\s*false\b)/iu,
        message: 'Require SSL and strict hostname verification in Keycloak.',
      },
      {
        rule: 'keycloak-audience-unverified',
        re: /"verifyTokenAudience"\s*:\s*false\b/u,
        message: 'Keep verifyTokenAudience: true in Keycloak configs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'ai-runtime-config',
    label: 'LiteLLM/Ollama config',
    target: {
      kind: 'names',
      names: new Set(['litellm_config.yaml', 'litellm.yaml', 'ollama.env']),
    },
    rules: [
      {
        rule: 'ollama-public-bind',
        re: /^OLLAMA_HOST\s*=\s*(?:0\.0\.0\.0|\[::\])/u,
        message:
          'Bind Ollama to 127.0.0.1 instead of exposing it unauthenticated on 0.0.0.0.',
      },
      {
        rule: 'ollama-wildcard-origins',
        re: /^OLLAMA_ORIGINS\s*=\s*\*$/u,
        message: 'Restrict OLLAMA_ORIGINS instead of wildcard "*".',
      },
      {
        rule: 'litellm-hardcoded-api-key',
        re: /\bapi_key\s*:\s*['"]?sk-[A-Za-z0-9_-]{12,}/u,
        message:
          'Use os.environ/... in LiteLLM config instead of committed API keys.',
      },
      {
        rule: 'litellm-ssl-verify-disabled',
        re: /\bssl_verify\s*:\s*false\b/iu,
        message: 'Keep ssl_verify: true in LiteLLM config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'agent-framework-config',
    label: 'Agent framework config',
    target: {
      kind: 'exact',
      paths: ['langgraph.json', 'crewai.yaml', 'autogen.json'],
    },
    rules: [
      {
        rule: 'agent-config-embedded-secret',
        re: /\b(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-[A-Za-z0-9]{20,})\b/u,
        message: 'Never embed API keys or tokens in agent framework configs.',
      },
      {
        rule: 'agent-config-plaintext-http',
        re: HTTP_REMOTE_RE,
        message:
          'Use https:// for remote model/tool endpoints in agent framework configs.',
      },
      {
        rule: 'agent-config-unsandboxed-exec',
        re: /"?use_docker"?\s*[:=]\s*false\b/iu,
        message:
          'Keep sandboxed container execution enabled (use_docker: true) for agent code execution.',
      },
    ],
  }),
  defineLineChecker({
    id: 'docs-site-config',
    label: 'Docusaurus/MkDocs config',
    target: {
      kind: 'root-match',
      pattern: /^(?:mkdocs\.ya?ml|docusaurus\.config\.(?:ts|mts|js|mjs))$/u,
    },
    commentStyle: 'hash-slash',
    rules: [
      {
        rule: 'docs-broken-links-ignored',
        re: /\bonBrokenLinks\s*:\s*['"]ignore['"]/u,
        message:
          'Do not set onBrokenLinks: "ignore" in Docusaurus config; fail builds on broken links.',
      },
      {
        rule: 'mkdocs-strict-disabled',
        re: /^strict\s*:\s*false\b/iu,
        message: 'Keep strict: true in mkdocs.yml to catch broken references.',
      },
      {
        rule: 'docs-plaintext-site-url',
        re: /\b(?:site_url|url)\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for published documentation site_url/url.',
      },
    ],
  }),
  defineLineChecker({
    id: 'fastlane-config',
    label: 'Fastlane config',
    target: {
      kind: 'names',
      names: new Set(['Fastfile', 'Appfile', 'Matchfile']),
    },
    rules: [
      {
        rule: 'fastlane-plaintext-git-url',
        re: /\bgit_url\s*\(?\s*['"]http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message:
          'Use https:// or ssh for Fastlane Match git_url certificate repositories.',
      },
      {
        rule: 'fastlane-curl-pipe-shell',
        re: CURL_PIPE_RE,
        message: 'Avoid piping curl/wget into a shell in Fastlane lanes.',
      },
      {
        rule: 'fastlane-ssl-verify-none',
        re: /(?:SSL_VERIFY_NONE|\bVERIFY_NONE)\b/u,
        message:
          'Do not disable SSL verification (VERIFY_NONE) in Fastlane scripts.',
      },
    ],
  }),
  defineLineChecker({
    id: 'sast-config',
    label: 'SonarQube/CodeQL config',
    target: {
      kind: 'exact',
      paths: [
        'sonar-project.properties',
        '.github/codeql/codeql-config.yml',
        '.github/codeql/codeql-config.yaml',
      ],
    },
    rules: [
      {
        rule: 'sonar-catch-all-exclusions',
        re: /^sonar\.exclusions\s*=\s*(?:\*\*|\*\*\/\*|\*)\s*$/u,
        message:
          'Do not disable SonarQube analysis repo-wide with wildcard sonar.exclusions.',
      },
      {
        rule: 'sonar-hardcoded-token',
        re: /^sonar\.(?:login|token|password)\s*=\s*(?!\$)\S+/u,
        message:
          'Pass SonarQube tokens via CI environment variables instead of sonar-project.properties.',
      },
      {
        rule: 'sonar-plaintext-host',
        re: /^sonar\.host\.url\s*=\s*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for sonar.host.url.',
      },
      {
        rule: 'codeql-default-queries-disabled',
        re: /^disable-default-queries\s*:\s*true\b/iu,
        message: 'Keep default security queries enabled in CodeQL config.',
      },
    ],
  }),
]
