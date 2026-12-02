# Local SmolVM workers for Vowen

Use a warm branch pool when Vowen needs to run several isolated agent jobs on one
machine. The pool keeps ready workers available, so each job does not create and
boot a new VM.

Vowen currently has no SmolVM executor or SmolVM call sites. This is an opt-in
integration recipe using SmolVM's local API; it does not change Vowen behavior by
itself.

## Prepare a branch source

Create an image with the tools and agent packages that every job needs. Keep
project checkouts and credentials out of this base: each worker branches its
memory and disk state, so anything loaded into the base is inherited by workers.

```sh
smolvm machine create --name vowen-base \
  --image node:26-bookworm-slim \
  --cpus 4 --mem 4096 \
  --block-private --env IS_SANDBOX=1 \
  --init 'apt-get update -qq && apt-get install -yqq git ca-certificates ripgrep >/dev/null' \
  --init 'npm install -g --silent @anthropic-ai/claude-code' \
  -- smolvm-branch-ready

smolvm machine start --name vowen-base --branchable
```

`smolvm-branch-ready` parks the source at a safe branch point. When Vowen needs
another agent, the pool makes a child from that prepared state. Set CPU and
memory caps for the real agent workload; lower caps did not cause the measured
speedup. Add narrowly scoped `--allow-host` or `--allow-cidr` rules only when a
job needs an internal service.

## Start a local API and pool

The API has no authentication. Use a private Unix socket, not a network bind.
On macOS:

```sh
umask 077
mkdir -p "$HOME/Library/Caches/smolvm"
chmod 700 "$HOME/Library/Caches/smolvm"
SOCK="$HOME/Library/Caches/smolvm/vowen.sock"

smolvm serve start --listen "unix://$SOCK"
```

In another terminal, create a pool. `desiredReady` is the number of workers kept
ready for jobs. `freezeSource` keeps later branches anchored to the prepared
state. Increase `desiredReady` to match Vowen's expected concurrent jobs plus a
small burst buffer.

```sh
curl --unix-socket "$SOCK" http://localhost/api/v1/pools \
  -H 'content-type: application/json' \
  -d '{"name":"vowen-workers","source":"vowen-base","desiredReady":3,
       "freezeSource":true,"leaseTtlSecs":300}'
```

## Run one job

Lease a worker with a unique, retry-stable idempotency key. Optional `env` and
`files` are installed before release; files land under `/workspace`. Use
`waitSecs` when Vowen should wait briefly for a replacement worker instead of
receiving `503` when the pool is empty.

<details><summary><b>Lease, exec, heartbeat, and completion requests</b></summary>

```sh
curl --unix-socket "$SOCK" http://localhost/api/v1/pools/vowen-workers/leases \
  -H 'content-type: application/json' \
  -d '{"idempotencyKey":"job-123","waitSecs":15,
       "env":["VOWEN_JOB_ID=job-123"]}'
```

The response contains a lease `id` and worker `machine` name. Vowen runs the job
through the machine exec API. Clone or upload that job's checkout into the
worker before starting the agent. Do not mount one mutable host checkout into
the source: every branch would see and modify the same host directory.

```sh
curl --unix-socket "$SOCK" \
  http://localhost/api/v1/machines/WORKER_NAME/exec \
  -H 'content-type: application/json' \
  -d '{"command":["claude","--version"]}'
```

For a long job, heartbeat its lease before `expiresAt`. When the job finishes,
complete the lease; the worker is consumed and the pool replaces it.

```sh
curl --unix-socket "$SOCK" -X POST \
  http://localhost/api/v1/pools/vowen-workers/leases/LEASE_ID/heartbeat
curl --unix-socket "$SOCK" -X POST \
  http://localhost/api/v1/pools/vowen-workers/leases/LEASE_ID/complete
```

Do not put credentials in the source image, its environment, or files captured
at the branch point. Inject them per worker through the host credential or
interceptor path used by the Vowen integration.

</details>

## Alpine and OpenSSH security

The cached Alpine image below was used only to measure VM startup and the
SmolVM `exec` API. That benchmark does not validate the image as an agent base
and does not exercise SSH. The example agent base above remains Debian. Alpine
images without `sshd` are not affected by this SSH issue; treat a cached image
as unverified before reusing it for jobs that run an SSH server.

For Alpine images that run `sshd`, check the [Alpine OpenSSH advisory](https://www.alpinelinux.org/posts/2026-11-05-openssh-password-authentication-bypass/)
and [OpenSSH 10.6p2 release notes](https://www.openssh.org/releasenotes.html#10.6p2).
The bypass applies to musl builds without PAM when password authentication is
enabled, an account has a `*` password field, and another account has a `$5$`
or `$6$` hash. A 257–1024 byte password can then authenticate as the `*`
account. Update to the fixed package for the Alpine branch and restart `sshd`;
if that is not possible yet, set `PasswordAuthentication no` and restart it.

If an Alpine worker needs OpenSSH 10.6p2 or later, the verified Alpine Edge
package is `10.6_p2-r0`:

```sh
apk add --no-cache \
  --repository=https://dl-cdn.alpinelinux.org/alpine/edge/main \
  openssh=10.6_p2-r0
ssh -V
```

The disposable verification VM reported `OpenSSH_10.6p2`. Alpine stable also
ships patched backports, but their upstream version strings can be lower than
10.6p2.

## Measured effect

On an M5 Mac with SmolVM 1.33.0 and a cached Alpine image, fresh API machine
create → start → `exec true` took 643–798 ms (778 ms median). A warm pool lease
plus `exec true` took 7.5–34.4 ms; the median was 8.3 ms. Three held workers
were prepared in 309 ms, and releasing one took 18 ms. This was a small command
benchmark, not a coding-agent workload benchmark. The gain is from reusing
already-booted VMs, not from the sample resource limits.
