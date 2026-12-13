// modules/vault/test/support/leaf.ts
//
// A leaf built by the shipped factory buildApp(env), listening on a random loopback port, and one
// request helper that speaks the internal headers: x-internal-auth, x-tenant-id, x-tenant-slug and
// the scope headers (x-vault-actor, x-vault-units, x-vault-chain). `as` and every header are sent
// as given, so a suite can forge a mismatched or malformed one. The leaf runs as the module's app
// role (leafPgUrl), the way the lifecycle's pool reaches it.
import http from 'node:http'
import { buildApp, type VaultApp } from '../../src/app.ts'
import { leafPgUrl } from './scratch-pg.ts'

export interface RunningLeaf {
  app: VaultApp
  secret: string
  port: number
}

export async function startLeaf(secret: string, env: Record<string, string | undefined> = {}): Promise<RunningLeaf> {
  const app = buildApp({ GREMION_VAULT_PG_URL: leafPgUrl(), INTERNAL_VAULT_SECRET: secret, ...env }, { log: () => {} })
  await new Promise<void>((resolve, reject) => {
    app.server.once('error', reject)
    app.server.listen(0, '127.0.0.1', resolve)
  })
  const addr = app.server.address()
  if (!addr || typeof addr === 'string') throw new Error('[leaf] the leaf is not listening')
  return { app, secret, port: addr.port }
}

export async function stopLeaf(leaf: RunningLeaf | undefined): Promise<void> {
  await leaf?.app.close()
}

export interface LeafCall {
  /** The tenant headers; null sends none (a /healthz probe). */
  as: { id: string; slug: string } | null
  method: string
  path: string
  body?: unknown
  /** A body sent verbatim (a malformed or oversized one). */
  rawBody?: string | Buffer
  /** Replaces the shared secret. */
  secret?: string
  /** false sends no x-internal-auth at all. */
  auth?: boolean
  actor?: string
  units?: readonly string[]
  chain?: readonly string[]
  /** Sent last, so it can override anything above. */
  headers?: Record<string, string>
}

export interface LeafAnswer {
  status: number
  body: unknown
  headers: http.IncomingHttpHeaders
}

export function leafRequest(leaf: RunningLeaf, call: LeafCall): Promise<LeafAnswer> {
  const payload = call.rawBody ?? (call.body !== undefined ? JSON.stringify(call.body) : undefined)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (call.auth !== false) headers['x-internal-auth'] = call.secret ?? leaf.secret
  if (call.as) {
    headers['x-tenant-id'] = call.as.id
    headers['x-tenant-slug'] = call.as.slug
  }
  if (call.actor !== undefined) headers['x-vault-actor'] = call.actor
  if (call.units !== undefined) headers['x-vault-units'] = call.units.join(',')
  if (call.chain !== undefined) headers['x-vault-chain'] = call.chain.join(',')
  if (payload !== undefined) headers['content-length'] = String(Buffer.byteLength(payload))
  Object.assign(headers, call.headers ?? {})
  return new Promise<LeafAnswer>((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: leaf.port, method: call.method, path: call.path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf-8')
        let parsed: unknown = raw
        try {
          parsed = raw ? JSON.parse(raw) : null
        } catch {
          /* keep the text */
        }
        resolve({ status: res.statusCode ?? 0, body: parsed, headers: res.headers })
      })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}
