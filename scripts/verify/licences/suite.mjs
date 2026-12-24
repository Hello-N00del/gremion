// The dependency licence check (public issue 224): every package the root
// pnpm-lock.yaml names must carry a licence that fits this project, which is
// AGPL-3.0. It works offline and reads each licence from the installed
// package.json under node_modules/.pnpm.
//
// policy.json beside this file is the reviewed data:
//   allowed       SPDX ids
//   notInstalled  recorded licences of platform and wasm packages that a given
//                 machine never installs; used only when the package is absent
//                 and every lockfile snapshot of it is optional. An absent
//                 package's version must be in the record's `versions`, unless
//                 a package of the record is installed here at that version and
//                 so compared with it. A record therefore needs `versions` where
//                 a supported platform installs no package of it. A record that
//                 lists versions holds for those only, on every machine
//   exceptions    name, exact declared string (or null), reason, date; with
//                 null, or with text that is no SPDX expression, also the exact
//                 version: what such a statement means can change with a release
//                 while the statement stays the same. `UNLICENSED` is such
//                 text. There is no list of SPDX ids here, so any other single
//                 word (`Proprietary`, say) is read as an id: a reviewer gives
//                 its exception a version by hand
// A name may end in `*`. Whatever is not shown to be allowed is refused, and so
// is a package from a git, tarball or file source, which is not read.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const POLICY_PATH = path.join(import.meta.dirname, 'policy.json')
const WHERE = 'scripts/verify/licences/policy.json'
const PUNCTUATION = new Set(['(', ')', 'AND', 'OR', 'WITH'])

/** true / false for a well-formed SPDX expression, null for any other text.
 * An id is taken by its shape, so a word that is no licence gives false.
 * A `WITH` term is never satisfied on its own; an `OR` beside it may be. */
function satisfies(expression, allowed) {
  const tokens = expression.match(/[()]|[^\s()]+/g) ?? []
  let i = 0
  const isId = (t) => t !== undefined && !PUNCTUATION.has(t) && /^[A-Za-z0-9.+-]+$/.test(t)
  const both = (a, b, combine) => (a === null || b === null ? null : combine(a, b))
  const term = () => {
    const token = tokens[i++]
    if (token === '(') {
      const inner = either()
      return tokens[i++] === ')' ? inner : null
    }
    if (!isId(token)) return null
    if (tokens[i] !== 'WITH') return allowed.has(token)
    i++
    return isId(tokens[i++]) ? false : null
  }
  const all = () => {
    let value = term()
    while (tokens[i] === 'AND') {
      i++
      value = both(value, term(), (a, b) => a && b)
    }
    return value
  }
  const either = () => {
    let value = all()
    while (tokens[i] === 'OR') {
      i++
      value = both(value, all(), (a, b) => a || b)
    }
    return value
  }
  const value = either()
  return i === tokens.length ? value : null
}

const CONFLICT = 'license and licenses differ: '

/** What one licence field states, as one string; null when it states nothing.
 * The legacy array form does not say whether it means a choice, so every entry
 * must be allowed. */
function statedBy(value) {
  if (value === undefined || value === null) return null
  const ids = (Array.isArray(value) ? value : [value]).map((v) => (typeof v === 'string' ? v : v?.type))
  if (ids.some((v) => typeof v !== 'string')) return JSON.stringify(value)
  if (ids.every((v) => v.trim() === '')) return null
  return ids.length === 1 ? ids[0] : `(${ids.join(') AND (')})`
}

/** The licence a package.json states; null when it states none. When `license`
 * and the legacy `licenses` both state something and differ, the result names
 * the conflict, which is no SPDX expression and so is refused. */
function declaredLicence(manifest) {
  const license = statedBy(manifest.license)
  const licenses = statedBy(manifest.licenses)
  if (license !== null && licenses !== null && license !== licenses) return `${CONFLICT}${license} / ${licenses}`
  return (manifest.license ?? null) === null ? licenses : license
}

const show = (licence) => (licence === null ? 'none stated' : JSON.stringify(licence))

const subdirectories = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : []

/** name@version -> the licences its installed copies state. In the pnpm store a
 * package is the real directory; its dependencies beside it are links. */
function installedLicences(root) {
  const store = path.join(root, 'node_modules', '.pnpm')
  const found = new Map()
  const read = (dir) => {
    const file = path.join(dir, 'package.json')
    if (!existsSync(file)) return
    let manifest
    try {
      manifest = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    } catch (err) {
      throw new Error(`${file}: ${err.message}`, { cause: err })
    }
    const key = `${manifest.name}@${manifest.version}`
    found.set(key, (found.get(key) ?? new Set()).add(declaredLicence(manifest)))
  }
  for (const entry of subdirectories(store)) {
    if (entry === 'node_modules') continue
    const modules = path.join(store, entry, 'node_modules')
    for (const name of subdirectories(modules)) {
      if (name.startsWith('@')) {
        for (const scoped of subdirectories(path.join(modules, name))) read(path.join(modules, name, scoped))
      } else if (!name.startsWith('.')) {
        read(path.join(modules, name))
      }
    }
  }
  return found
}

