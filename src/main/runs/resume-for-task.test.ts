import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeTaskKey,
  pickResumeForTask,
  type OrchestrationRunState
} from './orchestration-state'
import { MARQUEUR_CIBLE_CONTEXTUALISEE } from '../../shared/relance-sans-objet'
import { bancOrchestrate, FIL, TACHE } from '../commands/banc-orchestrate.test-helpers'
import { bancLancementDirect } from '../ipc/banc-lancement-direct.test-helpers'
import { noyauReel } from '../app/os-reel.test-helpers'
import { Orchestrator } from '../orchestration/orchestrator'

const ipc = vi.hoisted(() => ({ canaux: new Map<string, (...args: never[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (canal: string, f: () => unknown) => ipc.canaux.set(canal, f) },
  shell: {}
}))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))

/**
 * REPRENDRE SANS REPAYER.
 *
 * Constaté le 2026-07-29 : le chemin de reprise n'existait qu'au REDÉMARRAGE de l'app. Quand
 * l'utilisateur écrit « reprend » dans une conversation, la commande `orchestrate` relançait de zéro et
 * REPAYAIT les phases déjà produites — à ~1 $ la phase, ce n'est pas un défaut de lisibilité.
 *
 * Les conditions sont volontairement STRICTES : réinjecter un acquis fait SAUTER des phases, donc un
 * faux positif produit un livrable bâti sur du travail étranger. Ces tests verrouillent chaque refus.
 */
const state = (over: Partial<OrchestrationRunState>): OrchestrationRunState => ({
  runId: 'run-1',
  task: 'ajouter un module de durée',
  conversationId: 'conv-1',
  phaseOutputs: [{ phase: 'build', text: 'module écrit' }],
  startedAt: 1_000,
  updatedAt: 2_000,
  ...over
})

const NOW = 10_000

describe('normalizeTaskKey — « la même tâche » à l’espace près', () => {
  it('ignore casse, espaces multiples et bords', () => {
    expect(normalizeTaskKey('  Ajouter   un  MODULE ')).toBe('ajouter un module')
  })
})

describe('pickResumeForTask — reprend, ou refuse en le justifiant', () => {
  it('même tâche, même conversation, acquis non vide → REPRIS', () => {
    const found = pickResumeForTask([state({})], {
      task: 'ajouter un module de durée',
      conversationId: 'conv-1',
      nowMs: NOW
    })
    expect(found?.runId).toBe('run-1')
  })

  it('tolère une réécriture d’espaces et de casse de la tâche', () => {
    const found = pickResumeForTask([state({})], {
      task: '  Ajouter un   module de DURÉE  ',
      conversationId: 'conv-1',
      nowMs: NOW
    })
    expect(found).not.toBeNull()
  })

  it('une AUTRE conversation n’est JAMAIS reprise (travail étranger)', () => {
    expect(
      pickResumeForTask([state({ conversationId: 'conv-2' })], {
        task: 'ajouter un module de durée',
        conversationId: 'conv-1',
        nowMs: NOW
      })
    ).toBeNull()
  })

  it('une AUTRE tâche n’est pas reprise', () => {
    expect(
      pickResumeForTask([state({ task: 'supprimer le module' })], {
        task: 'ajouter un module de durée',
        conversationId: 'conv-1',
        nowMs: NOW
      })
    ).toBeNull()
  })

  it('un acquis VIDE n’est pas un acquis — le reprendre sauterait la phase sans son travail', () => {
    expect(
      pickResumeForTask([state({ phaseOutputs: [{ phase: 'build', text: '   ' }] })], {
        task: 'ajouter un module de durée',
        conversationId: 'conv-1',
        nowMs: NOW
      })
    ).toBeNull()
  })

  it('trop VIEUX → refusé (réinjecter la veille surprendrait)', () => {
    const old = state({ updatedAt: 1 })
    expect(
      pickResumeForTask([old], {
        task: 'ajouter un module de durée',
        conversationId: 'conv-1',
        nowMs: 1 + 25 * 60 * 60 * 1000
      })
    ).toBeNull()
  })

  it('un acquis daté du FUTUR (horloge incohérente) est refusé', () => {
    expect(
      pickResumeForTask([state({ updatedAt: NOW + 5_000 })], {
        task: 'ajouter un module de durée',
        conversationId: 'conv-1',
        nowMs: NOW
      })
    ).toBeNull()
  })

  it('sans conversation, aucune reprise ici (cet acquis appartient au démarrage)', () => {
    expect(
      pickResumeForTask([state({ conversationId: undefined })], {
        task: 'ajouter un module de durée',
        conversationId: undefined,
        nowMs: NOW
      })
    ).toBeNull()
  })

  it('tâche vide → rien (jamais un appariement sur du vide)', () => {
    expect(
      pickResumeForTask([state({ task: '   ' })], {
        task: '   ',
        conversationId: 'conv-1',
        nowMs: NOW
      })
    ).toBeNull()
  })

  it('plusieurs candidats → le PLUS RÉCENT', () => {
    const found = pickResumeForTask(
      [state({ runId: 'vieux', updatedAt: 2_000 }), state({ runId: 'recent', updatedAt: 8_000 })],
      { task: 'ajouter un module de durée', conversationId: 'conv-1', nowMs: NOW }
    )
    expect(found?.runId).toBe('recent')
  })

  it('aucun état → null', () => {
    expect(pickResumeForTask([], { task: 'x', conversationId: 'conv-1', nowMs: NOW })).toBeNull()
  })
})

