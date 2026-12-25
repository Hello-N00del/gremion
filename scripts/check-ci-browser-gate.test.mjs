// How CI runs the browser tests (Vitest in Chromium and the Playwright smoke set), whether a red one
// turns the required check red, and whether what a failed test saw is kept with the run. Each of these
// fails silently: an upload of a folder nothing writes is only a warning, and a job the gate does not
// wait for does not change the verdict.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseWorkflow, yamlUnavailableReason } from './check-ci-verify-coverage.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n')
const jobs = () => {
  assert.equal(yamlUnavailableReason(), undefined, 'this suite needs the yaml package (pnpm install)')
  return parseWorkflow(read('.github/workflows/ci.yml')).jobs
}
const steps = (job) => job?.steps ?? []
const uploads = (job) => steps(job).filter((s) => String(s.uses ?? '').startsWith('actions/upload-artifact@'))
const gateNeeds = () => [jobs()['verify-gate'].needs].flat()
const stepIndex = (job, command) => steps(job).findIndex((s) => s['working-directory'] === 'gremion-ui' && String(s.run ?? '').trim() === command)

test('the Verify gate waits for the browser tests and for the end-to-end smoke', () => {
  for (const job of ['browser-test', 'e2e-smoke']) assert.ok(gateNeeds().includes(job), `verify-gate does not need ${job}`)
})

test("the gate's vacuity floor is the number of jobs it waits for", () => {
  const run = steps(jobs()['verify-gate']).map((s) => s.run ?? '').join('\n')
  const floor = /\[ "\$total" -lt (\d+) \]/.exec(run)
  assert.ok(floor, 'verify-gate has no floor on the number of jobs it waits for')
  assert.equal(Number(floor[1]), gateNeeds().length)
})

/** The browser projects of gremion-ui's Vitest config, in their order there. */
const browserProjects = () => [...read('gremion-ui/vite.config.ts').matchAll(/^\s*name: '(browser[^']*)',/gm)].map((m) => m[1])

test('browser-test installs Chromium and then runs each browser project of gremion-ui in a step of its own', () => {
  const job = jobs()['browser-test']
  assert.ok(job, 'ci.yml has no browser-test job')
  const install = stepIndex(job, 'pnpm exec playwright install --with-deps chromium')
  assert.ok(install >= 0, 'no step installs Chromium')
  // The module pages are laid over gremion-ui/src first: `pnpm exec` runs no pre-script.
  const overlay = stepIndex(job, 'pnpm run pretest:browser')
  assert.ok(overlay > install, 'no step runs `pnpm run pretest:browser` after the install')

  const projects = browserProjects()
  assert.ok(projects.length >= 3, `vite.config.ts names ${projects.length} browser projects`)
  projects.forEach((project, at) => {
    const run = stepIndex(job, `pnpm exec vitest run --project ${project}`)
    assert.ok(run > overlay, `no step runs the project ${project} after the overlay`)
    // A red project before it must not leave this one unrun.
    if (at > 0) assert.equal(steps(job)[run].if, '${{ !cancelled() }}', `the step of ${project} is skipped after a failure`)
  })

  // `pnpm test:browser` runs the same projects.
  const script = JSON.parse(read('gremion-ui/package.json')).scripts['test:browser']
  assert.equal(script, projects.map((project) => `vitest run --project ${project}`).join(' && '))
})

test('a failed Vitest browser test leaves its screenshot with the run', () => {
  const config = read('gremion-ui/vite.config.ts')
  // Vitest writes <attachmentsDir>/failure-screenshots/<spec file>/<test>.png. Its default folder is
  // hidden, and upload-artifact leaves hidden files out.
  const dir = /^\s*attachmentsDir:\s*'([^']+)'/m.exec(config)?.[1]
  assert.ok(dir, 'vite.config.ts sets no attachmentsDir')
  assert.ok(config.indexOf('attachmentsDir:') < config.indexOf('projects:'), 'attachmentsDir belongs to the top-level test block: projects take that value')
  assert.ok(dir.split('/').every((part) => !part.startsWith('.')), `attachmentsDir ${dir} is hidden`)
  assert.equal(config.match(/screenshotFailures: Boolean\(process\.env\.CI\)/g)?.length, browserProjects().length, 'every browser project takes screenshots in CI')

  const [upload, ...rest] = uploads(jobs()['browser-test'])
  assert.ok(upload && rest.length === 0, 'browser-test uploads exactly one artifact')
  assert.equal(upload.if, '${{ failure() }}')
  assert.ok(`gremion-ui/${dir}/`.startsWith(upload.with.path), `the upload path ${upload.with.path} does not hold ${dir}`)
})

test('a failed end-to-end smoke test leaves its trace and screenshot with the run', () => {
  const config = read('gremion-ui/playwright.config.ts')
  assert.doesNotMatch(config, /outputDir/, 'the upload below names the default folder, test-results')
  assert.match(config, /trace: 'retain-on-failure'/)
  assert.match(config, /screenshot: 'only-on-failure'/)

  const job = jobs()['e2e-smoke']
  const smoke = steps(job).find((s) => String(s.run ?? '').includes("playwright test --grep '@smoke'"))
  assert.equal(smoke?.id, 'smoke')
  const [upload, ...rest] = uploads(job)
  assert.ok(upload && rest.length === 0, 'e2e-smoke uploads exactly one artifact')
  assert.equal(upload.if, "${{ failure() && steps.smoke.outcome == 'failure' }}")
  assert.equal(upload.with.path, 'gremion-ui/test-results/')
})

test('the two browser artifacts have names of their own, outside the verify records', () => {
  const names = ['browser-test', 'e2e-smoke'].flatMap((id) => uploads(jobs()[id]).map((s) => s.with?.name))
  assert.equal(names.length, 2)
  assert.equal(new Set(names).size, 2)
  for (const name of names) assert.ok(!name.startsWith('record-'), `${name} would be downloaded as a verify record`)
})
