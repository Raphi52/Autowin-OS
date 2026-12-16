import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPilot } from './agent-pilot'
import { CONSIGNE_APRES_LANCEMENT_BLOQUE } from './route-directe'
import { configureAutowinAppDataBase } from '../app/app-data'
import { setNativeEnablement } from '../app/native-registry'
import { bilanGrowAttendu, enregistrerBilanGrow } from '../chat/grow-avant-travail'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import type { Message, SendResult } from '../providers/types'
import { forgetChatSession } from '../runs/chat-session-store'
import { oublierCompteRenduNonVu } from '../runs/compte-rendu-non-vu-store'
import { commandeBilanGrow } from '../__fixtures__/bilan-grow'

/**
 * `/build` ET `/frame` PASSENT PAR GROW. Ces phases partaient au lancement avant qu'un modèle lise la
 * demande : le verrou de grow, posé à l'assemblage du message, n'était jamais atteint. Le VRAI tour
 * tourne ici (`AgentPilot.chat`), seul le modèle est faux ; `bus.exec` dit ce qui part, et dans quel ordre.
 */
const CONV = `conv-grow-phase-nommee-${process.pid}`
const cmd = (name: string, args: unknown): string => `<cmd>${JSON.stringify({ name, args })}</cmd>`
const BILAN = commandeBilanGrow()
const LIVRE = { status: 'succeeded', valid: true, gateBlocked: false, result: 'Livré.' }

interface Options {
  outils?: string[]
  issue?: { ok: boolean; data?: unknown; error?: string }
  tourDeFond?: boolean
  reprise?: { iteration: number; texte: string }
  lectures?: string
}

function banc(reponses: string[], o: Options = {}) {
  const recus: string[] = []
  const evenements: { kind: string; text?: string }[] = []
  /** Le bilan était-il dû à chaque appel au modèle ? */
  const verrou: boolean[] = []
  const registry = {
    send: vi.fn(async (_p: string, messages: Message[]): Promise<SendResult> => {
      verrou.push(bilanGrowAttendu(CONV))
      recus.push(messages.map((m) => String(m.content)).join('\n'))
      return { text: reponses.shift() ?? 'Terminé.', provider: 'claude' } as SendResult
    }),
    describePrompt: vi.fn(() => ({ provider: 'claude', messages: [], transport: 't' })),
    honoursSessionResume: vi.fn(() => false)
  }
  const roles = { getBinding: vi.fn(() => ({ provider: 'claude', model: 'opus-5' })) }
  const exec = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'grow_bilan') return { ok: true, data: enregistrerBilanGrow(CONV, args) }
    if (name === 'orchestrate') return o.issue ?? { ok: true, data: LIVRE }
    return { ok: true, data: { ok: true } }
  })
  const bus = {
    catalog: vi.fn(() =>
      (o.outils ?? ['get_state', 'remember', 'grow_bilan', 'orchestrate']).map((name) => ({
        name,
        args: {},
        description: name
      }))
    ),
    snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
    exec
  }
  const pilote = new AgentPilot(
    registry as never,
    roles as never,
    bus as never,
    undefined,
    undefined,
    undefined,
    false,
    o.lectures ? async () => o.lectures as string : undefined
  )
  const jouer = (texte: string): Promise<void> =>
    pilote.chat(
      [{ role: 'user', content: texte } as Message],
      (e) => evenements.push(e as never),
      undefined,
      6,
      CONV,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      o.reprise
        ? ({
            iteration: o.reprise.iteration,
            attempt: 1,
            streamId: 's',
            streamedPrefix: '',
            result: { text: o.reprise.texte, provider: 'claude' }
          } as never)
        : undefined,
      undefined,
      o.tourDeFond ? { tourDeFond: true } : undefined
    )
  return {
    jouer,
    recus,
    verrou,
    evenements,
    lances: (): string[] => exec.mock.calls.map(([nom]) => nom),
    run: (): Record<string, unknown> | undefined =>
      exec.mock.calls.find(([nom]) => nom === 'orchestrate')?.[1]
  }
}

let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'grow-phase-nommee-'))
  configureAutowinAppDataBase(racine)
})
afterEach(async () => {
  forgetChatSession(CONV)
  oublierCompteRenduNonVu(CONV)
  await attendreFichier()
  configureAutowinAppDataBase(undefined)
  rmSync(racine, { recursive: true, force: true })
})

