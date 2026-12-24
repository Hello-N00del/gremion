// The integration parts for the database suites outside the web app. suites/integration.mjs adds them to
// INTEGRATION_PARTS, so they run as `verify --only integration:<part>`; CI runs them in
// verify-integration-modules.
//
// combine-records.mjs reads the part names through this file in a job that installs nothing: keep the
// static imports to node: built-ins and scripts/verify/lib.
import path from 'node:path'
import { judgeDbSuite, specFilesUnder } from '../lib/db-suite.mjs'
import { toolAvailable } from '../lib/proc.mjs'
import { REPO_ROOT, runVitestJson } from '../lib/vitest.mjs'

// ── the kernel API's own database suite ──────────────────────────────────────

const KERNEL_API_TEST_DIR = 'services/kernel-api/test'
// What services/kernel-api/vitest.integration.config.ts excludes: the live proof needs a broker (proof.sh),
// and the other two folders are the authorisation suite (part kernel-authz-db).
const KERNEL_API_EXCLUDED = [`${KERNEL_API_TEST_DIR}/bodies/live.int.test.ts`, `${KERNEL_API_TEST_DIR}/authz/`, `${KERNEL_API_TEST_DIR}/isolation/body/`]

/**
 * The sum of the `integration` block of services/kernel-api/test/suite-size.test.ts; dropping a case means
 * lowering it here, in review.
 */
export const KERNEL_API_DB_MIN_TESTS = 66

/** The repo-relative spec files of the kernel API's integration suite, as they stand on disk. */
export function kernelApiDbSpecFiles(root) {
  return specFilesUnder(root, KERNEL_API_TEST_DIR, '.int.test.ts').filter((f) => !KERNEL_API_EXCLUDED.some((x) => f === x || (x.endsWith('/') && f.startsWith(x))))
}

/**
 * @param {Parameters<typeof judgeDbSuite>[0]} part a runVitestJson part
 * @param {{files: string[]}} expected the spec files on disk
 */
export function judgeKernelApiDb(part, { files }) {
  return judgeDbSuite(part, { files, where: KERNEL_API_TEST_DIR, suite: 'kernel API integration', floor: KERNEL_API_DB_MIN_TESTS })
}

/**
 * `pnpm run test:integration` in services/kernel-api. The harness (test/harness/stack.mjs) starts one
 * scratch PostgreSQL 18 and a PgBouncer by explicit name, runs vitest with the arguments it was given and
 * removes both. Two spec files start a Keycloak container of their own.
 */
export function kernelApiDbPart({ root, runVitest = runVitestJson, hasTool = toolAvailable }) {
  const label = 'kernel-api integration (test:integration)'
  if (!hasTool('docker')) return { label, toolMissing: 'docker' }
  const cwd = path.join(root, 'services', 'kernel-api')
  return judgeKernelApiDb(runVitest({ label, cwd, cmd: 'pnpm', args: ['run', 'test:integration'], root }), { files: kernelApiDbSpecFiles(root) })
}

export const MODULE_INTEGRATION_PARTS = {
  'kernel-api': (root = REPO_ROOT) => kernelApiDbPart({ root }),
}
