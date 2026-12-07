import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { serviceEnv } from '$lib/server/env/service-env'
import { matrixBaseUrl } from '$lib/server/messages/matrix-endpoint'
import { getMessagesBackend } from '$lib/server/messages/backend'
import { autoJoinOwnUnitRooms } from '$lib/server/messages/auto-join'
import { currentMatrixLocalpart } from '$lib/server/messages/matrix-namespace'
import { isChatRefusal } from '$lib/server/messages/chat-identity-guard'

/**
 * GET /api/auth/matrix-token
 *
 * Exchange the caller's Keycloak Bearer JWT for a Synapse access token.
 * The mobile app calls this once after login and stores the result in
 * SecureStorage so the Matrix SDK can be initialised with a real token.
 *
 * Authentication: Bearer <keycloak-access-token> header (validated in hooks.server.ts).
 */
export const GET: RequestHandler = async ({ request, url, locals }) => {
  // hooks.server.ts has already validated the Bearer token and set locals.user.
  const user = locals.user
  if (!user) {
    return json({ success: false, error: 'Unauthenticated' }, { status: 401 })
  }

  // Extract the raw Keycloak JWT from the Authorization header — getMatrixToken
  // needs it to pass directly to Synapse's org.matrix.login.jwt endpoint.
  const authHeader = request.headers.get('Authorization') ?? ''
  const keycloakJwt = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
  if (!keycloakJwt) {
    return json({ success: false, error: 'No Bearer token provided' }, { status: 401 })
  }

  // If the client provides its existing device_id, pass it to Synapse so the
  // same device is reused rather than a new one being created on every refresh.
  const existingDeviceId = url.searchParams.get('device_id') ?? undefined

  try {
    const matrixToken = await getMessagesBackend().matrix().getMatrixToken(keycloakJwt, existingDeviceId)

    // Ask Synapse for the actual user ID — JWT exchange creates users with UUID localparts
    // (based on Keycloak sub), so we cannot derive the ID from preferredUsername.
    const matrixBase = matrixBaseUrl()
    let matrixUserId: string
    let matrixDeviceId: string = ''
    // Only a Synapse-confirmed id may be force-joined (the admin join ignores
    // join rules); the username-based fallback below is a guess.
    let whoamiConfirmed = false
    try {
      const whoAmI = await fetch(`${matrixBase}/_matrix/client/v3/account/whoami`, {
        headers: { Authorization: `Bearer ${matrixToken}` }
      })
      const whoData = await whoAmI.json() as { user_id?: string; device_id?: string }
      matrixUserId = whoData.user_id ?? ''
      matrixDeviceId = whoData.device_id ?? ''
      whoamiConfirmed = whoAmI.ok && matrixUserId !== ''
    } catch {
      // Fall back to username-based ID if whoAmI fails (non-fatal)
      const matrixServerName = serviceEnv('SYNAPSE_SERVER_NAME') ?? 'localhost'
      matrixUserId = `@${currentMatrixLocalpart(user.preferredUsername ?? user.id)}:${matrixServerName}`
    }

    // First-login backfill (fire-and-forget, never fails the token exchange).
    // F1-FIX-04 (H18, operator decision D-3): the same scoped helper as
    // /api/messages/rooms -- a Guest is never auto-joined, a Member only into
    // the rooms of their own org units. It used to join EVERY server room,
    // committee_only rooms included, for any caller. F1-FIX-04 r2: never for a
    // guessed Matrix id (whoami failed).
    if (matrixUserId && whoamiConfirmed) {
      const joinedUserId = matrixUserId
      getMessagesBackend().matrix().getJoinedRooms(matrixToken)
        .then(async (joined) => {
          if (joined.length === 0) {
            await autoJoinOwnUnitRooms(user, async () => joinedUserId, 'matrix-token')
          }
        })
        .catch((err: unknown) => {
          console.warn('[matrix-token] first-login auto-join failed (non-fatal)', {
            error: err instanceof Error ? err.message : String(err),
          })
        })
    }

    return json({
      success: true,
      data: {
        matrixToken,
        matrixUserId,
        matrixDeviceId,
      }
    })
  } catch (err) {
    // A refusal of the exchange (503: chat not available, 403: not this customer's token, 401: the login expired) reaches the client as it is.
    if (isChatRefusal(err)) throw err
    const msg = err instanceof Error ? err.message : String(err)
    return json({ success: false, error: `Matrix token exchange failed: ${msg}` }, { status: 502 })
  }
}
