import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * Une sonde jouée dans un VRAI Electron jamais montré, avec les options d'`index.ts`.
 *
 * Partagée par les tests qui vérifient ce que Chromium fait d'une fenêtre cachée : une doublure ne
 * dirait rien de sa priorité ni de son attente.
 */
export const OPTION_PRIORITE = 'disable-renderer-backgrounding'

const source = readFileSync(new URL('../index.ts', import.meta.url), 'utf8')

/** Les options posées sans condition par `index.ts`, telles qu'elles partent à Chromium. */
export const optionsDeLApp: string[][] = [
  ...source.matchAll(/^app\.commandLine\.appendSwitch\('([^']+)'(?:,\s*'([^']+)')?\)/gmu)
].map((m) => [m[1], m[2] ?? ''])

/** Les mêmes, privées de celle qui garde sa priorité à l'interface cachée. */
export const optionsSansPriorite = optionsDeLApp.filter(([nom]) => nom !== OPTION_PRIORITE)

/** Avant le programme de la sonde : données à part, et les options reçues posées avant `ready`. */
const PREAMBULE = `const { app, BrowserWindow } = require('electron')
const { join } = require('node:path')
app.setPath('userData', join(__dirname, 'donnees'))
for (const [nom, valeur] of require('./options.json')) app.commandLine.appendSwitch(nom, valeur)
const rendreReleve = (releve) => {
  require('node:fs').writeFileSync(join(__dirname, 'releve.json'), JSON.stringify(releve))
  app.exit(0)
}
`

const dossiers: string[] = []
const enfants: ChildProcess[] = []
let rangees = false

/** Un dossier temporaire que `rangerLesSondes` retire. */
export function dossierDeSonde(): string {
  // Préparation trop longue : le test a déjà échoué et rangé, plus rien ne doit démarrer derrière lui.
  if (rangees) throw new Error('Sondes déjà rangées : le délai de préparation est dépassé.')
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-sonde-electron-'))
  dossiers.push(dossier)
  return dossier
}

/** Joue `programme` (il finit par `rendreReleve(...)`) dans un Electron neuf et rend son relevé. */
export async function jouerSonde<Releve>(programme: string, options: string[][]): Promise<Releve> {
  const dossier = dossierDeSonde()
  writeFileSync(join(dossier, 'package.json'), '{"name":"sonde-electron","main":"main.js"}')
  writeFileSync(join(dossier, 'main.js'), PREAMBULE + programme)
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

/** Rien ne reste derrière la suite, même délai dépassé : chaque sonde vivante part avec son arbre. */
export function rangerLesSondes(): void {
  rangees = true
  for (const enfant of enfants.splice(0)) {
    if (enfant.pid === undefined || enfant.exitCode !== null || enfant.signalCode !== null) continue
    try {
      execFileSync('taskkill', ['/PID', String(enfant.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      })
    } catch {
      // Elle s'est arrêtée entre la lecture de son état et l'appel : il n'y a plus rien à fermer.
    }
  }
  // Un arbre arrêté de force rend ses fichiers un instant après sa mort : `rmSync` échouait aussitôt.
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier, { tentatives: 30 })
}
