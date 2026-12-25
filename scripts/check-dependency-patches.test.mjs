#!/usr/bin/env node
// node --test suite for the patched dependencies (patches/, `patchedDependencies` in pnpm-workspace.yaml).
//
// A patch is part of what an install produces, so every place that installs needs the patch files:
//   * every Dockerfile that runs `pnpm install` copies patches/ in that stage, above the install, and the
//     ignore file of its build context lets the folder through;
//   * every entry names one exact version and has its file, every file has its entry;
//   * the lock file records every installed copy of a patched package as patched;
//   * the postgres patch changes each of the three builds the package ships, all three alike;
//   * `pnpm deploy` stops on a patch the deployed package does not use, so a Dockerfile lets that through
//     on its deploy line when no patched package is in that package's production closure, and nowhere else.
//
// Run:  node --test scripts/check-dependency-patches.test.mjs
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { findDockerfiles, firstInstall, KERNEL_ROOT, loadWorkspace } from './check-dockerfile-workspace-closure.mjs'

const byName = (a, b) => a.localeCompare(b)
const read = (rel) => readFileSync(join(KERNEL_ROOT, rel), 'utf8')
const workspace = parse(read('pnpm-workspace.yaml'))
const lock = parse(read('pnpm-lock.yaml'))
const patches = Object.entries(workspace.patchedDependencies ?? {})

/** True when the install stage of this Dockerfile has the patch files before its first `pnpm install`. */
function copiesPatches(text) {
  const install = firstInstall(text)
  const stage = text.split('\n').slice(install.stageStart, install.line - 1)
  return stage.some((line) => /^\s*COPY\s+(?:patches\/?\s+\.\/patches\/?|\.\s+\.\/?)\s*$/.test(line))
}

// One .dockerignore glob: `**/` is any folders or none, `*` and `?` stay inside one name.
const globRe = (glob) =>
  new RegExp(
    `^${glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (t) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[t] ?? `\\${t}`)}$`,
  )

/** True when `file` is in the build context under these ignore rules (the last matching rule wins). */
function inContext(ignoreText, file) {
  const parts = file.split('/')
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join('/'))
  let included = true
  for (const rule of ignoreText.split(/\r?\n/).map((l) => l.trim())) {
    if (!rule || rule.startsWith('#')) continue
    const negated = rule.startsWith('!')
    const re = globRe(rule.replace(/^!/, '').replace(/^\/|\/$/g, ''))
    if (paths.some((p) => re.test(p))) included = negated
  }
  return included
}

const ALLOW_UNUSED = '--config.allowUnusedPatches=true'
// any spelling of the setting, so that none gets past the lines that must stay strict
const NAMES_ALLOW_UNUSED = /allow[-_]?unused[-_]?patches/i

/** True when the production dependencies of the workspace package in `dir` reach one of `names`, links followed. */
function productionReaches(tree, dir, names) {
  const seen = new Set()
  const visit = (node, from) =>
    Object.entries({ ...node.dependencies, ...node.optionalDependencies }).some(([name, value]) => {
      const version = typeof value === 'string' ? value : value.version
      const linked = version.startsWith('link:')
      // a snapshot is keyed name@version; under an npm: alias the version already is the whole key
      const key = linked
        ? posix.join(from, version.slice('link:'.length))
        : tree.snapshots[`${name}@${version}`]
          ? `${name}@${version}`
          : version
      if (!linked && names.some((n) => key.startsWith(`${n}@`))) return true
      if (seen.has(key)) return false
      seen.add(key)
      return linked ? visit(tree.importers[key], key) : visit(tree.snapshots[key], '.')
    })
  return visit(tree.importers[dir], dir)
}

const installing = findDockerfiles(KERNEL_ROOT).filter((f) => firstInstall(read(f)))

test('the check sees the Dockerfiles that install and at least one patch', () => {
  assert.ok(installing.length >= 10, `only ${installing.length} Dockerfile(s) with a pnpm install found`)
  assert.ok(patches.length >= 1, 'pnpm-workspace.yaml names no patched dependency')
})

test('every Dockerfile that runs pnpm install copies patches/ before it does', () => {
  assert.deepEqual(installing.filter((f) => !copiesPatches(read(f))), [])
})

test('the copy is only counted in the stage of the install and above it', () => {
  const copy = 'COPY patches ./patches/\n'
  assert.equal(copiesPatches(`FROM a\n${copy}RUN pnpm install\n`), true)
  assert.equal(copiesPatches(`FROM a\nRUN pnpm install\n${copy}`), false)
  assert.equal(copiesPatches(`FROM a\n${copy}FROM b\nRUN pnpm install\n`), false)
})

test('the ignore file of each of those build contexts lets the patch files through', () => {
  const hidden = []
  for (const f of installing) {
    const own = `${f}.dockerignore`
    const ignore = read(existsSync(join(KERNEL_ROOT, own)) ? own : '.dockerignore')
    for (const [, file] of patches) if (!inContext(ignore, file)) hidden.push(`${f}: ${file}`)
  }
  assert.deepEqual(hidden, [])
})

