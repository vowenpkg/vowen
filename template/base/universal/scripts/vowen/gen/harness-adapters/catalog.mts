import path from 'node:path'

// Pointer body for the frontmatter hosts and the Windows symlink fallback. Tiny
// on purpose — the rules live in AGENTS.md and are never copied.
const POINTER_TEXT =
  'The authoritative engineering rules for this repository are in ' +
  '`./AGENTS.md` (`./CLAUDE.md` imports the same file). Read and follow them.\n'

export const POINTER_BODY = '# Engineering rules\n\n' + POINTER_TEXT

// Cursor `.mdc` wants frontmatter for an always-on rule; `@AGENTS.md` pulls the
// file in where the host resolves references.
const CURSOR_MDC =
  '---\n' +
  'description: Keel keel engineering rules (canonical source is ./AGENTS.md)\n' +
  'globs:\n' +
  'alwaysApply: true\n' +
  '---\n\n' +
  POINTER_BODY +
  '\n@AGENTS.md\n'

// A session that cannot fetch feature flags reads CLAUDE.md only, and the
// keel disables telemetry. The import is what carries AGENTS.md across.
const CLAUDE_MD = POINTER_BODY + '\n@AGENTS.md\n'

// Kiro steering wants `inclusion: always`.
const KIRO_MD =
  '---\n' +
  'title: Keel keel engineering rules\n' +
  'inclusion: always\n' +
  '---\n\n' +
  POINTER_TEXT

interface CopyAdapter {
  readonly dest: string
  readonly kind: 'copy'
  readonly sourceRel: string
  readonly src: string
  readonly replacements?:
    | ReadonlyArray<{
        readonly from: string
        readonly to: string
      }>
    | undefined
}

// A `symlink` adapter is a relative symlink to CLAUDE.md (pointer-file fallback
// on Windows). A `file` adapter is a generated file with `content` (frontmatter
// hosts).
export type Adapter =
  | { dest: string; kind: 'symlink' }
  | { content: string; dest: string; kind: 'file' }
  | CopyAdapter

export function renderAdapterCopy(
  adapter: CopyAdapter,
  source: string,
): string {
  let content = source
  for (const replacement of adapter.replacements ?? []) {
    content = content.replaceAll(replacement.from, () => replacement.to)
  }
  return content
}

// Source files this generator copies with declared import relocations. A copied
// adapter remains real source, linted, type-checked, and readable in place.
const ADAPTER_SRC_DIR = import.meta.dirname

// The OpenCode guard bridge. Without it every guard under
// .claude/hooks/vowen/ is inert in an OpenCode session.
const OPENCODE_GUARDS_SRC = path.join(ADAPTER_SRC_DIR, 'keel-guards.mts')

export const ADAPTERS: readonly Adapter[] = [
  { content: CLAUDE_MD, dest: 'CLAUDE.md', kind: 'file' },
  { dest: '.clinerules/socket.md', kind: 'symlink' },
  { content: CURSOR_MDC, dest: '.cursor/rules/socket.mdc', kind: 'file' },
  { dest: '.github/copilot-instructions.md', kind: 'symlink' },
  ...['server', 'tool'].map(name => ({
    __proto__: null,
    dest: `.opencode/_shared/opencode/${name}.mts`,
    kind: 'copy' as const,
    sourceRel: `scripts/vowen/gen/_shared/opencode/${name}.mts`,
    src: path.join(ADAPTER_SRC_DIR, '../_shared/opencode', `${name}.mts`),
  })),
  { content: KIRO_MD, dest: '.kiro/steering/socket.md', kind: 'file' },
  // The destination is `.ts`, NOT `.mts`, and this is the one place the keel's
  // `.mts` convention cannot hold. MEASURED with two identical dependency-free
  // plugins in one `.opencode/plugins/`, differing only by extension:
  //
  //     bare.ts   -> active
  //     bare.mts  -> absent from `opencode plugin list` entirely
  //
  // `.mts` is never attempted rather than rejected, so the failure is silent:
  // a session with zero guard coverage and a file that looks entirely correct.
  {
    dest: '.opencode/plugins/keel-guards.ts',
    kind: 'copy',
    replacements: [
      {
        from: "from '../../paths/util.mts'",
        to: "from '../../scripts/vowen/paths/util.mts'",
      },
      {
        from: "from '../../cli/terminal-link.mts'",
        to: "from '../../scripts/vowen/cli/terminal-link.mts'",
      },
      {
        from: "from '../../cross-cli/util.mts'",
        to: "from '../../scripts/vowen/cross-cli/util.mts'",
      },
    ],
    sourceRel: 'scripts/vowen/gen/harness-adapters/vowen-guards.mts',
    src: OPENCODE_GUARDS_SRC,
  },
  { dest: '.windsurf/rules/socket.md', kind: 'symlink' },
]
