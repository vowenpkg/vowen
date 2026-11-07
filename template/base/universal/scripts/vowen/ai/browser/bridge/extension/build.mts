import crypto from 'node:crypto'
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  utimes,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { browserBridgePackagedFingerprint } from '../installation.mts'
import {
  browserExecutableArtifactFilename,
  browserExecutableReference,
} from '../worker-artifact.mts'
import {
  BROWSER_BRIDGE_ALLOWED_ORIGINS,
  BROWSER_BRIDGE_EXTENSION_ID,
} from '../policy.mts'

export { browserBridgePackagedFingerprint }

const normalizedTime = new Date('2000-01-01T00:00:00.000Z')
async function browserBridgeSourceFiles(
  root: string,
  directory = root,
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  const sortedEntries = entries.toSorted((left, right) =>
    left.name.localeCompare(right.name),
  )
  for (let index = 0, { length } = sortedEntries; index < length; index += 1) {
    const entry = sortedEntries[index]!
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await browserBridgeSourceFiles(root, target)))
    } else if (entry.isFile()) {
      files.push(path.relative(root, target))
    } else {
      throw new Error(
        `Browser bridge source is invalid. Where: ${target}. Saw: a non-file entry; wanted regular source files. Fix: remove the link or special entry and retry.`,
      )
    }
  }
  return files
}

export async function browserBridgeSourceFingerprint(
  sourceRoot: string,
): Promise<string> {
  const chunks: Buffer[] = []
  for (const relative of await browserBridgeSourceFiles(sourceRoot)) {
    chunks.push(Buffer.from(relative), Buffer.from([0]))
    chunks.push(
      await readFile(path.join(sourceRoot, relative)),
      Buffer.from([0]),
    )
  }
  return crypto.hash('sha256', Buffer.concat(chunks), 'hex')
}

export function assertBrowserBridgeVersion(version: string): string {
  // Three or four decimal components with no leading zeros.
  if (
    !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2,3}$/u.test(version) ||
    version.split('.').some(part => Number(part) > 65_535) ||
    version.split('.').every(part => Number(part) === 0)
  ) {
    throw new Error(
      'Browser bridge version is unsupported. Where: extension manifest. Saw: a non-Chrome version; wanted three or four numeric components at most 65535 and a nonzero component. Fix: align the manifest version and retry.',
    )
  }
  return version
}

export function browserBridgeManifestVersion(
  sourceFingerprint: string,
): string {
  if (!/^[a-f\d]{64}$/u.test(sourceFingerprint)) {
    throw new Error(
      'Browser generation identity is invalid. Where: extension manifest version. Saw: an invalid source fingerprint; wanted the canonical source digest. Fix: rebuild from verified inputs.',
    )
  }
  const words = [0, 4, 8, 12].map(offset =>
    Number.parseInt(sourceFingerprint.slice(offset, offset + 4), 16),
  )
  words[3] = 1 + (words[3]! % 65_535)
  return assertBrowserBridgeVersion(words.join('.'))
}

function browserExtensionId(publicKey: Buffer): string {
  return [
    ...crypto.createHash('sha256').update(publicKey).digest().subarray(0, 16),
  ]
    .flatMap(byte => [byte >> 4, byte & 0x0f])
    .map(value => String.fromCharCode(97 + value))
    .join('')
}

export function browserBridgeManifest(
  source: unknown,
  sourceFingerprint: string,
  fingerprint: string,
): Record<string, unknown> {
  if (!isPlainObject(source) || !/^[a-f\d]{64}$/u.test(fingerprint)) {
    throw new Error(
      'Browser bridge manifest input is invalid. Where: extension source manifest. Saw: an unsupported value; wanted canonical source and package fingerprints. Fix: align the manifest and retry.',
    )
  }
  const version = browserBridgeManifestVersion(sourceFingerprint)
  const key = source['key']
  if (
    typeof key !== 'string' ||
    browserExtensionId(Buffer.from(key, 'base64')) !==
      BROWSER_BRIDGE_EXTENSION_ID
  ) {
    throw new Error(
      `Browser bridge manifest key is unexpected. Where: extension manifest. Saw: a different extension identity; wanted ${BROWSER_BRIDGE_EXTENSION_ID}. Fix: restore the reviewed public key and retry.`,
    )
  }
  const matches = BROWSER_BRIDGE_ALLOWED_ORIGINS.map(origin => `${origin}/*`)
  const manifest: Record<string, unknown> = {
    ...source,
    content_scripts: [
      {
        js: ['npm-visit.generated.js'],
        matches: ['https://www.npmjs.com/*'],
        all_frames: false,
        run_at: 'document_idle',
      },
    ],
    host_permissions: [...matches],
    key,
    version,
    version_name: fingerprint,
  }
  delete manifest['side_panel']
  delete manifest['web_accessible_resources']
  if (isPlainObject(manifest['action'])) {
    delete manifest['action']['default_popup']
  }
  delete manifest['update_url']
  return manifest
}

