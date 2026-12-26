import { afterEach, describe, expect, it } from 'vitest'
import type { DemandeDeVille, ProjetDeVille, VilleDuPoste } from '../../../shared/ville'
import {
  clesDEtage,
  demandesAvecLeDirect,
  gesteDeFichier,
  lireLeDirect,
  noterEvenement,
  oublierLesEcritures,
  reinitialiserLeDirect
} from './ville-en-direct'

const ligne = (text: string, target?: string): Parameters<typeof gesteDeFichier>[0] => ({
  kind: 'provider-status',
  conversationId: 'c1',
  text,
  ...(target ? { data: { target } } : {})
})
const demande = (d: Partial<DemandeDeVille>): DemandeDeVille => ({
  cle: 'c1/m1',
  conversationId: 'c1',
  titreDuFil: 'Fil',
  titre: 'Demande',
  statut: 'prouve',
  personne: { cle: 'moi', nom: 'Moi' },
  fichiers: ['a.ts'],
  ...d
})
const ville = (demandes: DemandeDeVille[]): { v: VilleDuPoste; p: ProjetDeVille } => {
  const p = { cle: 'boutique', nom: 'Boutique', demandes }
  return {
    p,
    v: {
      projets: [p],
      fils: { c1: { projet: 'boutique', dossier: 'C:/dev/boutique', titre: 'Fil' } }
    }
  }
}

afterEach(reinitialiserLeDirect)

describe('les gestes en direct', () => {
  it('lit écriture, lecture et redirection ; ignore les fins et les autres commandes', () => {
    expect(gesteDeFichier(ligne('Edit · src/a…', 'C:\\dev\\boutique\\src\\app.ts'))).toEqual({
      chemins: ['C:\\dev\\boutique\\src\\app.ts'],
      ecrit: true
    })
    expect(gesteDeFichier(ligne('Read · src/b.ts'))).toEqual({
      chemins: ['src/b.ts'],
      ecrit: false
    })
    expect(gesteDeFichier(ligne("Bash · cat > src/c.ts <<'E'"))?.chemins).toEqual(['src/c.ts'])
    expect(gesteDeFichier(ligne('Bash · npm test 2>&1 >/dev/null'))).toBeNull()
    expect(gesteDeFichier(ligne('Edit terminé - 3 s'))).toBeNull()
  })

  it('un fichier écrit pendant le tour pose tout de suite un étage en cours, copie de travail comprise', () => {
    noterEvenement(
      ligne('Edit · x', 'C:/app/.autowin-data/autowin-os/copies-de-taches/c1/src/neuf.ts')
    )
    noterEvenement(ligne('Read · C:/dev/boutique/a.ts'))
    noterEvenement(ligne('Write · C:/ailleurs/z.ts'))
    const { v, p } = ville([demande({})])
    const avec = demandesAvecLeDirect(p, v, lireLeDirect())
    expect(avec).toHaveLength(2)
    expect(avec[1]).toMatchObject({ statut: 'en-cours', fichiers: ['src/neuf.ts'] })
  })

  it('rejoint la demande en cours du fil, et garde la clé de l’étage une fois au journal', () => {
    noterEvenement(ligne('Edit · C:/dev/boutique/b.ts'))
    const enCours = ville([demande({ statut: 'en-cours' })])
    expect(demandesAvecLeDirect(enCours.p, enCours.v, lireLeDirect())).toMatchObject([
      { fichiers: ['a.ts', 'b.ts'] }
    ])
    const { v, p } = ville([demande({})])
    const provisoire = clesDEtage(demandesAvecLeDirect(p, v, lireLeDirect()))
    const journal = clesDEtage([demande({}), demande({ cle: 'c1/m2', fichiers: ['b.ts'] })])
    expect(provisoire).toEqual(journal)
  })

  it('la relecture efface les écritures des tours finis, pas celles des tours en cours', () => {
    noterEvenement(ligne('Edit · b.ts'))
    oublierLesEcritures(new Set(['c1']))
    expect(lireLeDirect().get('c1')?.ecrits).toEqual(['b.ts'])
    oublierLesEcritures(new Set())
    expect(lireLeDirect().get('c1')?.ecrits).toEqual([])
  })
})
