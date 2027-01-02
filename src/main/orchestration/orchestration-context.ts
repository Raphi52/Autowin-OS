import {
  CONTEXT_LAST_REPLY_CHARS,
  CONTEXT_MESSAGE_CHARS,
  CONTEXT_MESSAGE_LIMIT,
  CONTEXT_USER_MESSAGE_CHARS
} from '../conversations/conversation-window'
import { pagesHtmlEnTexte } from '../../shared/pages-html-pour-le-modele'

/**
 * Une demande de l'utilisateur, ENTIÈRE et avec ses retours à la ligne (une liste de points reste
 * une liste). Au-delà de la borne, la coupe est écrite.
 */
function demandeDeLUtilisateur(contenu: string): string {
  const texte = contenu.trim()
  const garde =
    texte.length > CONTEXT_USER_MESSAGE_CHARS
      ? `${texte.slice(0, CONTEXT_USER_MESSAGE_CHARS)}\n[…coupée à ${CONTEXT_USER_MESSAGE_CHARS} caractères sur ${texte.length}]`
      : texte
  return garde.replace(/\r?\n/g, '\n    ')
}

/** En dessous, un renvoi coûterait à la lecture plus qu'il n'allège. */
const RECOPIE_MIN_CARACTERES = 400

const sansCommande = (ligne: string): string =>
  ligne.replace(/^\s*\/[a-z][a-z0-9-]*\s+/i, '').trim()

/**
 * Un message de l'utilisateur sans les passages que la tâche, écrite plus haut, contient déjà. La
 * demande d'un lot (20 000 caractères) revenait sinon une fois pour elle-même et une fois par essai
 * précédent, relue à chaque appel de l'agent. Seules des lignes identiques partent, par passages
 * entiers : ce qui diffère (un refus, une précision) reste à sa place.
 */
function sansLesPassagesDeLaTache(contenu: string, lignesDeLaTache: ReadonlySet<string>): string {
  const rendu: string[] = []
  let passage: string[] = []
  const fermer = (): void => {
    const pleines = passage.filter((ligne) => ligne.trim()).length
    if (passage.join('\n').length >= RECOPIE_MIN_CARACTERES)
      rendu.push(`[… déjà dans la tâche, non recopié : ${pleines} ligne${pleines > 1 ? 's' : ''}]`)
    else rendu.push(...passage)
    passage = []
  }
  for (const ligne of contenu.trim().split(/\r?\n/)) {
    if (!ligne.trim() || lignesDeLaTache.has(sansCommande(ligne))) passage.push(ligne)
    else {
      fermer()
      rendu.push(ligne)
    }
  }
  fermer()
  return rendu.join('\n')
}

const ENTETE_COLLECTE = '[COLLECTE DE CONTEXTE — effectuée avant RUN.md et délégation]'

/**
 * Le contexte collecté, pour un message qui porte DÉJÀ la tâche dans son propre bloc « TÂCHE ». Les
 * sous-tâches d'un plan, qui ne reçoivent que ce contexte, gardent la version complète.
 */
export function sansRecopieDeLaTache(contexte: string, task: string): string {
  const recopie = `${ENTETE_COLLECTE}\nTâche: ${task}\n`
  if (task.length < RECOPIE_MIN_CARACTERES || !contexte.startsWith(recopie)) return contexte
  return `${ENTETE_COLLECTE}\nTâche: [en entier dans le bloc « TÂCHE » de ce message]\n${contexte.slice(recopie.length)}`
}

/** Une réponse ANCIENNE de l'assistant : résumée sur une ligne, en disant ce qui manque. */
function resumeDeReponse(contenu: string): string {
  const texte = contenu.replace(/\s+/g, ' ').trim()
  return texte.length > CONTEXT_MESSAGE_CHARS
    ? `${texte.slice(0, CONTEXT_MESSAGE_CHARS)}… [résumée : ${CONTEXT_MESSAGE_CHARS} caractères sur ${texte.length}]`
    : texte
}

/**
 * Contexte collecté AVANT toute orchestration substantielle. Cette collecte est locale,
 * bornée et tolérante : une source absente n'empêche jamais le fallback d'exécution.
 *
 * Le fil récent en fait partie depuis le 2026-08-23. Défaut mesuré : ce type n'avait
 * même pas de champ `messages`, donc le sous-agent recevait la phrase-tâche NUE, hors du fil qui
 * l'avait produite. Il ne pouvait pas LIRE l'intention de l'utilisateur — seulement la deviner à
 * partir d'une phrase isolée. C'est ce qui fait exécuter la lettre d'une demande plutôt que son
 * besoin. La fenêtre reprise est celle du routeur (`conversation-window.ts`), jamais une seconde.
 */
