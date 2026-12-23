#!/usr/bin/env node
// Issue 225: `make lint-unused`, a RATCHET over unused files, exports and
// dependencies. It runs the installed knip (entry points in knip.config.ts) and
// compares what it finds with scripts/unused-baseline.json. A finding outside
// the baseline fails, and so does a baseline entry that no longer occurs, so the
// list can only shrink. Entries carry kind, file and name, never a line number.
//
// This file is also the knip reporter (the default export): knip's own JSON
// reporter does not carry the number of files scanned, which the check needs to
// tell "nothing unused" from "nothing looked at".
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.join(import.meta.dirname, '..')
const KNIP = path.join(REPO_ROOT, 'node_modules', 'knip', 'bin', 'knip.js')
const BASELINE = path.join('scripts', 'unused-baseline.json')
const KINDS = 'files,dependencies,exports,types,enumMembers,namespaceMembers'
const MARKER = 'check-unused-report'
const LOWER = 'node scripts/check-unused.mjs --lower-baseline'

const posix = (file) => file.replaceAll('\\', '/')
const key = (f) => [f.kind, posix(f.file), f.name].join('\0')
const byKey = (a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)
const entry = (f) => ({ kind: f.kind, file: posix(f.file), name: f.name })
const listed = (findings) => findings.map((f) => `  ${f.kind}  ${f.file}: ${f.name}`).join('\n')

/** knip reporter: one line of JSON with the findings and the number of files knip analysed. */
export default function report({ issues, counters, report: reported, cwd, write }) {
  const findings = []
  for (const [kind, byFile] of Object.entries(issues)) {
    if (!reported[kind]) continue
    for (const bySymbol of Object.values(byFile)) {
      for (const issue of Object.values(bySymbol)) {
        const file = posix(path.relative(cwd, issue.filePath))
        // An enum or namespace member is named with its owner. For an export the parent is the name an
        // importing file chose, so it is left out.
        const owner = kind.endsWith('Members') && issue.parentSymbol ? `${issue.parentSymbol}.` : ''
        findings.push({ kind, file, name: kind === 'files' ? file : `${owner}${issue.symbol}` })
      }
    }
  }
  write(JSON.stringify({ marker: MARKER, scanned: counters.total, findings }))
}

export function judge({ findings, baseline, scanned }) {
  if (!Number.isInteger(scanned) || scanned <= 0) {
    return { ok: false, message: `lint-unused: scanned ${scanned === 0 ? '0 files' : 'an unknown number of files'}, so nothing was checked` }
  }
  const found = new Map(findings.map((f) => [key(f), entry(f)]))
  const known = new Map(baseline.map((f) => [key(f), entry(f)]))
  const added = [...found].filter(([k]) => !known.has(k)).map(([, f]) => f).toSorted(byKey)
  const stale = [...known].filter(([k]) => !found.has(k)).map(([, f]) => f).toSorted(byKey)
  const summary = `lint-unused: scanned ${scanned} files, ${found.size} findings, ${known.size} in the baseline`
  const parts = [summary]
  if (added.length) {
    parts.push(`${added.length} not in the baseline. Remove the unused code or dependency, or, if something outside the module graph calls it, list it in knip.config.ts:`, listed(added))
  }
  if (stale.length) {
    parts.push(`${stale.length} baseline entries no longer occur. Lower the baseline with: ${LOWER}`, listed(stale))
  }
  return { ok: added.length === 0 && stale.length === 0, message: parts.join('\n') }
}

const run = (args, options) =>
  new Promise((resolve) => {
    execFile(process.execPath, args, options, (error, stdout, stderr) => {
      resolve({ status: error ? error.code : 0, failure: error?.message, stdout, stderr })
    })
  })

/** The findings and file count of one knip run in `root`; throws when there is no report. */
async function scan(root, bin) {
  const args = [bin, '--reporter', posix(import.meta.filename), '--include', KINDS, '--no-progress']
  const res = await run(args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 110_000 })
  const line = res.stdout.split('\n').find((l) => l.startsWith(`{"marker":"${MARKER}"`))
  // Exit 0 is clean and 1 is findings. Anything else, a configuration file that failed to load
  // included, means the report does not cover the tree.
  if (![0, 1].includes(res.status) || !line) {
    const why = `${res.stderr}${res.stdout}`.slice(-1500) || res.failure
    throw new Error(`lint-unused: knip did not run or printed no report (exit ${res.status}): ${why}`)
  }
  const { findings, scanned } = JSON.parse(line)
  const unique = new Map(findings.map((f) => [key(f), entry(f)]))
  return { findings: [...unique.values()].toSorted(byKey), scanned }
}

const readBaseline = (root) => {
  const { findings } = JSON.parse(readFileSync(path.join(root, BASELINE), 'utf8'))
  if (!Array.isArray(findings)) throw new Error(`lint-unused: ${posix(BASELINE)} has no findings array`)
  return findings
}

export async function checkUnused({ root = REPO_ROOT, bin = KNIP } = {}) {
  try {
    const { findings, scanned } = await scan(root, bin)
    return { ...judge({ findings, baseline: readBaseline(root), scanned }), findings, scanned }
  } catch (err) {
    return { ok: false, message: err.message, findings: [] }
  }
}

/** Drops the baseline entries that no longer occur. It never adds one. */
async function lowerBaseline(root) {
  const { findings, scanned } = await checkUnused({ root })
  // A run that looked at nothing would report every entry as gone.
  if (!scanned) return
  const found = new Set(findings.map(key))
  const kept = readBaseline(root).filter((f) => found.has(key(f))).map(entry).toSorted(byKey)
  writeFileSync(path.join(root, BASELINE), `${JSON.stringify({ findings: kept }, null, 2)}\n`)
}

async function main(argv) {
  const at = argv.indexOf('--root')
  const root = at === -1 ? REPO_ROOT : path.resolve(argv[at + 1])
  if (argv.includes('--lower-baseline')) await lowerBaseline(root)
  const verdict = await checkUnused({ root })
  console.log(verdict.message)
  if (!verdict.ok) process.exit(1)
  console.log('  unused code: OK')
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) await main(process.argv.slice(2))
