/*
 * @file CI + integration + workspace opt-ins of the vowen config:
 *   GitHub Actions workflows, Claude Code agents/skills, pnpm-workspace.yaml
 *   derived settings, and GitHub-related vowen config.
 */

import { Type } from '@sinclair/typebox'

// ---------------------------------------------------------------------------
// Workflows block — GitHub Actions opt-ins.
// ---------------------------------------------------------------------------

export const WorkflowsSchema = Type.Object(
  {
    ci: Type.Optional(
      Type.Boolean({ description: 'Ship `.github/workflows/ci-gates.yml`.' }),
    ),
    provenance: Type.Optional(
      Type.Boolean({
        description:
          'Repo publishes with npm provenance (OIDC). Hint for setup helpers; not enforced by the checker today.',
      }),
    ),
    requirePinnedFullSha: Type.Optional(
      Type.Boolean({
        description:
          'Enforce 40-char SHA pins on every `uses:` ref. Defaults to true; an opt-out is reserved for special cases (e.g. workflow-dispatch test rigs) and currently has no consumer.',
      }),
    ),
  },
  { description: 'CI workflow opt-ins.' },
)

// ---------------------------------------------------------------------------
// Claude Code block — opt-in agents/skills/commands.
// ---------------------------------------------------------------------------

export const ClaudeSchema = Type.Object(
  {
    includeSecurityScanSkill: Type.Optional(
      Type.Boolean({
        description: 'Ship `.claude/skills/vowen/scanning-security/SKILL.md`.',
      }),
    ),
    includeSharedSkills: Type.Optional(
      Type.Boolean({
        description:
          'Ship `.claude/skills/vowen/_shared/*` — env-check, path-guard-rule, report-format, security-tools, verify-build.',
      }),
    ),
    includeUpdatingSkill: Type.Optional(
      Type.Boolean({
        description:
          'Ship the dependency-update skill. Reserved — no consumer wired today.',
      }),
    ),
  },
  { description: 'Claude Code opt-ins.' },
)

// ---------------------------------------------------------------------------
// Workspace block — pnpm-workspace.yaml derived settings.
// ---------------------------------------------------------------------------

export const WorkspaceSchema = Type.Object(
  {
    allowBuilds: Type.Optional(
      Type.Record(Type.String(), Type.Boolean(), {
        description:
          'pnpm `onlyBuiltDependencies` allowlist. Map a package name to true/false to grant/deny build scripts.',
      }),
    ),
    blockExoticSubdeps: Type.Optional(
      Type.Boolean({
        description:
          'Refuse transitive git/tarball subdeps (direct git deps still allowed). Required true; the field exists so a repo can document the intent locally.',
      }),
    ),
    catalogDriftIgnore: Type.Optional(
      Type.Array(Type.String(), {
        description: 'Package patterns exempt from catalog drift checks.',
      }),
    ),
    minimumReleaseAge: Type.Optional(
      Type.Integer({
        minimum: 0,
        description:
          'Soak time in minutes before installing freshly-published packages. Vowen default 10080 (= 7 days).',
      }),
    ),
    minimumReleaseAgeExclude: Type.Optional(
      Type.Array(Type.String(), {
        description:
          'Scopes / package patterns exempt from the soak time. vowen-owned scopes typically listed here.',
      }),
    ),
    resolutionMode: Type.Optional(
      Type.Union([Type.Literal('highest'), Type.Literal('lowest-direct')], {
        description: 'pnpm `resolutionMode`. Vowen default `highest`.',
      }),
    ),
    trustPolicy: Type.Optional(
      Type.Union([Type.Literal('no-downgrade'), Type.Literal('match-spec')], {
        description: 'pnpm `trustPolicy`. Vowen default `no-downgrade`.',
      }),
    ),
  },
  {
    description:
      'pnpm-workspace.yaml setting hints. The runner reads from the YAML; this block exists for repos that prefer to declare intent in JSON.',
  },
)

// ---------------------------------------------------------------------------
// GitHub-related config. Lives in our own JSON file (not .github/*.yml)
// because the vowen rule is "JSON not YAML for configs we own."
// ---------------------------------------------------------------------------

export const GithubSchema = Type.Object(
  {
    disableGithubActionsSecurity: Type.Optional(
      Type.Boolean({
        description:
          'Declare the permanent GitHub disable-github-actions-security custom property. True exempts this repository from the organization-required Actions security audit; false restores that requirement. Omission preserves the live value, defaulting unset values to false. This does not disable repository CI, signing workflows, or GitHub Actions.',
      }),
    ),
    doesntTouchCustomers: Type.Optional(
      Type.Boolean({
        description:
          'Declare the permanent GitHub doesnt-touch-customers custom property. Set true when repository code does not touch customer data and customers do not interact with this repository. Public repositories with true do not need the temporary customer review exemption for admin push. Explicit false enforces customer review protection. Omission preserves the live classification, defaulting unset values to false. This does not disable the separate Actions security policy.',
      }),
    ),
    apps: Type.Optional(
      Type.Array(Type.String(), {
        description:
          'GitHub App slugs that must be installed on the repo (e.g. `cursor`, `vowen-security`, `vowen-trufflehog`). Audited by `.vowen/scripts/lint/github-settings.mts` — apps whose installation cannot be reliably detected via check-suites are trusted via this manifest.',
      }),
    ),
    codeql: Type.Optional(
      Type.Boolean({
        description:
          'Opt into vowen-managed CodeQL scanning and conditional workflow delivery. Absent or false disables delivery. Initial sync preserves custom workflows and removes byte-identical managed copies. Cloud setup transitions require an authenticated local administrator; this flag grants no bot permissions.',
      }),
    ),
    ciFix: Type.Optional(
      Type.Object(
        {
          mode: Type.Literal('observe'),
          repositoryId: Type.Integer({ minimum: 1 }),
          controllerAppId: Type.Integer({ minimum: 1 }),
          controllerInstallationId: Type.Integer({ minimum: 1 }),
        },
        {
          additionalProperties: false,
          description:
            'Opt in to observation-only CI fix receipts after repository and minted App identity match these authenticated IDs. This setting never enables repair admission or dispatch.',
        },
      ),
    ),
    protectedBranches: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        description:
          'Exact branch names that require Vowen-managed pull request approval. New commits dismiss prior approvals. The Vowen ruleset sweep reads and enforces these branches.',
      }),
    ),
  },
  {
    description: 'GitHub-related vowen config.',
  },
)
