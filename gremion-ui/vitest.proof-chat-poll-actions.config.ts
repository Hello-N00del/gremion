// TEMPORARY, never merged: the run of the date poll proof against a real chat server and a real database
// (.github/workflows/proof-chat-polls.yml). No other config collects tests/proof/**, and the spec is not
// named *.test.ts, so no normal test run sees it.
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vitest/config'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import paraglideOptions from './src/lib/i18n/paraglide-options.js'
import { assertNonProductionDbUrl } from './tests/integration/assert-safe-test-db-url'

// The spec empties a table. Refused, as for the integration suite, unless the database is a test database.
assertNonProductionDbUrl(process.env.DATABASE_URL ?? '', 'DATABASE_URL')

export default defineConfig({
  plugins: [paraglideVitePlugin(paraglideOptions), sveltekit()],
  ssr: { noExternal: ['@gremion/db', '@gremion/ports', '@gremion/rights', '@gremion/storage', '@gremion/tenancy-core'] },
  test: {
    include: ['tests/proof/chat-poll-actions.proof.ts'],
    environment: 'node',
    // One file, one case after the other: the cases share a chat server and a database.
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000
  }
})
