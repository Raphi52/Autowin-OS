import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ouvrirNodeDeLApp, type NodeDeLApp } from './node-de-l-app'

/** L'Electron du dépôt joue l'exécutable de l'app : même binaire, même mode Node. */
const ELECTRON = join(
  process.cwd(),
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron'
)

const ouverts: NodeDeLApp[] = []
afterEach(() => {
  for (const node of ouverts.splice(0)) node.fermer()
})

function ouvrir(): NodeDeLApp {
  const node = ouvrirNodeDeLApp(ELECTRON, { ...process.versions, electron: '0.0.0-test' })
  if (!node) throw new Error('aucun node de l’app alors qu’Electron est annoncé')
  ouverts.push(node)
  return node
}

/** `node …` tapé comme le font `vitest.cmd` et `npm run` : résolu par le PATH, jamais par chemin. */
function nodeDuPath(dossierEnTete: string, ...args: string[]): ReturnType<typeof spawnSync> {
  const env = { ...process.env, PATH: `${dossierEnTete}${delimiter}${process.env.PATH ?? ''}` }
  return process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/c', 'node', ...args], { env, encoding: 'utf8', windowsHide: true })
    : spawnSync('node', args, { env, encoding: 'utf8' })
}

describe('le node de l’app, mis en tête du PATH', () => {
  it('hors d’Electron, il n’y a rien à relancer : le node du poste reste', () => {
    expect(ouvrirNodeDeLApp(ELECTRON, { ...process.versions, electron: undefined as never })).toBe(
      undefined
    )
  })

  it('`node` lance l’exécutable de l’app en mode Node, avec node:sqlite', () => {
    expect(existsSync(ELECTRON)).toBe(true)
    const node = ouvrir()
    const sortie = nodeDuPath(
      node.dossier,
      '-e',
      "console.log([process.versions.electron, process.env.ELECTRON_RUN_AS_NODE, process.env.ELECTRON_NO_ASAR, typeof process.getBuiltinModule('node:sqlite')?.DatabaseSync].join(' '))"
    )
    expect(sortie.status).toBe(0)
    expect(String(sortie.stdout).trim()).toMatch(/^\d+\.\d+\.\d+ 1 1 function$/)
  })

  it('rend le code de sortie de ce qu’il lance : un rouge reste un rouge', () => {
    const node = ouvrir()
    expect(nodeDuPath(node.dossier, '-e', 'process.exit(3)').status).toBe(3)
  })

  it('dit au juge quel Node a joué, et son dossier disparaît à la fermeture', () => {
    const node = ouvrir()
    expect(node.libelle).toBe(`Node ${process.versions.node} de l’app (Electron 0.0.0-test)`)
    expect(readdirSync(node.dossier).length).toBe(1)
    node.fermer()
    expect(existsSync(node.dossier)).toBe(false)
  })
})
