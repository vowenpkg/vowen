import type {
  JudgmentJson,
  JudgmentQuestion,
  JudgmentQuestionKey,
  JudgmentQuestions,
  ScoreLevel,
} from './types.mts'

const IDENTIFIER = /^[a-z][a-z0-9_]{0,63}$/u
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u
const STATE_PATH = /^[a-z][a-z0-9_]{0,63}(?:\.[a-z0-9_]{1,64})*$/u
const NUMERIC_REFERENCE = /\b\d+(?:\.\d+)?\b/u
// Match explicit operation phrases and if/then branching reserved for caller code.
const CODE_OWNED_OPERATION =
  /\b(?:add|divide|multiply|subtract)\b|\b(?:average|calculate|count|filter|sort|sum|weight)\s+(?:the|these|those)\b|\bcompare\s+(?:a\s+)?dates?\b|\bif\b[\s\S]*\bthen\b/iu

type SnapshotMode = 'question' | 'state'

export function assertJudgmentIdentifier(value: string, field: string): void {
  if (
    !IDENTIFIER.test(value) ||
    value === 'constructor' ||
    value === 'prototype'
  ) {
    throw new TypeError(
      `Judgment identifier rejected. Where: ${field}. Saw: an unsafe identifier. Wanted: lowercase letters, numbers, and underscores. Fix: rename it.`,
    )
  }
}

export function assertJudgmentText(value: string, field: string): void {
  if (value.length === 0 || value.length > 4096 || CONTROL.test(value)) {
    throw new TypeError(
      `Judgment text rejected. Where: ${field}. Saw: empty, oversized, or control-bearing text. Wanted: bounded plain text. Fix: revise it.`,
    )
  }
}

function assertAtomicInstructions(value: string): void {
  if (CODE_OWNED_OPERATION.test(value)) {
    throw new TypeError(
      'Judgment instructions rejected. Where: question instructions. Saw: an explicit code-owned operation. Wanted: one atomic judgment over prepared state. Fix: move filtering, counting, arithmetic, date comparison, weighting, branching, and policy into code.',
    )
  }
}

function validateStatePaths(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 16) {
    throw new TypeError(
      'Judgment state paths rejected. Where: question. Saw: an invalid path collection. Wanted: at most 16 inspected paths. Fix: list the bounded state paths.',
    )
  }
  const paths = value.map(path => {
    if (typeof path !== 'string' || !STATE_PATH.test(path)) {
      throw new TypeError(
        'Judgment state path rejected. Where: question. Saw: an unsafe path. Wanted: a dot-separated JSON path. Fix: revise the path.',
      )
    }
    return path
  })
  if (new Set(paths).size !== paths.length) {
    throw new TypeError(
      'Judgment state paths rejected. Where: question. Saw: duplicate paths. Wanted: unique inspected paths. Fix: remove the duplicate.',
    )
  }
  return Object.freeze(paths)
}

function snapshotArray(
  value: unknown[],
  seen: Set<object>,
  path: string,
  mode: SnapshotMode,
): JudgmentJson[] {
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError(
      `Judgment state rejected. Where: ${path}. Saw: symbol keys. Wanted: string-keyed JSON data. Fix: remove the symbols.`,
    )
  }
  const output: JudgmentJson[] = []
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index)
    if (descriptor === undefined || !('value' in descriptor)) {
      throw new TypeError(
        `Judgment state rejected. Where: ${path}. Saw: a sparse or accessor array. Wanted: a dense data array. Fix: materialize every position.`,
      )
    }
    output.push(
      snapshotValue(descriptor.value, seen, `${path}[${index}]`, mode),
    )
  }
  return output
}

function snapshotObject(
  value: object,
  seen: Set<object>,
  path: string,
  mode: SnapshotMode,
): { [key: string]: JudgmentJson } {
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(
      `Judgment state rejected. Where: ${path}. Saw: a custom prototype. Wanted: a plain object. Fix: copy its data.`,
    )
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError(
      `Judgment state rejected. Where: ${path}. Saw: symbol keys. Wanted: string-keyed JSON data. Fix: remove the symbols.`,
    )
  }
  const output: { [key: string]: JudgmentJson } = Object.create(null)
  const keys = Object.keys(value)
  for (let index = 0, { length } = keys; index < length; index += 1) {
    const key = keys[index]!
    if (mode === 'state') {
      assertJudgmentIdentifier(key, `${path} key`)
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || !('value' in descriptor)) {
      throw new TypeError(
        `Judgment state rejected. Where: ${path}.${key}. Saw: an accessor. Wanted: plain data. Fix: materialize it.`,
      )
    }
    output[key] = snapshotValue(descriptor.value, seen, `${path}.${key}`, mode)
  }
  return output
}

