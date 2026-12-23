import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/svelte'

// The SECOND consumer of /api/setup/test-smtp:
//   gremion-ui/src/routes/setup/steps/Step4Smtp.svelte   (first-run wizard)
//   gremion-ui/src/routes/settings/tabs/TabEmail.svelte  (Settings → E-Mail, this file)
// Shipping the `hint` rendering to the wizard only leaves an operator who
// reaches SMTP through Settings dead-ending on the bare German refusal.
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return { page: readable({ data: { brand: null } }) }
})

import TabEmail from './TabEmail.svelte'

const SMTP = {
  configured: false,
  host: 'mailpit',
  port: 1025,
  from_address: 'noreply@example.org',
  from_name: 'Gremion',
}

function testButton() {
  return screen.getByRole('button', { name: 'Test-E-Mail senden' })
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// The "plain text, not markup" pair below is worthless against a fixture that
// CONTAINS NO MARKUP: `{testHint}` and `{@html testHint}` render the same
// single text node for a plain string. The fixture therefore carries markup —
// `textContent` loses the tags and `querySelector('*')` finds an injected
// element the moment the component stops escaping.
const MARKUP_HINT =
  'Für einen internen Relay <b>SMTP_TEST_ALLOW_PRIVATE=1</b> setzen <img src="x">.'

// F1-FIX-10-K / K2#8: the notice told admins to set EMAIL_HOST_PASSWORD, which no
// kernel code path reads (wiki page E-mail <https://github.com/Hello-N00del/gremion/wiki/E-mail>: the credential comes only
// from the registry row's passwordRef). An instruction that has no effect is a
// facade: the notice must name the mechanism that is really read.
describe('TabEmail.svelte — password notice (K2#8)', () => {
  it('does not tell the admin to set an env var nothing reads', () => {
    const { container } = render(TabEmail, { props: { smtp: SMTP } })
    expect(container.textContent).not.toMatch(/EMAIL_HOST_PASSWORD/)
  })

  // Finding 19: the notice named the registry field and a runbook path. A council
  // admin cannot act on either; the page must say in plain German what is set here
  // and that the operator sets the login, without internal names.
  it('shows no developer text (registry field, runbook path, secret plumbing)', () => {
    const { container } = render(TabEmail, { props: { smtp: SMTP } })
    const text = container.textContent ?? ''
    expect(text).not.toMatch(/passwordRef|domain_profile|runbook|email-smtp|\.md\b|docs\//i)
    expect(text).not.toMatch(/Registry|Geheimnis|Umgebungsvariable/i)
    expect(container.querySelector('code')).toBeNull()
  })

  it('tells the admin plainly that the operator sets the mail login', () => {
    const { container } = render(TabEmail, { props: { smtp: SMTP } })
    const text = (container.textContent ?? '').replace(/\s+/g, ' ')
    expect(text).toMatch(/Betreiber/)
    expect(text).toMatch(/Benutzername und Passwort/)
  })

  // tenant-mail.ts: `configured` comes only from the setting saved in this tab, and the
  // operator's preset is merged PER FIELD (preset ?? saved). So the notice must not claim
  // that the fields here are ignored when the operator has set things up: saving an empty
  // server here switches sending off, and a saved sender address still applies when the
  // operator only preset the server. It must say that a server has to be saved here for
  // mail to go out, and that single operator presets take precedence for that detail only.
  // Whitespace-normalised: the sentences wrap in markup.
  it('does not claim the fields here are ignored, and says a saved server is needed for sending', () => {
    const { container } = render(TabEmail, { props: { smtp: SMTP } })
    const text = (container.textContent ?? '').replace(/\s+/g, ' ')
    expect(text).not.toMatch(/Hier legen Sie fest, über welchen Mailserver/)
    expect(text).not.toMatch(/Änderungen hier (haben|bleiben)/)
    expect(text).not.toMatch(/keine Wirkung|ohne Wirkung/)
    expect(text).not.toMatch(/gelten dessen Angaben/)
    expect(text).toMatch(/Ohne gespeicherten Mailserver werden keine Benachrichtigungen, Newsletter und ähnliche E-Mails der Anwendung versendet/)
    expect(text).toMatch(/Betreiber einzelne Angaben.*Vorrang/)
  })

  // The saved server only drives the application's own mail (notifications, newsletters and
  // the like). Each customer's sign-in mail has its own sender, set up by the operator, and
  // does not read this tab. So the notice must not claim that NO e-mail goes out without a
  // server here, and must say that sign-in mail is set up separately.
  it('scopes the no-server sentence to application mail and says sign-in mail is separate', () => {
    const { container } = render(TabEmail, { props: { smtp: SMTP } })
    const text = (container.textContent ?? '').replace(/\s+/g, ' ')
    expect(text).not.toMatch(/keine E-Mails versendet/)
    expect(text).toMatch(/E-Mails rund um die Anmeldung richtet der Betreiber getrennt ein/)
  })
})

describe('TabEmail.svelte — SMTP test result surface', () => {
  it('renders the operator hint that comes back with a refused target', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              success: false,
              error: 'SMTP-Host ist keine erlaubte externe Adresse',
              hint: MARKUP_HINT,
            }),
            { status: 400 },
          ),
      ),
    )

    render(TabEmail, { props: { smtp: SMTP } })
    await fireEvent.click(testButton())

    expect(await screen.findByText(/keine erlaubte externe Adresse/)).toBeTruthy()
    const hint = await screen.findByTestId('smtp-test-hint')
    // Plain text, not markup: whatever the server put in `hint` is rendered as
    // its own text node, tags and all, so a server string can never inject an
    // element here. Under `{@html}` both assertions below flip.
    expect(hint.textContent).toBe(MARKUP_HINT)
    expect(hint.querySelector('*')).toBeNull()
    // a11y: the hint is the remediation for the refusal, so it must sit inside
    // the same live region the refusal is announced from — an aria-silent hint
    // is invisible to exactly the operator who needs it read out.
    expect(hint.closest('[role="alert"]')).not.toBeNull()
  })

  it('shows no hint when the failure carries none', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ success: false, data: { success: false, error: 'ECONNREFUSED' } }),
            { status: 200 },
          ),
      ),
    )

    render(TabEmail, { props: { smtp: SMTP } })
    await fireEvent.click(testButton())

    expect(await screen.findByText('ECONNREFUSED')).toBeTruthy()
    expect(screen.queryByTestId('smtp-test-hint')).toBeNull()
  })

  it('clears a previous hint when a later attempt succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ success: false, error: 'nope', hint: 'SMTP_TEST_ALLOW_PRIVATE=1' }),
            { status: 400 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ success: true, data: { success: true } }), { status: 200 }),
        ),
    )

    render(TabEmail, { props: { smtp: SMTP } })

    await fireEvent.click(testButton())
    expect(await screen.findByTestId('smtp-test-hint')).toBeTruthy()

    await fireEvent.click(testButton())
    expect(await screen.findByText(/erfolgreich gesendet/)).toBeTruthy()
    expect(screen.queryByTestId('smtp-test-hint')).toBeNull()
  })

  it('clears a stale hint when the next click returns on local validation', async () => {
    // With the early `if (!host || !fromAddress)` return never reaching the
    // reset block, a refusal hint from the previous attempt stays on screen
    // next to a completely unrelated "Host … erforderlich" error.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ success: false, error: 'nope', hint: 'SMTP_TEST_ALLOW_PRIVATE=1' }),
            { status: 400 },
          ),
      ),
    )

    render(TabEmail, { props: { smtp: SMTP } })
    await fireEvent.click(testButton())
    expect(await screen.findByTestId('smtp-test-hint')).toBeTruthy()

    await fireEvent.input(screen.getByLabelText('SMTP-Host'), { target: { value: '' } })
    await fireEvent.click(testButton())

    expect(await screen.findByText(/Host und Absender-Adresse sind erforderlich/)).toBeTruthy()
    expect(screen.queryByTestId('smtp-test-hint')).toBeNull()
  })
})

