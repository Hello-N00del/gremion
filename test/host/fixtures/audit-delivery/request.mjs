// The one HTTP call of test/host/integration/audit-delivery-proof.sh. The proof runs it inside an app container:
//   node --input-type=module - METHOD URL [H:name=value] [S:name=ENV_NAME] [B:body]  < request.mjs
// It prints "<status> <milliseconds>" and then the answer's body on one line. 000 = no answer, with the reason on the
// second line. S: takes the header's value from the container's environment, so no secret stands in a command line.
// node:http and not fetch: the proof sets the Host header, as the edge does.
import http from 'node:http'

const DEADLINE_MS = 20_000
const args = process.argv.slice(1)
if (args[0] === '-') args.shift() // node keeps the "read the script from stdin" mark among the arguments
const [method, url, ...parts] = args

const headers = {}
let body
let missing
for (const part of parts) {
  const kind = part.slice(0, 2)
  const rest = part.slice(2)
  if (kind === 'B:') {
    body = rest
    continue
  }
  const at = rest.indexOf('=')
  const name = rest.slice(0, at)
  const value = rest.slice(at + 1)
  if (kind === 'S:') {
    if (process.env[value]) headers[name] = process.env[value]
    else missing = value
  } else headers[name] = value
}

const started = Date.now()
let done = false
function finish(status, text) {
  if (done) return
  done = true
  process.stdout.write(`${status} ${Date.now() - started}\n${text.replace(/[\r\n]+/g, ' ')}\n`)
}

function send() {
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    headers['content-length'] = Buffer.byteLength(body)
  }
  const failed = (err) => finish('000', String(err.code ?? err.name))
  const request = http.request(url, { method, headers, signal: AbortSignal.timeout(DEADLINE_MS) }, (response) => {
    let text = ''
    response.setEncoding('utf8')
    response.on('data', (chunk) => (text += chunk))
    response.on('end', () => finish(response.statusCode, text))
    response.on('error', failed)
  })
  request.on('error', failed)
  request.end(body)
}

if (missing) finish('000', `no ${missing} in the environment`)
else send()
