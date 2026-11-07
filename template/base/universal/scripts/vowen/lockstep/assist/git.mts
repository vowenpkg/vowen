import { gitSync } from '../../git/exec.mts'

export function readBlobBytes(root: string, sha: string, file: string): Buffer {
  // Buffer output preserves indentation, terminal escapes, and final newlines as evidence.
  const result = gitSync(['-C', root, 'show', `${sha}:${file}`], {
    stdioString: false,
  })
  if (result.error || result.status !== 0) {
    throw result.error ?? new Error(`Cannot read committed evidence: ${file}`)
  }
  return Buffer.isBuffer(result.stdout)
    ? result.stdout
    : Buffer.from(result.stdout)
}

export function readBlob(root: string, sha: string, file: string): string {
  return readBlobBytes(root, sha, file).toString('utf8')
}
