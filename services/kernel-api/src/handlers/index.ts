// The operationId -> handler table (Q11, shared-append): dependants (TASK-080
// bodies, TASK-081 authz) add their entries here, kept SORTED BY operationId,
// and their operations to openapi/kernel-core.json under their own tag.
// createService refuses to boot if this table and the spec disagree in either
// direction.
import type { HandlerTable } from '@gremion/fastify-service-template'
import type { KernelApiDeps } from '../app/deps.ts'
import { createBody, getBodyTree, getCustomerSettings, getOwnPreference, getPerson, invitePerson, listBodyMemberships, listBodySeats, listSeatTenures, putOwnPreference, startMembership } from './bodies.ts'
import { getTenancySelf } from './getTenancySelf.ts'
import { authzHandlers } from '../authz/http.ts'
import { rosterHandlers } from './roster.ts'
import { listEnabledModules } from './listEnabledModules.ts'

export function createHandlers(deps: KernelApiDeps): HandlerTable {
  const authz = authzHandlers(deps)
  const roster = rosterHandlers(deps)
  return {
    correctMembership: roster.correctMembership,
    createBody: createBody(deps),
    createOrgUnit: roster.createOrgUnit,
    createRole: authz.createRole,
    createSeat: roster.createSeat,
    decideAuthz: authz.decideAuthz,
    endMembership: roster.endMembership,
    endTenure: roster.endTenure,
    endTenuresBulk: roster.endTenuresBulk,
    ensurePerson: roster.ensurePerson,
    getBodyTree: getBodyTree(deps),
    getCustomerSettings: getCustomerSettings(deps),
    getHealth: async () => ({ status: 'ok' }),
    getOwnPreference: getOwnPreference(deps),
    getPerson: getPerson(deps),
    getTenancySelf: getTenancySelf(),
    invitePerson: invitePerson(deps),
    issueAuthzGrant: authz.issueAuthzGrant,
    listAuthzGrants: authz.listAuthzGrants,
    listBodyMemberships: listBodyMemberships(deps),
    listBodySeats: listBodySeats(deps),
    listEnabledModules: listEnabledModules(deps),
    listSeatTenures: listSeatTenures(deps),
    putOwnPreference: putOwnPreference(deps),
    retireRole: authz.retireRole,
    revokeAllAuthzGrants: authz.revokeAllAuthzGrants,
    revokeAuthzGrant: authz.revokeAuthzGrant,
    startMembership: startMembership(deps),
    startTenure: roster.startTenure,
    updateOrgUnit: roster.updateOrgUnit,
    updateRole: authz.updateRole,
    updateSeat: roster.updateSeat,
  }
}
