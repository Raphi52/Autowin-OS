import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FluxClaude } from './claude-evenements'

/*
 * L'ATTENTE D'UNE PLACE SE VOIT DANS LE FIL. Le CLI ne rend la sortie d'une commande qu'à sa fin : sans
 * cette ligne, un test en file s'affiche « Bash en cours - 6 min » et ressemble à un test bloqué.
 */
const FIL = `essai-attente-${process.pid}`
const DOSSIER = join(tmpdir(), 'autowin-suites-vitest-en-cours', 'places')
const FICHE = join(DOSSIER, `${FIL}.json`)

afterEach(() => rmSync(FICHE, { force: true }))

function battementDe(command: string): string {
  mkdirSync(DOSSIER, { recursive: true })
  const depuis = Date.now() - 60_000
  writeFileSync(
    FICHE,
    JSON.stringify({ pid: process.pid, depuis, cibles: ['src/main/store'], fil: FIL })
  )
  const statuts: string[] = []
  const flux = new FluxClaude(
    {
      opts: {},
      droit: undefined,
      workflow: false,
      configDesEtapes: { AUTOWIN_FIL_DU_CHAT: FIL }
    } as unknown as ConstructorParameters<typeof FluxClaude>[0],
    {
      diffuser: (morceau) => void (morceau.status && statuts.push(morceau.status)),
      tenirEnVie: () => {},
      armerFin: () => {},
      interrompre: () => {}
    }
  )
  const outil = { type: 'tool_use', id: 't1', name: 'Bash', input: { command } }
  const evenements = [
    { type: 'assistant', message: { content: [outil] } },
    { type: 'tool_progress', tool_use_id: 't1', tool_name: 'Bash', elapsed_time_seconds: 60 }
  ]
  for (const e of evenements) flux.lire(`${JSON.stringify(e)}\n`)
  return statuts.at(-1) ?? ''
}

describe('attente d’une place de test', () => {
  it('se lit sur la ligne de la commande en cours', () => {
    const ligne = battementDe('npx vitest run src/main/store')
    expect(ligne).toContain('Bash en cours - 1 min')
    expect(ligne).toContain("en attente d'une place de test depuis 1 min")
  })

  it('ne se colle pas à une autre commande du même fil', () => {
    expect(battementDe('npm run build')).not.toContain('place de test')
    expect(battementDe('npx vitest run src/a.test.ts')).not.toContain('place de test')
  })
})
