// Symmetric wrap of a child unit key under its parent unit key (plan S1, A6). Imports nothing from @noble/*.
// Blob: u8 algLen || alg || iv(12) || sealed(32+16) = 76 bytes. The parent key is used through its `child-wrap` subkey.

import { SYM_WRAP, SIZE, WRAP_LEN } from './constants'
import { VaultCryptoError, assertLength, concat, defaultRng, frame, lp, openBody, sealBody, u32be, unframe, utf8, uuidBytes, type Rng } from './bytes'
import { subkeys } from './subkeys'

export type SymContext = { childUnitId: string; childVersion: number; parentUnitId: string; parentVersion: number }

/** `lp(alg) || lp(childUnitId) || u32be(childVersion) || lp(parentUnitId) || u32be(parentVersion)`: the GCM AAD. */
export function symWrapContext(ctx: SymContext): Uint8Array {
  return concat(lp(utf8(SYM_WRAP)), lp(uuidBytes(ctx.childUnitId)), u32be(ctx.childVersion), lp(uuidBytes(ctx.parentUnitId)), u32be(ctx.parentVersion))
}

export async function wrapKeyUnderKey(i: { parentKey: Uint8Array; key: Uint8Array; ctx: SymContext }, rng: Rng = defaultRng): Promise<Uint8Array> {
  assertLength('key', i.key, SIZE.unitKey)
  const { childWrap } = await subkeys(i.parentKey)
  const wrap = frame(SYM_WRAP, await sealBody(childWrap, symWrapContext(i.ctx), i.key, rng))
  if (wrap.length !== WRAP_LEN[SYM_WRAP]) throw new VaultCryptoError('internal', 'wrap has the wrong length')
  return wrap
}

export async function unwrapKeyUnderKey(i: { parentKey: Uint8Array; wrap: Uint8Array; ctx: SymContext }): Promise<Uint8Array> {
  const body = unframe(i.wrap, SYM_WRAP)
  if (body.length !== SIZE.iv + 32 + SIZE.tag) throw new VaultCryptoError('bad_length', 'symmetric wrap has the wrong length')
  const { childWrap } = await subkeys(i.parentKey)
  return openBody(childWrap, symWrapContext(i.ctx), body)
}
