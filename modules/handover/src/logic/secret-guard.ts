// A guard against secrets in free text (no database, no IO). The handover records only WHERE
// access is kept and WHO holds it, never the secret itself. This refuses input that looks like a
// secret; it is a guard against slips, not a promise that no secret can ever get through.
//
// Both error directions matter: a legitimate location (long German compound word, file path,
// URL, uuid) must not be refused, and a real password in a common shape must not be accepted.

export type SecretReason = 'private_key' | 'password_label' | 'url_credentials' | 'iban_with_pin' | 'high_entropy_token'
export type SecretGuardResult = { hit: false } | { hit: true; reason: SecretReason }

const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/
// The long labels count with any letters, an underscore or a dash in front ('Adminpasswort:',
// 'wlan_passwort:'). The short ones count only when no letter or digit stands directly before
// them, so 'Pinnwand: Foyer' and 'Spin: 12345' do not hit.
const PASSWORD_LABEL_RE = /(?:passwort|password|kennwort|passphrase|(?<![\p{L}\p{N}])(?:pwd|pw|pin))\s*[:=]\s*/giu
// A value that only says where the password is kept: 'siehe Tresor', 'liegt im Tresor'.
const POINTER_WORDS = new Set([
  'siehe', 'liegt', 'steht', 'im', 'in', 'bei', 'beim', 'hinterlegt', 'see', 'kept', 'stored', 'at', 'with', 'ask',
])
const VALUE_WORD_RE = /\S+/y
// The lookbehind starts a match only at the beginning of a punctuation run, so the cost stays linear.
const TRAILING_PUNCTUATION_RE = /(?<![.,;:!?)])[.,;:!?)]+$/
const NEXT_WORD_RE = /\s+\p{L}+[.,;:!?)]*(?=\s|$)/uy
const MIN_VALUE_LENGTH = 4
const URL_CREDENTIALS_RE = /:\/\/[^/\s:@]+:[^/\s@]+@/
const IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g
// An IBAN written in groups of four ('DE89 3704 0044 ...'), checked after the spaces are removed.
const IBAN_GROUPED_RE = /\b[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){3,7}(?: [A-Z0-9]{1,4})?\b/g
const PIN_WORD_RE = /\bpin\b/i
const PIN_DISTANCE = 40

