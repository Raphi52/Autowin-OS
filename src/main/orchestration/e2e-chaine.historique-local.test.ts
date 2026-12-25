import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContexteIpcChat } from '../index'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'

/**
 * « UN AGENT DÉMARRE DANS UN DOSSIER NEUF APRÈS UN CLIC ».
 *
 * Tout est réel : l'app, git, et les deux canaux que le clic enchaîne (`historique-local:creer` puis
 * `os:orchestrate`). Seuls Electron et le modèle sont simulés. Le dossier n'a ni git ni distant.
 */
const ipc = vi.hoisted(() => ({
  canaux: new Map<string, (...args: unknown[]) => Promise<unknown>>()
}))
vi.mock('electron', () => ({
  app: undefined,
  shell: {},
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (canal: string, f: (...args: unknown[]) => Promise<unknown>) => ipc.canaux.set(canal, f)
  }
}))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))

import { AppCommandBus } from '../commands/commands'
import { dossierDeTravailDuTour } from '../conversations/bascule-dossier-conversation'
import { registerOrchestrateIpc } from '../ipc/chat-orchestrate'
import { registerHistoriqueLocalIpc } from '../ipc/historique-local'
import {
  creerDepotJetable,
  demonterOs,
  monterOsReel,
  type DepotJetable
} from './e2e-chaine.harness'

const CIBLE = 'cible.txt'
const TACHE = 'remplace AVANT par APRES dans cible.txt'

class ProviderQuiEcrit implements ProviderAdapter {
  readonly id = 'e2e-historique-local'
  readonly supportsExecution = true
  readonly dossiers: string[] = []
  async auth(): Promise<boolean> {
    return true
  }
  // eslint-disable-next-line require-yield
  async *send(
    _messages: Message[],
    options: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const base = { provider: this.id, systemInjected: false, text: 'VALIDE' }
    if (!options.execution) return base
    this.dossiers.push(options.execution.cwd)
    writeFileSync(join(options.execution.cwd, CIBLE), 'APRES\n', 'utf8')
    const commun = { status: 'completed' as const, ok: true, summary: CIBLE }
    return {
      ...base,
      executionEvidence: [
        { ...commun, type: 'file_change', kind: 'mutation' },
        {
          ...commun,
          type: 'command_execution',
          kind: 'verification',
          command: 'verifier cible.txt',
          exitCode: 0
        }
      ]
    }
  }
}

describe('e2e — un clic dans un dossier sans git, et l’agent démarre', () => {
  let jetable: DepotJetable | undefined
  let osCourant: Awaited<ReturnType<typeof monterOsReel>> | undefined
  afterEach(async () => {
    for (const c of osCourant?.tousLesCoordinateurs() ?? [])
      for (const copie of c.activity()) await c.endAsync(copie.agentId).catch(() => undefined)
    await demonterOs(osCourant, jetable)
    jetable = undefined
    osCourant = undefined
    ipc.canaux.clear()
  })

  it.each([
    { cas: 'le dossier du fil', principal: false },
    { cas: 'le dossier principal de l’app', principal: true }
  ])(
    '$cas : refusé, puis créé et lancé sans redémarrer, travail entré, aucun distant',
    async ({ principal }) => {
      jetable = creerDepotJetable('autre.txt', 'x\n')
      const neuf = join(jetable.racine, 'Dossier neuf')
      mkdirSync(neuf)
      writeFileSync(join(neuf, CIBLE), 'AVANT\n', 'utf8')
      const git = (...args: string[]): string =>
        execFileSync('git', args, { cwd: neuf, encoding: 'utf8' }).trim()
      const provider = new ProviderQuiEcrit()
      const os = await monterOsReel(principal ? neuf : jetable.depot, provider)
      osCourant = os
      os.setAutoClose(true)
      os.setGitApresFil(true)
      const fil = os.conversations.create({
        title: 'dossier neuf',
        provider: provider.id,
        ...(principal ? {} : { projectPath: neuf })
      })
      // La demande de la personne, dans son fil : sans elle, aucune clôture n'est tentée.
      os.conversations.append(fil.id, { role: 'user', content: TACHE })
      const bus = new AppCommandBus(os, () => undefined)
      registerHistoriqueLocalIpc({ os })
      registerOrchestrateIpc({
        broadcast: vi.fn(),
        bus,
        os,
        dossierDuTour: (id: string) =>
          dossierDeTravailDuTour(os.conversations.get(id)?.projectPath, os.executionWorkspace),
        ledger: { append: vi.fn() },
        causalTrace: undefined,
        parisDePhase: new Map(),
        turnJournalRoot: join(jetable.racine, 'journal')
      } as unknown as ContexteIpcChat)
      const appeler = (canal: string, ...args: unknown[]): Promise<Record<string, unknown>> =>
        ipc.canaux.get(canal)!({}, ...args) as Promise<Record<string, unknown>>

      const refus = await appeler('os:orchestrate', TACHE, fil.id)
      expect(refus).toMatchObject({ ok: false, error: expect.stringMatching(/^Isolation bloquée/) })
      expect(provider.dossiers).toEqual([])

      expect(await appeler('historique-local:creer', fil.id)).toMatchObject({ fichiers: 1 })
      const depart = git('rev-parse', 'HEAD')
      const lance = await appeler('os:orchestrate', TACHE, fil.id)

      expect(lance.error).toBeUndefined()
      expect(lance).toMatchObject({ ok: true, result: { valid: true, gateBlocked: false } })
      expect(provider.dossiers.length).toBeGreaterThan(0)
      // L'agent a travaillé dans SA copie, puis son travail est entré dans la branche locale.
      expect(provider.dossiers.every((d) => d.toLowerCase() !== neuf.toLowerCase())).toBe(true)
      // `trim` : git rend les fins de ligne du poste.
      expect(readFileSync(join(neuf, CIBLE), 'utf8').trim()).toBe('APRES')
      expect(git('rev-parse', 'HEAD')).not.toBe(depart)
      expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
      expect(git('remote')).toBe('')
      const cloture = os as unknown as { lastAutoClose?: { project: unknown } }
      expect(cloture.lastAutoClose?.project).toEqual({ status: 'skipped', reason: 'no-remote' })
      // Rien n'attend une reprise au prochain démarrage.
      const suivi = os.coordinateurDuDepot(neuf)!
      expect(suivi.travauxNonPublies()).toEqual([])
      // Sans cette remise, la publication serait rejouée à chaque démarrage, sans fin.
      const runs = suivi.runRecords()
      expect(runs).toHaveLength(1)
      expect(runs[0].causalPublicationDeliveredAtMs).toEqual(expect.any(Number))
      if (!principal) expect(existsSync(join(jetable.depot, CIBLE))).toBe(false)
    },
    300_000
  )
})
