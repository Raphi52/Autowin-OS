/**
 * Classement des REFUS DÉFINITIFS de reprise au démarrage.
 *
 * Mesuré le 2026-08-13 sur deux boots consécutifs : le catch de `relaunchResumableRun` marquait le
 * tour `failed` mais LAISSAIT le checkpoint — le même run zombie rejouait donc sa reprise (et son
 * échec) à CHAQUE démarrage :
 *  - run-5f5a75a0208d-1 : « publication complete déjà engagée » — le run a RÉUSSI, sa publication
 *    Git est acquise ; le rejouer en rouge transforme un succès en échec répété. Le filtre d'entrée
 *    (`publishedWorktreeProofForResume`) le rate quand l'inventaire worktree ne porte plus la
 *    preuve : le coordinateur, lui, la connaît — c'est SON refus qu'on classe ici.
 *  - « La copie durable à reprendre n'existe plus » — la reprise ne pourra JAMAIS aboutir ;
 *    l'échec doit se conclure une fois, checkpoint retiré, pas se répéter en silence.
 *
 * Module PUR : il classe les messages EXACTEMENT tels que les jettent
 * `run-worktree-coordinator.ts:291` et `worktree-manager.ts:3362` (apostrophe typographique
 * comprise), testable sans Electron.
 */

export type RefusDeReprise =
  | 'publication-acquise'
  /** L'envoi avait commencé, un redémarrage l'a coupé : le travail n'est PAS sur la branche. */
  | 'publication-inachevee'
  | 'copie-durable-absente'
  | 'contexte-de-reprise-invalide'
  /**
   * TEMPORAIRE, et c'est tout l'inverse des trois autres : un appel provider tournait encore quand
   * la reprise a ete tentee. Rien n'est casse, aucun fichier n'est touche, la meme demande repart
   * plus tard.
   *
   * Mesure du 2026-09-07 : au demarrage, 11 conversations vieilles de plusieurs jours
   * ont recu ce refus. Chaque refus etant ecrit dans la conversation, leur date de derniere touche
   * a bouge -- elles sont remontees en tete de liste et sont repassees en pastille « termine, non
   * lu ». L'utilisateur a vu sa liste entiere repeinte par un evenement qui n'avait rien produit.
   * Classer ce refus permet de l'ecrire SANS bouger cette date.
   */
  | 'appel-provider-actif'

/** Vrai quand le refus se reglera seul : la meme demande repart plus tard, telle quelle. */
export function refusDeRepriseEstTransitoire(refus: RefusDeReprise | undefined): boolean {
  return refus === 'appel-provider-actif'
}

/**
 * Vrai pour TOUT refus de reprise, transitoire ou definitif : aucun d'eux ne raconte du travail.
 *
 * DEUX AXES DISTINCTS, longtemps confondus. « Definitif » decide si le checkpoint doit etre
 * retire (ne pas rejouer un run mort). « Raconte du travail » decide si la date de derniere
 * touche de la conversation doit bouger. Un refus de reprise n'execute rien et ne touche aucun
 * fichier, quelle que soit sa cause : il ne doit donc JAMAIS repeindre la liste.
 *
 * Mesure du 2026-09-07, journal de demarrage de 10:20 : 13 refus de reprise ecrits en
 * 12 secondes dans 11 conversations vieilles de plusieurs jours. UN SEUL etait
 * `appel-provider-actif` ; les 12 autres etaient `copie-durable-absente`, classes definitifs donc
 * encore comptes comme du travail. Ne traiter que le cas transitoire ne couvrait qu'un
 * treizieme du defaut observe.
 */
export function refusDeRepriseRaconteDuTravail(refus: RefusDeReprise | undefined): boolean {
  return refus === undefined
}

/**
 * Les 5 `detail` DÉFINITIFS de `validateRecoveryContext` (`worktree-manager.ts:3422-3444`),
 * atteints via `run-worktree-coordinator.ts:385` et `:502` sous la forme
 * « Reprise du worktree refusée : <detail> ».
 *
 * DÉCISION — le 6e `detail` (`worktree-manager.ts:3418`) est VOLONTAIREMENT EXCLU. Celui-là
 * n'est pas un littéral : il ré-emballe le message d'une erreur arbitraire attrapée
 * (`error instanceof Error ? error.message : String(error)`). Un tel message peut décrire une
 * condition TRANSITOIRE (un `index.lock` git, un verrou, un disque momentanément indisponible) ;
 * le classer « définitif » ferait oublier le checkpoint d'un run parfaitement reprenable — on
 * tuerait un run récupérable pour économiser un rejeu. C'est exactement le cas que la péremption
 * générique (36 h) doit ramasser, pas ce classificateur.
 */
