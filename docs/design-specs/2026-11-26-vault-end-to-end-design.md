# Vault: an end-to-end encrypted vault for councils and their units

**Date:** 2026-11-26
**Status:** Draft for operator approval
**Amended:** 2026-12-03: every public-key wrap is hybrid post-quantum (X25519 + ML-KEM-768); see 5.6
**Scope:** modules/vault (rewrite of the data and key model), gremion-ui pages, the host

## 1. Intent and why

Councils keep shared passwords today in a shared Vaultwarden: passwords for the whole council and
passwords that belong to one Referat ("referatsspezifisch"). Gremion's own vault replaces it so the
council has full control and access follows the council's real structure. It starts with passwords
and grows to secure notes and encrypted files, such as the bank PIN.

The server operator (us) must never be able to read an entry: the server holds ciphertext only.

## 2. Goals, non-goals, anti-goals

Goals
- Entries (passwords first; secure notes and files next) per unit: the council itself or any unit below it.
- Access follows Gremion unit membership, granted with the cryptographic step in section 5.3.
- End-to-end encryption: encryption and decryption happen in the browser; the server stores and
  returns ciphertext and wrapped keys only.
- Nothing is lost when a unit's members all rotate out: recovery flows up the unit tree to the
  council, and the council has an out-of-system recovery key.
- Import from a Vaultwarden export.
- Revealing an entry needs a fresh second login and is logged; every key grant is logged.
- Stored ciphertext stays confidential against a future quantum computer ("harvest now, decrypt
  later", section 3.1), from the first release, so no wrap ever has to be retrofitted.

Non-goals
- Being a Bitwarden-compatible server, browser extensions or mobile autofill (later, if at all).
- Recovery by the operator. There is none by design.
- Keeping the Vaultwarden launcher (`/vault-extern`).

Anti-goals
- Any key, passphrase or plaintext reaching the server, a log or a backup in readable form.
- Access granted by a membership change alone without a key holder's cryptographic grant (that
  would mean the server can decrypt).
- One customer's ciphertext or metadata reachable from another customer.

## 3. Constraints and facts (read 2026-11-26)

- Today's modules/vault: a leaf service with ONE database for all customers (VAULT_PG_URL), ONE
  server-side AES-256-GCM key, items looked up by id alone, the list keyed by org unit id only
  (audit 2026-11-26, vault section). It is in modules/disabled.json and has no compose service.
  The step-up-before-reveal and the access log exist and are kept as behaviour.
- Unit tree: customers have one top-level body (the council) with units below it, at any depth
  (gremion kernel `org_units.parent_id`).
- The member import and the app already know who belongs to which unit; that is the access policy.

### 3.1 Threat model: harvest now, decrypt later

- An attacker who copies the vault database, a backup or a log today can keep it and decrypt it
  once a cryptographically relevant quantum computer exists. Vault entries (bank PIN, account
  passwords) and the wrapped unit, council and recovery keys stay sensitive for years, and a
  recovery key printout may sit in a safe for a decade. Confidentiality of stored data is therefore
  the one place where post-quantum protection is needed now.
- Shor's algorithm breaks X25519 (and every elliptic-curve or RSA key agreement); Grover's algorithm
  only halves the effective strength of a symmetric key, so AES-256 keeps about 128-bit strength and
  needs no change.
- Signatures (login, passkeys, release signing) carry no retroactive risk: a forged signature
  tomorrow does not reveal data recorded today. They migrate later, when the platforms offer ML-DSA.
- Transport is already covered: the edge TLS negotiates the hybrid group `X25519MLKEM768`, verified
  2026-12-03 with `openssl s_client -groups X25519MLKEM768` against the live host. TLS protects the
  ciphertext in transit, but the vault does not depend on it: the stored data is protected on its own.

## 4. Approaches considered

1. **Server-side encryption (today's module).** Rejected by the operator: whoever runs the host
   could decrypt.
2. **Run Vaultwarden per customer and integrate it.** Rejected: less control, access does not follow
   Gremion units, a second account model.
3. **Native end-to-end vault with personal keys and unit keys** (chosen). Full control, access
   follows units, server sees ciphertext only.

Recovery for an emptied unit, considered: a paper key per unit, a split key among several board
members, no recovery, or recovery up the unit tree to the council (chosen), plus one out-of-system
recovery key for the council itself (chosen).

## 5. Design

### 5.1 Keys

- **Personal key pair** per user per customer, created in the browser on first vault use. Its
  private half is stored on the server only encrypted under a key derived from the user's **vault
  passphrase** (a slow key derivation such as Argon2id) or protected by a **passkey** where the
  browser supports the needed extension. The vault passphrase is separate from the Gremion login.
- **Unit key** (symmetric) per unit, created in the browser when the unit's vault is first used.
  The server stores it only **wrapped**: once per member with access (under that member's public
  key, a hybrid post-quantum wrap, 5.6) and once under the **parent unit's key** (a symmetric wrap,
  already quantum-safe). The council's key is the root.