const TOKEN_RUN_RE = /[A-Za-z0-9+/=_-]{20,}/g
const MIN_ENTROPY_BITS = 3.5
const MIN_CLASSES = 3
const MIN_CODE_GROUPS = 3
const MAX_CODE_GROUPS = 4
const PART_SEPARATOR_RE = /[/_=+]/
const MIN_CODE_GROUP_SIZE = 5
const MAX_CODE_GROUP_SIZE = 8
// A canonical uuid, also as a piece of a path.
const UUID_RE = /(?<![0-9a-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-z])/gi
// A link, with or without its scheme: (host part)(path)(query and fragment). The lookbehind starts a
// bare host only once per run and its labels end at a dot, so the match stays linear. A bare host
// is written in lowercase except for its very first character ('Cloud.example.org/s/'):
// 'Bank.Zugang/' or 'Api.Key?' is a label with a value, not a link.
const LINK_RE =
  /(:\/\/[^\s/?#]*|(?<![\w.@-])[A-Za-z0-9-][a-z0-9-]*\.(?:[a-z0-9-]+\.)*[a-z]{2,24}(?::\d{1,5})?(?=[/?#]))([^\s<>"'(),;|\\?#]*)([?#][^\s<>"'(),;|\\]*)?/g
// Names that carry a credential. The long ones count anywhere in the name; the short ones only as
// the whole name, so that 'resourcekey' or 'zipcode' stay plain ids.
const CREDENTIAL_PARAM_RE =
  /token|secret|api[-_]?key|access[-_]?key|signature|credential|passw|^(?:auth|sig|key|pwd|pass|jwt|bearer|code|sid|session)$/i

// How a run is told apart from a path or file name. Every pattern here is unambiguous, so the cost
// is linear in the length of the run: no quantifier may sit inside another one.
const SEPARATOR_RE = /[/_=+-]/
/** A piece of one kind: a word, an acronym or a number. */
const PLAIN_PIECE_RE = /^(?:[A-Z]?[a-z]*|[A-Z]+|\d+)$/
const ATOM_RE = /[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g
const MIN_WORD_LENGTH = 4
const MIN_NUMBER_LENGTH = 3
/** A run with no more loose characters than this ('Q3_VV_2027') is a name even without a long word. */
const MAX_LOOSE_WITHOUT_WORDS = 2
/** Otherwise at least this share of a name, its numbers aside, is readable words, ... */
const MIN_WORD_SHARE = 0.25
/** ... at most this share is loose marks such as 'B12', '2a' or 'AStA', ... */
const MAX_LOOSE_SHARE = 0.45
/** ... and no single piece has more loose characters than this. */
const MAX_LOOSE_PER_PIECE = 8
/** Share of unusual letter pairs a word may have (names, foreign words). */
const MAX_UNUSUAL_PAIRS = 0.25
// The letter pairs that make up 99 percent of German and English text: first letter, then the
// letters that follow it. Umlauts count in their written-out form.
const LETTER_PAIRS = new Map(
  (
    'a:bcdefghiklmnprstuvwy b:aegijlmorstu c:acehiklortu d:adegimnorsuy e:abcdefghiklmnopqrstuvwxyz ' +
    'f:abefginortu g:aehilnrstu h:abeilnorstu i:abcdefglmnoprstuvx j:ej k:aeilostu l:abdegilmorstuy ' +
    'm:abefimopstu n:abcdefghiklmnorstuvwyz o:abcdefgklmnoprstuvw p:aefiloprstu q:u ' +
    'r:abcdefghiklmnorstuvwyz s:abcefghiklmopstuwy t:acefghiloprstuwyz u:abcdefgilmnprst v:aeio ' +
    'w:aehinosu x:ipt y:opsy z:eituw'
  )
    .split(' ')
    .map((entry): [string, string] => [entry[0], entry.slice(2)]),
)

function shannonEntropy(s: string): number {
  const counts = new Map<string, number>()
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

function characterClasses(s: string): number {
  let n = 0
  if (/[a-z]/.test(s)) n++
  if (/[A-Z]/.test(s)) n++
  if (/\d/.test(s)) n++
  if (/[+/=_-]/.test(s)) n++
  return n
}

function readsAsWord(atom: string): boolean {
  if (atom.length < MIN_WORD_LENGTH) return false
  const word = atom.toLowerCase()
  let unusual = 0
  for (let i = 1; i < word.length; i++) {
    if (!LETTER_PAIRS.get(word[i - 1])?.includes(word[i])) unusual++
  }
  return unusual <= MAX_UNUSUAL_PAIRS * (word.length - 1)
}

/**
 * A path, file name or slug: mostly words and numbers, with a minority of loose marks. Judged over
 * the whole run, because a single odd piece ('Teil_B', 'Ordner_B12') does not make a name a secret.
 */
function isNameLike(run: string): boolean {
  let total = 0
  let inWords = 0
  let inNumbers = 0
  let loose = 0
  for (const piece of run.split(SEPARATOR_RE)) {
    total += piece.length
    const hasLower = /[a-z]/.test(piece)
    let looseHere = 0
    for (const [atom] of piece.matchAll(ATOM_RE)) {
      if (/^\d/.test(atom)) {
        if (atom.length < MIN_NUMBER_LENGTH) looseHere += atom.length
        else inNumbers += atom.length
      } else if ((/[a-z]/.test(atom) || !hasLower) && readsAsWord(atom)) {
        // capitals read as a word only in a piece without lowercase letters
        inWords += atom.length
      } else {
        looseHere += atom.length
      }
    }
    if (PLAIN_PIECE_RE.test(piece)) continue
    if (looseHere > MAX_LOOSE_PER_PIECE) return false
    loose += looseHere
  }
  if (loose <= MAX_LOOSE_WITHOUT_WORDS) return true
  return inWords >= MIN_WORD_SHARE * (total - inNumbers) && loose <= MAX_LOOSE_SHARE * total
}

/**
 * Take the ids out that a location may carry: the path and the plain parameters of a link, and
 * uuids. The host part stays (it can hold a user name) and so do parameters named as credentials.
 */
function withoutIds(text: string): string {
  return text
    .replace(LINK_RE, (_link, host: string, _path: string, tail: string | undefined) => {
      const kept = (tail ?? '').split(/[?&#]/).filter((param) => {
        const eq = param.indexOf('=')
        return eq > 0 && CREDENTIAL_PARAM_RE.test(param.slice(0, eq))
      })
      return [host, ...kept, ''].join(' ')
    })
    .replace(UUID_RE, ' ')
}

function hasUnusualPair(word: string): boolean {
  const lower = word.toLowerCase()
  for (let i = 1; i < lower.length; i++) {
    if (!LETTER_PAIRS.get(lower[i - 1])?.includes(lower[i])) return true
  }
  return false
}

/**
 * Groups of equal length joined by dashes with a single digit and a single capital: the shape of
 * the passwords that phones and password managers suggest. The groups read as words, so the name
 * exemption would let them through. A readable name that opens each word with a capital
 * ('Regal3-hinten-rechts') has the same shape; it counts as a password only when the capital sits
 * inside a group or a group (its digits aside) has a letter pair that is not usual.
 */
function isGroupedPasswordWindow(groups: string[], from: number, count: number): boolean {
  const size = groups[from].length
  if (size < MIN_CODE_GROUP_SIZE || size > MAX_CODE_GROUP_SIZE) return false
  let digits = 0
  let capitals = 0
  let capitalFirst = false
  for (let g = from; g < from + count; g++) {
    const group = groups[g]
    if (group.length !== size || !/^[A-Za-z0-9]+$/.test(group)) return false
    for (let i = 0; i < size; i++) {
      const ch = group[i]
      if (ch >= '0' && ch <= '9') digits++
      else if (ch >= 'A' && ch <= 'Z') {
        capitals++
        capitalFirst = i === 0
      }
    }
  }
  if (digits !== 1 || capitals !== 1) return false
  if (!capitalFirst) return true
  for (let g = from; g < from + count; g++) {
    if (hasUnusualPair(groups[g].replace(/\d/g, ''))) return true
  }
  return false
}

/** Every window of three or four dash groups in the parts of a run that '/', '_', '=' or '+' set apart. */
function hasGroupedPassword(run: string): boolean {
  for (const part of run.split(PART_SEPARATOR_RE)) {
    const groups = part.split('-')
    for (let count = MIN_CODE_GROUPS; count <= MAX_CODE_GROUPS; count++) {
      for (let from = 0; from + count <= groups.length; from++) {
        if (isGroupedPasswordWindow(groups, from, count)) return true
      }
    }
  }
  return false
}

function hasHighEntropyToken(text: string): boolean {
  for (const [run] of withoutIds(text).matchAll(TOKEN_RUN_RE)) {
    if (hasGroupedPassword(run)) return true
    if (characterClasses(run) >= MIN_CLASSES && shannonEntropy(run) >= MIN_ENTROPY_BITS && !isNameLike(run)) return true
  }
  return false
}

/** Every label with a value counts, unless the value only points to where the password is kept. */
function hasPasswordLabel(text: string): boolean {
  for (const label of text.matchAll(PASSWORD_LABEL_RE)) {
    const at = label.index + label[0].length
    VALUE_WORD_RE.lastIndex = at
    const word = VALUE_WORD_RE.exec(text)
    if (!word || word[0].length < MIN_VALUE_LENGTH) continue
    const first = word[0].replace(TRAILING_PUNCTUATION_RE, '').toLowerCase()
    if (POINTER_WORDS.has(first)) {
      NEXT_WORD_RE.lastIndex = at + word[0].length
      if (NEXT_WORD_RE.test(text)) continue
    }
    return true
  }
  return false
}

function hasIbanWithPin(text: string): boolean {
  const spans: Array<{ start: number; end: number }> = []
  for (const m of text.matchAll(IBAN_RE)) spans.push({ start: m.index, end: m.index + m[0].length })
  for (const m of text.matchAll(IBAN_GROUPED_RE)) spans.push({ start: m.index, end: m.index + m[0].length })
  for (const { start, end } of spans) {
    const window = text.slice(Math.max(0, start - PIN_DISTANCE), end + PIN_DISTANCE)
    if (PIN_WORD_RE.test(window)) return true
  }
  return false
}

/** First matching rule wins; the order is from the most to the least specific. */
export function looksLikeSecret(text: string): SecretGuardResult {
  if (PRIVATE_KEY_RE.test(text)) return { hit: true, reason: 'private_key' }
  if (URL_CREDENTIALS_RE.test(text)) return { hit: true, reason: 'url_credentials' }
  if (hasPasswordLabel(text)) return { hit: true, reason: 'password_label' }
  if (hasIbanWithPin(text)) return { hit: true, reason: 'iban_with_pin' }
  if (hasHighEntropyToken(text)) return { hit: true, reason: 'high_entropy_token' }
  return { hit: false }
}
