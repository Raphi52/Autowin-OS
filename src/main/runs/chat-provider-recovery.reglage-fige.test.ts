import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendTurnEvent, type TurnJournalEvent } from './turn-journal'
import {
  listRecoverableChatProviderCallsAsync,
  recoverableChatProviderCallForTurn,
  reglagesDeReprise
} from './chat-provider-recovery'
import { appelUnique, evaluer, lireLeCode, nomDonneA } from '../app/structure-du-code.test-helpers'
import { bancTourDeChat } from '../chat/banc-tour-de-chat.test-helpers'
import { declarerUltrathinkTape } from '../chat/ultrathink-du-tour'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0' }
}))
vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: () => undefined }))
vi.mock('../activity/conv-activity', async (charger) => ({
  ...(await charger<typeof import('../activity/conv-activity')>()),
  appendConvActivity: () => undefined
}))

/**
 * UN TOUR REPRIS NE FIGE PAS LES RUNS QU'IL LANCE (2026-10-15).
 *
 * Le contrôle final de « un effort par étape » l'a trouvé : la reprise d'un tour coupé par un
 * redémarrage rejouait le modèle et l'effort DU CHAT comme réglage IMPOSÉ au tour. Ce réglage
 * descendait jusqu'à `orchestrate`, qui le prenait pour un run figé : toutes les étapes partaient à
 * l'effort du chat (`xhigh`) et la règle par étape était sautée — alors qu'il faut justement
 * redémarrer l'app pour l'activer.
 *
 * Deux réglages distincts, rejoués chacun pour ce qu'il est :
 *  - le modèle du chat (ce que le tour d'origine a répondu avec) → rejoué pour le CHAT seulement ;
 *  - le réglage imposé aux commandes (tâche planifiée avec modèle choisi, modèle du fil) → rejoué
 *    seulement s'il existait, lu dans le journal du tour.
 */
let root = ''

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

const lienProvider = (extra: Record<string, unknown> = {}): TurnJournalEvent => ({
  kind: 'provider-journal',
  provider: 'claude',
  token: 'provider-1',
  journalPath: join(root, 'provider.stdout.jsonl'),
  iteration: 0,
  attempt: 0,
  streamId: '0:0',
  requestId: 'request-1',
  ...extra
})

describe('reprise d’un tour de chat : réglage du chat ≠ réglage imposé aux runs', () => {
  it('un tour ordinaire repris rejoue le modèle du chat SANS l’imposer aux commandes', () => {
    const runtime = { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'xhigh' }
    const reglages = reglagesDeReprise({}, runtime)
    expect(reglages.bindingOverride).toBeUndefined()
    expect(reglages.runtimeBinding).toEqual({
      provider: 'claude',
      model: 'claude-opus-5-5',
      reasoningEffort: 'xhigh'
    })
  })

  it('un réglage réellement imposé au tour d’origine est rejoué tel quel', () => {
    const bindingFige = {
      provider: 'claude',
      model: 'claude-fable-5',
      reasoningEffort: 'low' as const
    }
    const reglages = reglagesDeReprise(
      { bindingFige },
      { provider: 'claude', model: 'claude-fable-5', reasoningEffort: 'low' }
    )
    expect(reglages.bindingOverride).toEqual(bindingFige)
  })

  it('un effort illisible dans le modèle du chat est retiré, pas transmis', () => {
    const reglages = reglagesDeReprise({}, { provider: 'claude', reasoningEffort: 'défaut' })
    expect(reglages.runtimeBinding).toEqual({ provider: 'claude' })
  })

  it('sans modèle du chat connu, la reprise ne fabrique aucun réglage', () => {
    expect(reglagesDeReprise({}, undefined)).toEqual({})
  })

  it('le journal du tour rend le réglage imposé qu’il a enregistré', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-reprise-fige-'))
    appendTurnEvent(
      root,
      'conv-1',
      'turn-1',
      lienProvider({
        bindingFige: { provider: 'claude', model: 'claude-fable-5', reasoningEffort: 'low' }
      })
    )
    const [appel] = await listRecoverableChatProviderCallsAsync(root)
    expect(appel?.bindingFige).toEqual({
      provider: 'claude',
      model: 'claude-fable-5',
      reasoningEffort: 'low'
    })
  })

  it('un journal sans réglage imposé n’en invente aucun (anciens journaux compris)', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-reprise-libre-'))
    appendTurnEvent(root, 'conv-1', 'turn-1', lienProvider())
    const [appel] = await listRecoverableChatProviderCallsAsync(root)
    expect(appel).toBeDefined()
    expect(appel).not.toHaveProperty('bindingFige')
  })

  it('un réglage imposé illisible refuse la reprise plutôt que de lâcher le gel (fail-closed)', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-reprise-illisible-'))
    appendTurnEvent(
      root,
      'conv-1',
      'turn-1',
      lienProvider({ bindingFige: { model: 'sans-provider' } })
    )
    expect(await listRecoverableChatProviderCallsAsync(root)).toEqual([])
  })
})

