# Agent Notes

This repo stores personal Cowork plugin packages. Before changing it, inspect
the existing plugin shape and prefer the local pattern.

## Working Rules

- Keep the public plugin-catalog shape: `.agents/plugins/marketplace.json` plus
  `plugins/<plugin-name>/`.
- Use `.cowork-plugin/plugin.json` for plugin manifests.
- Keep skills under `plugins/<plugin-name>/skills/<skill-name>/`.
- Do not add README files inside individual skill folders.
- Put human-facing docs at the repo root, plugin root, or `docs/`.
- Do not add installer provenance files to new personal plugins unless a future
  Cowork installer requires them.
- Validate changed skills, plugins, runtime contract, and marketplace hashes
  with the repo's standalone Node scripts (no Bun required):

  ```powershell
  node .\skills\create-skill\scripts\validate-skill.mjs .\plugins\<plugin-name>\skills\<skill-name>
  node .\skills\create-plugin\scripts\validate-plugin.mjs .\plugins\<plugin-name>
  node .\scripts\check-runtime-contract.mjs
  node .\skills\create-marketplace\scripts\validate-marketplace.mjs
  node .\scripts\update-source-hashes.mjs --check
  ```

## Repository Shape

- `.agents/plugins/marketplace.json` contains the local plugin catalog.
- `plugins/` contains full plugin packages.
- Each plugin owns its skills, UI metadata, optional app/MCP config, and
  package-specific assets or scripts.
