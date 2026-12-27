import { describe, expect, it } from 'vitest'
import type { FichierEnVille, QuartierEnVille } from './plan-de-ville'
import {
  dedans,
  placerLesMaisons,
  planDuVillage,
  verdure,
  type Maison,
  type PlanDuVillage
} from './plan-du-village'
import { gabaritsDesModeles } from './ville-pieces'

const GABARITS = gabaritsDesModeles()
const quartier = (nom: string, lignes: readonly number[]): QuartierEnVille => ({
  nom,
  fichiers: lignes.map((n, i): FichierEnVille => ({
    chemin: `${nom}/f${i}.ts`,
    cle: `${nom}/f${i}.ts`,
    mesure: { lignes: n, blocs: [] }
  }))
})
/** Des tailles comme celles d'un vrai dossier : quelques géants, beaucoup de petits. */
const reels = (n: number, plusGros: number): number[] =>
  Array.from({ length: n }, (_, i) => Math.max(12, Math.round(plusGros / (1 + i * 0.7))))
const QUARTIERS = [
  quartier('composants', reels(169, 5425)),
  quartier('modeles', reels(41, 2157)),
  ...['scripts', 'commun', 'store', 'assets', 'runs', 'autres'].map((nom, i) =>
    quartier(nom, reels(30, 700 + i * 350))
  )
]
const PLAN = planDuVillage(QUARTIERS)
const placer = (voulus: string[] = [], avant: Maison[] = [], q = QUARTIERS, p = PLAN): Maison[] =>
  placerLesMaisons(p, q, voulus, GABARITS, avant)
const lignes = (m: Maison): number => m.fichier.mesure?.lignes ?? 0
const surface = (m: Maison): number => (GABARITS[m.modele].volume * m.echelle ** 3) ** (2 / 3)

function defauts(maisons: Maison[], plan: PlanDuVillage): string[] {
  return maisons.flatMap((m, i) => [
    ...maisons
      .slice(i + 1)
      .filter(
        (o) =>
          o.socle === m.socle && Math.hypot(o.x - m.x, o.z - m.z) < Math.max(o.rayon, m.rayon) * 0.7
      )
      .map((o) => `${m.fichier.cle} dans ${o.fichier.cle}`),
    ...(dedans(m.socle, m.x, m.z) ? [] : [`${m.fichier.cle} hors de sa terrasse`]),
    ...(plan.eaux.some((e) => Math.hypot(e.x - m.x, e.z - m.z) < e.r * 0.9)
      ? [`${m.fichier.cle} dans l'eau`]
      : [])
  ])
}

describe('le plan du village', () => {
  it('la taille suit le code : deux fois plus de lignes, deux fois plus de surface', () => {
    const grandes = placer().filter((m) => lignes(m) > 300)
    const rapports = grandes.map((m) => surface(m) / lignes(m))
    expect(grandes.length).toBeGreaterThan(20)
    expect(Math.max(...rapports) / Math.min(...rapports)).toBeCloseTo(1, 5)
  })

  it('les plus gros fichiers de la montagne sont en haut, les petits en bas', () => {
    for (const rang of [0, 1]) {
      const siennes = placer().filter((m) => m.quartier === rang)
      const moyenne = (l: Maison[]): number => l.reduce((s, m) => s + lignes(m), 0) / l.length
      const haut = siennes.filter((m) => m.y > 5)
      const bas = siennes.filter((m) => m.y < 5)
      expect(haut).toContain([...siennes].sort((a, b) => lignes(b) - lignes(a))[0])
      expect(moyenne(haut)).toBeGreaterThan(moyenne(bas) * 1.5)
    }
  })

  it('chaque fichier du jour a sa maison, sans chevauchement, même un jour très chargé', () => {
    const voulus = QUARTIERS.flatMap((q, i) =>
      q.fichiers.slice(i < 2 ? -28 : -12).map((f) => f.cle)
    )
    for (const liste of [[], voulus.slice(0, 20), voulus]) {
      const maisons = placer(liste)
      const presentes = new Set(maisons.map((m) => m.fichier.cle))
      expect(liste.filter((cle) => !presentes.has(cle))).toEqual([])
      expect(defauts(maisons, PLAN)).toEqual([])
    }
  })

  it('un fichier de plus ne déplace pas les maisons déjà là', () => {
    const avant = placer()
    const apres = placer([QUARTIERS[0].fichiers[120].cle], avant)
    const places = new Map(apres.map((m) => [m.fichier.cle, `${m.x}/${m.z}`]))
    const restees = avant.filter((m) => places.get(m.fichier.cle) === `${m.x}/${m.z}`)
    expect(places.has(QUARTIERS[0].fichiers[120].cle)).toBe(true)
    expect(restees.length).toBeGreaterThan(avant.length - 4)
  })

  it('un projet d’un seul dossier, vide de mesures ou à un seul géant, tient quand même', () => {
    const cas = [
      [quartier('src', [90])],
      [quartier('src', [50_000, 20, 10])],
      [{ nom: 'a', fichiers: [{ chemin: 'a', cle: 'a', mesure: null }] }, quartier('b', [8])]
    ]
    for (const q of cas) {
      const plan = planDuVillage(q)
      const maisons = placer([], [], q, plan)
      expect(maisons).toHaveLength(q.reduce((s, x) => s + x.fichiers.length, 0))
      expect(maisons.every((m) => m.hauteur < 18 && m.hauteur > 0.2)).toBe(true)
      expect(defauts(maisons, plan)).toEqual([])
    }
  })

  it('aucun arbre ne pousse dans une maison', () => {
    const maisons = placer()
    const dans = verdure(PLAN, maisons).filter((p) =>
      maisons.some(
        (m) => Math.abs(m.y - p.y) < 0.2 && Math.hypot(m.x - p.x, m.z - p.z) < m.rayon * 0.85
      )
    )
    expect(dans).toEqual([])
  })
})
