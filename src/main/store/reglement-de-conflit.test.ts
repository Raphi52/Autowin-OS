import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionEvidence } from '../providers/types'
import {
  commandesDePreuve,
  detailDuConflitRegle,
  phraseDuConflitRegle,
  reglerLeConflit,
  rendreUnReglementInterrompu,
  type RepriseDuBuild
} from './reglement-de-conflit'
import { git, manager, nettoyerRacines, tempRepo } from './worktree-manager.test-helpers'

afterEach(nettoyerRacines)
vi.setConfig({ testTimeout: 480_000, hookTimeout: 180_000 })

const RUN = 'run-a'
const PREUVE = 'npx vitest run a.test.ts'

const commande = (texte: string, code = 0): ExecutionEvidence => ({
  type: 'command_execution',
  kind: 'verification',
  status: code === 0 ? 'completed' : 'failed',
  ok: code === 0,
  command: texte,
  exitCode: code,
  summary: 'test'
})
const ecriture: ExecutionEvidence = {
  type: 'file_change',
  kind: 'mutation',
  status: 'completed',
  ok: true,
  summary: 'édition'
}

type Contenus = Record<string, string | Buffer | null>

function ecrire(racine: string, contenus: Contenus): void {
  for (const [fichier, contenu] of Object.entries(contenus)) {
    const chemin = join(racine, fichier)
    mkdirSync(dirname(chemin), { recursive: true })
    if (contenu === null) rmSync(chemin)
    else writeFileSync(chemin, contenu)
  }
}

/** Un fichier de `n` zones éloignées ; `marque` dit quel côté a changé chaque zone. */
const zones = (n: number, marque = ''): string =>
  Array.from({ length: n }, (_, i) => `zone ${i}${marque}\n${'.\n'.repeat(10)}`).join('')

const troisCotes = (n: number): [string, string, string] => [
  zones(n),
  zones(n, ' travail'),
  zones(n, ' branche')
]

/** Un dépôt, la copie d'un travail, puis la branche principale qui avance sur les mêmes lignes. */
function banc(
  fichiers: Record<string, [Contenus[string], Contenus[string], Contenus[string]]>,
  { finsDeLigneGardees = false } = {}
) {
  const repo = tempRepo()
  if (finsDeLigneGardees) git(repo, 'config', 'core.autocrlf', 'false')
  const cote = (rang: 0 | 1 | 2): Contenus =>
    Object.fromEntries(Object.entries(fichiers).map(([f, versions]) => [f, versions[rang]]))
  const publier = (contenus: Contenus): void => {
    ecrire(repo, contenus)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'autre travail')
  }
  publier(cote(0))
  const gestionnaire = manager(repo)
  const copie = gestionnaire.acquire(RUN)
  ecrire(copie, cote(1))
  publier(cote(2))
  if (finsDeLigneGardees) {
    // Les fichiers sont déjà enregistrés tels quels ; le réglage du poste, lui, les convertirait.
    git(copie, 'commit', '-qam', 'travail')
    git(repo, 'config', 'core.autocrlf', 'input')
  }
  const consignes: string[] = []
  let avant = ''
  const regler = (
    reprendre?: RepriseDuBuild,
    options: { signal?: AbortSignal; delaiMs?: number } = {}
  ) =>
    reglerLeConflit({
      repo,
      copie,
      runId: RUN,
      preuves: [PREUVE],
      ...options,
      ...(reprendre
        ? {
            reprendre: (consigne: string, signal: AbortSignal) => {
              consignes.push(consigne)
              if (consignes.length === 1) avant = git(copie, 'rev-parse', 'HEAD')
              return reprendre(consigne, signal)
            }
          }
        : {})
    })
  /** Le travail d'avant, à la même adresse : copie propre, même commit, plus aucun règlement en cours. */
  const intact = (): void => {
    expect(git(copie, 'rev-parse', 'HEAD')).toBe(avant)
    expect(git(repo, 'rev-parse', `refs/autowin/rescue/${RUN}`)).toBe(avant)
    expect(git(copie, 'status', '--porcelain')).toBe('')
    expect(git(repo, 'for-each-ref', 'refs/autowin/reglement')).toBe('')
  }
  return { repo, copie, gestionnaire, publier, consignes, regler, intact }
}

const editer = (copie: string, fichier: string, changer: (contenu: string) => string): void =>
  writeFileSync(join(copie, fichier), changer(readFileSync(join(copie, fichier), 'utf8')))
