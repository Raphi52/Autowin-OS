import { mkdirSync, mkdtempSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Sonde réelle sur `node:fs` et `node:fs/promises` (chaque appel passe au vrai disque) pour prouver
 * que le hachage des fichiers attestés n'appelle plus `readFileSync`, rend la main à la boucle
 * d'événements et sert le cache `(mtimeMs, size)` sans relire le disque.
 *
 * Entrées qui font échouer ces tests si la correction est fausse :
 *  (a) conserver `readFileSync` (même dans une fonction `async`) → `compteur.readFileSync > 0` ou
 *      `toursDeBoucle === 0`, rouge ;
 *  (b) absence de cache → `compteur.readFile` augmente au 2e appel sur fichiers inchangés, rouge ;
 *  (c) cache jamais invalidé, ou invalidé uniquement sur `size` (casse le cas « même taille,
 *      `mtimeMs` différent ») ou uniquement sur `mtimeMs` (casse « même `mtimeMs`, taille différente »)
 *      ou qui ignore une suppression → ancienne empreinte ou oracle fantôme renvoyé, rouge.
 */
const compteur = vi.hoisted(() => ({
  readFileSync: 0,
  readFile: 0,
  cheminsLusAsync: [] as string[]
}))

vi.mock('node:fs', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs')>()
  return {
    ...reel,
    readFileSync: ((...args: Parameters<typeof reel.readFileSync>) => {
      compteur.readFileSync += 1
      return reel.readFileSync(...args)
    }) as typeof reel.readFileSync
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...reel,
    readFile: ((...args: Parameters<typeof reel.readFile>) => {
      compteur.readFile += 1
      compteur.cheminsLusAsync.push(String(args[0]))
      return reel.readFile(...args)
    }) as typeof reel.readFile
  }
})

const { loadTrustedLearningOracles } = await import('./learning-oracle-manifest')
const { Orchestrator } = await import('../orchestration/orchestrator')

function razCompteurs(): void {
  compteur.readFileSync = 0
  compteur.readFile = 0
  compteur.cheminsLusAsync.length = 0
}

