# Archived template reference

This tree is an archived Keel-era reference and cannot be selected or installed by Vowen. Its [readiness metadata](archive.json) records this boundary. The active CLI uses [the source catalog](../catalog/manifest.json).

Vowen copies individually selected utilities and the helpers they require into a repository-owned `scripts/vowen/` directory. Projects own those copies. Selection does not enroll a project, attach it to a central producer, or install a shared runtime.

<details>
<summary>Why these templates are not ready</summary>

The inherited template snapshot contains hooks, actions, lint rules, settings, and scripts that depend on external packages, generated build artifacts, and the original centralized automation. Renaming local paths does not remove those dependencies or make the tree executable. The `base`, `preset`, and `overrides` directories describe its historical layout; they are not active Vowen ownership modes.

Some local paths and internal configuration names in this archived snapshot still use Keel. Exact external package names, API export spellings, source links, copyright, and license notices remain as provenance. No replacement packages, remote services, or source repositories are implied.

To promote a useful piece, copy its implementation and complete local helper closure into `catalog/`, preserve its license, add behavior tests and readiness metadata, and check the generated files in a clean target. Do not install or cascade this tree wholesale.

</details>
