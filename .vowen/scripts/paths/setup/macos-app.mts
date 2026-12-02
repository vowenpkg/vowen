import path from 'node:path'

export function macOsAppPaths(app: string): {
  contents: string
  macOS: string
  resources: string
  info: string
} {
  const contents = path.join(app, 'Contents')
  return {
    contents,
    macOS: path.join(contents, 'MacOS'),
    resources: path.join(contents, 'Resources'),
    info: path.join(contents, 'Info.plist'),
  }
}
