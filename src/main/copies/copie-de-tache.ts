/**
 * LA PRIMITIVE DES COPIES DE TÂCHE : quatre gestes sur une copie git d'un dépôt, pour un fil ou un run.
 *
 *  - `ouvrirLaCopieDeTache` : une copie détachée à la photo du dépôt, rangée sous la racine unique
 *    (`copies-de-taches\<tâche>`), avec sa base posée.
 *  - `entrerLeTravailDeLaCopie` : ce que la copie a changé depuis sa base entre dans la branche par une
 *    fusion à trois voies. Refus, copie gardée, si un fichier visé est modifié et non commité dans le
 *    dossier partagé (sauf s'il porte déjà ce qui entre, ou le brouillon intact que le tour y avait laissé avant
 *    sa copie), si la fusion a un conflit, ou si le contrôle des noms d'entreprise refuse ce qui
 *    entrerait. Ces refus arrivent avant que la branche avance : rien n'est alors écrit. Seule une base qui ne
 *    suit pas l'avance laisse le travail dans la branche, et le refus le dit.
 *  - `retirerLaCopieDeTache` : la copie part seulement si elle ne porte aucun écart et qu'aucune tâche ne
 *    l'utilise. Elle est d'abord renommée `a-supprimer__<tâche>`, puis supprimée.
 *  - `reprendreLesSuppressionsCoupees` : finit ce qu'un retrait ou une création interrompus ont laissé sur le
 *    disque.
 *
 * La primitive ne pousse jamais rien vers un distant : aucun de ses gestes ne l'atteint. Chaque geste exige
 * `sansDistant: true` pour que l'appelant le dise à chaque appel, au lieu de le supposer.
 *
 * Les fonctions reprises (photo, base, porte, ménage, retrait) restent en service à leur place : ce module
 * ne les remplace pas encore, et ne les modifie pas.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { raisonDeLErreur as message } from '../../shared/raison-de-l-erreur'
import type { AttributionDesBrouillons } from '../activity/gestes-en-direct'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import {
  avancerLaBaseDuFil,
  estUnePhoto,
  fichiersNonFusionnes,
  LONGUEUR_MAX_CHEMIN_DE_COPIE,
  lireLaBaseDuFil,
  ouvrirCopieDeLaPhoto,
  photographierLeCode,
  refDeBaseDuFil,
  SUJET_DE_BASE_REPRISE,
  type PhotoDuCode
} from '../git/photo-du-code'
import { controleDeSeparation, type ResultatDeSeparation } from '../git/controle-de-separation'
import { recalerLaBaseSurLaCopie } from '../git/copie-du-fil-a-jour'
import type { EntreeEnGroupe, TravailPose } from '../git/entree-groupee'
import { cleDuProjet, entreesParProjet, FileParCle } from '../git/file-par-projet'
import { arbreDeLaCopie } from '../orchestration/garder-un-essai'
import { defaultGitRunner, type GitRunner, parsePorcelainPaths } from '../runs/run-autoclose'
import {
  delierLesDependances,
  lierLesDependances,
  type LiaisonDependances
} from '../store/dependances-copie-agent'
import { seuleDocumentationNonTestee } from '../verify/documentation-non-testee'
import { dossierDeCopieDeTache, racineDesCopiesDeTaches } from './chemins-de-copies'

/** Le préfixe d'une copie décrochée : un retrait interrompu la reprend au passage suivant. */
export const PREFIXE_A_SUPPRIMER = 'a-supprimer__'

/**
 * La fiche d'une création en cours : un fichier posé juste avant `git worktree add`, retiré dès que la copie est
 * entière. Une copie qui porte encore sa fiche est une création coupée : elle n'a jamais été rendue à une tâche,
 * donc elle se défait avant qu'une autre la refasse. Un ancien dossier de ce nom, d'avant la fiche, se défait de
 * la même façon.
 */
export const PREFIXE_EN_CREATION = 'en-creation__'

/**
 * La fiche d'une entrée refusée parce qu'un fichier visé était modifié dans le dossier partagé. La passe horaire du
 * ménage ne refait QUE cette entrée-là, dès que le fil ne tourne plus : un travail jamais refusé n'entre pas tout seul.
 * La fiche s'efface quand l'entrée passe, quand la copie n'a plus rien à faire entrer, quand elle part, et quand une
 * copie neuve s'ouvre.
 */
export const PREFIXE_ENTREE_EN_ATTENTE = 'entree-en-attente__'

/**
 * La fiche d'un envoi de fin de tour engagé : posée avant qu'il attende son rang, retirée quand il a rendu son issue.
 * La file des envois vit en mémoire et peut durer plus d'une demi-heure ; quitter l'app la vide. Sans fiche, le
 * travail restait dans sa copie sans un mot, puisque la passe horaire ne refait que les entrées refusées.
 * Elle porte le tour dont elle envoie le travail.
 */
export const PREFIXE_ENVOI_ENGAGE = 'envoi-engage__'

/**
 * La photo d'une ouverture attend son résultat : rien ne part sans la copie. Un budget de tour (5 s)
 * la ferait échouer sur une machine chargée, avec un message qui accuserait le dépôt.
 */
const DELAI_PHOTO_MS = 30_000

/**
 * Au-delà de ce délai, un appel git est tenu pour muet : le geste refuse au lieu de tenir la file de la racine.
 * Créer une copie sur un grand dépôt peut légitimement prendre plusieurs dizaines de secondes.
 */
const DELAI_PAR_APPEL_GIT_MS = 120_000

/** L'auteur des commits de la primitive : jamais l'identité de l'utilisateur, qui n'a rien commité. */
const AUTEUR = {
  GIT_AUTHOR_NAME: 'Autowin',
  GIT_AUTHOR_EMAIL: 'autowin@localhost',
  GIT_COMMITTER_NAME: 'Autowin',
  GIT_COMMITTER_EMAIL: 'autowin@localhost'
}

/**
 * Les gestes d'une même racine passent un à un : deux appels sur une même tâche ne se marchent pas dessus. Sinon
 * la seconde trouverait la base ou la copie de la première à moitié posées. Un geste y dure quelques secondes :
 * tant qu'il tient la file, aucun fil ne peut ouvrir sa copie, donc rien écrire.
 */
const gestesParRacine = new FileParCle()

function enFile<T>(dossierDeDonnees: string, geste: () => Promise<T>): Promise<T> {
  return gestesParRacine.passer([racineDesCopiesDeTaches(dossierDeDonnees)], geste)
}

/** Ce que chaque geste reçoit : le dépôt partagé, la tâche, et la déclaration qu'il ne pousse rien. */
export interface EntreeDeCopie {
  /** Le dossier de données de l'app : la racine unique des copies y vit. */
  dossierDeDonnees: string
  /** Le dépôt partagé dont la copie est tirée, par sa racine. */
  depot: string
  /** L'identifiant de la tâche (fil ou run) : il nomme la copie et sa base. */
  tache: string
  /** Déclaration explicite : la primitive ne pousse jamais rien vers un distant. */
  sansDistant: true
  /** Le délai accordé à chaque appel git ; au-delà, le geste refuse. Par défaut, 120 s. */
  delaiGitMs?: number
  runGit?: GitRunner
}

export type MotifDeRefusCopie =
  | 'identifiant-invalide'
  | 'chemin-trop-long'
  | 'dossier-occupe'
  | 'copie-absente'
  | 'pas-la-copie'
  | 'base-absente'
  | 'enregistrement-absent'
  | 'creation-coupee'
  | 'photo-impossible'
  | 'modifie-non-commite'
  | 'conflit'
  | 'separation'
  | 'ecart'
  /** La copie n'est plus celle que les contrôles ont jugée : l'appelant sait si un tour plus récent la reprend. */
  | 'copie-changee'
  | 'utilisee'
  | 'suppression-en-cours'
  | 'echec'

/**
 * Une copie reprise se rend telle quelle, son lien de dépendances vérifié à chaque ouverture : posé s'il manque,
 * laissé s'il est là. Une copie qu'on ouvre se lie au dépôt, et le dit.
 */
export type OuvertureDeCopie =
  | {
      ok: true
      chemin: string
      base: string
      deja: false
      dependances: LiaisonDependances
      /** Les fichiers que le tour avait déjà écrits dans le dossier partagé, repris comme travail de la copie. */
      repris?: string[]
      /** Changés pendant le tour sans qu'on sache par quel fil : laissés dans le dossier partagé, jamais repris. */
      sansAuteur?: string[]
    }
  | { ok: true; chemin: string; base: string; deja: true; dependances: LiaisonDependances }
  | { ok: false; motif: MotifDeRefusCopie; raison: string }

export type ResultatEntree =
  | {
      ok: true
      etat: 'entree'
      commit: string
      base: string
      fichiers: string[]
      /** Un profil d'entreprise mal formé : l'entrée passe, et l'appelant doit le voir (comme `garder`). */
      avertissement?: string
    }
  | { ok: true; etat: 'rien-a-entrer'; base: string }
  | {
      ok: false
      motif: MotifDeRefusCopie
      raison: string
      fichiers?: string[]
      /** Avec un conflit : les fichiers visés qui bloqueront aussi, non commités dans le dossier partagé. */
      nonCommites?: string[]
    }

export type ResultatRetrait =
  | { ok: true; etat: 'retiree' | 'deja-absente' }
  | { ok: false; motif: MotifDeRefusCopie; raison: string; fichiers?: string[] }

export interface BilanDeReprise {
  reprises: string[]
  echecs: Array<{ chemin: string; raison: string }>
}