const sansMarqueurs = (contenu: string): string =>
  contenu
    .split(/\r?\n/)
    .filter((l) => !/^(<{7}|={7}$|>{7})/.test(l))
    .join('\n')
const fini = (texte = 'réglé', preuves = [ecriture, commande(PREUVE)]) => ({ texte, preuves })

describe('un conflit est réglé dans la copie', () => {
  it('10 fichiers et 15 zones, la limite : réglé, les deux côtés gardés, dépôt partagé intact', async () => {
    const noms = Array.from({ length: 10 }, (_, i) => `src/f${i}.txt`)
    const b = banc(Object.fromEntries(noms.map((nom, i) => [nom, troisCotes(i < 5 ? 2 : 1)])))
    const base = git(b.repo, 'rev-parse', 'HEAD')

    const issue = await b.regler(async () => {
      noms.forEach((nom) => editer(b.copie, nom, sansMarqueurs))
      return fini()
    })

    expect(issue.etat).toBe('regle')
    if (issue.etat !== 'regle') return
    expect(phraseDuConflitRegle(issue.conflit)).toContain('10 fichier(s), 15 zone(s)')
    expect(b.consignes[0]).toContain('- src/f0.txt : lignes 1 à 5, lignes 16 à 20')
    const f0 = git(b.copie, 'show', 'HEAD:src/f0.txt')
    for (const ligne of ['zone 0 travail', 'zone 0 branche', 'zone 1 travail', 'zone 1 branche'])
      expect(f0).toContain(ligne)
    expect(git(b.repo, 'rev-parse', 'HEAD')).toBe(base)
    expect(git(b.repo, 'status', '--porcelain')).toBe('')
    expect(git(b.copie, 'merge-base', base, 'HEAD')).toBe(base)
    expect(git(b.repo, 'for-each-ref', 'refs/autowin/reglement')).toBe('')
  })

  it('une ligne réécrite avec sa raison est acceptée, et rapportée', async () => {
    const b = banc({ 'a.txt': ['appel(x)\n', 'appel(x, y)\n', 'appel(x, z)\n'] })
    const issue = await b.regler(async () => {
      writeFileSync(join(b.copie, 'a.txt'), 'appel(x, y, z)\n')
      const raison = 'les deux paramètres sont réunis'
      return fini(
        ['appel(x, y)', 'appel(x, z)']
          .map(
            (ligne) =>
              `AUTOWIN_LIGNE_RETIREE: ${JSON.stringify({ fichier: 'a.txt', ligne, raison })}`
          )
          .join('\n')
      )
    })
    expect(issue).toMatchObject({ etat: 'regle', conflit: { retirees: [{}, {}] } })
    if (issue.etat !== 'regle') return
    expect(detailDuConflitRegle(issue.conflit)).toContain('les deux paramètres sont réunis')
    expect(phraseDuConflitRegle(issue.conflit)).toContain('2 ligne(s) retirée(s) ou réécrite(s)')
  })

  it('la branche principale change encore ces lignes pendant le règlement : un second essai suffit', async () => {
    const b = banc({ 'a.txt': troisCotes(1) })
    const issue = await b.regler(async () => {
      editer(b.copie, 'a.txt', sansMarqueurs)
      if (b.consignes.length === 1) b.publier({ 'a.txt': zones(1, ' branche encore') })
      return fini(
        `AUTOWIN_LIGNE_RETIREE: {"fichier":"a.txt","ligne":"zone 0 branche","raison":"remplacée par la branche elle-même"}`
      )
    })
    expect(issue.etat).toBe('regle')
    expect(b.consignes).toHaveLength(2)
    const texte = git(b.copie, 'show', 'HEAD:a.txt')
    expect(texte).toContain('zone 0 travail')
    expect(texte).toContain('zone 0 branche encore')
  })

  it('un fichier aux fins de ligne Windows que chacun a changé ailleurs n’est pas un conflit', async () => {
    const lignes = (premiere: string, derniere: string): string =>
      [premiere, ...'abcdefgh', derniere].join('\r\n') + '\r\n'
    const b = banc(
      {
        'a.txt': troisCotes(1),
        'windows.txt': [lignes('1', '9'), lignes('1', '9 travail'), lignes('1 branche', '9')]
      },
      { finsDeLigneGardees: true }
    )
    const issue = await b.regler(async () => {
      editer(b.copie, 'a.txt', sansMarqueurs)
      return fini()
    })
    expect(issue).toMatchObject({ etat: 'regle', conflit: { fichiers: [{ fichier: 'a.txt' }] } })
    expect(git(b.copie, 'show', 'HEAD:windows.txt')).toBe(lignes('1 branche', '9 travail').trim())
  })

  it('les règles de fusion du dépôt sont celles de la copie, pas du dossier partagé', async () => {
    const b = banc({
      '.gitattributes': ['*.liste merge=union\n', '*.liste merge=union\n', '*.liste merge=union\n'],
      'a.txt': troisCotes(1),
      'suivi.liste': ['1\n', '1\ntravail\n', '1\nbranche\n']
    })
    rmSync(join(b.repo, '.gitattributes'))
    const issue = await b.regler(async () => {
      editer(b.copie, 'a.txt', sansMarqueurs)
      return fini()
    })
    expect(issue).toMatchObject({ etat: 'regle', conflit: { fichiers: [{ fichier: 'a.txt' }] } })
  })

  it('sans conflit : la copie n’est pas touchée et l’agent n’est pas appelé', async () => {
    const b = banc({ 'a.txt': ['a\n', 'b\n', 'a\n'], 'autre.txt': ['1\n', '1\n', '2\n'] })
    expect(await b.regler(async () => fini())).toEqual({ etat: 'sans-conflit' })
    expect(b.consignes).toHaveLength(0)
    expect(git(b.copie, 'status', '--porcelain')).toContain('a.txt')
  })
})

