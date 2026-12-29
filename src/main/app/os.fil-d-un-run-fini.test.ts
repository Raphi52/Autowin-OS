import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { configureAutowinAppDataBase } from './app-data'
import { AutowinOS } from './os'

/**
 * LE NOYAU RETIENT VRAIMENT LE FIL D'UN RUN. Le registre a son test (`git/fils-des-runs.test.ts`) : un
 * branchement oublié dans `os.ts` le laisserait vert, et les commits d'agents bloqueraient les envois.
 */
let racine: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'aos-fil-du-run-'))
  configureAutowinAppDataBase(racine)
})
afterEach(async () => {
  await attendreFichier()
  configureAutowinAppDataBase(undefined)
  vi.restoreAllMocks()
  supprimerArbre(racine)
})

it('après la fin du run et un redémarrage, son commit retrouve son fil et ses interdictions', async () => {
  const depot = join(racine, 'depot')
  mkdirSync(depot)
  const git = (...args: string[]): void => void execFileSync('git', args, { cwd: depot })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(depot, 'a.txt'), 'a')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'départ')

  const avant = new AutowinOS()
  avant
    .coordinateurDuDepot(depot)!
    .begin('run-1-1', 'Builder', true, { task: 'corrige', conversationId: 'conv-7' })
  expect(avant.getWorktreeActivity().map((a) => a.agentId)).toContain('run-1-1')
  await attendreFichier()

  // Un noyau neuf n'a pas rouvert ce dépôt : la fiche du run n'y est plus, comme après son nettoyage.
  const apres = new AutowinOS()
  expect(apres.getWorktreeActivity().map((a) => a.agentId)).not.toContain('run-1-1')
  expect(apres.lecteurDesFilsDeRun()('run-1-1')).toBe('conv-7')
  expect(apres.lecteurDesFilsDeRun()('run-inconnu-1')).toBeUndefined()
  expect(
    apres.envoiRetenu([{ sha: 'a'.repeat(40), sujet: 'agent run-1-1: /build Corrige', parents: 1 }])
  ).toMatch(/conv-7 retenu/)
})
