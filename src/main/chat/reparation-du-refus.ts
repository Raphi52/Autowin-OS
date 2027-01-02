import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { racineDeLApplication } from '../profil/identite-entreprise'
import {
  DEBUT_DE_REPARATION,
  estUnTravailCoupe,
  SUITE_NOUVEL_ESSAI,
  type ObstaclesDeLEnvoi
} from '../../shared/echec-publication'

/**
 * LE TOUR DE RÉPARATION APRÈS UN ENVOI REFUSÉ. Quand le travail d'un fil ne part pas, quelle qu'en soit
 * la cause (conflit, nom réservé, erreur git, tests ou typage rouges, secret, contrôle impossible, envoi
 * échoué, commits à trier), l'app lance elle-même un tour dans ce fil, avec la raison du refus. L'utilisateur
 * n'a pas à lire le refus, à en chercher la cause, puis à demander la réparation : il retrouve le fil avec le
 * compte rendu du tour. Seul un accord qui manque n'en lance pas : c'est son choix, pas une panne.
 *
 * Le message s'ouvre par l'en-tête des reprises automatiques : il est écrit par Autowin, jamais au nom
 * de l'utilisateur, et les contrôles comme l'interface le reconnaissent à cet en-tête.
 */

/**
 * Réparations enchaînées pour une même demande. Une seule ne suffisait pas : le 2026-12-18 (conv-2771), la
 * réparation a réglé trois tests rouges (contrôle à blanc code 0), puis la porte a refusé pour un conflit,
 * puis pour un autre test : la demande s'est terminée sur deux refus renvoyés à l'utilisateur. La borne
 * reste, pour qu'un refus que le modèle ne sait pas régler ne coûte pas un tour sans fin.
 */
export const REPARATIONS_MAX = 3

const RE_ESSAI = /^\(essai (\d+)\/\d+\)/u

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
  'Un fichier est modifié et non commité dans le dossier partagé (le dépôt lui-même, pas ta copie) : la porte ne l’écrase jamais. Regarde d’abord à qui il est (`proprietaire_fichier`). À ce fil (écrit avant l’ouverture de sa copie, ou par un script lancé du terminal) : pose dans le dossier partagé la version de ta copie, car un fichier déjà identique à ce qui entre passe la porte. Une commande à part, avec les chemins complets et un `cp` par fichier : `cp "<ta copie>/<fichier>" "<dossier partagé>/<fichier>"`. La garde n’accepte que cette forme, et seulement pour les fichiers que l’app sait écrits par ce fil et intacts depuis. Refusé : l’app n’en a pas la preuve ; n’insiste pas et nomme le fichier dans ton compte rendu. Ces fichiers ne retiennent que ce qui dépend d’eux : si une autre partie de ton travail tient seule, fais-la entrer maintenant. Garde d’abord le reste sous une référence git (`refs/sauvegardes/<fil>`, la copie peut être fermée), remets ces fichiers à la version de main dans ta copie, et dis où est ce qui attend. À un autre fil ou à l’utilisateur : n’y touche pas, nomme-le dans ton compte rendu ; Autowin refait l’entrée seul dès qu’il est commité.'

function bloqueParLeDossierPartage(raison = ''): boolean {
  return (
    raison.endsWith(SUITE_QUAND_LA_PORTE_RETENTE_SEULE) ||
    raison.includes(NON_COMMITE_DANS_LE_PARTAGE)
  )
}

const ligneDeLaRaison = (raison: string): string => `Raison donnée par l’app : ${raison}`

/**
 * La réparation qui finit portait déjà ce refus mot pour mot, pour des fichiers du dossier partagé. Le seul
 * geste possible y est permis ou non par l'app : s'il n'a rien changé une fois, un autre tour ne fera que
 * répéter le même compte rendu. Un test rouge ou un conflit, lui, peut céder à un second essai.
 */
