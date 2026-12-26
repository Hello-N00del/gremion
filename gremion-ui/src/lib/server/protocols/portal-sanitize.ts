// A copy of gremion-public/src/lib/sanitize.ts, the filter the portal puts on the text of published
// minutes, so that the preview before publishing shows the text as the portal shows it. The portal
// is a separate app. portal-sanitize.test.ts holds the code below equal to the portal's file:
// change both together.
import DOMPurify from 'isomorphic-dompurify';

/**
 * True when `src` is a same-site relative path: it starts with exactly one
 * slash. Everything else is somebody else's address or not an address at all:
 * absolute (`https:`), protocol-relative (`//host`), backslash variants
 * (browsers read a backslash as a slash in http URLs), `data:`, `blob:`,
 * a bare `host:port/...`, empty.
 *
 * Browsers drop tab, CR and LF anywhere in a URL and trim leading control
 * characters and spaces before parsing, so the same is done here; otherwise
 * `/<TAB>/host` would pass as a path and be fetched as `//host`.
 */
function isOwnImagePath(src: string | null): boolean {
  if (src === null) return false;
  // eslint-disable-next-line no-control-regex
  const url = src.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+/, '');
  return url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\');
}

// An <img> that does not point at one of the portal's own paths is removed
// together with its element. The hook lives on DOMPurify's shared instance, so
// sanitizeHtml adds it for the one call and takes it off again: nothing else in
// the process that sanitises with DOMPurify inherits this policy, and importing
// this module (or evaluating it again) registers nothing.
function dropForeignImage(node: Node): void {
  if (node.nodeType === 1 && node.nodeName.toLowerCase() === 'img') {
    // not `instanceof Element`: under SSR the node is a jsdom one, not the global class
    const img = node as Element;
    if (!isOwnImagePath(img.getAttribute('src'))) img.remove();
  }
}

/**
 * Sanitises Collabora-generated HTML before rendering in the public portal.
 * Strips all scripts, event handlers, and dangerous attributes.
 * Allows a common set of structural HTML tags.
 * Shows only the portal's own images: an <img> survives only with a
 * same-site relative src. Links are not touched.
 */
export function sanitizeHtml(dirty: string): string {
  DOMPurify.addHook('uponSanitizeElement', dropForeignImage);
  try {
    return DOMPurify.sanitize(dirty, {
      ALLOWED_TAGS: [
        'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'ul', 'ol', 'li',
        'blockquote', 'pre', 'code',
        'a', 'img',
        'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
        'hr', 'span', 'div', 'section', 'article',
        'sup', 'sub',
      ],
      ALLOWED_ATTR: [
        'href', 'title', 'alt', 'src', 'width', 'height',
        'class', 'id', 'colspan', 'rowspan',
        'target', 'rel',
      ],
      // Force all links to be safe (no javascript: URIs)
      FORCE_BODY: true,
      // Prevent DOM clobbering
      SANITIZE_DOM: true,
    });
  } finally {
    DOMPurify.removeHook('uponSanitizeElement', dropForeignImage);
  }
}
