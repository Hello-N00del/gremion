import { error, json } from '@sveltejs/kit'
import type { RequestEvent, RequestHandler } from '@sveltejs/kit'
import { getMessagesBackend } from '$lib/server/messages/backend'
import type { SessionUser } from '$lib/auth'

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 // 20 MB
const ALLOWED_MIME_PREFIXES = ['image/', 'video/', 'audio/', 'application/pdf', 'text/plain']

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

// Uploading is room-scoped: the caller must be a member of the room.
async function requireRoomMember(event: RequestEvent, roomId: string): Promise<void> {
  const backend = getMessagesBackend()
  const creds = await backend.resolveMatrixCreds(event)
  if (!creds.userId || !(await backend.synapse().isRoomMember(roomId, creds.userId))) {
    throw error(403, 'Not a member of this room')
  }
}

async function getKeycloakJwt(event: RequestEvent): Promise<string> {
  const authHeader = event.request.headers.get('Authorization')
  if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7)
  const session = await event.locals.auth()
  const accessToken = (session as unknown as { accessToken?: string })?.accessToken
  if (!accessToken) throw error(401, 'No Keycloak access token in session')
  return accessToken
}

// Documented request shape: `multipart/form-data` with a single `file` field.
// The Content-Type allowlist is enforced against the UPLOADED FILE's own MIME
// type (file.type), NOT the request Content-Type — the request Content-Type is
// always `multipart/form-data; boundary=…`, which by construction never matches
// a media prefix. (The previous implementation allowlisted the request
// Content-Type and then called formData(): multipart 415'd on the allowlist and
// a raw body 500'd inside formData(); no shape satisfied both.)
export const POST: RequestHandler = async (event) => {
  requireAuth(event)
  await requireRoomMember(event, event.params.roomId ?? '')

  const contentLength = parseInt(event.request.headers.get('Content-Length') ?? '0', 10)
  if (contentLength > MAX_UPLOAD_BYTES) throw error(413, 'File too large (max 20 MB)')

  const requestContentType = event.request.headers.get('Content-Type') ?? ''
  if (!requestContentType.toLowerCase().includes('multipart/form-data')) {
    throw error(415, 'Expected multipart/form-data upload with a "file" field')
  }

  let formData: FormData
  try {
    formData = await event.request.formData()
  } catch {
    throw error(400, 'Invalid multipart form data')
  }
  const file = formData.get('file')
  if (!(file instanceof File)) throw error(400, 'Missing file field')

  // Validate the FILE's own content type against the media allowlist.
  const fileType = file.type || 'application/octet-stream'
  const isAllowed = ALLOWED_MIME_PREFIXES.some(
    (prefix) => fileType === prefix || fileType.startsWith(prefix)
  )
  if (!isAllowed) throw error(415, 'Unsupported media type')
  if (file.size > MAX_UPLOAD_BYTES) throw error(413, 'File too large (max 20 MB)')

  const mc = getMessagesBackend().matrix()
  const keycloakJwt = await getKeycloakJwt(event)
  const matrixToken = await mc.getMatrixToken(keycloakJwt)

  await mc.uploadMedia(matrixToken, await file.arrayBuffer(), file.type, file.name)

  // No address of the chat server leaves the server: a file is shown through the address of its message.
  return json({
    success: true,
    data: { filename: file.name, mimeType: file.type }
  })
}
