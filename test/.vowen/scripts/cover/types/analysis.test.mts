import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  isBindingElement,
  isIdentifier,
  isModuleDeclaration,
  isNamedTupleMember,
  isPrivateIdentifier,
  isQualifiedName,
  isTypeReferenceNode,
  SyntaxKind,
} from 'tsrs/ast'
import { createScanner } from 'tsrs/ast/scanner'
import {
  API as RealAPI,
  DiagnosticCategory,
  SymbolFlags,
  TypeFlags,
} from 'tsrs/sync'

interface FakeAPI {
  createSnapshot: (params: { openProjects: string[] }) => unknown
  close: () => void
}

interface AnalysisMockState {
  apiFactory: ((options: { cwd: string }) => FakeAPI) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.coverTypesAnalysisMocks')
const mockState: AnalysisMockState = {
  apiFactory: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realSyncUrl = import.meta.resolve('tsrs/sync')

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:typescript-sync') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realSync from ${JSON.stringify(realSyncUrl)}
          const state = globalThis[Symbol.for('vowen.test.coverTypesAnalysisMocks')]
          export const DiagnosticCategory = realSync.DiagnosticCategory
          export const SymbolFlags = realSync.SymbolFlags
          export const TypeFlags = realSync.TypeFlags
          export class API {
            constructor(options) {
              if (state.apiFactory) {
                return state.apiFactory(options)
              }
              return new realSync.API(options)
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (specifier === 'typescript/sync') {
      return { shortCircuit: true, url: 'mock:typescript-sync' }
    }
    if (specifier === 'typescript/ast') {
      return nextResolve('tsrs/ast', context)
    }
    if (specifier === 'typescript/ast/scanner') {
      return nextResolve('tsrs/ast/scanner', context)
    }
    return nextResolve(specifier, context)
  },
})

const {
  createInitialTypeCoverageSnapshot,
  getTypeCoverageProject,
  measureNativeTypeCoverage,
} = await import('../../../../../.vowen/scripts/cover/types/analysis.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-type-analysis-'))
  t.after(() => {
    mockState.apiFactory = undefined
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('createInitialTypeCoverageSnapshot and getTypeCoverageProject delegate to API and snapshot', () => {
  const openProjectsCalls: string[][] = []
  const getProjectCalls: string[] = []
  const fakeProject = { id: 'proj' }
  const fakeSnapshot = {
    getConfiguredProject(config: string) {
      getProjectCalls.push(config)
      return fakeProject
    },
  }
  const fakeApi = {
    createSnapshot(params: { openProjects: string[] }) {
      openProjectsCalls.push(params.openProjects)
      return fakeSnapshot
    },
  }

  const snapshot = createInitialTypeCoverageSnapshot(
    fakeApi,
    '/abs/tsconfig.json',
  )
  assert.equal(snapshot, fakeSnapshot)
  assert.deepEqual(openProjectsCalls, [['/abs/tsconfig.json']])

  const project = getTypeCoverageProject(snapshot, '/abs/tsconfig.json')
  assert.equal(project, fakeProject)
  assert.deepEqual(getProjectCalls, ['/abs/tsconfig.json'])
})

test('measureNativeTypeCoverage measures real TypeScript project, skips metadata/generated/dts/infra, and reports gaps', t => {
  const dir = makeTempDir(t)
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ type: 'module' }),
    'utf8',
  )
  const tsconfigPath = path.join(dir, 'tsconfig.json')
  writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        resolveJsonModule: true,
        allowImportingTsExtensions: true,
        noEmit: true,
      },
      include: [
        'src/**/*',
        '.vowen/scripts/**/*',
        '.config/**/*',
        '.claude/hooks/vowen/**/*',
      ],
    }),
    'utf8',
  )

  mkdirSync(path.join(dir, 'src'), { recursive: true })
  mkdirSync(path.join(dir, '.vowen/scripts'), { recursive: true })
  mkdirSync(path.join(dir, '.config'), { recursive: true })
  mkdirSync(path.join(dir, '.claude/hooks/vowen'), { recursive: true })

  // Infrastructure paths must be excluded even if they contain `any` or errors.
  writeFileSync(
    path.join(dir, '.vowen/scripts/infra.ts'),
    'export const bad: any = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(dir, '.config/cfg.ts'),
    'export const bad: any = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(dir, '.claude/hooks/vowen/hook.ts'),
    'export const bad: any = 1\n',
    'utf8',
  )

  // Declaration file and @generated file and comment-only file must be skipped.
  writeFileSync(
    path.join(dir, 'src/types.d.ts'),
    'export declare const d: any\n',
    'utf8',
  )
  writeFileSync(
    path.join(dir, 'src/generated.ts'),
    '/**\n * @generated\n */\nexport const g: any = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(dir, 'src/generated-empty.ts'),
    '// @file @generated\n',
    'utf8',
  )
  writeFileSync(path.join(dir, 'src/data.json'), '{"ok":true}\n', 'utf8')

  // Main source exercising declare global, namespace global, named tuple members,
  // import attributes, labeled statements, private identifiers, this, and any gap.
  writeFileSync(
    path.join(dir, 'src/index.ts'),
    [
      "import data from './data.json' with { type: 'json' }",
      'declare global {',
      '  interface VowenTestGlobal { ok: boolean }',
      '}',
      'namespace global {',
      '  export const insideNamespace = 1',
      '}',
      'export type Pair = [first: string, second: number]',
      'export class Box {',
      '  #secret = 42',
      '  getSecret(): number {',
      '    outer: for (let i = 0; i < 2; i += 1) {',
      '      if (i === 0) {',
      '        continue outer',
      '      }',
      '      break outer',
      '    }',
      '    return this.#secret',
      '  }',
      '}',
      'export const explicitAny: any = data',
      'export const typedValue = global.insideNamespace',
      '',
    ].join('\n'),
    'utf8',
  )

  const gaps: Array<{ file: string; identifier: string; reason: string }> = []
  const result = measureNativeTypeCoverage(tsconfigPath, {
    onUncovered: gap => {
      gaps.push({
        file: gap.file,
        identifier: gap.identifier,
        reason: gap.reason,
      })
    },
  })

  // src/index.ts + src/data.json + src/generated-empty.ts (0 statements -> slice(0, 0)).
  assert.equal(result.files, 3)
  assert.equal(result.engine, 'typescript-7-native')
  assert.equal(result.strict, false)
  assert.ok(result.total > 0)
  assert.ok(
    gaps.some(g => g.identifier === 'explicitAny' && g.reason === 'any'),
  )
  assert.equal(
    gaps.every(g => g.file.endsWith('/src/index.ts')),
    true,
  )
  assert.equal(result.covered, result.total - gaps.length)

  // Calling without onUncovered hits the early return in reportUncoveredIdentifier.
  const withoutCallback = measureNativeTypeCoverage(tsconfigPath)
  assert.equal(withoutCallback.covered, result.covered)
  assert.equal(withoutCallback.total, result.total)
})

