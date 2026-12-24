#!/usr/bin/env node
// node --test suite for the third-party font/icon <link> guard (TASK-007).
//
// Same idiom as scripts/check-postgres-major.test.mjs: prove the checker
// against a synthetic PLANTED violation first (the RED proof — it must not
// depend on mutating a real file), then run it over the real, committed
// app.html of both apps, where it passes trivially today (brief Sec6.3:
// "grepped gremion-public/src for icon usage, zero matches" — proven here,
// not just asserted by inspection).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

import { findThirdPartyAssetLinks, checkFile } from './check-no-third-party-asset-links.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'scripts', 'check-no-third-party-asset-links.mjs')

test('a planted third-party <link href> (jsdelivr icon CDN) is flagged — the guard bites', () => {
  const planted =
    '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/lucide-static/font/lucide.css" />'
  const problems = findThirdPartyAssetLinks(planted, 'fixture')
  assert.equal(problems.length, 1)
  assert.match(problems[0], /cdn\.jsdelivr\.net/)
  assert.match(problems[0], /TASK-007 \/ TRD-337/)
})

test('a planted Google Fonts <link href> is flagged the same way', () => {
  const planted = '<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet" />'
  assert.equal(findThirdPartyAssetLinks(planted).length, 1)
})

test('a same-origin or relative <link href> is not flagged', () => {
  const clean = [
    '<link rel="icon" href="%sveltekit.assets%/brand/favicon-32.png" />',
    '<link rel="stylesheet" href="/static/app.css" />',
  ].join('\n')
  assert.deepEqual(findThirdPartyAssetLinks(clean), [])
})

test('an empty input has nothing to flag (not a vacuous pass — no <link> at all still returns [])', () => {
  assert.deepEqual(findThirdPartyAssetLinks(''), [])
})

// One test, a loop inside it: scripts/verify/suites/unit.mjs compares node's collected count with the
// number of `test(` declarations, and a `test(` inside a loop declares 1 and collects N (judged
// unparseable). The message names the file that failed.
test('gremion-ui and gremion-public src/app.html carry no third-party asset <link> (real files, post-fix)', () => {
  for (const app of ['gremion-ui', 'gremion-public']) {
    const file = join(ROOT, app, 'src/app.html')
    assert.deepEqual(checkFile(file), [], `expected no problems in ${file}`)
  }
})

