import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntegrationEnCours } from '../../shared/integration-en-cours'

/**
 * LE CANAL `update:apply`, joué pour de vrai : seuls git, Electron et la relance sont remplacés.
 * Il fermait l'app pendant qu'un travail fini entrait dans son projet, sans la question de « Quitter ».
 */
const { canaux, verifierGit, appliquerGit, redemarrer, recharger } = vi.hoisted(() => ({
  canaux: new Map<string, (...args: unknown[]) => unknown>(),
  verifierGit: vi.fn(async (_dossier: string) => ({ available: false, behind: 0 })),
  appliquerGit: vi.fn(),
  redemarrer: vi.fn(),
  recharger: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '', getAppPath: () => '', isPackaged: false, on: vi.fn() },
  ipcMain: {
    handle: (canal: string, traiter: (...args: unknown[]) => unknown) => canaux.set(canal, traiter)
  },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { reloadIgnoringCache: recharger } }]
  },
  nativeTheme: {}
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))
vi.mock('../app/app-restart', () => ({ restartApplication: redemarrer }))
vi.mock('../app/journal-arrets', () => ({ annoncerFermeture: vi.fn() }))
vi.mock('../git/git-update', () => ({
  applyUpdate: appliquerGit,
  abortUpdateConflict: vi.fn(),
  checkForUpdate: verifierGit,
  lireSignatureMaj: vi.fn(async () => 'tete')
}))

import { sortieConfirmee, type QuestionDeSortie } from '../app/quitter-pendant-integration'
import { registerApplicationIpc } from './chat-application'

const ENVOI: IntegrationEnCours = { conversationId: 'conv-1', depuis: 0, avant: 0 }

function brancher(entree: {
  integrations?: IntegrationEnCours[]
  reponse?: () => Promise<number>
  file?: boolean
}) {
  const reponse = entree.reponse ?? (async () => 0)
  const demander = vi.fn((_question: QuestionDeSortie) => reponse())
  const mettreEnFile = vi.fn(() => entree.file ?? true)
  registerApplicationIpc({
    os: { executionWorkspace: '/depot' },
    bus: { redemarrerAuRepos: mettreEnFile },
    demanderLaSortie: () =>
      sortieConfirmee({
        integrations: entree.integrations ?? [],
        titreDuFil: () => 'Refaire la liste',
        demander
      })
  } as never)
  return { demander, mettreEnFile }
}
const appeler = (canal: string): Promise<unknown> => Promise.resolve(canaux.get(canal)!({}))

beforeEach(() => {
  vi.clearAllMocks()
  canaux.clear()
  appliquerGit.mockResolvedValue({ ok: true, effect: 'relaunch', relaunch: true, reload: false })
})

describe('mise à jour pendant qu’un travail entre dans son projet', () => {
  it('« Laisser finir » : redémarrage en file, l’app reste ouverte, une page rechargée le relit', async () => {
    const { demander, mettreEnFile } = brancher({ integrations: [ENVOI] })
    expect(await appeler('update:apply')).toMatchObject({ ok: true, attenteRedemarrage: 'file' })
    expect(demander.mock.calls[0]?.[0].buttons).toEqual(['Laisser finir', 'Quitter quand même'])
    expect(mettreEnFile).toHaveBeenCalledTimes(1)
    expect(redemarrer).not.toHaveBeenCalled()
    expect(await appeler('update:check')).toMatchObject({ attenteRedemarrage: 'file' })
  })

  it('vérifie et applique dans le dépôt ouvert, jamais dans le dossier de lancement', async () => {
    // Installée, l'app se lance depuis son propre dossier : `git fetch` y échoue, et la bannière restait muette.
    brancher({})
    await appeler('update:check')
    await appeler('update:apply')
    expect(verifierGit.mock.calls.map(([dossier]) => dossier)).toContain('/depot')
    expect(appliquerGit.mock.calls.map(([dossier]) => dossier)).toEqual(['/depot'])
    expect(verifierGit.mock.calls.every(([dossier]) => dossier === '/depot')).toBe(true)
  })

  it('« Quitter quand même » : l’app redémarre tout de suite', async () => {
    const { demander, mettreEnFile } = brancher({ integrations: [ENVOI], reponse: async () => 1 })
    await appeler('update:apply')
    expect(demander).toHaveBeenCalledTimes(1)
    expect(mettreEnFile).not.toHaveBeenCalled()
    expect(redemarrer).toHaveBeenCalledTimes(1)
  })

  it('aucun envoi : pas de question, l’app redémarre comme avant', async () => {
    const { demander } = brancher({})
    await appeler('update:apply')
    expect(demander).not.toHaveBeenCalled()
    expect(redemarrer).toHaveBeenCalledTimes(1)
  })

  it('pas de file (version installée) : aucun redémarrage promis', async () => {
    brancher({ integrations: [ENVOI], file: false })
    expect(await appeler('update:apply')).toMatchObject({
      attenteRedemarrage: 'prochaine-ouverture'
    })
    expect(redemarrer).not.toHaveBeenCalled()
  })

  it('rechargement seul : rien n’est coupé, donc pas de question', async () => {
    appliquerGit.mockResolvedValue({ ok: true, effect: 'reload', reload: true, relaunch: false })
    const { demander } = brancher({ integrations: [ENVOI] })
    await appeler('update:apply')
    expect(demander).not.toHaveBeenCalled()
    expect(recharger).toHaveBeenCalledTimes(1)
    expect(redemarrer).not.toHaveBeenCalled()
  })

  it('question impossible à poser : la mise à jour redémarre quand même', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { demander } = brancher({
      integrations: [ENVOI],
      reponse: async () => {
        throw new Error('pas d’écran')
      }
    })
    await appeler('update:apply')
    expect(demander).toHaveBeenCalledTimes(1)
    expect(redemarrer).toHaveBeenCalledTimes(1)
  })

  it('pendant la question, une page rechargée lit « en cours » et un second clic est refusé', async () => {
    let repondre: (choix: number) => void = () => undefined
    const { demander } = brancher({
      integrations: [ENVOI],
      reponse: () => new Promise((suite) => (repondre = suite))
    })
    const premier = appeler('update:apply')
    await vi.waitFor(() => expect(demander).toHaveBeenCalled())
    expect(await appeler('update:check')).toMatchObject({
      available: true,
      applying: 'fast-forward'
    })
    expect(await appeler('update:apply')).toMatchObject({ ok: false })
    repondre(0)
    await premier
    // Une page restée sur l'ancien bouton ne relance pas une mise à jour déjà posée.
    expect(await appeler('update:apply')).toMatchObject({ attenteRedemarrage: 'file' })
    expect(appliquerGit).toHaveBeenCalledTimes(1)
    expect(redemarrer).not.toHaveBeenCalled()
  })
})
