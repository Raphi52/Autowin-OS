import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOOT_SPLASH_DOCUMENT } from '../../shared/boot-splash'
import { chargerLeFenetrage, type FausseFenetre } from './fausse-fenetre.test-helpers'
import { appels, chercher, evaluer, lireLeCode, nomDe } from './structure-du-code.test-helpers'

/**
 * L'écran d'attente du démarrage et le découplage qui le rend utile.
 *
 * MESURÉ AU CHRONOMÈTRE, en développement, cache chaud : 30 à 44 secondes s'écoulaient sans AUCUNE
 * fenêtre, puis l'interface apparaissait vers 70-80 s. Pendant ce trou, on relance l'application
 * plusieurs fois en croyant qu'elle n'a pas démarré.
 *
 * La cause n'était pas le rendu : `readLegacyRendererStorage` ouvre une fenêtre CACHÉE et y charge le
 * renderer entier — juste pour relire quelques clés de `localStorage` — et la création de la fenêtre
 * principale attendait ce résultat. En développement, cela payait la compilation complète du bundle
 * avant que la moindre fenêtre existe.
 */

/** Seul `index.ts` démarre l'app dès l'import : ses deux morceaux se lisent dans son arbre, puis se jouent. */
const index = lireLeCode('src/main/index.ts')
const jouer = (noeud: ts.Node, valeurs: Record<string, unknown>): unknown =>
  evaluer(noeud as ts.Expression, { Promise, Error, console, ...valeurs })

const declaration = chercher(index, ts.isVariableDeclaration).find(
  (v) => v.initializer && appels(v.initializer, 'readLegacyRendererStorage').length > 0
)!
const lire = (lecture: () => Promise<unknown>, dejaMigre = false): unknown =>
  jouer(declaration.initializer!, {
    explicitUserDataDir: undefined,
    dejaMigre,
    readLegacyRendererStorage: lecture,
    legacyAppDataRoot: () => '',
    rendererLocation: () => ({})
  })

function canauxDeMigration(lecture: Promise<unknown>) {
  const canaux = new Map<string, (event: unknown) => Promise<unknown>>()
  const marquer = vi.fn()
  const fonction = chercher(index, ts.isFunctionDeclaration).find(
    (f) => f.name?.text === nomDe(appelUniqueSur(declaration.name.getText()).expression)
  )!
  const enregistrer = jouer(fonction, {
    ipcMain: { handle: (canal: string, geste: never) => canaux.set(canal, geste) },
    createStorageMigrationReadHandler: (valeurs: unknown) => () => valeurs,
    isTrustedRendererUrl: () => true,
    behaviourRendererOptions: () => ({}),
    markRendererStorageMigrationComplete: marquer
  }) as (lecture: Promise<unknown>) => void
  enregistrer(lecture)
  return { canaux, marquer }
}

/** L'appel qui reçoit `nom` comme seul argument : celui qui branche les canaux sur la lecture. */
function appelUniqueSur(nom: string): ts.CallExpression {
  const trouves = chercher(index, ts.isCallExpression).filter(
    (appel) => appel.arguments.length === 1 && nomDe(appel.arguments[0]!) === nom
  )
  if (trouves.length !== 1) throw new Error(`${nom} : ${trouves.length} appel(s), un seul attendu`)
  return trouves[0]!
}

