import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { access, copyFile, cp, mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * Suppression de l'HISTORIQUE CLI laissé derrière une copie de travail effacée.
 *
 * POURQUOI. Le CLI Claude écrit ses conversations dans `<config>/projects/<cwd encodé>/`, hors de
 * tout ce qu'Autowin gère. `cleanupWorktree` supprime la copie de travail ; cet historique, lui,
 * restait sur le disque. Mesuré le 2026-09-12 sur le poste de dev : 80 dossiers d'historique pour
 * 11 copies vivantes, 87 Mo de déchet pur accumulés en 11 jours, dont AUCUN ne pouvait plus être
 * relu par qui que ce soit — le dossier qu'ils décrivent n'existe plus.
 *
 * LE CLI EN EFFACE AUSSI, MAIS TARD (vérifié le 2026-11-05). Depuis la 2.1.317, il purge
 * les historiques anciens même quand des appels sautent ce ménage, « such as runs using
 * `--setting-sources` » — c'est ainsi qu'Autowin lance chaque appel. Le délai est `cleanupPeriodDays`,
 * 30 jours par défaut, et Autowin ne charge pas les réglages de l'utilisateur : c'est donc 30 jours.
 * Sources : https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md (2.1.317) et
 * https://code.claude.com/docs/en/data-usage (« for 30 days by default »). Ce module reste utile :
 * il libère la place le jour même au lieu d'un mois plus tard. Les deux lecteurs de ces historiques
 * vivent avec la purge : le repli local des quotas (`model-quotas.ts`) ne regarde que 5 h et 7 jours ;
 * la relecture du coût d'un appel tué (`activity/cli-usage-recovery.ts`) ne retrouve plus rien
 * au-delà de 30 jours, et l'appel redevient « non exposé ».
 *
 * L'ENCODAGE, vérifié sur le disque réel : le chemin absolu du répertoire courant, chaque caractère
 * non alphanumérique remplacé par un tiret. `D:\AutoWinOS` devient `D--AutoWinOS` (le deux-points
 * ET l'antislash donnent chacun un tiret).
 *
 * LE PIÈGE, et pourquoi `cheminsPreserves` existe : un run ne tourne pas seulement DANS la copie,
 * mais aussi dans ses sous-dossiers (`<copie>/run-xxx/1`, ou `<copie>/agent__run-xxx/1` pour une copie
 * rangée sous l'ancienne racine), qui produisent des dossiers d'historique préfixés par celui de la copie. Il faut donc balayer le préfixe — et un balayage par
 * préfixe NU détruirait l'historique d'une copie voisine dont le nom commence pareil : effacer
 * `arena-a` emporterait `arena-a-r1`, observé côte à côte sur ce poste. Tout chemin encore présent
 * est donc passé en préservation et coupe le préfixe.
 *
 * Le PLAN est PUR (noms de dossiers -> noms à supprimer), comme `planWorkspaceGc` : la règle se
 * teste sans toucher au disque.
 */

/** Encodage du répertoire courant tel que le CLI nomme son dossier d'historique. */
export function encoderCheminCli(chemin: string): string {
  return chemin.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * Décide quels dossiers d'historique appartiennent à la copie effacée. PUR.
 *
 * On prend le dossier de la copie ET ses descendants (préfixe + tiret), sauf ceux qu'un chemin
 * encore vivant revendique.
 */
export function planHistoriqueCliASupprimer(
  cheminCopie: string,
  dossiersHistorique: readonly string[],
  cheminsPreserves: readonly string[] = []
): string[] {
  const cible = encoderCheminCli(cheminCopie)
  if (cible.length === 0) return []
  const preserves = [...new Set(cheminsPreserves.map(encoderCheminCli))].filter(
    (nom) => nom !== cible
  )
  const revendiquePar = (nom: string, base: string): boolean =>
    nom === base || nom.startsWith(`${base}-`)
  return dossiersHistorique.filter(
    (nom) => revendiquePar(nom, cible) && !preserves.some((p) => revendiquePar(nom, p))
  )
}

/**
 * Racines `projects` à balayer pour une copie donnée.
 *
 * Deux sources, et aucune n'est devinée au hasard : l'identité Claude par défaut (`~/.claude`), et
 * les comptes dédiés qu'Autowin range dans `<userData>/claude-accounts/<compte>/`. La racine
 * `userData` se DÉDUIT du chemin de la copie — elles vivent sous `<userData>/worktrees/` —, ce qui
 * évite de coupler le gestionnaire de copies au module des comptes.
 */
export function racinesHistoriqueCliPour(cheminCopie: string): string[] {
  const racines = [join(homedir(), '.claude', 'projects')]
  const userData = racineDeDonnees(cheminCopie)
  const comptes = join(userData, 'claude-accounts')
  let noms: string[] = []
  try {
    noms = readdirSync(comptes)
  } catch {
    noms = []
  }
  for (const compte of noms) racines.push(join(comptes, compte, 'projects'))
  return racines
}

// fix-ok: une remontée fixe à deux niveaux tombait dans `worktrees` et ne trouvait pas `claude-accounts` d'une copie d'agent.
/**
 * Le dossier de données d'Autowin, déduit de la POSITION de la copie (un nom de dossier n'est pas un
 * contrat, sa place dans l'arborescence l'est). Une copie de fil vit sous `<données>/copies-de-fil/<fil>`,
 * une copie d'agent sous `<données>/worktrees/<dépôt>/<agent>` : deux niveaux, car chaque dépôt a son
 * dossier. On prend le premier de ces deux niveaux qui porte `claude-accounts`. Une remontée fixe à deux
 * niveaux ratait les comptes des copies d'agent.
 */
function racineDeDonnees(cheminCopie: string): string {
  const niveauCourt = dirname(dirname(cheminCopie))
  const niveauLong = dirname(niveauCourt)
  return (
    [niveauCourt, niveauLong].find((n) => existsSync(join(n, 'claude-accounts'))) ?? niveauCourt
  )
}

/**
 * Applique le plan au disque. Best-effort assumé, comme `collectRunWorkspaces` : l'échec d'une
 * suppression ne doit JAMAIS faire échouer la libération de la copie elle-même, qui a réussi.
 */
export function supprimerHistoriqueCli(
  cheminCopie: string,
  cheminsPreserves: readonly string[] = [],
  racines: readonly string[] = racinesHistoriqueCliPour(cheminCopie)
): string[] {
  const supprimes: string[] = []
  for (const racine of racines) {
    let noms: string[]
    try {
      noms = readdirSync(racine)
    } catch {
      continue // racine absente (compte jamais utilisé) : rien à faire
    }
    for (const nom of planHistoriqueCliASupprimer(cheminCopie, noms, cheminsPreserves)) {
      const cible = join(racine, nom)
      try {
        supprimerArbre(cible)
        supprimes.push(cible)
      } catch {
        /* verrouillé : la copie est partie quand même, on ne fait pas échouer pour ça */
      }
    }
  }
  return supprimes
}

/** Ce qu'il advient de la session d'un fil quand il change de dossier (voir `suivreSessionEntreDossiers`). */
export type SuiviDeSession = 'suivie' | 'absente' | 'echec'

/**
 * LA SESSION SUIT LE FIL ENTRE DEUX DOSSIERS, DANS LES DEUX SENS. Le CLI cherche une session sous le
 * dossier de SON cwd. Un fil qui passe dans sa copie, ou qui en revient quand le ménage l'a retirée,
 * change de cwd : sans recopie, la reprise ne trouve plus rien et l'agent relit tout le fil. On pose donc,
 * sous le dossier d'arrivée, la session du fil : son `.jsonl` et son dossier `<session>/` (sorties
 * d'outils trop longues).
 *
 * LA SOURCE FAIT FOI, ET ELLE ÉCRASE. La clé de session pointe encore sur l'ancien dossier : le
 * dernier tour réussi sous cette clé est donc celui de la source. Une copie déjà posée sous la copie
 * ne contient que des tours échoués (un passage réessayé), ou une version ancienne : la garder
 * ferait reprendre une session périmée. La source n'est jamais modifiée.
 *
 * Rend `absente` (rien à suivre : le CLI n'a pas écrit cette session sous l'ancien dossier, ou
 * l'identifiant est invalide), `suivie`, ou `echec` (la session n'est pas posée : le tour repart
 * sans reprise, comme avant ce mécanisme).
 */
export function suivreSessionEntreDossiers(entree: {
  configDir?: string
  depuis: string
  vers: string
  sessionId: string
}): SuiviDeSession {
  // Un identifiant de session est un UUID : rien d'autre ne doit composer un chemin.
  if (!/^[A-Za-z0-9-]+$/.test(entree.sessionId)) return 'absente'
  const projets = join(entree.configDir || join(homedir(), '.claude'), 'projects')
  const source = join(projets, encoderCheminCli(entree.depuis))
  const cible = join(projets, encoderCheminCli(entree.vers))
  const fichier = `${entree.sessionId}.jsonl`
  if (source === cible) return existsSync(join(cible, fichier)) ? 'suivie' : 'absente'
  // source rangée : l'arrivée est regardée avant de rendre « absente ».
  if (!existsSync(join(source, fichier)))
    return existsSync(join(cible, fichier)) ? 'suivie' : 'absente'
  try {
    mkdirSync(cible, { recursive: true })
    if (existsSync(join(source, entree.sessionId))) {
      cpSync(join(source, entree.sessionId), join(cible, entree.sessionId), {
        recursive: true,
        force: true
      })
    }
    copyFileSync(join(source, fichier), join(cible, fichier))
    return 'suivie'
  } catch {
    return 'echec'
  }
}

/**
 * LA SESSION SUIT L'APPEL D'UN COMPTE À L'AUTRE. Le CLI range ses sessions dans le dossier de
 * configuration du compte : reprise telle quelle sur un autre compte, elle est introuvable et le tour
 * meurt. On pose donc chez `vers` la version la plus récente, dans LES DEUX SENS : un fil relayé sur un
 * second compte y continue sa session, et son retour au compte choisi doit retrouver ces échanges-là.
 *
 * LA PLUS RÉCENTE FAIT FOI, pas celle du compte choisi : une session ne fait que s'allonger, et le
 * dernier compte à l'avoir écrite est celui qui a fait le dernier appel. La date est recopiée avec le
 * fichier, sinon une simple copie passerait pour un tour plus récent que sa source.
 *
 * Rend `suivie` (la plus récente est chez `vers`), `absente` (aucun compte ne l'a) ou `echec` (elle
 * existe ailleurs mais n'a pas pu être posée ; ce que `vers` avait n'a pas bougé).
 */
export async function suivreSessionEntreComptes(entree: {
  /** Dossier de configuration de chaque compte ; `undefined` est celui par défaut, `~/.claude`. */
  comptes: readonly (string | undefined)[]
  vers: string | undefined
  cwd: string
  sessionId: string
}): Promise<SuiviDeSession> {
  // Un identifiant de session est un UUID : rien d'autre ne doit composer un chemin.
  if (!/^[A-Za-z0-9-]+$/.test(entree.sessionId)) return 'absente'
  const fichier = `${entree.sessionId}${SUFFIXE_SESSION}`
  const dossierChez = (configDir: string | undefined): string =>
    join(configDir || join(homedir(), '.claude'), 'projects', encoderCheminCli(entree.cwd))
  const ecriteLe = (dossier: string): Promise<number | undefined> =>
    stat(join(dossier, fichier)).then(
      (info) => info.mtimeMs,
      () => undefined
    )
  const cible = dossierChez(entree.vers)
  let source = cible
  let derniere = await ecriteLe(cible)
  for (const dossier of new Set(entree.comptes.map(dossierChez))) {
    const date = await ecriteLe(dossier)
    // Une milliseconde de marge : une date recopiée perd ses décimales, et la copie semblerait ancienne.
    if (date !== undefined && (derniere === undefined || date > derniere + 1)) {
      source = dossier
      derniere = date
    }
  }
  if (derniere === undefined) return 'absente'
  if (source === cible) return 'suivie'
  // À côté puis renommée : une copie interrompue laisserait au compte une session tronquée.
  const enCours = join(cible, `${fichier}.copie`)
  try {
    await mkdir(cible, { recursive: true })
    const sorties = join(source, entree.sessionId)
    if (await existe(sorties)) {
      await cp(sorties, join(cible, entree.sessionId), { recursive: true, force: true })
    }
    await copyFile(join(source, fichier), enCours)
    await utimes(enCours, derniere / 1000, derniere / 1000)
    await rename(enCours, join(cible, fichier))
    return 'suivie'
  } catch {
    await rm(enCours, { force: true }).catch(() => undefined)
    return 'echec'
  }
}

/** Copies de travail encore présentes sous la même racine — elles revendiquent leur historique. */
export function copiesVivantes(cheminCopie: string): string[] {
  const parent = dirname(cheminCopie)
  try {
    return readdirSync(parent).map((nom) => join(parent, nom))
  } catch {
    return []
  }
}

/** Une session du CLI au premier niveau d'un dossier d'historique : son identifiant et sa dernière écriture. */
export interface SessionHistorique {
  id: string
  mtime: number
}

/** Un dossier d'historique du CLI, avec ses sessions. `illisible` : son contenu n'a pas pu être lu en entier. */
export interface DossierHistorique {
  racine: string
  nom: string
  sessions: SessionHistorique[]
  illisible?: boolean
}

export interface DecisionDeRangement {
  chemin: string
  racine: string
  nom: string
  decision: 'ranger' | 'garder'
  /** Pourquoi on garde : un rangement muet se lirait « tout est fait ». */
  raison?: string
}

const SUFFIXE_SESSION = '.jsonl'

/**
 * LES RESTES DÉJÀ SUR LE DISQUE. PUR.
 *
 * Un reste est un dossier d'historique qui sort d'un dossier de copies, sans qu'AUCUNE copie présente
 * ne le revendique : la copie a disparu, son historique non. Il ne part que si CHACUNE de ses sessions a
 * une version posée AILLEURS, dans un dossier qui n'est pas un reste, plus récente ou égale : une session
 * sans autre exemplaire serait perdue avec lui. Les restes ne se couvrent jamais entre eux.
 */
export function planifierRangementHistoriquesCli(entree: {
  dossiers: readonly DossierHistorique[]
  copiesExistantes: readonly string[]
  dossiersDeCopies: readonly string[]
}): DecisionDeRangement[] {
  const copies = entree.copiesExistantes.map(encoderCheminCli)
  const parents = entree.dossiersDeCopies.map(encoderCheminCli)
  const revendiqueParUneCopie = (nom: string): boolean =>
    copies.some((c) => nom === c || nom.startsWith(`${c}-`))
  const sortDUnDossierDeCopies = (nom: string): boolean =>
    parents.some((p) => nom.startsWith(`${p}-`))
  const restes = entree.dossiers.filter(
    (d) => sortDUnDossierDeCopies(d.nom) && !revendiqueParUneCopie(d.nom)
  )
  const restesSet = new Set(restes)
  const ailleurs = entree.dossiers.filter((d) => !restesSet.has(d))
  return restes.map((reste): DecisionDeRangement => {
    const base = { chemin: join(reste.racine, reste.nom), racine: reste.racine, nom: reste.nom }
    if (reste.illisible) {
      return {
        ...base,
        decision: 'garder',
        raison: 'contenu illisible : on ne sait pas ce qu’il porte'
      }
    }
    if (reste.sessions.length === 0) {
      return {
        ...base,
        decision: 'garder',
        raison: 'aucune session : rien ne prouve qu’il est superflu'
      }
    }
    const sansVersion = reste.sessions.find(
      (s) => !ailleurs.some((a) => a.sessions.some((x) => x.id === s.id && x.mtime >= s.mtime))
    )
    if (sansVersion) {
      return {
        ...base,
        decision: 'garder',
        raison: `la session ${sansVersion.id} n’a pas de version plus récente ou égale ailleurs`
      }
    }
    return { ...base, decision: 'ranger' }
  })
}

/** Ce qu'a donné le rangement : le compte avant et après, et ce qui a bougé ou été gardé. */
export interface BilanDuRangement {
  /** Dossiers d'historique présents avant le geste. */
  avant: number
  /** Restes repérés, rangés ou non (en mesure seule, rien n'est déplacé). */
  aRanger: string[]
  /** Restes effectivement déplacés dans la corbeille datée. */
  ranges: string[]
  gardes: Array<{ chemin: string; raison: string }>
  /** Dossiers d'historique présents après le geste. */
  apres: number
}

/** La corbeille datée d'une racine : à côté de son `projects`, dans le même dossier de configuration. */
function corbeilleDe(racine: string, jour: string): string {
  return join(dirname(racine), 'corbeille-historique-cli', jour)
}

/*
 * LE BALAYAGE NE TIENT PAS LE FIL PRINCIPAL. Ranger l'historique d'UNE copie lit les sessions de TOUS les
 * dossiers d'historique (il faut savoir si chacune a sa version ailleurs) : jusqu'à 6 287 `statSync` d'un bloc
 * mesurés en un passage, 2,9 s de fenêtre figée au pire, 20,8 s en 12 gels sur une semaine (gels.jsonl, 22 au
 * 27/11/2026). Les lectures passent donc par `fs/promises`, et la boucle reprend la main entre deux réponses du
 * disque. La borne garde le disque occupé sans réserver des milliers de requêtes d'un coup.
 */
// fix-ok: gels mesurés (gels-classement, 7 jours) sur les `statSync` de lireSessions/lireDossiersHistorique, appelés par le ménage des copies.
export const LECTURES_EN_VOL_DU_BALAYAGE = 16

/** `faire` sur chaque élément, jamais plus de `LECTURES_EN_VOL_DU_BALAYAGE` à la fois ; les résultats gardent l'ordre. */
async function avecLecturesBornees<T, R>(
  elements: readonly T[],
  faire: (element: T) => Promise<R>
): Promise<R[]> {
  const resultats: R[] = new Array(elements.length)
  let suivant = 0
  const lecteur = async (): Promise<void> => {
    while (suivant < elements.length) {
      const rang = suivant
      suivant += 1
      resultats[rang] = await faire(elements[rang])
    }
  }
  const lecteurs = Math.min(LECTURES_EN_VOL_DU_BALAYAGE, elements.length)
  await Promise.all(Array.from({ length: lecteurs }, lecteur))
  return resultats
}

/** Les dossiers d'historique d'une racine `projects` ; aucun si elle est absente (compte jamais utilisé). */
async function dossiersDeLaRacine(racine: string): Promise<string[]> {
  try {
    const entrees = await readdir(racine, { withFileTypes: true })
    return entrees.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}

/** Les fichiers de session au premier niveau d'un dossier d'historique ; `null` s'il ne se lit pas. */
async function fichiersDeSession(dossier: string): Promise<string[] | null> {
  try {
    const entrees = await readdir(dossier, { withFileTypes: true })
    return entrees.filter((e) => e.isFile() && e.name.endsWith(SUFFIXE_SESSION)).map((e) => e.name)
  } catch {
    return null
  }
}

/**
 * Chaque dossier d'historique des racines, avec ses sessions datées. En trois passes à plat (les dossiers, leurs
 * fichiers, leurs dates) plutôt qu'imbriquées : la borne vaut pour tout le balayage, pas par dossier.
 */
async function lireDossiersHistorique(racines: readonly string[]): Promise<DossierHistorique[]> {
  const dossiers: DossierHistorique[] = []
  for (const racine of racines) {
    for (const nom of await dossiersDeLaRacine(racine)) {
      dossiers.push({ racine, nom, sessions: [], illisible: false })
    }
  }
  const fichiers = await avecLecturesBornees(dossiers, (d) =>
    fichiersDeSession(join(d.racine, d.nom))
  )
  const aDater: Array<{ dossier: DossierHistorique; fichier: string }> = []
  dossiers.forEach((dossier, rang) => {
    const noms = fichiers[rang]
    if (noms === null) dossier.illisible = true
    else for (const fichier of noms) aDater.push({ dossier, fichier })
  })
  const dates = await avecLecturesBornees(aDater, ({ dossier, fichier }) =>
    stat(join(dossier.racine, dossier.nom, fichier)).then(
      (info) => info.mtimeMs,
      () => null
    )
  )
  aDater.forEach(({ dossier, fichier }, rang) => {
    const mtime = dates[rang]
    if (mtime === null) dossier.illisible = true
    else dossier.sessions.push({ id: fichier.slice(0, -SUFFIXE_SESSION.length), mtime })
  })
  return dossiers
}

/** Le nombre de dossiers d'historique des racines, sans lire leurs sessions : le bilan n'a besoin que du compte. */
async function compterDossiersHistorique(racines: readonly string[]): Promise<number> {
  let compte = 0
  for (const racine of racines) compte += (await dossiersDeLaRacine(racine)).length
  return compte
}

/** Tout ce qui se trouve dans les dossiers de copies : ce sont les copies présentes, qui revendiquent leur historique. */
async function copiesDesDossiers(dossiersDeCopies: readonly string[]): Promise<string[]> {
  const copies: string[] = []
  for (const dossier of dossiersDeCopies) {
    try {
      for (const nom of await readdir(dossier)) copies.push(join(dossier, nom))
    } catch {
      /* dossier de copies absent : aucune copie n'y revendique rien */
    }
  }
  return copies
}

async function existe(chemin: string): Promise<boolean> {
  try {
    await access(chemin)
    return true
  } catch {
    return false
  }
}

/**
 * Range les restes dans une corbeille DATÉE, à côté de leur `projects` (même disque : un renommage, jamais
 * une copie). Rien n'est supprimé, rien n'est écrasé : une entrée déjà là pour le même jour reste en place.
 * `mesurer` compte sans rien déplacer. `dossiersDeCopies` sont les dossiers qui portent directement les copies
 * (`worktrees/<dépôt>`, `copies-de-fil`, `retours-de-tour`) : leurs enfants sont les copies présentes.
 */
export async function rangerHistoriquesCliOrphelins(entree: {
  racines: readonly string[]
  dossiersDeCopies: readonly string[]
  jour: string
  mesurer?: boolean
  /** Ne retient que les dossiers d'historique voulus ; les autres restes ne sont ni rangés ni comptés. */
  seulement?: (nom: string) => boolean
}): Promise<BilanDuRangement> {
  const avant = await lireDossiersHistorique(entree.racines)
  // Les copies présentes se lisent APRÈS le balayage, qui rend la main : une copie rouverte pendant qu'il lisait
  // revendique encore son historique.
  const decisions = planifierRangementHistoriquesCli({
    dossiers: avant,
    copiesExistantes: await copiesDesDossiers(entree.dossiersDeCopies),
    dossiersDeCopies: entree.dossiersDeCopies
  }).filter((d) => !entree.seulement || entree.seulement(d.nom))
  const aRanger = decisions.filter((d) => d.decision === 'ranger')
  const gardes = decisions
    .filter((d) => d.decision === 'garder')
    .map((d) => ({ chemin: d.chemin, raison: d.raison ?? '' }))
  const ranges: string[] = []
  if (!entree.mesurer) {
    for (const d of aRanger) {
      const destination = join(corbeilleDe(d.racine, entree.jour), d.nom)
      if (await existe(destination)) {
        gardes.push({
          chemin: d.chemin,
          raison: 'une entrée de même nom est déjà dans la corbeille du jour : rien n’est écrasé'
        })
        continue
      }
      try {
        await mkdir(dirname(destination), { recursive: true })
        await rename(d.chemin, destination)
        ranges.push(d.chemin)
      } catch (erreur) {
        gardes.push({
          chemin: d.chemin,
          raison: `déplacement refusé : ${erreur instanceof Error ? erreur.message : String(erreur)}`
        })
      }
    }
  }
  return {
    avant: avant.length,
    aRanger: aRanger.map((d) => d.chemin),
    ranges,
    gardes,
    apres: await compterDossiersHistorique(entree.racines)
  }
}

// historique rangé sans session posée ailleurs : ramener d'abord empêche la perte de session.
/**
 * Pose sous le dossier d'avant chaque session d'une copie qu'on retire, là où le CLI la cherchera une fois la
 * copie partie. À faire AVANT de ranger l'historique de la copie. Une session qui ne peut pas être posée (identifiant
 * invalide, écriture refusée) est nommée dans `echecs` : son historique ne doit alors pas partir.
 */
export function ramenerLesSessionsDUneCopie(entree: {
  copie: string
  dossierAvant: string
  racines: readonly string[]
}): { ramenees: number; echecs: string[] } {
  const dossier = encoderCheminCli(entree.copie)
  let ramenees = 0
  const echecs: string[] = []
  for (const racine of entree.racines) {
    let noms: string[]
    try {
      noms = readdirSync(join(racine, dossier))
    } catch {
      continue // pas d'historique sous cette racine : rien à ramener
    }
    for (const nom of noms) {
      if (!nom.endsWith(SUFFIXE_SESSION)) continue
      const suivi = suivreSessionEntreDossiers({
        configDir: dirname(racine),
        depuis: entree.copie,
        vers: entree.dossierAvant,
        sessionId: nom.slice(0, -SUFFIXE_SESSION.length)
      })
      if (suivi === 'suivie') ramenees += 1
      else echecs.push(join(racine, dossier, nom))
    }
  }
  return { ramenees, echecs }
}

/**
 * Range l'historique d'UNE copie retirée (son dossier et les sous-dossiers de ses runs) dans la corbeille datée, si
 * la règle des restes le permet : chaque session a sa version ailleurs. À appeler après `ramenerLesSessionsDUneCopie`.
 * Les autres dossiers, y compris les copies voisines, ne sont ni rangés ni comptés.
 */
export function rangerHistoriqueCliDUneCopie(entree: {
  copie: string
  racines: readonly string[]
  jour: string
}): Promise<BilanDuRangement> {
  const dossier = encoderCheminCli(entree.copie)
  return rangerHistoriquesCliOrphelins({
    racines: entree.racines,
    dossiersDeCopies: [dirname(entree.copie)],
    jour: entree.jour,
    seulement: (nom) => nom === dossier || nom.startsWith(`${dossier}-`)
  })
}
