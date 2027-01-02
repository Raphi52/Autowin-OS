/**
 * LA SUITE DES QUÊTES : ce qu'on dit au fil d'une quête, et ce que son fil dit de son avancement. Sans
 * effet : `quetes-proposees.ts` lit, lance et garde.
 */
import { join } from 'node:path'
import type { PersistedChatPart } from '../../shared/chat-turn'
import type { DemandeDeLaCarte } from '../../shared/carte-des-besoins'
import { FICHIER_DU_PROJET } from '../../shared/fiche-projet'
import { signalFinExplicite, texteDesParties } from '../../shared/recommandation'
import type { QueteProposee } from '../../shared/quetes-proposees'
import { consigneDeLAllure } from '../projets/allure'
import { vientDeLaRecette } from './recette-du-projet'
import { methodeDesQuetes, type LectureDuProjet } from './parcours-d-une-idee'

export const REGLE_DE_FIN =
  'Ne pose la ligne `AUTOWIN_FIN_V1` que lorsque toutes les étapes sont finies et contrôlées : elle ouvre les quêtes qui attendent celle-ci.'

function consigneDeLaQuete(quete: QueteProposee, projet?: LectureDuProjet): string[] {
  if (quete.sorte === 'allure')
    return [
      `N’écris aucun code ici. Suis la méthode écrite dans \`${methodeDesQuetes('allure')}\`. Elle est finie quand \`${FICHIER_DU_PROJET}\` cite la maquette rangée dans le projet.`
    ]
  const guide = projet?.guide === true
  if (quete.moment === 'eclaircir')
    return guide
      ? [
          `N’écris aucun code ici. Suis la méthode écrite dans \`${methodeDesQuetes('eclaircir')}\`.`,
          ...(quete.demande
            ? [
                `Ne pose que les questions que ce souhait ouvre : ce que \`${FICHIER_DU_PROJET}\` dit déjà est tranché.`
              ]
            : [])
        ]
      : [
          `N’écris aucun code ici. Pose-moi les questions dont la réponse change le projet, une à la fois, avec des choix concrets et celui que tu conseilles. Mes réponses vont dans \`${FICHIER_DU_PROJET}\`, à la racine.`
        ]
  const servies = projet?.fiche.promesses.filter((p) => quete.promesses?.includes(p.id)) ?? []
  const allure = guide ? consigneDeLAllure(projet.allure) : ''
  return [
    `Lis \`${FICHIER_DU_PROJET}\` s’il existe : il dit ce qui a été décidé. Mène toutes les étapes, essaie le résultat comme le ferait celui qui s’en sert, et laisse un code que tu signerais. N’entame aucune autre quête : d’autres fils s’en chargent peut-être en ce moment.`,
    ...servies.map((p) => `Elle sert la promesse ${p.id} : « ${p.texte} ».`),
    ...(allure ? [allure] : []),
    ...(guide
      ? [
          `Si la façon d’ouvrir le projet change, écris-la sous « Pour l’essayer » dans \`${FICHIER_DU_PROJET}\`. N’y touche pas à l’état des promesses : c’est la recette qui le note.`
        ]
      : [])
  ]
}

/** Le premier message du fil : il se suffit, la quête n'est écrite nulle part ailleurs dans le projet. */
export function messageDeLaQuete(quete: QueteProposee, projet?: LectureDuProjet): string {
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
    ...consigneDeLaQuete(quete, projet),
    REGLE_DE_FIN
  ].join('\n')
}

/** Ce qui manque pour qu'une étape contrôlée par la fiche soit finie ; `undefined` si rien ne manque. */
function manqueDeLEtape(
  quete: Pick<QueteProposee, 'moment' | 'sorte'>,
  projet: LectureDuProjet
): string | undefined {
  if (quete.sorte === 'allure')
    return projet.allure.etat === 'due'
      ? `L’allure n’est pas encore rangée : dans \`${FICHIER_DU_PROJET}\`, L’allure doit porter \`Image : maquettes/allure.png\`, et ce fichier doit exister. Un projet sans écran y écrit « Sans écran ».`
      : undefined
  return projet.eclairci.pret ? undefined : projet.eclairci.message
}