/**
 * OUVRIR : la base de la tâche posée à la photo du dépôt, puis la copie détachée à cette même photo. La base
 * passe d'abord : une ouverture coupée entre les deux ne laisse qu'une base sans copie, que l'ouverture suivante
 * avance à sa photo. L'ordre inverse laisserait une copie sans base, que rien ne répare.
 *
 * Une copie déjà ouverte se rend telle quelle, à une condition : le dépôt la reconnaît comme sa copie. Une copie
 * qu'il ne reconnaît pas répond encore aux commandes git, mais le refus la nomme au lieu de la rendre ouverte.
 * Une création coupée (fiche `en-creation__<tâche>` encore là) se défait avant : elle n'a jamais été rendue.
 * Un dossier qui occupe la place sans être la copie de cette tâche n'est jamais écrit par-dessus : il peut porter
 * du travail. La photo prend le dépôt tel quel, travail non commité des autres compris ; la base n'avance donc que
 * sur ce que la copie a changé depuis. Ouverte en plein tour (`enPleinTour`), la base laisse de côté ce que le tour
 * a déjà écrit dans le dossier partagé : la copie le reprend, et il entre avec elle (`departSansLeTravailDuTour`).
 */
export function ouvrirLaCopieDeTache(
  entree: EntreeDeCopie & OuvertureEnPleinTour
): Promise<OuvertureDeCopie> {
  return enFile(entree.dossierDeDonnees, () =>
    ouvrirSansFile(entree).catch((erreur: unknown) => echecDeGit(erreur))
  )
}

/**
 * LA COPIE DE CETTE TÂCHE, SI ELLE EST DÉJÀ LÀ : jamais créée ici. Les contrôles sont ceux d'une
 * réouverture (reconnue par le dépôt, base posée) ; au moindre doute, `null`.
 */
export function retrouverLaCopieDeTache(entree: EntreeDeCopie): Promise<string | null> {
  const copie = emplacementDeLaCopie(entree.dossierDeDonnees, entree.tache)
  const enPlace = (): boolean =>
    copie !== null &&
    existsSync(copie) &&
    !existsSync(ficheDeCreation(entree.dossierDeDonnees, entree.tache))
  if (!enPlace()) return Promise.resolve(null)
  return enFile(entree.dossierDeDonnees, async () => {
    if (!enPlace()) return null
    const trouvee = await ouvrirSansFile(entree)
    return trouvee.ok ? trouvee.chemin : null
  }).catch(() => null)
}

async function ouvrirSansFile(
  entree: EntreeDeCopie & OuvertureEnPleinTour
): Promise<OuvertureDeCopie> {
  const copie = emplacementDeLaCopie(entree.dossierDeDonnees, entree.tache)
  if (!copie)
    return refus(
      'identifiant-invalide',
      `« ${entree.tache} » ne peut pas nommer une copie ni sa base : aucune copie n’a été ouverte.`
    )
  if (copie.length > LONGUEUR_MAX_CHEMIN_DE_COPIE)
    return refus(
      'chemin-trop-long',
      `Le dossier de la copie ferait ${copie.length} caractères : git pour Windows en accepte ${LONGUEUR_MAX_CHEMIN_DE_COPIE} au plus. Aucune copie n’a été ouverte.`
    )
  const git = await gitDeLaPrimitive(entree)

  // Une création coupée n'a jamais été rendue : sa copie et sa fiche se défont avant d'en refaire une.
  const fiche = ficheDeCreation(entree.dossierDeDonnees, entree.tache)
  if (existsSync(fiche)) {
    const defait = await defaireUneCreationCoupee(
      racineDesCopiesDeTaches(entree.dossierDeDonnees),
      `${PREFIXE_EN_CREATION}${entree.tache}`,
      entree.depot,
      git
    )
    if (!defait.ok)
      return refus(
        'echec',
        `Une création précédente de cette copie est restée coupée : ${defait.raison}`
      )
  }

  if (existsSync(copie) || estUnLien(copie)) {
    const pasLaCopie = await raisonSiPasLaCopie(copie, git)
    if (pasLaCopie)
      return refus(
        'dossier-occupe',
        `Le dossier ${copie} existe déjà sans être la copie de cette tâche : rien n’a été écrit par-dessus.`
      )
    const base = await lireLaBaseDuFil({
      dossier: copie,
      conversationId: entree.tache,
      runGit: git
    })
    // La copie est bien la sienne, sans base : une ouverture interrompue entre la copie et sa base, ou une
    // base supprimée. Rien n'est posé à la main : une base sur une copie dont l'historique est inconnu
    // pourrait cacher du travail.
    if (!base)
      return refus(
        'base-absente',
        `La copie ${copie} existe, mais sa base de tâche manque. Rien n’a été réparé ni écrit.`
      )
    if (!(await copieReconnueParLeDepot(copie, entree.depot, git)))
      return refus(
        'enregistrement-absent',
        `La copie ${copie} existe, mais le dépôt ne la reconnaît pas comme sa copie. Rien n’a été réparé ni écrit. ${commandeDeReparation(entree.depot, copie)}`
      )
    // Le lien repasse à chaque ouverture : laissé s'il est là, posé s'il manque.
    const dependances = lierLesDependances(entree.depot, copie)
    return { ok: true, chemin: copie, base, deja: true, dependances }
  }

  // Pendant une fusion, le dossier partagé porte des marqueurs de conflit : une copie ouverte maintenant
  // hériterait d'un fichier cassé. Le refus nomme les fichiers, avant toute écriture.
  const nonFusionnes = await fichiersNonFusionnes(entree.depot, git)
  if (nonFusionnes.length > 0)
    return refus(
      'conflit',
      `Le dossier partagé est en pleine fusion : ${liste(nonFusionnes)} en conflit. Aucune copie n’a été ouverte ; elle s’ouvrira quand la fusion sera finie.`,
      nonFusionnes
    )
  const photo: Pick<PhotoDuCode, 'sha' | 'tete'> | null = entree.depart
    ? { sha: entree.depart }
    : await photographierLeCode({
        dossier: entree.depot,
        conversationId: entree.tache,
        quand: entree.quand ?? Date.now(),
        runGit: git,
        delaiMaxMs: DELAI_PHOTO_MS
      })
  if (!photo)
    return refus(
      'photo-impossible',
      'Impossible de photographier le dépôt : il n’est pas un dépôt git, ou la photo n’a pas pu être prise à temps. Aucune copie n’a été ouverte.'
    )
  let depart: DepartDeLaCopie
  try {
    depart = await departSansLeTravailDuTour(entree, photo, git)
  } catch (erreur) {
    return refus(
      'echec',
      `Ce que le tour a déjà écrit dans le dossier partagé n’a pas pu être repris : ${message(erreur)}. Aucune copie n’a été ouverte.`
    )
  }
  // La base d'abord, à la photo ; la copie en sort ensuite, à cette même photo. Une base déjà là (copie
  // précédente retirée) avance jusqu'ici : sinon le prochain passage republierait ce que la copie précédente a
  // déjà fait entrer. Une pose de base interrompue ne laisse jamais de copie sans base.
  const lue = await lireLaBaseDuFil({
    dossier: entree.depot,
    conversationId: entree.tache,
    runGit: git
  })
  const posee = await avancerLaBaseDuFil({
    dossier: entree.depot,
    conversationId: entree.tache,
    depuis: lue,
    vers: depart.base,
    runGit: git
  })
  if (!posee.ok)
    return refus(
      'echec',
      `La base de la tâche n’a pas été posée : ${posee.raison}. Aucune copie n’a été ouverte.`
    )

  // fix-ok: limite de chemin git — la copie se pose sous son nom final, pour ne pas allonger son chemin. La fiche
  // `en-creation__<tâche>` dit seule qu'elle est en cours : une copie à moitié remplie n'est jamais rendue ni entrée.
  try {
    mkdirSync(racineDesCopiesDeTaches(entree.dossierDeDonnees), { recursive: true })
    writeFileSync(fiche, '')
    // Une copie neuve ne doit pas hériter d'une entrée refusée ou coupée d'une copie disparue.
    effacerLaFicheEntreeEnAttente(entree.dossierDeDonnees, entree.tache)
    oublierLEnvoiEngage(entree.dossierDeDonnees, entree.tache)
    await ouvrirCopieDeLaPhoto({
      dossier: entree.depot,
      sha: photo.sha,
      destination: copie,
      runGit: git
    })
  } catch (erreur) {
    return refus(
      'echec',
      `La copie n’a pas pu être ouverte : ${message(erreur)}. Sa base est posée à la photo : l’ouverture suivante la refait.`
    )
  }
  try {
    unlinkSync(fiche)
  } catch (erreur) {
    return refus(
      'echec',
      `La copie est entière, mais sa fiche de création n’a pas pu être retirée : ${message(erreur)}. Elle n’est pas rendue ouverte ; l’ouverture suivante la refait.`
    )
  }

  // Sans ce lien, la copie ne peut lancer aucun test. Un lien raté n'annule pas la copie : il est rendu pour que
  // l'appelant le dise.
  const dependances = lierLesDependances(entree.depot, copie)
  return {
    ok: true,
    chemin: copie,
    base: posee.sha,
    deja: false,
    dependances,
    ...(depart.repris.length ? { repris: depart.repris } : {}),
    ...(depart.sansAuteur.length ? { sansAuteur: depart.sansAuteur } : {})
  }
}

/**
 * Ce que l'app sait du tour qui ouvre sa copie en route. Ce qu'il a écrit avant elle dans le dossier partagé (un
 * script lancé du terminal, que le contrôle ne voit pas d'avance) est son travail : la copie le reprend.
 */
export interface DebutDuTour {
  /** Les chemins (relatifs au dépôt) déjà modifiés ou non suivis dans le dossier partagé au DÉBUT du tour. */
  salesAuDebut: readonly string[]
  /** Parmi les fichiers changés depuis, ceux que CE fil a écrits : d'autres fils écrivent en même temps. */
  attribuer: (chemins: readonly string[]) => Promise<AttributionDesBrouillons>
}

