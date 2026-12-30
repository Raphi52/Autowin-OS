#!/usr/bin/env node
/**
 * INVENTAIRE ET BALAYAGE DU DISQUE POUR LE `/gc` QUOTIDIEN.
 *
 * Mesuré le 07/11/2026 sur un poste de dev : le `/gc` ne regardait que `.autowin-data`, et ne
 * voyait pas les plus gros tas laissés par le travail des agents — 14 Go d'instances cachées de
 * capture (`Audit/headless-instances`), 11 Go de brouillons des fils (`.autowin-tmp`), 22 Go dans le
 * dossier temporaire de Windows (dont 13 Go de journaux d'Outlook inactifs depuis sept semaines),
 * 7,4 Go de sessions Claude dans `claude-accounts`. Le but n'est pas une liste de catégories de plus :
 * c'est que le disque ne se remplisse plus de restes.
 *
 * DEUX PRINCIPES, pour toutes les zones :
 *  1. On pèse TOUT, zone par zone et par type (images, vidéos, scripts, textes, journaux…), et on
 *     compare à la passe d'avant (`gc-inventaire.json`) : un tas qui grossit se voit, même si aucune
 *     règle ne le connaît encore.
 *  2. Un reste n'est candidat que dans une zone de RESTES (brouillons, instances de capture, fichiers
 *     ignorés par git dans le dépôt, temporaires de Windows et des agents, vieilles sessions) et s'il est
 *     CALME : aucun de ses fichiers modifié, ni ARRIVÉ là, depuis le délai de sa zone. Une copie garde
 *     la date de l'original : le 24/12, des fichiers copiés la veille par un lot en cours dataient de
 *     80 jours. Le reste est seulement pesé.
 *
 * CE QUI NE PART JAMAIS : un lien ou une jonction (jamais suivi), une copie git (dossier qui porte
 * `.git`), un disque virtuel (`.vhdx`, peut-être monté), un environnement Python (`pyvenv.cfg`), un
 * `node_modules`, un cache (les caches d'outils ont leur passe : `gc-caches-outils.mjs`), les dossiers construits
 * ou propres du dépôt (`dist`, `out`, `entreprise`, `brain`, `.autowin-data`…), les identités de
 * `claude-accounts` (seuls ses `projects/` sont jugés), un reste qu'on n'a pas pu peser en entier.
 *
 * LES RESTES DE COPIES DE TRAVAIL SANS LIEN GIT (`autowin-os/copies-de-taches/<tâche>` sans `.git`) ont
 * leur propre preuve, en plus du calme : leur dépôt, reconnu à leurs fichiers, a déjà tout ce qu'ils
 * portent (`scripts/gc-copie-sans-git.mjs`). Mesuré le 08/12/2026 : 99 restes, dont 95 prouvés (39 Go),
 * laissés par des retraits coupés par un fichier verrouillé avant que l'app ne les finisse elle-même (27/11).
 *
 * UNE ZONE TROP LONGUE SE FAIT EN PLUSIEURS PASSES. Chacune a son temps (`DUREE_MAX_PAR_ZONE_MS`) ; la passe
 * suivante reprend à l'élément où il s'est écoulé (`reprise`, dans `gc-inventaire.json`), puis revient au
 * début. Mesuré le 30/12 : repartie du début chaque jour, elle n'atteignait jamais 10 000 éléments des
 * deux temporaires. Seul `--balayer` fait avancer la reprise : l'inventaire qui le précède montre
 * ainsi ce que le balayage prendra.
 *
 * `--balayer` DÉPLACE les candidats dans la corbeille de LEUR disque, `gc-corbeille/AAAA-MM-JJ/`, avec
 * une ligne de `MANIFEST.txt` écrite AVANT le déplacement. Rien n'est supprimé : la purge reste à
 * `scripts/gc-purger-corbeilles.mjs`, sur accord. Un disque sans corbeille connue : le reste y reste.
 *
 * Usage, depuis le dépôt Autowin :
 *   node --no-warnings scripts/gc-disque.mjs [--balayer] [--depot <chemin>] [--donnees <chemin>]
 *        [--sans-memoire]
 *
 * Sortie : JSON. Code 0 = passe faite, 1 = une zone n'a pas pu être pesée ou un déplacement a
 * échoué (dit dans `sondesEnEchec` et `balayage.echecs`), 2 = commande refusée.
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statfsSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { depotDeLaCopie, inedits } from './gc-copie-sans-git.mjs'

const JOUR_MS = 86_400_000
const SEUIL_CROISSANCE_OCTETS = 500 * 1024 * 1024
const SEUIL_LOURD_OCTETS = 1024 * 1024 * 1024
const SEUIL_A_VERIFIER_OCTETS = 100 * 1024 * 1024
const SEUIL_PERTE_HORS_ZONES_OCTETS = 5 * 1024 * 1024 * 1024
const DUREE_MAX_PAR_ZONE_MS = 180_000
const DISQUE_VIRTUEL = /\.a?vhdx?$/iu

/** Le type d'un fichier, pour dire au bilan CE QUI s'accumule. */
const FAMILLES = {
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.svg'],
  'video-son': ['.mp4', '.webm', '.mkv', '.mov', '.avi', '.wav', '.mp3', '.ogg', '.m4a'],
  texte: ['.md', '.txt', '.html', '.csv', '.pdf'],
  script: ['.mjs', '.cjs', '.js', '.ts', '.mts', '.ps1', '.py', '.sh', '.bat', '.cmd', '.luau'],
  journal: ['.log', '.jsonl', '.etl'],
  'modele-3d': ['.pt', '.pth', '.onnx', '.bin', '.npy', '.safetensors', '.gguf', '.glb', '.fbx'],
  'installeur-binaire': [
    '.exe',
    '.msi',
    '.msix',
    '.zip',
    '.7z',
    '.tar',
    '.gz',
    '.dll',
    '.pyd',
    '.pyc'
  ],
  donnees: ['.json', '.db', '.sqlite', '.ldb']
}
const FAMILLE_PAR_EXTENSION = new Map(
  Object.entries(FAMILLES).flatMap(([famille, extensions]) => extensions.map((e) => [e, famille]))
)

export function familleDe(nom) {
  const extension = extname(nom).toLowerCase()
  if (!extension) return 'cache-sans-extension'
  return FAMILLE_PAR_EXTENSION.get(extension) ?? 'autre'
}

/** Dans le dépôt, ignoré par git mais jamais déplacé : construit, propre au poste, ou à un autre outil. */
const PROTEGES_DU_DEPOT = [
  '.autowin-data/',
  'node_modules/',
  'dist/',
  'out/',
  'build/',
  'entreprise/',
  'brain/',
  '.git/',
  // Les mods portent leur config locale, ignorée par git car propre au poste (tsconfig, types).
  'mods/'
]

