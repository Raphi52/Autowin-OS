import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { refusEcritureModAutowin } from '../../shared/garde-mod-autowin'
import { listNativeRegistry } from '../app/native-registry'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { arreterLesTravauxDuFil } from './arret-avant-suppression'
import { listCapabilities, warmCapabilities } from './capability-controls'

/**
 * Des défauts introduits exprès dans les gardes, que les autres tests ne voyaient pas
 * (`scripts/defauts-injectes.mjs`, tirage-3). Chaque cas couvre la fonction entière, pas la seule ligne.
 */

const dossiers: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
})

describe('la liste des skills', () => {
  it('montre le texte d’une skill dès sa modification, pas à la demande d’après', async () => {
    const local = mkdtempSync(join(tmpdir(), 'autowin-trous-skills-'))
    dossiers.push(local)
    vi.stubEnv('LOCALAPPDATA', local)
    const skill = join(local, 'autowin-os', 'skills', 'essai-trous')
    mkdirSync(skill, { recursive: true })
    const ecrire = (description: string): void =>
      writeFileSync(
        join(skill, 'SKILL.md'),
        `---\nname: essai-trous\ndescription: ${description}\n---\n`
      )
    const lue = async (): Promise<string | undefined> =>
      (await listCapabilities('skills')).find((s) => s.id === 'essai-trous')?.description

    ecrire('premier texte')
    await warmCapabilities()
    expect(await lue()).toBe('premier texte')
    ecrire('second texte')
    expect(await lue()).toBe('second texte')
    // La relecture anticipée sert les lectures synchrones, qui ne vont pas au disque d'elles-mêmes.
    ecrire('troisième texte')
    await warmCapabilities()
    expect(listNativeRegistry('skills').find((s) => s.id === 'essai-trous')?.description).toBe(
      'troisième texte'
    )
  })
})

describe('le mod chargé par tous les runs', () => {
  const PROTEGE = 'D:\\Depot\\mods\\protege'
  const refuse = (chemin: string): boolean =>
    refusEcritureModAutowin(
      { outil: 'Write', chemin, shell: '', cwd: 'D:\\copies\\run-1', estUnRun: true },
      PROTEGE
    ) !== undefined

  it.each([
    ['chemin entier', 'D:\\Depot\\mods\\protege\\a.md'],
    ['le dossier lui-même', 'D:/Depot/mods/protege'],
    ['forme de Git Bash', '/d/Depot/mods/protege/a.md'],
    ['chemin relatif', '..\\..\\Depot\\mods\\protege\\a.md'],
    ['autant de « .. » que de dossiers', 'D:/copies/../Depot/mods/protege/a.md'],
    ['plus de « .. » que de dossiers', 'D:/../../Depot/mods/protege/a.md'],
    ['relatif, au-delà du disque', '../../../../Depot/mods/protege/a.md'],
    ['points et barres en trop', 'D:/./Depot//mods/./protege/a.md']
  ])('refuse une écriture : %s', (_cas, chemin) => {
    expect(refuse(chemin)).toBe(true)
  })

  it.each([
    ['le mod de la copie de travail', 'mods/protege/a.md'],
    ['un voisin au nom plus long', 'D:/Depot/mods/protege-bis/a.md'],
    ['ressort du mod', 'D:/Depot/mods/protege/../autre/a.md'],
    ['un autre disque', 'E:/Depot/mods/protege/a.md']
  ])('laisse passer : %s', (_cas, chemin) => {
    expect(refuse(chemin)).toBe(false)
  })
})

describe('supprimer un fil arrête d’abord ses travaux', () => {
  it('le run est coupé même quand le fil se supprime lui-même, sans attendre son propre tour', async () => {
    const gestes: string[] = []
    const travaux = {
      couperLeRun: (id: string) => gestes.push(`run ${id}`) > 0,
      tours: {
        abort: (id: string) => gestes.push(`tour ${id}`) > 0,
        abortAndWait: () => new Promise<never>(() => gestes.push('attente'))
      }
    }
    await arreterLesTravauxDuFil('conv-1', travaux as never, true)
    expect(gestes).toEqual(['tour conv-1', 'run conv-1'])
  })

  it('depuis un autre fil, le tour est attendu, et sa fin n’arrive qu’une fois le run coupé', async () => {
    const gestes: string[] = []
    let finir = (): void => undefined
    const travaux = {
      couperLeRun: (id: string) => {
        gestes.push(`run ${id}`)
        setImmediate(finir)
        return true
      },
      tours: {
        abort: () => gestes.push('sans attendre') > 0,
        abortAndWait: (id: string) => {
          gestes.push(`tour ${id}`)
          return new Promise<void>((resolve) => {
            finir = () => {
              gestes.push('fini')
              resolve()
            }
          })
        }
      }
    }
    await arreterLesTravauxDuFil('conv-1', travaux as never)
    expect(gestes).toEqual(['tour conv-1', 'run conv-1', 'fini'])
    // Sans tour en vol, le run est coupé quand même.
    gestes.length = 0
    await arreterLesTravauxDuFil('conv-2', { couperLeRun: travaux.couperLeRun })
    expect(gestes).toEqual(['run conv-2'])
  })
})
