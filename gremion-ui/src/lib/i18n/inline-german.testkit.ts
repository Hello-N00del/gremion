// Test helper for the tests that read a component's SOURCE to check its wording or markup.
//
// fu22-english-complete moved the hard-coded German of the components into the catalogue
// (messages/de.json, value unchanged). A source test that matched the German sentence in the file
// reads the same sentence through this helper: every literal call of the t store with a quoted key
// (with or without a params object) in the source is replaced by the German catalogue value of `key` (placeholders stay as `{name}`),
// so the existing wording assertions keep their meaning.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const de = JSON.parse(readFileSync(join(__dirname, 'messages', 'de.json'), 'utf8')) as Record<string, string>

/** The source with every literal t-store call replaced by its German catalogue text. */
export function inlineGerman(source: string): string {
  const call = /\$t\(\s*'([^']+)'\s*(?:,\s*\{[^}]*\}\s*)?\)/g
  // a mustache that holds only the call is text in the markup: it becomes the sentence
  const asText = new RegExp(String.raw`\{\s*` + call.source + String.raw`\s*\}`, 'g')
  return source
    .replace(asText, (whole, key: string) => (key in de ? de[key]! : whole))
    .replace(call, (whole, key: string) => (key in de ? de[key]! : whole))
}
