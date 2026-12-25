// The receipt of an upload: what was uploaded, by whom and for which room, signed by this server. A message is
// built from receipts only, so that an address of a file never comes from the page.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import { currentTenantId } from '$lib/server/tenant/context'

const INFO = 'gremion/messaging/file-receipt/v1'
const VALID_MS = 60 * 60 * 1000

export interface FileReceipt {
  room: string
  /** The chat account id of the uploader. */
  user: string
  mxc: string
  name: string
  type: string
  size: number
  // The only values that come from the page. They only reserve space on the screen.
  width?: number
  height?: number
  /** Milliseconds since 1970. */
  expires: number
}

/** The HMAC-SHA256 of a payload, with a key of this label alone, derived from AUTH_SECRET for this customer. */
function mac(payload: string): string {
  const secret = process.env.AUTH_SECRET
  if (!secret) throw new Error('AUTH_SECRET must be set to sign file receipts')
  const key = Buffer.from(hkdfSync('sha256', secret, currentTenantId(), INFO, 32))
  return createHmac('sha256', key).update(payload).digest('base64url')
}

/** A receipt for an upload, valid for 60 minutes: the claims as base64url JSON, a dot and their HMAC. */
export function signReceipt(file: Omit<FileReceipt, 'expires'>): string {
  const payload = Buffer.from(JSON.stringify({ ...file, expires: Date.now() + VALID_MS })).toString('base64url')
  return `${payload}.${mac(payload)}`
}

/** What a receipt of this person for this room holds, and whether it is expired; null when it is not one. */
export function readReceipt(receipt: string, room: string, user: string): { file: FileReceipt; expired: boolean } | null {
  const [payload, signature, ...rest] = receipt.split('.')
  if (!payload || !signature || rest.length > 0) return null
  const expected = Buffer.from(mac(payload))
  const given = Buffer.from(signature)
  // Compared in constant time, and as text, so that there is one spelling of a signature.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const file = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as FileReceipt
  if (file.room !== room || file.user !== user) return null
  return { file, expired: file.expires <= Date.now() }
}
