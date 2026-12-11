/**
 * Pont de gardes de tour pour agy : traduit PreToolUse et PreInvocation d'Antigravity vers le script de gardes Autowin.
 *
 * POURQUOI : Claude reçoit le script généré par `scriptHookGardes()` (git destructeur, arrêt hôte,
 * boucle d'outils, tâches Windows, CRLF Python, protection de prod, mod Autowin, SQL, réservation
 * de fichiers, orientations en direct, messages entre fils, rappels d'AGENTS.md) via `--settings`.
 * agy lit `~/.gemini/config/hooks.json` avec son propre format (`toolCall: { name, args }` en entrée,
 * `{ decision: 'deny', reason }` sur PreToolUse, `{ injectSteps }` sur PreInvocation).
 *
 * Ce relais unique réutilise la même source de vérité (`AUTOWIN_AGY_GARDES_SCRIPT`, posé par
 * `AgyAdapter` pour chaque lancement) : sans cette variable (agy lancé hors d'Autowin OS), le script
 * rend aussitôt 0 sans rien faire.
 *
 * Usage : configuré dans `~/.gemini/config/hooks.json` par `src/main/providers/hooks-des-cli.ts`.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const NOM_FILE_CONTEXTE = 'contexte-en-attente.jsonl'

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
  const appel = entree?.toolCall && typeof entree.toolCall === 'object' ? entree.toolCall : undefined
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

/** Exécute le pont pour une entrée JSON agy. Rend la chaîne JSON à écrire sur stdout (ou `''`). */
export function executerGardeAgyTour(entree, env = process.env) {
  const script = env.AUTOWIN_AGY_GARDES_SCRIPT
  if (!script || !existsSync(script)) return ''

  const { estPreInvocation, payload } = traduireEntreeAgyVersClaude(entree)
  const cheminFile = join(dirname(script), NOM_FILE_CONTEXTE)
  const enAttente = estPreInvocation ? viderFileContexte(cheminFile) : []

  const r = spawnSync(process.execPath, [script], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 8_000,
    windowsHide: true,
    env
  })
  if (r.error || r.status !== 0) {
    // Une garde en panne laisse passer, mais rend quand même le contexte déjà en attente.
    if (estPreInvocation && enAttente.length > 0) {
      const rendu = traduireSortieClaudeVersAgy('', true, enAttente)
      return rendu.sortie ? JSON.stringify(rendu.sortie) : ''
    }
    return ''
  }

  const traduit = traduireSortieClaudeVersAgy(r.stdout ?? '', estPreInvocation, enAttente)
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
