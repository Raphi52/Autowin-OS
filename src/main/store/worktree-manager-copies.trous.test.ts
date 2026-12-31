import '../fichiers/disque-en-memoire.test-helpers'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { encoderCheminCli } from './historique-cli-copie'
import {
  cleanupAgentWorktree,
  deleteRecoveryRefIfExpected,
  headAdvance
} from './worktree-manager-copies'

/**
 * Retirer la copie d'un agent est une suppression : des défauts introduits exprès
 * (`scripts/defauts-injectes.mjs`) y passaient sans qu'un test rougisse. Chaque branche a son cas ici.
 */

/** Les déplacements que Windows refuse : un programme tient encore un fichier du dossier. */
const verrou = vi.hoisted(() => ({ tient: (_depuis: string): boolean => false }))
vi.mock('node:fs', async (original) => {
  const reel = await original<typeof import('node:fs')>()
  return {
    ...reel,
    renameSync: (depuis: string, vers: string) => {
      if (verrou.tient(String(depuis)))
        throw Object.assign(new Error('EBUSY : dossier tenu'), { code: 'EBUSY' })
      reel.renameSync(depuis, vers)
    }
  }
})

/** Le retrait purge aussi l'historique du CLI sous le profil : jamais celui de la personne qui joue les tests. */
vi.mock('node:os', async (original) => {
  const reel = await original<typeof import('node:os')>()
  return { ...reel, homedir: () => join(reel.tmpdir(), 'autowin-trous-profil-absent') }
})

const dossiers: string[] = []
afterEach(() => {
  verrou.tient = () => false
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
})

