// services/kernel-api/src/tenancy/tokens.ts — Q7: the access token check is
// @gremion/service-auth's; the kernel API takes its default audience,
// gremion-kernel-api.
export { createTokenVerifier, jwksUrl, KERNEL_API_AUDIENCE } from '@gremion/service-auth'
