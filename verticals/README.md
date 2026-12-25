# verticals/

A vertical is DATA: one directory per vertical holding

| file | content |
|---|---|
| `vertical.json` | `{schema_version, id, name, blueprint, start, wording, roles}` (file names fixed; all keys required) |
| `blueprint.json` | the org-unit tree (`orgUnits`), the offices (`seats`), optional custom kinds (`orgSchema`), optional Fraktion structure (`caucuses`, no members) and demo set (`demoSeeder`). With its own `orgSchema` a vertical may have several top-level bodies, bounded per kind by `rootMin`/`rootMax`; without one, exactly one. |
| `start.json` | what a new customer may begin with, in the shape of `blueprint.json`: very little, no example names. A vertical whose blueprint holds none may set `start` to `blueprint.json` and leave this file out. The seed does not read it. |
| `wording.de.json` | flat `terms` record merged into the tenant config (an operator's own term wins) |
| `roles.json` | the roles a member list may name, the membership each becomes, their capability ids |

The loader (`@gremion/member-import`, `loadVertical`) is id-generic and refuses a vertical that
points back into code (`blueprintRef`). The open core ships the `stura` vertical (decided 2026-10-27),
the `municipal` vertical (Gemeinderat, approved 2026-10-28) and the `university` vertical (university
committee); a distribution may drop further directories here: the tenant-create image copies this directory
to `/repo/verticals` (override with `GREMION_VERTICALS_DIR`). `verticals/**` is the one place that
may name a vertical (`packages/member-import/test/vertical-boundary.test.ts` holds that line). The
test fixture vertical lives in `packages/member-import/test/fixtures/`.

Container verbs (the engine of the executor's `import_members` and `seed_vertical` requests):
`tenant-create import-validate|import-apply|seed-vertical <slug> --vertical <id>`.
`tenant-create apply-structure <slug> --structure-json <file>` takes the units and offices a creation request
names, with the kinds and wording of the starting point it names. The creation of a customer runs it for a request that
carries them (`docs/runbooks/tenant-lifecycle.md`, "Create a tenant").
