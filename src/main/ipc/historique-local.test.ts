/** Canaux « historique local » : vrai git sur dossiers jetables, Electron simulé. */
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
const gardes: string[] = []
vi.mock('electron', () => ({
  ipcMain: {
    handle: (canal: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(canal, fn)
  }
}))
vi.mock('./ipc-senders', () => ({
  assertTrustedRendererSender: (_event: unknown, scope: string) => gardes.push(scope)
}))
import { registerHistoriqueLocalIpc } from './historique-local'

let racine = ''
const dossier = (nom: string): string => join(racine, nom)
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'historique-ipc-'))
  for (const nom of ['fil', 'principal']) mkdirSync(dossier(nom))
  const fils: Record<string, { projectPath?: string }> = {
    range: { projectPath: dossier('fil') },
    'non-range': {},
    disparu: { projectPath: dossier('parti') }
  }
  registerHistoriqueLocalIpc({
    os: {
      executionWorkspace: dossier('principal'),
      conversations: { get: (id: string) => fils[id] }
    } as never
  })
})
afterEach(() => supprimerArbre(racine))
const appeler = (canal: string, ...args: unknown[]): Promise<unknown> =>
  handlers.get(canal)!({}, ...args)

describe('canaux historique-local:*', () => {
  it.each([
    ['absent', undefined, /string attendue/],
    ['vide', '', /identifiant vide/],
    ['espaces', '   ', /identifiant vide/],
    ['nombre', 42, /string attendue/],
    ['objet', {}, /string attendue/],
    ['tableau', ['range'], /string attendue/],
    ['trop long', 'x'.repeat(2_000_001), /payload trop volumineux/],
    ['inconnu', 'personne', /Conversation inconnue/],
    ['dossier disparu', 'disparu', /a disparu de ce poste/]
  ])('%s : refusé, rien n’est créé nulle part', async (_nom, id, motif) => {
    await expect(appeler('historique-local:creer', id)).rejects.toThrow(motif)
    await expect(appeler('historique-local:etat', id)).rejects.toThrow(motif)
    expect(existsSync(join(dossier('principal'), '.git'))).toBe(false)
    expect(existsSync(join(dossier('fil'), '.git'))).toBe(false)
  })

  it.each([
    ['range', 'fil', 'principal'],
    ['non-range', 'principal', 'fil']
  ])('fil %s : l’état nomme le dossier, puis la création le vise', async (id, vise, autre) => {
    const attendu = (manquant: boolean): unknown => ({ dossier: dossier(vise), manquant })
    expect(await appeler('historique-local:etat', id)).toEqual(attendu(true))
    await appeler('historique-local:creer', id)
    expect(await appeler('historique-local:etat', id)).toEqual(attendu(false))
    expect(gardes).toEqual(expect.arrayContaining(['HistoriqueLocalEtat', 'HistoriqueLocalCreer']))
    expect(existsSync(join(dossier(autre), '.git'))).toBe(false)
  })
})
