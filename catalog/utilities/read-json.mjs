// Vowen utility: JSON with a useful source path on errors.
import { readFileSync } from 'node:fs'
export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (cause) {
    throw new Error(`Cannot read JSON from ${file}: ${cause.message}`, {
      cause,
    })
  }
}
