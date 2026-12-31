import '../fichiers/disque-en-memoire.test-helpers'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { reprisesDePublication } from '../verify/controles-de-publication'
import {
  messageDeCommit,
  publierSansTour,
  redacteurDeCommit,
  refusDAppartenance,
  titreDuModele,
  vuSeulementEtRefuse,
  type DepsDesCommitsLocaux,
  type DepsSansTour
} from './git-apres-fil-sans-tour'
import type { ProprietaireDeFichier } from '../fichiers/proprietaire-fichier'
import type { GitRunner, PlageDesCommitsLocaux } from '../runs/run-autoclose'

/** Un fichier écrit seul, diff encore le sien : il part. */
function fichier(partiel: Partial<ProprietaireDeFichier> = {}): ProprietaireDeFichier {
  return {
    chemin: 'src/a.ts',
    nonCommite: true,
    fils: [{ conversation: 'conv-1', le: '2026-11-05T06:00:00Z', toi: true, diffInchange: true }],
    copiesDeRun: [],
    copiesDeFil: [],
    amont: { commits: [] },
    resume: '',
    ...partiel
  }
}

function deps(partiel: Partial<DepsSansTour> = {}) {
  const appels: string[][] = []
  const runGit: GitRunner = async (args) => {
    appels.push(args)
    return args[0] === 'ls-files' ? 'src/a.ts\n' : args[0] === 'diff' ? '+ligne' : ''
  }
  const commiter = vi.fn<DepsSansTour['commiter']>(async (message, fichiers, git) => {
    await git(['commit', '--only', '-m', message, '--', ...fichiers], 'D:/depot')
    await git(['push', 'origin', 'abc:main'], 'D:/depot', { env: { ALLOW_MAIN_PUSH: '1' } })
    return { status: 'pushed', branch: 'main', files: fichiers.length, mode: 'direct' }
  })
  const rediger = vi.fn<DepsSansTour['rediger']>(async () => 'fix(chat): le bouton revient')
  const d: DepsSansTour = {
    repo: 'D:/depot',
    runGit,
    proprietaires: async (chemins) => ({
      fichiers: chemins.map((chemin) => fichier({ chemin })),
      copiesDeRunLues: 0,
      copiesDeRunIllisibles: 0,
      copiesDeFilLues: 0,
      copiesDeFilIllisibles: 0
    }),
    typer: async () => ({ statut: 'sans-objet' }),
    verifier: async () => ({ statut: 'vert', commande: 'vitest', testsJoues: 3 }),
    rediger,
    commiter,
    ...partiel
  }
  return { d, appels, commiter, rediger }
}

const passe = { fil: 'conv-1', fichiers: ['src/a.ts'], fils: ['conv-1'], travaux: 0 }

describe('refusDAppartenance — ce qui ne part pas sans tri par contenu', () => {
  const fils = new Set(['conv-1'])
  it('laisse partir un fichier écrit par le seul fil de la passe', () => {
    expect(refusDAppartenance(fichier(), fils)).toBeUndefined()
  })
  it('retient un fichier aussi touché par un autre fil, même si le diff est le nôtre', () => {
    const f = fichier({
      fils: [
        { conversation: 'conv-1', le: '2', toi: true, diffInchange: true },
        { conversation: 'conv-8', le: '1', toi: false, diffInchange: false }
      ]
    })
    expect(refusDAppartenance(f, fils)).toBe('aussi touché par conv-8')
  })
  it('retient un fichier sans fil tracé, retouché hors fil, en copie de run ou changé en amont', () => {
    expect(refusDAppartenance(fichier({ fils: [] }), fils)).toContain('aucun fil')
    expect(
      refusDAppartenance(
        fichier({ fils: [{ conversation: 'conv-1', le: '1', toi: true, diffInchange: false }] }),
        fils
      )
    ).toContain('hors de tout fil')
    expect(
      refusDAppartenance(fichier({ copiesDeRun: [{ run: 'run-x', etat: 'non commité' }] }), fils)
    ).toContain('run-x')
    expect(refusDAppartenance(fichier({ amont: { commits: ['abc x'] } }), fils)).toContain(
      'en amont'
    )
  })
})

