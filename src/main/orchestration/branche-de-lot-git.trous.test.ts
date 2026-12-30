import { describe, expect, it } from 'vitest'
import { ouvrirLaBrancheDuLot, retirerLaBrancheDuLot } from './branche-de-lot-git'

/** Un faux git qui note chaque commande et échoue sur celles qu'on lui nomme. */
function git(pannes: Record<string, unknown> = {}, reponses: Record<string, string> = {}) {
  const appels: string[] = []
  const runGit = async (args: string[], cwd?: string): Promise<string> => {
    const ligne = args.join(' ')
    appels.push(`${cwd} : ${ligne}`)
    for (const [debut, panne] of Object.entries(pannes)) if (ligne.startsWith(debut)) throw panne
    return reponses[args[0]] ?? ''
  }
  return { appels, runGit: runGit as Parameters<typeof ouvrirLaBrancheDuLot>[0]['runGit'] }
}
const lot = { depot: 'D:/depot', dossier: 'D:/copie', branche: 'lot-1', base: 'origin/dev' }
const FETCH = 'D:/depot : fetch --quiet origin'
const SONDE = 'D:/depot : rev-parse --verify --quiet refs/heads/lot-1'
const neuve = { 'rev-parse --verify': new Error('absente') }

describe('ouvrir la copie d’un lot', () => {
  it('base distante : rafraîchie d’abord, puis la branche neuve part d’elle', async () => {
    const g = git(neuve)
    expect(await ouvrirLaBrancheDuLot({ ...lot, runGit: g.runGit, existe: () => false })).toEqual({
      ok: true,
      dossier: 'D:/copie',
      deja: false
    })
    expect(g.appels).toEqual([
      FETCH,
      SONDE,
      'D:/depot : worktree add --no-track -b lot-1 D:/copie origin/dev'
    ])
  })

  it('le rafraîchissement échoue : refus nommé, aucune copie ouverte sur une base périmée', async () => {
    const stderr = 'fatal: ligne 1\nligne 2\nligne 3\nligne 4\n'
    const g = git({ fetch: Object.assign(new Error('Command failed'), { stderr }) })
    expect(await ouvrirLaBrancheDuLot({ ...lot, runGit: g.runGit, existe: () => false })).toEqual({
      ok: false,
      erreur:
        'git fetch origin a échoué (fatal: ligne 1 ligne 2 ligne 3) : la base origin/dev serait périmée.'
    })
    expect(g.appels).toEqual([FETCH])
  })

  it('base locale : aucun appel au distant ; branche déjà là : reprise telle quelle', async () => {
    const g = git()
    await ouvrirLaBrancheDuLot({ ...lot, base: 'dev', runGit: g.runGit, existe: () => false })
    expect(g.appels).toEqual([SONDE, 'D:/depot : worktree add D:/copie lot-1'])
  })

  it.each<[string, unknown, string]>([
    ['sa sortie d’erreur', { stderr: ' verrou ', message: 'autre' }, 'verrou'],
    ['à défaut, son message', { stderr: ' ', message: 'refusé' }, 'refusé'],
    ['à défaut, l’erreur brute', 'panne nue', 'panne nue']
  ])('git refuse la copie : l’erreur porte %s', async (_nom, panne, attendu) => {
    const g = git({ worktree: panne })
    expect(await ouvrirLaBrancheDuLot({ ...lot, runGit: g.runGit, existe: () => false })).toEqual({
      ok: false,
      erreur: `git worktree add D:/copie lot-1 a échoué : ${attendu}`
    })
  })

  it('dossier déjà là : repris sur sa branche, refusé sur une autre ou illisible', async () => {
    const ouvrir = (g: ReturnType<typeof git>) =>
      ouvrirLaBrancheDuLot({ ...lot, runGit: g.runGit, existe: () => true })
    const sienne = git({}, { 'rev-parse': 'lot-1\n' })
    expect(await ouvrir(sienne)).toEqual({ ok: true, dossier: 'D:/copie', deja: true })
    expect(sienne.appels).toEqual(['D:/copie : rev-parse --abbrev-ref HEAD'])
    for (const [g, tete] of [
      [git({}, { 'rev-parse': 'main\n' }), 'main'],
      [git({ 'rev-parse': new Error('pas un dépôt') }), 'illisible']
    ] as const) {
      expect(await ouvrir(g)).toMatchObject({
        ok: false,
        erreur: expect.stringContaining(`(tête : ${tete})`)
      })
      expect(g.appels).toHaveLength(1)
    }
  })

  it('même dépôt, deux écritures de son chemin : un geste à la fois, même après un échec', async () => {
    const suite: string[] = []
    const lent =
      (nom: string): Parameters<typeof ouvrirLaBrancheDuLot>[0]['runGit'] =>
      async (args) => {
        suite.push(`${nom} commence`)
        await new Promise((r) => setTimeout(r, 5))
        suite.push(`${nom} finit`)
        if (args[0] === 'worktree') throw new Error('non')
        return ''
      }
    const e = { ...lot, base: 'dev', existe: () => false }
    await Promise.all([
      ouvrirLaBrancheDuLot({ ...e, depot: 'D:\\File\\', runGit: lent('un') }),
      ouvrirLaBrancheDuLot({ ...e, depot: 'd:/file', runGit: lent('deux') })
    ])
    expect(suite.map((s) => s.split(' ')[0])).toEqual([
      ...Array(4).fill('un'),
      ...Array(4).fill('deux')
    ])
  })
})

describe('retirer la copie d’un lot', () => {
  it('absente : rien à faire ; propre : retirée sans forcer ; modifiée : gardée, avec la raison', async () => {
    const retirer = (g: ReturnType<typeof git>, la: boolean) =>
      retirerLaBrancheDuLot({ ...lot, runGit: g.runGit, existe: () => la })
    const g = git()
    expect(await retirer(g, false)).toEqual({ ok: true, fait: 'absente' })
    expect(g.appels).toEqual([])
    expect(await retirer(g, true)).toEqual({ ok: true, fait: 'retiree' })
    expect(g.appels).toEqual(['D:/depot : worktree remove D:/copie'])
    expect(await retirer(git({ worktree: new Error('fichiers modifiés') }), true)).toEqual({
      ok: false,
      raison: 'fichiers modifiés'
    })
  })
})
