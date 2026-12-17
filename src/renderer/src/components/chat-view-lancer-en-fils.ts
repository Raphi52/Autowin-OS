import { useEffect } from 'react'
import { texteDeLaTache, type FilPrevu } from '../../../shared/lancer-en-fils'
import type { ToursEtEnvoiCtx } from './chat-view-envoi'
import { texteDErreur } from './chat-view-envoi-etapes'
import { newestNotice, texteFil } from './chat-view-outils'
import type { Conv } from './chat-view-types'
import { useDernierRendu } from './dernier-rendu'
import {
  confirmerLancement,
  EVT_LANCER_EN_FILS,
  lancerAvecFilet,
  type ConfirmationDeLancement,
  type DemandeDeLancement,
  type FilLance,
  type SuiviDuLancement
} from './proposition-fils-evenements'

/**
 * « LANCER EN N FILS » (2026-10-25 — option A du cadrage
 * `fork-automatique-taches-independantes`). Le message de l'utilisateur portait plusieurs tâches
 * d'action. L'agent les a regroupées par fichiers communs (```aw-fils, `PropositionDeFils.tsx`),
 * et l'utilisateur a cliqué.
 *
 * « fils » : une BRANCHE du fil d'origine par groupe. Elle part du message de l'utilisateur qui
 * précède la carte, donc avec l'historique et le dossier de travail du fil. `create_conversation`
 * ne porte ni l'un ni l'autre. Chaque branche reçoit SA première tâche, et les suivantes du groupe
 * (mêmes fichiers) passent à la suite dans la même branche. Les branches travaillent dans le
 * dossier partagé, comme deux fils ouverts à la main. Une prévision de fichiers fausse est arrêtée
 * par la réservation des fichiers entre fils (`shared/reservation-fichiers.ts`), sans rien écraser.
 * « ici » : toutes les tâches à la suite, dans le fil d'origine.
 */
type LancerEnFilsCtx = Pick<
  ToursEtEnvoiCtx,
  | 'activeRef'
  | 'convsRef'
  | 'envoyerALaSuite'
  | 'ouvrirDansMosaique'
  | 'setAppNotice'
  | 'setConvs'
  | 'setConvViewMode'
>
type Envoi = { id: string; textes: string[] }

/**
 * Le message de l'utilisateur d'où partent les branches, ou le refus à montrer.
 *
 * Il se lit dans le fil STOCKÉ, pas dans la copie à l'écran : une réponse peinte en direct dans une
 * fenêtre que rien n'a relue n'a pas d'identifiant de message, ni la demande qui la précède
 * (relecture externe du 2026-10-25). Le TOUR, lui, est le même à l'écran et sur disque.
 */
async function pointDeDepart(
  demande: DemandeDeLancement,
  source: string
): Promise<{ ancre: string } | { refus: string }> {
  let filStocke: Array<{ role: string; messageId?: string; turnId?: string }>
  try {
    const detail = (await window.api.conversation(source)) as {
      messages?: typeof filStocke
    } | null
    filStocke = detail?.messages ?? []
  } catch (erreur) {
    return { refus: texteFil('fils.origineIllisible', { raison: texteDErreur(erreur) }) }
  }
  const parMessage = demande.messageId
    ? filStocke.findIndex((message) => message.messageId === demande.messageId)
    : -1
  const rangCarte =
    parMessage >= 0 || !demande.turnId
      ? parMessage
      : filStocke.findIndex(
          (message) => message.role === 'assistant' && message.turnId === demande.turnId
        )
  // Réponse introuvable sur disque = RIEN NE PART (3e relecture externe). Avant, le
  // lancement repartait en silence du DERNIER message de l'utilisateur de tout le fil, peut-être
  // écrit après la carte (« attends, ne fais rien »).
  if (rangCarte < 0) return { refus: texteFil('fils.reponseIntrouvable') }
  const ancre = filStocke
    .slice(0, rangCarte)
    .findLast((message) => message.role === 'user' && message.messageId)?.messageId
  return ancre ? { ancre } : { refus: texteFil('fils.messageIntrouvable') }
}

/** Une branche par groupe. Chaque échec se range dans `refus`, les autres groupes continuent. */
async function ouvrirLesBranches(
  plan: readonly FilPrevu[],
  source: string,
  ancre: string,
  lances: FilLance[]
): Promise<{ envois: Envoi[]; refus: string[] }> {
  const toutes = plan.flatMap((fil) => fil.taches)
  const envois: Envoi[] = []
  const refus: string[] = []
  for (const [rang, prevu] of plan.entries()) {
    const titre = prevu.taches.map((tache) => tache.titre).join(' + ')
    try {
      const branche = (await window.api.conversationsFork(source, ancre)) as Conv | undefined
      if (!branche?.id) {
        refus.push(texteFil('fils.brancheRefusee', { rang: rang + 1, titre }))
        continue
      }
      // Le titre est un confort : la branche EXISTE déjà. Un renommage refusé ne doit pas la
      // laisser vide dans la barre latérale, sans tâche (défaut 4 du juge).
      try {
        await window.api.conversationsRename?.(branche.id, titre)
      } catch {
        // La branche garde son titre « Copie de … » et reçoit quand même sa tâche.
      }
      const autres = toutes.filter((tache) => !prevu.taches.includes(tache))
      lances.push({ id: branche.id, titre })
      envois.push({
        id: branche.id,
        textes: prevu.taches.map((tache) => texteDeLaTache(tache, autres))
      })
    } catch (erreur) {
      refus.push(texteFil('fils.refus', { rang: rang + 1, titre, raison: texteDErreur(erreur) }))
    }
  }
  return { envois, refus }
}