export interface OrchestrationContextInput {
  task: string
  conversation?: {
    id: string
    title?: string
    category?: string
    runPaths?: string[]
    /** Fin du fil, dans l'ordre chronologique. Bornée à la lecture, jamais par l'appelant. */
    messages?: Array<{ role: 'user' | 'assistant'; content: string }>
  }
  /**
   * Findings du JUGE des runs précédents de la MÊME conversation (le plus récent d'abord).
   * Le chaînage `phaseOutputs` est intra-run : sans ce champ, une objection de juge meurt avec son
   * run et le run suivant refait l'erreur. Source : `orchestration-memoire.ts`.
   */
  runsPrecedents?: Array<{
    besoin: string
    status: string
    verdict?: string
    findings: string[]
  }>
  /** Une ligne par tour ANTÉRIEUR à la fenêtre reprise en entier — sinon il disparaît sans trace. */
  toursAnterieurs?: string[]
  app?: { tab: string }
  runs?: Array<{
    subject: string
    status: string
    blocked: boolean
    enCours?: boolean
    decisionAttendue?: boolean
  }>
  unavailable?: string[]
}

/** Nombre de RUN.md rattachés dont le chemin est donné au run : les plus récents, assez pour un fil. */
const RUN_PATHS_MAX = 5

/**
 * « green, bloqué » faisait lire comme un échec à réparer un run validé qui attend une réponse de
 * l'utilisateur. Texte lu par le modèle, d'où « de l'utilisateur ».
 */
function etatDuRun(run: {
  blocked: boolean
  enCours?: boolean
  decisionAttendue?: boolean
}): string {
  if (run.decisionAttendue) return ', en attente de la décision de l’utilisateur'
  // « open, bloqué » se disait d'un run parti quelques secondes plus tôt, dont l'agent tourne encore.
  if (run.enCours) return ', en cours'
  return run.blocked ? ', bloqué' : ''
}

type RunObserve = NonNullable<OrchestrationContextInput['runs']>[number]

/**
 * Nombre de SUJETS cités dans « Runs en cours/bloqués ». C'étaient 8 RUNS : le 2026-11-05, les huit
 * places tenaient des essais d'un seul run, et l'agent ne voyait aucun autre run.
 */
const SUJETS_DE_RUNS_MAX = 8

/**
 * Le sujet d'un run sans son horodatage : son dossier s'appelle `<slug>-<Date.now() en base 36>`
 * (`runs/conv-runs.ts`), 8 caractères de 1972 à 2059. Deux essais de la même demande ne diffèrent
 * que par lui.
 */
function sujetSansHorodatage(subject: string): string {
  return subject.replace(/-[0-9a-z]{8}$/, '')
}

/** Les runs groupés par sujet, dans l'ordre reçu (le plus récent d'abord). */
function groupesParSujet(runs: readonly RunObserve[]): RunObserve[][] {
  const groupes = new Map<string, RunObserve[]>()
  for (const run of runs) {
    const cle = sujetSansHorodatage(run.subject)
    const groupe = groupes.get(cle)
    if (groupe) groupe.push(run)
    else groupes.set(cle, [run])
  }
  return [...groupes.values()]
}

/** Le plus récent du sujet, puis le compte de ses essais et, s'ils diffèrent, leurs états. */
function ligneDuSujet(groupe: readonly RunObserve[]): string {
  const [tete] = groupe
  const ligne = `${tete.subject} (${tete.status}${etatDuRun(tete)})`
  if (groupe.length === 1) return ligne
  const parEtat = new Map<string, number>()
  for (const run of groupe) parEtat.set(run.status, (parEtat.get(run.status) ?? 0) + 1)
  const repartition =
    parEtat.size > 1
      ? ` (${[...parEtat].map(([status, nombre]) => `${nombre} ${status}`).join(', ')})`
      : ''
  return `${ligne} ×${groupe.length} essais du même sujet${repartition}`
}

