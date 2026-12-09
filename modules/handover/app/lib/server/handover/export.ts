// modules/handover/app/lib/server/handover/export.ts
//
// The exports of a sealed snapshot besides the PDF: a Markdown text of its document, and the app's check that what it
// holds is whole.
//
// verifyIntegrity: the salted commitments of a snapshot never leave the leaf (the leaf re-checks every text against its
// commitment and the structure against the content hash on each read and answers `verification`). The app therefore
// cannot recompute a hash itself; what it can do, and does here, is read that verdict together with the document that
// came with it: the verdict must be clean (no bad path, the content hash matches), and every redaction must be a text
// that is really gone from the document (null at its path). A listed redaction whose text is still there, or one that
// names nothing, is an answer that does not add up and is not whole. A redaction inside a contribution that is withheld from
// this reader is not checked: the content is cut out for them, and with it the path.
import type { SnapshotDocument } from '$lib/handover/snapshot-document'
import type { SnapshotView } from './backend/events-client'
import { buildPdfLines } from './pdf'

/** The value at an RFC 6901 pointer: `{ found: true, value }`, `{ found: false }` for a path that leads nowhere, `{ withheld: true }` for a path inside content this reader may not read. */
function resolve(root: unknown, pointer: string): { found: true; value: unknown } | { found: false } | { withheld: true } {
  if (pointer === '') return { found: true, value: root }
  if (!pointer.startsWith('/')) return { found: false }
  let node: unknown = root
  for (const raw of pointer.slice(1).split('/')) {
    // contribution-visibility.ts replaces the answer of a module this reader may not read by a marked empty one: what
    // lay under it (an erased text of an item) is gone from the document by design, not by tampering
    if (node !== null && typeof node === 'object' && !Array.isArray(node) && (node as { withheld?: unknown }).withheld === true) return { withheld: true }
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~')
    if (Array.isArray(node)) {
      if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length) return { found: false }
      node = node[Number(key)]
    } else if (node !== null && typeof node === 'object' && Object.hasOwn(node, key)) {
      node = (node as Record<string, unknown>)[key]
    } else {
      return { found: false }
    }
  }
  return { found: true, value: node }
}

/** See the file header. */
export function verifyIntegrity(view: Pick<SnapshotView, 'document' | 'redactions' | 'verification'>): boolean {
  const verdict = view.verification as SnapshotView['verification'] | undefined
  if (!verdict || verdict.ok !== true || !Array.isArray(verdict.badPaths) || verdict.badPaths.length > 0) return false
  for (const r of view.redactions) {
    const at = resolve(view.document, r.path)
    if ('withheld' in at) continue
    if (!at.found || at.value !== null) return false
  }
  return true
}

/**
 * The document as Markdown. What a person wrote (a section's body, an answer) is indented as a block, so a line of it
 * cannot open a heading, a list or a table of its own.
 */
export function snapshotToMarkdown(doc: SnapshotDocument, labels: Record<string, string>): string {
  const out: string[] = []
  const block = (...text: string[]): void => {
    if (out.length > 0 && out[out.length - 1] !== '') out.push('')
    out.push(...text, '')
  }
  for (const line of buildPdfLines(doc, labels, false)) {
    if (line.size >= 20) block(`# ${line.text}`)
    else if (line.size >= 13 && line.bold) block(`## ${line.text}`)
    else if (line.bold && line.size >= 11) block(`### ${line.text}`)
    else if (line.raw) block(...line.text.split('\n').map((l) => `    ${l}`))
    else out.push(line.text.startsWith('- ') ? line.text : `${line.text}  `)
  }
  return `${out.join('\n').trimEnd()}\n`
}
