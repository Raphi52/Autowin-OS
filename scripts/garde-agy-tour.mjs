/**
 * Pont de gardes de tour pour agy : traduit PreToolUse et PreInvocation d'Antigravity vers le script de gardes Autowin.
 *
 * POURQUOI : Claude reçoit le script généré par `scriptHookGardes()` (git destructeur, arrêt hôte,
 * boucle d'outils, tâches Windows, CRLF Python, protection de prod, mod Autowin, SQL, réservation
 * de fichiers, orientations en direct, messages entre fils, rappels d'AGENTS.md) via `--settings`.
 * agy lit `~/.gemini/config/hooks.json` avec son propre format (`toolCall: { name, args }` en entrée,
 * `{ decision: 'deny', reason }` sur PreToolUse, `{ injectSteps }` sur PreInvocation).
 *
 * Il rend aussi à Gemini ce que Claude reçoit APRÈS un outil (test non compté, retouche sans cause) et
 * joue les scripts de début et de fin de tour du projet. Les alertes partent au `PreInvocation` qui suit
 * l'outil, pas à son `PostToolUse` : mesuré sur agy 1.6.3, celui-ci annonce `error: ''` même pour une
 * commande en échec et ne peut rien dire au modèle ; le code de sortie n'est que dans le journal de la
 * session (`transcriptPath`), déjà écrit quand le modèle est rappelé.
 *
 * Ce relais unique réutilise la même source de vérité (`AUTOWIN_AGY_GARDES_SCRIPT`, posé par
 * `AgyAdapter` pour chaque lancement) : sans cette variable (agy lancé hors d'Autowin OS), le script
 * rend aussitôt 0 sans rien faire.
 *
 * Usage : configuré dans `~/.gemini/config/hooks.json` par `src/main/providers/hooks-des-cli.ts`.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FICHIER_SCRIPTS_DE_TOUR } from './scripts-de-tour-du-projet.mjs'

const NOM_FILE_CONTEXTE = 'contexte-en-attente.jsonl'
const NOM_DEBUT_JOUE = 'debut-de-tour-joue'
const SCRIPTS_DE_TOUR = fileURLToPath(new URL('./scripts-de-tour-du-projet.mjs', import.meta.url))

/** Les alertes d'après outil, posées par `agy.ts` à côté du script de gardes, et ce qu'elles jugent. */
const ALERTES = [
  { script: 'tests-non-comptes.mjs', outils: ['Bash'] },
  { script: 'cause-en-cours.mjs', outils: ['Bash', 'Edit', 'Write'] }
]
/** Un tour arrêté de force n'est pas une fin de tour : Claude Code n'y joue pas `Stop` non plus. */
const FINS_FORCEES = new Set(['ERROR', 'USER_CANCELED', 'TERMINAL_CUSTOM_HOOK'])

const OUTILS_SHELL_AGY = new Set(['run_command', 'bash', 'powershell'])
const OUTILS_CREATION_AGY = new Set(['write_file', 'write_to_file', 'create_file'])
const OUTILS_EDITION_AGY = new Set([
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'apply_patch',
  'delete_file'
])
const OUTILS_LECTURE_AGY = new Set(['read_file', 'view_file'])
const OUTILS_GREP_AGY = new Set(['grep_search', 'find_in_files'])
const OUTILS_GLOB_AGY = new Set(['find_by_name', 'list_dir', 'list_files'])

function premierTexte(...valeurs) {
  for (const v of valeurs) {
    if (typeof v === 'string' && v) return v
  }
  return ''
}

/**
 * Ramène une entrée de hook agy (`PreToolUse` ou `PreInvocation`) au format JSON attendu par le
 * script `scriptHookGardes()` de Claude.
 */
