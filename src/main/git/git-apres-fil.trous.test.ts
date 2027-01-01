import '../fichiers/disque-en-memoire.test-helpers'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { viderFichiersEnAttente } from '../gel/ecriture-hors-fil'
import {
  bandeauPublie,
  CALME_AVANT_PUBLICATION_MS,
  commitsPublies,
  FileGitApresFil,
  lireAmont,
  noteATrier,
  noteATrierNouvelle,
  travauxTentesSurDisque,
  type PasseGit,
  type TravailDAgent
} from './git-apres-fil'
import type { IssueDePasse } from './git-apres-fil-sans-tour'

/** La file des publications d'après fil : ce qu'elle doit rendre quand deux fils se croisent ou qu'une passe rate. */

const RIEN: IssueDePasse = { publie: false, lignesShell: [], notes: [], aTrier: [] }

describe('la file des passes', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function banc(
    sur: {
      issue?: IssueDePasse
      amont?: string
      trierSeul?: () => boolean
      travauxEncoreDehors?: () => Promise<ReadonlySet<string>>
    } = {}
  ) {
    const passes: Array<{ fil: string; passe: PasseGit; finir: (erreur?: Error) => void }> = []
    const occupes = new Set<string>()
    const annonces: Array<[string, string]> = []
    const journal: string[] = []
    const tentes: string[][] = []
    const trierSeul = vi.fn((_fil: string, _motifs: readonly string[]) => sur.trierSeul!())
    const commitsDepuis = vi.fn(async () => [{ sha: 'abc12345', sujet: 'fix: a' }])
    const file = new FileGitApresFil({
      publier: (fil, passe) =>
        new Promise((resoudre, rejeter) =>
          passes.push({
            fil,
            passe,
            finir: (erreur) => (erreur ? rejeter(erreur) : resoudre(sur.issue ?? RIEN))
          })
        ),
      filOccupe: (fil) => occupes.has(fil),
      lireAmont: async () => ('amont' in sur ? sur.amont : 'avant'),
      commitsDepuis,
      annoncer: (fil, contenu) => annonces.push([fil, contenu]),
      contenusDuFil: () => annonces.map(([, contenu]) => contenu),
      noterTravauxTentes: (ids) => tentes.push([...ids]),
      journal: (message) => journal.push(message),
      ...(sur.trierSeul ? { trierSeul } : {}),
      ...(sur.travauxEncoreDehors ? { travauxEncoreDehors: sur.travauxEncoreDehors } : {})
    })
    const lances = (): string[] => passes.map(({ fil }) => fil)
    return { file, passes, lances, occupes, annonces, journal, tentes, trierSeul, commitsDepuis }
  }
  const calme = (ms = CALME_AVANT_PUBLICATION_MS): Promise<unknown> =>
    vi.advanceTimersByTimeAsync(ms)

  it('part après trois minutes de calme, et le calme repart à chaque ajout', async () => {
    const { file, lances, passes } = banc()
    file.ajouter('A', ['a.ts'])
    await calme(CALME_AVANT_PUBLICATION_MS - 1)
    file.ajouter('A', ['b.ts'], 'lot', { commitsLocaux: true })
    await calme(CALME_AVANT_PUBLICATION_MS - 1)
    expect(lances()).toEqual([])
    await calme(1)
    expect(lances()).toEqual(['A'])
    expect(passes[0].passe).toEqual({
      fichiers: ['a.ts', 'b.ts'],
      fils: ['A', 'lot'],
      travaux: [],
      commitsLocaux: true
    })
  })

  it('un fil déjà servi, resté dans la file, ne retient pas celui d’après', async () => {
    const { file, lances, passes } = banc()
    file.ajouter('X', ['x.ts'])
    await calme()
    // A attend derrière X, puis écrit encore : son minuteur repart alors qu'il est déjà dans la file.
    file.ajouter('A', ['a.ts'])
    await calme()
    file.ajouter('A', ['a2.ts'])
    passes[0].finir()
    await calme(0)
    expect(lances()).toEqual(['X', 'A'])
    // Le minuteur d'A sonne pendant sa passe : il revient dans la file sans rien à publier, devant B.
    await calme()
    file.ajouter('B', ['b.ts'])
    await calme()
    passes[1].finir()
    await calme(0)
    expect(lances()).toEqual(['X', 'A', 'B'])
  })

  describe('les travaux d’agents se relisent au départ de la passe', () => {
    const travail = (agentId: string): { agentId: string; fichiers: string[] } => ({
      agentId,
      fichiers: [`${agentId}.ts`]
    })

    it('un travail entré dans la branche pendant l’attente ne part plus au tri', async () => {
      let dehors = ['livre', 'reste']
      const { file, passes, tentes } = banc({ travauxEncoreDehors: async () => new Set(dehors) })
      file.ajouterTravaux('A', [travail('livre'), travail('reste')])
      dehors = ['reste']
      await calme()
      expect(passes[0].passe.travaux).toEqual([travail('reste')])
      expect(tentes).toEqual([['reste']])
    })

    it('tout est entré : aucune passe, et le fil suivant part', async () => {
      const { file, lances, annonces } = banc({ travauxEncoreDehors: async () => new Set() })
      file.ajouterTravaux('A', [travail('livre')])
      file.ajouter('B', ['b.ts'])
      await calme()
      expect(lances()).toEqual(['B'])
      expect(annonces).toEqual([])
    })

    it('tout est entré, mais des fichiers ou des commits attendent : la passe part pour eux', async () => {
      const { file, passes } = banc({ travauxEncoreDehors: async () => new Set() })
      file.ajouterTravaux('A', [travail('livre')])
      file.ajouter('A', [], 'A', { commitsLocaux: true })
      await calme()
      expect(passes[0].passe).toMatchObject({ travaux: [], commitsLocaux: true })
    })

    it('une relecture impossible garde toute la liste', async () => {
      const { file, passes, journal } = banc({
        travauxEncoreDehors: async () => {
          throw new Error('git verrouillé')
        }
      })
      file.ajouterTravaux('A', [travail('un')])
      await calme()
      expect(passes[0].passe.travaux).toEqual([travail('un')])
      expect(journal).toEqual(['travaux d’agents non relus pour A'])
    })
  })

  it('une passe qui rate est journalisée, et la suivante part', async () => {
    const { file, lances, passes, journal } = banc()
    file.ajouter('A', ['a.ts'])
    file.ajouter('B', ['b.ts'])
    await calme()
    expect(lances()).toEqual(['A'])
    passes[0].finir(new Error('git verrouillé'))
    await calme(0)
    expect(journal).toEqual(['passe impossible pour A'])
    expect(lances()).toEqual(['A', 'B'])
  })

  it('un fil qui travaille encore attend son calme', async () => {
    const { file, lances, occupes } = banc()
    occupes.add('A')
    file.ajouter('A', ['a.ts'])
    await calme()
    expect(lances()).toEqual([])
    occupes.clear()
    await calme(CALME_AVANT_PUBLICATION_MS - 1)
    expect(lances()).toEqual([])
    await calme(1)
    expect(lances()).toEqual(['A'])
  })

  it('un fil reparti pendant la passe d’un autre garde tout ce qu’il attendait', async () => {
    const { file, lances, passes, occupes, tentes, journal } = banc()
    const travail: TravailDAgent = { agentId: 'run-1', fichiers: ['r.ts'] }
    file.ajouter('X', ['x.ts'])
    await calme()
    file.ajouter('A', ['a.ts'], 'lot', { commitsLocaux: true })
    file.ajouterTravaux('A', [travail], 'lot-2')
    await calme()
    occupes.add('A')
    passes[0].finir()
    await calme(0)
    expect(lances()).toEqual(['X'])
    expect(tentes).toEqual([])
    expect(journal.join()).toContain('A a repris')
    occupes.clear()
    await calme()
    expect(passes[1].passe).toEqual({
      fichiers: ['a.ts'],
      fils: ['A', 'lot', 'lot-2'],
      travaux: [travail],
      commitsLocaux: true
    })
    expect(tentes).toEqual([['run-1']])
  })

  it('aucun travail d’agent : aucune passe', async () => {
    const { file, lances } = banc()
    file.ajouterTravaux('A', [])
    await calme()
    expect(lances()).toEqual([])
  })

  describe('ce que le fil affiche', () => {
    const passer = async (sur: Parameters<typeof banc>[0]): Promise<ReturnType<typeof banc>> => {
      const b = banc(sur)
      b.file.ajouterTravaux('A', [
        { agentId: 'run-1', fichiers: Array.from({ length: 9 }, (_, i) => `f${i}.ts`) }
      ])
      await calme()
      b.passes[0].finir()
      await calme(0)
      return b
    }
    const PUBLIE: IssueDePasse = { ...RIEN, publie: true, notes: ['tests non joués'] }

    it('publiée : les commits lus depuis l’amont d’avant, et les réserves', async () => {
      const { annonces, commitsDepuis } = await passer({ issue: PUBLIE })
      expect(commitsDepuis).toHaveBeenCalledExactlyOnceWith('A', 'avant', ['A'])
      expect(annonces).toEqual([
        ['A', bandeauPublie([{ sha: 'abc12345', sujet: 'fix: a' }], [], ['tests non joués'])]
      ])
    })
    it('non publiée, ou sans amont lisible : rien n’est annoncé', async () => {
      for (const sur of [{ issue: RIEN }, { issue: PUBLIE, amont: undefined }]) {
        const { annonces, commitsDepuis } = await passer(sur)
        expect(commitsDepuis).not.toHaveBeenCalled()
        expect(annonces).toEqual([])
      }
    })
    it('reste à trier : confié à un tour, avec le nom des copies ; à défaut, dit dans le fil', async () => {
      const issue = { ...RIEN, aTrier: ['a.ts : touché par un autre fil'] }
      const confie = await passer({ issue, trierSeul: () => true })
      expect(confie.trierSeul).toHaveBeenCalledExactlyOnceWith('A', [
        'a.ts : touché par un autre fil',
        'copie de travail run-1 : f0.ts, f1.ts, f2.ts, f3.ts, f4.ts, f5.ts, f6.ts, f7.ts'
      ])
      expect(confie.annonces).toEqual([])
      expect(confie.journal).toEqual(['passe sans publication complète pour A'])
      const refuse = await passer({ issue, trierSeul: () => false })
      expect(refuse.annonces).toEqual([['A', noteATrier('A', issue.aTrier)]])
    })
  })
})

