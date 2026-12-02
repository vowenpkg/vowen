// MIT licensed. See LICENSE in the generated library.

/**
 * @file Format descriptor for `Cargo.toml` — Rust's package manifest. Currently
 *   only used for `detectFormat` recognition; no parser is wired yet.
 */

import { ObjectFreeze } from '../../primordials/object.mts'

export const CARGO_TOML_FORMAT = ObjectFreeze({
  __proto__: null,
  ecosystem: 'cargo',
  type: 'manifest',
})

export const CARGO_TOML_FILENAME = 'Cargo.toml'