export function traduireEntreeAgyVersClaude(entree, cwdDefaut = process.cwd()) {
  const cwdBase = typeof entree?.cwd === 'string' && entree.cwd ? entree.cwd : cwdDefaut
  const appel =
    entree?.toolCall && typeof entree.toolCall === 'object' ? entree.toolCall : undefined
  const estPreInvocation = entree?.hookEventName === 'PreInvocation' || !appel

  if (estPreInvocation) {
    // `session_id` vide : le détecteur de boucle ne compte pas les vérifications `PreInvocation`,
    // tandis que les orientations et messages en attente du fil restent lus normalement.
    return {
      estPreInvocation: true,
      payload: {
        session_id: '',
        cwd: cwdBase,
        tool_name: 'Read',
        tool_input: {}
      }
    }
  }

  const nomBrut = String(appel.name ?? '').trim()
  const nomBas = nomBrut.toLowerCase()
  const args = appel.args && typeof appel.args === 'object' ? appel.args : {}
  const cwd = (typeof args.Cwd === 'string' && args.Cwd) || cwdBase
  const sessionId = typeof entree?.conversationId === 'string' ? entree.conversationId : ''

  let toolName = nomBrut
  let toolInput = { ...args }

  if (OUTILS_SHELL_AGY.has(nomBas)) {
    toolName = 'Bash'
    toolInput = {
      ...args,
      command: premierTexte(args.CommandLine, args.command, args.cmd)
    }
  } else if (OUTILS_CREATION_AGY.has(nomBas)) {
    toolName = 'Write'
    toolInput = {
      ...args,
      file_path: premierTexte(args.Path, args.TargetFile, args.file_path, args.path)
    }
  } else if (OUTILS_EDITION_AGY.has(nomBas)) {
    toolName = 'Edit'
    toolInput = {
      ...args,
      file_path: premierTexte(args.Path, args.TargetFile, args.file_path, args.path)
    }
  } else if (nomBas === 'notebook_edit') {
    toolName = 'NotebookEdit'
    toolInput = {
      ...args,
      notebook_path: premierTexte(args.Path, args.TargetFile, args.notebook_path, args.path)
    }
  } else if (OUTILS_LECTURE_AGY.has(nomBas)) {
    toolName = 'Read'
    toolInput = {
      ...args,
      file_path: premierTexte(args.Path, args.TargetFile, args.file_path, args.path)
    }
  } else if (OUTILS_GREP_AGY.has(nomBas)) {
    toolName = 'Grep'
    toolInput = {
      ...args,
      path: premierTexte(args.SearchPath, args.Path, args.path),
      pattern: premierTexte(args.Query, args.pattern)
    }
  } else if (OUTILS_GLOB_AGY.has(nomBas)) {
    toolName = 'Glob'
    toolInput = {
      ...args,
      path: premierTexte(args.SearchDirectory, args.DirectoryPath, args.Path, args.path)
    }
  } else if (nomBrut.startsWith('mcp_autowin_')) {
    toolName = `mcp__autowin__${nomBrut.slice('mcp_autowin_'.length)}`
  }

  return {
    estPreInvocation: false,
    payload: {
      session_id: sessionId,
      cwd,
      tool_name: toolName,
      tool_input: toolInput
    }
  }
}

/**
 * Traduit la réponse JSON de `scriptHookGardes()` vers le contrat de sortie d'agy.
 * Un `additionalContext` ou une coupe (`continue: false`) reçu sur `PreToolUse` (que le contrat
 * `PreToolUse` d'agy ne porte pas) est mis en file locale pour le `PreInvocation` suivant.
 */
