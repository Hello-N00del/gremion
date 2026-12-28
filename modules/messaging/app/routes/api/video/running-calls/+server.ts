// GET /api/video/running-calls
// The rooms of the signed-in person with their call memberships, so that the chat page and the top bar can say
// where a call is running and offer to join. Asking does not join anything.
import { json } from '@sveltejs/kit'
import type { RequestHandler } from '@sveltejs/kit'
import { getMessagesBackend } from '$lib/server/messages/backend'
import { isChatRefusal } from '$lib/server/messages/chat-identity-guard'
import { readRunningCalls } from '$lib/server/messages/running-calls'

export const GET: RequestHandler = async (event) => {
  const session = await event.locals.auth()
  const keycloakJwt = (session as unknown as { accessToken?: string })?.accessToken
  if (!keycloakJwt) return json({ error: 'Unauthenticated' }, { status: 401 })

  try {
    const chat = getMessagesBackend().matrix()
    return json({ rooms: await readRunningCalls(chat, await chat.getMatrixToken(keycloakJwt)) }, { headers: { 'cache-control': 'no-store' } })
  } catch (err) {
    // A refusal of the token exchange (503, 403, or the 401 of an expired login) is passed on as it is.
    if (isChatRefusal(err)) throw err
    console.error('[api/video/running-calls] not read', { error: err instanceof Error ? err.message : 'unknown error' })
    return json({ error: 'Calls could not be read' }, { status: 502 })
  }
}
