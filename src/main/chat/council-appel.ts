import { randomUUID } from 'node:crypto'
import type { MembreCouncil } from '../../shared/council'
import type { CostSink } from '../dashboards/cost'
import { parseClaudeVersion } from '../modeles/model-aliases'
import { resoudreSelectionAgy } from '../providers/agy'
import type { ProviderRegistry } from '../providers/registry'
import {
  ProviderCallError,
  type Message,
  type PromptEnvelope,
  type SendOptions,
  type SendResult
} from '../providers/types'

export type { MembreCouncil } from '../../shared/council'
export type EtapeCouncil = 'avis' | 'reaction' | 'synthese'
export interface DependancesCouncil {
  registry: Pick<ProviderRegistry, 'send' | 'describePrompt'>
  cost: CostSink
  signal: AbortSignal
  delaiMs?: number
}

interface AppelCouncil extends DependancesCouncil {
  membre: MembreCouncil
  etape: EtapeCouncil
  systeme: string
  donnees: string
}

type Echec = { ok: false; etat: 'arrete' | 'delai' | 'erreur'; motif: string }
type Retour = Echec | { ok: true; texte: string; modele?: string }
const erreur = (motif: string): Echec => ({ ok: false, etat: 'erreur', motif })
const arret: Echec = { ok: false, etat: 'arrete', motif: 'arrêt demandé' }
const delai: Echec = { ok: false, etat: 'delai', motif: 'délai dépassé' }
const substitution = erreur('changement de modèle ou de fournisseur refusé')
const outils = erreur('appel sans outil ni reprise de session non garanti')

// Une date de même format ne garantit pas la même version. Seules ces paires
// publiées peuvent désigner le même siège et résoudre l’alias au premier avis.
const aliasParVersion = new Map([
  // https://platform.claude.com/docs/en/models/haiku-4-5/overview
  ['claude-haiku-4-5-20251001', 'claude-haiku-4-5'],
  // https://platform.claude.com/docs/en/about-claude/model-deprecations
  ['claude-sonnet-4-5-20250929', 'claude-sonnet-4-5'],
  // https://platform.claude.com/docs/en/models/opus-4-5/overview
  ['claude-opus-4-5-20251101', 'claude-opus-4-5']
])

export function versionDuConseil(membre: MembreCouncil): string {
  if (membre.provider === 'agy') {
    return resoudreSelectionAgy(membre.model, membre.reasoningEffort).model ?? membre.model
  }
  if (membre.provider !== 'claude') return membre.model
  return aliasParVersion.get(membre.model) ?? membre.model
}

function modeleConforme(membre: MembreCouncil, modele?: string): boolean {
  if (!modele) return false
  if (modele === membre.model) return true
  // Le catalogue groupe les variantes d’effort de Gemini. Seul l’identifiant
  // résolu par l’adaptateur pour ce choix est recevable, jamais un préfixe.
  if (membre.provider === 'agy') {
    return versionDuConseil(membre) === modele
  }
  // Sens unique : après le premier avis, le moteur fige la date effectivement
  // servie. Revenir à l'alias ou changer de date reste interdit.
  return (
    membre.provider === 'claude' &&
    (aliasParVersion.get(modele) === membre.model ||
      parseClaudeVersion(modele)?.family === membre.model)
  )
}

/**
 * Le profil seul ne suffit pas. Codex peut choisir le CLI outillé au lieu de Responses,
 * agy ne refuse tous les outils que par ACP, et Grok ne traite pas ce profil.
 * Même contrôle sur la description du catalogue et sur l'envoi observé avant lancement.
 */
function refus(membre: MembreCouncil, p: PromptEnvelope): Echec | undefined {
  if (p.provider !== membre.provider || !modeleConforme(membre, p.model)) return substitution
  const o = p.options
  if (o.resumed || o.mcpActif || o.skillNodeTools || (Array.isArray(o.outils) && o.outils.length))
    return outils
  switch (p.provider) {
    case 'claude': {
      const args = o.argv
      if (!Array.isArray(args)) {
        return o.toolsDisabled === true && o.strictMcpConfig === true ? undefined : outils
      }
      const i = args.indexOf('--tools')
      return i >= 0 &&
        args[i + 1] === '' &&
        args.includes('--strict-mcp-config') &&
        !args.some((arg) =>
          ['--resume', '--continue', '--allowedTools', '--advisor', '--mcp-config'].includes(arg)
        )
        ? undefined
        : outils
    }
    case 'codex':
      if (!p.transport.startsWith('Codex Responses API ')) return outils
      if (
        o.body &&
        typeof o.body === 'object' &&
        ('tools' in o.body || 'previous_response_id' in o.body)
      )
        return outils
      return
    case 'agy':
      return p.transport.startsWith('agy acp ') && o.toolProfile === 'sans-outil'
        ? undefined
        : outils
    default:
      return p.transport.startsWith('http ') && Array.isArray(o.outils) && !o.outils.length
        ? undefined
        : outils
  }
}

function verifier(
  registry: Pick<ProviderRegistry, 'describePrompt'>,
  membre: MembreCouncil,
  messages: Message[],
  opts: SendOptions
): Echec | undefined {
  try {
    return refus(membre, registry.describePrompt(membre.provider, messages, opts))
  } catch {
    return erreur('modèle indisponible ou voie d’appel inconnue')
  }
}

