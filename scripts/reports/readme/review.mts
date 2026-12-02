#!/usr/bin/env node
/**
 * @file Generate a self-contained portless HTML README review report covering
 *   root `README.md`, all 17 `packages/*\/README.md`, and the 16 native leaf
 *   packages, comparing current READMEs against Vowen's pithy `0.1.0` baseline.
 */

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../../../.vowen/scripts/paths.mts'
import { isMainModule } from '../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../.vowen/scripts/process/main/run.mts'
import { getScriptArgs } from '../../../.vowen/scripts/process/script-output.mts'
import { reportHref } from '../../../.vowen/scripts/reports/url.mts'
import { ensureReportsServer } from '../../../.vowen/scripts/serve/reports.mts'
import { vowenReportPath } from '../../../.vowen/scripts/spend/report/path.mts'

export type ReadmeTier = 'trim' | 'add-basics' | 'ready'

export interface ReadmeReviewEntry {
  readonly id: string
  readonly pkgName: string
  readonly relPath: string
  readonly version: string
  readonly description: string
  readonly archetype: PackageReadmeArchetype
  readonly lines: number
  readonly words: number
  readonly chars: number
  readonly currentGrade: number
  readonly proposedGrade: number
  readonly violations: readonly PackageReadmeViolation[]
  readonly proposedViolations: readonly PackageReadmeViolation[]
  readonly h1: string
  readonly h1MatchesPkgName: boolean
  readonly hasBadge: boolean
  readonly hasInstall: boolean
  readonly hasUsage: boolean
  readonly hasLicense: boolean
  readonly tier: ReadmeTier
  readonly notes: readonly string[]
  readonly current: string
  readonly proposedPithy: string
}

import {
  checkPackageReadmeText,
  classifyPackageArchetype,
} from '../../../packages/check/codify/check-package-readmes.mts'
import type {
  PackageManifestInput,
  PackageReadmeArchetype,
  PackageReadmeViolation,
} from '../../../packages/check/codify/check-package-readmes.mts'
import { measureReadability } from '../../../packages/check/codify/readability.mts'
import {
  GITHUB_MARKDOWN_CSS,
  escapeHtml,
  renderMarkdownToHtml,
} from './preview.mts'
import { buildArchetypeProposedReadme } from './proposals.mts'

export { escapeHtml }

export function countWords(text: string): number {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/u).length : 0
}

export function extractBadgeLine(markdown: string): string | undefined {
  for (const line of markdown.split(/\r?\n/u)) {
    if (
      line.includes('assets/coverage.svg') ||
      line.includes('assets/badges/')
    ) {
      return line.trim()
    }
  }
  return undefined
}

export function buildProposedPithyReadme(options: {
  pkgName: string
  description: string
  badgeLine: string | undefined
}): string {
  const parts = [`# ${options.pkgName}`]
  if (options.badgeLine) {
    parts.push('', options.badgeLine)
  }
  parts.push(
    '',
    options.description || `Vowen package ${options.pkgName}.`,
    '',
    '## Install',
    '',
    '```sh',
    `pnpm add ${options.pkgName}`,
    '```',
    '',
    '## Usage',
    '',
    '```ts',
    `import * as pkg from '${options.pkgName}'`,
    '```',
    '',
    '## License',
    '',
    'MIT',
    '',
  )
  return parts.join('\n')
}

export function analyzeReadmeEntry(options: {
  id: string
  pkgName: string
  relPath: string
  version: string
  description: string
  content: string
  pkg?: PackageManifestInput | undefined
}): ReadmeReviewEntry {
  const { content, description, id, pkgName, relPath, version } = options
  const pkg: PackageManifestInput = options.pkg ?? {
    name: pkgName,
    description,
  }
  const archetype = classifyPackageArchetype(pkg)
  const lines = content.split(/\r?\n/u).length
  const words = countWords(content)
  const chars = content.length
  const h1Match = /^#\s+(.+?)\s*$/mu.exec(content)
  const h1 = h1Match ? `# ${h1Match[1]}` : '(missing)'
  const h1MatchesPkgName = h1Match?.[1]?.trim() === pkgName
  const badgeLine = extractBadgeLine(content)
  const hasBadge = Boolean(badgeLine)
  const hasInstall = /^##\s+Install\b/imu.test(content)
  const hasUsage = /^##\s+(?:Usage|Exports)\b/imu.test(content)
  const hasLicense = /^##\s+License\b/imu.test(content)

  const violations = checkPackageReadmeText({
    pkg,
    relPath,
    markdown: content,
  })
  const proposedPithy = buildArchetypeProposedReadme({
    pkg,
    archetype,
    badgeLine,
  })
  const proposedViolations = checkPackageReadmeText({
    pkg,
    relPath,
    markdown: proposedPithy,
  })
  const currentGrade = measureReadability(content).gradeLevel
  const proposedGrade = measureReadability(proposedPithy).gradeLevel

  const notes = violations.map(v => `[${v.rule}] ${v.message}`)
  const tier: ReadmeTier =
    words > 140 ? 'trim' : violations.length > 0 ? 'add-basics' : 'ready'

  return {
    id,
    pkgName,
    relPath,
    version,
    description,
    archetype,
    lines,
    words,
    chars,
    currentGrade,
    proposedGrade,
    violations,
    proposedViolations,
    h1,
    h1MatchesPkgName,
    hasBadge,
    hasInstall,
    hasUsage,
    hasLicense,
    tier,
    notes,
    current: content,
    proposedPithy,
  }
}

