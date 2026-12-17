// The Keycloak username of an invited user, in one place: the provisioner (kc-admin-api.ts) and the admin client (keycloak-admin.ts)
// both create invited accounts and must derive the same username from an address.

/**
 * The Keycloak username of an invited user. Synapse takes the Matrix localpart from
 * preferred_username, and an email address is not a valid localpart, so other characters are
 * encoded as _hh, which both Matrix and Keycloak's username policy accept (= is refused by
 * Keycloak). Users still sign in with their address.
 */
export function matrixSafeUsername(email: string): string {
  const bytes = new TextEncoder().encode(email.toLowerCase())
  return Array.from(bytes, (b) => {
    const c = String.fromCharCode(b)
    return /[a-z0-9.-]/.test(c) ? c : `_${b.toString(16).padStart(2, '0')}`
  }).join('')
}
