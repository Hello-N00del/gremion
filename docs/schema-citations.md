# What the SCHEMA citations mean

Comments, tests and contract descriptions cite a document called `SCHEMA` or `SCHEMA-gremion.md`.
It is not in this repository. **This page was written from the code and the tests**, on
2026-12-25. For the citations by section, record, name and line it says what the cited part stands
for in this tree now, and where.
It is not a copy of that document and does not tell what the document said. Where the code and
this page differ, the code is right. A file that says it took statements "verbatim" from
`SCHEMA` is repeating its own header; this page could not compare them.

The other marks in comments (`TASK-…`, `PRD-…` and so on) are listed in the
[glossary](./glossary.md#marks-in-comments-and-tests).

## Sections

### §0.1: names of databases and tenants

- Each customer has a kernel database `t_<tenant id as 32 hex digits>__kernel`, with the roles
  `k_<hex>_owner`, `k_<hex>_app` and `k_<hex>_purger`:
  [`kernel.ts`](../packages/tenant-store/src/lifecycle/kernel.ts) (`kernelRoles`).
- The platform database is `gremion_platform`. It is on the closed list of databases that belong
  to no customer: [`runtime.ts`](../packages/module-catalogue/src/runtime.ts)
  (`KERNEL_PLATFORM_DATABASES`).
- A tenant token matches `^[a-z][a-z0-9_]{2,39}$`:
  [`slug.ts`](../packages/provisioning/src/slug.ts) (`TENANT_TOKEN`),
  [`principals.mjs`](../ops/vendor-mail/principals.mjs) (`TOKEN_RE`, which cites 0.1) and
  [`governance.ts`](../packages/tenant-store/src/lifecycle/governance.ts) (which cites 0.6 for
  the same rule).
- The provisioning ledger has no step kind for suspending a customer, which is what
  [`tenant-provision.ts`](../gremion-ui/scripts/tenant-provision.ts) cites 0.1 for. Its kinds:
  [`0015`](../packages/tenant-store/src/lifecycle/platform-migrations/0015_plt_provisioning_step_governance.sql).

### §0.4: rows that are never deleted

The trigger functions `idt.refuse_delete()` and `idt.refuse_truncate()` raise an error on
`DELETE` and `TRUNCATE`. Tables such as `idt.body` and `idt.org_unit` carry them:
[`0002_idt_plumbing_structure.sql`](../services/kernel-api/migrations/bodies/0002_idt_plumbing_structure.sql).

### §0.6: the standard tables of a service database

[`plumbing.sql`](../packages/events/sql/plumbing.sql) is the template. For one context code it
creates:

- `database_binding`: one row naming the customer, the tenant token and the context. It has no
  row level security, because a transaction reads it to learn which customer it works for.
- the functions `current_customer_id()` and `touch_row()`.
- `outbox`, `inbox`, `applied_aggregate_version` and `job`, with row level security forced on
  `customer_id`.

Around the template:

- A service copies the rendered text byte for byte as the start of one of its migrations:
  governance in
  [`0001_gov_setup.sql`](../services/governance/migrations/0001_gov_setup.sql), kernel-api in
  [`0002_idt_plumbing_structure.sql`](../services/kernel-api/migrations/bodies/0002_idt_plumbing_structure.sql).
  `checkPlumbingMigration` in [`plumbing.ts`](../packages/events/src/plumbing.ts) checks it.
  The header of the template says "a service's first migration", which is not true for kernel-api. It
  stays as it is, because the locked migrations carry that text.
- A transaction sets its customer from `database_binding` first
  ([`db.ts`](../packages/events/src/db.ts), `inTenantTx`).
- A consumer that reaches people records `skipped_test` for an event of a test run
  ([`consumer.ts`](../packages/events/src/consumer.ts), `reachesPeople`).
- The governance database's row is written by `bindGovernanceDatabase`
  ([`governance.ts`](../packages/tenant-store/src/lifecycle/governance.ts)).
- The migration ledger (`idt.schema_migration`, `gov.schema_migration`) is not part of the
  template: the migration runner creates it
  ([`runner.ts`](../packages/tenant-store/src/runner.ts), `ledgerDdl`).
- Some statements attributed to §0.6 are refused by the migration lint (anonymous `DO` blocks,
  `REVOKE`); an excerpt is a test fixture,
  [`schema-verbatim.sql`](../packages/events/test/fixtures/schema-verbatim.sql).

### §0.10: what a migration may do

A new migration declares its phase on its first line: `expand`, `migrate` or `contract`, and sets
`lock_timeout` before it takes a lock. `expand` is an allow-list: a statement that is not on it, or
that cannot be parsed, is refused; a `DO` block is one of those. A `CHECK` added to an existing
table has to be `NOT VALID`. A foreign key added to an existing table is accepted only when it is
named, `NOT VALID` and points to a table the same file creates.

Not every shipped file reads like that. A file locked before the phase header existed takes its
phase from
[`expand-contract-baseline.json`](../scripts/migrations/runner/expand-contract-baseline.json),
and [`lint-waivers.json`](../scripts/migrations/runner/lint-waivers.json) lists the locked files
for which a rule is waived. Code: [`lint.mjs`](../scripts/migrations/runner/lint.mjs); rules in
prose: its [README](../scripts/migrations/runner/README.md).

### §1, §1.1, §1 items 7 and 8: the platform database

- §1.1: the shared trigger functions of the platform database are written out per schema and not in a
  loop. `plt` gets `touch_row()` and `refuse_update()` in
  [`0001_plt_setup.sql`](../packages/tenant-store/src/lifecycle/platform-migrations/0001_plt_setup.sql),
  `ops` gets the same pair and `freeze_terminal()` in
  [`0006_ops_setup.sql`](../packages/tenant-store/src/lifecycle/platform-migrations/0006_ops_setup.sql),
  and `oac` has only `refuse_update()` of that pair
  ([`0013`](../packages/tenant-store/src/lifecycle/platform-migrations/0013_oac_access_record.sql)).
- §1 item 7: some references carry no foreign key (marked `xref` in column comments), for
  example `plt.module_enablement.dpia_decision_id`
  ([`0002`](../packages/tenant-store/src/lifecycle/platform-migrations/0002_plt_module.sql)).
- §1 item 8: the platform database has one migration folder,
  [`platform-migrations/`](../packages/tenant-store/src/lifecycle/platform-migrations), run by
  `runMigrations` of `@gremion/tenant-store`.

### §IDT: a person's language preference

The adapter [`locale-preference-pg.ts`](../gremion-ui/src/lib/i18n/server/locale-preference-pg.ts)
does each read and write of `idt.preference` and `idt.customer_setting` in one transaction whose
first statement sets `gremion.customer_id`, so that row level security limits it to the
customer.
Tables:
[`0003`](../services/kernel-api/migrations/bodies/0003_idt_person_membership_tenure.sql).

### §2.1, §2.19, §2.21: the governance database

"Part 2" in the citations means this schema, `gov`.

All in [`0001_gov_setup.sql`](../services/governance/migrations/0001_gov_setup.sql) and its
tests.

- §2.1: the plumbing tables of `gov`. The file starts with the §0.6 template instead.
- §2.19: the grants to `gov_app` and `gov_purger`.
- §2.21: the removal of one test run, the function `gov.remove_test_run`. The tests also call
  two scripts "2.21 regression 1 and 2",
  [`regression-1.sql`](../packages/tenant-store/test/fixtures/governance/regression-1.sql) and
  [`regression-2.sql`](../packages/tenant-store/test/fixtures/governance/regression-2.sql):
  [`gov-migration.test.ts`](../packages/tenant-store/test/t084/gov-migration.test.ts) runs both
  as the owner role and checks that no meeting is left behind.
- "section 3": two column comments say that a foreign key to `gov.resolution` is "added by section
  3", `external_ref_resolution_id_body_id_fkey` and `quorum_check_resolution_id_body_id_fkey`. This
  tree has neither the table nor the two keys; the columns `resolution_id` exist without them.

### Naming rule 19

As the lint applies it: a foreign key that an `expand` migration adds to an existing table has
a name
([`lint.mjs`](../scripts/migrations/runner/lint.mjs), `isNewTableForeignKeyNotValid`).

## Record names (`DB-…`)

A name such as `DB-PLT-MODULE-ENABLEMENT` stands for one table, here
`plt.module_enablement`. The part after `DB-` is the schema, the rest names the table; table
comments in the migrations carry the name. It is not always the table name letter for letter:
`DB-IDT-GRANT` is `idt.authz_grant`, `DB-IDT-ORGUNITKIND` is `idt.org_unit_kind`,
`DB-IDT-BINDING` is `idt.database_binding`. `DB-<CTX>-SCHEMA-MIGRATION` is the migration ledger
of a database.

Some names have no table in this tree, among them:

| Record | What the tree holds instead |
|---|---|
| `DB-OPS-MIGRATION-DUMP` | one line per event in `ledger.jsonl`: [`ledger.ts`](../packages/tenant-store/src/dump/ledger.ts) |
| `DB-OPS-RUNBOOK-PROCEDURE-RUN` | the column names a runbook's run record has to show: [`runbook.bats`](../test/host/runbook.bats) (`RUN_RECORD_COLUMNS`) |
| `DB-IDT-IMPORTROW` | the values of its `validation_result` are the rejection reasons of the member list check, except `role_changed`, which is refused when the list is applied: [`validate.ts`](../packages/member-import/src/validate.ts) |
| `DB-OPS-TEST-RUN`, `DB-OPS-RETENTION-PROFILE`, `DB-TNT-CUSTOMER`, `DB-OAC-OPERATOR` | only referred to, mostly in `xref` column comments |

## Constraint and column names

A citation such as `SCHEMA motion_submitted_check` or `SCHEMA gov.meeting.location` names a
constraint or a column. It is defined under that name in a migration:

| Names | Defined in |
|---|---|
| `module_…_check` (module, version, enablement) | [`0002_plt_module.sql`](../packages/tenant-store/src/lifecycle/platform-migrations/0002_plt_module.sql) |
| `isolation_test_result_…_check` | [`0007`](../packages/tenant-store/src/lifecycle/platform-migrations/0007_plt_isolation_test_result.sql) |
| `dpia_decision_…_check` | [`0008`](../packages/tenant-store/src/lifecycle/platform-migrations/0008_ops_dpia_decision.sql) |
| `meeting_…`, `agenda_item_…`, `invitation_…`, `notice_override_…`, `motion_…` and `gov.<table>.<column>` | [`0001_gov_setup.sql`](../services/governance/migrations/0001_gov_setup.sql) |

Four citations are about rules and not about a definition of that name:

- `customer_slug_check`: no constraint has exactly this name. The rule is `CUSTOMER_SLUG` in
  [`slug.ts`](../packages/provisioning/src/slug.ts). `provisioning_request_customer_slug_check`
  ([`0009`](../packages/tenant-store/src/lifecycle/platform-migrations/0009_plt_provisioning_request.sql))
  and `access_record_customer_slug_check`
  ([`0013`](../packages/tenant-store/src/lifecycle/platform-migrations/0013_oac_access_record.sql))
  check the same pattern, a length of 3 to 30, and refuse the name `platform`. The column of the
  tenant list checks a looser form
  ([`001_tenant_registry.sql`](../gremion-ui/migrations-control/001_tenant_registry.sql)).
- "context code": the list `OWNING_CONTEXT_CODES` in
  [`catalogue-rows.ts`](../packages/provisioning/src/catalogue-rows.ts), which repeats the
  check `module_owning_context_code_check`.
- "key shape": the pattern of a capability key, `capability_capability_key_check` in
  [`0004_idt_role_capability.sql`](../services/kernel-api/migrations/authz/0004_idt_role_capability.sql).
- "generated column": `gov.motion.is_late`, computed from `submitted_at` and
  `deadline_snapshot`, and `plt.provisioning_step.step_order`, computed from the step kind
  ([`0004`](../packages/tenant-store/src/lifecycle/platform-migrations/0004_plt_provisioning_step.sql)).

## Line numbers

A bare number (`SCHEMA 1776`, `SCHEMA:4784`, `SCHEMA ~2602`) is a line of the missing file and
cannot be followed. This is what the citing places are about:

| Lines | Subject | In this tree |
|---|---|---|
| 148-160 | ledger columns `phase` and `release_ref` | [`runner.ts`](../packages/tenant-store/src/runner.ts) |
| 1385, 1473, 1709 | `plt.module`, `plt.module_version`, `plt.module_enablement` | [`0002`](../packages/tenant-store/src/lifecycle/platform-migrations/0002_plt_module.sql) |
| 1432-1457, 1512-1515, 1756-1763 | `plt.isolation_test_result` and the foreign keys to it | [`0007`](../packages/tenant-store/src/lifecycle/platform-migrations/0007_plt_isolation_test_result.sql) |
| 1776, 1788 | `dpia_decision_id` has no foreign key | [`0002`](../packages/tenant-store/src/lifecycle/platform-migrations/0002_plt_module.sql), [`0008`](../packages/tenant-store/src/lifecycle/platform-migrations/0008_ops_dpia_decision.sql) |
| 1798-1825 | `plt.provisioning_step` | [`0004`](../packages/tenant-store/src/lifecycle/platform-migrations/0004_plt_provisioning_step.sql) |
| 1842-1873, 1891-1917 | `plt.scheduled_job`, `plt.job_run` | [`0005`](../packages/tenant-store/src/lifecycle/platform-migrations/0005_plt_scheduled_job.sql) |
| 2420-2446 | `ops.dpia_decision` | [`0008`](../packages/tenant-store/src/lifecycle/platform-migrations/0008_ops_dpia_decision.sql) |
| about 2602 | `DB-OPS-MIGRATION-DUMP` | [`ledger.ts`](../packages/tenant-store/src/dump/ledger.ts) |
| 3331 | the body kinds | [`kinds.ts`](../services/kernel-api/src/bodies/kinds.ts) |
| 4783-5034, 5071-6682 | plumbing tables and tables of `gov` | [`0001_gov_setup.sql`](../services/governance/migrations/0001_gov_setup.sql) |
| 4784 | the lint requires `lock_timeout` | [`lint.mjs`](../scripts/migrations/runner/lint.mjs) |
| 6170 | a motion's target meeting can be empty | `gov.motion.target_meeting_id` in [`0001_gov_setup.sql`](../services/governance/migrations/0001_gov_setup.sql) |
| 6712-6751, 6917-6961 | the grants and the test-run removal function | §2.19 and §2.21 above |