function dejaRefuseALIdentique(demande: string, detail: unknown): boolean {
  const raison = typeof detail === 'string' ? detail.trim() : ''
  return (
    estUneReparationDuRefus(demande) &&
    bloqueParLeDossierPartage(raison) &&
    demande.includes(`${ligneDeLaRaison(raison)}\n`)
  )
}

/** Ce message est-il le tour de réparation composé ici ? */
export function estUneReparationDuRefus(message: string | undefined): boolean {
  return (message ?? '').trimStart().startsWith(DEBUT_DE_REPARATION)
}

/** Le rang de ce tour de réparation (1 pour le premier, ou un message sans rang) ; 0 hors réparation. */
export function rangDeLaReparation(message: string | undefined): number {
  if (!estUneReparationDuRefus(message)) return 0
  const suite = (message ?? '').trimStart().slice(DEBUT_DE_REPARATION.length)
  return Number(RE_ESSAI.exec(suite.trimStart())?.[1] ?? 1)
}

function entete(rang: number, max = REPARATIONS_MAX): string {
  return `${DEBUT_DE_REPARATION} (essai ${rang}/${max}) : le travail de ton tour précédent n’est pas entré dans main.`
}

/** Le script qui rejoue la porte sans rien écrire ; absent d'un Autowin installé sans ses scripts. */
function scriptDEntreeABlanc(): string | null {
  const racine = racineDeLApplication()
  const script = racine && join(racine, 'scripts', 'entree-a-blanc.mjs')
  return script && existsSync(script) ? script : null
}

/**
 * Le dernier geste du tour : rejouer ce que l'app jouera. Avec les tests, même après un conflit : chaque refus
 * coûte un tour de plus, et un travail dont seule la fusion passait a été refusé juste après pour un test rouge.
 */
function consigneDeRejeu(
  entreeABlanc: string | null,
  rang: number,
  max = REPARATIONS_MAX
): string[] {
  if (!entreeABlanc) return []
  const suite =
    rang >= max
      ? 'C’est la dernière réparation qui partira seule : n’annonce jamais « plus de blocage » sans ce code 0.'
      : 'N’annonce jamais « plus de blocage » sans ce code 0 : chaque refus suivant coûte un tour de plus.'
  return [
    `Juste avant de finir, rejoue le contrôle de l’app sans rien écrire : \`node "${entreeABlanc}" --tests "<ta copie>"\` (plusieurs minutes). Il choisit les mêmes tests qu’elle, dont ceux qui citent un fichier sans l’importer : une sélection faite à la main les manque. Code 0 : le travail entrera. Tout autre code nomme ce qui bloque encore : règle-le, ou nomme-le dans ton compte rendu. ${suite}`
  ]
}

/**
 * Le message du tour de réparation : ce que la porte a refusé, et ce qui est attendu du tour. Ce tour doit
 * savoir AVANT sa fin si la porte refusera encore. Le 2026-12-16, un conflit réglé
 * et annoncé « aucun blocage connu » a été refusé aussitôt pour un autre fichier, sans suite.
 */
export function composerPromptDeReparation(
  detail: string | undefined,
  entreeABlanc: string | null = scriptDEntreeABlanc(),
  rang = 1
): string {
  const raison = detail?.trim()
  return [
    entete(rang),
    raison
      ? ligneDeLaRaison(raison)
      : 'Raison non précisée par l’app : retrouve-la (fusion à blanc avec main, contrôle des noms réservés, base du fil).',
    ...(bloqueParLeDossierPartage(raison) ? [GESTE_DU_DOSSIER_PARTAGE] : []),
    'Règle la cause là où ce fil travaille (sa copie, ou son dossier s’il n’en a pas), sans rien demander à l’utilisateur : corrige les fichiers nommés (un conflit se tranche par contenu, en gardant les deux apports ; un nom réservé se retire), puis rejoue les tests de ce que tu touches.',
    // La porte publie depuis le point de départ du fil, qui ne suit que la TÊTE de la copie
    // (`recalerLaBaseSurLaCopie`) : des fichiers fusionnés à la main sur l'ancienne tête rejouent le conflit.
    'Un conflit avec main se règle en posant la copie sur main : sa tête sur le dernier commit de main (`git checkout --detach <commit>`), ton travail reposé dessus. Le fil repart alors de ce commit ; fusionner les fichiers sans déplacer la tête ferait refuser l’envoi une seconde fois.',
    ...consigneDeRejeu(entreeABlanc, rang),
    'Ne commite pas et ne pousse pas : l’app refait l’entrée dans main à la fin de ce tour.',
    'Termine par un compte rendu pour l’utilisateur : la cause, ce que tu as corrigé, et ce qui bloque encore s’il reste un blocage.'
  ].join('\n')
}

