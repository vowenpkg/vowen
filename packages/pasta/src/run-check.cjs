// MIT licensed. Shared by Vowen hooks and ordinary repository check scripts.
function runCheck(args) {
  const [script, ...rest] = args
  if (!script) {
    throw new Error('Usage: hook check <repository-check-script> [args...]')
  }
  const { spawnSync } = require('node:child_process')
  const result = spawnSync(process.execPath, ['--', script, ...rest], {
    stdio: 'inherit',
    shell: false,
  })
  if (result.error) {
    throw result.error
  }
  if (result.signal) {
    process.kill(process.pid, result.signal)
  } else {
    process.exitCode = result.status ?? 1
  }
}
if (typeof module !== 'undefined') {
  module.exports = { runCheck }
}
