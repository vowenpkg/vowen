/**
 * Vowen skill taxonomy and the canonical cross-skill routing graph.
 */

export const SKILL_FAMILIES = [
  'orient',
  'plan',
  'build',
  'review',
  'security',
  'ship',
  'vowen',
  'maintain',
  'design',
] as const

export type SkillFamily = (typeof SKILL_FAMILIES)[number]
export type SkillMode = 'read-only' | 'mutating' | 'mixed'

export interface SkillDefinition {
  family: SkillFamily
  mode: SkillMode
}

/**
 * Every vowen skill is classified exactly once.
 */
export const VOWEN_SKILL_CATALOG: Readonly<
  // The skill catalog is a config document keyed by skill name.
  // oxlint-disable-next-line vowen/prefer-refined-record -- config doc
  Record<string, SkillDefinition>
> = {
  'agent-ci': { family: 'ship', mode: 'mixed' },
  'auditing-api-surface': { family: 'review', mode: 'read-only' },
  'auditing-gha': { family: 'security', mode: 'read-only' },
  'authoring-charts': { family: 'design', mode: 'mutating' },
  'authoring-spec': { family: 'plan', mode: 'mutating' },
  'building-tdd': { family: 'build', mode: 'mutating' },
  'syncing-vowen-lib-release': { family: 'vowen', mode: 'mutating' },
  'cleaning-ci': { family: 'maintain', mode: 'mutating' },
  'codifying-disciplines': { family: 'vowen', mode: 'mixed' },
  'codifying-footguns': { family: 'vowen', mode: 'mixed' },
  'consolidating-commits': { family: 'ship', mode: 'mutating' },
  'creating-guards': { family: 'build', mode: 'mutating' },
  'decomposing-tickets': { family: 'plan', mode: 'mutating' },
  'deduping-dependencies': { family: 'maintain', mode: 'mutating' },
  'delegating-execution': { family: 'plan', mode: 'mutating' },
  'designing-interfaces': { family: 'design', mode: 'mixed' },
  'diagnosing-bugs': { family: 'build', mode: 'mixed' },
  'driving-cursor-bugbot': { family: 'review', mode: 'mutating' },
  'explicit-state-machines': { family: 'build', mode: 'mutating' },
  'extracting-design-systems': { family: 'design', mode: 'mutating' },
  fix: { family: 'ship', mode: 'mutating' },
  fuzzing: { family: 'build', mode: 'mutating' },
  'gh-stack': { family: 'ship', mode: 'mutating' },
  'grilling-plan': { family: 'plan', mode: 'read-only' },
  'grooming-backlog': { family: 'plan', mode: 'mutating' },
  'guarding-paths': { family: 'build', mode: 'mutating' },
  'handing-off': { family: 'orient', mode: 'mutating' },
  'html-report': { family: 'design', mode: 'mutating' },
  improve: { family: 'plan', mode: 'read-only' },
  'improving-web-interfaces': { family: 'design', mode: 'mutating' },
  'locking-down-agent-calls': { family: 'security', mode: 'mutating' },
  'looping-quality': { family: 'review', mode: 'mutating' },
  'managing-pnpm-workspaces': { family: 'maintain', mode: 'mutating' },
  'managing-worktrees': { family: 'vowen', mode: 'mutating' },
  map: { family: 'orient', mode: 'read-only' },
  'measuring-ecosystem-impact': { family: 'maintain', mode: 'read-only' },
  'migrating-rule-packs': { family: 'build', mode: 'mutating' },
  'modern-web-guidance': { family: 'design', mode: 'mutating' },
  'onboarding-vowen-member': { family: 'vowen', mode: 'mutating' },
  'opening-pr': { family: 'ship', mode: 'mutating' },
  'optimizing-compiler-performance': { family: 'build', mode: 'mutating' },
  'optimizing-cpp-performance': { family: 'build', mode: 'mutating' },
  'optimizing-go-performance': { family: 'build', mode: 'mutating' },
  'optimizing-javascript-performance': { family: 'build', mode: 'mutating' },
  'optimizing-memory-performance': { family: 'build', mode: 'mutating' },
  'optimizing-node-native-performance': { family: 'build', mode: 'mutating' },
  'optimizing-parser-performance': { family: 'build', mode: 'mutating' },
  'optimizing-performance': { family: 'build', mode: 'mutating' },
  'optimizing-react-interfaces': { family: 'design', mode: 'mutating' },
  'optimizing-rust-performance': { family: 'build', mode: 'mutating' },
  'optimizing-submodules': { family: 'maintain', mode: 'mutating' },
  'optimizing-webassembly-performance': { family: 'build', mode: 'mutating' },
  'patching-findings': { family: 'security', mode: 'mutating' },
  'plugging-promise-race': { family: 'build', mode: 'mutating' },
  'pnpm-run-flags': { family: 'maintain', mode: 'read-only' },
  prose: { family: 'orient', mode: 'mutating' },
  'publishing-a-package': { family: 'ship', mode: 'mutating' },
  pushing: { family: 'ship', mode: 'mutating' },
  'recording-ui-walkthroughs': { family: 'design', mode: 'mutating' },
  'refreshing-history': { family: 'vowen', mode: 'mutating' },
  'rendering-chromium-to-png': { family: 'design', mode: 'read-only' },
  'reordering-release-bump': { family: 'ship', mode: 'mutating' },
  'researching-recency': { family: 'orient', mode: 'read-only' },
  'reviewing-code': { family: 'review', mode: 'read-only' },
  'reviewing-test-quality': { family: 'review', mode: 'mutating' },
  'reviewing-web-interfaces': { family: 'design', mode: 'read-only' },
  'running-test262': { family: 'review', mode: 'read-only' },
  'scanning-quality': { family: 'review', mode: 'mixed' },
  'scanning-security': { family: 'security', mode: 'read-only' },
  'scanning-vulns': { family: 'security', mode: 'read-only' },
  'setting-up-private-github-apps': { family: 'security', mode: 'mixed' },
  'setup-repo': { family: 'orient', mode: 'mutating' },
  spend: { family: 'orient', mode: 'read-only' },
  'squashing-history': { family: 'vowen', mode: 'mutating' },
  'status-updates': { family: 'maintain', mode: 'mutating' },
  'testing-web-interfaces': { family: 'design', mode: 'mutating' },
  'testing-terminal-interfaces': { family: 'design', mode: 'mutating' },
  'threat-modeling': { family: 'security', mode: 'mixed' },
  'tidying-files': { family: 'maintain', mode: 'mutating' },
  'tidying-rolldown-bundles': { family: 'maintain', mode: 'mutating' },
  'tidying-worktrees': { family: 'vowen', mode: 'mutating' },
  'triaging-findings': { family: 'security', mode: 'read-only' },
  'trimming-bundle': { family: 'maintain', mode: 'mutating' },
  updating: { family: 'maintain', mode: 'mutating' },
  'updating-coverage': { family: 'maintain', mode: 'mutating' },
  'updating-daily': { family: 'maintain', mode: 'mutating' },
  'updating-hooks-dry': { family: 'maintain', mode: 'read-only' },
  'updating-inline-actions': { family: 'maintain', mode: 'mutating' },
  'updating-lockstep': { family: 'maintain', mode: 'mutating' },
  'updating-pricing': { family: 'maintain', mode: 'mutating' },
  'updating-security': { family: 'security', mode: 'mutating' },
  'ui-sdk': { family: 'design', mode: 'mutating' },
  'using-jev': { family: 'build', mode: 'mixed' },
  'v8-null-prototype': { family: 'build', mode: 'mutating' },
  'writing-disclosures': { family: 'ship', mode: 'mutating' },
  'writing-fast-tests': { family: 'build', mode: 'mutating' },
  'writing-handoffs': { family: 'ship', mode: 'mutating' },
}

