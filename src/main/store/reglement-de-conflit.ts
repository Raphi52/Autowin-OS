import { copyFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { texteReserve } from '../git/controle-de-separation'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import type { ExecutionEvidence } from '../providers/types'
import { estTestReutilisable, issueDuTestJoue } from '../verify/tests-deja-joues'
import { messageCommitAgent, refDuReglement } from './worktree-manager-outils'

/**
 * RÉGLER LE CONFLIT DANS LA COPIE, AVANT LA FIN DU TRAVAIL.
 *
 * Un travail validé dont la branche principale a changé les mêmes lignes était refusé à l'entrée :
 * il repartait alors dans une réparation entière. Ici, la branche principale est posée dans la copie
 * du travail, et l'agent qui l'a écrit reprend sa session sur les seules zones en conflit.
 *
 * L'agent ne tranche que du CONTENU. Git reste au code : la pose, les contrôles, le commit, et le
 * retour en arrière. Rien n'est cru sur parole — chaque règle se lit dans l'arbre ou dans une preuve.
 * Tout se passe dans la copie et hors de la file des entrées : le dossier partagé n'est que lu.
 */

export const FICHIERS_MAX = 10
export const ZONES_MAX = 15
const ESSAIS_MAX = 2
export const DELAI_DU_REGLEMENT_MS = 20 * 60_000
const PREUVES_MAX = 5
const RAISON_MIN = 10
const MARQUE_LIGNE_RETIREE = 'AUTOWIN_LIGNE_RETIREE:'

/** Reprend la session qui a écrit le travail. Rejette si l'appel échoue ou si le signal tombe. */
export type RepriseDuBuild = (
  consigne: string,
  signal: AbortSignal,
  /** Ce que la fiche du travail dit de cet appel ; un règlement de conflit, par défaut. */
  geste?: string
) => Promise<{ texte: string; preuves: readonly ExecutionEvidence[] }>

interface ZonesDUnFichier {
  fichier: string
  zones: { debut: number; fin: number }[]
}

interface LigneRetiree {
  fichier: string
  ligne: string
  raison: string
}

export interface ConflitRegle {
  fichiers: ZonesDUnFichier[]
  retirees: LigneRetiree[]
  preuves: readonly string[]
}

export type IssueDuReglement =
  | { etat: 'sans-conflit' }
  | { etat: 'regle'; conflit: ConflitRegle }
  /** La copie est rendue à son état d'avant ; le refus habituel suit, `motif` dit pourquoi. */
  | { etat: 'refuse'; motif: string }

export interface DemandeDeReglement {
  task?: string
  /** Les commandes qui ont prouvé le travail (`commandesDePreuve`). */
  preuves: readonly string[]
  /** Absente quand aucune session ne peut être reprise : refus habituel, sans second agent. */
  reprendre?: RepriseDuBuild
  signal?: AbortSignal
}

/** Un refus attendu, distinct d'une panne : son message est écrit pour l'utilisateur. */
export class ReglementRefuse extends Error {}

export async function git(
  args: readonly string[],
  cwd: string,
  encoding: BufferEncoding = 'utf8',
  env?: NodeJS.ProcessEnv
): Promise<string> {
  const { stdout } = await execFileHorsFil('git', ['-c', 'core.longpaths=true', ...args], {
    cwd,
    encoding,
    windowsHide: true,
    timeout: 300_000,
    maxBuffer: 256 * 1024 * 1024,
    ...(env ? { env: { ...process.env, ...env } } : {})
  })
  return stdout
}

export const gitLigne = async (args: readonly string[], cwd: string): Promise<string> =>
  (await git(args, cwd)).trim()

const listeZ = (sortie: string): string[] => sortie.split('\0').filter(Boolean)

/** Les fichiers sont comparés octet pour octet (`latin1`) : c'est ici qu'ils redeviennent lisibles. */
const lisible = (octets: string): string => Buffer.from(octets, 'latin1').toString('utf8')

const lignesDe = (contenu: string): string[] => contenu.split(/\r?\n/)
const MARQUEUR = /^(?:<{7}|>{7}|\|{7})(?: |$)/
const SEPARATEUR = /^={7}$/

interface FichierEnConflit extends ZonesDUnFichier {
  /** Les trois versions d'avant la pose : celle de départ, celle du travail, celle de la branche. */
  depart: string
  travail: string
  branche: string
}

interface Conflit {
  fichiers: FichierEnConflit[]
}

/**
 * Le conflit entre deux commits, sans rien écrire. `undefined` : la fusion passe seule. Mesuré DANS la
 * copie : les règles de fusion du dépôt (`.gitattributes`) se lisent dans le dossier où git travaille.
 */
async function conflitEntre(
  copie: string,
  travail: string,
  branche: string
): Promise<Conflit | undefined> {
  let sortie: string
  try {
    await git(['merge-tree', '--write-tree', '--no-messages', '-z', travail, branche], copie)
    return undefined
  } catch (erreur) {
    const { code, stdout } = erreur as { code?: unknown; stdout?: unknown }
    if (code !== 1 || typeof stdout !== 'string') throw erreur
    sortie = stdout
  }
  const [arbre, ...entrees] = listeZ(sortie)
  const parFichier = new Map<string, Map<string, { mode: string; oid: string }>>()
  for (const entree of entrees) {
    const lu = entree.match(/^(\d+) ([0-9a-f]+) ([123])\t([\s\S]+)$/)
    if (!lu) throw new Error('liste des conflits illisible')
    const versions = parFichier.get(lu[4]) ?? new Map()
    versions.set(lu[3], { mode: lu[1], oid: lu[2] })
    parFichier.set(lu[4], versions)
  }
  if (parFichier.size > FICHIERS_MAX) {
    throw new ReglementRefuse(
      `${parFichier.size} fichiers en conflit, plus que la limite de ${FICHIERS_MAX}`
    )
  }
  const lire = async (oid: string | undefined): Promise<string> =>
    oid ? await git(['cat-file', 'blob', oid], copie, 'latin1') : ''
  const fichiers: FichierEnConflit[] = []
  for (const [fichier, versions] of parFichier) {
    const [depart, duTravail, deLaBranche] = ['1', '2', '3'].map((rang) => versions.get(rang))
    if (!duTravail || !deLaBranche) {
      throw new ReglementRefuse(`« ${fichier} » est supprimé ou renommé d’un seul côté`)
    }
    if ([duTravail, deLaBranche].some(({ mode }) => !mode.startsWith('100'))) {
      throw new ReglementRefuse(`« ${fichier} » n’est pas un fichier ordinaire`)
    }
    const contenus = {
      depart: await lire(depart?.oid),
      travail: await lire(duTravail.oid),
      branche: await lire(deLaBranche.oid)
    }
    if (Object.values(contenus).some((contenu) => contenu.includes('\0'))) {
      throw new ReglementRefuse(`« ${fichier} » n’est pas un fichier texte`)
    }
    // Un marqueur déjà présent rendrait « il ne reste aucun marqueur » impossible à vérifier.
    if (
      [contenus.travail, contenus.branche].some((c) => lignesDe(c).some((l) => MARQUEUR.test(l)))
    ) {
      throw new ReglementRefuse(`« ${fichier} » contenait déjà des marqueurs de conflit`)
    }
    const zones = zonesDe(await git(['show', `${arbre}:${fichier}`], copie, 'latin1'))
    if (zones.length === 0) {
      throw new ReglementRefuse(`« ${fichier} » n’a pas de zone de texte à régler`)
    }
    fichiers.push({ fichier, zones, ...contenus })
  }
  const zones = fichiers.reduce((total, f) => total + f.zones.length, 0)
  if (zones > ZONES_MAX) {
    throw new ReglementRefuse(`${zones} zones en conflit, plus que la limite de ${ZONES_MAX}`)
  }
  return { fichiers }
}

function zonesDe(contenu: string): ZonesDUnFichier['zones'] {
  const zones: ZonesDUnFichier['zones'] = []
  let debut = 0
  lignesDe(contenu).forEach((ligne, index) => {
    if (/^<{7}(?: |$)/.test(ligne)) debut = index + 1
    else if (debut > 0 && /^>{7}(?: |$)/.test(ligne)) {
      zones.push({ debut, fin: index + 1 })
      debut = 0
    }
  })
  return zones
}

const enUneEspace = (commande: string): string => commande.replace(/\s+/g, ' ').trim()

/** L'issue d'une commande de preuve ; `undefined` si son code de sortie n'est pas celui du test. */
function preuveReussie(preuve: ExecutionEvidence): boolean | undefined {
  if (preuve.testsNonComptes?.length) return undefined
  if (preuve.testsLus?.length) return preuve.testsLus.every((test) => test.codeDeSortie === 0)
  const commande = preuve.command ?? ''
  if (estTestReutilisable(commande)) return issueDuTestJoue(preuve)
  // Derrière un `|`, un `;` ou un `||`, le code rendu n'est plus celui de la vérification.
  if (/[|;\n]|(?<!&)&(?!&)/.test(commande.replace(/\d?>&\d/g, ''))) return undefined
  if (typeof preuve.exitCode === 'number') return preuve.exitCode === 0
  return preuve.ok === true && preuve.status !== 'failed'
}

/**
 * Les dernières vérifications réussies du travail, sans doublon : ce que l'agent devra rejouer.
 * Une commande finie en échec n'en est pas une, même si elle avait réussi avant.
 */
export function commandesDePreuve(preuves: readonly ExecutionEvidence[]): string[] {
  const issues = new Map<string, boolean>()
  for (const preuve of preuves) {
    if (preuve.kind !== 'verification' || !preuve.command) continue
    const issue = preuveReussie(preuve)
    if (issue === undefined) continue
    const commande = preuve.command.trim()
    issues.delete(commande)
    issues.set(commande, issue)
  }
  return [...issues]
    .filter(([, reussie]) => reussie)
    .map(([commande]) => commande)
    .slice(-PREUVES_MAX)
}

/** Les commandes demandées que l'agent n'a pas rejouées avec succès APRÈS sa dernière écriture. */
function preuvesManquantes(
  attendues: readonly string[],
  recues: readonly ExecutionEvidence[]
): string[] {
  // Le bilan de fin d'étape récapitule les écritures : il n'en date aucune.
  const derniereEcriture = recues.findLastIndex(
    (p) => p.kind === 'mutation' && p.type !== 'workspace_delta'
  )
  const apres = recues.slice(derniereEcriture + 1)
  return attendues.filter((attendue) => {
    const rejouee = apres.findLast(
      (p) => p.command !== undefined && enUneEspace(p.command) === enUneEspace(attendue)
    )
    return !rejouee || preuveReussie(rejouee) !== true
  })
}

function comptes(contenu: string): Map<string, number> {
  const vus = new Map<string, number>()
  for (const brute of lignesDe(contenu)) {
    const ligne = brute.trim()
    // Une accolade ou une ligne vide n'appartient à personne : la compter refuserait tout règlement.
    if (!/[\p{L}\p{N}]/u.test(ligne)) continue
    vus.set(ligne, (vus.get(ligne) ?? 0) + 1)
  }
  return vus
}

/** Les lignes ajoutées par un des deux côtés et absentes (ou moins nombreuses) du résultat. */
function lignesPerdues(fichier: FichierEnConflit, resultat: string): string[] {
  const depart = comptes(fichier.depart)
  const travail = comptes(fichier.travail)
  const branche = comptes(fichier.branche)
  const apres = comptes(resultat)
  const attendu = (ligne: string): number => {
    const [d, t, b] = [depart, travail, branche].map((c) => c.get(ligne) ?? 0)
    // Ce qu'un côté ajoute doit rester ; ce que l'autre côté retire de l'ancien peut partir.
    return Math.max(b > d ? b + Math.min(0, t - d) : 0, t > d ? t + Math.min(0, b - d) : 0)
  }
  return [...new Set([...travail.keys(), ...branche.keys()])].filter(
    (ligne) => (apres.get(ligne) ?? 0) < attendu(ligne)
  )
}

function lignesJustifiees(texte: string): LigneRetiree[] {
  return texte.split(/\r?\n/).flatMap((ligne) => {
    const debut = ligne.indexOf(MARQUE_LIGNE_RETIREE)
    if (debut < 0) return []
    try {
      const lu = JSON.parse(
        ligne.slice(debut + MARQUE_LIGNE_RETIREE.length).replace(/`+\s*$/, '')
      ) as Partial<Record<keyof LigneRetiree, unknown>>
      const { fichier, ligne: retiree, raison } = lu
      if (typeof fichier !== 'string' || typeof retiree !== 'string' || typeof raison !== 'string')
        return []
      if (raison.trim().length < RAISON_MIN) return []
      return [{ fichier, ligne: retiree.trim(), raison: raison.trim() }]
    } catch {
      return []
    }
  })
}

function consigneDeReglement(conflit: Conflit, preuves: readonly string[]): string {
  return [
    'CONFLIT À RÉGLER. Ton travail est validé, mais la branche principale a changé les mêmes lignes pendant ce temps.',
    'L’application vient de poser la branche principale dans ta copie. Les zones en conflit sont marquées dans ces fichiers :',
    ...conflit.fichiers.map(
      ({ fichier, zones }) =>
        `- ${fichier} : ${zones.map((z) => `lignes ${z.debut} à ${z.fin}`).join(', ')}`
    ),
    '',
    'Règles, contrôlées par l’application :',
    '1. Règle ces zones, et rien d’autre : aucun autre fichier ne doit changer.',
    '2. Garde ce que les DEUX côtés ont ajouté. Entre `<<<<<<<` et `=======`, c’est ton travail ; entre `=======` et `>>>>>>>`, c’est la branche principale.',
    `3. Si une ligne ajoutée par un des deux côtés doit disparaître ou être réécrite, donne-la telle qu’elle était, avec la raison, sur une ligne de ta réponse : ${MARQUE_LIGNE_RETIREE} {"fichier":"chemin","ligne":"la ligne d’avant","raison":"pourquoi"}`,
    '4. Ne laisse aucun marqueur de conflit.',
    '5. N’utilise pas git pour écrire (ni add, ni commit, ni merge, ni checkout) : l’application s’en charge.',
    '6. Quand tout est réglé, rejoue ces vérifications, telles quelles, une par appel, sans rien modifier après :',
    ...preuves.map((commande) => `   ${commande}`)
  ].join('\n')
}

/** Rend la copie à son état d'avant et le VÉRIFIE : le prochain commit de l'app partirait sinon d'un mélange. */
export async function rendreLaCopie(copie: string, avant: string): Promise<void> {
  await git(['reset', '--hard', avant], copie)
  await git(['clean', '-fd'], copie)
  const tete = await gitLigne(['rev-parse', 'HEAD'], copie)
  if (tete !== avant || (await gitLigne(['status', '--porcelain'], copie)))
    throw new Error('la copie n’a pas pu être rendue à son état d’avant')
}

/** Après un arrêt brutal en plein règlement : la copie rouverte reprend le travail d'avant. */
export async function rendreUnReglementInterrompu(
  repo: string,
  copie: string,
  runId: string
): Promise<void> {
  const ref = refDuReglement(runId)
  const avant = await gitLigne(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], repo).catch(
    () => ''
  )
  if (!avant) return
  await rendreLaCopie(copie, avant)
  await git(['update-ref', '-d', ref], repo)
}

/** Le travail de la copie devient un commit, par les crochets du dépôt, comme en fin de travail. */
export async function enregistrerLeTravail(
  copie: string,
  runId: string,
  task?: string
): Promise<string> {
  if (await gitLigne(['status', '--porcelain'], copie)) {
    await git(['add', '-A'], copie)
    const message = messageCommitAgent(runId, task, texteReserve(copie))
    await commettre(copie, message)
  }
  return gitLigne(['rev-parse', 'HEAD'], copie)
}

export async function commettre(copie: string, message: string): Promise<void> {
  try {
    await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], copie)
  } catch (erreur) {
    const { stderr } = erreur as { stderr?: unknown }
    const cause = typeof stderr === 'string' ? stderr.replace(/\s+/g, ' ').trim() : ''
    throw new ReglementRefuse(
      `le dépôt a refusé l’enregistrement${cause ? ` : ${cause.slice(0, 400)}` : ''}`
    )
  }
}

/** Rend dès que le signal tombe, même si l'appel l'ignore : l'arrêt ne dépend pas du modèle. */
export async function jusquAuSignal<T>(appel: Promise<T>, signal: AbortSignal): Promise<T> {
  let rompre: (() => void) | undefined
  try {
    return await Promise.race([
      appel,
      new Promise<never>((_, reject) => {
        rompre = () => reject(new Error('arrêté'))
        if (signal.aborted) rompre()
        else signal.addEventListener('abort', rompre, { once: true })
      })
    ])
  } finally {
    if (rompre) signal.removeEventListener('abort', rompre)
  }
}

export async function reglerLeConflit(
  entree: DemandeDeReglement & {
    /** Le dépôt de base : seulement lu, à part deux références privées de l'app. */
    repo: string
    copie: string
    runId: string
    delaiMs?: number
  }
): Promise<IssueDuReglement> {
  const { repo, copie, runId, preuves, reprendre, signal } = entree
  if (resolve(repo) === resolve(copie)) return { etat: 'sans-conflit' }
  const teteDeLaBase = (): Promise<string> =>
    gitLigne(['rev-parse', '--verify', 'HEAD^{commit}'], repo)

  let conflit: Conflit | undefined
  let branche: string
  let avant: string
  try {
    const photo = await photographier(copie)
    branche = await teteDeLaBase()
    conflit = await conflitEntre(copie, photo, branche)
    if (!conflit) return { etat: 'sans-conflit' }
    if (!reprendre) throw new ReglementRefuse('aucune session de l’agent ne peut être reprise')
    if (preuves.length === 0)
      throw new ReglementRefuse('le travail n’a aucune vérification réussie à rejouer')
    avant = await enregistrerLeTravail(copie, runId, entree.task)
  } catch (erreur) {
    signal?.throwIfAborted()
    return { etat: 'refuse', motif: motifDe(erreur) }
  }

  const echeance = AbortSignal.timeout(entree.delaiMs ?? DELAI_DU_REGLEMENT_MS)
  const arret = signal ? AbortSignal.any([signal, echeance]) : echeance
  const enCours = refDuReglement(runId)
  const regles = new Map<string, ZonesDUnFichier>()
  const retirees: LigneRetiree[] = []
  let appelEnVol = false
  try {
    await git(['update-ref', `refs/autowin/rescue/${runId}`, avant], repo)
    await git(['update-ref', enCours, avant], repo)
    for (let essai = 1; conflit; essai += 1) {
      if (essai > ESSAIS_MAX)
        throw new ReglementRefuse(
          `la branche principale a encore changé les mêmes lignes après ${ESSAIS_MAX} règlements`
        )
      const tete = await gitLigne(['rev-parse', 'HEAD'], copie)
      await poserLaBranche(copie, branche, conflit)
      const pose = await arbreDe(copie)
      arret.throwIfAborted()
      appelEnVol = true
      const appel = reprendre(consigneDeReglement(conflit, preuves), arret).finally(() => {
        appelEnVol = false
      })
      // L'appel abandonné finit seul : sans cela, son rejet tardif ne serait lu par personne.
      appel.catch(() => undefined)
      const reponse = await jusquAuSignal(appel, arret)
      const regle = await arbreDe(copie)
      retirees.push(
        ...(await controler({ copie, conflit, tete, branche, pose, regle, preuves, reponse }))
      )
      arret.throwIfAborted()
      await git(['add', '-A'], copie)
      await commettre(copie, `agent ${runId}: conflit réglé avec la branche principale`)
      // Un crochet du dépôt peut réécrire des fichiers : ce qui entre est ce qui a été contrôlé.
      if ((await gitLigne(['rev-parse', 'HEAD^{tree}'], copie)) !== regle)
        throw new ReglementRefuse('l’enregistrement a changé le contenu contrôlé')
      for (const { fichier, zones } of conflit.fichiers) {
        const deja = regles.get(fichier)
        regles.set(fichier, { fichier, zones: [...(deja?.zones ?? []), ...zones] })
      }
      branche = await teteDeLaBase()
      conflit = await conflitEntre(copie, await gitLigne(['rev-parse', 'HEAD'], copie), branche)
    }
    arret.throwIfAborted()
    await git(['update-ref', '-d', enCours], repo)
    return { etat: 'regle', conflit: { fichiers: [...regles.values()], retirees, preuves } }
  } catch (erreur) {
    let motif = echeance.aborted ? 'le temps accordé est écoulé' : motifDe(erreur)
    try {
      await rendreLaCopie(copie, avant)
      // Un agent qui écrit encore salirait la copie rendue : la référence reste, et l'app la rendra
      // de nouveau avant tout enregistrement (`commitCopyIfDirty`).
      if (!appelEnVol) await git(['update-ref', '-d', enCours], repo)
    } catch (panne) {
      motif = `${motif} ; ${motifDe(panne)}. Le travail d’avant est gardé dans ${enCours}`
    }
    signal?.throwIfAborted()
    return { etat: 'refuse', motif }
  }
}

export function motifDe(erreur: unknown): string {
  return (erreur instanceof Error ? erreur.message : String(erreur)).trim().slice(0, 600)
}

/**
 * L'arbre des fichiers de la copie, tel que le prochain enregistrement l'écrira, sans y toucher.
 *
 * Part de l'index de la copie : depuis un index vide, git convertit les fins de ligne Windows de
 * fichiers que personne n'a modifiés, et un faux conflit apparaît.
 *
 * fix-ok: src/main/store/reglement-de-conflit.ts — deux causes mesurées de faux refus : l'index vide
 * ci-dessus, et un conflit compté hors de la copie, sans les règles de `.gitattributes`.
 */
async function arbreDe(copie: string): Promise<string> {
  const chemin = async (nom: string): Promise<string> =>
    resolve(copie, await gitLigne(['rev-parse', '--git-path', nom], copie))
  const index = await chemin(`index-reglement-${process.pid}`)
  const env = { GIT_INDEX_FILE: index }
  try {
    await copyFile(await chemin('index'), index)
    await git(['add', '-A'], copie, 'utf8', env)
    return (await git(['write-tree'], copie, 'utf8', env)).trim()
  } finally {
    await rm(index, { force: true })
    await rm(`${index}.lock`, { force: true })
  }
}

/** Le commit qu'aurait la copie si son travail était enregistré maintenant. */
async function photographier(copie: string): Promise<string> {
  const [tete, arbreDeTete] = [
    await gitLigne(['rev-parse', 'HEAD'], copie),
    await gitLigne(['rev-parse', 'HEAD^{tree}'], copie)
  ]
  const arbre = await arbreDe(copie)
  if (arbre === arbreDeTete) return tete
  return gitLigne(['commit-tree', arbre, '-p', tete, '-m', 'conflit à mesurer'], copie)
}

/** Pose la branche dans la copie, sans l'enregistrer : les zones y apparaissent marquées. */
async function poserLaBranche(copie: string, branche: string, conflit: Conflit): Promise<void> {
  let cause = ''
  const reglages = ['merge.conflictStyle=merge', 'rerere.enabled=false', 'commit.gpgsign=false']
  try {
    await git(
      [...reglages.flatMap((r) => ['-c', r]), 'merge', '--no-commit', '--no-ff', branche],
      copie
    )
  } catch (erreur) {
    // Le code 1 est le conflit attendu ; la liste ci-dessous dit si c'est bien celui qui a été mesuré.
    const { code, stderr } = erreur as { code?: unknown; stderr?: unknown }
    if (code !== 1) throw erreur
    cause = typeof stderr === 'string' ? stderr.replace(/\s+/g, ' ').trim() : ''
  }
  const poses = listeZ(await git(['diff', '--name-only', '--diff-filter=U', '-z'], copie))
  const attendus = conflit.fichiers.map((f) => f.fichier)
  if (poses.length !== attendus.length || attendus.some((f) => !poses.includes(f)))
    throw new Error(
      `la branche principale n’a pas pu être posée dans la copie (${cause || `git annonce ${poses.length} fichier(s) en conflit au lieu de ${attendus.length}`})`
    )
}

/** Les règles du règlement, lues dans l'arbre et dans les preuves. Rend les disparitions justifiées. */
async function controler(e: {
  copie: string
  conflit: Conflit
  tete: string
  branche: string
  pose: string
  regle: string
  preuves: readonly string[]
  reponse: { texte: string; preuves: readonly ExecutionEvidence[] }
}): Promise<LigneRetiree[]> {
  const { copie, conflit, pose, regle } = e
  const fusion = await gitLigne(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], copie).catch(
    () => ''
  )
  if ((await gitLigne(['rev-parse', 'HEAD'], copie)) !== e.tete || fusion !== e.branche)
    throw new ReglementRefuse('l’agent a touché à git au lieu de régler le seul contenu')
  const changes = listeZ(
    await git(['diff-tree', '-r', '-z', '--name-only', '--no-renames', pose, regle], copie)
  )
  const horsConflit = changes.filter((f) => !conflit.fichiers.some(({ fichier }) => fichier === f))
  if (horsConflit.length > 0)
    throw new ReglementRefuse(
      `l’agent a changé un fichier hors du conflit : ${horsConflit.slice(0, 5).join(', ')}`
    )
  const justifiees = lignesJustifiees(e.reponse.texte)
  const retirees: LigneRetiree[] = []
  for (const fichier of conflit.fichiers) {
    const present = listeZ(
      await git(['ls-tree', '-z', '--name-only', regle, '--', fichier.fichier], copie)
    )
    if (present.length === 0) throw new ReglementRefuse(`l’agent a supprimé « ${fichier.fichier} »`)
    const resultat = await git(['show', `${regle}:${fichier.fichier}`], copie, 'latin1')
    const lignes = lignesDe(resultat)
    const separateurs = (contenu: string): number =>
      lignesDe(contenu).filter((l) => SEPARATEUR.test(l)).length
    if (
      lignes.some((l) => MARQUEUR.test(l)) ||
      separateurs(resultat) > Math.max(separateurs(fichier.travail), separateurs(fichier.branche))
    )
      throw new ReglementRefuse(`un marqueur de conflit reste dans « ${fichier.fichier} »`)
    for (const perdue of lignesPerdues(fichier, resultat).map(lisible)) {
      const justifiee = justifiees.find((j) => j.fichier === fichier.fichier && j.ligne === perdue)
      if (!justifiee)
        throw new ReglementRefuse(
          `une ligne ajoutée a disparu de « ${fichier.fichier} » sans raison écrite : ${perdue.slice(0, 160)}`
        )
      retirees.push(justifiee)
    }
  }
  const manquantes = preuvesManquantes(e.preuves, e.reponse.preuves)
  if (manquantes.length > 0)
    throw new ReglementRefuse(
      `vérification non rejouée avec succès après le règlement : ${manquantes.join(' ; ').slice(0, 300)}`
    )
  return retirees
}

/**
 * Ce que le chef du plan lit. Une seule ligne, courte : son message est coupé par le DÉBUT, et ce sont
 * les fichiers et les zones qui disparaîtraient les premiers sous une liste de lignes retirées.
 */
export function phraseDuConflitRegle({ fichiers, retirees }: ConflitRegle): string {
  const zones = fichiers.reduce((total, f) => total + f.zones.length, 0)
  const liste = fichiers.map(
    (f) => `\`${f.fichier}\` (${f.zones.map((z) => `lignes ${z.debut} à ${z.fin}`).join(', ')})`
  )
  const suite =
    retirees.length > 0
      ? ` ${retirees.length} ligne(s) retirée(s) ou réécrite(s), raisons dans la fiche du travail.`
      : ''
  return `Conflit réglé par l’agent : ${fichiers.length} fichier(s), ${zones} zone(s) — ${liste.join(' ; ')}.${suite}`
}

/** Ce que la fiche du travail garde : la même phrase, et chaque ligne retirée avec sa raison. */
export function detailDuConflitRegle(conflit: ConflitRegle): string {
  const lignes = conflit.retirees.map(
    ({ fichier, ligne, raison }) =>
      `\`${ligne.replaceAll('`', '’')}\` dans \`${fichier}\` : ${raison.replace(/\s+/g, ' ')}`
  )
  return [phraseDuConflitRegle(conflit), ...lignes].join(' ; ')
}
