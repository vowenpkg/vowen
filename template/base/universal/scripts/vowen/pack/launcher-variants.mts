/**
 * @file The prebuilt dispatch-launcher variant contract - ONE list of
 *   (platform, arch) → filename shared by the publish-bundle producer, which
 *   stages CI-built binaries under {@link LAUNCHER_VARIANTS_REL_DIR}, the
 *   dir-mirror skip list so a hydrated binary never reads as drift, and
 *   `build/snapshot-launcher.mts`, which copies a matching prebuilt instead of
 *   invoking `cc`. Names follow the same `<platform>-<arch>` convention pnpm
 *   uses for its own prebuilt binaries, on node's `process.platform` and
 *   `process.arch` tokens (darwin, linux, win32; x64, arm64). The fetcher
 *   matches those tokens at runtime to pick its launcher, so the spellings are
 *   a contract. Linux binaries link libc statically, so each architecture
 *   serves both glibc and musl. Windows ships x64 and arm64 binaries.
 *   darwin ships TWO THIN per-arch binaries rather than one fat universal. A
 *   fat build would have to be staged under both darwin names, since lookup is
 *   by (platform, arch), which writes the same 50 KB twice; the thin pair is
 *   43,600 bytes against 101,328. Apple clang ad-hoc linker-signs the thin
 *   arm64 output exactly as it does the fat one's arm64 slice, so the arm64
 *   mandatory-signature rule is still satisfied. The launcher is
 *   ABI-independent - it never links node - so a variant is keyed by OS and
 *   arch alone and survives every node version switch.
 */

export const LAUNCHER_VARIANTS_REL_DIR = '.claude/hooks/vowen/_dist/launchers'

export interface LauncherVariant {
  arch: string
  fileName: string
  platform: string
}

function isElfLauncher(view: DataView, arch: string): boolean {
  return (
    view.getUint32(0, false) === 0x7f_45_4c_46 &&
    view.getUint8(4) === 2 &&
    view.getUint8(5) === 1 &&
    [2, 3].includes(view.getUint16(16, true)) &&
    view.getUint16(18, true) ===
      (arch === 'arm64' ? 183 : arch === 'x64' ? 62 : -1)
  )
}

function isMachLauncher(view: DataView, arch: string): boolean {
  return (
    view.getUint32(0, true) === 0xfe_ed_fa_cf &&
    view.getUint32(4, true) ===
      (arch === 'arm64' ? 0x1_00_00_0c : arch === 'x64' ? 0x1_00_00_07 : -1) &&
    view.getUint32(12, true) === 2
  )
}

function isPeLauncher(view: DataView, arch: string): boolean {
  if (view.getUint16(0, true) !== 0x5a_4d) {
    return false
  }
  const pe = view.getUint32(60, true)
  if (pe < 64 || pe + 26 > view.byteLength) {
    return false
  }
  const optionalSize = view.getUint16(pe + 20, true)
  return (
    view.getUint32(pe, true) === 0x45_50 &&
    view.getUint16(pe + 4, true) ===
      (arch === 'x64' ? 0x86_64 : arch === 'arm64' ? 0xaa_64 : -1) &&
    (view.getUint16(pe + 22, true) & 2) !== 0 &&
    optionalSize >= 2 &&
    pe + 24 + optionalSize <= view.byteLength &&
    view.getUint16(pe + 24, true) === 0x2_0b
  )
}

export function isLauncherVariantBinary(
  bytes: Uint8Array,
  variant: LauncherVariant,
): boolean {
  if (bytes.byteLength < 64) {
    return false
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (variant.platform === 'linux') {
    return isElfLauncher(view, variant.arch)
  }
  if (variant.platform === 'darwin') {
    return isMachLauncher(view, variant.arch)
  }
  return variant.platform === 'win32' && isPeLauncher(view, variant.arch)
}

/**
 * The bundle filename for a (platform, arch) pair — `.exe` suffixed on
 * Windows, bare elsewhere. Arch names follow node's `process.arch` values.
 */
export function launcherVariantFileName(
  platform: string,
  arch: string,
): string {
  const ext = platform === 'win32' ? '.exe' : ''
  return `dispatch-launcher-${platform}-${arch}${ext}`
}

/**
 * The bundle-relative path of a variant, for producers and fetch validators.
 */
export function launcherVariantRelPath(platform: string, arch: string): string {
  return `${LAUNCHER_VARIANTS_REL_DIR}/${launcherVariantFileName(platform, arch)}`
}

/**
 * Every variant the release bundle may carry. A platform+arch absent here
 * (for example, BSD) falls back to the host `cc` compile, and past that
 * to the compile-cache baseline — the fail-open ladder is unchanged.
 */
export const LAUNCHER_VARIANTS: readonly LauncherVariant[] = [
  {
    arch: 'arm64',
    fileName: launcherVariantFileName('darwin', 'arm64'),
    platform: 'darwin',
  },
  {
    arch: 'x64',
    fileName: launcherVariantFileName('darwin', 'x64'),
    platform: 'darwin',
  },
  {
    arch: 'arm64',
    fileName: launcherVariantFileName('linux', 'arm64'),
    platform: 'linux',
  },
  {
    arch: 'x64',
    fileName: launcherVariantFileName('linux', 'x64'),
    platform: 'linux',
  },
  {
    arch: 'arm64',
    fileName: launcherVariantFileName('win32', 'arm64'),
    platform: 'win32',
  },
  {
    arch: 'x64',
    fileName: launcherVariantFileName('win32', 'x64'),
    platform: 'win32',
  },
]
