import { expect, it, vi } from 'vitest'

const scanner = vi.hoisted(() => ({ borne: vi.fn(), complet: vi.fn(async () => []) }))
vi.mock('../dashboards/runs-scan', async (reel) => ({
  ...(await reel<typeof import('../dashboards/runs-scan')>()),
  scanRunsPourSnapshot: scanner.borne,
  scanRuns: scanner.complet
}))

import { convRunsRoot } from '../runs/conv-runs'
import { AutowinOS } from './os'

/**
 * `runsWithGate()` est sur le chemin chaud du snapshot de tour : il doit passer par la variante
 * BORNÉE. L'entrée qui doit faire rougir ce test : un retour à `this.listRuns()`.
 */
it('runsWithGate lit les runs d’Autowin par la variante bornée, jamais par le scan complet', async () => {
  const fenetre = Object.assign([{ name: 'run-a', summary: {} }], {
    horsFenetre: 7,
    horsFenetreARegarder: 2
  })
  scanner.borne.mockResolvedValue(fenetre)
  const noyau = Object.create(AutowinOS.prototype) as AutowinOS
  Object.defineProperty(noyau, 'conversations', { value: { listResumes: () => [] } })

  const runs = await noyau.runsWithGate()

  expect([...runs]).toMatchObject([{ name: 'run-a', blocked: expect.any(Boolean) }])
  // Un run plus ancien que la borne ne disparaît pas en silence.
  expect(runs).toMatchObject({ horsFenetre: 7, horsFenetreARegarder: 2 })
  // Kaizen : sans la racine des conversations, la liste était vide sur le poste
  // (`~/.claude/runs` n'existe pas) — l'agent ne voyait aucun run, même en cours.
  expect(scanner.borne).toHaveBeenCalledTimes(1)
  expect(scanner.borne.mock.calls[0][0]).toContain(convRunsRoot())
  expect(scanner.complet).not.toHaveBeenCalled()
})
