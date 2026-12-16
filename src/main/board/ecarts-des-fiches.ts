/**
 * LA MESURE DES ÉCARTS entre les RUN.md légers et le Board (2026-11-01).
 *
 * Demande : « ne touche pas encore au Board et ajoute une mesure des écarts avec son état actuel ».
 * Le Board reste la référence : la mesure le lit, et ne fait suivre aux fiches que SON état
 * (`resynchroniser`), jamais l'inverse. Son bilan dit s'il est sûr de
 * le faire reposer un jour sur les fiches.
 *
 * L'ÉTAT D'UNE FICHE EST CALCULÉ PAR LE MÊME CODE QUE LE BOARD : comparés à l'écriture, ils seraient
 * égaux par construction. Ce qui se mesure, c'est ce qui dérive APRÈS : une demande dont l'état change
 * sans nouveau tour, une demande restée sans fiche (tour perdu dans un redémarrage), une fiche dont
 * le message a quitté le fil. Le calcul part donc de la carte du moment, et il repart de TOUTES les
 * fiches à chaque fois : `ecarts.json` est toujours un bilan complet, jamais un delta.
 *
 * Les états posés à la main sur le Board ne comptent pas : la carte comparée est celle des preuves.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MotifArretDuTour } from '../../shared/arret-par-stop'
import type {
  CarteDesBesoins,
  DemandeDeLaCarte,
  StatutDemande
} from '../../shared/carte-des-besoins'
import type { NatureDuBesoin } from '../../shared/ligne-besoin'
import {
  DOSSIER_DES_FICHES,
  debutDesFiches,
  type ResynchroniserLesFiches,
  type LigneDeFiche
} from './fiches-de-demande'
import { cleDuJournal } from './journal-des-besoins'

export const FICHIER_DES_ECARTS = 'ecarts.json'

/** Le détail reste lisible d'un coup d'œil ; les totaux, eux, ne sont jamais coupés. */
export const DETAIL_MAX = 50

/** Une rafale de fins de tour ne coûte qu'une mesure, et le fil a le temps de se stabiliser. */
export const DELAI_DE_MESURE_MS = 60_000

export interface EcartDEtat {
  conversationId: string
  messageId: string
  titre: string
  fiche: string
  etatDeLaFiche: StatutDemande
  constatDeLaFiche: string
  etatDuBoard: StatutDemande
  constatDuBoard: string
  motifArretDuBoard?: MotifArretDuTour
}

export interface DemandeSansFiche {
  conversationId: string
  messageId?: string
  titre: string
  etatDuBoard: StatutDemande
  /** Ce que l'agent a déclaré ; `sans-ligne` = sa réponse n'en portait pas, ou le tour s'est perdu. */
  nature: NatureDuBesoin | 'sans-ligne'
}

export interface BilanDesEcarts {
  v: 1
  calculeA: number
  /** Heure de la première demande rangée : le Board n'est comparé qu'à partir d'elle. */
  depuis: number | null
  /** Demandes du Board depuis `depuis`, questions et tours en cours compris. */
  demandesComparees: number
  enAccord: number
  /** Tours pas encore finis : ni accord ni écart. */
  enCours: number
  /** Déclarées « pas un besoin » : le Board les montre, elles n'ont pas de fiche, c'est normal. */
  questions: number
  ecartsDEtat: { total: number; detail: EcartDEtat[] }
  sansFiche: { total: number; detail: DemandeSansFiche[] }
  /** Lignes de l'index dont le message n'est plus sur le Board (fil rembobiné, message retiré). */
  lignesSansDemande: number
  fiches: number
  suites: number
  /** Lignes rangées sans que l'agent l'ait dit : ce que coûte sa ligne de besoin manquante. */
  classementsDeduits: number
  /** Le Board range par fil, les fiches par tâche : ces deux comptes disent où ils divergent. */
  filsAPlusieursFiches: number
  fichesAPlusieursFils: number
}

function compterParValeursDistinctes(
  paires: readonly (readonly [string, string])[]
): Map<string, Set<string>> {
  const groupes = new Map<string, Set<string>>()
  for (const [cle, valeur] of paires) {
    const groupe = groupes.get(cle)
    if (groupe) groupe.add(valeur)
    else groupes.set(cle, new Set([valeur]))
  }
  return groupes
}

const plusDeUne = (groupes: ReadonlyMap<string, ReadonlySet<string>>): number =>
  [...groupes.values()].filter((groupe) => groupe.size > 1).length

interface EntreeDeLaMesure {
  demandes: readonly DemandeDeLaCarte[]
  lignes: readonly LigneDeFiche[]
  calculeA: number
}

export function mesurerLesEcarts(entree: EntreeDeLaMesure): BilanDesEcarts {
  return comparer(entree).bilan
}

