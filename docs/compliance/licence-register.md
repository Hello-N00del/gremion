# Third-party licence register

> **Status: standing register (TASK-005).** Last read: **2026-09-25**.
> Every licence below was read directly from the project's own licence file at the
> commit linked in the table, not from a package index, a badge or a README summary.
> The "Deployed as" pins were last compared with the compose files and Dockerfiles on
> **2026-12-12**; the licence files were not re-read then (section 3 lists where the
> shipped version is newer than the version read).
> Nothing here is legal advice; it records what each project's licence file says.

## 1. The rule

1. **No sales artefact, offer, website text, demo script or the trust document**
   (the public statement of what the record proves and does not) **states a licence for
   any system in section 2 that differs from the "SPDX expression" column below.**
   Where copy needs a licence name, it uses that column or the "Plain wording" column
   verbatim.
2. **A system not in this register gets no licence claim at all** until a row is added
   by the procedure in section 4.
3. **The register is re-read at every version bump** of a listed system, and the row's
   commit, date and file hash are updated in the same change as the bump. A bump that
   changes a licence file changes this register before any copy is touched.
4. A licence file that offers **an alternative commercial licence** is recorded as such;
   copy never implies that the platform holds or needs that commercial licence.

## 2. Register

"Version read" is the release the licence file was read at. "Deployed as" says how that
release relates to what the distribution actually runs; where they are not the same
commit, the gap is stated rather than hidden.

