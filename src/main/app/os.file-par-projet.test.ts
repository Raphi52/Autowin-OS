import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureAutowinAppDataBase, ensureAutowinAppData } from './app-data'
import { dossierDeCopieDeTache, racineDesCopiesDeTaches } from '../copies/chemins-de-copies'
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
    conversations: { get: () => ({ messages: [{ role: 'user', content: 'Corrige' }] }) },
    tourLaisseDuTravail: async () => true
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

  it('un fil dont la copie n’a rien à faire entrer n’attend pas les contrôles des autres', async () => {
    const depot = join(racine, 'autowin')
    const copie = (nom: string): string => join(racine, 'copies', nom)
    const os = Object.assign(Object.create(AutowinOS.prototype), {
      autoClose: true,
      gitApresFil: true,
      chatTurnPublications: new FileParCle(),
      conversations: {
        get: (fil: string) => ({
          messages: [{ role: 'user', content: 'Corrige' }],
          copieDuFil: { depot, chemin: copie(fil) }
        })
      },
      tourLaisseDuTravail: async (tour: { conversationId: string }) =>
        tour.conversationId !== 'conv-vide'
    }) as InstanceType<typeof AutowinOS>
    const publier = (fil: string, tour: string): Promise<unknown> =>
      os.publishChatTurn({
        conversationId: fil,
        turnId: tour,
        request: 'Corrige',
        debut: { startedAt: 0, repo: copie(fil), dirty: [] }
      })
    void publier('conv-1', 'long')
    await attendreQue(() => commencees.length === 1)
    void publier('conv-2', 'suivant')
    void publier('conv-vide', 'vide')
    await attendreQue(() => commencees.length === 2)
    await unTour()
    expect(commencees).toEqual(['long', 'vide'])
    enCours.get('long')?.()
    await attendreQue(() => commencees.length === 3)
    expect(commencees).toEqual(['long', 'vide', 'suivant'])
  })

  it('un fil sans copie n’attend que si l’un de ses tours a laissé un fichier à envoyer', async () => {
    const os = Object.assign(Object.create(AutowinOS.prototype), {
      autoClose: true,
      gitApresFil: true,
      chatTurnPublications: new FileParCle(),
      conversations: { get: () => ({ messages: [{ role: 'user', content: 'Corrige' }] }) },
      // « conv-ancien » : ce tour n'a rien laissé, un tour précédent si.
      tourLaisseDuTravail: async (tour: { conversationId: string; turnId?: string }) =>
        tour.conversationId === 'conv-1' ||
        (tour.conversationId === 'conv-ancien' && tour.turnId === undefined)
    }) as InstanceType<typeof AutowinOS>
    const publier = (fil: string, tour: string): Promise<unknown> =>
      os.publishChatTurn({
        conversationId: fil,
        turnId: tour,
        request: 'Corrige',
        debut: { startedAt: 0, repo: join(racine, 'jeu'), dirty: [] }
      })
    void publier('conv-1', 'long')
    await attendreQue(() => commencees.length === 1)
    void publier('conv-ancien', 'ancien')
    void publier('conv-vide', 'vide')
    await attendreQue(() => commencees.length === 2)
    await unTour()
    expect(commencees).toEqual(['long', 'vide'])
    enCours.get('long')?.()
    await attendreQue(() => commencees.length === 3)
    expect(commencees).toEqual(['long', 'vide', 'ancien'])
  })

  it.each([
    ['vide', ['ailleurs', 'jeu']],
    ['pleine', ['ailleurs']]
  ])(
    'un envoi dans un autre projet ne retient celui de sa copie que si elle porte du travail : %s',
    async (copieQuittee, attendus) => {
      const os = Object.assign(Object.create(AutowinOS.prototype), {
        autoClose: true,
        gitApresFil: true,
        chatTurnPublications: new FileParCle(),
        conversations: {
          get: (fil: string) => ({
            messages: [{ role: 'user', content: 'Corrige' }],
            ...(fil === 'conv-1'
              ? { copieDuFil: { depot: join(racine, 'jeu'), chemin: join(racine, 'copies', fil) } }
              : {})
          })
        },
        tourLaisseDuTravail: async () => true,
        copieLaisseDuTravail: async () => copieQuittee === 'pleine'
      }) as InstanceType<typeof AutowinOS>
      const publier = (fil: string, tour: string, projet: string): Promise<unknown> =>
        os.publishChatTurn({
          conversationId: fil,
          turnId: tour,
          request: 'Corrige',
          debut: { startedAt: 0, repo: join(racine, projet), dirty: [] }
        })
      void publier('conv-1', 'ailleurs', 'autowin')
      await attendreQue(() => commencees.length === 1)
      void publier('conv-2', 'jeu', 'jeu')
      await unTour()
      await unTour()
      expect(commencees).toEqual(attendus)
    }
  )

  it.each([
    { copies: 'de la racine unique', unique: true, ensemble: ['long', 'lot-1', 'lot-2'] },
    { copies: 'd’une ancienne racine', unique: false, ensemble: ['long', 'lot-1'] }
  ])('deux lots dans leur copie $copies : en cours ensemble $ensemble', async (cas) => {
    const depot = join(racine, 'jeu')
    configureAutowinAppDataBase(racine)
    const copies = cas.unique
      ? racineDesCopiesDeTaches(ensureAutowinAppData())
      : join(racine, 'copies')
    const copie = (fil: string): string => dossierDeCopieDeTache(copies, fil)!
    entreesParProjet.brancherLesLots({
      estUnLot: (fil) => fil.startsWith('conv-lot'),
      enCours: () => true
    })
    try {
      const os = Object.assign(Object.create(AutowinOS.prototype), {
        autoClose: true,
        gitApresFil: true,
        chatTurnPublications: new FileParCle(),
        conversations: {
          get: (fil: string) => ({
            messages: [{ role: 'user', content: 'Corrige' }],
            copieDuFil: { depot, chemin: copie(fil) }
          })
        },
        tourLaisseDuTravail: async () => true
      }) as InstanceType<typeof AutowinOS>
      const publier = (fil: string, tour: string): Promise<unknown> =>
        os.publishChatTurn({
          conversationId: fil,
          turnId: tour,
          request: 'Corrige',
          debut: { startedAt: 0, repo: copie(fil), dirty: [] }
        })
      void publier('conv-1', 'long')
      await attendreQue(() => commencees.length === 1)
      void publier('conv-lot-1', 'lot-1')
      await attendreQue(() => commencees.includes('lot-1'))
      void publier('conv-lot-2', 'lot-2')
      if (cas.unique) await attendreQue(() => commencees.includes('lot-2'))
      else for (let n = 0; n < 20; n++) await unTour()
      expect(commencees).toEqual(cas.ensemble)
      enCours.get('lot-1')?.()
      await attendreQue(() => commencees.length === 3)
      expect(commencees).toEqual(['long', 'lot-1', 'lot-2'])
    } finally {
      entreesParProjet.brancherLesLots(undefined)
      configureAutowinAppDataBase(undefined)
    }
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
