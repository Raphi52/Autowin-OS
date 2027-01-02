import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ouvrirLaCopieDeTache } from '../copies/copie-de-tache'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { ConversationStore } from '../store/conversations'
import { creerLeDossierDuTour } from './chat-dossier-du-tour'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false, on: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: {}
}))
vi.mock('../app/app-data', async (importer) => ({
  ...(await importer<typeof import('../app/app-data')>()),
  ensureAutowinAppData: (racine: string) => racine
}))
vi.setConfig({ testTimeout: 60_000 })

/**
 * LA COPIE D'UN FIL OUVERTE SANS L'APP, sur un vrai dépôt. Un agent de lot l'a ouverte depuis le terminal : le
 * fil ne la portait pas, et la fin de son tour n'a rien fait entrer dans la branche.
 */
const dossiers: string[] = []
afterEach(() => {
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
})

const git = async (cwd: string, ...args: string[]): Promise<void> =>
  void (await promisify(execFile)('git', args, { cwd }))

async function filSansCopie() {
  const racine = realpathSync(mkdtempSync(join(tmpdir(), 'autowin-copie-a-part-')))
  dossiers.push(racine)
  const depot = join(racine, 'depot')
  const donnees = join(racine, 'donnees')
  mkdirSync(depot)
  mkdirSync(donnees)
  await git(depot, 'init', '-q', '-b', 'main')
  await git(depot, 'config', 'user.name', 'Test')
  await git(depot, 'config', 'user.email', 'test@example.invalid')
  writeFileSync(join(depot, 'a.txt'), 'un\n')
  await git(depot, 'add', '-A')
  await git(depot, 'commit', '-q', '-m', 'base')
  const conversations = new ConversationStore(() => 1)
  const fil = conversations.create({ title: 'Lot', provider: 'codex' })
  fil.projectPath = depot
  const broadcast = vi.fn()
  const { noterLaCopieDejaOuverte, passerLeFilDansSaCopie } = creerLeDossierDuTour(
    {
      appDataRoot: donnees,
      broadcast,
      dossierDuTour: () => depot,
      os: { conversations, executionWorkspace: depot, autoCloseEnabled: () => true }
    } as never,
    { avisAvantTour: { annoncer: vi.fn() }, reglageCopieParFil: () => 'actif' } as never
  )
  const ouvrirAPart = async (tache = fil.id): Promise<string> => {
    const ouverte = await ouvrirLaCopieDeTache({
      dossierDeDonnees: donnees,
      depot,
      tache,
      sansDistant: true
    })
    if (!ouverte.ok) throw new Error(ouverte.raison)
    return ouverte.chemin
  }
  return {
    fil,
    depot,
    broadcast,
    conversations,
    noterLaCopieDejaOuverte,
    passerLeFilDansSaCopie,
    ouvrirAPart
  }
}

describe('copie ouverte sans l’app', () => {
  it('le fil la reçoit, avec son dossier d’avant', async () => {
    const t = await filSansCopie()
    const copie = await t.ouvrirAPart()
    await t.noterLaCopieDejaOuverte(t.fil.id)
    expect(t.conversations.get(t.fil.id)).toMatchObject({
      projectPath: copie,
      copieDuFil: { chemin: copie, depot: t.depot, dossierAvant: t.depot }
    })
    expect(t.broadcast).toHaveBeenCalledOnce()
  })

  it('sans copie, ou avec celle d’un AUTRE fil, rien ne change', async () => {
    const t = await filSansCopie()
    await t.ouvrirAPart('conv-autre')
    await t.noterLaCopieDejaOuverte(t.fil.id)
    expect(t.conversations.get(t.fil.id)).toMatchObject({ projectPath: t.depot })
    expect(t.conversations.get(t.fil.id)?.copieDuFil).toBeUndefined()
    expect(t.broadcast).not.toHaveBeenCalled()
  })

  it('une copie déjà notée n’est pas remplacée', async () => {
    const t = await filSansCopie()
    await t.ouvrirAPart()
    const notee = { chemin: join(t.depot, 'ailleurs'), depot: t.depot }
    t.conversations.passerDansLaCopie(t.fil.id, notee)
    await t.noterLaCopieDejaOuverte(t.fil.id)
    expect(t.conversations.get(t.fil.id)?.copieDuFil?.chemin).toBe(notee.chemin)
  })

  it('un fil déjà rattaché à une copie jetable retrouve son projet au début du tour', async () => {
    const t = await filSansCopie()
    const chemin = await t.ouvrirAPart()
    t.fil.modeleChoisi = { provider: 'codex', model: 'x' }
    t.fil.projectPath = chemin
    t.fil.copieDuFil = { chemin, depot: join(t.depot, '.autowin-tmp', 'conv-1', 'copie') }
    await t.passerLeFilDansSaCopie(t.fil.id, [])
    expect(t.conversations.get(t.fil.id)).toMatchObject({
      projectPath: chemin,
      copieDuFil: { chemin, depot: t.depot }
    })
  })
})
