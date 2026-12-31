import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { codexExecutionEvidenceFromItem } from '../providers/codex'
import type { ExecutionEvidence } from '../providers/types'
import { ROOT_DOD, etatDeCloture } from './root-execution-contract'

/**
 * Le code rendu par `npx vitest run … | tail -5` est celui de `tail` : 0, même quand le test est rouge.
 * La preuve suit ici son vrai chemin, de la sortie du CLI à la clôture du run ; seul le processus est simulé.
 */
const flux = vi.hoisted(() => ({ evenements: [] as Array<Record<string, unknown>> }))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: () => {
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>
    const stdout = new EventEmitter()
    child.stdout = stdout
    child.stderr = new EventEmitter()
    child.stdin = { end: (): void => {} }
    child.kill = (): boolean => true
    child.unref = (): void => {}
    child.exitCode = null
    setTimeout(() => {
      for (const evenement of flux.evenements.splice(0))
        stdout.emit('data', Buffer.from(`${JSON.stringify(evenement)}\n`))
      child.emit('close', 0)
    }, 0)
    return child
  }
}))

beforeEach(() => {
  flux.evenements = []
})

/** Une commande jouée : ce qu'elle a imprimé et le code rendu par la ligne ENTIÈRE. */
interface Passage {
  commande: string
  sortie: string
  code?: number
}

const bilan = (issue: string): string =>
  ` Test Files  1 ${issue} (1)\n      Tests  1 ${issue} (1)\n   Start at  10:00:00\n   Duration  1.20s`
const ROUGE = bilan('failed')
const VERT = bilan('passed')

async function preuvesDeClaude(passages: Passage[]): Promise<ExecutionEvidence[]> {
  flux.evenements = [
    ...passages.flatMap(({ commande, sortie, code = 0 }, rang) => [
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: `t${rang}`, name: 'Bash', input: { command: commande } }
          ]
        }
      },
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: `t${rang}`,
              is_error: code !== 0,
              content: code === 0 ? sortie : `Exit code ${code}\n${sortie}`
            }
          ]
        }
      }
    ]),
    {
      type: 'result',
      subtype: 'success',
      result: 'ok',
      session_id: 's',
      is_error: false,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }
    }
  ]
  const { ClaudeCliAdapter } = await import('../providers/claude')
  const tour = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'Salut' }])
  let etape = await tour.next()
  while (!etape.done) etape = await tour.next()
  return etape.value.executionEvidence ?? []
}

/** Codex enveloppe chaque commande dans le shell du poste, et sa preuve ne porte pas `testsLus`. */
const preuvesDeCodex = async (passages: Passage[]): Promise<ExecutionEvidence[]> =>
  passages.flatMap(({ commande, sortie, code = 0 }) =>
    codexExecutionEvidenceFromItem({
      type: 'command_execution',
      command: `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'cd D:/Projet; ${commande}'`,
      status: code === 0 ? 'completed' : 'failed',
      exit_code: code,
      aggregated_output: sortie
    })
  )

const caseTests = (
  preuves: ExecutionEvidence[],
  tache = 'Corrige le calcul du total puis lance vitest'
): boolean | undefined =>
  etatDeCloture(
    tache,
    [{ phase: 'build', text: 'fait', executionEvidence: preuves }],
    true,
    true
  ).dod.find((check) => check.label === ROOT_DOD.tests)?.checked

const TUBE = 'npx vitest run src/a.test.ts 2>&1 | tail -5'

