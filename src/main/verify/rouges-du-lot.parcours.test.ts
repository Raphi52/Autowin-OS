import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { controleurCommunDUnArbre } from '../store/controle-de-la-fusion-du-run'

/**
 * Un lot « Inventaire » a été refusé pour un test que la branche principale avait déjà rouge, puis
 * refait en entier. Vrai git, vrai lanceur, vraie fusion. Une vingtaine de programmes par cas, jusqu'à 19 s
 * chacun sur un poste chargé : la borne ne sert qu'à arrêter un blocage.
 */
const BORNE_MS = 900_000
const RACINE = realpathSync.native(mkdtempSync(join(tmpdir(), 'autowin-rouges-du-lot-')))
afterAll(() => {
  try {
    supprimerArbre(RACINE)
  } catch {
    /* Windows relâche ses verrous en différé — le ménage n'est pas le verdict */
  }
})

/** Un test est rouge si le jeu porte le mot qu'il interdit ; un fichier de test ne joue que lui. */
const CIBLES = `
import { readFileSync, writeFileSync } from 'node:fs'
const [liste, rapport] = process.argv.slice(2)
const tous = ['tests/test_jeu.gd', 'tests/test_textes.gd']
const couvertures = {}
for (const f of readFileSync(liste, 'utf8').split('\\n').filter(Boolean))
  couvertures[f] = tous.includes(f) ? [f] : tous
const jeu = readFileSync('jeu.gd', 'utf8') + readFileSync('textes.gd', 'utf8')
const enEchec = [...new Set(Object.values(couvertures).flat())].filter((t) =>
  jeu.includes(readFileSync(t, 'utf8').trim())
)
writeFileSync(rapport, JSON.stringify({ couvertures, enEchec }))
process.exit(enEchec.length ? 1 : 0)
`

it.each([
  ['déjà rouge dans la base : le lot entre', 'jeu neuf\n', { statut: 'vert' }],
  [
    'rouge par le lot : refusé pour son seul test',
    'casse\n',
    { statut: 'rouge', detail: expect.stringMatching(/^tests rouges : tests\/test_jeu\.gd \(/u) }
  ]
])(
  '%s',
  async (_, jeu, attendu) => {
    const repo = mkdtempSync(join(RACINE, 'repo-'))
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim()
    const ecrire = (chemin: string, contenu: string): void => {
      mkdirSync(dirname(join(repo, chemin)), { recursive: true })
      writeFileSync(join(repo, chemin), contenu, 'utf8')
    }
    ecrire(
      'package.json',
      JSON.stringify({
        private: true,
        scripts: { test: 'node -e "process.exit(0)"', 'test:cibles': 'node cibles.mjs' }
      })
    )
    ecrire('cibles.mjs', CIBLES)
    ecrire('jeu.gd', 'jeu\n')
    ecrire('textes.gd', 'potion\n')
    ecrire('tests/test_jeu.gd', 'casse\n')
    ecrire('tests/test_textes.gd', 'potion\n')
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git(
      '-c',
      'user.email=t@t',
      '-c',
      'user.name=T',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'base'
    )
    const base = git('rev-parse', 'HEAD')
    ecrire('jeu.gd', jeu)
    git('add', '-A')
    const arbre = git('write-tree')

    const bus = new AppCommandBus({ executionWorkspace: repo } as never, () => undefined)
    bus.plansDeLots = {
      planDuFil: () => ({
        role: 'enfant',
        rang: 1,
        plan: { statut: 'en-cours', lots: [{ rang: 1, etat: 'en-cours' }] }
      })
    } as never
    const controler = controleurCommunDUnArbre({
      typer: (async () => ({ code: 0, sortie: '' })) as never,
      verifier: (racine, fichiers, fils) => bus.verifierAvantPublication(racine, fichiers, fils)
    })
    expect(await controler({ repo, base, arbre, fichiers: ['jeu.gd'], fils: ['fil-lot'] })).toEqual(
      attendu
    )
  },
  BORNE_MS
)
