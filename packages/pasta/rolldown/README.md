# Vowen Rolldown snippets

Copy a plugin together with its tests into the repository you are contributing to. The [interactive audit](../../docs/catalog-audit.html) explains the contracts and reviews the older template implementations against [Rolldown's plugin API](https://rolldown.rs/reference/Interface.Plugin).

```sh
node dist/bin/vowen.mts inline rolldown/unreachable rolldown/output-policy --root /path/to/project --dry-run
node dist/bin/vowen.mts inline rolldown/unreachable rolldown/output-policy --root /path/to/project --apply
```

Generated files live under `.config/vowen/rolldown/`. Import the selected plugin from your project's existing Rolldown config. Run the copied tests with `node --test .config/vowen/rolldown/tests/*.test.mts`. Integration fixtures use the project's installed Rolldown, or `VOWEN_ROLLDOWN_MODULE` pointing to an existing `dist/index.mjs`. They fail if the required bundler is unavailable; no package download occurs.

| Catalog entry               | Contract                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `rolldown/exact-alias`      | Redirect an exact import to an absolute local path.                                                               |
| `rolldown/unreachable`      | Supply explicit stubs and reject any that survive tree shaking.                                                   |
| `rolldown/source-override`  | Replace known source only when its SHA-256 matches.                                                               |
| `rolldown/output-policy`    | Enforce emitted JS byte/chunk budgets and named import restrictions.                                              |
| `rolldown/build-report`     | Emit rendered module, export and import evidence.                                                                 |
| `rolldown/direct-cjs-calls` | Rewrite safe `(0, obj.prop)(...)` CJS calls to direct `obj.prop(...)` calls.                                      |
| `rolldown/config`           | Starter Node/ESM build with `charset: 'ascii'`, `postBanner` V8 compile hint on entry chunks, budget, and report. |

<details>
<summary>Reference-only templates</summary>

`reference/` preserves six template implementations. Empty stubs, guarded defines and the snapshot regex workaround have correctness limitations described in the audit. Engine-range folding and prebundle collision handling require their parser, source-map and compatibility suites before promotion. These files are not automatically generated into consumer repositories.

Source overrides require tests for the specific replacement behavior. Output-policy import checks use emitted metadata; they do not inspect arbitrary computed runtime strings. None of these plugins authorizes globally disabling side-effect tracking.

</details>
