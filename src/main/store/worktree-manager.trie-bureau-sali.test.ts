import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { racineDe, git, nettoyerRacines, tempRepo } from './worktree-manager.test-helpers'
import { WorktreeManager } from './worktree-manager'

/**
 * LE QUATRIEME GISEMENT N'OBEISSAIT PAS AU VERDICT.
 *
 * `travauxNonPublies` recense aussi les bureaux SALIS — du travail jamais committe. Ce gisement-la
 * ignorait le verdict TRIE : marquer ne le refermait pas, et le bandeau repassait identique. La
 * cause : le marquage porte un SHA, or un bureau sali n'a pas de commit a lui — son HEAD est celui
 * de la base et il ne bouge pas.
 *
 * Le marquage porte donc l'EMPREINTE du diff non committe. Consequence exigee : un bureau trie
 * puis RE-MODIFIE ressort a nouveau, sinon on aurait remplace un bandeau qui crie par un bandeau
 * qui se tait.
 */
describe('WorktreeManager — un bureau SALI trie se tait, et ressort des qu’il rebouge', () => {
  afterEach(() => nettoyerRacines())

  function bureauSali(): { wm: WorktreeManager; bureau: string } {
    const repo = tempRepo()
    const racine = join(repo, '.autowin-data', 'worktrees')
    mkdirSync(racine, { recursive: true })
    const bureau = join(racine, 'agent__run-sali-1')
    git(repo, 'worktree', 'add', '-q', '--detach', bureau, 'HEAD')
    writeFileSync(join(bureau, 'livrable.txt'), 'travail jamais committé\n')
    return {
      wm: new WorktreeManager({
        racineCopiesDeTaches: racineDe(racine),
        baseRepo: repo,
        worktreeRoot: racine
      }),
      bureau
    }
  }

  it('le marquage referme le bureau sali — et rien n’est supprime', () => {
    const { wm, bureau } = bureauSali()
    expect(wm.travauxNonPublies()).toContain('run-sali-1')

    expect(wm.marquerTravailTrie('run-sali-1')).toBe(true)

    expect(wm.travauxNonPublies()).not.toContain('run-sali-1')
    // Le travail existe toujours : marquer n'efface pas.
    expect(git(bureau, 'status', '--porcelain')).not.toBe('')
  })

  it('un bureau sali RE-MODIFIE apres le tri ressort de lui-meme', () => {
    const { wm, bureau } = bureauSali()
    wm.marquerTravailTrie('run-sali-1')
    expect(wm.travauxNonPublies()).not.toContain('run-sali-1')

    // Le HEAD n'a pas bouge : seul le diff change. C'est exactement ce que l'empreinte doit voir.
    writeFileSync(join(bureau, 'livrable.txt'), 'travail repris, plus complet\n')

    expect(wm.travauxNonPublies()).toContain('run-sali-1')
  })

  it('un fichier NON SUIVI reecrit change aussi l’empreinte', () => {
    const { wm, bureau } = bureauSali()
    const avant = wm.empreinteBureauSali('run-sali-1')
    writeFileSync(join(bureau, 'livrable.txt'), 'autre contenu, meme nom\n')
    expect(wm.empreinteBureauSali('run-sali-1')).not.toBe(avant)
    expect(avant).toMatch(/^[0-9a-f]{64}$/)
  })

  /*
   * MESURE le 2026-12-03 (conv-2321 puis conv-2324) : le travail sali d'un depot de l'utilisateur,
   * marque TRIE, revenait dans la liste un quart d'heure plus tard. Le dossier des copies est
   * COMMUN a tous les depots, donc le gestionnaire du dossier principal (premier interroge)
   * trouvait la copie sale d'un AUTRE depot, posait l'empreinte dans SA propre config et repondait
   * « marque » : le gestionnaire du depot qui recense ce travail n'etait jamais interroge.
   */
  it('un depot ne marque pas la copie salie d’un AUTRE depot qui partage le dossier des copies', () => {
    const principal = tempRepo()
    const autre = tempRepo()
    const racine = join(principal, '.autowin-data', 'worktrees')
    mkdirSync(racine, { recursive: true })
    const bureau = join(racine, 'agent__run-etranger-1')
    git(autre, 'worktree', 'add', '-q', '--detach', bureau, 'HEAD')
    writeFileSync(join(bureau, 'livrable.txt'), 'travail de l’autre dépôt\n')
    const gestionnaire = (baseRepo: string): WorktreeManager =>
      new WorktreeManager({
        racineCopiesDeTaches: racineDe(racine),
        baseRepo,
        worktreeRoot: racine
      })
    const duPrincipal = gestionnaire(principal)
    const deLAutre = gestionnaire(autre)
    expect(deLAutre.travauxNonPublies()).toContain('run-etranger-1')

    expect(duPrincipal.marquerTravailTrie('run-etranger-1')).toBe(false)
    expect(readFileSync(join(principal, '.git', 'config'), 'utf8')).not.toContain('run-etranger-1')

    expect(deLAutre.marquerTravailTrie('run-etranger-1')).toBe(true)
    // Jumeau : le verdict s'écrit bien à cet endroit quand la copie est à soi.
    expect(readFileSync(join(autre, '.git', 'config'), 'utf8')).toContain('run-etranger-1')
    expect(deLAutre.travauxNonPublies()).not.toContain('run-etranger-1')
  })

  it('le menage qui commite un bureau trie garde le verdict sur ce commit', () => {
    const { wm } = bureauSali()
    wm.marquerTravailTrie('run-sali-1')

    expect(wm.preserverEtLiberer('run-sali-1').outcome).toBe('preserve-et-libere')

    expect(wm.travauxNonPublies()).not.toContain('run-sali-1')
  })

  it('un bureau trie puis RE-MODIFIE ressort apres le menage', () => {
    const { wm, bureau } = bureauSali()
    wm.marquerTravailTrie('run-sali-1')
    writeFileSync(join(bureau, 'livrable.txt'), 'travail repris, plus complet\n')

    expect(wm.preserverEtLiberer('run-sali-1').outcome).toBe('preserve-et-libere')

    expect(wm.travauxNonPublies()).toContain('run-sali-1')
  })

  it('oublier le verdict fait ressortir le bureau sali', () => {
    const { wm } = bureauSali()
    wm.marquerTravailTrie('run-sali-1')
    expect(wm.travauxNonPublies()).not.toContain('run-sali-1')
    expect(wm.oublierTravailTrie('run-sali-1')).toBe(true)
    expect(wm.travauxNonPublies()).toContain('run-sali-1')
  })
})