export function collectReadmeEntries(options?: {
  readonly repoRoot?: string | undefined
}): ReadmeReviewEntry[] {
  const repoRoot = options?.repoRoot ?? REPO_ROOT
  const entries: ReadmeReviewEntry[] = []
  const rootPkg = JSON.parse(
    readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
  ) as PackageManifestInput & { version: string }
  entries.push(
    analyzeReadmeEntry({
      id: 'root-cli',
      pkgName: rootPkg.name,
      relPath: 'README.md',
      version: rootPkg.version,
      description: rootPkg.description ?? '',
      content: readFileSync(path.join(repoRoot, 'README.md'), 'utf8'),
      pkg: rootPkg,
    }),
  )
  const packagesDir = path.join(repoRoot, 'packages')
  const dirs = readdirSync(packagesDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .toSorted()
  for (const dir of dirs) {
    const pkgPath = path.join(packagesDir, dir, 'package.json')
    const readmePath = path.join(packagesDir, dir, 'README.md')
    if (!existsSync(pkgPath) || !existsSync(readmePath)) {
      continue
    }
    const pkg = JSON.parse(
      readFileSync(pkgPath, 'utf8'),
    ) as PackageManifestInput & { version: string }
    entries.push(
      analyzeReadmeEntry({
        id: `pkg-${dir}`,
        pkgName: pkg.name,
        relPath: `packages/${dir}/README.md`,
        version: pkg.version,
        description: pkg.description ?? '',
        content: readFileSync(readmePath, 'utf8'),
        pkg,
      }),
    )
  }
  return entries
}

export function renderReadmeReviewHtml(
  entries: readonly ReadmeReviewEntry[],
  generatedAt: string,
  options?: { readonly repoRoot?: string | undefined },
): string {
  const repoRoot = options?.repoRoot ?? REPO_ROOT
  const trimCount = entries.filter(e => e.tier === 'trim').length
  const basicsCount = entries.filter(e => e.tier === 'add-basics').length
  const readyCount = entries.filter(e => e.tier === 'ready').length
  const totalWords = entries.reduce((sum, e) => sum + e.words, 0)

  const rowsHtml = entries
    .map(
      e => `<tr data-tier="${escapeHtml(e.tier)}">
        <td><input type="checkbox" class="signoff" data-pkg="${escapeHtml(e.pkgName)}" aria-label="Approve ${escapeHtml(e.pkgName)}" /></td>
        <td><a href="#card-${escapeHtml(e.id)}"><code>${escapeHtml(e.pkgName)}</code></a></td>
        <td><span class="pill pill-add-basics">${escapeHtml(e.archetype)}</span></td>
        <td>${e.words}w · FK ${e.currentGrade}</td>
        <td><span class="pill pill-${escapeHtml(e.tier)}">${escapeHtml(e.tier)}</span></td>
        <td>${e.violations.length > 0 ? `${e.violations.length} law(s): ${escapeHtml(e.violations.map(v => v.rule).join(', '))}` : 'Ready for 0.1.0'}</td>
      </tr>`,
    )
    .join('\n')

  const cardsHtml = entries
    .map(e => {
      const proposedWords = countWords(e.proposedPithy)
      const currentHtml = renderMarkdownToHtml(e.current, { repoRoot })
      const proposedHtml = renderMarkdownToHtml(e.proposedPithy, { repoRoot })
      return `<article class="card" id="card-${escapeHtml(e.id)}" data-tier="${escapeHtml(e.tier)}">
        <header class="card-head">
          <div>
            <h3><code>${escapeHtml(e.pkgName)}</code> <span class="muted">(${escapeHtml(e.relPath)} · v${escapeHtml(e.version)})</span></h3>
            <p class="muted">${e.notes.length > 0 ? escapeHtml(e.notes.join(' · ')) : 'Meets pithy 0.1.0 baseline.'}</p>
          </div>
          <div class="card-actions">
            <div class="seg" role="group" aria-label="View mode for ${escapeHtml(e.pkgName)}">
              <button type="button" class="seg-btn active" data-view="preview" aria-pressed="true">Preview</button>
              <button type="button" class="seg-btn" data-view="source" aria-pressed="false">Source</button>
            </div>
            <span class="pill pill-${escapeHtml(e.tier)}">${escapeHtml(e.tier)}</span>
          </div>
        </header>
        <div class="split">
          <section>
            <div class="col-head"><span>Current (${e.words}w · FK ${e.currentGrade} · ${e.violations.length} law(s))</span></div>
            <div class="md-preview markdown-body">${currentHtml}</div>
            <pre class="md-source hidden">${escapeHtml(e.current)}</pre>
          </section>
          <section>
            <div class="col-head">
              <span>Proposed Pithy 0.1.0 (${proposedWords}w · FK ${e.proposedGrade} · ${e.proposedViolations.length} laws)</span>
              <button type="button" class="btn-primary copy-btn" data-copy="${escapeHtml(e.proposedPithy)}">Copy</button>
            </div>
            <div class="md-preview markdown-body">${proposedHtml}</div>
            <pre class="md-source hidden">${escapeHtml(e.proposedPithy)}</pre>
          </section>
        </div>
      </article>`
    })
    .join('\n')

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Vowen README Review (0.1.0)</title>
  <style>
    :root { --bg:#fff; --fg:#111827; --muted:#4b5563; --border:#e5e7eb; --card:#f9fafb; --accent:#7c3aed; --accent-bg:#f5f3ff; --btn-bg:#111827; --btn-fg:#fff; }
    @media (prefers-color-scheme: dark) {
      :root { --bg:#09090b; --fg:#f4f4f5; --muted:#a1a1aa; --border:#27272a; --card:#18181b; --accent:#a78bfa; --accent-bg:#1e1b2e; --btn-bg:#fff; --btn-fg:#09090b; }
    }
    * { box-sizing:border-box; }
    body { margin:0; font:14px/1.5 system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--fg); }
    main { max-width:1280px; margin:0 auto; padding:24px 20px 64px; }
    h1,h2,h3 { margin:0 0 8px; }
    .muted { color:var(--muted); font-size:13px; }
    .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin:16px 0 24px; }
    .kpi { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:12px 14px; }
    .kpi strong { display:block; font-size:22px; }
    .aside { background:var(--accent-bg); border:1px solid var(--accent); border-radius:10px; padding:14px 16px; margin:16px 0 24px; }
    .aside h2 { color:var(--accent); font-size:15px; }
    .toolbar { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin:16px 0; }
    .filters { display:flex; gap:8px; flex-wrap:wrap; }
    .seg { display:inline-flex; border:1px solid var(--border); border-radius:999px; overflow:hidden; background:var(--bg); }
    .seg-btn { border:0; background:transparent; color:var(--muted); padding:5px 12px; font-size:12px; font-weight:600; cursor:pointer; }
    .seg-btn.active { background:var(--btn-bg); color:var(--btn-fg); }
    .card-actions { display:flex; align-items:center; gap:10px; flex-shrink:0; }
    .btn-primary, .filter-btn { border:1px solid var(--border); border-radius:999px; padding:6px 14px; font-size:13px; cursor:pointer; background:var(--card); color:var(--fg); }
    .btn-primary, .filter-btn.active { background:var(--btn-bg); color:var(--btn-fg); border-color:var(--btn-bg); }
    button:focus-visible, a:focus-visible, input:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
    table { width:100%; border-collapse:collapse; margin-bottom:28px; font-size:13px; }
    th,td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--border); }
    .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; text-transform:uppercase; }
    .pill-trim { background:#fef3c7; color:#92400e; }
    .pill-add-basics { background:#e0e7ff; color:#3730a3; }
    .pill-ready { background:#dcfce7; color:#166534; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; margin-bottom:18px; }
    .card-head { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:12px; }
    .split { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
    @media (max-width:900px) { .split { grid-template-columns:1fr; } }
    .col-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; font-size:12px; font-weight:600; color:var(--muted); }
    pre.md-source { margin:0; padding:14px 16px; background:var(--bg); border:1px solid var(--border); border-radius:8px; overflow:auto; max-height:460px; font-size:12px; line-height:1.45; white-space:pre-wrap; }
    .hidden { display:none; }
    ${GITHUB_MARKDOWN_CSS}
  </style>
</head>
<body>
  <main>
    <h1>Vowen README Review — Initial 0.1.0 Release</h1>
    <p class="muted">Measured at ${escapeHtml(generatedAt)} · ${entries.length} committed READMEs + 16 native leaf packages (<code>@vowen/guard-*</code> / <code>@vowen/scan-*</code> use generated 1-paragraph platform READMEs).</p>

    <section class="kpis">
      <div class="kpi"><span class="muted">Measured READMEs</span><strong>${entries.length}</strong></div>
      <div class="kpi"><span class="muted">Total Words</span><strong>${totalWords}</strong></div>
      <div class="kpi"><span class="muted">Trim Recommended</span><strong>${trimCount}</strong></div>
      <div class="kpi"><span class="muted">Add Basics</span><strong>${basicsCount}</strong></div>
      <div class="kpi"><span class="muted">Ready</span><strong>${readyCount}</strong></div>
    </section>

    <aside class="aside">
      <h2>Vowen Initial Publishing README Plan (Less is More)</h2>
      <p><strong>Stage 0 (0.0.0 Placeholder):</strong> 3-line name-reservation README for OIDC Trusted Publishing setup. <strong>Stage 1 (0.1.0 Initial Release):</strong> Target <strong>40–90 words</strong> per package (H1 matching npm name, coverage badge, 1-sentence purpose, <code>## Install</code>, tiny <code>## Usage</code>, <code>## License</code>). <strong>Stage 2 (1.0.0 Full Docs):</strong> Expand after launch/blog post.</p>
    </aside>

    <div class="toolbar">
      <div class="filters" role="group" aria-label="Filter packages">
        <button type="button" class="filter-btn active" data-filter="all">All (${entries.length})</button>
        <button type="button" class="filter-btn" data-filter="trim">Trim Recommended (${trimCount})</button>
        <button type="button" class="filter-btn" data-filter="add-basics">Add Basics (${basicsCount})</button>
        <button type="button" class="filter-btn" data-filter="ready">Ready (${readyCount})</button>
      </div>
      <div class="seg" role="group" aria-label="Global README view mode">
        <button type="button" class="seg-btn active" data-view-global="preview" aria-pressed="true">GitHub Preview</button>
        <button type="button" class="seg-btn" data-view-global="source" aria-pressed="false">Markdown Source</button>
      </div>
    </div>

    <table>
      <thead><tr><th>OK</th><th>Package</th><th>Archetype</th><th>Size / FK</th><th>Status</th><th>Codified Laws</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <section>${cardsHtml}</section>
  </main>
  <script>
    const key = 'vowen-readme-review-v1';
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    document.querySelectorAll('.signoff').forEach(cb => {
      cb.checked = Boolean(saved[cb.dataset.pkg]);
      cb.addEventListener('change', () => { saved[cb.dataset.pkg] = cb.checked; localStorage.setItem(key, JSON.stringify(saved)); });
    });
    document.querySelectorAll('.filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const f = btn.dataset.filter;
        document.querySelectorAll('tbody tr, .card').forEach(el => el.classList.toggle('hidden', f !== 'all' && el.dataset.tier !== f));
      });
    });
    function setCardView(card, mode) {
      const showSource = mode === 'source';
      card.querySelectorAll('.md-preview').forEach(el => el.classList.toggle('hidden', showSource));
      card.querySelectorAll('.md-source').forEach(el => el.classList.toggle('hidden', !showSource));
      card.querySelectorAll('[data-view]').forEach(btn => {
        const active = btn.dataset.view === mode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }
    document.querySelectorAll('[data-view]').forEach(btn => {
      btn.addEventListener('click', () => {
        const card = btn.closest('.card');
        if (card) setCardView(card, btn.dataset.view);
      });
    });
    document.querySelectorAll('[data-view-global]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.viewGlobal;
        document.querySelectorAll('[data-view-global]').forEach(b => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        document.querySelectorAll('.card').forEach(card => setCardView(card, mode));
      });
    });
    document.querySelectorAll('.copy-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        await navigator.clipboard.writeText(btn.dataset.copy || '');
        const prev = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = prev; }, 1200);
      });
    });
  </script>
