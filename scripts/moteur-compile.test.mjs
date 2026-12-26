import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import configurer, { configuration as config } from '../electron.vite.config'
import moteurSeul from '../electron.vite.config.moteur'
import { MANIFESTE_MOTEUR, moteurDejaCompile, pluginManifesteMoteur } from './moteur-compile.mjs'

let racine = ''
const manifeste = () => join(racine, 'sortie', MANIFESTE_MOTEUR)
const ecrire = (chemin, contenu) => {
  mkdirSync(join(racine, chemin, '..'), { recursive: true })
  writeFileSync(join(racine, chemin), contenu)
}

beforeEach(() => {
  // Le dossier temporaire de Windows peut porter un nom court (format 8.3) que Vite rend en entier :
  // les sources sembleraient alors hors de la racine.
  racine = realpathSync.native(mkdtempSync(join(tmpdir(), 'aos-moteur-compile-')))
  ecrire('src/main/index.ts', "import { x } from '../../ailleurs/x'\nconsole.log(x)\n")
  ecrire('src/preload/index.ts', "console.log('liaison')\n")
  ecrire('ailleurs/x.ts', 'export const x = 1\n')
})
afterEach(() => rmSync(racine, { recursive: true, force: true }))

/** Compile les deux cibles comme electron-vite : l'une après l'autre, avec le même greffon. */
async function compiler({
  depuisMs = Date.now() + 60_000,
  entre,
  cibles = ['main', 'preload']
} = {}) {
  const greffon = pluginManifesteMoteur({ racine, depuisMs })
  for (const cible of cibles) {
    await build({
      root: racine,
      configFile: false,
      logLevel: 'silent',
      plugins: [greffon],
      build: {
        outDir: join(racine, 'sortie', cible),
        ssr: join(racine, 'src', cible, 'index.ts'),
        rollupOptions: { output: { entryFileNames: '[name].js' } }
      }
    })
    if (cible === 'main') entre?.()
  }
}

it('nomme les sources réellement compilées, hors des dossiers du moteur aussi, et chaque fichier produit', async () => {
  await compiler()
  const lu = JSON.parse(readFileSync(manifeste(), 'utf8'))
  expect(Object.keys(lu.sources)).toEqual(
    expect.arrayContaining(['src/main/index.ts', 'src/preload/index.ts', 'ailleurs/x.ts'])
  )
  expect(lu.sources['ailleurs/x.ts'].sha256).toMatch(/^[0-9a-f]{64}$/)
  expect(lu.sources['package-lock.json']).toBeNull()
  expect(Object.keys(lu.fichiers).sort()).toEqual(['main/index.js', 'preload/index.js'])
})

it('efface l’ancien manifeste dès le début : une compilation arrêtée entre les deux cibles n’en laisse aucun', async () => {
  await compiler()
  await compiler({ cibles: ['main'] })
  expect(existsSync(manifeste())).toBe(false)
})

it('n’écrit rien quand une source a changé ou disparu pendant la compilation', async () => {
  await compiler({ depuisMs: Date.now() - 60_000 })
  expect(existsSync(manifeste())).toBe(false)
  await compiler({ entre: () => rmSync(join(racine, 'ailleurs/x.ts')) })
  expect(existsSync(manifeste())).toBe(false)
})

it('est posé sur le moteur ET la liaison, en une seule instance, au lancement comme en coulisse', () => {
  const greffon = (cible) =>
    cible?.plugins?.find((plugin) => plugin?.name === 'autowin:manifeste-moteur')
  expect(greffon(config.main)).toBeDefined()
  expect(greffon(config.preload)).toBe(greffon(config.main))
  expect(greffon(moteurSeul.main)).toBe(greffon(config.main))
  expect(greffon(moteurSeul.preload)).toBe(greffon(config.main))
})

/** Un `npm run dev` tapé à la main, dont le contrôle Python répond `reponse`. */
const lancer = (reponse, { argv = ['dev'], env = {} } = {}) => {
  const executer = vi.fn(() => ({ status: 0, stdout: '', stderr: '', ...reponse }))
  const dire = vi.fn()
  const saute = moteurDejaCompile({ racine, argv, env, executer, dire })
  return { saute, executer, dire, env }
}

it('un `npm run dev` à la main saute la compilation d’un moteur prouvé à jour, et elle seule', () => {
  expect(lancer({ stdout: '["en-place", "à jour"]' }).saute).toBe(true)
  expect(lancer({ stdout: '["repris", "coulisse"]' }).saute).toBe(true)
  const essai = ['dev', '--', '--user-data-dir=x']
  expect(lancer({ stdout: '["en-place", ""]' }, { argv: essai }).saute).toBe(true)
})

it('compile au moindre doute, en disant pourquoi', () => {
  const absent = Object.assign(new Error('spawnSync py ENOENT'), { code: 'ENOENT' })
  for (const reponse of [
    { stdout: '["a-compiler", "src/main/index.ts a changé"]' },
    { stdout: '' },
    { stdout: 'null' },
    { stdout: '["autre", ""]' },
    { stdout: '["en-place", ""]', status: 1 },
    { stdout: '["en-place", ""]', status: null, error: absent }
  ]) {
    const { saute, dire } = lancer(reponse)
    expect(saute, JSON.stringify(reponse)).toBe(false)
    expect(dire).toHaveBeenCalledWith(expect.stringContaining('compil'))
  }
})

it('ne contrôle rien quand le lanceur a déjà décidé, ou quand une option change la compilation', () => {
  const oui = { stdout: '["en-place", ""]' }
  for (const argv of [
    ['dev', '--rendererOnly'],
    ['dev', '--watch'],
    ['dev', '--outDir', 'x'],
    ['build']
  ]) {
    const { saute, executer } = lancer(oui, { argv })
    expect(saute, argv.join(' ')).toBe(false)
    expect(executer).not.toHaveBeenCalled()
  }
  const { saute, executer, env } = lancer(oui, { env: { AUTOWIN_MOTEUR: 'a-compiler' } })
  expect(saute).toBe(false)
  expect(executer).not.toHaveBeenCalled()
  // L'app en hériterait, et tout `npm run dev` lancé depuis elle compilerait pour toujours.
  expect(env).toEqual({})
})

it('une vraie compilation garde toujours le moteur et la liaison', () => {
  const argv = process.argv
  process.argv = ['node', 'electron-vite', 'dev']
  try {
    expect(configurer({ command: 'build', mode: 'production' })).toBe(config)
  } finally {
    process.argv = argv
  }
})
