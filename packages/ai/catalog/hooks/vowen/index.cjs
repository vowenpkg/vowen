#!/usr/bin/env node
'use strict'

// Hand-written thin loader for the vowen hook dispatch bundle. NOT bundled —
// it stays plain CJS so V8's compile cache reliably caches AND auto-flushes it
// (a type-stripped .mts loader did not auto-flush: a normal exit left zero
// cache files). It turns the compile cache on, then requires the CJS bundle.
// The dispatcher reads the event from process.argv[2], which settings.json
// passes as `node .../hooks/vowen/index.cjs <Event>`. This loader is
// hand-written and lives ABOVE `_dist/` — that dir holds exclusively build
// output.
//
// See docs/agents.md/vowen/hook-bundle.md.

try {
  // enableCompileCache (Node >= 22.8.0) caches the compiled bytecode for every
  // CJS module the bundle pulls in and flushes it on normal exit; the next
  // spawn skips recompilation. The optional call keeps the loader running on
  // older Node (>= 18) where the fn doesn't exist — the cache is pure perf,
  // uncached is correct.
  //
  // No path argument, on purpose. Node reads NODE_COMPILE_CACHE itself, and
  // `.git-hooks/_shared/run-step.sh` is the ONE place that names the directory;
  // a second literal here is how the two drift apart. Where the variable is
  // unset, Node picks its own temp default, which is still a cache and still
  // outside the tree. Either way the cache is temp-rooted, so it can never land
  // inside the sync payload, and it needs no repo root — it works the same
  // when this file runs as the template/base/ seed, where a 3-up anchor would
  // resolve to `template/base/` itself.
  require('node:module').enableCompileCache?.()
} catch {
  // A sandbox that forbids the cache dir: fall through and run the bundle
  // uncached rather than failing the hook.
}

// enableCompileCache (above) only caches modules required AFTER it runs, so it
// MUST precede the first non-builtin require. Keep `./_dist/vowen-pack.generated.cjs` — and every
// other non-builtin require — BELOW this line; only `node:` builtins (path / fs
// / module) may load above.
// Reaches `process.stderr` only when called (bundle-load failure), not at
// module eval — accessing the stream at eval time would capture a TTY/pipe
// handle on every import.
//
// This is the vowen hook-system HEALTH NET, and it lives HERE — in the
// hand-written loader, OUTSIDE `_dist/vowen-pack.generated.cjs` — on purpose: a net that
// detects "the bundle failed to load" cannot live inside the bundle it checks.
// Every dispatched event routes through this loader, so a missing/broken bundle
// means every vowen hook is silently OFF until it is rebuilt (source repo) or
// re-fetched (member). On the SessionStart event the loader ALSO emits a loud,
// actionable notice on Claude Code's SessionStart channel (stdout
// additionalContext) so the failure surfaces in the transcript instead of
// scrolling past as one stderr line; other events stay quiet (one stderr line).
function reportBundleLoadFailure(e) {
  const detail = String(e && e.message ? e.message : e)
  process.stderr.write(
    '[vowen-hook-dispatch] bundle load failed (fail-open): ' + detail + '\n',
  )
  // argv layout: `node .../index.cjs <Event>` — the event is argv[2].
  if (process.argv[2] === 'SessionStart') {
    try {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            additionalContext:
              '[vowen-hook-dispatch] The vowen hook bundle failed to load — every ' +
              'vowen hook is OFF this session (fail-open). Rebuild it in the ' +
              'vowen with `node .vowen/scripts/build/hook-bundle.mts`, or in a ' +
              'member re-fetch the release payload (reinstall / `pnpm run prepare`). ' +
              'Error: ' +
              detail,
          },
        }),
      )
    } catch {
      // Never let the health notice itself hang the session.
    }
  }
  process.exit(0)
}

try {
  require('./_dist/vowen-pack.generated.cjs')
} catch (e) {
  // Fail-open: a broken/missing bundle must never block a tool call.
  // settings.json wires every dispatched event through THIS loader, so a
  // missing bundle means those hooks are silently off until it is rebuilt
  // (source repo) or fetched from the release bundle (member).
  reportBundleLoadFailure(e)
}
