// TEMPORARY, never merged: asserts what the files import proof collected. A green exit does not say how many
// cases ran.
//
//   node files-import-count.mjs <vitest JSON report> <expected number of cases>
//
// Writes one line per case to GITHUB_STEP_SUMMARY when set. Exit 1 when the report cannot be read, the
// number of cases differs, or a case was skipped, todo or failed.
import { appendFileSync, readFileSync } from 'node:fs'

const [report, expectedText] = process.argv.slice(2)
const expected = Number(expectedText)

let parsed
try {
  parsed = JSON.parse(readFileSync(report, 'utf8'))
} catch (err) {
  console.error(`FAIL no readable report (${err.code ?? err.name})`)
  process.exit(1)
}

const cases = parsed.testResults.flatMap((file) => file.assertionResults)
const firstLine = (c) => (c.failureMessages?.[0] ?? '').split('\n')[0].replaceAll('|', '/').slice(0, 200)
const table = ['| Case | Outcome | First line of the failure |', '| --- | --- | --- |']
for (const c of cases) table.push(`| ${c.fullName.replaceAll('|', '/')} | ${c.status} | ${firstLine(c)} |`)
console.log(table.join('\n'))
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${table.join('\n')}\n`)

const problems = []
for (const file of parsed.testResults) {
  if (file.assertionResults.length === 0) problems.push(`a file collected no case: ${file.message.split('\n')[0]}`)
}
if (!(expected > 0)) problems.push(`no expected number of cases given: ${expectedText}`)
if (cases.length !== expected) problems.push(`${cases.length} cases collected, ${expected} expected`)
for (const status of ['failed', 'pending', 'skipped', 'todo', 'disabled']) {
  const n = cases.filter((c) => c.status === status).length
  if (n > 0) problems.push(`${n} case(s) ${status}`)
}
console.log(`cases=${cases.length} passed=${cases.filter((c) => c.status === 'passed').length} expected=${expected}`)
for (const p of problems) console.error(`FAIL ${p}`)
process.exit(problems.length > 0 ? 1 : 0)
