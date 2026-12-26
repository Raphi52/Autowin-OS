import type { ChatArtifact } from '../../../shared/artifacts'
import { FICHIERS_ECRITS_MAX } from '../../../shared/chat-turn'
import {
  COMMANDES_DE_CAPTURE,
  constatsRetenus,
  vertCouvreRouge
} from '../../../shared/preuve-du-tour'
import { constatsDeLaReponse, type Constat } from './carte-du-fil'
import type { ChatPart } from './chat-view-model'
import type { AsstMsg } from './chat-view-types'
import { texteChatExecution as t } from '../textes-ecrans/chat-execution'

/**
 * BILAN D'UN TOUR — ce qu'il a accompli, y compris quand il s'arrête mal.
 *
 * Vécu le 2026-08-19 : l'application a livré un correctif de production en DEUX commits fusionnés
 * dans `main`, puis son tour a été coupé. À l'écran, l'utilisateur n'a lu que « ⚠️ Le tour a échoué —
 * budget duree depasse (2700000 ms) ». Rien sur le travail livré. Son verdict, et il est juste : sans
 * compte rendu, un arrêt se lit comme un échec total — alors que deux commits étaient dans `main`.
 *
 * Le travail était SOUS LES YEUX du rendu : les actions du tour vivent dans le même message que
 * l'erreur. Il n'y avait rien à aller chercher, juste à le dire.
 *
 * Ce module ne DÉDUIT rien : il compte ce qui porte une issue, et distingue explicitement les actions
 * dont on ne sait pas si elles ont abouti — un tour tué en laisse toujours. Une action sans issue
 * n'est JAMAIS comptée en réussite.
 */
export interface BilanTour {
  reussies: string[]
  echouees: string[]
  /** Actions dont l'issue n'est jamais revenue — un tour coupé en laisse. */
  sansIssue: number
}

/** Libellé court d'une action : son nom, plus ce qui l'identifie quand c'est disponible. */
function libelle(name: string, data: unknown): string {
  const enregistrement =
    data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined
  const precision =
    typeof enregistrement?.path === 'string'
      ? enregistrement.path
      : typeof enregistrement?.command === 'string'
        ? enregistrement.command
        : undefined
  return precision ? `${name} ${precision}` : name
}

export function bilanDuTour(parts: readonly ChatPart[]): BilanTour {
  const reussies: string[] = []
  const echouees: string[] = []
  let sansIssue = 0
  for (const part of parts) {
    if (part.kind !== 'action') continue
    const texte = libelle(part.name, part.data)
    if (part.ok === true) reussies.push(texte)
    else if (part.ok === false) echouees.push(texte)
    else sansIssue += 1
  }
  return { reussies, echouees, sansIssue }
}

/** Combien de libellés on cite avant de s'arrêter : le bilan doit rester lisible d'un coup d'œil. */
const CITES_MAX = 3

function citer(libelles: readonly string[]): string {
  const uniques = [...new Set(libelles)]
  const cites = uniques.slice(0, CITES_MAX).join(' · ')
  const reste = uniques.length - CITES_MAX
  return reste > 0 ? t('tour.et-autres', { cites, reste }) : cites
}

/**
 * Phrase de bilan, ou `undefined` s'il n'y a RIEN à dire — un tour qui n'a rien fait ne doit pas
 * recevoir une ligne rassurante qui laisse croire le contraire.
 */
export function formaterBilan(bilan: BilanTour): string | undefined {
  const morceaux: string[] = []
  if (bilan.reussies.length > 0) {
    const n = bilan.reussies.length
    morceaux.push(
      t(n > 1 ? 'tour.reussies.n' : 'tour.reussies.un', { n, liste: citer(bilan.reussies) })
    )
  }
  if (bilan.echouees.length > 0) {
    const n = bilan.echouees.length
    morceaux.push(
      t(n > 1 ? 'tour.echouees.n' : 'tour.echouees.un', { n, liste: citer(bilan.echouees) })
    )
  }
  if (bilan.sansIssue > 0) {
    morceaux.push(t('tour.sans-issue', { n: bilan.sansIssue }))
  }
  return morceaux.length > 0 ? t('tour.avant-arret', { morceaux: morceaux.join(' | ') }) : undefined
}

export type EtatDePreuve = 'rouge' | 'inconnu' | 'vert'

export interface LigneDePreuve {
  /** Une orchestration n'est pas un test : elle se compte à part. */
  nature: 'test' | 'execution'
  etat: EtatDePreuve
  /** La commande et son résultat ; pour une issue inconnue, la commande seule. */
  libelle: string
}

/** Une capture réussie : son image quand le fil la garde, sinon l'outil ou la commande lancée. */
export type CaptureDePreuve = { image: ChatArtifact } | { origine: string }

export interface PreuvesDuTour {
  /** Les rouges d'abord : c'est ce qui reste à traiter. */
  lignes: LigneDePreuve[]
  captures: CaptureDePreuve[]
  fichiers: number
  /** La liste des fichiers a atteint son plafond : il y en a peut-être plus. */
  fichiersPlafonnes: boolean
}

const ORDRE: Record<EtatDePreuve, number> = { rouge: 0, inconnu: 1, vert: 2 }

function ligneDuConstat(constat: Constat): LigneDePreuve {
  return {
    nature: constat.cle === 'orchestrate' ? 'execution' : 'test',
    // Tout ce qui n'est ni vert ni rouge (une exécution interrompue) reste inconnu.
    etat: constat.etat === 'ok' ? 'vert' : constat.etat === 'failed' ? 'rouge' : 'inconnu',
    libelle: constat.issue.label
  }
}

