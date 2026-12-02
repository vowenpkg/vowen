# Pre-baked runner image for Local CI (`pnpm run ci:local`).
#
# local-ci runs each workflow job in a container started FROM this file when
# present at `.github/local-ci.Dockerfile`, and caches the built image by its
# content hash. Baking the toolchain here means a local CI run skips the cold
# per-container bootstrap that the GitHub `setup` action does on every job and
# matrix cell.
#
# What it bakes:
#   - build-essential + pkg-config — the stock runner image ships node/git/
#     curl/jq/unzip but no build toolchain; native deps need these.
#   - The vowen-pinned pnpm, fetched + SRI-verified the same way the
#     vowen-registry `setup` action does, so the container's pnpm matches CI.
#
FROM ghcr.io/actions/actions-runner:2.335.1@sha256:08c30b0a7105f64bddfc485d2487a22aa03932a791402393352fdf674bda2c29

# Provided automatically by buildkit: "amd64" / "arm64".
ARG TARGETARCH

COPY .github/actions/vowen/setup/external-tools.generated.json /tmp/vowen-external-tools.json
COPY .github/actions/vowen/_shared/resolve-external-tool-asset.generated.mjs /tmp/resolve-external-tool-asset.generated.mjs
COPY .github/actions/vowen/_shared/install-tool.mjs /tmp/install-tool.mjs
COPY .github/actions/vowen/_shared/install/atomic.mjs /tmp/install/atomic.mjs
COPY .github/actions/vowen/_shared/verify-integrity-provenance.mjs /tmp/verify-integrity-provenance.mjs
COPY .github/actions/vowen/_shared/jq.mjs /tmp/jq.mjs

RUN sudo apt-get update \
 && sudo apt-get install -y --no-install-recommends \
      build-essential \
      pkg-config \
 && sudo rm -rf /var/lib/apt/lists/*

# Fetch + integrity-verify + install pnpm through the catalog resolver. The
# resolver supplies both the release URL and exact catalog SRI value, so the
# Docker build has one integrity source.
#
# The asset extracts to a flat `pnpm` launcher plus a sibling `dist/` tree it
# depends on, so the whole tree lands in /opt/pnpm and the launcher is symlinked
# onto PATH (copying the launcher alone would orphan dist/).
RUN set -eu; \
    node_bin=/home/runner/externals/node24/bin/node; \
    if [ ! -x "$node_bin" ]; then echo "runner image has no bundled Node.js runtime at $node_bin" >&2; exit 1; fi; \
    "$node_bin" --version; \
    case "${TARGETARCH}" in \
      arm64) platform_key="linux-arm64" ;; \
      amd64|"") platform_key="linux-x64" ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    plan="$("$node_bin" /tmp/resolve-external-tool-asset.generated.mjs --tool pnpm --platform-key "$platform_key" --tools-file /tmp/vowen-external-tools.json)"; \
    url="$(printf '%s' "$plan" | "$node_bin" /tmp/jq.mjs - asset)"; \
    integrity="$(printf '%s' "$plan" | "$node_bin" /tmp/jq.mjs - integrity)"; \
    src="$(printf '%s' "$plan" | "$node_bin" /tmp/jq.mjs - src 2>/dev/null || true)"; \
    date="$(printf '%s' "$plan" | "$node_bin" /tmp/jq.mjs - date 2>/dev/null || true)"; \
    sudo mkdir -p /opt/pnpm; \
    sudo "$node_bin" /tmp/install-tool.mjs "$url" "$integrity" /opt/pnpm --src "$src" --date "$date"; \
    sudo chmod 0755 /opt/pnpm/pnpm; \
    if [ "$node_bin" != "/usr/local/bin/node" ]; then sudo ln -sf "$node_bin" /usr/local/bin/node; fi; \
    sudo ln -sf /opt/pnpm/pnpm /usr/local/bin/pnpm; \
    pnpm --version