/** Le bilan ET la liste complète des écarts : le bilan ne garde que le détail, la suite en a besoin. */
function comparer(entree: EntreeDeLaMesure): {
  bilan: BilanDesEcarts
  ecarts: EcartDEtat[]
  manquantes: DemandeDeLaCarte[]
} {
  const { demandes, lignes } = entree
  const parMessage = new Map(
    lignes.map((ligne) => [cleDuJournal(ligne.conversationId, ligne.messageId), ligne])
  )
  const depuis = debutDesFiches(lignes)

  const retrouvees = new Set<string>()
  const ecarts: EcartDEtat[] = []
  const manquantes: DemandeDeLaCarte[] = []
  let demandesComparees = 0
  let enAccord = 0
  let enCours = 0
  let questions = 0

  for (const demande of demandes) {
    const cle = demande.messageId
      ? cleDuJournal(demande.conversationId, demande.messageId)
      : undefined
    const ligne = cle ? parMessage.get(cle) : undefined
    if (ligne && cle) retrouvees.add(cle)
    // Sans fiche et plus ancienne que la première : elle n'a jamais eu l'occasion d'en avoir une.
    if (
      !ligne &&
      (depuis === null ||
        demande.debut === undefined ||
        !Number.isFinite(demande.debut) ||
        demande.debut < depuis)
    )
      continue
    demandesComparees += 1
    if (demande.statut === 'en-cours') enCours += 1
    else if (demande.besoin?.nature === 'aucun') questions += 1
    else if (ligne) {
      if (ligne.etat === demande.statut) enAccord += 1
      else
        ecarts.push({
          conversationId: demande.conversationId,
          messageId: ligne.messageId,
          titre: demande.titre,
          fiche: ligne.fiche,
          etatDeLaFiche: ligne.etat,
          constatDeLaFiche: ligne.constat,
          etatDuBoard: demande.statut,
          constatDuBoard: demande.constat,
          ...(demande.motifArret ? { motifArretDuBoard: demande.motifArret } : {})
        })
    } else manquantes.push(demande)
  }

  const bilan: BilanDesEcarts = {
    v: 1,
    calculeA: entree.calculeA,
    depuis,
    demandesComparees,
    enAccord,
    enCours,
    questions,
    ecartsDEtat: { total: ecarts.length, detail: ecarts.slice(0, DETAIL_MAX) },
    sansFiche: {
      total: manquantes.length,
      detail: manquantes.slice(0, DETAIL_MAX).map((demande) => ({
        conversationId: demande.conversationId,
        ...(demande.messageId ? { messageId: demande.messageId } : {}),
        titre: demande.titre,
        etatDuBoard: demande.statut,
        nature: demande.besoin?.nature ?? 'sans-ligne'
      }))
    },
    lignesSansDemande: parMessage.size - retrouvees.size,
    fiches: new Set(lignes.map((ligne) => ligne.fiche)).size,
    suites: lignes.filter((ligne) => ligne.role === 'suite').length,
    // Une copie dans une branche reprend le classement de son original : ne pas le compter deux fois.
    classementsDeduits: lignes.filter(
      (ligne) => ligne.classement === 'deduit' && ligne.role !== 'copie'
    ).length,
    filsAPlusieursFiches: plusDeUne(
      compterParValeursDistinctes(lignes.map((l) => [l.conversationId, l.fiche]))
    ),
    fichesAPlusieursFils: plusDeUne(
      compterParValeursDistinctes(lignes.map((l) => [l.fiche, l.conversationId]))
    )
  }
  return { bilan, ecarts, manquantes }
}

/** La mesure de fin de tour : au plus une par délai, sans jamais retarder ni casser un tour. */
export function creerMesureDesEcarts(deps: {
  racine: string
  lireLaCarte: () => Promise<Pick<CarteDesBesoins, 'projets'>>
  lireLignes: () => Promise<readonly LigneDeFiche[]>
  maintenant?: () => number
  delaiMs?: number
  attendre?: (fn: () => void, ms: number) => void
  /** Sans cette fonction, la mesure reste une simple observation. */
  resynchroniser?: ResynchroniserLesFiches
}): { planifier: () => void; mesurer: () => Promise<BilanDesEcarts> } {
  const maintenant = deps.maintenant ?? Date.now
  const delaiMs = deps.delaiMs ?? DELAI_DE_MESURE_MS
  const attendre =
    deps.attendre ??
    ((fn: () => void, ms: number): void => {
      setTimeout(fn, ms).unref?.()
    })
  let planifiee = false

  async function mesurer(): Promise<BilanDesEcarts> {
    const [carte, lignes] = await Promise.all([deps.lireLaCarte(), deps.lireLignes()])
    const demandes = carte.projets.flatMap((projet) => projet.demandes)
    const premiere = comparer({ demandes, lignes, calculeA: maintenant() })
    let bilan = premiere.bilan
    // fix-ok: avec 73 absences et aucun écart d'état, la mesure ne déclenchait rien.
    // Le détail est tronqué et ne contient ni le texte entier ni le fil visé par une suite.
    if (deps.resynchroniser && (premiere.ecarts.length || premiere.manquantes.length)) {
      const corrigees = await deps.resynchroniser(premiere.ecarts, premiere.manquantes)
      // Une fin de tour a pu devancer le rattrapage dans la file d'écriture.
      if (corrigees > 0 || premiere.manquantes.length) {
        const relues = await deps.lireLignes()
        bilan = comparer({ demandes, lignes: relues, calculeA: maintenant() }).bilan
      }
    }
    const dossier = join(deps.racine, DOSSIER_DES_FICHES)
    await mkdir(dossier, { recursive: true })
    await writeFile(
      join(dossier, FICHIER_DES_ECARTS),
      `${JSON.stringify(bilan, null, 2)}\n`,
      'utf8'
    )
    return bilan
  }

  return {
    mesurer,
    planifier() {
      if (planifiee) return
      planifiee = true
      attendre(() => {
        planifiee = false
        mesurer().catch((erreur: unknown) =>
          console.warn(
            '[fiches] mesure des écarts impossible :',
            erreur instanceof Error ? erreur.message : erreur
          )
        )
      }, delaiMs)
    }
  }
}
