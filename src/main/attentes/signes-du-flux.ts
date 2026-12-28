import type { QuiOnAttend } from './verdict-attente'

/**
 * LE FLUX DE CHAQUE MODÈLE, TRADUIT EN SIGNES COMMUNS : un outil s'ouvre, se ferme, avance ; le
 * modèle parle ; le tour est fini.
 *
 * Lecture pure d'une ligne brute. Un battement qui répète « toujours en cours » (`tool_progress` de
 * Claude) ne prouve aucun travail : il sort en `battement`, jamais en `avance`.
 */
export type Signe =
  | {
      type: 'ouvre'
      id: string
      qui: QuiOnAttend
      nom: string
      enArrierePlan?: boolean
      /** L'appel qui l'englobe (sous-agent) : c'est l'enfant qu'on attend vraiment. */
      parent?: string
      /** L'appel d'outil qui a lancé cette tâche de fond. */
      lancePar?: string
    }
  | { type: 'ferme'; id: string; echec?: true }
  /**
   * Sans `id`, c'est le modèle qui parle. `patienceMs` : il annonce lui-même une nouvelle tentative
   * dans ce délai (service surchargé). `invisible` : il travaille, mais le fil n'en montre rien.
   */
  | { type: 'avance'; id?: string; patienceMs?: number; invisible?: TravailInvisible }
  | { type: 'battement' }
  | { type: 'fini' }

/** Une pensée qui arrive vide, ou l'appel d'un outil en train de s'écrire. */
export type TravailInvisible =
  { quoi: 'pensee' } | { quoi: 'outil'; nom: string } | { quoi: 'suite'; caracteres: number }

type Objet = Record<string, unknown>
const objet = (v: unknown): Objet =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Objet) : {}
const texte = (v: unknown): string => (typeof v === 'string' ? v : '')

const MODELE: Signe[] = [{ type: 'avance' }]

const COMMANDES = /^(?:Bash|PowerShell|run_command|run_terminal_cmd|bash)$/u
const QUESTIONS = /^(?:AskUserQuestion|ExitPlanMode|ask_user_question|ask_question)$/u
/** L'attente d'un fichier tenu par un autre fil (`src/main/activity`, réservations). */
const ATTEND_UN_FICHIER = /reservations-fichiers\.json\.attendre\.mjs/u

/**
 * Codex annonce « "…powershell.exe" -Command "x" ». Le shell n'est pas la commande, et il ajoute son
 * propre prologue : seul `x` se retrouve dans la ligne du processus.
 */
const sansLeShell = (commande: string): string =>
  /^(?:"[^"]+\.exe"|\S+\.exe)\s+(?:-\w+\s+)*-(?:Command|lc|c)\s+(['"]?)([\s\S]+)\1$/iu.exec(
    commande
  )?.[2] ?? commande

function outil(
  id: string,
  nom: string,
  entree: Objet,
  suite: { enArrierePlan?: boolean; parent?: string } = {}
): Signe {
  const commande = sansLeShell(
    texte(entree.command) || texte(entree.CommandLine) || texte(objet(entree.input).command)
  )
  const base = { type: 'ouvre' as const, id, ...suite }
  if (QUESTIONS.test(nom)) return { ...base, qui: 'humain', nom }
  if (commande && ATTEND_UN_FICHIER.test(commande))
    return { ...base, qui: 'fichier-reserve', nom: commande }
  if (COMMANDES.test(nom)) return { ...base, qui: 'commande', nom: commande || nom }
  return { ...base, qui: 'outil-app', nom }
}

/**
 * Un fragment de la réponse de Claude. Le texte et la pensée lisible s'affichent en direct ; l'appel
 * d'un outil, lui, n'apparaît qu'une fois ENTIER : une longue commande laissait le fil muet plus
 * d'une minute.
 */
function lireFragmentClaude(event: Objet): Signe[] {
  const bloc = objet(event.content_block)
  if (bloc.type === 'tool_use')
    return [{ type: 'avance', invisible: { quoi: 'outil', nom: texte(bloc.name) } }]
  if (bloc.type === 'thinking') return [{ type: 'avance', invisible: { quoi: 'pensee' } }]
  const delta = objet(event.delta)
  if (delta.type === 'input_json_delta') {
    const caracteres = texte(delta.partial_json).length
    return [{ type: 'avance', invisible: { quoi: 'suite', caracteres } }]
  }
  if (delta.type === 'thinking_delta' && !texte(delta.thinking))
    return [{ type: 'avance', invisible: { quoi: 'pensee' } }]
  return MODELE
}

const ferme = (id: string, echec: boolean): Signe => ({
  type: 'ferme',
  id,
  ...(echec ? { echec: true as const } : {})
})

const deFond = (tache: unknown): string => `fond:${texte(tache)}`

