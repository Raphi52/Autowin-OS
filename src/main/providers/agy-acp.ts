/**
 * Relais ACP (`agy acp --stdio`) pour le moteur Google (`agy`).
 *
 * Pourquoi ACP plutôt que `--output-format stream-json` seul : en mode `stream-json`, `agy` 1.5
 * n'émet aucun fragment de pensée sur stdout et ne vide `transcript_full.jsonl` qu'une fois
 * l'étape entière terminée — le bloc « Raisonnement » reste donc vide pendant toute la réflexion
 * du modèle. Le protocole officiel `agy acp --stdio`, lui, diffuse `agent_thought_chunk` en direct
 * au fil de la réflexion, avant même les appels d'outils ou le texte de réponse.
 *
 * Le relais traduit chaque notification ACP dans le format NDJSON `stream-json` que `lireLigneAgy`
 * (et la reprise après redémarrage) sait déjà lire, et reçoit sa requête en UNE ligne sur stdin
 * afin de rester compatible avec le lancement détaché survivable.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface AgyAcpMcpHttp {
  type: 'http'
  name: string
  url: string
  headers: Array<{ name: string; value: string }>
}

export interface AgyAcpMcpStdio {
  name: string
  command: string
  args: string[]
  env: Array<{ name: string; value: string }>
}

export type AgyAcpMcpServer = AgyAcpMcpHttp | AgyAcpMcpStdio

export interface AgyAcpImage {
  data: string
  mimeType: string
}

export interface AgyAcpEntree {
  bin: string
  cwd?: string
  model?: string
  /** Le conseil ne peut pas attribuer un avis au modèle par défaut de la session. */
  exigerModele?: boolean
  effort?: string
  outille: boolean
  prompt: string
  /** Consigne système ajoutée au canal natif `_meta.antigravity.systemPrompt.append` sur `session/new`. */
  system?: string
  /** Reprend une session existante (`session/resume`) au lieu d'en ouvrir une neuve. */
  resumeSessionId?: string
  /** Duplique une session existante (`session/fork`) sans modifier le fil d'origine. */
  forkSessionId?: string
  /** Dossiers additionnels passés via `--add-dir` (ex. pièces jointes matérialisées). */
  addDirs?: string[]
  /** Images natives transmises en blocs `{ type: 'image', data, mimeType }` dans `session/prompt`. */
  images?: AgyAcpImage[]
  /** Autorise les outils natifs en lecture seule sans confirmation (`lecture-seule`, `watchdog-read-only`, `sandbox: 'read-only'`). */
  outilsLectureSeule?: boolean
  /** Refuse TOUTE demande d'outil (question à côté, profil `sans-outil`). */
  refuserTousOutils?: boolean
  mcpServers?: AgyAcpMcpServer[]
  /** Outils MCP autorisés sans confirmation (format `mcp__<serveur>__<outil>` ou `mcp__<serveur>__*`). */
  outilsMcpAutorises?: string[]
}

/** Outils natifs d'agy qui ne font que lire, chercher ou mettre à jour la liste d'étapes. */
export const OUTILS_NATIFS_LECTURE_SEULE_AGY: ReadonlySet<string> = new Set([
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'list_dir',
  'list_files',
  'find_by_name',
  'grep_search',
  'find_in_files',
  'search_web',
  'read_url_content',
  'update_steps'
])

interface OptionPermissionAcp {
  optionId?: string
  kind?: string
}

interface OutillageEnCours {
  nom: string
  debutMs: number
  params?: Record<string, unknown>
  actifEmis: boolean
}

/**
 * Trouve le bundle `agy-acp-relais.js` à côté du module ou dans son dossier parent
 * (Rollup peut placer le code appelant dans `out/main/chunks/` tandis que le point d'entrée
 * du relais reste à la racine `out/main/agy-acp-relais.js`).
 */
