// kernel-call.mjs -- ONE request to the kernel API, as the app container sends it
// (gremion-ui/src/lib/server/roster/kernel-writes.ts). customer-provision-proof.sh runs it INSIDE that
// container with `node --input-type=module -e`, so the address and the proxy secret are the container's
// own (KERNEL_API_URL, TENANT_PROXY_SHARED_SECRET). Node built-ins only.
//
//   stdin  {"host": <the customer's host>, "token": <access token>, "method": "GET", "path": "/api/v1/...", "body": {...}|null}
//   stdout {"status": <HTTP status, 0 without an answer>, "type": <problem type or error code>|null, "id": <id of a write>|null}
//
// node:http, not fetch: fetch replaces a Host the caller sets. Nothing else is printed: no body, no token, no secret.
import http from 'node:http'
import https from 'node:https'

const chunks = []
for await (const c of process.stdin) chunks.push(c)
const { host, token, method, path, body } = JSON.parse(Buffer.concat(chunks).toString('utf8'))

function send() {
  const url = new URL(path, process.env.KERNEL_API_URL)
  const payload = body === undefined || body === null ? null : JSON.stringify(body)
  const headers = {
    host,
    'x-forwarded-host': host,
    'x-proxy-trust': process.env.TENANT_PROXY_SHARED_SECRET ?? '',
    authorization: `Bearer ${token}`,
    accept: 'application/json, application/problem+json',
    ...(payload === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
  }
  const lib = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { method, headers, signal: AbortSignal.timeout(15_000) }, (res) => {
      const got = []
      res.on('data', (c) => got.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(got).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(payload ?? undefined)
  })
}

let out
try {
  const { status, text } = await send()
  let j = null
  try {
    j = JSON.parse(text)
  } catch {
    /* no JSON body: the status says it */
  }
  const id = j?.id ?? j?.grantId
  out = {
    status,
    type: typeof j?.type === 'string' ? j.type.replace(/^urn:gremion:problem:/, '') : null,
    id: typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? id : null,
  }
} catch (err) {
  out = { status: 0, type: err.code ?? err.name, id: null }
}
process.stdout.write(`${JSON.stringify(out)}\n`)