/**
 * Cross-family routes that must remain visible as direct SKILL.md links.
 */
/**
 * Vowen skills that operate ON the vowen, not on a member's own code, and
 * reference vowen-only machinery such as `scripts/repo/*`. They live in
 * the vowen's own `.claude/skills/vowen/` but are intentionally omitted
 * from member repos by the sync. The skill-system coherence check honors
 * this list so members don't fail for a skill they are not supposed to carry.
 */
export const VOWEN_ONLY_SKILLS: readonly string[] = [
  'syncing-vowen-lib-release',
  'onboarding-vowen-member',
]

export const SKILL_HANDOFFS: Readonly<Record<string, readonly string[]>> = {
  'agent-ci': ['fix'],
  'authoring-spec': ['grilling-plan', 'decomposing-tickets', 'building-tdd'],
  'building-tdd': ['reviewing-code', 'pushing'],
  'decomposing-tickets': ['opening-pr'],
  'handing-off': ['writing-handoffs'],
  'modern-web-guidance': [
    'designing-interfaces',
    'improving-web-interfaces',
    'testing-web-interfaces',
  ],
  'opening-pr': ['pushing', 'prose'],
  'patching-findings': ['pushing'],
  pushing: ['fix', 'agent-ci'],
  'scanning-quality': ['looping-quality', 'patching-findings'],
  'scanning-vulns': ['triaging-findings'],
  'triaging-findings': ['patching-findings'],
  'ui-sdk': [
    'designing-interfaces',
    'improving-web-interfaces',
    'modern-web-guidance',
  ],
  updating: ['updating-security'],
}
