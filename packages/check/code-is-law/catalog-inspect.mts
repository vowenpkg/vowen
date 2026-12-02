/**
 * @file Single-pass TypeScript `.mts` source metadata inspector for the
 *   code-is-law script catalog (`isCli`, `describe`, `help`, `heavyJob`, exports).
 */

export interface ScriptCatalogEntry {
  path: string
  isCli: boolean
  describe: string
  help?: string
  heavyJob?: string
  exports: string[]
}

const LINE_COMMENT_RE = /^\/\/\s*(.+)$/mu
const EXPORT_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/u
const SCRIPT_INSPECT_RE =
  /(?:^export\s+(?:(?:async\s+)?(?:function|const|let|class|interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)|(?:type\s+)?\{([^}]+)\}))|\b(describe|help|heavyJob)\s*:\s*(?:'([^'\n]+)'|"([^"\n]+)")|\b(?:runMain|isMainModule)\s*\(|import\.meta\.url\s*===/gmu

function extractLeadingComment(source: string): string {
  let pos = 0
  if (source.startsWith('#!')) {
    const nl = source.indexOf('\n')
    pos = nl === -1 ? source.length : nl + 1
  }
  while (pos < source.length && source.charCodeAt(pos) <= 32) {
    pos += 1
  }
  if (source.startsWith('/**', pos)) {
    const end = source.indexOf('*/', pos + 3)
    if (end !== -1) {
      const cleaned = source
        .slice(pos + 3, end)
        .split('\n')
        .map(line => line.replace(/^\s*\*\s?/u, '').trim())
        .filter(
          line =>
            line.length > 0 &&
            !line.startsWith('@param') &&
            !line.startsWith('@returns'),
        )
        .map(line => line.replace(/^@file\s+/u, ''))
        .join(' ')
        .replace(/\s+/gu, ' ')
        .trim()
      if (cleaned.length > 0) {
        const sentence = /^[^.!?]+[.!?]/u.exec(cleaned)?.[0] ?? cleaned
        return sentence.slice(0, 140)
      }
    }
  }
  const tail = pos === 0 ? source : source.slice(pos)
  const lineMatch = tail.includes('//') ? LINE_COMMENT_RE.exec(tail) : null
  return lineMatch?.[1]?.trim().slice(0, 140) ?? ''
}

export function inspectScriptSource(
  relPath: string,
  source: string,
): ScriptCatalogEntry {
  let isCli = source.startsWith('#!/')
  let describeField: string | undefined
  let help: string | undefined
  let heavyJob: string | undefined
  const names = new Set<string>()
  SCRIPT_INSPECT_RE.lastIndex = 0
  let match = SCRIPT_INSPECT_RE.exec(source)
  while (match !== null) {
    if (match[1]) {
      names.add(match[1])
    } else if (match[2]) {
      for (const part of match[2].split(',')) {
        const cleaned = part
          .trim()
          .replace(/^type\s+/u, '')
          .trim()
        if (!cleaned) {
          continue
        }
        const segments = cleaned.split(/\s+as\s+/u)
        const exported = (segments[1] ?? segments[0] ?? '').trim()
        if (EXPORT_IDENT_RE.test(exported)) {
          names.add(exported)
        }
      }
    } else if (match[3]) {
      const value = match[4] ?? match[5]
      if (match[3] === 'describe' && describeField === undefined) {
        describeField = value
      } else if (match[3] === 'help' && help === undefined) {
        help = value
      } else if (match[3] === 'heavyJob' && heavyJob === undefined) {
        heavyJob = value
      }
    } else {
      isCli = true
    }
    match = SCRIPT_INSPECT_RE.exec(source)
  }
  const entry: ScriptCatalogEntry = {
    path: relPath,
    isCli,
    describe: describeField ?? extractLeadingComment(source),
    exports: [...names].toSorted(),
  }
  if (help) {
    entry.help = help
  }
  if (heavyJob) {
    entry.heavyJob = heavyJob
  }
  return entry
}
