import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { suivreLAppelRepris } from '../attentes/reprise-des-attentes'
import { relayerRunRepris, type NouvelleDuRun } from './relais-run-repris'
import * as stdoutJournal from './stdout-journal'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'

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
  const attendre = async (vrai: () => boolean): Promise<void> => {
    const limite = Date.now() + 3_000
    while (!vrai() && Date.now() < limite) await new Promise((r) => setTimeout(r, 10))
    expect(vrai(), JSON.stringify(recues.slice(-3))).toBe(true)
  }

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
    // Sans ce branchement, le rattachement abandonne au bout de 10 min sans écriture.
    expect(sourceProcessPrincipal()).toContain('relais?.vivantA()')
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
    await attendre(() => notes().length > 0)
    expect(notes()[0]).toBe(
      '19 h 5 min · build · Docker est revenu à 09:20. Série suivante : écrans, éditions. (Bash)'
    )
  })

  it('suit l’agent en direct : outil qui dure, nouvelle phrase, raisonnement rangé sous sa phase', async () => {
    writeFileSync(journal, dit('Je lance les contrôles.') + lance('t1', 'npx vitest'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendre(() => notes().length > 0)

    appendFileSync(journal, tourne('t1', 570))
    await attendre(() =>
      notes().some((n) => n.includes('Je lance les contrôles. (Bash en cours - 9 min 30 s)'))
    )
    appendFileSync(journal, pense('Le banc est vert.') + dit('Tout est vert, je réunis.'))
    await attendre(() => notes().some((n) => n.includes('Tout est vert, je réunis.')))
    expect(recues).toContainEqual({ reasoning: 'Le banc est vert.', reasoningPhase: 'build' })
  })

  it('le raisonnement d’AVANT la reprise ne repart pas au fil', async () => {
    writeFileSync(journal, pense('vieux') + dit('Je lis.'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendre(() => notes().length > 1)
    expect(recues.some(({ reasoning }) => reasoning)).toBe(false)
  })

  it('un agent muet ou d’un autre fournisseur garde son signe de vie', async () => {
    writeFileSync(journal, '')
    demarrer([{ provider: 'codex', journalPath: journal, phase: 'frame', active: true }], 65_000)
    await attendre(() => notes().length > 1)
    expect(notes()[0]).toBe('1 min 5 s · frame · travail en cours…')
  })

  it('un journal un instant illisible (antivirus) ne fait pas taire le fil : le suivi reprend', async () => {
    const tenu = Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    vi.mocked(stdoutJournal.tailJournalOnce).mockRejectedValueOnce(tenu)
    vi.mocked(stdoutJournal.tailJsonLines).mockRejectedValueOnce(tenu)
    writeFileSync(journal, dit('Je lis.'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendre(() => notes().some((n) => n.includes('Je lis.')))
    appendFileSync(journal, dit('Je réunis.'))
    await attendre(() => notes().some((n) => n.includes('Je réunis.')))
  })

  it('plus un mot après l’arrêt, et rien du tout sans agent actif', async () => {
    writeFileSync(journal, dit('Je lis.'))
    demarrer([{ provider: 'claude', journalPath: journal, phase: 'build', active: true }])
    await attendre(() => notes().length > 0)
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
  it('pendant l’attente de sa fin, vers le fil, et l’arrête avant la suite', () => {
    const source = sourceProcessPrincipal()
    const debut = source.indexOf("if (reprise === 'rattacher') {")
    const fin = source.indexOf('.then(', debut)
    const attente = source.slice(debut, fin)
    expect(attente).toContain('relayerRunRepris(')
    expect(attente).toContain("type: 'orchestrate-delta'")
    expect(source.slice(fin, fin + 120)).toContain('await relais?.arreter()')
  })
})