test('measureNativeTypeCoverage throws when compiler reports syntactic/semantic/config errors', t => {
  const dir = makeTempDir(t)
  const tsconfigPath = path.join(dir, 'tsconfig.json')
  writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true },
      include: ['src/**/*'],
    }),
    'utf8',
  )
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  writeFileSync(
    path.join(dir, 'src/broken.ts'),
    'export const x: number = "bad"\n',
    'utf8',
  )

  assert.throws(
    () => measureNativeTypeCoverage(tsconfigPath),
    /Type coverage failed in/,
  )

  // Verify real API can still be constructed directly via tsrs/sync when needed.
  const directApi = new RealAPI({ cwd: dir })
  directApi.close()
  assert.equal(typeof isBindingElement, 'function')
  assert.equal(typeof isIdentifier, 'function')
  assert.equal(typeof isModuleDeclaration, 'function')
  assert.equal(typeof isNamedTupleMember, 'function')
  assert.equal(typeof isPrivateIdentifier, 'function')
  assert.equal(typeof isQualifiedName, 'function')
  assert.equal(typeof isTypeReferenceNode, 'function')
  assert.equal(typeof createScanner, 'function')
})

interface SyntheticNodeOptions {
  kind: number
  text: string
  start?: number
  parent?: SyntheticNode
  children?: SyntheticNode[]
  name?: SyntheticNode
  propertyName?: SyntheticNode
  sourceFile?: SyntheticSourceFile
}