/**
 * « REPREND » RETROUVE LA TÂCHE QU'IL PORTE (2026-10-21).
 *
 * Une relance sans objet devient l'objectif du run, enveloppée par commands.ts :
 * `<relance>\n\nCIBLE CONTEXTUALISEE : <tâche déléguée>`. Le point de reprise, lui, porte la tâche
 * d'origine. Comparées en entier, les deux ne s'appariaient jamais : le « REPREND » de 14 h 19 a
 * relancé un run complet (2 h, ~36 $) alors que le pilote déléguait la tâche d'origine MOT POUR MOT
 * — 5 249 caractères identiques, relus dans les deux RUN.md.
 *
 * Une reprise réécrit son point de reprise avec la tâche enveloppée ; la relance suivante (« go »,
 * « vazy ») doit donc la retrouver aussi, et la tâche retapée en clair également.
 */
describe('pickResumeForTask — « reprend » compare aussi la tâche déléguée', () => {
  const TACHE = 'Traite ENSEMBLE ces 7 candidats issus du scout interne d’Autowin : …'
  const enveloppe = (relance: string, cible: string): string =>
    `${relance}\n\n${MARQUEUR_CIBLE_CONTEXTUALISEE} ${cible}`
  const cherche = (etatTache: string, demande: string, conversationId = 'conv-1') =>
    pickResumeForTask([state({ runId: 'run-d0fadac9063f-1', task: etatTache })], {
      task: demande,
      conversationId,
      nowMs: NOW
    })

  it('point de reprise de la tâche d’origine, « REPREND » qui la délègue → REPRIS', () => {
    expect(cherche(TACHE, enveloppe('REPREND', TACHE))?.runId).toBe('run-d0fadac9063f-1')
  })

  it('point de reprise déjà réécrit par un « REPREND », relance « vazy » → REPRIS', () => {
    expect(cherche(enveloppe('REPREND', TACHE), enveloppe('vazy', TACHE))?.runId).toBe(
      'run-d0fadac9063f-1'
    )
  })

  it('point de reprise réécrit par un « reprend », tâche retapée en clair → REPRIS', () => {
    expect(cherche(enveloppe('reprend', TACHE), TACHE)?.runId).toBe('run-d0fadac9063f-1')
  })

  it('« reprend » qui délègue une AUTRE tâche n’est pas repris', () => {
    expect(cherche(TACHE, enveloppe('reprend', 'supprimer le module'))).toBeNull()
  })

  it('un message qui NOMME son objet n’ouvre pas la tâche citée après le marqueur', () => {
    // Seule une relance sans objet est enveloppée par commands.ts : le texte avant le marqueur doit
    // en être une, sinon le message de l'utilisateur reste seul maître du run.
    expect(cherche(TACHE, enveloppe('corrige le bouton Revenir', TACHE))).toBeNull()
  })

  it('« reprend » dans une AUTRE conversation ne reprend jamais le travail de celle-ci', () => {
    expect(cherche(TACHE, enveloppe('reprend', TACHE), 'conv-2')).toBeNull()
  })
})

/** L'acquis qu'un run interrompu a laissé, et l'instantané des rôles figé avant de chercher. */
const ACQUIS = state({ runId: 'run-interrompu', phaseOutputs: [{ phase: 'frame', text: 'cadré' }] })
const ROLES = { roles: { orchestrator: { provider: 'claude' } } }
const noyauAvecAcquis = () => ({
  captureOrchestrationRuntime: vi.fn(() => ROLES),
  resumableOrchestrationForTask: vi.fn((..._recherche: unknown[]) => ACQUIS),
  forgetResumableOrchestration: vi.fn()
})

/**
 * LE CHAT REPREND — le défaut n'était pas l'absence de mécanisme, c'était que la commande du chat appelait
 * `runTask` en s'arrêtant à 6 arguments : l'acquis ET la conversation étaient omis.
 */
