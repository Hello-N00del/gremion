// TEMPORARY, never merged: the run of the chat bot proof against a real chat server
// (.github/workflows/proof-bot-limit.yml). No other config collects tests/proof/**, and the spec is not named
// *.test.ts, so no normal test run sees it.
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vitest/config'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import paraglideOptions from './src/lib/i18n/paraglide-options.js'

export default defineConfig({
  plugins: [paraglideVitePlugin(paraglideOptions), sveltekit()],
  ssr: { noExternal: ['@gremion/db', '@gremion/ports', '@gremion/rights', '@gremion/storage', '@gremion/tenancy-core'] },
  test: {
    include: ['tests/proof/bot-limit.proof.ts'],
    environment: 'node',
    // One case after the other: they share one chat server.
    fileParallelism: false,
    testTimeout: 240_000,
    hookTimeout: 240_000
  }
})
