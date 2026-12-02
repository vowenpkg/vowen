import { scanComments } from './scanner.mts'

export function extractTypeScriptComments(path: string, source: string) {
  return scanComments(path, 'typescript', source)
}
