import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import {
  composerPromptDeReparation,
  SUITE_QUAND_LA_PORTE_RETENTE_SEULE
} from '../chat/reparation-du-refus'
import { AppCommandBus } from '../commands/commands'
import { ConversationStore } from '../store/conversations'
import {
  envDesBrouillonsAPoser,
  estUnBrouillonIntactDuFil,
  ouvrirLesBrouillonsAPoser
} from './brouillons-a-poser'

/*
 * LA CONSIGNE ET LA GARDE, JOUÉES ENSEMBLE. Le tour de réparation disait « pose la version de ta copie dans le
 * dossier partagé », la garde refusait tout ce qui y écrit : chacune avait ses tests, verts, et les trois
 * réparations échouaient. Ici, la commande lue dans la consigne passe par la vraie garde, lancée comme le CLI
 * la lance, avec l'autorisation que l'app calcule depuis le vrai registre des fichiers.
 */
const GARDE = resolve(process.cwd(), 'scripts', 'garde-ecriture-hors-copie.mjs')
const MOI = 'conv-1'

interface Banc {
  depot: string
  copie: string
  ecrire(conv: string, fichier: string, contenu: string): Promise<void>
  /** Le motif du refus, ou `undefined` si la garde laisse passer. */
  garde(command: string): string | undefined
  cp(fichier: string, source?: string): string
}

