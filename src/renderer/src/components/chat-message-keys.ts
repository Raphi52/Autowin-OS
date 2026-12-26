/**
 * Deux helpers PURS de la ligne de message, sortis de `ChatMessageRow.tsx` : un fichier de composant
 * ne doit exporter que des composants (règle react-refresh). Déplacement à l'identique.
 */
import type { Msg } from './chat-view-types'
import { questionCouncil } from '../../../shared/council'
import { groupAssistantActivity, type ChatPart } from './chat-view-model'
import { optionsRepondues, parseAskDecision, type AskDecision } from './ask-choices'
import {
  annonceUneReparation,
  annonceUnTravailRetenu,
  DEBUT_DE_REPARATION,
  estUnePublicationDemandee,
  issueDUnAvis,
  proposeDePublier
} from '../../../shared/echec-publication'
import { normaliserPrompt, promptsDesBoutons } from './bouton-prompt-html'

export function messageKey(message: Msg, index: number): string {
  return `${message.role}:${index}`
}

/**
 * Le tour LANCÉ par le message utilisateur `index` tourne-t-il encore ? (2026-10-10)
 *
 * Sa réponse est le message agent qui le suit : en cours tant qu'elle n'est pas `done`. Pas encore
 * de réponse : le tour démarre si la conversation est occupée. Suivi d'un AUTRE message de
 * l'utilisateur : ce n'est pas lui que l'agent est en train de traiter.
 * Sert à allumer la capsule « Image envoyée » exactement quand l'image lue du même tour l'est.
 */
export function tourDuMessageEnCours(messages: Msg[], index: number, occupe: boolean): boolean {
  const suivant = messages[index + 1]
  if (!suivant) return occupe
  return suivant.role === 'assistant' && suivant.done !== true
}

/**
 * L'heure où la pensée de la bulle `index` est passée à une bulle SUIVANTE du même tour — `undefined`
 * si personne ne l'a relayée (2026-11-04).
 *
 * Une orientation écrite pendant le tour se pose sous la bulle du tour, et la suite s'écrit dans une
 * bulle neuve du même `turnId`, sous elle (`patchLast`). La première reste « en cours » exprès — les
 * battements d'une orchestration ouverte la visent encore —, donc son chrono du
 * raisonnement, réglé sur `done` seul, grimpait jusqu'à la fin du tour sans qu'un mot s'y écrive :
 * « le premier bloc de raisonnement a un timer qui continue de grimper alors que plus rien ne
 * s'écrit dans le bloc ». La relève date son début au premier évènement reçu (`debutDuTour`, posé
 * par le main) : c'est l'heure où cette pensée s'est arrêtée.
 *
 * Balayage seulement pour une bulle en cours : une bulle close n'a plus de chrono qui bat.
 */
export function finDuRaisonnementRelaye(messages: Msg[], index: number): number | undefined {
  const bulle = messages[index]
  if (bulle?.role !== 'assistant' || bulle.done === true || !bulle.turnId) return undefined
  for (let i = index + 1; i < messages.length; i += 1) {
    const suivante = messages[i]
    if (suivante.role === 'assistant' && suivante.turnId === bulle.turnId)
      return suivante.debutDuTour
  }
  return undefined
}

/** Une réponse reste liée à sa demande même si le fil a reçu d'autres messages depuis. */
export function demandeDeLaReponse(
  messages: Msg[],
  index: number
): { texte: string; conseil: boolean } | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = messages[i]
    // Une intervention figure avant la réponse, mais ne lance pas un nouveau tour.
    if (candidate.role === 'user' && !candidate.orientation)
      return { texte: candidate.content, conseil: questionCouncil(candidate.content) !== undefined }
  }
  return undefined
}