export function messageDeReprise(
  quete: Pick<QueteProposee, 'moment' | 'sorte'>,
  sansPreuve: boolean,
  projet: LectureDuProjet
): string {
  if (quete.sorte === 'recette')
    return [
      'Ton rapport n’est pas lisible. Rends-le en entier, avec le bloc JSON de la fin de la méthode.',
      `La méthode : \`${methodeDesQuetes('recette')}\`.`
    ].join('\n')
  const manque =
    quete.moment === 'eclaircir' && projet.guide ? manqueDeLEtape(quete, projet) : undefined
  if (manque)
    return [
      manque,
      '',
      `La méthode : \`${methodeDesQuetes(quete.sorte === 'allure' ? 'allure' : 'eclaircir')}\`.`,
      REGLE_DE_FIN
    ].join('\n')
  return [
    sansPreuve
      ? 'Tu dis la quête finie, mais aucun contrôle réussi ne le montre. Joue les contrôles qui le prouvent, corrige ce qu’ils trouvent.'
      : 'La quête n’est pas finie. Reprends à la première étape inachevée et va au bout.',
    REGLE_DE_FIN
  ].join('\n')
}

/** Ce que doit savoir l'agent du fil où l'idée a été écrite : sa quête y commence sans message de l'app. */
export const consigneDEclaircir = (dossier: string): string =>
  `lis tout de suite \`${methodeDesQuetes('eclaircir')}\` et suis-le jusqu’au bout, avec la fiche ` +
  `\`${join(dossier, FICHIER_DU_PROJET)}\`. ${REGLE_DE_FIN}`

/** Écrit par l'app à la place de l'utilisateur : ce message n'apprend rien de ce qu'il veut. */
export const vientDuChemin = (message: string): boolean =>
  message.includes(REGLE_DE_FIN) ||
  message.includes(methodeDesQuetes('recette')) ||
  vientDeLaRecette(message)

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
 * travail inachevé. Éclaircir et l'allure se contrôlent dans la fiche ; sans fiche à nous, les réponses de
 * l'utilisateur en tiennent lieu.
 */
export function avancementDuFil(
  quete: Pick<QueteProposee, 'moment' | 'sorte'>,
  fil: FilDeQuete,
  demandes: readonly Pick<DemandeDeLaCarte, 'statut' | 'rang'>[],
  projet: LectureDuProjet
): 'en-cours' | 'a-toi' | 'finie' | 'inachevee' | 'sans-preuve' {
  if (fil.occupe) return 'en-cours'
  const { dernier } = fil
  // Coupé, en panne ou arrêté à la main : le relancer seul déferait un geste ou repaierait un échec.
  if (fil.question || dernier?.role !== 'assistant') return 'a-toi'
  if (dernier.status && dernier.status !== 'completed') return 'a-toi'
  const textes = [dernier.content, texteDesParties(dernier.parts ?? [])]
  const dite = textes.some(signalFinExplicite)
  if (quete.moment === 'eclaircir') {
    if (!projet.guide) return dite ? 'finie' : 'a-toi'
    // Une question écrite sans boutons en est une : le relancer répondrait à la place de l'utilisateur.
    if (!dite) return textes.some((texte) => /\?[\s»"*_)]*$/u.test(texte)) ? 'a-toi' : 'inachevee'
    return manqueDeLEtape(quete, projet) ? 'sans-preuve' : 'finie'
  }
  if (!dite) return 'inachevee'
  const derniere = [...demandes].sort((a, b) => b.rang - a.rang)[0]
  // La carte range un tour quelques secondes après sa fin.
  if (derniere?.statut === 'en-cours') return 'en-cours'
  return derniere?.statut !== 'refuse' && demandes.some((d) => d.statut === 'prouve')
    ? 'finie'
    : 'sans-preuve'
}
