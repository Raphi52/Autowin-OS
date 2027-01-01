import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { supprimerArbre } from '../src/main/fichiers/fs-supprimer'

/**
 * NETTOYAGE DES DOSSIERS TEMPORAIRES DE LA SUITE DE TESTS.
 *
 * MESURÉ le 2026-09-02 : le dossier temporaire de Windows contenait 4 240 dossiers `autowin*` pour
 * 1 274 Mo, dont `autowin-trace-large` (780 Mo), `autowin-shortcut-identity` (88 Mo) et
 * `autowin-trace-volume` (34 Mo). La cause n'est pas l'application : ~240 fichiers de test appellent
 * `mkdtempSync` et n'appellent JAMAIS `rmSync`. Le tas grossit à chaque `npm test`.
 *
 * Le corriger fichier par fichier, c'est ~240 éditions et un oubli garanti au prochain test écrit.
 * On le corrige donc à l'endroit qui possède le CYCLE DE VIE de la suite : un teardown global.
 *
 * DEUX GARDES, parce qu'un nettoyage large est plus dangereux que la fuite qu'il répare :
 *
 * 1. Seuls les dossiers CRÉÉS PENDANT ce run partent (`birthtime >= debutDuRun`). Un dossier
 *    temporaire qui appartient à une autre exécution — la suite d'un collègue, une autre copie de
 *    travail qui teste en parallèle, l'application elle-même — n'est jamais touché.
 * 2. `autowin-tests-appdata` est ÉPARGNÉ : ce n'est pas un résidu mais ce que les suites se passent de
 *    l'une à l'autre (`tests/racine-donnees.ts`). Les données de chaque lancement, elles, partent avec lui.
 *
 * Le préfixe seul ne suffirait pas comme critère : `autowin-tests-appdata` le porte aussi.
 */

/**
 * PREFIXES DES DOSSIERS TEMPORAIRES DE LA SUITE.
 *
 * MESURE du 2026-09-04 sur le dossier temporaire du poste : 27 995 dossiers portant un prefixe de
 * l'app ou de ses tests, dont 5 000+ en `aos-` (`aos-chatsess-`, `aos-sessresume-`,
 * `aos-convruns-dod-`...). Le nettoyage ci-dessus ne regardait que `autowin` : tout le tas `aos-`
 * lui echappait entierement.
 */
export const PREFIXES_TEMPORAIRES_DE_TEST = ['autowin', 'aos-'] as const

/** Gardé d'une suite à l'autre ; les données de chaque lancement vivent à côté (`tests/racine-donnees.ts`). */
export const DOSSIER_A_EPARGNER = 'autowin-tests-appdata'

/**
 * REGISTRE DES SUITES EN COURS SUR LE POSTE — un fichier par suite vitest vivante. Jamais supprimé.
 *
 * MESURÉ le 2026-10-13 : la garde n°1 (« né pendant CE run ») ne distingue pas les suites entre
 * elles. Plusieurs conversations et agents jouent vitest en même temps sur ce poste ; la fin de l'une
 * supprimait les dossiers nés depuis SON départ, y compris ceux qu'une AUTRE suite, encore en cours,
 * utilisait. `src/main/providers/claude.garde-onfailure.test.ts` échouait alors par intermittence
 * (« Cannot find module …/garde.mjs »), vert seul, en même temps que des passes de conv-914 et conv-924.
 * Une date de naissance ne dit pas QUI a créé le dossier : chaque suite déclare donc ici qu'elle tourne.
 */
export const REGISTRE_DES_SUITES = 'autowin-suites-vitest-en-cours'

/** Une suite vitest inscrite au registre : son processus principal et l'instant de son départ. */
export interface SuiteInscrite {
  /** Nom du fichier d'inscription, unique par suite (deux suites d'un même processus restent distinctes). */
  id: string
  pid: number
  debut: number
}

/** Au-delà, une inscription est périmée (numéro de processus réattribué) : même borne que la purge. */
const AGE_MAX_INSCRIPTION_MS = 24 * 60 * 60 * 1000

/** Marge entre le départ d'une autre suite et la naissance d'un dossier, dans le sens qui épargne. */
const MARGE_HORLOGE_MS = 5_000