/** Un reste du dépôt qui ne se déplace jamais, quel que soit son âge. */
export function protegeDuDepot(relatif) {
  const rel = relatif.replaceAll('\\', '/')
  if (PROTEGES_DU_DEPOT.some((p) => rel === p.slice(0, -1) || rel.startsWith(p))) return true
  if (rel.split('/').includes('node_modules')) return true
  return /^\.env/u.test(rel) || /\.tsbuildinfo$/u.test(rel)
}

const normaliser = (chemin) => resolve(chemin).replaceAll('\\', '/').toLowerCase()
const estSous = (chemin, racine) => {
  const c = normaliser(chemin)
  const r = normaliser(racine).replace(/\/$/u, '')
  return c === r || c.startsWith(`${r}/`)
}

/**
 * Le dépôt et le dossier de données, depuis l'emplacement de ce script. Une copie de travail vit
 * DANS `.autowin-data` : c'est alors le dépôt qui la porte qu'il faut balayer, pas la copie.
 */
export function depotEtDonnees(dossierDuScript) {
  const segments = resolve(dossierDuScript).split(sep)
  const rang = segments.findIndex((s) => s.toLowerCase() === '.autowin-data')
  const depot = rang > 0 ? segments.slice(0, rang).join(sep) : resolve(dossierDuScript, '..')
  return { depot, donnees: join(depot, '.autowin-data') }
}

const lister = (dossier) => {
  try {
    return readdirSync(dossier).map((nom) => join(dossier, nom))
  } catch {
    return []
  }
}

/**
 * Les sessions Claude qu'un fil du chat reprendra : l'index `chat-sessions.json` (écrit par
 * `src/main/runs/chat-session-store.ts`). Absent : aucune. Illisible : `null`, et aucune session
 * n'est jugée — une sonde aveugle ne condamne pas.
 */
export function sessionsReprises(donnees) {
  const chemin = join(donnees, 'autowin-os', 'chat-sessions.json')
  if (!existsSync(chemin)) return new Set()
  try {
    const index = JSON.parse(readFileSync(chemin, 'utf8').replace(/^\uFEFF/u, ''))
    return new Set(
      Object.values(index ?? {})
        .map((r) => r?.sessionId)
        .filter((id) => typeof id === 'string' && id)
        .map((id) => id.toLowerCase())
    )
  } catch {
    return null
  }
}

/** Un installeur se re-télécharge : dans les Téléchargements, lui seul est un reste. */
const INSTALLEURS = new Set(['.exe', '.msi', '.msix', '.msixbundle', '.appx', '.appxbundle'])
export const estUnInstalleur = (chemin) =>
  INSTALLEURS.has(extname(chemin).toLowerCase()) && !estUnDossier(chemin)

/**
 * Les zones que seul `%LOCALAPPDATA%` situe. Mesuré le 10/12/2026 : 10,7 Go de profils de bureaux
 * cachés (`hdesk-lancer.ps1` en crée un par bureau, `webview2/<id>` et `profils/<id>`, et rien ne les
 * retirait), plus les vidages de plantage et rapports d'erreur de Windows.
 */
function zonesDeLocalAppData(localAppData) {
  if (!localAppData) return []
  const hdesk = join(localAppData, 'autowin-hdesk')
  const wer = join(localAppData, 'Microsoft', 'Windows', 'WER')
  return [
    {
      id: 'bureaux-caches',
      libelle: 'Profils des bureaux cachés',
      // Les profils nommés à la racine (`edge-teams`, `chrome-claude-ai`…) portent une connexion
      // durable : seuls ceux d'un bureau, créés par `hdesk-lancer.ps1`, se jugent ici.
      racines: [join(hdesk, 'webview2'), join(hdesk, 'profils')],
      unites: 'enfants',
      joursCalme: 30,
      // Un bureau ouvert a sa fiche `<id>.json` dans le registre : son profil sert.
      prouver: (chemin) =>
        existsSync(join(hdesk, `${parse(chemin).base}.json`))
          ? { garde: 'bureau caché encore ouvert (fiche du registre présente)' }
          : { motif: 'bureau caché fermé' }
    },
    {
      id: 'diagnostics-windows',
      libelle: 'Vidages de plantage et rapports d’erreur de Windows',
      racines: [
        join(localAppData, 'CrashDumps'),
        join(wer, 'ReportArchive'),
        join(wer, 'ReportQueue')
      ],
      unites: 'enfants',
      joursCalme: 14
    }
  ]
}

/**
 * Le temporaire que les agents se font à la racine du disque des données (`D:\Temp`) quand celui de
 * Windows est sur un autre disque, plus serré. `null` si les deux sont sur le même : un `C:\Temp` y est
 * alors à l'utilisateur.
 */
export function tempDesAgents({ donnees, temp }) {
  const disque = parse(resolve(donnees)).root
  if (disque.toUpperCase() === parse(resolve(temp)).root.toUpperCase()) return null
  return join(disque, 'Temp')
}

/** Un dossier temporaire se juge de la même façon, quel que soit son disque. */
const REGLE_DU_TEMPORAIRE = {
  unites: 'enfants',
  // 14 jours (30 avant le 10/12/2026) : les agents y posent captures, preuves et copies de travail
  // d'une tâche (profil utilisateur) ; 9 Go y avaient moins de 30 jours ce jour-là.
  joursCalme: 14,
  exclus: ['claude'],
  // `Outlook Logging` : 13 Go de journaux de septembre, et un seul fichier récent gardait tout.
  descendre: true
}

