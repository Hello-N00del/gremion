// gremion-ui/scripts/tenant-provision-structure.ts
// The verb that writes the structure of a creation request (units and offices) into a customer that is not live yet.
// The work is in src/lib/server/tenant/provisioner/apply-structure.ts; this file reads the request, checks it and picks
// the customer's context. The dispatcher tenant-provision.ts holds one import, the case line and the usage text.
//
//   apply-structure <slug> --structure-json <file>
//       The file holds the request's `structure` field. STDOUT: ONE JSON line, its `status` one of
//         applied  the customer holds exactly the tree of the request; counts of what was written and found
//         kept     the customer holds something else: nothing was written; `difference` says what, by position
//         skipped  the customer has been live: nothing was read and nothing written
//         refused  the tree breaks a rule: nothing was written; `problems` says which, by position
//       Exit 1 for refused and for a failure, 0 otherwise. No line names a unit or an office. A vertical of the image
//       that does not load is a failure (its message on stderr, no JSON line), not a refusal of the request.
import { readdirSync, readFileSync } from 'node:fs'
import type { Vertical } from '@gremion/member-import'
import { checkStructure, tokenFor } from '@gremion/provisioning'
import { configPathForTenant, getTenantById } from '../src/lib/server/tenant/registry'
import { applyStructureTree, readExistingStructure, structureSource } from '../src/lib/server/tenant/provisioner/apply-structure'
import { inProvisioningContext } from '../src/lib/server/tenant/provisioner/customer-adapters'
import { orgStoreForCurrentTenant } from '../src/lib/server/tenant/provisioner/member-import-kernel'
import { seedModulesFor } from '../src/lib/server/tenant/provisioner/seed-modules'
import { readVertical, VERTICAL_ID, verticalsDir, type ImportVerbContext } from './tenant-provision-import'

export const STRUCTURE_VERBS: ReadonlySet<string> = new Set(['apply-structure'])

export const STRUCTURE_USAGE = `  apply-structure <slug> --structure-json <file>   (a creation request's units and offices; a customer not live yet)`

export type StructureVerbContext = Pick<ImportVerbContext, 'withLive' | 'writeConfigFile' | 'reqFlag' | 'positional' | 'usage' | 'log'>

function print(r: { status: string } & Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(r)}\n`)
  if (r.status === 'refused') process.exitCode = 1
}

/**
 * The starting point the request names; null when it names none. undefined: the id is malformed or the verticals folder
 * holds no vertical of that id. A folder that cannot be listed and a vertical that does not load throw. request-verify
 * reads it with this function too.
 */
export function startOf(request: unknown): Vertical | null | undefined {
  const id = (request as { start?: unknown } | null)?.start
  if (typeof id !== 'string') return null // none, or not an id: checkStructure says which
  if (!VERTICAL_ID.test(id) || !readdirSync(verticalsDir()).includes(id)) return undefined
  return readVertical(id)
}

export async function structureVerb(verb: string, ctx: StructureVerbContext): Promise<void> {
  const slug = ctx.positional(0)
  if (!slug) throw ctx.usage(`${verb} requires <slug>`)
  const path = ctx.reqFlag('--structure-json')

  await ctx.withLive({}, async (deps) => {
    const row = await deps.control.getBySlug(slug)
    if (!row) throw new Error(`customer ${slug} has no control row`)
    // a customer that has been live: what it holds is its own
    if (row.status === 'active' || row.status === 'suspended') {
      ctx.log(`${verb} ${slug}: skipped, the customer is ${row.status}`)
      return print({ status: 'skipped' })
    }
    if (row.status !== 'provisioning') throw new Error(`customer ${slug} is ${row.status}; no structure is written`)
    const c = { id: row.id, slug: row.slug, token: tokenFor(row.slug), realm: row.realm, host: row.host ?? '' }

    let request: unknown
    const text = readFileSync(path, 'utf8')
    try {
      request = JSON.parse(text)
    } catch {
      return print({ status: 'refused', problems: [{ code: 'shape' }] })
    }
    const start = startOf(request)
    if (start === undefined) return print({ status: 'refused', problems: [{ code: 'start' }] })
    const source = structureSource(start)
    // the same flags the vertical seed takes: what the platform enabled for the customer
    const modules = seedModulesFor(await deps.modules.enabled(c))
    const checked = checkStructure(request, { kinds: source.kinds, ...modules })
    if (!checked.ok) return print({ status: 'refused', problems: checked.problems })

    const tenant = await getTenantById(c.id)
    if (!tenant) throw new Error(`customer ${slug} has no control row`)
    const outcome = await inProvisioningContext(c, async () =>
      applyStructureTree(checked.structure, source, {
        read: readExistingStructure,
        seed: {
          store: await orgStoreForCurrentTenant(),
          modules,
          readConfig: () => readFileSync(configPathForTenant(tenant.slug), 'utf8'),
          writeConfig: (t) => ctx.writeConfigFile(configPathForTenant(tenant.slug), t),
        },
      }),
    )
    ctx.log(
      outcome.status === 'kept'
        ? `${verb} ${slug}: kept what the customer holds (${outcome.difference.code})`
        : `${verb} ${slug}: applied, units created ${outcome.units.created}, adopted ${outcome.units.adopted}, present ${outcome.units.present}; offices created ${outcome.seats.created}`,
    )
    print({ ...outcome })
  })
}
