import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  constants,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { copyFile, lstat, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { object, flag, withDefault, parse } from '../../cli/optique.mts'
import { isMainModule } from '../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../.vowen/scripts/process/main/run.mts'

const COPY_FLAGS = constants.COPYFILE_FICLONE

function command(program, args) {
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) {
    throw new Error(`${program} failed; check installation and permissions`)
  }
  return result.stdout
}
function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    character =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ],
  )
}

export async function main(): Promise<number> {
  const root = process.cwd()
  const { noOpen } = parse(
    object({
      noOpen: withDefault(flag('--no-open'), false),
      json: withDefault(flag('--json'), false),
    }),
    'vowen security:report',
  )
  const output = path.join(root, '.vowen/reports/secrets.html')
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'vowen-secrets-'))
  const source = path.join(scratch, 'source')
  try {
    const files = [
      ...new Set(
        command('git', [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
        ])
          .split('\0')
          .filter(Boolean),
      ),
    ]
    const statEntries = await Promise.all(
      files.map(async file => {
        const input = path.join(root, file)
        try {
          const info = await lstat(input)
          return { file, input, info }
        } catch {
          return undefined
        }
      }),
    )
    const regularEntries = []
    const targetDirs = new Set()
    for (const entry of statEntries) {
      if (!entry) {
        continue
      }
      if (!entry.info.isFile()) {
        throw new Error(`Nonregular scan input requires review: ${entry.file}`)
      }
      const target = path.join(source, entry.file)
      targetDirs.add(path.dirname(target))
      regularEntries.push({ input: entry.input, target })
    }
    await Promise.all(
      [...targetDirs].map(dir => mkdir(dir, { recursive: true })),
    )
    await Promise.all(
      regularEntries.map(({ input, target }) =>
        copyFile(input, target, COPY_FLAGS),
      ),
    )
    const count = regularEntries.length
    const report = path.join(scratch, 'findings.json')
    const result = spawnSync(
      'gitleaks',
      [
        'dir',
        source,
        '--no-banner',
        '--redact=100',
        '--ignore-gitleaks-allow',
        '--report-format',
        'json',
        '--report-path',
        report,
      ],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
    )
    if (result.error || ![0, 1].includes(result.status)) {
      throw new Error(
        'Gitleaks scan failed; install gitleaks and rerun. No successful scan is claimed.',
      )
    }
    const findings = JSON.parse(readFileSync(report, 'utf8')).map(item => ({
      rule: item.RuleID,
      file: path.isAbsolute(item.File)
        ? path.relative(source, item.File)
        : item.File,
      line: item.StartLine,
    }))
    const reviews = JSON.parse(
      readFileSync(new URL('./review.json', import.meta.url), 'utf8'),
    )
    for (const finding of findings) {
      const line = readFileSync(path.join(root, finding.file), 'utf8').split(
        /\r?\n/,
      )[finding.line - 1]
      const hash = createHash('sha256').update(line).digest('hex')
      finding.review = reviews.find(
        item =>
          item.file === finding.file &&
          item.rule === finding.rule &&
          item.lineHash === hash,
      )?.reason
    }
    const unresolved = findings.filter(item => !item.review).length
    const rows = findings
      .map(
        item =>
          `<tr><td>${escapeHtml(item.rule)}</td><td><code>${escapeHtml(item.file)}:${item.line}</code></td><td>${escapeHtml(item.review || 'Suspected secret — review locally. If genuine, revoke or rotate it and remove it before publication.')}</td></tr>`,
      )
      .join('')
    const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Vowen secret scan</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:1100px;margin:48px auto;padding:0 24px;color:#172033;background:#f5f7fa}h1{font-size:32px}table{border-collapse:collapse;background:white;width:100%}td,th{padding:12px;text-align:left;border-bottom:1px solid #ccd3df;vertical-align:top}code{overflow-wrap:anywhere}p{max-width:85ch}</style><h1>Vowen secret scan</h1><p>${findings.length ? `${unresolved} unresolved matches; ${findings.length - unresolved} reviewed examples or nonsecret identifiers.` : 'No secrets detected by this scan.'}</p><p>Scanned ${count} tracked and eligible untracked files at ${escapeHtml(new Date().toISOString())}. Ignored local files and prior Git history are outside this scan. Detection is heuristic; a clean scan is not proof that no secret exists.</p><p>Secret values and matching source text are deliberately omitted. This report has no external dependencies or network requests.</p><table><thead><tr><th>Rule</th><th>Location</th><th>Action</th></tr></thead><tbody>${rows || '<tr><td colspan="3">No findings.</td></tr>'}</tbody></table></html>`
    mkdirSync(path.dirname(output), { recursive: true })
    writeFileSync(output, html, { mode: 0o600 })
    writeFileSync(
      path.join(path.dirname(output), 'secrets.json'),
      JSON.stringify({ filesScanned: count, findings }, null, 2),
      { mode: 0o600 },
    )
    console.log(
      `${count} files scanned; ${unresolved} unresolved matches; ${findings.length - unresolved} reviewed exceptions. Report: ${output}`,
    )
    if (!noOpen) {
      const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
      try {
        command(opener, [output])
      } catch {
        // Headless/sandboxed environments cannot launch a browser; report path was already printed.
      }
    }
    return unresolved ? 1 : 0
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Scan tracked and untracked files with gitleaks and generate a redacted HTML/JSON secrets report',
  help: 'Usage: node scripts/quality/secret/report.mts [--no-open] [--json]',
  json: 'result',
  intents: ['generate gitleaks secret report', 'run secret scan report'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
