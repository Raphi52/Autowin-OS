import type { Bascule } from '../providers/bascule-auto'
import {
  avecLAcquis,
  cleDeCible,
  noterLEchec,
  resultatAvecLAcquis,
  type Acquis,
  type ProviderRegistry
} from '../providers/registry'
import {
  ProviderCallError,
  type ExecutionEvidence,
  type Message,
  type SendOptions,
  type SendResult,
  type StreamChunk
} from '../providers/types'
import { registreQuiEnvoieAvec } from './outils-du-lot'

/**
 * UN COMPTE VIDE NE COUPE PLUS UNE ÉTAPE DE RUN. Le registre relaie lui-même entre deux comptes du même
 * fournisseur ; quand il faut changer de fournisseur, ou quand du texte est déjà affiché, il confie la
 * cible à l'appelant (`ProviderCallError.basculeVers`). Sans ce module, cette erreur arrêtait le run et
 * le suspendait jusqu'à l'heure du compte vide, pendant qu'un autre compte pouvait répondre.
 *
 * Posé sur le registre du run, et non sur chaque appel : étape simple, membres en parallèle, découpage,
 * synthèse, juge et petits appels passent tous par le même `send`.
 */

/** L'appel raconté en entier, pour une cible qui n'a pas la session que l'étape reprenait. */
export interface EnvoiEntier {
  messages: Message[]
  opts: SendOptions
}

/**
 * `sansSession` : à fournir par un appel qui reprend une session. Sans lui, cet appel ne se rejoue pas
 * ailleurs : la cible recevrait une suite sans le début.
 */
type EnvoyerEnRelayant = (
  id: string,
  messages: Message[],
  opts?: SendOptions,
  onChunk?: (c: StreamChunk) => void,
  sansSession?: () => EnvoiEntier
) => Promise<SendResult>

export type RegistreDuRun = ProviderRegistry & { send: EnvoyerEnRelayant }

const TRAVAIL_DEJA_COMMENCE =
  "REPRISE APRÈS UNE COUPURE — un premier essai de cette étape a été coupé par le quota d'un compte, et il a déjà modifié des fichiers de ton dossier de travail. Relis leur état réel (git status, git diff) et continue à partir de là : ne refais pas ce qui est fait, ne défais pas ce qui est juste."

/** Le nouvel agent lit la même demande que le premier : sans ce mot, il recommencerait par-dessus. */
function avecLeTravailCommence(messages: Message[], preuves: ExecutionEvidence[]): Message[] {
  const dernier = messages.at(-1)
  if (!dernier || !preuves.some(({ kind }) => kind === 'mutation')) return messages
  return [
    ...messages.slice(0, -1),
    { ...dernier, content: `${dernier.content}\n\n${TRAVAIL_DEJA_COMMENCE}` }
  ]
}

/**
 * Chaque étape refait le même relais : une ligne suffit au run. Ni la phrase ni le couple de comptes ne
 * suffit seul. Le pourcentage de la première change à chaque relevé, et deux étapes de modèles différents
 * donnent deux couples pour la même phrase.
 */
export function basculeNouvelle(dites: Set<string>, { de, vers, phrase }: Bascule): boolean {
  const couple = `${cleDeCible(de)} → ${cleDeCible(vers)}`
  const nouvelle = !dites.has(couple) && !dites.has(phrase)
  dites.add(couple).add(phrase)
  return nouvelle
}

/** `onBascule` reçoit chaque bascule, celles que le registre joue seul comprises. */
export function registreAvecRelais(
  registre: ProviderRegistry,
  onBascule: (bascule: Bascule) => void
): RegistreDuRun {
  const envoyer: EnvoyerEnRelayant = async (id, messages, opts = {}, onChunk, sansSession) => {
    // Poser `onBascule` engage à rejouer : sans le contexte entier, le compte choisi répond jusqu'au refus.
    if (opts.resumeSessionId && !sansSession) return registre.send(id, messages, opts, onChunk)
    // Le registre y note ce qui a refusé et ne le rappelle plus : un appel ne coûte jamais plus d'essais
    // que de cibles. La même cible confiée deux fois sans un refus de plus est un appel qui ne part jamais.
    const ciblesRefusees = new Set<string>()
    const confiees = new Set<string>()
    const acquis: Acquis = { preuves: [] }
    let envoi = { id, messages, opts: { ...opts, onBascule, ciblesRefusees } }
    for (;;) {
      try {
        const resultat = resultatAvecLAcquis(
          await registre.send(envoi.id, envoi.messages, envoi.opts, onChunk),
          acquis
        )
        // Faute de modèle rendu, l'étape nommerait le sien : il n'existe pas chez ce fournisseur.
        return resultat.model || envoi.id === id
          ? resultat
          : {
              ...resultat,
              model: registre.describePrompt(envoi.id, envoi.messages, envoi.opts).model
            }
      } catch (error) {
        noterLEchec(acquis, error)
        const vers = error instanceof ProviderCallError ? error.basculeVers : undefined
        if (!vers || opts.signal?.aborted) throw avecLAcquis(error, acquis)
        const cle = `${ciblesRefusees.size} ${cleDeCible(vers)}`
        if (confiees.has(cle)) throw avecLAcquis(error, acquis)
        confiees.add(cle)
        const entier = (opts.resumeSessionId && sansSession?.()) || { messages, opts }
        envoi = {
          id: vers.fournisseur,
          messages: avecLeTravailCommence(entier.messages, acquis.preuves),
          opts: {
            ...entier.opts,
            onBascule,
            ciblesRefusees,
            resumeSessionId: undefined,
            model: vers.modele,
            // Un effort choisi pour un modèle précis ne vaut rien sur le modèle par défaut.
            reasoningEffort: vers.modele ? entier.opts.reasoningEffort : undefined,
            compteImpose: vers.compte
          }
        }
      }
    }
  }
  return registreQuiEnvoieAvec(registre, envoyer)
}