/** Les vérifications sans issue lue, moins celles qu'une issue plus récente a remplacées. */
function sansIssueLue(message: AsstMsg, constats: readonly Constat[]): LigneDePreuve[] {
  const auTerminal = new Map<string, LigneDePreuve>()
  for (const { commande, at } of message.autresPreuves?.sansIssue ?? []) {
    const remplacee = constats.some(
      (constat) =>
        constat.commande !== undefined &&
        (constat.at ?? Number.NEGATIVE_INFINITY) > (at ?? Number.NEGATIVE_INFINITY) &&
        (constat.commande === commande ||
          (constat.etat === 'ok' && vertCouvreRouge(constat.commande, commande)))
    )
    if (!remplacee) auTerminal.set(commande, { nature: 'test', etat: 'inconnu', libelle: commande })
  }
  // Un `verify` ou une exécution que le tour a quitté avant son résultat.
  const quittees = message.parts.flatMap((part): LigneDePreuve[] =>
    part.kind === 'action' &&
    part.ok === undefined &&
    part.data === undefined &&
    (part.name === 'verify' || part.name === 'orchestrate')
      ? [
          {
            nature: part.name === 'verify' ? 'test' : 'execution',
            etat: 'inconnu',
            libelle: part.name
          }
        ]
      : []
  )
  return [...auTerminal.values(), ...quittees]
}

function capturesDuTour(message: AsstMsg): CaptureDePreuve[] {
  const images = message.parts.flatMap((part): CaptureDePreuve[] =>
    part.kind === 'artifact' &&
    part.artifact.kind === 'image' &&
    COMMANDES_DE_CAPTURE.has(part.artifact.source.tool ?? '')
      ? [{ image: part.artifact }]
      : []
  )
  const outilsAvecImage = new Set(
    images.map((capture) => ('image' in capture ? capture.image.source.tool : undefined))
  )
  // Un bureau caché ne pose pas son image dans le fil : sa capture se nomme, sans vignette.
  const sansImage = message.parts.flatMap((part): CaptureDePreuve[] =>
    part.kind === 'action' &&
    part.ok === true &&
    COMMANDES_DE_CAPTURE.has(part.name) &&
    !outilsAvecImage.has(part.name)
      ? [{ origine: part.name }]
      : []
  )
  const auTerminal = (message.autresPreuves?.captures ?? []).map((origine) => ({ origine }))
  return [...images, ...sansImage, ...auTerminal]
}

/**
 * LES PREUVES D'UN TOUR QUI A MODIFIÉ DES FICHIERS, tirées des seuls faits que l'app a constatés,
 * jamais du texte de l'agent. Les issues et leur couverture sont celles du Board
 * (`constatsDeLaReponse`, `constatsRetenus`) : les deux ne peuvent pas se contredire.
 *
 * `undefined` = rien à afficher : tour en cours, tour qui n'a rien modifié, ou faits inconnus. Sans
 * preuve trouvée, « aucune preuve » ne se dit que si le tour est allé au bout ET que le relevé de ses
 * commandes existe (`autresPreuves`) : un ancien message ne prouve pas une absence.
 */
export function preuvesDuTour(message: AsstMsg): PreuvesDuTour | undefined {
  const fichiers = message.fichiersEcrits?.length ?? 0
  if (!message.done || fichiers === 0) return undefined
  const constats = constatsDeLaReponse(message)
  const lignes = [
    ...constatsRetenus(constats).map(ligneDuConstat),
    ...sansIssueLue(message, constats)
  ].sort((a, b) => ORDRE[a.etat] - ORDRE[b.etat])
  const captures = capturesDuTour(message)
  if (
    lignes.length === 0 &&
    captures.length === 0 &&
    (message.status !== 'completed' || !message.autresPreuves)
  )
    return undefined
  return { lignes, captures, fichiers, fichiersPlafonnes: fichiers >= FICHIERS_ECRITS_MAX }
}

/** Les morceaux de la ligne repliée : le rouge en tête, les fichiers en dernier. */
export function resumeDesPreuves(
  preuves: PreuvesDuTour
): { etat: EtatDePreuve | 'aucune' | 'neutre'; texte: string }[] {
  const morceaux: ReturnType<typeof resumeDesPreuves> = []
  for (const etat of ['rouge', 'inconnu', 'vert'] as const)
    for (const nature of ['execution', 'test'] as const) {
      const n = preuves.lignes.filter((l) => l.etat === etat && l.nature === nature).length
      if (n > 0)
        morceaux.push({ etat, texte: t(`preuves.${nature}.${etat}.${n > 1 ? 'n' : 'un'}`, { n }) })
    }
  const captures = preuves.captures.length
  if (captures > 0)
    morceaux.push({
      etat: 'neutre',
      texte: t(captures > 1 ? 'preuves.capture.n' : 'preuves.capture.un', { n: captures })
    })
  if (morceaux.length === 0) morceaux.push({ etat: 'aucune', texte: t('preuves.aucune') })
  morceaux.push({
    etat: 'neutre',
    texte: t(preuves.fichiers > 1 ? 'preuves.fichier.n' : 'preuves.fichier.un', {
      n: preuves.fichiersPlafonnes ? `${preuves.fichiers}+` : preuves.fichiers
    })
  })
  return morceaux
}