export function collectOrchestrationContext(input: OrchestrationContextInput): string {
  const lines = [ENTETE_COLLECTE, `Tâche: ${input.task}`]
  if (input.conversation) {
    const runPaths = input.conversation.runPaths ?? []
    lines.push(
      `Conversation: ${input.conversation.id}${input.conversation.title ? ` — ${input.conversation.title}` : ''}`,
      `Workflows attachés: ${runPaths.length}`
    )
    // LE CHEMIN, PAS LE NOMBRE (2026-10-22) : un cadrage rattaché par `attach_run` n'était
    // signalé que par son compte ; le run l'a cherché sous `runs/` de l'app (un /frame joué dans le
    // chat écrit sous ~/.claude/runs), ne l'a pas trouvé, et a refait un cadrage divergent. Le plus
    // récent d'abord : `attachRun` ajoute en fin de liste (store/conversations.ts).
    if (runPaths.length) {
      lines.push(
        "  RUN.md rattachés à ce fil (le plus récent d'abord) — un cadrage déjà validé peut s'y " +
          'trouver : lis-le avant de cadrer de nouveau, il prime sur une reconstitution :',
        ...runPaths
          .slice(-RUN_PATHS_MAX)
          .reverse()
          .map((chemin) => `   • ${chemin}`)
      )
    }
    // Les pages `html-render` des reponses arrivent en texte VISIBLE : le run lisait sinon leurs
    // balises et leur `<style>`, jusqu'a 12 000 caracteres pour la derniere reponse.
    const recents = (input.conversation.messages ?? [])
      .slice(-CONTEXT_MESSAGE_LIMIT)
      .map((message) =>
        message.role === 'user'
          ? message
          : { ...message, content: pagesHtmlEnTexte(message.content) }
      )
    if (recents.length) {
      const lignesDeLaTache = new Set(input.task.split(/\r?\n/).map(sansCommande))
      lines.push(
        'Échanges récents (le fil qui a produit la demande — sa lettre ne dit pas tout) :',
        ...recents.map((message) =>
          message.role === 'user'
            ? `  UTILISATEUR: ${demandeDeLUtilisateur(sansLesPassagesDeLaTache(message.content, lignesDeLaTache))}`
            : `  ASSISTANT: ${resumeDeReponse(message.content)}`
        )
      )
      // « juge ça / cette archi » désigne la dernière réponse : elle est jointe EN ENTIER.
      const derniere = [...recents].reverse().find((m) => m.role === 'assistant')
      if (derniere && derniere.content.trim().length > CONTEXT_MESSAGE_CHARS) {
        const texte = derniere.content.trim()
        lines.push(
          'DERNIÈRE RÉPONSE DE L’ASSISTANT, EN ENTIER (c’est souvent l’objet que la demande désigne) :',
          texte.length > CONTEXT_LAST_REPLY_CHARS
            ? `${texte.slice(0, CONTEXT_LAST_REPLY_CHARS)}
[…coupée à ${CONTEXT_LAST_REPLY_CHARS} caractères sur ${texte.length}]`
            : texte,
          '[FIN DE LA DERNIÈRE RÉPONSE]'
        )
      }
    }
  }
  if (input.toursAnterieurs?.length) {
    lines.push(
      'Tours antérieurs (résumé — hors fenêtre reprise) :',
      ...input.toursAnterieurs.map((tour) => `  ${tour}`)
    )
  }
  if (input.runsPrecedents?.length) {
    lines.push(
      'FINDINGS DU JUGE — runs précédents de cette conversation (objections déjà émises : ne les refais pas, traite-les ou dis pourquoi elles ne s’appliquent plus) :'
    )
    for (const run of input.runsPrecedents) {
      lines.push(
        `  • run « ${run.besoin} » [${run.status}${run.verdict ? `, verdict ${run.verdict}` : ''}]`,
        ...run.findings.map((finding) => `     - ${finding}`)
      )
    }
  }
  if (input.app) {
    lines.push(`État application: onglet ${input.app.tab}`)
  }
  const groupes = groupesParSujet(
    (input.runs ?? []).filter((run) => run.blocked || run.status === 'open')
  ).slice(0, SUJETS_DE_RUNS_MAX)
  lines.push(
    groupes.length
      ? `Runs en cours/bloqués: ${groupes.map(ligneDuSujet).join('; ')}`
      : 'Runs en cours/bloqués: aucun observé'
  )
  if (input.unavailable?.length)
    lines.push(`Sources indisponibles (fallback sûr): ${input.unavailable.join(', ')}`)
  return lines.join('\n')
}
