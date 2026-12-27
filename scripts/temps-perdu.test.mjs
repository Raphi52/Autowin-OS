import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  causeDuRate,
  causeDuTravail,
  classer,
  gestesDuTour,
  lireLesPertes,
  pertesDuTour
} from './temps-perdu.mjs'

const statut = (at, text, target) => ({
  kind: 'provider-status',
  at,
  text,
  ...(target ? { data: { target } } : {})
})
const outil = (at, fin, name, ok, data) => [
  { kind: 'command', actionId: `${name}${at}`, name, args: {}, at },
  { kind: 'result', actionId: `${name}${at}`, name, ok, data, at: fin }
]

describe('temps perdu : ce qui compte, ce qui ne compte pas', () => {
  it('une fin sans durée ferme son geste : le suivant ne prend pas son heure de départ', () => {
    const gestes = gestesDuTour([
      statut(0, 'Bash · ls', 'ls'),
      statut(400, 'Bash terminé'),
      statut(600_000, 'Bash · git log', 'git log'),
      statut(602_000, 'Bash terminé - 2 s')
    ])
    expect(gestes.map(({ cible, de, a }) => [cible, a - de])).toEqual([
      ['ls', 400],
      ['git log', 2_000]
    ])
  })

  it('deux commandes ensemble : la durée écrite retrouve la bonne, même finie en premier', () => {
    const gestes = gestesDuTour([
      statut(0, 'Bash · npm test', 'npm test'),
      statut(10_000, 'Bash · ls', 'ls'),
      statut(11_000, 'Bash terminé - 1 s'),
      statut(90_000, 'Bash terminé - 1 min 30 s')
    ])
    expect(gestes.map(({ cible, de, a }) => [cible, a - de])).toEqual([
      ['npm test', 90_000],
      ['ls', 1_000]
    ])
  })

  it('un geste refusé coûte sa durée et le temps jusqu’au geste suivant', () => {
    const pertes = pertesDuTour([
      statut(0, 'Bash · python', 'python - <<E'),
      statut(1_000, 'Bash échoué - 1 s'),
      statut(
        1_000,
        'Bash erreur - PreToolUse:Bash hook error: Écriture de fichier par Python en mode texte refusée'
      ),
      statut(9_000, 'Bash · python', 'python - <<E'),
      statut(10_000, 'Bash terminé - 1 s')
    ])
    expect(pertes).toEqual([{ cause: 'écriture Python sans newline', ms: 9_000, a: 1_000 }])
  })

  it('un raté parti avec une longue commande ne prend pas la durée de celle-ci', () => {
    const [perte] = pertesDuTour([
      statut(0, 'Bash · npm run build', 'npm run build'),
      statut(10, 'Read · C:/absent.ts'),
      statut(600_000, 'Bash terminé - 10 min'),
      statut(600_000, 'Read échoué - 10 min'),
      statut(600_000, 'Read erreur - File does not exist.')
    ])
    expect(perte).toEqual({ cause: 'fichier cherché au mauvais endroit', ms: 0, a: 600_000 })
  })

  it('un test rouge n’est pas du temps perdu', () => {
    expect(
      pertesDuTour([
        statut(0, 'Bash · npx vitest run a.test.ts', 'npx vitest run a.test.ts'),
        statut(60_000, 'Bash échoué - 1 min'),
        statut(60_000, 'Bash erreur - Exit code 1 · 1 failed')
      ])
    ).toEqual([])
  })

  it('compte une pause fixe, pas une attente qui surveille', () => {
    const pause = (cible) =>
      pertesDuTour([statut(0, 'Bash · x', cible), statut(240_000, 'Bash terminé - 4 min')])
    expect(pause('sleep 240; tail x')).toEqual([
      { cause: 'pause fixe de 2 min ou plus', ms: 240_000, a: 240_000 }
    ])
    expect(pause('until [ -f fini ]; do sleep 240; done')).toEqual([])
  })

  it('range un travail non abouti par ce qui l’a arrêté', () => {
    const conflit = {
      gateBlocked: true,
      gateReasons: ['issue « conflict » — fichiers en cause: a.cs']
    }
    expect(pertesDuTour(outil(0, 600_000, 'orchestrate', false, conflit))).toEqual([
      { cause: 'travail fini, refusé pour conflit', ms: 600_000, a: 600_000 }
    ])
    expect(causeDuTravail('interrompue après 182000 ms (création de la copie de travail)')).toBe(
      'copie de travail jamais créée'
    )
    expect(causeDuTravail('Objection du juge : le total est faux')).toBeUndefined()
  })

  it('voit la reprise inutile d’un travail déjà fini', () => {
    const echec = { kind: 'failed', error: 'Reprise du worktree refusée : …', at: 5 }
    expect(pertesDuTour([{ kind: 'done', at: 1 }, { kind: 'resumed', at: 4 }, echec])).toEqual([
      { cause: 'reprise au démarrage d’un travail déjà fini', ms: 0, a: 5 }
    ])
  })

  it('distingue un nom SQL deviné d’une autre erreur, et nomme une garde inconnue', () => {
    expect(causeDuRate({ nom: 'sql_query', erreur: "Msg 207, Invalid column name 'X'" })).toMatch(
      /deviné/
    )
    expect(causeDuRate({ nom: 'sql_query', erreur: 'délai dépassé' })).toBe(
      'autre lecture SQL refusée'
    )
    expect(
      causeDuRate({
        nom: 'Bash',
        erreur: 'PreToolUse:Bash hook error: Refusé : D:\\x\\y trop gros'
      })
    ).toBe('autre garde : Refusé : <chemin> trop gros')
  })

  it('classe par minutes et compte chaque fil une fois', () => {
    const p = (cause, ms, fil) => ({ cause, ms, fil })
    expect(classer([p('a', 60_000, 'f1'), p('b', 180_000, 'f1'), p('a', 60_000, 'f1')])).toEqual([
      { cause: 'b', fois: 1, fils: 1, minutes: 3 },
      { cause: 'a', fois: 2, fils: 1, minutes: 2 }
    ])
  })
})

describe('lecture des journaux', () => {
  let donnees = ''
  afterEach(() => rmSync(donnees, { recursive: true, force: true }))

  it('ne garde que la période, et saute une ligne abîmée', () => {
    donnees = mkdtempSync(join(tmpdir(), 'temps-perdu-'))
    const fil = join(donnees, 'turn-journals', 'conv-1')
    mkdirSync(fil, { recursive: true })
    const at = Date.now()
    const refuse = (quand) => outil(quand, quand + 10, 'grow_bilan', false, 'incomplet')
    const lignes = [...refuse(at - 9e8), ...refuse(at)].map((e) => JSON.stringify(e))
    writeFileSync(join(fil, 't.jsonl'), [...lignes, '{"kind":"comma'].join('\n'))
    expect(lireLesPertes(donnees, at - 1_000)).toEqual([
      { cause: 'bilan grow refusé', ms: 10, a: at + 10, fil: 'conv-1' }
    ])
    expect(lireLesPertes(join(donnees, 'absent'), 0)).toEqual([])
  })
})