/** Ce qu'un contrôle rouge a nommé ; rien (code de sortie sans test nommé) = rien à faire corriger. */
function rougesNommes(reason: unknown, obstacles: ObstaclesDeLEnvoi | undefined): string[] {
  if (reason === 'tests-rouges') return [...(obstacles?.testsEnEchec ?? [])]
  if (reason === 'typage-rouge') return [...(obstacles?.erreursDeTypage ?? [])]
  return []
}

/**
 * Le message du tour qui répare un contrôle rouge. Un test transmis n'est pas toujours dû au fil : il
 * pouvait être déjà rouge pour une autre raison, ou la comparaison à main n'a pas abouti. Seule la raison
 * donnée par l'app dit lequel de ces cas c'est.
 */
export function composerPromptDeControle(
  reason: 'tests-rouges' | 'typage-rouge',
  rouges: readonly string[],
  detail: string,
  entreeABlanc: string | null = scriptDEntreeABlanc(),
  rang = 1,
  max = REPARATIONS_MAX
): string {
  const quoi =
    reason === 'tests-rouges'
      ? 'Tests en échec'
      : 'Erreurs de typage, absentes de main sans ton travail'
  return [
    entete(rang, max),
    rouges.length
      ? `${quoi} :\n${rouges.map((rouge) => `- ${rouge}`).join('\n')}`
      : `${quoi} : l’app n’en a nommé aucun, retrouve-les en rejouant le contrôle.`,
    ...((reason === 'tests-rouges' || !rouges.length) && detail
      ? [`Raison donnée par l’app : ${detail}`]
      : []),
    'Rejoue-les d’abord tels quels et lis l’échec. Si ton code est fautif, corrige le code. Si l’attente décrit un comportement que l’utilisateur a fait changer, mets-la à jour sans l’affaiblir : elle doit toujours refuser le défaut qu’elle protégeait. Ne demande rien à l’utilisateur.',
    ...consigneDeRejeu(entreeABlanc, rang, max),
    'Ne commite pas et ne pousse pas : l’app refait l’entrée dans main à la fin de ce tour.',
    'Termine par un compte rendu pour l’utilisateur : la cause, ce que tu as corrigé, et ce qui bloque encore s’il reste un blocage.'
  ].join('\n')
}

/**
 * Ce que l'accord donné par « Publication auto » couvre, et ce qu'il ne couvre pas. Un tour qui envoie
 * lui-même les lit ici : le message vient de l'app, il ne peut pas élargir ce que l'utilisateur a accordé.
 */
const LIMITES_DE_L_ENVOI = [
  'L’utilisateur a activé la publication automatique : envoyer le travail de ce fil est accordé, et lui seul. Relis git juste avant : un travail déjà en ligne n’est plus à envoyer.',
  'Jamais : `--force`, une réécriture de l’historique, une suppression, un contrôle du dépôt sauté, le travail d’un fil qui interdit de publier, le travail non commité d’un autre fil, une mise en ligne ou un déploiement.'
]

const COMPTE_RENDU =
  'Termine par un compte rendu pour l’utilisateur : la cause, ce que tu as corrigé, ce qui est parti (commit et branche), et ce qui bloque encore s’il reste un blocage.'

