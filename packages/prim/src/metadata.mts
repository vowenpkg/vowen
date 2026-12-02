export function buildCliManifest(parts) {
  return { ...parts }
}
export function describeRequest(args) {
  return args.includes('--describe')
    ? args.includes('--json')
      ? 'json'
      : 'text'
    : undefined
}
export function renderDescribe(manifest, format) {
  return format === 'json'
    ? JSON.stringify(manifest) + '\n'
    : manifest.description + '\n'
}
