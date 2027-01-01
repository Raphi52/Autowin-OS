import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { suivreLAppelRepris } from '../attentes/reprise-des-attentes'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { relayerRunRepris, type NouvelleDuRun } from './relais-run-repris'
import * as stdoutJournal from './stdout-journal'
import ts from 'typescript'
import {
  appels,
  appelUnique,
  chercher,
  evaluer,
  lireLeCode,
  nomDonneA,
  option
} from '../app/structure-du-code.test-helpers'

vi.mock('./stdout-journal', async (importer) => {
  const reel = await importer<typeof import('./stdout-journal')>()
  return {
    ...reel,
    tailJournalOnce: vi.fn(reel.tailJournalOnce),
    tailJsonLines: vi.fn(reel.tailJsonLines)
  }
})

vi.mock('../attentes/reprise-des-attentes', async (importer) => {
  const reel = await importer<typeof import('../attentes/reprise-des-attentes')>()
  return { ...reel, suivreLAppelRepris: vi.fn(reel.suivreLAppelRepris) }
})

/**
 * Lot 19 d'une super conversation, 2026-12-25 : l'app redémarre à 21:06 pendant un `/build` lancé à
 * 14:33. L'agent a travaillé toute la nuit ; à 09:27 son fil n'avait pas reçu une ligne de plus :
 * « je sais même pas si elle bosse ». Formes de lignes reprises de `run-stdout/fd4b5558-….jsonl`.
 */