test('every entry names one exact version and has its file, and every file has its entry', () => {
  for (const [key, file] of patches) {
    assert.match(key, /^(@[^@/]+\/)?[^@/]+@\d+\.\d+\.\d+(-[\w.]+)?$/, `${key} is not one exact version`)
    assert.ok(existsSync(join(KERNEL_ROOT, file)), `${key}: ${file} does not exist`)
  }
  const named = patches.map(([, file]) => file).sort(byName)
  assert.deepEqual(readdirSync(join(KERNEL_ROOT, 'patches')).map((f) => `patches/${f}`).sort(byName), named)
})

test('the lock file records every installed copy of a patched package as patched', () => {
  for (const [key, file] of patches) {
    const recorded = lock.patchedDependencies?.[key]
    assert.equal(recorded?.path, file, `pnpm-lock.yaml does not record the patch of ${key}`)
    const name = key.slice(0, key.lastIndexOf('@'))
    const copies = Object.keys(lock.snapshots).filter((s) => s.startsWith(`${name}@`))
    assert.ok(copies.length > 0, `pnpm-lock.yaml installs no ${name}`)
    assert.deepEqual(copies.filter((s) => !s.startsWith(`${key}(patch_hash=${recorded.hash})`)), [])
  }
})

test('the postgres patch changes the ES module, the CommonJS and the Cloudflare build', () => {
  const [, file] = patches.find(([key]) => key.startsWith('postgres@')) ?? []
  assert.ok(file, 'no postgres patch')
  const changed = [...read(file).matchAll(/^diff --git a\/(\S+) /gm)].map((m) => m[1]).sort(byName)
  assert.deepEqual(changed, [
    'cf/src/connection.js',
    'cf/src/index.js',
    'cjs/src/connection.js',
    'cjs/src/index.js',
    'src/connection.js',
    'src/index.js',
  ])
})

test('the three builds of the postgres patch get the same added and removed lines', () => {
  const [, file] = patches.find(([key]) => key.startsWith('postgres@')) ?? []
  assert.ok(file, 'no postgres patch')
  const changes = new Map()
  for (const part of read(file).split(/^diff --git /m).slice(1)) {
    const [, build, name] = /^a\/(src|cjs\/src|cf\/src)\/(\S+) /.exec(part) ?? []
    const lines = part.split(/\r?\n/).filter((line) => /^[+-](?!\+\+ |-- )/.test(line))
    changes.set(name, { ...changes.get(name), [build]: lines })
  }
  assert.ok(changes.size > 0, 'the patch changes no file')
  for (const [name, builds] of changes) {
    assert.deepEqual(builds['cjs/src'], builds.src, `cjs/src/${name} differs from src/${name}`)
    assert.deepEqual(builds['cf/src'], builds.src, `cf/src/${name} differs from src/${name}`)
  }
})

test('the production closure follows workspace links and leaves development dependencies out', () => {
  const link = { version: 'link:../../packages/db' }
  const tree = {
    importers: {
      'modules/linked': { dependencies: { '@x/db': link } },
      'modules/dev-only': { dependencies: { plain: { version: '1.0.0' } }, devDependencies: { '@x/db': link } },
      'modules/aliased': { dependencies: { other: { version: 'driver@2.0.0' } } },
      'packages/db': { dependencies: { wrapper: { version: '1.0.0' } } },
    },
    snapshots: { 'plain@1.0.0': {}, 'wrapper@1.0.0': { optionalDependencies: { driver: '2.0.0' } }, 'driver@2.0.0': {} },
  }
  assert.equal(productionReaches(tree, 'modules/linked', ['driver']), true)
  assert.equal(productionReaches(tree, 'modules/aliased', ['driver']), true)
  assert.equal(productionReaches(tree, 'modules/dev-only', ['driver']), false)
})

test('unused patches are let through on the deploy line of an image without a patched package, and nowhere else', () => {
  assert.equal(workspace.allowUnusedPatches, undefined, 'pnpm-workspace.yaml must not let unused patches through')
  const packages = loadWorkspace(KERNEL_ROOT)
  const names = patches.map(([key]) => key.slice(0, key.lastIndexOf('@')))
  const wrong = []
  let deploys = 0
  for (const f of findDockerfiles(KERNEL_ROOT)) {
    const lines = read(f).replace(/\\\r?\n/g, ' ').split('\n')
    for (const line of lines.map((l) => l.trim()).filter((l) => !l.startsWith('#'))) {
      if (!/^RUN\s.*\bpnpm\s.*\sdeploy\s/.test(line)) {
        if (NAMES_ALLOW_UNUSED.test(line)) wrong.push(`${f}: not a deploy line: ${line}`)
        continue
      }
      deploys++
      const [, filter] = /\s--filter[\s=]+(\S+)/.exec(line) ?? []
      const deployed = packages.get(filter)
      assert.ok(deployed, `${f}: the deploy line names no workspace package: ${line}`)
      if (productionReaches(lock, deployed.dir, names)) {
        if (NAMES_ALLOW_UNUSED.test(line)) wrong.push(`${f}: ${filter} has a patched package, drop ${ALLOW_UNUSED}`)
      } else if (!line.includes(ALLOW_UNUSED)) {
        wrong.push(`${f}: ${filter} has no patched package, add ${ALLOW_UNUSED}`)
      }
    }
  }
  assert.ok(deploys >= 10, `only ${deploys} deploy line(s) found`)
  assert.deepEqual(wrong, [])
})