describe('le règlement est refusé et le travail d’avant rendu au même commit', () => {
  it.each<[string, (copie: string) => ReturnType<typeof fini> | void, string]>([
    [
      'une ligne de la branche principale a disparu',
      (c) => editer(c, 'a.txt', (t) => sansMarqueurs(t).replace('zone 0 branche\n', '')),
      'sans raison écrite : zone 0 branche'
    ],
    [
      'une ligne du travail a disparu',
      (c) => editer(c, 'a.txt', (t) => sansMarqueurs(t).replace('zone 0 travail\n', '')),
      'sans raison écrite : zone 0 travail'
    ],
    [
      'un marqueur reste',
      (c) => editer(c, 'a.txt', (t) => t.replace(/^<{7}.*\n/m, '')),
      'un marqueur de conflit reste'
    ],
    [
      'un séparateur reste',
      (c) => editer(c, 'a.txt', (t) => t.replace(/^[<>]{7}.*\n/gm, '')),
      'un marqueur de conflit reste'
    ],
    [
      'un autre fichier a changé',
      (c) => {
        editer(c, 'a.txt', sansMarqueurs)
        writeFileSync(join(c, 'autre.txt'), 'touché\n')
      },
      'hors du conflit : autre.txt'
    ],
    ['le fichier est supprimé', (c) => rmSync(join(c, 'a.txt')), 'a supprimé'],
    [
      'l’agent a enregistré lui-même',
      (c) => {
        editer(c, 'a.txt', sansMarqueurs)
        git(c, 'commit', '-qam', 'fait par l’agent')
      },
      'a touché à git'
    ],
    [
      'la vérification échoue',
      (c) => {
        editer(c, 'a.txt', sansMarqueurs)
        return fini('réglé', [ecriture, commande(PREUVE, 1)])
      },
      'vérification non rejouée'
    ],
    [
      'la vérification précède la dernière écriture',
      (c) => {
        editer(c, 'a.txt', sansMarqueurs)
        return fini('réglé, tests verts', [commande(PREUVE), ecriture])
      },
      'vérification non rejouée'
    ]
  ])('%s', async (_cas, agir, motif) => {
    const b = banc({ 'a.txt': troisCotes(1), 'autre.txt': ['1\n', '1\n', '2\n'] })
    const base = git(b.repo, 'rev-parse', 'HEAD')
    const issue = await b.regler(async () => agir(b.copie) ?? fini())
    expect(issue).toMatchObject({ etat: 'refuse', motif: expect.stringContaining(motif) })
    expect(b.consignes).toHaveLength(1)
    b.intact()
    expect(git(b.repo, 'rev-parse', 'HEAD')).toBe(base)
  })

  it('la branche principale change ces lignes à chaque fois : pas de troisième essai', async () => {
    const b = banc({ 'a.txt': troisCotes(1) })
    const issue = await b.regler(async () => {
      const n = b.consignes.length
      editer(b.copie, 'a.txt', sansMarqueurs)
      b.publier({ 'a.txt': zones(1, ` branche ${n}`) })
      return fini(
        ['zone 0 branche', 'zone 0 branche 1']
          .map(
            (l) =>
              `AUTOWIN_LIGNE_RETIREE: {"fichier":"a.txt","ligne":"${l}","raison":"la branche l’a remplacée"}`
          )
          .join('\n')
      )
    })
    expect(issue).toMatchObject({ motif: expect.stringContaining('après 2 règlements') })
    expect(b.consignes).toHaveLength(2)
    b.intact()
  })

  it('le temps accordé est écoulé alors que l’appel ne rend jamais la main', async () => {
    const b = banc({ 'a.txt': troisCotes(1) })
    const issue = await b.regler(() => new Promise(() => undefined), { delaiMs: 20_000 })
    expect(issue).toEqual({ etat: 'refuse', motif: 'le temps accordé est écoulé' })
    expect(git(b.copie, 'status', '--porcelain')).toBe('')
    // L'agent écrit encore : la fin du travail doit rendre la copie de nouveau, pas enregistrer ses restes.
    const avant = git(b.copie, 'rev-parse', 'HEAD')
    writeFileSync(join(b.copie, 'a.txt'), 'écrit après l’arrêt')
    expect(b.gestionnaire.finalize(RUN)).toMatchObject({ outcome: 'conflict', agentSha: avant })
    b.intact()
  })
})