- **Entries** are encrypted in the browser under their unit's key (an authenticated cipher); the
  server stores ciphertext plus the minimum metadata needed to list (see open question 3).

### 5.2 Recovery

- Up the tree: any holder of a parent unit's key can unwrap a child unit's key, so the council can
  always recover every unit below it.
- **Council recovery key:** created in the browser when the council vault is set up, shown once as
  a 24-word list and as a one-page printout with the same key as a QR code, never sent to the
  server. The recovery key is a hybrid key pair whose secret halves are both derived from the 24
  words (5.6); only its public key is stored. The council key is additionally wrapped under it, so a
  rotated council key can be re-wrapped to the recovery key without anyone entering the words. It restores the council key when the
  whole council has rotated out. A "replace recovery key" action re-wraps under a new one and
  invalidates the old wrap.

### 5.3 Granting access

- Membership in Gremion makes a person **eligible**; access needs a **grant**: a current key holder
  of the unit (or of any ancestor unit) has their browser wrap the unit key for the newcomer's
  public key. The app shows pending grants to key holders and the newcomer sees "waiting for a
  grant".
- Leaving a unit removes the person's wrapped copy. Entries they could read stay readable to them
  only if they copied them; the design offers a **rotate unit key** action that re-encrypts the
  unit's entries under a new key and re-wraps for the current members (recommended after a term ends).
- Every grant, revocation, rotation, reveal and recovery use is written to the access log (who, for
  whom, which unit, when), never with key material.

### 5.4 Data plane

