// Match dependency, generated, upstream, and vendored directory segments.
const EXCLUDED =
  /(?:^|\/)(?:dist|node_modules|upstream|vendor|vendored|generated)(?:\/|$)/u

export type CommentReviewScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'modified' }
  | { readonly kind: 'staged' }
  | {
      readonly base: string
      readonly head: string
      readonly kind: 'revision'
    }

export function commentReviewPathEligible(path: string): boolean {
  return (
    !EXCLUDED.test(path) &&
    !path.endsWith('.generated.ts') &&
    !path.endsWith('.min.js')
  )
}

export function parseCommentReviewScope(
  args: readonly string[],
): CommentReviewScope {
  const all = args.includes('--all')
  const staged = args.includes('--staged')
  const baseIndex = args.indexOf('--base')
  const headIndex = args.indexOf('--head')
  const hasRevision = baseIndex !== -1 || headIndex !== -1
  if (Number(all) + Number(staged) + Number(hasRevision) > 1) {
    throw new Error(
      'Comment scope failed. Where: scope flags. Saw: multiple scopes. Wanted: one of --all, --staged, or --base with --head. Fix: remove the extra scope.',
    )
  }
  if (hasRevision) {
    const base = args[baseIndex + 1]
    const head = args[headIndex + 1]
    if (
      baseIndex === -1 ||
      headIndex === -1 ||
      base === undefined ||
      head === undefined ||
      base.startsWith('--') ||
      head.startsWith('--')
    ) {
      throw new Error(
        'Comment scope failed. Where: revision scope. Saw: an incomplete revision pair. Wanted: --base <revision> --head <revision>. Fix: supply both revisions.',
      )
    }
    if (!validCommentRevision(base) || !validCommentRevision(head)) {
      throw new Error(
        'Comment scope failed. Where: revision scope. Saw: an unsafe revision. Wanted: a branch, tag, or commit identifier without options or revision operators. Fix: supply a plain revision name.',
      )
    }
    return { base, head, kind: 'revision' }
  }
  if (all) {
    return { kind: 'all' }
  }
  if (staged) {
    return { kind: 'staged' }
  }
  return { kind: 'modified' }
}

export function validCommentRevision(value: string): boolean {
  // Accept plain refs and hexadecimal object identifiers without Git operators.
  return (
    value.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(value) &&
    !value.includes('..') &&
    !value.includes('@{')
  )
}
