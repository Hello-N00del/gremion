import { sveltekit } from '@sveltejs/kit/vite'
import { configDefaults, defineConfig } from 'vitest/config'

const HYDRATE_TESTS = 'src/**/*.hydrate.test.ts'

export default defineConfig({
  plugins: [sveltekit()],
  test: {
    // passWithNoTests is deliberately NOT set: zero collected tests fail.
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          include: ['src/**/*.test.ts', 'codemap/**/*.test.mjs'],
          exclude: [...configDefaults.exclude, HYDRATE_TESTS],
          environment: 'node',
        },
      },
      {
        extends: true,
        // Svelte's client build: without the browser condition `svelte` resolves to its server build,
        // where hydrate() throws.
        resolve: { conditions: ['browser'] },
        // these files name their environment (jsdom) in their own first line
        test: { name: 'hydrate', include: [HYDRATE_TESTS] },
      },
    ],
  },
})