async function banc(): Promise<Banc> {
  configureAutowinAppDataBase(mkdtempSync(join(tmpdir(), 'brouillons-donnees-')))
  const depot = realpathSync.native(mkdtempSync(join(tmpdir(), 'brouillons-depot-')))
  const git = (...args: string[]): void => void execFileSync('git', args, { cwd: depot })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  mkdirSync(join(depot, 'src'))
  writeFileSync(join(depot, '.gitignore'), '.autowin-data/\n')
  writeFileSync(join(depot, 'src/a.ts'), 'export const a = 0\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  const copie = join(depot, '.autowin-data', 'autowin-os', 'copies-de-taches', MOI)
  mkdirSync(dirname(copie), { recursive: true })
  git('worktree', 'add', '-q', '--detach', copie)
  for (const f of ['a', 'b'])
    writeFileSync(join(copie, `src/${f}.ts`), `export const ${f} = 'fin'\n`)
  let horloge = 1000
  const bus = new AppCommandBus(
    {
      conversations: new ConversationStore(() => horloge++),
      executionWorkspace: depot,
      getWorktreeRuntimeStatus: () => ({ available: false, workspacePath: depot }),
      getWorktreeConflictDiff: async () => ({ available: false, reason: 'not-conflict' })
    } as never,
    () => undefined
  )
  return {
    depot,
    copie,
    ecrire: async (conv, path, content) => {
      const r = await bus.exec('create_file', { path, content }, conv, undefined, `tour-${conv}`)
      expect(r.error).toBeUndefined()
    },
    garde: (command) => {
      const r = spawnSync(process.execPath, [GARDE], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: copie }),
        encoding: 'utf8',
        env: { ...process.env, ...envDesBrouillonsAPoser(MOI) }
      })
      expect(r.status).toBe(0)
      return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason : undefined
    },
    // La forme écrite dans la consigne elle-même : si elle change, la garde doit toujours l'accepter.
    cp: (fichier, source = fichier) => {
      const consigne = composerPromptDeReparation(
        `Modifié : ${fichier}. ${SUITE_QUAND_LA_PORTE_RETENTE_SEULE}`,
        null
      )
      const forme = /`(cp "[^`]+)`/.exec(consigne)?.[1] ?? 'consigne sans commande'
      return forme
        .replace('<ta copie>/<fichier>', () => `${copie}/${source}`)
        .replace('<dossier partagé>/<fichier>', () => `${depot}/${fichier}`)
    }
  }
}

const ouvrir = (b: Banc): Promise<() => void> =>
  ouvrirLesBrouillonsAPoser({ conversationId: MOI, copie: b.copie, depot: b.depot })

describe('réparation : poser la version de la copie sur un brouillon du même fil', () => {
  let fermer: (() => void) | undefined
  afterEach(() => {
    fermer?.()
    fermer = undefined
    configureAutowinAppDataBase(undefined)
  })

  it('la commande de la consigne passe pour un brouillon intact du fil, seulement pendant la réparation', async () => {
    const b = await banc()
    await b.ecrire(MOI, 'src/b.ts', "export const b = 'brouillon'\n")
    expect(b.garde(b.cp('src/b.ts'))).toMatch(/^Refusé/)

    fermer = await ouvrir(b)
    expect(b.garde(b.cp('src/b.ts'))).toBeUndefined()
    // Le refus d'une autre écriture nomme ce qui est permis.
    expect(b.garde(`rm "${b.depot}/src/b.ts"`)).toMatch(/Exception de cette réparation.*src\/b\.ts/)

    fermer()
    expect(b.garde(b.cp('src/b.ts'))).toMatch(/^Refusé/)
  })

  it('refuse le brouillon d’un autre fil et un fichier sans auteur', async () => {
    const b = await banc()
    await b.ecrire('conv-2', 'src/b.ts', "export const b = 'autre fil'\n")
    writeFileSync(join(b.depot, 'src/a.ts'), 'export const a = 1 // à la main\n')
    fermer = await ouvrir(b)
    expect(envDesBrouillonsAPoser(MOI)).toEqual({})
    for (const f of ['src/a.ts', 'src/b.ts']) expect(b.garde(b.cp(f))).toMatch(/^Refusé/)
  })

  it('refuse un brouillon retouché, avant ou pendant le tour de réparation', async () => {
    const b = await banc()
    await b.ecrire(MOI, 'src/b.ts', "export const b = 'brouillon'\n")
    fermer = await ouvrir(b)
    writeFileSync(join(b.depot, 'src/b.ts'), "export const b = 'retouché'\n")
    expect(b.garde(b.cp('src/b.ts'))).toMatch(/^Refusé/)

    fermer()
    fermer = await ouvrir(b)
    expect(envDesBrouillonsAPoser(MOI)).toEqual({})
  })

  it('n’accepte que la copie à l’identique : ni autre source, ni autre écriture, ni commande accolée', async () => {
    const b = await banc()
    await b.ecrire(MOI, 'src/b.ts', "export const b = 'brouillon'\n")
    fermer = await ouvrir(b)
    const permis = b.cp('src/b.ts')
    const cible = `${b.depot}/src/b.ts`
    for (const commande of [
      b.cp('src/b.ts', 'src/a.ts'),
      b.cp('src/a.ts'),
      `${permis} && ${b.cp('src/a.ts')}`,
      `${permis} && echo x > "${cible}"`,
      `${permis} | tee "${cible}"`,
      `${permis} & rm "${cible}"`,
      `echo x > "${cible}"`,
      `mv "${b.copie}/src/b.ts" "${cible}"`,
      `cp "${b.copie}/src/b.ts" "${b.depot}/src"`,
      `cp "${b.copie}/$(echo src/a.ts)" "${cible}"`
    ])
      expect(b.garde(commande), commande).toMatch(/^Refusé/)
    expect(b.garde(`${permis}\n`), 'un retour à la ligne final ne change rien').toBeUndefined()
    expect(b.garde(`cp src/b.ts "${cible}"`), 'source relative à la copie').toBeUndefined()
    // La garde juge sans rien écrire.
    expect(readFileSync(cible, 'utf8')).toContain('brouillon')
  })

  it('un fichier que le fil a seulement vu changer n’est pas son brouillon', () => {
    const mien = { conversation: MOI, le: '', toi: true, diffInchange: true }
    expect(estUnBrouillonIntactDuFil([mien])).toBe(true)
    expect(estUnBrouillonIntactDuFil([{ ...mien, vuSeulement: true }])).toBe(false)
    expect(estUnBrouillonIntactDuFil([mien, { ...mien, toi: false }])).toBe(false)
    expect(estUnBrouillonIntactDuFil([])).toBe(false)
  })
})
