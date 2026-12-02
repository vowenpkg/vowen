/*
 * @file Require leaf imports for Vowen runtime modules and the published
 *   Socket SDK. Directory-level imports hide the implementation selected by
 *   the caller and depend on implicit index modules.
 */

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

const VOWEN_MODULE_DIRECTORY = /(?:^|\/)scripts\/vowen\/(?:[^/.]+\/)*[^/.]+$/
const SDK_SPECIFIER = /^@vowen\/sdk(?:\/(?<rest>.+))?$/

const rule = {
  meta: {
    type: 'problem',
    docs: {
      category: 'Best Practices',
      description:
        'Import a Vowen runtime module by its file path, not its directory.',
      recommended: true,
    },
    messages: {
      barrelImport:
        '`{{specifier}}` names a module barrel; import a specific module leaf.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    function check(node: AstNode): void {
      const source = 'source' in node ? node.source : undefined
      if (
        !source ||
        source.type !== 'Literal' ||
        typeof source.value !== 'string'
      ) {
        return
      }
      const specifier: string = source.value
      const sdk = SDK_SPECIFIER.exec(specifier)
      const sdkRest = sdk?.groups?.rest
      if (sdk && (!sdkRest || sdkRest.includes('/') || sdkRest === 'testing')) {
        return
      }
      if (!sdk && !VOWEN_MODULE_DIRECTORY.test(specifier)) return
      context.report({
        node: source,
        messageId: 'barrelImport',
        data: {
          specifier,
        },
      })
    }
    return {
      __proto__: null,
      ExportAllDeclaration: check,
      ExportNamedDeclaration: check,
      ImportDeclaration: check,
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
