---
name: documents
description: Use when a Word document (.docx) is the input or the result. Read, summarize, or review a document; write a report, memo, letter, proposal, resume, or contract; edit text, headings, lists, tables, pictures, headers, footers, or page setup; add comments; make, accept, or reject tracked changes.
---

# Word documents

Newer versions of Cowork have their own tools for these files. Older ones use scripts. Find out which one this is before you do anything else.

1. Look for `doc_read` in your tool list. If it is not there, search for it once with `toolSearch`.
2. **You have it:** Read [native/guide.md](native/guide.md) and follow it. Work only with the `doc_*` and `office_to_pdf` tools. Do not run the scripts in this folder, write your own, or look for LibreOffice, Poppler, or other packages.
3. **You do not have it:** Read [older-cowork.md](older-cowork.md) and follow it. It needs LibreOffice and Poppler from the Cowork runtime. If `COWORK_RUNTIME_SOFFICE` is not set, page pictures cannot be made. Say so, and tell the user that a newer version of Cowork does this without extra programs.

Do not mix the two ways in one task.