interface OuvertureEnPleinTour {
  quand?: number
  /** Absent : la copie s'ouvre avant toute écriture du tour, rien n'est repris. */
  enPleinTour?: DebutDuTour
  /** Le commit dont part un lot en avance sur son prérequis, au lieu de la photo du dépôt. */
  depart?: string
}

interface DepartDeLaCopie {
  /** Le commit où poser la base. */
  base: string
  repris: string[]
  sansAuteur: string[]
}

/** Un fichier qui diffère entre deux arbres : son blob de chaque côté, `null` du côté où il est absent. */
interface Changement {
  chemin: string
  modeAvant: string
  avant: string | null
  apres: string | null
}

/** Lit `diff-tree -r -z` : `:mode mode blob blob état`, puis le chemin, chacun suivi d'un NUL. */
function changementsDeDiffTree(sortie: string): Changement[] {
  const morceaux = sortie.split('\0')
  const changements: Changement[] = []
  for (let i = 0; i + 1 < morceaux.length; i += 2) {
    const [modeAvant, modeApres, avant, apres] = morceaux[i].replace(/^:/u, '').split(' ')
    const chemin = morceaux[i + 1]
    if (!chemin || !modeAvant || !modeApres || !avant || !apres) continue
    changements.push({
      chemin,
      modeAvant,
      avant: /^0+$/u.test(modeAvant) ? null : avant,
      apres: /^0+$/u.test(modeApres) ? null : apres
    })
  }
  return changements
}

/**
 * La ligne du message de la base qui note, par chemin, le blob du brouillon que le tour a laissé dans le dossier
 * partagé (`null` : il l'y avait supprimé).
 */
const CLE_DES_BROUILLONS = 'Brouillons-du-dossier-partage:'

/** Assez peu de chemins par appel pour rester sous la limite d'une ligne de commande Windows. */
function parPaquets<T>(elements: readonly T[], taille = 100): T[][] {
  const paquets: T[][] = []
  for (let i = 0; i < elements.length; i += taille) paquets.push(elements.slice(i, i + taille))
  return paquets
}

/**
 * LE POINT DE DÉPART D'UNE COPIE OUVERTE EN PLEIN TOUR. La photo prend le dossier partagé tel quel : ce que le tour y
 * avait écrit avant sa copie entrait dans la base, donc jamais dans la branche, et restait non commité sans que rien
 * le dise, pendant que le reste du travail entrait. La base reçoit donc la photo SANS ces fichiers — leur version du dernier commit —,
 * et la copie les garde : ils deviennent son travail. Seuls comptent les fichiers non commités dans la photo qui ne
 * l'étaient pas au début du tour ET que ce fil a écrits (`attribuer`) : le travail non commité d'un autre, déjà là ou
 * écrit pendant ce tour, reste hors du passage. Repris, il entrait sous le nom de ce fil, ou bloquait son entrée.
 * Le message de la base note le blob de chaque brouillon laissé dans le dossier partagé : l'entrée le remplace s'il
 * n'a pas bougé depuis (`brouillonsDuTourARemplacer`).
 */
async function departSansLeTravailDuTour(
  entree: { depot: string; tache: string; enPleinTour?: DebutDuTour },
  photo: Pick<PhotoDuCode, 'sha' | 'tete'>,
  git: GitRunner
): Promise<DepartDeLaCopie> {
  const { enPleinTour } = entree
  const sansReprise: DepartDeLaCopie = { base: photo.sha, repris: [], sansAuteur: [] }
  if (!enPleinTour || !photo.tete || photo.tete === photo.sha) return sansReprise
  const dejaSales = new Set(enPleinTour.salesAuDebut.map((chemin) => chemin.replaceAll('\\', '/')))
  const depuisLeDebut = changementsDeDiffTree(
    await git(['diff-tree', '-r', '-z', '--no-renames', photo.tete, photo.sha], entree.depot)
  ).filter((changement) => !dejaSales.has(changement.chemin))
  if (depuisLeDebut.length === 0) return sansReprise
  const { duFil, douteux: sansAuteur } = await enPleinTour.attribuer(
    depuisLeDebut.map((changement) => changement.chemin)
  )
  const siens = new Set(duFil)
  const repris = depuisLeDebut.filter((changement) => siens.has(changement.chemin))
  if (repris.length === 0) return { ...sansReprise, sansAuteur }

  const temporaire = mkdtempSync(join(tmpdir(), 'autowin-base-'))
  try {
    const env = { ...AUTEUR, GIT_INDEX_FILE: join(temporaire, 'index') }
    await git(['read-tree', photo.sha], entree.depot, { env })
    for (const paquet of parPaquets(repris.filter((c) => c.avant !== null)))
      await git(
        [
          'update-index',
          '--add',
          ...paquet.flatMap((c) => ['--cacheinfo', `${c.modeAvant},${c.avant},${c.chemin}`])
        ],
        entree.depot,
        { env }
      )
    for (const paquet of parPaquets(repris.filter((c) => c.avant === null)))
      await git(
        ['update-index', '--force-remove', '--', ...paquet.map((c) => c.chemin)],
        entree.depot,
        { env }
      )
    const arbre = (await git(['write-tree'], entree.depot, { env })).trim()
    const brouillons = Object.fromEntries(repris.map((c) => [c.chemin, c.apres]))
    // Le message passe par un fichier : la note des brouillons grandit avec leur nombre, et en argument elle
    // dépasse la limite de la ligne de commande Windows dès quelques centaines de fichiers (ENAMETOOLONG).
    const fichierDuMessage = join(temporaire, 'message')
    writeFileSync(
      fichierDuMessage,
      `${SUJET_DE_BASE_REPRISE}${entree.tache} : son travail écrit dans le dossier partagé avant sa copie en est retiré, pour entrer avec elle\n\n${CLE_DES_BROUILLONS} ${JSON.stringify(brouillons)}\n`,
      'utf8'
    )
    const base = (
      await git(
        [
          '-c',
          'commit.gpgsign=false',
          'commit-tree',
          arbre,
          '-p',
          photo.tete,
          '-F',
          fichierDuMessage
        ],
        entree.depot,
        { env: AUTEUR }
      )
    ).trim()
    return { base, repris: repris.map((changement) => changement.chemin), sansAuteur }
  } finally {
    await supprimerArbreAsync(temporaire)
  }
}

/**
 * ENTRER : ce que la copie a changé depuis sa base entre dans la branche du dépôt, par une fusion à trois
 * voies calculée à blanc (`merge-tree`) puis appliquée en avance rapide seulement. La base avance ensuite
 * jusqu'au travail entré, si bien qu'un second passage sans changement n'ajoute rien.
 *
 * Le dossier partagé n'est touché qu'à la fin, et seulement sur les fichiers visés, qui ont été vérifiés
 * non modifiés. Un refus avant l'avance de la branche laisse la branche, le dossier partagé et la copie tels
 * qu'ils étaient. Après cette avance, le seul refus possible est une base qui ne suit pas : le travail est
 * alors dans la branche, le refus le dit, et une nouvelle entrée ne l'ajoute pas une seconde fois.
 */
/** Le titre d'un passage : un texte fixe, ou une fonction qui le tire des fichiers entrés. */
type MessageDePassage = string | ((fichiers: readonly string[]) => string)

/**
 * Le contrôle reçoit exactement la fusion calculée, avant toute écriture dans la branche. `dejaVert` : ses tests
 * sont acquis (contrôle du groupe, ou branche qui n'a reçu depuis que de la documentation non testée) ; restent
 * à dire les refus qui ne dépendent pas d'eux.
 */
export type ControleDeFusion = (
  arbre: string,
  fichiers: string[],
  source: string,
  dejaVert?: boolean
) => Promise<string | undefined>

type Passage = EntreeDeCopie & {
  messageDuCommit?: MessageDePassage
  controler?: ControleDeFusion
  reprise?: boolean
  /**
   * Faire entrer CET arbre, tiré de cette base, au lieu de tout ce que la copie porte : l'état d'une demande finie
   * quand la suivante est refusée. La copie n'est ni jugée ni touchée, et garde le reste.
   */
  travail?: { arbre: string; base: string }
}

/** La fusion calculée sur la tête `teteDuDepot`, et ce que son entrée devra encore trouver tel quel. */
interface FusionPrete {
  git: GitRunner
  copie: string
  base: string
  ecart: EcartDeLaCopie
  teteDuDepot: string
  passage: string
  arbreFusionne: string
  messageDuCommit: string
  salesVises: string[]
  dejaIdentiques: string[]
  brouillons: string[]
  avertissement?: string
}

/**
 * Les contrôles durent des minutes : ils se font HORS de la file des copies, entre un calcul et une entrée qui
 * la tiennent quelques secondes chacun. Tout ce qui a pu bouger entre les deux est relu avant d'écrire.
 */
export async function entrerLeTravailDeLaCopie(entree: Passage): Promise<ResultatEntree> {
  const cle = cleDuProjet(entree.depot)
  let acquis: VertAcquis | undefined
  if (
    entree.controler &&
    !entree.reprise &&
    !entree.travail &&
    entreesParProjet.seJugeAvantLaFile(cle, entree.tache)
  ) {
    const juge = await jugerAvantLaFile(entree).catch((erreur: unknown) => echecDeGit(erreur))
    if ('ok' in juge) return tenirLaFicheEntreeEnAttente(entree, juge)
    acquis = juge
  }
  return entreesParProjet.entrer(cle, {
    entrerSeul: () =>
      entrerAvecSesControles(entree, acquis)
        .catch((erreur: unknown) => echecDeGit(erreur))
        .then((resultat) =>
          // La fiche porte sur toute la copie : l'entrée d'une partie ne la solde pas.
          entree.travail ? resultat : tenirLaFicheEntreeEnAttente(entree, resultat)
        ),
    // Une reprise compare la copie à sa fiche d'attente, et une entrée sans contrôle n'a rien à partager.
    // Un fil hors plan perdrait dans un groupe son vert déjà acquis ; des lots y gagnent un seul contrôle.
    ...(entree.controler &&
    !entree.reprise &&
    !entree.travail &&
    (!acquis || entreesParProjet.estUnLot(entree.tache))
      ? { groupe: { ...entreeEnGroupe(entree), arbreVert: acquis?.fusion?.arbreFusionne } }
      : {})
  })
}

