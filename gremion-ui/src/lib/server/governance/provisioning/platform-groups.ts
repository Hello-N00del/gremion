// The sign-in groups of the platform and its modules. A unit never gets or takes over a group of one of these names,
// and never removes or moves the platform's own group of such a name.
import { MODULE_MANIFESTS } from '$lib/modules/registry'

/** The groups no manifest declares: the base realm's own (docker/keycloak/realm-export.base.json) and the finance
 *  groups the app reads by name (routes/+page.svelte, members/member-view.ts, governance/role-group-reconcile.ts). */
const NAMED_GROUPS = ['login', 'admin', 'ref-finanzen', 'ref-finanzen-kv', 'ref-finanzen-hv', 'ref-finanzen-belege']

/** Whether this is the platform's own group: one of its names, at the top level. */
export function isPlatformGroup(group: { readonly name: string; readonly path: string }): boolean {
  return group.path === `/${group.name}` && isPlatformGroupName(group.name)
}

/** NAMED_GROUPS, and what the module manifests declare (`groups`, and the groups of their realm fragment). */
export function isPlatformGroupName(name: string): boolean {
  return NAMED_GROUPS.includes(name) || MODULE_MANIFESTS.some((m) =>
    Object.values(m.groups ?? {}).includes(name) || (m.realm?.groups ?? []).some((g) => g.name === name))
}
