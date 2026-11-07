# browser-extension-build-current

Run `pnpm run ai:drive:check` after changing browser bridge extension source.
This verifies installed artifacts and the protocol, capability, and security floors.
Compatible source changes remain usable. Doctor reports them as an available update.
Finish active browser tasks before running `pnpm run ai:drive:setup`.

`scripts/vowen/check/browser-extension-build-current.mts` verifies the installed
receipt and compatibility contract. The
`browser-extension-build-current-guard` Stop hook runs this check when the session
changes browser bridge source or its installer. Invalid artifacts or unsupported
compatibility block completion. Doctor checks the live extension fingerprint
against the verified installed fingerprint.