describe('démarrage — la fenêtre n’attend plus la migration', () => {
  it('la lecture historique n’est PAS attendue avant la création de la fenêtre', () => {
    // C'est LE correctif. Un `await` réintroduit ici et les 44 secondes d'écran vide reviennent.
    expect(lire(() => new Promise(() => undefined))).toBeInstanceOf(Promise)
    const attendus = chercher(index, ts.isAwaitExpression).filter(
      (attente) =>
        appels(attente, 'readLegacyRendererStorage').length > 0 ||
        nomDe(attente.expression) === declaration.name.getText()
    )
    expect(attendus.map((attente) => attente.getText())).toEqual([])
  })

  it('l’IPC reçoit une PROMESSE, attendue seulement quand le renderer demande', async () => {
    let finir: (lecture: unknown) => void = () => undefined
    const { canaux, marquer } = canauxDeMigration(new Promise((resolve) => (finir = resolve)))
    const event = { senderFrame: { url: 'app' } }
    const valeurs = canaux.get('app:storage-migration')!(event)
    const acquit = canaux.get('app:storage-migration-complete')!(event)
    finir({ values: { theme: 'clair' }, canWriteMarker: true })
    expect(await valeurs).toEqual({ theme: 'clair' })
    expect(await acquit).toBe(true)
    expect(marquer).toHaveBeenCalledTimes(1)
  })

  /**
   * CONSTATÉ À L'ÉCRAN le 2026-09-12 : l'écran « Préparation de l'interface… » occupait tout le
   * moniteur pendant que l'application, derrière, répondait normalement. Une SECONDE fenêtre
   * principale avait été construite sur une première encore vivante : elle charge l'écran d'attente
   * puis s'affiche maximisée par-dessus la vraie.
   */
  it('ne construit JAMAIS une seconde fenêtre principale sur une première vivante', async () => {
    const { createWindow, fenetrePrincipale, fenetres } = await chargerLeFenetrage()
    createWindow()
    createWindow()
    expect(fenetres).toHaveLength(1)
    // …et elle réveille l'existante au lieu de ne rien faire, sinon « Ouvrir Autowin » serait muet.
    expect(fenetres[0].focus).toHaveBeenCalledTimes(1)
    expect(fenetrePrincipale()).not.toBeNull()
    // La référence est relâchée à la fermeture : le navigateur intégré poserait sinon ses pages
    // dans une fenêtre détruite, et rouvrir depuis la barre d'état échouerait.
    fenetres[0].fermer()
    expect(fenetrePrincipale()).toBeNull()
    createWindow()
    expect(fenetres).toHaveLength(2)
  })

  it('un échec de migration ne bloque pas le démarrage', async () => {
    // On repart sur « rien à importer », sans écrire le marqueur : la prochaine ouverture réessaiera.
    const echouee = lire(() => Promise.reject(new Error('illisible'))) as Promise<unknown>
    expect(await echouee).toEqual({ values: {}, canWriteMarker: false })
    const { canaux, marquer } = canauxDeMigration(echouee)
    expect(await canaux.get('app:storage-migration-complete')!({})).toBe(false)
    expect(marquer).not.toHaveBeenCalled()
  })
})

describe('écran d’attente', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const ouvrir = async (
    options?: Parameters<typeof chargerLeFenetrage>[0]
  ): Promise<FausseFenetre> => {
    const { createWindow, fenetres } = await chargerLeFenetrage(options)
    createWindow()
    return fenetres[0]
  }
  const pages = (fenetre: FausseFenetre): string[] =>
    fenetre.chargements.map(({ adresse }) => basename(adresse))
  const ATTENTE = 'autowin-boot.html'
  const INTERFACE = 'index.html'

  it('est chargé par le processus principal depuis un FICHIER, jamais par une URL `data:`', async () => {
    // MESURÉ : avec `data:text/html,…`, le document se chargeait mais son contenu était VIDE —
    // Chromium bloque les navigations de premier niveau vers `data:`. L'écran n'était donc jamais
    // visible pendant les 44 secondes qu'il devait couvrir.
    const [attente] = (await ouvrir()).chargements
    expect(basename(attente.adresse)).toBe(ATTENTE)
    expect(readFileSync(attente.adresse, 'utf8')).toBe(BOOT_SPLASH_DOCUMENT)
  })

  it('est PEINT AVANT que le vrai document soit demandé', async () => {
    // Enchaîner deux chargements sans attendre ANNULE le premier : l'écran ne s'affichait jamais.
    const fenetre = await ouvrir()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pages(fenetre)).toEqual([ATTENTE])
    fenetre.chargements[0].reussir()
    await vi.advanceTimersByTimeAsync(0)
    expect(pages(fenetre)).toEqual([ATTENTE, INTERFACE])
  })

  it('charge l’interface même si l’écran d’attente échoue', async () => {
    const fenetre = await ouvrir()
    fenetre.chargements[0].echouer()
    await vi.advanceTimersByTimeAsync(0)
    expect(pages(fenetre)).toEqual([ATTENTE, INTERFACE])
    // Un disque en lecture seule : pas d'écran d'attente, l'interface tout de suite.
    expect(pages(await ouvrir({ ecritureImpossible: true }))).toEqual([INTERFACE])
  })

  it('charge l’interface même si le chargement de l’attente ne se termine JAMAIS', async () => {
    // CONSTATÉ le 2026-10-17 : service réseau planté pendant ce chargement, page restée sur
    // `about:blank`, promesse jamais réglée → aucune interface, aucune fenêtre visible.
    const fenetre = await ouvrir()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pages(fenetre)).toEqual([ATTENTE, INTERFACE])
    // Une seule demande, quel que soit l'ordre d'arrivée : une seconde annulerait la première.
    fenetre.chargements[0].reussir()
    await vi.advanceTimersByTimeAsync(0)
    expect(pages(fenetre)).toEqual([ATTENTE, INTERFACE])
  })
})
