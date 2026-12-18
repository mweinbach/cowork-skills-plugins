---
name: "pdf"
description: "Read, create, inspect, render, and verify PDF files where visual layout matters. Use Poppler rendering plus Python tools such as reportlab, pdfplumber, and pypdf for generation and extraction."
---

# PDF Skill

## When To Use

- Read or review PDF content where layout and visuals matter.
- Create PDFs programmatically with reliable formatting.
- Validate final rendering before delivery.

## Workflow

1. Prefer visual review: render PDF pages to PNGs and inspect them.
   - Use `pdftoppm` from the Cowork-managed runtime (`COWORK_RUNTIME_POPPLER_BIN`, on `PATH`).
   - If unavailable, report a Cowork runtime setup blocker rather than installing packages or falling back to an unverified binary.
2. Use `reportlab` to generate PDFs when creating new documents.
3. Use `pdfplumber` or `pypdf` for text extraction and quick checks; do not rely on text extraction for layout fidelity.
4. After each meaningful update, re-render pages and verify alignment, spacing, and legibility.

## Temp And Output Conventions

- Write intermediate rendered PNGs to a dedicated temporary/scratch directory and remove them when done (unless the user asks for them).
- Write final PDFs to the user-requested path, or to a concise, descriptive location inside the active workspace without inventing generic top-level `tmp/` or `output/` folders unless the workspace already uses them.
- Keep filenames stable and descriptive.

## Dependencies

Use the sealed, read-only Cowork-managed artifact runtime. Do not install packages into it, run `uv` (not bundled), or mutate global/system Python. The managed runtime is expected to provide:

- Python packages: `reportlab`, `pdfplumber`, `pypdf`
- Rendering tools: `pdftoppm` and `pdfinfo` from Poppler (via `COWORK_RUNTIME_POPPLER_BIN` / `PATH`)

If a required dependency or Poppler binary is missing, stop and report a Cowork runtime setup issue so the user can reinstall or roll back the managed runtime.

## Environment

- `COWORK_RUNTIME_POPPLER_BIN` — managed Poppler binary directory (also prepended to `PATH` when the runtime is active).

## Rendering Command

```bash
pdftoppm -png "$INPUT_PDF" "$OUTPUT_PREFIX"
```

## Quality Expectations

- Maintain polished visual design: consistent typography, spacing, margins, and section hierarchy.
- Avoid rendering issues: clipped text, overlapping elements, broken tables, black squares, or unreadable glyphs.
- Charts, tables, and images must be sharp, aligned, and clearly labeled.
- Use ASCII hyphens only. Avoid U+2011 and other Unicode dashes.
- Citations and references must be human-readable; never leave tool tokens or placeholder strings.

## Final Checks

- Do not deliver until the latest PNG inspection shows zero visual or formatting defects.
- Confirm headers, footers, page numbering, and section transitions look polished.
- Keep intermediate files organized or remove them after final approval.