describe('retirer la copie d’un agent — un travail qui avance pendant le retrait n’est jamais perdu', () => {
  const ATTENDU = 'a'.repeat(40)
  const AVANCE = 'b'.repeat(40)
  const BRANCHE = 'autowin/recovery/agent-1'
  const REOUVERTE = `-c core.longpaths=true worktree add <copie> ${BRANCHE}`
  type Moteur = ThisParameterType<typeof cleanupAgentWorktree>

  /** Le moteur de copies, réduit à ce que le retrait lui demande ; chaque geste git est noté. */
  function retirer(surcharge: Record<string, unknown> = {}): {
    resultat: ReturnType<typeof cleanupAgentWorktree>
    gestes: string[]
    copie: string
    supprimee: ReturnType<typeof vi.fn>
  } {
    const donnees = mkdtempSync(join(tmpdir(), 'autowin-trous-retrait-'))
    dossiers.push(donnees)
    const racine = join(donnees, 'worktrees', 'depot')
    mkdirSync(racine, { recursive: true })
    const copie = join(racine, 'agent-1')
    mkdirSync(copie)
    const gestes: string[] = []
    const supprimee = vi.fn(() => ({ deleted: true, advanced: false, files: [] }))
    const moteur = {
      worktreeRoot: racine,
      baseRepo: racine,
      tryGitFn: (_dossier: string, args: string[]) => {
        gestes.push(args.join(' ').replaceAll(copie, '<copie>'))
        return { code: 0, stdout: '', stderr: '' }
      },
      headAdvance: () => ({ advanced: false, files: [] }),
      unpublishedFiles: () => [],
      cleanupWorktree: (chemin: string) => {
        supprimerArbre(chemin)
        return { ok: true }
      },
      git: () => ATTENDU,
      apporteQuelqueChose: () => false,
      deleteRecoveryRefIfExpected: supprimee,
      ...surcharge
    } as unknown as Moteur
    const resultat = cleanupAgentWorktree.call(moteur, 'agent-1', copie, ATTENDU)
    return { resultat, gestes, copie, supprimee }
  }

  it('rien n’a bougé : la copie part, sa branche de secours aussi', () => {
    const { resultat, gestes, copie, supprimee } = retirer()
    expect(resultat).toEqual({ ok: true, advanced: false, files: [] })
    expect(existsSync(copie)).toBe(false)
    expect(gestes).not.toContain(REOUVERTE)
    expect(supprimee).toHaveBeenCalledExactlyOnceWith(BRANCHE, ATTENDU)
  })

  it('la branche a avancé pendant le retrait : la copie est rouverte et les fichiers sont nommés', () => {
    const { resultat, gestes, supprimee } = retirer({
      git: (_dossier: string, args: string[]) =>
        args[0] === 'rev-parse' ? AVANCE : 'a.txt\0b.txt\0'
    })
    expect(resultat).toEqual({ ok: false, advanced: true, files: ['a.txt', 'b.txt'] })
    expect(gestes.at(-1)).toBe(REOUVERTE)
    expect(supprimee).not.toHaveBeenCalled()
  })

  it('la branche avance au moment de la supprimer : même issue', () => {
    const { resultat, gestes } = retirer({
      deleteRecoveryRefIfExpected: () => ({ deleted: false, advanced: true, files: ['c.txt'] })
    })
    expect(resultat).toEqual({ ok: false, advanced: true, files: ['c.txt'] })
    expect(gestes.at(-1)).toBe(REOUVERTE)
  })

  it('un commit que rien d’autre ne porte garde sa branche de secours', () => {
    const { resultat, supprimee } = retirer({ apporteQuelqueChose: () => true })
    expect(resultat).toEqual({ ok: true, advanced: false, files: [] })
    expect(supprimee).not.toHaveBeenCalled()
  })

  it('du travail apparu avant ou pendant la mise à l’écart : la copie reste à sa place', () => {
    const avant = retirer({ headAdvance: () => ({ advanced: true, files: ['a.txt'] }) })
    expect(avant.resultat).toEqual({ ok: false, advanced: true, files: ['a.txt'] })
    expect(existsSync(avant.copie)).toBe(true)

    let lectures = 0
    const pendant = retirer({
      headAdvance: () =>
        ++lectures > 1 ? { advanced: true, files: ['a.txt'] } : { advanced: false, files: [] },
      unpublishedFiles: () => ['a.txt', 'neuf.txt']
    })
    expect(pendant.resultat).toEqual({ ok: false, advanced: true, files: ['a.txt', 'neuf.txt'] })
    expect(existsSync(pendant.copie)).toBe(true)
    expect(pendant.gestes.at(-1)).toBe('worktree repair <copie>')
  })

  it.each([
    ['la branche de secours ne se pose pas', 'switch'],
    ['le lien de la copie écartée ne se répare pas', 'repair']
  ])('%s : la copie reste à sa place', (_cas, refuse) => {
    const { resultat, copie } = retirer({
      tryGitFn: (_dossier: string, args: string[]) => ({
        code: args.includes(refuse) ? 1 : 0,
        stdout: '',
        stderr: ''
      })
    })
    expect(resultat).toEqual({ ok: false, advanced: false, files: [] })
    expect(existsSync(copie)).toBe(true)
  })

  it('un retrait raté remet la copie à sa place et nomme ce qu’elle porte', () => {
    let lectures = 0
    const { resultat, copie } = retirer({
      cleanupWorktree: () => ({ ok: false, detail: 'tenue' }),
      ownershipIssue: () => undefined,
      unpublishedFiles: () => (++lectures === 1 ? [] : ['neuf.txt'])
    })
    expect(resultat).toEqual({ ok: false, advanced: false, files: ['neuf.txt'] })
    expect(existsSync(copie)).toBe(true)
  })

  it('un programme tient la copie : rien n’est retiré, et ce qu’elle porte est nommé', () => {
    verrou.tient = (depuis) => depuis.endsWith('agent-1')
    const cleanupWorktree = vi.fn()
    const { resultat, gestes, copie } = retirer({
      cleanupWorktree,
      unpublishedFiles: () => ['neuf.txt']
    })
    expect(resultat).toEqual({ ok: false, advanced: false, files: ['neuf.txt'] })
    expect(existsSync(copie)).toBe(true)
    expect(gestes).toEqual([`switch -C ${BRANCHE}`])
    expect(cleanupWorktree).not.toHaveBeenCalled()
  })

  describe('git a retiré la copie, mais des fichiers tenus restent', () => {
    /** Le retrait à moitié : le reste n'a plus de lien git, `ownershipIssue` le dit. */
    function retirerAMoitie(
      surcharge: Record<string, unknown> = {},
      pendant: (copie: string) => void = () => undefined
    ): ReturnType<typeof retirer> & {
      ecartee: string
      historique: string
      noter: ReturnType<typeof vi.fn>
      echec: ReturnType<typeof vi.fn>
      lireLeReste: ReturnType<typeof vi.fn>
    } {
      let ecartee = ''
      let historique = ''
      const noter = vi.fn(() => true)
      const echec = vi.fn()
      const lireLeReste = vi.fn(() => [])
      const retrait = retirer({
        cleanupWorktree: (chemin: string) => {
          ecartee = chemin
          writeFileSync(join(chemin, 'tenu.exe'), 'x')
          // <données>/worktrees/<dépôt>/<agent> : l'historique du CLI se déduit de cette place.
          const copie = join(chemin, '..', '..', 'agent-1')
          const donnees = join(copie, '..', '..', '..')
          historique = join(
            donnees,
            'claude-accounts',
            'compte-1',
            'projects',
            encoderCheminCli(copie)
          )
          mkdirSync(historique, { recursive: true })
          pendant(copie)
          return { ok: false, detail: 'le dossier survit au retrait' }
        },
        ownershipIssue: () => 'lien git absent',
        noterSuppressionCommencee: noter,
        noterEchecDeBalayage: echec,
        unpublishedFiles: lireLeReste,
        ...surcharge
      })
      return { ...retrait, ecartee, historique, noter, echec, lireLeReste }
    }

    it('le reste reprend son nom, confié au balayage, et le retrait compte comme fait', () => {
      const r = retirerAMoitie()
      expect(r.resultat).toEqual({ ok: true, advanced: false, files: [] })
      expect(readdirSync(r.copie)).toEqual(['tenu.exe'])
      expect(existsSync(r.ecartee)).toBe(false)
      expect(r.noter).toHaveBeenCalledExactlyOnceWith(r.copie)
      expect(r.echec).not.toHaveBeenCalled()
      expect(existsSync(r.historique)).toBe(false)
      expect(r.supprimee).toHaveBeenCalledOnce()
      // Sans lien, git remonterait au dépôt parent : le reste n'est lu qu'avant le retrait, encore lié.
      expect(r.lireLeReste).toHaveBeenCalledExactlyOnceWith(r.ecartee)
    })

    const resteALEcart = (r: ReturnType<typeof retirerAMoitie>, cause: string): void => {
      expect(r.resultat).toEqual({ ok: false, advanced: false, files: [] })
      expect(readdirSync(r.ecartee)).toEqual(['tenu.exe'])
      expect(r.echec).toHaveBeenCalledExactlyOnceWith(
        r.ecartee,
        `reste du retrait non déplacé : ${cause}`
      )
      expect(r.noter).not.toHaveBeenCalled()
      expect(existsSync(r.historique)).toBe(true)
      expect(r.supprimee).not.toHaveBeenCalled()
    }

    it('une copie neuve a repris le nom : elle n’est pas touchée, le reste demeure à l’écart et est nommé', () => {
      const r = retirerAMoitie({}, (copie) => {
        mkdirSync(copie)
        writeFileSync(join(copie, 'neuf.txt'), 'travail neuf')
      })
      resteALEcart(r, `${r.copie} existe déjà`)
      expect(readdirSync(r.copie)).toEqual(['neuf.txt'])
    })

    it('le reste lui-même est tenu : il demeure à l’écart et est nommé', () => {
      verrou.tient = (depuis) => depuis.includes('.quarantine')
      const r = retirerAMoitie()
      resteALEcart(r, 'EBUSY : dossier tenu')
      expect(existsSync(r.copie)).toBe(false)
    })

    it('la fiche de reprise ne s’écrit pas : le retrait n’est pas annoncé fait, l’historique reste', () => {
      const r = retirerAMoitie({ noterSuppressionCommencee: () => false })
      expect(r.resultat).toEqual({ ok: false, advanced: false, files: [] })
      expect(readdirSync(r.copie)).toEqual(['tenu.exe'])
      expect(existsSync(r.historique)).toBe(true)
      expect(r.supprimee).not.toHaveBeenCalled()
    })
  })
})

