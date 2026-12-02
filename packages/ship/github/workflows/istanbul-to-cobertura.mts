import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export interface IstanbulFileCoverage {
  path?: string
  statementMap?: Record<string, { start?: { line?: number } }>
  s?: Record<string, number>
}

export function xmlEscape(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function ratio(covered: number, total: number): string {
  return total === 0 ? '1' : (covered / total).toFixed(4)
}

export function coberturaXml(
  report: Record<string, IstanbulFileCoverage>,
  root: string,
  packageName = 'project',
): string {
  const files: Array<{
    name: string
    lines: Map<number, boolean>
  }> = []
  for (const [key, coverage] of Object.entries(report)) {
    const filename = coverage.path ?? key
    const absolute = path.resolve(root, filename)
    const relative = path.relative(root, absolute).split(path.sep).join('/')
    if (
      relative === '..' ||
      relative.startsWith('../') ||
      path.isAbsolute(relative)
    ) {
      throw new Error(`Coverage path escapes the repository: ${filename}`)
    }
    const lines = new Map<number, boolean>()
    for (const [id, statement] of Object.entries(coverage.statementMap ?? {})) {
      const line = statement.start?.line
      const hits = coverage.s?.[id]
      if (!Number.isSafeInteger(line) || line! < 1 || !Number.isFinite(hits)) {
        continue
      }
      lines.set(line!, (lines.get(line!) ?? false) || hits! > 0)
    }
    if (lines.size) files.push({ name: relative, lines })
  }
  files.sort((left, right) => left.name.localeCompare(right.name))
  if (!files.length) {
    throw new Error('Istanbul coverage report contains no executable lines')
  }

  const linesTotal = files.reduce((sum, file) => sum + file.lines.size, 0)
  const linesCovered = files.reduce(
    (sum, file) => sum + [...file.lines.values()].filter(Boolean).length,
    0,
  )
  const classes = files
    .map(file => {
      const covered = [...file.lines.values()].filter(Boolean).length
      const lines = [...file.lines]
        .sort(([left], [right]) => left - right)
        .map(
          ([number, hit]) =>
            `            <line number="${number}" hits="${hit ? 1 : 0}"/>`,
        )
        .join('\n')
      return [
        `        <class name="${xmlEscape(file.name)}" filename="${xmlEscape(file.name)}" line-rate="${ratio(covered, file.lines.size)}" branch-rate="0" complexity="0">`,
        '          <methods/>',
        '          <lines>',
        lines,
        '          </lines>',
        '        </class>',
      ].join('\n')
    })
    .join('\n')

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<coverage line-rate="${ratio(linesCovered, linesTotal)}" branch-rate="0" lines-covered="${linesCovered}" lines-valid="${linesTotal}" branches-covered="0" branches-valid="0" complexity="0" version="1.0" timestamp="${Math.floor(Date.now() / 1000)}">`,
    '  <sources>',
    '    <source>.</source>',
    '  </sources>',
    '  <packages>',
    `    <package name="${xmlEscape(packageName)}" line-rate="${ratio(linesCovered, linesTotal)}" branch-rate="0" complexity="0">`,
    '      <classes>',
    classes,
    '      </classes>',
    '    </package>',
    '  </packages>',
    '</coverage>',
    '',
  ].join('\n')
}

export function convertIstanbulToCobertura(
  input: string,
  output: string,
  root = process.cwd(),
): string {
  const report = JSON.parse(readFileSync(input, 'utf8')) as Record<
    string,
    IstanbulFileCoverage
  >
  const xml = coberturaXml(report, root)
  mkdirSync(path.dirname(path.resolve(output)), { recursive: true })
  writeFileSync(output, xml)
  return output
}

export function main(argv = process.argv.slice(2)): number {
  const [input, output] = argv
  if (!input || !output || argv.length !== 2) {
    throw new Error(
      'Usage: node .vowen/scripts/cover/istanbul-to-cobertura.mts <coverage-final.json> <coverage.xml>',
    )
  }
  convertIstanbulToCobertura(input, output)
  return 0
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  process.exitCode = main()
}
