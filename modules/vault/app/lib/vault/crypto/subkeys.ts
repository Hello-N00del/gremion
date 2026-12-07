// Five HKDF subkeys of a unit key (plan S1, A12b, A22). A unit key is never used raw. Imports nothing from @noble/*.

import { SIZE, subkeyInfo } from './constants'
import { assertLength, hkdf } from './bytes'

const NO_SALT = new Uint8Array(0)

export type Subkeys = { entry: Uint8Array; childWrap: Uint8Array; mac: Uint8Array; recoveryPkMac: Uint8Array; holderProof: Uint8Array }

export async function subkeys(unitKey: Uint8Array): Promise<Subkeys> {
  assertLength('unit key', unitKey, SIZE.unitKey)
  const [entry, childWrap, mac, recoveryPkMac, holderProof] = await Promise.all([
    hkdf(unitKey, NO_SALT, subkeyInfo('entry'), 32),
    hkdf(unitKey, NO_SALT, subkeyInfo('child-wrap'), 32),
    hkdf(unitKey, NO_SALT, subkeyInfo('mac'), 32),
    hkdf(unitKey, NO_SALT, subkeyInfo('recovery-pk-mac'), 32),
    hkdf(unitKey, NO_SALT, subkeyInfo('holder-proof'), 32),
  ])
  return { entry, childWrap, mac, recoveryPkMac, holderProof }
}
