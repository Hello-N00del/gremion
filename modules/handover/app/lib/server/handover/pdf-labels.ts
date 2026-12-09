// modules/handover/app/lib/server/handover/pdf-labels.ts
//
// The texts of the PDF and the Markdown export, in the language of the request: every catalogue message whose key starts
// with one of PDF_LABEL_PREFIXES (pdf.ts), by its key. A message with placeholders is kept as a template ('{page}' stays
// '{page}'): the layout fills them. Nothing here is German or English itself.
import { m } from '$lib/i18n/paraglide/messages.js'
import { PDF_LABEL_PREFIXES } from './pdf'

type Message = (inputs?: Record<string, string>) => string

// every placeholder reads as itself
const AS_TEMPLATE = new Proxy<Record<string, string>>({}, { get: (_target, key) => (typeof key === 'string' ? `{${key}}` : undefined) })

export function pdfLabels(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, message] of Object.entries(m as unknown as Record<string, unknown>)) {
    if (typeof message !== 'function' || !PDF_LABEL_PREFIXES.some((prefix) => key.startsWith(prefix))) continue
    out[key] = (message as Message)(AS_TEMPLATE)
  }
  return out
}
