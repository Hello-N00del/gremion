// Guard for the show/hide password button of the sign-in theme (issue 222).
//
// The theme's templates are self-contained FreeMarker, so no component test reaches them. This reads the
// files: every password field of our own .ftl has its button, the script is a file of the theme (no inline
// script, no inline handler), and the three message bundles carry the same keys. The script itself runs here
// against a minimal document, so "appears only when the script runs" and "hidden again on submit" are
// behaviour checks, not text matches.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const LOGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docker', 'keycloak', 'themes', 'gremion', 'login')
const read = (...parts) => readFileSync(join(LOGIN, ...parts), 'utf8')

// FreeMarker comments are prose; the <#if> blocks inside a tag carry ">" and would end the tag early.
const markup = (source) => source.replace(/<#--[\s\S]*?-->/g, '').replace(/<#if[^>]*>|<\/#if>|<#else>/g, '')

const templates = readdirSync(LOGIN)
  .filter((name) => name.endsWith('.ftl'))
  .map((name) => ({ name, html: markup(read(name)) }))

const tags = (html, tag) => [...html.matchAll(new RegExp(`<${tag}\\b(?:\\$\\{[^}]*\\}|"[^"]*"|[^>"])*>`, 'g'))].map((m) => m[0])
const attr = (tag, name) => new RegExp(`\\s${name}="([^"$]*(?:\\$\\{[^}]*\\}[^"$]*)*)"`).exec(tag)?.[1]

const passwordFields = templates.flatMap(({ name, html }) =>
  tags(html, 'input')
    .filter((tag) => attr(tag, 'type') === 'password')
    .map((tag) => ({ name, html, tag, id: attr(tag, 'id') })),
)

const toggleFor = ({ html, id }) =>
  tags(html, 'button').filter((tag) => /\sdata-password-toggle\b/.test(tag) && attr(tag, 'aria-controls') === id)

const bundle = (file) =>
  new Map(
    read('messages', file)
      .split(/\r?\n/)
      .map((line) => /^([A-Za-z][A-Za-z0-9_.-]*)=(.*)$/.exec(line))
      .filter(Boolean)
      .map((m) => [m[1], m[2].trim()]),
  )

test('every password field of our own templates has one show/hide button', () => {
  assert.ok(passwordFields.length > 0, 'found no password field in any .ftl - the check would pass on nothing')
  const without = passwordFields.filter((f) => !f.id || toggleFor(f).length !== 1).map((f) => `${f.name}#${f.id}`)
  assert.deepEqual(without, [], 'password fields without exactly one button')
})

test('the button cannot submit, is hidden without the script and takes its names from the message files', () => {
  assert.ok(passwordFields.length > 0, 'found no password field in any .ftl')
  const problems = passwordFields.flatMap((field) => {
    const [button = ''] = toggleFor(field)
    const found = []
    if (attr(button, 'type') !== 'button') found.push('not type="button"')
    if (!/\shidden(\s|>|\/)/.test(button)) found.push('not hidden before the script runs')
    for (const [name, key] of [
      ['aria-label', 'gremionShowPassword'],
      ['data-label-show', 'gremionShowPassword'],
      ['data-label-hide', 'gremionHidePassword'],
    ]) {
      if (attr(button, name) !== `\${msg("${key}")}`) found.push(`${name} is not msg("${key}")`)
    }
    return found.map((what) => `${field.name}#${field.id}: ${what}`)
  })
  assert.deepEqual(problems, [])
})

test('the templates with a button load the script from the theme; no inline script or handler anywhere', () => {
  assert.ok(templates.length > 0)
  const inline = templates.flatMap(({ name, html }) => [
    ...tags(html, 'script').filter((tag) => !attr(tag, 'src')).map(() => `${name}: inline <script>`),
    ...(html.match(/<[a-zA-Z][^<>]*\son[a-z]+\s*=/g) ?? []).map((m) => `${name}: ${m.trim()}`),
  ])
  assert.deepEqual(inline, [])

  assert.ok(passwordFields.length > 0, 'found no password field in any .ftl')
  for (const { name, html } of passwordFields) {
    const src = tags(html, 'script').map((tag) => attr(tag, 'src')).find((s) => s?.endsWith('/js/password-toggle.js'))
    assert.equal(src, '${url.resourcesPath}/js/password-toggle.js', `${name} does not load the script`)
  }
  assert.ok(existsSync(join(LOGIN, 'resources', 'js', 'password-toggle.js')), 'the script file is missing')
})

test('the script reveals the button, toggles the field and hides the text again on submit', () => {
  const listeners = {}
  const on = (who) => (type, handler) => {
    listeners[`${who}:${type}`] = handler
  }
  const classes = () => {
    const set = new Set()
    return { add: (c) => set.add(c), toggle: (c, force) => (force ? set.add(c) : set.delete(c)), has: (c) => set.has(c) }
  }
  const input = {
    type: 'password',
    value: 'secret',
    selectionStart: 2,
    selectionEnd: 4,
    selectionDirection: 'forward',
    form: { addEventListener: on('form') },
    setSelectionRange(start, end) {
      this.selectionStart = start
      this.selectionEnd = end
    },
  }
  const labels = {}
  const button = {
    hidden: true,
    dataset: { labelShow: 'show', labelHide: 'hide' },
    classList: classes(),
    parentElement: { classList: classes() },
    getAttribute: () => 'password',
    setAttribute: (key, value) => {
      labels[key] = value
    },
    addEventListener: on('button'),
  }
  const document = { querySelectorAll: () => [button], getElementById: (id) => (id === 'password' ? input : null) }

  runInNewContext(read('resources', 'js', 'password-toggle.js'), { document })
  assert.equal(button.hidden, false, 'the script does not reveal the button')
  assert.ok(button.parentElement.classList.has('auth-password-ready'), 'no room is made for the button')
  assert.equal(input.type, 'password')

  listeners['button:click']()
  assert.equal(input.type, 'text')
  assert.equal(labels['aria-label'], 'hide')
  assert.ok(button.classList.has('is-shown'))

  listeners['form:submit']()
  assert.equal(input.type, 'password')
  assert.equal(labels['aria-label'], 'show')
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['secret', 2, 4])
})

test('the three message files carry the same keys, with the two button names filled in', () => {
  const base = bundle('messages.properties')
  assert.ok(base.size > 0, 'the default bundle is empty')
  for (const file of ['messages.properties', 'messages_de.properties', 'messages_en.properties']) {
    const keys = bundle(file)
    assert.ok(keys.get('gremionShowPassword'), `${file}: gremionShowPassword`)
    assert.ok(keys.get('gremionHidePassword'), `${file}: gremionHidePassword`)
  }
  // The German and the English file additionally carry the overrides of the parent theme's formal keys.
  const parent = new Set(
    JSON.parse(readFileSync(join(LOGIN, '..', '..', '..', 'parent-formal-keys.json'), 'utf8')).login,
  )
  const own = (file) => [...bundle(file).keys()].filter((key) => base.has(key) || !parent.has(key)).sort()
  assert.deepEqual(own('messages_de.properties'), own('messages.properties'))
  assert.deepEqual(own('messages_en.properties'), own('messages.properties'))
})
