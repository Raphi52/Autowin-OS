import { describe, expect, it } from 'vitest'
import { posteDuGeste, repartir, resumer, resumerLesControles } from './temps-des-tours.mjs'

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

  it('ne compte pas le temps passé après la fin du tour, même rouvert plus tard', () => {
    const tour = repartir([
      { kind: 'delta', at: 1_000 },
      { kind: 'done', at: 11_000 },
      { kind: 'resumed', at: 9_000_000 },
      { kind: 'failed', at: 9_002_000 }
    ])
    expect(tour.duree).toBe(12_000)
    expect(tour.postes).toEqual({ modèle: 12_000 })
  })

  it('sépare les contrôles terminés des contrôles coupés, sans les verts réutilisés', () => {
    const p = (passage, dureeMs, issue, plus) =>
      JSON.stringify({
        ts: '2026-12-27T10:00:00Z',
        fil: 'c',
        depot: 'P',
        passage,
        dureeMs,
        issue,
        ...plus
      })
    const journal = [
      p('suite', 300_000, 'code 0'),
      p('tests', 310_000, 'vert'),
      p('suite', 1_200_000, 'sans code de sortie'),
      // L'étape entière d'un passage coupé est coupée elle aussi.
      p('tests', 1_210_000, 'echec'),
      p('suite', 360_000, 'code 1'),
      p('tests', 370_000, 'echec'),
      p('tests', 5, 'vert', { reutilise: true })
    ].join('\n')
    const [suite] = resumerLesControles(journal, 0).filter((c) => c.passage === 'suite')
    expect(suite).toEqual({
      depot: 'P',
      passage: 'suite',
      termines: 2,
      medianeTerminesMin: 6,
      coupes: 1,
      medianeCoupesMin: 20,
      minutes: 31
    })
    const [tests] = resumerLesControles(journal, 0).filter((c) => c.passage === 'tests')
    expect([tests.termines, tests.coupes]).toEqual([2, 1])
    expect(resumerLesControles(journal, 0, 'autre')).toEqual([])
  })

  it('résume par taille : médiane, neuf sur dix, part de chaque poste', () => {
    const t = (duree) => ({ taille: 'courte', duree, gestes: 1, postes: { modèle: duree } })
    const [ligne] = resumer([t(60_000), t(120_000), t(600_000)])
    expect(ligne).toMatchObject({ taille: 'courte', tours: 3, medianeMin: 2, neufSurDixMin: 10 })
    expect(ligne.postes).toEqual([{ poste: 'modèle', minutes: 13, part: 100 }])
  })
})
