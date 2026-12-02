/**
 * @file Canonical Homebrew tap SHA pins — the ONE source the pinned-bundle CI
 *   flow reads to check each tap out at a commit at least `SOAK_DAYS` old.
 *   Every version present at that SHA is definitionally soaked, so one pin per
 *   tap soaks every install from it. Owned by
 *   `.vowen/scripts/update/brew.mts` (regenerated whole; never
 *   hand-edit), gated offline by
 *   `.vowen/scripts/check/brew-install-is-pinned.mts` (each pin >= SOAK_DAYS
 *   old + internally consistent). Advance: `node
 *   .vowen/scripts/update/brew.mts --soak-days N`.
 */

export interface BrewTapPin {
  // ISO-8601 committer date of `sha` (YYYY-MM-DDTHH:MM:SSZ) — the soak clock.
  readonly committedAt: string
  // The commit the tap is checked out at during a pinned install.
  readonly sha: string
  // The tap repo, `owner/repo` form.
  readonly tap: 'Homebrew/homebrew-cask' | 'Homebrew/homebrew-core'
}

export const BREW_TAP_PINS: readonly BrewTapPin[] = [
  {
    committedAt: '2026-10-25T17:39:36Z',
    sha: '87cccd4dca34d7418325b5e1dd48edf2a0ee5d02',
    tap: 'Homebrew/homebrew-cask',
  },
  {
    committedAt: '2026-10-25T18:19:35Z',
    sha: '0e8aef3f2eda67e313062404b82778d2b4c1009e',
    tap: 'Homebrew/homebrew-core',
  },
]
