import { describe, expect, it, vi } from 'vitest'
import { bancDuTour } from './banc-du-tour-de-chat.test-helpers'
import { FRONTIERE_DEMANDE_RECUE, FRONTIERE_GESTE_AGENT } from '../../shared/trace-tour-chat'
import { AgentPilot, type PilotEvent } from '../agent-pilot/agent-pilot'
import type { DirectChatRecovery } from './run-pilot-chat'

/**
 * CÂBLAGE — le tour de chat écrit dans la trace ce que l'arbre du panneau Détails doit montrer. Les
 * événements eux-mêmes sont testés dans `activity/chat-turn-trace.test.ts` ; ici, le vrai tour est
 * joué et on vérifie qu'ils sont bien ÉMIS, au bon moment :
 *  - la demande reçue AVANT le premier appel au modèle (sinon l'arbre montrait le tour précédent),
 *    jamais pour une reprise (son tour l'a déjà, et l'identifiant fixe ferait échouer l'écriture) ;
 *  - un geste fini de l'agent à chaque ligne d'état « X terminé - N s » ;
 *  - les deux en best-effort : une écriture d'observabilité ne casse jamais un tour.
 */
const DEMANDE = 'Range la facture'
const FIN: PilotEvent = { kind: 'done', text: 'Fini.' }
const terminee = (retour: string): PilotEvent => ({
  kind: 'provider-status',
  text: 'Bash terminé - 3 s',
  detail: { envoye: 'npm test', retour }
})

function tracesDe(banc: ReturnType<typeof bancDuTour>, frontiere: string) {
  return banc.traces.filter((t) => t.observation?.boundary === frontiere)
}

describe('run-pilot-chat écrit la demande reçue et les gestes de l’agent', () => {
  it('écrit la demande reçue avant que le modèle ne soit appelé', async () => {
    const banc = bancDuTour()
    let vuesParLeModele = -1
    banc.chat.mockImplementationOnce(async (...appel) => {
      vuesParLeModele = tracesDe(banc, FRONTIERE_DEMANDE_RECUE).length
      ;(appel[1] as (e: PilotEvent) => void)(FIN)
    })
    await banc.lancer(undefined, [{ role: 'user', content: DEMANDE }], banc.fil)
    expect(vuesParLeModele).toBe(1)
    const demandes = tracesDe(banc, FRONTIERE_DEMANDE_RECUE)
    expect(demandes).toHaveLength(1)
    expect(JSON.stringify(demandes[0].payloads)).toContain(DEMANDE)
  })

  it('ni une reprise ni une suite de tour ne réécrivent la demande', async () => {
    const reprise = bancDuTour()
    const recovery = {
      turnId: 'tour-coupe',
      call: { provider: 'claude', token: 'appel' },
      providerCall: {
        iteration: 0,
        attempt: 1,
        streamId: '0:0',
        streamedPrefix: '',
        result: { text: '' }
      }
    } as unknown as DirectChatRecovery
    const { conversations, fil } = reprise
    conversations.beginTurn(
      fil,
      { content: DEMANDE },
      { turnId: 'tour-coupe', runtime: { provider: 'claude' } }
    )
    const messages = [{ role: 'user' as const, content: DEMANDE }]
    expect(await reprise.lancer(undefined, messages, fil, undefined, recovery)).toMatchObject({
      ok: true
    })
    expect(tracesDe(reprise, FRONTIERE_DEMANDE_RECUE)).toEqual([])

    const suite = bancDuTour()
    await suite.jouer(DEMANDE)
    suite.traces.length = 0
    const appel = [undefined, messages, suite.fil] as const
    expect(
      await suite.lancer(...appel, undefined, undefined, undefined, undefined, true)
    ).toMatchObject({ ok: true })
    expect(suite.chat).toHaveBeenCalledTimes(2)
    expect(tracesDe(suite, FRONTIERE_DEMANDE_RECUE)).toEqual([])
  })

  it('écrit un geste pour chaque ligne d’état de fin, avec son détail et un identifiant unique', async () => {
    const banc = bancDuTour()
    await banc.jouer(DEMANDE, [
      { kind: 'provider-status', text: 'Bash · npm test' },
      terminee('12 verts'),
      terminee('12 verts, encore'),
      FIN
    ])
    const gestes = tracesDe(banc, FRONTIERE_GESTE_AGENT)
    expect(gestes).toHaveLength(2)
    expect(new Set(gestes.map((g) => g.id)).size).toBe(2)
    expect(gestes[0]).toMatchObject({ recipient: { label: 'Bash' }, metrics: { durationMs: 3000 } })
    expect(JSON.stringify(gestes[0].payloads)).toContain('npm test')
    expect(JSON.stringify(gestes[1].payloads)).toContain('12 verts, encore')
  })

  it('une trace qui refuse d’écrire ne casse pas le tour', async () => {
    const alerte = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const banc = bancDuTour()
    const refuser = (evenement: { observation?: { boundary: string } }): void => {
      const frontiere = evenement.observation?.boundary
      if (frontiere === FRONTIERE_DEMANDE_RECUE || frontiere === FRONTIERE_GESTE_AGENT)
        throw new Error('disque plein')
    }
    banc.append.mockImplementation(refuser)
    const resultat = await banc.jouer(DEMANDE, [terminee('12 verts'), FIN])
    expect(resultat).toMatchObject({ ok: true, text: 'Fini.' })
    expect(alerte.mock.calls.filter((a) => String(a[1]).includes('disque plein'))).toHaveLength(2)
    alerte.mockRestore()
  })

  it('le pilote relaie le détail que l’adaptateur joint à la ligne de fin', async () => {
    const detail = { envoye: 'npm test', retour: '12 verts' }
    const recus: PilotEvent[] = []
    const registry = {
      send: async (
        _fournisseur: string,
        _messages: unknown,
        _options: unknown,
        surMorceau: (morceau: object) => void
      ) => {
        surMorceau({ delta: '', status: 'Read terminé - 1 s' })
        surMorceau({ delta: '', status: 'Bash terminé - 3 s', statusDetail: detail })
        return { text: 'Fini.', provider: 'claude' }
      },
      describePrompt: () => ({ provider: 'claude', messages: [], transport: 'test', options: {} })
    }
    const roles = { getBinding: () => ({ provider: 'claude', model: 'modele-test' }) }
    const bus = { catalog: () => [], snapshotForPrompt: async () => ({}), exec: vi.fn() }
    await new AgentPilot(registry as never, roles as never, bus as never).chat(
      [{ role: 'user', content: 'bonjour' }],
      (e) => void recus.push(e),
      undefined,
      1
    )
    const lignes = recus.filter((e) => e.kind === 'provider-status')
    expect(lignes.map((e) => [e.text, e.detail])).toEqual([
      ['Read terminé - 1 s', undefined],
      ['Bash terminé - 3 s', detail]
    ])
  })

  it('ne pousse pas la sortie entière des outils dans le flux en direct', async () => {
    const banc = bancDuTour()
    await banc.jouer(DEMANDE, [terminee('sortie entière'), FIN])
    expect(banc.diffuses().map((e) => e.text)).toContain('Bash terminé - 3 s')
    expect(JSON.stringify(banc.diffuses())).not.toContain('sortie entière')
  })
})
