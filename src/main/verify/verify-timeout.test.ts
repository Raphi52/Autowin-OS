import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import { resteAvantPlafond, verifyTimeoutMs, VERIFY_TIMEOUT_MS } from '../commands/verify-command'
import { ATTENTE_MAX_MS } from '../../../scripts/places-de-tests.mjs'

/**
 * DEFAUT VECU le 22/08 : `verify` — donc chaque `edit_file`, qui le rejoue dans son
 * bureau isole — lancait la suite du projet SANS AUCUNE HORLOGE. La suite a tourne 6 min 40 ; le
 * pilote etant bloque DANS la commande, il ne drainait plus ses directives : bloc `ask` inerte,
 * prompts « orientes » sans effet, conversation apparemment morte, et rien pour y mettre fin.
 *
 * ENTREE QUI DOIT FAIRE ECHOUER CE TEST SI LA CORRECTION EST FAUSSE : un script `test:unit` qui ne
 * rend JAMAIS la main. Sans horloge, la promesse ne se resout pas et le test expire (rouge) ; le
 * processus lance survit meme au test. Avec, la commande rend un verdict borne, `ok: false`.
 */
const temporaires: string[] = [] // preuve d’usage 22/08

afterEach(() => {
  for (const chemin of temporaires.splice(0)) {
    // Windows relache le verrou du processus tue avec un temps de retard : le menage est un
    // CONFORT, jamais le verdict. Le faire echouer transformerait un vert en rouge pour une raison
    // sans rapport avec la propriete testee.
    try {
      rmSync(chemin, { recursive: true, force: true })
    } catch {
      /* le dossier temporaire survivra au test, sans consequence */
    }
  }
  delete process.env.AUTOWIN_VERIFY_TIMEOUT_MS
})

function projetQuiNeRendJamaisLaMain(): string {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-verify-'))
  temporaires.push(racine)
  writeFileSync(
    join(racine, 'package.json'),
    JSON.stringify({
      name: 'suite-sans-fin',
      scripts: { 'test:unit': 'node -e "setInterval(()=>{},1000)"' }
    })
  )
  return racine
}

/** Par un fichier : `cmd.exe` lirait le `>` d'un `node -e` comme une redirection. */
function script(racine: string, source: string): string {
  const chemin = join(racine, 'suite.cjs')
  writeFileSync(chemin, source)
  return chemin
}

const busSur = (workspace: string): AppCommandBus =>
  new AppCommandBus({ executionWorkspace: workspace } as never, () => undefined)

describe('verify — une attente sans plafond est un blocage, pas une attente', () => {
  it('arrête la suite au plafond et rend un verdict au lieu de bloquer le tour', async () => {
    process.env.AUTOWIN_VERIFY_TIMEOUT_MS = '4000'
    const racine = projetQuiNeRendJamaisLaMain()

    const result = await busSur(racine).exec('verify')

    expect(result.ok).toBe(true)
    const data = result.data as { ok: boolean; exitCode: number | null; output: string }
    expect(data.ok).toBe(false)
    expect(data.exitCode).toBeNull()
    expect(data.output).toContain('plafond')
  }, 30_000)

  it('ne compte pas l’attente d’une place de test, sans la laisser repousser le plafond sans fin', () => {
    const attente = (ms: number): string => `[places de tests] départ après un moment [${ms} ms]`
    expect(resteAvantPlafond(600_000, 600_000, '✓ a.test.ts')).toBe(0)
    expect(resteAvantPlafond(600_000, 600_000, attente(120_000))).toBe(120_000)
    expect(resteAvantPlafond(600_000, 600_000, attente(9_999_999))).toBe(ATTENTE_MAX_MS)
  })

  // 20 min d'attente annoncées pour une borne de 3 s : déduite sans fin, elle laisserait tourner la suite.
  it('un plafond par silence déduit l’attente jusqu’à la valeur de sa borne totale, pas plus', async () => {
    const racine = projetQuiNeRendJamaisLaMain()
    const jouer = (fin: number): ReturnType<AppCommandBus['spawnVerify']> =>
      busSur(racine).spawnVerify(
        [
          'node',
          script(
            racine,
            `console.log('[places de tests] départ de Godot [1200000 ms]')
setInterval(()=>console.log('encore'),100);setTimeout(()=>process.exit(0),${fin})`
          )
        ],
        racine,
        'suite',
        undefined,
        undefined,
        undefined,
        { silenceMs: 3_000, totalMs: 3_000 }
      )
    expect((await jouer(4_500)).exitCode).toBe(0)
    expect((await jouer(20_000)).coupure).toContain('borne totale')
  }, 30_000)

  it('une suite de deux heures se voit déduire cinquante minutes d’attente, pas dix', () => {
    const deuxHeures = 2 * 60 * 60_000
    const attente = '[places de tests] départ de Godot [3000000 ms]'
    expect(resteAvantPlafond(deuxHeures, deuxHeures, attente, deuxHeures)).toBe(3_000_000)
  })

  // Une ligne toutes les 300 ms pendant 3 s : au-delà du silence permis (1,5 s), jamais muette aussi longtemps.
  const BAVARDE =
    'let n=0;const t=setInterval(()=>{console.log(n);if(++n===10)clearInterval(t)},300)'

  it('un plafond par silence laisse finir une suite qui avance', async () => {
    const racine = projetQuiNeRendJamaisLaMain()
    const issue = await busSur(racine).spawnVerify(
      ['node', script(racine, BAVARDE)],
      racine,
      'suite',
      undefined,
      undefined,
      undefined,
      { silenceMs: 1_500, totalMs: 25_000 }
    )
    expect(issue.exitCode).toBe(0)
    expect(issue.output).toContain('9')
  }, 30_000)

  it.each([
    ['muette', 'setInterval(()=>{},1000)', { silenceMs: 1_500, totalMs: 25_000 }],
    [
      'bavarde sans fin',
      'setInterval(()=>console.log(1),100)',
      { silenceMs: 1_500, totalMs: 3_000 }
    ]
  ])(
    'un plafond par silence coupe une suite %s',
    async (_nom, source, plafond) => {
      const racine = projetQuiNeRendJamaisLaMain()
      const issue = await busSur(racine).spawnVerify(
        ['node', script(racine, source)],
        racine,
        'suite',
        undefined,
        undefined,
        undefined,
        plafond
      )
      expect(issue.exitCode).toBeNull()
      expect(issue.output).toContain('plafond')
    },
    30_000
  )

  it('plafond par défaut généreux, réglable par l’environnement', () => {
    expect(verifyTimeoutMs({} as NodeJS.ProcessEnv)).toBe(VERIFY_TIMEOUT_MS)
    expect(verifyTimeoutMs({ AUTOWIN_VERIFY_TIMEOUT_MS: '4000' } as never)).toBe(4000)
    expect(verifyTimeoutMs({ AUTOWIN_VERIFY_TIMEOUT_MS: 'zero' } as never)).toBe(VERIFY_TIMEOUT_MS)
  })
})
