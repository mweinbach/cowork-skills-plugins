# Workspace Tools Plugin

Skills for Word documents, PDFs, presentations, and spreadsheets.

## Skills

- `documents`
- `pdf`
- `presentations`
- `spreadsheets`

## Two generations of Cowork

Newer versions of Cowork open, change, draw, and convert these files themselves, and have built-in skills for it. They do not need this plugin, and their built-in skills take the place of the ones here.

Cowork 1.4.0 and older install this plugin and run its scripts with LibreOffice, Poppler, Node, and Python from the Cowork runtime. All versions download it from the same branch, so each skill has to work for both:

| File | Used by |
| --- | --- |
| `SKILL.md` | Every version. It checks for the built-in tools and names the guide to follow. |
| `native/` | Versions with `doc_*`, `sheet_*`, `slides_*`, and `pdf_*` tools. Copied from the app. |
| `older-cowork.md` and the scripts | Versions without those tools. |

## Update the native guides

Change them in `skills/` of `mweinbach/agent-coworker`, not here. Then copy them and update the hashes:

```bash
node scripts/sync-native-office.mjs ../agent-coworker
node scripts/update-source-hashes.mjs
```

Remove `older-cowork.md` and the scripts only when no supported Cowork version needs them.