interface SyntheticNode {
  kind: number
  parent: SyntheticNode
  name?: SyntheticNode | undefined
  propertyName?: SyntheticNode | undefined
  getText: () => string
  getStart: () => number
  getSourceFile: () => SyntheticSourceFile
  forEachChild: (cb: (child: SyntheticNode) => void) => void
}

interface SyntheticSourceFile extends SyntheticNode {
  fileName: string
  isDeclarationFile: boolean
  statements: SyntheticNode[]
  getFullText: () => string
  getLineAndCharacterOfPosition: (pos: number) => {
    line: number
    character: number
  }
}

function makeNode(opts: SyntheticNodeOptions): SyntheticNode {
  const node: SyntheticNode = {
    kind: opts.kind,
    parent: undefined as unknown as SyntheticNode,
    name: opts.name,
    propertyName: opts.propertyName,
    getText: () => opts.text,
    getStart: () => opts.start ?? 0,
    getSourceFile: () => opts.sourceFile!,
    forEachChild: cb => {
      for (const child of opts.children ?? []) {
        cb(child)
      }
    },
  }
  if (opts.parent) {
    node.parent = opts.parent
  }
  for (const child of opts.children ?? []) {
    child.parent = node
  }
  return node
}

function makeFakeType(flags: number, errorType = false) {
  return {
    flags,
    isErrorType: () => errorType,
  }
}