describe('câblage : la reprise et le tour passent chaque réglage à sa place', () => {
  const impose = { provider: 'claude', model: 'modele-impose', reasoningEffort: 'low' as const }
  const duChat = { provider: 'claude', model: 'modele-du-chat', reasoningEffort: 'high' as const }

  // La reprise attend un vrai processus détaché : ses deux appels sont pris dans son code et joués.
  it.each([
    ['tour ordinaire', undefined],
    ['réglage imposé', impose]
  ])('la reprise confie le choix à reglagesDeReprise (%s)', (_cas, bindingFige) => {
    const reprise = lireLeCode('src/main/ipc/chat-reprise-des-appels.ts')
    const choix = appelUnique(reprise, 'reglagesDeReprise')
    const call = { bindingFige, turnId: 'tour-1' }
    const reglages = evaluer(choix, {
      reglagesDeReprise,
      call,
      assistant: { runtime: duChat }
    })
    const rejouer = vi.fn()
    evaluer(appelUnique(reprise, 'tourCompteDesReception'), {
      tourCompteDesReception: rejouer,
      [nomDonneA(choix)]: reglages,
      call,
      fin: {}
    })
    const [, , , bindingOverride, recovery] = rejouer.mock.calls[0]!
    expect(bindingOverride).toEqual(bindingFige)
    expect(recovery).toMatchObject({ turnId: 'tour-1', runtimeBinding: duChat })
  })

  it('le tour prend le modèle du chat de la reprise, et journalise le réglage imposé', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-reprise-tour-'))
    const demande = 'ultrathink relis le bilan'
    const banc = bancTourDeChat(root, { getCatalog: () => undefined })
    /** Un tour coupé pendant l'appel, puis sa reprise ; rend [réglage imposé, modèle du tour]. */
    const couperPuisReprendre = async (fige?: typeof impose) => {
      const recus: unknown[][] = []
      const { resultat, lignes } = await banc.jouer(
        demande,
        (_emettre, args) => {
          recus.push([args[7], args[9]])
          const { kind: _genre, ...lien } = lienProvider() as Record<string, unknown>
          ;(args[11] as (lien: unknown) => void)(lien)
        },
        { impose: fige }
      )
      expect(lignes().map((ligne) => ligne.kind)).toContain('provider-journal')
      const call = recoverableChatProviderCallForTurn(root, banc.fil, resultat.turnId)
      if (!call) throw new Error('appel coupé introuvable')
      const reglages = reglagesDeReprise(call, duChat)
      // Tapé à la main, le mot monterait un tour neuf ; la reprise rejoue ce qui était parti.
      declarerUltrathinkTape(demande)
      await banc.jouer(demande, (_emettre, args) => void recus.push([args[7], args[9]]), {
        impose: reglages.bindingOverride,
        reprise: {
          turnId: resultat.turnId,
          call,
          runtimeBinding: reglages.runtimeBinding,
          providerCall: {
            iteration: 0,
            attempt: 0,
            streamId: '0:0',
            streamedPrefix: '',
            result: { text: '', provider: 'claude', systemInjected: true }
          }
        }
      })
      return { call, recus }
    }

    const libre = await couperPuisReprendre()
    expect(libre.call).not.toHaveProperty('bindingFige')
    expect(libre.recus).toEqual([
      [undefined, { provider: 'codex', model: 'modele-du-role' }],
      [undefined, duChat]
    ])

    const fige = await couperPuisReprendre(impose)
    expect(fige.call.bindingFige).toEqual(impose)
    // Le mot déclaré avant la reprise précédente n'a pas été consommé : il monte ce tour neuf.
    expect(fige.recus).toEqual([
      [impose, { ...impose, reasoningEffort: 'xhigh' }],
      [impose, impose]
    ])
  })
})