export function lastUserPromptBefore(messages: Msg[], index: number): string | undefined {
  const demande = demandeDeLaReponse(messages, index)
  // Les actions « Renvoyer » et « Reprendre en précisant » ne portent pas les trois choix.
  if (!demande || demande.conseil) return undefined

  // Une précision humaine peut remplacer le texte à renvoyer dans ce seul tour.
  // Une commande écrite en cours de route ne doit jamais devenir un nouvel appel au conseil.
  for (let i = index - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message.role !== 'user') continue
    if (!message.orientation) break
    if (message.origine && message.origine !== 'utilisateur') continue
    if (message.content.trim() && questionCouncil(message.content) === undefined)
      return message.content
  }
  return demande.texte || undefined
}

/**
 * Le texte d'un message utilisateur REPOND-il a CETTE question ?
 *
 * Comparaison au texte que le bloc ENVOIE (`envoi` sinon le libelle) : c'est exactement ce qui part
 * au clic, donc l'egalite est la seule preuve sure qu'un message est la reponse. Une reponse
 * multiple part en puces (`- <reponse>` par ligne) : chaque ligne doit alors etre une option.
 * La regle vit dans `optionsRepondues`, que le bloc relit pour savoir QUELLE ligne mettre en
 * evidence : la question fermee et la reponse retenue ne peuvent pas diverger.
 *
 * Intégration du travail run-f81767873c01-1 (2026-09-01), garde parce que sa regle est plus JUSTE que
 * celle du drapeau seul : un message ORDINAIRE mais hors sujet ne doit pas fermer la question non
 * plus, et aucun drapeau ne peut le savoir.
 */
function estUneReponseAuBloc(texte: string, decision: AskDecision): boolean {
  return optionsRepondues(decision.options, texte).size > 0
}

/**
 * Le message du fil qui REPOND a la question `ask` de ce tour — son texte, `undefined` s'il n'y en a
 * pas encore. Le bloc s'en sert deux fois : il se ferme, et il met en evidence la reponse choisie.
 *
 * VECU le 2026-09-01 : le verrou se fermait sur N'IMPORTE QUEL message utilisateur
 * posterieur — orientation tapee pendant le tour, ou simple remarque hors sujet. La question
 * passait « Répondu » sans reponse, et le clic suivant etait AVALE EN SILENCE.
 * VECU le 2026-10-11 (« apres avoir repondu ca doit me highlight celui qui a ete choisi
 * par un cadre ») : on ne transmettait qu'un booleen. Remonte a froid (autre conversation,
 * redemarrage), le bloc disait « Répondu » sans montrer QUELLE reponse : seul son etat local le
 * savait, et il ne survit pas au remontage.
 *
 * Le verrou anti-double-envoi reste entier : une VRAIE reponse ferme la porte, y compris apres un
 * message hors sujet, apres un remontage du bloc et apres un redemarrage.
 */
export function askReponseDuFil(messages: Msg[], index: number): string | undefined {
  const parts = (messages[index] as { parts?: ChatPart[] }).parts ?? []
  // fix-ok: passer par `groupAssistantActivity` analysait TOUT le Markdown du message, pour chaque
  // message assistant, a chaque delta de flux (gel `renderer:vue-chat`, heal du 2026-09-18). Un bloc
  // `ask-decision` ne nait QUE d'une partie non-texte, transmise telle quelle par la coalescence :
  // `parseAskDecision` sur ces parties rend exactement les memes decisions, sans analyse Markdown.
  const decisions = parts.flatMap((part) => {
    if (part.kind === 'text') return []
    const decision = parseAskDecision(part)
    return decision ? [decision] : []
  })
  // Les boutons « prompter » d'un bloc html-render (bouton-prompt-html.ts) sont une autre
  // forme de la même question : leur libellé envoyé ferme le tour, comme une option `ask`.
  const boutons = parts.flatMap((part) =>
    part.kind === 'text' ? promptsDesBoutons(part.text) : []
  )
  // L'offre de publier (AvisReglagePublication.tsx) : tout `/git` envoyé ensuite y répond.
  const offre = parts.some((part) => part.kind === 'text' && proposeDePublier(part.text))
  if (!decisions.length && !boutons.length && !offre) return undefined
  for (let i = index + 1; i < messages.length; i += 1) {
    const message = messages[i]
    if (message.role !== 'user' || message.origine === 'agent') continue
    const texte = message.content ?? ''
    if (decisions.some((decision) => estUneReponseAuBloc(texte, decision))) return texte.trim()
    if (boutons.includes(normaliserPrompt(texte))) return texte.trim()
    if (offre && estUnePublicationDemandee(texte)) return texte.trim()
  }
  return undefined
}

