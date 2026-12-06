// The markup scan the ratchets share (content-locale.test.ts: the page trees; hard-coded-german-components.test.ts: every component):
// the hard-coded, human-readable text of a component's markup. Moved out of content-locale.test.ts; USER_FACING gained the
// camelCase props a component takes (ariaLabel, ...) because a prop is read by a person just like an attribute.
// A part marked lang="de" is German on purpose (WCAG 3.1.2); a product name from NOT_TRANSLATED is the same in every language.
import { isGermanLiteral } from './german-literal.testkit'
type AstNode = { type?: string; [key: string]: unknown }
/** Attributes and component props whose literal value is read or shown to a person. */
export const USER_FACING = new Set([
  'title',
  'label',
  'placeholder',
  'alt',
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'heading',
  'subtitle',
  'description',
  'eyebrow',
  'hint',
  'text',
  // the props a component takes for the same purposes
  'ariaLabel',
  'ariaDescription',
  'inputLabel',
  'tooltip',
  'caption',
  'legend',
  'emptyText',
  'confirmLabel',
  'cancelLabel',
  'submitLabel',
  'buttonLabel'
])

/** Literals that are product names, units or symbols, the same in every language. */
export const NOT_TRANSLATED: ReadonlySet<string> = new Set([
  'Matrix',
  'Helios',
  'Nextcloud',
  'Nextcloud Polls',
  'Collabora',
  'Keycloak',
  'Element Call',
  'LiveKit',
  'ElGamal · 4096 bit',
  'HELIOS',
  'HELIOS · E2E',
  'OK',
  'AGPL-3.0'
])


/** Keys of the modern Svelte AST under which markup continues. */
const MARKUP_KEYS = ['fragment', 'nodes', 'attributes', 'consequent', 'alternate', 'body', 'fallback', 'pending', 'then', 'catch']

function staticAttribute(node: AstNode, name: string): string | null {
  const attr = (node.attributes as AstNode[] | undefined)?.find((a) => a.type === 'Attribute' && a.name === name)
  const value = attr?.value
  return Array.isArray(value) && value.length === 1 && (value[0] as AstNode).type === 'Text'
    ? String((value[0] as AstNode).data)
    : null
}

/**
 * The text a JavaScript expression can put on the page: its string literals and template-literal text, found
 * through the value positions only (conditional branches, `||`/`&&`/`??` operands, `+` concatenation, template
 * parts); the German arguments of a helper call. A catalogue call, a function name, comparison operands (x === 'deciding') and member keys
 * are not text on the page and are not entered.
 */
export function expressionTexts(node: unknown, out: string[]): string[] {
  if (!node || typeof node !== 'object') return out
  const n = node as AstNode
  switch (n.type) {
    case 'Literal':
      if (typeof n.value === 'string' && /\p{L}{2,}/u.test(n.value.trim())) out.push(n.value.trim())
      break
    case 'TemplateLiteral':
      for (const quasi of n.quasis as Array<{ value: { cooked?: string | null } }>) {
        const text = (quasi.value.cooked ?? '').trim()
        if (/\p{L}{2,}/u.test(text)) out.push(text)
      }
      for (const e of n.expressions as unknown[]) expressionTexts(e, out)
      break
    case 'ConditionalExpression':
      expressionTexts(n.consequent, out)
      expressionTexts(n.alternate, out)
      break
    case 'LogicalExpression':
      expressionTexts(n.left, out)
      expressionTexts(n.right, out)
      break
    case 'BinaryExpression':
      if (n.operator === '+') {
        expressionTexts(n.left, out)
        expressionTexts(n.right, out)
      }
      break
    case 'CallExpression': {
      // A helper in the markup that takes the words as arguments: {countLabel(n, 'Mitglied', 'Mitglieder')}. A catalogue
      // call ($t(...)) is the way out and is not entered. An argument that is plain English or an identifier ('long') is not
      // text either, so only an argument that reads as German counts (a literal in the markup itself counts whatever it is).
      const callee = n.callee as AstNode
      if (callee.type === 'Identifier' && (callee.name === '$t' || callee.name === 't')) break
      const inArgs: string[] = []
      for (const arg of n.arguments as unknown[]) expressionTexts(arg, inArgs)
      for (const text of inArgs) if (isGermanLiteral(text)) out.push(text)
      break
    }
    case 'ChainExpression':
    case 'TSAsExpression':
    case 'TSNonNullExpression':
      expressionTexts(n.expression, out)
      break
    default:
      break
  }
  return out
}

/** Hard-coded, human-readable text in a component's markup (script, style and parts marked lang="de" excluded). */
export function literalTexts(node: unknown, out: string[]): string[] {
  if (Array.isArray(node)) {
    for (const n of node) literalTexts(n, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  const n = node as AstNode
  if (n.type === 'Text') {
    const text = String(n.data).trim()
    if (/\p{L}{2,}/u.test(text)) out.push(text)
    return out
  }
  // {expression} in the markup: a ternary, a fallback or a template literal can hold text just as a text node does.
  if (n.type === 'ExpressionTag') return expressionTexts(n.expression, out)
  if (n.type === 'Attribute') {
    // value is true (bare attribute), one ExpressionTag (title={...}) or an array of Text / ExpressionTag parts.
    if (USER_FACING.has(String(n.name)) && n.value && typeof n.value === 'object') literalTexts(n.value, out)
    return out
  }
  if ((n.type === 'RegularElement' || n.type === 'SvelteElement') && (n.name === 'script' || n.name === 'style')) return out
  // A part marked German on purpose (WCAG 3.1.2), e.g. the root layout's skip link.
  if (n.type === 'RegularElement' && staticAttribute(n, 'lang') === 'de') return out
  for (const key of MARKUP_KEYS) literalTexts(n[key], out)
  return out
}