function snapshotValue(
  value: unknown,
  seen: Set<object>,
  path: string,
  mode: SnapshotMode,
): JudgmentJson {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(
        `Judgment state rejected. Where: ${path}. Saw: a nonfinite number. Wanted: finite JSON data. Fix: normalize it.`,
      )
    }
    return value
  }
  if (typeof value !== 'object') {
    throw new TypeError(
      `Judgment state rejected. Where: ${path}. Saw: unsupported data. Wanted: plain JSON data. Fix: normalize it.`,
    )
  }
  if (seen.has(value)) {
    throw new TypeError(
      `Judgment state rejected. Where: ${path}. Saw: a cycle. Wanted: acyclic JSON data. Fix: remove the cycle.`,
    )
  }
  seen.add(value)
  try {
    return Array.isArray(value)
      ? snapshotArray(value, seen, path, mode)
      : snapshotObject(value, seen, path, mode)
  } finally {
    seen.delete(value)
  }
}

export function snapshotJudgmentState(value: unknown): JudgmentJson {
  return snapshotValue(value, new Set(), 'state', 'state')
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): void {
  const actual = Object.keys(value).toSorted()
  const sortedExpected = expected.toSorted()
  if (
    actual.length !== sortedExpected.length ||
    actual.some((key, index) => key !== sortedExpected[index])
  ) {
    throw new TypeError(
      'Judgment question rejected. Where: question fields. Saw: missing or extra fields. Wanted: the exact question schema. Fix: revise the question.',
    )
  }
}

function validateChoiceQuestion(
  question: Record<string, unknown>,
): JudgmentQuestion {
  exactKeys(
    question,
    question['openSet'] === true
      ? ['criteria', 'instructions', 'openSet', 'statePaths', 'type']
      : ['criteria', 'instructions', 'statePaths', 'type'],
  )
  const criteria = question['criteria']
  if (
    criteria === null ||
    Array.isArray(criteria) ||
    typeof criteria !== 'object'
  ) {
    throw new TypeError(
      'Judgment question rejected. Where: choice criteria. Saw: a non-object rubric. Wanted: contrasting per-label criteria. Fix: revise the rubric.',
    )
  }
  const entries = Object.entries(criteria)
  if (entries.length < 2) {
    throw new TypeError(
      'Judgment question rejected. Where: choice criteria. Saw: fewer than two labels. Wanted: contrasting per-label criteria. Fix: revise the rubric.',
    )
  }
  const output: { [label: string]: string } = Object.create(null)
  const descriptions = new Set<string>()
  for (const [label, description] of entries) {
    assertJudgmentIdentifier(label, 'choice label')
    if (typeof description !== 'string') {
      throw new TypeError(
        'Choice criterion rejected. Where: choice rubric. Saw: non-string text. Wanted: bounded criterion text. Fix: replace the criterion.',
      )
    }
    assertJudgmentText(description, `choice criterion ${label}`)
    if (descriptions.has(description)) {
      throw new TypeError(
        'Choice criteria rejected. Where: choice rubric. Saw: duplicate criterion text. Wanted: contrasting criteria. Fix: distinguish the outcomes.',
      )
    }
    descriptions.add(description)
    output[label] = description
  }
  const labels = Object.keys(output)
  if (question['openSet'] === true && !labels.includes('other')) {
    throw new TypeError(
      'Open choice rejected. Where: choice rubric. Saw: no other label. Wanted: an explicit other label. Fix: add other.',
    )
  }
  return Object.freeze({
    criteria: Object.freeze(output),
    instructions: String(question['instructions']),
    ...(question['openSet'] === true ? { openSet: true as const } : {}),
    statePaths: validateStatePaths(question['statePaths']),
    type: 'choice' as const,
  })
}

function validateScoreLevel(
  value: JudgmentJson,
  labels: Set<string>,
  scores: Set<number>,
  situations: Set<string>,
): Readonly<ScoreLevel> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(
      'Score level rejected. Where: score rubric. Saw: a non-object level. Wanted: a level object. Fix: revise the level.',
    )
  }
  const level = value as Record<string, unknown>
  exactKeys(level, ['label', 'score', 'situation'])
  const { label, score, situation } = level
  if (
    typeof label !== 'string' ||
    typeof score !== 'number' ||
    typeof situation !== 'string'
  ) {
    throw new TypeError(
      'Score level rejected. Where: score rubric. Saw: invalid field types. Wanted: a label, score, and situation. Fix: revise the level.',
    )
  }
  assertJudgmentIdentifier(label, 'score label')
  assertJudgmentText(situation, 'score situation')
  if (NUMERIC_REFERENCE.test(situation)) {
    throw new TypeError(
      'Score level rejected. Where: score situation. Saw: a numeric level reference. Wanted: a standalone situation without score numbers. Fix: describe the situation in words.',
    )
  }
  if (
    !Number.isFinite(score) ||
    labels.has(label) ||
    scores.has(score) ||
    situations.has(situation)
  ) {
    throw new TypeError(
      'Score level rejected. Where: score rubric. Saw: duplicate or nonfinite data. Wanted: unique standalone levels. Fix: revise the level.',
    )
  }
  labels.add(label)
  scores.add(score)
  situations.add(situation)
  return Object.freeze({ label, score, situation })
}