/** Vrai si un processus de ce numéro existe. `EPERM` : il existe, mais appartient à un autre compte. */
export function processusVivant(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Inscrit une suite qui démarre. Échec d'écriture → `undefined` : le nettoyage n'a pas le droit de casser la suite. */
export function inscrireSuite(
  racine: string,
  pid: number,
  debut: number
): SuiteInscrite | undefined {
  const id = `${pid}-${debut}-${Math.random().toString(36).slice(2, 10)}.json`
  try {
    const dossier = join(racine, REGISTRE_DES_SUITES)
    mkdirSync(dossier, { recursive: true })
    writeFileSync(join(dossier, id), JSON.stringify({ pid, debut }), 'utf8')
    return { id, pid, debut }
  } catch {
    return undefined
  }
}

export function desinscrireSuite(racine: string, suite: SuiteInscrite | undefined): void {
  if (!suite) return
  try {
    rmSync(join(racine, REGISTRE_DES_SUITES, suite.id), { force: true })
  } catch {
    // Inscription restée : son processus mourra, et elle sera retirée par `suitesEnCours`.
  }
}

/**
 * Les suites inscrites dont le processus vit encore. Une inscription laissée par une suite morte sans
 * se désinscrire (plantage, Ctrl+C) est retirée au passage : elle ne protège plus rien.
 */
export function suitesEnCours(
  racine: string,
  maintenant: number = Date.now(),
  vivant: (pid: number) => boolean = processusVivant
): SuiteInscrite[] {
  const dossier = join(racine, REGISTRE_DES_SUITES)
  let noms: string[]
  try {
    noms = readdirSync(dossier)
  } catch {
    return []
  }
  const suites: SuiteInscrite[] = []
  for (const id of noms) {
    if (!id.endsWith('.json')) continue
    const chemin = join(dossier, id)
    let suite: SuiteInscrite | undefined
    try {
      const brut = JSON.parse(readFileSync(chemin, 'utf8')) as { pid?: unknown; debut?: unknown }
      if (typeof brut.pid === 'number' && typeof brut.debut === 'number') {
        suite = { id, pid: brut.pid, debut: brut.debut }
      }
    } catch {
      // Illisible (en cours d'écriture) : une suite qui s'inscrit n'a encore créé aucun dossier.
    }
    if (!suite) continue
    if (maintenant - suite.debut < AGE_MAX_INSCRIPTION_MS && vivant(suite.pid)) {
      suites.push(suite)
      continue
    }
    try {
      rmSync(chemin, { force: true })
    } catch {
      // Retirée au prochain passage.
    }
  }
  return suites
}

/**
 * DOSSIERS DE L'APPLICATION QUI TOURNE — jamais supprimés, même nés pendant le run.
 *
 * MESURÉ le 2026-09-04 : 10 appels au CLI claude sont morts en `exit 1` sur
 * « Settings file not found: (dossier temporaire de reglages) », dont deux phases
 * kaizen et un freeze utilisateur. Cause : ces dossiers portent le préfixe `autowin`, donc la garde
 * n°1 (« né pendant ce run ») ne les protégeait PAS — l'application vit sur le même poste que la
 * suite, et un `npm test` lancé pendant qu'un appel provider démarre lui arrachait, sous les pieds,
 * le fichier de réglages que le CLI n'avait pas encore lu.
 *
 * Une date de naissance ne distingue pas un résidu de test d'un fichier VIVANT. Le préfixe, si :
 * ceux-ci sont créés par `src/main/providers/*.ts` pour la durée d'un appel, et nettoyés par lui.
 * Les quelques tests qui réutilisent ces préfixes laissent un dossier vide — coût sans commune
 * mesure avec un appel de modèle tué en plein vol.
 *
 * Ce n'est plus que le SOCLE : `prefixesVivantsDeLapp` y ajoute tout préfixe que le code de l'app
 * déclare (voir son commentaire). Écrite à la main, la liste avait manqué une vingtaine de dossiers.
 */
export const PREFIXES_VIVANTS_DE_LAPP = [
  'autowin-os-settings-',
  'autowin-os-system-',
  'autowin-os-mcp-',
  'autowin-os-attachments-',
  'autowin-os-gemini-',
  'autowin-os-gemini-auth-',
  'autowin-os-kimi-'
] as const

export interface ResultatNettoyage {
  supprimes: string[]
  epargnes: string[]
  echecs: string[]
}

/**
 * PREFIXES LUS DANS LE CODE DE LA SUITE — la liste ne se maintient plus a la main.
 *
 * MESURE du 2026-09-04 : 15 581 dossiers residuels dans le dossier temporaire du poste. Les plus
 * gros tas — `gel-` (1 582), `cible-` (1 356), `ledger-refus-` (1 169), `moteur-`, `flux-brut-`,
 * `tests-view-` — ne portent NI `autowin` NI `aos-`, donc le nettoyage ci-dessous ne les voyait
 * pas. Ajouter ces six prefixes aurait rouvert le trou au prochain test ecrit avec un septieme.
 *
 * On lit donc les prefixes la ou ils sont DECLARES : les appels `mkdtempSync(join(tmpdir(), '...'))`
 * du depot. Consequence : le nettoyage ne connait que le vocabulaire de la SUITE — un dossier
 * temporaire d'un autre programme ne peut pas y entrer par accident, et un test ecrit demain est
 * couvert sans toucher a ce fichier.
 *
 * LIMITE ASSUMEE : un prefixe calcule (`mkdtempSync(join(tmpdir(), prefixe))`) n'est pas litteral,
 * donc pas vu. Ces dossiers restent au filet de la purge par age.
 */
const MOTIF_PREFIXE =
  /mkdtempSync\(\s*(?:join|resolve)\(\s*(?:os\.)?tmpdir\(\)\s*,\s*['"`]([^'"`]+)['"`]/g

/** Dossiers du depot ou vivent les appels a `mkdtempSync` (tests et sources). */
const DOSSIERS_A_LIRE = ['src', 'tests', 'scripts'] as const

/**
 * Le texte autour de chaque `mkdtemp` du dépôt, par fichier.
 *
 * Une seule recherche git, jamais une relecture des sources : le ménage passe après CHAQUE lancement
 * de tests, même d'un seul fichier. MESURÉ le 2026-12-25, poste chargé : relire les 3 874 sources une
 * par une prenait 98 puis 170 s, contre 1 à 6 s ici, et une douzaine de suites le payaient en même temps.
 *
 * `--no-index` vaut aussi pour une racine qui n'est pas un dépôt. `-A4` : prettier peut couper l'appel
 * et son préfixe sur plusieurs lignes. Lève si la recherche échoue ; « aucun résultat » (code 1) n'en est pas un.
 */
function extraitsQuiCreentDesDossiers(racine: string): Map<string, string> {
  const extraits = new Map<string, string>()
  const dossiers = DOSSIERS_A_LIRE.filter((dossier) => existsSync(join(racine, dossier)))
  if (dossiers.length === 0) return extraits
  let sortie: string
  try {
    sortie = execFileSync(
      'git',
      [
        'grep',
        '--no-index',
        '--exclude-standard',
        '--no-color',
        '--no-line-number',
        '--no-column',
        '-I',
        '-z',
        '-A4',
        '-e',
        'mkdtemp',
        '--',
        ...dossiers
      ],
      {
        cwd: racine,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 60_000,
        windowsHide: true
      }
    )
  } catch (e) {
    if ((e as { status?: number }).status === 1) return extraits
    throw e
  }
  for (const ligne of sortie.split('\n')) {
    // `-z` sépare le chemin du texte par un NUL ; sans NUL, c'est le `--` entre deux extraits.
    const fin = ligne.indexOf('\0')
    if (fin < 0) continue
    const fichier = ligne.slice(0, fin)
    if (!/\.(ts|mts|mjs|js)$/.test(fichier)) continue
    extraits.set(fichier, `${extraits.get(fichier) ?? ''}${ligne.slice(fin + 1)}\n`)
  }
  return extraits
}

/**
 * DOSSIERS DE L'APP LUS DANS SON CODE — même principe que les préfixes de la suite, dans l'autre sens.
 *
 * MESURÉ le 2026-11-12 : « Le moteur modifié ne compile pas … empreinte illisible : ENOENT ». Le
 * moteur compilait ; la fin d'une suite vitest jouée par un autre fil avait supprimé, entre la liste
 * de ses fichiers et leur lecture, le dossier temporaire où l'app compilait alors son moteur (il est
 * depuis sous la racine : `src/main/providers/relance-auto-moteur.ts`). Le socle écrit à la main en épargnait 7 ; le code
 * de l'app en créait une vingtaine d'autres, nés eux aussi pendant le run et tous à la merci du
 * nettoyage : copie de travail à la demande, photo du code, vérification avant publication, Outlook…
 *
 * Est donc VIVANT tout préfixe qu'un fichier qui n'est pas un test passe à `mkdtemp`,
 * `mkdtempSync` ou `mkdtempAsync` sous `src/` ou `scripts/` (les outils que lancent les agents en
 * font partie). Un préfixe de l'app ajouté demain est épargné sans toucher à ce fichier.
 * Coût assumé, comme pour le socle : un test qui crée l'un de ces dossiers sans le ranger le laisse
 * au ménage du disque (`scripts/gc-disque.mjs`, dossiers temporaires calmes depuis 30 jours).
 */
const MOTIF_CREATION_TEMPORAIRE =
  /mkdtemp\w*\(\s*(?:path\.)?(?:join|resolve)\(\s*(?:os\.)?tmpdir\(\)\s*,\s*['"`]([^'"`]+)['"`]/g

/** Où vit le code de l'app et de ses outils ; `tests/` n'en fait pas partie. */
const DOSSIERS_DU_CODE_VIVANT: ReadonlySet<string> = new Set(['src', 'scripts'])

/** Fichiers qui servent les tests sans en porter le suffixe `.test` (aides, bancs, données). */
const FICHIER_DE_TEST =
  /\.(?:test|spec|bench|harness|fixture|test-helpers|test-fixture)\.[cm]?[jt]sx?$|[\\/]__(?:tests|fixtures)__[\\/]/

interface PrefixesDuDepot {
  suite: string[]
  vivants: string[]
}

const cachePrefixes = new Map<string, PrefixesDuDepot>()

/** Une lecture du dépôt pour les deux listes, mise en cache par racine (un teardown, une lecture). */
function prefixesDuDepot(racineDepot?: string): PrefixesDuDepot {
  const racine = racineDepot ?? fileURLToPath(new URL('..', import.meta.url))
  const enCache = cachePrefixes.get(racine)
  if (enCache) return enCache

  const prefixes = new Set<string>(PREFIXES_TEMPORAIRES_DE_TEST)
  const vivants = new Set<string>(PREFIXES_VIVANTS_DE_LAPP)
  for (const [fichier, contenu] of extraitsQuiCreentDesDossiers(racine)) {
    MOTIF_PREFIXE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = MOTIF_PREFIXE.exec(contenu)) !== null) {
      const prefixe = m[1]
      // GARDE-FOU DE LARGEUR. Sur les 555 prefixes lus le 2026-09-04, quelques-uns sont trop
      // generiques pour servir de critere de suppression (`tj-`, `jis-`, et meme `...` capture
      // dans un exemple de commentaire). On n'accepte donc qu'un prefixe d'au moins 4 signes
      // termine par `-` : assez specifique pour ne jamais designer le dossier d'un autre
      // programme, et c'est la forme qu'ont tous les vrais prefixes de la suite.
      if (prefixe.length >= 4 && prefixe.endsWith('-')) prefixes.add(prefixe)
    }
    if (!DOSSIERS_DU_CODE_VIVANT.has(fichier.split('/')[0]) || FICHIER_DE_TEST.test(fichier))
      continue
    MOTIF_CREATION_TEMPORAIRE.lastIndex = 0
    while ((m = MOTIF_CREATION_TEMPORAIRE.exec(contenu)) !== null) {
      // Épargner est le sens sûr : seule une capture trop courte (`...` d'un commentaire)
      // couvrirait assez de noms pour désarmer le nettoyage.
      if (m[1].length >= 4) vivants.add(m[1])
    }
  }

  const resultat = { suite: [...prefixes], vivants: [...vivants] }
  cachePrefixes.set(racine, resultat)
  return resultat
}

/**
 * Rend les prefixes temporaires utilises par la suite : les deux historiques, plus tous ceux
 * declares litteralement dans le depot.
 */
export function prefixesTemporairesDeLaSuite(racineDepot?: string): string[] {
  return prefixesDuDepot(racineDepot).suite
}

/** Préfixes des dossiers temporaires de l'app et de ses outils : le socle, plus ceux lus dans leur code. */
export function prefixesVivantsDeLapp(racineDepot?: string): string[] {
  return prefixesDuDepot(racineDepot).vivants
}

/**
 * Supprime, dans `racine`, les dossiers temporaires de test créés à partir de `debutDuRun`.
 * Rend le détail pour que le nettoyage soit VÉRIFIABLE, pas seulement effectué.
 */
export function nettoyerDossiersTemporairesDeTest(
  racine: string,
  debutDuRun: number,
  /** L'inscription de la suite qui se termine (`SuiteInscrite.id`), pour ne pas se compter parmi les autres. */
  moi?: string
): ResultatNettoyage {
  const resultat: ResultatNettoyage = { supprimes: [], epargnes: [], echecs: [] }

  let entrees: string[]
  let prefixes: string[]
  let vivants: string[]
  try {
    entrees = readdirSync(racine)
    ;({ suite: prefixes, vivants } = prefixesDuDepot())
  } catch {
    // Racine illisible (poste verrouillé, chemin absent) : un nettoyage n'a jamais le droit de
    // faire échouer une suite qui vient de passer. Préfixes introuvables : rien ne dirait plus
    // quels dossiers appartiennent à l'app, donc rien ne part.
    return resultat
  }

  // Les AUTRES suites qui tournent encore sur le poste (voir `REGISTRE_DES_SUITES`).
  const autres = suitesEnCours(racine).filter((suite) => suite.id !== moi)

  for (const nom of entrees) {
    if (!prefixes.some((prefixe) => nom.startsWith(prefixe))) continue
    if (nom === DOSSIER_A_EPARGNER || nom === REGISTRE_DES_SUITES) {
      resultat.epargnes.push(nom)
      continue
    }
    // Dossier de vie de l'application qui tourne : jamais à nous, même né pendant ce run.
    if (vivants.some((prefixe) => nom.startsWith(prefixe))) {
      resultat.epargnes.push(nom)
      continue
    }
    const chemin = join(racine, nom)
    let ne: number
    try {
      const infos = statSync(chemin)
      if (!infos.isDirectory()) continue
      ne = infos.birthtimeMs
    } catch {
      continue
    }
    // Antérieur au run : il appartient à quelqu'un d'autre.
    if (ne < debutDuRun) {
      resultat.epargnes.push(nom)
      continue
    }
    // Né pendant ce run, mais pas forcément PAR lui : une autre suite qui tournait déjà à sa naissance
    // peut l'utiliser encore. C'est la dernière suite à finir qui le range. Marge d'horloge dans le
    // sens prudent : la date de naissance peut être arrondie sous `Date.now()` (temp-cleanup.test.ts).
    // Coût assumé : deux suites qui finissent en même temps se l'épargnent mutuellement, et il reste
    // à la purge des plus de 24 h.
    if (autres.some((suite) => suite.debut <= ne + MARGE_HORLOGE_MS)) {
      resultat.epargnes.push(nom)
      continue
    }
    try {
      supprimerArbre(chemin)
      resultat.supprimes.push(nom)
    } catch {
      // Un verrou Windows sur un fichier encore ouvert ne doit pas rendre la suite rouge.
      resultat.echecs.push(nom)
    }
  }

  return resultat
}

/**
 * PURGE BORNEE PAR L'AGE — le tas deja accumule, que la garde « ne pendant ce run » ne peut pas
 * toucher par construction.
 *
 * La borne d'age est le garde-fou : un dossier de plus de `ageMinimalMs` n'appartient a aucun appel
 * ni a aucune suite en cours. Les dossiers VIVANTS de l'application (voir `prefixesVivantsDeLapp`)
 * restent epargnes quel que soit leur age — un appel provider peut etre long.
 */
export function purgerDossiersTemporairesAnciens(
  racine: string,
  maintenant: number,
  ageMinimalMs: number
): ResultatNettoyage {
  const resultat: ResultatNettoyage = { supprimes: [], epargnes: [], echecs: [] }

  let entrees: string[]
  let prefixesAnciens: string[]
  let vivants: string[]
  try {
    entrees = readdirSync(racine)
    ;({ suite: prefixesAnciens, vivants } = prefixesDuDepot())
  } catch {
    // Mêmes raisons que dans `nettoyerDossiersTemporairesDeTest`.
    return resultat
  }

  for (const nom of entrees) {
    if (!prefixesAnciens.some((prefixe) => nom.startsWith(prefixe))) continue
    if (nom === DOSSIER_A_EPARGNER || nom === REGISTRE_DES_SUITES) {
      resultat.epargnes.push(nom)
      continue
    }
    if (vivants.some((prefixe) => nom.startsWith(prefixe))) {
      resultat.epargnes.push(nom)
      continue
    }
    const chemin = join(racine, nom)
    let derniereActivite: number
    try {
      const infos = statSync(chemin)
      if (!infos.isDirectory()) continue
      derniereActivite = Math.max(infos.birthtimeMs, infos.mtimeMs)
    } catch {
      continue
    }
    if (maintenant - derniereActivite < ageMinimalMs) {
      resultat.epargnes.push(nom)
      continue
    }
    try {
      supprimerArbre(chemin)
      resultat.supprimes.push(nom)
    } catch {
      resultat.echecs.push(nom)
    }
  }

  return resultat
}
