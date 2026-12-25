/**
 * LE TITRE D'UNE DEMANDE PORTE L'HEURE DU POSTE, DANS N'IMPORTE QUEL FUSEAU.
 *
 * Vécu le 25/12/2026 : un test attendait « 11:05 » en dur, l'heure de Paris. Sur un poste réglé sur
 * UTC, l'arbre écrivait « 09:05 », à raison, et la suite restait rouge.
 *
 * POURQUOI UN PROCESSUS ENFANT : la suite tourne en fils d'exécution, où poser `TZ` ne change pas le
 * fuseau (mesuré, voir `src/main/runs/conv-runs.date-locale.test.ts`). Un `node` à part le change, même
 * en route : un seul processus suffit pour tous les fuseaux.
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'

/** Envoi le 12/10/2026 à 09:05 UTC : heure d'été, demi-heure, et les deux bords du changement de jour. */
const TITRES: Record<string, string> = {
  UTC: '12/10/2026 09:05',
  'Europe/Paris': '12/10/2026 11:05',
  'America/New_York': '12/10/2026 05:05',
  'Asia/Kolkata': '12/10/2026 14:35',
  'Pacific/Kiritimati': '12/10/2026 23:05',
  'Pacific/Pago_Pago': '11/10/2026 22:05'
}

const SCRIPT = `
const { buildHarnessTimelineFromTrace } = await import(process.env.AOS_TRACE)
const { projectLatestRequestExecution } = await import(process.env.AOS_ARBRE)
const demande = {
  id: 'tour:demande-recue', conversationId: 'conv-1', turnId: 'tour', sequence: 1, type: 'message',
  timestamp: '2026-10-12T09:05:00.000Z', status: 'completed', channel: 'user',
  actor: { id: 'user', kind: 'human', label: 'Utilisateur' },
  payloads: [{ kind: 'user-message', content: 'UTILISATEUR: refais le graphe' }],
  observation: { boundary: 'Autowin chat turn start', fidelity: 'derived' }
}
const titres = {}
for (const fuseau of JSON.parse(process.env.AOS_FUSEAUX)) {
  process.env.TZ = fuseau
  const { events } = projectLatestRequestExecution(buildHarnessTimelineFromTrace([demande]))
  titres[fuseau] = events[0].display.title.replace(/^.*?(?=\\d)/, '')
}
process.stdout.write(JSON.stringify(titres))
`

const module = (nom: string): string =>
  pathToFileURL(join(process.cwd(), 'src/renderer/src/components', nom)).href

it('le titre d’un tour donne l’heure du poste, quel que soit son fuseau', () => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', SCRIPT], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      AOS_TRACE: module('harness-timeline-model.ts'),
      AOS_ARBRE: module('request-execution-tree-model.ts'),
      AOS_FUSEAUX: JSON.stringify(Object.keys(TITRES))
    }
  })
  expect(r.stderr).toBe('')
  expect(JSON.parse(r.stdout)).toEqual(TITRES)
}, 40_000)
