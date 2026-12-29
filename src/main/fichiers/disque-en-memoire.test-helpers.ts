/**
 * LE DOSSIER TEMPORAIRE D'UN TEST, EN MÉMOIRE.
 *
 * Mesuré le 28/12/2026 sur trois fichiers rejoués processeur chargé : pendant un « mur », chaque appel
 * disque, lecture ou écriture, sur C: comme sur D:, attend 10,0 s, puis tout repart. Un test qui
 * enchaîne deux écritures dépasse alors ses 20 s sans aucun défaut (12 rouges au même passage, 0 aux
 * quatre suivants). Ces tests vérifient l'ORDRE et le CONTENU des écritures, pas le disque du poste.
 *
 * Usage : `import '../fichiers/disque-en-memoire.test-helpers'` en PREMIER import du test. Le code
 * surveillé reste le vrai : seuls les appels `node:fs` sur les dossiers créés par `mkdtempSync` et sur
 * la racine de données des tests sont servis en mémoire ; tout autre chemin va au vrai disque.
 * Un appel que cette aide ne connaît pas lève « non simulé » au lieu de partir au disque en silence.
 *
 * PAS pour un test qui lance un processus (l'enfant ne voit pas cette mémoire), qui vérifie le
 * fichier d'une base SQLite, ou qui mesure le système de fichiers de Windows lui-même.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type * as Fs from 'node:fs'
import { afterAll } from 'vitest'

// Par `require` : un test qui double `node:fs` par `vi.mock` recevrait sinon son propre double ici.
const fs = createRequire(import.meta.url)('node:fs') as typeof Fs
// Capturés avant toute horloge simulée : une écriture se termine même si le temps du test est figé.
const tourDeBoucle = setImmediate
const maintenant = Date.now

interface Noeud {
  /** Absent = un dossier. */
  contenu?: Buffer
  nom: string
  mode: number
  ino: number
  mtimeMs: number
  birthtimeMs: number
}
interface Options {
  encoding?: string | null
  flag?: string
  force?: boolean
  recursive?: boolean
  withFileTypes?: boolean
  bigint?: boolean
  throwIfNoEntry?: boolean
}
type Appel = (...args: unknown[]) => unknown

const noeuds = new Map<string, Noeud>()
const zones = new Set<string>()
const descripteurs = new Map<number, { cle: string; position: number; ajout: boolean }>()
let numero = 0
/** Loin au-dessus de tout vrai descripteur : le numéro seul dit à qui il appartient. */
let prochainDescripteur = 1_000_000

/** Windows ne distingue pas la casse : même clé, mais `readdir` rend le nom tel qu'il a été écrit. */
const cleDe = (chemin: string): string => resolve(chemin).toLowerCase()
const parentDe = (chemin: string): string => dirname(resolve(chemin))
const enMemoire = (chemin: unknown): boolean => {
  if (typeof chemin !== 'string') return false
  const cle = cleDe(chemin)
  return [...zones].some((zone) => cle === zone || cle.startsWith(zone + sep))
}
const objet = (options: unknown): Options =>
  typeof options === 'string' ? { encoding: options } : ((options as Options | undefined) ?? {})