/** Les zones du poste. `unites` dit comment découper une zone en restes ; sans `unites`, elle est seulement pesée. */
export function zonesDuPoste(ctx) {
  const comptes = join(ctx.donnees, 'autowin-os', 'claude-accounts')
  const projetsDesComptes = lister(comptes)
    .map((compte) => join(compte, 'projects'))
    .filter((projets) => existsSync(projets))
  const racineDesCopies = join(ctx.donnees, 'autowin-os', 'copies-de-taches')
  const corbeilles = corbeillesConnues(ctx).map((c) => c.racine)
  let depots
  return [
    {
      id: 'brouillons',
      libelle: 'Brouillons des fils',
      racines: [join(ctx.depot, '.autowin-tmp')],
      unites: 'enfants',
      joursCalme: 7
    },
    {
      id: 'instances-de-capture',
      libelle: 'Instances cachées de capture',
      racines: [join(ctx.depot, 'Audit', 'headless-instances')],
      unites: 'enfants',
      joursCalme: 7
    },
    {
      id: 'restes-du-depot',
      libelle: 'Fichiers ignorés par git dans le dépôt',
      racines: [ctx.depot],
      unites: 'ignores-git',
      joursCalme: 14,
      // `artifacts/` reçoit des captures chaque jour : jugé en bloc, il ne serait jamais calme.
      descendre: true
    },
    {
      id: 'temp-windows',
      libelle: 'Dossier temporaire de Windows',
      racines: [ctx.temp],
      ...REGLE_DU_TEMPORAIRE
    },
    {
      // Une zone à part pour son propre temps de pesée : 557 000 fichiers le 24/12, 85 s à eux seuls.
      id: 'temp-agents',
      libelle: 'Dossier temporaire des agents',
      racines: ctx.tempAgents ? [ctx.tempAgents] : [],
      ...REGLE_DU_TEMPORAIRE
    },
    {
      id: 'sessions-claude',
      libelle: 'Sessions des agents Claude',
      racines: [join(ctx.home, '.claude', 'projects'), ...projetsDesComptes],
      unites: 'petits-enfants',
      joursCalme: 30,
      // Un fil reprend sa session par `--resume <id>` : sans son fichier, le tour meurt à 0 message.
      reprises: sessionsReprises(ctx.donnees)
    },
    {
      id: 'copies-de-taches',
      libelle: 'Copies de travail des tâches',
      racines: [racineDesCopies],
      // Seuls les restes SANS lien git se jugent ici : une copie liée se trie par /git (étape 4 du skill).
      unites: 'copies-sans-git',
      joursCalme: 7,
      prouver: (copie, pesee) => {
        depots ??= depotsConnus(racineDesCopies, ctx.depot)
        return preuveDeCopieSansGit(copie, pesee, { depots, donnees: ctx.donnees })
      }
    },
    {
      id: 'donnees-autowin',
      libelle: "Données d'Autowin",
      // `autowin-os/` porte presque tout : pesé à part, son détail dit QUEL dossier grossit.
      racines: [ctx.donnees, join(ctx.donnees, 'autowin-os')],
      // Jugés par d'autres passes du /gc, donc jamais « sans règle » : les états de cause par
      // `gc-causes-en-cours.mjs`, le reste par `gc-donnees-autowin.mjs` (étape 3 du skill). La
      // corbeille a sa zone, plus bas. Leur croissance, elle, reste signalée.
      jugesAilleurs: [
        join(ctx.donnees, 'tmp'),
        ...[
          'activity',
          'causal-trace',
          'chat-artifacts',
          'turn-journals',
          'prompt-observability',
          'runs',
          'run-state',
          'run-stdout',
          'cause-en-cours'
        ].map((dossier) => join(ctx.donnees, 'autowin-os', dossier))
      ]
    },
    {
      id: 'corbeilles',
      libelle: 'Corbeilles du ménage',
      // Pesées à part, avec leur propre budget : le 12/12, la corbeille de 31 Gio du 13/11 avait pris
      // les 3 min des données d'Autowin, et `autowin-os/` n'était plus pesé. Pesées sur les deux
      // disques, elles rendent neutre un balayage (ce que la zone perd, la corbeille le gagne).
      // Leurs jours se purgent par `gc-purger-corbeilles.mjs` : jamais « lourds sans règle ».
      racines: corbeilles,
      jugesAilleurs: corbeilles.flatMap((racine) => lister(racine))
    },
    ...zonesDeLocalAppData(ctx.localAppData),
    {
      id: 'telechargements',
      libelle: 'Téléchargements',
      racines: [join(ctx.home, 'Downloads')],
      // Seuls les installeurs posés à la racine partent ; le reste est à l'utilisateur, seulement pesé.
      unites: 'enfants',
      filtre: estUnInstalleur,
      signalerLourds: true,
      joursCalme: 30
    }
  ]
}

/**
 * Pèse un chemin sans suivre les liens ni les jonctions : taille, nombre de fichiers, plus récent
 * (mtime), poids par famille. `exclure` : racines d'autres zones, comptées chez elles. `dateDArrivee` : la
 * date où un fichier est arrivé là, si elle compte aussi (`inventorier`).
 */
export function peser(chemin, { exclure = [], echeance = Infinity, dateDArrivee = () => 0 } = {}) {
  const pesee = {
    taille: 0,
    fichiers: 0,
    plusRecentMs: 0,
    familles: {},
    illisibles: 0,
    coupee: false,
    contientGit: false
  }
  const exclus = new Set(exclure.map(normaliser))
  const pile = [chemin]
  while (pile.length > 0) {
    if (Date.now() > echeance) {
      pesee.coupee = true
      break
    }
    const courant = pile.pop()
    let infos
    try {
      infos = lstatSync(courant)
    } catch {
      pesee.illisibles += 1
      continue
    }
    if (infos.isSymbolicLink()) continue
    // Une copie git, même enfouie, ne se déplace pas : git perdrait la trace de sa copie de travail.
    if (courant !== chemin && parse(courant).base === '.git') pesee.contientGit = true
    if (infos.isDirectory()) {
      if (exclus.has(normaliser(courant))) continue
      // Seule la date des FICHIERS dit l'activité : un dossier rajeunit dès qu'on y range ou retire
      // quelque chose, y compris quand le /gc lui-même en sort un reste. Dossier vide : sa propre date.
      if (courant === chemin) pesee.dateDuDossier = infos.mtimeMs
      try {
        for (const nom of readdirSync(courant)) pile.push(join(courant, nom))
      } catch {
        pesee.illisibles += 1
      }
      continue
    }
    pesee.taille += infos.size
    pesee.fichiers += 1
    if (DISQUE_VIRTUEL.test(courant)) pesee.contientDisqueVirtuel = true
    pesee.plusRecentMs = Math.max(pesee.plusRecentMs, infos.mtimeMs, dateDArrivee(infos))
    const famille = familleDe(courant)
    pesee.familles[famille] = (pesee.familles[famille] ?? 0) + infos.size
  }
  if (pesee.fichiers === 0 && pesee.dateDuDossier) pesee.plusRecentMs = pesee.dateDuDossier
  delete pesee.dateDuDossier
  pesee.complete = !pesee.coupee && pesee.illisibles === 0
  return pesee
}

/**
 * Les gros fichiers écrits depuis `depuisMs` sous `racine`, du plus gros au plus petit : ce qui a pris
 * la place qu'un disque perd hors des zones. Ne suit ni lien ni jonction, saute `exclure` (pesés par
 * leur zone) et s'arrête à `echeance` (`coupee` le dit).
 */
