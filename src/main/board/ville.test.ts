import { describe, expect, it } from 'vitest'
import type { BoardDUnCollegue } from '../../shared/board-collegues'
import type { CarteDesBesoins } from '../../shared/carte-des-besoins'
import { villeDuPoste } from './ville'

const demande = (id: string, debut: number, fichiers?: string[]): Record<string, unknown> => ({
  conversationId: id,
  conversationTitre: `Fil ${id}`,
  rang: 0,
  messageId: `m-${id}`,
  titre: `Demande ${id}`,
  statut: 'prouve',
  debut,
  ...(fichiers ? { fichiers } : {})
})
const projet = (libelle: string, demandes: unknown[]): unknown => ({
  cle: `C:/dev/${libelle}`,
  libelle,
  nature: 'dossier',
  demandes
})

describe('villeDuPoste', () => {
  it('une ville par dépôt : copies et collègues réunis, dossiers d’essai et projets sans écriture dehors', () => {
    const carte = {
      projets: [
        projet('Autowin-OS', [demande('a', 30, ['x.ts']), demande('muette', 40)]),
        projet('Autowin-OS-git-conv-12', [demande('b', 10, ['y.ts'])]),
        projet('essai-conv-3', [demande('c', 50, ['z.ts'])]),
        projet('Bavardage', [demande('e', 95)]),
        projet('Boutique', [demande('d', 90, ['b.ts'])])
      ]
    } as unknown as CarteDesBesoins
    // Son dépôt n'est ni au même endroit ni écrit pareil : c'est pourtant le même projet.
    const collegue = {
      poste: 'PC2',
      nom: 'Léa',
      postIts: [
        {
          conversationId: 'a',
          titre: 'Chez Léa',
          projet: { cle: 'd:/sources/autowinos', libelle: 'autowinos' },
          demandes: [{ ...demande('a', 0, ['l.ts']), date: new Date(20).toISOString() }]
        }
      ]
    } as unknown as BoardDUnCollegue
    const ville = villeDuPoste(carte, [collegue])
    expect(ville.projets.map((p) => p.nom)).toEqual(['Boutique', 'Autowin-OS'])
    const [, autowin] = ville.projets
    expect(autowin.demandes.map((d) => d.fichiers[0])).toEqual(['y.ts', 'l.ts', 'x.ts', undefined])
    expect(autowin.demandes[1]).toMatchObject({ personne: { nom: 'Léa' }, collegue: 'PC2' })
    expect(new Set(autowin.demandes.map((d) => d.cle)).size).toBe(4)
    expect(ville.fils.muette).toMatchObject({ projet: autowin.cle, dossier: 'C:/dev/Autowin-OS' })
  })

  it('une relance écrite par l’app n’est pas une demande : son travail revient à celle qu’elle poursuit', () => {
    const dans = (messageId: string, debut: number, titre: string, d: object): unknown => ({
      ...demande('a', debut, ['x.ts']),
      messageId,
      titre,
      ...d
    })
    const carte = {
      projets: [
        projet('Boutique', [
          dans('m1', 10, 'Un vrai besoin', { statut: 'refuse' }),
          { ...demande('b', 15, ['b.ts']), titre: '[Reprise automatique] sans rien avant' },
          dans('m2', 20, '[Reprise automatique] Envoi refusé', { fichiers: ['X.ts', 'y.ts'] }),
          dans('m3', 30, 'Un autre besoin', {})
        ])
      ]
    } as unknown as CarteDesBesoins
    const [{ demandes }] = villeDuPoste(carte).projets
    expect(demandes.map((d) => d.cle)).toEqual(['a/m1', 'b/m-b', 'a/m3'])
    expect(demandes[0]).toMatchObject({
      statut: 'prouve',
      fichiers: ['x.ts', 'y.ts'],
      suites: ['a/m2']
    })
  })
})
