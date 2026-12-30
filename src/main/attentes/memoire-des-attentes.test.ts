import '../fichiers/disque-en-memoire.test-helpers'
import { mkdtempSync } from 'node:fs'
import promesses from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { viderFichiersEnAttente } from '../gel/ecriture-hors-fil'
import {
  enregistrerLesAttentes,
  oublierLesAttentes,
  relireLesAttentes,
  type AttentesEnregistrees
} from './memoire-des-attentes'

/** La fiche d'un appel, quand Windows refuse ou retient son écriture. */

const fiche = (pidCli: number): AttentesEnregistrees => ({
  provider: 'claude',
  pidCli,
  relance: true,
  attentes: []
})
const refusWindows = async (): Promise<never> => {
  throw Object.assign(new Error('EPERM: fichier tenu'), { code: 'EPERM' })
}

let dossier = ''
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'aos-memoire-attentes-'))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
const rendreLeDisque = (): void => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
}
afterEach(rendreLeDisque)

it('renommage refusé : la fermeture pose la fiche, la reprise la retrouve à jour', async () => {
  await enregistrerLesAttentes(dossier, 'connu', fiche(1))
  const renommer = vi.spyOn(promesses, 'rename').mockImplementation(refusWindows)
  syncBuiltinESMExports()
  await enregistrerLesAttentes(dossier, 'connu', fiche(2))
  await enregistrerLesAttentes(dossier, 'neuf', fiche(3))
  expect(renommer).toHaveBeenCalledTimes(2)

  rendreLeDisque()
  viderFichiersEnAttente()
  expect(await relireLesAttentes(dossier, 'connu')).toEqual(fiche(2))
  expect(await relireLesAttentes(dossier, 'neuf')).toEqual(fiche(3))
})

it('retrait refusé : la fermeture l’emporte aussi, un appel fini ne se reprend pas', async () => {
  await enregistrerLesAttentes(dossier, 'fini', fiche(1))
  vi.spyOn(promesses, 'rm').mockImplementation(refusWindows)
  syncBuiltinESMExports()
  await oublierLesAttentes(dossier, 'fini')

  rendreLeDisque()
  viderFichiersEnAttente()
  expect(await relireLesAttentes(dossier, 'fini')).toBeUndefined()
})

it('une fiche que le disque retient n’arrête pas celles des autres appels', async () => {
  const vrai = promesses.rename
  let liberer = (): void => undefined
  const retenu = new Promise<void>((suite) => (liberer = suite))
  vi.spyOn(promesses, 'rename').mockImplementation(async (de, vers) => {
    if (String(vers).endsWith('lent.json')) await retenu
    await vrai(de, vers)
  })
  syncBuiltinESMExports()
  const lente = enregistrerLesAttentes(dossier, 'lent', fiche(1))
  void enregistrerLesAttentes(dossier, 'vif', fiche(2))
  await attendreQue(() => promesses.readFile(join(dossier, 'en-cours', 'vif.json')).catch(() => ''))
  liberer()
  await lente
  expect(await relireLesAttentes(dossier, 'lent')).toEqual(fiche(1))
})
