# Folio — a private, Kindle-style reader for your phone

Folio turns PDFs, EPUBs, plain text, Markdown and HTML files into
reflowable, paginated books you can read comfortably on a phone. It installs to the home
screen like an app, works offline, and keeps everything on the device.

## What it does

**Bring things in**
- **Add**: opens your Files; pick a PDF, EPUB, TXT, Markdown, HTML or RTF file (or drag files in on a computer).
  Scanned PDFs can be read with on-device text recognition (Tesseract).

**A bookshelf, not a file list**
- Home screen is an old wooden bookcase under a tree canopy: books stand as spines with vertical titles
  (width follows length), lit by a lantern, with fairy lights, ivy, dew-covered cobwebs, candles and a firefly jar.
- Tap a spine: the book slides out and a card pops up (Read / Continue, rename, start over, delete).
  A brass plaque on the crown continues your last book. Light = sunlit glade, Dark = the grove at night.

**Read like a Kindle**
- Swipe to turn pages (arrow keys or clicking the page edges on a computer); tap anywhere to show the toolbars.
- Contents with nested chapters (from the PDF outline / EPUB table of contents / headings).
- Saves your place automatically, per book, stable across font and screen changes.
- Pictures: figures and photos from PDFs and EPUBs are kept in the book (saved at import, nothing loads while reading); tap one to view full screen and zoom.
- Bookmarks (toolbar ribbon button), highlights in 4 colours, notes, copy all notes.
- Search inside the book, with “Back to 34%” after any jump.
- Progress line: time left in chapter (learns your reading speed), time left in book, page, location.
- Font (4 styles), size, spacing, margins, justification; Light and Dark themes.
- Two-page spreads on tablets in landscape. Optional keep-screen-on.

**PDF conversion** rebuilds lines and paragraphs from the page layout, mends hyphenated words,
removes running headers, footers and page numbers, and detects headings by size.

## Security & privacy

- No server, no accounts, no analytics. All libraries are bundled in `vendor/` — nothing loads from a CDN.
- Strict Content-Security-Policy: only the app’s own scripts run; no inline scripts; no plugins or frames.
- Every imported document is sanitized with DOMPurify (allow-list of text tags): scripts, event handlers,
  forms, iframes, styles and **remote images (trackers)** are removed. Content is re-sanitized when displayed.
- Folio makes no network requests of its own: books only come from files you pick
  (the security policy blocks connections to other sites). EPUBs are checked for zip bombs and DRM.
- Links inside books always ask before opening. Backups are re-sanitized when restored.

## Put it on your phone

The app is static files; it needs **HTTPS** to install. Any static host works. Easiest options:

1. **Netlify Drop** (no account needed to try): open <https://app.netlify.com/drop> and drag this
   `folio` folder onto the page. The `_headers` file adds the security headers automatically.
2. **GitHub Pages**: push this folder to a repository, then Settings → Pages → deploy from branch.
3. **Cloudflare Pages**: upload the folder as a project (also reads `_headers`).

Then on the phone, open the URL and:
- **iPhone/iPad (Safari)**: Share → **Add to Home Screen**.
- **Android (Chrome)**: menu ⋮ → **Install app** (or use Settings → Install inside Folio).

## Run locally

```powershell
python tools/serve.py 8080
```

Open <http://localhost:8080>. (`tools/make_icons.py` regenerates the icons.)

## Known limits

- Some websites forbid other apps from downloading their pages (CORS). Folio explains this and
  suggests downloading the file and opening it, sharing it to Folio, or copy-pasting the text.
- Word (.docx) and Kindle (.mobi/.azw) files aren’t supported — export to PDF/EPUB first.
- Complex PDF layouts (multi-column papers, tables, maths) reflow imperfectly; text is all there.
- OCR is English-only for now (other languages can be added to `vendor/tesseract/lang`).

## Third-party code (in `vendor/`)

pdf.js (Apache-2.0), Tesseract.js and tesseract.js-core (Apache-2.0), DOMPurify (Apache-2.0/MPL-2.0),
JSZip (MIT/GPLv3), Mozilla Readability (Apache-2.0). License files are alongside each.