export function modeleCouncilSansOutil(
  registry: Pick<ProviderRegistry, 'describePrompt'>,
  membre: MembreCouncil
): boolean {
  return !verifier(registry, membre, [], { model: membre.model, toolProfile: 'sans-outil' })
}

function verifierReponse(membre: MembreCouncil, res: SendResult, modeleFlux?: string): Retour {
  if (
    res.provider !== membre.provider ||
    (res.model && !modeleConforme(membre, res.model)) ||
    (modeleFlux && res.model && modeleFlux !== res.model)
  ) {
    return substitution
  }
  if (!res.systemInjected) return erreur('consignes du conseil absentes')
  if (res.executionEvidence?.length || res.artifacts?.length || res.tachesDeFondARelancer?.length) {
    return erreur('trace d’outil ou de commande refusée')
  }
  return { ok: true, texte: res.text, modele: res.model || modeleFlux }
}

/** L'arrêt libère le fil même si le modèle ignore son signal. Une réponse tardive
 * ne peut plus voter, mais sa consommation reste imputée à l'appel d'origine. */
export async function appelerCouncil(p: AppelCouncil): Promise<Retour> {
  const { membre, signal, registry } = p
  if (signal.aborted) return arret
  const messages: Message[] = [{ role: 'user', content: p.donnees }]
  const controle = new AbortController()
  const interrompu = new Promise<Echec>((resolve) => {
    controle.signal.addEventListener('abort', () => resolve(controle.signal.reason), { once: true })
  })
  const interrompre = (): void => controle.abort(arret)
  let cible = membre
  const opts: SendOptions = {
    requestId: randomUUID(),
    model: membre.model,
    ...(membre.reasoningEffort && { reasoningEffort: membre.reasoningEffort }),
    ...(membre.provider === 'agy' ? { modeleAgyExige: versionDuConseil(membre) } : {}),
    signal: controle.signal,
    toolProfile: 'sans-outil',
    system: p.systeme,
    systemBlocks: [{ name: 'council', chars: p.systeme.length }],
    onBascule: ({ vers }) => {
      // Le registre absorbe les exceptions de ce rappel. Le signal atteint aussi l'adaptateur.
      if (vers.fournisseur !== cible.provider || !modeleConforme(cible, vers.modele)) {
        controle.abort(substitution)
      }
    },
    observePrompt: (envoi) => {
      const blocage = refus(cible, envoi)
      if (blocage) controle.abort(blocage)
      controle.signal.throwIfAborted()
      if (envoi.model) cible = { ...membre, model: envoi.model }
    }
  }
  const blocage = verifier(registry, membre, messages, opts)
  if (blocage) return blocage
  if (signal.aborted) return arret
  signal.addEventListener('abort', interrompre, { once: true })
  const minuterie = setTimeout(() => controle.abort(delai), p.delaiMs ?? 120_000)

  async function envoyer(): Promise<Retour> {
    let reponse: SendResult | undefined
    let modeleFlux: string | undefined
    let panne: ProviderCallError | undefined
    let bilan: Retour
    try {
      reponse = await registry.send(membre.provider, messages, opts, (morceau) => {
        if (morceau.coupureFiltre) controle.abort(erreur('réponse coupée par le fournisseur'))
        const annonce = morceau.occupation?.model
        if (annonce) {
          if (!modeleConforme(cible, annonce) || (modeleFlux && modeleFlux !== annonce))
            controle.abort(substitution)
          modeleFlux = annonce
        }
      })
      bilan =
        opts.modeleAgyExige && reponse.model !== opts.modeleAgyExige
          ? substitution
          : verifierReponse(cible, reponse, modeleFlux)
    } catch (e) {
      if (e instanceof ProviderCallError) panne = e
      bilan =
        panne?.code === 'modele-refuse'
          ? erreur('sélection du modèle Gemini refusée ou non confirmée')
          : e instanceof Error && (e.name === 'TimeoutError' || panne?.code === 'ETIMEDOUT')
            ? delai
            : erreur('échec de l’appel au modèle')
    }
    if (controle.signal.aborted) bilan = controle.signal.reason
    const usage = reponse?.usage ?? panne?.usage
    try {
      p.cost.add({
        role: 'council',
        appel: 'council',
        appelId: opts.requestId,
        provider: reponse?.provider || membre.provider,
        model: reponse?.model ?? panne?.resolvedModel ?? modeleFlux,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheReadTokens: usage?.cacheReadTokens,
        cacheCreationTokens: usage?.cacheCreationTokens,
        cacheCreation1hTokens: usage?.cacheCreation1hTokens,
        costUsd: usage?.costUsd,
        issue: p.etape + (bilan.ok ? ' reçu' : ' — ' + bilan.motif)
      })
    } catch {
      console.warn('[council] Coût non enregistré', opts.requestId)
      return erreur('coût non enregistré')
    }
    return bilan
  }

  try {
    return await Promise.race([interrompu, envoyer()])
  } finally {
    clearTimeout(minuterie)
    signal.removeEventListener('abort', interrompre)
  }
}
