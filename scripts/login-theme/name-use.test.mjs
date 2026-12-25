// Guard for the sentence beside the first and last name fields of the sign-in pages.
//
// The pages that ask for the names come from the parent theme keycloak.v2, so there is no template of ours to read.
// The theme loads resources/js/name-use.js into them (theme.properties `scripts=`). The script runs here against a
// minimal document that has the parent's shape: one form group per field, the input inside it, `lang` on <html>.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const LOGIN = join(ROOT, 'docker', 'keycloak', 'themes', 'gremion', 'login')
const GROUP = 'pf-v5-c-form__group'

const themeScripts = () => {
  const line = /^scripts=(.*)$/m.exec(readFileSync(join(LOGIN, 'theme.properties'), 'utf8'))
  return line ? line[1].trim().split(/\s+/) : []
}

const catalogue = (locale) =>
  JSON.parse(readFileSync(join(ROOT, 'gremion-ui', 'src', 'lib', 'i18n', 'messages', `${locale}.json`), 'utf8'))['settings.profile.name.help']

class Element {
  constructor(tag, attributes = {}, children = []) {
    this.tag = tag
    this.attributes = { ...attributes }
    this.children = []
    this.parentElement = null
    this.textContent = ''
    for (const child of children) this.append(child)
  }
  get id() {
    return this.attributes.id ?? ''
  }
  set id(value) {
    this.attributes.id = value
  }
  get className() {
    return this.attributes.class ?? ''
  }
  set className(value) {
    this.attributes.class = value
  }
  getAttribute(name) {
    return this.attributes[name] ?? null
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }
  append(child) {
    child.parentElement = this
    this.children.push(child)
  }
  before(node) {
    const siblings = this.parentElement.children
    node.parentElement = this.parentElement
    siblings.splice(siblings.indexOf(this), 0, node)
  }
  closest(selector) {
    for (let element = this; element; element = element.parentElement) {
      if (element.className.split(' ').includes(selector.slice(1))) return element
    }
    return null
  }
  *all() {
    yield this
    for (const child of this.children) yield* child.all()
  }
}

const field = (name, attributes = {}) =>
  new Element('div', { class: GROUP, 'data-field': name }, [
    new Element('label', { for: name }),
    new Element('span', {}, [new Element('input', { id: name, name, ...attributes })]),
  ])

function page({ lang = 'de', names = ['email', 'firstName', 'lastName'], lastName = {}, readyState = 'complete' } = {}) {
  const form = new Element('form', { id: 'kc-update-profile-form' }, names.map((name) => field(name, name === 'lastName' ? lastName : {})))
  const listeners = {}
  const document = {
    readyState,
    documentElement: { lang },
    getElementById: (id) => [...form.all()].find((element) => element.id === id) ?? null,
    createElement: (tag) => new Element(tag),
    addEventListener: (type, handler) => {
      listeners[type] = handler
    },
  }
  return { document, form, listeners }
}

const run = ({ document }) => {
  assert.ok(themeScripts().includes('js/name-use.js'), 'theme.properties does not load js/name-use.js')
  runInNewContext(readFileSync(join(LOGIN, 'resources', 'js', 'name-use.js'), 'utf8'), { document })
}

const sentences = (form) => [...form.all()].filter((element) => element.id === 'gremion-name-use')
const describedBy = (document, id) => document.getElementById(id).getAttribute('aria-describedby')

test('every script the theme loads into the parent pages is a file of the theme', () => {
  assert.ok(themeScripts().length > 0, 'theme.properties names no script')
  assert.deepEqual(themeScripts().filter((script) => !existsSync(join(LOGIN, 'resources', script))), [])
})

test('the sentence stands before the first name field and both name fields are described by it', () => {
  const subject = page()
  run(subject)
  const [sentence, ...more] = sentences(subject.form)
  assert.ok(sentence, 'no sentence was added')
  assert.deepEqual(more, [])
  const order = subject.form.children.map((child) => child.id || child.getAttribute('data-field'))
  assert.deepEqual(order, ['email', 'gremion-name-use', 'firstName', 'lastName'])
  assert.equal(describedBy(subject.document, 'firstName'), 'gremion-name-use')
  assert.equal(describedBy(subject.document, 'lastName'), 'gremion-name-use')
  assert.equal(describedBy(subject.document, 'email'), null)
})

test('the sentence is the one of the profile settings, in the language of the page', () => {
  for (const [lang, locale] of [['de', 'de'], ['en', 'en'], ['en-GB', 'en'], ['', 'de']]) {
    const subject = page({ lang })
    run(subject)
    assert.ok(catalogue(locale), `${locale}.json has no settings.profile.name.help`)
    assert.equal(sentences(subject.form)[0]?.textContent, catalogue(locale), `lang="${lang}"`)
  }
  assert.notEqual(catalogue('de'), catalogue('en'))
})

test('it waits for the page when it runs from the head, adds the sentence once and keeps an earlier description', () => {
  const subject = page({ readyState: 'loading', lastName: { 'aria-describedby': 'input-error-lastName' } })
  run(subject)
  assert.equal(sentences(subject.form).length, 0, 'ran before the fields exist')
  subject.listeners.DOMContentLoaded()
  subject.listeners.DOMContentLoaded()
  assert.equal(sentences(subject.form).length, 1)
  assert.equal(describedBy(subject.document, 'lastName'), 'input-error-lastName gremion-name-use')
})

test('a page without name fields is left as it is', () => {
  const subject = page({ names: ['username', 'password'] })
  run(subject)
  assert.equal(sentences(subject.form).length, 0)
  assert.equal(subject.form.children.length, 2)
})