/** Ce que la fusion a de jugé vert dans ce passage, et combien de contrôles il a coûté. */
interface VertAcquis {
  fusion?: FusionPrete
  controles: number
}

/**
 * Le contrôle joué sans tenir la file du projet. Rouge, le travail ne la prend jamais ; vert, il n'est rejoué à son
 * tour que si la branche a reçu autre chose que de la documentation. Ce premier contrôle ne compte pas parmi ceux
 * faits dans la file : la branche a normalement avancé depuis.
 */
async function jugerAvantLaFile(entree: Passage): Promise<ResultatEntree | VertAcquis> {
  const fusion = await enFile(entree.dossierDeDonnees, () => preparerLaFusion(entree, false))
  if ('ok' in fusion) return fusion
  const { fichiers, arbreCopie } = fusion.ecart
  const blocage = await entree.controler?.(fusion.arbreFusionne, fichiers, arbreCopie, false)
  return blocage ? refus('echec', blocage) : { fusion, controles: 0 }
}

/** La branche qui avance pendant les contrôles les fait rejouer une fois, jamais deux. */
async function entrerAvecSesControles(
  entree: Passage,
  acquis?: VertAcquis
): Promise<ResultatEntree> {
  const prete = await enFile(entree.dossierDeDonnees, () =>
    preparerLaFusion(entree, acquis !== undefined)
  )
  if ('ok' in prete) return prete
  const { arbreFusionne, ecart } = prete
  const dejaVert = acquis?.fusion ? await leVertVautEncore(entree, acquis.fusion, prete) : false
  const blocage = await entree.controler?.(
    arbreFusionne,
    ecart.fichiers,
    ecart.arbreCopie,
    dejaVert
  )
  if (blocage) return refus('echec', blocage)
  const controles = (acquis?.controles ?? 0) + (dejaVert ? 0 : 1)
  const issue = await enFile(entree.dossierDeDonnees, () =>
    faireEntrerLaFusion(entree, prete, controles > 1)
  )
  // La branche a avancé pendant les contrôles : la fusion jugée n'est plus celle qui entrerait, donc elle est
  // refaite, et rejugée sauf si la branche n'a reçu que de la documentation non testée.
  return issue === 'branche-avancee'
    ? entrerAvecSesControles(entree, {
        // Le vert reste celui de la fusion réellement contrôlée : l'écart se mesure toujours depuis elle.
        fusion: dejaVert ? acquis?.fusion : prete,
        controles
      })
    : issue
}

async function leVertVautEncore(
  entree: Passage,
  jugee: FusionPrete,
  prete: FusionPrete
): Promise<boolean> {
  return (
    jugee.ecart.arbreCopie === prete.ecart.arbreCopie &&
    (await seuleDocumentationNonTestee({
      repo: entree.depot,
      depuis: jugee.teteDuDepot,
      vers: prete.teteDuDepot,
      arbre: prete.arbreFusionne
    }))
  )
}

/** L'entrée d'une copie parmi d'autres travaux en attente, contrôlés ensemble (`entree-groupee.ts`). */
function entreeEnGroupe(entree: Passage): EntreeEnGroupe<ResultatEntree> {
  return {
    repo: entree.depot,
    fil: entree.tache,
    poser: (tete) => enFile(entree.dossierDeDonnees, () => poserLeTravail(entree, tete)),
    entrer: async (arbre) => {
      const prete = await enFile(entree.dossierDeDonnees, () => preparerLaFusion(entree, false))
      // Refusée, ou plus celle du groupe : le passage seul le redira, avec son propre contrôle.
      if ('ok' in prete || prete.arbreFusionne !== arbre) return undefined
      const { fichiers, arbreCopie } = prete.ecart
      if (await entree.controler?.(arbre, fichiers, arbreCopie, true)) return undefined
      const issue = await enFile(entree.dossierDeDonnees, () =>
        faireEntrerLaFusion(entree, prete, false)
      )
      return issue === 'branche-avancee' ? undefined : tenirLaFicheEntreeEnAttente(entree, issue)
    },
    avertir: (resultat, avertissement) =>
      resultat.ok && resultat.etat === 'entree'
        ? {
            ...resultat,
            avertissement: [resultat.avertissement, avertissement].filter(Boolean).join(' ')
          }
        : resultat
  }
}

/**
 * Relu à chaque calcul : un envoi attend parfois des heures dans la file, et la copie a pu être posée sur main
 * entre-temps. Avec la base d'avant l'attente, la fusion rejouerait les conflits déjà réglés.
 */
async function suivreLaCopiePoseeSurMain(
  entree: Passage,
  copie: string,
  git: GitRunner
): Promise<void> {
  await recalerLaBaseSurLaCopie({
    copie,
    conversationId: entree.tache,
    depot: entree.depot,
    runGit: git
  })
}

/** Pose à blanc le travail de la copie sur `tete` ; la base du fil suit d'abord une copie posée sur main. */
async function poserLeTravail(entree: Passage, tete: string): Promise<TravailPose | undefined> {
  const copie = emplacementDeLaCopie(entree.dossierDeDonnees, entree.tache)
  if (!copie || !existsSync(copie)) return undefined
  if (existsSync(ficheDeCreation(entree.dossierDeDonnees, entree.tache))) return undefined
  const git = await gitDeLaPrimitive(entree)
  if (await raisonSiPasLaCopie(copie, git)) return undefined
  await suivreLaCopiePoseeSurMain(entree, copie, git)
  const base = await lireLaBaseDuFil({ dossier: copie, conversationId: entree.tache, runGit: git })
  if (!base) return undefined
  const ecart = await ecartDeLaCopie(copie, base, git)
  if (ecart.fichiers.length === 0) return undefined
  const { arbre } = await fusionnerABlanc(entree, git, base, ecart.arbreCopie, tete)
  return { arbre, empreinte: ecart.arbreCopie }
}

/** Le travail de la copie en un commit hors de la branche, et sa fusion avec `tete` ; un conflit est une erreur. */
async function fusionnerABlanc(
  entree: Passage,
  git: GitRunner,
  base: string,
  arbreCopie: string,
  tete: string
): Promise<{ passage: string; arbre: string }> {
  const passage = (
    await git(
      [
        '-c',
        'commit.gpgsign=false',
        'commit-tree',
        arbreCopie,
        '-p',
        base,
        '-m',
        `Passage de ${entree.tache}`
      ],
      entree.depot,
      { env: AUTEUR }
    )
  ).trim()
  const sortie = await git(
    ['merge-tree', '--write-tree', '--name-only', `--merge-base=${base}`, tete, passage],
    entree.depot
  )
  return { passage, arbre: sortie.split(/\r?\n/u)[0]?.trim() ?? '' }
}

