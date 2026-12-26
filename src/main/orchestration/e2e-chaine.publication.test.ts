import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentPilot, type PilotEvent } from '../agent-pilot/agent-pilot'
import { commandeBilanGrow } from '../__fixtures__/bilan-grow'
import { AppCommandBus } from '../commands/commands'
import {
  creerDepotJetable,
  demonterOs,
  monterOsReel,
  type DepotJetable
} from './e2e-chaine.harness'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'

const CIBLE = 'cible.txt'
const AVANT = 'AVANT\n'
const APRES = 'APRES\n'
const TACHE = 'remplace AVANT par APRES dans cible.txt'

/**
 * CE QU'UN REFUS RETIENT — envoyer vers le distant et faire entrer le travail dans le dossier de
 * l'utilisateur sont deux gestes. 0ca98dd4c les confondait : réglage éteint ou « sans push », un
 * travail vert restait dans une copie que l'utilisateur ne voit pas.
 *
 * L'app est réelle, le distant est un dépôt nu jetable du même dossier temporaire.
 */
class ProviderQuiEcrit implements ProviderAdapter {
  readonly id = 'e2e-publication'
  readonly supportsExecution = true
  copie?: string
  pendantLeTravail?: () => void

  async auth(): Promise<boolean> {
    return true
  }

  // eslint-disable-next-line require-yield
  async *send(
    _messages: Message[],
    options: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const base = { provider: this.id, systemInjected: false }
    if (!options.execution)
      return {
        ...base,
        text: `${commandeBilanGrow()}<cmd>{"name":"orchestrate","args":{"task":"${TACHE}"}}</cmd>`
      }
    this.copie = options.execution.cwd
    writeFileSync(join(this.copie, CIBLE), APRES, 'utf8')
    this.pendantLeTravail?.()
    return {
      ...base,
      text: 'VALIDE',
      executionEvidence: [
        {
          type: 'file_change',
          kind: 'mutation',
          status: 'completed',
          ok: true,
          summary: `${CIBLE} passe a APRES`
        },
        {
          type: 'command_execution',
          kind: 'verification',
          status: 'completed',
          ok: true,
          summary: 'verification du contenu',
          command: 'verifier cible.txt',
          exitCode: 0
        }
      ]
    }
  }
}

describe('e2e — ce qu’un refus de publier retient', () => {
  let jetable: DepotJetable | undefined
  let osCourant: Awaited<ReturnType<typeof monterOsReel>> | undefined
  afterEach(async () => {
    await demonterOs(osCourant, jetable)
    jetable = undefined
    osCourant = undefined
  })

  it.each([
    { cas: 'réglage éteint', actif: false, demande: 'Corrige.', entre: true, part: false },
    { cas: '« sans push »', actif: true, demande: 'Corrige, sans push.', entre: true, part: false },
    {
      cas: '« sans commit ni push »',
      actif: true,
      demande: 'Corrige sans commit ni push.',
      entre: false,
      part: false
    },
    {
      cas: '« ne commite rien » écrit pendant le travail',
      actif: true,
      demande: 'Corrige.',
      pendant: 'Finalement, ne commite rien.',
      entre: false,
      part: false
    },
    { cas: 'accord du réglage', actif: true, demande: 'Corrige.', entre: true, part: true }
  ])(
    '$cas : entré dans le dossier = $entre, parti vers le distant = $part',
    async ({ actif, demande, pendant, entre, part }) => {
      jetable = creerDepotJetable(CIBLE, AVANT)
      const { depot, racine } = jetable
      const git = (cwd: string, ...args: string[]): string =>
        execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
      const distant = join(racine, 'origin.git')
      const depart = git(depot, 'rev-parse', 'HEAD')
      const provider = new ProviderQuiEcrit()
      const os = await monterOsReel(depot, provider)
      osCourant = os
      os.setAutoClose(actif)
      os.setGitApresFil(actif)
      const fil = os.conversations.create({ title: 'publication', provider: provider.id })
      os.conversations.append(fil.id, { role: 'user', content: demande })
      if (pendant)
        provider.pendantLeTravail = () =>
          void os.conversations.append(fil.id, { role: 'user', content: pendant })
      const bus = new AppCommandBus(os, () => undefined)
      bus.activeConversationId = fil.id
      const evenements: PilotEvent[] = []
      await new AgentPilot(os.registry, os.roles, bus).chat(
        [{ role: 'user', content: demande }],
        (evenement) => void evenements.push(evenement),
        undefined,
        2,
        fil.id
      )

      expect(provider.copie).toBeDefined()
      expect(readFileSync(join(depot, CIBLE), 'utf8')).toBe(entre ? APRES : AVANT)
      expect(git(depot, 'rev-parse', 'HEAD') === depart).toBe(!entre)
      expect(git(distant, 'rev-parse', 'main') === depart).toBe(!part)
      const dernier = evenements.at(-1)
      if (dernier?.kind !== 'done') throw new Error('dernier evenement inattendu')
      expect(dernier.outcome).toMatchObject({ status: 'succeeded', valid: true })
      if (entre) return
      // Gardé, et dit où : le travail n'est pas perdu et l'utilisateur sait où le lire.
      expect(readFileSync(join(provider.copie!, CIBLE), 'utf8')).toBe(APRES)
      expect(dernier.text).toContain(provider.copie)
      expect(dernier.text).toMatch(
        /Rien n’est envoyé : tu as demandé dans ce fil de ne rien commiter/
      )
    },
    180_000
  )
})
