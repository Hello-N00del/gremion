#!/usr/bin/env node
// The edge proxy asks its vendor nothing: no version check, no anonymous usage report.
// This reads the static configuration; that the pinned image accepts it is proven by
// `make test-edge-static`, which boots it.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('the edge proxy makes no version check and sends no usage report', () => {
  const config = readFileSync(join(ROOT, 'docker/traefik/traefik.yml'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(config, /^global:\n {2}checkNewVersion: false\n {2}sendAnonymousUsage: false\n/m)
})
