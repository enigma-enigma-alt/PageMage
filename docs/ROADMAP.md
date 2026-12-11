# PageMage roadmap

## Done (v0.1.0)

- [x] Scaffold: Tauri 2 + React + TypeScript + Vite, strict TS, ESLint, Prettier, rustfmt, clippy
- [x] Proprietary freeware EULA, third-party notices, licence checks (npm + cargo-deny)
- [x] CI (lint, typecheck, unit tests, E2E, offline check, licence checks, Windows build with installer artifact)
- [x] Release workflow (tags `v*` on `main` → NSIS + MSI on GitHub Releases)
- [x] App shell: tabs, start page, recent files, command palette, themes (dark default), settings, About + EULA
- [x] Safe file handling: atomic saves, Save As, size limits, clear errors
- [x] Autosave with crash recovery; single instance; command-line files; drag-and-drop
- [x] PDF viewer: virtualised rendering, thumbnails, zoom/fit, find, print
- [x] Page management: reorder (drag and drop), rotate, delete, insert blank/from file, extract, split, merge
- [x] Annotations: highlight/underline/strike, ink, shapes, text boxes, notes, stamps, images
- [x] Signatures: draw/type/upload, encrypted library, place/resize/rotate in PDF, insert in DOCX
- [x] In-place PDF text editing with font matching and fallback warnings
- [x] Forms: fill and create; true redaction with tests; English OCR; password protect/remove
- [x] DOCX WYSIWYG editor with lossless round trip and page view
- [x] PDF ↔ DOCX conversion, Export as PDF
- [x] Explorer integration in the installer (optional associations, context menu)

## Next

- [ ] Editable headers/footers inside the page view (rich content), footnotes and comments
- [ ] Text colour detection for in-place PDF edits (currently black)
- [ ] Redaction of vector paths under marks (currently covered, not removed)
- [ ] Split paragraphs across pages in the DOCX page view (currently moved whole)
- [ ] Floating image layout and text boxes in the DOCX editor
- [ ] PDF outline/bookmarks panel
- [ ] More OCR languages (bundled data packs)
- [ ] Code signing of installers (needs a certificate from Enigma)
- [ ] Native WebDriver E2E against the packaged app (tauri-driver)