export function grosFichiersEcrits(racine, { depuisMs, seuil, exclure = [], echeance = Infinity }) {
  const exclus = new Set(exclure.map(normaliser))
  const fichiers = []
  let coupee = false
  const pile = [racine]
  while (pile.length > 0) {
    if (Date.now() > echeance) {
      coupee = true
      break
    }
    const courant = pile.pop()
    let infos
    try {
      infos = lstatSync(courant)
    } catch {
      continue
    }
    if (infos.isSymbolicLink()) continue
    if (infos.isDirectory()) {
      if (!exclus.has(normaliser(courant))) for (const enfant of lister(courant)) pile.push(enfant)
      continue
    }
    if (infos.size >= seuil && infos.mtimeMs >= depuisMs)
      fichiers.push({
        chemin: courant,
        taille: infos.size,
        modifie: new Date(infos.mtimeMs).toISOString()
      })
  }
  fichiers.sort((a, b) => b.taille - a.taille)
  return { fichiers: fichiers.slice(0, 5), coupee }
}

/**
 * Les entrées ignorées par git, en chemins relatifs (`dossier/` pour un dossier). `null` si git échoue.
 *
 * `--ignored=matching` : git nomme un dossier ignoré sans l'ouvrir. Avec `--ignored` seul, il parcourait
 * tout `.autowin-data/`, corbeilles comprises (le 24/12 : plus de 2 minutes, et aucun reste jugé).
 */
export function ignoresParGit(depot) {
  const sortie = spawnSync(
    'git',
    ['-C', depot, 'status', '--porcelain', '--ignored=matching', '-z'],
    {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true
    }
  )
  if (sortie.status !== 0) return null
  const ignores = sortie.stdout
    .split('\0')
    .filter((ligne) => ligne.startsWith('!! '))
    .map((ligne) => ligne.slice(3))
    // Un dossier ignoré mais vide n'est pas un reste.
    .filter((rel) => !rel.endsWith('/') || lister(join(depot, rel)).length > 0)
  return dossiersEntiers(depot, ignores)
}

/**
 * Remplace par leur dossier les entrées ignorées qui en font tout le contenu, de proche en proche :
 * `.pytest_cache/` et non ses quatre enfants. Un dossier se juge et se déplace entier ; sinon son propre
 * `.gitignore` pourrait partir seul, et découvrir le reste.
 */
function dossiersEntiers(depot, ignores) {
  const parentDe = (rel) => rel.replace(/[^/]+\/?$/u, '')
  const profondeur = (rel) => rel.split('/').length
  const parents = new Set()
  for (const rel of ignores)
    for (let p = parentDe(rel); p && !parents.has(p); p = parentDe(p)) parents.add(p)
  const retenus = new Set(ignores)
  // Le plus profond d'abord : chaque dossier se lit une fois, ses enfants déjà réglés.
  for (const parent of [...parents].sort((a, b) => profondeur(b) - profondeur(a))) {
    const enfants = lister(join(depot, parent)).map((c) => parent + parse(c).base)
    const entrees = enfants.map((e) => (retenus.has(e) ? e : `${e}/`))
    if (!entrees.every((e) => retenus.has(e))) continue
    for (const e of entrees) retenus.delete(e)
    retenus.add(parent)
  }
  return [...retenus]
}

/**
 * Noms que l'app pose elle-même dans la racine des copies (`src/main/copies/copie-de-tache.ts`,
 * `src/main/store/worktree-manager-copies.ts`) : ses propres passes les finissent.
 */
const NOMS_POSES_PAR_L_APP =
  /^(?:a-supprimer__|en-creation__|entree-en-attente__|envoi-engage__|\.)/u

const estUnDossier = (chemin) => {
  try {
    return lstatSync(chemin).isDirectory()
  } catch {
    return false
  }
}

/** Existe, même en lien cassé ; un chemin illisible compte comme présent : on ne conclut pas à l'absence. */
const existe = (chemin) => {
  try {
    lstatSync(chemin)
    return true
  } catch (erreur) {
    return erreur?.code !== 'ENOENT'
  }
}

/** Les restes de copies de travail qui ont perdu tout lien git : ni fichier ni dossier `.git`. */
export function copiesSansLienGit(racine) {
  return lister(racine).filter(
    (copie) =>
      !NOMS_POSES_PAR_L_APP.test(parse(copie).base) &&
      estUnDossier(copie) &&
      !existe(join(copie, '.git'))
  )
}

/**
 * Les dépôts candidats d'un reste : ceux que nomment les copies voisines encore liées, et le dépôt
 * d'Autowin. Chacun avec les chemins de son HEAD, pour reconnaître un reste à ses fichiers.
 */
function depotsConnus(racine, depot) {
  const gitdirs = new Map()
  const ajouter = (gitdir) => gitdir && gitdirs.set(normaliser(gitdir), gitdir)
  for (const copie of lister(racine)) {
    try {
      ajouter(depotDeLaCopie(copie))
    } catch {
      // `.git` illisible : cette voisine ne nomme aucun dépôt
    }
  }
  if (existsSync(join(depot, '.git', 'objects'))) ajouter(join(depot, '.git'))
  const depots = []
  for (const gitdir of gitdirs.values()) {
    const arbre = spawnSync(
      'git',
      [`--git-dir=${gitdir}`, 'ls-tree', '-r', '-z', '--name-only', 'HEAD'],
      {
        encoding: 'utf8',
        timeout: 120_000,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true
      }
    )
    if (arbre.status === 0)
      depots.push({ gitdir, chemins: new Set(arbre.stdout.split('\0').filter(Boolean)) })
  }
  return depots
}

/** Jusqu'à `max` fichiers d'une copie, en chemins relatifs `a/b`, sans `.git` ni liens. */
function fichiersDeLaCopie(copie, max = 5000) {
  const fichiers = []
  const pile = ['']
  while (pile.length && fichiers.length < max) {
    const rel = pile.pop()
    for (const nom of lister(join(copie, rel)).map((c) => parse(c).base)) {
      const chemin = rel ? `${rel}/${nom}` : nom
      let infos
      try {
        infos = lstatSync(join(copie, chemin))
      } catch {
        continue
      }
      if (infos.isSymbolicLink()) continue
      if (infos.isDirectory()) pile.push(chemin)
      else fichiers.push(chemin)
    }
  }
  return fichiers
}

/**
 * La preuve qu'un reste de copie sans lien git ne porte rien que son dépôt n'ait déjà : `{ motif }` s'il
 * peut partir, `{ garde }` sinon. Le dépôt est celui dont le HEAD porte le plus de ses fichiers, et lui
 * seul juge : à égalité, ou sans aucun, le reste attend un tri à la main.
 */
