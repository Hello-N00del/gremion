import { error } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { convertOdtToPdf } from '$lib/server/documents/collabora-convert'
import { requirePreviewableProtocol } from '$lib/server/protocols/public-preview-access'
import { readPublicSource } from '$lib/server/protocols/public-rendition'
import { m } from '$lib/i18n/paraglide/messages.js'

// The PDF as publishing would make it, converted for this request and stored nowhere.
export async function GET(event: RequestEvent) {
  const protocol = await requirePreviewableProtocol(event)
  const source = await readPublicSource(protocol, event.locals)
  if (source.kind !== 'document') throw error(404, m['api.noDraftDocumentAvailable']())
  const pdf = await convertOdtToPdf(source.bytes)
  return new Response(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline; filename="preview.pdf"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
