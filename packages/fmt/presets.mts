export const FMT_DOMAIN = 'fmt'

export const FMT_PRESETS = Object.freeze({
  assets: Object.freeze({
    configs: Object.freeze(['image-optimization.json']),
    description:
      'Asset formatting and optimization for PNG, JXL, and SVG files',
    domain: FMT_DOMAIN,
    id: 'fmt/assets',
    packages: Object.freeze(['@vowen/fmt']),
  }),
  recommended: Object.freeze({
    configs: Object.freeze([
      'clang-format',
      'editorconfig',
      'oxfmtrc.json',
      'rustfmt.toml',
    ]),
    description:
      'Default Vowen formatting across JS/TS (Oxfmt), Rust (Rustfmt), C++ (Clang-Format), and EditorConfig',
    domain: FMT_DOMAIN,
    id: 'fmt/recommended',
    packages: Object.freeze(['@vowen/fmt']),
  }),
})

export function listFmtPresets() {
  return Object.values(FMT_PRESETS)
}

export function getFmtPreset(name) {
  return Object.hasOwn(FMT_PRESETS, name) ? FMT_PRESETS[name] : undefined
}
