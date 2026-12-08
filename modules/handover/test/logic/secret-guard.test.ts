import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { looksLikeSecret } from '../../src/logic/secret-guard.js'

// The guard must neither refuse a legitimate location nor wave a real secret
// through. Secret-shaped fixtures are built at test time so no literal credential sits in the repo.

const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
/** Seeded (mulberry32), so a run of this suite never differs from the next one. */
function seeded(seed: number): (max: number) => number {
  let a = seed
  return (max) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max)
  }
}
const randomInt = seeded(20270315)
function randomFrom(alphabet: string, n: number): string {
  let out = ''
  for (let i = 0; i < n; i++) out += alphabet[randomInt(alphabet.length)]
  return out
}
const randomAlnum = (n: number): string => randomFrom(ALNUM, n)
/** Random alphanumerics that contain a lowercase letter, an uppercase letter and a digit. */
function mixedAlnum(n: number): string {
  for (;;) {
    const s = randomAlnum(n)
    if (/[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) return s
  }
}

// Example IBAN of the public test range, assembled so the line carries no continuous account number.
const EXAMPLE_IBAN_GROUPS = ['DE89', '3704', '0044', '0532', '0130', '00']
const EXAMPLE_IBAN = EXAMPLE_IBAN_GROUPS.join('')

const GERMAN_PARAGRAPH = (
  'Der Haushaltsplan liegt im Aktenschrank des Finanzreferats, zweites Fach von oben. ' +
  'Die Quartalsabrechnungen werden jeweils zum Monatsende vom Kassenwart geprueft und danach ' +
  'in den roten Ordner neben dem Fenster gelegt. Fragen zur Rechnungspruefung beantwortet die ' +
  'Vorsitzende des Ausschusses, erreichbar ueber das Sekretariat. Der Schluessel fuer den Raum ' +
  'haengt an der Kasse, die Ersatzschluessel hat der Hausmeister. Aenderungen werden im ' +
  'gemeinsamen Verzeichnis dokumentiert.'
).padEnd(300, ' ')

const UUID = 'a3f1c2d4-5b6e-4f70-8a91-b2c3d4e5f607'

describe('looksLikeSecret: legitimate locations pass', () => {
  const clean: Array<[string, string]> = [
    ['plain location', 'Aktenschrank 2, Buero Finanzen, Schluessel bei Kasse'],
    ['long German compound word', 'Rechnungspruefungsausschussvorsitzendenstellvertretung'],
    ['windows share path', '\\\\server\\finanzen\\Vorlagen\\Haushalt2027\\Abschluss.xlsx'],
    ['url without credentials', 'https://example.org/files/abc'],
    ['canonical uuid', 'a3f1c2d4-5b6e-4f70-8a91-b2c3d4e5f607'],
    ['holder by mail address', 'Zugang liegt im Tresor, Schluessel hat alice@example.org'],
    ['word that merely starts with pin', 'Pinnwand: Foyer'],
    ['word that merely ends with pin', 'Spin: 12345'],
    ['300 character German paragraph', GERMAN_PARAGRAPH],
    ['unix style path', '/srv/finanzen/vorlagen/haushalt2027/abschluss/entwurf'],
    ['long file name with separators', 'Ordner Haushalt2027_Abschluss_Vorlage_final und Quartalsbericht-Haushalt-2027-Entwurf'],
    ['url with long slug', 'https://example.org/files/Quartalsbericht-Haushalt-2027-Entwurf-final'],
    ['camel case identifier', 'HaushaltsplanAbschlussVorlageEntwurfFinal2027'],
    ['bare password word without a value', 'Passwort liegt im Tresor, Zettel im blauen Umschlag'],
    ['iban without any pin', `Konto ${EXAMPLE_IBAN} beim Kassenwart`],
    ['pin far from the iban', `${EXAMPLE_IBAN} ${'x '.repeat(30)}PIN am Terminal`],
    ['file name with version and quarter tags', 'Protokoll_2027-03-15_final_v2'],
    ['report name with quarter tag', 'Bericht_Q3_2027_Finanzen'],
    ['file name with several tags', 'Haushalt_2027-Q4_Entwurf_v10_final'],
    ['unix path with dated folder and version', '/srv/finanzen/2027-03-15/Protokoll_v2.pdf'],
    ['uuid inside a url', `https://example.org/tracks/${UUID}`],
    ['uuid inside a path', `/srv/Finanzen2027/${UUID}/Abschluss`],
    ['document url with an id', `https://example.org/document/d/${mixedAlnum(44)}/edit?usp=sharing#gid=0`],
    ['url with an id in the query', `https://example.org/open?id=${mixedAlnum(33)}&resourcekey=0-${mixedAlnum(22)}`],
    ['share link', 'https://example.org/s/' + mixedAlnum(15)],
    ['share link without a scheme', 'Ablage: cloud.example.org/s/' + mixedAlnum(15) + ', Schluessel bei Kasse'],
    ['share link whose host starts with a capital', 'Ablage: Cloud.example.org/s/' + mixedAlnum(15)],
    ['share link on a capitalised bare domain', 'Example.org/s/' + mixedAlnum(15)],
    ['one-letter piece in a file name', 'Anlage_A_Haushaltsplan_2027'],
    ['one-letter piece in a path', 'Finanzen/Haushalt2027/Teil_B/Abschluss'],
    ['one-letter piece in a share path', '\\\\server\\finanzen\\Haushalt_2027_Teil_B_Abschluss.xlsx'],
    ['cost centre with a letter', 'Kostenstelle_4711-B_Referat-Kultur'],
    ['number before a letter', 'Protokoll_2027-03-15_final_2a'],
    ['mixed-case acronym and shelf mark', 'AStA-Buero/Schrank_3/Ordner_B12'],
    ['room, cabinet and folder marks', 'Raum_B12/Schrank_3a/Fach_2b/Ordner_C7'],
    ['shelf marks in a row', 'Regal_A1-B2-C3_Keller'],
    ['annex to an agenda item', 'Anlage3a_zu_TOP5b_VV2027'],
    ['acronyms and a date', 'TOP_12_VV_2027-03-15'],
    ['acronyms with a quarter tag', 'Q3-2027_VV_TOP_5_FSR'],
    ['account number in a file name', `Konto_${EXAMPLE_IBAN}`],
    ['all capitals', 'HAUSHALT2027/ENTWURF_V2'],
    ['camel case with numbers', 'Finanzordnung2027FassungVom15Maerz'],
    ['acronym next to a word', 'FSRInfo/Haushalt2027Q3/EntwurfV2'],
    ['compound word with a capital at the end', 'FinanzausschussvorsitzendenstellvertreterIn'],
    ['umlaut and sharp s in a file name', 'Größe_2027-03-15_Vorstand'],
    ['umlauts in a long path', 'Büro/Schränke/Prüfungsausschuss_2027-Q3_Übergabe_2a'],
    ['decomposed umlauts', 'Größe_2027-03-15_Schränke_Prüfung_B12'.normalize('NFD')],
    ['umlaut in a compound word', 'RechnungsprüfungsausschussvorsitzendenstellvertreterIn'],
    ['commit id', createHash('sha1').update('example').digest('hex')],
    ['readable grouped names with one digit and a leading capital', 'Regal3-hinten-rechts'],
    ['readable grouped names, capital first and digit last', 'Kisten-regal2-keller'],
    ['readable grouped names, capital first', 'Ordner-regal3-hinten'],
    ['pointer after a password label', 'Passwort: siehe Tresor'],
    ['pointer with liegt', 'Passwort: liegt im Tresor'],
    ['pointer after pin', 'PIN: bei Kasse'],
    ['pointer after a compound label', 'Adminpasswort: siehe Tresor im Buero'],
    ['pointer after a label with a trailing comma word', 'WLAN-Passwort: siehe Tresor, Schluessel bei Kasse'],
    ['pointer in english', 'password: see safe'],
    ['label of a short kind after a letter is a word', 'Adminpin: Foyer'],
    ['empty text', ''],
  ]
  it.each(clean)('%s', (_name, text) => {
    expect(looksLikeSecret(text)).toEqual({ hit: false })
  })
})

describe('looksLikeSecret: secrets are caught, with the reason', () => {
  const urlSecret = randomAlnum(14)
  const ghToken = 'ghp_' + mixedAlnum(36)
  const apiKey = mixedAlnum(40)
  const base64ish = mixedAlnum(18) + '+' + mixedAlnum(18) + '/' + mixedAlnum(4) + '=='
  const hit: Array<[string, string, string]> = [
    ['password label', 'Passwort: hunter2hunter2', 'password_label'],
    ['pin with equals sign', 'pin=48213', 'password_label'],
    ['short label PW', 'PW: abcd1234', 'password_label'],
    ['label with space before colon', 'Kennwort : Sommer2027!', 'password_label'],
    ['english label', 'login ok, password = correcthorse', 'password_label'],
    ['iban followed by pin', `${EXAMPLE_IBAN} PIN 4821`, 'iban_with_pin'],
    ['pin before iban', `PIN 4821 fuer ${EXAMPLE_IBAN}`, 'iban_with_pin'],
    ['iban written in groups with pin', `${EXAMPLE_IBAN_GROUPS.join(' ')}, pin 4821`, 'iban_with_pin'],
    ['url with inline credentials', `https://bob:${urlSecret}@example.org`, 'url_credentials'],
    ['pem header', '-----BEGIN RSA ' + 'PRIVATE KEY-----', 'private_key'],
    ['pem header without algorithm', '-----BEGIN ' + 'PRIVATE KEY-----', 'private_key'],
    ['github token shape', ghToken, 'high_entropy_token'],
    ['github token inside a sentence', `Zugang: siehe ${ghToken} im Wiki`, 'high_entropy_token'],
    ['random api key', `Schluessel ${apiKey}`, 'high_entropy_token'],
    ['base64 blob', `Zugang ${base64ish}`, 'high_entropy_token'],
    ['token as the user of a url', `https://${ghToken}@example.org/repo`, 'high_entropy_token'],
    ['token in a credential parameter of a url', `https://example.org/a?x=1&access_token=${apiKey}`, 'high_entropy_token'],
    ['token in a credential parameter of the fragment', `https://example.org/a#id_token=${apiKey}`, 'high_entropy_token'],
    ['token after a url', `https://example.org/a ${ghToken}`, 'high_entropy_token'],
    ['token next to a uuid', `${UUID}/${ghToken}`, 'high_entropy_token'],
    ['token behind a path', `Finanzen/Zugangsdaten/Verwaltung/${mixedAlnum(20)}`, 'high_entropy_token'],
    ['short token behind long words', `Rechnungspruefungsausschuss_Zugangsdaten_${'aB3dE5' + 'fG7hJ9kL'}`, 'high_entropy_token'],
    ['licence code with letter-only groups', ['XKQJ', 'PWVT', '8R2M', 'ZHGC', '4QXL'].join('-'), 'high_entropy_token'],
    ['grouped code behind a word', ['Kasse', 'aB3d', 'E5fG', '7hJ9'].join('-'), 'high_entropy_token'],
    ['grouped licence code', ['A1B2', 'C3D4', 'E5F6', 'G7H8', 'J9K1'].join('-'), 'high_entropy_token'],
    ['compound label with any letters before it', 'Adminpasswort: hunter2hunter2', 'password_label'],
    ['label with an underscore before it', 'wlan_passwort: Sommer2027', 'password_label'],
    ['label with a dash before it', 'WLAN-Passwort: abcd1234', 'password_label'],
    ['passphrase label', 'Passphrase: correcthorse', 'password_label'],
    ['pwd label', 'Pwd: abcd1234', 'password_label'],
    ['pin after an underscore', 'wlan_pin: 48213', 'password_label'],
    ['pointer word followed by a value with a digit', 'Passwort: siehe hunter22', 'password_label'],
    ['pointer word and nothing else', 'Passwort: siehe', 'password_label'],
    ['pointer does not hide a later password', 'Passwort: siehe Tresor, PW: abcd1234', 'password_label'],
    ['pointer does not hide a later label of the same kind', 'Passwort: liegt im Tresor. Passwort: hunter2hunter2', 'password_label'],
  ]
  it.each(hit)('%s', (_name, text, reason) => {
    expect(looksLikeSecret(text)).toEqual({ hit: true, reason })
  })
})

describe('looksLikeSecret: thresholds of the token rule', () => {
  // Three character classes, no words; the number of distinct characters sets the entropy.
  const distinct = 'aB1dE2gH3jK4mN5pQ6sT'
  it('11 distinct characters (3.46 bits) pass, 12 (3.58 bits) are refused', () => {
    expect(looksLikeSecret(distinct.slice(0, 11).repeat(2))).toEqual({ hit: false })
    expect(looksLikeSecret(distinct.slice(0, 12).repeat(2))).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
  it('19 characters pass, 20 are refused', () => {
    expect(looksLikeSecret(distinct.slice(0, 19))).toEqual({ hit: false })
    expect(looksLikeSecret(distinct)).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
  it('two character classes pass, the same run with a third is refused', () => {
    expect(looksLikeSecret(distinct.toLowerCase())).toEqual({ hit: false })
    expect(looksLikeSecret(distinct.toLowerCase().replace('n', 'N'))).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
})

describe('looksLikeSecret: random tokens are not mistaken for file names', () => {
  const shapes: Array<[string, () => string]> = [
    ['github token', () => 'ghp_' + mixedAlnum(36)],
    ['40 character key', () => mixedAlnum(40)],
    ['base64 blob', () => `${mixedAlnum(18)}+${mixedAlnum(18)}/${mixedAlnum(4)}==`],
  ]
  it.each(shapes)('%s', (_name, build) => {
    const missed = Array.from({ length: 20_000 }, build).filter((t) => !looksLikeSecret(t).hit)
    expect(missed).toEqual([])
  })
})

describe('looksLikeSecret: pronounceable generated passwords', () => {
  // Password managers on phones suggest three groups of six pronounceable letters with one digit
  // and one capital. They look like words, so the name exemption must not wave them through.
  const CONSONANTS = 'bcdfgjklmnpqrstvwxyz'
  const VOWELS = 'aeiou'
  function syllableGroup(): string {
    let g = ''
    for (let i = 0; i < 3; i++) g += CONSONANTS[randomInt(CONSONANTS.length)] + VOWELS[randomInt(VOWELS.length)]
    return g
  }
  function syllablePassword(): string {
    const groups = [syllableGroup(), syllableGroup(), syllableGroup()]
    const g = randomInt(3)
    const pos = randomInt(6)
    groups[g] = groups[g].slice(0, pos) + String(randomInt(10)) + groups[g].slice(pos + 1)
    const cg = (g + 1 + randomInt(2)) % 3
    const cp = randomInt(6)
    groups[cg] = groups[cg].slice(0, cp) + groups[cg][cp].toUpperCase() + groups[cg].slice(cp + 1)
    return groups.join('-')
  }
  it('refuses 2000 seeded passwords of that shape, bar the readable ones that open a group with the capital', () => {
    const passwords = Array.from({ length: 2000 }, syllablePassword)
    const missed = passwords.filter((t) => !looksLikeSecret(t).hit)
    // 'Regal3-hinten-rechts' has the same shape and must pass, so the rule is strict only for the rest.
    expect(missed.filter((t) => !/(^|-)[A-Z]/.test(t))).toEqual([])
    expect(missed.length).toBeLessThan(passwords.length * 0.05)
  })
  it('refuses one inside a sentence', () => {
    expect(looksLikeSecret(`WLAN: ${syllablePassword()} (Router im Flur)`)).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
  it('still lets readable three-part names through', () => {
    expect(looksLikeSecret('Anlage-Ordner-Bericht2')).toEqual({ hit: false })
    expect(looksLikeSecret('Haushalt-Entwurf-Vorlage')).toEqual({ hit: false })
    expect(looksLikeSecret('Protokoll-Sitzung-Februar-2027')).toEqual({ hit: false })
  })
})

describe('looksLikeSecret: grouped passwords with readable groups', () => {
  // Three groups of six, one digit and one capital: a name when the groups read as words and the
  // capital opens a group; a password otherwise.
  const hit: Array<[string, string]> = [
    ['capital opens a group, groups do not read', 'mahkat-Jygku8-xaptyb'],
    ['capital inside a group', 'mahkat-jyGku8-xaptyb'],
    ['readable groups, capital inside a group', 'regal3-hinten-rEchts'],
    ['four groups', 'mahkat-Jygku8-xaptyb-zyhmik'],
  ]
  it.each(hit)('hit: %s', (_name, text) => {
    expect(looksLikeSecret(text)).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
  const prefixes = ['WLAN=', 'WLAN/', 'WLAN-', 'Zugang_', 'a+', 'Router: ']
  it.each(prefixes)('hit inside a longer run after %s', (prefix) => {
    expect(looksLikeSecret(prefix + 'mahkat-Jygku8-xaptyb')).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
  it('hit with a trailing dash, a leading dash and both', () => {
    expect(looksLikeSecret('mahkat-Jygku8-xaptyb-')).toEqual({ hit: true, reason: 'high_entropy_token' })
    expect(looksLikeSecret('-mahkat-Jygku8-xaptyb')).toEqual({ hit: true, reason: 'high_entropy_token' })
    expect(looksLikeSecret('=mahkat-Jygku8-xaptyb-')).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
  it.each(['pwd', 'token'])('hit as the value of a link parameter %s', (name) => {
    expect(looksLikeSecret(`https://example.org/a?${name}=mahkat-Jygku8-xaptyb`).hit).toBe(true)
  })
  it('hit as the third and fourth group of a longer dash run', () => {
    expect(looksLikeSecret('Ordner-Regal-mahkat-Jygku8-xaptyb-Keller')).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
  const pass = ['Regal3-hinten-rechts', 'Kisten-regal2-keller', 'Ordner-regal3-hinten', 'Zugang_Regal3-hinten-rechts', 'Raum=Regal3-hinten-rechts']
  it.each(pass)('pass: readable names with equal groups: %s', (text) => {
    expect(looksLikeSecret(text)).toEqual({ hit: false })
  })
})

describe('looksLikeSecret: a credential in a link is not an id', () => {
  const token = mixedAlnum(40)
  const names = ['key', 'pwd', 'pass', 'jwt', 'bearer', 'code', 'sid', 'session']
  it.each(names)('parameter %s', (name) => {
    // 'pwd' is also a password label, which is checked first
    const reason = name === 'pwd' ? 'password_label' : 'high_entropy_token'
    expect(looksLikeSecret(`https://example.org/a?x=1&${name}=${token}`)).toEqual({ hit: true, reason })
  })
  it('a parameter that merely ends in key stays an id', () => {
    expect(looksLikeSecret(`https://example.org/open?id=${mixedAlnum(33)}&resourcekey=${mixedAlnum(22)}`)).toEqual({ hit: false })
  })
  it('a capitalised word before a slash or question mark is not a host', () => {
    expect(looksLikeSecret('Bank.Zugang/' + token)).toEqual({ hit: true, reason: 'high_entropy_token' })
    expect(looksLikeSecret('Api.Key?' + token)).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
  it('a capital is allowed as the first character of a bare host only', () => {
    expect(looksLikeSecret('Cloud.example.org/s/' + mixedAlnum(15))).toEqual({ hit: false })
    expect(looksLikeSecret('Example.org/s/' + mixedAlnum(15))).toEqual({ hit: false })
    expect(looksLikeSecret('Cloud.Example.org/s/' + token)).toEqual({ hit: true, reason: 'high_entropy_token' })
  })
})

describe('looksLikeSecret: the cost grows with the length of the text, not faster', () => {
  // The guard runs on every free-text write, so no input may hold up the event loop.
  const measured: Array<[string, string]> = [
    ['word with a capital at the end', 'FinanzausschussvorsitzendenstellvertreterIn'],
    ['lowercase run with a capital at the end', 'a'.repeat(42) + 'B'],
    ['digits with a letter at the end', '1'.repeat(30) + 'X'],
  ]
  const long = [
    'a', 'A', '1', 'aB', 'a1', 'A1', '-', '_a', ' ', 'a.', 'a-', '://', '://a', '://a:', '://a:b', 'a.de/', '?token=', '&',
    'aB1dE2gH3jK4/', 'Haushalt_B12/', 'abcde-', 'abcde-Fghij1-', 'abcde_', 'Passwort: siehe ', 'pin:', 'pw=', 'passwort:siehe ', 'pin', 'pin ', 'pin:', 'DE89', 'DE89 ', '-----BEGIN ', 'a3f1c2d4-5b6e-', 'DE', '-----BEGIN PRIVATE KEY',
  ].map((piece): [string, string] => [`200000 characters of '${piece}'`, piece.repeat(Math.ceil(200_000 / piece.length)) + '!B'])
  for (const mark of ['.', ':', '?']) long.push([`a label and 200000 characters of '${mark}'`, 'Passwort: ' + mark.repeat(200_000) + 'a'])
  long.push(['200000 characters of one link parameter', 'https://example.org/?' + 'token'.repeat(40_000)])
  it.each([...measured, ...long])('%s', (_name, text) => {
    const started = performance.now()
    looksLikeSecret(text)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
