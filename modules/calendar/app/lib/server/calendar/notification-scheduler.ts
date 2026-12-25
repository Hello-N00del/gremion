import cron from 'node-cron'
import { m } from '$lib/i18n/paraglide/messages.js'
import { getKeycloakAdminClientForCurrentTenant, KcInvalidIdError } from '$lib/server/keycloak-admin'
import { forEachActiveTenant } from '$lib/server/tenant/worker-fleet'
import { getTenant } from '$lib/server/tenant/context'
import { getTenantMailContext } from '$lib/server/mail/tenant-mail'
import { listDueNotifications, markNotificationSent, markNotificationFailed } from '../governance/governance-db'
import { claimTermReminder, listEndingOffices, markTermReminderFailed, markTermReminderSent, remindersFromLiveOffices } from '../governance/governance-db'
import type { ScheduledNotification, TermReminderKind } from '../governance/governance-db'

export interface EmailSender {
  sendEmail(to: string, subject: string, body: string): Promise<void>
}

const TEXTS = {
  term_reminder: { subject: m['mail.reminder.termEnding.subject'], body: m['mail.reminder.termEnding.body'] },
  grace_start: { subject: m['mail.reminder.graceStart.subject'], body: m['mail.reminder.graceStart.body'] },
  grace_expiry: { subject: m['mail.reminder.graceEnd.subject'], body: m['mail.reminder.graceEnd.body'] }
} satisfies Record<ScheduledNotification['type'], unknown>

/**
 * The mail for one notification type: German first, English below. A scheduled
 * run has no request, so there is no reader's language to follow. It states
 * neither an office nor a date: the record carries neither.
 */
function composeMail(type: ScheduledNotification['type'], host: string): { subject: string; body: string } {
  const { subject, body } = TEXTS[type]
  const url = `https://${host}/members`
  const locales = ['de', 'en'] as const
  return {
    subject: `Gremion: ${locales.map((locale) => subject({}, { locale })).join(' / ')}`,
    body: locales
      .map((locale) => `${body({}, { locale })}\n${m['mail.reminder.membersPage']({ url }, { locale })}`)
      .join('\n\n')
  }
}

// ── Reminders computed from the live offices (roster.source = kernel) ─────────

/** Each kind is due from this many days before the end date; the nearest one reached counts. */
const LEAD_DAYS = [['end_day', 0], ['days_7', 7], ['days_14', 14], ['days_30', 30]] as const
const LONGEST_LEAD_DAYS = 30
/** A missed end day is caught up this long. The purge keeps a record longer (purge.ts), so a sent mail cannot come due again. */
const CATCH_UP_DAYS = 6
const DAY_MS = 86_400_000

const BERLIN_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' })
const WRITTEN_DATE = {
  de: new Intl.DateTimeFormat('de-DE', { dateStyle: 'long', timeZone: 'UTC' }),
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' })
}

const addDays = (day: string, days: number): string => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10)

/**
 * The one reminder that is due on `today` for a term ending on `endsOn` (both YYYY-MM-DD), or none.
 * After missed runs only the nearest kind is due, never the earlier ones beside it.
 */
export function dueTermReminder(endsOn: string, today: string) {
  const left = (Date.parse(endsOn) - Date.parse(today)) / DAY_MS
  if (left < -CATCH_UP_DAYS) return null
  return LEAD_DAYS.find(([, lead]) => left <= lead)?.[0] ?? null
}

function composeTermMail(
  kind: TermReminderKind,
  term: { office: string; body: string; endsOn: string },
  host: string
): { subject: string; body: string } {
  const subject = kind === 'end_day' ? m['mail.reminder.graceEnd.subject'] : m['mail.reminder.termEnding.subject']
  const url = `https://${host}/members`
  const locales = ['de', 'en'] as const
  return {
    subject: `Gremion: ${locales.map((locale) => subject({}, { locale })).join(' / ')}`,
    body: locales
      .map((locale) => {
        const date = WRITTEN_DATE[locale].format(Date.parse(term.endsOn))
        const text = m['mail.reminder.term.body']({ office: term.office, body: term.body, date }, { locale })
        return `${text}\n${m['mail.reminder.membersPage']({ url }, { locale })}`
      })
      .join('\n\n')
  }
}

/** The code of a mail fault, never its message: that can repeat the address. */
function faultClass(err: unknown): string {
  const { responseCode, code } = (err ?? {}) as { responseCode?: unknown; code?: unknown }
  if (typeof responseCode === 'number') return `smtp_${responseCode}`
  if (typeof code === 'string') return code
  return err instanceof Error ? err.name : typeof err
}

