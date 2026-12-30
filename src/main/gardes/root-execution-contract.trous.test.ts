import { describe, expect, it } from 'vitest'
import type { ExecutionEvidence } from '../providers/types'
import {
  ROOT_DOD,
  cibleNommeeTouchee,
  ciblesNommees,
  etatDeCloture,
  programmeSansEcriture,
  rootDodLabels,
  rootRequirementChecks,
  runEnLectureSeule
} from './root-execution-contract'

const verification = (command: string, reste: Partial<ExecutionEvidence> = {}): ExecutionEvidence =>
  ({ kind: 'verification', status: 'completed', ok: true, exitCode: 0, command, ...reste }) as never
const mutation = (chemin: string, reste: Partial<ExecutionEvidence> = {}): ExecutionEvidence =>
  ({
    kind: 'mutation',
    status: 'completed',
    ok: true,
    filePath: chemin,
    paths: [chemin],
    ...reste
  }) as never

const coche = (tache: string, label: string, ...preuves: ExecutionEvidence[]): unknown =>
  rootRequirementChecks(tache, {
    phases: [{ phase: 'build', text: 'fait', executionEvidence: preuves }]
  }).find((check) => check.label === label)?.checked

describe('la preuve de tests doit être celle qui a été demandée', () => {
  it.each([
    ['npm test', 'npm run test', 'npx vitest run a.test.ts'],
    ['vitest', 'npx vitest run a.test.ts', 'npm test'],
    ['pytest', 'pytest -q', 'npx vitest run'],
    ['dotnet test', 'dotnet test X.csproj', 'npx vitest run'],
    ['les tests', 'npx jest', 'npm run lint']
  ])('« lance %s » : « %s » compte, « %s » non', (demandee, bonne, autre) => {
    const tache = `Corrige le calcul du total puis lance ${demandee} et les tests`
    expect(coche(tache, ROOT_DOD.tests, verification(bonne))).toBe(true)
    expect(coche(tache, ROOT_DOD.tests, verification(autre))).toBe(false)
  })

  it('une commande en échec, ou une simple écriture, ne prouve aucun test', () => {
    const tache = 'Corrige le calcul du total puis lance vitest'
    const commande = 'npx vitest run'
    expect(coche(tache, ROOT_DOD.tests, verification(commande, { exitCode: 1 }))).toBe(false)
    expect(coche(tache, ROOT_DOD.tests, verification(commande, { ok: false }))).toBe(false)
    expect(coche(tache, ROOT_DOD.tests, verification(commande, { status: 'cancelled' }))).toBe(
      false
    )
    expect(coche(tache, ROOT_DOD.tests, verification(commande, { kind: 'mutation' }))).toBe(false)
    expect(coche(tache, ROOT_DOD.tests, verification(commande, { exitCode: undefined }))).toBe(true)
  })
})

describe('chaque obligation demandée a sa case, cochée sur sa seule preuve', () => {
  const tache = 'Analyse le module, corrige le calcul du total, lance vitest puis fais un commit'

  it('les quatre cases sont annoncées, et cochées une par une', () => {
    const toutes = [ROOT_DOD.analysis, ROOT_DOD.mutation, ROOT_DOD.tests, ROOT_DOD.commit]
    expect(rootDodLabels(tache)).toEqual(toutes)
    const vide = rootRequirementChecks(tache, { phases: [] })
    expect(vide).toEqual(toutes.map((label) => ({ label, checked: false })))
    const plein = rootRequirementChecks(tache, {
      phases: [
        {
          phase: 'build',
          text: 'livré',
          executionEvidence: [mutation('src/a.ts'), verification('npx vitest run')]
        }
      ],
      publishedCommitSha: 'abc123'
    })
    expect(plein).toEqual(toutes.map((label) => ({ label, checked: true })))
  })

  it('une écriture ratée ou un identifiant de commit vide ne coche rien', () => {
    const checks = rootRequirementChecks(tache, {
      phases: [
        { phase: 'build', text: ' ', executionEvidence: [mutation('src/a.ts', { ok: false })] }
      ],
      publishedCommitSha: '  '
    })
    expect(checks.map((check) => check.checked)).toEqual([false, false, false, false])
  })

  it('un programme qui n’écrit pas ne garde que l’analyse ; un programme inconnu garde tout', () => {
    expect(rootDodLabels(tache, ['scout', 'frame'])).toEqual([ROOT_DOD.analysis])
    expect(rootDodLabels(tache, ['frame', 'build'])).toHaveLength(4)
    expect(rootDodLabels(tache, [])).toHaveLength(4)
    expect(programmeSansEcriture(undefined)).toBe(false)
    expect(programmeSansEcriture(['ma-skill'])).toBe(true)
    expect(runEnLectureSeule([])).toBe(false)
    expect(runEnLectureSeule([{ phase: 'scout' }])).toBe(true)
    expect(runEnLectureSeule([{ phase: 'scout' }, { phase: 'judge' }])).toBe(false)
  })
})