describe('la note de ce qui reste à trier', () => {
  const motifs = (n: number): string[] => Array.from({ length: n }, (_, i) => `f${i}.ts <x>`)

  it('douze motifs sont cités, les autres comptés, et aucun ne devient du HTML', () => {
    expect(noteATrier('A', motifs(12))).not.toContain('autres.')
    const longue = noteATrier('A', motifs(13))
    expect(longue).toContain('… et 1 autres.')
    expect(longue).toContain('<div>· f11.ts &lt;x&gt;</div>')
    expect(longue).not.toContain('f12.ts')
  })
  it('n’est reposée que si une ligne manque au fil', () => {
    const deja = noteATrier('A', motifs(2))
    expect(noteATrierNouvelle('A', motifs(2), ['autre', deja])).toBeUndefined()
    expect(noteATrierNouvelle('A', motifs(3), [deja])).toBe(noteATrier('A', motifs(3)))
  })
})

describe('le bloc de publication', () => {
  const commits = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ sha: `sha${i}`, sujet: `sujet ${i} <b>` }))

  it('un commit porte son titre ; plusieurs, leur nombre', () => {
    expect(bandeauPublie(commits(1))).toContain('sujet 0 &lt;b&gt;</span>')
    expect(bandeauPublie(commits(1))).not.toContain('aw-chiffre')
    expect(bandeauPublie(commits(2))).toContain('<b class="aw-chiffre">2 commits</b>')
  })
  it('chaque commande va sous son étape', () => {
    const bloc = bandeauPublie(commits(1), ['git commit -m x', 'git push origin main'])
    const [commit, push] = bloc.split('<b>Push</b>')
    expect(commit).toContain('<pre class="awp-shell">git commit -m x</pre>')
    expect(commit).not.toContain('awp-shell">git push')
    expect(push).toContain('<pre class="awp-shell">git push origin main</pre>')
    expect(push).toContain('vers origin/main')
    expect(bandeauPublie(commits(1))).toContain('non retrouvée dans le journal')
    expect(bandeauPublie(commits(1))).toContain('en ligne')
  })
  it('le bouton d’annulation nomme 25 commits au plus', () => {
    expect(bandeauPublie(commits(25))).toContain('git revert sha0')
    const trop = bandeauPublie(commits(26))
    expect(trop).not.toContain('git revert')
    expect(trop).toContain('trop nombreux')
  })
})

