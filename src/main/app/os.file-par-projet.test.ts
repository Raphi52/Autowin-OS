import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureAutowinAppDataBase, ensureAutowinAppData } from './app-data'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/*
 * UNE INTÉGRATION À LA FOIS PAR PROJET. La file était unique : un petit travail d'un projet attendait les
 * contrôles d'un autre (13 intégrations sur 44 en trois jours, un quart d'heure en médiane). Seule la
 * publication elle-même est remplacée ici : le test dit quand elle commence et la termine lui-même.
 */
const enCours = vi.hoisted(() => new Map<string, () => void>())
const commencees = vi.hoisted(() => [] as string[])
vi.mock('../chat/chat-turn-publication', async (original) => ({
  ...(await original<typeof import('../chat/chat-turn-publication')>()),
  publierTourDeChat: ({ turnId }: { turnId: string }) => {
    commencees.push(turnId)
    return new Promise<undefined>((suite) => enCours.set(turnId, () => suite(undefined)))
  }
}))
vi.mock('../activity/conversation-file-trace-spool', async (original) => ({
  ...(await original<typeof import('../activity/conversation-file-trace-spool')>()),
  readRecentConversationFileTraces: async () => []
}))
const { AutowinOS } = await import('./os')
const { entreesParProjet, FileParCle } = await import('../git/file-par-projet')

let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'file-par-projet-'))
  for (const nom of ['autowin', 'jeu']) mkdirSync(join(racine, nom, '.git'), { recursive: true })
  enCours.clear()
  commencees.length = 0
})
afterEach(() => supprimerArbre(racine))

function ouvrir(): (fil: string, tour: string, projet: string) => Promise<unknown> {
  const os = Object.assign(Object.create(AutowinOS.prototype), {
    autoClose: true,
    gitApresFil: true,
    chatTurnPublications: new FileParCle(),
    conversations: { get: () => ({ messages: [{ role: 'user', content: 'Corrige' }] }) }
  }) as InstanceType<typeof AutowinOS>
  return (fil, tour, projet) =>
    os.publishChatTurn({
      conversationId: fil,
      turnId: tour,
      request: 'Corrige',
      debut: { startedAt: 0, repo: join(racine, projet), dirty: [] }
    })
}
const unTour = (): Promise<void> => new Promise((suite) => setTimeout(suite, 10))

describe('la file des intégrations', () => {
  it('un autre projet n’attend pas ; le même projet attend son tour', async () => {
    const publier = ouvrir()
    void publier('conv-1', 'long', 'autowin')
    const petit = publier('conv-2', 'petit', 'jeu')
    void publier('conv-3', 'suivant', 'autowin')
    await attendreQue(() => commencees.length === 2)
    await unTour()
    expect(commencees).toEqual(['long', 'petit'])
    enCours.get('petit')?.()
    await petit
    expect(commencees).not.toContain('suivant')
    enCours.get('long')?.()
    await attendreQue(() => commencees.length === 3)
    expect(commencees).toEqual(['long', 'petit', 'suivant'])
  })

  it('les tours d’un même fil gardent leur ordre, même d’un projet à l’autre', async () => {
    const publier = ouvrir()
    void publier('conv-1', 'premier', 'autowin')
    void publier('conv-1', 'second', 'jeu')
    await attendreQue(() => commencees.length === 1)
    await unTour()
    expect(commencees).toEqual(['premier'])
    enCours.get('premier')?.()
    await attendreQue(() => commencees.length === 2)
    expect(commencees).toEqual(['premier', 'second'])
  })
})

it('le contrôle des groupes est branché avec un journal dans les données de l’app', () => {
  configureAutowinAppDataBase(racine)
  const brancher = vi.spyOn(entreesParProjet, 'brancherLeControle').mockReturnValue(undefined)
  const controler = vi.fn()
  const os = Object.create(AutowinOS.prototype) as InstanceType<typeof AutowinOS>
  os.brancherLeControleDeFusion(controler)
  // Hors du dépôt et relu au démarrage suivant : c'est la trace d'un groupe coupé par une fermeture.
  expect(brancher).toHaveBeenCalledExactlyOnceWith({
    controler,
    journal: join(ensureAutowinAppData(), 'entrees-groupees')
  })
  brancher.mockRestore()
  configureAutowinAppDataBase(undefined)
})