/** L'envoi lui-même a échoué : le commit est fait, l'app n'a plus rien à refaire. Le tour finit l'envoi. */
export function composerPromptDEnvoi(raison: string, rang = 1): string {
  return [
    entete(rang),
    `Raison donnée par l’app : ${raison}`,
    'Trouve la cause et règle-la sans rien demander à l’utilisateur : retard sur le distant (pose le travail au-dessus de sa tête), crochet du dépôt, réseau, clé refusée. Pour une clé, sers-toi seulement de celle que le profil de l’utilisateur ou `cles-d-envoi.json` (données de l’app) nomme pour ce dépôt ; n’en essaie aucune autre.',
    'Puis finis l’envoi toi-même sur la branche courante, et vérifie sur le distant qu’il est arrivé.',
    ...LIMITES_DE_L_ENVOI,
    COMPTE_RENDU
  ].join('\n')
}

/** Rien n'a jugé le travail : aucun rouge à corriger, mais aucune preuve non plus. */
function composerPromptSansPreuve(raison: string, rang: number): string {
  return [
    entete(rang),
    `Aucun contrôle n’a pu juger ce travail. Raison donnée par l’app : ${raison}`,
    'Règle-la sans rien demander à l’utilisateur, dans cet ordre : un contrôle qui ne démarre pas (npm, dépendances, chemin) se remet en marche ; un code sans test reçoit le plus petit test qui le couvre. L’app refait alors l’envoi à la fin de ce tour : ne commite pas et ne pousse pas.',
    'Seulement si le projet n’a aucun test : prouve le travail en l’exécutant (compilation, page ouverte, commande et code de sortie), puis commite tes seuls fichiers, nommés un à un, et envoie-les.',
    ...LIMITES_DE_L_ENVOI,
    COMPTE_RENDU
  ].join('\n')
}

function composerPromptDuSecret(nature: string, rang: number): string {
  return [
    entete(rang),
    `Un secret est dans ce qui part${nature ? ` (${nature})` : ''}. Rien n’est parti.`,
    'Trouve-le dans ce que ce fil a changé, sans jamais recopier sa valeur, et retire-le : le code le lit dans une variable d’environnement ou dans le coffre. Un exemple ou une valeur de test qui y ressemble se réécrit autrement. Ne demande rien à l’utilisateur.',
    'S’il est déjà dans un commit local, ne l’envoie pas et ne réécris pas l’historique : nomme ce commit, seul l’utilisateur peut trancher.',
    'Ne commite pas et ne pousse pas : l’app refait l’envoi à la fin de ce tour.',
    COMPTE_RENDU
  ].join('\n')
}

/** Un tour coupé a pu écrire à moitié : l'app n'envoie pas sans qu'un tour ait relu la copie. */
function composerPromptDuTravailCoupe(raison: string, rang: number): string {
  return [
    entete(rang),
    `Raison donnée par l’app : ${raison}.`,
    'Relis ce que la copie de ce fil a changé depuis main, et la dernière demande de l’utilisateur. Un geste commencé et resté à moitié se termine ; s’il casse le travail déjà fini, retire ce seul geste. Rejoue les tests de ce que tu touches. Ne demande rien à l’utilisateur.',
    'Ne commite pas et ne pousse pas : l’app refait l’envoi à la fin de ce tour.',
    COMPTE_RENDU
  ].join('\n')
}

/** Le dernier tour du fil a été arrêté par la personne : rien ne repart tout seul derrière son Stop. */
export function arreteParLaPersonne(
  messages: ReadonlyArray<{ role: string; turnId?: string; status?: string }>
): boolean {
  return messages.findLast((m) => m.role === 'assistant' && m.turnId)?.status === 'cancelled'
}