describe('lire ce qui est en ligne', () => {
  it('l’amont, ou rien : une branche sans amont n’arrête pas la passe', async () => {
    expect(await lireAmont(async () => ' abc\n', 'd')).toBe('abc')
    expect(await lireAmont(async () => '\n', 'd')).toBeUndefined()
    expect(await lireAmont(() => Promise.reject(new Error('sans amont')), 'd')).toBeUndefined()
  })
  it('les commits d’un ou plusieurs fils, sujet intact', async () => {
    const runGit = vi.fn(
      async (_args: string[], _dossier: string) => 'a1\tfix: x\ty\n\nb2\tfeat: z\n'
    )
    expect(await commitsPublies(runGit, 'd', 'avant', ['A', 'B'])).toEqual([
      { sha: 'a1', sujet: 'fix: x\ty' },
      { sha: 'b2', sujet: 'feat: z' }
    ])
    expect(runGit.mock.calls[0][0]).toEqual([
      'log',
      '--abbrev=8',
      '--format=%h%x09%s',
      '--fixed-strings',
      '--grep=(A)',
      '--grep=(B)',
      'avant..@{u}'
    ])
    await commitsPublies(runGit, 'd', 'avant', 'A')
    expect(runGit.mock.calls[1][0].filter((arg) => arg.startsWith('--grep'))).toEqual([
      '--grep=(A)'
    ])
  })
})

