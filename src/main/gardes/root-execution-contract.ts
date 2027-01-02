import { existsSync } from 'node:fs'
import type { ExecutionEvidence } from '../providers/types'
import {
  commandeDuTerminal,
  testsDuTerminal,
  testsNonComptes
} from '../providers/tests-du-terminal'
import { attributedPaths, normalized } from '../providers/causal-verification-evidence'
import { classifyMutationConfidence } from '../orchestration/task-mutation-classifier'
import { cadrageRefuse } from '../orchestration/frame-cas-limites'
import { grilleCleanEnDefaut, libelleGrilleEnDefaut } from '../orchestration/grille-clean'
import { ENTETE_CONTEXTE_COMMUN, ENTETE_DEFAUTS_DU_JUGE } from '../../shared/plan-de-lots'
import { sansRaisonDeLEssaiPrecedent } from '../../shared/plan-de-lots-travail-garde'
import { sansSequencesAnsi } from '../../shared/ansi'
import { sansPrecisionDeTache } from '../../shared/lecture-retenue'

export const ROOT_DOD = {
  analysis: 'Analyse demandee presente dans le livrable',
  mutation: 'Mutation demandee produite avec une preuve executable',
  tests: 'Tests demandes executes avec un code de sortie 0',
  commit: 'Commit demande publie avec une identite Git verifiable'
} as const

export interface RootExecutionRequirements {
  analysis: boolean
  mutation: boolean
  tests: boolean
  commit: boolean
}

const ANALYSIS_REQUEST = /\b(?:scout|audit|analys|inspect|cherche|trouve|repere|explore)\w*/i
const TEST_REQUEST =
  /\b(?:tests?|test(?:e|er|ez|s)?|vitest|verification|verifi\w*|rouge\s*(?:vers|->|→)\s*vert|exit\s*0)\b/i
/**
 * « PUBLIER » TOUT SEUL N'EST PAS UN COMMIT — mesure du 2026-09-16
 * turnId 4e502786-4887-4101-85b3-ea2dee304091.
 *
 * La demande etait « ... online ready a etre PUBLIE SUR LE MARKET » : une mise en vente sur une
 * boutique (Roblox, Steam, itch.io, App Store). Le mot `publie\w*` seul suffisait pourtant a exiger
 * « Commit demande publie avec une identite Git verifiable ». Lu dans le RUN.md de ce run : la case
 * est restee `- [ ]` alors qu'aucun commit n'avait jamais ete demande, et le run a ferme
 * `status: green` avec cette obligation non tenue — une DoD qui ment des deux cotes (elle reclame ce
 * qui n'est pas demande, puis se laisse fermer quand meme).
 *
 * Le verbe garde sa valeur par defaut — « repare puis publie » reste un commit demande — mais il
 * PERD cette valeur des que la phrase nomme une BOUTIQUE dans les trois mots qui suivent (market,
 * store, boutique, Steam, itch, Roblox, magasin, plateforme). Le changement est volontairement
 * borne a cette levee : tout le reste du motif est inchange. Sens d'erreur impose par ce fichier :
 * faux negatif tolere, faux positif JAMAIS.
 */
