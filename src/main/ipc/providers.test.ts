import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { autowinAppDataRoot, configureAutowinAppDataBase } from '../app/app-data'
import type { AutowinOS } from '../app/os'
import { fastAutorise, type ImportedModel } from '../modeles/models'
import { ClaudeCliAdapter } from '../providers/claude'
import {
  configureClaudeActiveAccountId,
  configureClaudeCompteDuFil
} from '../providers/claude-accounts'
import { EXCLUSIONS_COFFRE } from '../providers/cles-du-coffre'
import { CodexAdapter, compteFastCodex } from '../providers/codex'
import {
  confirmerFastResponses,
  droitFast,
  quandDroitsFastChangent,
  releverDroitsFast,
  restreindreFastResponses
} from '../providers/fast-mode'
import { ProviderStateStore } from '../providers/provider-state-store'
import { ProviderRegistry } from '../providers/registry'
import type { Message, ProviderAdapter, SendOptions } from '../providers/types'
import { registerProvidersIpc } from './providers'

const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: canaux.set.bind(canaux) } }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))

const origine = {
  senderFrame: { url: pathToFileURL(join(__dirname, '../renderer/index.html')).href }
}
const canal = 'os:providerFastMode:set'
const astre = 'gpt-6.3-astra'
const opus = 'claude-opus-5'
const messages: Message[] = [{ role: 'user', content: 'essai local' }]
const execution = { cwd: '.', sandbox: 'read-only' } as const

function modele(provider: string, model: string): ImportedModel {
  return {
    provider,
    model,
    id: `${provider}/${model}`,
    label: model,
    reasoningEfforts: ['high'],
    defaultReasoningEffort: 'high',
    fastCompatible: true,
    get supportsFast() {
      return fastAutorise(provider, model)
    }
  }
}

