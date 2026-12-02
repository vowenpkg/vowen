import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-exists-sync/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

describe('prefer-exists-sync', () => {
  it('flags fs.access/stat existence checks and custom wrappers, autofixing wrappers to existsSync', () => {
    new RuleTester().run('prefer-exists-sync', rule, {
      valid: [
        {
          code: "import { existsSync } from 'node:fs'\nexport const ok = existsSync('a.txt')\n",
        },
        {
          code: "const s = fs.statSync('a.txt')\nexport const n = s.size\n",
        },
        {
          code: "const s = fs.statSync('a.txt')\nexport const m = s['mtimeMs']\n",
        },
        {
          code: "export const directSize = fs.statSync('a.txt').size\nexport const awaitedSize = (await fs.promises.stat('a.txt')).size\n",
        },
        {
          code: "fs['statSync']('a.txt')\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/prefer-exists-sync -- intentional\nfs.statSync('a.txt')\n",
        },
      ],
      invalid: [
        {
          code: "export const ok = fileExists('a.txt')\n",
          errors: [{ messageId: 'fileExists' }],
          output:
            "import { existsSync } from 'node:fs'\nexport const ok = existsSync('a.txt')\n",
        },
        {
          code: "export const both = fileExists('a.txt') && pathExists('b.txt')\n",
          errors: [{ messageId: 'fileExists' }, { messageId: 'fileExists' }],
          output: null,
        },
        {
          code: 'export const badArity = fileExists()\nexport const badSpread = pathExists(...paths)\n',
          errors: [{ messageId: 'fileExists' }, { messageId: 'fileExists' }],
          output: null,
        },
        {
          code: "const existsSync = (p: string) => p.length > 0\nexport const ok = isFile('a.txt')\nexport { existsSync }\n",
          errors: [{ messageId: 'fileExists' }],
          output: null,
        },
        {
          code: "await fs.promises.access('a.txt')\n",
          errors: [{ messageId: 'access' }],
          output: null,
        },
        {
          code: 'async function check(p: string) {\n  try {\n    await fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  }\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            "import { existsSync } from 'node:fs'\nasync function check(p: string) {\n  return existsSync(p)\n}\n",
        },
        {
          code: 'function checkSync(p: string) {\n  try {\n    fs.accessSync(p)\n    return true\n  } catch {\n    return false\n  }\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            "import { existsSync } from 'node:fs'\nfunction checkSync(p: string) {\n  return existsSync(p)\n}\n",
        },
        {
          code: "export const ok = await fs.promises.access('a.txt').then(() => true).catch(() => false)\n",
          errors: [{ messageId: 'access' }],
          output:
            "import { existsSync } from 'node:fs'\nexport const ok = existsSync('a.txt')\n",
        },
        {
          code: 'export const checkAsync = async (p: string) => fs.promises.access(p).then(() => { return true }, () => { return false })\n',
          errors: [{ messageId: 'access' }],
          output:
            "import { existsSync } from 'node:fs'\nexport const checkAsync = async (p: string) => existsSync(p)\n",
        },
        {
          code: 'export async function checkReturn(p: string) {\n  return fs.promises.access(p).then(() => true, () => false)\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            "import { existsSync } from 'node:fs'\nexport async function checkReturn(p: string) {\n  return existsSync(p)\n}\n",
        },
        // Widens existing node:fs named import in place instead of duplicating it
        {
          code: "import { readFileSync } from 'node:fs'\nexport async function checkMerge(p: string) {\n  try {\n    await fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  }\n}\n",
          errors: [{ messageId: 'access' }],
          output:
            "import { readFileSync, existsSync } from 'node:fs'\nexport async function checkMerge(p: string) {\n  return existsSync(p)\n}\n",
        },
        // Already imported existsSync from node:fs still autofixes cleanly without duplicating
        {
          code: "import { existsSync, readFileSync } from 'node:fs'\nexport async function checkExisting(p: string) {\n  try {\n    await fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  }\n}\n",
          errors: [{ messageId: 'access' }],
          output:
            "import { existsSync, readFileSync } from 'node:fs'\nexport async function checkExisting(p: string) {\n  return existsSync(p)\n}\n",
        },
        // Unawaited Promise<boolean> chain stays report-only so caller types aren't broken
        {
          code: 'export function hasFile(p: string): Promise<boolean> {\n  return fs.promises.access(p).then(() => true, () => false)\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            'export function hasFile(p: string): Promise<boolean> {\n  return fs.promises.access(p).then(() => true, () => false)\n}\n',
        },
        {
          code: "export const ok = fs.promises.access('a.txt').then(() => true).catch(() => false)\n",
          errors: [{ messageId: 'access' }],
          output:
            "export const ok = fs.promises.access('a.txt').then(() => true).catch(() => false)\n",
        },
        // try/catch with finally or unawaited async fs.access stays report-only
        {
          code: 'async function checkFinally(p: string) {\n  try {\n    await fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  } finally {\n    cleanup()\n  }\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            'async function checkFinally(p: string) {\n  try {\n    await fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  } finally {\n    cleanup()\n  }\n}\n',
        },
        {
          code: 'function checkUnawaited(p: string) {\n  try {\n    fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  }\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            'function checkUnawaited(p: string) {\n  try {\n    fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  }\n}\n',
        },
        {
          code: 'async function checkAwaitedSync(p: string) {\n  try {\n    await fs.accessSync(p)\n    return true\n  } catch {\n    return false\n  }\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            'async function checkAwaitedSync(p: string) {\n  try {\n    await fs.accessSync(p)\n    return true\n  } catch {\n    return false\n  }\n}\n',
        },
        // Inner-scope existsSync shadow stays report-only
        {
          code: 'export async function checkShadow(p: string) {\n  const existsSync = () => false\n  try {\n    await fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  }\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            'export async function checkShadow(p: string) {\n  const existsSync = () => false\n  try {\n    await fs.promises.access(p)\n    return true\n  } catch {\n    return false\n  }\n}\n',
        },
        {
          code: 'function checkBadCatch(p: string) {\n  try {\n    fs.accessSync(p)\n    return true\n  } catch {\n    return null\n  }\n}\n',
          errors: [{ messageId: 'access' }],
          output:
            'function checkBadCatch(p: string) {\n  try {\n    fs.accessSync(p)\n    return true\n  } catch {\n    return null\n  }\n}\n',
        },
        {
          code: "export const badChain = await fs.promises.access('a.txt').then(() => true).catch(() => 'no')\n",
          errors: [{ messageId: 'access' }],
          output:
            "export const badChain = await fs.promises.access('a.txt').then(() => true).catch(() => 'no')\n",
        },
        {
          code: "export const badChainFn = await fs.promises.access('a.txt').then(onOk)\n",
          errors: [{ messageId: 'access' }],
          output:
            "export const badChainFn = await fs.promises.access('a.txt').then(onOk)\n",
        },
        {
          code: "const existsSync = () => true\nexport const localShadow = await fs.promises.access('a.txt').then(() => true, () => false)\nexport { existsSync }\n",
          errors: [{ messageId: 'access' }],
          output:
            "const existsSync = () => true\nexport const localShadow = await fs.promises.access('a.txt').then(() => true, () => false)\nexport { existsSync }\n",
        },
        {
          code: "fs.accessSync('a.txt', 0)\n",
          errors: [{ messageId: 'access' }],
          output: null,
        },
        {
          code: "fs.statSync('a.txt')\n",
          errors: [{ messageId: 'stat' }],
          output: null,
        },
      ],
    })
  })
})
