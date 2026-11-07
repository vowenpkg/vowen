/*
 * @file Canonical Keel automation-bot git identity — the single keel source
 *   of truth for the name + email that author automated commits and PRs: the
 *   weekly dependency update, the CI repair test-fix escalation, npm publishes,
 *   and signed release commits. Before this it was copy-pasted across
 *   keel-registry's setup-git-signing action, publish-npm-packages.mts, and
 *   check-trusted-packages.mts — with THREE divergent values (two name
 *   spellings, three emails), so automated commits attributed to inconsistent
 *   identities. Import from here so every automation surface credits one account.
 *
 *   Keel-tier (cascaded under scripts/vowen/) so every repo's automation shares
 *   the same identity. Consumers that cannot import a .mts — a GitHub Actions
 *   YAML step, a shell script — read the same values with
 *   `node -p "require('./scripts/vowen/constants/bot-identity.mjs').KEEL_BOT.email"`
 *   or mirror them with a comment pointing back here. The .mts is the source.
 *
 *   The numeric-prefixed `users.noreply.github.com` email (the account's id +
 *   login) is what links a commit to the socket-bot GitHub account — its avatar
 *   and profile. A bare `socket-bot@users.noreply.github.com` does NOT link.
 */

export interface GitIdentity {
  readonly name: string
  readonly email: string
}

/**
 * The Keel automation bot. Use for every automated git author / committer and
 * PR identity across the keel.
 */
export const KEEL_BOT: GitIdentity = {
  email: '94589996+socket-bot@users.noreply.github.com',
  name: 'Keel Bot',
}

/**
 * `KEEL_BOT` rendered as the `Name <email>` string git's `--author` flag and
 * a `Co-authored-by:` trailer expect.
 */
export const KEEL_BOT_AUTHOR: string = `${KEEL_BOT.name} <${KEEL_BOT.email}>`