/** Ce que la passe automatique n'a pas pu envoyer seule : le tri par contenu que l'utilisateur lançait à la main. */
export function composerPromptDeTri(motifs: readonly string[], rang = 1): string {
  return [
    entete(rang),
    `Ce que l’envoi automatique n’a pas pu trancher :\n${motifs.map((motif) => `- ${motif}`).join('\n')}`,
    'Charge la procédure `git` (`skill_charger`) et applique-la à ces seuls éléments, sans rien demander à l’utilisateur : juge chacun sur son contenu, réaligne la branche si le distant a avancé, corrige un rouge à sa cause, et envoie ce qui est fini et vérifié. Un travail déjà présent autrement se laisse, avec sa raison.',
    ...LIMITES_DE_L_ENVOI,
    COMPTE_RENDU
  ].join('\n')
}

/** Refus d'un envoi dont le commit existe déjà : rien à refaire entrer, il reste à le faire partir. */
const ENVOI_A_FINIR: ReadonlySet<unknown> = new Set([
  'protected-branch',
  'invalid-publication-range',
  'concurrent-commits'
])

/** Le message du tour qui règle ce refus, ou rien : accord qui manque, attente, ou rien à envoyer. */
function promptPourLeRefus(
  projet: { status?: unknown; reason?: unknown; detail?: unknown; error?: unknown },
  obstacles: ObstaclesDeLEnvoi | undefined,
  rang: number
): string | undefined {
  const { status, reason } = projet
  const detail = typeof projet.detail === 'string' ? projet.detail.trim() : ''
  if (status === 'failed')
    return composerPromptDEnvoi(
      typeof projet.error === 'string' && projet.error.trim()
        ? projet.error.trim().slice(0, 600)
        : 'cause non précisée',
      rang
    )
  if (status !== 'skipped') return undefined
  if (reason === 'porte-refusee')
    return composerPromptDeReparation(detail || undefined, scriptDEntreeABlanc(), rang)
  if (reason === 'separation-entreprise')
    // « commit » seul désigne un commit déjà fait (rejeu) : aucun fichier du tour à corriger.
    return detail && detail !== 'commit'
      ? composerPromptDeReparation(detail, scriptDEntreeABlanc(), rang)
      : composerPromptDEnvoi('un commit local porte un nom ou un terme réservé', rang)
  if (reason === 'tests-rouges' || reason === 'typage-rouge') {
    const rouges = rougesNommes(reason, obstacles)
    return rouges.length
      ? composerPromptDeControle(reason, rouges, detail, scriptDEntreeABlanc(), rang)
      : composerPromptSansPreuve(detail || 'contrôle rouge, sans nom de test', rang)
  }
  if (reason === 'controle-indisponible')
    // L'app le rejoue elle-même dès que le contrôle répond.
    return detail.endsWith(SUITE_NOUVEL_ESSAI)
      ? undefined
      : composerPromptSansPreuve(detail || 'contrôle impossible', rang)
  if (reason === 'publication-interdite' && estUnTravailCoupe(detail))
    return composerPromptDuTravailCoupe(detail, rang)
  if (reason === 'secret-detected') return composerPromptDuSecret(detail, rang)
  return ENVOI_A_FINIR.has(reason)
    ? composerPromptDEnvoi(`${String(reason)}${detail ? ` (${detail})` : ''}`, rang)
    : undefined
}