describe('refus sans aucun appel à l’agent', () => {
  it.each<[string, Parameters<typeof banc>[0], string]>([
    [
      '11 fichiers',
      Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`f${i}.txt`, troisCotes(1)])),
      '11 fichiers en conflit'
    ],
    ['16 zones', { 'a.txt': troisCotes(16) }, '16 zones en conflit'],
    ['supprimé par la branche', { 'a.txt': ['1\n', '2\n', null] }, 'd’un seul côté'],
    [
      'fichier binaire',
      { 'a.bin': [Buffer.from([0, 1]), Buffer.from([0, 2]), Buffer.from([0, 3])] },
      'n’est pas un fichier texte'
    ]
  ])('%s', async (_cas, fichiers, motif) => {
    const b = banc(fichiers)
    const appel = vi.fn(async () => fini())
    expect(await b.regler(appel)).toMatchObject({
      etat: 'refuse',
      motif: expect.stringContaining(motif)
    })
    expect(appel).not.toHaveBeenCalled()
  })
})

describe('l’app s’est arrêtée en plein règlement', () => {
  const interrompre = () => {
    const b = banc({ 'a.txt': troisCotes(1) })
    git(b.copie, 'commit', '-qam', 'travail')
    const avant = git(b.copie, 'rev-parse', 'HEAD')
    git(b.repo, 'update-ref', `refs/autowin/reglement/${RUN}`, avant)
    expect(() => git(b.copie, 'merge', '--no-commit', 'main')).toThrow()
    writeFileSync(join(b.copie, 'neuf.txt'), 'à moitié')
    return { ...b, avant }
  }

  it('la copie rouverte reprend le travail d’avant', async () => {
    const b = interrompre()
    await rendreUnReglementInterrompu(b.repo, b.copie, RUN)
    expect(git(b.copie, 'rev-parse', 'HEAD')).toBe(b.avant)
    expect(git(b.copie, 'status', '--porcelain')).toBe('')
    expect(git(b.repo, 'for-each-ref', 'refs/autowin/reglement')).toBe('')
  })

  it('aucun enregistrement ne part de la copie à moitié réglée', () => {
    const b = interrompre()
    expect(b.gestionnaire.finalize(RUN)).toMatchObject({ outcome: 'conflict', agentSha: b.avant })
    expect(git(b.repo, 'rev-parse', `refs/autowin/rescue/${RUN}`)).toBe(b.avant)
  })
})

describe('les commandes de preuve à rejouer', () => {
  it('garde les dernières réussies, sans doublon, dont le code de sortie est lisible', () => {
    expect(
      commandesDePreuve([
        commande('npm run a'),
        commande('npm run b'),
        commande('npm run b', 1),
        commande('npm run c'),
        commande('npm run a'),
        commande('npm run cache | tail -5'),
        { ...commande('npm run d'), kind: 'inspection' }
      ])
    ).toEqual(['npm run c', 'npm run a'])
  })

  it('lit le code écrit dans la sortie plutôt que celui de la dernière commande', () => {
    const texte = 'npx vitest run a.test.ts > log 2>&1; echo EXIT=$?'
    expect(commandesDePreuve([{ ...commande(texte), stdout: 'EXIT=0' }])).toEqual([texte])
    expect(commandesDePreuve([{ ...commande(texte), stdout: 'EXIT=1' }])).toEqual([])
  })
})
