import { spawn, type ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { arreterLeRelaisDuJournal, processusPortantLeMotif } from './arret-du-relais'

/**
 * Le relais d'un appel survivant se reconnaît au chemin de son journal, en base64 dans sa ligne de
 * commande. ENTRÉE QUI FAIT ÉCHOUER UN MAUVAIS CORRECTIF : un processus qui porte le journal d'un AUTRE
 * appel — une recherche trop large le tuerait aussi.
 */
const enBase64 = (texte: string): string => Buffer.from(texte, 'utf8').toString('base64')
const vivants: ChildProcess[] = []
const fauxRelais = (journalPath: string): ChildProcess => {
  const processus = spawn(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)', enBase64(journalPath)],
    { stdio: 'ignore', windowsHide: true }
  )
  vivants.push(processus)
  return processus
}
afterEach(() => {
  for (const processus of vivants.splice(0)) processus.kill()
})

describe('arreterLeRelaisDuJournal', () => {
  it('cherche le chemin du journal en base64 et tue chaque processus trouvé', async () => {
    const chercher = vi.fn(async () => [41, 42])
    const tuer = vi.fn(async () => undefined)
    const journal = 'C:\\journaux\\jeton-1.stdout.jsonl'

    expect(await arreterLeRelaisDuJournal(journal, { chercher, tuer })).toEqual([41, 42])
    expect(chercher).toHaveBeenCalledWith(enBase64(journal))
    expect(tuer.mock.calls).toEqual([[41], [42]])
  })

  it('aucun relais vivant : rien n’est tué', async () => {
    const tuer = vi.fn(async () => undefined)
    expect(await arreterLeRelaisDuJournal('x.jsonl', { chercher: async () => [], tuer })).toEqual(
      []
    )
    expect(tuer).not.toHaveBeenCalled()
  })

  it('un motif qui n’est pas du base64 ne part jamais dans la requête', async () => {
    expect(await processusPortantLeMotif("x' OR CommandLine LIKE '%")).toEqual([])
  })

  it.runIf(process.platform === 'win32')(
    'vrai système : trouve le relais de CE journal, jamais celui d’un autre appel',
    async () => {
      const cible = fauxRelais('C:\\journaux\\jeton-cible.stdout.jsonl')
      const voisin = fauxRelais('C:\\journaux\\jeton-voisin.stdout.jsonl')
      await attendreQue(() => cible.pid && voisin.pid)

      const tues = await arreterLeRelaisDuJournal('C:\\journaux\\jeton-cible.stdout.jsonl')

      expect(tues).toEqual([cible.pid])
      await attendreQue(() => cible.exitCode !== null || cible.signalCode !== null)
      expect(voisin.exitCode ?? voisin.signalCode).toBeNull()
    },
    120_000
  )
})
