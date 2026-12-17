import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * L'INTERFACE CACHÉE GARDE SA PRIORITÉ — joué sur un vrai Electron, avec les options d'`index.ts`.
 *
 * Seul le processus réel dit la priorité que Chromium lui donne : une doublure ne prouverait rien.
 * On lit la PRIORITÉ et non une durée, qui dépendrait de la charge du poste pendant la suite. La
 * fenêtre n'est jamais montrée : rien n'apparaît à l'écran.
 */
const OPTION = 'disable-renderer-backgrounding'
const source = readFileSync(new URL('../index.ts', import.meta.url), 'utf8')
/** Les options posées sans condition par `index.ts`, telles qu'elles partent à Chromium. */
const optionsDeLApp = [
  ...source.matchAll(/^app\.commandLine\.appendSwitch\('([^']+)'(?:,\s*'([^']+)')?\)/gmu)
].map((m) => [m[1], m[2] ?? ''])

const SONDE = `const { app, BrowserWindow } = require('electron')
const { getPriority, setPriority } = require('node:os')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
app.setPath('userData', join(__dirname, 'donnees'))
for (const [nom, valeur] of require('./options.json')) app.commandLine.appendSwitch(nom, valeur)
app.whenReady().then(async () => {
  let releve
  try {
    const fenetre = new BrowserWindow({ show: false, skipTaskbar: true })
    await fenetre.loadURL('data:text/html,<p>sonde</p>')
    const page = fenetre.webContents
    fenetre.hide()
    // Chromium change la priorité après coup : on attend la baisse, au plus 4 s.
    const pid = page.getOSProcessId()
    let priorite = getPriority(pid)
    for (let i = 0; i < 40 && priorite === 0; i++) {
      await new Promise((suite) => setTimeout(suite, 100))
      priorite = getPriority(pid)
    }
    // Priorité relevée : on la rend à la page, sinon la question suivante attend son tour des minutes.
    setPriority(pid, 0)
    releve = { priorite, visibilite: await page.executeJavaScript('document.visibilityState') }
  } catch (erreur) {
    releve = { erreur: String(erreur) }
  }
  writeFileSync(join(__dirname, 'releve.json'), JSON.stringify(releve))
  app.exit(0)
})`

interface Releve {
  priorite?: number
  visibilite?: string
  erreur?: string
}

const dossiers: string[] = []
const enfants: ChildProcess[] = []

async function releverFenetreCachee(options: string[][]): Promise<Releve> {
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-priorite-'))
  dossiers.push(dossier)
  writeFileSync(join(dossier, 'package.json'), '{"name":"sonde-priorite","main":"main.js"}')
  writeFileSync(join(dossier, 'main.js'), SONDE)
  writeFileSync(join(dossier, 'options.json'), JSON.stringify(options))
  const electron = createRequire(import.meta.url)('electron') as string
  const env = { ...process.env }
  // Hérité d'un Electron lancé comme node : la sonde n'aurait alors ni fenêtre ni `app`.
  delete env.ELECTRON_RUN_AS_NODE
  await new Promise<void>((resolve, reject) => {
    const enfant = spawn(electron, [dossier], { env, stdio: 'ignore', windowsHide: true })
    enfants.push(enfant)
    enfant.once('error', reject)
    enfant.once('exit', () => resolve())
  })
  return JSON.parse(readFileSync(join(dossier, 'releve.json'), 'utf8')) as Releve
}

// La classe de priorité abaissée est un comportement de Chromium sous Windows, la cible de l'app.
describe.runIf(process.platform === 'win32')('priorité de l’interface cachée', () => {
  let app: Releve
  let sansOption: Releve
  beforeAll(async () => {
    ;[app, sansOption] = await Promise.all([
      releverFenetreCachee(optionsDeLApp),
      releverFenetreCachee(optionsDeLApp.filter(([nom]) => nom !== OPTION))
    ])
  }, 240_000)
  afterAll(() => {
    // Délai dépassé : aucun Electron de sonde ne reste derrière la suite.
    for (const enfant of enfants) if (enfant.exitCode === null) enfant.kill()
    for (const dossier of dossiers)
      rmSync(dossier, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  it('avec les options de l’app, elle reste en priorité normale', () => {
    expect(app).toEqual({ priorite: 0, visibilite: 'hidden' })
  })

  it('sans l’option, Chromium la relègue : la sonde voit bien le défaut', () => {
    expect(sansOption.visibilite).toBe('hidden')
    expect(sansOption.priorite).toBeGreaterThan(0)
  })
})
