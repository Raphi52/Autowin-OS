import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { controleDeLaFusion } from '../chat/chat-turn-publication'
import type { GitRunner, VerificationAvantPublication } from '../runs/run-autoclose'
import { AGE_MAX_D_UN_VERT_MS, chronometrer } from './passages-de-controle'
import { typerCeQuiPart } from './typage-avant-publication'

let racine: string
let depot: string
let journal: string

const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: depot,
    encoding: 'utf8'
  }).trim()
/** La copie où l'arbre est posé est simulée : seul compte ici ce qui est rejoué ou non. */
const runGit: GitRunner = async (args) => (args[0] === 'read-tree' ? '' : git(...args))

const commiter = (contenu: string): string => {
  writeFileSync(join(depot, 'src/main/a.ts'), contenu)
  git('add', '-A')
  git('commit', '-qm', contenu)
  return git('rev-parse', 'HEAD^{tree}')
}
const notes = (): Array<Record<string, unknown>> =>
  existsSync(journal)
    ? readFileSync(journal, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : []

const VERT: VerificationAvantPublication = { statut: 'vert', commande: 'vitest', testsJoues: 3 }

/** Le vrai contrôle d'une copie qui entre, avec de faux outils : seul leur nombre d'appels compte. */
function controle(
  verdict: VerificationAvantPublication = VERT,
  journalDesPassages = journal,
  interdiction?: string
) {
  const typer = vi.fn(async () => ({ lancee: true, exitCode: 0, sortie: '' }))
  const tester = vi.fn(async () => verdict)
  const { controler } = controleDeLaFusion(
    {
      conversationId: 'conv-1',
      turnId: 'tour',
      refusDePublication: () => interdiction,
      ...(journalDesPassages ? { journalDesPassages } : {}),
      typerAvantPublication: (repo, fichiers, ouvrirCopie, appliquer) =>
        typerCeQuiPart({ repo, fichiers, ouvrirCopie, appliquer, typer }),
      verifierAvantPublication: tester,
      ouvrirCopie: async () => ({ chemin: racine, fermer: async () => undefined })
    },
    'copie',
    depot,
    runGit
  )
  return {
    typer,
    tester,
    passer: (arbre: string, dejaVert?: boolean) =>
      controler(arbre, ['src/main/a.ts'], 'source', dejaVert)
  }
}

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'aw-passages-'))
  depot = join(racine, 'depot')
  journal = join(racine, 'passages.jsonl')
  mkdirSync(join(depot, 'src/main'), { recursive: true })
  mkdirSync(join(depot, 'node_modules'))
  writeFileSync(join(depot, '.gitignore'), 'node_modules\n')
  git('init', '-q')
})
afterEach(() => {
  vi.useRealTimers()
  supprimerArbre(racine)
})