// E4: the server mails the signed-in admin and uses the stored relay login unless
// an override is typed. The tab must not pretend otherwise: it names no recipient
// field, sends none, and labels the login fields as an optional override.
describe('TabEmail.svelte — test uses the stored login (E4)', () => {
  function okFetch() {
    return vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ success: true, data: { success: true } }), { status: 200 }),
    )
  }

  it('posts no recipient, so the server can only mail the signed-in admin', async () => {
    const fetchMock = okFetch()
    vi.stubGlobal('fetch', fetchMock)
    render(TabEmail, { props: { smtp: SMTP } })
    await fireEvent.click(testButton())
    await screen.findByText(/erfolgreich gesendet/)
    const sent = JSON.parse(fetchMock.mock.calls[0][1]?.body as string)
    expect(sent).not.toHaveProperty('to_address')
    expect(sent).toMatchObject({ host: 'mailpit', port: 1025, user: '', password: '' })
  })

  it('forwards a typed login as the override', async () => {
    const fetchMock = okFetch()
    vi.stubGlobal('fetch', fetchMock)
    render(TabEmail, { props: { smtp: SMTP } })
    await fireEvent.input(screen.getByLabelText(/SMTP-Benutzer/), { target: { value: 'typed-user' } })
    await fireEvent.input(screen.getByLabelText(/Passwort \(/), { target: { value: 'typed-pass' } })
    await fireEvent.click(testButton())
    await screen.findByText(/erfolgreich gesendet/)
    const sent = JSON.parse(fetchMock.mock.calls[0][1]?.body as string)
    expect(sent).toMatchObject({ user: 'typed-user', password: 'typed-pass' })
  })

  it('explains that the stored login is used and the mail goes to the signed-in admin', () => {
    const { container } = render(TabEmail, { props: { smtp: SMTP } })
    expect(container.textContent).toMatch(/hinterlegte Anmeldung/)
    expect(container.textContent).toMatch(/eigene Adresse/)
  })

  it('shows the server message for a closed connection that names the login', async () => {
    const message =
      'Der Mailserver hat die Verbindung unerwartet geschlossen. Häufigste Ursache: Er verlangt eine Anmeldung (SMTP-AUTH).'
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ success: false, data: { success: false, error: message } }), {
            status: 200,
          }),
      ),
    )
    render(TabEmail, { props: { smtp: SMTP } })
    await fireEvent.click(testButton())
    expect(await screen.findByText(message)).toBeTruthy()
  })
})

// Issue 222: the test password can be read before it is sent.
describe('TabEmail.svelte — the test password can be shown (issue 222)', () => {
  it('has a button that shows the text and sends nothing', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(TabEmail, { props: { smtp: SMTP } })
    const field = screen.getByLabelText(/Passwort \(/) as HTMLInputElement
    const button = screen.getByRole('button', { name: 'Passwort anzeigen' })
    expect(button.getAttribute('aria-controls')).toBe(field.id)

    await fireEvent.click(button)
    expect(field.type).toBe('text')
    expect(button.getAttribute('aria-label')).toBe('Passwort verbergen')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
