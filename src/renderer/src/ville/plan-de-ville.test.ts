import { describe, expect, it } from 'vitest'
import type { DemandeDeVille } from '../../../shared/ville'
import {
  dossiersEnQuartiers,
  habitants,
  nomsDesQuartiers,
  quartiersDeVille,
  QUARTIERS_MAX
} from './plan-de-ville'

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
  it('un fichier = un bâtiment ; un fichier disparu ne revient que le jour où on y a travaillé', () => {
    const demandes = [
      demande('a', ['src/x.ts', 'src/disparu.ts']),
      demande('b', ['SRC/X.ts', 'l.md'])
    ]
    const mesure = (lignes: number): { lignes: number; blocs: [] } => ({ lignes, blocs: [] })
    const projet = {
      cle: 'p',
      nom: 'P',
      demandes,
      batiments: { 'src/x.ts': mesure(9), 'l.md': mesure(3) }
    }
    const cles = (montrees: DemandeDeVille[]): string[] =>
      quartiersDeVille(projet, montrees, { racine: 'Racine', autres: 'Autres' })
        .flatMap((q) => q.fichiers.map((f) => `${q.nom}:${f.cle}`))
        .sort()
    expect(cles([demandes[1]])).toEqual(['Racine:l.md', 'src:src/x.ts'])
    expect(cles([demandes[0]])).toContain('src:src/disparu.ts')
  })

  it('les fichiers voulus entrent, les habitants qui restent gardent leur place', () => {
    const tous = ['gros', 'moyen', 'petit', 'mini']
    const debut = habitants([null, null, null], [], tous)
    expect(debut).toEqual(['gros', 'moyen', 'petit'])
    expect(habitants(debut, ['mini'], tous)).toEqual(['gros', 'moyen', 'mini'])
    expect(habitants([null, null], [], ['seul'])).toEqual(['seul', null])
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
