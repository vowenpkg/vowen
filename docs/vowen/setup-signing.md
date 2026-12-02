# Commit signing setup

Run `pnpm run setup:signing` to configure Git to sign commits. The pre-commit and pre-push checks require signed commits.

## Usage

- `pnpm run setup:signing` detects a signer and configures Git.
- `pnpm run setup:signing --check` reports the current configuration.
- `pnpm run setup:signing --force` replaces the current configuration.

## Detection order

The helper selects the first available signer:

1. **Active SSH agent:** Reads `SSH_AUTH_SOCK` and uses the first supported key from `ssh-add -L`.
2. **SSH public key:** Checks `~/.ssh/id_ed25519.pub`, then `id_ecdsa.pub`, then `id_rsa.pub`.
3. **GPG secret key:** Reads the first key from `gpg --list-secret-keys --with-colons`.

If the helper finds no signer, it prints setup instructions and exits with code 1.

## Git configuration

For SSH, the helper sets `commit.gpgsign=true`, `user.signingkey`, and `gpg.format=ssh`. It adds the public key and `user.email` to `~/.ssh/allowed_signers` and configures Git to read that file.

For GPG, the helper sets `commit.gpgsign=true`, `user.signingkey`, and `gpg.format=openpgp`.

## Key management

The helper configures existing keys. Create keys separately. Upload your public key as a Signing Key at <https://github.com/settings/keys> to display the Verified badge.

The helper keeps an existing signing configuration unless you pass `--force`. It selects the active SSH agent through `SSH_AUTH_SOCK`.