/** Mails each holder of an ending office the reminder that is due, once. The holder is the only recipient. */
export async function processTermReminders(sender: EmailSender, now = new Date()): Promise<void> {
  const today = BERLIN_DAY.format(now)
  const offices = await listEndingOffices({ from: addDays(today, -CATCH_UP_DAYS), today, to: addDays(today, LONGEST_LEAD_DAYS) })
  // A null host is a reject signal: no link is built from anything else.
  const host = getTenant().primaryHost
  if (!host) {
    console.error('[notification-scheduler] term reminders wait: the customer has no host to link to')
    return
  }

  for (const office of offices) {
    const kind = dueTermReminder(office.endsOn, today)
    if (!kind) continue
    const label = `[notification-scheduler] term reminder ${kind} for tenure ${office.tenureId}`
    // A record that cannot be read or written must not cost the other offices their mail for the day.
    try {
      await remindHolder(sender, office, kind, host, label)
    } catch (err) {
      console.error(`${label} interrupted: ${faultClass(err)}`)
    }
  }
}

async function remindHolder(
  sender: EmailSender,
  office: Awaited<ReturnType<typeof listEndingOffices>>[number],
  kind: TermReminderKind,
  host: string,
  label: string
): Promise<void> {
  const recipient = await resolveRecipient(office.holderId)
  if (recipient.kind === 'unreachable') {
    console.error(`${label} skipped on this run: the directory could not be read (${recipient.errorClass})`)
    return
  }

  const key = { tenureId: office.tenureId, kind, recipientId: office.holderId, endsOn: office.endsOn }
  if (!(await claimTermReminder(key))) return

  if (recipient.kind === 'undeliverable') {
    console.error(`${label} not sent: ${recipient.reason}`)
    await markTermReminderFailed(key, recipient.reason)
    return
  }

  const mail = composeTermMail(kind, office, host)
  try {
    await sender.sendEmail(recipient.address, mail.subject, mail.body)
  } catch (err) {
    console.error(`${label} not sent: ${faultClass(err)}`)
    await markTermReminderFailed(key, faultClass(err))
    return
  }

  try {
    await markTermReminderSent(key)
  } catch (err) {
    // The mail is gone. Unrecorded, it is sent again on the next run: better than dropping one.
    console.error(`${label} sent, but not recorded (${faultClass(err)}): it may be sent again`)
  }
}

/** Three outcomes that must not be confused: send, give up, or try again. */
type Recipient =
  | { readonly kind: 'address'; readonly address: string }
  | { readonly kind: 'undeliverable'; readonly reason: string }
  | { readonly kind: 'unreachable'; readonly errorClass: string }

/**
 * The record holds the account id; the address is read from the directory of the
 * current customer. The reasons name no person, and an unreachable directory is
 * reported as the error class only, because its messages can repeat one.
 */
async function resolveRecipient(accountId: string): Promise<Recipient> {
  const gone = { kind: 'undeliverable', reason: 'the account no longer exists' } as const
  try {
    const user = await getKeycloakAdminClientForCurrentTenant().getUser(accountId)
    if (!user.enabled) return { kind: 'undeliverable', reason: 'the account is disabled' }
    if (!user.email) return { kind: 'undeliverable', reason: 'the account has no mail address' }
    return { kind: 'address', address: user.email }
  } catch (err) {
    // getUser() answers a missing account with exactly this message; a timeout
    // is a plain Error too, so the class alone does not tell them apart.
    if (err instanceof KcInvalidIdError || (err instanceof Error && err.message === 'User not found')) return gone
    return { kind: 'unreachable', errorClass: err instanceof Error ? err.name : typeof err }
  }
}

