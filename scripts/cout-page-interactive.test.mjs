import { describe, expect, it } from 'vitest'
import { coutParProcessus } from './cout-page-interactive.mjs'

const releve = (app, page, gpu) => [
  { type: 'browser', id: 1, cpuTime: 50 },
  { type: 'renderer', id: 2, cpuTime: app },
  { type: 'renderer', id: 3, cpuTime: page },
  { type: 'GPU', id: 4, cpuTime: gpu }
]

describe('cout-page-interactive', () => {
  it('sépare l’app, la page isolée et la carte graphique, en ms par seconde', () => {
    // 5 s de relevé : 0,5 s pour l'app, 1 s pour la page, 2 s pour la carte graphique.
    expect(coutParProcessus(releve(10, 4, 1), releve(10.5, 5, 3), 5000, 2)).toEqual({
      app: 100,
      page: 200,
      graphique: 400,
      total: 700
    })
  })

  it('compte depuis zéro une page ouverte pendant le relevé, et ignore un processus fermé', () => {
    const avant = [{ type: 'renderer', id: 9, cpuTime: 3 }]
    const apres = [{ type: 'renderer', id: 12, cpuTime: 0.2 }]
    expect(coutParProcessus(avant, apres, 1000, 2)).toMatchObject({ app: 0, page: 200, total: 200 })
  })
})