export function preuveDeCopieSansGit(copie, pesee, { depots, donnees }) {
  // Même prudence que l'app (`verdictDeReprise`) : un run reprenable chercherait sa copie, même coupée.
  if (existsSync(join(donnees, 'autowin-os', 'run-state', `${parse(copie).base}.json`)))
    return { garde: 'run encore décrit dans run-state : sa reprise chercherait cette copie' }
  if (pesee.fichiers === 0)
    return { motif: 'aucun fichier : seulement des liens ou des dossiers vides' }
  const fichiers = fichiersDeLaCopie(copie)
  const classes = depots
    .map((d) => ({ gitdir: d.gitdir, score: fichiers.filter((f) => d.chemins.has(f)).length }))
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score)
  const lisible = (gitdir) => (parse(gitdir).base === '.git' ? dirname(gitdir) : gitdir)
  const aLaMain = 'à juger avec scripts/gc-copie-sans-git.mjs --depot'
  if (!classes.length) return { garde: `aucun dépôt connu ne porte ses fichiers : ${aLaMain}` }
  if (classes[1]?.score === classes[0].score)
    return {
      garde: `dépôt ambigu (${lisible(classes[0].gitdir)}, ${lisible(classes[1].gitdir)}) : ${aLaMain}`
    }
  const depot = lisible(classes[0].gitdir)
  let bilan
  try {
    bilan = inedits({ copie, depot: classes[0].gitdir })
  } catch (erreur) {
    return { garde: `preuve impossible : ${erreur?.message ?? erreur}` }
  }
  if (bilan.erreur) return { garde: `preuve impossible : ${bilan.erreur}` }
  if (bilan.inedits.length)
    return {
      garde: `${bilan.inedits.length} fichier(s) que ${depot} n’a pas (${bilan.tailleInedite} octets) : travail à trier à la main`
    }
  return {
    motif: `aucun fichier que ${depot} n’ait déjà (${bilan.connus} connus, ${bilan.ignores} ignorés par ses règles)`
  }
}

/** Pourquoi ce reste ne peut pas partir, ou `null`. */
function motifDeGarde(chemin, infos, pesee) {
  if (infos.isSymbolicLink()) return 'lien ou jonction : jamais suivi'
  // 10/12/2026 : le swap de WSL (`%TEMP%/<guid>/swap.vhdx`, 3,8 Go) vit dans le temporaire.
  const virtuel = 'disque virtuel : peut être monté (WSL, Docker)'
  if (!infos.isDirectory()) return DISQUE_VIRTUEL.test(chemin) ? virtuel : null
  if (pesee?.contientDisqueVirtuel) return virtuel
  if (existsSync(join(chemin, 'pyvenv.cfg')))
    return 'environnement Python : servi sans être modifié'
  const nom = parse(chemin).base.toLowerCase()
  if (nom === 'node_modules') return 'node_modules : servi sans être modifié'
  if (/cache/u.test(nom)) return 'cache : servi sans être modifié, se retélécharge'
  if (pesee?.contientGit) return 'copie git : son tri relève de /git'
  return null
}

/** Découpe une zone en restes à juger. `null` = la sonde a échoué (git illisible). */
function unitesDe(zone, racine, ctx, autresRacines) {
  if (zone.unites === 'enfants') {
    const exclus = new Set((zone.exclus ?? []).map((n) => n.toLowerCase()))
    return lister(racine).filter(
      (c) => !exclus.has(parse(c).base.toLowerCase()) && (!zone.filtre || zone.filtre(c))
    )
  }
  if (zone.unites === 'petits-enfants') return lister(racine).flatMap((projet) => lister(projet))
  if (zone.unites === 'copies-sans-git') return copiesSansLienGit(racine)
  if (zone.unites !== 'ignores-git') return []

  const ignores = ctx.ignoresGit(racine)
  if (ignores === null) return null
  const unites = []
  for (const relatif of ignores) {
    if (protegeDuDepot(relatif)) continue
    // git écrit `dossier/` : sans la barre retirée, le chemin du manifeste ne serait pas le bon.
    const chemin = join(racine, relatif.replace(/[\\/]+$/u, ''))
    unites.push(...horsDesAutresZones(chemin, autresRacines))
  }
  return unites
}

/**
 * Ce chemin, sans ce qui appartient à une autre zone : rien s'il y est logé (jugé là-bas), ses
 * enfants s'il en porte une (`Audit/` porte `Audit/headless-instances`), lui-même sinon.
 */
function horsDesAutresZones(chemin, autresRacines) {
  if (autresRacines.some((r) => estSous(chemin, r))) return []
  if (!autresRacines.some((r) => estSous(r, chemin))) return [chemin]
  return lister(chemin).flatMap((enfant) => horsDesAutresZones(enfant, autresRacines))
}

/** Juge un reste : candidat (calme, sans garde), gardé (avec son motif) ou vivant. */
/**
 * `pesees` : pesées déjà faites par la boucle de la zone, par chemin normalisé. Les reprendre évite
 * de parcourir deux fois le même arbre sur le même budget de temps (mesuré le 13/11 : 100 dossiers
 * des brouillons et des instances de capture coupés avant d'être jugés).
 */
function juger(chemin, zone, ctx, echeance, pesees) {
  let infos
  try {
    infos = lstatSync(chemin)
  } catch {
    return { rang: 'disparu' }
  }
  if (infos.isSymbolicLink())
    return { rang: 'garde', chemin, zone: zone.id, taille: 0, motif: motifDeGarde(chemin, infos) }
  const { dateDArrivee = dateDeCreation } = ctx
  const pesee =
    pesees?.get(normaliser(chemin)) ?? (ctx.peser ?? peser)(chemin, { echeance, dateDArrivee })
  const garde = motifDeGarde(chemin, infos, pesee)
  const ageJours = Math.floor((ctx.maintenant - pesee.plusRecentMs) / JOUR_MS)
  const base = {
    chemin,
    zone: zone.id,
    taille: pesee.taille,
    fichiers: pesee.fichiers,
    ageJours,
    familles: pesee.familles
  }
  if (!pesee.complete)
    return { rang: 'garde', ...base, motif: 'pesée incomplète : jugé une autre fois' }
  if (garde) return { rang: 'garde', ...base, motif: garde }
  const session = parse(chemin).name.toLowerCase()
  if (zone.reprises?.has(session))
    return {
      rang: 'garde',
      ...base,
      motif: 'session reprise par un fil du chat (chat-sessions.json)'
    }
  if (ageJours < zone.joursCalme) return { rang: 'vivant', ...base, dossier: infos.isDirectory() }
  const calme = `rien de modifié depuis ${ageJours} j (seuil ${zone.joursCalme} j)`
  if (!zone.prouver) return { rang: 'candidat', ...base, motif: calme }
  if (Date.now() > echeance)
    return { rang: 'garde', ...base, motif: 'preuve remise à une autre passe : temps écoulé' }
  const preuve = zone.prouver(chemin, pesee)
  if (preuve.garde) return { rang: 'garde', ...base, motif: preuve.garde }
  return { rang: 'candidat', ...base, motif: `${calme} ; ${preuve.motif}` }
}

