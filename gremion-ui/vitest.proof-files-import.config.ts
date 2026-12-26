// TEMPORARY, never merged: the run of the files import proof against a real Nextcloud
// (.github/workflows/proof-files-import.yml). No other config collects tests/proof/**, and the specs are not
// named *.test.ts, so no normal test run sees them.
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vitest/config'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import paraglideOptions from './src/lib/i18n/paraglide-options.js'

export default defineConfig({
  plugins: [paraglideVitePlugin(paraglideOptions), sveltekit()],
  ssr: { noExternal: ['@gremion/db', '@gremion/ports', '@gremion/rights', '@gremion/storage', '@gremion/tenancy-core'] },
  test: {
    // PROOF_CUT is set by case 7 for the process it ends
    include: process.env.PROOF_CUT ? ['tests/proof/files-import-cut.proof.ts'] : ['tests/proof/files-import.proof.ts', 'tests/proof/files-folder.proof.ts'],
    setupFiles: ['tests/proof/files-import.setup.ts'],
    environment: 'node',
    pool: 'forks',
    // One case after the other: they share one Nextcloud.
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 300_000
  }
})
