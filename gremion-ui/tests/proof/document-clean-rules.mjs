// TEMPORARY, never merged: the proof has to be able to fail. One rule of the cleaner at a time is switched
// off in this scratch checkout, its cases run again, and each must turn red, in the package at least.
//
//   node tests/proof/document-clean-rules.mjs <folder for the results>   (run in gremion-ui)
//
// Each switch is a text replacement that must find its place exactly once, so none can do nothing.
// `--check` only looks for the places.
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CLEAN = 'src/lib/server/documents/odt-clean.ts'
const PACKAGE = 'src/lib/server/documents/odf-package.ts'

/** cases: run; red: cases that must have a finding starting with `in`. */
const RULES = [
  { name: 'comments', file: CLEAN, cases: [2, 3, 13], red: [2, 3, 13], in: 'package',
    from: "if (is(element, NS.office, 'annotation')) {", to: 'if (false as boolean) {' },
  { name: 'change block', file: CLEAN, cases: [4, 5, 13, 14, 15], red: [4, 5, 13, 14, 15], in: 'package',
    from: '      remove(block)\n', to: '' },
  { name: 'words between change marks', file: CLEAN, cases: [6], red: [6], in: 'package',
    from: 'if (change.deletion) this.openDeletions.add(id)', to: '' },
  { name: 'marks of insertions', file: CLEAN, cases: [7], red: [7], in: 'package',
    from: '      this.openDeletions.delete(id)\n    }\n    remove(element)', to: '      this.openDeletions.delete(id)\n    }\n    if (change.deletion) remove(element)' },
  { name: 'struck', file: CLEAN, cases: [8, 9, 13], red: [8, 9, 13], in: 'package',
    from: "return this.styles.isStruck(context.marks) ? 'struck' : null", to: 'return null' },
  { name: 'hidden', file: CLEAN, cases: [10, 13], red: [10, 13], in: 'package',
    from: "if (this.styles.isHidden(context.marks)) return 'hidden'", to: '' },
  { name: 'copies', file: CLEAN, cases: [11], red: [11], in: 'package',
    from: '    if (!this.lostWords) return\n', to: '    return\n' },
  { name: 'short list of entries', file: PACKAGE, cases: [12], red: [12], in: 'package',
    from: "name.startsWith('Pictures/') && !name.endsWith('/')", to: "!['mimetype', MANIFEST, ...XML_PARTS].includes(name) && !name.endsWith('/')" },
  // red only if the converter prints an empty field without the property; otherwise the unit test holds it
  { name: 'property fields to text', file: CLEAN, cases: [16], red: [], in: 'must-stay',
    from: 'else if (is(element, NS.text, PROPERTY_FIELDS) ||', to: 'else if (false as boolean ||' },
  { name: 'links', file: CLEAN, cases: [17], red: [17], in: 'package',
    from: 'if ((link || this.pieces > before) && this.isBare(element)) unwrap(element)', to: 'if (!link && this.pieces > before && this.isBare(element)) unwrap(element)' },
  // the run's "Red in" column says whether the converter also prints the value in HTML or PDF
  { name: 'cell values', file: CLEAN, cases: [21], red: [21], in: 'package',
    from: 'if (!out && this.losses === before) return', to: 'return' },
  // red only if the converter shows nothing for a variable that is no longer set; otherwise the unit test holds it
  { name: 'variable fields to text', file: CLEAN, cases: [22], red: [], in: 'must-stay',
    from: '          this.removeCopy(element)\n        } else unwrap(element)', to: '          this.removeCopy(element)\n        }' },
  // whether the converter prints a list to choose from stands in the notes of the main run
  { name: 'form fields', file: CLEAN, cases: [23], red: [23], in: 'package',
    from: "if (element.localName === 'fieldmark') return this.walkField(element, context)", to: '' },
]

const out = process.argv[2]
const lf = (text) => text.replaceAll('\r\n', '\n')

for (const rule of RULES) {
  const count = lf(readFileSync(rule.file, 'utf8')).split(rule.from).length - 1
  if (count !== 1) throw new Error(`${rule.name}: its place is found ${count} times in ${rule.file}`)
}
if (out === '--check') {
  console.log(`${RULES.length} switches found their place`)
  process.exit(0)
}

const table = ['| Rule switched off | Cases run | Red in | Verdict |', '| --- | --- | --- | --- |']
let failed = false
for (const [i, rule] of RULES.entries()) {
  const original = readFileSync(rule.file, 'utf8')
  const results = join(out, `rule-${i + 1}`)
  try {
    writeFileSync(rule.file, lf(original).replace(rule.from, rule.to))
    execFileSync('pnpm', ['exec', 'vitest', 'run', '--config', 'vitest.proof-document-clean.config.ts', '-t', `case (${rule.cases.join('|')})$`], {
      env: { ...process.env, PROOF_RULE: rule.name, PROOF_OUT: results },
      stdio: 'inherit',
    })
  } catch {
    // the run is expected to fail; what counts is what it found
  } finally {
    writeFileSync(rule.file, original)
  }
  let findings = {}
  try {
    findings = JSON.parse(readFileSync(join(results, 'findings.json'), 'utf8'))
  } catch {
    // no findings file: every case of this rule counts as not red
  }
  const missing = rule.red.filter((n) => !(findings[n] ?? []).some((f) => f.startsWith(rule.in)))
  const redIn = rule.cases.map((n) => `${n}: ${[...new Set((findings[n] ?? []).map((f) => f.split(/[ :]/)[0]))].join(', ') || 'nothing'}`)
  if (missing.length) failed = true
  table.push(`| ${rule.name} | ${rule.cases.join(', ')} | ${redIn.join('; ')} | ${missing.length ? `NOT RED: ${missing.join(', ')}` : 'ok'} |`)
}

console.log(table.join('\n'))
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${table.join('\n')}\n`)
process.exit(failed ? 1 : 0)
