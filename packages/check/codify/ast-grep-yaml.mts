/**
 * @file Zero-dependency YAML helpers for ast-grep configuration (`sgconfig.yml`)
 *   and single- or multi-document rule, utility, and rule-test files.
 */

export interface ParsedSgTestConfig {
  testDir: string
  snapshotDir?: string
}

export interface ParsedSgConfig {
  ruleDirs: string[]
  utilDirs: string[]
  testDirs: string[]
}

export interface ParsedSgConfigFull {
  ruleDirs: string[]
  utilDirs: string[]
  testConfigs: ParsedSgTestConfig[]
}

export interface AstGrepDocFields {
  id: string | undefined
  language: string | undefined
  severity: string | undefined
  message: string | undefined
  hasRule: boolean
  hasValidCase: boolean
  hasInvalidCase: boolean
}

type SgSection = 'ruleDirs' | 'utilDirs' | 'testConfigs'

interface SgParseState {
  ruleDirs: string[]
  utilDirs: string[]
  testConfigs: ParsedSgTestConfig[]
  section: SgSection | undefined
  currentTest: { testDir?: string; snapshotDir?: string } | undefined
}

const DRIVE_PATH_RE = /^[a-zA-Z]:/u
const BLOCK_SCALAR_RE = /^[|>][+-]?\d*$/u

function isSequenceItem(trimmed: string): boolean {
  return (
    trimmed === '-' || trimmed.startsWith('- ') || trimmed.startsWith('-\t')
  )
}

function unquoteYamlScalar(trimmed: string, quote: '"' | "'"): string {
  for (let i = 1, { length } = trimmed; i < length; i += 1) {
    if (quote === '"' && trimmed[i] === '\\') {
      i += 1
      continue
    }
    if (quote === "'" && trimmed[i] === "'" && trimmed[i + 1] === "'") {
      i += 1
      continue
    }
    if (trimmed[i] === quote) {
      return trimmed.slice(1, i).trim()
    }
  }
  return trimmed.slice(1).trim()
}

export function stripYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return ''
  }
  if (trimmed[0] === '"' || trimmed[0] === "'") {
    return unquoteYamlScalar(trimmed, trimmed[0])
  }
  const hashIndex = trimmed.search(/\s#/u)
  return (hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex)).trim()
}

export function parseInlineArray(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    return []
  }
  const inner = trimmed.slice(1, -1).trim()
  if (!inner) {
    return []
  }
  return inner
    .split(',')
    .map(item => stripYamlScalar(item))
    .filter(Boolean)
}

export function isSafeRelativeDir(dir: string): boolean {
  const normalized = dir.trim().replaceAll('\\', '/')
  if (
    !normalized ||
    normalized.startsWith('/') ||
    DRIVE_PATH_RE.test(normalized)
  ) {
    return false
  }
  return !normalized.split('/').includes('..')
}

function parseFlowTestConfigs(raw: string): ParsedSgTestConfig[] {
  const configs: ParsedSgTestConfig[] = []
  for (const match of raw.matchAll(/\{([^}]*)\}/gu)) {
    const body = match[1] ?? ''
    const testDirMatch = /\btestDir\s*:\s*([^,}]+)/u.exec(body)
    const snapMatch = /\bsnapshotDir\s*:\s*([^,}]+)/u.exec(body)
    const testDir = testDirMatch?.[1] ? stripYamlScalar(testDirMatch[1]) : ''
    const snapshotDir = snapMatch?.[1] ? stripYamlScalar(snapMatch[1]) : ''
    if (testDir) {
      configs.push(snapshotDir ? { testDir, snapshotDir } : { testDir })
    }
  }
  return configs
}

function flushPendingTest(state: SgParseState): void {
  if (state.currentTest?.testDir) {
    state.testConfigs.push(
      state.currentTest.snapshotDir
        ? {
            testDir: state.currentTest.testDir,
            snapshotDir: state.currentTest.snapshotDir,
          }
        : { testDir: state.currentTest.testDir },
    )
  }
  state.currentTest = undefined
}

function applyConfigHeader(trimmed: string, state: SgParseState): void {
  flushPendingTest(state)
  const match = /^(ruleDirs|utilDirs|testConfigs)\s*:(.*)$/u.exec(trimmed)
  if (!match) {
    state.section = undefined
    return
  }
  const key = match[1] as SgSection
  const rest = stripYamlScalar(match[2] ?? '')
  if (rest.startsWith('[') && rest.endsWith(']')) {
    if (key === 'ruleDirs') {
      state.ruleDirs.push(...parseInlineArray(rest))
    } else if (key === 'utilDirs') {
      state.utilDirs.push(...parseInlineArray(rest))
    } else {
      state.testConfigs.push(...parseFlowTestConfigs(rest))
    }
    state.section = undefined
    return
  }
  state.section = key
}

