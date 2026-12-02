import { scanComments } from './scanner.mts'

export function extractRustComments(path: string, source: string) {
  return scanComments(path, 'rust', source)
}
