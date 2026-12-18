import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { creerPreuveMouvementHandler } from './default-gate-hooks'

/**
 * MEME DEFAUT, MEME CAUSE, AUTRE HOOK : `requireMotionProof` n'etait passe par aucun appelant de
 * production (`grep -rn requireMotionProof src/main` => sa seule definition). Il ne pouvait donc
 * refuser aucun vert. Le premier correctif de cette passe a branche la preuve VISUELLE ; celui-ci
 * branche la preuve de MOUVEMENT, qu'une capture fixe ne donne jamais.
 */
const DIFF_ANIME = [
  '+++ b/src/renderer/src/components/HomeView.css',
  '+.jarvis__bascule { animation: jarvis-pulse 1.2s infinite; }'
].join('\n')

const preuve = (cmd: string, ok = true) => ({
  type: 'command_execution',
  kind: 'verification' as const,
  status: 'done',
  ok,
  summary: 'capture',
  command: cmd
})

describe('preuve de mouvement : le hook est branché sur le vrai diff', () => {
  const handler = creerPreuveMouvementHandler(() => DIFF_ANIME)

  it('animation ajoutée sans mesure de mouvement : clôture refusée', async () => {
    const r = await handler({ event: 'pre-green', task: 'build', cwd: '/w', requireProof: true })
    expect(r.block).toBe(true)
    expect(r.reason).toContain('HomeView.css')
  })

  it('une capture FIXE ne suffit pas', async () => {
    const r = await handler({
      event: 'pre-green',
      task: 'build',
      cwd: '/w',
      requireProof: true,
      evidence: [preuve('node scripts/ui-capture.mjs --view chat --out p.png')]
    })
    expect(r.block).toBe(true)
  })

  it('une mesure --motion rendue ok débloque', async () => {
    const r = await handler({
      event: 'pre-green',
      task: 'build',
      cwd: '/w',
      requireProof: true,
      evidence: [preuve('node scripts/ui-capture.mjs --view chat --motion .jarvis --out p.png')]
    })
    expect(r.block).toBeFalsy()
  })

  it('tâche non mutante, dossier inconnu ou diff sans animation : inchangé', async () => {
    expect((await handler({ event: 'pre-green', task: 'q', cwd: '/w' })).block).toBeFalsy()
    const h = creerPreuveMouvementHandler(() => '+++ b/src/main/orchestration/orchestrator.ts\n+const a = 1')
    expect(
      (await h({ event: 'pre-green', task: 'build', cwd: '/w', requireProof: true })).block
    ).toBeFalsy()
  })
})

/**
 * LE CONTRÔLE NE S'APPLIQUE QUE LÀ OÙ SON INSTRUMENT EXISTE.
 *
 * Cas réel (18/12/2026, un run de build dans un dépôt de l'utilisateur autre qu'Autowin) : le run
 * porte les fondus d'une maquette dans une feuille de style de ce dépôt et se fait refuser
 * « animation modifiee sans preuve de MOUVEMENT ». Le seul instrument accepté,
 * `scripts/ui-capture.mjs --motion`, ne filme que les vues d'Autowin : dans ce dépôt, la preuve
 * était impossible à produire, et le refus devenait un mur. Un dépôt qui ne porte pas l'instrument
 * n'est donc pas tenu par ce contrôle ; un dossier illisible ou inexistant le reste.
 */
describe('preuve de mouvement : seulement dans un dépôt qui porte ui-capture', () => {
  const racine = mkdtempSync(join(tmpdir(), 'preuve-mouvement-'))
  const depotEtranger = join(racine, 'client')
  const depotAutowin = join(racine, 'autowin')
  mkdirSync(depotEtranger, { recursive: true })
  mkdirSync(join(depotAutowin, 'scripts'), { recursive: true })
  writeFileSync(join(depotAutowin, 'scripts', 'ui-capture.mjs'), '')
  afterAll(() => rmSync(racine, { recursive: true, force: true }))

  const diffEtranger = [
    '+++ b/web/src/vue/Carte.css',
    '+@keyframes carte-vient { from { opacity: 0 } }'
  ].join('\n')

  it('dépôt sans scripts/ui-capture.mjs : aucun refus, la preuve y est impossible', async () => {
    const r = await creerPreuveMouvementHandler(() => diffEtranger)({
      event: 'pre-green',
      task: 'build',
      cwd: depotEtranger,
      requireProof: true
    })
    expect(r.block).toBeFalsy()
  })

  it('le même diff dans un dépôt qui porte ui-capture : toujours refusé sans mesure', async () => {
    const r = await creerPreuveMouvementHandler(() => diffEtranger)({
      event: 'pre-green',
      task: 'build',
      cwd: depotAutowin,
      requireProof: true
    })
    expect(r.block).toBe(true)
    expect(r.reason).toContain('Carte.css')
  })
})
