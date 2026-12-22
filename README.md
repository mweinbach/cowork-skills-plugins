# Cowork Plugins

This repository contains a personal collection of Cowork plugin examples.

Each plugin lives under `plugins/<name>/` with a required
`.cowork-plugin/plugin.json` manifest and optional companion surfaces such as
`skills/`, `.app.json`, `.mcp.json`, plugin-level `agents/`, `commands/`,
`hooks.json`, `assets/`, and other supporting files.

The marketplace catalog lives at `.agents/plugins/marketplace.json` and points
to the local plugin packages in `plugins/`.

This repository is the source of truth for skill instructions and helper
scripts. Cowork downloads these plugins separately from the platform runtime;
the runtime supplies executables and libraries only and is never a plugin
discovery root.

## Plugins

- `plugins/workspace-tools` bundles the `documents`, `pdf`, `presentations`, and
  `spreadsheets` skills for creating, editing, analyzing, and verifying common
  workspace artifacts. Newer versions of Cowork have these built in. See
  [its README](plugins/workspace-tools/README.md) for how one plugin serves both.

## Repository Layout

```text
.
|-- .agents/
|   `-- plugins/
|       `-- marketplace.json
|-- plugins/
|   `-- <plugin-name>/
|       |-- .cowork-plugin/
|       |   `-- plugin.json
|       |-- agents/
|       |   `-- cowork.yaml
|       |-- skills/
|       |   `-- <skill-name>/
|       |       `-- SKILL.md
|       |-- assets/
|       |-- .mcp.json
|       `-- .app.json
|-- CONTRIBUTING.md
`-- README.md
```

Only include optional folders when they are useful. A skill-backed plugin can be
as small as a manifest plus `skills/<skill-name>/SKILL.md`.

## Plugin Format

`plugins/<name>/.cowork-plugin/plugin.json` is the package manifest. Keep it
focused on plugin-level metadata: name, version, description, author, license,
keywords, skills path, optional app/MCP surfaces, and UI metadata.

`plugins/<name>/agents/cowork.yaml` is lightweight UI metadata for plugin lists
and chips.

`plugins/<name>/skills/<skill-name>/SKILL.md` starts with skill frontmatter:

```yaml
---
name: my-skill
description: Use when Cowork needs to do the specific workflow this skill covers.
---
```

Keep skill frontmatter to `name` and `description`. The description is the
trigger surface; the body should contain the operating instructions.

## Marketplace

The catalog file follows this shape:

```json
{
  "name": "cowork-personal",
  "interface": {
    "displayName": "Cowork Personal"
  },
  "plugins": [
    {
      "name": "workspace-tools",
      "source": {
        "source": "local",
        "path": "./plugins/workspace-tools"
      },
      "policy": {
        "installation": "AVAILABLE",
        "authentication": "ON_INSTALL"
      },
      "category": "Productivity"
    }
  ]
}
```

Append new entries to `.agents/plugins/marketplace.json` when adding plugins.
Keep `source.path` relative to the repository root.

## Validation

Validate all plugins, bundled skills, standalone skills, and the marketplace
catalog using the repository's standalone Node validators (no Bun required):

```powershell
Get-ChildItem .\plugins -Directory | ForEach-Object {
  node .\skills\create-plugin\scripts\validate-plugin.mjs $_.FullName
  Get-ChildItem "$($_.FullName)\skills" -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    node .\skills\create-skill\scripts\validate-skill.mjs $_.FullName
  }
}
Get-ChildItem .\skills -Directory | ForEach-Object {
  node .\skills\create-skill\scripts\validate-skill.mjs $_.FullName
}
node .\skills\create-marketplace\scripts\validate-marketplace.mjs
```

Runtime-dependent helpers must use the public `COWORK_RUNTIME_*` environment
contract. In particular, resolve Node packages through
`COWORK_RUNTIME_NODE_MODULES`; do not hardcode `.cache/codex-runtimes`, an old
Cowork cache, or a particular runtime date.

Check that boundary and marketplace hashes before publishing:

```powershell
node scripts/check-runtime-contract.mjs
node scripts/update-source-hashes.mjs --check
```

## Publishing Notes

The current plugin manifests are marked `UNLICENSED` because this is a personal
Cowork catalog. Pick an explicit license before publishing it as a public or
shared repository.
