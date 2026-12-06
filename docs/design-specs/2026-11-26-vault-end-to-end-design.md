# Vault: an end-to-end encrypted vault for councils and their units

**Date:** 2026-11-26
**Status:** Draft for operator approval
**Amended:** 2026-12-03: every public-key wrap is hybrid post-quantum (X25519 + ML-KEM-768); see 5.6
**Amended:** 2026-12-03 (second pass): operator decisions recorded (section 7); after reading
BSI TR-02102-1 2026-01 itself, the classical half is brainpoolP256r1 and the combiner is CatKDF
(BSI Table 2.1), replacing X25519 / X-Wing
**Confirmed:** 2026-12-06: the operator confirmed brainpoolP256r1 after a second, independent reading of the TR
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
  private half (a 32-byte seed, 5.6) is stored on the server only encrypted under a key that the
  user's **passkey** yields through the WebAuthn PRF extension (decided: passkey first). A
  **vault passphrase** (Argon2id) follows later as a fallback for browsers or authenticators without
  PRF; until then such a user cannot open the vault and sees why. Both are separate from the
  Gremion login.
- **Unit key** (symmetric) per unit, created in the browser when the unit's vault is first used.
  The server stores it only **wrapped**: once per member with access (under that member's public
  key, a hybrid post-quantum wrap, 5.6) and once under the **parent unit's key** (a symmetric wrap,
  already quantum-safe). The council's key is the root.
- **Entries** are encrypted in the browser under their unit's key (an authenticated cipher); the
  server stores ciphertext plus the minimum metadata needed to list. Titles and URLs are encrypted
  too (decided); the list decrypts in the browser and search runs there.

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
- **Custody is shared, and the design says so.** A printout ends up in an archive or a folder that
  several council members know about. There is no single named holder and the app does not pretend
  otherwise. What that means: anyone who can reach the folder can take or photograph the page
  without trace and, together with the stored ciphertext (which only the host or a backup holds),
  unwrap the council key and with it every unit key. The recovery key protects against *loss*, not
  against a council member with access to the folder. Mitigations: the app shows the council when
  the key was created and last replaced; replacing it (after a term change, or when someone who left
  may know the folder) is one action; every use is in the access log; the printout says what it is
  and asks to be kept in a sealed envelope whose seal is checked at each term change.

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

**Grounding.** NIST FIPS 203 (ML-KEM, August 2024) and BSI TR-02102-1 *Cryptographic Mechanisms:
Recommendations and Key Lengths*, **Version 2026-01** (23 January 2026), read in the PDF itself on
2026-12-03. Page numbers are the PDF's printed page numbers:

- Section 2.1, p. 28: the quantum-safe mechanisms "should be used in 'hybrid' form", combined with
  a classical method; sole classical key agreement is recommended only until the end of 2031 (end of
  2030 for very high protection needs).
- Section 2.2 and Table 2.1, p. 29: the recommended **hybridisation mechanisms** are *CatKDF*
  (ETSI TS 103 744, reference [38]) and *KeyCombine* (NIST SP 800-227, Section 4.6.1 Eq. (9) with
  Section 4.6.2 Eq. (15), reference [113]). CatKDF is recommended with KMAC or HKDF; with HKDF the
  input layout must follow ETSI TS 103 744 Section 8.2.3. The combination must include
  "context-dependent information" and stay secure while either method is secure.
- Section 2.4.3 and Table 2.7, p. 38: **ML-KEM-768 and ML-KEM-1024** are suitable for long-term
  protection of confidential information.
- Appendix B.3 and Table B.3, p. 75: the recommended EC parameters are **brainpoolP256r1,
  brainpoolP320r1, brainpoolP384r1, brainpoolP512r1**. The guideline does not name Curve25519 /
  X25519, Curve448, or the NIST curves (P-256 and so on) anywhere in the text.
- Section 3 (Table 3.2 and remarks): GCM is a recommended mode, with 96-bit IVs and tags of at least
  96 bits. The 2022-01 revision added Argon2id for password-based key derivation (change log).

**Consequence (decided by the operator: follow BSI if it does not accept X25519).** The first
draft of this amendment used X-Wing (X25519 + ML-KEM-768 with its own SHA3 combiner). Neither
X25519 nor the X-Wing combiner is in TR-02102-1 2026-01, so the design now uses
**brainpoolP256r1 ECDH + ML-KEM-768, combined with CatKDF over HKDF-SHA-256**. P-256 was the other
candidate the operator named; BSI does not list it either, so brainpool is the only choice that is
literally TR-conformant. brainpoolP256r1 meets the TR's ECDH key length (Table 1.2) and is only the
fallback half: the post-quantum strength comes from ML-KEM-768.

**Algorithms**

