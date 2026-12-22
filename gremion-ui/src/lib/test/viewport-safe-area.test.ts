import { describe, test, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { navShellCss } from '../components/layout/nav-constants';

// __dirname = src/lib/test  →  ../../  = src/
const srcDir = join(__dirname, '../..');

/** A source file without its block and markup comments: a mention in a comment is not an inset. */
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '');
const read = (rel: string) => stripComments(readFileSync(join(srcDir, rel), 'utf8'));

/** `env(safe-area-inset-<side>, 0px)`: the 0px fallback keeps screens without insets unchanged. */
const inset = (side: 'top' | 'right' | 'bottom' | 'left') =>
	new RegExp(`env\\(\\s*safe-area-inset-${side}\\s*,\\s*0px\\s*\\)`);

describe('safe-area insets on phones', () => {
	test('the viewport tag asks for viewport-fit=cover, so the insets are not zero', () => {
		const tag = read('app.html').match(/<meta\s+name="viewport"\s+content="([^"]*)"/);
		expect(tag, 'app.html has no viewport meta tag').not.toBeNull();
		const content = tag![1].split(',').map((part) => part.trim());
		expect(content).toContain('width=device-width');
		expect(content).toContain('viewport-fit=cover');
	});

	// The drawer is fixed, full height and on the left edge.
	test('the navigation drawer keeps its controls clear of the top, bottom and left insets', () => {
		const drawer = read('lib/components/layout/NavDrawer.svelte');
		const missing = (['top', 'bottom', 'left'] as const).filter((side) => !inset(side).test(drawer));
		expect(missing, 'NavDrawer.svelte lacks env(safe-area-inset-<side>, 0px)').toEqual([]);
	});

	test('the page shell keeps page content clear of all four insets', () => {
		// The shell's styles: the rendered layout CSS, the shell components and
		// any app.css rule for a shell element.
		const shellRules = (read('app.css').match(/[^{}]+\{[^{}]*\}/g) ?? []).filter((rule) =>
			/\.(app-shell|app-shell-body|app-main|topbar|nav-col)(?![\w-])/.test(rule.slice(0, rule.indexOf('{')))
		);
		const shell = [
			stripComments(navShellCss()),
			read('lib/components/layout/AppShell.svelte'),
			read('lib/components/layout/TopBar.svelte'),
			read('lib/components/layout/Sidebar.svelte'),
			...shellRules
		].join('\n');
		const missing = (['top', 'right', 'bottom', 'left'] as const).filter((side) => !inset(side).test(shell));
		expect(missing, 'the page shell lacks env(safe-area-inset-<side>, 0px)').toEqual([]);
	});
});