async function preparerLaFusion(
  entree: Passage,
  rejugee: boolean
): Promise<ResultatEntree | FusionPrete> {
  const copie = emplacementDeLaCopie(entree.dossierDeDonnees, entree.tache)
  if (!copie)
    return refus(
      'identifiant-invalide',
      `« ${entree.tache} » ne peut pas nommer une copie : rien n’est entré.`
    )
  if (!existsSync(copie) && !estUnLien(copie))
    return refus('copie-absente', 'Aucune copie pour cette tâche : rien à entrer.')
  // Une copie à moitié créée n'a pas tout son contenu : la lire ferait passer ses fichiers absents pour des suppressions.
  if (existsSync(ficheDeCreation(entree.dossierDeDonnees, entree.tache)))
    return refus(
      'creation-coupee',
      'La création de cette copie est restée coupée : rien n’est entré. La copie reste ; l’ouverture suivante la refait.'
    )
  const git = await gitDeLaPrimitive(entree)
  const pasLaCopie = await raisonSiPasLaCopie(copie, git)
  if (pasLaCopie) return refus('pas-la-copie', pasLaCopie)

  if (!entree.travail) await suivreLaCopiePoseeSurMain(entree, copie, git)
  const base = await lireLaBaseDuFil({ dossier: copie, conversationId: entree.tache, runGit: git })
  if (!base)
    return refus(
      'base-absente',
      'Aucune base posée pour cette copie : impossible de savoir ce qui est à entrer. La copie reste.'
    )

  if (entree.travail && entree.travail.base !== base)
    return refus('ecart', 'La base du fil a changé depuis cet état de la copie. Rien n’est entré.')

  let ecart: EcartDeLaCopie
  try {
    ecart = entree.travail
      ? await ecartDeLArbre(entree.travail.arbre, copie, base, git)
      : await ecartDeLaCopie(copie, base, git)
  } catch (erreur) {
    return refus(
      'echec',
      `Le travail de la copie n’a pas pu être lu : ${message(erreur)}. Rien n’est entré.`
    )
  }
  if (ecart.fichiers.length === 0) return { ok: true, etat: 'rien-a-entrer', base }
  if (entree.reprise && !rejugee) {
    const attendue = readFileSync(
      ficheEntreeEnAttente(entree.dossierDeDonnees, entree.tache),
      'utf8'
    )
    if (attendue !== ecart.arbreCopie)
      return refus(
        'ecart',
        'La copie a changé ou son contenu initial est inconnu. Travail conservé.'
      )
  }

  // La tête est lue une seule fois : la fusion à blanc, le contrôle et l'avance portent sur la même. Si elle bouge
  // entre-temps, l'avance en fusion rapide refuse au lieu d'annuler le travail venu d'ailleurs.
  const teteDuDepot = (await git(['rev-parse', 'HEAD'], entree.depot)).trim()
  const arbreDeLaTete = (await git(['rev-parse', `${teteDuDepot}^{tree}`], entree.depot)).trim()

  // La fusion se calcule à blanc : le travail de la copie devient un commit rangé hors de la branche, puis git
  // donne l'arbre fusionné avec la tête lue plus haut, sans rien écrire dans le dossier partagé.
  let passage: string
  let arbreFusionne: string
  try {
    const fusion = await fusionnerABlanc(entree, git, base, ecart.arbreCopie, teteDuDepot)
    passage = fusion.passage
    arbreFusionne = fusion.arbre
  } catch (erreur) {
    // `merge-tree` rend 1 sur un conflit de contenu, et nomme les fichiers après la ligne d'arbre.
    const { code, stdout } = erreur as { code?: unknown; stdout?: unknown }
    if (code === 1 && typeof stdout === 'string') {
      const enConflit = fichiersEnConflit(stdout)
      // La réparation ne part qu'une fois : l'obstacle suivant se dit avec celui-ci. L'arbre fusionné
      // n'existe pas encore, la version de la copie en tient lieu.
      const { bloquants } = await analyserFichiersVises(
        await fichiersVisesNonCommites(ecart.fichiers, entree.depot, git),
        base,
        teteDuDepot,
        ecart.arbreCopie,
        entree.depot,
        git
      )
      if (
        enConflit.every((f) => bloquants.includes(f)) &&
        (await ecartDeSeulsBrouillons(enConflit, base, teteDuDepot, entree.depot, git))
      )
        return attendreFichiers(
          entree,
          ecart.arbreCopie,
          bloquants,
          `Modifié et non commité dans le dossier partagé : ${liste(bloquants)}. La copie est partie de ces brouillons ; main n’a rien changé à ces lignes, il n’y a pas de conflit à régler. Rien n’est entré ; la copie reste.`
        )
      return {
        ...refus(
          'conflit',
          `Conflit avec la branche sur ${liste(enConflit)} : rien n’est entré, la copie reste.`,
          enConflit
        ),
        ...(bloquants.length ? { nonCommites: bloquants } : {})
      }
    }
    return refus(
      'echec',
      `La fusion n’a pas pu être calculée : ${message(erreur)}. Rien n’est entré.`
    )
  }

  if (arbreFusionne === arbreDeLaTete) {
    // La branche contient déjà tout ce que la copie apporte : rien à ajouter, la base avance seulement.
    const avance = await avancerLaBaseDuFil({
      dossier: copie,
      conversationId: entree.tache,
      depuis: base,
      vers: passage,
      runGit: git
    })
    if (!avance.ok)
      return refus(
        'echec',
        `La branche contient déjà ce travail, mais la base n’a pas avancé : ${avance.raison}.`
      )
    return { ok: true, etat: 'rien-a-entrer', base: avance.sha }
  }

  // Un fichier visé modifié et non commité dans le dossier partagé : refus, et rien n'y est écrit. Sauf s'il porte
  // déjà exactement ce qui entre : il est alors indexé tel quel juste avant l'avance, que git accepte sans le réécrire.
  const salesVises = await fichiersVisesNonCommites(ecart.fichiers, entree.depot, git)
  const vises = await analyserFichiersVises(
    salesVises,
    base,
    teteDuDepot,
    arbreFusionne,
    entree.depot,
    git
  )
  const { dejaIdentiques, brouillons, bloquants } = vises
  if (bloquants.length > 0)
    return attendreFichiers(
      entree,
      ecart.arbreCopie,
      bloquants,
      `Modifié et non commité dans le dossier partagé : ${liste(bloquants)}. Rien n’y a été écrit ; la copie reste.`
    )
  // `status` ne montre pas les fichiers ignorés par git : ceux que la fusion écrirait sont vérifiés à part. Un chemin
  // que `status` a listé n'est pas ignoré, et il vient d'être jugé : un fichier neuf identique ou un brouillon du tour
  // passait sinon pour un fichier ignoré, et l'entrée le refusait.
  const ignores = await fichiersIgnoresQueLaFusionEcraserait(
    ecart.fichiers.filter((chemin) => !salesVises.includes(chemin)),
    teteDuDepot,
    entree.depot,
    git
  )
  if (ignores.length > 0)
    return attendreFichiers(
      entree,
      ecart.arbreCopie,
      ignores,
      `Ignoré par git et non suivi dans le dossier partagé : ${liste(ignores)}. La fusion l’écraserait sans prévenir : rien n’y a été écrit ; la copie reste.`
    )

  // Le commit qui porte ce travail est posé sans crochet : le contrôle des noms d'entreprise passe avant
  // lui, sur ce qu'il emporte (de la tête du dépôt à l'arbre fusionné). Un refus n'écrit rien.
  // le titre se tire des fichiers entrés quand l'appelant le demande (la reprise de la passe horaire).
  const messageDuCommit =
    typeof entree.messageDuCommit === 'function'
      ? entree.messageDuCommit(ecart.fichiers)
      : (entree.messageDuCommit ?? `Entrée du travail de ${entree.tache}`)
  let separation: ResultatDeSeparation
  try {
    separation = await controleDeSeparation({
      copie,
      base: teteDuDepot,
      arbre: arbreFusionne,
      message: messageDuCommit,
      git
    })
  } catch (erreur) {
    return refus(
      'echec',
      `Le contrôle des noms d’entreprise n’a pas pu tourner : ${message(erreur)}. Rien n’est entré.`
    )
  }
  if (!separation.ok) return refus('separation', separation.raison)
  if (entree.reprise) effacerLaFicheEntreeEnAttente(entree.dossierDeDonnees, entree.tache)
  return {
    git,
    copie,
    base,
    ecart,
    teteDuDepot,
    passage,
    arbreFusionne,
    messageDuCommit,
    salesVises,
    dejaIdentiques,
    brouillons,
    ...(separation.avertissement ? { avertissement: separation.avertissement } : {})
  }
}

async function faireEntrerLaFusion(
  entree: Passage,
  prete: FusionPrete,
  rejugee: boolean
): Promise<ResultatEntree | 'branche-avancee'> {
  const { git, copie, base, ecart, teteDuDepot, passage, arbreFusionne, messageDuCommit } = prete
  const { salesVises, dejaIdentiques, brouillons, avertissement } = prete
  if (!entree.travail && (await arbreDeLaCopie(copie, git)) !== ecart.arbreCopie)
    return refus('copie-changee', 'La copie a changé pendant les contrôles. Travail conservé.')
  if (!rejugee && (await git(['rev-parse', 'HEAD'], entree.depot)).trim() !== teteDuDepot)
    return 'branche-avancee'

  // Un test peut durer plusieurs minutes. Les brouillons que l'on va remplacer doivent toujours
  // être ceux de ce fil, et l'index ne doit avoir reçu aucun autre changement sur ces chemins.
  if (salesVises.length) {
    const apres = await analyserFichiersVises(
      salesVises,
      base,
      teteDuDepot,
      arbreFusionne,
      entree.depot,
      git
    )
    if (
      apres.bloquants.length ||
      apres.brouillons.some((f) => !brouillons.includes(f)) ||
      apres.dejaIdentiques.some((f) => !dejaIdentiques.includes(f))
    )
      return refus('ecart', 'Le dossier partagé a changé pendant les contrôles. Travail conservé.')
  }

  // Avance rapide seulement, depuis la tête lue plus haut : git refuse si la tête a bougé, et refuse de toucher un
  // fichier modifié localement ou ignoré au moment même de l'écriture. Un `update-ref` seul laisserait l'index et
  // les fichiers du dossier partagé sur l'ancienne version : le travail entré y paraîtrait modifié à l'envers.
  let commit: string
  try {
    commit = (
      await git(
        [
          '-c',
          'commit.gpgsign=false',
          'commit-tree',
          arbreFusionne,
          '-p',
          teteDuDepot,
          '-m',
          messageDuCommit
        ],
        entree.depot,
        { env: AUTEUR }
      )
    ).trim()
    // Sans cet index, git refuse l'avance (« local changes would be overwritten ») alors que rien ne changerait.
    for (const paquet of parPaquets(dejaIdentiques))
      await git(['add', '--', ...paquet], entree.depot, { env: { GIT_LITERAL_PATHSPECS: '1' } })
    // Le brouillon reçoit la version qui entre (fichier et index) : l'avance le trouve alors déjà à jour.
    for (const paquet of parPaquets(brouillons))
      await git(['checkout', commit, '--', ...paquet], entree.depot, {
        env: { GIT_LITERAL_PATHSPECS: '1' }
      })
    await git(
      ['-c', 'merge.autoStash=false', 'merge', '--ff-only', '--no-overwrite-ignore', '-q', commit],
      entree.depot
    )
  } catch (erreur) {
    const brouillonsTouches = brouillons.length
      ? ` Le brouillon que ce fil avait laissé dans le dossier partagé porte peut-être déjà la version de sa copie : ${liste(brouillons)}.`
      : ''
    return refus(
      'echec',
      `La branche n’a pas avancé : ${message(erreur)}. Rien n’est entré ; la copie reste.${brouillonsTouches}`,
      ecart.fichiers
    )
  }

  const avance = await avancerLaBaseDuFil({
    dossier: copie,
    conversationId: entree.tache,
    depuis: base,
    vers: passage,
    runGit: git
  })
  if (!avance.ok)
    return refus(
      'echec',
      `Le travail est entré dans la branche (${commit}), mais la base de la copie n’a pas avancé : ${avance.raison}. Relancer l’entrée ne l’ajoutera pas une seconde fois.`,
      ecart.fichiers
    )
  return {
    ok: true,
    etat: 'entree',
    commit,
    base: avance.sha,
    fichiers: ecart.fichiers,
    ...(avertissement ? { avertissement } : {})
  }
}

