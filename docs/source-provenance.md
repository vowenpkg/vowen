# Source provenance

The first source import has no saved upstream commit or file log. This repo cannot prove the first revision or owner for those files.

`src/vowen/catalog/manifest.json` sets snippet ownership. `src/vowen/catalog/inventory.json` sets lookup data and groups for template assets. Core runtime files live under `.vowen/scripts/`. Config files live directly under `.config/`. The template list owns neither path. Other template agent and conditional assets are not moved or turned on by this. A source file with no reviewed catalog or list entry is not a supported project asset. Check its license, ownership, deps, and built-in project data before you ship it.
