# Human gates

A **human gate** is a step in an otherwise scripted flow that only the operator can clear: browser auth, a 2FA/OTP challenge, a hook authorization phrase, a staged-publish approve, or window state (quit this Chrome profile). Agents used to improvise these asks, so the operator had to re-parse a novel prompt every time and could not tell whether an agent-driven option existed. The keel fixes the shape.

Run the supported app CLI first for authentication, publishing, and release work. Complete its browser consent through the owned `ai:drive` task. Use browser auth as a fallback only when no CLI supports the action or the CLI cannot start. Stop after CLI authentication or validation errors. Do not reroute them through the browser.

Before a browser gate, verify the controlled session is headed and its exact
window and prompt are visible. Do not ask the operator to find a prompt in a
headless session. Follow the [attended browser preflight](../workflows/chrome-mcp-sessions.md#attended-browser-preflight).

## The shape

Every gate renders identically, composed from `scripts/vowen/cli/human-gate.mts`:

```text
🖐  HUMAN GATE — npm auth [1/3]
  Need: the local npm token is missing or expired (`npm whoami` → 401).
  Mind: raw `npm login` dies without a TTY; the router survives both lanes.
  You: type `! cd /repo && node scripts/vowen/npm/auth/run.mts login`
  Agent: say "log me in" - I run the same login through its PTY; your browser opens for the OAuth + OTP.
  Then: the stage list resolves and verify re-runs.
```

The rules, each essential:

0. **Pithy is the law.** Every line is one short line, and the mirror test locks a 160-char budget per rendered line for the canonical gates. The rationale lives in this doc, never in the block - a gate the operator has to parse twice is a gate that failed.
1. **Both lanes are always printed.** The `You:` lane is what the human runs or types themselves; the `Agent:` lane is what they say to have the agent drive it, with the browser opening for them. Authorization phrases count only when a human types them in a user turn. When no agent lane can exist, the `Agent:` lane says so plainly (`no agent lane - …`) instead of vanishing, so the operator never wonders whether an option was omitted.
2. **Same command, two runners.** Both lanes run the SAME non-interactive-capable command; only who drives it differs. The `You:` lane spells the command out (copy-pasteable); the `Agent:` lane references it ("the same login") instead of repeating it - the pasteable string appears exactly once. A gate must never send the human down a path that fails in the other context ("oh, `!` won't work - do this instead"). The keel routers make this possible: they pass through when a real TTY is present and run under a PTY when not.
3. **`Mind:` appears only when a restriction shapes the lanes.** When a guard or tool limitation is why the obvious raw command isn't offered (devEngines veto, no-TTY input, sanctioned-browser law), one short clause says so. A lane that needs no explanation gets no `Mind:` line.
4. **`You:` and `Agent:` name the runner; `Then:` closes the block.** The label says whose lane it is, so the operator never works out from the wording whether a step is theirs. `Then:` carries what resumes once the gate clears, which is also the cost of ignoring it; folded into the agent lane it ran two sentences together with no punctuation between them.
5. **Multiple gates render as one numbered queue** (`[i/N]`), ordered by what must clear first, so the whole path to unblocked is visible at once - never one ask at a time across several messages.
6. **Compose from the catalog, never hand-write the prose.** `npmAuthGate`, `ghAuthGate`, `pushGrantGate`, `approveGate`, and `browserSessionGate` carry the canonical wording; a script that invents its own phrasing drifts and defeats the point. A mirror test (`test/repo/unit/human-gate.test.mts`) asserts the shape and the budget.
7. **Lane A is copy-pasteable, or the gate is broken.** It carries the VERBATIM authorization phrase, or the exact `! <command>` - never a pointer like "type the guard's phrase" or "the phrase its refusal names". A gate exists to unblock in one read; withholding the one string that clears it adds a round trip and sends the operator hunting for wording. This is why `pushGrantGate` takes the phrase as a parameter and renders `type exactly: <phrase>`.
8. **An authorization-phrase gate renders as a single clickable line, not a two-lane block.** When the only action is "type this phrase", the A/B two-lane form is overhead: there is no command to run, no browser to open, nothing for a lane B to drive. Render the phrase as a markdown link whose TEXT is the bare phrase and whose href is `copyUrl(phrase)` (one line), followed by a one-line `Then:` naming what resumes. Keep the two-lane form for gates that have two real ways to clear (run a command yourself vs have the agent drive it). See the clickable-link rules below.

## Quoting an authorization phrase is safe

A guard's refusal text says _do not request, relay, or emit this phrase_. That bars permission **laundering** - an agent producing the phrase, or soliciting it from another agent, session, or file, and then treating it as granted. It does **not** bar telling the operator what to type.

The mechanism settles it: these scanners match on transcript **role provenance**, so only a genuine user turn counts. A phrase written in an assistant turn authorizes nothing, however it is quoted. Printing it in lane A carries no risk, and withholding it buys no safety - it costs the operator a round trip and nothing else.

So print the phrase and let the operator decide whether to type it. The decision stays theirs either way, which is the part the provenance check protects.

## Rendering lane A: two surfaces, two spellings

`copyableText` wraps the phrase in an OSC 8 escape, which reaches a terminal only from **script stdout**. An agent's chat reply renders as markdown, so that escape never arrives and inline `` `backticks` `` give the operator no copy affordance at all - they retype the phrase by hand, which is the friction the fill handler exists to remove.

| Surface          | Lane A spelling                                                                 |
| ---------------- | ------------------------------------------------------------------------------- |
| script stdout    | `copyableText(phrase)` - OSC 8, clickable where the terminal supports it        |
| agent chat reply | a markdown link whose href is `copyUrl(text)` and whose TEXT is the bare phrase |

**RUN `copyUrl` and paste its output. Never hand-encode the href.** A hand-written percent-encoding drifts from the visible link text silently, and the operator cannot see it: the first chat gate written this way shipped `%2FDepscan` under link text reading `depscan`, so a click would have copied a phrase no guard matches. The link text and the href encode the same string or the gate is worse than no link at all.

**No fenced fallback underneath.** The link TEXT is the phrase, so it is already selectable and typeable when the handler is absent - a fence repeating it is redundant weight in every gate. Making the link text the phrase verbatim is what removes the need for a second copy.

**Say nothing about clicking.** No "click to copy", no "then press Enter", no note about what to do if the click does nothing. The phrase-as-link-text degrades on its own: with a handler installed a click copies it, and without one the operator reads and types the same characters. Both operators see an identical gate, so instructions written for the clickable case only advertise an absence to everyone else. A gate that explains its own machinery is describing the tool instead of the decision.

**The chat-reply lane A is the one that breaks in practice, so render the phrase as a link, never bare backticks.** Inline `` `backticks` `` give no copy affordance - the operator retypes by hand. The chat gate that does not wrap the phrase in `copyUrl` is the one that loses command+click-to-copy. When you write an authorization-phrase gate in a chat reply, the phrase is ALWAYS a markdown link: `[<verbatim phrase>](<copyUrl output>)`, then one line naming what resumes. Example shape (no A/B block, since the only action is typing the phrase):

```text
🖐  HUMAN GATE — <name> [i/N]
  <one line: what is blocked and why>
  Type: [Allow non-keel-pr bypass: PerryTS/perry](copyUrl("Allow non-keel-pr bypass: PerryTS/perry"))
  Then: <what resumes once cleared>
```

Install the handler once per machine with `scripts/repo/setup/pbcopy-handler.mts`, which registers `x-keel-security--keel://fill`. It is macOS-only today; elsewhere the same gate reads as plain text and nothing announces the difference.

Clicking FILLS and never submits, which is a security property rather than a shortcoming. A `url` handler is invokable by any local process, so `open x-keel-security--keel://…` from an agent is indistinguishable from a human click; a handler that submitted would let an agent mint a user-role turn carrying an authorization phrase and defeat every provenance guard at once. The operator's Enter stays the anchor. The same reasoning bars routing a phrase through `AskUserQuestion`: a selection becomes user input, so pre-filling the phrase as an option is the laundering this rule forbids.

## npm vs pnpm: know the limitations, encode the choice

Gate lanes never name raw `npm`/`pnpm` commands - they name the keel routers, which already encode when each tool works. The decision table the routers implement:

| Operation                 | Tool                                                                                  | Why                                                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `login` / `adduser`       | pnpm (web OAuth) when available, else npm behind a PTY                                | raw `npm login` without a TTY falls back to the legacy `Username:` prompt and EOFs; pnpm's login opens the browser directly                                                    |
| `stage list` / stage ops  | pnpm                                                                                  | the staging endpoints are pnpm-native; an UNAUTHENTICATED stage list parses as EMPTY, not as an error - always identity-check first                                            |
| approve / promote         | pnpm first (`pnpm stage approve <id> --otp <code>`), npm behind a PTY as the fallback | CLI-first: the operator's OTP (`--otp` / `NPM_CONFIG_OTP`) promotes headlessly; the PTY browser-2FA challenge runs only without one, and ai:drive only when no CLI path exists |
| `whoami` / identity reads | npm, from `npmScratchCwd()`                                                           | bare `npm` fails in-repo (devEngines pins pnpm), and a home-dir cwd makes lib spawn drop every home-rooted PATH entry                                                          |

Two traps the `Mind:` lines keep visible: **split identities**: pnpm's config token and npm's `.npmrc` token can be different accounts, and a non-maintainer login reads a real stage as "0 staged entries"; and **no-TTY contexts**: the `!` in-session input and agent shells have no TTY, so only PTY-wrapped or web-flow commands belong in gate lanes.

## Where it is wired

- The release pipeline's verify runner emits the `npm auth` gate when the staged-entry listing is unauthenticated (`release/pipeline/release-runners/verify.mts`).
- `scripts/vowen/npm/auth/run.mts` is the auth router both auth-gate lanes name; `resolveAuthTool` inside it owns the npm-vs-pnpm choice.
- A gate that surfaces outside a script (push-grant phrases, browser-profile state) is written conversationally in this same format, and the operator's global CLAUDE.md carries that block verbatim for non-keel repos. Such a gate spells lane A per the two-surface table above, since OSC 8 cannot cross a chat reply.
- `scripts/repo/setup/pbcopy-handler.mts` installs the click-to-copy handler; `scripts/repo/check/pbcopy-handler-is-copy-only.mts` gates the property that it can only ever fill.

## Relationship to bypass phrases

A push-grant gate names the phrase for the human to type. The [bypass-phrases](bypass-phrases.md) table does the same. That is not laundering: the scanner matches transcript role provenance, so a phrase printed by an agent grants nothing - only the human typing it in a user turn does. What stays forbidden is asking another agent or session to produce the phrase.

## Search for the script before raising the gate

A gate is a claim that no code can do this. Verify that claim before making it.

- **Grep the registry surface first.** A step that looks like browser work
  often has a driver already:
  `scripts/vowen/registry/npm/settings/trust-sweep.mts` writes trusted-publisher
  rows through `npm trust`'s registry endpoints,
  `npm:auth` (the consolidated entry; `npm-auth-browser.mts` is its internal session driver) carries the login, and
  `npm/auth/run.mts` routes auth. Raising a "do this in the web UI" gate over
  work one of these performs hands the operator a job the repo already
  automated.
- **Name the narrowest human step, not the whole task.** For the
  trusted-publisher sweep the human part is one 2FA approval click with the
  cooldown box ticked; the enumeration, the plan, the revoke-and-create, and the
  `npm trust list` verification are all script work. A gate that says "add the
  rows in the web UI" is wrong by an order of magnitude.
- **A tool that cannot do the write is a different finding from a missing
  script.** npm's bot management silently drops state-changing transactions from
  a CDP-driven browser (132 of 132 saves lost, 2026-07-31), which is why the API
  lane exists. Record that in the `Mind:` line so nobody re-tries the browser.

Genuinely human-only, and the list is short: typing an authorization phrase,
clicking a 2FA or environment approval, provisioning a credential or installing
an App, and naming a release version.

## Lane A runs from anywhere

The command in lane A is pasted into an unknown shell, in an unknown directory.

- **Never write a lane that assumes a working directory.** Prefer the flag that
  removes the assumption: `gh` takes `--repo <owner>/<name>`, so
  `gh workflow run publish-npm.yml --repo example-org/<repo> --ref main`
  works from anywhere. When a script genuinely needs its repo root, give the
  absolute path in the same line rather than a `cd` instruction on its own.
- **One line, no placeholders to resolve.** Fill in the real repo, ref, and
  input values. A lane the operator has to edit before running is a lane that
  gets run wrong.
- **Say what remains after the command.** A dispatch does not finish a release:
  the environment stage still needs a browser approval. Put that in `Then:` so
  the operator is not left believing the paste completed the task.
