// The user name of a new account, in one place: the provisioner (kc-admin-api.ts, tenant-provision.ts) and the admin
// client (keycloak-admin.ts) all take it from here.
//
// The name is random. It says nothing about the person or their address, and it cannot be worked out from either.
// Synapse takes the Matrix localpart from preferred_username, and page addresses carry it too, so it holds only
// lower-case letters, digits and one hyphen, and starts with a letter. No vowels (it spells no word), and no l, 0
// or 1 (it can be read aloud). People sign in with their address, so nobody has to remember it.
import { randomInt } from 'node:crypto'

const LETTERS = 'bcdfghjkmnpqrstvwxz'
const CHARACTERS = `${LETTERS}23456789`

/** `pick(n)`: a whole number from 0 up to n, not including n. */
export function neutralUsername(pick: (n: number) => number = (n) => randomInt(n)): string {
  const from = (set: string) => set[pick(set.length)]!
  const rest = Array.from({ length: 7 }, () => from(CHARACTERS)).join('')
  const name = from(LETTERS) + rest
  return `${name.slice(0, 4)}-${name.slice(4)}`
}

export const USERNAME_TRIES = 5

/**
 * Runs `create` with a new name. While `nameWasTaken` says the NAME was the reason it failed, it runs again with
 * another one, at most USERNAME_TRIES times in all; the last error is thrown.
 */
export async function createWithNeutralUsername<T>(
  create: (username: string) => Promise<T>,
  nameWasTaken: (err: unknown) => boolean | Promise<boolean>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await create(neutralUsername())
    } catch (err) {
      if (!(await nameWasTaken(err)) || attempt >= USERNAME_TRIES) throw err
    }
  }
}