export function resoudreRelaisAgyAcp(
  dossierModule: string = __dirname,
  exists: (chemin: string) => boolean = existsSync
): string | undefined {
  const candidats = [
    join(dossierModule, 'agy-acp-relais.js'),
    join(dossierModule, '..', 'agy-acp-relais.js')
  ]
  return candidats.find((c) => exists(c))
}

/**
 * Traduit une configuration `--mcp-config` (objet `mcpServers` par nom) vers le tableau
 * `mcpServers` attendu par `session/new` d'ACP (`agy acp --stdio`). Un JSON illisible ou une entrée
 * incomplète sont ignorés afin de ne jamais casser le tour.
 */
export function traduireConfigMcpPourAgyAcp(mcpConfig: string): AgyAcpMcpServer[] {
  let brut: unknown
  try {
    brut = JSON.parse(mcpConfig)
  } catch {
    return []
  }
  if (!brut || typeof brut !== 'object' || Array.isArray(brut)) return []
  const map = (brut as { mcpServers?: unknown }).mcpServers
  if (!map || typeof map !== 'object' || Array.isArray(map)) return []
  const serveurs: AgyAcpMcpServer[] = []
  for (const [name, entree] of Object.entries(map as Record<string, unknown>)) {
    if (!name.trim() || !entree || typeof entree !== 'object' || Array.isArray(entree)) continue
    const s = entree as Record<string, unknown>
    if (typeof s.url === 'string' && s.url.trim()) {
      const headersBruts =
        s.headers && typeof s.headers === 'object' && !Array.isArray(s.headers)
          ? (s.headers as Record<string, unknown>)
          : {}
      serveurs.push({
        type: 'http',
        name,
        url: s.url,
        headers: Object.entries(headersBruts)
          .filter((paire): paire is [string, string] => typeof paire[1] === 'string')
          .map(([hName, value]) => ({ name: hName, value }))
      })
    } else if (typeof s.command === 'string' && s.command.trim()) {
      const args = Array.isArray(s.args)
        ? s.args.filter((a): a is string => typeof a === 'string')
        : []
      const envBrut =
        s.env && typeof s.env === 'object' && !Array.isArray(s.env)
          ? (s.env as Record<string, unknown>)
          : {}
      serveurs.push({
        name,
        command: s.command,
        args,
        env: Object.entries(envBrut)
          .filter((paire): paire is [string, string] => typeof paire[1] === 'string')
          .map(([eName, value]) => ({ name: eName, value }))
      })
    }
  }
  return serveurs
}

/**
 * Vrai si `nomOutil` (exposé par `agy` en `mcp_<serveur>_<outil>`) est couvert par la liste
 * d'autorisations MCP (`mcp__<serveur>__<outil>` ou `mcp__<serveur>__*`).
 */
export function outilMcpAutoriseAcp(
  nomOutil: string | undefined,
  outilsAutorises: readonly string[] | undefined
): boolean {
  if (!nomOutil || !outilsAutorises?.length) return false
  for (const regle of outilsAutorises) {
    if (regle === nomOutil) return true
    if (!regle.startsWith('mcp__')) continue
    const sep = regle.indexOf('__', 5)
    if (sep <= 5) continue
    const serveur = regle.slice(5, sep)
    const outil = regle.slice(sep + 2)
    if (!outil) continue
    const serveurAgy = serveur.replace(/-/g, '_')
    if (outil === '*') {
      if (
        nomOutil.startsWith(`mcp_${serveur}_`) ||
        nomOutil.startsWith(`mcp_${serveurAgy}_`) ||
        nomOutil.startsWith(`mcp__${serveur}__`)
      ) {
        return true
      }
    } else if (
      nomOutil === `mcp_${serveur}_${outil}` ||
      nomOutil === `mcp_${serveurAgy}_${outil}` ||
      nomOutil === `mcp__${serveur}__${outil}`
    ) {
      return true
    }
  }
  return false
}

export interface OptionsPermissionAcp {
  outilsLectureSeule?: boolean
  refuserTout?: boolean
}