export function browserBridgeNavigatorHtml(
  options: { scriptFilename?: string | undefined } = {},
): string {
  const { scriptFilename = 'navigator-view.generated.js' } = options
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Keel Keel Browser Bridge</title>
<link rel="icon" href="icons/shield-32.png">
<link rel="stylesheet" href="navigator-view.css">
<link rel="stylesheet" href="navigator-map.css">
</head>
<body>
<main id="navigator-view" class="map" aria-labelledby="route">
  <header id="route-header" class="panel-head" hidden>
    <button id="history-toggle" class="route-picker" aria-expanded="false" aria-controls="history">
      <h1 id="route" tabindex="-1">Keel Keel Browser Bridge</h1>
      <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
    <div class="panel-menu-wrap">
      <button id="panel-menu-toggle" class="panel-menu-toggle" aria-expanded="false" aria-haspopup="menu" aria-controls="panel-menu" aria-label="Panel options" disabled hidden>
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="3" cy="8" r="1.4" fill="currentColor"/><circle cx="8" cy="8" r="1.4" fill="currentColor"/><circle cx="13" cy="8" r="1.4" fill="currentColor"/></svg>
      </button>
      <div id="panel-menu" class="panel-menu" role="menu" hidden>
        <button id="history-clear" class="panel-menu-item" role="menuitem" disabled hidden>Clear action history</button>
      </div>
    </div>
    <section id="history" aria-labelledby="history-title" hidden>
      <h2 id="history-title" class="visually-hidden">Recent actions</h2>
      <ul id="history-list"></ul>
    </section>
  </header>
  <section id="route-map" class="route-map" aria-label="Action progress" hidden>
    <div class="route-frame">
      <div class="route">
        <ol id="waypoints" class="waypoints"></ol>
      </div>
    </div>
    <div class="route-progress">
      <span class="track"><span id="route-fill" class="fill"></span></span>
      <span id="route-count" class="count"></span>
      <span class="count-label">steps</span>
    </div>
  </section>
  <p id="stage" class="stage" hidden></p>
  <details id="npm-context" class="npm-context" hidden>
    <summary>npm session</summary>
    <p id="npm-context-status" aria-live="polite"></p>
    <p id="npm-context-error"></p>
    <button id="npm-context-refresh" class="secondary" disabled>Refresh</button>
    <button id="npm-context-clear" class="quiet" disabled hidden>Clear npm session</button>
  </details>
  <p id="guidance" class="guidance" aria-live="polite" hidden></p>
  <section id="route-details" aria-label="Action details" hidden>
    <dl>
      <div><dt>Destination</dt><dd id="destination"></dd></div>
      <div><dt>Instructions</dt><dd id="instructions"></dd></div>
    </dl>
    <section id="route-change" class="route-change" aria-labelledby="route-change-title" hidden>
      <h2 id="route-change-title">Requested change</h2>
      <p id="mutation"></p>
      <details>
        <summary>Technical digest</summary>
        <code id="digest"></code>
      </details>
    </section>
  </section>
  <div id="controls" class="controls" hidden>
    <button id="complete" class="primary" disabled>Complete route</button>
    <button id="continue" class="secondary" disabled>Return to route</button>
    <button id="cancel" class="quiet" disabled>Stop remaining work</button>
  </div>
</main>
</body>
<script type="module" src="${scriptFilename}"></script>
</html>
`
}

export async function bundleBrowserBridgeEntry(
  input: string,
  output: string,
  forbiddenPaths: readonly string[],
  options: { workerSourceFingerprint?: string | undefined } = {},
): Promise<void> {
  const { workerSourceFingerprint } = options
  const { rolldown } = await import('rolldown')
  const bundle = await rolldown({
    experimental: { attachDebugInfo: 'none' },
    input,
    platform: 'browser',
    tsconfig: false,
    treeshake: true,
    transform: {
      define:
        workerSourceFingerprint === undefined
          ? {}
          : {
              KEEL_BROWSER_WORKER_SOURCE_FINGERPRINT: JSON.stringify(
                workerSourceFingerprint,
              ),
            },
    },
  })
  try {
    const result = await bundle.generate({
      format: 'iife',
      // Setup installs this extension; its .mts sources remain readable.
      // oxlint-disable-next-line keel/no-minified-bundler-output -- Setup.
      minify: true,
      sourcemap: false,
    })
    const chunks = result.output.filter(item => item.type === 'chunk')
    const assets = result.output.filter(item => item.type === 'asset')
    const chunk = chunks[0]
    if (
      result.output.length !== 1 ||
      chunks.length !== 1 ||
      assets.length !== 0 ||
      !chunk ||
      chunk.imports.length > 0 ||
      chunk.dynamicImports.length > 0 ||
      forbiddenPaths.some(forbidden => chunk.code.includes(forbidden))
    ) {
      throw new Error(
        'Browser bridge bundle is not self-contained. Where: extension staging. Saw: external output or a local path; wanted one relocatable module. Fix: remove external imports and retry.',
      )
    }
    await writeFile(output, chunk.code, { mode: 0o644 })
  } finally {
    await bundle.close()
  }
}

export async function stageBrowserBridgeExtension(
  sourceRoot: string,
  destination: string,
  sourceFingerprint: string,
): Promise<string> {
  if (!/^[a-f\d]{64}$/u.test(sourceFingerprint)) {
    throw new Error(
      'Browser worker identity is invalid. Where: extension staging. Saw an invalid source fingerprint; wanted the installation source digest. Fix: pass the verified build input fingerprint.',
    )
  }
  await mkdir(destination, { recursive: true })
  await writeFile(
    path.join(destination, 'maintenance-version.json'),
    '{"version":1}\n',
    { mode: 0o644 },
  )
  const manifestSource: unknown = JSON.parse(
    await readFile(path.join(sourceRoot, 'manifest.json'), 'utf8'),
  )
  let manifest = browserBridgeManifest(
    manifestSource,
    sourceFingerprint,
    '0'.repeat(64),
  )
  await writeFile(
    path.join(destination, 'manifest.json'),
    `${JSON.stringify(manifest, undefined, 2)}\n`,
    { mode: 0o644 },
  )
  await mkdir(path.join(destination, 'icons'), { recursive: true, mode: 0o755 })
  for (const size of [16, 32, 48, 128]) {
    await copyFile(
      path.join(sourceRoot, 'icons', `shield-${size}.png`),
      path.join(destination, 'icons', `shield-${size}.png`),
    )
    await copyFile(
      path.join(sourceRoot, 'icons', `shield-off-${size}.png`),
      path.join(destination, 'icons', `shield-off-${size}.png`),
    )
  }
  const executableNames = new Map<string, string>()
  for (const [entry, name] of [
    ['background.mts', 'background'],
    ['npm/visit.mts', 'npm-visit'],
  ] as const) {
    const output = `${name}.generated.js`
    await bundleBrowserBridgeEntry(
      path.join(sourceRoot, entry),
      path.join(destination, output),
      [sourceRoot, destination],
      { workerSourceFingerprint: sourceFingerprint },
    )
    const outputPath = path.join(destination, output)
    const filename = browserExecutableArtifactFilename(
      name,
      await readFile(outputPath),
    )
    await rename(outputPath, path.join(destination, filename))
    executableNames.set(output, filename)
  }
  for (const script of manifest['content_scripts'] as Array<{ js: string[] }>) {
    script.js = script.js.map(filename =>
      browserExecutableReference(executableNames, filename),
    )
  }
  manifest = {
    ...manifest,
    background: {
      service_worker: browserExecutableReference(
        executableNames,
        'background.generated.js',
      ),
      type: 'module',
    },
  }
  await writeFile(
    path.join(destination, 'manifest.json'),
    `${JSON.stringify(manifest, undefined, 2)}\n`,
    { mode: 0o644 },
  )
  const stagedFiles = (await browserBridgeSourceFiles(destination)).map(
    relative => path.join(destination, relative),
  )
  for (let index = 0, { length } = stagedFiles; index < length; index += 1) {
    await chmod(stagedFiles[index]!, 0o644)
  }
  const fingerprint = await browserBridgePackagedFingerprint(destination)
  manifest = { ...manifest, version_name: fingerprint }
  await writeFile(
    path.join(destination, 'manifest.json'),
    `${JSON.stringify(manifest, undefined, 2)}\n`,
    { mode: 0o644 },
  )
  for (let index = 0, { length } = stagedFiles; index < length; index += 1) {
    await utimes(stagedFiles[index]!, normalizedTime, normalizedTime)
  }
  await utimes(destination, normalizedTime, normalizedTime)
  return fingerprint
}