describe('passages de contrôle d’un envoi', () => {
  it('note chaque passage, puis ne rejoue rien sur le même arbre et la même tête', async () => {
    const arbre = commiter('un')
    const premier = controle()
    expect(await premier.passer(arbre)).toBeUndefined()
    expect(notes().map((n) => n.passage)).toEqual(['typage node', 'typage', 'tests'])
    expect(notes().every((n) => typeof n.dureeMs === 'number' && n.fil === 'conv-1')).toBe(true)

    const second = controle()
    expect(await second.passer(arbre)).toBeUndefined()
    expect(second.typer).not.toHaveBeenCalled()
    expect(second.tester).not.toHaveBeenCalled()
    expect(
      notes()
        .slice(3)
        .map((n) => n.reutilise)
    ).toEqual([true, true])
  })

  it('tests déjà acquis : rien n’est rejoué, mais une interdiction d’envoyer refuse encore', async () => {
    const arbre = commiter('un')
    const permis = controle()
    expect(await permis.passer(arbre, true)).toBeUndefined()
    expect(permis.typer).not.toHaveBeenCalled()
    expect(permis.tester).not.toHaveBeenCalled()
    const interdit = controle(VERT, journal, 'envoi interdit')
    expect(await interdit.passer(arbre, true)).toContain('envoi interdit')
  })

  it('la branche avance, ou le travail change : tout est rejoué', async () => {
    const un = commiter('un')
    await controle().passer(un)
    const deux = commiter('deux')
    const memeArbreAutreTete = controle()
    await memeArbreAutreTete.passer(un)
    expect(memeArbreAutreTete.tester).toHaveBeenCalledOnce()
    const autreArbre = controle()
    await autreArbre.passer(deux)
    expect(autreArbre.tester).toHaveBeenCalledOnce()
  })

  it.each<[string, VerificationAvantPublication]>([
    ['rouge', { statut: 'echec', commande: 'v', detail: 'd', testsEnEchec: ['a.test.ts'] }],
    ['indisponible', { statut: 'non-verifie', raison: 'coupé' }],
    ['vert instable', { ...VERT, instablesSousCharge: ['a.test.ts'] }],
    ['vert sur base rouge', { ...VERT, dejaRouges: ['a.test.ts'] }],
    ['vert des tests ciblés d’un lot', { ...VERT, testsCibles: true }]
  ])('%s : les tests sont rejoués, le typage vert reste acquis', async (_nom, verdict) => {
    const arbre = commiter('un')
    await controle(verdict).passer(arbre)
    const second = controle()
    await second.passer(arbre)
    expect(second.typer).not.toHaveBeenCalled()
    expect(second.tester).toHaveBeenCalledOnce()
  })

  it('nomme les suites en alerte sous leur cause, et n’ajoute rien à un vert sans réserve', async () => {
    const arbre = commiter('un')
    const alertes = {
      instablesSousCharge: ['instable.test.ts'],
      dejaRouges: ['ancien.test.ts'],
      rougesDAilleurs: ['voisin.test.ts']
    }
    await controle({ ...VERT, ...alertes }).passer(arbre)
    expect(notes().at(-1)).toMatchObject({ passage: 'tests', issue: 'vert', alertes })
    expect(notes().at(-1)).not.toHaveProperty('cle')

    const testsEnEchec = ['casse.test.ts']
    await controle({ statut: 'echec', commande: 'v', detail: 'd', testsEnEchec }).passer(arbre)
    expect(notes().at(-1)).toMatchObject({ issue: 'echec', alertes: { testsEnEchec } })

    await controle({ ...VERT, dejaRouges: [] }).passer(arbre)
    expect(notes().at(-1)).toHaveProperty('cle')
    expect(notes().at(-1)).not.toHaveProperty('alertes')
  })

  it('la tête bouge pendant les tests : ce vert ne resservira pas', async () => {
    const arbre = commiter('un')
    const tete = git('rev-parse', 'HEAD')
    const premier = controle()
    premier.tester.mockImplementation(async () => {
      commiter('deux')
      return VERT
    })
    await premier.passer(arbre)
    git('update-ref', 'HEAD', tete)
    const second = controle()
    await second.passer(arbre)
    expect(second.tester).toHaveBeenCalledOnce()
  })

  it('paquets réinstallés, ou vert de plus d’un jour : rejoué', async () => {
    const arbre = commiter('un')
    await controle().passer(arbre)
    writeFileSync(join(depot, 'node_modules/.package-lock.json'), '{}')
    const reinstalle = controle()
    await reinstalle.passer(arbre)
    expect(reinstalle.tester).toHaveBeenCalledOnce()

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + AGE_MAX_D_UN_VERT_MS + 60_000 })
    const vieux = controle()
    await vieux.passer(arbre)
    expect(vieux.tester).toHaveBeenCalledOnce()
  })

  it('sans journal, ou journal impossible à écrire : les contrôles se jouent quand même', async () => {
    const arbre = commiter('un')
    const muet = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    for (const chemin of ['', join(racine, 'absent', 'j.jsonl')]) {
      const essai = controle(VERT, chemin)
      expect(await essai.passer(arbre)).toBeUndefined()
      expect(essai.tester).toHaveBeenCalledOnce()
    }
    muet.mockRestore()
    expect(await chronometrer('hors envoi', async () => ({ exitCode: 0 }))).toEqual({ exitCode: 0 })
    expect(notes()).toEqual([])
  })
})
