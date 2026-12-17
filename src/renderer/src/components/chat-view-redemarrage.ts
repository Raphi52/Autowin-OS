import { useEffect, useEffectEvent, useRef } from 'react'
import {
  attenteFichierAReprendre,
  deciderRelanceAuto,
  dernierTourEstUnScout
} from './chat-auto-mode'
import { reprendreToutesApresRedemarrage } from './chat-reprise'
import {
  arreterPourCeFil,
  avancementDuFil,
  programmerRelanceAuto,
  type BoucleAutoCtx
} from './chat-view-boucle-auto'
import type { ToursEtEnvoiCtx } from './chat-view-envoi'
import { hydraterFilStocke } from './chat-view-outils'
import type { Conv, Msg, SendOptions } from './chat-view-types'

/**
 * CE QU'UN REDÉMARRAGE A COUPÉ, repris UNE FOIS par démarrage : les attentes de fichier des fils
 * armés, puis la consigne laissée par `restart_app`. Les fils coupés par le quota se reprennent
 * ailleurs (`chat-view-reprise.ts`), sur un clic.
 */
type RedemarrageCtx = BoucleAutoCtx &
  Pick<
    ToursEtEnvoiCtx,
    | 'convs'
    | 'enqueueMessage'
    | 'loadConv'
    | 'nextQueueEntryIdRef'
    | 'setConversationBusy'
    | 'setDirectiveReceipt'
  >

/** Le fil relu du disque, et gardé en mémoire. `null` : illisible, on ne reprend rien à l'aveugle. */
async function relireLeFil(
  { liveMessagesRef }: Pick<ToursEtEnvoiCtx, 'liveMessagesRef'>,
  id: string
): Promise<Msg[] | null> {
  let relu: Msg[]
  try {
    const detail = (await window.api.conversation(id)) as Conv | null
    relu = hydraterFilStocke(detail?.messages ?? [])
  } catch {
    return null
  }
  // Un fil rempli entre-temps (tour lancé, fil ouvert) garde SA version.
  const recent = liveMessagesRef.current.get(id)
  if (recent && recent.length > 0) return recent
  liveMessagesRef.current.set(id, relu)
  return relu
}

async function reprendreLAttente(ctx: RedemarrageCtx, id: string): Promise<void> {
  const connu = ctx.liveMessagesRef.current.get(id)
  const fil = connu && connu.length > 0 ? connu : await relireLeFil(ctx, id)
  if (!fil) return
  // Devenu le fil affiché entre-temps : son premier passage s'en charge.
  const rendu = ctx.dernierRendu.current
  if (id === rendu.activeId || !rendu.autoArmePour(id)) return
  if (ctx.autoProgrammeesRef.current.has(id) || ctx.busyConversationsRef.current.has(id)) return
  const decision = attenteFichierAReprendre({
    depotPresent: ctx.depotPresent,
    actif: true,
    occupe: false,
    fil,
    brouillonPresent: false,
    tourEstUnScout: dernierTourEstUnScout(fil),
    relancesDifferees: ctx.autoDiffereesRef.current.get(id) ?? 0,
    ...ctx.gardeChaine(id)
  })
  if (decision) programmerRelanceAuto(ctx, id, decision)
}

/**
 * LES ATTENTES DE FICHIER DES FILS ARMÉS NON AFFICHÉS, reprises au démarrage (2026-09-26 :
 * « après un redémarrage, ∞ reprend tout seul l'attente d'un fichier encore attendu »).
 *
 * La surveillance d'un « quand X existe » est un minuteur de l'écran : un redémarrage l'efface,
 * alors que ∞ est relu du stockage et reste allumé. Le fil affiché la reprend à son premier passage
 * (`attenteFichierAReprendre`) ; les autres fils armés, seulement ici. Rien n'est envoyé : on
 * reprogramme la sonde GRATUITE, qui n'envoie la suite que si le fichier existe.
 */
function reprendreLesAttentesDesFilsArmes(ctx: RedemarrageCtx): void {
  for (const id of ctx.autoConvs) {
    const affiche = id === ctx.dernierRendu.current.activeId
    if (id === '*' || affiche || !ctx.convs.some((c) => c.id === id)) continue
    void reprendreLAttente(ctx, id)
  }
}

/**
 * La reprise peut passer par la file si le tour tourne encore. Le contrôle doit donc avoir
 * lieu à l'envoi, à la sortie de la file, une fois la réponse complète disponible.
 */