function lireMemoire(chemin) {
  try {
    return JSON.parse(readFileSync(chemin, 'utf8'))
  } catch {
    return null
  }
}

/**
 * Par disque, ce que les zones ont pris depuis la passe d'avant, d'après leurs enfants pesés. Sans
 * `cheminMemoire` : la mémoire de l'inventaire s'écrit après sa propre pesée.
 */
function priseParDisque(zonesAvant, zonesApres, cheminMemoire) {
  const prise = new Map()
  for (const [id, apres] of Object.entries(zonesApres)) {
    const avant = zonesAvant?.[id]?.enfants ?? {}
    for (const chemin of new Set([...Object.keys(avant), ...Object.keys(apres.enfants)])) {
      if (normaliser(chemin) === normaliser(cheminMemoire)) continue
      // Poids jamais connu en entier (`null`) : aucun écart à en tirer.
      if (avant[chemin] === null || apres.enfants[chemin] === null) continue
      const disque = parse(resolve(chemin)).root.toUpperCase()
      const ecart = (apres.enfants[chemin] ?? 0) - (avant[chemin] ?? 0)
      prise.set(disque, (prise.get(disque) ?? 0) + ecart)
    }
  }
  return prise
}

function espaceDesDisques(chemins) {
  const vus = new Map()
  for (const chemin of chemins) {
    const disque = parse(resolve(chemin)).root.toUpperCase()
    if (vus.has(disque)) continue
    try {
      const s = statfsSync(disque)
      vus.set(disque, { disque, libre: s.bavail * s.bsize, total: s.blocks * s.bsize })
    } catch {
      // disque illisible : non rapporté
    }
  }
  return [...vus.values()]
}

/**
 * Les éléments d'une zone (enfants directs de ses racines), chacun avec ses restes à juger, dans un ordre
 * stable : c'est lui qui permet de reprendre d'une passe à l'autre.
 */
function elementsDe(zone, ctx, toutesLesRacines, sondesEnEchec) {
  const elements = []
  for (const racine of zone.racines) {
    if (!existsSync(racine)) continue
    // Toute autre racine, y compris de la même zone, se pèse et se juge chez elle, une seule fois.
    const autres = toutesLesRacines.filter((r) => r !== racine)
    const racinesExclues = new Set(autres.map(normaliser))
    let unites = []
    if (zone.unites && zone.reprises === null)
      sondesEnEchec.push({
        zone: zone.id,
        chemin: racine,
        motif: 'chat-sessions.json illisible : aucune session jugée'
      })
    else if (zone.unites) {
      unites = unitesDe(zone, racine, ctx, autres)
      if (unites === null)
        sondesEnEchec.push({
          zone: zone.id,
          chemin: racine,
          motif: 'git illisible : aucun reste jugé'
        })
    }
    const parElement = new Map()
    for (const unite of unites ?? []) {
      const cle = normaliser(join(racine, relative(racine, unite).split(sep)[0]))
      if (!parElement.has(cle)) parElement.set(cle, [])
      parElement.get(cle).push(unite)
    }
    for (const chemin of lister(racine)) {
      const cle = normaliser(chemin)
      if (!racinesExclues.has(cle))
        elements.push({ chemin, cle, autres, unites: parElement.get(cle) ?? [] })
    }
  }
  return elements.sort((a, b) => (a.cle < b.cle ? -1 : a.cle > b.cle ? 1 : 0))
}

/** Les éléments à partir de `reprise` (ou du suivant, s'il a disparu), puis ceux d'avant. */
function aPartirDe(elements, reprise) {
  const rang = reprise ? elements.findIndex((e) => e.cle >= normaliser(reprise)) : 0
  return rang > 0 ? [...elements.slice(rang), ...elements.slice(0, rang)] : elements
}

/** Quand un fichier a été créé à cet endroit : une copie garde le mtime de l'original, pas cette date. */
const dateDeCreation = (infos) => infos.birthtimeMs

/**
 * L'inventaire complet du poste. `ctx` : `{ depot, donnees, temp, home, maintenant, ignoresGit }`,
 * et en option `tempAgents` (voir `tempDesAgents`), `seuilCroissance`, `seuilLourd`, `seuilAVerifier`, `seuilPerteHorsZones`,
 * `dureeMaxParZoneMs`, `memoire`, `avancer` (la prochaine passe reprendra où celle-ci s'arrête), et, pour les tests, `disques` (place libre imposée) et `dateDArrivee`
 * (date d'arrivée d'un fichier : aucun test ne peut vieillir la vraie).
 * Ne touche à rien, sauf la mémoire de l'inventaire (`autowin-os/gc-inventaire.json`) si `memoire`
 * n'est pas `false`.
 */
