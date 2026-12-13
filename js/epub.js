// EPUB → book. Reads the package, spine and table of contents, inlines images as data URLs,
// and rewrites in-book links so they keep working. All content is sanitized afterwards.
import { checkAbort, loadScript, tick } from './util.js';
import { stripStyles } from './sanitize.js';

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp' };
const MAX_UNZIPPED = 400 * 1024 * 1024;

const resolve = (from, rel) => {
  try {
    return decodeURIComponent(new URL(rel, 'https://book.invalid/' + from).pathname.slice(1));
  } catch { return null; }
};

function parseXml(str, type = 'application/xhtml+xml') {
  const p = new DOMParser();
  let doc = p.parseFromString(str, type);
  if (doc.querySelector('parsererror')) doc = p.parseFromString(str, 'text/html');
  return doc;
}

export async function importEpub(data, { name, signal, progress }) {
  await loadScript('vendor/jszip.min.js');
  const JSZip = window.JSZip;
  let zip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error('This EPUB could not be opened. It may be damaged or DRM-protected.');
  }
  const files = Object.values(zip.files);
  if (files.length > 10000) throw new Error('This EPUB has too many files to open safely.');
  const total = files.reduce((s, f) => s + (f._data?.uncompressedSize || 0), 0);
  if (total > MAX_UNZIPPED) throw new Error('This EPUB is too large to open safely.');

  const read = async (path) => {
    const f = zip.file(path);
    return f ? f.async('string') : null;
  };

  const container = await read('META-INF/container.xml');
  if (!container) throw new Error('Not a valid EPUB (missing container).');
  const opfPath = parseXml(container, 'application/xml').querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) throw new Error('Not a valid EPUB (missing package).');
  const opfStr = await read(opfPath);
  if (!opfStr) throw new Error('Not a valid EPUB (missing package file).');
  if (zip.file('META-INF/encryption.xml')) {
    const enc = await read('META-INF/encryption.xml');
    if (/EncryptedData/.test(enc) && !/fonts?\//i.test(enc.replace(/<\/?[^>]+>/g, ' ').slice(0, 4000)))
      throw new Error('This EPUB is DRM-protected and cannot be opened.');
  }
  const opf = parseXml(opfStr, 'application/xml');

  const meta = (tag) => [...opf.getElementsByTagName('*')].find((e) => e.localName === tag)?.textContent?.trim() || '';
  const title = meta('title') || name || 'Untitled';
  const author = meta('creator');

  const manifest = new Map();
  for (const it of opf.querySelectorAll('manifest > item')) {
    manifest.set(it.getAttribute('id'), {
      href: resolve(opfPath, it.getAttribute('href')),
      type: it.getAttribute('media-type') || '',
      props: it.getAttribute('properties') || '',
    });
  }
  const spineEl = opf.querySelector('spine');
  const spine = [...opf.querySelectorAll('spine > itemref')]
    .map((r) => manifest.get(r.getAttribute('idref')))
    .filter((m) => m && /html|xml/.test(m.type));
  if (!spine.length) throw new Error('This EPUB has no readable chapters.');
  const spineIndex = new Map(spine.map((s, i) => [s.href, i]));

  // ---- Table of contents (EPUB 3 nav, else EPUB 2 NCX)
  const rawToc = [];
  const nav = [...manifest.values()].find((m) => m.props.split(/\s+/).includes('nav'));
  if (nav) {
    const doc = parseXml((await read(nav.href)) || '');
    const tocNav = [...doc.querySelectorAll('nav')].find((n) => (n.getAttribute('epub:type') || n.getAttributeNS?.('http://www.idpf.org/2007/ops', 'type') || '').includes('toc')) || doc.querySelector('nav');
    const walk = (ol, level) => {
      for (const li of ol?.children || []) {
        if (li.localName !== 'li') continue;
        const a = [...li.children].find((c) => c.localName === 'a' || c.localName === 'span');
        const sub = [...li.children].find((c) => c.localName === 'ol');
        if (a) {
          const href = a.getAttribute('href');
          rawToc.push({ title: a.textContent.replace(/\s+/g, ' ').trim(), level, href: href ? resolve(nav.href, href.split('#')[0]) + (href.includes('#') ? '#' + href.split('#')[1] : '') : null });
        }
        if (sub) walk(sub, level + 1);
      }
    };
    walk([...(tocNav?.children || [])].find((c) => c.localName === 'ol'), 0);
  }
  if (!rawToc.length) {
    const ncxId = spineEl?.getAttribute('toc');
    const ncx = (ncxId && manifest.get(ncxId)) || [...manifest.values()].find((m) => m.type.includes('dtbncx'));
    if (ncx) {
      const doc = parseXml((await read(ncx.href)) || '', 'application/xml');
      const walk = (parent, level) => {
        for (const np of parent.children) {
          if (np.localName !== 'navPoint') continue;
          const label = [...np.getElementsByTagName('*')].find((e) => e.localName === 'text')?.textContent?.trim();
          const src = [...np.children].find((e) => e.localName === 'content')?.getAttribute('src');
          if (label && src) rawToc.push({ title: label.replace(/\s+/g, ' '), level, href: resolve(ncx.href, src.split('#')[0]) + (src.includes('#') ? '#' + src.split('#')[1] : '') });
          walk(np, level + 1);
        }
      };
      const navMap = [...doc.getElementsByTagName('*')].find((e) => e.localName === 'navMap');
      if (navMap) walk(navMap, 0);
    }
  }

  const safeId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  const imgCache = new Map();
  const imageData = async (path) => {
    if (!path) return null;
    if (imgCache.has(path)) return imgCache.get(path);
    const f = zip.file(path);
    let url = null;
    if (f && (f._data?.uncompressedSize || 0) < 8 * 1024 * 1024) {
      const ext = path.split('.').pop().toLowerCase();
      if (MIME[ext]) url = `data:${MIME[ext]};base64,` + (await f.async('base64'));
    }
    imgCache.set(path, url);
    return url;
  };

  // ---- Chapters
  const htmlDoc = document.implementation.createHTMLDocument('');
  const chapters = [];
  const firstTitleFor = new Map();
  for (const t of rawToc) {
    const p = t.href?.split('#')[0];
    if (p && !firstTitleFor.has(p)) firstTitleFor.set(p, t.title);
  }

  for (let i = 0; i < spine.length; i++) {
    checkAbort(signal);
    progress(`Reading section ${i + 1} of ${spine.length}`, (i / spine.length) * 0.9);
    const item = spine[i];
    const src = await read(item.href);
    if (src == null) { chapters.push({ title: `Section ${i + 1}`, html: '' }); continue; }
    const doc = parseXml(stripStyles(src));
    const body = doc.body || [...doc.getElementsByTagName('*')].find((e) => e.localName === 'body');
    if (!body) { chapters.push({ title: `Section ${i + 1}`, html: '' }); continue; }

    for (const el of body.querySelectorAll('[id]')) el.setAttribute('id', `f-${i}-${safeId(el.getAttribute('id'))}`);
    for (const a of body.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^https?:\/\//i.test(href)) continue;
      const [p, frag] = href.split('#');
      const target = p ? resolve(item.href, p) : item.href;
      const j = spineIndex.get(target);
      if (j == null) a.removeAttribute('href');
      else a.setAttribute('href', frag ? `#f-${j}-${safeId(frag)}` : `#f-s${j}`);
    }
    for (const img of body.querySelectorAll('img[src]')) {
      img.setAttribute('src', (await imageData(resolve(item.href, img.getAttribute('src')))) || '');
    }
    // SVG-wrapped images (common for covers) → plain <img>
    for (const im of [...body.getElementsByTagName('*')].filter((e) => e.localName === 'image')) {
      const ref = im.getAttribute('href') || im.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      const url = await imageData(resolve(item.href, ref || ''));
      const svg = im.closest('svg') || im;
      if (url) {
        const img = doc.createElementNS('http://www.w3.org/1999/xhtml', 'img');
        img.setAttribute('src', url);
        img.setAttribute('alt', '');
        svg.replaceWith(img);
      } else svg.remove();
    }

    const box = htmlDoc.createElement('div');
    for (const n of [...body.childNodes]) box.append(htmlDoc.importNode(n, true));
    const heading = box.querySelector('h1, h2, h3')?.textContent?.replace(/\s+/g, ' ').trim();
    chapters.push({
      title: firstTitleFor.get(item.href) || (heading && heading.length < 120 ? heading : `Section ${i + 1}`),
      html: `<div id="f-s${i}">${box.innerHTML}</div>`,
    });
    if (i % 5 === 0) await tick();
  }

  const toc = [];
  for (const t of rawToc) {
    if (!t.href) continue;
    const [p, frag] = t.href.split('#');
    const ch = spineIndex.get(p);
    if (ch == null) continue;
    toc.push({ title: t.title || chapters[ch].title, level: Math.min(t.level, 3), ch, anchor: frag ? `f-${ch}-${safeId(frag)}` : null });
  }
  if (!toc.length) chapters.forEach((c, ch) => toc.push({ title: c.title, level: 0, ch, anchor: null }));

  // ---- Cover
  let cover = null;
  const coverItem = [...manifest.values()].find((m) => m.props.includes('cover-image')) ||
    manifest.get([...opf.querySelectorAll('meta[name="cover"]')][0]?.getAttribute('content'));
  if (coverItem && /^image\//.test(coverItem.type)) {
    const url = await imageData(coverItem.href);
    if (url) cover = await shrink(url).catch(() => null);
  }

  return { title, author, chapters, toc, cover, kind: 'epub' };
}

async function shrink(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const scale = Math.min(1, 360 / img.naturalWidth);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * scale));
  c.height = Math.max(1, Math.round(img.naturalHeight * scale));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.75);
}