const NUMEROS: Record<string, number> = {
  ENOENT: -4058,
  EEXIST: -4075,
  EISDIR: -4068,
  ENOTDIR: -4052,
  ENOTEMPTY: -4051,
  EPERM: -4048
}
const refus = (code: string, appel: string, chemin: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: ${appel} '${chemin}'`), {
    code,
    errno: NUMEROS[code],
    syscall: appel,
    path: chemin
  })

function creer(chemin: string, contenu?: Buffer): Noeud {
  const date = maintenant()
  const nom = basename(resolve(chemin))
  const noeud = { contenu, nom, mode: 0o666, ino: ++numero, mtimeMs: date, birthtimeMs: date }
  noeuds.set(cleDe(chemin), noeud)
  return noeud
}
function noeudDe(chemin: string, appel: string): Noeud {
  const noeud = noeuds.get(cleDe(chemin))
  if (!noeud) throw refus('ENOENT', appel, chemin)
  return noeud
}
const enfants = (cle: string): string[] =>
  [...noeuds.keys()].filter((autre) => autre !== cle && dirname(autre) === cle)
function exigerParent(chemin: string, appel: string): void {
  const parent = noeudDe(parentDe(chemin), appel)
  if (parent.contenu) throw refus('ENOTDIR', appel, chemin)
}
function retirer(cle: string): void {
  for (const enfant of enfants(cle)) retirer(enfant)
  noeuds.delete(cle)
}
const octets = (donnees: unknown, encodage?: string | null): Buffer =>
  typeof donnees === 'string'
    ? Buffer.from(donnees, (encodage ?? 'utf8') as BufferEncoding)
    : Buffer.from(donnees as Uint8Array)

function ecrire(chemin: string, donnees: unknown, options: Options, drapeau: string): void {
  exigerParent(chemin, 'open')
  const present = noeuds.get(cleDe(chemin))
  if (present && !present.contenu) throw refus('EISDIR', 'open', chemin)
  if (present && drapeau.includes('x')) throw refus('EEXIST', 'open', chemin)
  const noeud = present ?? creer(chemin)
  const neuf = octets(donnees, options.encoding)
  noeud.contenu =
    drapeau.startsWith('a') && noeud.contenu ? Buffer.concat([noeud.contenu, neuf]) : neuf
  noeud.mtimeMs = maintenant()
}

function etat(noeud: Noeud, options: Options): unknown {
  if (options.bigint) throw new Error('disque en mémoire : stat bigint non simulé')
  const { mtimeMs, birthtimeMs, contenu } = noeud
  return {
    size: contenu?.length ?? 0,
    mode: noeud.mode,
    ino: noeud.ino,
    dev: 1,
    nlink: 1,
    mtimeMs,
    ctimeMs: mtimeMs,
    atimeMs: mtimeMs,
    birthtimeMs,
    mtime: new Date(mtimeMs),
    ctime: new Date(mtimeMs),
    atime: new Date(mtimeMs),
    birthtime: new Date(birthtimeMs),
    ...natures(noeud)
  }
}
const natures = ({ contenu }: Noeud): Record<string, () => boolean> => ({
  isFile: () => contenu !== undefined,
  isDirectory: () => contenu === undefined,
  isSymbolicLink: () => false
})
const lireEtat =
  (appel: string) =>
  (chemin: string, options?: unknown): unknown =>
    objet(options).throwIfNoEntry === false && !noeuds.has(cleDe(chemin))
      ? undefined
      : etat(noeudDe(chemin, appel), objet(options))

function lire(chemin: string, options?: unknown): string | Buffer {
  const { contenu } = noeudDe(chemin, 'open')
  if (!contenu) throw refus('EISDIR', 'read', chemin)
  const { encoding } = objet(options)
  return encoding ? contenu.toString(encoding as BufferEncoding) : Buffer.from(contenu)
}

function creerDossier(chemin: string, options?: unknown): void {
  const { recursive } = typeof options === 'number' ? ({} as Options) : objet(options)
  const present = noeuds.get(cleDe(chemin))
  if (present) {
    if (recursive && !present.contenu) return
    throw refus('EEXIST', 'mkdir', chemin)
  }
  if (!zones.has(cleDe(chemin))) {
    if (recursive) creerDossier(parentDe(chemin), options)
    exigerParent(chemin, 'mkdir')
  }
  creer(chemin)
}

function lister(chemin: string, options?: unknown): unknown[] {
  if (noeudDe(chemin, 'scandir').contenu) throw refus('ENOTDIR', 'scandir', chemin)
  const { recursive, withFileTypes } = objet(options)
  if (recursive) throw new Error('disque en mémoire : readdir récursif non simulé')
  const trouves = enfants(cleDe(chemin))
    .sort()
    .map((cle) => noeuds.get(cle)!)
  if (!withFileTypes) return trouves.map(({ nom }) => nom)
  const parentPath = resolve(chemin)
  return trouves.map((n) => ({ name: n.nom, parentPath, path: parentPath, ...natures(n) }))
}

function renommer(source: string, cible: string): void {
  const noeud = noeudDe(source, 'rename')
  exigerParent(cible, 'rename')
  const depart = cleDe(source)
  const arrivee = cleDe(cible)
  const ancien = noeuds.get(arrivee)
  // Windows ne remplace jamais un dossier, ni un fichier par un dossier.
  if (ancien && depart !== arrivee && (!ancien.contenu || !noeud.contenu))
    throw refus('EPERM', 'rename', cible)
  const deplaces = [...noeuds].filter(([cle]) => cle === depart || cle.startsWith(depart + sep))
  for (const [cle] of deplaces) noeuds.delete(cle)
  for (const [cle, n] of deplaces) noeuds.set(arrivee + cle.slice(depart.length), n)
  noeud.nom = basename(resolve(cible))
}

function ouvrir(chemin: string, drapeau = 'r'): number {
  if (!drapeau.startsWith('r')) ecrire(chemin, '', {}, drapeau)
  else if (!noeudDe(chemin, 'open').contenu) throw refus('EISDIR', 'open', chemin)
  const ajout = drapeau.startsWith('a')
  descripteurs.set(++prochainDescripteur, { cle: cleDe(chemin), position: 0, ajout })
  return prochainDescripteur
}

/** Appels reconnus à leur premier argument, un chemin en mémoire. */
const PAR_CHEMIN = {
  exists: (chemin: string) => noeuds.has(cleDe(chemin)),
  access: (chemin: string) => void noeudDe(chemin, 'access'),
  stat: lireEtat('stat'),
  lstat: lireEtat('lstat'),
  realpath: (chemin: string) => (noeudDe(chemin, 'realpath'), resolve(chemin)),
  mkdir: creerDossier,
  readdir: lister,
  readFile: lire,
  writeFile: (chemin: string, donnees: unknown, options?: unknown) =>
    ecrire(chemin, donnees, objet(options), objet(options).flag ?? 'w'),
  appendFile: (chemin: string, donnees: unknown, options?: unknown) =>
    ecrire(chemin, donnees, objet(options), 'a'),
  rename: renommer,
  copyFile: (source: string, cible: string) => ecrire(cible, fs.readFileSync(source), {}, 'w'),
  unlink: (chemin: string) => {
    if (!noeudDe(chemin, 'unlink').contenu) throw refus('EPERM', 'unlink', chemin)
    noeuds.delete(cleDe(chemin))
  },
  rmdir: (chemin: string) => {
    if (noeudDe(chemin, 'rmdir').contenu) throw refus('ENOTDIR', 'rmdir', chemin)
    if (enfants(cleDe(chemin)).length) throw refus('ENOTEMPTY', 'rmdir', chemin)
    noeuds.delete(cleDe(chemin))
  },
  rm: (chemin: string, options?: unknown) => {
    const { force, recursive } = objet(options)
    if (force && !noeuds.has(cleDe(chemin))) return
    if (!noeudDe(chemin, 'rm').contenu && !recursive) throw refus('EISDIR', 'rm', chemin)
    retirer(cleDe(chemin))
  },
  chmod: (chemin: string, mode: number) => void (noeudDe(chemin, 'chmod').mode = mode),
  utimes: (chemin: string, _acces: unknown, modif: Date | number) => {
    noeudDe(chemin, 'utime').mtimeMs = modif instanceof Date ? modif.getTime() : modif * 1000
  },
  open: ouvrir
}

const contenuOuvert = (d: number): Noeud => noeudDe(descripteurs.get(d)!.cle, 'read')
/** Appels reconnus à leur premier argument, un descripteur ouvert en mémoire. */
const PAR_DESCRIPTEUR = {
  close: (d: number) => void descripteurs.delete(d),
  fsync: () => undefined,
  fdatasync: () => undefined,
  fstat: (d: number, options?: unknown) => etat(contenuOuvert(d), objet(options)),
  read: (d: number, tampon: Uint8Array, decalage = 0, longueur?: number, depuis?: number) => {
    const ouvert = descripteurs.get(d)!
    const debut = depuis ?? ouvert.position
    const fin = debut + (longueur ?? tampon.length - decalage)
    const lu = contenuOuvert(d).contenu!.copy(tampon, decalage, debut, fin)
    if (depuis == null) ouvert.position += lu
    return lu
  },
  write: (d: number, donnees: unknown) => {
    const ouvert = descripteurs.get(d)!
    const noeud = contenuOuvert(d)
    const base = noeud.contenu!
    const neuf = octets(donnees)
    const debut = ouvert.ajout ? base.length : ouvert.position
    const fin = debut + neuf.length
    noeud.contenu = Buffer.concat([base.subarray(0, debut), neuf, base.subarray(fin)])
    noeud.mtimeMs = maintenant()
    ouvert.position = fin
    return neuf.length
  }
}

/** L'effet a lieu à un tour de boucle suivant, comme sur un disque : jamais dans l'appel lui-même. */
async function plusTard<T>(faire: () => T): Promise<T> {
  await new Promise<void>((suite) => void tourDeBoucle(suite))
  return faire()
}

/** Un `FileHandle` réduit à ce que le code du dépôt appelle. */
const poignee = (d: number): unknown => ({
  fd: d,
  close: () => plusTard(() => PAR_DESCRIPTEUR.close(d)),
  sync: () => plusTard(() => undefined),
  datasync: () => plusTard(() => undefined),
  stat: (options?: unknown) => plusTard(() => PAR_DESCRIPTEUR.fstat(d, options)),
  readFile: (options?: unknown) => plusTard(() => lire(descripteurs.get(d)!.cle, options)),
  writeFile: (donnees: unknown) => plusTard(() => void PAR_DESCRIPTEUR.write(d, donnees)),
  appendFile: (donnees: unknown) => plusTard(() => void PAR_DESCRIPTEUR.write(d, donnees)),
  write: (donnees: unknown) =>
    plusTard(() => ({ bytesWritten: PAR_DESCRIPTEUR.write(d, donnees), buffer: donnees })),
  read: (tampon: Uint8Array, decalage?: number, longueur?: number, depuis?: number) =>
    plusTard(() => ({
      bytesRead: PAR_DESCRIPTEUR.read(d, tampon, decalage, longueur, depuis),
      buffer: tampon
    }))
})

const remises: Array<() => void> = []
function remplacer(cible: object, nom: string, construire: (vrai: Appel) => Appel): void {
  const table = cible as Record<string, Appel | undefined>
  const vrai = table[nom]
  if (!vrai) return
  table[nom] = Object.assign(construire(vrai), vrai)
  remises.push(() => (table[nom] = vrai))
}

/** Les formes « bloquante » et « à rappel » d'un même appel ; `ici` dit s'il est servi en mémoire. */
function remplacerFormes(nom: string, simule: Appel, ici: (args: unknown[]) => boolean): void {
  remplacer(
    fs,
    `${nom}Sync`,
    (vrai) =>
      (...args) =>
        ici(args) ? simule(...args) : vrai(...args)
  )
  remplacer(fs, nom, (vrai) => (...args) => {
    if (!ici(args)) return vrai(...args)
    const rappel = args.at(-1) as (erreur: unknown, valeur?: unknown) => void
    void plusTard(() => simule(...args.slice(0, -1))).then(
      (valeur) => rappel(null, valeur),
      (erreur: unknown) => rappel(erreur)
    )
    return undefined
  })
}

for (const [nom, simule] of Object.entries(PAR_CHEMIN) as Array<[string, Appel]>) {
  const ici = (args: unknown[]): boolean => {
    const memoire = enMemoire(args[0])
    // Une source du dépôt copiée dans le dossier du test : lue au vrai disque, posée en mémoire.
    if (nom === 'copyFile' && enMemoire(args[1])) return true
    if ((nom === 'rename' || nom === 'copyFile') && memoire !== enMemoire(args[1]))
      throw new Error(`disque en mémoire : ${nom} entre la mémoire et le disque non simulé`)
    return memoire
  }
  remplacerFormes(nom, simule, ici)
  remplacer(fs.promises, nom, (vrai) => (...args) => {
    if (!ici(args)) return vrai(...args)
    const fait = plusTard(() => simule(...args))
    return nom === 'open' ? fait.then((d) => poignee(d as number)) : fait
  })
}
for (const [nom, simule] of Object.entries(PAR_DESCRIPTEUR) as Array<[string, Appel]>)
  remplacerFormes(nom, simule, (args) => descripteurs.has(args[0] as number))

const nouveauDossier = (prefixe: unknown): string => {
  const chemin = `${resolve(String(prefixe))}mem-${process.pid}-${++numero}`
  zones.add(cleDe(chemin))
  creer(chemin)
  return chemin
}
remplacer(fs, 'mkdtempSync', () => nouveauDossier)
remplacer(fs.promises, 'mkdtemp', () => (prefixe) => plusTard(() => nouveauDossier(prefixe)))
for (const nom of ['createReadStream', 'createWriteStream', 'watch', 'watchFile', 'cpSync'])
  remplacer(fs, nom, (vrai) => (...args) => {
    if (enMemoire(args[0])) throw new Error(`disque en mémoire : ${nom} non simulé`)
    return vrai(...args)
  })

/**
 * SQLite ouvre son fichier sans passer par `node:fs`. Un chemin en mémoire reçoit une base `:memory:`,
 * la même à chaque réouverture tant que son fichier n'est ni effacé ni remplacé.
 */
const bases = new WeakMap<Noeud, object>()
const sqlite = process.getBuiltinModule?.('node:sqlite')
if (sqlite) {
  const Vraie = sqlite.DatabaseSync
  const ouvrirBase = function (chemin: string, ...options: []): object {
    if (!enMemoire(chemin)) return new Vraie(chemin, ...options)
    exigerParent(chemin, 'open')
    const noeud = noeuds.get(cleDe(chemin)) ?? creer(chemin, Buffer.alloc(0))
    const connue = bases.get(noeud)
    if (connue) return connue
    const base = Object.assign(new Vraie(':memory:', ...options), { close: () => undefined })
    bases.set(noeud, base)
    return base
  }
  sqlite.DatabaseSync = ouvrirBase as unknown as typeof Vraie
  remises.push(() => (sqlite.DatabaseSync = Vraie))
}

// La racine de données commune à toute la suite (`APPDATA` dans vitest.config.ts) : chacun la sienne.
zones.add(cleDe(process.env.APPDATA ?? join(tmpdir(), 'autowin-tests-appdata')))
syncBuiltinESMExports()

afterAll(() => {
  for (const remettre of remises.splice(0).reverse()) remettre()
  syncBuiltinESMExports()
})