| System | Upstream repository | Version read | Deployed as (pins checked 2026-12-12) | Commit read (linked) | Licence file | What the file states | SPDX expression | Plain wording for copy |
|---|---|---|---|---|---|---|---|---|
| Nextcloud (server) | nextcloud/server | tag `v33.0.9` | the upstream `nextcloud:33-apache` image pinned by digest (`docker/nextcloud/Dockerfile`), extended by the distribution and built as `gremion-nextcloud`; the tag names the major only, the digest fixes the 33.x patch level that runs (not recorded in this repository, so the licence files were read at the newest 33.x release on 2026-09-25) | [`4d7d05e`](https://github.com/nextcloud/server/blob/4d7d05e778398cdce1428b20d8687386edbc8268/COPYING) | `COPYING` (full AGPL v3 text) + `COPYING-README` | GNU Affero General Public License v3; `COPYING-README` carries `SPDX-License-Identifier: AGPL-3.0-or-later` and says "or any later version of the AGPL, unless otherwise noted". The root `LICENSES/` directory holds per-file REUSE texts for bundled components; it is not the project licence | `AGPL-3.0-or-later` | "GNU AGPL v3 or later" |
| Collabora Online | CollaboraOnline/online | tag `cp-24.04.10-1` | the Collabora Online Development Edition (CODE) image `collabora/code:26.04.6.2.1`, pinned by digest in `docker/collabora/Dockerfile` and built as `gremion-collabora`; the licence file was read at the 24.04.10 release (the source repository does not tag CODE builds, so the tag was matched by version number), a re-read at the 26.04 line is owed (section 3) | [`3799c09`](https://github.com/CollaboraOnline/online/blob/3799c094dabf7528da564b50db3e91df9007e35f/COPYING) | `COPYING` | "subject to the terms of the Mozilla Public License, v. 2.0" | `MPL-2.0` | "Mozilla Public License 2.0" |
| Matrix homeserver (Synapse) | element-hq/synapse | tag `v1.124.0` | the upstream image `matrixdotorg/synapse:v1.166.0`, pinned by tag and digest in `modules/messaging/synapse/Dockerfile` (built in this repository as `gremion-synapse`); the licence file was read at v1.124.0, a re-read at v1.166.0 is owed (section 3) | [`c1b7c6b`](https://github.com/element-hq/synapse/blob/c1b7c6b12e7b9b2cf586a3210145f70a5e30ed67/LICENSE) | `LICENSE` (full AGPL v3 text) | GNU Affero General Public License v3; the same commit's `pyproject.toml` declares `license = "AGPL-3.0-or-later"` | `AGPL-3.0-or-later` | "GNU AGPL v3 or later" |
| LiveKit (server) | livekit/livekit | tag `v1.7.2` | the upstream image `livekit/livekit-server:v1.7.2`, pinned by tag and digest in `docker-compose.yml` (service `livekit`, profile `video`, so deployed only where that profile is enabled) | [`28f7977`](https://github.com/livekit/livekit/blob/28f797786b4537dbd12feec25c9f50e8270871ba/LICENSE) | `LICENSE` (+ `NOTICE`) | Apache License, Version 2.0 | `Apache-2.0` | "Apache License 2.0" |
| Element Call | element-hq/element-call | tag `v0.26.0` (latest release on 2026-09-25) | the upstream web app image `ghcr.io/element-hq/element-call`, pinned by digest only (no tag is named) in `docker/element-call/Dockerfile` and built as `gremion-element-call` (service `element-call`, profile `video`); the release read is the latest on 2026-09-25, not mapped to the pinned digest from this repository (see section 3) | [`71593f1`](https://github.com/element-hq/element-call/blob/71593f1a245b1afa971e3940596e1c500edf9548/LICENSE-AGPL-3.0) | `LICENSE-AGPL-3.0` + `LICENSE-COMMERCIAL` | GNU Affero General Public License v3; the file does not state "only" or "or later", the same commit's source headers declare `SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial` (e.g. `src/main.tsx`), while its `README.md` says "or (at your option) any later version". `LICENSE-COMMERCIAL` offers a separate commercial licence from the vendor as an alternative | `AGPL-3.0-only OR LicenseRef-Element-Commercial` (the narrower, per-file declared reading) | "GNU AGPL v3 (dual-licensed; a commercial licence is available from the vendor)" |
| Keycloak | keycloak/keycloak | tag `26.6.1` | the upstream Keycloak image `quay.io/keycloak/keycloak:26.6.1`, pinned by tag and digest in `docker-compose.yml` | [`5bebfac`](https://github.com/keycloak/keycloak/blob/5bebfac09dd9abc5fe8b43f00ac596f0a5c998d1/LICENSE.txt) | `LICENSE.txt` | Apache License, Version 2.0 | `Apache-2.0` | "Apache License 2.0" |
| Vaultwarden | dani-garcia/vaultwarden | tag `1.36.0` | **not bundled**: the council's own externally operated instance, version not known to the distribution; 1.36.0 is the release read, not a deployed pin (wiki page [What runs on a host](https://github.com/Hello-N00del/gremion/wiki/What-runs-on-a-host#what-does-not-run-here), section "What does not run here") | [`f21a3ad`](https://github.com/dani-garcia/vaultwarden/blob/f21a3adae2fbb8582b60b121783c597fe6895ff4/LICENSE.txt) | `LICENSE.txt` (full AGPL v3 text) | GNU Affero General Public License v3; the same commit's `Cargo.toml` declares `license = "AGPL-3.0-only"` | `AGPL-3.0-only` | "GNU AGPL v3" |
| Helios (elections overlay) | benadida/helios-server | the commit recorded at the last bump check (below) | **not deployed and not pinned from this repository**: it carries no `helios-src` submodule and no Helios image, and the elections module is held off (elections-scope.md, section 1). The commit read is the pin the repository that carries the submodule recorded at its last bump check, which `ops/scripts/helios-submodule-check.sh` verifies there at every bump | [`c7d5e60`](https://github.com/benadida/helios-server/blob/c7d5e60fbf9123be13d250a2ad9dae9efd8978e3/LICENSE) | `LICENSE` | Apache License, Version 2.0 | `Apache-2.0` | "Apache License 2.0" |
| Stalwart (vendor mail server) | stalwartlabs/stalwart | `v0.15.5` (the Community Edition image `v0.15-alpine`, 2026-09-28) | the upstream image `docker.io/stalwartlabs/stalwart@sha256:0620ceba9165c104789d5cacb0aa209e7f16295f54edead631b1925b1ccc1ccf` (`STALWART_IMAGE`, infra/host/templates/env/mail.env.tmpl), configuration only, unmodified ([vendor-mail-licence.md](vendor-mail-licence.md)); the commit is the image's own `org.opencontainers.image.revision` label | [`9aecfc1`](https://github.com/stalwartlabs/stalwart/blob/9aecfc1dfd53a87c8918a6a98123c50af2001998/LICENSES/AGPL-3.0-only.txt) | `LICENSES/AGPL-3.0-only.txt` + `LICENSES/LicenseRef-SEL.txt` (REUSE layout; no root `LICENSE` file) | GNU Affero General Public License v3 and the "Stalwart Enterprise License 1.0 (SELv1)" (last updated April 29, 2025); the same commit's `README.md` says "dual-licensed under the GNU Affero General Public License v3.0 ... and the Stalwart Enterprise License v1 (SELv1)" with a per-file REUSE notice, and `crates/main/Cargo.toml` (version `0.15.5`) declares `license = "AGPL-3.0-only OR LicenseRef-SEL"` | `AGPL-3.0-only OR LicenseRef-SEL` (as declared); the distribution runs it under `AGPL-3.0-only` and holds no SEL licence | "GNU AGPL v3 (dual-licensed; a commercial licence is available from the vendor)" |

Full commit SHAs and the SHA-256 of each licence file as read, so a later reader can
tell whether a file changed without trusting this table:

| System | Full commit SHA | File | SHA-256 of the file as read |
|---|---|---|---|
| Nextcloud | `4d7d05e778398cdce1428b20d8687386edbc8268` | `COPYING` | `57c8ff33c9c0cfc3ef00e650a1cc910d7ee479a8bc509f6c9209a7c2a11399d6` |
| Nextcloud | `4d7d05e778398cdce1428b20d8687386edbc8268` | `COPYING-README` | `c269f524e3e81989b05eba49b82a9e523188fa898ba2d8a561338a5aa8b8f1df` |
| Collabora Online | `3799c094dabf7528da564b50db3e91df9007e35f` | `COPYING` | `2bfdca60adf803108d4c7f009000bea76ad00e621e163197881b0eaae91b530e` |
| Synapse | `c1b7c6b12e7b9b2cf586a3210145f70a5e30ed67` | `LICENSE` | `0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0` |
| LiveKit | `28f797786b4537dbd12feec25c9f50e8270871ba` | `LICENSE` | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |
| Element Call | `71593f1a245b1afa971e3940596e1c500edf9548` | `LICENSE-AGPL-3.0` | `0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0` |
| Element Call | `71593f1a245b1afa971e3940596e1c500edf9548` | `LICENSE-COMMERCIAL` | `1197de6d29c5037c6d9b5c3607d72eaa90b5045f2d623400e870825fdcf7666e` |
| Keycloak | `5bebfac09dd9abc5fe8b43f00ac596f0a5c998d1` | `LICENSE.txt` | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |
| Vaultwarden | `f21a3adae2fbb8582b60b121783c597fe6895ff4` | `LICENSE.txt` | `8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef` |
| Helios | `c7d5e60fbf9123be13d250a2ad9dae9efd8978e3` | `LICENSE` | `b40930bbcf80744c86c46a12bc9da056641d722716c378f5659b9e555ef833e1` |
| Stalwart | `9aecfc1dfd53a87c8918a6a98123c50af2001998` | `LICENSES/AGPL-3.0-only.txt` | `d8a6cc31abc16b6748c7a21f21611f5a1ec33f67d22ca23d7da1c19b95496bee` |
| Stalwart | `9aecfc1dfd53a87c8918a6a98123c50af2001998` | `LICENSES/LicenseRef-SEL.txt` | `d4b71ae72ed800ce05f378fe2286c53404f7b8d52cb86c03382c88565bffa6ba` |

Identical hashes across rows are expected: those projects ship the unmodified licence
text (Synapse and Element Call the same AGPL v3 file; LiveKit and Keycloak the same
Apache 2.0 file). The Helios file differs from the stock Apache text only in its
appendix placeholders (`{}` in place of `[]`, the older template); its terms section
(from "TERMS AND CONDITIONS" to "END OF TERMS AND CONDITIONS", whitespace-normalised) is
identical to LiveKit's and Keycloak's, and the bump script checks exactly that. Hashes are
of the blob at the commit (LF line endings), not of a checked-out working copy.

## 2a. Development tooling (dev-only, not shipped in any image)

Not one of TRD-265's seven systems and out of the marketing-copy check's scope (section 5
names the systems it cross-checks; these are not among them) — recorded here anyway, in the
same format, because R25-oxlint (2026-09-26) introduced them as root `devDependencies`. Read
directly from the installed npm package's own `LICENSE` file and `package.json`, the same as
section 2's rule 1, except the "Commit read" link points at the npm-published package tree
(no upstream git commit was individually resolved for these dev-only rows). Standalone
`oxlint`/`oxlint-tsgolint`, pinned directly (`--save-exact`), replace the earlier
`vite-plus`-mediated pin: `vite-plus` as a workspace devDependency made pnpm resolve peers
against its bundled vite core + Vitest 5, which broke gremion-ui svelte-check, so it is not a
root dependency here and carries no row.

| System | Upstream repository | Version read | Deployed as | Package artefact read | Licence file | What the file states | SPDX expression | Plain wording for copy |
|---|---|---|---|---|---|---|---|---|
| oxlint | oxc-project/oxc, `npm/oxlint` directory (npm `oxlint`) | `1.85.0` (exact pin, root `devDependency`) | dev-only tooling (the linter `pnpm run lint:js` / `make lint-js` runs); never shipped in any built image | `node_modules/oxlint/LICENSE` as installed from the pinned npm release | `LICENSE` (full MIT text) | "MIT License / Copyright (c) 2024-present VoidZero Inc. & Contributors"; the same release's `package.json` declares `"license": "MIT"` | `MIT` | "MIT License" |
| oxlint-tsgolint | oxc-project/tsgolint (npm `oxlint-tsgolint`) | `7.0.2003` (exact pin, root `devDependency`) | dev-only tooling (type-aware lint rules `options.typeAware` / `--type-aware` runs on top of); never shipped in any built image | `node_modules/oxlint-tsgolint/LICENSE` as installed from the pinned npm release | `LICENSE` (full MIT text) | "MIT License / Copyright (c) 2025 July-present VoidZero Inc. & Contributors"; the same release's `package.json` declares `"license": "MIT"` | `MIT` | "MIT License" |

SHA-256 of each licence file as installed (hash of the file on disk in `node_modules`, not a
checked-out git blob — no upstream commit was individually resolved for these rows):

| System | Version | File | SHA-256 of the file as read |
|---|---|---|---|
| oxlint | `1.85.0` | `LICENSE` | `95ced5ecf1133fbf41d409b5555c86c344f83f3b019926057ddbc07cfdcc27b3` |
| oxlint-tsgolint | `7.0.2003` | `LICENSE` | `c211cc5336d2d47f21322aca35c8149699de621edc447294b617048d05a745ce` |

## 2b. The operator-only observability stack (TASK-039, read 2026-10-02)

The ops project `compose/observability/` (`${STACK}-ops`): operator-side, non-council,
never offered to a council and never member-facing (TRD-199). Read by section 4's
procedure at the release each image is digest-pinned to in
`compose/observability/docker-compose.yml`; not one of TRD-265's seven systems, so the
marketing-copy check does not read this table. Each repository's root carries `LICENSE`
and `LICENSING.md` (Grafana also `NOTICE.md`); `LICENSING.md` names the default licence
and the sub-directories that are Apache-2.0 instead.

| System | Upstream repository | Version read | Deployed as | Commit read (linked) | Licence file | What the file states | SPDX expression | Plain wording for copy |
|---|---|---|---|---|---|---|---|---|
| Grafana | grafana/grafana | tag `v12.4.0` | the upstream image `grafana/grafana:12.4.0`, digest-pinned | [`d1729c5`](https://github.com/grafana/grafana/blob/d1729c53a7f44e2e58947eb44eb896c2fb1c30b3/LICENSE) | `LICENSE` (+ `LICENSING.md`, `NOTICE.md`) | the GNU Affero General Public License, Version 3 text; `LICENSING.md`: "The default license for this project is AGPL-3.0-only", listed directories Apache-2.0 | `AGPL-3.0-only` | "GNU Affero General Public License v3.0 only" |
| Loki | grafana/loki | tag `v3.7.0` | the upstream image `grafana/loki:3.7.0`, digest-pinned | [`3361de2`](https://github.com/grafana/loki/blob/3361de24b692875d77bd7433cd6baa7c68dc0ef9/LICENSE) | `LICENSE` (+ `LICENSING.md`) | the GNU Affero General Public License, Version 3 text; `LICENSING.md`: "The default license for this project is AGPL-3.0-only", listed folders Apache-2.0 | `AGPL-3.0-only` | "GNU Affero General Public License v3.0 only" |
| Tempo | grafana/tempo | tag `v2.10.0` | the upstream image `grafana/tempo:2.10.0`, digest-pinned | [`5773eb8`](https://github.com/grafana/tempo/blob/5773eb8b0bdd4439a6c065e54f777e4f77d419a1/LICENSE) | `LICENSE` (+ `LICENSING.md`) | the GNU Affero General Public License, Version 3 text; `LICENSING.md`: "The default license for this project is AGPL-3.0-only", listed folders Apache-2.0 | `AGPL-3.0-only` | "GNU Affero General Public License v3.0 only" |
| Alloy | grafana/alloy | tag `v1.14.0` | the upstream image `grafana/alloy:v1.14.0`, digest-pinned | [`9c463f2`](https://github.com/grafana/alloy/blob/9c463f233171efef2ddd5f272f09a7adac4078fe/LICENSE) | `LICENSE` (+ `LICENSING.md`) | Apache License, Version 2.0; `LICENSING.md`: "The default license for this project is Apache-2.0" | `Apache-2.0` | "Apache License 2.0" |

| System | Full commit SHA | File | SHA-256 of the file as read |
|---|---|---|---|
| Grafana | `d1729c53a7f44e2e58947eb44eb896c2fb1c30b3` | `LICENSE` | `0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0` |
| Loki | `3361de24b692875d77bd7433cd6baa7c68dc0ef9` | `LICENSE` | `0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0` |
| Tempo | `5773eb8b0bdd4439a6c065e54f777e4f77d419a1` | `LICENSE` | `0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0` |
| Alloy | `9c463f233171efef2ddd5f272f09a7adac4078fe` | `LICENSE` | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |

The three AGPL files hash like Synapse's (the unmodified AGPL v3 text), Alloy's like
Keycloak's (the unmodified Apache 2.0 text). As deployed, the three AGPL components run
from the unmodified upstream images, as the vendor's own operations tooling reached only
by the operator through an SSH tunnel; no council user reaches them. Prometheus and the blackbox
exporter (Apache-2.0) were already part of the ops project before TASK-039 and carry no
row yet: a gap under rule 2, stated here and in section 3.

## 2c. Fonts served by the sign-in theme (read 2026-12-23)

The Keycloak login theme serves its three font families itself. They are not among TRD-265's
seven systems, so the marketing-copy check does not read this table. Read as in section 2a:
from the installed npm package's own `LICENSE` file and `package.json`; no upstream git commit
was individually resolved.

| System | Upstream repository | Version read | Deployed as | Package artefact read | Licence file | What the file states | SPDX expression | Plain wording for copy |
|---|---|---|---|---|---|---|---|---|
| Archivo Narrow (font) | Omnibus-Type/ArchivoNarrow (npm `@fontsource/archivo-narrow`) | `5.3.0` (pinned by `pnpm-lock.yaml` for `gremion-ui`) | the sign-in pages: weights 600 and 700, latin and latin-ext, the package's woff2 files copied unchanged to `docker/keycloak/themes/gremion/login/resources/fonts/` with the licence file as `LICENSE-archivo-narrow.txt` | `node_modules/@fontsource/archivo-narrow/LICENSE` as installed from the pinned npm release | `LICENSE` (full OFL 1.1 text) | "Copyright 2019 The Archivo Narrow Project Authors" and "This Font Software is licensed under the SIL Open Font License, Version 1.1."; the same release's `package.json` declares `"license": "OFL-1.1"` | `OFL-1.1` | "SIL Open Font License 1.1" |
| Inter (font) | rsms/inter (npm `@fontsource/inter`) | `5.3.0` (pinned by `pnpm-lock.yaml` for `gremion-ui`) | the sign-in pages: weights 400, 500 and 700, latin and latin-ext, the package's woff2 files copied unchanged to `docker/keycloak/themes/gremion/login/resources/fonts/` with the licence file as `LICENSE-inter.txt` | `node_modules/@fontsource/inter/LICENSE` as installed from the pinned npm release | `LICENSE` (full OFL 1.1 text) | "Copyright 2016 The Inter Project Authors" and "This Font Software is licensed under the SIL Open Font License, Version 1.1."; the same release's `package.json` declares `"license": "OFL-1.1"` | `OFL-1.1` | "SIL Open Font License 1.1" |
| JetBrains Mono (font) | JetBrains/JetBrainsMono (npm `@fontsource/jetbrains-mono`) | `5.3.0` (pinned by `pnpm-lock.yaml` for `gremion-ui`) | the sign-in pages: weights 400 and 500, latin and latin-ext, the package's woff2 files copied unchanged to `docker/keycloak/themes/gremion/login/resources/fonts/` with the licence file as `LICENSE-jetbrains-mono.txt` | `node_modules/@fontsource/jetbrains-mono/LICENSE` as installed from the pinned npm release | `LICENSE` (full OFL 1.1 text) | "Copyright 2020 The JetBrains Mono Project Authors" and "This Font Software is licensed under the SIL Open Font License, Version 1.1."; the same release's `package.json` declares `"license": "OFL-1.1"` | `OFL-1.1` | "SIL Open Font License 1.1" |

SHA-256 of each licence file as installed (the file in `node_modules`, which the theme's copy
repeats):

| System | Version | File | SHA-256 of the file as read |
|---|---|---|---|
| Archivo Narrow | `5.3.0` | `LICENSE` | `d75534d749c6421b070453af6a3fcbfbcb4bb2b9186392dfbe5a567535e806d5` |
| Inter | `5.3.0` | `LICENSE` | `3b0a5fca3d17942cde889069889dedbbbd075e9b599968c82a95f4d944e9b345` |
| JetBrains Mono | `5.3.0` | `LICENSE` | `403581b69dac5cff4079205e01c6b467e56af449ecbd7247693ddb1baafa005b` |

## 3. Known gaps, stated openly

- **Licence files read at an older version than the one shipped.** Rule 3 asks for a
  re-read at every bump, and the pins have moved since the rows were read:
  Collabora (read at the 24.04.10 release, `docker/collabora/Dockerfile` ships
  26.04.6.2.1), Synapse (read at v1.124.0, `modules/messaging/synapse/Dockerfile` ships
  v1.166.0) and Nextcloud (read at the newest 33.x release on 2026-09-25; the digest in
  `docker/nextcloud/Dockerfile` fixes the patch level that runs). Until each row is
  re-read at its shipped version and the commit and hashes are replaced, copy cites the
  row together with this gap.
- **Element Call:** the image is pinned by digest only
  (`docker/element-call/Dockerfile`), and the digest does not name a release, so the
  licence was read at the latest release (v0.26.0) instead of a provably deployed one.
  The upstream declarations also disagree on "only" versus "or later" (see the row); the
  register records the narrower reading. Before any copy names Element Call's licence,
  the release behind the pinned digest is established and the row re-read at that tag,
  or the copy cites this row together with this gap.
- **LiveKit:** pinned (tag and digest, `docker-compose.yml`) and read at the pinned
  release v1.7.2; it runs only where the `video` profile is enabled. A re-pin is a bump
  under rule 3.
- **Vaultwarden:** not bundled; it is the council's external instance. The row records
  the licence of the release read; when a version is bundled, the row is re-read at that
  version under rule 3.
- **Prometheus and the blackbox exporter:** both run in the ops project
  (`compose/observability/docker-compose.yml`, Prometheus v3.1.0 and blackbox exporter
  v0.26.0, digest-pinned) and carry no row yet: a gap under rule 2.
- **Container images bundle more than the one repository.** Each row records the licence
  of the named upstream repository. It says nothing about the operating-system packages,
  fonts, office core or other components an image also contains, and no copy may extend
  a row's licence to the whole image.
- **Trademarks are not licences.** Several of these projects restrict the use of their
  names and logos separately from the code licence; nothing in this register grants or
  records trademark permission.

## 4. How a row is added or re-read

1. Resolve the release tag to its commit (for an annotated tag, dereference the tag
   object to the commit it points at).
2. List the repository root at that commit and read **every** licence-shaped file
   (`LICENSE*`, `COPYING*`, `NOTICE`), not only the first one.
3. Record the commit (full SHA and a link), the file names, what the file itself says,
   any SPDX identifier the same commit declares in its package metadata, the SHA-256 of
   each file, and the date.
4. Derive the "SPDX expression" from what was read. Where the file does not say "only"
   or "or later", say so, record every other statement the same commit makes (package
   metadata, source headers, README), and use the narrower `-only` form: the bare
   `AGPL-3.0` / `GPL-3.0` identifiers are deprecated in the SPDX License List.
5. For Helios, run `ops/scripts/helios-submodule-check.sh` in the repository that
   carries the submodule and paste its `PASS` line into the bump (see
   [elections-scope.md](elections-scope.md), section 4).

## 5. The marketing-copy check

The CI grep over marketing copy that the plan pairs with this register is
`ops/scripts/marketing-copy-check.mjs`. It runs as `make lint-compliance`, which is part
of `make lint` and a step of the CI lint job; its suite
(`ops/scripts/marketing-copy-check.test.mjs`) runs first, and the number of tests it
collected is checked against the number it declares. It reads its rules from the
records, so this page and the check cannot drift apart:

- **Scope ("marketing copy"):** the repository `README.md`, `docs/about-gremion.md`,
  the public portal's sources (`gremion-public/src/`), the product's UI strings
  (`gremion-ui/src/lib/i18n/`), and, from the day they exist, `docs/sales/`,
  `docs/marketing/`, `docs/trust/` and `docs/onboarding/` (the offer, the website text,
  the trust document, demo scripts and onboarding material belong there). Test files
  are not copy and are skipped.
- **Licence rule:** in any sentence in scope that names a system from section 2, every
  licence name or SPDX identifier is attributed to the nearest system name and must lie
  inside that system's "SPDX expression" or "Plain wording" value, read from the table
  above. Anything else fails, including a correct family with a wrong "only" /
  "or later". A licence named for a system with no row fails.
- **Elections rule:** the forbidden phrasings of elections-scope.md section 2, read from
  its table, fail wherever they appear in scope, and so do general assertions that
  elections are lawful or that the module is fit, approved or certified for statutory
  use (German and English).
- **Vacuity guards:** the check exits 2, which fails CI as surely as a violation, when a
  required scope entry is missing or yields no file, when the register lacks a row for
  any of the seven systems, or when the elections table yields no phrasings.

Sentences are read whole: in Markdown and plain text, hard-wrapped lines are joined into
paragraphs before they are split into sentences, so a claim cannot hide across a line
break. An SPDX disjunction in the register allows each of its alternatives on its own.

What it cannot see: a licence stated for a system under a name the check does not know
(it knows the names in section 2); a sentence split across two string literals in code;
and copy that lives outside this repository. The broader elections patterns are skipped
in a sentence that contains a negation, so that the sanctioned honest-scope notice passes;
a negated sentence that still asserts lawfulness is left to the per-release reading
TRD-112 requires. Copy outside the check's reach is checked against this register and
elections-scope.md by hand before it is published.

**Measured state on 2026-09-25:** the first run of the check found one divergence:
`docs/about-gremion.md` listed the public module repositories as "AGPL-3.0-only" and
named Helios and Nextcloud in the same sentence, which reads as a licence claim for
both (Helios is Apache-2.0 and Nextcloud AGPL-3.0-or-later, per section 2). The
sentence was reworded in the same change to keep the first-party module licence apart
from the wrapped systems' own licences. No other licence claim for a section 2 system
was found in scope.

## 6. Out of scope here

The platform's own mail server candidate is covered by its own technical requirement
(TRD-253) and is not one of the seven systems TRD-265 names; it gets a row here only when
copy first needs to name its licence. First-party code is licensed under the repository's
own `LICENSE` and `NOTICE` and is not a third-party row.

## 7. Sources and decisions

- **TRD-265** — before any sales artefact or the trust document states a licence for
  Nextcloud, Collabora, Matrix/Synapse, LiveKit, Element Call, Keycloak or Vaultwarden,
  that project's own licence file is read directly; verified by inspection of a dated
  register sourced from the licence files. This document is that register.
- **TRD-268** — Helios's pinned commit reports Apache-2.0 (and Python 3.13+), re-verified
  at every submodule bump; the Helios row here is the recorded result.
- **PRD-TRU-009** (section 11 of the PRD, the trust claims and the allowed / forbidden
  word lists) and **PRD-REG-016** (a software bill of materials per release) — the trust
  document and release artefacts this register constrains.
- **PRD assumption A2** (section 12.3) — the licences of the seven systems had not been
  independently verified; this register discharges A2 for the commits listed.
- **Operator decisions:** R22-14 (TASK-005's build work is due before the offer,
  date-bound to about 2027-02); R23-24 (2026-09-25: pull standing and later units forward
  and run them in parallel), which is why the register is written now.
- **Delivery note (TASK-005):** the plan entry owns three files — this register,
  elections-scope.md and the Helios bump script. The acceptance also requires the CI
  marketing-copy grep, which has no owned file; it was added as
  `ops/scripts/marketing-copy-check.mjs` next to the bump script, with a `lint-compliance`
  Makefile target and a CI step, rather than left unbuilt.
