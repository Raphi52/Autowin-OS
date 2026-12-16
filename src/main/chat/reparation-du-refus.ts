import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { racineDeLApplication } from '../profil/identite-entreprise'
import type { ObstaclesDeLEnvoi } from '../../shared/echec-publication'
import { ENTETE_REPRISE_AUTOMATIQUE } from './relance-taches-de-fond'

/**
 * LE TOUR DE RÉPARATION APRÈS UN ENVOI REFUSÉ. Quand le travail d'un fil n'entre pas dans main
 * (conflit de lignes, nom réservé, erreur git, tests ou typage rouges), l'app lance elle-même un tour
 * dans ce fil, avec la raison du refus. L'utilisateur n'a pas à lire le refus, à en chercher la cause, puis à
 * demander la réparation : il retrouve le fil avec le compte rendu du tour.
 *
 * Le message s'ouvre par l'en-tête des reprises automatiques : il est écrit par Autowin, jamais au nom
 * de l'utilisateur, et les contrôles comme l'interface le reconnaissent à cet en-tête.
 */

/** Suit l'en-tête : distingue cette reprise des autres, pour ne la lancer qu'une fois par demande. */
const MARQUE = 'Envoi refusé, réparation lancée par Autowin'

/**
 * La fin du texte d'un refus pour un fichier visé modifié et non commité dans le dossier partagé : la passe
 * horaire refait l'entrée seule, mais seulement une fois ce fichier commité. La phrase vit ici, à côté de
 * celui qui la relit pour donner au tour de réparation le geste propre à ce cas.
 *
 * Ce refus ne lançait autrefois aucun tour (« un tour du modèle n'y changerait rien ») : faux quand le fichier
 * est un reste du fil lui-même (écrit avant l'ouverture de sa copie, ou par un script du terminal), que
 * personne ne commitera. Mesuré le 2026-11-19 (conv-2032) : trois refus de suite, l'utilisateur bloqué.
 */
export const SUITE_QUAND_LA_PORTE_RETENTE_SEULE = 'Autowin retentera tout seul.'

/** Dans le texte d'un conflit : un fichier du dossier partagé bloquera aussi, une fois le conflit réglé. */
export const NON_COMMITE_DANS_LE_PARTAGE = 'modifié et non commité dans le dossier partagé'

/** Le geste d'un refus pour un fichier modifié à part dans le dossier partagé. */
const GESTE_DU_DOSSIER_PARTAGE =
  'Un fichier est modifié et non commité dans le dossier partagé (le dépôt lui-même, pas ta copie) : la porte ne l’écrase jamais. Regarde d’abord à qui il est (`proprietaire_fichier`). À ce fil (écrit avant l’ouverture de sa copie, ou par un script lancé du terminal) : pose dans le dossier partagé la version de ta copie, car un fichier déjà identique à ce qui entre passe la porte. À un autre fil ou à l’utilisateur : n’y touche pas, nomme-le dans ton compte rendu ; Autowin refait l’entrée seul dès qu’il est commité.'

/** Ce message est-il le tour de réparation composé ici ? */
export function estUneReparationDuRefus(message: string | undefined): boolean {
  return (message ?? '').trimStart().startsWith(`${ENTETE_REPRISE_AUTOMATIQUE} ${MARQUE}`)
}

/** Le script qui rejoue la porte sans rien écrire ; absent d'un Autowin installé sans ses scripts. */
function scriptDEntreeABlanc(): string | null {
  const racine = racineDeLApplication()
  const script = racine && join(racine, 'scripts', 'entree-a-blanc.mjs')
  return script && existsSync(script) ? script : null
}

/**
 * Le dernier geste du tour : rejouer ce que l'app jouera. Avec les tests, même après un conflit : ce tour ne se
 * relance pas, et un travail dont seule la fusion passait a été refusé juste après pour un test rouge.
 */
function consigneDeRejeu(entreeABlanc: string | null): string[] {
  if (!entreeABlanc) return []
  return [
    `Juste avant de finir, rejoue le contrôle de l’app sans rien écrire : \`node "${entreeABlanc}" --tests "<ta copie>"\` (plusieurs minutes). Il choisit les mêmes tests qu’elle, dont ceux qui citent un fichier sans l’importer : une sélection faite à la main les manque. Code 0 : le travail entrera. Tout autre code nomme ce qui bloque encore : règle-le, ou nomme-le dans ton compte rendu. Aucune autre réparation ne partira seule, n’annonce donc jamais « plus de blocage » sans ce code 0.`
  ]
}