/**
 * RETIRER : la copie part seulement si elle ne porte aucun écart à sa base, et si aucune tâche ne l'utilise.
 * Un écart, même minime, garde la copie : fichier suivi ou non suivi, ajouté, modifié ou supprimé. Les fichiers
 * ignorés par git (node_modules, par exemple) ne comptent pas : ils partent avec la copie.
 * La copie est d'abord renommée, dans le même geste synchrone que la dernière lecture des utilisateurs : une
 * tâche qui démarre ensuite ouvre une copie neuve au lieu de tomber sur un dossier qui disparaît.
 */
export function retirerLaCopieDeTache(
  entree: EntreeDeCopie & { tachesQuiLUtilisent: () => readonly string[] }
): Promise<ResultatRetrait> {
  return enFile(entree.dossierDeDonnees, () =>
    retirerSansFile(entree).catch((erreur: unknown) => echecDeGit(erreur))
  )
}

async function retirerSansFile(
  entree: EntreeDeCopie & { tachesQuiLUtilisent: () => readonly string[] }
): Promise<ResultatRetrait> {
  const copie = emplacementDeLaCopie(entree.dossierDeDonnees, entree.tache)
  if (!copie)
    return refus(
      'identifiant-invalide',
      `« ${entree.tache} » ne peut pas nommer une copie : rien n’est retiré.`
    )
  const decroche = join(dirname(copie), `${PREFIXE_A_SUPPRIMER}${entree.tache}`)
  if (existsSync(decroche))
    return refus(
      'suppression-en-cours',
      'Une suppression précédente de cette copie est restée coupée : la reprendre d’abord.'
    )
  if (!existsSync(copie) && !estUnLien(copie)) return { ok: true, etat: 'deja-absente' }
  if (existsSync(ficheDeCreation(entree.dossierDeDonnees, entree.tache)))
    return refus(
      'creation-coupee',
      'La création de cette copie est restée coupée : rien n’est retiré. La copie reste ; l’ouverture suivante la refait.'
    )

  const git = await gitDeLaPrimitive(entree)
  const pasLaCopie = await raisonSiPasLaCopie(copie, git)
  if (pasLaCopie) return refus('pas-la-copie', pasLaCopie)
  const utilisatrices = entree.tachesQuiLUtilisent()
  if (utilisatrices.length > 0)
    return refus('utilisee', `Encore utilisée par ${utilisatrices.join(', ')} : la copie reste.`)

  const base = await lireLaBaseDuFil({ dossier: copie, conversationId: entree.tache, runGit: git })
  if (!base)
    return refus(
      'base-absente',
      'Aucune base posée : impossible de prouver que rien ne serait perdu. La copie reste.'
    )
  let ecart: EcartDeLaCopie
  try {
    ecart = await ecartDeLaCopie(copie, base, git)
  } catch (erreur) {
    return refus(
      'echec',
      `L’écart de la copie n’a pas pu être mesuré : ${message(erreur)}. La copie reste.`
    )
  }
  if (ecart.fichiers.length > 0)
    return refus(
      'ecart',
      `Elle porte du travail non publié : ${liste(ecart.fichiers)}. La copie reste.`,
      ecart.fichiers
    )

  // Dernière lecture des utilisateurs, puis renommage, sans rien entre les deux.
  const encore = entree.tachesQuiLUtilisent()
  if (encore.length > 0)
    return refus('utilisee', `Encore utilisée par ${encore.join(', ')} : la copie reste.`)
  try {
    renameSync(copie, decroche)
  } catch (erreur) {
    return refus(
      'echec',
      `La copie est encore utilisée (${message(erreur)}) : elle reste en place.`
    )
  }
  const fin = await finirLeRetrait(decroche, entree.depot, git)
  // Une copie partie n'a plus d'entrée à refaire.
  if (fin.ok) effacerLaFicheEntreeEnAttente(entree.dossierDeDonnees, entree.tache)
  return fin
}

/**
 * REPRENDRE : finit les suppressions coupées, et défait les créations coupées (`en-creation__…`, jamais remises à
 * une tâche). Un dossier `a-supprimer__…` existe seulement après une lecture qui a prouvé la copie vide d'écart,
 * donc il se finit sans nouvelle lecture. Un lien posé à sa place n'est jamais suivi : il n'est pas une copie, et
 * rien n'est supprimé.
 */
export function reprendreLesSuppressionsCoupees(
  entree: Pick<
    EntreeDeCopie,
    'dossierDeDonnees' | 'depot' | 'sansDistant' | 'runGit' | 'delaiGitMs'
  >
): Promise<BilanDeReprise> {
  return enFile(entree.dossierDeDonnees, () =>
    reprendreSansFile(entree).catch((erreur: unknown) => ({
      reprises: [],
      echecs: [
        {
          chemin: racineDesCopiesDeTaches(entree.dossierDeDonnees),
          raison: message(erreur)
        }
      ]
    }))
  )
}

async function reprendreSansFile(
  entree: Pick<
    EntreeDeCopie,
    'dossierDeDonnees' | 'depot' | 'sansDistant' | 'runGit' | 'delaiGitMs'
  >
): Promise<BilanDeReprise> {
  const racine = racineDesCopiesDeTaches(entree.dossierDeDonnees)
  const bilan: BilanDeReprise = { reprises: [], echecs: [] }
  if (!existsSync(racine)) return bilan
  const git = await gitDeLaPrimitive(entree)
  let noms: string[]
  try {
    noms = readdirSync(racine)
  } catch (erreur) {
    bilan.echecs.push({ chemin: racine, raison: message(erreur) })
    return bilan
  }
  for (const nom of noms.filter(
    (n) => n.startsWith(PREFIXE_A_SUPPRIMER) || n.startsWith(PREFIXE_EN_CREATION)
  )) {
    const chemin = join(racine, nom)
    if (estUnLien(chemin)) {
      bilan.echecs.push({ chemin, raison: 'c’est un lien, pas une copie : rien n’est supprimé' })
      continue
    }
    // La copie d'un autre dépôt se reprend par la passe de SON dépôt : celle-ci la retirerait depuis le mauvais.
    const copieDeLaFiche = nom.startsWith(PREFIXE_EN_CREATION)
      ? join(racine, nom.slice(PREFIXE_EN_CREATION.length))
      : chemin
    if (existsSync(copieDeLaFiche) && copieDUnAutreDepot(copieDeLaFiche, entree.depot)) continue
    const resultat = nom.startsWith(PREFIXE_EN_CREATION)
      ? await defaireUneCreationCoupee(racine, nom, entree.depot, git)
      : await finirLeRetrait(chemin, entree.depot, git)
    if (resultat.ok) bilan.reprises.push(chemin)
    else bilan.echecs.push({ chemin, raison: resultat.raison })
  }
  return bilan
}

/** Le dossier de la copie d'une tâche, ou `null` si la tâche ne peut nommer ni copie ni base. */
function emplacementDeLaCopie(dossierDeDonnees: string, tache: string): string | null {
  if (refDeBaseDuFil(tache) === null) return null
  return dossierDeCopieDeTache(racineDesCopiesDeTaches(dossierDeDonnees), tache)
}

/** Chaque geste passe ses appels git par ici : un appel muet refuse le geste au lieu de tenir la file. */
async function gitDeLaPrimitive(
  entree: Pick<EntreeDeCopie, 'runGit' | 'delaiGitMs'>
): Promise<GitRunner> {
  const git = entree.runGit ?? (await defaultGitRunner())
  return avecDelai(git, entree.delaiGitMs ?? DELAI_PAR_APPEL_GIT_MS)
}

/**
 * Un appel qui ne répond pas dans le délai est refusé. Le processus git reste en vie après le refus : un geste
 * suivant peut le trouver encore en cours.
 */
function avecDelai(git: GitRunner, delaiMs: number): GitRunner {
  return (args, cwd, options) => {
    let minuterie: ReturnType<typeof setTimeout> | undefined
    const sansReponse = new Promise<never>((_, rejette) => {
      minuterie = setTimeout(
        () =>
          rejette(new Error(`une commande git n’a pas répondu en ${Math.round(delaiMs / 1000)} s`)),
        delaiMs
      )
    })
    return Promise.race([git(args, cwd, options), sansReponse]).finally(() =>
      clearTimeout(minuterie)
    )
  }
}

/** Une commande git qui échoue ou se tait devient un refus du geste, jamais une exception qui sort de la primitive. */
const echecDeGit = (erreur: unknown): ReturnType<typeof refus> =>
  refus('echec', `Une commande git a échoué ou n’a pas répondu à temps : ${message(erreur)}.`)

/** La commande à taper pour rendre à une copie son enregistrement git. */
const commandeDeReparation = (depot: string, copie: string): string =>
  `Pour la réparer : git -C "${depot}" worktree repair "${copie}".`

interface EcartDeLaCopie {
  arbreCopie: string
  fichiers: string[]
}

/**
 * Ce que la copie porte de plus ou de moins que sa base, fichiers non suivis compris (les ignorés
 * exclus). Un écart vide veut dire que la copie n'apporte rien à la branche.
 */
async function ecartDeLaCopie(
  copie: string,
  base: string,
  git: GitRunner
): Promise<EcartDeLaCopie> {
  return ecartDeLArbre(await arbreDeLaCopie(copie, git), copie, base, git)
}

async function ecartDeLArbre(
  arbreCopie: string,
  copie: string,
  base: string,
  git: GitRunner
): Promise<EcartDeLaCopie> {
  const arbreBase = (await git(['rev-parse', `${base}^{tree}`], copie)).trim()
  const fichiers =
    arbreCopie === arbreBase
      ? []
      : (
          await git(
            ['diff-tree', '-r', '--name-only', '--no-renames', '-z', arbreBase, arbreCopie],
            copie
          )
        )
          .split('\0')
          .filter(Boolean)
  return { arbreCopie, fichiers }
}

