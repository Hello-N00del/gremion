// @vitest-environment node
// The call window (Element Call, the version docker/element-call/Dockerfile pins: v0.28.2, revision b4dd44bd)
// shows and plays another participant only when the LiveKit identity is the one it computes from that
// person's call membership:
//
//   matrix-js-sdk 3f05dc4d, src/matrixrtc/CallMembership.ts:147
//       const legacyIdentity = `${sender}:${getDeviceId(membershipData)}`;
//   element-call, sdk/src/media-backend/livekit/LivekitBackend.ts:241
//       .filter((p) => backendIdentities.includes(p.identity));
//   element-call, sdk/src/media-backend/livekit/auth/openID.ts (getSFUConfig)
//       "A publisher uses the legacy `/sfu/get` endpoint, the only one that assigns
//        the `<user_id>:<device_id>` identity ..."  -- the body carries `room`, `openid_token`, `device_id`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

const lkEnv = vi.hoisted(
  () => ({ LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32), MATRIX_URL: 'http://matrix.test:8008' }) as Record<string, string | undefined>,
)
vi.mock('$lib/server/env/service-env', () => ({ serviceEnv: (name: string) => lkEnv[name] }))
vi.mock('$env/dynamic/private', () => ({ env: lkEnv }))
vi.mock('./synapse-admin', () => ({ getSynapseAdmin: () => ({ isRoomMember: async () => true }) }))

import { handleSfuRequest } from './livekit-jwt'
import { __resetLivekitForTests } from './livekit-client'

const TENANT = { id: 'tid-alpha', slug: 'alpha' } as unknown as TenantContext
const ROOM = '!committee:platform.example.org'

/** What the pinned window finds in a token it got. */
const claims = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { sub: string; video: { room: string } }

const join = (who: string, deviceId?: string) =>
  runWithTenant(TENANT, () => handleSfuRequest({ room: ROOM, openid_token: { access_token: who, token_type: 'Bearer' }, device_id: deviceId }))

beforeEach(() => {
  __resetLivekitForTests()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const who = new URL(String(url)).searchParams.get('access_token')
      return new Response(JSON.stringify({ sub: `@${who}:platform.example.org` }))
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('the media token of a call participant', () => {
  it('names the participant as the other windows look for them: user id and device id', async () => {
    const token = claims((await join('anna', 'ECPIP')).jwt)
    expect(token.sub).toBe('@anna:platform.example.org:ECPIP')
  })

  it('two people in the same chat room get the same media room and their own identity', async () => {
    const [anna, ben] = [claims((await join('anna', 'ECPIP')).jwt), claims((await join('ben', 'ECPIP')).jwt)]
    expect(ben.video.room).toBe(anna.video.room)
    expect(anna.video.room).toBe('t.alpha.stura-room-committee')
    expect([anna.sub, ben.sub]).toEqual(['@anna:platform.example.org:ECPIP', '@ben:platform.example.org:ECPIP'])
  })

  it('keeps the plain user id where the request names no device', async () => {
    expect(claims((await join('anna')).jwt).sub).toBe('@anna:platform.example.org')
  })

  it('takes no device id that could read as part of a user id', async () => {
    expect(claims((await join('anna', 'x:y')).jwt).sub).toBe('@anna:platform.example.org')
  })
})
