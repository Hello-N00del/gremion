// The header's menu: there at every width, and it says which page is open.
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import PortalHeader from './PortalHeader.svelte';

const anchors = [
  { href: './#übersicht', label: 'Übersicht' },
  { href: './#protokolle', label: 'Protokolle' },
];
// A stand-in for a link that is a page of its own, not an anchor on the start page.
const withPage = (href: string) => [...anchors, { href, label: 'Seite' }];

const header = (currentPath: string, navLinks = anchors) =>
  render(PortalHeader, { props: { navLinks, currentPath } }).body;

const nav = (body: string) => body.match(/<nav[^>]*aria-label="Hauptnavigation"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? '';

/** The text of each menu link that is marked as the open page. */
const current = (body: string) =>
  [...nav(body).matchAll(/<a[^>]*aria-current="page"[^>]*>([\s\S]*?)<\/a>/g)].map((m) =>
    m[1]!.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '').trim(),
  );

describe('portal header menu', () => {
  it('holds every link and is hidden at no width', () => {
    const open = nav(header('/kontakt'));
    for (const { href, label } of anchors) {
      expect(open).toContain(`href="${href}"`);
      expect(open).toContain(label);
    }
    const classes = [...open.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/));
    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((c) => /(^|:)(hidden|sr-only|invisible)$/.test(c))).toEqual([]);
  });

  // The links with an anchor all point into the start page; one of them stands for it.
  it('marks "Übersicht" as open on the start page, and no anchor elsewhere', () => {
    expect(current(header('/'))).toEqual(['Übersicht']);
    expect(current(header('/kontakt'))).toEqual([]);
  });

  // In a server-rendered page the hrefs are relative to it; after hydration they are not.
  it.each([
    ['/seite', './seite'],
    ['/seite/', '../seite'],
    ['/seite', '/seite'],
    ['/portal/seite', '/portal/seite'],
  ])('marks the page of its own as open on %s (href %s)', (path, href) => {
    expect(current(header(path, withPage(href)))).toEqual(['Seite']);
  });

  // A request path may start with two slashes; it stays a path, not a host name.
  it.each(['/', '/kontakt', '/seite-zwei', '//['])('does not mark it on %s', (path) => {
    expect(current(header(path, withPage('./seite')))).not.toContain('Seite');
  });
});