test('measureNativeTypeCoverage throws on missing project, missing source, empty total, and diagnostics edge cases', t => {
  makeTempDir(t)
  let disposed = 0
  let closed = 0

  // 1. Missing project
  mockState.apiFactory = () => ({
    createSnapshot: () => ({
      getConfiguredProject: () => undefined,
      dispose: () => {
        disposed += 1
      },
    }),
    close: () => {
      closed += 1
    },
  })
  assert.throws(
    () => measureNativeTypeCoverage('/tmp/nonexistent/tsconfig.json'),
    /no project loaded/,
  )
  assert.equal(disposed, 1)
  assert.equal(closed, 1)

  // 2. Diagnostics with undefined fileName and non-error category
  mockState.apiFactory = () => ({
    createSnapshot: () => ({
      getConfiguredProject: () => ({
        program: {
          getSourceFileNames: () => [
            '/proj/src/a.ts',
            '/proj/.vowen/scripts/ignored.ts',
          ],
          getConfigFileParsingDiagnostics: () => [],
          getProgramDiagnostics: () => [],
          getGlobalDiagnostics: () => [
            {
              category: DiagnosticCategory.Warning,
              fileName: undefined,
              pos: 0,
              code: 1,
              text: 'warn',
            },
          ],
          getSyntacticDiagnostics: () => [
            {
              category: DiagnosticCategory.Error,
              fileName: '/proj/.vowen/scripts/ignored.ts',
              pos: 1,
              code: 2,
              text: 'ignored',
            },
            {
              category: DiagnosticCategory.Error,
              fileName: undefined,
              pos: 5,
              code: 3,
              text: 'syntax-global',
            },
          ],
          getSemanticDiagnostics: () => [
            {
              category: DiagnosticCategory.Error,
              fileName: '/proj/.vowen/scripts/ignored.ts',
              pos: 1,
              code: 4,
              text: 'ignored-sem',
            },
            {
              category: DiagnosticCategory.Error,
              fileName: undefined,
              pos: 9,
              code: 5,
              text: 'sem-global',
            },
          ],
          getSourceFile: () => undefined,
          isSourceFileFromExternalLibrary: () => false,
        },
        checker: {},
      }),
      dispose: () => {},
    }),
    close: () => {},
  })
  assert.throws(
    () => measureNativeTypeCoverage('/proj/tsconfig.json'),
    /TS3: syntax-global[\s\S]*TS5: sem-global/,
  )

  // 3. Missing source file
  mockState.apiFactory = () => ({
    createSnapshot: () => ({
      getConfiguredProject: () => ({
        program: {
          getSourceFileNames: () => ['/proj/src/missing.ts'],
          getConfigFileParsingDiagnostics: () => [],
          getProgramDiagnostics: () => [],
          getGlobalDiagnostics: () => [],
          getSyntacticDiagnostics: () => [],
          getSemanticDiagnostics: () => [],
          getSourceFile: () => undefined,
          isSourceFileFromExternalLibrary: () => false,
        },
        checker: {},
      }),
      dispose: () => {},
    }),
    close: () => {},
  })
  assert.throws(
    () => measureNativeTypeCoverage('/proj/tsconfig.json'),
    /missing source \/proj\/src\/missing\.ts/,
  )

  // 4. External library file skipped -> total === 0
  const extSource: SyntheticSourceFile = {
    kind: SyntaxKind.SourceFile,
    parent: undefined as unknown as SyntheticNode,
    fileName: '/proj/node_modules/pkg/index.ts',
    isDeclarationFile: false,
    statements: [],
    getText: () => '',
    getStart: () => 0,
    getFullText: () => '',
    getSourceFile: () => extSource,
    getLineAndCharacterOfPosition: () => ({ line: 0, character: 0 }),
    forEachChild: () => {},
  }
  mockState.apiFactory = () => ({
    createSnapshot: () => ({
      getConfiguredProject: () => ({
        program: {
          getSourceFileNames: () => [extSource.fileName],
          getConfigFileParsingDiagnostics: () => [],
          getProgramDiagnostics: () => [],
          getGlobalDiagnostics: () => [],
          getSyntacticDiagnostics: () => [],
          getSemanticDiagnostics: () => [],
          getSourceFile: () => extSource,
          isSourceFileFromExternalLibrary: () => true,
        },
        checker: {},
      }),
      dispose: () => {},
    }),
    close: () => {},
  })
  assert.throws(
    () => measureNativeTypeCoverage('/proj/tsconfig.json'),
    /no identifiers measured/,
  )
})

