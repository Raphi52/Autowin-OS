import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import { configureAutowinAppDataBase } from '../app/app-data'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { demarrerLesPlansEtLesTaches } from '../ipc/chat-plans-et-taches'
import type { Attachment } from '../providers/types'
import { ConversationStore } from '../store/conversations'
import { TaskStore } from '../task-manager/task-store'
import { ActiveChatTurns } from './active-chat-turns'
import { imagesJointesParChemin } from './images-jointes-par-chemin'

vi.mock('electron', () => ({
  app: { getPath: () => 'profil', getAppPath: () => 'app', isPackaged: false, on: vi.fn() }
}))
vi.mock('../app/point-entree-local', () => ({
  demarrerPointEntreeLocal: () => new Promise(() => undefined)
}))
// Leurs capacités ont leurs propres tests ; ici, elles armeraient des minuteries.
vi.mock('../orchestration/plans-de-lots-app', async (importer) => ({
  ...(await importer<typeof import('../orchestration/plans-de-lots-app')>()),
  CoordinateurDesPlans: class {}
}))
vi.mock('./relance-taches-de-fond', async (importer) => ({
  ...(await importer<typeof import('./relance-taches-de-fond')>()),
  creerRelanceurSurDisque: () => ({})
}))

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)

let dossier: string
let capture: string
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'images-jointes-'))
  capture = join(dossier, 'capture.png')
  writeFileSync(capture, PNG)
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  supprimerArbre(dossier)
})

/** Un bus dont le lanceur note ce qu'il reçoit. */
function bus(): { b: AppCommandBus; lances: unknown[][] } {
  const lances: unknown[][] = []
  const os = {
    executionWorkspace: process.cwd(),
    conversations: { get: () => undefined, list: () => [] },
    registry: { ids: () => ['claude'] },
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 })
  }
  const b = new AppCommandBus(os as never, () => undefined)
  b.conversationExiste = () => true
  b.lancerDansConversation = async (...args) => {
    lances.push(args)
    return { ok: true, turnId: 't' }
  }
  return { b, lances }
}

describe('imagesJointesParChemin', () => {
  it('rend la pièce telle que le champ de saisie la donne', () => {
    expect(imagesJointesParChemin(`${capture}\n`)).toEqual([
      {
        name: 'capture.png',
        mimeType: 'image/png',
        size: PNG.length,
        kind: 'image',
        content: PNG.toString('base64')
      }
    ])
  })

  it('absente ou vide : aucune image', () => {
    expect([undefined, null, '', ' \n '].map(imagesJointesParChemin)).toEqual([[], [], [], []])
  })

  it('refuse un chemin relatif, un autre fichier, une fausse image et un fichier absent', () => {
    const fausse = join(dossier, 'fausse.png')
    writeFileSync(fausse, 'du texte, pas une image')
    expect(() => imagesJointesParChemin('capture.png')).toThrow(/absolu/)
    expect(() => imagesJointesParChemin(join(dossier, 'notes.txt'))).toThrow(/png, jpg ou webp/)
    expect(() => imagesJointesParChemin(fausse)).toThrow(/pas celui d’une image/)
    expect(() => imagesJointesParChemin(join(dossier, 'absente.png'))).toThrow(/introuvable/)
  })
})

describe('chat_send avec images', () => {
  it('joint l’image au tour lancé et dit combien sont parties', async () => {
    const { b, lances } = bus()
    const r = await b.exec('chat_send', {
      message: 'regarde',
      conversationId: 'conv-1',
      images: capture
    })
    expect(r).toMatchObject({ ok: true, data: { envoye: true, imagesJointes: 1 } })
    expect(lances).toHaveLength(1)
    expect(lances[0][3]).toMatchObject([{ name: 'capture.png', kind: 'image' }])
  })

  it('image refusée, ou aucun fil visé : rien ne part', async () => {
    const { b, lances } = bus()
    const absente = await b.exec('chat_send', {
      message: 'x',
      conversationId: 'conv-1',
      images: join(dossier, 'absente.png')
    })
    const sansFil = await b.exec('chat_send', { message: 'x', images: capture })
    expect([absente.ok, sansFil.ok]).toEqual([false, false])
    expect(String(sansFil.error)).toContain('conversationId')
    expect(lances).toEqual([])
  })

  it('le lanceur de l’app remet l’image au tour, et n’invente aucune pièce sans elle', async () => {
    configureAutowinAppDataBase(dossier)
    const activeChatTurns = new ActiveChatTurns()
    activeChatTurns.departs.brancher(join(dossier, 'departs'))
    const bus = { catalog: () => [] } as unknown as AppCommandBus
    const runPilotChat = vi.fn(async (..._tour: unknown[]) => ({ ok: true, turnId: 'tour' }))
    demarrerLesPlansEtLesTaches(
      {
        activeChatTurns,
        appDataRoot: dossier,
        broadcast: vi.fn(),
        bus,
        dossierDuTour: () => dossier,
        scheduledTasks: new TaskStore(),
        os: {
          executionWorkspace: dossier,
          conversations: new ConversationStore(() => 1),
          setOutilsDuLot: vi.fn(),
          executionSupervisor: { runOutsideCurrent: (faire: () => unknown) => faire() }
        }
      } as never,
      {
        reglageCopieParFil: () => join(dossier, 'copie-par-fil.json'),
        runPilotChat,
        suiviDesPlans: {},
        relanceTachesDeFond: {},
        reparationDuRefus: {},
        annoncerDansLeFil: vi.fn()
      } as never
    )
    const images: Attachment[] = imagesJointesParChemin(capture)
    await bus.lancerDansConversation!('fil', 'Regarde', undefined, images)
    await bus.lancerDansConversation!('fil', 'Continue')
    expect(runPilotChat.mock.calls.map((tour) => tour[1])).toEqual([
      [{ role: 'user', content: 'Regarde', attachments: images }],
      [{ role: 'user', content: 'Continue' }]
    ])
  })
})
