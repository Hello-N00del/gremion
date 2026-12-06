# Handover module (Amtsuebergabe): kernel design

Date: 2026-12-06. Status: approved by the operator 2026-12-06. Plan row: TASK-154 (medium priority, needed before the
council turnover in March 2027).

This document carries the approved July 2026 handover design (StuRaOS fork,
`docs/planning/2026-07-12-handover-amtsuebergabe-design.md`, "the July design") into today's kernel. Where this
document is silent, the July design applies. Where they differ, this document wins.

## 1. Intent

Councils hand their offices over every year (one-year terms). Each turnover loses what the outgoing people know:
contacts, recurring obligations, open threads, where things are kept, what was never finished. The handover
module keeps that knowledge per office and turns the turnover into a guided procedure that ends in a record both
sides sign. It is the part of Gremion that free tools for councils do not offer, so it has to be trustworthy:
it must not be possible to fake a complete handover.

Success for March 2027: the pilot council can run its turnover inside Gremion. Each office with a track prepares
its handover, the successor reviews it, both sign, and the signed record can be printed or exported for the
archive and the finance audit (Rechnungspruefung).

## 2. Goals, non-goals, anti-goals

Goals
- Tracks per office, each with a living playbook that carries over from year to year (July design 3.1, 3.2).
- The handover event PREPARING -> READY -> HANDOFF -> SIGNED with the completeness gate and the documented-gap
  escape hatch (July 3.3).
- Signing exactly as designed (July 4): designated signatories proposed from ending and starting memberships and
  editable; outgoing attestation plus incoming acknowledgement as the floor; a witness plus a recorded
  "no successor" gap when there is no successor; optional countersignature per track; every signature records
  person, time and the capacity signed in. Operator decision 2026-12-06: "Signing as designed".
- An immutable snapshot at SIGNED, hash-linked into the kernel audit chain, exportable as PDF (July 3.4).
- Module contributions in v1: board (open cards of the unit, PRD-HND-004 Must), minutes (open resolutions and
  tasks of the unit), calendar (upcoming deadlines and recurring events of the unit), files (a link to the
  unit's folder, PRD-HND-002).

Non-goals (v1)
- Storing any secret. Operator decision 2026-12-06: the access and credentials section records only where each
  access lives and who holds it. It becomes a link to vault items once the vault module exists.
- A finance contribution that is switched on. Its declaration is designed (July 3.5 example) but finance is
  disabled on the pilot install; it ships later with finance.
- A first-class "term bundle" record. The end-of-term overview is a view over the individual events (July 7
  open question, decided here as a view; builder's call confirmed by the operator choosing approach C).
- A general wiki. Custom sections come only from a capped vocabulary of section types (July 3.2, 5.1).
- Visual design. Screens follow the existing kernel UI patterns; the operator may hand the look to Claude Design.

Anti-goals (would make it a failure even if it works)
- A handover that can reach SIGNED with a required section silently empty.
- A password, PIN or token stored in any handover field or snapshot.
- A signed snapshot whose content changes afterwards other than by a recorded redaction on an erasure request,
  or whose hash commitment changes or disappears before its retention window ends (see 5.2).
- A track or snapshot visible to people outside the office and its designated signatories and admins.

## 3. Constraints

- Kernel module shape: like `modules/board` and `modules/calendar`: `module.json` (schemaVersion 1) with its own
  per-customer database (`handover-postgres` or the lifecycle-owned database pattern calendar uses since fu7),
  `migrations/`, a leaf service in `src/`, the app part in `app/` loaded by gremion-ui through the overlay, tests
  in `test/`. Never edit the generated overlay copy.
- The module must be deselectable at runtime and at customer creation, and the kernel must boot without it
  (decision 2026-10-21). With handover off, no other module may fail.
- Cross-module data only through each module's own API or kernel events, never by reading another module's
  database.
- German text in du form; English through the catalogues (fu21, fu22). Internal product names stay as they are.
- Public repository: example.org style data in code, tests and docs.
- Retention: snapshots follow governance retention, not the audit-log security retention. Durations are
  configuration grounded in the council's rules; finance-bearing tracks inherit the finance profile (6 years from
  Entlastung) once finance contributes. Legal-hold framing to be confirmed with counsel before real handovers
  (July 5.3, 7).
- Must work on phones (the outgoing person often fills it in on the go): 44 px targets, 16 px inputs.

## 4. Approaches considered

- A. Port the fork code as a whole into `modules/handover` and patch it to the kernel. Fastest to a screen, but the
  fork assumes one shared database (direct joins to roles, the audit table and finance tables); in the kernel
  those joins break and each would be patched one by one. Rejected: that is where a port hides defects.
- B. Build fresh on the board pattern with the July design as the spec. Cleanest fit, but rewrites logic that
  already works and is tested. Rejected as needless work.
- C. New module on the board pattern; carry over the self-contained parts with their tests; build persistence and
  integrations fresh against kernel seams. Chosen by the operator 2026-12-06 ("C, as you pick").

## 5. Design

### 5.1 What is carried over from the fork (with its tests, adapted to the module layout)
From `StuRaOS/gremion-ui/src/lib/handover/` and `src/lib/server/handover/`:
- `handover-event-state.ts`: the state machine and its transition rules.
- `gate-view.ts`: the completeness gate (required sections, required module steps, documented gaps).
- `handover-labels.ts`, `handover-meta.ts`: labels and section metadata, moved into the module catalogue in
  du form plus English.
- `handover-pdf.ts`, `handover-export.ts`: the snapshot export.
- `handover-retention.ts`: the retention rules.
- `vault-refs.ts`: reworked into the rule that the access section holds locations and holders only and refuses
  content that looks like a secret (see 5.4).
Anything that imports gremion-ui core database helpers, finance code or the old manifest types is not carried
over as is; its logic is re-expressed against the seams in 5.2.

### 5.2 Built fresh against kernel seams
- Storage: the module's own database with the July 6 tables (track, track binding, section, event, event
  signatory, snapshot, module binding), written as the module's first migrations. The fork's 050-052 are the
  starting point for the schema, not files to copy.