describe.each([
  ['Claude', preuvesDeClaude],
  ['Codex', preuvesDeCodex]
])('case « tests » — un test lu rouge dans la sortie (%s)', (_nom, preuves) => {
  it('vitest rouge derrière un tube (code 0) ne la coche pas', async () => {
    expect(caseTests(await preuves([{ commande: TUBE, sortie: ROUGE }]))).toBe(false)
  })

  it('la même commande verte derrière le tube la coche', async () => {
    expect(caseTests(await preuves([{ commande: TUBE, sortie: VERT }]))).toBe(true)
  })

  it('un rouge puis un passage vert de la même commande la coche', async () => {
    const passages = [
      { commande: TUBE, sortie: ROUGE },
      { commande: TUBE, sortie: VERT }
    ]
    expect(caseTests(await preuves(passages))).toBe(true)
  })

  it('vert puis rouge en deux appels ne la coche pas ; un nouveau vert la recoche', async () => {
    const vert = { commande: 'npx vitest run src/a.test.ts', sortie: VERT }
    const rouge = { ...vert, sortie: ROUGE, code: 1 }
    expect(caseTests(await preuves([vert, rouge]))).toBe(false)
    expect(caseTests(await preuves([vert, rouge, vert]))).toBe(true)
    const vertEnTube = { commande: TUBE, sortie: VERT }
    const rougeEnTube = { commande: TUBE, sortie: ROUGE }
    expect(caseTests(await preuves([vertEnTube, rougeEnTube]))).toBe(false)
  })

  it('un rouge d’une AUTRE commande n’efface pas le vert', async () => {
    const passages = [
      { commande: 'npx vitest run src/a.test.ts', sortie: VERT },
      { commande: 'npx vitest run src/b.test.ts', sortie: ROUGE, code: 1 },
      { commande: 'npx eslint src/a.ts', sortie: '1 problem', code: 1 }
    ]
    expect(caseTests(await preuves(passages))).toBe(true)
  })

  it('un bilan coupé ne la coche pas ; une ligne « Tests » restée visible décide', async () => {
    const commande = 'npx vitest run src/a.test.ts 2>&1 | tail -2'
    const fin = '   Start at  10:00:00\n   Duration  1.20s'
    const issue = async (sortie: string): Promise<boolean | undefined> =>
      caseTests(await preuves([{ commande, sortie }]))
    expect(await issue(fin)).toBe(false)
    expect(await issue('')).toBe(false)
    expect(await issue(`      Tests  1 failed | 2 passed (3)\n${fin}`)).toBe(false)
    expect(await issue(`      Tests  3 passed (3)\n${fin}`)).toBe(true)
  })

  it('un outil dont le bilan n’est pas connu garde sa preuve derrière un tube', async () => {
    const passages = [{ commande: 'dotnet test | tail -2', sortie: 'Durée : 2 s' }]
    expect(caseTests(await preuves(passages), 'Corrige le total puis lance dotnet test')).toBe(true)
  })

  it('vitest lancé par son fichier suit la même règle', async () => {
    for (const moteur of ['node', './node_modules/electron/dist/electron.exe']) {
      const commande = `${moteur} node_modules/vitest/vitest.mjs run a.test.ts | tail -5`
      expect(caseTests(await preuves([{ commande, sortie: ROUGE }])), moteur).toBe(false)
      expect(caseTests(await preuves([{ commande, sortie: VERT }])), moteur).toBe(true)
    }
  })

  it('un autre script lancé par ces moteurs ne la coche pas, même s’il cite vitest.mjs', async () => {
    for (const moteur of ['node', './node_modules/electron/dist/electron.exe'])
      for (const reste of [
        'scripts/relais.mjs node_modules/vitest/vitest.mjs',
        '--import ./node_modules/vitest/vitest.mjs scripts/relais.mjs',
        'scripts/faux-vitest.mjs',
        'scripts/vitest.mjs.js'
      ]) {
        const commande = `${moteur} ${reste}`
        expect(caseTests(await preuves([{ commande, sortie: VERT }])), commande).toBe(false)
      }
  })
})

describe('case « tests » — l’enveloppe PowerShell de Codex', () => {
  const preuve = (commande: string, code = 0): ExecutionEvidence[] =>
    codexExecutionEvidenceFromItem({
      type: 'command_execution',
      command: `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '${commande}'`,
      status: code === 0 ? 'completed' : 'failed',
      exit_code: code,
      aggregated_output: code === 0 ? VERT : ROUGE
    })

  it('un test lancé seul y est reconnu, vert comme rouge', () => {
    expect(caseTests(preuve('npx vitest run src/a.test.ts'))).toBe(true)
    expect(caseTests(preuve('npx vitest run src/a.test.ts', 1))).toBe(false)
  })

  it('une commande qui cite un test sans le lancer ne l’est pas', () => {
    expect(caseTests(preuve('echo npx vitest run src/a.test.ts'))).toBe(false)
    expect(caseTests(preuve('Get-Content src/vitest.test.ts'))).toBe(false)
  })
})

describe('case « tests » — plusieurs tests dans la même ligne', () => {
  const deux = (premier: string, second: string): string =>
    `${premier}; echo "A=$?"; ${second}; echo "B=$?"`
  const vitest = 'npx vitest run src/a.test.ts'

  it('le dernier passage de la même commande décide', async () => {
    const commande = deux(vitest, vitest)
    expect(caseTests(await preuvesDeClaude([{ commande, sortie: 'A=1\nB=0' }]))).toBe(true)
    expect(caseTests(await preuvesDeClaude([{ commande, sortie: 'A=0\nB=1' }]))).toBe(false)
  })

  it('seul le test demandé compte : un lint rouge à côté ne retire pas le vitest vert', async () => {
    const commande = deux(vitest, 'npx eslint src/a.ts')
    expect(caseTests(await preuvesDeClaude([{ commande, sortie: 'A=0\nB=1' }]))).toBe(true)
    expect(caseTests(await preuvesDeClaude([{ commande, sortie: 'A=1\nB=0' }]))).toBe(false)
  })
})