export type DecisionDeReparation =
  | { lancer: true; prompt: string }
  | {
      lancer: false
      raison:
        | 'pas-un-refus-reparable'
        | 'deja-tentee'
        | 'refus-inchange'
        | 'tour-de-fond'
        | 'lot-de-plan'
        | 'fil-occupe'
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
 * AU PLUS `REPARATIONS_MAX` RÉPARATIONS PAR DEMANDE : un refus du tour de réparation en relance une
 * autre, de rang suivant ; au-delà, le refus reste dit dans le fil et l'utilisateur tranche, car une
 * boucle sans borne coûterait un tour du modèle à chaque passage.
 */
export function decisionDeReparation(tour: TourRefuse): DecisionDeReparation {
  const projet =
    typeof tour.rapport === 'object' && tour.rapport !== null
      ? (tour.rapport as { project?: unknown }).project
      : undefined
  const lu = (typeof projet === 'object' && projet !== null ? projet : {}) as {
    status?: unknown
    reason?: unknown
    detail?: unknown
    error?: unknown
    obstacles?: ObstaclesDeLEnvoi
  }
  const rang = rangDeLaReparation(tour.demande) + 1
  const prompt = promptPourLeRefus(lu, lu.obstacles, rang)
  if (!prompt) return { lancer: false, raison: 'pas-un-refus-reparable' }
  if (rang > REPARATIONS_MAX) return { lancer: false, raison: 'deja-tentee' }
  if (lu.reason === 'porte-refusee' && dejaRefuseALIdentique(tour.demande, lu.detail))
    return { lancer: false, raison: 'refus-inchange' }
  if (tour.deFond) return { lancer: false, raison: 'tour-de-fond' }
  if (tour.lotDePlan) return { lancer: false, raison: 'lot-de-plan' }
  if (tour.filOccupe) return { lancer: false, raison: 'fil-occupe' }
  return { lancer: true, prompt }
}

type EnvoyerTour = (
  conversationId: string,
  prompt: string
) => Promise<{ ok?: boolean; error?: string } | undefined>

/** N'attend pas la fin du tour et ne lève jamais : un échec ne doit pas atteindre la publication. */
function envoyerLeTour(
  deps: { envoyerTour: EnvoyerTour; journal: (message: string, detail?: unknown) => void },
  fil: string,
  prompt: string
): void {
  void deps
    .envoyerTour(fil, prompt)
    .then((resultat) => {
      if (resultat && resultat.ok === false)
        deps.journal(`tour de réparation en échec dans ${fil}`, resultat.error)
    })
    .catch((erreur: unknown) => deps.journal(`tour de réparation non lancé dans ${fil}`, erreur))
}

/**
 * CE QUE LA PASSE AUTOMATIQUE LAISSAIT À TRIER, avec un bouton : l'app lance le tri elle-même. Rend `true`
 * si un tour est parti. Un motif déjà confié à un tour ne l'est plus jamais, dans aucun fil : la passe
 * repart à chaque fin de tour et à chaque démarrage, et retrouverait le même.
 */
export function lancerLeTriDuReste(
  deps: {
    envoyerTour: EnvoyerTour
    journal: (message: string, detail?: unknown) => void
    dejaConfies: { lire: () => Set<string>; noter: (motifs: readonly string[]) => void }
  },
  reste: {
    conversationId: string
    motifs: readonly string[]
    /** Le dernier message qui a lancé un tour dans ce fil : une réparation compte dans la borne. */
    demande: string | undefined
    /** L'accord manque, ou un tour tourne déjà. */
    retenu: boolean
  }
): boolean {
  const rang = rangDeLaReparation(reste.demande) + 1
  if (reste.retenu || rang > REPARATIONS_MAX) return false
  const confies = deps.dejaConfies.lire()
  const nouveaux = reste.motifs.filter((motif) => !confies.has(motif))
  if (!nouveaux.length) return false
  deps.dejaConfies.noter(nouveaux)
  envoyerLeTour(deps, reste.conversationId, composerPromptDeTri(reste.motifs, rang))
  return true
}

/**
 * Lance le tour de réparation si la décision le permet. N'attend pas sa fin et ne lève jamais : appelé
 * sur le chemin de la publication, dont un échec ne doit pas atteindre la réponse du tour. Rend `true`
 * si un tour est parti.
 */
export function lancerLaReparationDuRefus(
  deps: { envoyerTour: EnvoyerTour; journal: (message: string, detail?: unknown) => void },
  tour: TourRefuse & { conversationId: string }
): boolean {
  const decision = decisionDeReparation(tour)
  if (!decision.lancer) return false
  envoyerLeTour(deps, tour.conversationId, decision.prompt)
  return true
}
