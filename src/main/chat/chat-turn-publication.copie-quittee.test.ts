import { controlesReussis } from './controles-de-publication.test-helpers'
import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ouvrirLaCopieDeTache } from '../copies/copie-de-tache'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { GitRunner } from '../runs/run-autoclose'
import {
  photographierDebutDeTour,
  publierLaCopieQuitteeDuFil,
  publierTourDeChat
} from './chat-turn-publication'
import type { TravailEnAttente } from '../verify/controles-de-publication'

/*
 * UN FIL SORTI DE SA COPIE Y LAISSE DU TRAVAIL : IL ENTRE QUAND MÊME DANS LE DÉPÔT DE LA COPIE.
 *
 * Vécu le 20/11/2026 (conv-2020) : le fil avait sa copie d'un dépôt de l'utilisateur, puis il est passé sur
 * le dossier d'Autowin pour corriger l'app. Au tour suivant, il a écrit une fonctionnalité dans sa copie
 * (`copies-de-taches/conv-2020`), chemin qu'il connaissait encore. La fin de tour ne publiait que le
 * dossier DU TOUR (Autowin, commit 85e47c405, sans ces fichiers) et le ménage horaire ne refait que les
 * entrées déjà refusées : le code est resté hors du dépôt, puis une mise en ligne faite depuis la copie
 * d'un autre fil l'a fait disparaître de la version publiée.
 *
 * Contrôles négatifs : un tour qui travaille DANS sa copie passe déjà par la porte habituelle (pas une
 * seconde fois ici), et une copie quittée sans écart ne fait aucun commit.
 */

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const run = promisify(execFile)
const realGit: GitRunner = async (args, cwd) => (await run('git', args, { cwd })).stdout
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', args, { cwd })).stdout.trim()

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) supprimerArbre(d)
})

const DEBUT = 1_000_000

async function depotTemoin(
  racine: string,
  nom: string
): Promise<{ depot: string; distant: string }> {
  const depot = join(racine, nom)
  const distant = join(racine, `${nom}-distant.git`)
  mkdirSync(depot)
  await run('git', ['init', '--bare', distant])
  await run('git', ['init', '-b', 'travail'], { cwd: depot })
  await run('git', ['config', 'user.email', 't@t.t'], { cwd: depot })
  await run('git', ['config', 'user.name', 'T'], { cwd: depot })
  await run('git', ['config', 'commit.gpgsign', 'false'], { cwd: depot })
  writeFileSync(join(depot, 'partage.ts'), 'export const partage = 0\n')
  await run('git', ['add', '-A'], { cwd: depot })
  await run('git', ['commit', '-m', 'base'], { cwd: depot })
  await run('git', ['remote', 'add', 'origin', distant], { cwd: depot })
  await run('git', ['push', 'origin', 'travail'], { cwd: depot })
  return { depot, distant }
}

/** L'app (`appli`), le dépôt métier (`metier`) et la copie de `metier` notée sur le fil conv-R. */
async function filSortiDeSaCopie(): Promise<{
  appli: { depot: string; distant: string }
  metier: { depot: string; distant: string }
  copie: string
  dossierDeDonnees: string
}> {
  const racine = realpathSync(mkdtempSync(join(tmpdir(), 'autowin-copie-quittee-')))
  dirs.push(racine)
  const appli = await depotTemoin(racine, 'appli')
  const metier = await depotTemoin(racine, 'metier')
  const dossierDeDonnees = join(racine, 'donnees')
  const ouverte = await ouvrirLaCopieDeTache({
    dossierDeDonnees,
    depot: metier.depot,
    tache: 'conv-R',
    sansDistant: true
  })
  if (!ouverte.ok) throw new Error(ouverte.raison)
  return { appli, metier, copie: ouverte.chemin, dossierDeDonnees }
}

