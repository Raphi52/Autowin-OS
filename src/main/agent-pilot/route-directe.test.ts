import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { signatureDEchec } from '../chat/chat-turn-messages'
import { chargerMurs } from '../runs/murs-store'
import { jouerLaRouteSansModele } from './route-directe'
import type { ExecutionDeCommande } from './commandes-du-tour'
import type { PilotEventVariant } from './evenements'

/**
 * LA CARTE D'UNE PHASE NOMMÉE AVANCE COMME CELLE D'UN TOUR ORDINAIRE.
 *
 * Un message qui commence par « /build » (tous les lots d'un plan) part droit à l'orchestration,
 * sans modèle. Ce chemin lançait le travail sans relais de progression : la carte « Orchestration »
 * restait des heures sur « Travail lancé : … », sans durée ni dernier geste, alors que le run
 * travaillait (relevé du 21/11 : un tour de 4 h 30 sans une seule ligne `action-progress` dans son
 * journal). Le tour ordinaire, lui, relaie chaque battement (`execution-des-commandes.ts`).
 */
function rejouer(
  execCommand: ExecutionDeCommande,
  { conversationId, signal }: { conversationId?: string; signal?: AbortSignal } = {}
): Promise<PilotEventVariant[]> {
  const emis: PilotEventVariant[] = []
  return jouerLaRouteSansModele({
    deuxLecturesDuTour: async () => undefined,
    fermerSurLaQuestionDesLectures: async () => undefined,
    annoncerLaLectureRetenue: () => undefined,
    tache: '/build fais X',
    emit: (e) => emis.push(e),
    signal,
    execCommand,
    drainDirectives: undefined,
    conversationId,
    deposerCompteRendu: () => undefined
  } as unknown as Parameters<typeof jouerLaRouteSansModele>[0]).then(() => emis)
}

describe('route sans modèle — battement de l’orchestration', () => {
  it('relaie chaque battement du run sur la carte qu’elle a posée', async () => {
    const emis = await rejouer(async (_nom, _args, onProgress) => {
      onProgress?.('12 s · build · Bash · dotnet build')
      onProgress?.('27 s · build · Read · Applicateur.cs')
      return { ok: true, data: { status: 'succeeded' } }
    })
    const commande = emis.find((e) => e.kind === 'command')
    expect(commande).toMatchObject({ actionId: 'route:0', name: 'orchestrate' })
    expect(emis.filter((e) => e.kind === 'action-progress')).toEqual([
      { kind: 'action-progress', actionId: 'route:0', text: '12 s · build · Bash · dotnet build' },
      { kind: 'action-progress', actionId: 'route:0', text: '27 s · build · Read · Applicateur.cs' }
    ])
    // Les battements tombent ENTRE la pose de la carte et son issue.
    const kinds = emis.map((e) => e.kind)
    expect(kinds.indexOf('command')).toBeLessThan(kinds.indexOf('action-progress'))
    expect(kinds.lastIndexOf('action-progress')).toBeLessThan(kinds.indexOf('result'))
  })
})

/**
 * Quatorze refus « Isolation bloquée » dans treize fils, et aucun au registre que lit le diagnostic :
 * seul le chemin du modèle y écrivait.
 */
describe('route sans modèle — un refus entre au registre des murs', () => {
  const REFUS =
    'Isolation bloquée : le moteur de bureaux workspace est indisponible pour ce projet.'
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'route-directe-murs-'))
    configureAutowinAppDataBase(base)
  })
  afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }))

  it('enregistre le refus du lancement, sous la signature du chemin du modèle', async () => {
    await rejouer(async () => ({ ok: false, error: REFUS }), { conversationId: 'conv-1' })
    expect(chargerMurs('conv-1')).toEqual([signatureDEchec('orchestrate', REFUS)])
  })

  it('n’enregistre ni un travail réussi, ni un arrêt demandé par l’utilisateur', async () => {
    await rejouer(async () => ({ ok: true, data: { status: 'succeeded' } }), {
      conversationId: 'conv-2'
    })
    const arret = new AbortController()
    await rejouer(
      async () => {
        arret.abort()
        return { ok: false, error: 'arrêté' }
      },
      { conversationId: 'conv-2', signal: arret.signal }
    )
    expect(chargerMurs('conv-2')).toEqual([])
  })
})