- One database per customer (`t_<hex>__vault`, the platform's per-customer pattern), not a shared table.
- Items are addressed by customer and id; a foreign id answers 404, not 403.
- The leaf runs as a compose service; it never sees plaintext or unwrapped keys.

### 5.5 Import

- Upload a Vaultwarden (Bitwarden JSON) export in the browser, choose the target unit per folder or
  collection, encrypt in the browser, then send ciphertext. The export file never reaches the server.

### 5.6 Cryptography: hybrid post-quantum wrapping

Grounding: NIST FIPS 203 (ML-KEM, August 2024) and BSI TR-02102-1. TR-02102-1 recommends
post-quantum key establishment only in hybrid combination with a classical method, and names
ML-KEM-768 and ML-KEM-1024 as suitable (editions 2025-01 and 2026-01). Unverified: the 2026-01
edition was read only through secondary reports, not the BSI PDF itself; see open question 4.

**Algorithms**

| Use | Algorithm | Why |
|---|---|---|
| Public-key wrap (personal key, recovery key) | X-Wing: X25519 + ML-KEM-768, combined | hybrid per BSI; holds while either holds |
| Symmetric wrap (unit key under parent unit key) | AES-256-GCM | Grover leaves ~128-bit strength |
| Entry encryption | AES-256-GCM, 96-bit random nonce per encryption | WebCrypto native, FIPS-approved |
| Passphrase to key | Argon2id (parameters: builder, at least the OWASP baseline) | memory-hard, unaffected by quantum |
| Seed expansion | HKDF-SHA-256 with a fixed context label | standard, WebCrypto native |

**The hybrid KEM and its combiner.** Every public-key wrap uses **X-Wing**
(IETF draft `draft-connolly-cfrg-xwing-kem`, CFRG): encapsulation runs ML-KEM-768 and X25519 and
derives the shared secret as

`ss = SHA3-256(ss_MLKEM || ss_X25519 || ct_X25519 || pk_X25519 || XWingLabel)`

(label last, as in the draft; the pinned draft section and its test vectors are authoritative)

The shared secret depends on both secrets, so recovering a wrapped key needs both private halves,
and it stays secret as long as either ML-KEM-768 or X25519 is unbroken. Including the X25519
ciphertext and public key binds the result to the transcript. The ML-KEM ciphertext and public key
are left out deliberately: the X-Wing paper (Barbosa et al., 2024) shows that ML-KEM-768 is
ciphertext-binding by construction (its Fujisaki-Okamoto transform with implicit rejection hashes
the ciphertext), so hashing them again adds nothing; this is a result of the paper, not a property
FIPS 203 states. It is why X-Wing is cheaper than the generic combiners.

Why X-Wing rather than the alternatives:
- the generic combiners of the CFRG hybrid-KEM draft (`draft-irtf-cfrg-hybrid-kems`) and the LAMPS
  composite KEM (`draft-ietf-lamps-pq-composite-kem`) cover the same ground, but they hash more of
  the transcript and leave more parameters to choose; X-Wing is one fixed instance of the same idea;
- the X-Wing private key is a single 32-byte seed, from which the ML-KEM-768 seed (d, z) and the
  X25519 scalar are expanded with SHAKE-256; that makes "derive both halves from one secret"
  (recovery key, passphrase-protected personal key) exact rather than ad hoc;
- it is implemented by `@noble/post-quantum`. Unverified: whether X-Wing (not only ML-KEM) is in
  Chrome's experimental WebCrypto set; one search result said so, the WICG draft was not read.
- The TLS group `X25519MLKEM768` (`draft-ietf-tls-ecdhe-mlkem`) concatenates the two secrets and
  relies on the TLS key schedule as its combiner; it is not reusable outside TLS, so it is not used here.

Unverified: X-Wing and the CFRG hybrid-KEM draft were still Internet-Drafts when last checked;
the builder pins the draft version (and its test vectors) in the algorithm id below.

**Wrapping a key to a public key.** `(ct, ss) = XWing.Encaps(pk)`; the wrapped key is
`AES-256-GCM(key = HKDF-SHA-256(ikm = ss, salt = empty, info = "gremion-vault/wrap/v1", L = 32),
plaintext = unit key, aad = header)` where the header holds the algorithm id, the recipient key id,
the unit id and the unit key version. The reader builds the AAD **from its own context** (the unit
and version it asked for, its own key id), never from the header stored with the wrap; only then
does a wrap moved by the server onto another unit or recipient fail. The symmetric wrap of a unit
key under its parent unit key (`aes256gcm-kw/v1`) binds child unit id, parent unit id and both key
versions the same way.

**Public-key authenticity.** Encrypting to a public key is only as good as knowing whose key it is,
and the server delivers every public key. A host that substitutes its own key at a grant, or as the
recovery key at a council-key rotation, would receive the unit or council key. The hybrid KEM does
not help here; this needs its own mechanism:
- *Recovery public key:* when the recovery key is created, the browser stores
  `HMAC-SHA-256(council key, "gremion-vault/recovery-pk/v1" || pk)` next to it. Every re-wrap to the
  recovery key checks that tag first; "replace recovery key" issues a new tag. The server cannot
  forge it without the council key.
- *Member public keys:* each user's public key is stored with
  `HMAC-SHA-256(K_self, "gremion-vault/member-pk/v1" || user id || pk)`, which protects only against
  silent replacement after the user's own verification; it does not help the granter. The granter
  therefore sees a short fingerprint of the newcomer's key (the same one the newcomer sees on their
  own vault page) and confirms it out of band before the first grant; a key already granted once in
  the customer is pinned per user in the granter's wrapped key store and a later change is flagged.
  Open question 6 asks whether the fingerprint check is mandatory or optional.

**Sizes and storage.** X-Wing (FIPS 203 sizes for the ML-KEM part):

| Item | Bytes |
|---|---|
| X-Wing public key (ML-KEM-768 ek 1184 + X25519 32) | 1216 |
| X-Wing ciphertext (ML-KEM-768 ct 1088 + X25519 32) | 1120 |
| X-Wing private key (seed) | 32 |
| One wrap: ct + nonce 12 + wrapped key 32 + tag 16 + header (~40) | about 1.2 KB |

A classical X25519 wrap is about 0.1 KB, so the hybrid costs about 1.1 KB more per member per unit.
A council of 100 people in 20 units with every member in every unit is 2000 wraps, about 2.4 MB per
customer; real numbers are far lower. Public keys add 1.2 KB per user. Negligible next to entries.

**Personal key.** The browser generates a 32-byte X-Wing seed; the server stores the seed only as
AES-256-GCM ciphertext under a key from Argon2id(vault passphrase) (or the passkey path), plus the
public key. Never the seed in clear.

**Council recovery key.** 24 words = 256 bits of entropy (BIP-39 word list and checksum).
The X-Wing seed is `HKDF-SHA-256(ikm = entropy, salt = empty, info = "gremion-vault/recovery/v1",
L = 32)`. This deliberately differs from the BIP-39 PBKDF2 wallet seed (no passphrase, no 2048
rounds needed for 256 bits of entropy); a builder must not "fix" it to the wallet derivation; X-Wing expands that
seed into both the ML-KEM-768 and the X25519 secret, so the 24 words restore both halves and
nothing else has to be printed. The QR code carries the same 256-bit entropy. Only the public key
reaches the server.

