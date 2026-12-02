import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'
import { isPluginSelfFile } from '../../lib/vowen/paths.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

function hasHyphenatedGitDirectory(filename: string): boolean {
  const segments = normalizePath(filename).split('/')
  for (let index = 0, { length } = segments; index < length - 3; index += 1) {
    if (
      segments[index] === 'scripts' &&
      segments[index + 1] === 'vowen' &&
      segments[index + 2] === 'git'
    ) {
      return segments
        .slice(index + 3, -1)
        .some(segment => segment.includes('-'))
    }
  }
  return false
}

function hasGitHubAdminInGitTree(filename: string): boolean {
  const segments = normalizePath(filename).split('/')
  for (let index = 0, { length } = segments; index < length - 3; index += 1) {
    if (
      segments[index] === 'scripts' &&
      segments[index + 1] === 'vowen' &&
      segments[index + 2] === 'git' &&
      segments[index + 3] === 'admin'
    ) {
      return true
    }
  }
  return false
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Git source directories express module hierarchy with nested segments instead of hyphenated compounds.',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      gitDirectoryIsHyphenated:
        'A git module directory uses a hyphen. Express its hierarchy with nested directories, such as git/admin/push.',
      gitAdminIsGitHubOwned:
        'GitHub admin operations belong under github/admin, not git/admin.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    if (isPluginSelfFile(context)) {
      return {}
    }
    const filename = context.filename ?? context.getFilename?.() ?? ''
    if (!hasHyphenatedGitDirectory(filename)) {
      if (!hasGitHubAdminInGitTree(filename)) {
        return {}
      }
      return {
        Program(node: AstNode<'Program'>) {
          context.report({
            node,
            messageId: 'gitAdminIsGitHubOwned',
          })
        },
      }
    }
    return {
      Program(node: AstNode<'Program'>) {
        context.report({
          node,
          messageId: 'gitDirectoryIsHyphenated',
        })
      },
    }
  },
}

// The oxlint plugin contract requires a default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- plugin contract
export default rule
