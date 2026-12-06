import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { findProviderCapabilities } from './provider-capabilities'
import { gardesInjecteesAutowin } from '../runs/inventaire-runs-autowin'

export interface ClaudeHookItem {
  id: string
  label: string
  description: string
  enabled: boolean
  mutable: false
  source: string
  scope: 'global' | 'project'
  event: string
  matcher?: string
}

function redact(command: string): string {
  return command
    .replace(/((?:token|password|secret|api[_-]?key)\s*[=:]\s*)[^\s"']+/gi, '$1[REDACTED]')
    .slice(0, 2_000)
}

function parseAgyEntries(
  source: string,
  scope: 'global' | 'project',
  parsed: Record<string, unknown>
): ClaudeHookItem[] {
  const items: ClaudeHookItem[] = []
  for (const [nom, brut] of Object.entries(parsed)) {
    if (!brut || typeof brut !== 'object' || Array.isArray(brut)) continue
    const entree = brut as Record<string, unknown>
    const enabled = entree.enabled !== false
    for (const [event, valeur] of Object.entries(entree)) {
      if (event === 'enabled' || !Array.isArray(valeur)) continue
      valeur.forEach((rawItem, idx) => {
        if (!rawItem || typeof rawItem !== 'object') return
        const obj = rawItem as {
          matcher?: unknown
          hooks?: unknown
          type?: unknown
          command?: unknown
        }
        // PreToolUse / PostToolUse sont groupés ({ matcher, hooks: [...] }) ; PreInvocation,
        // PostInvocation, SessionStart et Stop sont plats ([{ type, command }]).
        if (Array.isArray(obj.hooks)) {
          const matcher = typeof obj.matcher === 'string' ? obj.matcher : undefined
          obj.hooks.forEach((rawHook, hookIndex) => {
            if (!rawHook || typeof rawHook !== 'object') return
            const hook = rawHook as { type?: unknown; command?: unknown }
            const command = typeof hook.command === 'string' ? redact(hook.command) : ''
            const type = typeof hook.type === 'string' ? hook.type : 'command'
            items.push({
              id: `agy-${scope}-${nom}-${event}-${idx}-${hookIndex}`,
              label: `${nom} · ${event}`,
              description: command || `${type} hook`,
              enabled,
              mutable: false,
              source,
              scope,
              event,
              matcher
            })
          })
        } else {
          const command = typeof obj.command === 'string' ? redact(obj.command) : ''
          const type = typeof obj.type === 'string' ? obj.type : 'command'
          items.push({
            id: `agy-${scope}-${nom}-${event}-${idx}`,
            label: `${nom} · ${event}`,
            description: command || `${type} hook`,
            enabled,
            mutable: false,
            source,
            scope,
            event
          })
        }
      })
    }
  }
  return items
}

function parseFile(
  path: string,
  scope: 'global' | 'project',
  providerId: string
): ClaudeHookItem[] {
  if (!existsSync(path)) return []
  try {
    const source = realpathSync(path)
    const raw = readFileSync(source, 'utf8')
    const parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw) as Record<
      string,
      unknown
    >
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
    if (providerId === 'agy' && (!parsed.hooks || typeof parsed.hooks !== 'object')) {
      return parseAgyEntries(source, scope, parsed)
    }
    if (!parsed.hooks || typeof parsed.hooks !== 'object') return []
    const items: ClaudeHookItem[] = []
    for (const [event, rawGroups] of Object.entries(parsed.hooks as Record<string, unknown>)) {
      if (!Array.isArray(rawGroups)) continue
      rawGroups.forEach((rawGroup, groupIndex) => {
        if (!rawGroup || typeof rawGroup !== 'object') return
        const group = rawGroup as { matcher?: unknown; hooks?: unknown }
        if (!Array.isArray(group.hooks)) return
        group.hooks.forEach((rawHook, hookIndex) => {
          if (!rawHook || typeof rawHook !== 'object') return
          const hook = rawHook as { type?: unknown; command?: unknown; timeout?: unknown }
          const command = typeof hook.command === 'string' ? redact(hook.command) : ''
          const type = typeof hook.type === 'string' ? hook.type : 'command'
          const matcher = typeof group.matcher === 'string' ? group.matcher : undefined
          items.push({
            id: `${providerId}-${scope}-${event}-${groupIndex}-${hookIndex}`,
            label: event,
            description: command || `${type} hook`,
            enabled: true,
            mutable: false,
            source,
            scope,
            event,
            matcher
          })
        })
      })
    }
    return items
  } catch {
    return []
  }
}

/**
 * Hooks d'un provider — GÉNÉRIQUE : lit les fichiers déclarés pour ce provider dans la source unique
 * `provider-capabilities`. Un futur provider = 1 entrée là-bas, zéro code ici.
 */
function listProviderHooks(
  providerId: string,
  projectRoot = process.cwd(),
  home?: string
): ClaudeHookItem[] {
  const provider = findProviderCapabilities(providerId, { projectRoot, home })
  if (!provider) return []
  return provider.hookFiles.flatMap((file) => parseFile(file.path, file.scope, providerId))
}

/** Wrappers de compat (API stable) — délèguent au générique ci-dessus. */
export function listClaudeHooks(projectRoot = process.cwd()): ClaudeHookItem[] {
  // Les gardes qu'Autowin INJECTE dans ses runs d'abord : ce sont les seuls hooks qui tournent
  // vraiment dans un run (le settings.json utilisateur n'y est pas chargé).
  return [...gardesInjecteesAutowin(), ...listProviderHooks('claude', projectRoot)]
}

export function listCodexHooks(projectRoot = process.cwd()): ClaudeHookItem[] {
  return listProviderHooks('codex', projectRoot)
}

export function listAgyHooks(projectRoot = process.cwd(), home?: string): ClaudeHookItem[] {
  return listProviderHooks('agy', projectRoot, home)
}