export function traduireSortieClaudeVersAgy(sortieBrute, estPreInvocation, enAttente = []) {
  let obj = {}
  if (typeof sortieBrute === 'string' && sortieBrute.trim()) {
    try {
      const lu = JSON.parse(sortieBrute)
      if (lu && typeof lu === 'object') obj = lu
    } catch {
      obj = {}
    }
  }
  const hook =
    obj.hookSpecificOutput && typeof obj.hookSpecificOutput === 'object'
      ? obj.hookSpecificOutput
      : undefined
  const contexte =
    typeof hook?.additionalContext === 'string' && hook.additionalContext.trim()
      ? hook.additionalContext.trim()
      : undefined
  const coupe = obj.continue === false
  const motifCoupe = typeof obj.stopReason === 'string' ? obj.stopReason.trim() : ''

  if (!estPreInvocation) {
    if (hook?.permissionDecision === 'deny') {
      return {
        sortie: {
          decision: 'deny',
          reason:
            typeof hook.permissionDecisionReason === 'string' && hook.permissionDecisionReason
              ? hook.permissionDecisionReason
              : 'Refusé par les gardes Autowin.'
        }
      }
    }
    const aDifferer = []
    if (contexte) aDifferer.push({ kind: 'contexte', texte: contexte })
    if (coupe) aDifferer.push({ kind: 'coupe', texte: motifCoupe })
    return aDifferer.length > 0 ? { aDifferer } : {}
  }

  const messages = []
  let doitCouper = coupe
  let raisonCoupe = motifCoupe
  for (const item of enAttente) {
    if (item?.kind === 'contexte' && typeof item.texte === 'string' && item.texte.trim()) {
      messages.push(item.texte.trim())
    } else if (item?.kind === 'coupe') {
      doitCouper = true
      if (!raisonCoupe && typeof item.texte === 'string') raisonCoupe = item.texte.trim()
    }
  }
  if (contexte) messages.push(contexte)
  if (doitCouper && raisonCoupe) messages.push(raisonCoupe)

  const sortie = {}
  if (messages.length > 0) {
    sortie.injectSteps = [
      {
        systemMessage: {
          systemMessage: messages.join('\n\n')
        }
      }
    ]
  }
  if (doitCouper) sortie.terminationBehavior = 'terminate'
  return Object.keys(sortie).length > 0 ? { sortie } : {}
}

function viderFileContexte(cheminFile) {
  if (!existsSync(cheminFile)) return []
  let brut = ''
  try {
    brut = readFileSync(cheminFile, 'utf8')
    unlinkSync(cheminFile)
  } catch {
    return []
  }
  const items = []
  for (const ligne of brut.split(/\r?\n/)) {
    if (!ligne.trim()) continue
    try {
      items.push(JSON.parse(ligne))
    } catch {
      /* ligne mal formée ignorée */
    }
  }
  return items
}

/** Ce que l'outil écrit, sous les noms de Claude : l'alerte de retouche y cherche la cause notée. */
function ecritureVersClaude(args) {
  const morceaux = [args, args.Edits, args.ReplacementChunks].flat().filter(Boolean)
  return {
    content: premierTexte(args.Content, args.CodeContent, args.content),
    edits: morceaux
      .map((m) => ({
        old_string: premierTexte(m.Target, m.TargetContent),
        new_string: premierTexte(m.Replacement, m.ReplacementContent)
      }))
      .filter((m) => m.new_string)
  }
}

function lireSiPossible(chemin) {
  try {
    return readFileSync(chemin, 'utf8')
  } catch {
    return undefined
  }
}

function lireReponse(sortie) {
  try {
    return JSON.parse(sortie)
  } catch {
    return undefined
  }
}

const alertesDe = (dossier, outil) =>
  ALERTES.filter((a) => a.outils.includes(outil) && existsSync(join(dossier, a.script)))

/** Un fichier par session : un sous-agent d'agy a la sienne, et leurs outils tournent en parallèle. */
const fileDesOutils = (dossier, entree) =>
  join(
    dossier,
    `outils-a-relire-${String(entree.conversationId ?? '').replace(/[^\w-]/g, '')}.jsonl`
  )

