import { lstatSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import type { GlyphPart, RepoGlyph } from './glyph-types.mts'
import type { LogomarkVariant } from './glyph-render.mts'
import {
  LOGOMARK_VARIANTS,
  repoLogomarkInverseSvg,
  repoLogomarkSvg,
} from './glyph-render.mts'

export function glyphAssetPath(
  checkout: string,
  variant: LogomarkVariant,
): string {
  return path.join(
    checkout,
    'assets',
    'repo',
    variant === 'inverse' ? 'logomark-inverse.svg' : 'logomark.svg',
  )
}

function glyphDefinitionPath(checkout: string): string {
  return path.join(checkout, 'scripts', 'repo', 'gen', 'glyph.mts')
}

function assertGlyphPath(checkout: string, target: string): void {
  const root = path.resolve(checkout)
  let current = path.resolve(target)
  while (current !== root) {
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (
      stat &&
      (stat.isSymbolicLink() ||
        (current === path.resolve(target)
          ? !stat.isFile()
          : !stat.isDirectory()))
    ) {
      throw new Error(
        `Invalid glyph path at ${current}. Expected a regular file or directory without symlinks. Replace the path before generating.`,
      )
    }
    const parent = path.dirname(current)
    if (parent === current) {
      throw new Error(
        `Invalid glyph target at ${target}. Expected a descendant of ${checkout}. Use the repository asset path.`,
      )
    }
    current = parent
  }
}

function glyphText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || /[<>"&]/.test(value)) {
    throw new TypeError(
      `Invalid glyph ${field}. Expected nonempty SVG attribute text. Correct the repository glyph definition.`,
    )
  }
  return value
}

function glyphPaths(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(
      `Invalid glyph ${field}. Expected nonempty path data. Correct the repository glyph definition.`,
    )
  }
  return value.map(entry => {
    const text = glyphText(entry, field)
    if (!/^[Mm][MmZzLlHhVvCcSsQqTtAaEe\d\s.,+-]*$/.test(text)) {
      throw new TypeError(
        `Invalid glyph ${field}. Expected SVG path commands and numbers. Correct the repository glyph definition.`,
      )
    }
    return text
  })
}

function validateGlyphPart(value: unknown): GlyphPart {
  if (!isPlainObject(value)) {
    throw new TypeError(
      'Invalid glyph part. Expected a path object. Correct the repository glyph definition.',
    )
  }
  if (
    value['fillRule'] !== undefined &&
    value['fillRule'] !== 'evenodd' &&
    value['fillRule'] !== 'nonzero'
  ) {
    throw new TypeError(
      'Invalid glyph fill rule. Expected evenodd or nonzero. Correct the repository glyph definition.',
    )
  }
  return {
    paths: glyphPaths(value['paths'], 'paths'),
    cutouts:
      value['cutouts'] === undefined
        ? undefined
        : glyphPaths(value['cutouts'], 'cutouts'),
    cutoutTransform:
      value['cutoutTransform'] === undefined
        ? undefined
        : glyphText(value['cutoutTransform'], 'cutoutTransform'),
    fillRule: value['fillRule'],
    transform:
      value['transform'] === undefined
        ? undefined
        : glyphText(value['transform'], 'transform'),
  }
}

export function validateRepoGlyph(value: unknown): RepoGlyph {
  if (
    !isPlainObject(value) ||
    !Array.isArray(value['parts']) ||
    value['parts'].length === 0
  ) {
    throw new TypeError(
      'Invalid repository glyph. Expected REPO_GLYPH with nonempty parts. Correct scripts/repo/gen/glyph.mts.',
    )
  }
  const viewBox = glyphText(value['viewBox'], 'viewBox')
  const box = viewBox.trim().split(/\s+/).map(Number)
  if (
    box.length !== 4 ||
    box[0] !== 0 ||
    box[1] !== 0 ||
    !Number.isFinite(box[2]) ||
    box[2]! <= 0 ||
    box[2] !== box[3]
  ) {
    throw new TypeError(
      'Invalid glyph viewBox. Expected 0 0 size size with a positive finite size. Correct scripts/repo/gen/glyph.mts.',
    )
  }
  if (typeof value['source'] !== 'string' || !value['source'].trim()) {
    throw new TypeError(
      'Invalid glyph source. Expected nonempty source documentation. Correct scripts/repo/gen/glyph.mts.',
    )
  }
  return {
    label: glyphText(value['label'], 'label'),
    parts: value['parts'].map(validateGlyphPart),
    source: value['source'],
    viewBox: box.join(' '),
  }
}

export async function loadRepoGlyph(
  checkout: string,
): Promise<RepoGlyph | undefined> {
  const target = glyphDefinitionPath(checkout)
  assertGlyphPath(checkout, target)
  const stat = lstatSync(target, { throwIfNoEntry: false })
  if (!stat) {
    return undefined
  }
  const url = pathToFileURL(target)
  url.searchParams.set('version', `${stat.mtimeMs}-${stat.size}`)
  const definition: unknown = await import(url.href)
  if (
    typeof definition !== 'object' ||
    definition === null ||
    !('REPO_GLYPH' in definition)
  ) {
    throw new TypeError(
      `Invalid glyph module at ${target}. Expected a REPO_GLYPH export. Add the repository glyph definition.`,
    )
  }
  return validateRepoGlyph(definition.REPO_GLYPH)
}

function assertGlyphOutputClean(checkout: string, target: string): void {
  const status = spawnSync(
    'git',
    ['status', '--porcelain', '--untracked-files=all', '--', target],
    { cwd: checkout },
  )
  const existing = lstatSync(target, { throwIfNoEntry: false })
  const tracked = existing
    ? spawnSync('git', ['ls-files', '--error-unmatch', '--', target], {
        cwd: checkout,
      })
    : undefined
  if (
    status.status !== 0 ||
    status.stdout?.trim() ||
    (tracked && tracked.status !== 0)
  ) {
    throw new Error(
      `Cannot update glyph at ${target}. Expected a clean tracked asset or an absent new asset. Commit or resolve local work before generating.`,
    )
  }
}

export async function generateRepoGlyphs(
  checkout: string,
  { checkMode = false }: { checkMode?: boolean | undefined } = {},
): Promise<number> {
  const glyph = await loadRepoGlyph(checkout)
  const optimizer = glyph ? await import('./svg/optimize.mts') : undefined
  const changes: Array<{ target: string; desired: string }> = []
  for (const variant of LOGOMARK_VARIANTS) {
    const target = glyphAssetPath(checkout, variant)
    assertGlyphPath(checkout, target)
    const exists = lstatSync(target, { throwIfNoEntry: false }) !== undefined
    if (!glyph) {
      if (exists) {
        throw new Error(
          `Missing glyph definition for ${target}. Expected scripts/repo/gen/glyph.mts before changing assets. Restore the definition or remove the obsolete asset explicitly.`,
        )
      }
      continue
    }
    const desired = optimizer!.optimiseSvg(
      variant === 'inverse'
        ? repoLogomarkInverseSvg(glyph)
        : repoLogomarkSvg(glyph),
    )
    if (exists && (await fs.readFile(target, 'utf8')) === desired) {
      continue
    }
    changes.push({ target, desired })
  }
  if (!checkMode) {
    for (const { target } of changes) {
      assertGlyphOutputClean(checkout, target)
    }
    for (const { target, desired } of changes) {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, desired)
    }
  }
  return changes.length
}
