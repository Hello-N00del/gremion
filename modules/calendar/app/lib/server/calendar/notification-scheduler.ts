import cron from 'node-cron'
import { m } from '$lib/i18n/paraglide/messages.js'
import { getKeycloakAdminClientForCurrentTenant, KcInvalidIdError } from '$lib/server/keycloak-admin'
import { forEachActiveTenant } from '$lib/server/tenant/worker-fleet'
import { getTenant } from '$lib/server/tenant/context'
import { getTenantMailContext } from '$lib/server/mail/tenant-mail'
import { listDueNotifications, markNotificationSent, markNotificationFailed } from '../governance/governance-db'
import type { ScheduledNotification } from '../governance/governance-db'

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
      await markFailed(notification, withoutAddresses(err instanceof Error ? err.message : String(err)))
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

/** Start the weekly cron job. Call once from hooks.server.ts. */
export function startNotificationScheduler(): void {
  if (_started) return
  _started = true
  // Every Monday at 07:00.
  // P2.1b T4: every tick drains the due notifications per ACTIVE tenant inside
  // that tenant's explicit runWithTenant scope — forEachActiveTenant provides
  // per-(worker, tenant) single-flight + per-tenant try/catch + structured log.
  // SP-2 §2.5: the sender is now resolved PER TENANT at tick time from the mail
  // seam (was a boot-injected default-tenant transport). Every active tenant with
  // its own configured SMTP sends from ITS identity; an unconfigured tenant is
  // skipped (logged per tick, with its slug) instead of riding tenant-1's transport.
  cron.schedule('0 7 * * 1', () =>
    forEachActiveTenant('notification-scheduler', async () => {
      const mail = getTenantMailContext()
      if (!mail.configured) {
        console.info(`[notification-scheduler] tenant ${getTenant().slug} SMTP not configured — skipping tick`)
        return
      }
      await processDueNotifications({
        sendEmail: (to, subject, body) =>
          mail.transport.sendMail({ from: mail.from, to, subject, text: body }).then(() => void 0),
      })
    }),
  )
}
