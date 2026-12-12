// The host class of a customer, read from the panel's environment: which modules a customer on a secondary host
// may have (the same rule as the host-side guard), and when no such limit applies.
import { describe, expect, it } from 'vitest'
import { moduleUnavailability } from '../module-availability'
import { expectedHost, secondaryHostModulesFor, secondaryHosts, secondaryModules } from './host-class'

const OWN = 'rat.proof.example'
const OTHER = 'canary.example.org'
const env = (over: Record<string, string> = {}) => ({ PILOT_TENANT_HOST: OWN, SECONDARY_TENANT_HOSTS: OTHER, ...over })

describe('secondaryHostModulesFor', () => {
  it('a customer on a secondary host has the core modules and nothing else by default', () => {
    expect(secondaryHostModulesFor(env(), OTHER)).toEqual(['board', 'calendar'])
  })
  it('the modules the install opts in are added (only ids of the fixed set, once)', () => {
    expect(secondaryHostModulesFor(env({ SECONDARY_TENANT_MODULES: 'votes files votes elections vault' }), OTHER)).toEqual(['board', 'calendar', 'votes', 'files'])
  })
  it('the host is compared case-insensitively', () => {
    expect(secondaryHostModulesFor(env(), 'Canary.Example.Org')).not.toBeNull()
    expect(secondaryHostModulesFor(env(), OWN.toUpperCase())).toBeNull()
  })
  it('a customer on the install own host has no limit', () => {
    expect(secondaryHostModulesFor(env(), OWN)).toBeNull()
  })
  it('no secondary host configured: no limit, whatever the host (the host-side guard is inert then too)', () => {
    expect(secondaryHostModulesFor({ PILOT_TENANT_HOST: OWN }, OTHER)).toBeNull()
    expect(secondaryHostModulesFor(env({ SECONDARY_TENANT_HOSTS: ' , ' }), OTHER)).toBeNull()
  })
  it('a host that is not known is limited like the host-side guard refuses it (it is not the install customer host)', () => {
    expect(secondaryHostModulesFor(env(), null)).toEqual(['board', 'calendar'])
    expect(secondaryHostModulesFor(env(), '')).toEqual(['board', 'calendar'])
    expect(secondaryHostModulesFor({ PILOT_TENANT_HOST: OWN }, null)).toBeNull()
  })
  it('with no customer host set on the install, every customer with a host counts as secondary (the guard refuses the same)', () => {
    expect(secondaryHostModulesFor({ SECONDARY_TENANT_HOSTS: OTHER }, OTHER)).toEqual(['board', 'calendar'])
  })
  it('handover is an id of the fixed set: it joins only when the install lists it, and is unavailable on a secondary host until then', () => {
    expect(secondaryHostModulesFor(env({ SECONDARY_TENANT_MODULES: 'handover' }), OTHER)).toEqual(['board', 'calendar', 'handover'])
    expect(secondaryHostModulesFor(env({ SECONDARY_TENANT_MODULES: 'files votes' }), OTHER)).not.toContain('handover')
    expect(moduleUnavailability('handover', secondaryHostModulesFor(env(), OTHER))).not.toBeNull()
    expect(moduleUnavailability('handover', secondaryHostModulesFor(env({ SECONDARY_TENANT_MODULES: 'handover' }), OTHER))).toBeNull()
    expect(moduleUnavailability('handover', secondaryHostModulesFor(env(), OWN))).toBeNull()
  })
  it('feeds the helper: content is unavailable on a secondary host until the install opts it in, and not on the own host', () => {
    expect(moduleUnavailability('content', secondaryHostModulesFor(env(), OTHER))).not.toBeNull()
    expect(moduleUnavailability('content', secondaryHostModulesFor(env({ SECONDARY_TENANT_MODULES: 'content' }), OTHER))).toBeNull()
    expect(moduleUnavailability('content', secondaryHostModulesFor(env(), OWN))).toBeNull()
  })
})

describe('the readers of the three keys', () => {
  it('expectedHost: a host name, lower-cased; the placeholder and unset are null', () => {
    expect(expectedHost({ PILOT_TENANT_HOST: ' Rat.Proof.Example ' })).toBe(OWN)
    expect(expectedHost({ PILOT_TENANT_HOST: 'CHANGE_ME_OPERATOR_pilot_tenant_host' })).toBeNull()
    expect(expectedHost({})).toBeNull()
  })
  it('secondaryHosts: names only, no repeat, not the own host', () => {
    expect(secondaryHosts(env({ SECONDARY_TENANT_HOSTS: `https://evil.example.org,${OTHER},${OTHER},${OWN},*.example.org,x` }))).toEqual([OTHER])
  })
  it('secondaryModules: empty when unset', () => {
    expect(secondaryModules({})).toEqual([])
  })
})