/** La mosaïque montre le fil d'ORIGINE à gauche de ses branches : sa carte y porte le reçu et
 * les liens (demande du 2026-10-25). Déjà ouvert en mosaïque = laissé à sa place. */
async function montrerLesBranches(ctx: LancerEnFilsCtx, source: string): Promise<void> {
  // Rafraîchir la liste est un confort, pas une condition : les branches existent déjà. Une
  // liste en panne laissait les branches vides et la carte figée sur « Lancement demandé… »
  // (défaut 3 du juge).
  try {
    const fraiches = (await window.api.conversations()) as Conv[]
    ctx.convsRef.current = fraiches
    ctx.setConvs(fraiches)
  } catch {
    // La barre latérale se mettra à jour au prochain rafraîchissement diffusé par le main.
  }
  ctx.setConvViewMode('mosaic')
  await ctx.ouvrirDansMosaique(source)
}

/**
 * L'avis compte ce qui est PARTI, pas ce qui était prévu : il annonçait « 0 fil lancé… Coût :
 * N tours » quand toutes les branches étaient refusées, et le coût des branches refusées lors d'un
 * lancement partiel (4e relecture externe). Il dit la même chose que la carte.
 */
function avisDuLancement(
  lances: readonly FilLance[],
  envois: readonly Envoi[],
  refus: readonly string[]
): string {
  if (lances.length === 0)
    return texteFil('fils.rienParti', {
      raisons: refus.join(' · ') || texteFil('fils.aucuneBranche')
    })
  const parties = envois.reduce((somme, envoi) => somme + envoi.textes.length, 0)
  const phrases = [
    texteFil(lances.length > 1 ? 'fils.lances' : 'fils.lance', {
      n: lances.length,
      fils: lances.map((fil) => `${fil.titre} (${fil.id})`).join(' · ')
    })
  ]
  if (parties > lances.length) phrases.push(texteFil('fils.memesFichiers'))
  phrases.push(texteFil(parties > 1 ? 'fils.couts' : 'fils.cout', { n: parties }))
  if (refus.length) phrases.push(texteFil('fils.nonParti', { refus: refus.join(' · ') }))
  return phrases.join(' ')
}

async function lancerEnFils(
  ctx: LancerEnFilsCtx,
  demande: DemandeDeLancement,
  suivi: SuiviDuLancement
): Promise<void> {
  const annoncer = (text: string): void =>
    ctx.setAppNotice((current) => newestNotice(current, { text }))
  // `rienNestParti` : refus AVANT toute dépense, la carte rend ses boutons.
  const confirmer = (fils: FilLance[], refus: string[], rienNestParti = false): void => {
    const detail: ConfirmationDeLancement = {
      cle: demande.cle,
      mode: demande.mode,
      fils,
      ...(refus.length ? { refus } : {}),
      ...(rienNestParti ? { rienNestParti: true as const } : {})
    }
    confirmerLancement(detail)
    suivi.confirme = true
  }
  const source = demande.conversationId ?? ctx.activeRef.current
  const textes = demande.plan.flatMap((fil) => fil.taches).map((tache) => tache.demande)
  if (!source || textes.length === 0)
    return confirmer([], [texteFil('fils.origineIntrouvable')], true)
  if (demande.mode === 'ici' || demande.plan.length < 2) {
    ctx.envoyerALaSuite(source, textes)
    confirmer([], [])
    return annoncer(texteFil('fils.aLaSuite', { n: textes.length }))
  }
  const depart = await pointDeDepart(demande, source)
  if ('refus' in depart) return confirmer([], [depart.refus], true)
  // Partagée avec le filet (`lancerAvecFilet`) : une erreur imprévue nomme les fils déjà ouverts.
  const lances: FilLance[] = suivi.fils
  const { envois, refus } = await ouvrirLesBranches(demande.plan, source, depart.ancre, lances)
  if (lances.length > 0) await montrerLesBranches(ctx, source)
  for (const envoi of envois) {
    await ctx.ouvrirDansMosaique(envoi.id)
    ctx.envoyerALaSuite(envoi.id, envoi.textes)
  }
  // Aucune branche créée : rien n'est parti, la carte rend ses boutons.
  confirmer(lances, refus, lances.length === 0)
  annoncer(avisDuLancement(lances, envois, refus))
}

export function useLancerEnFils(ctx: LancerEnFilsCtx): void {
  const lancerEnFilsRef = useDernierRendu(
    (demande: DemandeDeLancement, suivi: SuiviDuLancement): Promise<void> =>
      lancerEnFils(ctx, demande, suivi)
  )
  useEffect(() => {
    const surDemande = (event: Event): void => {
      const demande = (event as CustomEvent<DemandeDeLancement>).detail
      if (!demande?.plan) return
      // Dernier filet (`lancerAvecFilet`) : une erreur imprévue répond quand même à la carte, avec
      // les fils déjà ouverts ; un reçu déjà donné n'est jamais écrasé.
      void lancerAvecFilet((aLancer, suivi) => lancerEnFilsRef.current(aLancer, suivi), demande)
    }
    window.addEventListener(EVT_LANCER_EN_FILS, surDemande)
    return () => window.removeEventListener(EVT_LANCER_EN_FILS, surDemande)
  }, [lancerEnFilsRef])
}
