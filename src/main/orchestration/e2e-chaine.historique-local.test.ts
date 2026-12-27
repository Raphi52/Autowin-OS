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
 * « UN AGENT DÉMARRE DANS UN DOSSIER NEUF », sans clic : un lot de plan part seul, personne n'y clique.
 * Seul un « sans commit » garde le refus et son bouton.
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
import { MOTIF_AUCUN_VRAI_TEST } from '../gates/stopgate'
import { registerOrchestrateIpc } from '../ipc/chat-orchestrate'
import { registerHistoriqueLocalIpc } from '../ipc/historique-local'
import { controleurCommunDUnArbre } from '../store/controle-de-la-fusion-du-run'
import { typeurTsc } from '../verify/typage-avant-publication'
import type { OrchestrationResult } from './orchestrator-contrats'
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
  /** Ce que l'agent a reçu aux passages de réparation : il y lit le motif du refus. */
  readonly demandes: string[] = []
  /** `relecture` : aucun vrai test au premier passage, un `node --test` au suivant. */
  constructor(private readonly premierPassage: 'test' | 'relecture' = 'test') {}
  async auth(): Promise<boolean> {
    return true
  }
  // eslint-disable-next-line require-yield
  async *send(
    messages: Message[],
    options: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const base = { provider: this.id, systemInjected: false, text: 'VALIDE' }
    if (!options.execution) return base
    this.dossiers.push(options.execution.cwd)
    writeFileSync(join(options.execution.cwd, CIBLE), 'APRES\n', 'utf8')
    const demande = messages.map((m) => m.content).join('\n')
    if (demande.includes('[RÉPARATION')) this.demandes.push(demande)
    const relectureSeule = this.premierPassage === 'relecture' && this.demandes.length === 0
    const commun = { status: 'completed' as const, ok: true, summary: CIBLE }
    return {
      ...base,
      executionEvidence: [
        { ...commun, type: 'file_change', kind: 'mutation' },
        {
          ...commun,
          type: 'command_execution',
          kind: relectureSeule ? 'inspection' : 'verification',
          command: relectureSeule ? 'git diff' : 'node --test cible.test.mjs',
          exitCode: 0
        }
      ]
    }
  }
}

describe('e2e — un dossier sans git, et l’agent démarre', () => {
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
    {
      cas: 'le dossier du fil : travail entré, aucun distant',
      principal: false,
      premierPassage: 'test'
    },
    {
      cas: 'fil « sans commit » : refusé, dossier intact',
      principal: false,
      premierPassage: 'test',
      sansCommit: true
    },
    {
      cas: 'le dossier principal de l’app, sans redémarrer',
      principal: true,
      premierPassage: 'test'
    },
    // Vécu le 25/12/2026 : une retouche relue mais jamais testée, puis un vrai test au passage suivant.
    { cas: 'relecture seule, puis node --test', principal: false, premierPassage: 'relecture' }
  ] as const)(
    '$cas',
    async ({ principal, premierPassage, ...options }) => {
      jetable = creerDepotJetable('autre.txt', 'x\n')
      const neuf = join(jetable.racine, 'Dossier neuf')
      mkdirSync(neuf)
      writeFileSync(join(neuf, CIBLE), 'AVANT\n', 'utf8')
      const git = (...args: string[]): string =>
        execFileSync('git', args, { cwd: neuf, encoding: 'utf8' }).trim()
      const provider = new ProviderQuiEcrit(premierPassage)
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
      // Comme dans l'app (`index.ts`) : la fusion est typée et testée avant d'entrer dans le dossier.
      os.brancherLeControleDeFusion(
        controleurCommunDUnArbre({
          typer: typeurTsc(process.execPath),
          verifier: (racine, fichiers) => bus.verifierAvantPublication(racine, fichiers)
        })
      )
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

      if ('sansCommit' in options) {
        os.conversations.append(fil.id, { role: 'user', content: 'sans commit' })
        const refus = await appeler('os:orchestrate', TACHE, fil.id)
        expect(refus).toMatchObject({
          ok: false,
          error: expect.stringMatching(/^Isolation bloquée/)
        })
        expect(provider.dossiers).toEqual([])
        expect(existsSync(join(neuf, '.git'))).toBe(false)
        return
      }
      const lance = await appeler('os:orchestrate', TACHE, fil.id)

      expect(lance.error).toBeUndefined()
      expect(lance).toMatchObject({ ok: true, result: { valid: true, gateBlocked: false } })
      expect(provider.dossiers.length).toBeGreaterThan(0)
      const etapes = (lance.result as OrchestrationResult).trace.map((e) => e.detail ?? '')
      const refusDuControle = etapes.filter((d) => d.startsWith('Arrêté au contrôle final'))
      if (premierPassage === 'relecture') {
        // Un seul refus, qui nomme le test absent, et l'agent le reçoit pour le lever.
        expect(refusDuControle).toEqual([`Arrêté au contrôle final : ${MOTIF_AUCUN_VRAI_TEST}`])
        expect(etapes.filter((d) => /^Réparation \d/.test(d))).toHaveLength(1)
        expect(provider.demandes.at(-1)).toContain(MOTIF_AUCUN_VRAI_TEST)
      } else expect(refusDuControle).toEqual([])
      // L'agent a travaillé dans SA copie, puis son travail est entré dans la branche locale.
      expect(provider.dossiers.every((d) => d.toLowerCase() !== neuf.toLowerCase())).toBe(true)
      // `trim` : git rend les fins de ligne du poste.
      expect(readFileSync(join(neuf, CIBLE), 'utf8').trim()).toBe('APRES')
      // La sauvegarde d'avant l'agent est le premier commit : le fichier d'origine s'y retrouve.
      const depart = git('rev-list', '--max-parents=0', 'HEAD')
      expect(git('show', `${depart}:${CIBLE}`)).toBe('AVANT')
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