describe('un commit a-t-il bougé ? — la question posée avant chaque suppression', () => {
  const ATTENDU = 'a'.repeat(40)
  const AVANCE = 'b'.repeat(40)

  it.each([
    ['la même tête : rien n’a avancé', ATTENDU, { advanced: false, files: [] }],
    ['une autre tête : ses fichiers sont nommés', AVANCE, { advanced: true, files: ['a.txt'] }]
  ])('%s', (_cas, tete, attendu) => {
    const moteur = {
      git: (_dossier: string, args: string[]) => (args[0] === 'rev-parse' ? tete : 'a.txt\0')
    } as unknown as ThisParameterType<typeof headAdvance>
    expect(headAdvance.call(moteur, 'copie', ATTENDU)).toEqual(attendu)
  })

  const REF = 'refs/heads/autowin/recovery/agent-1'
  it.each([
    ['elle a disparu : supprimée', 0, undefined, { deleted: true, advanced: false, files: [] }],
    [
      'git échoue et elle est introuvable : jamais annoncée supprimée',
      1,
      undefined,
      { deleted: false, advanced: false, files: [] }
    ],
    [
      'git échoue et elle n’a pas bougé : gardée',
      1,
      ATTENDU,
      { deleted: false, advanced: false, files: [] }
    ],
    [
      'elle porte un autre commit : gardée, ses fichiers sont nommés',
      1,
      AVANCE,
      { deleted: false, advanced: true, files: ['a.txt'] }
    ]
  ])('la branche de secours — %s', (_cas, code, reste, attendu) => {
    const gestes: string[][] = []
    const moteur = {
      baseRepo: 'depot',
      tryGitFn: (_dossier: string, args: string[]) => {
        gestes.push(args)
        if (args[0] === 'update-ref') return { code, stdout: '', stderr: '' }
        if (args[0] === 'diff') return { code: 0, stdout: 'a.txt\0', stderr: '' }
        return { code: reste ? 0 : 1, stdout: reste ? `${reste}\n` : '', stderr: '' }
      }
    } as unknown as ThisParameterType<typeof deleteRecoveryRefIfExpected>
    expect(deleteRecoveryRefIfExpected.call(moteur, 'autowin/recovery/agent-1', ATTENDU)).toEqual(
      attendu
    )
    // Le commit attendu accompagne la suppression : git refuse de lui-même si la branche a bougé.
    expect(gestes[0]).toEqual(['update-ref', '-d', REF, ATTENDU])
  })
})
