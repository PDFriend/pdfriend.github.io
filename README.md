# PDFriend

**→ [pdfriend.github.io](https://pdfriend.github.io/)**

Tired of scouring the internet for a free website that does something as simple as editing a PDF? Me too.

I built this after trying to edit a PDF online. Site after site said it was free, until I'd finished my edits and clicked download, only to be bombarded with a "sign up to continue" or "subscribe to download". So here's one that's actually free: no account, no paywall at the end, and no security concerns.

It runs entirely in your browser, so your files never get uploaded anywhere.

## What it can do

- **Edit existing text**: click a line and retype it. The old text is actually replaced, not covered with a white box, and the new text matches the original font where possible.
- **Add text, images and signatures**: draw, type or upload your signature
- **Fill in forms**: text fields, checkboxes, dropdowns
- **Mark it up**: highlight, underline, strike out, pen, shapes, arrows, sticky notes
- **Organise pages**: reorder, rotate, delete, duplicate, merge, split, extract
- **Convert**: PDF to Word, images, text, HTML or SVG, and Word, Excel, PowerPoint, images and more to PDF
- **Protect**: add or remove a password, black out (redact) parts for good, flatten
- **Tidy up**: compress, add a watermark or page numbers, OCR scanned pages so they're searchable
- Undo/redo, search, zoom, dark mode, and you can name the file before downloading

## Run it yourself

```bash
npm install
npm run dev
```

Every push to `main` deploys to GitHub Pages automatically.

## Heads up

- Text is edited one line at a time, and long edits don't re-flow the paragraph.
- Fancy layouts (columns, tables) come out as plain paragraphs in PDF to Word.
- Emoji and some symbols can show up blank in edited text.

## Credits

Built on [MuPDF](https://mupdf.com), this project is open source under the AGPL-3.0 licence.