describe('une phase nommée qui fait du travail attend grow', () => {
  it.each(['/build corrige le bouton Envoyer', '/frame ouvrir un espace de travail'])(
    '%s → balayage d’abord, puis l’app lance le travail elle-même',
    async (demande) => {
      const b = banc([BILAN, 'Grow : rien ne manquait.', 'Voilà le résultat.'])
      await b.jouer(demande)

      expect(b.verrou[0]).toBe(true)
      expect(b.recus[0]).toContain('=== SKILL GROW (kit) ===')
      expect(b.lances()).toEqual(['grow_bilan', 'orchestrate'])
      // La tâche est celle que l'utilisateur a tapée : la phase nommée reste seule jouée.
      expect(b.run()?.rootTask).toBe(demande)
      // Le résultat revient au modèle, qui conclut.
      expect(b.recus[2]).toContain('ISSUE AUTORITATIVE DU PIPELINE')
      expect(b.evenements.filter((e) => e.kind === 'done')).toHaveLength(1)
    }
  )

  it('le modèle n’est pas poussé à faire lui-même le travail : la skill nommée va au run', async () => {
    const b = banc([BILAN, 'Rien ne manquait.'])
    await b.jouer('/build corrige le bouton Envoyer')
    expect(b.recus[0]).not.toContain('=== SKILL BUILD')
    expect(b.recus[0]).toContain('/build')
  })

  it('un workflow créé par grow : le modèle lance avec, et l’app ne relance pas', async () => {
    const b = banc([
      BILAN,
      cmd('orchestrate', { task: 'x', workflow: 'retour-arriere' }),
      'Voilà le résultat.'
    ])
    await b.jouer('/build corrige le bouton Envoyer')
    expect(b.lances()).toEqual(['grow_bilan', 'orchestrate'])
    expect(b.run()?.workflow).toBe('retour-arriere')
  })

  it('bilan oublié : réclamé une fois, et le travail part ensuite', async () => {
    const b = banc(['Je lance.', BILAN, 'Rien ne manquait.', 'Voilà.'])
    await b.jouer('/build corrige le bouton Envoyer')
    expect(b.recus[1]).toContain('grow_bilan')
    expect(b.lances()).toEqual(['grow_bilan', 'orchestrate'])
  })

  it('bilan refusé deux fois : le travail demandé n’est pas perdu, et le fil le dit', async () => {
    const b = banc(['Je lance.', 'Je lance, promis.', 'Voilà.'])
    await b.jouer('/build corrige le bouton Envoyer')
    expect(b.lances()).toEqual(['orchestrate'])
    expect(b.evenements.some((e) => /sans le balayage grow/.test(e.text ?? ''))).toBe(true)
  })

  it('une note retenue avec la réponse ne clôt pas le tour avant le travail', async () => {
    const b = banc([
      BILAN,
      `Rien ne manquait.${cmd('remember', { title: 't', fact: 'f', type: 'lesson', source: 's' })}`,
      'Rien de plus.',
      'Voilà.'
    ])
    await b.jouer('/build corrige le bouton Envoyer')
    expect(b.lances()).toEqual(['grow_bilan', 'remember', 'orchestrate'])
  })

  it('le run n’a pas pu démarrer : le modèle reçoit l’ordre de faire la demande lui-même', async () => {
    const b = banc([BILAN, 'Rien ne manquait.', 'Fait ici.'], {
      issue: { ok: false, error: 'Lancement bloqué : le distant origin est absent.' }
    })
    await b.jouer('/build corrige le bouton Envoyer')
    expect(b.recus[2]).toContain(CONSIGNE_APRES_LANCEMENT_BLOQUE)
    expect(b.recus[2]).toContain('=== SKILL BUILD')
  })

  it('reprise après coupure, travail déjà parti peut-être : l’app ne le lance pas deux fois', async () => {
    const b = banc([], { reprise: { iteration: 2, texte: 'Voilà le résultat.' } })
    await b.jouer('/build corrige le bouton Envoyer')
    expect(b.lances()).toEqual([])
  })
})

describe('ce qui part toujours directement, sans appel au modèle', () => {
  it.each(['/scout cherche des pistes', '/judge relis le dernier travail'])(
    '%s : une lecture n’a rien à faire grandir',
    async (demande) => {
      const b = banc([])
      await b.jouer(demande)
      expect(b.lances()).toEqual(['orchestrate'])
      expect(b.recus).toEqual([])
    }
  )

  it('grow désactivée, ou outil du bilan absent', async () => {
    const sansOutil = banc([], { outils: ['orchestrate'] })
    await sansOutil.jouer('/build corrige le bouton')
    expect(sansOutil.recus).toEqual([])

    setNativeEnablement('skills', 'grow', false)
    const desactivee = banc([])
    await desactivee.jouer('/build corrige le bouton')
    expect(desactivee.recus).toEqual([])
    expect(desactivee.lances()).toEqual(['orchestrate'])
  })

  it('un lot de plan ou une tâche de fond : personne n’a tapé la commande', async () => {
    const lot = banc([])
    await lot.jouer(
      '/build le tri par date\n\nLot 1 sur 3 du plan « Tri », confié par le fil chef conv-1 (plan-12).'
    )
    expect(lot.recus).toEqual([])

    const fond = banc([], { tourDeFond: true })
    await fond.jouer('/build le tri par date')
    expect(fond.recus).toEqual([])
    expect(fond.lances()).toEqual(['orchestrate'])
  })

  it('deux lectures possibles : la question passe avant grow, rien n’est payé', async () => {
    const b = banc([], {
      lectures:
        '{"lectures":[{"texte":"corriger le bouton Envoyer du chat","proba":50},{"texte":"retirer le bouton Envoyer du chat","proba":50}]}'
    })
    await b.jouer('/build règle le problème du bouton Envoyer du chat qui gêne')
    expect(b.lances()).toEqual(['ask'])
    expect(b.recus).toEqual([])
  })
})