/**
 * Répond à `session/request_permission` sans jamais laisser `agy acp` bloqué en attente.
 * Un outil MCP explicitement autorisé (`outilsMcpAutorises`) ou, en profil lecture seule, un outil
 * natif de lecture (`OUTILS_NATIFS_LECTURE_SEULE_AGY`) est validé ; `refuserTout` ferme tout
 * (question à côté, profil `sans-outil`). Toute autre demande reste refusée.
 */
export function construireReponsePermissionAcp(
  params: Record<string, unknown> | undefined,
  outilsMcpAutorises?: readonly string[],
  optionsPermission?: OptionsPermissionAcp
): {
  outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' }
} {
  const options = Array.isArray(params?.options) ? (params.options as OptionPermissionAcp[]) : []
  const toolCall =
    params?.toolCall && typeof params.toolCall === 'object'
      ? (params.toolCall as Record<string, unknown>)
      : undefined
  const nomOutil = typeof toolCall?.name === 'string' ? toolCall.name : undefined
  const autorise =
    !optionsPermission?.refuserTout &&
    (outilMcpAutoriseAcp(nomOutil, outilsMcpAutorises) ||
      Boolean(
        optionsPermission?.outilsLectureSeule &&
        nomOutil &&
        OUTILS_NATIFS_LECTURE_SEULE_AGY.has(nomOutil)
      ))
  if (autorise) {
    const accord = options.find(
      (o) =>
        typeof o?.optionId === 'string' && (o.kind === 'allow_once' || o.kind === 'allow_always')
    )
    if (accord?.optionId) {
      return { outcome: { outcome: 'selected', optionId: accord.optionId } }
    }
  }
  const refus = options.find(
    (o) =>
      typeof o?.optionId === 'string' && (o.kind === 'reject_once' || o.kind === 'reject_always')
  )
  if (refus?.optionId) {
    return { outcome: { outcome: 'selected', optionId: refus.optionId } }
  }
  return { outcome: { outcome: 'cancelled' } }
}

function extraireCodeSortieOutilAcp(update: Record<string, unknown>): number | undefined {
  const brut = update.rawOutput
  if (!brut || typeof brut !== 'object' || Array.isArray(brut)) return undefined
  const obj = brut as Record<string, unknown>
  const code = obj.exit_code ?? obj.exitCode
  return typeof code === 'number' && Number.isInteger(code) ? code : undefined
}

function extraireTexteContenuAcp(contenu: unknown): string {
  if (!contenu) return ''
  if (typeof contenu === 'string') return contenu
  if (Array.isArray(contenu)) {
    const morceaux: string[] = []
    for (const item of contenu) {
      const t = extraireTexteContenuAcp(item)
      if (t) morceaux.push(t)
    }
    return morceaux.join('\n')
  }
  if (typeof contenu === 'object') {
    const obj = contenu as Record<string, unknown>
    if (typeof obj.text === 'string') return obj.text
    if (obj.content !== undefined) return extraireTexteContenuAcp(obj.content)
  }
  return ''
}

function extraireSortieOutilAcp(update: Record<string, unknown>): string {
  const brut = update.rawOutput
  if (typeof brut === 'string') return brut
  if (brut && typeof brut === 'object') {
    const obj = brut as Record<string, unknown>
    if (typeof obj.output === 'string') return obj.output
    if (typeof obj.content === 'string') return obj.content
  }
  const texteContenu = extraireTexteContenuAcp(update.content)
  if (texteContenu) return texteContenu
  if (brut && typeof brut === 'object') {
    try {
      return JSON.stringify(brut)
    } catch {
      return ''
    }
  }
  return ''
}

function extraireParamsOutilAcp(
  update: Record<string, unknown>,
  precedent?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (update.args && typeof update.args === 'object' && !Array.isArray(update.args)) {
    return update.args as Record<string, unknown>
  }
  if (update.rawInput && typeof update.rawInput === 'object' && !Array.isArray(update.rawInput)) {
    return update.rawInput as Record<string, unknown>
  }
  return precedent
}

