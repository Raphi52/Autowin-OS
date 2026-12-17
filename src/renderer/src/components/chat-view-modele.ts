import { type OrchestratorModelOption, type RuntimeModel } from './chat-view-model'
import { texteFil, type ModeleDuFil } from './chat-view-outils'
import type { Conv } from './chat-view-types'
import { useTenirRefAJour } from './tenir-ref-a-jour'
import { useEffect, useRef, useState } from 'react'

// Fonctions extraites de ChatView.tsx telles quelles : chacune reçoit en premier argument les valeurs
// du rendu qui l'appelle, que lui passe son relais (même nom) dans ChatView.
/** Ce que le choix du modèle et du compte d'un fil lit de ChatView. */
export type ModeleCtx = {
  activeId: string | null
  busy: boolean
  compteNouveauFilRef: React.RefObject<string | null>
  modelChangePending: boolean
  modeleNouveauFilRef: React.RefObject<ModeleDuFil | null>
  modeleSousAgentsNouveauFilRef: React.RefObject<ModeleDuFil | null>
  orchestratorBindingRef: React.RefObject<ModeleDuFil | null>
  poserOrchestrateurDuStudio: (option: OrchestratorModelOption) => Promise<void>
  retenirModeleSousAgents: (modele: ModeleDuFil | null) => void
  setCompteError: React.Dispatch<React.SetStateAction<string | null>>
  setCompteNouveauFil: React.Dispatch<React.SetStateAction<string | null>>
  setConvs: React.Dispatch<React.SetStateAction<Conv[]>>
  setModelChangeError: React.Dispatch<React.SetStateAction<string | null>>
  setModelChangePending: React.Dispatch<React.SetStateAction<boolean>>
  setModeleNouveauFil: React.Dispatch<React.SetStateAction<ModeleDuFil | null>>
  setOrchestratorBinding: React.Dispatch<React.SetStateAction<ModeleDuFil | null>>
}

export type ChoixDeCreation = {
  modeleChoisi?: ModeleDuFil
  modeleSousAgents?: ModeleDuFil
}

/** Nettoie un modèle avant persistance : jamais de champs vides. */
export function normaliserModele(modele: ModeleDuFil | null | undefined): ModeleDuFil | undefined {
  const provider = modele?.provider?.trim()
  if (!provider) return undefined
  const model = modele?.model?.trim()
  const reasoningEffort = modele?.reasoningEffort?.trim()
  return {
    provider,
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {})
  }
}

const CLE_SOUS_AGENTS_NOUVEAU_FIL = 'autowin.chat.modeleSousAgentsNouveauFil'

function lireModeleSousAgentsMemorise(): ModeleDuFil | null {
  try {
    const lu = window.localStorage.getItem(CLE_SOUS_AGENTS_NOUVEAU_FIL)
    return (lu && normaliserModele(JSON.parse(lu) as ModeleDuFil | null)) || null
  } catch {
    return null
  }
}

/** Même contrôle que la création côté main, qui refuse le fil entier sur un modèle qu'elle ne sert plus. */
function modeleServi(modele: ModeleDuFil, catalogue: readonly RuntimeModel[]): boolean {
  return catalogue.some(
    (item) =>
      item.provider === modele.provider &&
      (!modele.model || item.model === modele.model || item.id === modele.model) &&
      (!modele.reasoningEffort || item.reasoningEfforts?.includes(modele.reasoningEffort))
  )
}

/**
 * LE DERNIER MODÈLE DE SOUS-AGENTS CHOISI VAUT POUR LES FILS SUIVANTS, comme celui du chat et le
 * dossier de travail : choisi dans un fil ou avant sa création, il reste jusqu'au choix suivant, d'une
 * session à l'autre. `null` = « Identique au chat ». L'en-tête du fil neuf l'annonce avant le premier
 * message. Les fils déjà créés gardent le leur.
 *
 * Un modèle que le catalogue ne sert plus est ignoré sans être oublié : un fournisseur déconnecté un
 * moment ne bloque pas les fils neufs, et le choix revient avec lui.
 */