describe('manifest des oracles d’apprentissage', () => {
  beforeEach(razCompteurs)

  it('charge une couverture explicitement déclarée par le projet', async () => {
    const root = mkdtempSync(join(tmpdir(), 'learning-oracle-'))
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'verify.ps1'), 'exit 0')
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        autowin: {
          learningOracles: [{ command: 'npm test', covers: ['src/**'], attests: ['verify.ps1'] }]
        }
      })
    )

    expect(await loadTrustedLearningOracles(root)).toEqual([
      expect.objectContaining({
        command: 'npm test',
        covers: ['src/**'],
        attestedFiles: ['verify.ps1'],
        attestation: expect.any(String)
      })
    ])
  })

  it('refuse les couvertures qui sortent du workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'learning-oracle-'))
    writeFileSync(join(root, 'verify.ps1'), 'exit 0')
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        autowin: {
          learningOracles: [{ command: 'npm test', covers: ['../secret'], attests: ['verify.ps1'] }]
        }
      })
    )
    expect(await loadTrustedLearningOracles(root)).toEqual([])
  })

  it('déclare un oracle réel pour le chantier outcome-learning d’Autowin', async () => {
    expect(await loadTrustedLearningOracles(process.cwd())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          command:
            'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-brain-outcome-writeback.ps1',
          covers: expect.arrayContaining(['src/main/brain/outcome-learning-policy.ts']),
          attestedFiles: expect.arrayContaining(['scripts/verify-brain-outcome-writeback.ps1'])
        })
      ])
    )
  })

  it('lit et hache les fichiers attestés en asynchrone sans readFileSync et libère la boucle', async () => {
    const root = mkdtempSync(join(tmpdir(), 'learning-oracle-async-'))
    writeFileSync(join(root, 'a.txt'), 'contenu-a')
    writeFileSync(join(root, 'b.txt'), 'contenu-b')
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        autowin: {
          learningOracles: [{ command: 'npm test', covers: ['src/**'], attests: ['a.txt', 'b.txt'] }]
        }
      })
    )
    razCompteurs()

    let toursDeBoucle = 0
    let termine = false
    const compterTours = (): void => {
      if (termine) return
      toursDeBoucle += 1
      setImmediate(compterTours)
    }
    setImmediate(compterTours)

    const oracles = await loadTrustedLearningOracles(root)
    termine = true

    expect(oracles).toHaveLength(1)
    expect(compteur.readFileSync, 'aucun readFileSync bloquant ne doit rester').toBe(0)
    expect(compteur.readFile, 'les lectures doivent passer par fs/promises').toBeGreaterThanOrEqual(
      3
    )
    expect(toursDeBoucle, 'la boucle d’événements doit tourner pendant les E/S').toBeGreaterThan(0)
  })

  it('réutilise le cache sha256 sur (mtimeMs, size) sans relire un fichier inchangé', async () => {
    const root = mkdtempSync(join(tmpdir(), 'learning-oracle-cache-'))
    writeFileSync(join(root, 'verify.ps1'), 'exit 0')
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        autowin: {
          learningOracles: [
            { command: 'npm run test:unit', covers: ['src/**'], attests: ['verify.ps1'] },
            { command: 'npx vitest run', covers: ['src/**'], attests: ['verify.ps1'] }
          ]
        }
      })
    )

    razCompteurs()
    const premier = await loadTrustedLearningOracles(root)
    expect(premier).toHaveLength(2)
    expect(compteur.readFileSync).toBe(0)
    // Deux oracles attestent le même fichier : il ne doit être lu qu'une seule fois.
    const lecturesVerifyPremier = compteur.cheminsLusAsync.filter((c) => c.endsWith('verify.ps1'))
    expect(lecturesVerifyPremier).toHaveLength(1)

    razCompteurs()
    const second = await loadTrustedLearningOracles(root)
    expect(second).toEqual(premier)
    expect(compteur.readFileSync).toBe(0)
    expect(compteur.readFile, 'aucune relecture disque quand rien n’a changé').toBe(0)
  })

  it('invalide le cache dès que la taille, le mtimeMs ou la présence du fichier attesté change', async () => {
    const root = mkdtempSync(join(tmpdir(), 'learning-oracle-inval-'))
    const verifyPath = join(root, 'verify.ps1')
    writeFileSync(verifyPath, 'exit 0')
    const dateBase = new Date('2026-01-01T00:00:00.000Z')
    utimesSync(verifyPath, dateBase, dateBase)
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        autowin: {
          learningOracles: [{ command: 'npm test', covers: ['src/**'], attests: ['verify.ps1'] }]
        }
      })
    )

    const initial = await loadTrustedLearningOracles(root)
    expect(initial).toHaveLength(1)

    // (1) Même taille (6 octets), mtimeMs différent → le cache DOIT s'invalider.
    writeFileSync(verifyPath, 'exit 1')
    const datePlusTard = new Date('2026-01-01T00:00:05.000Z')
    utimesSync(verifyPath, datePlusTard, datePlusTard)
    razCompteurs()
    const apresMtime = await loadTrustedLearningOracles(root)
    expect(apresMtime).toHaveLength(1)
    expect(apresMtime[0].attestation).not.toBe(initial[0].attestation)
    expect(compteur.readFileSync).toBe(0)
    expect(compteur.cheminsLusAsync.filter((c) => c.endsWith('verify.ps1'))).toHaveLength(1)

    // (2) Même mtimeMs, taille différente → le cache DOIT s'invalider.
    writeFileSync(verifyPath, 'exit 1\n# taille modifiee')
    utimesSync(verifyPath, datePlusTard, datePlusTard)
    razCompteurs()
    const apresTaille = await loadTrustedLearningOracles(root)
    expect(apresTaille).toHaveLength(1)
    expect(apresTaille[0].attestation).not.toBe(apresMtime[0].attestation)
    expect(compteur.readFileSync).toBe(0)
    expect(compteur.cheminsLusAsync.filter((c) => c.endsWith('verify.ps1'))).toHaveLength(1)

    // (3) Fichier attesté supprimé → l'oracle est refusé, pas servi depuis un cache fantôme.
    unlinkSync(verifyPath)
    razCompteurs()
    expect(await loadTrustedLearningOracles(root)).toEqual([])
    expect(compteur.readFileSync).toBe(0)
  })

  it('précharge les oracles en asynchrone côté Orchestrator sans aucun readFileSync dans executionOptions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'learning-oracle-orch-'))
    writeFileSync(join(root, 'verify.ps1'), 'exit 0')
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        autowin: {
          learningOracles: [{ command: 'npm test', covers: ['src/**'], attests: ['verify.ps1'] }]
        }
      })
    )
    const orchestrator = new Orchestrator({
      executionWorkspace: root
    } as unknown as ConstructorParameters<typeof Orchestrator>[0])
    razCompteurs()

    await orchestrator.prechargerOraclesDuRun(root, 'run-test-1')
    const options = orchestrator.executionOptions(
      root,
      'workspace-write',
      'run-test-1',
      'build',
      'codex'
    )

    expect(compteur.readFileSync, 'executionOptions ne doit jamais appeler readFileSync').toBe(0)
    expect(options.learningOracles).toEqual([
      expect.objectContaining({
        command: 'npm test',
        attestedFiles: ['verify.ps1']
      })
    ])
  })
})