</body>
</html>`
}

export async function main(): Promise<number> {
  const args = getScriptArgs()
  const noServe = args.includes('--no-serve')
  const noOpen = args.includes('--no-open')
  const json = args.includes('--json')

  const entries = collectReadmeEntries({ repoRoot: REPO_ROOT })
  const html = renderReadmeReviewHtml(entries, new Date().toISOString(), {
    repoRoot: REPO_ROOT,
  })
  const targetPath = vowenReportPath('readme-review')
  mkdirSync(path.dirname(targetPath), { recursive: true })
  writeFileSync(targetPath, html, 'utf8')

  if (!noServe) {
    await ensureReportsServer()
  }
  const url = reportHref(targetPath)
  if (!noOpen && !noServe) {
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
    spawnSync(opener, [url], { stdio: 'ignore' })
  }
  if (json) {
    console.log(
      JSON.stringify(
        { ok: true, count: entries.length, targetPath, url },
        null,
        2,
      ),
    )
  } else {
    console.log(`Report: ${targetPath}`)
    console.log(`URL: ${url}`)
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Generate a portless HTML README review report for root and all 18 workspace packages',
  help: 'Usage: node scripts/reports/readme/review.mts [--no-serve] [--no-open] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  void runMain(main, SCRIPT_META)
}
