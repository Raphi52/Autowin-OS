import { MAX_QUESTION_COUNCIL, questionCouncil, type ModeleCouncil } from '../../shared/council'
import { estUnEnvoiDuModeAuto } from '../../shared/envoi-du-mode-auto'
import type { AutowinOS } from '../app/os'
import { withCostContext } from '../dashboards/cost'
import { isKnownAlias } from '../modeles/model-aliases'
import { CODEX_VALID_EFFORTS } from '../providers/codex'
import type { ProviderStatus } from '../providers/provider-status'
import type { ProviderRegistry } from '../providers/registry'
import { modeleCouncilSansOutil } from './council-appel'
import {
  MAX_CONTEXTE_COUNCIL,
  lireMembresCouncil,
  reunirCouncil,
  type MembreCouncilValide,
  type ResultatCouncil
} from './council'
import type { RunPilotChat } from './run-pilot-chat'

type Messages = Parameters<RunPilotChat>[1]
type Demande = { question: string; membres: MembreCouncilValide[] }

export function catalogueCouncil(
  catalogue: readonly ModeleCouncil[],
  statuts: readonly Pick<ProviderStatus, 'provider' | 'status'>[],
  registry: Pick<ProviderRegistry, 'describePrompt'>
): ModeleCouncil[] {
  const disponibles = new Set(
    statuts
      .filter((s) => s.status === 'authenticated' || s.status === 'installed-untested')
      .map((s) => s.provider)
  )
  return catalogue
    .filter(
      ({ provider, model }) =>
        disponibles.has(provider) &&
        model.trim() &&
        model !== 'default' &&
        !isKnownAlias(provider + '/' + model) &&
        (provider !== 'claude' || model.startsWith('claude-')) &&
        modeleCouncilSansOutil(registry, { provider, model })
    )
    .map(({ provider, model, reasoningEfforts }) => {
      // Le conseil impose Responses à Codex. Écarter les crans que cette voie convertirait.
      const efforts = reasoningEfforts?.filter(
        (e) => e !== 'none' && (provider !== 'codex' || CODEX_VALID_EFFORTS.has(e))
      )
      return { provider, model, ...(efforts && { reasoningEfforts: efforts }) }
    })
}

function porteCouncil(m?: Messages[number]): boolean {
  return (
    m?.council !== undefined ||
    (typeof m?.content === 'string' && questionCouncil(m.content) !== undefined)
  )
}

/** L'instruction artificielle de reprise masque la dernière demande du fil.
 * Elle ne doit pas permettre au pilote ordinaire de rejouer un conseil interrompu. */
export function viseCouncil(messages: Messages, continuation = false): boolean {
  const dernier = messages.at(-1)
  if (porteCouncil(dernier)) return true
  if (continuation || dernier?.role === 'assistant') {
    const historique = continuation ? messages.slice(0, -1) : messages
    return porteCouncil(historique.findLast((m) => m.role === 'user'))
  }
  return false
}

export function lireDemandeCouncil(
  dernier: Messages[number] | undefined,
  manuel: boolean
): Demande | { erreur: string } {
  if (!manuel || dernier?.automatique || estUnEnvoiDuModeAuto(dernier?.content))
    return {
      erreur: 'Le conseil exige un nouvel envoi manuel depuis le chat. Aucune reprise automatique.'
    }
  if (dernier?.role !== 'user' || typeof dernier.content !== 'string')
    return { erreur: 'Seul le dernier message utilisateur peut demander /council.' }
  const question = questionCouncil(dernier.content)
  if (question === undefined) return { erreur: 'Écris /council suivi de ta question.' }
  if (!question || question.length > MAX_QUESTION_COUNCIL)
    return {
      erreur: `Ajoute une question après /council (${MAX_QUESTION_COUNCIL.toLocaleString('fr')} caractères maximum).`
    }
  if (
    dernier.attachments !== undefined &&
    (!Array.isArray(dernier.attachments) || dernier.attachments.length)
  )
    return { erreur: 'Le conseil accepte uniquement du texte. Retire les pièces jointes.' }
  const membres = lireMembresCouncil(dernier.council)
  if (!membres)
    return {
      erreur: 'Choisis au moins trois modèles distincts avec un effort valide pour /council.'
    }
  return { question, membres }
}

/** On ne transmet que la parole déjà enregistrée, sans pièce, commande, journal ou fichier.
 * Le caractère excédentaire laisse au moteur le soin de signaler la coupe dans sa réponse. */
export function extraitCouncil(messages: readonly { role: string; content: string }[]): string {
  let extrait = ''
  for (let i = messages.length - 1; i >= 0 && extrait.length <= MAX_CONTEXTE_COUNCIL; i--) {
    const m = messages[i]
    if (m.content)
      extrait =
        (m.role === 'user' ? 'Utilisateur' : 'Assistant') +
        ' — ' +
        m.content.slice(-MAX_CONTEXTE_COUNCIL) +
        (extrait ? '\n' + extrait : '')
  }
  return extrait.slice(-MAX_CONTEXTE_COUNCIL - 1)
}

export async function consulterCouncil(
  os: Pick<AutowinOS, 'runChatTurn' | 'registry' | 'cost' | 'executionSupervisor'>,
  demande: Demande,
  contexte: string,
  conversationId: string,
  turnId: string,
  signal: AbortSignal,
  avancement: (message: string) => void
): Promise<ResultatCouncil> {
  const { registry } = os
  // Le registre choisit le compte du fil. Chaque appel porte son coût propre.
  // Enregistrer aussi le cumul du pilote ordinaire le compterait deux fois.
  return os.runChatTurn(demande.question, signal, () =>
    reunirCouncil({
      ...demande,
      contexte,
      signal: os.executionSupervisor.currentSignal() ?? signal,
      registry: {
        describePrompt: (id, messages, opts) =>
          registry.describePrompt(id, messages, { ...opts, conversationId, fastMode: false }),
        send: (id, messages, opts, flux) =>
          registry.send(id, messages, { ...opts, conversationId, fastMode: false }, flux)
      },
      cost: withCostContext(os.cost, { conversationId, turnId }),
      avancement
    })
  )
}