const L = (o: object): string => `${JSON.stringify(o)}\n`
const dit = (text: string): string =>
  L({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const pense = (thinking: string): string =>
  L({ type: 'assistant', message: { content: [{ type: 'thinking', thinking }] } })
const lance = (id: string, command: string): string =>
  L({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }
  })
const tourne = (id: string, secondes: number): string =>
  L({
    type: 'tool_progress',
    tool_name: 'Bash',
    tool_use_id: id,
    elapsed_time_seconds: secondes
  })

describe('relayerRunRepris — un travail qui survit au redémarrage parle encore à son fil', () => {
  let dossier: string
  let journal: string
  let relais: ReturnType<typeof relayerRunRepris> | undefined
  let recues: NouvelleDuRun[]

  beforeEach(() => {
    dossier = mkdtempSync(join(tmpdir(), 'relais-run-'))
    journal = join(dossier, 'agent.stdout.jsonl')
    recues = []
  })
  afterEach(async () => {
    await relais?.arreter()
    relais = undefined
    rmSync(dossier, { recursive: true, force: true })
  })

  const demarrer = (
    agents: Parameters<typeof relayerRunRepris>[0]['agents'],
    ecouleMs = 0
  ): void => {
    relais = relayerRunRepris({
      agents,
      debutRun: Date.now() - ecouleMs,
      diffuser: (nouvelle) => recues.push(nouvelle),
      pasMs: 20,
      pollMs: 20
    })
  }
  const notes = (): string[] => recues.flatMap(({ note }) => (note ? [note] : []))

  it('une commande muette mais au travail tient l’agent pour vivant ; un silence non jugé, non', () => {
    let emettre: (ligne: string) => void = () => undefined
    vi.mocked(suivreLAppelRepris).mockImplementationOnce((options) => {
      emettre = options.emettre
      return { lire: () => undefined, arreter: () => undefined } as never
    })
    writeFileSync(journal, '')
    demarrer([{ provider: 'claude', journalPath: journal, active: true }])
    emettre('Attente inconnu · Attend une commande')
    expect(relais?.vivantA()).toBeUndefined()
    emettre('Attente avance · Attend une commande, elle travaille')
    expect(relais?.vivantA()).toBeGreaterThan(Date.now() - 5_000)
  })

  it('dit tout de suite ce que l’agent faisait AVANT la relecture : sa phrase et son outil', async () => {
    writeFileSync(
      journal,
      dit('Docker est revenu à 09:20. Série suivante : écrans, éditions.') +
        lance('t1', 'O="$LOCALAPPDATA/Temp/lot19/outils"; . $O/env.sh; bash $O/serie.sh')
    )
    demarrer(
      [{ provider: 'claude', journalPath: journal, phase: 'build', active: true }],
      (19 * 60 + 5) * 60_000
    )
    await attendreQue(() => notes().length > 0)
    expect(notes()[0]).toBe(
      '19 h 5 min · build · Docker est revenu à 09:20. Série suivante : écrans, éditions. (Bash)'
    )
  })

  it('suit l’agent en direct : outil qui dure, nouvelle phrase, raisonnement rangé sous sa phase', async () => {
    writeFileSync(journal, dit('Je lance les contrôles.') + lance('t1', 'npx vitest'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendreQue(() => notes().length > 0)

    appendFileSync(journal, tourne('t1', 570))
    await attendreQue(() =>
      notes().some((n) => n.includes('Je lance les contrôles. (Bash en cours - 9 min 30 s)'))
    )
    appendFileSync(journal, pense('Le banc est vert.') + dit('Tout est vert, je réunis.'))
    await attendreQue(() => notes().some((n) => n.includes('Tout est vert, je réunis.')))
    expect(recues).toContainEqual({ reasoning: 'Le banc est vert.', reasoningPhase: 'build' })
  })

  it('rend les étapes de l’agent, celles d’avant la reprise comprises, sans en faire un signe de vie', async () => {
    const etape = (id: string, sujet: string): string =>
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id, name: 'TaskCreate', input: { subject: sujet } }]
        }
      }) +
      '\n' +
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
        tool_use_result: { task: { id: id.slice(1), subject: sujet } }
      }) +
      '\n'
    writeFileSync(journal, dit('Je lis.') + etape('e1', 'Village'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendreQue(() => notes().some((n) => n.includes('Je lis.')))
    appendFileSync(journal, etape('e2', 'Score'))
    await attendreQue(() => notes().some((n) => n.includes('Score')))
    expect(recues).toContainEqual({ note: 'Étape #1 à faire · Village', reasoningPhase: 'build' })
    expect(recues).toContainEqual({ note: 'Étape #2 à faire · Score', reasoningPhase: 'build' })
    expect(notes().some((n) => n.includes('build · Étape'))).toBe(false)
  })

  it('le raisonnement d’AVANT la reprise ne repart pas au fil', async () => {
    writeFileSync(journal, pense('vieux') + dit('Je lis.'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendreQue(() => notes().length > 1)
    expect(recues.some(({ reasoning }) => reasoning)).toBe(false)
  })

  it('un agent muet ou d’un autre fournisseur garde son signe de vie', async () => {
    writeFileSync(journal, '')
    demarrer([{ provider: 'codex', journalPath: journal, phase: 'frame', active: true }], 65_000)
    await attendreQue(() => notes().length > 1)
    expect(notes()[0]).toBe('1 min 5 s · frame · travail en cours…')
  })

  it('un journal un instant illisible (antivirus) ne fait pas taire le fil : le suivi reprend', async () => {
    const tenu = Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    vi.mocked(stdoutJournal.tailJournalOnce).mockRejectedValueOnce(tenu)
    vi.mocked(stdoutJournal.tailJsonLines).mockRejectedValueOnce(tenu)
    writeFileSync(journal, dit('Je lis.'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendreQue(() => notes().some((n) => n.includes('Je lis.')))
    appendFileSync(journal, dit('Je réunis.'))
    await attendreQue(() => notes().some((n) => n.includes('Je réunis.')))
  })

  it('plus un mot après l’arrêt, et rien du tout sans agent actif', async () => {
    writeFileSync(journal, dit('Je lis.'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendreQue(() => notes().length > 0)
    await relais?.arreter()
    const total = recues.length
    await new Promise((r) => setTimeout(r, 80))
    expect(recues).toHaveLength(total)

    recues = []
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: false }])
    await new Promise((r) => setTimeout(r, 80))
    expect(recues).toEqual([])
  })
})

describe('câblage — le démarrage branche ce relais sur chaque agent rattaché', () => {
  const demarrage = lireLeCode('src/main/index.ts')
  const pose = appelUnique(demarrage, 'relayerRunRepris')
  const relais = nomDonneA(pose)
  const attente = appels(demarrage, 'waitUntilRunCanResume').find(
    (appel) => appels(appel, `${relais}.vivantA`).length > 0
  )

  it('vers le fil du run, et son signe de vie prolonge l’attente', () => {
    const envoi = appelUnique(option(pose, 'diffuser')!, 'broadcast')
    expect(evaluer(option(envoi, 'type') as ts.Expression)).toBe('orchestrate-delta')
    // Sans ce branchement, le rattachement abandonne au bout de 10 min sans écriture.
    expect(attente).toBeDefined()
    expect(pose.pos).toBeLessThan(attente!.pos)
  })

  it('l’arrête avant toute suite', () => {
    const suite = (attente!.parent.parent as ts.CallExpression).arguments[0] as ts.ArrowFunction
    const premier = (suite.body as ts.Block).statements[0]!
    expect(appels(premier, `${relais}.arreter`)).toHaveLength(1)
    expect(chercher(premier, ts.isAwaitExpression)).toHaveLength(1)
  })
})
