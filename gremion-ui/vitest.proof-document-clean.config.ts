// TEMPORARY, never merged: the run of the proof of the document copy against a real Collabora
// (.github/workflows/proof-document-clean.yml). No other config collects tests/proof/**, and the spec is not
// named *.test.ts, so no normal test run sees it.
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vitest/config'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import paraglideOptions from './src/lib/i18n/paraglide-options.js'

export default defineConfig({
  plugins: [paraglideVitePlugin(paraglideOptions), sveltekit()],
  test: {
    include: ['tests/proof/document-clean.proof.ts'],
    environment: 'node',
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 180_000
  }
})
