// gremion-public/src/lib/sanitize.test.ts
//
// The portal renders Collabora-authored `body_html` through `{@html}` on
// `/protokolle/[id]` (the kernel portal; the source also had `/aktuelles/[slug]`). `sanitizeHtml` is the only
// thing between stored HTML and an ANONYMOUS reader's browser there, and until
// now it had no test at all — the file's behaviour was pinned by nothing.
//
// The portal shows only its own images: an `<img>` survives only when its
// `src` is a same-site relative path; every other address is dropped with
// the element (see the "sanitizeHtml — the portal shows only its own images" block at the end of this file).
import { describe, it, expect } from 'vitest';
import DOMPurify from 'isomorphic-dompurify';
import { sanitizeHtml } from './sanitize';

describe('sanitizeHtml — active content is removed', () => {
  it('strips a <script> element, tag and payload alike', () => {
    const out = sanitizeHtml('<p>before</p><script>alert(1)</script><p>after</p>');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('alert(1)');
    // the surrounding document survives — this is not a nuke of the body
    expect(out).toContain('before');
    expect(out).toContain('after');
  });

  it('strips an inline event handler (on* attribute) but keeps its element', () => {
    const out = sanitizeHtml('<p onclick="alert(1)">text</p>');
    expect(out).not.toContain('onclick');
    expect(out).not.toContain('alert(1)');
    expect(out).toContain('text');
  });

  it('strips on* handlers on a link too, without dropping the link', () => {
    const out = sanitizeHtml('<a href="/satzung" onmouseover="steal()">Satzung</a>');
    expect(out).not.toContain('onmouseover');
    expect(out).not.toContain('steal()');
    expect(out).toContain('/satzung');
  });

  it('strips a javascript: href — the click-to-execute vector', () => {
    const out = sanitizeHtml('<a href="javascript:alert(1)">klick</a>');
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('alert(1)');
    // the link TEXT is kept; only the executable target is removed
    expect(out).toContain('klick');
  });

  it('strips a javascript: href however it is cased or padded', () => {
    for (const href of ['JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)']) {
      const out = sanitizeHtml(`<a href="${href}">x</a>`);
      expect(out.toLowerCase()).not.toContain('javascript:');
      expect(out).not.toContain('alert(1)');
    }
  });

  it('drops elements that are not on the allowlist (iframe, object, form)', () => {
    const out = sanitizeHtml(
      '<iframe src="https://evil.example"></iframe><object data="x"></object><form action="/x"><input></form>',
    );
    expect(out).not.toContain('<iframe');
    expect(out).not.toContain('<object');
    expect(out).not.toContain('<form');
    expect(out).not.toContain('<input');
  });
});

describe('sanitizeHtml — legitimate content is preserved', () => {
  it('keeps an EXTERNAL <a href> — a link is followed by consent, unlike a subresource', () => {
    const out = sanitizeHtml('<a href="https://example.org/satzung">Satzung</a>');
    expect(out).toContain('https://example.org/satzung');
    expect(out).toContain('Satzung');
  });

  it('keeps a mailto: link', () => {
    const out = sanitizeHtml('<a href="mailto:vorsitz@example.org">Mail</a>');
    expect(out).toContain('mailto:vorsitz@example.org');
  });

  it('keeps the structural markup Collabora emits (headings, lists, tables)', () => {
    const out = sanitizeHtml(
      '<h2>TOP 1</h2><ul><li>Punkt</li></ul><table><tbody><tr><td colspan="2">Zelle</td></tr></tbody></table>',
    );
    expect(out).toContain('<h2>');
    expect(out).toContain('<li>');
    expect(out).toContain('<td');
    expect(out).toContain('colspan="2"');
  });

  it('keeps inline emphasis and paragraph structure', () => {
    const out = sanitizeHtml('<p>ein <strong>wichtiger</strong> <em>Beschluss</em></p>');
    expect(out).toContain('<strong>wichtiger</strong>');
    expect(out).toContain('<em>Beschluss</em>');
  });

  it('is total on empty and plain-text input (never throws, never invents markup)', () => {
    expect(sanitizeHtml('')).toBe('');
    expect(sanitizeHtml('nur Text')).toBe('nur Text');
  });
});

// What must be left of a dropped image: nothing, not even its address.
const NO_IMAGE = /<img|https?:|\/\/|data:|blob:/i;