describe('titreDuModele — la forme exigée par AGENTS.md, sinon rien', () => {
  it('garde un titre conforme et retire un numéro de fil glissé par le modèle', () => {
    expect(titreDuModele('fix(chat): le bouton revient')).toBe('fix(chat): le bouton revient')
    expect(titreDuModele('`feat(git): publie sans tour (conv-12)`\n')).toBe(
      'feat(git): publie sans tour'
    )
  })
  it('refuse une réponse bavarde, vide ou trop longue', () => {
    expect(titreDuModele('Voici le message : fix(chat): x')).toBeUndefined()
    expect(titreDuModele('')).toBeUndefined()
    expect(titreDuModele(`fix(chat): ${'x'.repeat(120)}`)).toBeUndefined()
  })
  it('met chaque fil dans sa parenthèse, que commitsPublies retrouve', () => {
    expect(messageDeCommit('fix(chat): x', ['conv-1', 'conv-2'])).toBe(
      'fix(chat): x (conv-1) (conv-2)'
    )
  })
})

describe('publierSansTour', () => {
  it.each(['typage', 'tests', 'retrait'])(
    'aucun rattrapage si %s empêche de publier',
    async (cas) => {
      let retrait = false
      const { d, commiter } = deps({
        refusDePublication: () => (retrait ? 'Interdit' : undefined),
        typer: async () =>
          cas === 'typage'
            ? { statut: 'non-verifie', raison: 'tsc absent' }
            : { statut: 'sans-objet' },
        verifier: async () => {
          retrait = cas === 'retrait'
          return cas === 'tests'
            ? { statut: 'non-verifie', raison: 'copie absente' }
            : { statut: 'vert', commande: 'vitest', testsJoues: 1 }
        }
      })
      const issue = await publierSansTour(d, passe)
      expect(issue.publie).toBe(false)
      expect(issue.aTrier[0]).toMatch(/absent|Interdit/)
      expect(commiter).not.toHaveBeenCalled()
    }
  )
  it('commite et pousse avec le titre du petit modèle, et rend les lignes git vraiment lancées', async () => {
    const { d, commiter, rediger } = deps()
    const issue = await publierSansTour(d, passe)
    expect(issue).toMatchObject({ publie: true, aTrier: [], notes: [] })
    expect(commiter.mock.calls[0]![0]).toBe('fix(chat): le bouton revient (conv-1)')
    expect(commiter.mock.calls[0]![1]).toEqual(['src/a.ts'])
    expect(rediger.mock.calls[0]![0]).toContain('+ligne')
    expect(issue.lignesShell).toEqual([
      'git commit --only -m "fix(chat): le bouton revient (conv-1)" -- src/a.ts',
      'ALLOW_MAIN_PUSH=1 git push origin abc:main'
    ])
  })

  it('tout ou rien : un fichier d’un autre fil retient la passe entière, sans commit', async () => {
    const { d, commiter, rediger } = deps({
      proprietaires: async () => ({
        fichiers: [
          fichier(),
          fichier({
            chemin: 'src/b.ts',
            fils: [{ conversation: 'conv-8', le: '1', toi: false, diffInchange: true }]
          })
        ],
        copiesDeRunLues: 0,
        copiesDeRunIllisibles: 0,
        copiesDeFilLues: 0,
        copiesDeFilIllisibles: 0
      })
    })
    const issue = await publierSansTour(d, { ...passe, fichiers: ['src/a.ts', 'src/b.ts'] })
    expect(issue.publie).toBe(false)
    expect(issue.aTrier).toEqual(['src/b.ts : aussi touché par conv-8'])
    expect(commiter).not.toHaveBeenCalled()
    expect(rediger).not.toHaveBeenCalled()
  })

  it('rouge = rien ne part, et la raison est dite', async () => {
    const typage = deps({
      typer: async () => ({
        statut: 'echec',
        projets: [],
        commande: 'tsc',
        erreurs: ['a.ts: TS2304']
      })
    })
    expect((await publierSansTour(typage.d, passe)).aTrier[0]).toContain('typage rouge')
    expect(typage.commiter).not.toHaveBeenCalled()
    const tests = deps({
      verifier: async () => ({
        statut: 'echec',
        commande: 'vitest',
        detail: '1 rouge',
        testsEnEchec: ['a.test.ts']
      })
    })
    expect((await publierSansTour(tests.d, passe)).aTrier[0]).toContain('tests rouges')
    expect(tests.commiter).not.toHaveBeenCalled()
  })

  it('petit modèle en panne ou hors format : titre de secours, et le bandeau le dit', async () => {
    const { d, commiter } = deps({
      rediger: async () => {
        throw new Error('quota')
      }
    })
    const issue = await publierSansTour(d, passe)
    expect(issue.publie).toBe(true)
    expect(commiter.mock.calls[0]![0]).toBe('chore(publication): travail terminé du fil (conv-1)')
    expect(issue.notes[0]).toContain('quota')

    // Hors format : la note cite ce que le modèle a répondu, sinon la panne reste sans cause.
    const bavard = deps({ rediger: async () => ' Voici le message demandé ' })
    const horsFormat = await publierSansTour(bavard.d, passe)
    expect(horsFormat.publie).toBe(true)
    expect(horsFormat.notes[0]).toContain('réponse hors format (« Voici le message demandé »)')
    // Jumeau : un titre conforme part sans aucune note.
    expect((await publierSansTour(deps().d, passe)).notes).toEqual([])
  })

  it('un fichier déjà commité n’a plus rien à publier', async () => {
    const { d, commiter } = deps({
      proprietaires: async () => ({
        fichiers: [fichier({ nonCommite: false })],
        copiesDeRunLues: 0,
        copiesDeRunIllisibles: 0,
        copiesDeFilLues: 0,
        copiesDeFilIllisibles: 0
      })
    })
    expect(await publierSansTour(d, passe)).toEqual({
      publie: false,
      lignesShell: [],
      notes: [],
      aTrier: []
    })
    expect(commiter).not.toHaveBeenCalled()
  })

  it('les travaux d’agents ne se reprennent jamais seuls : ils vont à la note', async () => {
    const { d } = deps()
    const issue = await publierSansTour(d, { ...passe, fichiers: [], travaux: 2 })
    expect(issue.aTrier[0]).toContain('2 travail(s) d’agent')
  })

  it('un plan : chaque lot auteur dans sa parenthèse', async () => {
    const { d, commiter } = deps({
      proprietaires: async () => ({
        fichiers: [
          fichier({ fils: [{ conversation: 'conv-2', le: '2', toi: false, diffInchange: true }] }),
          fichier({
            chemin: 'src/b.ts',
            fils: [{ conversation: 'conv-3', le: '2', toi: false, diffInchange: true }]
          })
        ],
        copiesDeRunLues: 0,
        copiesDeRunIllisibles: 0,
        copiesDeFilLues: 0,
        copiesDeFilIllisibles: 0
      })
    })
    await publierSansTour(d, {
      fil: 'conv-1',
      fichiers: ['src/a.ts', 'src/b.ts'],
      fils: ['conv-1', 'conv-2', 'conv-3'],
      travaux: 0
    })
    expect(commiter.mock.calls[0]![0]).toBe('fix(chat): le bouton revient (conv-2) (conv-3)')
  })

  /*
   * VRAI CAS (05/11/2026) : la découpe de `commands.ts` en `commands/*.ts` — 18 fichiers —
   * est écrite par UN script, en une seconde, à 08:13:00 (07:13:00 UTC). Aucun fil ne les a écrits
   * avec un outil : des fils les ont seulement VUS changer, à la
   * comparaison de fin de tour (`vueParComparaison`, conversation-file-trace-spool.ts). Le refus
   * « aussi touché par conv-1575, conv-1577 » était juste, mais il partait en note `/git`
   * Qui n'avait rien écrit : un tour entier payé pour conclure « rien à publier ».
   */
  const decoupeDeCommands = [
    'src/main/commands/commands.ts',
    'src/main/commands/application.ts',
    'src/main/commands/conversations.ts',
    'src/main/commands/orchestration.ts',
    'src/main/skills/skill-routing.phases-canoniques.test.ts',
    'src/renderer/src/components/chat-auto-mode.ts',
    'src/shared/garde-git-destructeur.ts',
    'src/shared/orchestration-outcome.ts',
    'src/main/commands/arguments.ts',
    'src/main/commands/instantanes.ts',
    'src/main/commands/navigateur-terminal.ts',
    'src/main/commands/orchestration-entrees.ts',
    'src/main/commands/publication.ts',
    'src/main/commands/refus.ts',
    'src/main/commands/rejeu.ts',
    'src/main/commands/skills.ts',
    'src/main/commands/types.ts',
    'src/renderer/src/components/chat-auto-mode.prochaine-demande.test.ts'
  ]
  const vuAFinDeTour = (conversation: string, toi = false) => ({
    conversation,
    le: '2026-11-05T07:13:00.000Z',
    toi,
    diffInchange: true,
    vuSeulement: true as const
  })
  const vusParTroisFils = (chemins: string[]) =>
    chemins.map((chemin) =>
      fichier({
        chemin,
        fils: [
          vuAFinDeTour('conv-1587', true),
          vuAFinDeTour('conv-1577'),
          vuAFinDeTour('conv-1575')
        ]
      })
    )
  const passeDe1587 = {
    fil: 'conv-1587',
    fichiers: decoupeDeCommands,
    fils: ['conv-1587'],
    travaux: 0
  }

  it('pas de note /git pour un fil qui a seulement VU changer les fichiers d’un script (conv-1587)', async () => {
    const typer = vi.fn<DepsSansTour['typer']>(async () => ({ statut: 'sans-objet' }))
    const { d, commiter, rediger } = deps({
      typer,
      proprietaires: async (chemins) => ({
        fichiers: vusParTroisFils(chemins),
        copiesDeRunLues: 8,
        copiesDeRunIllisibles: 0,
        copiesDeFilLues: 0,
        copiesDeFilIllisibles: 0
      })
    })

    const issue = await publierSansTour(d, passeDe1587)

    // aTrier vide = `git-apres-fil.ts` n'annonce aucune note `/git` dans le fil.
    expect(issue).toEqual({ publie: false, lignesShell: [], notes: [], aTrier: [] })
    expect(typer).not.toHaveBeenCalled()
    expect(rediger).not.toHaveBeenCalled()
    expect(commiter).not.toHaveBeenCalled()
  })

  it('garde la note /git quand le fil a VRAIMENT écrit un fichier qu’un autre fil touche aussi', async () => {
    const { d, commiter } = deps({
      proprietaires: async (chemins) => {
        const fichiers = vusParTroisFils(chemins)
        // a écrit ce fichier-là avec un outil (Edit/Write) : c'est son travail.
        fichiers[0] = fichier({
          chemin: fichiers[0]!.chemin,
          fils: [
            {
              conversation: 'conv-1587',
              le: '2026-11-05T07:14:00.000Z',
              toi: true,
              diffInchange: true
            },
            vuAFinDeTour('conv-1575')
          ]
        })
        return {
          fichiers,
          copiesDeRunLues: 0,
          copiesDeRunIllisibles: 0,
          copiesDeFilLues: 0,
          copiesDeFilIllisibles: 0
        }
      }
    })

    const issue = await publierSansTour(d, passeDe1587)

    expect(issue.aTrier).toEqual(['src/main/commands/commands.ts : aussi touché par conv-1575'])
    expect(commiter).not.toHaveBeenCalled()
  })

  it('publie toujours ce qu’un fil a seul vu naître : une commande qui écrit sans nommer le fichier', async () => {
    const { d, commiter } = deps({
      proprietaires: async (chemins) => ({
        fichiers: chemins.map((chemin) =>
          fichier({ chemin, fils: [vuAFinDeTour('conv-1', true)] })
        ),
        copiesDeRunLues: 0,
        copiesDeRunIllisibles: 0,
        copiesDeFilLues: 0,
        copiesDeFilIllisibles: 0
      })
    })

    const issue = await publierSansTour(d, passe)

    expect(issue.publie).toBe(true)
    expect(commiter.mock.calls[0]![1]).toEqual(['src/a.ts'])
  })

  /*
   * VRAI CAS (06/11/2026) : un fil ne fait que répondre à des questions sur
   * ElevenLabs. Pendant son premier tour, (le Quartier, un tour de 20 min encore en cours)
   * écrit `quartier-tenue.ts`, `board-dossier.ts`… Ses Edit/Write n'arrivent au journal des fichiers
   * qu'à la FIN de son appel : la comparaison de fin de tour est donc la seule trace, et
   * la passe lit « conv-1641 seul, diff inchangé ». Typage, tests de 42 fichiers, puis une note
   * « GIT : rien publié » posée au milieu d'une réponse sur les voix — et, tests verts, le travail
   * inachevé serait parti sous le nom.
   */
  it('un fichier seulement VU pendant qu’un autre fil du dépôt a un tour en cours n’est pas au fil (conv-1641)', async () => {
    const typer = vi.fn<DepsSansTour['typer']>(async () => ({ statut: 'sans-objet' }))
    const { d, commiter } = deps({
      typer,
      proprietaires: async (chemins) => ({
        fichiers: chemins.map((chemin) =>
          fichier({ chemin, fils: [vuAFinDeTour('conv-1641', true)] })
        ),
        copiesDeRunLues: 1,
        copiesDeRunIllisibles: 0,
        copiesDeFilLues: 0,
        copiesDeFilIllisibles: 0
      }),
      autreTourEnCours: () => true
    })

    const issue = await publierSansTour(d, {
      fil: 'conv-1641',
      fichiers: ['src/renderer/src/quartier/quartier-tenue.ts', 'src/main/board/board-dossier.ts'],
      fils: ['conv-1641'],
      travaux: 0
    })

    // aTrier vide = aucune note `/git` dans le fil ; rien typé, rien commité sous son nom.
    expect(issue).toEqual({ publie: false, lignesShell: [], notes: [], aTrier: [] })
    expect(typer).not.toHaveBeenCalled()
    expect(commiter).not.toHaveBeenCalled()
  })

  it('un fichier ÉCRIT par le fil part encore, même si un autre fil a un tour en cours', async () => {
    const { d, commiter } = deps({ autreTourEnCours: () => true })

    const issue = await publierSansTour(d, passe)

    expect(issue.publie).toBe(true)
    expect(commiter.mock.calls[0]![1]).toEqual(['src/a.ts'])
  })
})

