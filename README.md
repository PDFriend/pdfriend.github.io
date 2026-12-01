# PDFriend

A free PDF editor that runs entirely in the browser. Files are never uploaded. All processing
happens on your own computer through [MuPDF](https://mupdf.com) compiled to WebAssembly, so it
can be hosted as a static site on GitHub Pages at no cost.

## Features

**Edit**
- **True text editing**: click any line and retype it. The original glyphs are removed from the page
  (not covered with a white box) and the new text is written into the page content in the
  original embedded font. If that font is a subset missing some letters, the closest standard font
  (Helvetica / Times / Courier, matching bold and italic) is used instead.
- Add new text (real page text, selectable and searchable)
- Insert images, and draw, type or upload a signature
- Fill form fields (text, checkboxes, radio buttons, dropdowns)
- Whiteout, and **true redaction** (permanently removes text, images and graphics under the box)

**Annotate**: highlight, underline, strike-out, freehand drawing, rectangles, ellipses, lines,
arrows, sticky notes. You can select and delete annotations.

**Pages**: thumbnails with drag-to-reorder, rotate, delete, duplicate, insert blank, extract,
merge other files in, split by ranges or every N pages.

**Convert**
- PDF → Word (.docx), PNG/JPG, text, HTML, SVG
- Images, Word, Excel, PowerPoint, EPUB, XPS, HTML, TXT → PDF (open them directly, or use *Files to PDF*)

**Optimise & secure**: compression (image downsampling, font subsetting, de-duplication),
AES-256 password protection, removing a password (after opening with it), flattening,
watermarks, page numbers, document properties, and OCR to make scanned PDFs searchable
(Tesseract.js, loaded only when you use it).

Undo/redo, search, bookmarks, zoom, print, keyboard shortcuts, and dark mode.

## Run it locally

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually http://localhost:5173).

## Host it free on GitHub Pages

The workflow in `.github/workflows/deploy.yml` builds and publishes the site on every push to `main`
(turn it on once under **Settings → Pages → Source: GitHub Actions**).

To get a clean address such as `https://pdfriend.github.io/` (without your username in it):

1. Create a free GitHub organisation named `pdfriend` (github.com → your avatar → **Your organizations → New organization → Free**).
2. Move this repository into it (**Settings → General → Transfer ownership**) and rename it to `pdfriend.github.io`.
3. In the moved repository, set **Settings → Pages → Source: GitHub Actions**.

The build uses relative paths (`base: "./"`), so it works under any repository name, or on a
custom domain.

## Licence

MuPDF is licensed under the **GNU AGPL v3**, so this project must be AGPL too. That means
anyone who uses your site is entitled to its source code. Keeping the GitHub repository public
covers this. Add the licence on GitHub with *Add file → Create new file → name it `LICENSE` →
Choose a licence template → GNU Affero General Public License v3.0*.

## Known limits

- Text editing works line by line. Editing a line that mixes several fonts or colours applies
  the first one to the whole line, and long new text does not re-flow the paragraph below.
- When a character isn't in the original font or the standard fonts (emoji, many symbols,
  non-Latin scripts), it shows as blank.
- PDF → Word keeps text, styles and images, but complex layouts (columns, tables) become
  flowing paragraphs, as with every converter.
- Office → PDF conversion is done by MuPDF and is good for text-heavy documents. Complex
  spreadsheets and slide designs may shift.
- Everything runs in the browser tab, so very large files (hundreds of MB) are limited by the
  device's memory.

## Project layout

```
src/pdf/worker.ts         MuPDF engine (runs in a Web Worker): editing, annotations, pages, conversion, saving
src/pdf/client.ts         Promise-based bridge to the worker
src/lib/files.ts          Downloads, zip, PDF→Word builder, OCR
src/components/           Page view and on-page tools, sidebar, tools dialog, signature pad
src/App.tsx               App shell, toolbar, shortcuts
```