/** A mail server's answer can repeat the address: it goes neither into the log nor into the stored reason. */
function withoutAddresses(text: string): string {
  return text.replace(/[^\s<>()"',;:]+@[^\s<>()"',;:]+/g, '[address]')
}

/** Connection faults of the mail transport (nodemailer codes): the server may well answer on a later run. */
const SHORT_FAULT_CODES: ReadonlySet<string> = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS'])

/** A server that answered decides by its answer (4xx: try later); without an answer, the kind of connection fault does. */
function isShortMailFault(err: unknown): boolean {
  const { responseCode, code } = (err ?? {}) as { responseCode?: unknown; code?: unknown }
  if (typeof responseCode === 'number') return responseCode >= 400 && responseCode < 500
  return typeof code === 'string' && SHORT_FAULT_CODES.has(code)
}

/**
 * How long a queued row stays due through short faults: the record counts no attempts, so its age
 * is the limit. The longest lead a reminder has is 30 days, so a row queued late for its date still
 * gets further runs.
 */
const RETRY_DAYS = 31

async function markFailed(notification: ScheduledNotification, reason: string): Promise<void> {
  // Make the failure visible. listDueNotifications() filters on
  // `failed_at IS NULL`, so marking a notification failed removes it from
  // the queue for good — without a log line the only trace of a permanently
  // undelivered term/grace notification was a DB column nobody reads.
  console.error(
    `[notification-scheduler] ${notification.type} notification ${notification.id} ` +
      `(assignment ${notification.role_assignment_id}) failed to send: ${reason}`
  )
  try {
    await markNotificationFailed(notification.id, reason)
  } catch (persistErr) {
    // Losing the reason must neither be silent nor abort the rest of the
    // batch: an unhandled throw here would skip every remaining due
    // notification for this tenant on this tick.
    const persistMessage = persistErr instanceof Error ? persistErr.message : String(persistErr)
    console.error(
      `[notification-scheduler] ${notification.type} notification ${notification.id} ` +
        `(assignment ${notification.role_assignment_id}) could not persist failure_reason: ${persistMessage}`
    )
  }
}

/** A notification left as it is stays due, so the next run takes it up again. */
function logStaysDue(notification: ScheduledNotification, why: string): void {
  console.error(
    `[notification-scheduler] ${notification.type} notification ${notification.id} ` +
      `(assignment ${notification.role_assignment_id}) stays due: ${why}`
  )
}

export async function processDueNotifications(sender: EmailSender): Promise<void> {
  const due = await listDueNotifications()

  for (const notification of due) {
    // A null host is a reject signal: no link is built from anything else.
    const host = getTenant().primaryHost
    if (!host) {
      logStaysDue(notification, 'the customer has no host to link to')
      continue
    }

    const recipient = await resolveRecipient(notification.recipient_keycloak_id)
    if (recipient.kind === 'unreachable') {
      logStaysDue(notification, `the directory could not be read (${recipient.errorClass})`)
      continue
    }
    if (recipient.kind === 'undeliverable') {
      await markFailed(notification, recipient.reason)
      continue
    }

    const mail = composeMail(notification.type, host)
    // sendEmail and markNotificationSent are handled in separate try/catch
    // blocks: they fail in different ways and must not be conflated. If
    // sendEmail itself throws, nothing was delivered — that is a genuine send
    // failure. If sendEmail resolves but markNotificationSent then throws
    // (e.g. a transient DB error), the email WAS delivered; treating that as
    // a send failure would misreport it in the log and, worse, permanently
    // mark as failed a notification the recipient already received.
    try {
      await sender.sendEmail(recipient.address, mail.subject, mail.body)
    } catch (err) {
      const reason = withoutAddresses(err instanceof Error ? err.message : String(err))
      const age = Date.now() - new Date(notification.scheduled_for).getTime()
      if (isShortMailFault(err) && age < RETRY_DAYS * 86_400_000) logStaysDue(notification, reason)
      else await markFailed(notification, reason)
      continue
    }

    try {
      await markNotificationSent(notification.id)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // The email was already sent, so this must stay retryable rather than
      // permanently failed: at-least-once delivery (a possible duplicate
      // reminder on the next tick) is the safer failure mode than silently
      // dropping a notification whose email the recipient already got.
      console.error(
        `[notification-scheduler] ${notification.type} notification ${notification.id} ` +
          `(assignment ${notification.role_assignment_id}) sent, but could not record sent_at: ${message} ` +
          `— it may be sent again on the next tick`
      )
    }
  }
}

let _started = false

/** Start the daily cron job. Call once from hooks.server.ts. */
export function startNotificationScheduler(): void {
  if (_started) return
  _started = true
  // Every day at 07:00.
  // P2.1b T4: every tick drains the due notifications per ACTIVE tenant inside
  // that tenant's explicit runWithTenant scope — forEachActiveTenant provides
  // per-(worker, tenant) single-flight + per-tenant try/catch + structured log.
  // SP-2 §2.5: the sender is now resolved PER TENANT at tick time from the mail
  // seam (was a boot-injected default-tenant transport). Every active tenant with
  // its own configured SMTP sends from ITS identity; an unconfigured tenant is
  // skipped (logged per tick, with its slug) instead of riding tenant-1's transport.
  cron.schedule('0 7 * * *', () =>
    forEachActiveTenant('notification-scheduler', async () => {
      const mail = getTenantMailContext()
      if (!mail.configured) {
        console.info(`[notification-scheduler] tenant ${getTenant().slug} SMTP not configured — skipping tick`)
        return
      }
      const sender: EmailSender = {
        sendEmail: (to, subject, body) =>
          mail.transport.sendMail({ from: mail.from, to, subject, text: body }).then(() => void 0),
      }
      // Never both: queued rows left from before a roster moved would mail the same term twice.
      if (await remindersFromLiveOffices()) await processTermReminders(sender)
      else await processDueNotifications(sender)
    }),
  )
}
