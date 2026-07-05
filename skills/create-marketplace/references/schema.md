# Marketplace manifest reference

The complete rules for `.agents/plugins/marketplace.json`, matching Cowork's parser
(`parsePluginMarketplace` / `parseRemotePluginMarketplace`). The schema is **strict at every
level**: any unrecognized key - top-level, in an entry, in `source`, `policy`, or `interface` -
rejects the whole manifest. The validator in `scripts/` reproduces these checks.

## Where the manifest lives and how it is fetched

The manifest must sit at exactly `.agents/plugins/marketplace.json` in the repo root - that path
is what Cowork requests. For a remote marketplace, Cowork fetches it from the repo's default
branch via the GitHub contents API, falling back to `raw.githubusercontent.com` when the API call
fails. Entry sources are then fetched from the same repo and ref, so everything an entry needs
must be committed inside the repo.

## Top-level fields

| Field | Required | Type | Notes |
|-------|----------|------|-------|
| `name` | **yes** | string | Trimmed, non-empty. The marketplace identifier; recorded in install metadata. |
| `interface` | no | object | Strict; the only allowed key is `displayName` (trimmed, non-empty string). |
| `plugins` | **yes** | array | Entry objects (see below). Use `[]` for a skills-only marketplace. |
| `skills` | no | array | Entry objects for standalone skills. Same shape as plugin entries. |

Any other top-level key fails parsing.

## Entry fields (identical shape for `plugins[]` and `skills[]`)

| Field | Required | Type | Notes |
|-------|----------|------|-------|
| `name` | **yes** | string | Trimmed, non-empty. The catalog id; keep it unique within its array and equal to the source directory's basename. |
| `source` | **yes** | object | Strict: exactly `{ "source": "local", "path": "./..." }`. `source` must be the literal `"local"`; `path` a trimmed, non-empty string. |
| `policy` | **yes** | object | Strict: exactly `{ "installation": ..., "authentication": ... }`, both trimmed non-empty strings. |
| `category` | **yes** | string | Trimmed, non-empty. Shown as the entry's short description in catalog UI (e.g. `"Productivity"`, `"Authoring"`). |
| `interface` | no | object | Strict; allowed keys: `displayName`, `icon`, `logo`, `brandColor` - each a trimmed, non-empty string. `icon` and `logo` are aliases; when both are present, `icon` wins. |
| `sourceHash` | no | string | Must match `^sha256:[a-f0-9]{64}$`. The fingerprint of the entry's directory tree; see **sourceHash** below. |

## `source.path` rules

- Must **start with `./`** (e.g. `./plugins/workspace-tools`, `./skills/create-skill`).
- After POSIX normalization it must not be absolute, `..`, or start with `../`.
- Locally it is additionally canonicalized (symlinks resolved) and must remain **inside** the
  marketplace root; an escaping path rejects the manifest.
- Remotely it becomes the install source
  `https://github.com/<owner>/<repo>/tree/<ref>/<path>`, so the directory must exist at that
  path in the pushed repo.

Plugin entry directories must contain a `.cowork-plugin/plugin.json` (legacy
`.codex-plugin/plugin.json` is also accepted); skill entry directories must contain a `SKILL.md`
whose frontmatter `name` equals the directory name. Neither is checked at parse time - both fail
at install time - so run `scripts/validate-marketplace.mjs`, which checks them up front.

## `policy` values

The parser only requires non-empty strings; these are the conventional values:

- `installation`: `"AVAILABLE"` - listed and installable.
- `authentication`: `"NONE"` (no auth involved; typical for skills) or `"ON_INSTALL"` (the
  package's tooling authenticates when installed; typical for plugins with MCP servers).

## `sourceHash`

The sha256 fingerprint of the entry's directory tree, computed exactly like Cowork's
`computeSourceRootHash`:

- Seed the sha256 hash with `"cowork-source-root-v1\0"`.
- Walk the tree depth-first with directory entries sorted by `localeCompare`.
- For each regular file, update with `file\0<posix-relative-path>\0` + the raw file bytes + `\0`.
- For each symlink, update with `symlink\0<posix-relative-path>\0<link-target>\0`.
- Skip entries named `.git`, `.DS_Store`, `.cowork-skill.json`, or containing `.incoming-` or
  `.backup-`, and the files `.cowork-plugin/install.json` / `.codex-plugin/install.json` at any
  depth.
- Result: `sha256:` + the lowercase hex digest.

Cowork verifies plugin installs against it (mismatch = install failure) and compares it with the
installed copy's hash to show "Update available". `sourceHash` is technically optional, but
without it installs are unverified and update detection is disabled - always publish it, and only
via `scripts/update-source-hashes.mjs`.

## Complete annotated example

```json
{
  "name": "acme-tools",
  "interface": {
    "displayName": "Acme Tools"
  },
  "plugins": [
    {
      "name": "report-suite",
      "source": {
        "source": "local",
        "path": "./plugins/report-suite"
      },
      "sourceHash": "sha256:0f2a6c1d9e8b7a5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c",
      "policy": {
        "installation": "AVAILABLE",
        "authentication": "ON_INSTALL"
      },
      "category": "Productivity",
      "interface": {
        "displayName": "Report Suite",
        "icon": "./plugins/report-suite/assets/icon.png",
        "brandColor": "#0B5FFF"
      }
    }
  ],
  "skills": [
    {
      "name": "weekly-summary",
      "source": {
        "source": "local",
        "path": "./skills/weekly-summary"
      },
      "sourceHash": "sha256:1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b",
      "policy": {
        "installation": "AVAILABLE",
        "authentication": "NONE"
      },
      "category": "Authoring"
    }
  ]
}
```

Annotations:

- `name` / `interface.displayName` - the marketplace's identifier and UI title.
- `plugins[0].source.path` - `./`-relative, inside the repo, pointing at a directory with a
  `.cowork-plugin/plugin.json`.
- `plugins[0].sourceHash` - computed by the script, never by hand; must be recomputed on every
  content change to `plugins/report-suite/`.
- `plugins[0].interface` - optional entry-level branding; `icon` (or `logo`) and `brandColor`
  feed catalog UI.
- `skills[0]` - same entry shape; the directory `skills/weekly-summary/` must contain a
  `SKILL.md` with frontmatter `name: weekly-summary`.

## What rejection looks like

Any of these rejects the whole manifest: invalid JSON; a missing/empty `name`; a missing
`plugins` array; an unknown key at any level; an entry missing `name`, `source`, `policy`, or
`category`; `source.source` not `"local"`; a `source.path` without the `./` prefix or escaping
the root; a `policy` missing either sub-field; a malformed `sourceHash`. A parseable manifest can
still fail at install time when a `sourceHash` is stale or a source directory lacks its
`plugin.json` / `SKILL.md`.
