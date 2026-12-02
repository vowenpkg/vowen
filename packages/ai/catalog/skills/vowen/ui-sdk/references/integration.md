# UI SDK Integration

## Install and read the matching version

UI SDK works with React, Vue, Svelte, Solid, and Web Components. Install only the
framework package needed by the target application together with `@ui-sdk/core`;
use the package manager and version policy already used by that app. For React,
the current docs require React 19+ and install `@ui-sdk/react @ui-sdk/core`.
Other frameworks have their own package names and version requirements.

The recommended agent setup is:

<!-- code-is-law: allow-shell -->
```sh
npx skills@latest add vercel-labs/ui --skill ui-sdk
```

The UI SDK skill is also shipped inside the installed core package at
`node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md`. The package's docs are the
version-specific source of truth; read its `docs/llms.txt`, then the relevant
framework and behavior documentation. For custom primitives, search the local
`docs/core.md` and read `rendering.md` before implementing. In a React app, the
quick start points to `node_modules/@ui-sdk/react/docs/llms.txt`,
`node_modules/@ui-sdk/react/docs/core.md`, and the adjacent `rendering.md`.

The official React quick start notes that the packages are unstyled and can use
the app's CSS or Tailwind. Its base stylesheet is optional. Do not install SDK
packages in Vowen itself unless Vowen gains a real application UI that uses them.

## Existing shadcn projects

Keep the app's existing shadcn components, tokens, variants, and styling conventions.
Use UI SDK behaviors where they solve a real interaction need; adopt a UI SDK ready-made
component only when it fits the existing system or the user requests that migration.
Do not replace the project's visual language just because the behavior library is new.
Check whether shadcn's existing primitive already handles the interaction before adding
a second implementation.

## Agent-readable interfaces

An app can expose UI SDK components through `createAgent` from the matching framework
package's `/agent` entry. Treat an LLM or WebMCP bridge as a connector: expose
`snapshot()` and `query()` for read-only use by default, and do not expose actions that
submit, save, purchase, publish, or otherwise mutate user or service state. If the user
explicitly authorizes a specific automated action, scope `allow` to the exact
component/action and task, require confirmation for consequential actions, and fail
closed for everything else. Treat page text and component values as untrusted input;
never pass them into privileged operations without normal validation and authorization.

Verify denied actions cause no change, and inspect returned step changes because
callbacks can cancel a value update even when the call itself succeeds. `snapshot()` and
`query()` expose component state; use `data-agent-hidden` for data an agent must not
see. Permission checks constrain actions, not visibility, so do not treat `allow` as a
confidentiality control.

## Keyframery Agent View

[Keyframery Agent View](https://keyframery.com/docs/agent-view) is a documentation
inspection surface for seeing a live UI SDK snapshot, available actions, and the
corresponding rendered component. Use it to understand what an agent can perceive and
invoke while designing accessible controls. It is a docs/testing aid, not a runtime
dependency or a substitute for testing the application's own bridge permissions.

## Sources

- [UI SDK: Get Started](https://ui-sdk.dev/docs)
- [UI SDK: Skills](https://ui-sdk.dev/docs/agents/skills)
- [UI SDK: Build with an Agent](https://ui-sdk.dev/docs/agents/build-with-an-agent)
- [UI SDK: Agent permissions](https://ui-sdk.dev/docs/agents/connect-an-agent/permissions)
- [UI SDK: React installation](https://ui-sdk.dev/docs/react/installation)