function validateScoreQuestion(
  question: Record<string, unknown>,
): JudgmentQuestion {
  exactKeys(question, ['instructions', 'levels', 'statePaths', 'type'])
  if (NUMERIC_REFERENCE.test(String(question['instructions']))) {
    throw new TypeError(
      'Score question rejected. Where: instructions. Saw: a numeric level reference. Wanted: instructions independent of score numbers. Fix: remove the numeric reference.',
    )
  }
  const input = question['levels']
  if (!Array.isArray(input) || input.length < 2 || input.length > 10) {
    throw new TypeError(
      'Score levels rejected. Where: score rubric. Saw: an unsupported count. Wanted: two through ten levels. Fix: revise the levels.',
    )
  }
  const labels = new Set<string>()
  const scores = new Set<number>()
  const situations = new Set<string>()
  const levels = input.map(value =>
    validateScoreLevel(value, labels, scores, situations),
  )
  return Object.freeze({
    instructions: String(question['instructions']),
    levels: Object.freeze(levels),
    statePaths: validateStatePaths(question['statePaths']),
    type: 'score' as const,
  })
}

function validateNoulQuestion(
  question: Record<string, unknown>,
  instructions: string,
): JudgmentQuestion {
  const criteria = question['criteria']
  exactKeys(
    question,
    criteria === undefined
      ? ['instructions', 'statePaths', 'type']
      : ['criteria', 'instructions', 'statePaths', 'type'],
  )
  const statePaths = validateStatePaths(question['statePaths'])
  if (criteria === undefined) {
    return Object.freeze({ instructions, statePaths, type: 'noul' })
  }
  if (
    criteria === null ||
    Array.isArray(criteria) ||
    typeof criteria !== 'object'
  ) {
    throw new TypeError(
      'Noul criteria rejected. Where: question. Saw: a non-object boundary. Wanted: true and false boundaries. Fix: replace the criteria.',
    )
  }
  exactKeys(criteria as Record<string, unknown>, ['false', 'true'])
  const falseBoundary = (criteria as Record<string, unknown>)['false']
  const trueBoundary = (criteria as Record<string, unknown>)['true']
  if (typeof falseBoundary !== 'string' || typeof trueBoundary !== 'string') {
    throw new TypeError(
      'Noul criteria rejected. Where: question. Saw: non-string boundaries. Wanted: boundary text. Fix: replace the boundaries.',
    )
  }
  assertJudgmentText(falseBoundary, 'false criterion')
  assertJudgmentText(trueBoundary, 'true criterion')
  return Object.freeze({
    criteria: Object.freeze({ false: falseBoundary, true: trueBoundary }),
    instructions,
    statePaths,
    type: 'noul',
  })
}

function validateJudgmentQuestion(value: JudgmentJson): JudgmentQuestion {
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    throw new TypeError(
      'Judgment question rejected. Where: question map. Saw: a non-object question. Wanted: a question object. Fix: replace the question.',
    )
  }
  const question = value as Record<string, unknown>
  const instructions = question['instructions']
  if (typeof instructions !== 'string') {
    throw new TypeError(
      'Judgment instructions rejected. Where: question. Saw: non-string instructions. Wanted: bounded text. Fix: replace the instructions.',
    )
  }
  assertJudgmentText(instructions, 'instructions')
  assertAtomicInstructions(instructions)
  if (question['type'] === 'noul') {
    return validateNoulQuestion(question, instructions)
  }
  if (question['type'] === 'choice') {
    return validateChoiceQuestion(question)
  }
  if (question['type'] === 'score') {
    return validateScoreQuestion(question)
  }
  throw new TypeError(
    'Judgment question rejected. Where: question type. Saw: an unsupported type. Wanted: noul, choice, or score. Fix: replace the type.',
  )
}

export function snapshotJudgmentQuestions<Questions extends JudgmentQuestions>(
  questions: Questions,
  maxQuestions: number,
): Questions {
  const snapshot = snapshotValue(questions, new Set(), 'questions', 'question')
  if (
    snapshot === null ||
    Array.isArray(snapshot) ||
    typeof snapshot !== 'object'
  ) {
    throw new TypeError(
      'Judgment questions rejected. Where: request. Saw: a non-object collection. Wanted: a question map. Fix: replace the collection.',
    )
  }
  const entries = Object.entries(snapshot)
  if (entries.length === 0 || entries.length > maxQuestions) {
    throw new TypeError(
      'Judgment questions rejected. Where: request. Saw: an unsupported count. Wanted: a nonempty bounded set. Fix: split the request.',
    )
  }
  const output = new Map<JudgmentQuestionKey, JudgmentQuestion>()
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const { 0: key, 1: value } = entries[index]!
    assertJudgmentIdentifier(key, 'question key')
    output.set(key as JudgmentQuestionKey, validateJudgmentQuestion(value))
  }
  return Object.freeze(Object.fromEntries(output)) as Questions
}

export function validateJudgmentQuestions(
  questions: JudgmentQuestions,
  maxQuestions: number,
): void {
  snapshotJudgmentQuestions(questions, maxQuestions)
}
