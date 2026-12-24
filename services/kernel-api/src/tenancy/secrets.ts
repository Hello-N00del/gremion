// services/kernel-api/src/tenancy/secrets.ts — the kernel API's secret refs. The
// resolver and its rules are @gremion/service-auth's (one copy for every
// service); the switch that lets it accept env: refs is this service's own.
// env: refs are TEST FIXTURES ONLY: no production config sets the switch.
export { createSecretResolver, SecretRefError } from '@gremion/service-auth'

/** The explicit opt-in for env: refs (tests, the scratch stack proof). Production config never sets it. */
export const ALLOW_ENV_SECRET_REFS_VAR = 'KERNEL_API_ALLOW_ENV_SECRET_REFS'

/** The opt-in as the services read it from their environment. */
export const allowsEnvRefs = (env: Readonly<Record<string, string | undefined>>): boolean => env[ALLOW_ENV_SECRET_REFS_VAR] === '1'
