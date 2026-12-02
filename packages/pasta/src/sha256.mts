// Vowen utility: SHA-256 content identities. Uses only Node built-ins.
import { createHash } from 'node:crypto'
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}
