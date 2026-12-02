import { validate } from './config.validator.mts'

export function validationMessage(errors) {
  return errors
    .map(error => {
      const location = Array.isArray(error.path)
        ? error.path.join('.') || '(root)'
        : error.path || error.instancePath || '(root)'
      return `${location}: ${error.message}`
    })
    .join('\n')
}

function validateContextPaths(config) {
  const paths = new Set()
  for (const context of config.contexts) {
    const { path } = context
    if (
      path !== '.' &&
      (path.startsWith('/') ||
        path.includes('\\') ||
        path.includes('\0') ||
        path.split('/').some(part => !part || part === '.' || part === '..'))
    ) {
      throw new TypeError(
        `Invalid Vowen config: contexts path must be a normalized repository-relative path: ${path}`,
      )
    }
    const key = `${path.toLowerCase()}\0${context.profile}`
    if (paths.has(key)) {
      throw new TypeError(
        `Invalid Vowen config: profile contexts must be unique per path, including case-insensitive duplicates: ${path} (${context.profile})`,
      )
    }
    paths.add(key)
  }
}

export function parseConfig(value) {
  const result = validate(value)
  if (!result.valid) {
    throw new TypeError(
      `Invalid Vowen config:\n${validationMessage(result.errors)}`,
    )
  }
  validateContextPaths(value)
  return value
}