describe('publierSansTour — les commits restés sur la branche locale', () => {
  const plage: PlageDesCommitsLocaux = {
    branche: 'main',
    amont: 'b'.repeat(40),
    base: 'b'.repeat(40),
    tete: 't'.repeat(40),
    fichiers: ['src/porte.ts'],
    commits: [
      { sha: 't'.repeat(40), parents: 1, sujet: 'feat(x): passage (conv-1)', porte: 'conv-1' },
      { sha: 'u'.repeat(40), parents: 1, sujet: 'fix(y): à la main' }
    ]
  }
  function locaux(partiel: Partial<DepsDesCommitsLocaux> = {}) {
    const pousser = vi.fn<DepsDesCommitsLocaux['pousser']>(async (p, git) => {
      await git(['push', 'origin', `${p.tete}:refs/heads/main`], 'D:/depot', {
        env: { ALLOW_MAIN_PUSH: '1' }
      })
      return { status: 'pushed', branch: 'main', files: p.fichiers.length, mode: 'direct' }
    })
    const typer = vi.fn<DepsDesCommitsLocaux['typer']>(async () => ({ statut: 'sans-objet' }))
    const verifier = vi.fn<DepsDesCommitsLocaux['verifier']>(async () => ({
      statut: 'vert',
      commande: 'vitest',
      testsJoues: 2
    }))
    const commitsLocaux: DepsDesCommitsLocaux = {
      repo: 'D:/depot',
      lire: async () => plage,
      classer: () => 'oui',
      typer,
      verifier,
      pousser,
      ...partiel
    }
    return { commitsLocaux, pousser, typer, verifier }
  }

  it('un commit qu’aucun fil publiable ne réclame retient toute la branche, et se dit', async () => {
    const { commitsLocaux, pousser, typer } = locaux({
      classer: (commit) => (commit.porte ? 'oui' : 'non')
    })
    const issue = await publierSansTour(deps({ commitsLocaux }).d, passeDePorte)
    expect(issue.publie).toBe(false)
    expect(issue.aTrier).toEqual([
      'commits restés sur main local : uuuuuuuuu « fix(y): à la main » n’est réclamé par aucun fil qui peut publier'
    ])
    expect(typer).not.toHaveBeenCalled()
    expect(pousser).not.toHaveBeenCalled()
  })

  it('le distant a avancé : rien n’est contrôlé ni poussé, la branche est à réaligner', async () => {
    const { commitsLocaux, pousser, typer } = locaux({
      lire: async () => ({ ...plage, amont: 'c'.repeat(40) })
    })
    const issue = await publierSansTour(deps({ commitsLocaux }).d, passeDePorte)
    expect(issue.aTrier).toEqual([
      'commits restés sur main local : origin/main a avancé (ccccccccc), la branche locale est à réaligner avant tout envoi'
    ])
    expect(typer).not.toHaveBeenCalled()
    expect(pousser).not.toHaveBeenCalled()
  })

  it('un commit d’un plan en cours fait attendre la branche, sans note à trier', async () => {
    const { commitsLocaux, pousser } = locaux({
      classer: (commit) => (commit.porte ? 'oui' : 'plus-tard')
    })
    const issue = await publierSansTour(deps({ commitsLocaux }).d, passeDePorte)
    expect(issue).toMatchObject({ publie: false, aTrier: [] })
    expect(issue.notes).toEqual([
      'commits restés sur main local : 1 commit(s) d’un plan en cours, la branche part à sa fin'
    ])
    expect(pousser).not.toHaveBeenCalled()
  })
  const passeDePorte = {
    fil: 'conv-1',
    fichiers: [],
    fils: ['conv-1'],
    travaux: 0,
    commitsLocaux: true
  }

  it('contrôle la plage lue, puis pousse sa pointe et rend la ligne git lancée', async () => {
    const { commitsLocaux, pousser, typer, verifier } = locaux()
    const { d, commiter } = deps({ commitsLocaux })
    const issue = await publierSansTour(d, passeDePorte)
    expect(issue).toMatchObject({ publie: true, aTrier: [], notes: [] })
    expect(typer).toHaveBeenCalledWith(plage)
    expect(verifier).toHaveBeenCalledWith(plage)
    expect(pousser.mock.calls[0]![0]).toBe(plage)
    expect(issue.lignesShell).toEqual([
      `ALLOW_MAIN_PUSH=1 git push origin ${plage.tete}:refs/heads/main`
    ])
    expect(commiter).not.toHaveBeenCalled()
  })

  it.each(['typage', 'tests', 'retrait'])(
    'aucun envoi des commits locaux si la preuve ou l’accord manque après la lecture (%s)',
    async (cas) => {
      let autorise = true
      const { commitsLocaux, pousser, typer, verifier } = locaux({
        classer: () => (autorise ? 'oui' : 'non')
      })
      if (cas === 'typage') typer.mockResolvedValueOnce({ statut: 'non-verifie', raison: 'absent' })
      if (cas === 'tests')
        verifier.mockResolvedValueOnce({ statut: 'non-verifie', raison: 'absent' })
      if (cas === 'retrait')
        verifier.mockImplementationOnce(async () => {
          autorise = false
          return { statut: 'vert', commande: 'vitest', testsJoues: 1 }
        })
      const issue = await publierSansTour(deps({ commitsLocaux }).d, passeDePorte)
      expect(issue.publie).toBe(false)
      expect(issue.aTrier.join(' ')).toMatch(cas === 'retrait' ? /ne permet plus/ : /absent/)
      expect(pousser).not.toHaveBeenCalled()
    }
  )

  it('les tests des commits locaux réveillent le dépôt contrôlé, jamais le dossier quitté', async () => {
    const depot = vi.fn()
    const copie = vi.fn()
    const travail = { empreinte: 'fichier', controle: 'tests' as const }
    reprisesDePublication.attendre('depot', { ...travail, repo: 'D:/depot' }, depot)
    reprisesDePublication.attendre('copie', { ...travail, repo: 'D:/copie' }, copie)
    try {
      const { commitsLocaux } = locaux()
      await publierSansTour(deps({ commitsLocaux, repo: 'D:/copie' }).d, passeDePorte)
      expect(copie).not.toHaveBeenCalled()
      expect(depot).toHaveBeenCalledOnce()
    } finally {
      reprisesDePublication.annuler('depot')
      reprisesDePublication.annuler('copie')
    }
  })

  it('un typage ou des tests rouges retiennent les commits, et le disent', async () => {
    const rougeTypage = locaux({
      typer: async () => ({ statut: 'echec', projets: [], commande: 'tsc', erreurs: ['TS2304 x'] })
    })
    const issueTypage = await publierSansTour(
      deps({ commitsLocaux: rougeTypage.commitsLocaux }).d,
      passeDePorte
    )
    expect(issueTypage.publie).toBe(false)
    expect(issueTypage.aTrier).toEqual([
      'commits restés sur main local : typage rouge : TS2304 x (tsc)'
    ])
    expect(rougeTypage.pousser).not.toHaveBeenCalled()

    const rougeTests = locaux({
      verifier: async () => ({
        statut: 'echec',
        commande: 'vitest',
        detail: '1 suite rouge',
        testsEnEchec: ['a.test.ts']
      })
    })
    const issueTests = await publierSansTour(
      deps({ commitsLocaux: rougeTests.commitsLocaux }).d,
      passeDePorte
    )
    expect(issueTests.aTrier).toEqual([
      'commits restés sur main local : tests rouges : a.test.ts (vitest)'
    ])
    expect(rougeTests.pousser).not.toHaveBeenCalled()
  })

  it('un envoi refusé ou une lecture qui casse restent à trier, jamais tus', async () => {
    const refuse = locaux({
      pousser: async () => ({ status: 'skipped', reason: 'secret-detected' })
    })
    const issueRefus = await publierSansTour(
      deps({ commitsLocaux: refuse.commitsLocaux }).d,
      passeDePorte
    )
    expect(issueRefus.aTrier).toEqual([
      'envoi des commits restés sur main local refusé : secret-detected'
    ])

    const illisible = locaux({ lire: async () => Promise.reject(new Error('git absent')) })
    const issueLecture = await publierSansTour(
      deps({ commitsLocaux: illisible.commitsLocaux }).d,
      passeDePorte
    )
    expect(issueLecture.aTrier).toEqual(['commits locaux illisibles : git absent'])
    expect(illisible.pousser).not.toHaveBeenCalled()
  })

  it('rien d’avance sur le distant, ou aucun passage de porte : rien n’est poussé', async () => {
    const rien = locaux({ lire: async () => undefined })
    const issue = await publierSansTour(deps({ commitsLocaux: rien.commitsLocaux }).d, passeDePorte)
    expect(issue).toMatchObject({ publie: false, aTrier: [], lignesShell: [] })
    expect(rien.typer).not.toHaveBeenCalled()

    const sansPorte = locaux()
    await publierSansTour(deps({ commitsLocaux: sansPorte.commitsLocaux }).d, passe)
    expect(sansPorte.pousser).not.toHaveBeenCalled()
  })

  it('un fichier du fil retenu retient aussi la branche, qui en dépend peut-être', async () => {
    const { commitsLocaux, pousser } = locaux()
    const { d } = deps({
      commitsLocaux,
      proprietaires: async (chemins) => ({
        fichiers: chemins.map((chemin) =>
          fichier({
            chemin,
            fils: [
              { conversation: 'conv-1', le: '2', toi: true, diffInchange: true },
              { conversation: 'conv-8', le: '1', toi: false, diffInchange: false }
            ]
          })
        ),
        copiesDeRunLues: 0,
        copiesDeRunIllisibles: 0,
        copiesDeFilLues: 0,
        copiesDeFilIllisibles: 0
      })
    })
    const issue = await publierSansTour(d, { ...passe, commitsLocaux: true })
    expect(issue.aTrier).toEqual(['src/a.ts : aussi touché par conv-8'])
    expect(pousser).not.toHaveBeenCalled()
  })
})

