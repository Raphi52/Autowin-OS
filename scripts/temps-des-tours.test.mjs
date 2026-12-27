import { describe, expect, it } from 'vitest'
import { posteDuGeste, repartir, resumer } from './temps-des-tours.mjs'

const statut = (at, text, target) => ({
  kind: 'provider-status',
  at,
  text,
  ...(target ? { data: { target } } : {})
})

describe('temps des tours : où passe la durée d’un tour', () => {
  it('range un geste par ce qu’il fait, pas par le nom de l’outil', () => {
    expect(posteDuGeste({ nom: 'Bash', cible: 'cd x && npx vitest run a.test.ts' })).toBe('tests')
    expect(posteDuGeste({ nom: 'Bash', cible: 'sleep 90; cat sortie' })).toBe('attente')
    expect(posteDuGeste({ nom: 'Bash', cible: 'git status' })).toBe('terminal')
    expect(posteDuGeste({ nom: 'orchestrate' })).toBe('travail séparé')
    expect(posteDuGeste({ nom: 'Read' })).toBe('fichiers et recherche')
    expect(posteDuGeste({ nom: 'brain_query' })).toBe('outils de l’app')
  })

  it('compte deux gestes simultanés une seule fois, et donne le reste au modèle', () => {
    const tour = repartir([
      { kind: 'delta', at: 1_000 },
      statut(10_000, 'Bash · git log', 'git log'),
      statut(10_000, 'Read · a.ts', 'a.ts'),
      statut(12_000, 'Read terminé - 2 s'),
      statut(20_000, 'Bash terminé - 10 s'),
      { kind: 'done', at: 31_000 }
    ])
    expect(tour.duree).toBe(30_000)
    expect(tour.postes).toEqual({ terminal: 10_000, modèle: 20_000 })
    expect(tour.taille).toBe('courte')
  })

  it('compte l’attente avant le premier signe et la coupure d’une reprise', () => {
    const tour = repartir(
      [
        { kind: 'delta', at: 5_000 },
        { kind: 'interrupted', at: 6_000 },
        { kind: 'resumed', at: 60_000 },
        { kind: 'done', at: 61_000 }
      ],
      1_000
    )
    expect(tour.postes).toEqual({ 'avant le départ': 4_000, coupure: 54_000, modèle: 2_000 })
    expect(tour.taille).toBe('courte')
  })

  it('résume par taille : médiane, neuf sur dix, part de chaque poste', () => {
    const t = (duree) => ({ taille: 'courte', duree, gestes: 1, postes: { modèle: duree } })
    const [ligne] = resumer([t(60_000), t(120_000), t(600_000)])
    expect(ligne).toMatchObject({ taille: 'courte', tours: 3, medianeMin: 2, neufSurDixMin: 10 })
    expect(ligne.postes).toEqual([{ poste: 'modèle', minutes: 13, part: 100 }])
  })
})
