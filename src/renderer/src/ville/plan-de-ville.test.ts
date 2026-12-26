import { describe, expect, it } from 'vitest'
import type { DemandeDeVille } from '../../../shared/ville'
import { dossiersEnQuartiers, nomsDesQuartiers, planDeVille, QUARTIERS_MAX } from './plan-de-ville'

const demande = (cle: string, fichiers: string[]): DemandeDeVille => ({
  cle,
  conversationId: cle,
  titreDuFil: cle,
  titre: cle,
  statut: 'prouve',
  personne: { cle: 'moi', nom: '' },
  fichiers
})
const n = (prefixe: string, combien: number): string[] =>
  Array.from({ length: combien }, (_, i) => `${prefixe}/f${i}.ts`)

describe('plan de la ville', () => {
  it('un fichier = un immeuble, une demande = un étage, du plus ancien au plus récent', () => {
    const plan = planDeVille([
      demande('a', ['src/x.ts', 'lisez.md']),
      demande('b', ['SRC/X.ts']),
      demande('c', ['src/x.ts'])
    ])
    expect(plan.immeubles).toHaveLength(2)
    expect(plan.immeubles.find((i) => i.nom === 'x.ts')?.etages).toEqual([0, 1, 2])
    expect(plan.quartiers.map((q) => q.dossier).sort()).toEqual(['', 'src'])
  })

  it('découpe un gros dossier et garde au plus QUARTIERS_MAX quartiers, sans perdre un fichier', () => {
    const chemins = [
      ...n('src/ecrans', 30),
      ...n('src/moteur', 20),
      ...n('src', 3),
      ...Array.from({ length: 30 }, (_, i) => `d${i}/a.ts`)
    ]
    const groupes = dossiersEnQuartiers(chemins)
    expect(groupes.has('src/ecrans')).toBe(true)
    expect(groupes.has('src/moteur')).toBe(true)
    expect(groupes.size).toBe(QUARTIERS_MAX)
    expect([...groupes.values()].flat().sort()).toEqual([...chemins].sort())
  })

  it('aucun quartier n’en chevauche un autre, et les immeubles restent dans le leur', () => {
    const { quartiers, immeubles } = planDeVille([
      demande('a', [...n('a', 40), ...n('b', 17), ...n('c', 9), ...n('d', 5), ...n('e', 1), 'r.md'])
    ])
    for (const [i, a] of quartiers.entries())
      for (const b of quartiers.slice(i + 1))
        expect(
          Math.abs(a.x - b.x) >= (a.largeur + b.largeur) / 2 ||
            Math.abs(a.z - b.z) >= (a.profondeur + b.profondeur) / 2
        ).toBe(true)
    for (const im of immeubles) {
      const q = quartiers[im.quartier]
      expect(Math.abs(im.x - q.x)).toBeLessThan(q.largeur / 2)
      expect(Math.abs(im.z - q.z)).toBeLessThan(q.profondeur / 2)
    }
  })

  it('une ville vide a un plan vide', () => {
    expect(planDeVille([])).toMatchObject({ quartiers: [], immeubles: [] })
  })

  it('deux quartiers du même nom disent aussi leur parent', () => {
    const noms = nomsDesQuartiers(
      [
        { dossier: 'src/main/chat' },
        { dossier: 'src/ui/chat' },
        { dossier: '' },
        { dossier: null }
      ],
      { racine: 'Racine', autres: 'Autres' }
    )
    expect(noms).toEqual(['main/chat', 'ui/chat', 'Racine', 'Autres'])
  })
})