export interface TraducteurAcp {
  definirSession(sessionId: string, modele?: string, cwd?: string): Record<string, unknown>
  traiterMiseAJour(
    update: Record<string, unknown>,
    maintenantMs?: number
  ): Record<string, unknown>[]
  construireResultatSucces(
    result: Record<string, unknown> | undefined,
    permissionDenials?: number,
    modeleConfirme?: string
  ): Record<string, unknown>
  construireResultatErreur(message: string, code?: string): Record<string, unknown>
}

/**
 * Traduit le flux d'une session ACP (`session/update` + réponse `session/prompt`) en événements
 * NDJSON compatibles avec `lireLigneAgy`.
 */
export function creerTraducteurAcp(): TraducteurAcp {
  let sessionId = ''
  let reponseAccumulee = ''
  let aEmisPensee = false
  let penseeTermineeParLigneVide = false
  let autreEvenementDepuisPensee = false
  const outilsEnCours = new Map<string, OutillageEnCours>()

  return {
    definirSession(id: string, modele?: string, cwd?: string): Record<string, unknown> {
      sessionId = id
      return {
        event: 'init',
        conversation_id: id,
        init: {
          ...(modele ? { model: modele } : {}),
          ...(cwd ? { cwd } : {})
        }
      }
    },

    traiterMiseAJour(
      update: Record<string, unknown>,
      maintenantMs: number = Date.now()
    ): Record<string, unknown>[] {
      const genre = update.sessionUpdate
      if (genre === 'agent_thought_chunk') {
        const brut = extraireTexteContenuAcp(update.content)
        if (!brut) return []
        const prefixe =
          aEmisPensee &&
          autreEvenementDepuisPensee &&
          !penseeTermineeParLigneVide &&
          !brut.startsWith('\n')
            ? '\n\n'
            : ''
        const delta = `${prefixe}${brut}`
        aEmisPensee = true
        autreEvenementDepuisPensee = false
        penseeTermineeParLigneVide = /\n\s*\n$/.test(delta)
        return [
          {
            event: 'step_update',
            step_update: {
              ...(sessionId ? { conversation_id: sessionId } : {}),
              step_type: 'thinking',
              thinking_delta: delta
            }
          }
        ]
      }

      if (genre === 'agent_message_chunk') {
        const delta = extraireTexteContenuAcp(update.content)
        if (!delta) return []
        autreEvenementDepuisPensee = true
        reponseAccumulee += delta
        return [
          {
            event: 'step_update',
            step_update: {
              ...(sessionId ? { conversation_id: sessionId } : {}),
              step_type: 'agent_response',
              state: 'ACTIVE',
              text_delta: delta
            }
          }
        ]
      }

      if (genre === 'tool_call' || genre === 'tool_call_update') {
        autreEvenementDepuisPensee = true
        const id =
          typeof update.toolCallId === 'string' && update.toolCallId
            ? update.toolCallId
            : `tool-${outilsEnCours.size + 1}`
        const existant = outilsEnCours.get(id)
        const nom =
          (typeof update.name === 'string' && update.name) ||
          existant?.nom ||
          (typeof update.title === 'string' && update.title) ||
          'outil'
        const params = extraireParamsOutilAcp(update, existant?.params)
        const statut = typeof update.status === 'string' ? update.status : ''
        const etatOutil: OutillageEnCours = existant ?? {
          nom,
          debutMs: maintenantMs,
          params,
          actifEmis: false
        }
        etatOutil.nom = nom
        if (params) etatOutil.params = params
        outilsEnCours.set(id, etatOutil)

        const sorties: Record<string, unknown>[] = []
        if (
          (statut === 'in_progress' || (genre === 'tool_call' && statut !== 'pending')) &&
          !etatOutil.actifEmis
        ) {
          etatOutil.actifEmis = true
          sorties.push({
            event: 'step_update',
            step_update: {
              ...(sessionId ? { conversation_id: sessionId } : {}),
              step_type: 'tool',
              state: 'ACTIVE',
              tool_name: etatOutil.nom,
              tool_info: {
                name: etatOutil.nom,
                ...(etatOutil.params ? { parameters: etatOutil.params } : {})
              }
            }
          })
        }
        if (statut === 'completed' || statut === 'failed') {
          const dureeSec = Math.max(0.1, (maintenantMs - etatOutil.debutMs) / 1000)
          const sortie = extraireSortieOutilAcp(update)
          const codeSortie = extraireCodeSortieOutilAcp(update)
          const enErreur = statut === 'failed' || (codeSortie !== undefined && codeSortie !== 0)
          outilsEnCours.delete(id)
          sorties.push({
            event: 'step_update',
            step_update: {
              ...(sessionId ? { conversation_id: sessionId } : {}),
              step_type: 'tool',
              state: 'DONE',
              duration_seconds: dureeSec,
              ...(enErreur ? { is_error: true } : {}),
              tool_name: etatOutil.nom,
              tool_info: {
                name: etatOutil.nom,
                ...(etatOutil.params ? { parameters: etatOutil.params } : {}),
                ...(sortie ? { output: sortie } : {}),
                ...(codeSortie !== undefined ? { exit_code: codeSortie } : {})
              }
            }
          })
        }
        return sorties
      }

      if (genre === 'usage_update') {
        const used =
          typeof update.used === 'number' && Number.isFinite(update.used) ? update.used : 0
        if (used <= 0) return []
        return [
          {
            event: 'step_update',
            step_update: {
              ...(sessionId ? { conversation_id: sessionId } : {}),
              step_type: 'agent_response',
              state: 'DONE',
              usage: {
                input_tokens: used,
                cache_read_tokens: 0
              }
            }
          }
        ]
      }

      return []
    },

    construireResultatSucces(
      result: Record<string, unknown> | undefined,
      permissionDenials = 0,
      modeleConfirme?: string
    ): Record<string, unknown> {
      const usageBrut =
        result?.usage && typeof result.usage === 'object'
          ? (result.usage as Record<string, unknown>)
          : undefined
      const usage = usageBrut
        ? {
            ...(typeof usageBrut.inputTokens === 'number'
              ? { input_tokens: usageBrut.inputTokens }
              : {}),
            ...(typeof usageBrut.outputTokens === 'number'
              ? { output_tokens: usageBrut.outputTokens }
              : {}),
            ...(typeof usageBrut.thoughtTokens === 'number'
              ? { thinking_tokens: usageBrut.thoughtTokens }
              : {}),
            ...(typeof usageBrut.cachedReadTokens === 'number'
              ? { cache_read_tokens: usageBrut.cachedReadTokens }
              : {}),
            ...(typeof usageBrut.cachedWriteTokens === 'number' && usageBrut.cachedWriteTokens > 0
              ? { cache_creation_tokens: usageBrut.cachedWriteTokens }
              : {})
          }
        : undefined
      return {
        event: 'result',
        result: {
          ...(sessionId ? { conversation_id: sessionId } : {}),
          status: 'SUCCESS',
          ...(modeleConfirme ? { modeleConfirme } : {}),
          response: reponseAccumulee,
          ...(usage && Object.keys(usage).length > 0 ? { usage } : {}),
          ...(permissionDenials > 0 ? { permission_denials: permissionDenials } : {})
        }
      }
    },

    construireResultatErreur(message: string, code?: string): Record<string, unknown> {
      return {
        event: 'result',
        result: {
          ...(sessionId ? { conversation_id: sessionId } : {}),
          status: 'ERROR',
          ...(code ? { code } : {}),
          error: message
        }
      }
    }
  }
}