// ── CLI entry-point (isMain) proof ──────────────────────────────────────────
// review finding (TASK-007 r1, MEDIUM): the old guard compared
// `import.meta.url === file://${process.argv[1]}` — a raw string concat that
// never matches on Windows (drive-letter + backslash paths never round-trip
// through a bare `file://` prefix) nor on POSIX when the path needs
// percent-encoding, so the CLI silently exited 0 with no output no matter
// what was fed to it. These tests actually SPAWN the CLI as a subprocess
// (not just import its exports) so the isMain branch itself is exercised,
// which is exactly the code path the bug lived in.
test('CLI: a planted third-party <link> in a real file exits 1 and prints the problem', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tp-asset-link-'))
  try {
    const fixture = join(dir, 'planted.html')
    writeFileSync(
      fixture,
      '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/lucide-static/font/lucide.css" />'
    )
    const result = spawnSync(process.execPath, [CLI, fixture], { encoding: 'utf8' })
    assert.equal(result.status, 1, `expected exit 1, got ${result.status}; stderr=${result.stderr}`)
    assert.match(result.stderr, /cdn\.jsdelivr\.net/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI: a clean real file exits 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tp-asset-link-'))
  try {
    const fixture = join(dir, 'clean.html')
    writeFileSync(fixture, '<link rel="stylesheet" href="/static/app.css" />')
    const result = spawnSync(process.execPath, [CLI, fixture], { encoding: 'utf8' })
    assert.equal(result.status, 0, `expected exit 0, got ${result.status}; stderr=${result.stderr}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI: no file arguments exits 2 with a usage message', () => {
  const result = spawnSync(process.execPath, [CLI], { encoding: 'utf8' })
  assert.equal(result.status, 2, `expected exit 2, got ${result.status}; stderr=${result.stderr}`)
  assert.match(result.stderr, /usage/i)
})

// ── Keycloak themes ─────────────────────────────────────────────────────────
// The sign-in pages are server-rendered from CSS, FreeMarker templates and scripts. None of them may
// make the browser fetch a font, style, script or image from another host. A link a person clicks
// (<a href>) and an address that only stands in a comment are not fetches.

const THEMES = join(ROOT, 'docker/keycloak/themes')
const LOGIN_RESOURCES = join(THEMES, 'gremion/login/resources')

/** Runs checkFile over planted text in a temporary file with the given extension. */
function checkPlanted(extension, text) {
  const dir = mkdtempSync(join(tmpdir(), 'tp-theme-asset-'))
  try {
    const fixture = join(dir, `planted.${extension}`)
    writeFileSync(fixture, text)
    return checkFile(fixture)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function assertFlagged(extension, text, host) {
  const problems = checkPlanted(extension, text)
  assert.ok(
    problems.some((problem) => problem.includes(host)),
    `expected ${host} to be flagged in .${extension}: ${text} -- got ${JSON.stringify(problems)}`
  )
}

function assertClean(extension, lines) {
  const text = lines.join('\n')
  assert.deepEqual(checkPlanted(extension, text), [], `expected nothing flagged in .${extension}:\n${text}`)
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
}

test('theme CSS: an outside @import or url() is flagged, a local or data: address is not', () => {
  assertFlagged('css', "@import url('https://fonts.googleapis.com/css2?family=Inter');", 'fonts.googleapis.com')
  assertFlagged('css', '@import "https://styles.example.com/base.css";', 'styles.example.com')
  assertFlagged(
    'css',
    "@font-face { font-family: 'X'; src: url(https://fonts.example.com/x.woff2) format('woff2'); }",
    'fonts.example.com'
  )
  assertFlagged('css', '.a { background-image: url("//img.example.com/bg.png"); }', 'img.example.com')
  assertFlagged('css', ".a { background: URL( 'HTTP://img.example.net/bg.png' ); }", 'img.example.net')
  assertClean('css', [
    '/* format described at https://docs.example.com/spec */',
    "@font-face { font-family: 'X'; src: url('../fonts/x.woff2') format('woff2'); }",
    '.a { background-image: url(../img/bg.png); }',
    `.b { mask: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"); }`,
  ])
})

test('theme templates: an outside font, style, script or image address is flagged, a clicked link is not', () => {
  assertFlagged('ftl', '<link rel="stylesheet" href="https://styles.example.com/a.css">', 'styles.example.com')
  assertFlagged('ftl', "<link rel='preload' as='font' href='//fonts.example.com/x.woff2'>", 'fonts.example.com')
  assertFlagged('ftl', '<script src="https://cdn.example.com/a.js" defer></script>', 'cdn.example.com')
  assertFlagged('ftl', '<img alt="" src="https://img.example.com/logo.png">', 'img.example.com')
  assertFlagged('ftl', "<style>@import url('https://css.example.com/a.css');</style>", 'css.example.com')
  assertFlagged('ftl', '<div style="background-image:url(https://bg.example.com/a.png)"></div>', 'bg.example.com')
  assertClean('ftl', [
    '<#-- only https://docs.example.com is allowed here -->',
    '<link rel="stylesheet" href="${url.resourcesPath}/css/a.css">',
    '<script src="${url.resourcesPath}/js/a.js" defer></script>',
    '<a href="https://help.example.com/">help</a>',
    '<a href="/legal/impressum">imprint</a>',
  ])
})

test('theme scripts: an outside script, style or image address is flagged, a comment is not', () => {
  assertFlagged('js', "var s = document.createElement('script')\ns.src = 'https://cdn.example.com/a.js'", 'cdn.example.com')
  assertFlagged('js', 'link.href = "//fonts.example.com/css2?family=X"', 'fonts.example.com')
  assertFlagged('js', "new Image().src = 'http://img.example.com/p.png'", 'img.example.com')
  assertFlagged('js', "import('https://modules.example.com/m.js')", 'modules.example.com')
  assertClean('js', [
    '// A click or tap leaves focus in the field. See https://docs.example.com/focus',
    "var input = document.getElementById(button.getAttribute('aria-controls'))",
    "img.src = '/resources/img/a.png'",
  ])
})

test('CLI: an outside @import in a theme CSS file exits 1 and names the host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tp-theme-asset-'))
  try {
    const fixture = join(dir, 'planted.css')
    writeFileSync(fixture, "@import url('https://fonts.example.com/css2?family=X');")
    const result = spawnSync(process.execPath, [CLI, fixture], { encoding: 'utf8' })
    assert.equal(result.status, 1, `expected exit 1, got ${result.status}; stdout=${result.stdout}`)
    assert.match(result.stderr, /fonts\.example\.com/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('every CSS, template and script of the Keycloak themes passes the guard and no theme CSS imports', () => {
  const files = filesUnder(THEMES).filter((path) => /\.(css|ftl|js)$/.test(path))
  for (const extension of ['.css', '.ftl', '.js']) {
    assert.ok(
      files.some((path) => path.endsWith(extension)),
      `found no ${extension} file under ${THEMES}`
    )
  }
  for (const file of files) {
    assert.deepEqual(checkFile(file), [], `expected no problems in ${file}`)
    if (!file.endsWith('.css')) continue
    const rules = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!rules.includes('@import'), `expected no @import in ${file}`)
  }
})

/** True when a CSS unicode-range list includes the code point. */
function covers(unicodeRange, codePoint) {
  return unicodeRange.split(',').some((part) => {
    const m = part.trim().match(/^U\+([0-9A-F?]+)(?:-([0-9A-F]+))?$/i)
    if (!m) return false
    const low = parseInt(m[1].replaceAll('?', '0'), 16)
    const high = parseInt(m[2] ?? m[1].replaceAll('?', 'F'), 16)
    return codePoint >= low && codePoint <= high
  })
}

/** The @font-face rules of a stylesheet, comments removed. */
function fontFaces(css) {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...rules.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => {
    const value = (name) => body.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i'))?.[1].trim() ?? ''
    const weights = value('font-weight')
      .split(/\s+/)
      .map((w) => Number({ normal: 400, bold: 700 }[w] ?? w))
    return {
      family: value('font-family').replace(/^["']|["']$/g, ''),
      low: weights[0],
      high: weights.at(-1),
      display: value('font-display'),
      range: value('unicode-range'),
      urls: [...value('src').matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map((m) => m[1]),
    }
  })
}

test('the sign-in theme serves its three font families from its own folder, licence text beside them', () => {
  const cssDir = join(LOGIN_RESOURCES, 'css')
  const fontsDir = join(LOGIN_RESOURCES, 'fonts')
  const faces = fontFaces(readFileSync(join(cssDir, 'gremion.v2.css'), 'utf8'))

  // The weights the stylesheet's own rules use; latin-ext where a person's or a body's name appears.
  const needed = {
    'Archivo Narrow': { weights: [600, 700], letters: ['A', '\u0141'] },
    Inter: { weights: [400, 500, 700], letters: ['A', '\u0141'] },
    'JetBrains Mono': { weights: [400, 500], letters: ['A'] },
  }
  for (const [family, { weights, letters }] of Object.entries(needed)) {
    for (const weight of weights) {
      for (const letter of letters) {
        assert.ok(
          faces.some(
            (f) => f.family === family && f.low <= weight && weight <= f.high && covers(f.range, letter.codePointAt(0))
          ),
          `no @font-face for ${family} ${weight} covering "${letter}"`
        )
      }
    }
  }

  const used = new Set()
  const contents = []
  for (const face of faces) {
    const name = `${face.family} ${face.low}`
    assert.equal(face.display, 'swap', `${name}: font-display`)
    assert.ok(face.range, `${name}: unicode-range is missing`)
    assert.ok(face.urls.length > 0, `${name}: src has no url()`)
    for (const url of face.urls) {
      assert.ok(!/^([a-z][a-z0-9+.-]*:|\/)/i.test(url), `${name}: url must be relative, got ${url}`)
      const file = resolve(cssDir, url)
      assert.ok(file.startsWith(fontsDir + sep) && file.endsWith('.woff2'), `${name}: not a woff2 in fonts/: ${url}`)
      assert.ok(existsSync(file), `${name}: missing file ${url}`)
      const bytes = readFileSync(file)
      assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', `${url} is not a woff2 file`)
      used.add(file)
      // A weight without a file of its own (450) may reuse its neighbour's.
      if (face.low !== 450) contents.push(bytes.toString('base64'))
    }
  }
  assert.equal(new Set(contents).size, contents.length, 'two @font-face rules load the same font data')

  const shipped = filesUnder(fontsDir)
  for (const file of shipped.filter((path) => path.endsWith('.woff2'))) {
    assert.ok(used.has(file), `no @font-face uses ${file}`)
  }
  const licence = shipped
    .filter((path) => !path.endsWith('.woff2'))
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n')
  assert.match(licence, /SIL Open Font License, Version 1\.1/i)
  for (const family of Object.keys(needed)) {
    assert.ok(licence.includes(`The ${family} Project Authors`), `no copyright notice for ${family}`)
  }
})