describe('la clôture d’un run', () => {
  const VAGUE = 'Analyse le menu du haut. Voilà pour la suite'
  const cases = (
    phases: Parameters<typeof etatDeCloture>[1],
    preuve: boolean,
    demandee: boolean,
    tache = VAGUE
  ): unknown => etatDeCloture(tache, phases, preuve, demandee).dod

  it('une écriture attendue ajoute sa case, qui suit la preuve ; sinon aucune case', () => {
    const build = [{ phase: 'build', text: 'fait' }]
    expect(cases(build, false, true)).toContainEqual({ label: ROOT_DOD.mutation, checked: false })
    expect(cases(build, true, true)).toContainEqual({ label: ROOT_DOD.mutation, checked: true })
    expect(JSON.stringify(cases(build, true, false))).not.toContain(ROOT_DOD.mutation)
    expect(JSON.stringify(cases([{ phase: 'scout', text: 'x' }], false, true))).not.toContain(
      ROOT_DOD.mutation
    )
  })

  it('la case d’écriture n’est jamais en double', () => {
    const dod = etatDeCloture(
      'Corrige le calcul du total',
      [{ phase: 'build', text: 'fait', executionEvidence: [mutation('src/a.ts')] }],
      true,
      true
    ).dod
    expect(dod.filter((check) => check.label === ROOT_DOD.mutation)).toEqual([
      { label: ROOT_DOD.mutation, checked: true }
    ])
  })

  it('le commit, fait après la clôture, n’est pas réclamé ici', () => {
    const dod = cases([{ phase: 'build', text: 'x' }], true, true, 'Corrige x puis fais un commit')
    expect(JSON.stringify(dod)).not.toContain(ROOT_DOD.commit)
  })
})

describe('la cible nommée et le fichier réellement écrit', () => {
  const rien = (): boolean => false
  const touche = (
    cible: string,
    ecrit: string,
    existe: (chemin: string) => boolean = rien
  ): string => cibleNommeeTouchee(`Corrige ${cible}:12`, [mutation(ecrit)], existe)

  it.each([
    ['src/main/a.ts', 'src/main/a.ts'],
    ['src/main/a.ts', 'copie/src/main/a.ts'],
    ['copie/src/main/a.ts', 'src/main/a.ts'],
    // Descendu dans un sous-dossier, avec ou sans dossier au-dessus.
    ['src/main/a.ts', 'src/main/app/a.ts'],
    ['src/main/a.ts', 'copie/src/main/app/a.ts'],
    // Remonté dans le dossier parent.
    ['src/main/vues/a.ts', 'src/main/a.ts'],
    ['src/main/vues/a.ts', 'copie/src/main/a.ts']
  ])('demande %s, écrit %s : touchée', (cible, ecrit) => {
    expect(touche(cible, ecrit)).toBe('touchee')
  })

  it.each([
    ['src/main/a.ts', 'src/main/b.ts'],
    ['src/main/a.ts', 'src/main/xa.ts'],
    ['src/main/a.ts', 'autre/lieu/a.ts'],
    // Le dossier parent d’un dossier de premier niveau est la racine : trop vague pour conclure.
    ['src/a.ts', 'autre/a.ts']
  ])('demande %s, écrit %s : manquée', (cible, ecrit) => {
    expect(touche(cible, ecrit)).toBe('manquee')
  })

  it('si la cible existe toujours, un fichier du même nom ailleurs ne la remplace pas', () => {
    const la = (attendu: string) => (chemin: string) => chemin === attendu
    expect(touche('src/main/a.ts', 'src/main/app/a.ts', la('src/main/a.ts'))).toBe('manquee')
    expect(touche('src/main/a.ts', 'copie/src/main/app/a.ts', la('copie/src/main/a.ts'))).toBe(
      'manquee'
    )
    expect(touche('src/main/vues/a.ts', 'src/main/a.ts', la('src/main/vues/a.ts'))).toBe('manquee')
  })

  it('sans écriture réussie, ou sur un nom qui n’est pas un chemin, la question ne se pose pas', () => {
    const tache = 'Corrige src/main/a.ts:12'
    expect(cibleNommeeTouchee(tache, [], rien)).toBe('sans-objet')
    expect(cibleNommeeTouchee(tache, [mutation('src/b.ts', { ok: false })], rien)).toBe(
      'sans-objet'
    )
    expect(cibleNommeeTouchee(tache, [mutation('stdout')], rien)).toBe('sans-objet')
    expect(cibleNommeeTouchee('Corrige le total', [mutation('src/b.ts')], rien)).toBe('sans-objet')
  })
})

