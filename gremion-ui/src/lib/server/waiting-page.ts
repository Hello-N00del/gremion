// The waiting page for the 503 answers a person can meet while the app starts:
//   'booting'  : the process is up, boot (migrations, fleet) has not finished;
//   'tenant'   : the host is known, but this tenant's data plane is not ready yet;
//   'tenant-failed' : the tenant's preparation failed. Waiting does not fix that, so this page
//                 does not reload itself (a reload would also start another attempt each time).
// Before this, both were bare English text. A browser does not retry a 503, so the person saw
// "Service Unavailable: ..." and had to know to reload. This page says what is happening and,
// except for 'tenant-failed', reloads itself (meta refresh, matching Retry-After).
// Machine callers keep the status code and the Retry-After header, which is all they read.
//
// Language (fu22-english-complete): German or English, from what the request itself carries, because
// neither a tenant nor a database is reachable here: the gremion.locale cookie, then Accept-Language,
// else German. <html lang> names the language the page is written in.
//
// No request data in the output: nothing here can echo user input (the locale is looked up in a
// closed list, never printed).
import { LOCALE_COOKIE } from '$lib/i18n/locale'
import { resolveLocale } from '$lib/i18n/server/resolve-locale'
import type { Locale } from '$lib/i18n/locale'

export type WaitingKind = 'booting' | 'tenant' | 'tenant-failed'

interface Copy {
  title: string
  text: string
  refresh: boolean
}

const COPY: Record<Locale, Record<WaitingKind, Copy> & { refreshNote: string }> = {
  de: {
    booting: {
      title: 'Die Anwendung startet gerade',
      text: 'Die Anwendung wird gerade gestartet. Das dauert meist nur wenige Sekunden.',
      refresh: true,
    },
    tenant: {
      title: 'Dein Bereich wird vorbereitet',
      text: 'Dein Bereich wird gerade vorbereitet. Das dauert meist nur wenige Sekunden.',
      refresh: true,
    },
    'tenant-failed': {
      title: 'Dein Bereich ist gerade nicht verfügbar',
      text: 'Die Vorbereitung deines Bereichs ist nicht abgeschlossen worden. Bitte versuche es in einigen Minuten erneut. Besteht das Problem weiter, melde es der Betreuung deiner Installation.',
      refresh: false,
    },
    refreshNote: 'Diese Seite lädt sich in ein paar Sekunden von selbst neu.',
  },
  en: {
    booting: {
      title: 'The application is starting',
      text: 'The application is starting up. This usually takes only a few seconds.',
      refresh: true,
    },
    tenant: {
      title: 'Your workspace is being prepared',
      text: 'Your workspace is being prepared. This usually takes only a few seconds.',
      refresh: true,
    },
    'tenant-failed': {
      title: 'Your workspace is currently unavailable',
      text: 'The preparation of your workspace did not finish. Please try again in a few minutes. If the problem persists, report it to whoever looks after your installation.',
      refresh: false,
    },
    refreshNote: 'This page reloads itself in a few seconds.',
  },
}

const RETRY_SECONDS = 5
const RETRY_SECONDS_FAILED = 60

/** The page's language from the request: the cookie, then Accept-Language, else German. */
export function waitingLocale(request?: Request): Locale {
  if (!request) return 'de'
  const cookie = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim().split('='))
    .find(([name]) => name === LOCALE_COOKIE)?.[1]
  return resolveLocale({ cookie: cookie ?? null, acceptLanguage: request.headers.get('accept-language') })
}

export function waitingPageHtml(kind: WaitingKind, locale: Locale = 'de'): string {
  const copy = COPY[locale]
  const { title, text, refresh } = copy[kind]
  const refreshMeta = refresh ? `<meta http-equiv="refresh" content="${RETRY_SECONDS}">` : ''
  const refreshNote = refresh ? `<p class="muted">${copy.refreshNote}</p>` : ''
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refreshMeta}
<title>${title}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f5f1; color: #1d1d1b; }
  main { max-width: 32rem; padding: 2rem; }
  h1 { font-size: 1.4rem; margin: 0 0 0.75rem; }
  p { margin: 0 0 0.5rem; line-height: 1.5; }
  .muted { color: #5b5b57; font-size: 0.9rem; }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${text}</p>
${refreshNote}
</main>
</body>
</html>
`
}

export function waitingResponse(kind: WaitingKind, request?: Request): Response {
  return new Response(waitingPageHtml(kind, waitingLocale(request)), {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Retry-After': String(kind === 'tenant-failed' ? RETRY_SECONDS_FAILED : RETRY_SECONDS),
      'Cache-Control': 'no-store',
      // The page differs by cookie and Accept-Language; it is never cached (no-store), Vary keeps a proxy honest.
      Vary: 'Cookie, Accept-Language',
    },
  })
}
