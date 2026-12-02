import { scanComments } from './scanner.mts'

export function extractGoComments(path: string, source: string) {
  return scanComments(path, 'go', source)
}
