// services/files/src/http/server.ts
// The node:http server for the files leaf (NO web framework). Request lifecycle:
//   /healthz          → guard-EXEMPT, returns {"status":"ok"}
//   /api/v1/*         → checkGuard() (403 bad secret / 400 bad tenant headers)
//                       then dispatch the WebDAV op to the WebdavClient.
//   everything else   → 404
// The leaf is a THIN proxy: it forwards the kernel-supplied webdav path + the
// user's OIDC bearer (x-webdav-bearer) to Nextcloud and relays the result.
import http from 'node:http'
import { Readable, pipeline } from 'node:stream'
import { checkGuard, isHealthzPath } from './auth.js'
import {
  createWebdavClient,
  NextcloudUpstreamError,
  WebdavAuthError,
  type WebdavClient,
} from '../nextcloud/webdav-client.js'
import { sanitizeRelPath, WebdavPathError } from '../nextcloud/webdav-path.js'

/** The ops that run AS the logged-in user (x-webdav-bearer required). */
const BROWSER_OPS: ReadonlySet<string> = new Set([
  '/api/v1/propfind',
  '/api/v1/download',
  '/api/v1/upload',
  '/api/v1/mkcol',
  '/api/v1/delete',
  '/api/v1/move',
  '/api/v1/copy',
  '/api/v1/upload-chunk',
])

export interface ServerOptions {
  /** Shared secret expected in x-internal-auth (INTERNAL_FILES_SECRET). */
  secret: string | undefined
  /** WebDAV client. Defaults to createWebdavClient() (env-configured). Injectable for tests. */
  client?: WebdavClient
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson<T>(req: http.IncomingMessage): Promise<T> {
  const buf = await readBody(req)
  return JSON.parse(buf.toString('utf8') || '{}') as T
}

/** The date x-mtime names for the file, by the app's rule (app/lib/files/upload-limit.ts, uploadMtime): whole
 *  seconds, later than the first day of 1970, which Nextcloud refuses, and at most five minutes ahead. Anything
 *  else is no date, and the upload goes on without one. */
function uploadMtime(named: string | string[] | undefined): number | undefined {
  if (typeof named !== 'string' || !/^\d+$/.test(named)) return undefined
  const seconds = Number(named)
  return seconds > 24 * 60 * 60 && seconds <= Date.now() / 1000 + 5 * 60 ? seconds : undefined
}

/** A path fit for one log line: control characters replaced, length capped. */
function loggablePath(p: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(p).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 512)
}

/**
 * F1-FIX-03 round 2 (review LOWs): a failed download pipeline, logged with the
 * error code, the tenant and the requested path so a real upstream reset can
 * be traced. ERR_STREAM_PREMATURE_CLOSE means the response closed before the
 * body finished, i.e. the client went away (a cancelled download): info level,
 * so it is not mistaken for a Nextcloud failure. Never logs the bearer.
 */
function logDownloadStreamError(err: NodeJS.ErrnoException, tenantId: string, p: unknown): void {
  const ctx = { code: err.code ?? null, tenant: tenantId, path: loggablePath(p) }
  if (err.code === 'ERR_STREAM_PREMATURE_CLOSE') {
    console.info('[files] download aborted by the client', ctx)
    return
  }
  console.error('[files] download stream failed mid-body', ctx, err)
}