/**
 * Retire les variables propres au lancement Node d'Electron avant de lancer `agy.exe`, pour ne pas
 * contaminer le sous-processus ni les commandes qu'il lancera ensuite.
 */
export function envPourEnfantAgyAcp(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {}
  for (const [cle, valeur] of Object.entries(base)) {
    if (cle === 'ELECTRON_RUN_AS_NODE' || cle === 'ELECTRON_RENDERER_URL') continue
    env[cle] = valeur
  }
  return env
}

export interface ExecuterRelaisAcpDeps {
  spawnFn?: typeof spawn
  ecrireLigne: (ligneJson: string) => void
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  maintenant?: () => number
}

/**
 * Exécute un tour complet via `agy acp --stdio` et écrit chaque événement traduit sur `ecrireLigne`.
 * Rend `0` si le tour a abouti, `1` sinon (après avoir toujours émis un événement `result`).
 */
export async function executerRelaisAcp(
  entree: AgyAcpEntree,
  deps: ExecuterRelaisAcpDeps
): Promise<number> {
  const args = ['acp', '--stdio']
  if (entree.outille && !entree.refuserTousOutils) args.push('--dangerously-skip-permissions')
  for (const dir of entree.addDirs ?? []) {
    if (dir.trim()) args.push('--add-dir', dir.trim())
  }

  const traducteur = creerTraducteurAcp()
  const emettre = (objet: Record<string, unknown>): void => {
    deps.ecrireLigne(JSON.stringify(objet))
  }

  let enfant: ChildProcess
  try {
    enfant = (deps.spawnFn ?? spawn)(entree.bin, args, {
      cwd: entree.cwd || process.cwd(),
      env: envPourEnfantAgyAcp(deps.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
  } catch (erreur) {
    emettre(
      traducteur.construireResultatErreur(erreur instanceof Error ? erreur.message : String(erreur))
    )
    return 1
  }

  const envoyerRpc = (objet: Record<string, unknown>): void => {
    try {
      enfant.stdin?.write(JSON.stringify(objet) + '\n')
    } catch {
      /* pipe déjà fermé */
    }
  }

  let termine = false
  let resultatEmis = false
  let sessionId = ''
  let permissionDenials = 0
  let prochainId = 1
  let idInit = 0
  let idNew = 0
  let idSetModel = 0
  let idSetEffort = 0
  let idPrompt = 0
  let derniereErreurStderr = ''
  let reste = ''

  const terminerEnfant = (): void => {
    try {
      enfant.stdin?.end()
    } catch {
      /* ignoré */
    }
    try {
      enfant.kill()
    } catch {
      /* déjà fermé */
    }
  }

  const envoyerPrompt = (): void => {
    idPrompt = prochainId++
    const blocsPrompt: Array<Record<string, unknown>> = [{ type: 'text', text: entree.prompt }]
    for (const img of entree.images ?? []) {
      if (img.data && img.mimeType) {
        blocsPrompt.push({ type: 'image', data: img.data, mimeType: img.mimeType })
      }
    }
    envoyerRpc({
      jsonrpc: '2.0',
      id: idPrompt,
      method: 'session/prompt',
      params: {
        sessionId,
        prompt: blocsPrompt
      }
    })
  }

  const envoyerEffortOuPrompt = (): void => {
    if (entree.effort) {
      idSetEffort = prochainId++
      envoyerRpc({
        jsonrpc: '2.0',
        id: idSetEffort,
        method: 'session/set_config_option',
        params: {
          sessionId,
          configId: 'thought_level',
          value: entree.effort
        }
      })
      return
    }
    envoyerPrompt()
  }

  return await new Promise<number>((resoudre) => {
    const clore = (code: number, erreurSiAbsent?: string, codeErreur?: string): void => {
      if (termine) return
      termine = true
      deps.signal?.removeEventListener('abort', surAbort)
      if (!resultatEmis) {
        resultatEmis = true
        emettre(
          traducteur.construireResultatErreur(
            erreurSiAbsent || derniereErreurStderr || 'agy acp s’est arrêté avant la fin du tour',
            codeErreur
          )
        )
      }
      terminerEnfant()
      resoudre(code)
    }

    const refuserModele = (): void =>
      clore(1, 'Sélection du modèle Gemini refusée ou non confirmée', 'modele-refuse')

    let modeleConfirme: string | undefined
    const annoncerSession = (modele?: string): void => {
      if (entree.exigerModele) modeleConfirme = modele
      emettre(traducteur.definirSession(sessionId, modele, entree.cwd || process.cwd()))
    }

    const surAbort = (): void => {
      if (sessionId) {
        envoyerRpc({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId }
        })
      }
      clore(1, 'tour interrompu')
    }

    if (deps.signal?.aborted) {
      clore(1, 'tour interrompu')
      return
    }
    if (entree.exigerModele && !entree.model?.trim()) return refuserModele()
    deps.signal?.addEventListener('abort', surAbort, { once: true })

    enfant.stdin?.on('error', () => {
      /* géré par close/error */
    })

    enfant.stderr?.setEncoding('utf8')
    enfant.stderr?.on('data', (morceau: string) => {
      const lignes = morceau
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      for (const l of lignes) {
        if (/Authentication required/i.test(l)) {
          derniereErreurStderr = l
        } else if (!derniereErreurStderr && /error|failed|denied|unauthorized/i.test(l)) {
          derniereErreurStderr = l
        }
      }
    })

    const messageErreurRpc = (err: unknown): string => {
      if (err && typeof err === 'object') {
        const o = err as Record<string, unknown>
        if (typeof o.message === 'string' && o.message.trim()) return o.message.trim()
      }
      return 'erreur ACP sans détail'
    }

    const traiterLigne = (ligneBrute: string): void => {
      const brut = ligneBrute.trim()
      if (!brut || termine) return
      if (/^Authentication required/i.test(brut)) {
        clore(1, brut)
        return
      }
      if (!brut.startsWith('{')) return
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(brut) as Record<string, unknown>
      } catch {
        return
      }

      if (msg.method === 'session/update' && msg.params && typeof msg.params === 'object') {
        const update = (msg.params as Record<string, unknown>).update
        if (update && typeof update === 'object') {
          const evenements = traducteur.traiterMiseAJour(
            update as Record<string, unknown>,
            deps.maintenant?.() ?? Date.now()
          )
          for (const evt of evenements) emettre(evt)
        }
        return
      }

      if (msg.method === 'session/request_permission' && msg.id !== undefined) {
        const params =
          msg.params && typeof msg.params === 'object'
            ? (msg.params as Record<string, unknown>)
            : undefined
        const reponse = construireReponsePermissionAcp(params, entree.outilsMcpAutorises, {
          outilsLectureSeule: entree.outilsLectureSeule,
          refuserTout: entree.refuserTousOutils
        })
        const options = Array.isArray(params?.options)
          ? (params.options as OptionPermissionAcp[])
          : []
        const outcome = reponse.outcome
        const choisie =
          outcome.outcome === 'selected'
            ? options.find((o) => o?.optionId === outcome.optionId)
            : undefined
        const accorde = choisie?.kind === 'allow_once' || choisie?.kind === 'allow_always'
        if (!accorde) permissionDenials += 1
        envoyerRpc({
          jsonrpc: '2.0',
          id: msg.id,
          result: reponse
        })
        return
      }

      if (msg.id === idInit) {
        if (msg.error) {
          clore(1, messageErreurRpc(msg.error))
          return
        }
        idNew = prochainId++
        const cwd = entree.cwd || process.cwd()
        const mcpServers = entree.mcpServers ?? []
        if (entree.forkSessionId) {
          envoyerRpc({
            jsonrpc: '2.0',
            id: idNew,
            method: 'session/fork',
            params: { sessionId: entree.forkSessionId, cwd, mcpServers }
          })
        } else if (entree.resumeSessionId) {
          envoyerRpc({
            jsonrpc: '2.0',
            id: idNew,
            method: 'session/resume',
            params: { sessionId: entree.resumeSessionId, cwd, mcpServers }
          })
        } else {
          // `_meta.antigravity.systemPrompt.append` n'est passé qu'à l'ouverture : la session
          // persistée le conserve à la reprise sans invalider le cache KV.
          envoyerRpc({
            jsonrpc: '2.0',
            id: idNew,
            method: 'session/new',
            params: {
              cwd,
              mcpServers,
              ...(entree.system
                ? { _meta: { antigravity: { systemPrompt: { append: entree.system } } } }
                : {})
            }
          })
        }
        return
      }

      if (idNew && msg.id === idNew) {
        idNew = 0
        if (msg.error || !msg.result || typeof msg.result !== 'object') {
          clore(1, msg.error ? messageErreurRpc(msg.error) : 'session ACP introuvable')
          return
        }
        const res = msg.result as Record<string, unknown>
        const idSession =
          (typeof res.sessionId === 'string' && res.sessionId) ||
          (!entree.forkSessionId ? entree.resumeSessionId : undefined)
        if (!idSession) {
          clore(1, 'session ACP sans identifiant')
          return
        }
        sessionId = idSession
        const modelsObj =
          res.models && typeof res.models === 'object'
            ? (res.models as Record<string, unknown>)
            : undefined
        const modeleActuel =
          typeof modelsObj?.currentModelId === 'string' ? modelsObj.currentModelId : undefined
        // Hors conseil, le chat tolère un alias inconnu. Pour le conseil, l'annonce
        // attend la confirmation du changement ou l'identité exacte déjà active.
        if (!entree.exigerModele) annoncerSession(entree.model || modeleActuel)
        if (entree.model && entree.model !== modeleActuel) {
          idSetModel = prochainId++
          envoyerRpc({
            jsonrpc: '2.0',
            id: idSetModel,
            method: 'session/set_model',
            params: { sessionId, modelId: entree.model }
          })
          return
        }
        if (entree.exigerModele) annoncerSession(modeleActuel)
        envoyerEffortOuPrompt()
        return
      }

      if (idSetModel && msg.id === idSetModel) {
        idSetModel = 0
        if (entree.exigerModele) {
          if (
            msg.error ||
            !msg.result ||
            typeof msg.result !== 'object' ||
            Array.isArray(msg.result)
          ) {
            return refuserModele()
          }
          annoncerSession(entree.model)
        } else if (msg.error && /authenticat|log ?in|sign ?in/i.test(messageErreurRpc(msg.error))) {
          clore(1, messageErreurRpc(msg.error))
          return
        }
        envoyerEffortOuPrompt()
        return
      }

      if (idSetEffort && msg.id === idSetEffort) {
        envoyerPrompt()
        return
      }

      if (idPrompt && msg.id === idPrompt) {
        resultatEmis = true
        if (msg.error) {
          emettre(traducteur.construireResultatErreur(messageErreurRpc(msg.error)))
          clore(1)
          return
        }
        const res =
          msg.result && typeof msg.result === 'object'
            ? (msg.result as Record<string, unknown>)
            : undefined
        emettre(traducteur.construireResultatSucces(res, permissionDenials, modeleConfirme))
        clore(0)
      }
    }

    enfant.stdout?.setEncoding('utf8')
    enfant.stdout?.on('data', (morceau: string) => {
      reste += morceau
      const lignes = reste.split(/\r?\n/)
      reste = lignes.pop() ?? ''
      for (const l of lignes) traiterLigne(l)
    })

    enfant.on('error', (erreur) => {
      clore(1, erreur.message)
    })
    enfant.on('close', (code) => {
      if (reste) {
        traiterLigne(reste)
        reste = ''
      }
      clore(code === 0 && resultatEmis ? 0 : 1)
    })

    idInit = prochainId++
    envoyerRpc({
      jsonrpc: '2.0',
      id: idInit,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'autowin-os', version: '1.0' }
      }
    })
  })
}
