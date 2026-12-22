import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  jouerSonde,
  optionsDeLApp,
  optionsSansPriorite,
  rangerLesSondes
} from './sonde-electron.test-helpers'

/**
 * L'INTERFACE CACHÉE GARDE SA PRIORITÉ — joué sur un vrai Electron, avec les options d'`index.ts`.
 *
 * Seul le processus réel dit la priorité que Chromium lui donne : une doublure ne prouverait rien.
 * On lit ici la PRIORITÉ, qui ne dépend pas de la charge du poste ; l'attente qu'elle coûte au chat
 * se mesure dans `affichage-fenetre-cachee.reel.test.ts`. La fenêtre n'est jamais montrée : rien
 * n'apparaît à l'écran.
 */
const SONDE = `const { getPriority, setPriority } = require('node:os')
// Un agent lance la suite en priorité réduite, dont la page hériterait.
setPriority(process.pid, 0)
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
  rendreReleve(releve)
})`

interface Releve {
  priorite?: number
  visibilite?: string
  erreur?: string
}

// La classe de priorité abaissée est un comportement de Chromium sous Windows, la cible de l'app.
describe.runIf(process.platform === 'win32')('priorité de l’interface cachée', () => {
  let app: Releve
  let sansOption: Releve
  beforeAll(async () => {
    ;[app, sansOption] = await Promise.all([
      jouerSonde<Releve>(SONDE, optionsDeLApp),
      jouerSonde<Releve>(SONDE, optionsSansPriorite)
    ])
  }, 240_000)
  afterAll(rangerLesSondes)

  it('avec les options de l’app, elle reste en priorité normale', () => {
    expect(app).toEqual({ priorite: 0, visibilite: 'hidden' })
  })

  it('sans l’option, Chromium la relègue : la sonde voit bien le défaut', () => {
    expect(sansOption.visibilite).toBe('hidden')
    expect(sansOption.priorite).toBeGreaterThan(0)
  })
})
