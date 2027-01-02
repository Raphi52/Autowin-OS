import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { memeCheminSurDisque } from '../fichiers/meme-chemin'
import { ConversationStore } from '../store/conversations'
import { creerLeDossierDuTour } from './chat-dossier-du-tour'

/**
 * LE DOSSIER OÙ TRAVAILLE UN TOUR : passage dans la copie et rangement au premier message, sur un vrai
 * magasin de fils. Seuls git et le modèle sont faux.
 */
const d = vi.hoisted(() => ({
  ouvrir: vi.fn(),
  mettreAJour: vi.fn(),
  possible: vi.fn((provider: string | undefined, depot: string) =>
    Boolean(depot && provider === 'claude')
  )
}))
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, on: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: {}
}))
vi.mock('../app/app-data', async (importer) => ({
  ...(await importer<typeof import('../app/app-data')>()),
  ensureAutowinAppData: (racine: string) => racine
}))
vi.mock('../conversations/bascule-dossier-conversation', async (importer) => ({
  ...(await importer<typeof import('../conversations/bascule-dossier-conversation')>()),
  ouvrirLaCopieDuFilPourLeTour: d.ouvrir
}))
vi.mock('../git/copie-du-fil-a-jour', () => ({
  mettreLaCopieDuFilAJour: d.mettreAJour,
  ligneDeMiseAJour: (issue: string | undefined) => issue ?? null
}))
vi.mock('../copies/copie-a-la-demande-possible', () => ({ copieALaDemandePossible: d.possible }))
vi.mock('../orchestration/petites-taches-trace', () => ({
  noterAppelCourt: vi.fn(),
  signalerPanneAppelCourt: vi.fn()
}))

let racine = ''
beforeEach(() => {
  racine = realpathSync(mkdtempSync(join(tmpdir(), 'dossier-du-tour-')))
  mkdirSync(join(racine, 'depot', '.git'), { recursive: true })
  mkdirSync(join(racine, 'copie'))
  vi.clearAllMocks()
  d.ouvrir.mockResolvedValue({
    ok: true,
    chemin: join(racine, 'copie'),
    dependances: { fait: 'rien' }
  })
  d.mettreAJour.mockResolvedValue(undefined)
})
afterEach(() => supprimerArbre(racine))

function monter(provider = 'codex') {
  const depot = join(racine, 'depot')
  const reglage = join(racine, 'copie-par-fil.json')
  const conversations = new ConversationStore(() => 1)
  const { id } = conversations.create({ title: 'Fil', provider })
  const annoncer = vi.fn()
  const envoyer = vi.fn(async () => ({ text: '' }))
  const dossier = creerLeDossierDuTour(
    {
      appDataRoot: racine,
      broadcast: vi.fn(),
      dossierDuTour: () => conversations.get(id)?.projectPath ?? depot,
      os: {
        conversations,
        executionWorkspace: depot,
        waitUntilReady: async () => {},
        roles: { getBinding: () => ({ provider }), all: () => ({}) },
        registry: { send: envoyer },
        autoCloseEnabled: () => true
      }
    } as never,
    { avisAvantTour: { annoncer }, reglageCopieParFil: () => reglage } as never
  )
  const passer = (content = 'Corrige la facture') =>
    dossier.passerLeFilDansSaCopie(id, [{ role: 'user', content }])
  return { id, depot, reglage, conversations, annoncer, envoyer, dossier, passer }
}

