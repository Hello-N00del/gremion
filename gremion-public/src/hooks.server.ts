import type { Handle } from '@sveltejs/kit'
import { sequence } from '@sveltejs/kit/hooks'
import { createI18nHandle } from '$lib/i18n/server/i18n-handle'
import { PORTAL_ABSENT_HEADER, PORTAL_ABSENT_VALUE } from '$lib/server/portal-absent'

/**
 * #259-2: app-layer security headers for the PUBLIC portal.
 *
 * gremion-public previously set NO security headers (no CSP, no anti-framing),
 * unlike gremion-ui which attaches a defence-in-depth CSP in its cspGuard. The
 * portal renders server-side-sanitized HTML via {@html} (protokolle/[id]);
 * this header is the browser-enforced second layer if the
 * DOMPurify allowlist ever misses a payload, and it blocks the read-only public
 * pages from being framed cross-origin (clickjacking).
 *
 * Posture mirrors gremion-ui's CSP where it makes sense, with two deliberate
 * differences for this site:
 *   - frame-ancestors 'none': the portal embeds nothing and needs no framing,
 *     so it can use the strongest anti-clickjacking value (gremion-ui uses 'self'
 *     only because it embeds the same-origin Element Call iframe).
 *   - style-src / font-src no longer need any third-party host: TASK-007
 *     self-hosts Inter / Archivo Narrow / JetBrains Mono via @fontsource,
 *     imported in routes/+layout.svelte — no Google Fonts request remains.
 *
 * img-src is 'self' only: the portal shows only its own images. Its pages load
 * nothing but same-origin icons, fonts are the only data: URLs in its CSS, and
 * the sanitiser (lib/sanitize.ts) drops stored images that are not same-site
 * paths; this directive is the browser-enforced second layer.
 *
 * 'unsafe-inline' on script-src is kept for the same reason as gremion-ui:
 * SvelteKit 2 injects an inline hydration <script>. Closing it requires the
 * kit.csp nonce migration (see gremion-ui/src/hooks.server.ts) and is out of
 * scope for simply establishing the missing header here.
 *
 * The header is attached only to text/html responses — JSON/asset replies are
 * unaffected (CSP only applies when the body is parsed as a document).
 */
export const CSP_HEADER_VALUE = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ')

export const securityHeadersHandle: Handle = async ({ event, resolve }) => {
  const response = await resolve(event)
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.startsWith('text/html')) {
    response.headers.set('Content-Security-Policy', CSP_HEADER_VALUE)
    // Belt-and-braces anti-framing for legacy UAs that ignore frame-ancestors.
    response.headers.set('X-Frame-Options', 'DENY')
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  }
  return response
}

// TASK-062 (brief §3): the one hooks.server.ts change this unit is granted
// here. i18nHandle runs first: it resolves the locale, runs the chain inside
// Paraglide's request scope and fills app.html's <html lang> placeholder.
export const i18nHandle: Handle = createI18nHandle()

// An instance without a portal answers a clean 404 and says so in a header, so
// a monitor can tell "no portal" from "a broken portal" (lib/server/portal-absent.ts).
export const portalAbsentHandle: Handle = async ({ event, resolve }) => {
  const response = await resolve(event)
  if (event.locals.portalAbsent) response.headers.set(PORTAL_ABSENT_HEADER, PORTAL_ABSENT_VALUE)
  return response
}

export const handle = sequence(i18nHandle, portalAbsentHandle, securityHeadersHandle)