test('resolveCoverageType and contextual type branches cover all fallback and error paths', t => {
  makeTempDir(t)

  const sourceFile: SyntheticSourceFile = {
    kind: SyntaxKind.SourceFile,
    parent: undefined as unknown as SyntheticNode,
    fileName: '/proj/src/synth.ts',
    isDeclarationFile: false,
    statements: [],
    getText: () => '',
    getStart: () => 0,
    getFullText: () => 'const x = 1',
    getSourceFile: () => sourceFile,
    getLineAndCharacterOfPosition: pos => ({ line: 0, character: pos }),
    forEachChild: () => {},
  }

  // Case 1: Exercise all resolveCoverageType fallbacks + contextual type branches
  const qnInner = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'qnLeaf',
    start: 1,
    sourceFile,
  })
  const qnParent = makeNode({
    kind: SyntaxKind.QualifiedName,
    text: 'A.qnLeaf',
    children: [qnInner],
    sourceFile,
  })
  const typeRefParent = makeNode({
    kind: SyntaxKind.TypeReference,
    text: 'A.qnLeaf',
    children: [qnParent],
    sourceFile,
  })

  const bindingValueName = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'alias',
    start: 2,
    sourceFile,
  })
  const bindingPropName = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'prop',
    start: 3,
    sourceFile,
  })
  const bindingElem = makeNode({
    kind: SyntaxKind.BindingElement,
    text: 'prop: alias',
    name: bindingValueName,
    propertyName: bindingPropName,
    children: [bindingPropName, bindingValueName],
    sourceFile,
  })

  const typeSymIdent = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'typeSym',
    start: 4,
    sourceFile,
  })
  const resolvedSymIdent = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'resolvedSym',
    start: 5,
    sourceFile,
  })
  const fallbackErrIdent = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'fallbackErr',
    start: 6,
    sourceFile,
  })
  const anyWithTypedCtx = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'anyTypedCtx',
    start: 7,
    sourceFile,
  })
  const anyWithErrCtx = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'anyErrCtx',
    start: 8,
    sourceFile,
  })
  const anyWithAnyCtx = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'anyAnyCtx',
    start: 9,
    sourceFile,
  })
  const anyWithNoCtx = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'anyNoCtx',
    start: 10,
    sourceFile,
  })

  const rootHolder = makeNode({
    kind: SyntaxKind.Block,
    text: '',
    children: [
      typeRefParent,
      bindingElem,
      typeSymIdent,
      resolvedSymIdent,
      fallbackErrIdent,
      anyWithTypedCtx,
      anyWithErrCtx,
      anyWithAnyCtx,
      anyWithNoCtx,
    ],
    sourceFile,
  })
  sourceFile.forEachChild = cb => {
    cb(rootHolder)
  }

  const numberType = makeFakeType(TypeFlags.Number)
  const anyType = makeFakeType(TypeFlags.Any)
  const errorType = makeFakeType(TypeFlags.Any, true)

  const aliasSymbol = { flags: SymbolFlags.Alias }
  const typeSymbol = { flags: SymbolFlags.Type }
  const valueSymbol = { flags: SymbolFlags.FunctionScopedVariable }

  mockState.apiFactory = () => ({
    createSnapshot: () => ({
      getConfiguredProject: () => ({
        program: {
          getSourceFileNames: () => [sourceFile.fileName],
          getConfigFileParsingDiagnostics: () => [],
          getProgramDiagnostics: () => [],
          getGlobalDiagnostics: () => [],
          getSyntacticDiagnostics: () => [],
          getSemanticDiagnostics: () => [],
          getSourceFile: () => sourceFile,
          isSourceFileFromExternalLibrary: () => false,
        },
        checker: {
          getTypeAtLocation(input: SyntheticNode | SyntheticNode[]) {
            if (Array.isArray(input)) {
              return input.map(n => {
                if (
                  n === anyWithTypedCtx ||
                  n === anyWithErrCtx ||
                  n === anyWithAnyCtx ||
                  n === anyWithNoCtx
                ) {
                  return anyType
                }
                if (n === bindingValueName) {
                  return numberType
                }
                return errorType
              })
            }
            return input === bindingValueName ? numberType : undefined
          },
          getTypeFromTypeNode: () => numberType,
          getSymbolAtLocation(n: SyntheticNode) {
            if (n === typeSymIdent) {
              return aliasSymbol
            }
            if (n === resolvedSymIdent || n === fallbackErrIdent) {
              return valueSymbol
            }
            return undefined
          },
          getAliasedSymbol: () => typeSymbol,
          getDeclaredTypeOfSymbol: () => numberType,
          getTypeOfSymbolAtLocation: (_sym: unknown, n: SyntheticNode) =>
            n === resolvedSymIdent ? numberType : errorType,
          getContextualType(n: SyntheticNode) {
            if (n === anyWithTypedCtx) {
              return numberType
            }
            if (n === anyWithErrCtx) {
              return errorType
            }
            if (n === anyWithAnyCtx) {
              return anyType
            }
            return undefined
          },
        },
      }),
      dispose: () => {},
    }),
    close: () => {},
  })

  const gaps: Array<{ identifier: string; reason: string }> = []
  const res = measureNativeTypeCoverage('/proj/tsconfig.json', {
    onUncovered: g => gaps.push({ identifier: g.identifier, reason: g.reason }),
  })

  assert.equal(res.total, 10)
  assert.deepEqual(gaps, [
    { identifier: 'fallbackErr', reason: 'compiler-error' },
    { identifier: 'anyErrCtx', reason: 'any' },
    { identifier: 'anyAnyCtx', reason: 'any' },
    { identifier: 'anyNoCtx', reason: 'any' },
  ])
  assert.equal(res.covered, 6)

  // Case 2: Missing type with no fallback throws wrapped analyze error
  const unresolvableIdent = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'broken',
    start: 0,
    sourceFile,
  })
  const holder2 = makeNode({
    kind: SyntaxKind.Block,
    text: '',
    children: [unresolvableIdent],
    sourceFile,
  })
  sourceFile.forEachChild = cb => {
    cb(holder2)
  }

  mockState.apiFactory = () => ({
    createSnapshot: () => ({
      getConfiguredProject: () => ({
        program: {
          getSourceFileNames: () => [sourceFile.fileName],
          getConfigFileParsingDiagnostics: () => [],
          getProgramDiagnostics: () => [],
          getGlobalDiagnostics: () => [],
          getSyntacticDiagnostics: () => [],
          getSemanticDiagnostics: () => [],
          getSourceFile: () => sourceFile,
          isSourceFileFromExternalLibrary: () => false,
        },
        checker: {
          getTypeAtLocation: () => [undefined],
          getSymbolAtLocation: () => undefined,
        },
      }),
      dispose: () => {},
    }),
    close: () => {},
  })

  assert.throws(
    () => measureNativeTypeCoverage('/proj/tsconfig.json'),
    err =>
      err instanceof Error &&
      /Type coverage failed while analyzing \/proj\/src\/synth\.ts/.test(
        err.message,
      ) &&
      err.cause instanceof Error &&
      /missing or error type/.test(err.cause.message),
  )

  // Case 3: requireCoverageType throws when getTypeFromTypeNode returns undefined
  sourceFile.forEachChild = cb => {
    cb(rootHolder)
  }
  const missingTypeRefLeaf = makeNode({
    kind: SyntaxKind.Identifier,
    text: 'missingTypeRef',
    start: 0,
    sourceFile,
  })
  const missingTypeRefParent = makeNode({
    kind: SyntaxKind.TypeReference,
    text: 'missingTypeRef',
    children: [missingTypeRefLeaf],
    sourceFile,
  })
  const holder3 = makeNode({
    kind: SyntaxKind.Block,
    text: '',
    children: [missingTypeRefParent],
    sourceFile,
  })
  sourceFile.forEachChild = cb => {
    cb(holder3)
  }
  mockState.apiFactory = () => ({
    createSnapshot: () => ({
      getConfiguredProject: () => ({
        program: {
          getSourceFileNames: () => [sourceFile.fileName],
          getConfigFileParsingDiagnostics: () => [],
          getProgramDiagnostics: () => [],
          getGlobalDiagnostics: () => [],
          getSyntacticDiagnostics: () => [],
          getSemanticDiagnostics: () => [],
          getSourceFile: () => sourceFile,
          isSourceFileFromExternalLibrary: () => false,
        },
        checker: {
          getTypeAtLocation: () => [undefined],
          getTypeFromTypeNode: () => undefined,
        },
      }),
      dispose: () => {},
    }),
    close: () => {},
  })
  assert.throws(
    () => measureNativeTypeCoverage('/proj/tsconfig.json'),
    err =>
      err instanceof Error &&
      err.cause instanceof Error &&
      /the compiler returned a missing type/.test(err.cause.message),
  )
})