describe('sanitizeHtml — the portal shows only its own images', () => {
  it('keeps an <img> whose src is a same-site relative path', () => {
    const out = sanitizeHtml('<p><img src="/portal/media/logo.png" alt="Logo" width="40"></p>');
    expect(out).toContain('<img');
    expect(out).toContain('src="/portal/media/logo.png"');
    expect(out).toContain('alt="Logo"');
  });

  it('drops an <img> with an absolute http(s) address', () => {
    expect(sanitizeHtml('<p>a<img src="https://tracker.example/p.gif">b</p>')).not.toMatch(NO_IMAGE);
    expect(sanitizeHtml('<img src="http://tracker.example/p.gif">')).not.toMatch(NO_IMAGE);
    expect(sanitizeHtml('<img src="HTTPS://tracker.example/p.gif">')).not.toMatch(NO_IMAGE);
  });

  it('drops an <img> with a protocol-relative address, whatever the slashes or padding', () => {
    for (const src of [
      '//tracker.example/p.gif',
      '/\\tracker.example/p.gif',
      '\\\\tracker.example/p.gif',
      '\\/tracker.example/p.gif',
      ' //tracker.example/p.gif',
      '/\t/tracker.example/p.gif',
      '/\n/tracker.example/p.gif',
      '\t//tracker.example/p.gif',
    ]) {
      const out = sanitizeHtml(`<p>x<img src="${src}">y</p>`);
      expect(out, JSON.stringify(src)).not.toContain('<img');
      expect(out, JSON.stringify(src)).not.toContain('tracker.example');
    }
  });

  it('drops an <img> with a data: or blob: source', () => {
    expect(sanitizeHtml('<img src="data:image/png;base64,iVBORw0KGgo=">')).not.toMatch(NO_IMAGE);
    expect(sanitizeHtml('<img src="blob:https://portal.example/1234">')).not.toMatch(NO_IMAGE);
    expect(sanitizeHtml('<img src=" DATA:image/gif;base64,R0lGOD==">')).not.toMatch(NO_IMAGE);
  });

  it('drops an <img> with no src, an empty src, or a scheme-like source', () => {
    expect(sanitizeHtml('<img alt="x">')).not.toContain('<img');
    expect(sanitizeHtml('<img src="">')).not.toContain('<img');
    expect(sanitizeHtml('<img src="tracker.example:443/p.gif">')).not.toContain('<img');
  });

  it('keeps the surrounding document when it drops an image', () => {
    const out = sanitizeHtml('<p>vor</p><img src="https://tracker.example/p.gif"><p>nach</p>');
    expect(out).toContain('vor');
    expect(out).toContain('nach');
  });

  it('judges every image on its own: dropped neighbours do not hide or save a later one', () => {
    const out = sanitizeHtml(
      '<img src="https://a.example/1.gif"><img src="//b.example/2.gif"><img src="/own.png"><img src="data:image/gif;base64,R0lGOD==">',
    );
    expect(out.match(/<img/g)).toHaveLength(1);
    expect(out).toContain('src="/own.png"');
    expect(out).not.toMatch(/example|data:/);
  });

  it('keeps links as they are, an external <a href> around a dropped image included', () => {
    const out = sanitizeHtml(
      '<a href="https://example.org/a"><img src="https://tracker.example/p.gif">Text</a>',
    );
    expect(out).toContain('href="https://example.org/a"');
    expect(out).toContain('Text');
    expect(out).not.toContain('<img');
  });

  it('leaves no other tag or attribute that can load a remote resource', () => {
    const out = sanitizeHtml(
      [
        '<p style="background:url(https://tracker.example/s.gif)" background="https://tracker.example/b.gif">a</p>',
        '<img srcset="https://tracker.example/1x.gif 1x" src="/ok.png">',
        '<picture><source srcset="https://tracker.example/p.gif"></picture>',
        '<video poster="https://tracker.example/p.gif" src="https://tracker.example/v.mp4"></video>',
        '<audio src="https://tracker.example/a.mp3"></audio>',
        '<svg><image href="https://tracker.example/i.gif"></image><use href="https://tracker.example/x.svg#a"></use></svg>',
        '<link rel="stylesheet" href="https://tracker.example/c.css">',
        '<input type="image" src="https://tracker.example/i.gif">',
        '<table background="https://tracker.example/t.gif"><tr><td background="https://tracker.example/t.gif">z</td></tr></table>',
        '<a href="/x" ping="https://tracker.example/ping">l</a>',
      ].join(''),
    );
    expect(out).not.toContain('tracker.example');
    expect(out).not.toMatch(/srcset|style=|background|poster|ping/i);
    // the one same-site image above is still there
    expect(out).toContain('src="/ok.png"');
  });
});

describe('sanitizeHtml — the image policy stays inside sanitizeHtml', () => {
  // The policy is a hook. Hooks live on the DOMPurify instance, which is shared by everything in the process
  // that imports it; a later caller with its own rules must not inherit this one.
  it('another DOMPurify user in the same process keeps its own images', () => {
    sanitizeHtml('<img src="https://tracker.example/p.gif">');
    const out = DOMPurify.sanitize('<img src="https://cdn.example/p.gif">', { ALLOWED_TAGS: ['img'], ALLOWED_ATTR: ['src'] });
    expect(out).toContain('<img');
    expect(out).toContain('https://cdn.example/p.gif');
  });

  it('merely importing the module changes nothing for another user', async () => {
    const fresh = await import('./sanitize');
    expect(typeof fresh.sanitizeHtml).toBe('function');
    const out = DOMPurify.sanitize('<img src="https://cdn.example/p.gif">', { ALLOWED_TAGS: ['img'], ALLOWED_ATTR: ['src'] });
    expect(out).toContain('https://cdn.example/p.gif');
  });

  it('the policy still applies on every call, the first and the hundredth alike', () => {
    for (let i = 0; i < 100; i++) {
      expect(sanitizeHtml('<img src="https://tracker.example/p.gif"><img src="/own.png">')).toBe('<img src="/own.png">');
    }
  });
});