// fix-ok: le motif COMMIT_REQUEST prenait le verbe « publier » d'une mise en vente sur boutique
// (« online ready a etre publie sur le market », turnId 4e502786-4887-4101-85b3-ea2dee304091)
// pour une demande de commit git : la DoD exigeait alors un commit jamais demande, case laissee
// `- [ ]` dans le RUN.md et run ferme `status: green` malgre tout. Cause mesuree, correctif borne
// a la seule levee « publie + boutique dans les 3 mots suivants ».
const COMMIT_REQUEST =
  /\b(?:publie\w*(?!(?:[\s-]+[\w'’]+){0,3}[\s-]+(?:markets?|marketplaces?|stores?|boutiques?|magasins?|plateformes?|steam|itch|roblox|epic|(?:app|play)\s*stores?)\b)(?:\s+(?:les?|un|une|ces|mes|nos|vos)\s+(?:changements?|commit|branche))?|push(?:e|er|ez|ons)?|(?:fais|fait|faire|cree|realise)\w*\s+(?:un\s+)?commit|(?:puis|ensuite|et)\s+commit(?:e|er|ez)?|commit(?:e|er|ez)?\s+(?:les?\s+)?(?:changements?|modifications?|code|branche))\b/i

const CLAUSE_BOUNDARY = /(?:[.;:!?,]|\b(?:mais|puis|ensuite|cependant|toutefois)\b)/gi
const NEGATED_MENTION_PREFIX =
  /(?:\b(?:sans|ni|aucun(?:e|s|es)?|zero|pas(?:\s+de)?|jamais|interdi\w*\s+de|evit\w*\s+de|without|no)\b(?:\s+\w+){0,6}\s*|\b(?:ne|n['’]\w*)(?:\s+\w+){0,6}\s+(?:pas|jamais|aucun(?:e|s|es)?|rien)\b(?:\s+\w+){0,4}\s*|\b(?:do\s+not|don't)(?:\s+\w+){0,4}\s*)$/i
const DIRECT_NEGATION_PREFIX = /\b(?:ne|n['’]\w*|not)\s*$/i
const DIRECT_NEGATION_SUFFIX = /^\s*(?:\w+\s+){0,3}(?:pas|jamais|rien|aucun(?:e|s|es)?|not)\b/i

function clauseBefore(text: string, index: number): string {
  const prefix = text.slice(Math.max(0, index - 120), index)
  let boundaryEnd = 0
  for (const boundary of prefix.matchAll(new RegExp(CLAUSE_BOUNDARY.source, 'gi'))) {
    boundaryEnd = (boundary.index ?? 0) + boundary[0].length
  }
  return prefix.slice(boundaryEnd)
}

/** Une mention interdite décrit une non-action ; elle ne doit jamais devenir une case de DoD. */
function hasRequestedAction(text: string, request: RegExp): boolean {
  const matcher = new RegExp(request.source, request.flags.includes('i') ? 'gi' : 'g')
  for (const match of text.matchAll(matcher)) {
    const start = match.index ?? 0
    const before = /^(?:puis|ensuite|et)\b/i.test(match[0]) ? '' : clauseBefore(text, start)
    const after = text.slice(start + match[0].length, start + match[0].length + 48)
    const negated =
      NEGATED_MENTION_PREFIX.test(before) ||
      (DIRECT_NEGATION_PREFIX.test(before) && DIRECT_NEGATION_SUFFIX.test(after))
    if (!negated) return true
  }
  return false
}

/**
 * Compile uniquement les obligations explicites et falsifiables du prompt. Une demande de lecture
 * seule conserve une DoD vide ; une demande composee analyse + mutation ne peut plus etre fermee par
 * le seul sous-run d'analyse.
 */
export function rootExecutionRequirements(
  task: string,
  phasesProgrammees?: readonly string[]
): RootExecutionRequirements {
  // Les obligations se lisent dans les mots de l'utilisateur, pas dans la compréhension ajoutée à
  // la tâche : elle semait des cases (tests, analyse) que personne n'avait demandées — 10 runs sur
  // 47 mesurés du 03 au 10/11/2026, dont 3 refusés.
  const normalized = sansPrecisionDeTache(task)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
  const confiance = classifyMutationConfidence(task)
  const demandee = confiance !== 'read-only'
  // Le TEXTE dit ce que l'utilisateur envisage ; le PROGRAMME dit ce que le run va jouer. Un run
  // limite a frame/scout/terrain n'ecrit rien : lui demander une mutation, un test ou un commit est
  // insatisfaisable par construction. L'ANALYSE, elle, reste due : il peut la tenir.
  const ecrit = !programmeSansEcriture(phasesProgrammees)
  return {
    analysis: demandee && hasRequestedAction(normalized, ANALYSIS_REQUEST),
    // La MUTATION exige la confiance PLEINE, pas la simple absence de lecture seule. `uncertain`
    // veut dire « on ne sait pas » : en tirer une obligation prouvable est un faux rouge garanti
    // (mesure du 2026-08-22, deux mesures perdues sur ce refus). On desarme l'OBLIGATION, jamais la
    // CAPACITE : `isMutationTask` reste vrai sur `uncertain`, donc worktree isole et catalogue de
    // commandes sont conserves — meme compromis que celui documente pour `verifi`.
    mutation: confiance === 'mutation' && ecrit,
    tests: demandee && ecrit && hasRequestedAction(normalized, TEST_REQUEST),
    commit: demandee && ecrit && hasRequestedAction(normalized, COMMIT_REQUEST)
  }
}

export function rootDodLabels(task: string, phasesProgrammees?: readonly string[]): string[] {
  const required = rootExecutionRequirements(task, phasesProgrammees)
  const labels: string[] = []
  if (required.analysis) labels.push(ROOT_DOD.analysis)
  if (required.mutation) labels.push(ROOT_DOD.mutation)
  if (required.tests) labels.push(ROOT_DOD.tests)
  if (required.commit) labels.push(ROOT_DOD.commit)
  return labels
}

export interface RootExecutionProofs {
  phases: Array<{ phase: string; text?: string; executionEvidence?: ExecutionEvidence[] }>
  publishedCommitSha?: string
}

function successfulEvidence(item: ExecutionEvidence): boolean {
  return item.ok && !/^(?:failed|error|cancelled|aborted)$/i.test(item.status)
}

/**
 * « un TEMP placé dans une copie fait lancer le vrai `npm test` par x.test.ts » DÉCRIT un effet, la
 * phrase ne demande pas cette commande. Lue comme une demande, elle faisait refuser les preuves
 * `vitest` pourtant réclamées (lots 7 et 8 de plan-f819c2f8, 2026-12-26).
 *
 * Le sujet (« un TEMP », « ce script », « qui ») est exigé dans la même proposition : « corrige et fait
 * lancer npm test », impératif mal orthographié, reste une demande. L'effet s'arrête à la première
 * ponctuation ou conjonction : « … fait lancer vitest, puis lance npm test » garde aussi la sienne.
 */
const COMMANDE_EXPLIQUEE =
  /\b(?:une?|les?|la|ce|cet|cette|ces|ils?|elles?|qui)\b(?:(?!\b(?:puis|ensuite|et|mais)\b)[^(),.;:\n]){0,80}?\b(?:fait|font|fera|feront|ferait|feraient|faisait|faisaient)\s+(?:re)?(?:lancer|jouer|tourner|executer|demarrer|partir)\b(?:(?!\b(?:puis|ensuite|et|mais)\b)[^(),.;:\n])*/g

/** « Constat : », « **Constat (31/12)** : » en tête de ligne : le seul endroit où un récit se reconnaît. */
const LIGNE_DE_CONSTAT =
  /^([ \t>*_#-]*constats?\b[*_]*(?:[ \t]*\([^)\n]*\))?[*_]*[ \t]*:[*_]*)([^\n]*)/gmu

/**
 * « `npm run test:unit`, joué avec l'Electron de l'app, a été coupé » : la commande ouvre la phrase et en
 * est le SUJET, son verbe dit au passé ce qui lui est arrivé. La liste des participes est fermée : « a été
 * demandé », « n'a pas été lancé », « doit être joué » restent des exigences. Les accents sont lus, car
 * sans eux « joué » se confond avec l'ordre « joue ».
 */
const COMMANDE_RACONTEE =
  /((?:^|[.!?][*_]*\s)\s*(?:(?:la|cette) commande\s+)?)(?:`[^`\n]+`|(?:npx\s+)?(?:npm\s+(?:run\s+)?test[\w:-]*|vitest|pytest|dotnet\s+test))(?=(?:\s*,\s*(?:re)?(?:joué|lancé|exécuté)e?(?!\p{L})(?:[^,;:.\n]|\.(?=\S)){0,120},)?\s+(?:a|avait)\s+(?:(?:été\s+)?(?:coupé|interrompu|arrêté|tué|bloqué|joué|rejoué|lancé|relancé|exécuté)e?|échoué|planté|expiré|dépassé|duré|tourné)(?!\p{L}))/gu

/**
 * Un ordre qui reprend la commande racontée sans la renommer (« relance-la », « il faut la rejouer »,
 * « elle doit passer », « corrige et relance »). Il rend le récit exigible : dans le doute, on exige.
 */
const ORDRE_SUR_LA_COMMANDE_RACONTEE =
  /(?<!\p{L})(?:(?:re)?(?:lance|joue|fai[st]|exécute|teste|passe)[rzs]?-(?:le|la|les)|(?:la|le|les|à)\s+(?:re)?(?:lancer|jouer|faire|exécuter|passer)|(?:re)?(?:lance|joue|exécute)[rz]?\s+(?:toute\s+)?(?:la|cette)\s+(?:même\s+)?(?:suite|commande)|(?:et|puis|ensuite|[.;:,])\s*re(?:lance|joue|exécute)[rz]?(?=\s*(?:[.;:,!\n]|$|jusqu))|(?:il|elle)\s+doit)(?!\p{L})/u

/**
 * Retire de la demande les commandes qu'elle DÉCRIT sans les demander : l'effet d'un acteur
 * (`COMMANDE_EXPLIQUEE`) ou un fait passé (`COMMANDE_RACONTEE`). Seule la mention décrite part, le reste de
 * la phrase garde ses ordres.
 */
function sansCommandesDecrites(demande: string): string {
  const texte = demande.normalize('NFC').toLowerCase()
  const sansRecit = ORDRE_SUR_LA_COMMANDE_RACONTEE.test(texte)
    ? texte
    : texte.replace(
        LIGNE_DE_CONSTAT,
        (_ligne, titre: string, recit: string) => titre + recit.replace(COMMANDE_RACONTEE, '$1')
      )
  return sansRecit
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(COMMANDE_EXPLIQUEE, ' ')
}

/** La commande jouée est-elle celle que la demande réclame ? */
function repondALaDemande(task: string, jouee: string): boolean {
  const commande = jouee.toLowerCase()
  // Seule la demande propre choisit la commande attendue : « vitest à côté de chaque .tsx », lu dans
  // le contexte commun d'un plan, faisait refuser `tests.ps1` (code 0, vitest compris) trois fois de
  // suite au lot 7 de plan-02e10bc4 (run-26218cd842c9-1, 2026-11-20).
  const requested = sansCommandesDecrites(demandePropre(task))
  // Une commande INTERDITE (« pas npm test entier », « jamais npm test ») n'est pas demandée : même
  // lecture des négations que la DoD (`hasRequestedAction`). Avant, un simple `.test()` faisait de
  // l'interdiction la SEULE preuve acceptée (plan-a53e62ac, lot 1, conv-1655, 2026-11-06).
  const demande = (motif: RegExp): boolean => hasRequestedAction(requested, motif)
  if (demande(/\bnpm\s+(?:run\s+)?test\b/)) {
    return /\bnpm\s+(?:run\s+)?test\b/.test(commande)
  }
  if (demande(/\bvitest\b/)) return /\bvitest\b/.test(commande)
  if (demande(/\bpytest\b/)) return /\bpytest\b/.test(commande)
  if (demande(/\bdotnet\s+test\b/)) return /\bdotnet\s+test\b/.test(commande)
  if (demande(/\btests?\b/)) {
    return /\b(?:tests?|vitest|jest|pytest|ctest)\b|\b(?:npm|pnpm|yarn)\s+(?:run\s+)?test\b|\b(?:dotnet|cargo|go)\s+test\b/.test(
      commande
    )
  }
  return true
}

/**
 * Les tests demandés que cette commande a joués, chacun avec l'issue de son DERNIER passage. Un lint
 * rouge à côté du test demandé ne le concerne pas. Codex ne pose pas `testsLus` sur sa preuve : le bilan
 * est alors relu dans la sortie qu'elle garde.
 */
function issuesDesTestsDemandes(task: string, item: ExecutionEvidence): Map<string, boolean> {
  const lus =
    item.testsLus ??
    testsDuTerminal(commandeDuTerminal(item.command ?? ''), {
      codeDeSortie: item.exitCode ?? null,
      sortie: item.stdout ?? ''
    })
  return new Map(
    lus
      .filter((test) => repondALaDemande(task, test.commande))
      .map((test) => [
        `${test.changementDeDossier ?? ''}\n${test.commande}`,
        test.codeDeSortie === 0
      ])
  )
}

/** vitest lancé directement : lui seul finit toujours par un bilan reconnaissable. */
const VITEST_DIRECT = /^(?:npx(?:\.cmd)?\s+(?:-\S+\s+)*)?vitest\b|vitest\.mjs\b/i

/**
 * vitest a tourné, mais rien ne dit son issue : `… | tail -2` rend le code de `tail` et coupe le bilan. Une
 * ligne « Tests » ou « Test Files » restée visible suffit, sauf si elle annonce un échec. Les autres outils
 * n'ont pas de bilan connu ici : les refuser ferait une fausse alerte de chaque `dotnet test | tail`.
 */
function vitestDemandeSansIssue(task: string, item: ExecutionEvidence): boolean {
  // Une sortie vide n'est pas gardée sur la preuve : absente, elle ne montre pas de bilan non plus.
  const sortie = item.stdout ?? ''
  const illisibles = testsNonComptes(commandeDuTerminal(item.command ?? ''), {
    // Code absent d'une preuve réussie : même lecture que `verificationTargetsRequest`.
    codeDeSortie: item.exitCode ?? 0,
    sortie
  }).filter((commande) => VITEST_DIRECT.test(commande) && repondALaDemande(task, commande))
  if (illisibles.length === 0) return false
  const bilan = sansSequencesAnsi(sortie)
    .split(/\r?\n/)
    .filter((ligne) => /^\s*(?:Test Files|Tests)\s.*\b(?:passed|failed)\b/.test(ligne))
  return bilan.length === 0 || bilan.some((ligne) => /\bfailed\b/.test(ligne))
}

function verificationTargetsRequest(task: string, item: ExecutionEvidence): boolean {
  if (item.kind !== 'verification' || !successfulEvidence(item) || (item.exitCode ?? 0) !== 0) {
    return false
  }
  return (
    repondALaDemande(task, `${item.command ?? ''} ${item.summary ?? ''}`) &&
    ![...issuesDesTestsDemandes(task, item).values()].includes(false) &&
    !vitestDemandeSansIssue(task, item)
  )
}

/**
 * Une preuve verte ne vaut plus si la MÊME commande a rougi ensuite : le travail a changé entre les deux.
 * Une autre commande rouge n'efface rien, et un nouveau passage vert se prouve lui-même.
 */
function testDemandeProuve(task: string, preuves: readonly ExecutionEvidence[]): boolean {
  return preuves.some((item, rang) => {
    if (!verificationTargetsRequest(task, item)) return false
    const verts = [...issuesDesTestsDemandes(task, item).keys()]
    return !preuves.slice(rang + 1).some((suivante) => {
      const issues = issuesDesTestsDemandes(task, suivante)
      return verts.some((test) => issues.get(test) === false)
    })
  })
}

export function rootRequirementChecks(
  task: string,
  proofs: RootExecutionProofs
): Array<{ label: string; checked: boolean }> {
  const required = rootExecutionRequirements(task)
  const evidence = proofs.phases.flatMap((phase) => phase.executionEvidence ?? [])
  const checks: Array<{ label: string; checked: boolean }> = []
  if (required.analysis) {
    checks.push({
      label: ROOT_DOD.analysis,
      // TOUTE phase porteuse d'un livrable TEXTUEL coche l'analyse — y compris `build` et `clean`.
      //
      // Ce predicat filtrait sur `noeudSansEcriture` (scout/frame/terrain + noeuds skill). Defaut
      // MESURE le 2026-09-03 (run-90383ebef541-1) : un run qui n'a joue que `build` — six
      // fois, 4 607 a 9 803 caracteres de livrable chacune, lu dans
      // `.autowin-data/autowin-os/run-state/run-90383ebef541-1.json` — a ete bloque SIX fois de
      // suite par « Promis mais pas fait : "Analyse demandee presente dans le livrable" », avec un
      // verdict de juge vide. `build` ecrit, donc la case n'etait cochable a AUCUN prix : meme
      // pathologie que celle deja documentee ici pour la MUTATION le 2026-08-18, en miroir. Et
      // `rootExecutionRequirements` l'annonce pourtant : « L'ANALYSE, elle, reste due : il peut la
      // tenir » — elle ne pouvait pas la tenir.
      //
      // REGLE, en deux temps, et le second temps n'est PAS un assouplissement du premier :
      //   1. Le run a JOUE au moins une phase d'analyse (scout/frame/terrain ou noeud skill) ->
      //      c'est ELLE qui doit rendre l'analyse. Une phase d'analyse MUETTE n'est pas blanchie par
      //      le texte du build : intention deja testee (`conv-runs.dod-honnete.test.ts:122` « ne
      //      confond ni une phase scout vide ni un lint avec les livrables demandes », et
      //      `root-execution-contract.lecture-seule.test.ts:142` « pas de blanchiment par la forme »).
      //   2. Le run n'a joue AUCUNE phase d'analyse -> le livrable textuel d'une phase ecrivante la
      //      porte. Sans ce second temps l'exigence est insatisfaisable, et c'est le defaut mesure.
      //
      // Le texte reste OBLIGATOIRE dans les deux cas : un livrable vide, ou aucune phase jouee, ne
      // coche pas. Ce gate ne juge jamais le CONTENU de l'analyse (c'est le travail du juge), il
      // constate qu'un livrable textuel existe la ou il pouvait exister. Les trois falsificateurs de
      // `root-execution-contract.analyse-phase-ecrivante.test.ts` tiennent ces trois bords.
      checked: (() => {
        const phasesDAnalyse = proofs.phases.filter((phase) => noeudSansEcriture(phase.phase))
        const porteuses = phasesDAnalyse.length > 0 ? phasesDAnalyse : proofs.phases
        return porteuses.some((phase) => Boolean(phase.text?.trim()))
      })()
    })
  }
  if (required.mutation) {
    checks.push({
      label: ROOT_DOD.mutation,
      checked: evidence.some((item) => item.kind === 'mutation' && successfulEvidence(item))
    })
  }
  if (required.tests) {
    checks.push({
      label: ROOT_DOD.tests,
      checked: testDemandeProuve(task, evidence)
    })
  }
  if (required.commit) {
    checks.push({ label: ROOT_DOD.commit, checked: Boolean(proofs.publishedCommitSha?.trim()) })
  }
  return checks
}

/** Phases qui n'ECRIVENT rien : leur livrable est un texte, pas une mutation. */
const PHASES_LECTURE_SEULE = new Set(['scout', 'frame', 'terrain'])

/** Les huit phases du pipeline. Tout autre identifiant de noeud designe une SKILL du disque. */
const PHASES_PIPELINE = new Set([
  'scout',
  'frame',
  'terrain',
  'build',
  'clean',
  'judge',
  'kaizen',
  'remake'
])

/**
 * Ce noeud produit-il un texte plutot qu'une mutation ?
 *
 * Les trois phases d'analyse, PLUS tout noeud SKILL. Leur LIVRABLE est un texte : exiger d'eux une
 * preuve de mutation a la cloture ferait sortir rouge un run correct — defaut vecu le 2026-08-18
 * sur scout. Ce classement porte sur ce que la phase DOIT produire, pas sur ses droits : depuis le
 * 2026-09-04 toutes les phases ont les memes droits que le chat (`sandboxForPhase`), donc une phase
 * d'analyse PEUT ecrire si la tache l'exige — on ne le lui RECLAME simplement pas.
 *
 * Les huit phases gardent leur classement d'origine : `judge`, `kaizen` et `remake` ne sont PAS
 * ajoutes ici, ce serait un changement de comportement hors sujet.
 */
function noeudSansEcriture(phase: string): boolean {
  return PHASES_LECTURE_SEULE.has(phase) || !PHASES_PIPELINE.has(phase)
}

/**
 * Le run n'a joué QUE des phases de lecture — il n'a donc aucune mutation à prouver.
 *
 * Défaut vécu le 2026-08-18 : « Statut "red" : la clôture a été refusée en amont » sur un scout qui
 * avait pourtant rendu sa shortlist. Le prompt était classé MUTATION (`isMutationTask` → true) et,
 * depuis que « scout » nomme déterministement la phase, le run ne jouait QUE scout. La clôture
 * exigeait alors une preuve d'exécution mutante qu'un run en lecture seule ne peut pas produire :
 * exigence structurellement insatisfaisable, donc rouge à chaque fois.
 *
 * Un run se juge sur ce qu'on lui a demandé de JOUER, pas sur ce que la phrase de l'utilisateur
 * laissait entrevoir pour la suite. Un tableau vide n'est PAS blanchi : sans phase, il n'y a rien à
 * déclarer en lecture seule.
 */
/**
 * Le PROGRAMME du run ne comporte aucune phase qui ecrit — pendant a `runEnLectureSeule`, mais en
 * AMONT : celui-ci se prononce sur les phases PROGRAMMEES (avant execution, ce que connaissent
 * `regimePhases`/`effectivePhases`), celui-la sur les phases JOUEES (apres execution).
 *
 * `undefined` ou tableau vide = « on ne sait pas » → aucune obligation n'est levee. Un programme
 * inconnu ne blanchit rien : c'est ce qui rend le parametre sur derriere un appelant non migre.
 */
export function programmeSansEcriture(phases?: readonly string[]): boolean {
  return Array.isArray(phases) && phases.length > 0 && phases.every((p) => noeudSansEcriture(p))
}

export function runEnLectureSeule(phases: readonly { phase: string }[]): boolean {
  return phases.length > 0 && phases.every((entree) => noeudSansEcriture(entree.phase))
}

/**
 * Une CIBLE NOMMEE est un chemin de fichier porte par un ANCRAGE `chemin:ligne` dans la demande.
 *
 * Defaut vecu : quatre runs d'affilee ont ferme `succeeded`, gate vert, juges 96/100,
 * en corrigeant un AUTRE fichier que celui que l'utilisateur avait nomme. Le gate evalue la QUALITE
 * de ce qui est produit ; personne n'evaluait la CORRESPONDANCE avec ce qui etait demande.
 *
 * Le numero de ligne est le discriminant, pas la mention : une reference documentaire, un exemple,
 * un `.test.ts` cite en passant n'en portent pas. Sens d'erreur IMPOSE : faux negatif tolere, faux
 * positif JAMAIS — un faux blocage rendrait l'app inutilisable.
 * Le numero doit etre ENTIER : dans « x.ts : 0e08269e », le 0 ouvre un identifiant, pas une ligne.
 */
const EXTENSIONS_CIBLE =
  'ts|tsx|js|jsx|mjs|cjs|json|md|ps1|psm1|py|cs|sql|css|scss|html|yml|yaml|sh|rs|go|java|xml'
const CIBLE_ANCREE = new RegExp(
  `((?:[\\w.@~-]+[/\\\\])+[\\w.@-]+\\.(?:${EXTENSIONS_CIBLE}))\\s*:\\s*(\\d{1,6})(?!\\w)`,
  'gu'
)
/**
 * Un chemin cité comme MODÈLE ou comme POINT DE COMPARAISON n'est pas une cible.
 *
 * Défaut vécu (2026-11-05) : la demande citait deux fichiers au format
 * `chemin:ligne` comme références (« utilise le TimeProvider déjà employé dans X:77 », « alors que le
 * verrou V2 prend celle du serveur de base (Y:31) »). Le contrôle final a exigé leur modification et
 * refusé 202 fois de suite un travail juste et publié (364 $).
 *
 * Le marqueur doit être PROCHE du chemin : 5 mots au plus, sans « et / puis / ou » entre les deux.
 * « Utilise X déjà employé dans le service et corrige src/x.ts:12 » garde donc sa cible. Lu sur le
 * texte sans accents (voir `ciblesNommees`).
 */
const MENTION_DE_REFERENCE = new RegExp(
  String.raw`\b(?:deja\s+(?:employ|utilis|present|en\s+place|appliqu|fait)\w*|(?:alors|tandis)\s+qu\w*|(?:celle|celui|celles|ceux)\s+d\w*|comme\s+(?:dans|chez)|a\s+l['’]image\s+d\w*|sur\s+le\s+modele\s+d\w*|already\s+(?:used|done|present)\w*|as\s+(?:in|done\s+in))\b` +
    String.raw`(?:\s+(?!(?:et|puis|ou|and|then|or)\b)[\w'’.\x60-]+){0,5}[\s(\x60"'«]*$`,
  'i'
)

/**
 * « voir chemin:ligne » renvoie à une LECTURE : la source d'un fait, pas le fichier à modifier.
 *
 * Défaut vécu (2026-12-18, conv-2749, lot 6 du plan-d1e0a60a) : « Décision = état de la demande +
 * motif (…, voir Serveur/Socle/EcransGeneres/ReclamationRefusV2.cs:125-182 ; vérifie cette
 * hypothèse) ». Le contrôle final a exigé la modification de ce fichier et arrêté un banc fait et
 * prouvé (9,07 $). Deux mots au plus entre « voir » et le chemin (« voir aussi », « see the file ») :
 * « Fais voir le panneau replié dans X:40 » garde sa cible, et « voir et corrige X:12 » aussi.
 */
const RENVOI_DE_LECTURE = new RegExp(
  String.raw`\b(?:voir|see)(?:\s+(?!(?:et|puis|ou|and|then|or)\b)[\w'’.\x60-]+){0,2}[\s(\x60"'«]*$`,
  'i'
)

/**
 * Un paragraphe OUVERT par « Localisation de départ : » (ou « Localisation : », « Point de départ : »)
 * situe l'enquête : ses chemins disent où regarder d'abord, pas quoi modifier.
 *
 * Défaut vécu (2026-12-21, conv-3029, lot 1 du plan-1a31064e) : « Localisation de départ : le
 * message est X.AccesRefuse (Serveur/Socle/EcransMain/AdressesCommandesWeb.cs:19), rendu par … »,
 * puis « Trouve si le refus vient de ce contrôle ou des données du banc ; corrige à la cause ». La
 * cause était dans les données, le contrôle cité devait rester tel quel. Le contrôle final a exigé
 * sa modification et arrêté deux fois un travail fait et prouvé (13,68 $ puis 3,04 $). Le marqueur
 * doit OUVRIR le paragraphe : « Corrige la localisation de départ calculée dans x.ts:12 » garde sa
 * cible, et un chemin d'un autre paragraphe aussi.
 */
const PARAGRAPHE_DE_LOCALISATION =
  /^\s*(?:[-*>]\s*)?(?:\*\*)?(?:localisation(?:\s+de\s+depart)?|point\s+de\s+depart|starting\s+point|where\s+to\s+look)(?:\*\*)?\s*:/i

function dansUnParagrapheDeLocalisation(texte: string, index: number): boolean {
  return PARAGRAPHE_DE_LOCALISATION.test(texte.slice(texte.lastIndexOf('\n', index - 1) + 1, index))
}

/**
 * Dans une demande de TESTS, la liste ouverte par « À couvrir : » nomme le code SURVEILLÉ : ce sont
 * des tests qui sont à livrer, le code cité est juste et doit rester tel quel.
 *
 * Défaut vécu (2026-12-30, lot 22 d'un plan de tests) : « À couvrir, dans cet ordre : … 2) X.ts :
 * 244, 254 ». Le contrôle final a exigé la modification de ces sources et refusé deux fois un
 * travail qui ne devait livrer que des tests. Trois bornes gardent les vraies cibles : l'en-tête doit
 * OUVRIR le paragraphe, le mot « test » doit le précéder ou y figurer, et un point de la liste qui
 * porte un verbe de correction (« 2) corrige x.ts:30 ») reste exigé.
 */
const LISTE_A_COUVRIR = /^\s*(?:[-*>]\s*)?(?:\*\*)?(?:a\s+couvrir|to\s+cover)\b[^:\n]{0,60}:/i

function dansUneListeDeCodeATester(texte: string, index: number): boolean {
  const debutLigne = texte.lastIndexOf('\n', index - 1) + 1
  const avant = texte.slice(0, index)
  const paragraphe = avant.split(/\n[ \t]*\r?\n/).at(-1) ?? ''
  return (
    LISTE_A_COUVRIR.test(paragraphe) &&
    /\btests?\b/i.test(avant) &&
    !VERBE_DE_CORRECTION.test(texte.slice(debutLigne, index))
  )
}

/**
 * Une liste ouverte par « Exemples : » illustre ce qui vient d'être dit : ses chemins montrent un
 * usage, ils ne sont pas à modifier.
 *
 * Défaut vécu (2026-12-31, lot 31 d'un plan de tests) : la demande portait sur une aide commune,
 * citée sans ligne, puis « Exemples : X.test.ts:74 et :106, Y.test.ts:53 » montrait qui s'en sert.
 * Le contrôle final a exigé ces deux tests et arrêté deux fois un travail fait et prouvé. Deux bornes
 * gardent les vraies cibles : la liste s'arrête à la fin de sa phrase, et un verbe de correction plus
 * tôt dans la ligne la maintient (« Remplace les appels bloquants. Exemples : x.ts:12 »).
 */
const LISTE_D_EXEMPLES = /\b(?:exemples?|examples?)\s*:(?:(?![.!?]\s)[^\n])*$/i

function dansUneListeDExemples(texte: string, index: number): boolean {
  const ligne = texte.slice(texte.lastIndexOf('\n', index - 1) + 1, index)
  return LISTE_D_EXEMPLES.test(ligne) && !VERBE_DE_CORRECTION.test(ligne)
}

/**
 * « comme <Nom> (chemin:ligne) » : le chemin entre parenthèses situe le MODÈLE nommé juste avant.
 *
 * Défaut vécu (2026-12-10, conv-2440) : un fil chef refuse un lot en demandant « Mode et Message
 * dans la vue de l'écran, comme VueParametres (Pont/EcranParametres.cs:33…) ». Le contrôle final a
 * exigé la modification de ce modèle à deux runs verts de suite. Un seul mot entre « comme » et la
 * parenthèse, la parenthèse ouverte juste avant le chemin : « Affiche la valeur comme texte dans
 * x.ts:12 » garde sa cible.
 */
const MODELE_NOMME_EN_PARENTHESE = /\b(?:comme|like)\s+\x60?[\w.]+\x60?\s*\(\s*\x60?$/i

/**
 * La proposition qui PRÉCÈDE un chemin, lettre de lecteur comprise.
 *
 * `CIBLE_ANCREE` commence APRÈS `D:` (le deux-points n'est pas un caractère de chemin), et `:` est
 * une frontière de proposition (`CLAUSE_BOUNDARY`) : sans ce recul, la proposition d'un chemin
 * `D:\…` se réduisait à `\`, et rien de ce qui le précède n'était lu.
 */
function clauseAvantChemin(texte: string, index: number): string {
  const lecteur = /(?<![A-Za-z])[A-Za-z]:[\\/]?$/.exec(texte.slice(Math.max(0, index - 3), index))
  return clauseBefore(texte, lecteur ? index - lecteur[0].length : index)
}

/**
 * Un chemin cité ENTRE PARENTHÈSES pour illustrer une question de LECTURE désigne un endroit à
 * observer, pas un fichier à modifier.
 *
 * Défaut vécu (2026-11-05) : « Mesure d'abord qui lit encore ces
 * SKILL.md (skill_charger, appel par le nom sans barre dans X:107, …) ». Le contrôle final a exigé la
 * modification de X et refusé 220 fois un lot juste (402 $). La question doit porter un verbe de
 * MESURE suivi de « qui / où … lit, appelle, utilise… » : « Corrige le module qui lit la config
 * (x.ts:12) » garde sa cible. Même garde de conjonction que `MENTION_DE_REFERENCE`.
 */
const QUESTION_DE_LECTURE = new RegExp(
  String.raw`\b(?:mesur|verifi|regard|cherch|list|compt|trouv|identifi|recens|measur|check|find)\w*\s+(?:d['’]abord\s+|first\s+)?(?:qui|ou|who|where)\s+(?:\w+\s+){0,2}?(?:lit|lisent|appel\w*|utilis\w*|charg\w*|import\w*|depend\w*|reads?|calls?|uses?|loads?|imports?)\b` +
    String.raw`(?:\s+(?!(?:et|puis|ou|and|then|or)\b)[^\s()]*[^\s().;!?,]){0,8}\s*$`,
  'i'
)

/**
 * Un chemin cité ENTRE PARENTHÈSES comme PREUVE D'UN ÉTAT PASSÉ : la proposition qui ouvre la
 * parenthèse décrit à l'imparfait ce qui était (« étaient VERTS à la réunion du lot 22 (x.md:51,
 * arbre ee802df2) »). Le fichier situe la preuve ; il n'est pas à modifier.
 *
 * Défaut vécu (2026-12-21, lot 25 d'un plan de tests) : cette notice, seule cible ancrée de la
 * demande, était lue et jamais à modifier ; le contrôle final a refusé le run. Un verbe de
 * correction dans la même proposition garde la cible (« Corrige le calcul qui était faux (x.ts:12) »).
 * Une correction demandée APRÈS la parenthèse (« … était faux (x.ts:12) : corrige-le ») ne la garde
 * pas : faux négatif toléré, comme le veut l'en-tête de `CIBLE_ANCREE`.
 */
const ETAT_PASSE =
  /\b(?:(?:etai|avai|passai|marchai|fonctionnai|rendai|affichai|donnai|contenai|compilai|tournai|valai)(?:en)?t|was|were)\b/i
const VERBE_DE_CORRECTION =
  /\b(?:corrig|modifi|chang|remplac|ajout|retir|supprim|repar|reecri|adapt|deplac|renomm|fix|updat|replac|remov)\w*/i

function preuveDUnEtatPasse(avantParenthese: string): boolean {
  const proposition = clauseBefore(avantParenthese, avantParenthese.length)
  return ETAT_PASSE.test(proposition) && !VERBE_DE_CORRECTION.test(proposition)
}

/** Le texte qui précède la parenthèse encore ouverte où tombe ce chemin ; absent hors parenthèse. */
function avantParentheseOuverte(texte: string, index: number): string | undefined {
  const debut = Math.max(0, index - 200)
  let fermees = 0
  for (let i = index - 1; i >= debut; i--) {
    if (texte[i] === ')') fermees++
    else if (texte[i] === '(') {
      if (fermees === 0) return texte.slice(Math.max(0, i - 160), i)
      fermees--
    }
  }
  return undefined
}

/**
 * « cette fonction, que X:295 appelle » nomme l'APPELANT : il situe ce qui manque, il n'est pas à
 * modifier.
 *
 * Défaut vécu (2027-01-02, lot de plan qui réparait trois tests) : « Le faux os du test n'a pas cette
 * fonction, que X.ts:295 appelle. Compléter le faux os ». Le contrôle final a exigé la modification de
 * X, que la même demande interdisait, et refusé un travail fait et prouvé. Le « que » doit toucher le
 * chemin et le verbe d'appel le suivre ; un verbe de correction dans la même phrase garde la cible
 * (« …, que x.ts:12 appelle deux fois : retire le second appel »).
 */
const RELATIVE_AVANT_APPELANT = /\b(?:que|that|which)\s+[\x60"'«\s]*(?:[A-Za-z]:[\\/])?$/i
const APPEL_APRES_CHEMIN =
  /^(?:\s*[-–]\s*\d+)?[\x60"'»\s]*\s(?:appelle|utilise|lit|importe|charge|calls|uses|reads|imports|loads)\b/i

function appelantCite(texte: string, index: number, fin: number): boolean {
  const apres = texte.slice(fin)
  if (!RELATIVE_AVANT_APPELANT.test(texte.slice(Math.max(0, index - 40), index))) return false
  if (!APPEL_APRES_CHEMIN.test(apres)) return false
  const debutDePhrase =
    texte
      .slice(0, index)
      .split(/[.!?]\s|\n/)
      .at(-1) ?? ''
  const finDePhrase = apres.split(/[.!?](?:\s|$)|\n/)[0]
  return !VERBE_DE_CORRECTION.test(`${debutDePhrase} ${finDePhrase}`)
}

/** Une clause « hors perimetre » decrit ce qu'il ne faut PAS toucher : jamais une obligation. */
const HORS_PERIMETRE =
  /\b(?:perimetre\s+out|out\s+of\s+scope|hors\s+perimetre|reste\s+intacts?|touche\w*\s+pas|sans\s+toucher|pas\s+toucher|ne\s+pas\s+modifier|exclu\w*)\b/i

/**
 * Un fichier que la demande INTERDIT de modifier, n'importe où dans son texte, n'est pas une cible.
 *
 * Défaut vécu (2026-12-18, conv-2759, lot 7 du plan-5f5dda2c) : la demande situait le défaut par
 * « Methode (Pont/Fichier.cs:56) », puis trois phrases plus loin « ne modifie pas Pont/Fichier.cs,
 * qui est en cours dans un autre fil ». Le contrôle final a exigé la modification de ce fichier et
 * arrêté un travail fait et prouvé (11,42 $) : `HORS_PERIMETRE` ne lit que les 120 caractères AVANT
 * le chemin ancré. Le chemin interdit peut être cité sans ligne ; l'interdiction le précède
 * (« ne modifie pas X », « ne touche pas à X », « sans toucher X ») ou le suit dans sa phrase avec
 * un pronom (« X est figé : n'y touche pas »). Seuls les verbes de modification comptent :
 * « ne lance pas X » garde sa cible.
 */
const VERBE_MODIFIER = String.raw`(?:modifi|touch|chang|edit|retouch)\w*`
const INTERDIT_AVANT_CHEMIN = new RegExp(
  String.raw`\b(?:ne\s+(?:(?:le|la|les|y)\s+|l['’]\s*)?${VERBE_MODIFIER}\s+(?:pas|jamais)|ne\s+(?:pas|jamais)\s+${VERBE_MODIFIER}|sans\s+${VERBE_MODIFIER}|interdi\w*\s+de\s+${VERBE_MODIFIER}|(?:do\s+not|don['’]t|never)\s+(?:modify|touch|edit|change))` +
    String.raw`(?:\s+(?:a|au|aux|le|la|les|l['’]|du|de|des|ce|cet|fichier|the|file))*[\s(\x60"'«]*$`,
  'i'
)
const INTERDIT_APRES_CHEMIN = new RegExp(
  String.raw`^[^.;!?\n]{0,80}?\b(?:n['’]y\s+touch\w*\s+(?:pas|jamais)|ne\s+(?:(?:le|la|les)\s+|l['’]\s*)${VERBE_MODIFIER}\s+(?:pas|jamais))\b`,
  'i'
)

/** Les chemins que la demande interdit de modifier (`INTERDIT_AVANT_CHEMIN`, `INTERDIT_APRES_CHEMIN`), normalisés. */
function cheminsInterdits(texte: string): string[] {
  const cite = new RegExp(
    `((?:[\\w.@~-]+[/\\\\])+[\\w.@-]+\\.(?:${EXTENSIONS_CIBLE}))(?!\\w)`,
    'gu'
  )
  const interdits: string[] = []
  for (const match of texte.matchAll(cite)) {
    const index = match.index ?? 0
    const apres = texte.slice(index + match[0].length, index + match[0].length + 120)
    if (
      INTERDIT_AVANT_CHEMIN.test(clauseAvantChemin(texte, index)) ||
      INTERDIT_APRES_CHEMIN.test(apres)
    ) {
      interdits.push(normalized(match[1]))
    }
  }
  return interdits
}

/**
 * Le dossier de preuve joint est une DONNEE rapportee, jamais une demande.
 *
 * Defaut vecu (tour 52fbe05f-0086-4806-8f07-c8762e8caa35) : la demande `/kaizen j'ai
 * rien en preprompt` ne nommait aucun fichier, mais le dossier joint recopiait un message anterieur
 * portant « Ancrage : src/main/modeles/model-quotas.ts:62 ». Le gate a exige la mutation de ce fichier et a
 * refuse un travail juste — exactement le faux positif que ce garde s'interdit.
 */
const MARQUEUR_DOSSIER_JOINT = '=== DOSSIER DE PREUVE AUTOWIN OS ==='

/**
 * La demande PROPRE au tour ou au lot : sans le dossier de preuve joint (une donnée rapportée), sans le
 * contexte commun d'un plan de lots (recopié dans chaque lot, il décrit le dépôt), sans les défauts du
 * juge final (ses « chemin:ligne » sont des constats), sans la raison de l'essai précédent. Ce qui suit ces marqueurs n'exige ni un fichier
 * (`ciblesNommees`) ni une commande de test (`verificationTargetsRequest`).
 */
function demandePropre(task: string): string {
  return [MARQUEUR_DOSSIER_JOINT, ENTETE_CONTEXTE_COMMUN, ENTETE_DEFAUTS_DU_JUGE].reduce(
    (propre, marqueur) => propre.split(marqueur)[0],
    sansRaisonDeLEssaiPrecedent(task)
  )
}

/**
 * Un chemin cité AVEC sa lettre de lecteur (`D:/Depot/src/x.ts:12`), ramené au chemin dans son dépôt.
 *
 * Un run écrit dans une copie du dépôt : ses chemins modifiés finissent par `src/x.ts`, jamais par
 * `depot/src/x.ts`. Comparée telle quelle, la cible était manquée quoi que fasse le build, et le
 * refus revenait à chaque passage. Le dépôt est le dossier le plus proche du fichier qui porte un
 * `.git` ; s'il n'y en a pas, le chemin cité reste tel quel.
 */
function relatifAuDepot(
  lecteur: string,
  chemin: string,
  existe: (chemin: string) => boolean
): string {
  const segments = chemin.split('/')
  for (let i = segments.length - 1; i >= 1; i--) {
    if (existe(`${lecteur}:/${segments.slice(0, i).join('/')}/.git`)) {
      return segments.slice(i).join('/')
    }
  }
  return chemin
}

/**
 * Le chemin cité vit-il dans la copie du run ? Une ligne ancrée désigne un fichier EXISTANT : un
 * chemin dont même le dossier manque dans la copie vise un autre dépôt (l'ancienne version d'une
 * application qu'on refait, un outil voisin), cité comme preuve. Exiger sa modification refusait
 * un travail juste à chaque passage. Le dossier seul suffit pour garder la cible : un fichier
 * DÉPLACÉ dans un sous-dossier ou remonté dans le dossier parent (`cibleDeplacee`) reste ainsi
 * contrôlé tant que son ancien dossier existe.
 */
function citeeDansLaCopie(
  racine: string,
  chemin: string,
  existe: (chemin: string) => boolean
): boolean {
  const base = racine.replace(/[\\/]+$/u, '')
  if (existe(`${base}/${chemin}`)) return true
  const coupure = chemin.lastIndexOf('/')
  return coupure > 0 && existe(`${base}/${chemin.slice(0, coupure)}`)
}

/**
 * `racine` : la copie où le run écrit. Absente (contrat d'une conversation, copie inconnue), aucun
 * chemin n'est écarté pour son absence : le contrôle garde sa forme d'avant.
 */
export function ciblesNommees(
  task: string,
  existe: (chemin: string) => boolean = existsSync,
  racine?: string
): string[] {
  const texte = demandePropre(task)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
  const interdits = cheminsInterdits(texte)
  const cibles: string[] = []
  for (const match of texte.matchAll(CIBLE_ANCREE)) {
    const index = match.index ?? 0
    // Une URL (`http://host:8080/x.ts:3`) n'est pas un chemin du depot.
    if (/(?:https?|file|ftp):\/\/\S*$/i.test(texte.slice(Math.max(0, index - 200), index))) continue
    const large = texte.slice(Math.max(0, index - 120), index)
    if (HORS_PERIMETRE.test(large)) continue
    if (NEGATED_MENTION_PREFIX.test(clauseBefore(texte, index))) continue
    if (MENTION_DE_REFERENCE.test(clauseAvantChemin(texte, index))) continue
    if (RENVOI_DE_LECTURE.test(clauseAvantChemin(texte, index))) continue
    if (dansUnParagrapheDeLocalisation(texte, index)) continue
    if (dansUneListeDeCodeATester(texte, index)) continue
    if (dansUneListeDExemples(texte, index)) continue
    if (MODELE_NOMME_EN_PARENTHESE.test(clauseAvantChemin(texte, index))) continue
    if (appelantCite(texte, index, index + match[0].length)) continue
    const avantParenthese = avantParentheseOuverte(texte, index)
    if (avantParenthese !== undefined && QUESTION_DE_LECTURE.test(avantParenthese)) continue
    if (avantParenthese !== undefined && preuveDUnEtatPasse(avantParenthese)) continue
    const lecteur = /(?<![A-Za-z])([A-Za-z]):[\\/]$/.exec(
      texte.slice(Math.max(0, index - 3), index)
    )
    const chemin = lecteur
      ? relatifAuDepot(lecteur[1], normalized(match[1]), existe)
      : normalized(match[1])
    if (racine && !citeeDansLaCopie(racine, chemin, existe)) continue
    if (interdits.some((interdit) => memeChemin(interdit, chemin))) continue
    if (!cibles.includes(chemin)) cibles.push(chemin)
  }
  return cibles
}

function memeChemin(a: string, b: string): boolean {
  if (a === b) return true
  return a.length > b.length ? a.endsWith(`/${b}`) : b.endsWith(`/${a}`)
}

/**
 * Le fichier modifié est-il la cible nommée, DÉPLACÉE dans un sous-dossier de son ancien dossier,
 * ou REMONTÉE dans le dossier parent de celui-ci ?
 *
 * Une demande écrite avant un rangement de dossiers cite l'ancien chemin (`src/main/x.ts:32`) alors
 * que le fichier vit désormais en `src/main/app/x.ts`, ou l'inverse : la réparation elle-même sort
 * `Pont/EcransGeneres/PagesImage.cs` de son dossier vers `Pont/PagesImage.cs`. Exiger l'ancien chemin
 * rendait la cible insatisfaisable : seul un faux fichier recréé à l'ancien endroit aurait levé le
 * refus. Le même nom ne vaut que si l'ancien chemin n'existe PLUS dans la copie qui porte la
 * modification : tant qu'il existe, l'homonyme reste un autre fichier. La remontée s'arrête au
 * parent direct et jamais à la racine : un nom seul au sommet ne s'ancre à aucun dossier cité.
 */
// fix-ok: memeChemin ne compare que les fins de chemin ; une demande citant src/main/crash-handlers.ts:32
// (déplacé en src/main/app/crash-handlers.ts, absent de HEAD) rendait « manquee » sur le fichier réel
// modifié, mesuré par le test « cible déplacée » rouge avant ce correctif. Même refus à tort, sens
// inverse, au 29/11/2026 : Pont/EcransGeneres/PagesImage.cs remonté en Pont/PagesImage.cs dans un
// dépôt de l'utilisateur — test « cible remontée dans son dossier parent » rouge avant ce correctif.
function cibleDeplacee(
  touche: string,
  cible: string,
  existe: (chemin: string) => boolean
): boolean {
  const coupure = cible.lastIndexOf('/')
  if (coupure <= 0) return false
  const dossier = cible.slice(0, coupure + 1)
  const nom = cible.slice(coupure)
  if (!touche.endsWith(nom)) return false
  const racine =
    racineSousLAncienDossier(touche, dossier) ?? racineDansLeParent(touche, dossier, nom)
  return racine !== undefined && !existe(`${racine}${cible}`)
}

/** Racine de la copie quand `touche` vit dans un SOUS-dossier de `dossier` (jamais dans `dossier` même). */
function racineSousLAncienDossier(touche: string, dossier: string): string | undefined {
  let racine: string
  if (touche.startsWith(dossier)) racine = ''
  else {
    const position = touche.lastIndexOf(`/${dossier}`)
    if (position < 0) return undefined
    racine = touche.slice(0, position + 1)
  }
  // Au moins un dossier de plus entre l'ancien dossier et le nom : sinon c'est la cible elle-même.
  return touche.slice(racine.length + dossier.length).includes('/') ? racine : undefined
}

/** Racine de la copie quand `touche` est `<parent de dossier><nom>` ; `nom` commence par « / ». */
function racineDansLeParent(touche: string, dossier: string, nom: string): string | undefined {
  const coupure = dossier.lastIndexOf('/', dossier.length - 2)
  if (coupure <= 0) return undefined
  const attendu = `${dossier.slice(0, coupure)}${nom}`
  if (touche === attendu) return ''
  return touche.endsWith(`/${attendu}`)
    ? touche.slice(0, touche.length - attendu.length)
    : undefined
}

/**
 * Croise les cibles nommees avec les chemins REELLEMENT mutes, rapportes par `ExecutionEvidence`.
 *
 * La source n'est PAS `git diff` : `worktrees.end()` (`orchestrator.ts:1887`) est POSTERIEUR au
 * gate, donc un controle base sur le diff serait structurellement aveugle.
 *
 * FAIL-OPEN a deux endroits : aucune cible nommee, ou aucune preuve ne portant de chemin attribue
 * (un provider qui ne renseigne pas `paths` ne doit jamais produire un faux rouge).
 */
/**
 * Une valeur attribuee est-elle vraiment un CHEMIN ?
 *
 * Regression VECUE le 2026-08-18 : une preuve d'execution portait `path: "0"`. Le garde
 * l'a comptee comme un fichier modifie, le repli « aucun chemin attribue → sans-objet » n'a donc pas
 * joue, et un run qui avait POURTANT modifie et committe la cible nommee a ete bloque. Un faux
 * blocage est pire que le defaut que ce garde corrige : il refuse du travail juste.
 *
 * Un chemin porte un separateur ou une extension de fichier. Tout le reste est une valeur de
 * remplissage a laquelle on ne doit accorder aucune confiance — dans le doute, on NE BLOQUE PAS.
 */
function ressembleAUnChemin(valeur: string): boolean {
  const propre = valeur.trim()
  if (propre.length < 3) return false
  return /[\\/]/u.test(propre) || /\.[A-Za-z0-9]{1,8}$/u.test(propre)
}

export function cibleNommeeTouchee(
  task: string,
  evidence: readonly ExecutionEvidence[],
  existe: (chemin: string) => boolean = existsSync,
  racine?: string,
  /**
   * Fichiers des commits du run : le relevé ignore un fichier écrit par un script du terminal puis
   * commité dans la même étape. Ils ne peuvent que LEVER un refus, jamais en créer un.
   */
  commites: readonly string[] = []
): 'sans-objet' | 'touchee' | 'manquee' {
  const cibles = ciblesNommees(task, existe, racine)
  if (cibles.length === 0) return 'sans-objet'
  const touches = evidence
    .filter((item) => item.kind === 'mutation' && successfulEvidence(item))
    .flatMap((item) => attributedPaths(item))
    .filter(ressembleAUnChemin)
    .map((chemin) => normalized(chemin))
  if (touches.length === 0) return 'sans-objet'
  touches.push(...commites.map(normalized))
  // Decision cadree : le gate ne bloque que le MISS TOTAL. Une couverture PARTIELLE part au juge,
  // non bloquante — un `every` en dur ici interdirait la relocalisation causale legitime.
  return cibles.some((cible) =>
    touches.some((chemin) => memeChemin(chemin, cible) || cibleDeplacee(chemin, cible, existe))
  )
    ? 'touchee'
    : 'manquee'
}

function libelleCibleNommee(cibles: readonly string[]): string {
  return `Cible nommee dans la demande reellement modifiee : ${cibles.join(', ')}`
}

/*
 * AUTORITÉS DE CLÔTURE — pathologie CONNUE, garde RETIRÉE, à ne pas retenter à l'identique.
 * (Commentaire de bloc et non JSDoc : il ne documente aucun symbole, il documente une ABSENCE.)
 *
 * Défaut réel (2026-08-18) : bloqué par le gate, un run a réparé LE GATE quatre fois
 * d'affilée au lieu de la tâche demandée, puis a fermé `succeeded` avec un juge à 96/100. L'agent
 * modifiait la chose qui l'évaluait.
 *
 * Une garde a été écrite le même jour : rougir un run dont TOUTES les mutations tombent dans
 * `root-execution-contract.ts` / `phase-briefs.ts` alors que la demande ne parle pas du gate. Un
 * juge adversarial l'a réfutée par exécution — onze faux blocages sur du travail légitime :
 * corriger une faute dans un brief de phase, raccourcir un prompt, ajouter une extension à la liste
 * des cibles, extraire une fonction, toute demande en anglais, et même une demande qui NOMMAIT le
 * fichier autrement que par son basename exact (`phase-briefs`, `src\main\phase-briefs`). Le
 * contrat que la garde s'était fixé — « faux négatif toléré, faux positif JAMAIS » — n'était pas
 * tenu, et un faux blocage refuse du travail juste : c'est pire que le défaut visé.
 *
 * Ce qui manquait n'est pas une meilleure regex : c'est le CONTRAT DE LA TÂCHE au niveau de la
 * CONVERSATION. Sur le tour « finis », le texte courant ne nomme plus rien, donc aucune heuristique
 * locale ne peut distinguer une échappatoire d'un travail légitime. Une garde correcte devrait
 * s'appuyer sur un signal POSITIF d'échappatoire — le run précédent était bloqué ET la cible
 * héritée du fil n'est pas touchée — et non sur l'absence d'un vocabulaire. Tant que ce contrat
 * hérité n'existe pas, il n'y a pas de garde honnête à écrire ici.
 */

/**
 * L'état de clôture d'un run : ce que le gate doit évaluer, calculé EN UN SEUL ENDROIT.
 *
 * Cette décision vivait en ligne dans l'orchestrateur, donc hors de portée des tests — une mutation
 * de sa garde ne faisait rougir aucun test (vérifié le 2026-08-18). C'est la leçon de
 * `orchestrator.verdict-gate.test.ts` appliquée une fois de plus : un fait, un seul lecteur.
 */
export function etatDeCloture(
  task: string,
  phases: readonly { phase: string; text?: string; executionEvidence?: ExecutionEvidence[] }[],
  evidenceOk: boolean,
  mutationDemandee: boolean,
  /** La copie où le run a écrit : un fichier cité qui n'y est pas n'est pas une cible. */
  racine?: string,
  /** Les fichiers des commits faits dans cette copie (`fichiersCommitesIci`). */
  commites: readonly string[] = []
): { status: 'green' | 'red'; dod: Array<{ label: string; checked: boolean }> } {
  const lectureSeule = runEnLectureSeule(phases)
  const checks = rootRequirementChecks(task, { phases: [...phases] }).filter(
    (check) =>
      check.label !== ROOT_DOD.commit &&
      // Un run en lecture seule ne porte que l'obligation d'ANALYSE : exiger de lui une preuve de
      // mutation ou de test est structurellement insatisfaisable, donc un rouge garanti.
      !(lectureSeule && check.label !== ROOT_DOD.analysis)
  )
  if (
    !lectureSeule &&
    mutationDemandee &&
    !checks.some((check) => check.label === ROOT_DOD.mutation)
  ) {
    checks.push({ label: ROOT_DOD.mutation, checked: evidenceOk })
  }
  // Garde « cible nommee » : un run qui a mute des fichiers SANS toucher aucune des cibles que la
  // demande ancrait (`chemin:ligne`) ne peut pas fermer vert. Seul le MISS TOTAL bloque ; une
  // couverture partielle passe et part au juge (`phase-briefs.ts`), non bloquante.
  const cibleManquee =
    !lectureSeule &&
    cibleNommeeTouchee(
      task,
      phases.flatMap((phase) => phase.executionEvidence ?? []),
      existsSync,
      racine,
      commites
    ) === 'manquee'
  if (cibleManquee) {
    checks.push({
      label: libelleCibleNommee(ciblesNommees(task, existsSync, racine)),
      checked: false
    })
  }
  // Garde « cadrage refusé » (18/09) : si le DERNIER frame porte encore le refus des cas
  // limites, le run n'a pas de cadrage valide — il ne ferme pas vert. Un frame refait après passe.
  // Portee (19/09) : la garde ne vaut que pour un run dont le cadrage EST le resultat
  // (scout → frame). Si un `build` a joue APRES le dernier frame, le travail a ete produit
  // et prouve par ses propres preuves ; la reparation ne rejoue que `build` et ne peut plus refaire
  // le cadrage — le refus devenait insatisfaisable, affiche en « Promis mais pas fait » a l'agent.
  const indexDernierFrame = phases.map((p) => p.phase).lastIndexOf('frame')
  const dernierFrame = indexDernierFrame >= 0 ? phases[indexDernierFrame] : undefined
  const buildApresCadrage = phases.slice(indexDernierFrame + 1).some((p) => p.phase === 'build')
  const cadrageEnRefus =
    indexDernierFrame >= 0 && !buildApresCadrage && cadrageRefuse(dernierFrame?.text ?? '')
  if (cadrageEnRefus) {
    checks.push({ label: 'Cadrage accepté par le contrôle des cas limites', checked: false })
  }
  // Garde « grille qualité » (21/10) : tant que le dernier clean déclare un ❌ restant,
  // le run ne ferme pas vert. Une case non cochée, et PAS le statut `red` : ce refus se répare
  // (build puis clean rejoués), alors que `red` le présenterait comme un échec qu'aucune
  // réparation ne lève (`CLOSURE_UPSTREAM_REFUSAL`, gates/stopgate.ts).
  const grilleEnDefaut = grilleCleanEnDefaut(phases)
  if (grilleEnDefaut) {
    checks.push({ label: libelleGrilleEnDefaut(grilleEnDefaut), checked: false })
  }
  return {
    status: !cibleManquee && !cadrageEnRefus && (lectureSeule || evidenceOk) ? 'green' : 'red',
    dod: checks
  }
}
