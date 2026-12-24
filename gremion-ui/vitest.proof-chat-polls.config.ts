// TEMPORARY, never merged: the run of the chat polls proof against a real chat server
// (.github/workflows/proof-chat-polls.yml). No other config collects tests/proof/**, and the spec is not
// named *.test.ts, so no normal test run sees it.
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vitest/config'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import paraglideOptions from './src/lib/i18n/paraglide-options.js'

export default defineConfig({
  plugins: [paraglideVitePlugin(paraglideOptions), sveltekit()],
  ssr: { noExternal: ['@gremion/db', '@gremion/ports', '@gremion/rights', '@gremion/storage', '@gremion/tenancy-core'] },
  test: {
    include: ['tests/proof/chat-polls.proof.ts'],
    environment: 'node',
    // One file, one case after the other: the cases share two chat servers.
    fileParallelism: false,
    testTimeout: 240_000,
    hookTimeout: 240_000
  }
})