/**
 * Le message du tour de réparation : ce que la porte a refusé, et ce qui est attendu du tour. Ce tour ne
 * se relance pas : il doit savoir AVANT sa fin si la porte refusera encore. Le 2026-12-16, un conflit réglé
 * et annoncé « aucun blocage connu » a été refusé aussitôt pour un autre fichier, sans suite.
 */
export function composerPromptDeReparation(
  detail: string | undefined,
  entreeABlanc: string | null = scriptDEntreeABlanc()
): string {
  const raison = detail?.trim()
  return [
    `${ENTETE_REPRISE_AUTOMATIQUE} ${MARQUE} : le travail de ton tour précédent n’est pas entré dans main.`,
    raison
      ? `Raison donnée par l’app : ${raison}`
      : 'Raison non précisée par l’app : retrouve-la (fusion à blanc avec main, contrôle des noms réservés, base du fil).',
    ...(raison?.endsWith(SUITE_QUAND_LA_PORTE_RETENTE_SEULE) ||
    raison?.includes(NON_COMMITE_DANS_LE_PARTAGE)
      ? [GESTE_DU_DOSSIER_PARTAGE]
      : []),
    'Règle la cause là où ce fil travaille (sa copie, ou son dossier s’il n’en a pas), sans rien demander à l’utilisateur : corrige les fichiers nommés (un conflit se tranche par contenu, en gardant les deux apports ; un nom réservé se retire), puis rejoue les tests de ce que tu touches.',
    // La porte publie depuis le point de départ du fil, qui ne suit que la TÊTE de la copie
    // (`recalerLaBaseSurLaCopie`) : des fichiers fusionnés à la main sur l'ancienne tête rejouent le conflit.
    'Un conflit avec main se règle en posant la copie sur main : sa tête sur le dernier commit de main (`git checkout --detach <commit>`), ton travail reposé dessus. Le fil repart alors de ce commit ; fusionner les fichiers sans déplacer la tête ferait refuser l’envoi une seconde fois.',
    ...consigneDeRejeu(entreeABlanc),
    'Ne commite pas et ne pousse pas : l’app refait l’entrée dans main à la fin de ce tour.',
    'Termine par un compte rendu pour l’utilisateur : la cause, ce que tu as corrigé, et ce qui bloque encore s’il reste un blocage.'
  ].join('\n')
}

/** Ce qu'un contrôle rouge a nommé ; rien (suite coupée au plafond de temps) = rien à faire corriger. */
function rougesNommes(reason: unknown, obstacles: ObstaclesDeLEnvoi | undefined): string[] {
  if (reason === 'tests-rouges') return [...(obstacles?.testsEnEchec ?? [])]
  if (reason === 'typage-rouge') return [...(obstacles?.erreursDeTypage ?? [])]
  return []
}

/**
 * Le message du tour qui répare un contrôle rouge. Les échecs transmis sont ceux que l'app impute au
 * travail du fil : elle les a rejoués sans lui, puis avec.
 */
export function composerPromptDeControle(
  reason: 'tests-rouges' | 'typage-rouge',
  rouges: readonly string[],
  entreeABlanc: string | null = scriptDEntreeABlanc()
): string {
  const quoi = reason === 'tests-rouges' ? 'Tests en échec' : 'Erreurs de typage'
  return [
    `${ENTETE_REPRISE_AUTOMATIQUE} ${MARQUE} : le travail de ton tour précédent n’est pas entré dans main.`,
    `${quoi}, absents de main sans ton travail :\n${rouges.map((rouge) => `- ${rouge}`).join('\n')}`,
    'Rejoue-les d’abord tels quels et lis l’échec. Si ton code est fautif, corrige le code. Si l’attente décrit un comportement que l’utilisateur a fait changer, mets-la à jour sans l’affaiblir : elle doit toujours refuser le défaut qu’elle protégeait. Ne demande rien à l’utilisateur.',
    ...consigneDeRejeu(entreeABlanc),
    'Ne commite pas et ne pousse pas : l’app refait l’entrée dans main à la fin de ce tour.',
    'Termine par un compte rendu pour l’utilisateur : la cause, ce que tu as corrigé, et ce qui bloque encore s’il reste un blocage.'
  ].join('\n')
}

