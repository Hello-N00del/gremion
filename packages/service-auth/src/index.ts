// @gremion/service-auth: what a service needs to check a request the way the
// kernel API does.
export {
  checkEdgeRequest,
  constantTimeEqual,
  forbidden,
  isTokenRefusal,
  notFound,
  PROBLEM,
  RETRY_AFTER_REGISTRY,
  RETRY_AFTER_SUSPENDED,
  singleHeader,
  statusRefusal,
  unauthorized,
  unavailable,
} from './edge.ts'
export { controlTenancyStore } from './registry.ts'
export { createSecretResolver, SECRET_PREFIX, SecretRefError } from './secrets.ts'
export { createTokenVerifier, jwksUrl, KERNEL_API_AUDIENCE } from './tokens.ts'
export type { TenancyStore, TenantRow, TenantStatus, TokenVerifier } from './types.ts'
