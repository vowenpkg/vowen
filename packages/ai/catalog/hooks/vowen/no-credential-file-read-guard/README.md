# no-credential-file-read-guard

Blocks a Bash command that prints a known credential file to stdout.

## Why

The vowen already gates secrets three ways: `secret-content-guard` on
Write/Edit, `token-guard` on a Bash command line, and the commit-time scan.
All three inspect text the agent SUPPLIES. None inspects what a command will
EMIT.

So `head -c 300 ~/.config/example-app/service.json` passed every gate. It
carries no secret; it only causes one to be printed. A live service password
landed in a session transcript that way.

Output is the leak surface those guards were missing. A transcript is
long-lived, replayed into context, and often shipped to a provider, so a
secret printed once is a secret disclosed.

## Scope

Deliberately narrow, because a broad "no reading files" rule gets bypassed on
reflex. The guard fires on one shape: a read-to-stdout tool aimed at a path
that is a credential store by convention.

- **Blocked tools** (`READ_TO_STDOUT_BINARIES`): the commands whose whole
  purpose is putting a file's bytes on stdout.
- **Blocked paths** (`CREDENTIAL_PATH_PATTERNS`): dotenv in any variant,
  npm/yarn auth and git credentials, private keys and certificates, and the
  generic credential-store filenames.
- **Untouched:** reading such a file INTO a variable
  (`PW=$(python3 -c '...')`). That is the correct way to use a credential, and
  nothing reaches the transcript.

## Bypass

`credential-file-read`, for deliberately rotating or inspecting a credential.
The user types the grant themselves.

## Exports

- `READ_TO_STDOUT_BINARIES` - the tools that emit file bytes.
- `CREDENTIAL_PATH_PATTERNS` - the paths treated as credential stores.
- `isCredentialPath(arg)` - whether one argument names such a path.
- `credentialReadTarget(...)` - the offending path, for the block message.