export type DecisionDeReparation =
  | { lancer: true; prompt: string }
  | {
      lancer: false
      raison:
        'pas-un-refus-reparable' | 'deja-tentee' | 'tour-de-fond' | 'lot-de-plan' | 'fil-occupe'
    }

export interface TourRefuse {
  /** Le rapport de publication du tour (`AutoCloseReport`), ou rien si la publication n'a rien rendu. */
  rapport: unknown
  /** La demande du tour refusé. */
  demande: string
  /** Tour de fond (tâche planifiée) : personne n'attend ce fil, la réparation reste à l'humain. */
  deFond: boolean
  /** Lot d'un plan : son refus remonte à son chef, qui décide. */
  lotDePlan: boolean
  /** Un tour tourne déjà dans le fil : l'utilisateur l'a relancé lui-même. */
  filOccupe: boolean
}

/**
 * La condition de lancement, entière, sans effet de bord.
 *
 * UNE SEULE RÉPARATION PAR DEMANDE : si le tour refusé est déjà un tour de réparation, rien n'est
 * relancé. Le refus reste dit dans le fil, et c'est à l'utilisateur de trancher : une boucle de
 * réparations refusées coûterait un tour du modèle à chaque passage.
 */
export function decisionDeReparation(tour: TourRefuse): DecisionDeReparation {
  const projet =
    typeof tour.rapport === 'object' && tour.rapport !== null
      ? (tour.rapport as { project?: unknown }).project
      : undefined
  const { status, reason, detail, obstacles } = (
    typeof projet === 'object' && projet !== null ? projet : {}
  ) as { status?: unknown; reason?: unknown; detail?: unknown; obstacles?: ObstaclesDeLEnvoi }
  const texte = typeof detail === 'string' ? detail : undefined
  // Un tour hors copie (dossier partagé) dont le commit porte un nom réservé : le même geste que la porte
  // d'une copie qui refuse pour cette raison, et la même réparation. « commit » seul désigne un commit
  // déjà fait (rejeu) : aucun fichier du tour à corriger, rien à lancer.
  const nomReserveDuTour =
    status === 'skipped' &&
    reason === 'separation-entreprise' &&
    Boolean(texte?.trim()) &&
    texte?.trim() !== 'commit'
  const rouges = status === 'skipped' ? rougesNommes(reason, obstacles) : []
  if (!nomReserveDuTour && !rouges.length && (status !== 'skipped' || reason !== 'porte-refusee'))
    return { lancer: false, raison: 'pas-un-refus-reparable' }
  if (estUneReparationDuRefus(tour.demande)) return { lancer: false, raison: 'deja-tentee' }
  if (tour.deFond) return { lancer: false, raison: 'tour-de-fond' }
  if (tour.lotDePlan) return { lancer: false, raison: 'lot-de-plan' }
  if (tour.filOccupe) return { lancer: false, raison: 'fil-occupe' }
  return {
    lancer: true,
    prompt: rouges.length
      ? composerPromptDeControle(reason as 'tests-rouges' | 'typage-rouge', rouges)
      : composerPromptDeReparation(texte)
  }
}

/**
 * Lance le tour de réparation si la décision le permet. N'attend pas sa fin et ne lève jamais : appelé
 * sur le chemin de la publication, dont un échec ne doit pas atteindre la réponse du tour. Rend `true`
 * si un tour est parti.
 */
export function lancerLaReparationDuRefus(
  deps: {
    envoyerTour: (
      conversationId: string,
      prompt: string
    ) => Promise<{ ok?: boolean; error?: string } | undefined>
    journal: (message: string, detail?: unknown) => void
  },
  tour: TourRefuse & { conversationId: string }
): boolean {
  const decision = decisionDeReparation(tour)
  if (!decision.lancer) return false
  void deps
    .envoyerTour(tour.conversationId, decision.prompt)
    .then((resultat) => {
      if (resultat && resultat.ok === false)
        deps.journal(`tour de réparation en échec dans ${tour.conversationId}`, resultat.error)
    })
    .catch((erreur: unknown) =>
      deps.journal(`tour de réparation non lancé dans ${tour.conversationId}`, erreur)
    )
  return true
}
