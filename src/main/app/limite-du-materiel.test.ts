import { expect, it } from 'vitest'
import { creerLimiteDuMateriel } from './limite-du-materiel'

const GO = 1024 ** 3

function poste(totalGo: number, priseGo: number) {
  const etat = { priseGo, maintenant: 0 }
  const limite = creerLimiteDuMateriel({
    total: () => totalGo * GO,
    libre: () => (totalGo - etat.priseGo) * GO,
    maintenant: () => etat.maintenant
  })
  const partis = (): number => {
    let n = 0
    while (limite.prendrePlace()) n++
    return n
  }
  return { etat, partis }
}

it('un poste libre prend des agents jusqu’à 80 % de sa mémoire, pas au-delà', () => {
  // 80 % de 64 Go = 51,2 Go ; 27 Go restent à prendre, à 1,5 Go l'agent.
  expect(poste(64, 24).partis()).toBe(18)
})

it('un poste déjà à 80 % n’en prend aucun', () => {
  expect(poste(16, 13).partis()).toBe(0)
})

it('des agents partis ensemble comptent avant que leur mémoire se voie, puis la mesure suffit', () => {
  const { etat, partis } = poste(16, 8)
  expect(partis()).toBe(3)
  etat.maintenant = 60_000
  expect(partis()).toBe(0)
  // Ils ont fini de monter et sont restés légers : la place qu'ils ne prennent pas est rendue.
  etat.maintenant = 121_000
  etat.priseGo = 9
  expect(partis()).toBe(2)
})
