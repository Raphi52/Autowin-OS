import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agirPermis, reglerAgir } from './interrupteur-attentes'

let dossier: string
beforeEach(async () => {
  dossier = await mkdtemp(join(tmpdir(), 'attentes-reglage-'))
})
afterEach(() => rm(dossier, { recursive: true, force: true }))

/** Un autre dossier vide la mémoire : la lecture suivante repasse par le disque, comme au démarrage. */
const relire = (): boolean => {
  agirPermis(join(dossier, 'ailleurs'))
  return agirPermis(dossier)
}

it('allumé tant que l’utilisateur n’a rien dit, et son choix survit au redémarrage', async () => {
  expect(agirPermis(dossier)).toBe(true)
  expect(await reglerAgir(false, dossier)).toBe(false)
  expect(agirPermis(dossier)).toBe(false)
  expect(relire()).toBe(false)
  expect(await reglerAgir(true, dossier)).toBe(true)
  expect(relire()).toBe(true)
})

it('un réglage abîmé, ou un code hors de l’app : on observe seulement', async () => {
  await writeFile(join(dossier, 'reglage.json'), '{"agir":')
  expect(relire()).toBe(false)
  expect(agirPermis('')).toBe(false)
})