/**
 * Parmi `chemins`, ceux qui sont modifiés, ajoutés, supprimés ou non suivis dans le dossier partagé.
 * Sans `--untracked-files=all`, git replie un dossier non suivi en une seule entrée.
 */
async function fichiersVisesNonCommites(
  chemins: readonly string[],
  depot: string,
  git: GitRunner
): Promise<string[]> {
  const sales = new Set(
    parsePorcelainPaths(
      await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], depot)
    )
  )
  return chemins.filter((chemin) => sales.has(chemin))
}

/** Les noms peuvent contenir des tabulations ou des sauts de ligne. Git les termine par NUL.
 * Un index en conflit ou un objet illisible interdit le remplacement. */
function objetsParChemin(sortie: string): Map<string, string> {
  const objets = new Map<string, string>()
  for (const ligne of sortie.split('\0').filter(Boolean)) {
    const match = /^\d+ (?:blob ([a-f0-9]+)|([a-f0-9]+) 0)\t([\s\S]+)$/u.exec(ligne)
    if (!match) throw new Error('Objet Git illisible ou index en conflit.')
    objets.set(match[3], match[1] ?? match[2])
  }
  return objets
}

interface FichiersVises {
  dejaIdentiques: string[]
  brouillons: string[]
  bloquants: string[]
}

/** Les lectures par paquets évitent plusieurs processus par fichier, tout en gardant les filtres
 * de Git. Un chemin est remplaçable seulement si son contenu ET son index sont reconnus. */
async function analyserFichiersVises(
  chemins: readonly string[],
  base: string,
  tete: string,
  arbre: string,
  depot: string,
  git: GitRunner
): Promise<FichiersVises> {
  const resultat: FichiersVises = { dejaIdentiques: [], brouillons: [], bloquants: [] }
  if (!chemins.length) return resultat
  const notes = brouillonsNotes(await git(['cat-file', 'commit', base], depot))
  for (const paquet of parPaquets(chemins)) {
    const lire = async (...args: string[]): Promise<Map<string, string>> =>
      objetsParChemin(
        await git([...args, '--', ...paquet], depot, { env: { GIT_LITERAL_PATHSPECS: '1' } })
      )
    const cibles = await lire('ls-tree', '-z', arbre)
    const index = await lire('ls-files', '--stage', '-z')
    const avant = await lire('ls-tree', '-z', tete)
    const presents = paquet.filter((f) => !estUnLien(join(depot, f)) && existsSync(join(depot, f)))
    const blobs = presents.length
      ? (await git(['hash-object', '--', ...presents], depot)).trim().split(/\r?\n/u)
      : []
    if (blobs.length !== presents.length) throw new Error('Lecture incomplète du dossier partagé.')
    const disque = new Map(presents.map((f, i) => [f, blobs[i]]))
    for (const f of paquet) {
      const cible = cibles.get(f)
      const inchange = index.get(f) === avant.get(f)
      const contenu = disque.get(f) ?? null
      if (!cible || estUnLien(join(depot, f))) resultat.bloquants.push(f)
      else if (contenu === cible && (inchange || index.get(f) === cible))
        resultat.dejaIdentiques.push(f)
      else if (inchange && notes.get(f) === contenu) resultat.brouillons.push(f)
      else resultat.bloquants.push(f)
    }
  }
  return resultat
}

/**
 * La fusion bute-t-elle sur des brouillons du dossier partagé, et non sur un changement de la branche ? Une base
 * tirée d'une photo porte le travail non commité du moment : tant qu'il n'est pas commité, git lit son absence de
 * la branche comme un changement de celle-ci. La branche a alors encore la version d'avant la photo.
 */
async function ecartDeSeulsBrouillons(
  chemins: readonly string[],
  base: string,
  tete: string,
  depot: string,
  git: GitRunner
): Promise<boolean> {
  if (!estUnePhoto(await git(['log', '-1', '--format=%s', base], depot))) return false
  for (const paquet of parPaquets(chemins)) {
    const ecart = await git(
      ['diff-tree', '-r', '--name-only', '-z', `${base}^`, tete, '--', ...paquet],
      depot,
      { env: { GIT_LITERAL_PATHSPECS: '1' } }
    )
    if (ecart) return false
  }
  return true
}

function brouillonsNotes(commitDeLaBase: string): Map<string, string | null> {
  const ligne = commitDeLaBase.split(/\r?\n/u).find((texte) => texte.startsWith(CLE_DES_BROUILLONS))
  const notes = new Map<string, string | null>()
  if (!ligne) return notes
  try {
    const lus: unknown = JSON.parse(ligne.slice(CLE_DES_BROUILLONS.length))
    if (!lus || typeof lus !== 'object') return notes
    for (const [chemin, blob] of Object.entries(lus))
      if (blob === null || (typeof blob === 'string' && /^[0-9a-f]{40,64}$/u.test(blob)))
        notes.set(chemin, blob)
  } catch {
    // Une note illisible ne remplace rien : le fichier reste refusé, et nommé.
  }
  return notes
}

/**
 * Les chemins que la fusion écrirait et qui existent déjà dans le dossier partagé sans être suivis par la tête :
 * ce sont des fichiers ignorés (les non ignorés non suivis sont déjà refusés par `status`). Rien n'est lu dans
 * l'arbre de la tête tant qu'aucun de ces chemins n'existe sur le disque.
 */
async function fichiersIgnoresQueLaFusionEcraserait(
  chemins: readonly string[],
  tete: string,
  depot: string,
  git: GitRunner
): Promise<string[]> {
  const presents = chemins.filter((chemin) => {
    const sur = join(depot, chemin)
    return existsSync(sur) || estUnLien(sur)
  })
  if (presents.length === 0) return []
  const suivis = new Set(
    (await git(['ls-tree', '-r', '-z', '--name-only', tete], depot)).split('\0').filter(Boolean)
  )
  return presents.filter((chemin) => !suivis.has(chemin))
}

/** Les fichiers en conflit, lus dans la sortie de `merge-tree --name-only` (après la ligne d'arbre). */
function fichiersEnConflit(sortie: string): string[] {
  const lignes = sortie.split(/\r?\n/u).slice(1)
  const fin = lignes.indexOf('')
  return (fin === -1 ? lignes : lignes.slice(0, fin)).filter(Boolean)
}

/**
 * Le dépôt tient le dossier pour sa copie : son enregistrement git y pointe. Une copie que le dépôt ne reconnaît
 * plus répond encore aux commandes git, mais son ménage l'emporterait : ce contrôle la garde.
 */
async function copieReconnueParLeDepot(
  copie: string,
  depot: string,
  git: GitRunner
): Promise<boolean> {
  const sortie = await git(['worktree', 'list', '--porcelain'], depot)
  return sortie
    .split(/\r?\n/u)
    .some(
      (ligne) =>
        ligne.startsWith('worktree ') && memeDossier(ligne.slice('worktree '.length), copie)
    )
}

/** La fiche qui marque la création en cours d'une tâche (voir `PREFIXE_EN_CREATION`). */
function ficheDeCreation(dossierDeDonnees: string, tache: string): string {
  return join(racineDesCopiesDeTaches(dossierDeDonnees), `${PREFIXE_EN_CREATION}${tache}`)
}

function ficheEntreeEnAttente(dossierDeDonnees: string, tache: string): string {
  return join(racineDesCopiesDeTaches(dossierDeDonnees), `${PREFIXE_ENTREE_EN_ATTENTE}${tache}`)
}

/** Une entrée de cette tâche attend-elle d'être refaite (refusée parce qu'un fichier visé était modifié) ? */
export function uneEntreeEstEnAttente(dossierDeDonnees: string, tache: string): boolean {
  return existsSync(ficheEntreeEnAttente(dossierDeDonnees, tache))
}

function effacerLaFicheEntreeEnAttente(dossierDeDonnees: string, tache: string): void {
  const fiche = ficheEntreeEnAttente(dossierDeDonnees, tache)
  if (existsSync(fiche)) unlinkSync(fiche)
}

function ficheEnvoiEngage(dossierDeDonnees: string, tache: string): string {
  return join(racineDesCopiesDeTaches(dossierDeDonnees), `${PREFIXE_ENVOI_ENGAGE}${tache}`)
}

/**
 * Note sur le disque que l'envoi du travail de ce tour commence ; rend le geste qui note sa fin. Une tâche sans copie
 * n'a rien à reprendre ici. Une fiche qui ne s'écrit pas ne retient jamais l'envoi lui-même.
 */
export function engagerLEnvoi(dossierDeDonnees: string, tache: string, tour: string): () => void {
  const copie = emplacementDeLaCopie(dossierDeDonnees, tache)
  if (!copie || !existsSync(copie)) return () => undefined
  try {
    writeFileSync(ficheEnvoiEngage(dossierDeDonnees, tache), tour)
  } catch (erreur) {
    console.warn('[copies] envoi engagé non noté :', tache, message(erreur))
  }
  return () => {
    // Le tour suivant a pu engager le sien entre-temps : sa fiche reste.
    if (tourDeLEnvoiEngage(dossierDeDonnees, tache) === tour)
      oublierLEnvoiEngage(dossierDeDonnees, tache)
  }
}

/** Le tour dont l'envoi est engagé ; `undefined` si aucun ne l'est. */
export function tourDeLEnvoiEngage(dossierDeDonnees: string, tache: string): string | undefined {
  const fiche = ficheEnvoiEngage(dossierDeDonnees, tache)
  return existsSync(fiche) ? readFileSync(fiche, 'utf8') : undefined
}

export function oublierLEnvoiEngage(dossierDeDonnees: string, tache: string): void {
  const fiche = ficheEnvoiEngage(dossierDeDonnees, tache)
  if (existsSync(fiche)) unlinkSync(fiche)
}

