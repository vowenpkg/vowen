# Vendored Packslip verifier

`packslip-verify.mjs` is copied from [jdx/packslip v1.10.0](https://github.com/jdx/packslip/tree/v1.10.0/verifier) at commit `6792b13656a97d0c8a456405306fa782847de9ef`.

Its SHA-256 is pinned by `scripts/setup/jouet.mts`. The original MIT license is included as `packslip-LICENSE`. The verifier uses an embedded Sigstore trust-root snapshot; update the verifier and its hash when Sigstore rotates its trust keys. Packslip documents that this standalone verifier has not had an independent security review and does not check SCT or RFC 3161 timestamps.
