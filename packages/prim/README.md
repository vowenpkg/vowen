# Vowen primordial tools

Copy this tool into your project's `scripts/vowen/cli/prim/` directory. Copy the primordial helper leaves you intend to use into `scripts/vowen/lib/primordials/`. The project owns both copies; the generated CLI bundle has no npm runtime dependencies.

Run with Node 26 or later:

```sh
node scripts/vowen/cli/prim/bin/prim.mjs mod --target . --dir src --json
node scripts/vowen/cli/prim/bin/prim.mjs mod --target . --dir src --apply --json
node scripts/vowen/cli/prim/bin/prim.mjs lint --target . --dir src --json
```

`mod` previews by default. Review the planned changes before applying them. Static calls whose globals are locally shadowed, computed calls and optional calls are left alone. Prototype receiver guesses require explicit opt-in; a method name alone does not prove a receiver's type. The structural linter reports constructor aliases and locations; it is not an Oxlint plugin.

Prim's source uses pinned development dependencies for its CLI parser, text diff formatter, and WASM parser. `pnpm build:prim` bundles the CLI and transform entry points, then copies the parser WASM runtime beside them. The generated consumer bundle needs only Node built-ins at runtime; its files and dependency notices are included in the catalog preview. Build output stays ignored in Vowen's checkout.

## Build transforms

The source transformer and Rolldown adapter are available from the copied bundle at `scripts/vowen/cli/prim/src/index.mjs`:

```ts
import path from 'node:path'
import { primordialTransform } from './scripts/vowen/cli/prim/src/index.mjs'

const sourceRoot = path.resolve('src') + path.sep
export default {
  plugins: [
    primordialTransform({
      include: id => id.startsWith(sourceRoot),
      surface: path.resolve('scripts/vowen/lib/primordials'),
    }),
  ],
}
```

Selection is mandatory. The adapter excludes its own helper surface, uses local relative imports, and performs no filesystem writes, AI requests or guessed receiver rewrites. Existing primordial-name collisions conservatively leave a module unchanged. `transformPrimordials(source, id, options)` offers the same in-memory operation to other integrations. Actual build tests cover Rolldown; other bundlers need their own integration tests.

Source maps are not generated (`map: null`). Do not adopt this adapter where accurate transformed-source debugging or mapped coverage is required until that support is implemented. Test the emitted program in the target project's runtime, including initialization order and any patched builtins.