- Org structure: as in July 3.1, a track binds to one or more committee roles (kernel `committee_roles`, an office
  such as Finanzreferat) or to a whole org unit when offices are not distinguished, or to nothing. Bindings store
  kernel ids, not display names, so renames do not break them.
- Turnover trigger and signatory proposal: for role-bound tracks from `role_assignments` start_date / end_date
  (kernel migration 0010 and the office-dates code under routes/members/committees): an assignment whose end
  date falls within a configurable window proposes an event; the outgoing signatory is that assignment's holder
  and the incoming one is the holder of the next assignment of the same role. For unit-bound tracks the
  proposal uses org_unit_members term dates and leaves the successor for a person to pick. Every proposal is
  editable.
- Signing (builder's call, recorded here): a signature needs a recent re-authentication through the kernel's
  existing step-up flow (as erasure and finance approvals use), so a left-open session cannot sign. The snapshot
  records that step-up took place.
- Audit and retention: the SIGNED transition writes a kernel audit entry carrying the snapshot hash. Retention
  follows the existing retention catalogue rows RC-HND-TRACK (2 years from office term end, record content
  erasable in place on request while the commitment stays) and RC-HND-SNAP (commitments, redactions and
  checkpoints on the audit window afterwards), profiles `rp-hnd-*`. "Immutable" therefore means: content never
  changes except by a recorded redaction on an erasure request; the hash commitment never changes. The July
  design's 6-year finance inheritance applies only once finance contributes.
- Authorisation: through the kernel authz client: a track is visible to members of its bound unit, the
  designated signatories of its events, and admins; editing the playbook needs membership of the unit; signing
  needs being a designated signatory.
- Module contributions: reuse the kernel's existing in-process contract, `registerDataProvider` /
  `getDataProvider` in gremion-ui `src/lib/server/modules/runtime-registry.ts` (the `finance:handover-facts` key
  of TASK-206-0 is the precedent): each contributing module registers a `<module>:handover-section` provider that
  returns its section for an org unit at a point in time: board (open cards), minutes (open action items of the
  unit's protocols plus the unit's resolutions passed in the current term, listed as context; no new
  "carried out" status is introduced), calendar (deadlines and recurring events in the next N months), files
  (the unit's folder link). Handover calls these while PREPARING and freezes the answers into the snapshot at SIGNED. A
  module that is switched off simply contributes nothing; its sections show "module not active on this
  install".
- Manifest declaration: the `handover` block of July 3.5 (section types, required steps, data categories and
  retention) lives in each contributing module's manifest; the module catalogue validates it.

### 5.3 Screens (behaviour, not look)
- Track list (per unit) and track page: the living playbook, past snapshots.
- Event page: the current state, the gate (what is missing), sections to fill, gaps to record, questions from the
  successor, signatories and their signatures.
- Snapshot page: read-only, export to PDF.
- End-of-term overview: all events of a term with their states (a view).
- Admin: create, bind and archive tracks; choose which module contributions a track uses; set countersignature.

### 5.4 Access and credentials section (location only)
Fields per entry: what the access is for, where it is kept (folder, safe, person), who holds it now, who should
hold it after the handover. The field refuses input that looks like a secret (long random strings, typical
password or IBAN-with-PIN patterns) with a plain message; the rule is a guard, not a promise, and the section's
help text says never to enter passwords. The vault module exists in the kernel but is disabled by default and is
being redesigned (brainpoolP256r1 + ML-KEM-768 with CatKDF, operator 2026-12-06); v1 ships location-only for
every customer, and linking vault items is a follow-up once the redesigned vault is enabled.

### 5.5 Existing kernel state the build must change
- `modules/handover/` already exists as a manifest-only placeholder (`database: null`, "TASK-205 adds app/"); the
  build fills it in rather than creating a new directory.
- Guards that pin handover as held back must be updated in the same change, each with its reason:
  `docs/pilot/module-defaults.md` and `scripts/check-pilot-module-defaults.mjs` (pilot set),
  `catalogue-map.ts`, `operator-modules.ts`, the 422 case in the module service test, `availability.ts`, and
  `gremion-ui/src/lib/modules/migration-block.test.ts` (the fork's 050-052 "ship nowhere"; they still ship
  nowhere: the module writes its own migrations).
- Enabling on an existing, active customer follows the board precedent: refused today; the build adds the
  enable path the operator chooses (section 7) with the per-customer isolation evidence board needed.

## 6. Left to the builder (in the plan)

- The exact per-customer database pattern (dedicated `handover-postgres` like board, or the lifecycle-owned
  database calendar uses), following whichever the kernel now prefers for new modules.
- The read endpoint shape for contributions and whether minutes (kernel core) exposes it from gremion-ui or a
  service.
- The turnover window default and how the proposal is surfaced (notification, dashboard card).
- The secret-pattern list for 5.4 and its tests.
- The order of work, so that a usable track plus manual handover with signing lands first and contributions
  follow.

## 7. Open for the operator or counsel

- Decided 2026-12-06: handover runs on the real council and on the test customer. The build adds the enable
  path for an existing, active customer with per-customer isolation evidence; it is proven on the test customer
  first, then switched on for the real council.
- Counsel: confirm the RC-HND-TRACK reading (2 years, erasable in place) before the first real handover.
- Whether a countersignature is the default for the Vorstand track on the pilot install (can be set per track).