| Use | Algorithm | BSI TR-02102-1 2026-01 |
|---|---|---|
| Public-key wrap (personal key, recovery key) | brainpoolP256r1 ECDH + ML-KEM-768, CatKDF (HKDF-SHA-256) | Tables 2.1, 2.7, B.3 |
| Symmetric wrap (unit key under parent unit key) | AES-256-GCM | Table 3.2; Grover leaves ~128-bit strength |
| Entry encryption | AES-256-GCM, 96-bit random IV per encryption, 128-bit tag | Table 3.2 and remarks |
| Unlock key (passkey) | WebAuthn PRF output → HKDF-SHA-256 | HKDF per Section B.1.1 (builder to cite exact line) |
| Unlock key (passphrase, later) | Argon2id | change log 2022-01; parameters left to builder |

**The hybrid KEM.** To wrap a key to a recipient with public key `pk = (pk_EC, pk_ML)`:

1. `ct_ML, ss_ML = ML-KEM-768.Encaps(pk_ML)` (FIPS 203).
2. Ephemeral brainpoolP256r1 key pair `(e, E)`; `ss_EC = ECDH(e, pk_EC)` (x-coordinate, 32 bytes).
3. `K = CatKDF-HKDF-SHA-256(ss_EC || ss_ML, context)` with the input layout of ETSI TS 103 744
   Section 8.2.3, where `context` contains the algorithm id, `E`, `ct_ML`, `pk_EC`, `pk_ML` (or its
   SHA-256), the recipient key id, the unit id and the unit key version. This is the
   "context-dependent information" Section 2.2 asks for; hashing both ciphertexts and both public
   keys makes the binding hold without relying on ML-KEM-specific properties.
4. The wrapped key is `AES-256-GCM(key = K, plaintext = unit key, aad = context)`; stored are
   `E`, `ct_ML`, the IV, the ciphertext and tag, and the header.

`K` depends on both secrets, so unwrapping needs both private halves, and it stays secret while
either brainpoolP256r1 ECDH or ML-KEM-768 is unbroken. The reader builds `context` **from its own
side** (the unit and version it asked for, its own key id and public key), never from the stored
header; only then does a wrap that the server moved onto another unit or recipient fail. The
symmetric wrap of a unit key under its parent unit key (`aes256gcm-kw/v1`) binds child unit id,
parent unit id and both key versions in its AAD the same way.

Unverified: the exact byte layout of CatKDF in ETSI TS 103 744 Section 8.2.3 (the ETSI document was
not read; only its citation in the TR). The builder reads it and pins it with test vectors. KeyCombine
from NIST SP 800-227 is the TR's other option and an acceptable substitute behind a different
algorithm id.

**Private keys and seeds.** Each key pair is derived from one 32-byte seed:
`seed_ML (64 bytes: d || z) = HKDF-SHA-256(ikm = seed, salt = empty, info = "gremion-vault/mlkem768/v1", L = 64)`
and the brainpool scalar is
`HKDF-SHA-256(ikm = seed, salt = empty, info = "gremion-vault/bp256/v1", L = 48)` reduced mod n
and mapped into [1, n-1] (the FIPS 186-5 "extra random bits" method; 48 bytes leave a bias below
2^-128). `ML-KEM.KeyGen_internal(d, z)` from FIPS 203 is deterministic, so the seed restores both
halves exactly. Only the seed is ever stored (encrypted) or printed.

**Personal key.** The browser generates the 32-byte seed; the server stores it only as AES-256-GCM
ciphertext under a key from the passkey's PRF output (HKDF, `info = "gremion-vault/unlock-prf/v1"`),
plus the public key. Later, a second copy under Argon2id(vault passphrase) for the fallback.

**Council recovery key.** 24 words = 256 bits of entropy (BIP-39 word list and checksum). The seed
is `HKDF-SHA-256(ikm = entropy, salt = empty, info = "gremion-vault/recovery/v1", L = 32)`, and the
seed gives both halves as above, so the 24 words restore both secrets and nothing else has to be
printed. This deliberately differs from the BIP-39 PBKDF2 wallet seed; a builder must not "fix" it
to the wallet derivation. The QR code carries the same 256-bit entropy. Only the public key reaches
the server.

**Public-key authenticity.** Encrypting to a public key is only as good as knowing whose key it is,
and the server delivers every public key. A host that substitutes its own key at a grant, or as the
recovery key at a council-key rotation, would receive the unit or council key. The hybrid KEM does
not help here; this needs its own mechanism:
- *Recovery public key:* when the recovery key is created, the browser stores
  `HMAC-SHA-256(council key, "gremion-vault/recovery-pk/v1" || pk)` next to it. Every re-wrap to the
  recovery key checks that tag first; "replace recovery key" issues a new tag. The server cannot
  forge it without the council key.
- *Member public keys (decided: mandatory check):* before a person's **first** grant in a customer,
  the granter sees a short fingerprint of the newcomer's public key (SHA-256 over the encoded key,
  shown as words or digit groups; the newcomer sees the same on their own vault page) and confirms
  it out of band. The confirmed key is then pinned for that person in the granter's encrypted key
  store, and a later change is flagged and blocks grants until re-confirmed.

**Sizes and storage.**