export function useModeleSousAgentsNouveauFil(
  catalogue: readonly RuntimeModel[],
  catalogueCharge: boolean
): {
  modeleSousAgentsNouveauFil: ModeleDuFil | null
  modeleSousAgentsNouveauFilRef: React.RefObject<ModeleDuFil | null>
  retenirModeleSousAgents: (modele: ModeleDuFil | null) => void
} {
  const [dernierChoix, setDernierChoix] = useState(lireModeleSousAgentsMemorise)
  const modeleSousAgentsNouveauFil =
    dernierChoix && catalogueCharge && !modeleServi(dernierChoix, catalogue) ? null : dernierChoix
  const modeleSousAgentsNouveauFilRef = useRef<ModeleDuFil | null>(null)
  useTenirRefAJour(modeleSousAgentsNouveauFilRef, modeleSousAgentsNouveauFil)
  const retenirModeleSousAgents = (modele: ModeleDuFil | null): void => {
    modeleSousAgentsNouveauFilRef.current = modele
    setDernierChoix(modele)
    if (modele) window.localStorage.setItem(CLE_SOUS_AGENTS_NOUVEAU_FIL, JSON.stringify(modele))
    else window.localStorage.removeItem(CLE_SOUS_AGENTS_NOUVEAU_FIL)
  }
  return { modeleSousAgentsNouveauFil, modeleSousAgentsNouveauFilRef, retenirModeleSousAgents }
}

/**
 * Modèles à graver dès la création d'un nouveau fil : le modèle Chat courant
 * (armé sur le fil neuf, sinon dernier modèle choisi de l'application) et le dernier
 * modèle choisi pour les sous-agents.
 */
export function choixDeCreationDuFil(ctx: ModeleCtx): ChoixDeCreation {
  const modeleChoisi = normaliserModele(
    ctx.modeleNouveauFilRef.current ?? ctx.orchestratorBindingRef.current
  )
  const modeleSousAgents = normaliserModele(ctx.modeleSousAgentsNouveauFilRef.current)
  return {
    ...(modeleChoisi ? { modeleChoisi } : {}),
    ...(modeleSousAgents ? { modeleSousAgents } : {})
  }
}

/**
 * MODÈLE PAR CONVERSATION (Option C) : chaque conversation grave son propre modèle Chat dès sa
 * création et ne bascule jamais quand on change de modèle ailleurs. Changer le modèle Chat d'une
 * conversation (ou d'un fil neuf) met aussi à jour le dernier modèle choisi (`setRole('orchestrator', ...)`)
 * pour préremplir les *nouvelles* conversations.
 */
export async function poserOrchestrateurDuStudio(
  ctx: ModeleCtx,
  option: OrchestratorModelOption
): Promise<void> {
  const { orchestratorBindingRef, setModelChangeError, setOrchestratorBinding } = ctx
  try {
    // `setRole` met à jour le modèle orchestrateur par défaut pour les nouvelles conversations
    // et prévient les écrans (`scope: 'roles'`). Les fils déjà créés gardent leur `modeleChoisi`.
    await window.api.setRole('orchestrator', option.provider, option.model, option.reasoningEffort)
    const suivant: ModeleDuFil = {
      provider: option.provider,
      ...(option.model ? { model: option.model } : {}),
      ...(option.reasoningEffort ? { reasoningEffort: option.reasoningEffort } : {})
    }
    orchestratorBindingRef.current = suivant
    setOrchestratorBinding(suivant)
  } catch (error) {
    setModelChangeError(
      texteFil('modele.studioNonMisAJour', {
        raison: error instanceof Error ? error.message : String(error)
      })
    )
  }
}

export async function changerModeleDuFil(
  ctx: ModeleCtx,
  option: OrchestratorModelOption
): Promise<void> {
  const {
    activeId,
    busy,
    modelChangePending,
    modeleNouveauFilRef,
    poserOrchestrateurDuStudio,
    setConvs,
    setModelChangeError,
    setModelChangePending,
    setModeleNouveauFil
  } = ctx
  if (busy || modelChangePending) return
  setModelChangeError(null)
  const choisi: ModeleDuFil = {
    provider: option.provider,
    model: option.model,
    ...(option.reasoningEffort ? { reasoningEffort: option.reasoningEffort } : {})
  }
  if (!activeId) {
    modeleNouveauFilRef.current = choisi
    setModeleNouveauFil(choisi)
    await poserOrchestrateurDuStudio(option)
    return
  }
  const cible = activeId
  setModelChangePending(true)
  try {
    if (!window.api.conversationSetModel)
      // Le pont (preload) n'est relu qu'au démarrage : une app lancée avant ce changement ne le
      // connaît pas. On le DIT au lieu d'écrire le défaut global à la place.
      throw new Error(texteFil('modele.redemarrer'))
    const retenu = await window.api.conversationSetModel(
      cible,
      option.provider,
      option.model,
      option.reasoningEffort
    )
    setConvs((courant) =>
      courant.map((conv) => (conv.id === cible && retenu ? { ...conv, modeleChoisi: retenu } : conv))
    )
    // Efface un éventuel ancien choix armé pour « Nouveau fil » : le dernier choix prime désormais.
    modeleNouveauFilRef.current = null
    setModeleNouveauFil(null)
    await poserOrchestrateurDuStudio(option)
  } catch (error) {
    setModelChangeError(
      texteFil('modele.changementNonEnregistre', {
        raison: error instanceof Error ? error.message : String(error)
      })
    )
  } finally {
    setModelChangePending(false)
  }
}