function lireClaude(o: Objet): Signe[] {
  const parent = texte(o.parent_tool_use_id)
  // Un sous-agent qui parle fait avancer l'appel qui l'a lancé.
  const vie: Signe[] = parent ? [{ type: 'avance', id: parent }] : MODELE
  switch (o.type) {
    case 'tool_progress':
      return [{ type: 'battement' }]
    case 'result':
      return [{ type: 'fini' }]
    case 'stream_event':
      return parent ? vie : lireFragmentClaude(objet(o.event))
    case 'assistant':
    case 'user': {
      const contenu = objet(o.message).content
      const signes = (Array.isArray(contenu) ? contenu : []).flatMap((brut): Signe[] => {
        const part = objet(brut)
        if (part.type === 'tool_use' && texte(part.id)) {
          const entree = objet(part.input)
          // Un lancement en tâche de fond rend la main aussitôt : `task_started` ouvre la suivante.
          return [outil(texte(part.id), texte(part.name), entree, parent ? { parent } : {})]
        }
        return part.type === 'tool_result'
          ? [ferme(texte(part.tool_use_id), part.is_error === true)]
          : []
      })
      return [...vie, ...signes]
    }
    case 'system':
      if (o.subtype === 'task_started') {
        if (o.is_backgrounded !== true && o.task_type !== 'local_workflow') return []
        const nom = texte(o.description) || 'tâche de fond'
        const lancePar = texte(o.tool_use_id)
        return [
          {
            type: 'ouvre',
            id: deFond(o.task_id),
            qui: 'commande',
            nom,
            enArrierePlan: true,
            ...(lancePar ? { lancePar } : {})
          }
        ]
      }
      if (o.subtype === 'task_notification')
        return [ferme(deFond(o.task_id), /^(?:failed|stopped|killed)$/u.test(texte(o.status)))]
      if (o.subtype === 'api_retry') {
        const patienceMs = Number(o.retry_delay_ms)
        return patienceMs > 0 ? [{ type: 'avance', patienceMs }] : MODELE
      }
      if (o.subtype === 'thinking_tokens')
        return [{ type: 'avance', invisible: { quoi: 'pensee' } }]
      return /^(?:init|status|compact_boundary)$/u.test(texte(o.subtype)) ? MODELE : []
  }
  return []
}

function lireCodex(o: Objet): Signe[] {
  if (o.type === 'turn.completed' || o.type === 'turn.failed') return [{ type: 'fini' }]
  const item = objet(o.item)
  const type = texte(item.type)
  // Une ligne `error` annonce une reconnexion (« Reconnecting… 2/5 ») : le CLI travaille encore.
  if (/^(?:thread\.started|turn\.started|error)$/u.test(texte(o.type))) return MODELE
  if (!/^item\.(?:started|updated|completed)$/u.test(texte(o.type))) return []
  if (/^(?:agent_message|reasoning|todo_list|error)$/u.test(type)) return MODELE
  const id = texte(item.id)
  if (o.type === 'item.completed') {
    const code = item.exit_code
    const echec = item.status === 'failed' || (typeof code === 'number' && code !== 0)
    return [ferme(id, echec)]
  }
  if (o.type === 'item.updated') return [{ type: 'avance', id }]
  return [
    type === 'command_execution'
      ? outil(id, 'Bash', item)
      : outil(
          id,
          item.server
            ? `mcp__${texte(item.server)}__${texte(item.tool)}`
            : texte(item.tool) || type || 'outil',
          {}
        )
  ]
}

function lireAgy(o: Objet): Signe[] {
  if (o.event === 'result') return [{ type: 'fini' }]
  if (o.event !== 'step_update') return o.event === 'init' ? MODELE : []
  const etape = objet(o.step_update)
  if (etape.step_type !== 'tool') return MODELE
  const id = `etape:${String(etape.step_index)}`
  // Tout autre état qu'ACTIVE clôt l'étape : DONE, mais aussi un échec ou une annulation.
  if (etape.state !== 'ACTIVE')
    return [ferme(id, etape.state !== 'DONE' || etape.is_error === true)]
  const info = objet(etape.tool_info)
  const nom = texte(etape.tool_name) || texte(info.name) || 'outil'
  return [outil(id, nom, objet(info.parameters))]
}

/**
 * Format du CLI d'xAI, option `streaming-json` :
 * https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/14-headless-mode.md
 */
function lireGrok(o: Objet): Signe[] {
  if (o.type === 'end' || o.type === 'error') return [{ type: 'fini' }]
  if (o.type !== 'tool_call' && o.type !== 'tool_call_update')
    return /^(?:text|thought|usage|plan)$/u.test(texte(o.type)) ? MODELE : []
  const id = texte(o.toolCallId)
  if (/^(?:completed|failed|cancelled)$/u.test(texte(o.status)))
    return [ferme(id, o.status !== 'completed')]
  return o.type === 'tool_call'
    ? [outil(id, texte(o.toolName) || texte(o.title) || 'outil', objet(o.rawInput))]
    : [{ type: 'avance', id }]
}

const LECTEURS: Record<string, (o: Objet) => Signe[]> = {
  claude: lireClaude,
  codex: lireCodex,
  agy: lireAgy,
  grok: lireGrok
}

export const saitLireLesAttentes = (provider: string): boolean => provider in LECTEURS

export function signesDeLaLigne(provider: string, ligne: string): Signe[] {
  const brut = ligne.trim()
  if (!brut.startsWith('{')) return []
  // Des milliers de fragments par tour chez Claude : ceux du texte n'ont pas à être décodés.
  if (
    brut.startsWith('{"type":"stream_event"') &&
    brut.includes('"delta":{"type":"text_delta"') &&
    brut.includes('"parent_tool_use_id":null')
  )
    return MODELE
  try {
    return LECTEURS[provider]?.(objet(JSON.parse(brut))) ?? []
  } catch {
    return []
  }
}