const porteDe = (
  depot: string,
  dossierDeDonnees: string
): Parameters<typeof publierLaCopieQuitteeDuFil>[0]['porte'] => ({
  depot,
  dossierDeDonnees,
  publication: {
    ouvrir: async () => {
      throw new Error('la file de publication ne doit pas servir à une copie de la racine unique')
    },
    fermer: async () => undefined
  }
})

describe.each(['active', 'quittée'])('Git simulé — copie %s', (etat) => {
  it.each(['interdit', 'copie absente', 'tests rouges', 'retrait', 'vérifié', 'sans push'])(
    'ne fait entrer que le contenu autorisé et contrôlé (%s)',
    async (cas) => {
      const depot = mkdtempSync(join(tmpdir(), 'copie-simulee-'))
      dirs.push(depot)
      const copie = join(depot, 'travail')
      mkdirSync(copie)
      const fichier = join(copie, 'code.ts')
      writeFileSync(fichier, 'local')
      const commun = join(depot, '.git')
      const git = vi.fn<GitRunner>(async (args, cwd) => {
        if (args.includes('--abbrev-ref')) return [join(commun, 'copie'), commun, 'HEAD'].join('\n')
        if (args.includes('--git-common-dir')) return commun
        if (args.includes('--show-toplevel')) return cwd
        if (args.includes('--git-path')) return join(copie, 'index')
        if (args.includes('--numstat')) return '1\t0\tcode.ts\0'
        if (args.includes('write-tree')) return 'source'
        if (args.includes('commit-tree')) return 'passage'
        if (args.includes('merge-tree')) return 'fusion'
        if (args[0] === 'rev-parse' || args[0] === 'merge-base') return 'base'
        if (['read-tree', 'add', 'update-ref', '-c'].includes(args[0])) return ''
        throw new Error('Commande inattendue : ' + args.join(' '))
      })
      const fermer = vi.fn(async (agentId: string, publier: boolean) =>
        publier ? { agentId, outcome: 'merged' as const, committed: true } : undefined
      )
      let interdit = cas === 'interdit'
      const verifier = vi.fn(async () => {
        interdit = cas === 'retrait'
        return cas === 'tests rouges'
          ? {
              statut: 'echec' as const,
              commande: 'vitest',
              testsEnEchec: ['code'],
              detail: 'échec'
            }
          : controlesReussis.verifierAvantPublication()
      })
      const publier = etat === 'active' ? publierTourDeChat : publierLaCopieQuitteeDuFil
      const rapport = await publier({
        conversationId: 'conv-R',
        turnId: 'tour',
        request: 'Corrige',
        langueDuCompteRendu: 'fr',
        debut: { repo: etat === 'active' ? copie : depot, startedAt: DEBUT, dirty: [] },
        copie,
        traces: [],
        runGit: git,
        refusDePublication: () =>
          cas === 'sans push' ? 'Sans push' : interdit ? 'Sans commit ni push' : undefined,
        ...(cas === 'sans push' ? { refusLocal: () => undefined } : {}),
        porte: { depot, publication: { ouvrir: async () => join(depot, 'publication'), fermer } },
        ouvrirCopie: async () => {
          if (cas === 'copie absente') throw new Error('copie occupée')
          return { chemin: join(depot, 'verification'), fermer: async () => {} }
        },
        verifierAvantPublication: verifier
      })
      // Entrer dans la branche locale n'envoie rien : « sans push » ne retient pas le travail.
      const nombre = ['vérifié', 'sans push'].includes(cas) ? 1 : 0
      expect(git.mock.calls.filter(([args]) => args.includes('push'))).toHaveLength(0)
      if (cas === 'interdit') expect(git).not.toHaveBeenCalled()
      expect(verifier).toHaveBeenCalledTimes(cas === 'interdit' || cas === 'copie absente' ? 0 : 1)
      expect(git.mock.calls.filter(([args]) => args.includes('commit'))).toHaveLength(nombre)
      expect(git.mock.calls.filter(([args]) => args.includes('update-ref'))).toHaveLength(nombre)
      expect(fermer.mock.calls.filter(([, entree]) => entree)).toHaveLength(nombre)
      expect(rapport?.project).toMatchObject(
        nombre
          ? { status: 'committed', files: 1 }
          : {
              status: 'skipped',
              reason:
                cas === 'tests rouges'
                  ? 'tests-rouges'
                  : cas === 'copie absente'
                    ? 'controle-indisponible'
                    : 'publication-interdite'
            }
      )
      expect(readFileSync(fichier, 'utf8')).toBe('local')
    }
  )
})