describe('le passage dans la copie', () => {
  it('ouvre la copie du dépôt du fil, y range le fil, et ne la remet pas à jour', async () => {
    const t = monter()
    await expect(t.passer()).resolves.toBe('ouverte')
    expect(d.ouvrir).toHaveBeenCalledExactlyOnceWith({
      dossierDeDonnees: racine,
      depot: t.depot,
      conversationId: t.id
    })
    expect(t.conversations.get(t.id)?.copieDuFil).toMatchObject({
      chemin: join(racine, 'copie'),
      depot: t.depot
    })
    expect(d.mettreAJour).not.toHaveBeenCalled()
  })

  it('met à jour une copie déjà là, et dit ce que main a apporté', async () => {
    const t = monter()
    await t.passer()
    d.mettreAJour.mockResolvedValue('3 commits de main')
    await t.passer()
    expect(d.ouvrir).toHaveBeenCalledOnce()
    expect(d.mettreAJour).toHaveBeenCalledExactlyOnceWith({
      copie: join(racine, 'copie'),
      conversationId: t.id,
      depot: t.depot
    })
    expect(t.annoncer).toHaveBeenLastCalledWith(t.id, '3 commits de main')
  })

  it('relit le réglage à chaque tour : éteint, le fil revient à son dossier', async () => {
    const t = monter()
    await t.passer()
    writeFileSync(t.reglage, JSON.stringify({ actif: false }))
    await expect(t.passer()).resolves.toBe('revenu')
    expect(t.conversations.get(t.id)?.projectPath).not.toBe(join(racine, 'copie'))
  })

  it('hors d’un dépôt git, rien ne s’ouvre', async () => {
    const t = monter()
    supprimerArbre(join(t.depot, '.git'))
    await expect(t.passer()).resolves.toBe('rien')
    expect(d.ouvrir).not.toHaveBeenCalled()
  })

  it('un modèle contrôlé avant chaque outil attend sa première écriture, sauf sur « /git »', async () => {
    const t = monter('claude')
    await expect(t.passer()).resolves.toBe('a-la-demande')
    await expect(t.passer('/git')).resolves.toBe('rien')
    expect(d.possible).toHaveBeenCalledWith('claude', t.depot)
    expect(d.ouvrir).not.toHaveBeenCalled()
  })

  it('une question seule n’ouvre pas de copie : c’est la DERNIÈRE demande qui compte', async () => {
    const t = monter()
    const tour = (...demandes: string[]) =>
      t.dossier.passerLeFilDansSaCopie(
        t.id,
        demandes.map((content) => ({ role: 'user' as const, content }))
      )
    await expect(tour('Corrige la facture', 'Que fait ce module ?')).resolves.toBe('rien')
    await expect(tour('Que fait ce module ?', 'Corrige la facture')).resolves.toBe('ouverte')
  })
})

describe('la première écriture, en plein tour', () => {
  it('le fil a reçu un projet neuf pendant ce tour : l’écriture y va, et le fil n’en ressort pas', async () => {
    const t = monter('claude')
    const neuf = join(racine, 'neuf')
    mkdirSync(neuf)
    t.conversations.rangerDansDossier(t.id, neuf)
    const range = t.conversations.get(t.id)?.projectPath
    const reponse = await t.dossier.ouvrirLaCopieEnPleinTour(t.id, t.depot)
    expect(reponse.ok && memeCheminSurDisque(reponse.chemin, neuf)).toBe(true)
    expect(d.ouvrir).not.toHaveBeenCalled()
    expect(t.conversations.get(t.id)?.projectPath).toBe(range)
  })

  it('le fil n’a pas bougé : sa copie s’ouvre', async () => {
    const t = monter('claude')
    await expect(t.dossier.ouvrirLaCopieEnPleinTour(t.id, t.depot)).resolves.toMatchObject({
      ok: true,
      chemin: join(racine, 'copie')
    })
    expect(d.ouvrir).toHaveBeenCalledOnce()
  })
})

describe('le rangement au premier message', () => {
  const REPONSE = JSON.stringify({ rangement: 'Clients', confiance: 1 })
  const ranger = (t: ReturnType<typeof monter>): Promise<void> => {
    t.conversations.rangerDansDossier(
      t.conversations.create({ title: 'Autre', provider: 'codex' }).id,
      'Clients'
    )
    t.conversations.append(t.id, { role: 'user', content: 'La facture du client' })
    return t.dossier.rangerSurLePremierMessage(
      t.id,
      [{ role: 'user', content: 'La facture du client' }],
      Promise.resolve()
    )
  }

  it('range le fil, et l’annonce passe au-dessus de la réponse, en cours ou finie', async () => {
    const t = monter()
    t.envoyer.mockResolvedValue({ text: REPONSE })
    const append = vi.spyOn(t.conversations, 'append')
    await ranger(t)
    expect(t.conversations.get(t.id)?.categorie).toBe('Clients')
    expect(append).toHaveBeenLastCalledWith(
      t.id,
      expect.objectContaining({
        content: expect.stringContaining('Clients'),
        avantLaReponseEnCours: true,
        auDessusDeLaReponseDuTour: true
      })
    )
  })

  it('un rangement choisi pendant l’appel au modèle prime', async () => {
    const t = monter()
    t.envoyer.mockImplementation(async () => {
      t.conversations.rangerDansDossier(t.id, 'Mon choix')
      return { text: REPONSE }
    })
    await ranger(t)
    expect(t.conversations.get(t.id)?.categorie).toBe('Mon choix')
  })
})
