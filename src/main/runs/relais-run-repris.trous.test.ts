import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { suivreLAppelRepris } from '../attentes/reprise-des-attentes'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { creerGardeRepriseCrash } from './garde-reprise-plantage'
import { relayerRunRepris, type NouvelleDuRun } from './relais-run-repris'
import * as stdoutJournal from './stdout-journal'

vi.mock('../attentes/reprise-des-attentes', () => ({
  suivreLAppelRepris: vi.fn(() => ({ arreter: vi.fn() }))
}))
vi.mock('./stdout-journal', async (importer) => {
  const reel = await importer<typeof import('./stdout-journal')>()
  return { ...reel, tailJournalOnce: vi.fn(reel.tailJournalOnce) }
})

const L = (o: object): string => `${JSON.stringify(o)}\n`
const bloc = (part: object): string => L({ type: 'assistant', message: { content: [part] } })
const dit = (text: string): string => bloc({ type: 'text', text })
const outil = (name: string): string =>
  bloc({ type: 'tool_use', id: 't1', name, input: { command: 'x' } })

let dossier: string
let journal: string
let relais: ReturnType<typeof relayerRunRepris> | undefined
let recues: NouvelleDuRun[]
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'relais-run-trous-'))
  journal = join(dossier, 'agent.stdout.jsonl')
  recues = []
})
afterEach(async () => {
  await relais?.arreter()
  relais = undefined
  vi.mocked(suivreLAppelRepris).mockClear()
  rmSync(dossier, { recursive: true, force: true })
})
type Options = Parameters<typeof relayerRunRepris>[0]
const demarrer = (agent: object = {}, champs: Partial<Options> = {}): void => {
  relais = relayerRunRepris({
    agents: [{ provider: 'claude', journalPath: journal, phase: 'build', ...agent }],
    debutRun: Date.now(),
    diffuser: (nouvelle) => recues.push(nouvelle),
    pasMs: 20,
    pollMs: 20,
    ...champs
  })
}
const notes = (): string[] => recues.flatMap(({ note }) => (note ? [note] : []))
const suivi = (): Parameters<typeof suivreLAppelRepris>[0] =>
  vi.mocked(suivreLAppelRepris).mock.calls[0][0]

describe('le signe de vie d’un run repris', () => {
  it('une phrase tient 84 caractères, un outil 32 ; coupés au-delà', async () => {
    const lire = async (contenu: string): Promise<string> => {
      writeFileSync(journal, contenu)
      recues = []
      demarrer()
      await attendreQue(() => notes().length > 0)
      await relais?.arreter()
      return notes()[0]
    }
    expect(await lire(dit('p'.repeat(84)))).toMatch(/ · p{84}$/)
    expect(await lire(dit('p'.repeat(85)))).toMatch(/ · p{83}…$/)
    expect(await lire(dit('Je lis.') + outil('O'.repeat(32)))).toMatch(/Je lis\. \(O{32}\)$/)
    expect(await lire(dit('Je lis.') + outil('O'.repeat(33)))).toMatch(/Je lis\. \(O{31}…\)$/)
  })

  it('une ligne de raisonnement tronquée ne coupe pas le suivi', async () => {
    vi.mocked(stdoutJournal.tailJournalOnce).mockClear()
    writeFileSync(journal, dit('Je lis.'))
    demarrer()
    await attendreQue(() => notes().length > 0)
    appendFileSync(journal, '{"type":"thinking"\\n' + L({ x: '"type":"thinking"' }))
    appendFileSync(journal, '\n{"type":"thinking", cassé\n' + dit('Je réunis.'))
    await attendreQue(() => notes().some((n) => n.includes('Je réunis.')))
    expect(recues.some((r) => r.reasoning)).toBe(false)
    expect(vi.mocked(stdoutJournal.tailJournalOnce)).toHaveBeenCalledOnce()
  })

  it('une attente en cours passe devant la phrase, jusqu’à sa fin', async () => {
    writeFileSync(journal, dit('Je lis.'))
    demarrer()
    await attendreQue(() => notes().length > 0)
    suivi().emettre('Attente inconnu · Attend une commande')
    recues = []
    await attendreQue(() => notes().length > 0)
    expect(notes().at(-1)).toContain('Attend une commande')
    suivi().emettre('Je suis une autre ligne')
    recues = []
    await attendreQue(() => notes().length > 0)
    expect(notes().at(-1)).toContain('Je lis.')
  })

  it('un écran qui lève n’arrête pas les suivants', async () => {
    writeFileSync(journal, dit('Je lis.'))
    let appels = 0
    demarrer(
      {},
      {
        diffuser: () => {
          appels += 1
          throw new Error('fenêtre fermée')
        }
      }
    )
    await attendreQue(() => appels > 2)
  })
})

describe('un agent muet', () => {
  const silence = { cause: 'silence', silenceMs: 60_000, gestes: [] } as never

  it('fournisseur absent : suivi sans nom, et la cause parle d’un « agent »', async () => {
    writeFileSync(journal, '')
    const finir = vi.fn(async () => {
      throw new Error('déjà mort')
    })
    const avertir = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    demarrer({ provider: undefined }, { finir: finir as never })
    expect(suivi().provider).toBe('')
    expect(relais?.cause()).toBeUndefined()
    suivi().agir?.(silence)
    expect(relais?.cause()).toMatch(/\bagent\b/)
    expect(relais?.cause()).toContain('elle n’a pas été rejouée')
    expect(finir).toHaveBeenCalledWith(journal, silence)
    await attendreQue(() => avertir.mock.calls.length > 0)
    avertir.mockRestore()
  })

  it('une réponse déjà écrite n’est pas une cause d’échec, mais l’agent est fini ; après l’arrêt, rien', async () => {
    writeFileSync(journal, '')
    const finir = vi.fn(async () => undefined)
    demarrer({}, { finir: finir as never })
    suivi().agir?.({ cause: 'resultat-ecrit' } as never)
    expect(relais?.cause()).toBeUndefined()
    expect(finir).toHaveBeenCalledOnce()
    await relais?.arreter()
    suivi().agir?.(silence)
    expect(finir).toHaveBeenCalledOnce()
    expect(relais?.cause()).toBeUndefined()
  })
})

describe('garde de reprise après plantage', () => {
  it('un fichier illisible vaut aucun marqueur, et se réécrit', () => {
    const chemin = join(dossier, 'reprises.json')
    writeFileSync(chemin, '{"run-1": tronqué')
    const garde = creerGardeRepriseCrash(chemin, () => undefined)
    expect(garde.aPlanteAuparavant('run-1')).toBe(false)
    garde.poser('run-2')
    expect(creerGardeRepriseCrash(chemin).aPlanteAuparavant('run-2')).toBe(true)
  })
})
