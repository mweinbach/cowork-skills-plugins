---
name: spreadsheets
description: Use when a spreadsheet is the input or the result. Read, analyze, or search workbooks and CSV or TSV files (.xlsx, .xls, .csv, .tsv); change cells, formulas, formats, rows, and sheets; or build budgets, trackers, models, and reports with tables, charts, and conditional formatting.
---

# Spreadsheets

Newer versions of Cowork have their own tools for these files. Older ones use scripts. Find out which one this is before you do anything else.

1. Look for `sheet_read` in your tool list. If it is not there, search for it once with `toolSearch`.
2. **You have it:** Read [native/guide.md](native/guide.md) and follow it. Work only with the `sheet_*` and `office_to_pdf` tools. Do not run the scripts in this folder, write your own, or look for LibreOffice, Poppler, or other packages.
3. **You do not have it:** Read [older-cowork.md](older-cowork.md) and follow it. It needs Node and `@oai/artifact-tool` from the Cowork runtime.

Do not mix the two ways in one task.
