// The ci-local image against a real docker daemon: builds the image the way ci-local.mjs does
// and runs a probe job through jobRunArgs' real command shape (privileged, own dockerd, then the
// setpriv drop), asserting the job sees what an ubuntu-latest job sees: the non-root user
// `runner`, passwordless sudo, docker access, writable /w and /pnpm-store, the pnpm store env
// and ~/.local/bin on PATH. String tests cannot see a broken image (a literal backslash-n once
// broke this Dockerfile), so this one builds it. Deliberately NOT named *.test.mjs: the unit suite
// discovers scripts/**/*.test.mjs and CI has no docker-in-docker. Run it by hand:
//   node --test scripts/verify/ci-local/ci-local.image.e2e.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { jobRunArgs } from './lib.mjs'
import { ensureImage } from './image.mjs'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const noDocker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0
const skip = noDocker ? 'no docker daemon' : false

// Each probe prints `probe <name> <value>`; the job fails when any assertion does.
const PROBE = `
fail=0
check() { if [ "$2" = "$3" ]; then echo "probe $1 ok ($2)"; else echo "probe $1 FAIL: got '$2', want '$3'"; fail=1; fi; }
check uid "$(id -u)" 1001
check group "$(id -gn)" runner
check home "$HOME" /home/runner
check user "$USER" runner
check store-env "$npm_config_store_dir" /pnpm-store
sudo -n true >/dev/null 2>&1; check sudo $? 0
docker info >/dev/null 2>&1; check docker-info $? 0
touch /w/probe-w 2>/dev/null; check write-w $? 0
touch /pnpm-store/probe-store 2>/dev/null; check write-pnpm-store $? 0
check workspace-copy-owner "$(stat -c %U /w/marker 2>/dev/null)" runner
case ":$PATH:" in *:/home/runner/.local/bin:*) check local-bin-on-path yes yes ;; *) check local-bin-on-path no yes ;; esac
check docker-group "$(id -nG | tr ' ' '\n' | grep -cx docker)" 1
command -v ssh-keygen >/dev/null; check ssh-keygen $? 0
check docker-server "$(docker version --format '{{.Server.Version}}' 2>/dev/null)" 28.0.4
check compose "$(docker compose version --short 2>/dev/null)" 2.38.2
exit $fail
`

const docker = (args, o = {}) => spawnSync('docker', args, { encoding: 'utf8', timeout: 200000, maxBuffer: 64 * 1024 * 1024, ...o })

test('a job runs as runner with sudo, docker, writable /w and /pnpm-store, store env and PATH intact', { skip, timeout: 30 * 60000 }, () => {
  const image = ensureImage(REPO)
  const id = `${process.pid}-${Date.now()}`
  const srcVol = `ci-local-probe-src-${id}`
  const storeVol = `ci-local-probe-store-${id}`
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-local-probe-'))
  fs.writeFileSync(path.join(jobDir, 'job.sh'), PROBE)
  try {
    assert.equal(docker(['volume', 'create', srcVol]).status, 0)
    // the clone container's role: fresh volume, written as root (the image has no USER directive)
    const seed = docker(['run', '--rm', '--mount', `type=volume,src=${srcVol},dst=/src`, image, 'bash', '-c', 'mkdir -p /src/w && echo x > /src/w/marker'])
    assert.equal(seed.status, 0, seed.stderr)
    const run = docker(jobRunArgs({ name: `ci-local-probe-${id}`, image, srcVol, jobDir, cacheVol: null, storeVol }))
    const out = `${run.stdout}${run.stderr}`
    process.stderr.write(out.split('\n').filter((l) => /^probe |ci-local dind/.test(l)).join('\n') + '\n')
    assert.doesNotMatch(out, /^probe .*FAIL/m, out.slice(-3000))
    assert.equal((out.match(/^probe .* ok /gm) || []).length, 15, out.slice(-3000))
    assert.equal(run.status, 0, out.slice(-3000))
  } finally {
    docker(['volume', 'rm', '-f', srcVol, storeVol])
    fs.rmSync(jobDir, { recursive: true, force: true })
  }
})
