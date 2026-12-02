// require-regex-comment: path words as segments or conventional identifier suffixes.
const PATH_SUBJECT_NAME_RE =
  /(?:^|_)(?:abs|base|cwd|dest|dir|entry|file|from|input|output|path|rel|root|src|target|to)(?:_|$)|(?:P|p)ath$|(?:F|f)ile$|(?:D|d)ir$/

const NODE_PATH_CALL_NAMES: ReadonlySet<string> = new Set([
  'basename',
  'dirname',
  'extname',
  'join',
  'normalize',
  'relative',
  'resolve',
])

export interface PathSubjectFacts {
  readonly __proto__: null
  readonly normalizedAssignments: number[]
  readonly normalizedCalls: Array<{ position: number; proximity: number }>
  readonly pathEvidence: number[]
  readonly resets: number[]
}

export function createPathSubjectFacts(): PathSubjectFacts {
  return {
    __proto__: null,
    normalizedAssignments: [],
    normalizedCalls: [],
    pathEvidence: [],
    resets: [],
  }
}

function getGenerationBounds(facts: PathSubjectFacts, position: number) {
  let start = -1
  let end = Number.POSITIVE_INFINITY
  for (let i = 0, { length } = facts.resets; i < length; i += 1) {
    const reset = facts.resets[i]!
    if (reset <= position && reset > start) {
      start = reset
    } else if (reset > position && reset < end) {
      end = reset
    }
  }
  return { __proto__: null, end, start }
}

export function hasPathSubjectEvidence(
  facts: PathSubjectFacts,
  position: number,
): boolean {
  const { end, start } = getGenerationBounds(facts, position)
  return facts.pathEvidence.some(value => value >= start && value < end)
}

export function isPathSubjectNormalized(
  facts: PathSubjectFacts,
  position: number,
  proximity: number,
): boolean {
  const { end, start } = getGenerationBounds(facts, position)
  return (
    facts.normalizedAssignments.some(
      value => value >= start && value <= position && value < end,
    ) ||
    facts.normalizedCalls.some(
      call =>
        call.position >= start &&
        call.position <= position &&
        call.position < end &&
        proximity - call.proximity <= 20,
    )
  )
}

export function isKnownPathCall(
  name: string,
  source: 'node:path' | 'node:url',
): boolean {
  return source === 'node:path'
    ? NODE_PATH_CALL_NAMES.has(name)
    : name === 'fileURLToPath'
}

export function isPathSubject(
  name: string,
  options: { hasPathProvenance?: boolean | undefined } = {},
): boolean {
  return PATH_SUBJECT_NAME_RE.test(name) || options.hasPathProvenance === true
}