/**
 * Modèle des sous-agents propre à cette conversation (`option === null` = « Identique au chat »).
 * Préremplit aussi les *nouvelles* conversations ; ne déplace jamais celles déjà créées, ni le modèle
 * Chat par défaut des nouveaux fils.
 */
export async function changerModeleSousAgentsDuFil(
  ctx: ModeleCtx,
  option: OrchestratorModelOption | null
): Promise<void> {
  const {
    activeId,
    busy,
    modelChangePending,
    retenirModeleSousAgents,
    setConvs,
    setModelChangeError,
    setModelChangePending
  } = ctx
  if (busy || modelChangePending) return
  setModelChangeError(null)
  const choisi = normaliserModele(option) ?? null
  if (!activeId) {
    retenirModeleSousAgents(choisi)
    return
  }
  const cible = activeId
  setModelChangePending(true)
  try {
    if (!window.api.conversationSetSubagentModel) throw new Error(texteFil('modele.redemarrer'))
    const retenu = await window.api.conversationSetSubagentModel(
      cible,
      option ? option.provider : null,
      option?.model,
      option?.reasoningEffort
    )
    setConvs((courant) =>
      courant.map((conv) => {
        if (conv.id !== cible) return conv
        if (retenu) return { ...conv, modeleSousAgents: retenu }
        const { modeleSousAgents: _retire, ...reste } = conv
        return reste
      })
    )
    retenirModeleSousAgents(choisi)
  } catch (error) {
    setModelChangeError(
      texteFil('modele.changementNonEnregistre', {
        raison: error instanceof Error ? error.message : String(error)
      })
    )
  } finally {
    setModelChangePending(false)
  }
}

/** Pose le compte armé sur le fil qui vient de naître, puis le vide. Un échec se dit, sans bloquer. */
export async function poserCompteArme(ctx: ModeleCtx, conversationId: string): Promise<void> {
  const { compteNouveauFilRef, setCompteError, setCompteNouveauFil } = ctx
  const arme = compteNouveauFilRef.current
  if (!arme) return
  compteNouveauFilRef.current = null
  setCompteNouveauFil(null)
  try {
    await window.api.conversationSetClaudeAccount?.(conversationId, arme)
  } catch (error) {
    setCompteError(error instanceof Error ? error.message : String(error))
  }
}

/**
 * Finalise le figeage des modèles sur le fil qui vient de naître et vide le modèle Chat armé ; celui
 * des sous-agents reste, pour le fil neuf suivant.
 * Si `conversationsCreate` a déjà gravé `modeleChoisi`/`modeleSousAgents`, ne refait pas d'IPC ;
 * sinon (preload antérieur au redémarrage), complète par `conversationSetModel` / `conversationSetSubagentModel`.
 */
export async function poserModeleArme(
  ctx: ModeleCtx,
  creee: Pick<Conv, 'id' | 'modeleChoisi' | 'modeleSousAgents'>,
  choix: ChoixDeCreation
): Promise<ChoixDeCreation> {
  const { modeleNouveauFilRef, setConvs, setModelChangeError, setModeleNouveauFil } = ctx
  modeleNouveauFilRef.current = null
  setModeleNouveauFil(null)

  let modeleChoisi = creee.modeleChoisi
  if (!modeleChoisi && choix.modeleChoisi && window.api.conversationSetModel) {
    try {
      const retenu = await window.api.conversationSetModel(
        creee.id,
        choix.modeleChoisi.provider,
        choix.modeleChoisi.model,
        choix.modeleChoisi.reasoningEffort
      )
      if (retenu) modeleChoisi = retenu
    } catch (error) {
      setModelChangeError(
        texteFil('modele.nonEnregistreNouveauFil', {
          raison: error instanceof Error ? error.message : String(error)
        })
      )
    }
  }

  let modeleSousAgents = creee.modeleSousAgents
  if (!modeleSousAgents && choix.modeleSousAgents && window.api.conversationSetSubagentModel) {
    try {
      const retenu = await window.api.conversationSetSubagentModel(
        creee.id,
        choix.modeleSousAgents.provider,
        choix.modeleSousAgents.model,
        choix.modeleSousAgents.reasoningEffort
      )
      if (retenu) modeleSousAgents = retenu
    } catch (error) {
      setModelChangeError(
        texteFil('modele.sousAgentsNonEnregistreNouveauFil', {
          raison: error instanceof Error ? error.message : String(error)
        })
      )
    }
  }

  if (modeleChoisi || modeleSousAgents) {
    setConvs((courant) =>
      courant.map((conv) =>
        conv.id === creee.id
          ? {
              ...conv,
              ...(modeleChoisi ? { modeleChoisi } : {}),
              ...(modeleSousAgents ? { modeleSousAgents } : {})
            }
          : conv
      )
    )
  }
  return {
    ...(modeleChoisi ? { modeleChoisi } : {}),
    ...(modeleSousAgents ? { modeleSousAgents } : {})
  }
}

