import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import { compileExecutionQuote } from '../orchestration/execution-quote'
import { ExecutionSupervisor } from '../orchestration/execution-supervisor'
import { makeCrashHandlers } from './crash-handlers'

/**
 * UNE ERREUR ISOLÉE N'ARRÊTE QUE LE TRAVAIL DONT ELLE SORT. L'erreur traverse ici le vrai
 * `uncaughtException` du processus, dans le contexte asynchrone que Node lui donne : un identifiant passé à
 * la main ne prouverait pas que le gestionnaire retrouve le bon run.
 */
let bus: AppCommandBus
let superviseur: ExecutionSupervisor
let notees: string[]
let avant: { evenement: 'uncaughtException' | 'unhandledRejection'; ecouteurs: unknown[] }[]
let finir: (() => void)[]

/** Un run en cours : enregistré au registre, puis exécuté sous le superviseur avec ce même signal. */
function lancer(fil: string, pendant: () => void = () => undefined): AbortController {
  const controleur = bus.registerOrchestration(fil)
  void superviseur.run(compileExecutionQuote('Corrige'), controleur.signal, async () => {
    pendant()
    await new Promise<void>((resoudre) => finir.push(resoudre))
  })
  return controleur
}

const erreursNotees = async (combien: number): Promise<void> => {
  while (notees.length < combien) await new Promise((resoudre) => setTimeout(resoudre, 5))
}

beforeEach(() => {
  bus = new AppCommandBus({} as never, () => {})
  superviseur = new ExecutionSupervisor()
  notees = []
  finir = []
  const gestionnaires = makeCrashHandlers({
    logDir: 'inutilisé',
    sink: (ligne) => notees.push(ligne),
    onFatal: () => bus.arreterLeRunEnErreur(superviseur.currentOrigin())
  })
  avant = (['uncaughtException', 'unhandledRejection'] as const).map((evenement) => ({
    evenement,
    ecouteurs: process.listeners(evenement as 'uncaughtException')
  }))
  for (const { evenement } of avant) process.removeAllListeners(evenement)
  process.on('uncaughtException', gestionnaires.onUncaughtException)
  process.on('unhandledRejection', gestionnaires.onUnhandledRejection)
})

afterEach(() => {
  for (const fin of finir) fin()
  for (const { evenement, ecouteurs } of avant) {
    process.removeAllListeners(evenement)
    for (const ecouteur of ecouteurs) process.on(evenement, ecouteur as () => void)
  }
})

it('deux travaux survivent à une erreur étrangère, et Stop agit encore sur chacun', async () => {
  const [a, b] = [lancer('conv-1'), lancer('conv-2')]
  setTimeout(() => {
    throw new Error('Object has been destroyed')
  }, 0)
  await erreursNotees(1)
  expect(notees[0]).toContain('Object has been destroyed')
  expect([a.signal.aborted, b.signal.aborted]).toEqual([false, false])
  expect(['conv-1', 'conv-2'].map((fil) => bus.abortOrchestration(fil, 'Stop'))).toEqual([
    true,
    true
  ])
})

const panneDUnMinuteur = (): void => {
  setTimeout(() => {
    throw new Error('panne de A')
  }, 0)
}
const rejetSansValeur = (): void => {
  void Promise.reject(undefined)
}

it.each([
  ['un minuteur', panneDUnMinuteur, 'panne de A'],
  ['une promesse rejetée sans valeur', rejetSansValeur, 'unhandledRejection']
])('%s du travail A arrête A seul', async (_cas, panne, note) => {
  const b = lancer('conv-2')
  const a = lancer('conv-1', panne)
  await erreursNotees(1)
  expect(notees[0]).toContain(note)
  expect(a.signal.aborted).toBe(true)
  expect(a.signal.reason).toContain('crash.log')
  expect(bus.orchestrationEnVolSurLeFil('conv-1')).toBe(false)
  expect(b.signal.aborted).toBe(false)
  expect(bus.orchestrationEnVolSurLeFil('conv-2')).toBe(true)
})

it('cent fois la même erreur : toutes notées, A arrêté une fois, le run suivant du fil épargné', async () => {
  let arrets = 0
  const a = lancer('conv-1', () => {
    for (let i = 0; i < 100; i++) panneDUnMinuteur()
  })
  a.signal.addEventListener('abort', () => (arrets += 1))
  await erreursNotees(1)
  const suivant = lancer('conv-1')
  await erreursNotees(100)
  expect(arrets).toBe(1)
  expect(suivant.signal.aborted).toBe(false)
})

it('l’app branche ce tri sur son gestionnaire d’erreurs, et plus aucun arrêt général', () => {
  expect(readFileSync('src/main/index.ts', 'utf8')).toContain(
    'onFatal: () => bus.arreterLeRunEnErreur(os.executionSupervisor.currentOrigin())'
  )
})
