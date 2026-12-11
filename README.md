# PageMage

**PageMage** is a Windows desktop **file editor** for **PDF** and **Word (DOCX)** files that works **100% offline**.

> Copyright © 2026 Enigma. All rights reserved. PageMage is proprietary freeware: you may install and use the
> official releases free of charge, but you may not sell, redistribute, modify or reuse it. See [LICENSE](LICENSE).

<!-- Screenshots: add images to docs/ and reference them here, e.g. ![PageMage](docs/screenshot.png) -->

_Screenshots coming soon._

## Features

### PDF

- **Edit existing text in place**: click a text block, rewrite it; reflows within the block. PageMage removes the
  original glyphs from the page content and re-embeds the closest installed font (or a standard font, with a notice).
- **Annotate**: highlight, underline, strikethrough (snapping to text), freehand drawing, rectangles, ellipses,
  lines, arrows, text boxes, sticky notes, stamps and images, with colour, width and opacity controls.
- **Pages**: thumbnail sidebar with drag-and-drop reordering, rotate, delete, insert blank or from another PDF,
  extract, split and merge.
- **Forms**: fill existing AcroForm fields; create text fields, checkboxes, radio buttons and dropdowns.
- **True redaction**: content under a redaction mark is removed from the file (text glyphs, image pixels,
  annotations), not just covered. Orphaned objects are pruned so the old data does not survive.
- **OCR** (English, local Tesseract): adds an invisible, searchable text layer to scanned pages.
- **Password protection** (AES-256) and removal when you know the password.
- **Signatures and initials**: draw (mouse/touch/pen pressure), type (four script fonts) or upload an image with
  background removal; saved in an encrypted local library; place, resize and rotate on PDF pages or insert into DOCX.

### DOCX

- WYSIWYG editing: fonts, sizes, bold/italic/underline/strike, sub/superscript, colours, highlight, alignment,
  spacing, indents, bullets and numbering, paragraph styles, tables (insert, add/remove rows and columns,
  merge/split cells, resize, borders, shading), images (insert, resize), hyperlinks, page breaks,
  headers/footers with page numbers, page size, margins and orientation, find and replace.
- **Lossless round trip**: parts and elements PageMage does not edit (footnotes, comments, fields, bookmarks,
  content controls, custom XML, tracked changes…) are written back untouched.
- Page view that approximates Word pagination.

### Everywhere

- Convert **PDF → DOCX** and **DOCX → PDF** (with an honest fidelity notice); "Export as PDF" from DOCX.
- Tabs, recent files, start page, drag-and-drop to open.
- Full undo/redo per tab; **autosave with crash recovery**.
- Open from Explorer: optional file associations, "Edit with PageMage" context menu, command-line files,
  single instance (a second launch opens a new tab).
- Dark (default), light or follow-Windows theme; command palette (**Ctrl+K**); keyboard shortcuts; zoom and fit.

## Privacy

PageMage makes **no network connections at all**: no telemetry, no analytics, no crash reporting, no update
checks, no remote fonts or content. Everything (including OCR) runs locally. Settings, recent files, crash-recovery
snapshots and the encrypted signature library are stored only in your Windows profile. A CI check
(`npm run check:network`) fails the build if network APIs, crates or permissions are added.

## Install

Download the installer (`.exe` or `.msi`) from the [Releases](https://github.com/enigma-enigma-alt/PageMage/releases)
page and run it. The installer offers to make PageMage the default app for PDF and DOCX; this is optional and
never forced. Windows 10 and 11 (x64) are supported; the Microsoft Edge WebView2 runtime is installed if missing.

> The installers are **not code-signed** unless a code-signing certificate is added to the release workflow, so
> Windows SmartScreen may show a warning on first run.

## Build from source

Viewing the source is for reference only (see LICENSE). To build locally you need:

- Node.js LTS (npm), Rust (stable, MSVC toolchain) and the Visual Studio C++ Build Tools
- Windows 10/11 with WebView2

```powershell
npm install
npm run tauri dev      # run the app in development mode
npm run tauri build    # produce NSIS and MSI installers in src-tauri/target/release/bundle
```

## Development workflow

| Task                               | Command                                                                                  |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| Lint / format                      | `npm run lint`, `npm run format`                                                         |
| Typecheck                          | `npm run typecheck`                                                                      |
| Unit tests (Vitest)                | `npm test`                                                                               |
| E2E smoke tests (Playwright, Edge) | `npm run fixtures` then `npm run test:e2e`                                               |
| Rust checks                        | `cd src-tauri; cargo fmt --check; cargo clippy --all-targets -- -D warnings; cargo test` |
| Offline check                      | `npm run check:network`                                                                  |
| Licence check                      | `npm run check:licenses` (npm) and `cargo deny check licenses` (Rust)                    |
| Third-party notices                | `npm run notices`                                                                        |

### Dependency updates

Dependabot (`.github/dependabot.yml`) opens grouped pull requests into `dev` every Monday for npm packages,
Rust crates and GitHub Actions (major versions arrive as separate PRs). Each update runs the full CI, including the
licence and offline checks, so nothing with a disallowed licence or network code can slip in. Merge green update
PRs into `dev`, then ship them to users with the next `dev` → `main` PR and release tag. PageMage itself has no
auto-updater: users install new versions from GitHub Releases.

All work happens on the `dev` branch; `dev` → `main` pull requests are reviewed by Enigma. Pushing a `v*` tag on
`main` builds and publishes the installers to GitHub Releases.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/ROADMAP.md](docs/ROADMAP.md).

## Known limitations

- **In-place PDF text editing** replaces the edited block with the closest installed font. Subset, Type 3 or
  unusual fonts, text drawn as outlines or images, rotated text and complex layouts may not match exactly; the
  app warns when a fallback font is used. The rewritten text is black.
- **Redaction** removes text glyphs, image pixels (re-encoded losslessly) and overlapping annotations. Vector
  shapes under a mark are covered but not removed; images in unusual formats are removed entirely.
- **OCR** is English only and accuracy depends on scan quality.
- **DOCX**: floating images are shown inline in the editor (their layout is kept in the file); text boxes, shapes,
  equations, footnotes and comments are preserved but not editable; headers/footers are editable as plain text
  only; pagination is approximate.
- **Conversion** PDF ↔ DOCX is approximate by nature (layout, columns and exact fonts may differ). Scanned pages
  become pictures unless OCR is run first.
- Signatures are **visual** only (no certificate-based digital signing).
- A public GitHub repository can be viewed and forked under GitHub's terms of service, whatever the licence says.

## Licence

Proprietary freeware — see [LICENSE](LICENSE). Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