describe('la commande du chat reprend et rattache la conversation', () => {
  const jouer = async (runId: string) => {
    const noyau = noyauAvecAcquis()
    const banc = bancOrchestrate({ os: noyau, clore: { runId, status: 'green' } })
    return { noyau, banc, moteur: (await banc.lancer()).moteur }
  }

  it('elle cherche un acquis pour CETTE tâche et CETTE conversation', async () => {
    const { noyau } = await jouer('run-neuf')
    const [tache, fil, maintenant, , instantane] =
      noyau.resumableOrchestrationForTask.mock.calls[0]!
    expect([tache, fil]).toEqual([TACHE, FIL])
    expect(Math.abs(Date.now() - Number(maintenant))).toBeLessThan(600_000)
    expect(instantane).toBe(ROLES)
  })

  it('elle remet au moteur l’acquis, son identité, la conversation et le même instantané', async () => {
    const { moteur } = await jouer('run-neuf')
    expect(moteur[6]).toEqual(ACQUIS.phaseOutputs)
    expect(moteur[7]).toBe(FIL)
    expect(moteur[12]).toMatchObject({ runId: ACQUIS.runId })
    expect(moteur[14]).toBe(ROLES)
  })

  it('elle OUBLIE l’acquis repris par un autre run, et le DIT dans le fil', async () => {
    const { noyau, banc } = await jouer('run-neuf')
    expect(noyau.forgetResumableOrchestration.mock.calls).toEqual([[ACQUIS.runId]])
    // Sauter des phases payées n'est jamais silencieux.
    const etapes = banc.evenements.flatMap((e) => (e.step?.detail ? [e.step.detail] : []))
    expect(etapes).toContainEqual(expect.stringMatching(/reprise.*frame/))
  })

  it('elle garde le point de reprise réécrit sous la même identité de run', async () => {
    const { noyau } = await jouer(ACQUIS.runId)
    expect(noyau.forgetResumableOrchestration).not.toHaveBeenCalled()
  })
})

describe('le noyau rouvre la même copie de travail', () => {
  afterEach(() => void vi.restoreAllMocks())

  it('l’identité du run interrompu arrive jusqu’à l’orchestrateur', async () => {
    const run = vi.spyOn(Orchestrator.prototype, 'run').mockResolvedValue({
      result: '',
      gateBlocked: false,
      phaseOutputs: []
    } as never)
    const { os } = noyauReel()
    await os.runTask('explique le module')
    await os.runTask(
      'explique le module',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ACQUIS.phaseOutputs,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { runId: ACQUIS.runId }
    )
    const repris = run.mock.calls.map((appel) => appel.at(-1) as { resumeRunId?: string })
    expect(repris.map((options) => options.resumeRunId)).toEqual([undefined, ACQUIS.runId])
  })
})

/**
 * Le bouton « Reprendre » n'emprunte PAS le chat : il appelle l'orchestration directe, pour ne pas
 * fabriquer dans le fil un message que l'utilisateur n'a jamais tapé. Ce chemin-là repartait de zéro
 * — la recherche d'acquis n'existait que côté chat, donc reprendre repayait tout.
 */
describe('le chemin DIRECT reprend lui aussi', () => {
  const jouer = async (runId: string) => {
    const noyau = noyauAvecAcquis()
    const banc = bancLancementDirect(ipc.canaux, { os: noyau, runId })
    await banc.lancer('ajouter un module de durée')
    return { noyau, banc, moteur: banc.runTask.mock.calls[0]! }
  }

  it('il cherche un acquis pour cette tâche et cette conversation', async () => {
    const { noyau, banc } = await jouer('run-neuf')
    const recherche = noyau.resumableOrchestrationForTask.mock.calls[0]!
    expect(recherche.slice(0, 2)).toEqual(['ajouter un module de durée', banc.fil])
    expect(recherche[4]).toBe(ROLES)
  })

  it('il remet au moteur l’acquis, la conversation, l’instantané du départ et le dossier du fil', async () => {
    const { noyau, banc, moteur } = await jouer('run-neuf')
    expect(moteur[6]).toEqual(ACQUIS.phaseOutputs)
    expect(moteur[7]).toBe(banc.fil)
    expect(moteur[12]).toMatchObject({ runId: ACQUIS.runId })
    expect(moteur[14]).toBe(ROLES)
    // Transmis tel quel, jamais recapturé.
    expect(noyau.captureOrchestrationRuntime).toHaveBeenCalledTimes(1)
    expect(moteur[17]).toMatchObject({ workspace: banc.dossier })
  })

  it('il OUBLIE l’acquis repris par un autre run, et garde celui réécrit sous la même identité', async () => {
    const autre = await jouer('run-neuf')
    expect(autre.noyau.forgetResumableOrchestration.mock.calls).toEqual([[ACQUIS.runId]])
    const meme = await jouer(ACQUIS.runId)
    expect(meme.noyau.forgetResumableOrchestration).not.toHaveBeenCalled()
  })
})