/**
 * Ce message utilisateur REPOND-il ? Une orientation écrite pendant le tour, non : elle précise,
 * elle ne choisit pas. Depuis le 2026-09-01 ces orientations sont de vrais messages du fil,
 * et les compter comme des réponses fermait les questions encore ouvertes.
 */
function estUneReponse(message: Msg): boolean {
  return message.role === 'user' && !message.orientation && message.origine !== 'agent'
}

/**
 * Une question `ask` attend-elle encore sa reponse au bout du fil ?
 *
 * Meme verrou que `aUneReponseApres`, vu depuis le COMPOSER : taper la reponse a la main emprunte
 * le transport d'orientation, et le reçu affichait « ✓ Orienté » alors que l'utilisateur REPONDAIT
 * a une question — seul le clic sur un bouton etait reconnu comme reponse.
 *
 * `ask-decision` n'est PAS un genre de `part` (`PersistedChatPart` = text|action|artifact|error) :
 * c'est un BLOC de rendu produit par `groupAssistantActivity`. Tester `part.kind` rendait donc
 * cette fonction TOUJOURS fausse. La detection passe par le groupement, seule autorite sur
 * « ce fil affiche-t-il une question ». Intégration du travail run-0be31590f330-1 (2026-08-28).
 */
export function askEnAttente(messages: Msg[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (estUneReponse(message)) return false
    if (message.role === 'user') continue
    const blocs = groupAssistantActivity((message as { parts?: ChatPart[] }).parts ?? [])
    if (blocs.some((bloc) => bloc.kind === 'ask-decision')) return true
  }
  return false
}

/** Où en est la réparation annoncée ; `resultat:` porte la phrase écrite par l'app à son issue. */
export type SuiviReparation =
  'attente' | 'en-cours' | 'terminee' | 'arretee' | 'refusee' | `resultat:${string}`

function texteDeTete(message: Msg): string {
  if (message.role === 'user') return message.content ?? ''
  const premiere = message.parts[0]
  return premiere?.kind === 'text' ? premiere.text : ''
}

/**
 * La suite de l'avis d'envoi du message `index`, lue dans le fil : il reste affiché bien après, et ne
 * disait jamais que le travail était parti. Un refus sans réparation ne dit que son règlement ; encore
 * vrai, il se suffit. `undefined` : rien à ajouter.
 */
export function suiviDeLaReparation(
  messages: readonly Msg[],
  index: number
): SuiviReparation | undefined {
  const message = messages[index]
  if (message?.role !== 'assistant') return undefined
  const avis = texteDeTete(message)
  if (!annonceUnTravailRetenu(avis)) return undefined
  const enReparation = annonceUneReparation(avis)
  let etat: SuiviReparation = 'attente'
  for (const suivant of messages.slice(index + 1)) {
    const texte = texteDeTete(suivant)
    if (suivant.role === 'user') {
      if (texte.startsWith(DEBUT_DE_REPARATION)) etat = 'en-cours'
      continue
    }
    const issue = issueDUnAvis(texte)
    if (issue === 'reglee') return `resultat:${texte}`
    if (issue === 'refusee' && enReparation) return 'refusee'
    // Les avis de l'app n'ont pas de tour : seule la réponse de la réparation dit qu'elle est finie.
    if (etat === 'en-cours' && suivant.turnId && suivant.done)
      etat = suivant.status === 'completed' ? 'terminee' : 'arretee'
  }
  return enReparation ? etat : undefined
}
