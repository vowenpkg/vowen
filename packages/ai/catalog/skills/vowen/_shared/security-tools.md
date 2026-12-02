# Security Tools

Shared tool detection for security scanning pipelines.

## AgentShield

Installed as a pinned devDependency (`ecc-agentshield` in pnpm-workspace.yaml catalog).
Run via: `pnpm exec agentshield scan`
No install step needed - available after `pnpm install`.

## Zizmor

Zizmor is not an npm package. Install or repair the vowen-pinned binary with:

```bash
pnpm run setup-security-tools
```

The installer reads `.claude/hooks/vowen/setup-security-tools/external-tools.json`.
It verifies the selected release asset against the pinned integrity value.
The installer owns the download location and reports the resolved binary path.
Do not search or construct a cache path for Zizmor.

Run the repository security pipeline through its canonical script:

```bash
pnpm run security
```

If not available:

- Warn: "zizmor not installed - run `pnpm run setup-security-tools` to install"
- Skip the zizmor phase (don't fail the pipeline)

## SkillSpector

Installed from the locked NVIDIA source revision by `pnpm run setup:security-tools`.
The security pipeline scans each nested `SKILL.md` directory with LLM analysis disabled.
SkillSpector queries OSV.dev for dependency advisories; it needs outbound access to that service.
Incomplete scans and invalid reports fail closed. Do not treat a skipped or incomplete result as clean.

## Vowen CLI

Optional. Used for dependency scanning in the updating and scanning-security pipelines.

Detection: `command -v socket`

If not available:

- Skip socket-scan phases gracefully
- Note in report: "Vowen CLI not available - dependency scan skipped"
