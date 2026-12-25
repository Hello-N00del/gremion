-- gremion:phase expand
-- 0073_term_reminder_sent.sql
-- Reminder mails for ending offices, for a customer whose roster lives in the kernel model. There
-- is no queue of future mails: the daily job reads the live offices (idt.tenure) and computes what
-- is due, and this table records what was tried and what was sent, so that each reminder goes out
-- once. One row per office term (tenure), kind of reminder, recipient and the end date the mail
-- was about: a changed end date is a new row, so it gets new reminders.
--
--   tenure_id    idt.tenure, without a foreign key (the public schema does not depend on idt)
--   kind         which reminder: 30, 14 or 7 days before the end, or the end day
--   sent_at      NULL until the mail server took the mail
--   tries        send attempts so far; the job stops at its limit
--   last_error   the class of the last fault (a code, never a message, a name or an address)
--
-- Rows are removed after the end date has passed (packages/tenant-store/src/lifecycle/purge.ts)
-- and at once when the recipient is erased (erasure/kernel-hook.ts). No trigger and no foreign
-- key: the purge run refuses a table that has one.
--
-- Tenant-local (db-per-tenant). No file-level BEGIN/COMMIT: the runner wraps each file.
-- Inverse:
--   DROP TABLE term_reminder_sent;
SET LOCAL lock_timeout = '5s';

CREATE TABLE term_reminder_sent (
  tenure_id             uuid        NOT NULL,
  kind                  text        NOT NULL CHECK (kind IN ('days_30', 'days_14', 'days_7', 'end_day')),
  recipient_keycloak_id text        NOT NULL,
  ends_on               date        NOT NULL,
  sent_at               timestamptz,
  tries                 integer     NOT NULL DEFAULT 0 CHECK (tries >= 0),
  last_error            text,
  PRIMARY KEY (tenure_id, kind, recipient_keycloak_id, ends_on)
);