export function createServer(opts: ServerOptions): http.Server {
  const client = opts.client ?? createWebdavClient()

  return http.createServer((req, res) => {
    void handle(req, res).catch((err) => {
      console.error('[files] unhandled request error', err)
      if (!res.headersSent) sendJson(res, 500, { success: false, error: 'internal error' })
    })
  })

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? 'GET'
    const path = (req.url ?? '/').split('?')[0] ?? '/'

    // Health probe: exempt from the guard, no tenant context.
    if (isHealthzPath(path)) {
      if (method !== 'GET') return sendJson(res, 405, { success: false, error: 'method not allowed' })
      return sendJson(res, 200, { status: 'ok' })
    }

    // Internal guard: shared secret (constant-time) + tenant headers.
    const guard = checkGuard({
      path,
      headers: req.headers as Record<string, string | undefined>,
      secret: opts.secret,
    })
    if (!guard.ok) return sendJson(res, guard.status, { success: false, error: guard.message })

    if (method !== 'POST') return sendJson(res, 405, { success: false, error: 'method not allowed' })

    const bearer = (req.headers['x-webdav-bearer'] as string | undefined) || undefined

    // F1-FIX-03 / K5#3 + K5#32: a browser op runs AS the user or not at all. It
    // used to fall back to the Nextcloud ADMIN credentials when the bearer was
    // missing. Refused here before the body is read; the client enforces the
    // same (WebdavAuthError) for any other caller.
    if (BROWSER_OPS.has(path) && !bearer) {
      return sendJson(res, 401, { success: false, error: 'missing x-webdav-bearer' })
    }

    try {
      switch (path) {
        case '/api/v1/propfind': {
          const { path: p, depth } = await readJson<{ path: string; user: string; depth?: string }>(req)
          if (depth !== undefined && depth !== '0' && depth !== '1') {
            return sendJson(res, 400, { success: false, error: 'depth must be 0 or 1' })
          }
          const entries = await client.propfind(p, bearer, depth)
          return sendJson(res, 200, { entries })
        }
        case '/api/v1/download': {
          const { path: p } = await readJson<{ path: string; user: string }>(req)
          const upstream = await client.download(p, bearer)
          res.writeHead(200, {
            'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
          })
          if (upstream.body) {
            // F1-FIX-03 / S4#0 + K5#16: pipeline(), not .pipe(). .pipe() does not
            // forward errors, so an upstream reset mid-body emitted 'error' on the
            // Readable with no listener: an uncaught exception that killed the
            // whole leaf. pipeline() handles both ends: on failure it destroys the
            // response (the client sees an aborted download) and we log it.
            const tenantId = guard.tenant.id
            pipeline(Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream), res, (err) => {
              if (err) logDownloadStreamError(err, tenantId, p)
            })
          } else {
            res.end()
          }
          return
        }
        case '/api/v1/upload': {
          const p = req.headers['x-webdav-path'] as string | undefined
          const mtime = uploadMtime(req.headers['x-mtime'])
          const contentType = (req.headers['content-type'] as string | undefined) ?? 'application/octet-stream'
          if (!p) return sendJson(res, 400, { success: false, error: 'missing x-webdav-path' })
          const buf = await readBody(req)
          await client.upload(p, bearer, buf, contentType, { onlyNew: req.headers['x-only-new'] === 'true', mtime })
          return sendJson(res, 200, { success: true })
        }
        case '/api/v1/mkcol': {
          const { path: p } = await readJson<{ path: string; user: string }>(req)
          await client.mkcol(p, bearer)
          return sendJson(res, 200, { success: true })
        }
        case '/api/v1/delete': {
          const { path: p } = await readJson<{ path: string; user: string }>(req)
          await client.delete(p, bearer)
          return sendJson(res, 200, { success: true })
        }
        case '/api/v1/move': {
          const { from, to } = await readJson<{ from: string; to: string; user: string }>(req)
          await client.move(from, to, bearer)
          return sendJson(res, 200, { success: true })
        }
        case '/api/v1/copy': {
          const { from, to } = await readJson<{ from: string; to: string; user: string }>(req)
          await client.copy(from, to, bearer)
          return sendJson(res, 200, { success: true })
        }
        case '/api/v1/upload-chunk': {
          const uploadId = req.headers['x-upload-id'] as string | undefined
          const userId = req.headers['x-upload-user'] as string | undefined
          const finalPath = req.headers['x-final-path'] as string | undefined
          if (!uploadId || !userId || !finalPath) {
            return sendJson(res, 400, { success: false, error: 'missing chunk headers' })
          }
          const chunkIndex = parseInt((req.headers['x-chunk-index'] as string) ?? '0', 10)
          const totalChunks = parseInt((req.headers['x-total-chunks'] as string) ?? '1', 10)
          const totalSize = (req.headers['x-total-size'] as string | undefined) ?? null
          // the header carries the path percent-encoded segment by segment: decoded here, once
          let literalPath: string
          try {
            literalPath = decodeURIComponent(finalPath)
          } catch {
            throw new WebdavPathError('Invalid path encoding')
          }
          const sanitizedPath = sanitizeRelPath(literalPath)
          const buf = await readBody(req)
          const result = await client.uploadChunk({
            bearer,
            overwrite: req.headers['x-overwrite'] === 'true',
            userId,
            uploadId,
            chunkIndex,
            totalChunks,
            sanitizedPath,
            totalSize,
            mtime: uploadMtime(req.headers['x-mtime']),
            body: buf.length > 0 ? buf : null,
          })
          return sendJson(res, 200, result)
        }
        default:
          return sendJson(res, 404, { success: false, error: 'not found' })
      }
    } catch (err) {
      if (err instanceof WebdavPathError) {
        return sendJson(res, 400, { success: false, error: err.message })
      }
      if (err instanceof WebdavAuthError) {
        return sendJson(res, 401, { success: false, error: 'missing x-webdav-bearer' })
      }
      if (err instanceof NextcloudUpstreamError) {
        // The status Nextcloud answered with is a field of its own: the caller must not have to find it in the
        // text, which it cuts short (the path in it can be long).
        return sendJson(res, 502, { success: false, error: err.message, upstreamStatus: err.status })
      }
      throw err
    }
  }
}