export function inventorier(ctx) {
  const zones = zonesDuPoste(ctx)
  const toutesLesRacines = zones.flatMap((z) => z.racines)
  const bilan = {
    date: new Date(ctx.maintenant).toISOString(),
    disques: ctx.disques ?? espaceDesDisques([ctx.donnees, ctx.temp, ctx.home]),
    zones: [],
    candidats: [],
    aVerifier: [],
    croissance: [],
    sondesEnEchec: []
  }
  const cheminMemoire = join(ctx.donnees, 'autowin-os', 'gc-inventaire.json')
  const avant = lireMemoire(cheminMemoire)
  const memoire = {
    date: bilan.date,
    disques: bilan.disques.map(({ disque, libre }) => ({ disque, libre })),
    zones: {},
    temoins: {}
  }
  const seuilCroissance = ctx.seuilCroissance ?? SEUIL_CROISSANCE_OCTETS
  const seuilAVerifier = ctx.seuilAVerifier ?? SEUIL_A_VERIFIER_OCTETS
  const seuilLourd = ctx.seuilLourd ?? SEUIL_LOURD_OCTETS
  const { dateDArrivee = dateDeCreation } = ctx
  const retenir = (verdict) => {
    if (verdict.rang === 'candidat') bilan.candidats.push(verdict)
    else if (verdict.rang === 'garde' && verdict.taille >= seuilAVerifier)
      bilan.aVerifier.push(verdict)
  }

  for (const zone of zones) {
    const precedent = avant?.zones?.[zone.id]
    const elements = aPartirDe(
      elementsDe(zone, ctx, toutesLesRacines, bilan.sondesEnEchec),
      precedent?.reprise
    )
    const echeance = Date.now() + (ctx.dureeMaxParZoneMs ?? DUREE_MAX_PAR_ZONE_MS)
    const resume = {
      id: zone.id,
      libelle: zone.libelle,
      taille: 0,
      fichiers: 0,
      illisibles: 0,
      familles: {}
    }
    const enfants = {}
    // Ce que la passe suivante comparera : `null` = jamais pesé en entier, donc rien à comparer.
    const poidsRetenus = {}
    const jugesAilleurs = new Set((zone.jugesAilleurs ?? []).map(normaliser))
    let arret = -1
    for (const [rang, { chemin: enfant, cle, autres, unites }] of elements.entries()) {
      const connu = precedent?.enfants?.[enfant]
      if (arret >= 0) {
        enfants[enfant] = connu ?? 0
        poidsRetenus[enfant] = connu ?? null
        resume.taille += enfants[enfant]
        continue
      }
      const pesee = (ctx.peser ?? peser)(enfant, { exclure: autres, echeance, dateDArrivee })
      // Sans autre zone logée dedans, cette pesée vaut celle du jugement : `juger` la reprend.
      const pesees = new Map(autres.some((r) => estSous(r, enfant)) ? [] : [[cle, pesee]])
      // Une pesée coupée ne fait pas fondre un poids déjà connu.
      const taille = pesee.coupee ? Math.max(pesee.taille, connu ?? 0) : pesee.taille
      resume.taille += taille
      resume.fichiers += pesee.fichiers
      resume.illisibles += pesee.illisibles
      for (const [f, t] of Object.entries(pesee.familles))
        resume.familles[f] = (resume.familles[f] ?? 0) + t
      enfants[enfant] = taille
      poidsRetenus[enfant] = pesee.coupee && typeof connu !== 'number' ? null : taille
      // Une zone seulement pesée : ce qui y est lourd se montre, faute de règle pour le juger.
      const sansRegle = !zone.unites || (zone.signalerLourds && !zone.filtre?.(enfant))
      if (sansRegle && taille >= seuilLourd && !jugesAilleurs.has(cle))
        bilan.aVerifier.push({
          chemin: enfant,
          zone: zone.id,
          taille,
          familles: pesee.familles,
          motif: 'lourd, et aucune règle de restes ne juge cette zone'
        })
      // Jugé aussitôt pesé : remis après toute la pesée, un dossier actif n'aurait plus de temps pour
      // être jugé enfant par enfant, à aucune passe.
      for (const unite of unites) {
        const verdict = juger(unite, zone, ctx, echeance, pesees)
        if (zone.descendre && verdict.rang === 'vivant' && verdict.dossier)
          for (const petit of lister(unite)) retenir(juger(petit, zone, ctx, echeance, pesees))
        else retenir(verdict)
      }
      if (Date.now() <= echeance) continue
      arret = rang
      bilan.sondesEnEchec.push({
        zone: zone.id,
        chemin: enfant,
        motif:
          rang === 0
            ? 'examen coupé : trop long, même avec tout le temps de la zone'
            : 'examen coupé : la prochaine passe reprend ici'
      })
      const remis = elements.length - rang - 1
      if (remis > 0)
        bilan.sondesEnEchec.push({
          zone: zone.id,
          chemin: elements[rang + 1].chemin,
          remis,
          motif: `${remis} élément(s) remis à une prochaine passe, à partir de celui-ci : temps écoulé`
        })
    }
    // Un élément coupé alors qu'il avait tout le temps de la zone le serait encore : on reprend après lui.
    const suite = arret < 0 ? undefined : elements[arret === 0 ? 1 : arret]?.chemin
    const reprise = ctx.avancer ? suite : precedent?.reprise
    resume.plusGros = Object.entries(enfants)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([chemin, taille]) => ({ chemin, taille }))
    memoire.zones[zone.id] = {
      taille: resume.taille,
      enfants: poidsRetenus,
      ...(reprise ? { reprise } : {})
    }
    bilan.zones.push(resume)

    // Un tas qui grossit se voit, même si aucune règle ne le connaît.
    if (precedent) {
      for (const [chemin, taille] of Object.entries(enfants)) {
        if (normaliser(chemin) === normaliser(cheminMemoire)) continue
        if (precedent.enfants?.[chemin] === null) continue
        const ancien = precedent.enfants?.[chemin] ?? 0
        if (taille - ancien >= seuilCroissance)
          bilan.croissance.push({
            zone: zone.id,
            chemin,
            avant: ancien,
            apres: taille,
            depuis: avant.date
          })
      }
    }
  }
  // Un gros fichier nommé par une passe d'avant (ci-dessous) reste suivi, pour quelques stat par jour :
  // sa croissance se lit comme celle d'une zone, et explique la place que le disque perd.
  const priseParTemoins = new Map()
  for (const [chemin, ancien] of Object.entries(avant?.temoins ?? {})) {
    let taille
    try {
      taille = lstatSync(chemin).size
    } catch {
      continue
    }
    memoire.temoins[chemin] = taille
    const disque = parse(resolve(chemin)).root.toUpperCase()
    priseParTemoins.set(disque, (priseParTemoins.get(disque) ?? 0) + taille - ancien)
    if (taille - ancien >= seuilCroissance)
      bilan.croissance.push({
        zone: 'temoin',
        chemin,
        avant: ancien,
        apres: taille,
        depuis: avant.date
      })
  }
  // La place qu'un disque perd sans qu'aucune zone ne grossisse d'autant vit dans un tas que le ménage
  // ne pèse pas (15/11 : 13,9 Go de copies d'agents posées à la racine de D:). Une zone qui fond ne
  // compte pas : un balayage vers une corbeille non pesée la vide sans rendre de place.
  if (avant?.disques) {
    const prise = priseParDisque(avant.zones, memoire.zones, cheminMemoire)
    const seuil = ctx.seuilPerteHorsZones ?? SEUIL_PERTE_HORS_ZONES_OCTETS
    for (const { disque, libre } of bilan.disques) {
      const precedent = avant.disques.find((d) => d.disque === disque)
      if (!precedent) continue
      const perdu = precedent.libre - libre
      const prisParLesZones = Math.max(
        0,
        (prise.get(disque) ?? 0) + (priseParTemoins.get(disque) ?? 0)
      )
      if (perdu - prisParLesZones < seuil) continue
      // Le tas se cherche dans le dossier personnel s'il est sur ce disque (20/11 : cache mail de
      // Kerio et disque de Docker sous AppData\Local), sinon depuis la racine (15/11).
      const surCeDisque = parse(resolve(ctx.home)).root.toUpperCase() === disque
      const recherche = grosFichiersEcrits(surCeDisque ? ctx.home : disque, {
        depuisMs: Date.parse(avant.date),
        seuil: seuilCroissance,
        exclure: toutesLesRacines,
        echeance: Date.now() + (ctx.dureeMaxParZoneMs ?? DUREE_MAX_PAR_ZONE_MS)
      })
      for (const { chemin, taille } of recherche.fichiers) memoire.temoins[chemin] = taille
      bilan.aVerifier.push({
        chemin: disque,
        zone: 'disque',
        taille: perdu - prisParLesZones,
        perdu,
        prisParLesZones,
        depuis: avant.date,
        suspects: recherche.fichiers,
        ...(recherche.coupee ? { rechercheCoupee: true } : {}),
        motif: 'place perdue hors des zones suivies : un tas que le ménage ne pèse pas'
      })
    }
  }
  bilan.candidats.sort((a, b) => b.taille - a.taille)
  bilan.totalCandidats = bilan.candidats.reduce((s, c) => s + c.taille, 0)
  if (ctx.memoire !== false) {
    mkdirSync(dirname(cheminMemoire), { recursive: true })
    writeFileSync(cheminMemoire, JSON.stringify(memoire))
  }
  return bilan
}

