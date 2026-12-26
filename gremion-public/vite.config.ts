// gremion-public/vite.config.ts
// defineConfig comes from 'vitest/config' (not 'vite') so its return type is
// augmented with the `test` block below — vitest 4 dropped the ambient
// `/// <reference types="vitest" />` ampersand-merge onto vite's own
// UserConfig, so importing plain `defineConfig` from 'vite' now makes
// svelte-check reject `test` as an unknown property. Same fix as gremion-ui's
// vite.config.ts (which imports the same helper from 'vitest/config').
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import paraglideOptions from './src/lib/i18n/paraglide-options.js';

// Tests that mount a component in a DOM. All others render as the server does.
const MOUNTED = 'src/**/*.mounted.svelte.test.ts';

export default defineConfig({
  // #436 — Tailwind v4 via its own Vite plugin, mirroring gremion-ui. This
  // replaces the v3 postcss.config.js (`tailwindcss` + `autoprefixer`
  // entries): vite 8's rolldown-based CSS resolver mis-resolves the bare
  // `@import 'tailwindcss'` specifier through postcss-import, and v4 does its
  // own vendor prefixing via Lightning CSS, so neither postcss entry survives.
  // TASK-062 (TRD-412): Paraglide compiles src/lib/i18n/messages into
  // src/lib/i18n/paraglide (generated, gitignored) on dev, build and vitest.
  plugins: [paraglideVitePlugin(paraglideOptions), tailwindcss(), sveltekit()],
  ssr: {
    noExternal: ['@gremion/db']
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: [...configDefaults.exclude, MOUNTED],
        },
      },
      {
        extends: true,
        // Svelte's client build: without the browser condition `svelte` resolves
        // to its server build and mount() throws.
        resolve: { conditions: ['browser', 'development'] },
        test: { name: 'mounted', include: [MOUNTED], environment: 'jsdom' },
      },
    ],
  },
});