const DETAILS_DEFINITIFS = [
  'Le contexte durable ne correspond pas à ce dépôt.',
  'Le SHA de départ durable est invalide.',
  'Le SHA source durable est invalide ou indisponible.',
  'La branche ou le SHA durable n’existe plus dans ce dépôt.',
  'Le SHA durable n’appartient plus à la branche capturée.'
] as const

/** États de publication (`worktree-run-state.ts`) où le travail est sur la branche. */
const PUBLICATIONS_ACQUISES: ReadonlySet<string> = new Set([
  'published',
  'cleanup-pending',
  'complete'
])
const PUBLICATIONS_INACHEVEES: ReadonlySet<string> = new Set(['pending', 'integrating'])

/** Apostrophe typographique ↔ ASCII : un transport peut normaliser l'une en l'autre. */
function normaliserApostrophes(texte: string): string {
  return texte.replace(/[’']/g, "'")
}

export function classifierRefusDeReprise(message: string): RefusDeReprise | undefined {
  // Le TEXTE exact vient de `execution-supervisor.ts:261` : « Reprise refusee : N appel(s)
  // provider encore actif(s). Refus transitoire, aucun fichier touche […] ». Les accents ne sont
  // pas garantis a la source (le message est ecrit sans), on ne s'appuie donc que sur l'ossature.
  if (/Reprise refus[ée]+e?\s*:.*appel\(s\) provider encore actif/.test(message)) {
    return 'appel-provider-actif'
  }
  // « Engagée » ne dit pas « finie » : seul l'état nommé le dit. Tout état y passait pour publié, et
  // deux lots dont l'envoi avait été coupé ont été annoncés sur la branche sans y être.
  const etat = /Reprise du worktree refusée[^:]*: publication (\S+) déjà engagée/.exec(message)?.[1]
  if (etat && PUBLICATIONS_ACQUISES.has(etat)) return 'publication-acquise'
  if (etat && PUBLICATIONS_INACHEVEES.has(etat)) return 'publication-inachevee'
  // Même verdict, AUTRE phrase : `worktree-manager-cycle.ts:663` ne l'émet que DANS la branche
  // `preparedShaIsPublished` — la SHA préparée est prouvée sur la base, seule sa SHA exacte de
  // publication manque pour ranger la copie (la branche de l'agent a bougé depuis). Non classé, ce
  // refus repeignait en « échec » le tour final d'un lot déjà sur main, à chaque démarrage
  // (mesuré le 27/11 sur deux fils de lot). Le chemin `publication-acquise` ne range rien : la
  // branche, et ce qu'elle porte au-delà de la SHA publiée, reste intacte.
  if (/La SHA exacte de la publication historique est indisponible/.test(message)) {
    return 'publication-acquise'
  }
  // Les deux apostrophes acceptées : le message source porte U+2019, mais un transport peut la
  // normaliser en ASCII.
  if (/copie durable à reprendre n[’']existe plus/.test(message)) {
    return 'copie-durable-absente'
  }
  // Même cause, AUTRE phrase : `run-worktree-coordinator.ts:272` refuse quand la copie durable
  // suivie est absente ou incomplète. La reprise ne pourra jamais aboutir non plus.
  if (
    /Reprise du worktree impossible pour .+ : copie durable absente ou incomplète/.test(message)
  ) {
    return 'copie-durable-absente'
  }
  // Même verdict, TROISIÈME phrase : `verdictAppartenance` (`worktree-manager.ts`) refuse un
  // dossier qui a perdu son `.git` — git remonte sur le dépôt principal. Le dossier existe encore,
  // mais ce n'est plus une copie : aucun redémarrage ne la refera. Mesuré le 2026-11-05
  // Non classé, ce refus a rejoué la reprise à chacun des 33 démarrages, 33 runs
  // rouges identiques. La variante « Impossible de prouver la racine » reste NON classée : elle
  // naît d'un git qui a échoué, possiblement un instant.
  if (/La copie .+ n[’']est pas une racine de travail : git remonte sur /.test(message)) {
    return 'copie-durable-absente'
  }
  const normalise = normaliserApostrophes(message)
  for (const detail of DETAILS_DEFINITIFS) {
    if (normalise.includes(normaliserApostrophes(detail))) {
      return 'contexte-de-reprise-invalide'
    }
  }
  return undefined
}
