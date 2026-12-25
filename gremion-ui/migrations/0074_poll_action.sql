-- gremion:phase expand
-- 0074_poll_action.sql
-- Chat polls whose result does something: whoever creates the poll says what happens after its end.
--
--   poll_action  one waiting row per such poll. It holds no question, answer text, vote, count or name: those
--                stay in the chat.
--
--                  id          also the id under which the event, the card and the room message are written
--                  room_id,
--                  event_id    the poll
--                  unit_id     the committee of the room
--                  created_by  the creator's Keycloak account id
--                  kind        meeting or task
--                  plan        what was chosen at creation, by answer id (rule.ts of the messaging module)
--                  run_at      when to look next; NULL = the row is closed
--                  claim       the run that is working on the row
--                  give_up_at  when the job stops trying; first set at the first claim: 24 hours later
--                  decision    the winning answer id, kept before anything is written
--                  outcome,
--                  target_id,
--                  target_day  what happened, and where to link
--
-- created_by and plan are emptied when the row closes. An erasure of the creator empties created_by earlier,
-- and in `plan` the title and the place; the dates stay.
--
-- Personal references (for erasure and retention): created_by; the title and the place in `plan` are free text
-- (docs/compliance/retention-catalogue.md, RC-MSG-ACTION).
--
-- Tenant-local (db-per-tenant). No file-level BEGIN/COMMIT: the runner wraps each file.
-- Inverse (this statement):
--   DROP TABLE poll_action;
SET LOCAL lock_timeout = '5s';

CREATE TABLE poll_action (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id     text NOT NULL,
  event_id    text NOT NULL,
  unit_id     uuid NOT NULL,
  created_by  text,
  kind        text NOT NULL CHECK (kind IN ('meeting', 'task')),
  plan        jsonb,
  run_at      timestamptz,
  claim       uuid,
  give_up_at  timestamptz,
  decision    text,
  outcome     text,
  target_id   text,
  target_day  date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, event_id)
);

CREATE INDEX poll_action_due_idx ON poll_action (run_at) WHERE run_at IS NOT NULL;
