import { describe, expect, it } from 'vitest'
import {
  derniereLigne,
  mettreAJourSiPublie,
  modelesGagnes,
  type Dependances
} from './cli-claude-modeles.mts'

/**
 * Un poste simulé : la mise à jour remplace la version et les modèles du binaire. `app` = la liste
 * servie par l'app ouverte, qui ne relit le binaire que sur demande forcée (comme la vraie).
 */
function poste(
  installee: string,
  publiee: string | undefined,
  modeles: string[],
  apres?: { version: string; modeles: string[] } | Error,
  app?: string[]
): Dependances & { appels: number; relectures: number } {
  let etat = { version: installee, modeles }
  let servis = app
  const deps = {
    appels: 0,
    relectures: 0,
    trouverBin: () => 'C:/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe',
    lireInstallee: () => etat.version,
    lirePubliee: async () => publiee,
    scanner: () => etat.modeles,
    mettreAJour: () => {
      deps.appels++
      if (apres instanceof Error) throw apres
      if (apres) etat = apres
      return 'Successfully updated'
    },
    listeApp: async (forcer: boolean) => {
      if (!servis) return undefined
      if (forcer) {
        deps.relectures++
        servis = [...etat.modeles]
      }
      return servis
    }
  }
  return deps
}

describe('cli-claude-modeles', () => {
  it('dit le modèle arrivé avec la nouvelle version (cas Opus 5.6, 2026-12-21)', async () => {
    const deps = poste('2.1.353', '2.1.354', ['claude-opus-5', 'claude-opus-5-5'], {
      version: '2.1.354',
      modeles: ['claude-opus-5', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6']
    })
    const resultat = await mettreAJourSiPublie(deps)
    expect(resultat.issue).toBe('mis-a-jour')
    expect(resultat.gagnes).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6'])
    expect(deps.appels).toBe(1)
  })

  it('ne lance rien quand la version installée est la publiée', async () => {
    const deps = poste('2.1.354', '2.1.354', ['claude-opus-5-6'])
    expect((await mettreAJourSiPublie(deps)).issue).toBe('a-jour')
    expect(deps.appels).toBe(0)
  })

  it('rend un échec lisible quand `claude update` refuse', async () => {
    const deps = poste('2.1.353', '2.1.354', [], new Error('claude.exe is in use'))
    const resultat = await mettreAJourSiPublie(deps)
    expect(resultat).toMatchObject({ issue: 'echec', detail: 'claude.exe is in use' })
  })

  it('signale une mise à jour qui n’a rien changé', async () => {
    const deps = poste('2.1.353', '2.1.354', ['claude-opus-5-5'], {
      version: '2.1.353',
      modeles: ['claude-opus-5-5']
    })
    expect((await mettreAJourSiPublie(deps)).issue).toBe('sans-effet')
  })

  it('version publiée illisible : tente quand même, comme la fenêtre de l’app', async () => {
    const deps = poste('2.1.353', undefined, [], { version: '2.1.354', modeles: [] })
    expect((await mettreAJourSiPublie(deps)).issue).toBe('mis-a-jour')
  })

  it('après la mise à jour, l’app ouverte relit sa liste et Opus 5.6 y apparaît', async () => {
    const anciens = ['claude-opus-5', 'claude-opus-5-5']
    const deps = poste(
      '2.1.353',
      '2.1.354',
      anciens,
      { version: '2.1.354', modeles: [...anciens, 'claude-opus-5-6'] },
      anciens
    )
    const resultat = await mettreAJourSiPublie(deps)
    expect(resultat.app).toEqual({ apparus: ['claude-opus-5-6'], manquants: [] })
    expect(deps.relectures).toBe(1)
  })

  it('déjà à jour mais installé hors de l’app (cas réel du 2026-12-21) : l’app se relit', async () => {
    const binaire = ['claude-opus-5-5', 'claude-opus-5-6']
    const deps = poste('2.1.354', '2.1.354', binaire, undefined, ['claude-opus-5-5'])
    const resultat = await mettreAJourSiPublie(deps)
    expect(resultat).toMatchObject({ issue: 'a-jour', app: { apparus: ['claude-opus-5-6'] } })
    expect(deps.appels).toBe(0)
  })

  it('app déjà complète : aucune relecture forcée', async () => {
    const binaire = ['claude-opus-5-6']
    const deps = poste('2.1.354', '2.1.354', binaire, undefined, binaire)
    expect((await mettreAJourSiPublie(deps)).app).toEqual({ apparus: [], manquants: [] })
    expect(deps.relectures).toBe(0)
  })

  it('app lancée sur un ancien code : dit ce qui MANQUE au lieu de « avait déjà tout »', async () => {
    // Vécu le 2026-12-21 : l'app, lancée la veille, relisait le binaire sans savoir y trouver
    // Sonnet 5.6. `claude-opus-4-0` n'est pas un manque : même nom à l'écran que `claude-opus-4`.
    const ids = ['claude-opus-4', 'claude-opus-4-0', 'claude-opus-5-6', 'claude-sonnet-5-6']
    const deps = poste('2.1.354', '2.1.354', ids)
    deps.listeApp = async () => ['claude-opus-4', 'claude-opus-5-6']
    expect((await mettreAJourSiPublie(deps)).app).toEqual({
      apparus: [],
      manquants: ['claude-sonnet-5-6']
    })
  })

  it('aucune app jointe : le résultat le dit sans échouer', async () => {
    const deps = poste('2.1.353', '2.1.354', [], {
      version: '2.1.354',
      modeles: ['claude-opus-5-6']
    })
    const resultat = await mettreAJourSiPublie(deps)
    expect(resultat.issue).toBe('mis-a-jour')
    expect(resultat.app).toBeUndefined()
  })

  it('outils purs', () => {
    expect(modelesGagnes(['a', 'c'], ['c', 'b', 'a', 'd'])).toEqual(['b', 'd'])
    expect(derniereLigne('ligne 1\r\n\r\n  fin  \n')).toBe('fin')
    expect(derniereLigne('')).toBe('')
  })
})