/** Retient un outil qui part, pour relire son résultat au rappel suivant du modèle. */
function noterOutil(entree, payload, dossier) {
  if (typeof entree.stepIdx !== 'number' || !alertesDe(dossier, payload.tool_name).length) return
  const note = { etape: entree.stepIdx, payload }
  if (payload.tool_name !== 'Bash')
    note.payload = {
      ...payload,
      tool_input: { ...payload.tool_input, ...ecritureVersClaude(entree.toolCall.args) }
    }
  // Une ligne déjà dans le fichier n'est pas écrite par ce remplacement complet.
  if (payload.tool_name === 'Write')
    note.avant = lireSiPossible(resolve(payload.cwd, payload.tool_input.file_path))
  appendFileSync(fileDesOutils(dossier, entree), `${JSON.stringify(note)}\n`, 'utf8')
}

/** Les résultats de ces étapes dans le journal de la session, lus depuis la fin. */
function resultatsDesEtapes(transcriptPath, etapes) {
  const trouves = new Map()
  const lignes = (lireSiPossible(transcriptPath) ?? '').split('\n')
  const premiere = Math.min(...etapes)
  for (let i = lignes.length - 1; i >= 0; i--) {
    const ligne = lireReponse(lignes[i])
    if (!ligne) continue
    if (ligne.step_index < premiere) break
    if (etapes.includes(ligne.step_index)) trouves.set(ligne.step_index, ligne)
  }
  return trouves
}

/** L'événement d'après outil de Claude Code, reconstruit depuis le résultat du journal d'agy. */
export function apresOutilVersClaude({ payload, avant }, resultat) {
  const texte = typeof resultat.content === 'string' ? resultat.content : ''
  const code = resultat.exit_code
  if (resultat.status === 'ERROR' || (typeof code === 'number' && code !== 0))
    return {
      ...payload,
      hook_event_name: 'PostToolUseFailure',
      error: typeof code === 'number' ? `Exit code ${code}\n${texte}` : texte
    }
  return {
    ...payload,
    // `RUNNING` : la commande a dépassé son attente et continue en tâche de fond.
    tool_input: { ...payload.tool_input, run_in_background: resultat.status === 'RUNNING' },
    hook_event_name: 'PostToolUse',
    tool_response: { stdout: texte, originalFile: avant }
  }
}

function alertesDesOutilsFinis(entree, dossier, env) {
  const file = fileDesOutils(dossier, entree)
  const notes = viderFileContexte(file)
  if (!notes.length) return []
  const resultats = resultatsDesEtapes(
    entree.transcriptPath,
    notes.map((note) => note.etape)
  )
  return notes.flatMap((note) => {
    const resultat = resultats.get(note.etape)
    if (!resultat) {
      // agy peut rappeler le modèle avant d'avoir écrit ce résultat : la note attend le rappel suivant.
      appendFileSync(file, `${JSON.stringify(note)}\n`, 'utf8')
      return []
    }
    const input = JSON.stringify(apresOutilVersClaude(note, resultat))
    return alertesDe(dossier, note.payload.tool_name).flatMap(({ script }) => {
      const r = spawnSync(process.execPath, [join(dossier, script)], {
        input,
        encoding: 'utf8',
        timeout: 8_000,
        windowsHide: true,
        env
      })
      const texte = lireReponse(r.stdout)?.hookSpecificOutput?.additionalContext
      return texte ? [{ kind: 'contexte', texte }] : []
    })
  })
}

/** La session d'un sous-agent d'agy porte l'identifiant de celle qui l'a lancée. */
const estSousAgent = (entree) =>
  Boolean(entree.rootConversationId) && entree.rootConversationId !== entree.conversationId

/** Joue les scripts de tour du projet, s'il en a. */
function scriptsDuProjet(evenement, entree, dossier, env) {
  const conf = join(dossier, FICHIER_SCRIPTS_DE_TOUR)
  if (!existsSync(conf) || estSousAgent(entree)) return undefined
  const r = spawnSync(process.execPath, [SCRIPTS_DE_TOUR, conf], {
    input: JSON.stringify({
      session_id: entree.conversationId,
      transcript_path: entree.transcriptPath,
      cwd: entree.cwd,
      hook_event_name: evenement,
      ...(evenement === 'Stop'
        ? { stop_hook_active: entree.continuationActive === true }
        : { prompt: entree.lastUserInput ?? '' })
    }),
    encoding: 'utf8',
    windowsHide: true,
    env
  })
  return lireReponse(r.stdout)
}

