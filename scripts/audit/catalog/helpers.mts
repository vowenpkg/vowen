import path from 'node:path'

export function handleReplacementLog(level, log, handler) {
  if (log.code === 'UNRESOLVED_IMPORT') throw new Error(log.message)
  if (level === 'error') handler(level, log)
}

export function catalogReportPath(root, environment = process.env) {
  return path.resolve(
    environment.VOWEN_CATALOG_CHECK_REPORT ||
      path.join(root, 'docs/audit/catalog-checks.json'),
  )
}