describe('fil sorti de sa copie — le travail laissé dedans entre dans le dépôt de la copie', () => {
  it.each([
    ['active', false],
    ['quittée', false],
    ['active', true],
    ['quittée', true]
  ])(
    'un contrôle absent retient la copie %s jusqu’au contrôle de la fusion (un autre fil entré entre-temps : %s)',
    async (etat, autreEntre) => {
      const { appli, metier, copie, dossierDeDonnees } = await filSortiDeSaCopie()
      const avant = await git(metier.depot, 'rev-parse', 'HEAD')
      const debut = await photographierDebutDeTour(
        etat === 'active' ? copie : appli.depot,
        realGit,
        DEBUT
      )
      writeFileSync(join(copie, 'Regles.cs'), 'class A {}\n')
      const attendre = vi.fn<(travail: TravailEnAttente) => void>()
      const entree = {
        conversationId: 'conv-R',
        turnId: 'tour',
        request: 'Corrige',
        debut,
        traces: [],
        copie,
        attendre,
        runGit: realGit,
        porte: porteDe(metier.depot, dossierDeDonnees)
      }
      const publier = etat === 'active' ? publierTourDeChat : publierLaCopieQuitteeDuFil
      const refus = await publier(entree)
      expect(refus?.project).toMatchObject({
        status: 'skipped',
        reason: 'controle-indisponible',
        detail: expect.stringMatching(/nouvel essai automatique, une fois/)
      })
      expect(attendre).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          copie: etat === 'active' ? debut.repo : copie,
          controle: 'tests'
        })
      )
      expect(await git(metier.depot, 'rev-parse', 'HEAD')).toBe(avant)
      expect(readFileSync(join(copie, 'Regles.cs'), 'utf8')).toBe('class A {}\n')
      if (autreEntre) {
        writeFileSync(join(metier.depot, 'Autre.cs'), 'class B {}\n')
        await git(metier.depot, 'add', 'Autre.cs')
        await git(metier.depot, 'commit', '-q', '-m', 'un autre fil')
      }
      const verifier = vi.fn(async (racine: string) => {
        // La reprise juge la fusion avec la branche d'aujourd'hui, pas celle du premier refus.
        expect(existsSync(join(racine, 'Autre.cs'))).toBe(autreEntre)
        expect(racine).not.toBe(copie)
        expect(racine).not.toBe(metier.depot)
        // Les fins de ligne de la copie de vérification suivent les filtres Git du poste.
        expect(await git(racine, 'hash-object', '--', 'Regles.cs')).toBe(
          await git(copie, 'hash-object', '--', 'Regles.cs')
        )
        return controlesReussis.verifierAvantPublication()
      })
      const suite = await publier({
        ...entree,
        ...controlesReussis,
        reprise: attendre.mock.calls[0]![0],
        verifierAvantPublication: verifier
      })
      expect(suite?.project, JSON.stringify(suite?.project)).toMatchObject({
        status: 'committed',
        files: 1
      })
      expect(verifier).toHaveBeenCalledOnce()
      expect(attendre).toHaveBeenCalledOnce()
      expect(await git(metier.depot, 'show', 'HEAD:Regles.cs')).toBe('class A {}')
    }
  )
  it('rejoue conv-2020 : tour parti du dossier de l’app, fichiers écrits dans la copie du métier', async () => {
    const { appli, metier, copie, dossierDeDonnees } = await filSortiDeSaCopie()
    const teteAppliAvant = await git(appli.depot, 'rev-parse', 'HEAD')
    const distantMetierAvant = await git(metier.distant, 'rev-parse', 'travail')
    // Le fil travaille maintenant dans le dossier de l'app : c'est de là que part son tour.
    const debut = await photographierDebutDeTour(appli.depot, realGit, DEBUT)
    writeFileSync(join(copie, 'Regles.cs'), 'class PropositionsDeRenvoi {}\n')

    const rapport = await publierLaCopieQuitteeDuFil({
      ...controlesReussis,
      conversationId: 'conv-R',
      turnId: 'tour-R-0002',
      request: 'propose les prochaines dates réelles',
      debut,
      copie,
      runGit: realGit,
      porte: porteDe(metier.depot, dossierDeDonnees)
    })

    expect(rapport?.project).toMatchObject({ status: 'committed', files: 1 })
    expect(await git(metier.depot, 'show', 'travail:Regles.cs')).toBe(
      'class PropositionsDeRenvoi {}'
    )
    // Commit local seulement, et rien dans l'app.
    expect(await git(metier.distant, 'rev-parse', 'travail')).toBe(distantMetierAvant)
    expect(await git(appli.depot, 'rev-parse', 'HEAD')).toBe(teteAppliAvant)
  })

  it('un tour qui travaille DANS sa copie est laissé à la porte habituelle', async () => {
    const { metier, copie, dossierDeDonnees } = await filSortiDeSaCopie()
    const teteMetierAvant = await git(metier.depot, 'rev-parse', 'travail')
    const debut = await photographierDebutDeTour(copie, realGit, DEBUT)
    writeFileSync(join(copie, 'Regles.cs'), 'class A {}\n')

    const rapport = await publierLaCopieQuitteeDuFil({
      ...controlesReussis,
      conversationId: 'conv-R',
      turnId: 'tour-R-0003',
      request: 'ajoute A',
      debut,
      copie,
      runGit: realGit,
      porte: porteDe(metier.depot, dossierDeDonnees)
    })

    expect(rapport).toBeUndefined()
    expect(await git(metier.depot, 'rev-parse', 'travail')).toBe(teteMetierAvant)
  })

  it('une copie quittée sans écart ne fait aucun commit', async () => {
    const { appli, metier, copie, dossierDeDonnees } = await filSortiDeSaCopie()
    const teteMetierAvant = await git(metier.depot, 'rev-parse', 'travail')
    const debut = await photographierDebutDeTour(appli.depot, realGit, DEBUT)

    const rapport = await publierLaCopieQuitteeDuFil({
      ...controlesReussis,
      conversationId: 'conv-R',
      turnId: 'tour-R-0004',
      request: 'question sans écriture',
      debut,
      copie,
      runGit: realGit,
      porte: porteDe(metier.depot, dossierDeDonnees)
    })

    expect(rapport).toBeUndefined()
    expect(await git(metier.depot, 'rev-parse', 'travail')).toBe(teteMetierAvant)
  })

  it('aucune copie notée, ou une copie disparue : rien', async () => {
    const { appli, metier, dossierDeDonnees } = await filSortiDeSaCopie()
    const debut = await photographierDebutDeTour(appli.depot, realGit, DEBUT)
    for (const copie of [undefined, join(dossierDeDonnees, 'absente')]) {
      const rapport = await publierLaCopieQuitteeDuFil({
        ...controlesReussis,
        conversationId: 'conv-R',
        turnId: 'tour-R-0005',
        request: 'rien',
        debut,
        copie,
        runGit: realGit,
        porte: porteDe(metier.depot, dossierDeDonnees)
      })
      expect(rapport).toBeUndefined()
    }
  })
})
