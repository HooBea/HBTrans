# HBTrans for Zotero 8/9/10

Academic PDF translation and typesetting plugin for Zotero 8, 9, and 10 powered by the HBTrans backend API.

## Features

- Connects to a local HBTrans node (`http://127.0.0.1:18765`) or any remote HTTPS GPU server with optional Bearer token authentication.
- Right-click single or multiple Zotero items (or PDF attachments directly) to translate into:
  - Fixed-layout translated PDF (`fixed`)
  - Reflow bilingual PDF (`reflow_bilingual`)
  - Side-by-side bilingual PDF (`bilingual_side`)
  - Reflow translated PDF (`reflow_translated`)
  - Quick translate with default settings
- Non-blocking `ProgressWindow` updates across upload, parsing, glossary extraction, translation, typesetting, and attachment stages.
- Supports importing into Zotero storage (sync-friendly) or linking local PDFs, optional auto-tagging, optional Markdown/Glossary child note, and auto-opening in Zotero Reader.

## Build & Test

```bash
npm run build
npm run lint:check
npm test
```

The installable `.xpi` package is generated at `.scaffold/build/zotero-hbtrans.xpi`.
