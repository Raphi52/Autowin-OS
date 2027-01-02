/**
 * LES CANAUX DU GUIDE. ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS : un canal sans contrôle d'origine, un
 * essai joué dans le dossier partagé, une commande fournie par l'écran, un chemin inventé quand rien n'est branché.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const canaux = new Map<string, (...args: unknown[]) => Promise<unknown>>()
const gardes: string[] = []
vi.mock('electron', () => ({
  ipcMain: {
    handle: (canal: string, fn: (...args: unknown[]) => Promise<unknown>) => canaux.set(canal, fn)
  },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openPath: vi.fn() }
}))
vi.mock('./ipc-senders', () => ({
  assertTrustedRendererSender: (_event: unknown, portee: string) => gardes.push(portee)
}))

import { brancherLeChemin, registerGuideDuProjetIpc } from './guide-du-projet'

let racine = ''
let arreterTout: () => Promise<void>
const appeler = (canal: string, ...args: unknown[]): Promise<unknown> => {
  const fn = canaux.get(canal)
  if (!fn) throw new Error(`canal ${canal} absent`)
  return fn({}, ...args)
}

beforeAll(() => {
  racine = mkdtempSync(join(tmpdir(), 'guide-ipc-'))
  writeFileSync(
    join(racine, 'PROJET.md'),
    '# Recettes\n\n## Pour l’essayer\n\nDémarrage : node recettes.js\n'
  )
  ;({ arreterTout } = registerGuideDuProjetIpc({
    appDataRoot: racine,
    os: {
      conversations: { get: (id: string) => (id === 'range' ? { projectPath: racine } : {}) }
    } as never
  }))
})
afterAll(async () => {
  await arreterTout()
  rmSync(racine, { recursive: true, force: true })
})

it('sans chemin branché, ni chemin ni fiche ; branché, les deux', async () => {
  expect(await appeler('guide:lire', 'range')).toMatchObject({ chemin: null, fiche: null })
  const chemin = {
    cle: racine,
    quetes: [],
    finies: 0,
    enchaine: true,
    abouti: false,
    etude: 'en-cours'
  } as const
  const lecteur = vi.fn(() => chemin)
  brancherLeChemin(lecteur)
  expect(await appeler('guide:lire', 'range')).toMatchObject({
    chemin,
    fiche: { nom: 'Recettes', essai: { commande: 'node recettes.js' } }
  })
  expect(lecteur).toHaveBeenCalledWith('range', racine)
  expect(await appeler('guide:lire', 'sans-dossier')).toMatchObject({ chemin: null })
  expect(lecteur).toHaveBeenCalledTimes(1)
})

it('la commande vient de la fiche, jamais de l’écran', async () => {
  expect(await appeler('guide:essayer', 'range', 'del /q *')).toMatchObject({
    statut: 'accord',
    aAccepter: 'node recettes.js',
    dossier: racine
  })
})

it('la fiche et l’essai viennent du dossier du projet, pas de la copie du fil', async () => {
  const projet = join(racine, 'vrai')
  mkdirSync(projet)
  writeFileSync(
    join(projet, 'PROJET.md'),
    '# Recettes à jour\n\n## Pour l’essayer\n\nDémarrage : node neuf.js\n'
  )
  brancherLeChemin(() => ({
    cle: projet,
    quetes: [],
    finies: 1,
    enchaine: true,
    abouti: false,
    etude: 'faite'
  }))
  expect(await appeler('guide:lire', 'range')).toMatchObject({ fiche: { nom: 'Recettes à jour' } })
  expect(await appeler('guide:essayer', 'range')).toMatchObject({
    aAccepter: 'node neuf.js',
    dossier: projet
  })
})

it('un fil sans dossier rangé ne s’essaie pas dans le dossier partagé', async () => {
  await expect(appeler('guide:essayer', 'sans-dossier')).rejects.toThrow('PROJET.md')
})

it('chaque canal contrôle l’origine', async () => {
  gardes.length = 0
  await appeler('guide:lire', 'range')
  await appeler('guide:essayer', 'range')
  await appeler('guide:arreter', 'range')
  expect(gardes).toEqual(Array(3).fill('Guide du projet'))
})