/** Un lancement d'agy est un tour : ses scripts de début ne jouent qu'au premier appel du modèle. */
function debutDeTour(entree, dossier, env) {
  const temoin = join(dossier, NOM_DEBUT_JOUE)
  if (estSousAgent(entree) || existsSync(temoin)) return undefined
  writeFileSync(temoin, '')
  return scriptsDuProjet('UserPromptSubmit', entree, dossier, env)
}

function finDeTour(entree, dossier, env) {
  if (FINS_FORCEES.has(entree.terminationReason)) return ''
  const reponse = scriptsDuProjet('Stop', entree, dossier, env)
  return reponse?.decision === 'block'
    ? JSON.stringify({ decision: 'continue', reason: reponse.reason })
    : ''
}

/** Exécute le pont pour une entrée JSON agy. Rend la chaîne JSON à écrire sur stdout (ou `''`). */
export function executerGardeAgyTour(entree, env = process.env) {
  const script = env.AUTOWIN_AGY_GARDES_SCRIPT
  if (!script || !existsSync(script)) return ''

  const dossier = dirname(script)
  if (entree?.hookEventName === 'Stop') return finDeTour(entree, dossier, env)
  const { estPreInvocation, payload } = traduireEntreeAgyVersClaude(entree)
  const cheminFile = join(dossier, NOM_FILE_CONTEXTE)
  const enAttente = estPreInvocation ? viderFileContexte(cheminFile) : []
  if (estPreInvocation) {
    const debut = debutDeTour(entree, dossier, env)
    if (debut?.decision === 'block' || debut?.continue === false)
      return JSON.stringify({
        injectSteps: [{ errorMessage: { userMessage: debut.reason ?? debut.stopReason } }],
        terminationBehavior: 'terminate'
      })
    const contexte = debut?.hookSpecificOutput?.additionalContext
    if (contexte) enAttente.push({ kind: 'contexte', texte: contexte })
    enAttente.push(...alertesDesOutilsFinis(entree, dossier, env))
  }

  const r = spawnSync(process.execPath, [script], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 8_000,
    windowsHide: true,
    env
  })
  if (r.error || r.status !== 0) {
    // Une garde en panne laisse passer l'outil, qui sera donc jugé après coup comme les autres, et rend
    // quand même le contexte déjà en attente.
    if (!estPreInvocation) noterOutil(entree, payload, dossier)
    if (estPreInvocation && enAttente.length > 0) {
      const rendu = traduireSortieClaudeVersAgy('', true, enAttente)
      return rendu.sortie ? JSON.stringify(rendu.sortie) : ''
    }
    return ''
  }

  const traduit = traduireSortieClaudeVersAgy(r.stdout ?? '', estPreInvocation, enAttente)
  if (!estPreInvocation && traduit.sortie?.decision !== 'deny') noterOutil(entree, payload, dossier)
  if (traduit.aDifferer?.length) {
    try {
      const lignes = traduit.aDifferer.map((item) => JSON.stringify(item)).join('\n') + '\n'
      appendFileSync(cheminFile, lignes, 'utf8')
    } catch {
      /* panne d'écriture non bloquante */
    }
  }
  return traduit.sortie ? JSON.stringify(traduit.sortie) : ''
}

function principal() {
  let entree = {}
  try {
    entree = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, '') || '{}')
  } catch {
    return
  }
  try {
    const sortie = executerGardeAgyTour(entree, process.env)
    if (sortie) process.stdout.write(sortie)
  } catch {
    // Fail-open : un défaut du pont ne bloque jamais un outil.
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) principal()
