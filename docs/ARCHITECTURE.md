# PageMage architecture

PageMage is a Tauri 2 application: a Rust backend hosts a WebView2 window running a React + TypeScript
frontend built with Vite. Everything runs locally; there is no network code anywhere.

```
┌───────────────────────── WebView2 (React + TypeScript) ─────────────────────────┐
│ app/      shell, tabs, command palette, settings, autosave, open/save actions    │
│ pdf/      PdfEditor (PDF.js rendering, overlay model, tools), ops (pdf-lib),     │
│           ocr (tesseract.js), signatures, page tools                             │
│ docx/     DocxEditor (TipTap/ProseMirror), OOXML importer/exporter, package,     │
│           numbering, styles, pagination                                          │
│ convert/  PDF → DOCX, DOCX → PDF layout engine                                   │
│ platform/ Backend interface → Tauri IPC (desktop) or in-memory (tests)           │
└──────────────────────────────────┬──────────────────────────────────────────────┘
                                   │ Tauri commands (binary IPC bodies)
┌──────────────────────────────────┴──────────────── Rust (src-tauri) ────────────┐
│ commands.rs  thin adapters, path validation (PDF/DOCX/images only)              │
│ fileio.rs    size-limited reads, atomic writes (temp file + rename)             │
│ pdf/redact   content-stream rewriting for true redaction and text erasure       │
│ pdf/crypt    AES-256 password protection / removal (lopdf)                      │
│ vault.rs     AES-256-GCM signature library, key protected by Windows DPAPI      │
│ recovery.rs  crash-recovery snapshots                                           │
│ fonts.rs     installed-font lookup (registry) for font matching                 │
│ lib.rs       single instance, CLI files, dialog plugin                          │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## Key decisions

### Rendering and editing PDFs

- **PDF.js (`pdfjs-dist`, Apache-2.0)** renders pages in a web worker; only pages near the viewport are rendered
  (IntersectionObserver), with render cancellation and canvas memory released for far-away pages. It also
  provides positioned text for selection snapping, find, in-place editing and conversion.
- **pdf-lib (MIT)** performs structural edits (rotate, delete, reorder in place so forms/links survive, insert,
  extract, split, merge), form filling/creation, writing markup into page content, and the OCR text layer.
- **lopdf (MIT, Rust)** is used where object-level access is needed: true redaction, text erasure for in-place
  edits, and encryption. MuPDF/PyMuPDF were not used because they are AGPL.

### Document model and undo

- A PDF tab holds an immutable `PdfModel` (`bytes`, per-page overlay items, pending form values, password).
  Structural edits (page operations, in-place text edits, applied redactions, OCR) rewrite `bytes`; markup is kept
  as editable overlay items until save. Undo/redo is a bounded stack of model snapshots (bytes are shared until a
  structural edit creates new ones).
- DOCX tabs use ProseMirror's own history.

### True redaction (src-tauri/src/pdf/redact.rs)

The page content stream is decoded and re-emitted while tracking the graphics and text state (CTM, text matrix,
font, size, character/word spacing, horizontal scaling, rise). For every text-showing operator, each glyph's box
is computed from the font's widths; glyphs overlapping a redaction area are dropped and replaced by an equivalent
positioning offset so the remaining text stays put. Image XObjects under the area are decoded (raw, Flate or JPEG),
the covered pixels are destroyed and the image is re-encoded losslessly (unsupported formats are removed
entirely); form XObjects are processed recursively on private copies; inline images and overlapping annotations
are removed; the page thumbnail is dropped. Finally `prune_objects` removes the orphaned original streams so the
data does not survive in the file. Unit tests prove the removed text is absent from every decompressed stream and
from the raw file bytes. The same engine, with centre-hit testing and no boxes, erases a text block before the
in-place editor draws its replacement.

### In-place text editing

Blocks are built from PDF.js text runs (lines grouped into paragraphs by font size, left edge and spacing). On
commit the block's glyphs are erased (above) and the new text is laid out with word wrap in the block width and
original line height. Font matching: the PDF font name (subset prefix stripped) is matched to an installed
Windows font via the registry; otherwise a Unicode system font (for non-Latin text) or the closest standard-14
font is used, and the user is warned.

### DOCX editor and round-trip fidelity

- **TipTap 3 / ProseMirror (MIT)** was chosen over Lexical because its schema model maps naturally onto OOXML
  paragraphs/runs/tables, it has mature table editing (cell merge/split, column resize), image resize and an
  extension API to attach arbitrary attributes to nodes and marks.
- Off-the-shelf converters (`mammoth`, `docx`) were rejected: mammoth targets HTML and discards formatting;
  `docx` only writes new files. PageMage has its own OOXML layer built on **JSZip (MIT)** and the DOM:
  - `importer.ts` maps WordprocessingML to ProseMirror JSON. Paragraph and run properties are mapped to
    attributes/marks **and** the original `w:pPr`/`w:rPr` XML is kept. Tables keep `tblPr`, `trPr` and `tcPr`;
    merged cells are mapped to colspan/rowspan. Images keep their original `w:drawing` XML.
  - Anything not understood (fields, footnote references, bookmarks, content controls, tracked changes, custom XML,
    shapes, equations, unknown namespaces…) becomes an **opaque node** carrying its raw XML.
  - `exporter.ts` rebuilds the body. For each property it compares the editor's value with the value derived from
    the original XML and only patches what changed, inserting elements in schema order. Opaque nodes are written
    back verbatim. Vertical merges are regenerated as `w:vMerge` continuation cells.
  - `package.ts` writes every other part of the package (styles, numbering, footnotes, comments, settings, theme,
    custom XML, media…) byte-for-byte, and only touches relationships, content types, numbering and header/footer
    parts when an edit requires it.
  - Round-trip tests (`src/docx/*.test.ts`) use a fixture written for PageMage and check that unknown parts are
    byte-identical and unknown elements survive, both directly and through the live editor schema.
- Lists use Word's own model (`numId`/`ilvl` on paragraphs) instead of nested HTML lists; labels are rendered by a
  decoration plugin from numbering.xml. Paragraph styles are rendered with CSS generated from styles.xml and theme
  fonts. Pagination is approximated by measuring blocks and inserting page gaps.

### Conversion

- PDF → DOCX rebuilds paragraphs from text blocks (heading detection by size, bold/italic from font names, page
  breaks, page size); pages without text become page images.
- DOCX → PDF uses a small layout engine on pdf-lib (styles, runs, lists, tables with merged cells, images,
  headers/footers with page numbers, page setup) and embeds installed fonts when available.

### OCR

`tesseract.js` (Apache-2.0) with the bundled English model runs in a web worker; the worker, WASM core and
language data are copied into `public/tesseract` at install time and loaded from the app itself. Recognised words
are written as invisible text (render mode 3) scaled to each word's box.

### Signatures vault

The library is JSON encrypted with AES-256-GCM (`aes-gcm`). The random key is stored next to it, protected with
Windows DPAPI (`CryptProtectData`), so the data is bound to the Windows user account.

### Files, safety and security

- All file I/O goes through PageMage's commands; the frontend has no filesystem plugin. Commands accept only
  absolute paths with PDF, DOCX or image extensions, and reads are capped at 1 GB.
- Saves are atomic (temp file in the same folder, `fsync`, rename) so the original is never left half-written.
- Capabilities grant only core window/event permissions and the dialog plugin. The CSP allows only the app itself
  (`'self'`), IPC, `blob:`/`data:` and `wasm-unsafe-eval` for the OCR engine; no remote sources. Document content
  is rendered through React (escaped) or as canvas/SVG; HTML is never injected from documents.
- Encrypted, corrupted and huge files fail with clear messages instead of crashing.

### Explorer integration

`tauri-plugin-single-instance` forwards files from a second launch to the running window. The NSIS installer
hooks (`src-tauri/windows/hooks.nsh`) register "Open with" entries and the "Edit with PageMage" context-menu verb
for the current user and **ask** before setting PageMage as the default for .pdf/.docx (silent installs never do).

### Testing

- Vitest: PDF operations, form/markup export, OCR layer writing, text block grouping, DOCX round trips,
  signature image processing, history and command logic.
- Rust unit tests: redaction (text removed from file, image pixels destroyed, neighbours preserved), encryption,
  vault encryption/tamper detection, recovery store, atomic writes, font name parsing, CLI arguments.
- Playwright smoke tests run the real UI against the Vite build with the in-memory backend (open → edit → save →
  reopen for DOCX and PDF). Native-only paths are covered by the Rust tests.

## Library choices recorded

| Need          | Choice                                                        | Licence                            | Notes                                                                                             |
| ------------- | ------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| PDF display   | pdfjs-dist                                                    | Apache-2.0                         | PDFium would need native binaries per platform; PDF.js runs in a worker and gives text positions. |
| PDF writing   | pdf-lib (+ @pdf-lib/fontkit)                                  | MIT                                |                                                                                                   |
| PDF low level | lopdf                                                         | MIT                                | Redaction, erasure, encryption.                                                                   |
| DOCX editor   | TipTap 3 / ProseMirror                                        | MIT                                | See above.                                                                                        |
| ZIP           | JSZip                                                         | MIT (dual MIT/GPL, used under MIT) |                                                                                                   |
| OCR           | tesseract.js + tesseract.js-core + English data               | Apache-2.0                         |                                                                                                   |
| Script fonts  | @fontsource (Dancing Script, Great Vibes, Caveat, Sacramento) | OFL-1.1                            |                                                                                                   |
| Crypto        | aes-gcm, Windows DPAPI                                        | MIT/Apache-2.0                     |                                                                                                   |
