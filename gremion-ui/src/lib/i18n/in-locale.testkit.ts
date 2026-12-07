// Test helper: run code as if a request in `locale` were being served, so the message functions of the
// catalogue answer in that language (the way server/i18n-handle.ts does it for a real request). An async
// `run` keeps the locale across its awaits.
import { paraglideMiddleware } from '$lib/i18n/paraglide/server.js'
import { defineCustomServerStrategy } from '$lib/i18n/paraglide/runtime.js'
import { GREMION_STRATEGY, type Locale } from '$lib/i18n/locale'

const localeOf = new WeakMap<Request, Locale>()
defineCustomServerStrategy(GREMION_STRATEGY, { getLocale: (request) => (request ? localeOf.get(request) : undefined) })

export async function inLocale<T>(locale: Locale, run: () => T): Promise<Awaited<T>> {
  const probe = new Request('http://localhost/')
  localeOf.set(probe, locale)
  let out!: T
  await paraglideMiddleware(probe, () => {
    out = run()
    return new Response(null)
  })
  return await out
}