describe('redacteurDeCommit — le modèle des sous-agents', () => {
  it('appelle le binding global subagent sans fil, sans outil, et note son coût', async () => {
    const send = vi.fn(async () => ({
      text: ' fix(chat): x \n',
      provider: 'claude',
      model: 'claude-sonnet',
      systemInjected: true
    }))
    const add = vi.fn()
    const rediger = redacteurDeCommit({
      registry: { send } as never,
      roles: { getBinding: () => ({ provider: 'claude', model: 'claude-sonnet' }) },
      cost: { add } as never
    })
    expect(await rediger('charge', 'conv-1')).toBe('fix(chat): x')
    const [provider, , options] = send.mock.calls[0] as unknown as [
      string,
      unknown,
      Record<string, unknown>
    ]
    expect(provider).toBe('claude')
    expect(options).toMatchObject({ model: 'claude-sonnet', toolProfile: 'sans-outil' })
    expect(add.mock.calls[0]![0]).toMatchObject({
      appel: 'messageDeCommit',
      conversationId: 'conv-1'
    })
  })

  it('préfère modeleSousAgents ou modeleChoisi de la conversation quand elle est connue', async () => {
    const send = vi.fn(async () => ({
      text: ' feat(chat): y ',
      provider: 'codex',
      model: 'gpt-6-luna',
      systemInjected: true
    }))
    const rediger = redacteurDeCommit({
      registry: { send } as never,
      roles: { getBinding: () => ({ provider: 'claude', model: 'claude-sonnet' }) },
      conversations: {
        get: (id) =>
          id === 'conv-1'
            ? {
                modeleChoisi: { provider: 'claude', model: 'claude-opus' },
                modeleSousAgents: { provider: 'codex', model: 'gpt-6-luna', reasoningEffort: 'low' }
              }
            : undefined
      },
      cost: { add: vi.fn() } as never
    })
    expect(await rediger('charge', 'conv-1')).toBe('feat(chat): y')
    const [provider, , options] = send.mock.calls[0] as unknown as [
      string,
      unknown,
      Record<string, unknown>
    ]
    expect(provider).toBe('codex')
    expect(options).toMatchObject({
      model: 'gpt-6-luna',
      reasoningEffort: 'low',
      toolProfile: 'sans-outil'
    })
  })
})

