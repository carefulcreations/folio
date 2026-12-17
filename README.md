# Folio — a private, Kindle-style reader for your phone

Folio turns PDFs, web articles, EPUBs, plain text, Markdown and **photos of pages** into
reflowable, paginated books you can read comfortably on a phone. It installs to the home
screen like an app, works offline, and keeps everything on the device.

## What it does

**Bring things in**
- **Paste a link**: PDF, EPUB, text, or a web article (cleaned up with Readability).
  GitHub, Dropbox, Google Drive, arXiv and Wikipedia links are rewritten to their direct versions.
- **Open a file**: PDF, EPUB, TXT, Markdown, HTML, RTF.
- **Paste text** from anywhere. Blank lines start paragraphs; “Chapter 3” or `# Heading` lines become chapters.
- **Photos of pages / camera**: on-device OCR (Tesseract). Scanned PDFs are OCR’d too.
- **Android share sheet**: share a PDF, link or text from any app straight to Folio.

**Read like a Kindle**
- Swipe to turn pages (arrow keys or clicking the page edges on a computer); tap anywhere to show the toolbars.
- Contents with nested chapters (from the PDF outline / EPUB table of contents / headings).
- Saves your place automatically, per book, stable across font and screen changes.
- Podcast transcripts: paste an Apple Podcasts link, an RSS feed, or search by show name; works for shows that publish a transcript in their feed (Podcasting 2.0). .vtt and .srt files work too.
- Pictures: figures and photos from PDFs and web articles are kept in the book (saved at import, nothing loads while reading); tap one to view full screen and zoom.
- Read aloud: headphones button reads with your device voices, highlights each sentence and turns pages; speed and voice picker.
- Natural AI voices (optional): pick one in the read-aloud voice menu to download it once (~93 MB the first time, ~63 MB for each extra voice). It runs entirely on the device (Piper neural voices), works offline, and shows play/pause on the lock screen.
- Bookmarks (toolbar ribbon button), highlights in 4 colours, notes, copy all notes.
- Search inside the book, with “Back to 34%” after any jump.
- Progress line: time left in chapter (learns your reading speed), time left in book, page, location.
- Font (4 styles), size, spacing, margins, justification; 6 themes: Paper, White, Sepia, E-ink, Night, Black.
- Two-page spreads on tablets in landscape. Optional keep-screen-on.

**PDF conversion** rebuilds lines and paragraphs from the page layout, mends hyphenated words,
removes running headers, footers and page numbers, and detects headings by size.

## Security & privacy

- No server, no accounts, no analytics. All libraries are bundled in `vendor/` — nothing loads from a CDN.
- Strict Content-Security-Policy: only the app’s own scripts run; no inline scripts; no plugins or frames.
- Every imported document is sanitized with DOMPurify (allow-list of text tags): scripts, event handlers,
  forms, iframes, styles and **remote images (trackers)** are removed. Content is re-sanitized when displayed.
- Links fetched from the phone directly, without cookies or referrer; https only; private-network
  addresses blocked; 200 MB download cap. EPUBs are checked for zip bombs and DRM.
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