describe('les chemins d’une demande qui sont à modifier', () => {
  const lire = (
    texte: string,
    existe: (chemin: string) => boolean = () => false,
    racine?: string
  ) => ciblesNommees(texte, existe, racine)

  it('chaque chemin une fois, et jamais une adresse web', () => {
    expect(lire('Corrige src/a.ts:1 et src/b.ts:2, puis encore src/a.ts:9')).toEqual([
      'src/a.ts',
      'src/b.ts'
    ])
    expect(lire('Corrige http://hote/src/a.ts:3')).toEqual([])
  })

  it('un chemin interdit ne devient pas une cible, même cité ailleurs avec une ligne', () => {
    expect(lire('Corrige src/b.ts:2 (appelé par src/a.ts:1), sans toucher à src/a.ts')).toEqual([
      'src/b.ts'
    ])
    expect(lire('Corrige src/b.ts:2 et regarde src/a.ts:1 ; src/a.ts : n’y touche pas')).toEqual([
      'src/b.ts'
    ])
  })

  it('un chemin complet se ramène au dépôt le plus proche, sinon il reste entier', () => {
    const depots =
      (...liste: string[]) =>
      (chemin: string) =>
        liste.includes(chemin)
    const tache = 'Corrige D:/Projet/sous/src/a.ts:4'
    expect(lire(tache, depots('D:/projet/.git'))).toEqual(['sous/src/a.ts'])
    expect(lire(tache, depots('D:/projet/.git', 'D:/projet/sous/.git'))).toEqual(['src/a.ts'])
    expect(lire(tache)).toEqual(['projet/sous/src/a.ts'])
  })

  it('une cible hors de la copie est ignorée ; un fichier à créer dans un dossier connu est gardé', () => {
    const copie =
      (...liste: string[]) =>
      (chemin: string) =>
        liste.includes(chemin)
    const tache = 'Corrige src/main/a.ts:4'
    expect(lire(tache, copie('C:/copie/src/main/a.ts'), 'C:/copie/')).toEqual(['src/main/a.ts'])
    expect(lire(tache, copie('C:/copie/src/main'), 'C:/copie')).toEqual(['src/main/a.ts'])
    expect(lire(tache, copie('C:/copie/src'), 'C:/copie')).toEqual([])
  })
})

describe('un cadrage refusé retient la clôture', () => {
  const refuse = { phase: 'frame', text: '⛔ Cadrage incomplet — aucun cas limite' }
  const accepte = { phase: 'frame', text: '## Besoin\nle total' }
  const retenu = (...phases: Array<{ phase: string; text: string }>): boolean =>
    etatDeCloture('Cadre le calcul du total', phases, true, false).dod.some(({ label }) =>
      label.startsWith('Cadrage accepté')
    )
  it('dès la première étape, tant qu’il n’est ni refait ni suivi d’un travail', () => {
    expect(retenu(refuse)).toBe(true)
    expect(retenu({ phase: 'scout', text: 'pistes' }, refuse)).toBe(true)
    expect(retenu(refuse, accepte)).toBe(false)
    expect(retenu(accepte, refuse)).toBe(true)
    expect(retenu(refuse, { phase: 'build', text: 'fait' })).toBe(false)
    expect(retenu({ phase: 'build', text: 'fait' }, refuse)).toBe(true)
    expect(retenu({ phase: 'build', text: 'fait' })).toBe(false)
  })
})