describe('ce que la publication sans tour rend compte', () => {
  const lesProprietaires = (fichiers: ProprietaireDeFichier[]) => ({
    fichiers,
    copiesDeRunLues: 0,
    copiesDeRunIllisibles: 0,
    copiesDeFilLues: 0,
    copiesDeFilIllisibles: 0
  })

  it('un fichier seulement vu part encore si personne d’autre ne travaille', () => {
    const lien = {
      conversation: 'conv-1',
      le: '1',
      toi: true,
      diffInchange: true,
      vuSeulement: true as const
    }
    const vu = fichier({ fils: [lien] })
    const fils = new Set(['conv-1'])
    expect(vuSeulementEtRefuse(vu, fils)).toBe(false)
    expect(vuSeulementEtRefuse(vu, fils, true)).toBe(true)
  })

  it('un titre de 100 caractères passe, un de 101 non', () => {
    const titre = 'fix(chat): '.padEnd(100, 'x')
    expect(titreDuModele(titre)).toBe(titre)
    expect(titreDuModele(`${titre}x`)).toBeUndefined()
  })

  it('les propriétaires se lisent par paquets de 50, sans paquet vide', async () => {
    const paquets: number[] = []
    const lire = async (chemins: readonly string[]) => {
      paquets.push(chemins.length)
      return lesProprietaires([])
    }
    const liste = (n: number): string[] => Array.from({ length: n }, (_, i) => `f${i}.ts`)
    await publierSansTour(deps({ proprietaires: lire }).d, { ...passe, fichiers: liste(50) })
    await publierSansTour(deps({ proprietaires: lire }).d, { ...passe, fichiers: liste(51) })
    expect(paquets).toEqual([50, 50, 1])
  })

  it('le petit modèle lit le début des fichiers neufs, et sait lesquels sont illisibles', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'sans-tour-'))
    writeFileSync(join(repo, 'neuf.ts'), 'contenu neuf')
    const { d, rediger } = deps({ repo, runGit: async () => '' })
    await publierSansTour(d, { ...passe, fichiers: ['neuf.ts', 'parti.ts'] })
    const charge = rediger.mock.calls[0]![0]
    expect(charge).toContain('--- nouveau fichier neuf.ts\ncontenu neuf')
    expect(charge).toContain('--- nouveau fichier parti.ts\n(illisible)')
  })

  it('une charge de 12 000 caractères part entière, au-delà elle est coupée et le dit', async () => {
    const entete = 'Fichiers : src/a.ts\n\n'
    const chargePour = async (longueur: number): Promise<string> => {
      const { d, rediger } = deps({
        runGit: async (args) =>
          args[0] === 'ls-files'
            ? 'src/a.ts\n'
            : args[0] === 'diff'
              ? 'd'.repeat(longueur - entete.length)
              : ''
      })
      await publierSansTour(d, passe)
      return rediger.mock.calls[0]![0]
    }
    expect(await chargePour(12_000)).toHaveLength(12_000)
    const coupee = await chargePour(12_001)
    expect(coupee.slice(12_000)).toBe('\n… (coupé)')
  })

  it.each<[string, Awaited<ReturnType<DepsSansTour['commiter']>>, object]>([
    [
      'poussé sur une autre branche',
      {
        status: 'pushed',
        branch: 'auto/x',
        files: 1,
        mode: 'pr',
        directRefused: 'branche protégée'
      },
      {
        publie: true,
        notes: ['poussé sur la branche auto/x, pas sur la branche courante (branche protégée)'],
        aTrier: []
      }
    ],
    [
      'commité sans envoi',
      { status: 'committed', files: 1 },
      {
        publie: false,
        notes: ['commit local seulement : rien n’est parti vers le distant'],
        aTrier: []
      }
    ],
    [
      'en erreur',
      { status: 'failed', error: 'index verrouillé' },
      { publie: false, notes: [], aTrier: ['commit impossible : index verrouillé'] }
    ]
  ])('un envoi %s se dit tel quel', async (_cas, resultat, attendu) => {
    const { d } = deps({ commiter: async () => resultat })
    expect(await publierSansTour(d, passe)).toMatchObject(attendu)
  })

  it('un contenu changé pendant les contrôles ne part pas, et la raison est dite', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'sans-tour-'))
    let tete = 'aaa'
    const { d, commiter } = deps({
      repo,
      runGit: async (args) => (args[0] === 'rev-parse' ? tete : ''),
      rediger: async () => {
        tete = 'bbb'
        return 'fix(chat): x'
      }
    })
    const issue = await publierSansTour(d, passe)
    expect(issue.aTrier).toEqual(['Le contenu a changé depuis les contrôles.'])
    expect(commiter).not.toHaveBeenCalled()
  })

  it('la panne du petit modèle est signalée et remonte ; une réponse sans texte est vide', async () => {
    const alerte = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const redacteur = (send: () => Promise<unknown>) =>
      redacteurDeCommit({
        registry: { send } as never,
        roles: { getBinding: () => ({ provider: 'claude', model: 'm' }) },
        cost: { add: vi.fn() } as never
      })
    try {
      const enPanne = redacteur(async () => Promise.reject(new Error('quota épuisé')))
      await expect(enPanne('charge')).rejects.toThrow('quota épuisé')
      expect(alerte.mock.calls.flat().join(' ')).toContain(
        'messageDeCommit abandonné : quota épuisé'
      )
      const muet = redacteur(async () => ({ provider: 'claude', model: 'm' }))
      expect(await muet('charge')).toBe('')
    } finally {
      alerte.mockRestore()
    }
  })
})