// Extrait de ChatView.tsx tel quel, sans changement de comportement.
export type ComptesClaudeCtx = {
  activeId: string | null
  compteBusy: boolean
  setCompteBusy: React.Dispatch<React.SetStateAction<boolean>>
  setCompteError: React.Dispatch<React.SetStateAction<string | null>>
  setCompteNouveauFil: React.Dispatch<React.SetStateAction<string | null>>
  setComptesClaude: React.Dispatch<
    React.SetStateAction<{
      activeId: string
      accounts: {
        id: string
        displayName: string
        tier?: string | undefined
        email?: string | undefined
      }[]
    } | null>
  >
  setConvs: React.Dispatch<React.SetStateAction<Conv[]>>
}

/** Les comptes Claude proposés au fil : chargés au montage (avec reprise), et le choix d'un compte. */
// Type de retour inféré : l'objet des valeurs que ChatView.tsx relit après l'appel.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function useComptesClaude(ctx: ComptesClaudeCtx) {
  const {
    activeId,
    compteBusy,
    setCompteBusy,
    setCompteError,
    setCompteNouveauFil,
    setComptesClaude,
    setConvs
  } = ctx
  useEffect(() => {
    // Differe d'une micro-tache et appel OPTIONNEL, comme dans Routage : un preload plus ancien
    // que le renderer ne doit pas produire de rejet non gere, et un `setState` atteint
    // synchronement depuis un effet declenche des rendus en cascade.
    // UN SEUL ESSAI NE SUFFIT PAS. Vecu le 2026-09-12 : quand cet appel echoue au demarrage (main
    // pas encore pret, preload plus ancien qu'un renderer recharge a chaud), la liste restait nulle
    // POUR TOUTE LA SESSION et le bloc « Compte » disparaissait de la pop-up, sans aucun message.
    let annule = false
    let essais = 0
    const charger = async (): Promise<void> => {
      if (annule) return
      const payload = await window.api.claudeAccounts?.().catch(() => null)
      if (annule) return
      if (payload && payload.accounts.length > 0) {
        setComptesClaude(payload)
        return
      }
      essais += 1
      if (essais < 5) setTimeout(() => void charger(), 1000 * essais)
    }
    void Promise.resolve().then(charger)
    return () => {
      annule = true
    }
    // Setter (`useState`) de ChatView.tsx : stable, l'effet ne tourne toujours qu'au montage.
  }, [setComptesClaude])

  /**
   * LE COMPTE CLAUDE DE LA CONVERSATION, QUI DEVIENT AUSSI CELUI DES FILS NEUFS.
   *
   * Le choix est memorise sur la conversation ouverte (`conversationSetClaudeAccount`), ou arme pour
   * le fil qui va naitre : chaque appel du fil lit ce compte sur la conversation (`claudeCompteDuFil`),
   * aucun autre fil ne peut le lui changer. Il devient ENSUITE le compte de l'application, celui des
   * fils sans choix propre. Sans cette bascule (retiree le 28/11/2026), chaque fil neuf repartait sur
   * le compte par defaut : 64 fils sur 72 du 28/11 au 03/12, et l'utilisateur rechoisissait son compte
   * a chaque fil (conv-2326). L'incident qui l'avait fait retirer (des lots d'un plan au chef epingle
   * sur le compte pro, passes sur le perso choisi ailleurs) ne revient pas : un lot sans choix suit
   * son chef (`compteRetenuDuFil`, main), pas le compte de l'application.
   */
  const choisirCompteDeConversation = async (accountId: string): Promise<void> => {
    if (compteBusy) return
    setCompteBusy(true)
    setCompteError(null)
    try {
      // Sans conversation ouverte, le choix est ARME pour le fil qui va naitre.
      if (activeId) await window.api.conversationSetClaudeAccount?.(activeId, accountId)
      else setCompteNouveauFil(accountId)
      const payload = await window.api.claudeAccountSwitch?.(accountId)
      if (payload) setComptesClaude(payload)
      if (activeId)
        setConvs((courant) =>
          courant.map((conv) =>
            conv.id === activeId ? { ...conv, claudeAccountId: accountId } : conv
          )
        )
      window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
    } catch (error) {
      setCompteError(error instanceof Error ? error.message : String(error))
    } finally {
      setCompteBusy(false)
    }
  }
  return { choisirCompteDeConversation }
}
