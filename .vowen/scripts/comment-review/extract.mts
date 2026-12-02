import pathModule from 'node:path'

import { extractCppComments } from './extract/cpp.mts'
import { extractGoComments } from './extract/go.mts'
import { extractRustComments } from './extract/rust.mts'
import { extractTypeScriptComments } from './extract/typescript.mts'
import type { CommentUnit } from './types.mts'

export function extractComments(path: string, source: string): CommentUnit[] {
  const extension = pathModule.extname(path).toLowerCase()
  if (extension === '.rs') {
    return extractRustComments(path, source)
  }
  if (extension === '.go') {
    return extractGoComments(path, source)
  }
  if (['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp'].includes(extension)) {
    return extractCppComments(path, source)
  }
  if (['.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx'].includes(extension)) {
    return extractTypeScriptComments(path, source)
  }
  return []
}