const isText = (v) => typeof v === 'string' && v.trim() !== ''
const isPattern = (v) => isText(v) && !v.slice(0, -1).includes('*')
const covers = (pattern, name) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern)

/** Splits the policy into the entries that may be used and what is wrong with the rest. */
function readPolicy(policy) {
  if (!Array.isArray(policy?.allowed) || policy.allowed.length === 0 || !Array.isArray(policy.notInstalled) || !Array.isArray(policy.exceptions)) {
    throw new Error(`${WHERE} needs a non-empty "allowed" list and the "notInstalled" and "exceptions" lists`)
  }
  const problems = []
  const usable = (list, label, faults) =>
    list.filter((entry) => {
      const fault = faults(entry)
      if (fault) problems.push(`${WHERE}: ${label} entry ${JSON.stringify(entry?.name)} ${fault}`)
      return !fault
    })
  const notInstalled = usable(policy.notInstalled, 'notInstalled', (e) => {
    if (!isPattern(e?.name)) return 'needs a name, with "*" at the end only'
    if (e.licence !== null && !isText(e.licence)) return 'needs a "licence" (a string, or null for none stated)'
    if (e.versions !== undefined && !(Array.isArray(e.versions) && e.versions.length > 0 && e.versions.every(isText))) {
      return 'needs "versions" to be a list of version strings, if it has one'
    }
    return null
  })
  const exceptions = usable(policy.exceptions, 'exceptions', (e) => {
    if (!isPattern(e?.name)) return 'needs a name, with "*" at the end only'
    if (e.declared !== null && !isText(e.declared)) return 'needs "declared" (the exact string, or null for none stated)'
    if (!isText(e.reason)) return 'needs a reason'
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date ?? '')) return 'needs the date of the review (YYYY-MM-DD)'
    // UNLICENSED has the shape of an id; npm defines it as "no licence granted".
    const isExpression = e.declared !== null && !e.declared.includes('UNLICENSED') && satisfies(e.declared, new Set()) !== null
    if (!isExpression && !isText(e.version)) {
      return `${e.declared === null ? 'declares none stated' : 'declares text that is no SPDX expression'}, so it needs an exact "version"`
    }
    return null
  })
  return { allowed: new Set(policy.allowed), notInstalled, exceptions, problems }
}

/** Every reason to refuse one lockfile package; none means it is allowed. */
function refusals({ key, name, version, copies, optional }, { allowed, notInstalled, exceptions }, packages) {
  // Only a registry package has a plain version in its key, and only that can be
  // matched with an installed copy: an install would not change the answer.
  if (!copies && key.includes(':')) return ['comes from a git, tarball or file source, which this check does not read: depend on a version from the registry']
  const family = notInstalled.filter((r) => covers(r.name, name))
  const records = family.filter((r) => r.versions?.includes(version) ?? true)
  const readIt = `read its licence (pnpm view ${name}@${version} license), then`
  if (records.length < 1 && family.length > 0) {
    const reviewed = family.flatMap((r) => r.versions).join(', ')
    return [`its notInstalled entry is reviewed for version ${reviewed}, not ${version}: ${readIt} add the version to "versions"`]
  }
  const named = exceptions.filter((e) => covers(e.name, name))
  const excepted = named.filter((e) => e.version === undefined || e.version === version)
  if (new Set(records.map((r) => r.licence)).size > 1) return ['two notInstalled entries with different licences match it']
  if (new Set(excepted.map((e) => e.declared)).size > 1) return ['two exceptions with different declared values match it']
  const [record] = records

  let stated
  if (copies) {
    stated = [...copies]
    const differs = record ? stated.find((licence) => licence !== record.licence) : undefined
    if (differs !== undefined) return [`declares ${show(differs)}, but its notInstalled entry records ${show(record.licence)}`]
  } else if (!optional) {
    return ['is not installed and is not optional in the lockfile: run pnpm install']
  } else if (!record) {
    return ['is not installed here and has no record: add its licence to notInstalled']
  } else if (
    !records.some((r) => r.versions) &&
    !packages.some((p) => p.copies && p.version === version && records.some((r) => covers(r.name, p.name)))
  ) {
    return [`is not installed here, nor is another package of its notInstalled entry at ${version}: ${readIt} add "versions": ["${version}"] to the entry`]
  } else {
    stated = [record.licence]
  }

  return stated.flatMap((licence) => {
    if (licence !== null && satisfies(licence, allowed) === true) return []
    if (excepted.some((e) => e.declared === licence)) return []
    const older = named.filter((e) => e.declared === licence && e.version !== undefined).map((e) => e.version)
    if (older.length > 0) {
      const said = licence === null ? 'states no licence' : `declares ${show(licence)}`
      return [`${said}, and the exception is for version ${older.join(', ')}: read the licence of the new version and update the entry`]
    }
    if (licence?.startsWith(CONFLICT)) return [licence]
    return [`licence ${show(licence)} is not on the allowed list`]
  })
}