/**
 * Un envoi coupé devient une entrée en attente, sur ce que la copie porte maintenant : la passe horaire la refait
 * avec les mêmes contrôles qu'une entrée refusée. L'appelant a établi qu'aucun tour n'a écrit depuis.
 */
export function mettreLEnvoiCoupeEnAttente(entree: EntreeDeCopie): Promise<void> {
  return enFile(entree.dossierDeDonnees, async () => {
    const { dossierDeDonnees, tache } = entree
    const copie = emplacementDeLaCopie(dossierDeDonnees, tache)
    if (copie && existsSync(copie))
      writeFileSync(
        ficheEntreeEnAttente(dossierDeDonnees, tache),
        await arbreDeLaCopie(copie, await gitDeLaPrimitive(entree))
      )
    oublierLEnvoiEngage(dossierDeDonnees, tache)
  })
}

/**
 * Efface la fiche d'une copie qui n'a plus rien à faire entrer ; rend `true` si c'est le cas. Un travail publié par une
 * autre voie laisse la copie posée sur main, avec une base restée à l'ancien départ : la reprise relisait alors tout ce
 * que main avait reçu depuis comme le travail du fil, butait sur un faux conflit et recommençait à chaque passe.
 */
export function solderUneEntreeSansObjet(entree: EntreeDeCopie): Promise<boolean> {
  return enFile(entree.dossierDeDonnees, async () => {
    const { dossierDeDonnees, depot, tache } = entree
    const copie = emplacementDeLaCopie(dossierDeDonnees, tache)
    if (!copie || !existsSync(copie)) return false
    // Une copie à moitié créée se lirait comme des suppressions : l'entrée la refuse en disant pourquoi.
    if (existsSync(ficheDeCreation(dossierDeDonnees, tache))) return false
    const git = await gitDeLaPrimitive(entree)
    if (await raisonSiPasLaCopie(copie, git)) return false
    await recalerLaBaseSurLaCopie({ copie, conversationId: tache, depot, runGit: git })
    const base = await lireLaBaseDuFil({ dossier: copie, conversationId: tache, runGit: git })
    if (!base || (await ecartDeLaCopie(copie, base, git)).fichiers.length > 0) return false
    effacerLaFicheEntreeEnAttente(dossierDeDonnees, tache)
    return true
  })
}

/** Une reprise ne réarme jamais sa propre attente et ne peut pas adopter un travail plus récent. */
function attendreFichiers(
  entree: Passage,
  arbre: string,
  fichiers: string[],
  raison: string
): ResultatEntree {
  if (!entree.reprise && !entree.travail)
    writeFileSync(ficheEntreeEnAttente(entree.dossierDeDonnees, entree.tache), arbre)
  return refus('modifie-non-commite', raison, fichiers)
}

function tenirLaFicheEntreeEnAttente(
  entree: EntreeDeCopie,
  resultat: ResultatEntree
): ResultatEntree {
  if (resultat.ok) effacerLaFicheEntreeEnAttente(entree.dossierDeDonnees, entree.tache)
  return resultat
}

/**
 * Défait une création coupée, nommée par sa fiche `en-creation__<tâche>` dans la racine : la copie part d'abord,
 * puis la fiche. Une copie jamais rendue n'a pas de travail à perdre. Un ancien dossier provisoire, d'avant la
 * fiche, s'enlève comme une suppression coupée. Un lien n'est jamais suivi.
 */
async function defaireUneCreationCoupee(
  racine: string,
  nom: string,
  depot: string,
  git: GitRunner
): Promise<ResultatRetrait> {
  const fiche = join(racine, nom)
  if (estUnDossier(fiche)) return finirLeRetrait(fiche, depot, git)
  const copie = dossierDeCopieDeTache(racine, nom.slice(PREFIXE_EN_CREATION.length))
  if (copie === null)
    return refus('identifiant-invalide', `« ${nom} » ne nomme aucune copie : rien n’est retiré.`)
  if (estUnLien(copie))
    return refus('echec', `« ${copie} » est un lien, pas une copie : rien n’est retiré.`)
  if (existsSync(copie)) {
    const retrait = await finirLeRetrait(copie, depot, git)
    if (!retrait.ok) return retrait
  }
  try {
    unlinkSync(fiche)
  } catch (erreur) {
    return refus('echec', `La fiche de création n’a pas pu être retirée : ${message(erreur)}.`)
  }
  return { ok: true, etat: 'retiree' }
}

function estUnDossier(chemin: string): boolean {
  try {
    return lstatSync(chemin).isDirectory()
  } catch {
    return false
  }
}

/**
 * Retire un dossier déjà décroché : le lien des modules d'abord (il mène aux modules du dépôt), puis l'arbre
 * par une suppression qui ne suit jamais un lien, puis l'enregistrement git. Un dossier qui reste sur le
 * disque n'est pas un retrait conclu : il est dit, et la reprise le finira.
 */
async function finirLeRetrait(
  decroche: string,
  depot: string,
  git: GitRunner
): Promise<ResultatRetrait> {
  const lien = delierLesDependances(decroche)
  if (lien.fait === 'echec')
    return refus(
      'echec',
      `Le lien des modules n’a pas pu être retiré (${lien.raison}) : la copie sera reprise.`
    )
  try {
    await supprimerArbreAsync(decroche)
  } catch (erreur) {
    return refus(
      'echec',
      `La copie n’a pas pu être supprimée entièrement : ${message(erreur)}. Elle sera reprise.`
    )
  }
  if (existsSync(decroche))
    return refus('echec', `Le dossier ${decroche} reste sur le disque. Il sera repris.`)
  try {
    await git(['worktree', 'prune'], depot)
  } catch (erreur) {
    return refus(
      'echec',
      `La copie est retirée, mais git garde son enregistrement : ${message(erreur)}.`
    )
  }
  return { ok: true, etat: 'retiree' }
}

/**
 * Refus si `copie` n'est pas une copie git à soi : un lien (une jonction ne se suit jamais), ou un dossier
 * qui n'est pas la racine de son propre dépôt, comme un dossier posé à l'intérieur d'un autre dépôt.
 */
async function raisonSiPasLaCopie(copie: string, git: GitRunner): Promise<string | null> {
  if (estUnLien(copie)) return `« ${copie} » est un lien, pas une copie : rien n’est touché.`
  let racine = ''
  try {
    racine = (await git(['rev-parse', '--show-toplevel'], copie)).trim()
  } catch {
    racine = ''
  }
  if (!racine || !memeDossier(racine, copie))
    return `« ${copie} » n’est pas une copie git : rien n’est touché.`
  return null
}

/**
 * LA COPIE EST-ELLE CELLE D'UN AUTRE DÉPÔT ? Le dépôt se lit dans le fichier `.git` de la copie, qui nomme son
 * enregistrement `<dépôt>/.git/worktrees/<nom>`, comparé au dossier commun de `depot`. `git worktree list` n'est pas
 * utilisé : son échec ne doit jamais faire passer la copie d'un autre dépôt pour la sienne. Pas de `.git` : création
 * coupée, traitée comme avant. Un `.git` qu'on ne sait pas lire, ou qui ne nomme pas cet enregistrement, est laissé
 * en place.
 */
// fix-ok: un projet lié a un .git fichier ; son dossier commun se lit dans ce fichier, pas dans <projet>/.git/worktrees
export function copieDUnAutreDepot(copie: string, depot: string): boolean {
  const dotGit = join(copie, '.git')
  if (!existsSync(dotGit)) return false
  if (estUnDossier(dotGit)) return true
  let texte: string
  try {
    texte = readFileSync(dotGit, 'utf8')
  } catch {
    return true
  }
  const cible = /^gitdir:\s*(.+?)\s*$/mu.exec(texte)?.[1]
  if (cible === undefined) return true
  const commun = dossierGitCommun(depot)
  return commun === null || !memeDossier(dirname(resolve(copie, cible)), join(commun, 'worktrees'))
}

/**
 * Le dossier `.git` commun de `depot`, où vivent les enregistrements de ses copies (`worktrees/<nom>`). Un projet
 * lié (`git worktree`) a un `.git` qui est un FICHIER : il renvoie à `<principal>/.git/worktrees/<nom>`, dont le
 * commun est `<principal>/.git`. `null` si ce dossier ne se lit pas : la copie reste alors en place.
 */
function dossierGitCommun(depot: string): string | null {
  const dotGit = join(depot, '.git')
  if (estUnDossier(dotGit)) return dotGit
  let texte: string
  try {
    texte = readFileSync(dotGit, 'utf8')
  } catch {
    return null
  }
  const cible = /^gitdir:\s*(.+?)\s*$/mu.exec(texte)?.[1]
  if (cible === undefined) return null
  const worktrees = dirname(resolve(depot, cible))
  return basename(worktrees) === 'worktrees' ? dirname(worktrees) : null
}

function estUnLien(chemin: string): boolean {
  try {
    return lstatSync(chemin).isSymbolicLink()
  } catch {
    return false
  }
}

/** Deux chemins désignent le même dossier : Windows compare sans casse et suit le vrai chemin. */
function memeDossier(a: string, b: string): boolean {
  return normaliserChemin(a) === normaliserChemin(b)
}

function normaliserChemin(chemin: string): string {
  let reel = resolve(chemin)
  try {
    reel = realpathSync.native(reel)
  } catch {
    // Absent : on compare le chemin tel quel.
  }
  return reel.replace(/[\\/]+$/u, '').toLowerCase()
}

function liste(fichiers: readonly string[]): string {
  return fichiers.length > 0 ? fichiers.join(', ') : 'fichiers non nommés'
}

const refus = (
  motif: MotifDeRefusCopie,
  raison: string,
  fichiers?: readonly string[]
): { ok: false; motif: MotifDeRefusCopie; raison: string; fichiers?: string[] } => ({
  ok: false,
  motif,
  raison,
  ...(fichiers ? { fichiers: [...fichiers] } : {})
})
