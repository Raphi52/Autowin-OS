/**
 * LA SUITE DES QUÊTES : ce qu'on dit au fil d'une quête, et ce que son fil dit de son avancement. Sans
 * effet : `quetes-proposees.ts` lit, lance et garde.
 */
import type { PersistedChatPart } from '../../shared/chat-turn'
import type { DemandeDeLaCarte } from '../../shared/carte-des-besoins'
import { signalFinExplicite, texteDesParties } from '../../shared/recommandation'
import type { QueteProposee } from '../../shared/quetes-proposees'

/** Le document que la première quête écrit, et que toutes les études suivantes relisent. */
export const FICHIER_DU_PROJET = 'PROJET.md'

const REGLE_DE_FIN =
  'Ne pose la ligne `AUTOWIN_FIN_V1` que lorsque toutes les étapes sont finies et contrôlées : elle ouvre les quêtes qui attendent celle-ci.'

/** Le premier message du fil : il se suffit, la quête n'est écrite nulle part ailleurs dans le projet. */
export function messageDeLaQuete(quete: QueteProposee): string {
  return [
    quete.titre,
    '',
    quete.pourquoi,
    '',
    ...quete.etapes.map((etape, i) => `${i + 1}. ${etape}`),
    '',
    ...(quete.preuve
      ? [
          `Point de départ : ${quete.preuve.fichier} (« ${quete.preuve.citation} »). Vérifie d’abord que ce constat tient toujours.`
        ]
      : []),
    ...(quete.demande ? [`Mes mots : « ${quete.demande.extrait} ».`] : []),
    ...(quete.moment === 'eclaircir'
      ? [
          `N’écris aucun code ici. Pose-moi les questions dont la réponse change le projet, une à la fois, avec des choix concrets et celui que tu conseilles. Mes réponses vont dans \`${FICHIER_DU_PROJET}\`, à la racine.`
        ]
      : [
          `Lis \`${FICHIER_DU_PROJET}\` s’il existe : il dit ce qui a été décidé. Mène toutes les étapes, essaie le résultat comme le ferait celui qui s’en sert, et laisse un code que tu signerais. N’entame aucune autre quête : d’autres fils s’en chargent peut-être en ce moment.`
        ]),
    REGLE_DE_FIN
  ].join('\n')
}

export const messageDeReprise = (sansPreuve: boolean): string =>
  [
    sansPreuve
      ? 'Tu dis la quête finie, mais aucun contrôle réussi ne le montre. Joue les contrôles qui le prouvent, corrige ce qu’ils trouvent.'
      : 'La quête n’est pas finie. Reprends à la première étape inachevée et va au bout.',
    REGLE_DE_FIN
  ].join('\n')

/** Écrit par l'app à la place de l'utilisateur : ce message n'apprend rien de ce qu'il veut. */
export const vientDuChemin = (message: string): boolean => message.includes(REGLE_DE_FIN)

/** Ce que l'app sait du fil d'une quête. */
export interface FilDeQuete {
  occupe: boolean
  /** Sa dernière réponse pose une question à l'utilisateur. */
  question: boolean
  /** Le dernier message de l'utilisateur. */
  demande?: { ts: number; texte: string }
  dernier?: {
    role: string
    content: string
    parts?: readonly PersistedChatPart[]
    status?: string
  }
}

/**
 * Finie = l'agent l'a dit ET un contrôle l'a montré. L'un sans l'autre ouvrirait les quêtes suivantes sur du
 * travail inachevé. Éclaircir n'a rien à contrôler : les réponses de l'utilisateur en tiennent lieu.
 */
export function avancementDuFil(
  quete: Pick<QueteProposee, 'moment'>,
  fil: FilDeQuete,
  demandes: readonly Pick<DemandeDeLaCarte, 'statut' | 'rang'>[]
): 'en-cours' | 'a-toi' | 'finie' | 'inachevee' | 'sans-preuve' {
  if (fil.occupe) return 'en-cours'
  const { dernier } = fil
  // Coupé, en panne ou arrêté à la main : le relancer seul déferait un geste ou repaierait un échec.
  if (fil.question || dernier?.role !== 'assistant') return 'a-toi'
  if (dernier.status && dernier.status !== 'completed') return 'a-toi'
  const dite = [dernier.content, texteDesParties(dernier.parts ?? [])].some(signalFinExplicite)
  if (quete.moment === 'eclaircir') return dite ? 'finie' : 'a-toi'
  if (!dite) return 'inachevee'
  const derniere = [...demandes].sort((a, b) => b.rang - a.rang)[0]
  // La carte range un tour quelques secondes après sa fin.
  if (derniere?.statut === 'en-cours') return 'en-cours'
  return derniere?.statut !== 'refuse' && demandes.some((d) => d.statut === 'prouve')
    ? 'finie'
    : 'sans-preuve'
}