/** Entries no lockfile package needs any more. Judged on the lockfile alone, so
 * the answer is the same on every platform. */
function staleEntries(packages, { notInstalled, exceptions }) {
  const has = (entry, version) => packages.some((p) => covers(entry.name, p.name) && (version === undefined || version === p.version))
  // "Matches nothing" is said of the name alone: after a version moved, the
  // entry is still needed and only its version is out of date.
  const gone = (label, entry) => `${WHERE}: ${label} entry "${entry.name}" matches no lockfile package: remove it`
  const lacks = 'which the lockfile does not have'
  const records = notInstalled.flatMap((entry) => {
    if (!has(entry)) return [gone('notInstalled', entry)]
    return (entry.versions ?? [])
      .filter((v) => !has(entry, v))
      .map((v) => `${WHERE}: notInstalled entry "${entry.name}" lists version ${v}, ${lacks}: replace or remove it`)
  })
  const unusedExceptions = exceptions.flatMap((entry) => {
    if (!has(entry)) return [gone('exceptions', entry)]
    if (has(entry, entry.version)) return []
    return [`${WHERE}: exceptions entry "${entry.name}" is for version ${entry.version}, ${lacks}: update or remove it`]
  })
  return [...records, ...unusedExceptions]
}

function judge(root, policy, loadYaml) {
  const rules = readPolicy(policy)
  const lock = loadYaml().parse(readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'))
  if (!String(lock?.lockfileVersion).startsWith('9.')) {
    throw new Error(`pnpm-lock.yaml has lockfileVersion ${lock?.lockfileVersion}; this check reads version 9`)
  }

  // A snapshot key is the package key, followed by its peers in parentheses.
  const snapshots = new Map()
  for (const [key, value] of Object.entries(lock.snapshots ?? {})) {
    const base = key.split('(')[0]
    snapshots.set(base, [...(snapshots.get(base) ?? []), value])
  }
  const installed = installedLicences(root)
  const packages = Object.keys(lock.packages ?? {}).map((key) => {
    const at = key.lastIndexOf('@')
    const own = snapshots.get(key) ?? []
    return {
      key,
      name: key.slice(0, at),
      version: key.slice(at + 1),
      copies: installed.get(key),
      optional: own.length > 0 && own.every((s) => s?.optional === true),
    }
  })

  const refused = packages.map((p) => ({ key: p.key, why: refusals(p, rules, packages) })).filter((r) => r.why.length > 0)
  const problems = [...rules.problems]
  if (packages.length > 0) {
    problems.push(...staleEntries(packages, rules))
    if (!packages.some((p) => p.copies)) problems.push('no lockfile package is installed under node_modules/.pnpm: run pnpm install')
  }

  const failed = refused.length + problems.length
  const lines = [...problems, ...refused.map((r) => `${r.key}: ${r.why.join('; ')}`)]
  if (refused.length > 0) {
    lines.push(`Replace the dependency, or have the package reviewed and add an entry to ${WHERE}.`)
  }
  return {
    toolMissing: null,
    unparseable: false,
    collected: packages.length,
    passed: packages.length - refused.length,
    failed,
    skipped: 0,
    detail: lines.join('\n'),
  }
}

/**
 * The `licences` verify suite. Synchronous, as runAll() requires.
 * `yaml` is loaded here and not imported at the top: verify.mjs imports this
 * file, and must still load from a copy of scripts/verify alone.
 */
export function runLicencesSuite({ root, policy, policyPath = POLICY_PATH, loadYaml = () => createRequire(import.meta.url)('yaml') }) {
  try {
    let rules = policy
    if (rules === undefined) {
      try {
        rules = JSON.parse(readFileSync(policyPath, 'utf8'))
      } catch (err) {
        throw new Error(`${policyPath}: ${err.message}`, { cause: err })
      }
    }
    return judge(root, rules, loadYaml)
  } catch (err) {
    return { toolMissing: null, unparseable: true, collected: 0, passed: 0, failed: 0, skipped: 0, detail: `licences: ${err.message}` }
  }
}
