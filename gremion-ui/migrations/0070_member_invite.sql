-- gremion:phase expand
-- 0070_member_invite.sql
-- User management: the invitations made from inside the app.
--
--   member_invite  one row per invitation of an account that has no credential yet. It holds the account id Keycloak
--                  answered (never an address and never a name: both stay in Keycloak), the mail language, what was
--                  chosen at the invite (committee, standing, its basis, office, roles, committee admin) and where the
--                  invitation stands. The choices are applied to the kernel model before the mail goes out and are
--                  checked again each time.
--
--                  state       pending   claimed by a run of the invite flow and not finished
--                              applied   placed and the mail sent; open until the person has set up the account
--                              failed    a step did not finish (last_error_code); the same call completes it
--                              revoked   taken back
--                              expired   reserved for the retention job; the app computes expiry from expires_at
--                  claimed_at  when a run last took the row: a pending row older than the stale window is resumed
--                  placed      the ids this invitation created (membership, office term, grants) and the mail mark,
--                              so that a repeat does not write twice and a revoke ends exactly what was placed
--
-- One open invitation per account: the partial unique index is the claim that two runs compete for.
--
-- Personal references (for erasure and retention): kc_user_id and invited_by are Keycloak account ids, and the free
-- text `basis.note` may name people (docs/compliance/retention-catalogue.md, RC-IDT-INVITE).
--
-- Tenant-local (db-per-tenant). No file-level BEGIN/COMMIT: the runner wraps each file.
-- Inverse (this statement):
--   DROP TABLE member_invite;
SET LOCAL lock_timeout = '5s';

CREATE TABLE member_invite (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kc_user_id      text NOT NULL,
  language        text NOT NULL CHECK (language IN ('de', 'en')),
  unit_id         uuid,
  standing        text CHECK (standing IN ('elected', 'voting', 'non_voting')),
  basis           jsonb,
  seat_id         uuid,
  role_keys       text[] NOT NULL DEFAULT '{}',
  admin           boolean NOT NULL DEFAULT false,
  invited_by      uuid NOT NULL,
  invited_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  state           text NOT NULL CHECK (state IN ('pending', 'applied', 'revoked', 'expired', 'failed')),
  applied_at      timestamptz,
  resend_count    int NOT NULL DEFAULT 0,
  last_error_code text,
  claimed_at      timestamptz NOT NULL DEFAULT now(),
  placed          jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE UNIQUE INDEX member_invite_open_account_idx ON member_invite (kc_user_id) WHERE state IN ('pending', 'applied', 'failed');
CREATE INDEX member_invite_state_idx ON member_invite (state, invited_at);