/** Les corbeilles connues, une par disque : à côté des données d'Autowin, et dans LOCALAPPDATA. */
export function corbeillesConnues(ctx) {
  const racines = [join(ctx.donnees, 'gc-corbeille')]
  if (ctx.localAppData) racines.push(join(ctx.localAppData, 'autowin-gc', 'gc-corbeille'))
  return racines.map((racine) => {
    // Même déduction que `scripts/gc-purger-corbeilles.mjs` : l'accord vit à côté de la corbeille.
    const accord = join(dirname(racine), 'autowin-os', 'gc-purge-auto.json')
    // Dit AVANT la purge si elle supprimera sans demander : la passe de purge, elle, agit d'abord.
    return { racine, accord, accordDonne: accordDonne(accord) }
  })
}

/** Même lecture que `scripts/gc-purger-corbeilles.mjs` : seul `{"enabled": true}` vaut accord. */
function accordDonne(chemin) {
  try {
    return JSON.parse(readFileSync(chemin, 'utf8').replace(/^\uFEFF/u, ''))?.enabled === true
  } catch {
    return false
  }
}

/** La corbeille du disque de ce chemin : sur le même disque, le déplacement est un simple renommage. */
export function corbeilleDuDisque(chemin, ctx) {
  const disque = parse(resolve(chemin)).root.toUpperCase()
  const corbeille = corbeillesConnues(ctx).find(
    (c) => parse(resolve(c.racine)).root.toUpperCase() === disque
  )
  return corbeille?.racine ?? null
}

const jourLocal = (ms) => {
  const d = new Date(ms)
  const deux = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}`
}

/** Déplace les candidats dans la corbeille de leur disque. Rien n'est supprimé. */
export function balayer(candidats, ctx) {
  const balayage = { deplaces: [], echecs: [], taille: 0 }
  const jour = jourLocal(ctx.maintenant)
  for (const candidat of candidats) {
    const absolu = resolve(candidat.chemin)
    const racine = corbeilleDuDisque(absolu, ctx)
    if (!racine) {
      balayage.echecs.push({
        chemin: absolu,
        motif: 'aucune corbeille sur ce disque : laissé en place'
      })
      continue
    }
    if (estSous(absolu, racine)) continue
    const dossierDuJour = join(racine, jour)
    const { root } = parse(absolu)
    const base = join(
      dossierDuJour,
      root.replace(/[:\\/]/gu, '') || 'racine',
      absolu.slice(root.length)
    )
    let cible = base
    for (let n = 2; existsSync(cible); n += 1) cible = `${base}.${n}`
    const manifeste = join(dossierDuJour, 'MANIFEST.txt')
    try {
      mkdirSync(dirname(cible), { recursive: true })
      // La ligne part AVANT le déplacement : un reste en corbeille sans sa ligne ne se restaure pas.
      appendFileSync(
        manifeste,
        `${absolu}\t${relative(dossierDuJour, cible)}\t${candidat.taille}\t${candidat.zone} : ${candidat.motif}\n`
      )
      renameSync(absolu, cible)
      balayage.deplaces.push({
        chemin: absolu,
        vers: cible,
        taille: candidat.taille,
        zone: candidat.zone
      })
      balayage.taille += candidat.taille
    } catch (erreur) {
      try {
        appendFileSync(
          manifeste,
          `# échec, resté en place : ${absolu} (${erreur?.code ?? erreur})\n`
        )
      } catch {
        // le manifeste est lui-même illisible : l'échec reste dans le bilan
      }
      balayage.echecs.push({ chemin: absolu, motif: String(erreur?.code ?? erreur) })
    }
  }
  return balayage
}

function main() {
  let options
  try {
    options = parseArgs({
      options: {
        balayer: { type: 'boolean', default: false },
        depot: { type: 'string' },
        donnees: { type: 'string' },
        'sans-memoire': { type: 'boolean', default: false }
      }
    }).values
  } catch (erreur) {
    console.error(`commande refusée : ${erreur.message}`)
    process.exit(2)
  }
  const defauts = depotEtDonnees(dirname(fileURLToPath(import.meta.url)))
  const depot = resolve(options.depot ?? defauts.depot)
  const donnees = resolve(
    options.donnees ?? (options.depot ? join(depot, '.autowin-data') : defauts.donnees)
  )
  const ctx = {
    depot,
    donnees,
    temp: tmpdir(),
    tempAgents: tempDesAgents({ donnees, temp: tmpdir() }),
    home: homedir(),
    localAppData: process.env.LOCALAPPDATA,
    maintenant: Date.now(),
    ignoresGit: ignoresParGit,
    memoire: !options['sans-memoire'],
    avancer: options.balayer
  }
  if (!existsSync(join(ctx.donnees, 'autowin-os'))) {
    console.error(`commande refusée : dossier de données introuvable : ${ctx.donnees}`)
    process.exit(2)
  }
  const bilan = inventorier(ctx)
  bilan.corbeilles = corbeillesConnues(ctx)
  if (options.balayer) bilan.balayage = balayer(bilan.candidats, ctx)
  console.log(JSON.stringify(bilan, null, 2))
  const echec = bilan.sondesEnEchec.length > 0 || (bilan.balayage?.echecs.length ?? 0) > 0
  process.exit(echec ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