| Item | Bytes |
|---|---|
| Public key: ML-KEM-768 ek 1184 + brainpoolP256r1 point 65 (uncompressed) | 1249 |
| Wrap: ct_ML 1088 + ephemeral point 65 + IV 12 + wrapped key 32 + tag 16 + header (~40) | about 1.25 KB |
| Private key (seed) | 32 |

A classical-only wrap is about 0.15 KB, so the hybrid costs about 1.1 KB more per member per unit.
A council of 100 people in 20 units with every member in every unit is 2000 wraps, about 2.5 MB
per customer; real numbers are far lower. Negligible next to entries.

**Versioning and migration.** Every wrapped key, public key and entry carries an algorithm id
(for example `bp256+mlkem768+catkdf-hkdf256+aes256gcm/v1`, `aes256gcm-kw/v1`,
`aes256gcm-entry/v1`). Readers dispatch on it; writers use the current id. A later switch (KeyCombine,
ML-KEM-1024, a larger brainpool curve, pure ML-KEM once BSI recommends it alone) adds an id and
re-wraps lazily on the next grant, rotation or unlock of the key holder, without a format break and
without re-encrypting entries (they sit under the unit key, which does not change). Unknown or
retired ids are refused, and that is tested.

**Libraries.**

| Option | Status (checked 2026-12-03) | Use |
|---|---|---|
| `@noble/post-quantum` (ML-KEM-768) | no independent audit found; the maintainer states no side-channel protection in JS | chosen for the browser, version pinned, FIPS 203 vectors in CI |
| brainpoolP256r1 ECDH | **not in WebCrypto** (which offers only P-256/384/521 and X25519); needs a JS implementation such as `@noble/curves` | Unverified: that the pinned `@noble/curves` release includes brainpool, and the audit scope of that part; the builder checks before starting |
| WebCrypto ML-KEM (WICG "Modern Algorithms") | Chrome experimental, Edge origin trial; none found for Firefox or Safari | not usable as the only path; adopt behind the algorithm id once it ships in all target browsers |
| WebCrypto AES-GCM, HKDF, HMAC | shipped in all current browsers | every symmetric step |
| WebAuthn PRF extension | supported by current major browsers and platform authenticators, not by every security key | unlock; passphrase fallback later |

Server side holds ciphertext, wrapped keys and public keys only and runs no KEM. Should a server
step ever need one (for example validating a public key's encoding), OpenSSL 3.5 provides ML-KEM
natively (unverified for Node 26 specifically; Node exposes ML-KEM through `crypto.encapsulate`
since the 24.x line), and OpenSSL supports the brainpool curves.

**Side channels.** The browser computes on the user's own device for the user's own keys; a timing
side channel would need code running beside it. Accepted for now and recorded here.

**Transport note.** The edge TLS group `X25519MLKEM768` uses X25519, which TR-02102-1 Part 1 does
not list; TLS is covered by TR-02102-2, which was not read here. The vault does not depend on it
either way. A `gremion-verify` check that the edge keeps negotiating a hybrid group and fails on a
classical-only fallback is being built separately (decision 7).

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
- Cryptography: ML-KEM (FIPS 203) and brainpoolP256r1 ECDH known-answer vectors and CatKDF
  vectors (where ETSI publishes them) pass in CI; a wrap fails to open with only the brainpool
  secret or only the ML-KEM secret; the 24 words
  regenerate the stored recovery public key byte for byte; a wrap moved to another unit or recipient
  fails its AAD check (public-key and parent wraps alike); an unknown algorithm id is refused; a
  substituted recovery public key is refused at re-wrap; a changed member key is flagged to the granter.

## 7. Operator decisions (2026-12-03)

1. **Unlock:** passkey first (WebAuthn PRF); a vault passphrase (Argon2id) follows later as a fallback.
2. **Printed recovery key:** no named single holder. Custody is shared by default, and 5.2 says
   plainly what that means.
3. **Entry titles and URLs:** encrypted, like everything else; the list decrypts in the browser.
4. **BSI conformance:** verify against the TR itself and switch if X25519 is not accepted. Done:
   TR-02102-1 2026-01 lists only brainpool curves (Table B.3, p. 75) and CatKDF / KeyCombine as
   combiners (Table 2.1, p. 29), so the design uses brainpoolP256r1 + ML-KEM-768 with CatKDF.
5. **ML-KEM-768** (Table 2.7, p. 38 lists 768 and 1024).
6. **Fingerprint check before a member's first grant:** mandatory.
7. **`gremion-verify` check against a classical-only TLS fallback:** yes, now; built separately as
   its own code unit, not part of this module.

## 8. Left to the builder

The algorithms, combiner, wrap format and versioning are fixed in 5.6. Left: the exact CatKDF byte
layout from ETSI TS 103 744 Section 8.2.3, a brainpool implementation and its audit status, the
fingerprint format, the Argon2id parameters, the exact byte layout of the header, the migration path
from today's vault tables (none hold real data), and the page design.
