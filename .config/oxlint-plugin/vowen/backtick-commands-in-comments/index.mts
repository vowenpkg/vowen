/**
 * @file Vowen rule: a shell command named in a comment is written in backticks.
 *   Two reasons, one cosmetic and one load-bearing.
 *   The look: a comment that says "run pnpm install first" and one that says
 *   "run `pnpm install` first" sit side by side across the vowen today. Marking
 *   the command is what tells a reader where the prose stops and the thing they
 *   would type begins.
 *   The scanners: the command bans (`no-npx-dlx`, the pnpm-first docs check)
 *   look for a command shape line by line, and prose naming a command is the
 *   same shape as invoking one. Those scanners already skip a backticked
 *   mention, so backticking is the marker they were built to read - not a
 *   workaround for them.
 *   Deliberately narrow. It fires only on a KNOWN binary followed by a
 *   subcommand or flag, so a bare noun is never touched: "the node in the tree"
 *   and "go to the next line" carry no command shape, while "run npm install"
 *   does. A mention already inside backticks, a URL, or a path segment is left
 *   alone.
 */

import { isPluginInternalPath } from '../../lib/vowen/paths.mts'
import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule/types.mts'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Binaries a comment may name. Kept to tools the vowen actually invokes, since
 * every addition is a new chance to match an ordinary English word.
 */
// `node` is deliberately absent. It takes a FILE, not a subcommand, so
// `node <word>` is not a command shape - it matched "run one node build
// script", which is prose about a script written in node, and backticked it
// into a command nobody can run.
export const KNOWN_COMMANDS: readonly string[] = Object.freeze([
  'cargo',
  'docker',
  'gh',
  'git',
  'go',
  'npm',
  'npx',
  'pnpm',
  'rustup',
  'uv',
  'yarn',
])

/**
 * Subcommands that turn a binary name into an invocation.
 *
 * An allowlist, not "any word". Every binary here doubles as an English noun or
 * verb, so accepting any following token matched "the node in the tree" on
 * `node in` - the rule would have backticked prose across the vowen.
 */
export const KNOWN_SUBCOMMANDS: readonly string[] = Object.freeze([
  'add',
  'build',
  'check',
  'ci',
  'clean',
  'clone',
  'commit',
  'config',
  'dlx',
  'exec',
  'fetch',
  'fmt',
  'init',
  'install',
  'lint',
  'login',
  'publish',
  'pull',
  'push',
  'rebase',
  'remove',
  'run',
  'status',
  'sync',
  'test',
  'update',
  'upgrade',
  'workspace',
])

/**
 * A command mention worth marking: a known binary, then whitespace, then a flag
 * or a known subcommand.
 *
 * The trailing token is what separates an invocation from a noun. `go` alone is
 * a verb; `go build` is a command.
 */
// Both lists are escaped on the way into the pattern. Every entry is `[a-z]`
// today, so nothing changes; the escape is what keeps that true when someone
// adds `c++` or `fs.promises` and would otherwise get a silently wrong pattern
// rather than an error.
const COMMANDS_ALT = KNOWN_COMMANDS.map(escapeRegExp).join('|')
const SUBCOMMANDS_ALT = KNOWN_SUBCOMMANDS.map(escapeRegExp).join('|')

export const COMMAND_MENTION_RE = new RegExp(
  `\\b(${COMMANDS_ALT})\\s+(-{1,2}[a-z][\\w-]*|(?:${SUBCOMMANDS_ALT})\\b)`,
  'g',
)

/**
 * Whether the offset sits inside a backtick span on its line.
 */
export function isBacktickedAt(line: string, index: number): boolean {
  let ticks = 0
  for (let i = 0; i < index; i += 1) {
    if (line[i] === '`') {
      ticks += 1
    }
  }
  return ticks % 2 === 1
}

/**
 * Whether the match at `index` is part of a URL or a filesystem path.
 *
 * `github.com/npm/cli` and `node_modules/.bin/npm run` both carry a command
 * shape without being one. A `/`, `.`, `-` or `@` immediately before the binary
 * means it is a path segment rather than the head of a command.
 */
export function isPathLikeAt(line: string, index: number): boolean {
  const before = index > 0 ? line[index - 1] : ''
  return before === '-' || before === '.' || before === '@' || before === '/'
}

/**
 * Every unbackticked command mention in one comment line.
 */
export function findCommandMentions(
  line: string,
): Array<{ index: number; text: string }> {
  const found: Array<{ index: number; text: string }> = []
  COMMAND_MENTION_RE.lastIndex = 0
  let match = COMMAND_MENTION_RE.exec(line)
  while (match) {
    const { index } = match
    if (!isBacktickedAt(line, index) && !isPathLikeAt(line, index)) {
      found.push({ index, text: match[0] })
    }
    match = COMMAND_MENTION_RE.exec(line)
  }
  return found
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Write a shell command named in a comment inside backticks (`pnpm install`), so a reader sees where the prose stops and the command starts.',
      category: 'Style',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      unbackticked:
        '`{{command}}` is a command named in prose. Wrap it in backticks so it reads as a command and the command scanners see a mention rather than an invocation.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    return {
      Program(_node: AstNode<'Program'>) {
        // The plugin's own subtree is self-exempt: a rule's source and its
        // specs name the shape they ban as data, so linting them reports the
        // rule for describing itself. This one names commands in its own
        // docblock and in its fixture strings.
        if (isPluginInternalPath(context.filename ?? '')) {
          return
        }
        const comments =
          (sourceCode.getAllComments && sourceCode.getAllComments()) || []
        for (const comment of comments) {
          const start = comment.range?.[0] ?? comment.start
          if (typeof start !== 'number') {
            continue
          }
          const text = comment.value ?? ''
          const mentions = findCommandMentions(text)
          for (const mention of mentions) {
            // `comment.value` excludes the opening delimiter, so shift past it
            // to land on the source offset. Both delimiters are two characters
            // wide (`//` and `/*`), so the shift is the same either way.
            const at = start + 2 + mention.index
            context.report({
              node: comment,
              messageId: 'unbackticked',
              data: { command: mention.text },
              fix(fixer: RuleFixer) {
                return fixer.replaceTextRange(
                  [at, at + mention.text.length],
                  `\`${mention.text}\``,
                )
              },
            })
          }
        }
      },
    }
  },
}

// oxlint's plugin contract requires a default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- plugin contract
export default rule