describe('les travaux d’agents déjà proposés', () => {
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-trous-tentes-'))
  mkdirSync(dossier, { recursive: true })

  it('survivent au redémarrage, sans doublon, les 500 derniers seulement', async () => {
    const chemin = join(dossier, 'tentes.json')
    const { noter } = travauxTentesSurDisque(chemin)
    noter(['vieux', ...Array.from({ length: 499 }, (_, i) => `r${i}`)])
    expect(travauxTentesSurDisque(chemin).lire().has('vieux')).toBe(true)
    noter(['r498', 'neuf'])
    await viderFichiersEnAttente()
    const relus = JSON.parse(readFileSync(chemin, 'utf8')) as string[]
    expect(relus).toHaveLength(500)
    expect(relus[0]).toBe('r0')
    expect(relus.at(-1)).toBe('neuf')
  })
  it.each(['{illisible', '{"a":1}'])('un fichier abîmé (%s) vaut une liste vide', (contenu) => {
    const chemin = join(dossier, `abime-${contenu.length}.json`)
    writeFileSync(chemin, contenu)
    expect([...travauxTentesSurDisque(chemin).lire()]).toEqual([])
  })
  it('une entrée qui n’est pas un nom est ignorée ; aucun fichier vaut aucune entrée', () => {
    const chemin = join(dossier, 'mixte.json')
    writeFileSync(chemin, '["a", 3, null]')
    expect([...travauxTentesSurDisque(chemin).lire()]).toEqual(['a'])
    expect(travauxTentesSurDisque(join(dossier, 'absent.json')).lire().size).toBe(0)
  })
})