**Versioning and migration.** Every wrapped key, public key and entry carries an algorithm id
(for example `xwing-draft06+aes256gcm/v1`, `aes256gcm-kw/v1`, `aes256gcm-entry/v1`). Readers
dispatch on it; writers use the current id. Switching later (a final X-Wing RFC, a pure ML-KEM
wrap, ML-KEM-1024) adds an id and re-wraps lazily on the next grant, rotation or login of the
key holder, without a format break and without re-encrypting entries (they sit under the unit key,
which does not change). Rejecting unknown or retired ids is a test.

**Libraries.**

| Option | Status (checked 2026-12-03) | Use |
|---|---|---|
| `@noble/post-quantum` (ML-KEM, X-Wing) | no independent audit found; the maintainer states no side-channel protection in JS; the sibling `@noble/curves` and `@noble/hashes` have been audited | chosen for the browser, version pinned, test vectors in CI |
| WebCrypto ML-KEM / X-Wing (WICG "Modern Algorithms") | Chrome experimental, Edge origin trial; none found for Firefox or Safari | not usable as the only path; adopt behind the algorithm id once it ships in all target browsers |
| WebCrypto AES-GCM, HKDF, X25519 | shipped in all current browsers | used for every symmetric step |
| Argon2id (WASM, e.g. `hash-wasm`) | builder evaluates | passphrase only |

Server side holds ciphertext, wrapped keys and public keys only and runs no KEM. Should a server
step ever need one (for example validating a public key's length and encoding), Node 26 with
OpenSSL 3.5 provides ML-KEM natively (unverified for Node 26 specifically; Node exposes ML-KEM
through `crypto.encapsulate` since the 24.x line).

**Side channels.** The browser computes on the user's own device for the user's own keys; a timing
side channel would need code running beside it. Accepted for now and recorded here.

## 6. Testing

- A server-side probe over the database and the logs finds no plaintext, no unwrapped key, no
  passphrase (seeded canary values).
- Two customers: no cross-customer read of any item, list or log, by id or token.
- Grant flow: newcomer cannot decrypt before the grant, can after; a removed member cannot fetch
  their wrap; rotation makes the old key useless.
- Recovery: empty a unit, recover it as a council member; empty the council, recover with the
  printed key and with the word list; replace the recovery key and prove the old one fails.
- Step-up before reveal and the access log, as today.
- Import of a Vaultwarden export with folders and special characters.
- Cryptography: X-Wing and ML-KEM known-answer test vectors from the draft and FIPS 203 pass in CI;
  a wrap fails to open with only the X25519 secret or only the ML-KEM secret; the 24 words
  regenerate the stored recovery public key byte for byte; a wrap moved to another unit or recipient
  fails its AAD check (public-key and parent wraps alike); an unknown algorithm id is refused; a
  substituted recovery public key is refused at re-wrap; a changed member key is flagged to the granter.

## 7. Open questions only the operator can answer

1. **Vault passphrase or passkey first?** A passphrase works everywhere; passkeys are smoother but
   the needed browser support is not universal. My call: passphrase first, passkey as an option.
2. **Who holds the printed recovery key** by default (the office safe, the finance officer, the
   Vorstand)? The design only records that one exists and when it was last replaced.
3. **Entry titles and URLs:** encrypt them too (the list then decrypts in the browser) or keep them
   readable on the server for search? My call: encrypt them; units are small enough.
4. **BSI conformance of the classical half.** TR-02102-1 has historically listed NIST and Brainpool
   curves; whether the current edition names X25519 as the classical partner could not be verified.
   The hybrid holds through ML-KEM-768 either way. My call: keep X25519 (X-Wing); if strict
   TR-02102-1 wording is required, a later algorithm id can switch the classical half.
5. **ML-KEM-768 or ML-KEM-1024?** BSI lists both; 768 is the TLS default and smaller. My call: 768,
   as approved; 1024 stays one algorithm id away.
6. **Fingerprint check at grants: mandatory or optional?** Mandatory is the only defence against a
   host that swaps a newcomer's key, but it adds a step for every grant. My call: mandatory for the
   first grant of a person in a customer, pinned afterwards.
7. **Follow-up, not part of this module:** a small `gremion-verify` check that the edge still
   negotiates `X25519MLKEM768` and fails on a downgrade to classical-only key exchange.

## 8. Left to the builder

The algorithms, combiner, wrap format and versioning are now fixed in 5.6. Left: the Argon2id
parameters, the exact byte layout of the header, the pinned X-Wing draft version, the migration path from today's vault tables (none hold
real data), and the page design.