describe('Préférence Fast — canaux, droits du compte et registre réel', () => {
  let dossier: string
  let fichier: string
  let store: ProviderStateStore
  let registre: ProviderRegistry
  let catalogue: ImportedModel[] | undefined
  const broadcast = vi.fn()
  const envoyer = vi.fn<(id: string, opts: SendOptions) => void>()

  function fournisseur(id: string): ProviderAdapter {
    return {
      id,
      supportsExecution: true,
      auth: async () => true,
      describePrompt(messages, opts, model) {
        return {
          provider: id,
          model,
          messages,
          transport: 'simulé',
          limitation: 'hors ligne',
          options: { fastModeRequested: opts.fastMode === true }
        }
      },
      async *send(_messages, opts = {}) {
        envoyer(id, opts)
        yield { delta: 'ok' }
        return { provider: id, text: 'ok', systemInjected: false }
      }
    }
  }

  function demarrer(): void {
    store = new ProviderStateStore(fichier)
    registre = new ProviderRegistry().register(fournisseur('codex')).register(fournisseur('claude'))
    const os = {
      registry: registre,
      roles: { getCatalog: () => catalogue },
      executionSupervisor: {
        run: (_devis: unknown, _signal: unknown, appel: () => unknown) => appel()
      }
    } as unknown as AutowinOS
    canaux.clear()
    registerProvidersIpc({ os, providerStateStore: store, broadcast })
    expect(canaux.has(canal)).toBe(true)
  }

  function regler(provider: unknown, fast: unknown): unknown {
    return canaux.get(canal)!(origine, provider, fast)
  }

  async function verifier(
    provider: string,
    opts: SendOptions,
    attendu: boolean,
    cible = opts.model
  ): Promise<void> {
    const description = registre.describePrompt(provider, messages, opts)
    expect(description.options.fastModeRequested).toBe(attendu)
    expect(description.model).toBe(cible)
    await registre.send(provider, messages, opts)
    const [destinataire, recu] = envoyer.mock.calls.at(-1)!
    expect(destinataire).toBe(provider)
    expect(recu.fastMode === true).toBe(attendu)
    expect(recu.model).toBe(cible)
    expect(recu.reasoningEffort).toBe(opts.reasoningEffort)
  }

  beforeEach(() => {
    dossier = mkdtempSync(join(tmpdir(), 'autowin-ipc-fast-'))
    fichier = join(dossier, 'provider-state.json')
    configureAutowinAppDataBase(dossier)
    vi.stubEnv('CODEX_HOME', dossier)
    writeFileSync(join(dossier, 'auth.json'), '{}')
    for (const nom of [...EXCLUSIONS_COFFRE.codex, ...EXCLUSIONS_COFFRE.claude])
      vi.stubEnv(nom, undefined)
    for (const suffixe of [
      'DISABLE_FAST_MODE',
      'SKIP_FAST_MODE_ORG_CHECK',
      'SKIP_FAST_MODE_NETWORK_ERRORS',
      'USE_VERTEX',
      'USE_BEDROCK',
      'USE_FOUNDRY',
      'USE_ANTHROPIC_AWS',
      'USE_ANTHROPIC_GOOGLE_CLOUD',
      'USE_MANTLE'
    ]) {
      vi.stubEnv(`CLAUDE_CODE_${suffixe}`, undefined)
    }
    configureClaudeActiveAccountId(() => 'actif')
    releverDroitsFast('claude-print', 'actif', [opus])
    releverDroitsFast('codex-exec', compteFastCodex('codex-exec'), [astre])
    catalogue = [modele('codex', astre), modele('claude', opus)]
    demarrer()
  })

  afterEach(() => {
    quandDroitsFastChangent(undefined)
    configureClaudeActiveAccountId(() => undefined)
    configureClaudeCompteDuFil(() => undefined)
    configureAutowinAppDataBase(undefined)
    for (const voie of ['claude-print', 'codex-exec', 'codex-responses'] as const) {
      releverDroitsFast(voie, undefined, [])
    }
    vi.unstubAllEnvs()
    broadcast.mockReset()
    envoyer.mockReset()
    rmSync(dossier, { recursive: true, force: true })
  })

  it('refuse une autre origine, un fournisseur inconnu et toute conversion implicite avant écriture', () => {
    regler('codex', true)
    const avant = readFileSync(fichier, 'utf8')
    const externe = { senderFrame: { url: 'https://externe.invalid/' } }
    expect(() => canaux.get(canal)!(externe, 'codex', false)).toThrow(/origine/i)
    expect(() => canaux.get(canal)!({}, null, null)).toThrow(/frame/i)
    for (const id of ['inconnu', 'constructor', 'codex ', 'CODEX', '', null, 2]) {
      expect(() => regler(id, false)).toThrow(/provider/i)
    }
    for (const valeur of [0, 1, 'true', 'false', {}, [], null, undefined]) {
      expect(() => regler('codex', valeur)).toThrow(/bool/i)
    }
    expect(readFileSync(fichier, 'utf8')).toBe(avant)
  })

  it('applique Standard → Fast → Standard au chat et aux agents, y compris après relance', async () => {
    const chat = { model: astre, reasoningEffort: 'high' }
    const agent = { ...chat, execution }
    await verifier('codex', chat, false)
    await verifier('codex', agent, false)
    const etat = store.get('codex')
    expect(regler('codex', true)).toEqual({ ...etat, fastMode: true })
    await verifier('codex', chat, true)
    await verifier('codex', agent, true)
    await verifier('claude', { model: opus }, false)
    regler('codex', false)
    await verifier('codex', chat, false)
    await verifier('codex', agent, false)
    regler('codex', true)
    demarrer()
    expect(await canaux.get('os:providerStatus')!(origine)).toContainEqual(
      expect.objectContaining({ provider: 'codex', status: 'authenticated', fastMode: true })
    )
    await verifier('codex', agent, true)
    regler('claude', true)
    regler('codex', false)
    await verifier('codex', chat, false)
    await verifier('codex', agent, false)
    await verifier('claude', { model: opus }, true)
  })

  it('respecte une perte de connexion après le choix sans modifier le statut à l’écriture', async () => {
    regler('codex', true)
    const expire = store.recordProbe('codex', 'expired', 1000)
    expect(() => regler('codex', true)).toThrow(/Fast/)
    expect(store.get('codex')).toEqual(expire)
    await verifier('codex', { model: astre }, false)
    store.recordProbe('codex', 'absent', 2000)
    expect(regler('codex', false)).toEqual({
      mode: 'active',
      fastMode: false,
      lastProbe: { status: 'absent', checkedAt: 2000 }
    })
  })

  it('vérifie la cible courante des alias, sans déduire Fast du seul fournisseur', async () => {
    await verifier('codex', { model: 'codex/flagship' }, false, astre)
    regler('codex', true)
    await verifier('codex', { model: 'codex/flagship' }, true, astre)
    await verifier('codex', { model: 'codex/' + astre }, true, astre)
    await verifier('codex', { model: 'claude/opus-latest' }, false)
    await verifier('codex', { model: 'inconnu' }, false)
    await verifier('codex', {}, false)
    catalogue = [{ ...modele('codex', 'autre'), priority: 1 }, ...catalogue!]
    await verifier('codex', { model: 'flagship', execution }, false, 'autre')
    await verifier('codex', { model: astre }, true)
    catalogue = [{ ...modele('codex', astre), fastCompatible: false, supportsFast: false }]
    await verifier('codex', { model: astre }, false)
    expect(() => regler('codex', true)).toThrow(/Fast/)
    catalogue = undefined
    await verifier('codex', { model: astre }, false)
    expect(() => regler('codex', true)).toThrow(/Fast/)
    expect(regler('codex', false)).toMatchObject({ fastMode: false })
  })

  it('ne prête les droits ni à un autre compte ni à une autre voie', async () => {
    regler('codex', true)
    mkdirSync(autowinAppDataRoot())
    writeFileSync(join(autowinAppDataRoot(), 'auth.json'), '{}')
    await verifier('codex', { model: astre }, false)
    await verifier('codex', { model: astre, execution }, true)
    expect(() => regler('codex', true)).toThrow(/Fast/)
    releverDroitsFast('codex-responses', compteFastCodex('codex-responses'), [astre])
    await verifier('codex', { model: astre }, true)
    vi.stubEnv('CODEX_HOME', join(dossier, 'autre'))
    await verifier('codex', { model: astre, execution }, false)
    regler('claude', true)
    configureClaudeCompteDuFil(() => ({ id: 'autre', nom: 'Autre', env: {} }))
    await verifier('claude', { model: opus, conversationId: 'fil' }, false)
    await verifier(
      'claude',
      { model: opus, execution: { ...execution, agentEnv: { AUTOWIN_CONVERSATION_ID: 'fil' } } },
      false
    )
    await verifier('claude', { model: opus }, true)
  })

  it('fait décrire aux adaptateurs réels la même cible pour les alias et les identifiants exacts', () => {
    registre
      .register(new CodexAdapter({ loadTokensFn: () => null }))
      .register(new ClaudeCliAdapter())
    for (const [provider, alias, model] of [
      ['codex', 'codex/flagship', astre],
      ['claude', 'claude/opus-latest', opus]
    ]) {
      regler(provider, true)
      const options = Object.freeze({ model: alias, reasoningEffort: 'high' })
      const direct = registre.describePrompt(provider, messages, { ...options, model })
      expect(direct.options.fastModeRequested).toBe(true)
      expect(registre.describePrompt(provider, messages, options)).toEqual(direct)
      expect(options.model).toBe(alias)
    }
  })

  it('actualise les deux écrans à la perte et au retour du droit, même sans nouveau catalogue', () => {
    const compte = 'profil-factice'
    broadcast.mockClear()
    confirmerFastResponses(compte, astre)
    expect(broadcast).toHaveBeenLastCalledWith({ type: 'refresh', scope: 'roles' })
    confirmerFastResponses(compte, astre)
    expect(broadcast).toHaveBeenCalledTimes(1)
    restreindreFastResponses([])
    expect(broadcast).toHaveBeenCalledTimes(2)
    confirmerFastResponses(compte, astre)
    expect(broadcast).toHaveBeenCalledTimes(3)
    releverDroitsFast('claude-print', undefined, [])
    expect(broadcast).toHaveBeenCalledTimes(4)
    releverDroitsFast('claude-print', 'actif', [opus])
    expect(broadcast).toHaveBeenCalledTimes(5)
  })

  it('refuse le cache seul et une ancienne annonce de droit, même avec la préférence', async () => {
    regler('codex', true)
    catalogue = [{ ...modele('codex', astre) }]
    releverDroitsFast('codex-exec', undefined, [])
    expect(() => regler('codex', true)).toThrow(/Fast/)
    await verifier('codex', { model: astre }, false)
    catalogue = [{ ...modele('codex', astre), supportsFast: undefined }]
    expect(() => regler('codex', true)).toThrow(/Fast/)
    await verifier('codex', { model: astre, execution }, false)
    expect(() => regler('agy', true)).toThrow(/Fast/)
    expect(store.get('codex').fastMode).toBe(true)
  })

  it('conserve la veille et exclut le bouton Tester de Fast', async () => {
    store.setMode('codex', 'standby')
    expect(regler('codex', true)).toEqual({ mode: 'standby', fastMode: true })
    expect(await canaux.get('os:providerTest')!(origine, 'codex')).toMatchObject({
      status: 'standby'
    })
    expect(envoyer).not.toHaveBeenCalled()
    await verifier('codex', { model: astre }, false)
    store.setMode('codex', 'active')
    const sonde = vi.spyOn(registre, 'send')
    expect(await canaux.get('os:providerTest')!(origine, 'codex')).toMatchObject({
      status: 'authenticated'
    })
    expect(sonde.mock.calls[0][2]?.fastMode).toBe(false)
    expect(envoyer.mock.calls.at(-1)![1].fastMode).toBeUndefined()
    await verifier('codex', { model: astre }, true)
  })

  it('signale le refus même sur succès, garde le choix et attend un nouveau droit', async () => {
    regler('claude', true)
    broadcast.mockClear()
    const signaler = vi.fn()
    envoyer.mockImplementationOnce((_, opts) => {
      droitFast('claude-print', 'actif', opus)!.refuser(opts, 'model_not_allowed')
    })
    await verifier('claude', { model: opus, onFastModeDenied: signaler }, true)
    expect(signaler).toHaveBeenCalledWith({
      transport: 'claude-print',
      model: opus,
      reason: 'model_not_allowed'
    })
    expect(broadcast).toHaveBeenCalledWith({
      type: 'toast',
      text: expect.stringMatching(/Fast.*claude-opus-5/)
    })
    expect(broadcast).toHaveBeenCalledWith({ type: 'refresh', scope: 'roles' })
    expect(store.get('claude').fastMode).toBe(true)
    await verifier('claude', { model: opus }, false)
    expect(() => regler('claude', true)).toThrow(/Fast/)
    releverDroitsFast('claude-print', 'actif', [opus])
    await verifier('claude', { model: opus, execution }, true)
  })
})