export function reprisePermise(ctx: BoucleAutoCtx, id: string, consigne: string): boolean {
  const rendu = ctx.dernierRendu.current
  const decision = deciderRelanceAuto({
    actif: rendu.autoArmePour(id),
    occupe: false,
    fil: ctx.liveMessagesRef.current.get(id) ?? [],
    consigneDeReprise: consigne,
    dernierTourTraite: null,
    dernierPromptEnvoye: avancementDuFil(ctx, id).prompt,
    brouillonPresent: id === rendu.activeId && rendu.brouillonPresent,
    ...ctx.gardeChaine(id)
  })
  if (decision.action === 'arreter') arreterPourCeFil(ctx, id, decision)
  return decision.action === 'envoyer' && decision.texte === consigne
}

/**
 * REPRISE APRES UN REDEMARRAGE DEMANDE PAR L'AGENT (`restart_app`).
 *
 * Le main a deja efface la consigne en la rendant : une lecture à la fois, et la consigne emporte son
 * origine et le contrôle à rejouer en sortie de file.
 */
function reprendreLesConsignes(ctx: RedemarrageCtx): void {
  let redemarrage: SendOptions['redemarrage']
  void reprendreToutesApresRedemarrage({
    lire: async () => {
      const demande = await window.api.repriseEnAttente?.()
      if (demande) redemarrage = ctx.autoArmePour(demande.conversationId) ? 'auto' : 'simple'
      return demande ?? null
    },
    ouvrir: async (conversationId) => {
      const cible = ctx.convsRef.current.find((conversation) => conversation.id === conversationId)
      if (!cible) return false
      await ctx.loadConv(cible)
      return true
    },
    /*
     * L'AUTORITE, pas l'ecran (2026-10-23) : `loadConv` lance sa sonde sans l'attendre,
     * donc le fil paraissait libre alors que le main y tenait encore le tour qui avait appele
     * `restart_app`. La consigne partait, etait refusee, et se perdait.
     */
    tourEnCours: async (conversationId) => {
      if (ctx.busyConversationsRef.current.has(conversationId)) return true
      try {
        return (await window.api.pilotChatActive?.(conversationId))?.active === true
      } catch {
        return false
      }
    },
    mettreEnFile: (consigne, conversationId) => {
      // Fil ADOPTE comme occupe (meme geste que `reconcilierTourNonClos`) : la veille des tours le
      // relache a la vraie fin du tour repris, et cette transition draine la file. Le drapeau de
      // reprise du mode auto n'est PAS leve : c'est la consigne qui poursuit, pas la suite proposee
      // par le tour repris (le mode auto attend de toute facon une file vide).
      if (!ctx.busyConversationsRef.current.has(conversationId))
        ctx.setConversationBusy(conversationId, true)
      ctx.enqueueMessage(conversationId, consigne, undefined, undefined, { redemarrage })
      // La consigne attend EN VUE ; son recu part avec elle quand la file la relache.
      ctx.setDirectiveReceipt(
        conversationId,
        { id: ctx.nextQueueEntryIdRef.current++, text: consigne },
        'attente'
      )
    },
    envoyer: async (consigne, conversationId) => {
      // La chaine du mode auto REPREND ici : ce fil n'est pas « ouvert », il est poursuivi.
      ctx.autoRepriseApresRedemarrageRef.current = true
      await ctx.dernierRendu.current.send(consigne, {
        targetConversationId: conversationId,
        automatique: true,
        redemarrage,
        keepComposerDraft: true
      })
    }
  })
}

/**
 * Les deux reprises attendent que la liste des conversations soit chargee : elles visent des fils
 * precis, et les chercher avant que le store ait repondu les ferait passer pour disparus.
 */
export function useReprisesDuRedemarrage(ctx: RedemarrageCtx): void {
  const { convs } = ctx
  const attentesReprisesRef = useRef(false)
  const reprendreAttentes = useEffectEvent(() => reprendreLesAttentesDesFilsArmes(ctx))
  useEffect(() => {
    if (attentesReprisesRef.current || convs.length === 0) return
    attentesReprisesRef.current = true
    reprendreAttentes()
  }, [convs])
  const consignesReprisesRef = useRef(false)
  const reprendreConsignes = useEffectEvent(() => reprendreLesConsignes(ctx))
  useEffect(() => {
    if (consignesReprisesRef.current || convs.length === 0) return
    consignesReprisesRef.current = true
    reprendreConsignes()
  }, [convs])
}