function applyTestConfigLine(
  trimmed: string,
  seqItem: boolean,
  state: SgParseState,
): void {
  if (seqItem) {
    flushPendingTest(state)
    const afterDash = trimmed.slice(1).trim()
    if (afterDash.startsWith('{')) {
      state.testConfigs.push(...parseFlowTestConfigs(afterDash))
      return
    }
    state.currentTest = {}
  }
  const fieldLine = seqItem ? trimmed.slice(1).trim() : trimmed
  const fieldMatch = /^(testDir|snapshotDir)\s*:\s*(.+)$/u.exec(fieldLine)
  if (fieldMatch?.[1] && fieldMatch[2]) {
    state.currentTest ??= {}
    const value = stripYamlScalar(fieldMatch[2])
    if (value) {
      state.currentTest[fieldMatch[1] as 'testDir' | 'snapshotDir'] = value
    }
  }
}

export function parseSgConfigFull(text: string): ParsedSgConfigFull {
  const state: SgParseState = {
    ruleDirs: [],
    utilDirs: [],
    testConfigs: [],
    section: undefined,
    currentTest: undefined,
  }

  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed === '---') {
      continue
    }
    const isIndented = rawLine.startsWith(' ') || rawLine.startsWith('\t')
    const seqItem = isSequenceItem(trimmed)
    if (!isIndented && !seqItem) {
      applyConfigHeader(trimmed, state)
      continue
    }
    if (state.section === 'ruleDirs' || state.section === 'utilDirs') {
      if (seqItem) {
        const value = stripYamlScalar(trimmed.slice(1))
        if (value) {
          state[state.section].push(value)
        }
      }
    } else if (state.section === 'testConfigs') {
      applyTestConfigLine(trimmed, seqItem, state)
    }
  }
  flushPendingTest(state)
  return {
    ruleDirs: state.ruleDirs,
    utilDirs: state.utilDirs,
    testConfigs: state.testConfigs,
  }
}

export function parseSgConfigDirs(text: string): ParsedSgConfig {
  const full = parseSgConfigFull(text)
  return {
    ruleDirs: full.ruleDirs,
    utilDirs: full.utilDirs,
    testDirs: full.testConfigs.map(cfg => cfg.testDir),
  }
}

export function splitYamlDocuments(text: string): string[] {
  const docs: string[] = []
  let current: string[] = []
  const flush = (): void => {
    const hasContent = current.some(line => {
      const t = line.trim()
      return Boolean(t) && !t.startsWith('#')
    })
    if (hasContent) {
      docs.push(current.join('\n'))
    }
    current = []
  }

  for (const rawLine of text.split(/\r?\n/u)) {
    if (/^(?:---|\.\.\.)(?:\s|$)/u.test(rawLine)) {
      flush()
      continue
    }
    current.push(rawLine)
  }
  flush()
  return docs.length > 0 ? docs : ['']
}

interface DocParseState {
  fields: AstGrepDocFields
  activeKey: 'message' | 'valid' | 'invalid' | undefined
}

function applyDocTopLevelKey(rawLine: string, state: DocParseState): void {
  state.activeKey = undefined
  const match = /^([A-Za-z_][\w-]*)\s*:(.*)$/u.exec(rawLine)
  if (!match) {
    return
  }
  const key = match[1]
  const rawValue = (match[2] ?? '').trim()
  const value = stripYamlScalar(rawValue)
  if (key === 'id') {
    state.fields.id = value || undefined
  } else if (key === 'language') {
    state.fields.language = value || undefined
  } else if (key === 'severity') {
    state.fields.severity = value || undefined
  } else if (key === 'message') {
    if (!value || BLOCK_SCALAR_RE.test(value)) {
      state.activeKey = 'message'
    } else {
      state.fields.message = value
    }
  } else if (key === 'rule') {
    state.fields.hasRule = true
  } else if (key === 'valid' || key === 'invalid') {
    applyCaseKey(key, rawValue, state)
  }
}

function applyCaseKey(
  key: 'valid' | 'invalid',
  rawValue: string,
  state: DocParseState,
): void {
  if (!rawValue.startsWith('[')) {
    state.activeKey = key
    return
  }
  if (parseInlineArray(rawValue).length > 0) {
    if (key === 'valid') {
      state.fields.hasValidCase = true
    } else {
      state.fields.hasInvalidCase = true
    }
  }
}

export function readTopLevelFields(text: string): AstGrepDocFields {
  const state: DocParseState = {
    fields: {
      id: undefined,
      language: undefined,
      severity: undefined,
      message: undefined,
      hasRule: false,
      hasValidCase: false,
      hasInvalidCase: false,
    },
    activeKey: undefined,
  }

  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const isIndented = rawLine.startsWith(' ') || rawLine.startsWith('\t')
    const seqItem = isSequenceItem(trimmed)
    if (!isIndented && !seqItem) {
      applyDocTopLevelKey(rawLine, state)
      continue
    }
    if (state.activeKey === 'message' && isIndented) {
      state.fields.message = state.fields.message
        ? `${state.fields.message} ${trimmed}`
        : trimmed
    } else if (state.activeKey === 'valid' && seqItem) {
      state.fields.hasValidCase = true
    } else if (state.activeKey === 'invalid' && seqItem) {
      state.fields.hasInvalidCase = true
    }
  }

  return state.fields
}
