// Everything that ends up in the reader goes through here, at import time and again at render time.
import DOMPurify from '../vendor/purify.es.mjs';

const ALLOWED_TAGS = [
  'p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'em', 'strong', 'b', 'i', 'u', 's', 'sub', 'sup',
  'blockquote', 'pre', 'code', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'hr', 'img', 'figure', 'figcaption',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'a', 'span', 'div', 'section',
  'article', 'aside', 'header', 'footer', 'small', 'mark', 'abbr', 'cite', 'q', 'del', 'ins', 'kbd',
  'var', 'samp', 'time', 'center', 'big', 'tt', 'ruby', 'rt', 'rp', 'wbr',
];
const ALLOWED_ATTR = ['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'id', 'lang', 'dir', 'start', 'reversed'];

// Only web links, in-book anchors and embedded images. No javascript:, no remote images (tracking).
const URI_RE = /^(?:https?:\/\/|#|data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml);)/i;

let hooked = false;
function hook() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeType !== 1) return;
    // Our own ids are always prefixed so book content can never collide with app elements.
    if (node.hasAttribute('id') && !node.getAttribute('id').startsWith('f-')) node.removeAttribute('id');
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') || '';
      if (!/^(https?:\/\/|#f-)/i.test(href)) node.removeAttribute('href');
    }
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || '';
      if (!/^data:image\//i.test(src)) node.setAttribute('data-drop', '1');
      node.setAttribute('loading', 'lazy');
      node.setAttribute('decoding', 'async');
    }
  });
}

/** Returns safe HTML for book content. */
export function sanitizeHtml(html) {
  hook();
  const frag = DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: [...ALLOWED_ATTR, 'data-drop', 'loading', 'decoding'],
    ALLOWED_URI_REGEXP: URI_RE,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    KEEP_CONTENT: true,
    RETURN_DOM_FRAGMENT: true,
  });
  // Remote images become their alt text: nothing loads from the network while reading.
  for (const img of frag.querySelectorAll('img[data-drop]')) {
    const alt = (img.getAttribute('alt') || '').trim();
    img.replaceWith(alt ? document.createTextNode(`[${alt}]`) : document.createTextNode(''));
  }
  // Drop empty wrappers that only add blank space.
  for (const el of frag.querySelectorAll('p, div, span')) {
    if (!el.textContent.trim() && !el.querySelector('img, br, hr, [id]') && !el.id) el.remove();
  }
  const box = document.createElement('div');
  box.append(frag);
  return box.innerHTML;
}

/** Plain text length of sanitized html, matching what the reader's DOM will contain. */
export function htmlStats(html) {
  const t = document.createElement('template');
  t.innerHTML = html; // template content is inert: no scripts run, no images load
  const text = t.content.textContent || '';
  const words = (text.match(/\S+/g) || []).length;
  return { chars: text.length, words, text };
}

/** Styles are discarded anyway; removing them before parsing keeps the page's security policy quiet. */
export function stripStyles(html) {
  return html
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<(?:link|base|meta)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}
