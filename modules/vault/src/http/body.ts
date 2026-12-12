// modules/vault/src/http/body.ts
//
// Reads a request body as JSON, bounded. Every body is at most 400 KiB (the app half's own cap is
// 512 KiB, so a body the leaf refuses is one the app should never have built). The bound holds
// while reading: a body that announces more in content-length is refused before a byte is read, and
// one that grows past the cap on the wire is refused as soon as it does, never buffered whole.
import type http from 'node:http'
import { HttpError } from './errors.js'

export const MAX_BODY_BYTES = 400 * 1024

/**
 * The parsed JSON body; `{}` for an empty one. Throws HttpError 413 `body_too_large` above `maxBytes`
 * and 400 `invalid_json` for a body that is not JSON. Logs and returns nothing of the body.
 */
export function ensureBody(req: http.IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<unknown> {
  const announced = Number(req.headers['content-length'])
  if (Number.isFinite(announced) && announced > maxBytes) return Promise.reject(new HttpError(413, 'body_too_large'))
  return new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let refused = false
    req.on('data', (chunk: Buffer) => {
      if (refused) return
      size += chunk.length
      if (size > maxBytes) {
        refused = true
        chunks.length = 0
        reject(new HttpError(413, 'body_too_large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (refused) return
      const raw = Buffer.concat(chunks).toString('utf-8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new HttpError(400, 'invalid_json'))
      }
    })
    req.on('error', (err) => {
      if (!refused) reject(err)
    })
  })
}
