import { scanComments } from './scanner.mts'

export function extractCppComments(path: string, source: string) {
  return scanComments(path, 'cpp', source)
}
