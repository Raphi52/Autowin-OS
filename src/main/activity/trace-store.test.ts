import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  ecrituresCompteurSequence,
  installTraceEventSink,
  rebaseTraceSequence,
  TraceStore
} from './trace-store'
import type { TraceEventV1 } from './trace-event'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/** Tout ce que le magasin demande au disque : c'est ce coût qu'on borne, pas la vitesse du poste. */
const disque = vi.hoisted(() => ({ appels: 0, ecrits: 0, lus: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs')>()
  const comptees = Object.entries(reel)
    .filter(([nom, valeur]) => nom.endsWith('Sync') && typeof valeur === 'function')
    .map(([nom, valeur]) => [
      nom,
      (...args: unknown[]): unknown => {
        const rendu = (valeur as (...a: unknown[]) => unknown)(...args)
        disque.appels += 1
        if (nom === 'writeSync') disque.ecrits += Number(rendu)
        if (nom === 'readSync') disque.lus += Number(rendu)
        if (nom === 'readFileSync') disque.lus += (rendu as string | Buffer).length
        if (nom === 'writeFileSync' || nom === 'appendFileSync')
          disque.ecrits += String(args[1]).length
        return rendu
      }
    ])
  return { ...reel, ...Object.fromEntries(comptees) }
})

function event(id: string, sequence: number, content = id): TraceEventV1 {
  return {
    schema: 'autowin.trace/v1',
    id,
    conversationId: 'conv-1',
    turnId: 'turn-1',
    parentId: sequence ? `evt-${sequence - 1}` : undefined,
    timestamp: new Date(1_000 + sequence).toISOString(),
    sequence,
    type: 'message',
    status: 'completed',
    actor: { id: 'human', kind: 'human', label: 'Vous' },
    recipient: { id: 'autowin', kind: 'system', label: 'Autowin OS' },
    channel: 'user',
    payloads: [{ kind: 'user-message', content }],
    observation: { boundary: 'renderer', fidelity: 'exact' }
  }
}

describe('TraceStore append-only', () => {
  it('persiste et relit dans l’ordre après une nouvelle instance', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-'))
    new TraceStore(root).append(event('evt-0', 0)).append(event('evt-1', 1, 'x'.repeat(12_000)))

    const reloaded = new TraceStore(root).readConversation('conv-1')
    expect(reloaded.map((item) => item.id)).toEqual(['evt-0', 'evt-1'])
    expect(reloaded[1].payloads[0].content).toHaveLength(12_000)
    expect(
      readFileSync(join(root, 'conv-1.jsonl'), 'utf8').split('\n').filter(Boolean)
    ).toHaveLength(2)
  })

  it('notifie un sink optionnel après la persistance sans lui permettre de casser le journal', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-sink-'))
    const seen: string[] = []
    const removeSink = installTraceEventSink((item) => {
      seen.push(item.id)
      throw new Error('collecteur hors ligne')
    })

    try {
      expect(() => new TraceStore(root).append(event('evt-0', 0))).not.toThrow()
      expect(seen).toEqual(['evt-0'])
      expect(new TraceStore(root).readConversation('conv-1')).toHaveLength(1)
    } finally {
      removeSink()
    }
  })

  it('refuse un identifiant dupliqué sans modifier le journal', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-'))
    const store = new TraceStore(root).append(event('evt-0', 0))
    expect(() => store.append(event('evt-0', 0))).toThrow(/dupliqué/)
    expect(store.readConversation('conv-1')).toHaveLength(1)
  })

  it('refuse une sequence non monotone et un parent orphelin', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-integrity-'))
    const store = new TraceStore(root).append(event('evt-0', 0))
    expect(() => store.append({ ...event('evt-other', 0), parentId: undefined })).toThrow(
      /sequence non monotone/
    )
    expect(() => store.append({ ...event('evt-1', 1), parentId: 'absent' })).toThrow(
      /parent causal introuvable/
    )
    expect(store.readConversation('conv-1')).toHaveLength(1)
  })

  it('exporte, importe et supprime explicitement une conversation', () => {
    const source = mkdtempSync(join(tmpdir(), 'autowin-trace-source-'))
    const target = mkdtempSync(join(tmpdir(), 'autowin-trace-target-'))
    const exported = new TraceStore(source).append(event('evt-0', 0)).exportConversation('conv-1')
    const imported = new TraceStore(target)
    imported.importConversation(exported)
    expect(imported.readConversation('conv-1')).toEqual([event('evt-0', 0)])
    expect(imported.deleteConversation('conv-1')).toBe(true)
    expect(imported.readConversation('conv-1')).toEqual([])
  })

  it('ignore une dernière ligne incomplète après crash mais pas un événement invalide', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-'))
    const store = new TraceStore(root).append(event('evt-0', 0))
    appendFileSync(join(root, 'conv-1.jsonl'), '{"schema":"autowin.trace/v1"', 'utf8')
    expect(store.readConversation('conv-1')).toEqual([event('evt-0', 0)])
  })
  it('signale une corruption au milieu du journal au lieu de supprimer une etape', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-corrupt-'))
    const path = join(root, 'conv-1.jsonl')
    appendFileSync(
      path,
      `${JSON.stringify(event('evt-0', 0))}\n{invalide}\n${JSON.stringify(event('evt-1', 1))}\n`,
      'utf8'
    )
    expect(() => new TraceStore(root).readConversation('conv-1')).toThrow(/trace corrompue ligne 2/)
  })
  it('offre aux vues derivees une lecture partielle sans affaiblir la lecture canonique', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-derived-'))
    const path = join(root, 'conv-1.jsonl')
    appendFileSync(
      path,
      `${JSON.stringify(event('evt-0', 0))}\n${JSON.stringify({ schema: 'autowin.trace/v1' })}\n${JSON.stringify(event('evt-1', 1))}\n`,
      'utf8'
    )
    const store = new TraceStore(root)

    expect(() => store.readConversation('conv-1')).toThrow(/trace corrompue ligne 2/)
    expect(store.readConversationBestEffort('conv-1').map((item) => item.id)).toEqual([
      'evt-0',
      'evt-1'
    ])
  })
  it('absorbe 1 000 evenements sans bloquer une interaction', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-volume-'))
    const store = new TraceStore(root)
    const ecrireLot = (depuis: number, jusqua: number): typeof disque & { appelsMax: number } => {
      const depart = { ...disque }
      let appelsMax = 0
      for (let index = depuis; index < jusqua; index += 1) {
        const avant = disque.appels
        store.append(event(`evt-${index}`, index, `payload-${index}`))
        appelsMax = Math.max(appelsMax, disque.appels - avant)
      }
      return {
        appels: disque.appels - depart.appels,
        ecrits: disque.ecrits - depart.ecrits,
        lus: disque.lus - depart.lus,
        appelsMax
      }
    }
    const relire = (): { evenements: TraceEventV1[]; lus: number; analyses: number } => {
      const analyse = vi.spyOn(JSON, 'parse')
      try {
        const lusAvant = disque.lus
        const evenements = new TraceStore(root).readConversation('conv-1')
        return { evenements, lus: disque.lus - lusAvant, analyses: analyse.mock.calls.length }
      } finally {
        analyse.mockRestore()
      }
    }

    const lotA = ecrireLot(0, 1_000)
    const lectureA = relire()
    const lotB = ecrireLot(1_000, 2_000)
    const lectureB = relire()

    expect(lectureA.evenements).toHaveLength(1_000)
    expect(lectureA.evenements[999].payloads[0].content).toBe('payload-999')
    expect(lectureB.evenements).toHaveLength(2_000)
    /*
     * Des comptes, pas des durées : le rapport de deux durées tombait encore quand le poste ralentissait
     * entre les deux moitiés.
     * 1. Un ajout coûte autant au 2 000e évènement qu'au premier : relire ou réécrire le fichier à
     *    chaque ajout ferait exploser les octets du second lot.
     * 2. Relire deux fois plus d'évènements lit et analyse deux fois plus, jamais quatre.
     */
    expect(lotB.appels).toBeLessThanOrEqual(lotA.appels * 1.1)
    expect(lotB.ecrits).toBeLessThanOrEqual(lotA.ecrits * 1.1)
    expect(lotB.lus).toBeLessThanOrEqual(lotA.ecrits * 0.1)
    expect(Math.max(lotA.appelsMax, lotB.appelsMax)).toBeLessThanOrEqual(20)
    expect(lectureB.lus).toBeLessThanOrEqual(lectureA.lus * 2.2)
    expect(lectureB.analyses).toBeLessThanOrEqual(lectureA.analyses * 2.2)
  })

  it('conserve un payload exact de 10 Mo', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-large-'))
    const payload = 'x'.repeat(10 * 1024 * 1024)
    const store = new TraceStore(root).append(event('evt-0', 0, payload))

    expect(store.readConversation('conv-1')[0].payloads[0].content).toBe(payload)
  })
  it('reprend la prochaine sequence apres reouverture', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-next-'))
    new TraceStore(root).append({ ...event('evt-0', 7), parentId: undefined })
    expect(new TraceStore(root).nextSequence('conv-1')).toBe(8)
  })

  it('rebase un producteur reste en attente pendant qu un run imbrique avance la trace', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-rebase-'))
    const chatWriter = new TraceStore(root)
    const runWriter = new TraceStore(root)

    chatWriter.append(event('evt-0', 0))
    let chatSequence = 1
    runWriter.append(event('evt-1', 1)).append(event('evt-2', 2))

    chatSequence = rebaseTraceSequence(chatWriter, 'conv-1', chatSequence)

    expect(chatSequence).toBe(3)
    expect(() =>
      chatWriter.append({ ...event('evt-3', chatSequence), parentId: 'evt-0' })
    ).not.toThrow()
  })

  it('reserve atomiquement des sequences distinctes entre deux stores deja chauds', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-reservation-'))
    const first = new TraceStore(root)
    const second = new TraceStore(root)
    first.append(event('evt-0', 0))

    const firstSequence = first.nextSequence('conv-1')
    const secondSequence = second.nextSequence('conv-1')
    expect([firstSequence, secondSequence]).toEqual([1, 2])

    first.append({ ...event('evt-1', firstSequence), parentId: 'evt-0' })
    second.append({ ...event('evt-2', secondSequence), parentId: 'evt-1' })
    expect(second.readConversation('conv-1').map(({ sequence }) => sequence)).toEqual([0, 1, 2])
  })

  it('reserve des sequences distinctes entre deux processus separes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-process-reservation-'))
    const barrier = join(root, 'start')
    new TraceStore(root).append(event('evt-0', 0))
    // CommonJS, comme le depot (pas de "type": "module") : avec tsx 4.23 sous Node 20.20, un
    // `import { TraceStore }` en mode module ne voit plus que `default` (constate le 2026-10-11,
    // Meme sur un fichier de deux lignes) et le processus enfant mourait avant de reserver.
    const script = [
      "const { TraceStore } = require('./src/main/activity/trace-store.ts')",
      "const { existsSync } = require('node:fs')",
      "const { setTimeout: delay } = require('node:timers/promises');",
      '(async () => {',
      '  while (!existsSync(process.argv[2])) await delay(2)',
      "  process.stdout.write(String(new TraceStore(process.argv[1]).nextSequence('conv-1')))",
      '})()'
    ].join('\n')
    const reserve = (): Promise<number> =>
      new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', '--input-type=commonjs', '--eval', script, root, barrier],
          { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
        )
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (chunk) => (stdout += String(chunk)))
        child.stderr.on('data', (chunk) => (stderr += String(chunk)))
        child.on('error', reject)
        child.on('close', (code) =>
          code === 0 ? resolve(Number(stdout)) : reject(new Error(stderr || `child exit ${code}`))
        )
      })

    const first = reserve()
    const second = reserve()
    writeFileSync(barrier, 'go', 'utf8')
    const obtenues = (await Promise.all([first, second])).sort((a, b) => a - b)
    /*
     * Ce test assertait [1, 2] : il exigeait des numeros CONTIGUS. La contiguite n'a jamais ete
     * l'invariant — c'etait un effet de bord d'une ecriture disque par evenement, la cause meme des
     * 198 s de gel. L'intention reelle du test, elle, est intacte et reste verifiee ici : deux
     * processus ne se partagent JAMAIS un numero, et chacun repart apres ce que l'autre a reserve.
     */
    expect(obtenues[0]).toBeGreaterThanOrEqual(1)
    expect(obtenues[1]).toBeGreaterThan(obtenues[0])
  })

  /*
   * GARDE DE COUT DE RELECTURE (gels du 2026-09-01).
   *
   * `readConversation` relisait et reparsait le fichier ENTIER a chaque appel, sur le thread main.
   * Sur `conv-54.jsonl` (5,6 Mo), un appel coute 25 a 128 ms (mesure). Ce test borne ce COUT ; il ne
   * pretend pas que la repetition explique a elle seule les gels de 1,4 s -> 4,4 s de gels.jsonl —
   * la frequence d'appel par tour n'est pas instrumentee, et les pics de 25 a 44 s ont une autre
   * cause deja documentee ici (verrou de sequence orphelin, plus haut dans ce fichier).
   *
   * Entree qui ferait echouer ce test si la correction etait fausse : l'append EXTERNE de
   * `evt-200` ci-dessous. Un cache qui se contenterait de memoriser le premier resultat passerait
   * la borne d'octets mais RATERAIT cet evenement — l'assertion sur les identifiants apres append
   * externe est la sonde de ce faux vert.
   */
  it('ne reparse pas tout le journal a chaque relecture et voit quand meme un append externe', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-read-cache-'))
    const writer = new TraceStore(root)
    for (let index = 0; index < 200; index += 1) writer.append(event(`evt-${index}`, index))

    const reader = new TraceStore(root)
    expect(reader.readConversation('conv-1')).toHaveLength(200)
    const warmupBytes = reader.readScanBytes
    expect(warmupBytes).toBeGreaterThan(10_000)

    for (let tour = 0; tour < 10; tour += 1)
      expect(reader.readConversation('conv-1')).toHaveLength(200)
    expect(reader.readScanBytes).toBe(warmupBytes)

    appendFileSync(
      join(root, 'conv-1.jsonl'),
      `${JSON.stringify(event('evt-200', 200))}
`
    )
    const apres = reader.readConversation('conv-1')
    expect(apres.at(-1)?.id).toBe('evt-200')
    expect(apres).toHaveLength(201)
    expect(reader.readScanBytes - warmupBytes).toBeLessThan(2_000)
  })

  it('garde la lecture des vues derivees incrementale sans avaler un append externe', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-read-cache-vue-'))
    const writer = new TraceStore(root)
    for (let index = 0; index < 200; index += 1) writer.append(event(`evt-${index}`, index))

    const reader = new TraceStore(root)
    expect(reader.readConversationBestEffort('conv-1')).toHaveLength(200)
    const warmupBytes = reader.readScanBytes
    expect(reader.readConversationBestEffort('conv-1')).toHaveLength(200)
    expect(reader.readScanBytes).toBe(warmupBytes)

    appendFileSync(
      join(root, 'conv-1.jsonl'),
      `${JSON.stringify(event('evt-200', 200))}
`
    )
    expect(reader.readConversationBestEffort('conv-1').at(-1)?.id).toBe('evt-200')
    expect(reader.readScanBytes - warmupBytes).toBeLessThan(2_000)
  })

  it('signale encore la corruption a sa ligne absolue apres une relecture en cache', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-read-cache-corrupt-'))
    const path = join(root, 'conv-1.jsonl')
    const store = new TraceStore(root)
    store.append(event('evt-0', 0))
    expect(store.readConversation('conv-1')).toHaveLength(1)

    appendFileSync(
      path,
      `{invalide}
${JSON.stringify(event('evt-1', 1))}
`,
      'utf8'
    )
    expect(() => store.readConversation('conv-1')).toThrow(/trace corrompue ligne 2/)
    expect(store.readConversationBestEffort('conv-1').map((item) => item.id)).toEqual([
      'evt-0',
      'evt-1'
    ])
  })

  it('ne sert pas un cache perime quand le journal est reecrit plus court', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-read-cache-tronque-'))
    const path = join(root, 'conv-1.jsonl')
    const store = new TraceStore(root)
    store.append(event('evt-0', 0)).append(event('evt-1', 1))
    expect(store.readConversation('conv-1')).toHaveLength(2)

    writeFileSync(
      path,
      `${JSON.stringify(event('evt-9', 9))}
`,
      'utf8'
    )
    expect(store.readConversation('conv-1').map((item) => item.id)).toEqual(['evt-9'])
  })

  it('ne relit pas tout le journal apres warmup et ne scanne que l append externe', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-sequence-cache-'))
    const writer = new TraceStore(root)
    for (let index = 0; index < 200; index += 1) writer.append(event(`evt-${index}`, index))

    const reader = new TraceStore(root)
    expect(reader.nextSequence('conv-1')).toBe(200)
    const warmupBytes = reader.sequenceScanBytes
    expect(warmupBytes).toBeGreaterThan(10_000)

    expect(reader.nextSequence('conv-1')).toBe(201)
    expect(reader.sequenceScanBytes).toBe(warmupBytes)

    appendFileSync(join(root, 'conv-1.jsonl'), `${JSON.stringify(event('evt-200', 200))}\n`)
    expect(reader.nextSequence('conv-1')).toBe(202)
    expect(reader.sequenceScanBytes - warmupBytes).toBeLessThan(2_000)
  })
})

/*
 * NON-REGRESSION DU GEL DU 2026-08-31.
 *
 * `reserveSequence` attend le verrou par `Atomics.wait` SUR LE THREAD APPELANT — le main. Un `.lock`
 * orphelin (processus tue pendant un run) n'etait reclame qu'apres STALE_SEQUENCE_LOCK_MS = 30 000 ms :
 * chaque ecriture de trace attendait alors les 2 000 ms de son budget puis JETAIT
 * « allocation de sequence verrouillee trop longtemps », fenetre gelee pendant tout ce temps —
 * signature des sept gels de 25 a 44 s du journal. Le cadavre est desormais reclame au bout d'un
 * budget d'acquisition : l'ecriture aboutit au lieu d'echouer, et l'attente est bornee.
 */
describe('verrou de sequence orphelin', () => {
  it('reclame un .lock abandonne et ecrit, au lieu de geler puis jeter', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-verrou-orphelin-'))
    writeFileSync(join(root, '.conv-1.sequence.lock'), '', 'utf8')
    const store = new TraceStore(root)
    store.append(event('evt-0', 0))
    // L'attente DEMANDÉE par le magasin, pas la durée constatée : le poste chargé allonge la seconde.
    const attente = vi.spyOn(Atomics, 'wait')
    try {
      expect(store.nextSequence('conv-1')).toBe(1)
      const demandee = attente.mock.calls.reduce((total, appel) => total + Number(appel[3]), 0)
      expect(demandee).toBeLessThan(1_500)
    } finally {
      attente.mockRestore()
    }
  })
})

/*
 * NON-REGRESSION DE LA FUITE DE DESCRIPTEURS.
 *
 * `append` gardait un descripteur ouvert PAR conversation, sans borne et sans jamais le refermer
 * hors `deleteConversation`. Sur l'installation de l'utilisateur, le dossier d'activite compte
 * 1 472 conversations : une session longue accumulait autant de handles, jusqu'au EMFILE. Le cache
 * est desormais borne ; ecrire dans beaucoup de conversations puis revenir sur la premiere doit
 * rester correct — le descripteur referme se rouvre tout seul.
 */
describe('descripteurs de trace bornes', () => {
  it('ecrit dans 200 conversations puis revient sur la premiere sans rien perdre', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-descripteurs-'))
    const store = new TraceStore(root)
    for (let i = 0; i < 200; i += 1)
      store.append({ ...event(`evt-a-${i}`, 0), conversationId: `conv-${i}`, parentId: undefined })
    store.append({ ...event('evt-b-0', 1), conversationId: 'conv-0', parentId: 'evt-a-0' })
    expect(store.readConversation('conv-0').map((e) => e.id)).toEqual(['evt-a-0', 'evt-b-0'])
    expect(store.readConversation('conv-199').map((e) => e.id)).toEqual(['evt-a-199'])
    // La BORNE elle-meme : sans elle, 200 descripteurs restaient ouverts.
    expect(
      (store as unknown as { descriptors: Map<string, number> }).descriptors.size
    ).toBeLessThanOrEqual(32)
  })
})

/*
 * BORNE DU CACHE DE RELECTURE + ISOLATION DES EVENEMENTS (suite des gels du 2026-09-01).
 *
 * La relecture incrementale garde les evenements deja parses par conversation. Deux defauts
 * connus de ce genre de cache, tous deux deja payes dans ce fichier :
 *  1) non borne -> il grandit avec le nombre de conversations (1 472 sur l'installation de
 *     l'utilisateur, meme cause que l'EMFILE des descripteurs plus haut) ;
 *  2) partage -> `[...events]` copie la LISTE, pas les evenements : un appelant qui touche un
 *     evenement pollue toutes les lectures suivantes, y compris celles des autres appelants.
 *
 * Entrees qui feraient echouer ces tests si la correction etait fausse :
 *  - borne : la 200e conversation lue (`conv-199`) apres 200 lectures distinctes — un cache sans
 *    eviction garde 200 entrees et depasse la borne ; une eviction qui casserait la correction se
 *    verrait sur la relecture de `conv-0`, qui doit rendre ses 2 evenements sans les perdre ;
 *  - isolation : l'ecriture `events[0].payloads[0].content = 'pollue'` faite par l'appelant. Un
 *    cache qui rend ses propres objets laisse cette valeur revenir a la lecture suivante.
 */
describe('cache de relecture borne et non partage', () => {
  it('borne le cache de relecture a 32 conversations sans perdre la plus ancienne', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-read-borne-'))
    const store = new TraceStore(root)
    for (let i = 0; i < 200; i += 1)
      store.append({ ...event(`evt-a-${i}`, 0), conversationId: `conv-${i}`, parentId: undefined })
    store.append({ ...event('evt-b-0', 1), conversationId: 'conv-0', parentId: 'evt-a-0' })

    for (let i = 0; i < 200; i += 1) store.readConversation(`conv-${i}`)
    for (let i = 0; i < 200; i += 1) store.readConversationBestEffort(`conv-${i}`)

    const interne = store as unknown as {
      readCursorsStrict: Map<string, unknown>
      readCursorsVue: Map<string, unknown>
    }
    expect(interne.readCursorsStrict.size).toBeLessThanOrEqual(32)
    expect(interne.readCursorsVue.size).toBeLessThanOrEqual(32)
    // La correction doit rester correcte apres eviction : `conv-0` est sortie du cache.
    expect(store.readConversation('conv-0').map((e) => e.id)).toEqual(['evt-a-0', 'evt-b-0'])
    expect(store.readConversationBestEffort('conv-199').map((e) => e.id)).toEqual(['evt-a-199'])
  })

  it('ne laisse pas un appelant polluer les evenements gardes en cache', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-read-isolation-'))
    const store = new TraceStore(root)
    store.append(event('evt-0', 0)).append(event('evt-1', 1))
    expect(store.readConversation('conv-1')).toHaveLength(2)

    const premiers = store.readConversation('conv-1')
    expect(() => {
      premiers[0].payloads[0].content = 'pollue'
      ;(premiers[0] as { type: string }).type = 'tool-call'
    }).toThrow(TypeError)

    const seconds = store.readConversation('conv-1')
    expect(seconds[0].payloads[0].content).toBe('evt-0')
    expect(seconds[0].type).toBe('message')
    expect(store.readConversationBestEffort('conv-1')[0].payloads[0].content).toBe('evt-0')
  })
})

/*
 * GEL DU COMPTEUR DE SEQUENCE — 62 gels nommes « .conv-N.sequence », 198 s de fenetre figee.
 *
 * Chaque evenement trace prenait un verrou-fichier puis lisait ET reecrivait le compteur, en
 * synchrone sur le main. La correction reserve une PLAGE d'avance : le disque n'est retouche qu'une
 * fois par lot. Ces tests fixent les trois invariants que l'amortissement ne doit pas casser.
 */
describe('amortissement du compteur de sequence', () => {
  it('chute le nombre d’ecritures disque sur 300 allocations d’affilee', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-amorti-'))
    const store = new TraceStore(root)
    const depart = ecrituresCompteurSequence()
    const sequences: number[] = []
    for (let index = 0; index < 300; index += 1) {
      const suivante = store.nextSequence('conv-1')
      sequences.push(suivante)
      store.append({ ...event(`evt-${index}`, suivante), parentId: index ? `evt-${index - 1}` : undefined })
    }
    const ecritures = ecrituresCompteurSequence() - depart
    // (a) MONOTONIE stricte dans le processus.
    expect(sequences).toEqual(sequences.map((_, i) => i))
    // Le defaut ecrivait 300 fois : une par evenement.
    expect(ecritures).toBeLessThan(30)
    expect(ecritures).toBeGreaterThan(0)
  })

  it('ecrit la plage AVANT de la distribuer : le fichier reste une borne basse apres arret brutal', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-borne-'))
    const store = new TraceStore(root)
    const premiere = store.nextSequence('conv-1')
    const surDisque = Number.parseInt(readFileSync(join(root, '.conv-1.sequence'), 'utf8').trim(), 10)
    // (b) le disque porte deja la borne HAUTE de la plage reservee, pas le numero servi.
    expect(surDisque).toBeGreaterThanOrEqual(premiere)
    const servies = [premiere]
    for (let index = 0; index < 5; index += 1) servies.push(store.nextSequence('conv-1'))
    expect(Math.max(...servies)).toBeLessThanOrEqual(surDisque)
    // Un processus qui redemarre (aucune memoire de processus) repart APRES la plage deja reservee.
    const apresRedemarrage = new TraceStore(root).nextSequence('conv-1')
    expect(apresRedemarrage).toBeGreaterThan(Math.max(...servies))
  })

  it('conserve le verrou-fichier : un compteur laisse par un autre processus est respecte', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-interprocessus-'))
    // (c) une autre instance a pousse le compteur tres haut avant nous : on doit passer APRES.
    writeFileSync(join(root, '.conv-2.sequence'), '5000', 'utf8')
    expect(new TraceStore(root).nextSequence('conv-2')).toBeGreaterThan(5_000)
  })

  it('leve toujours sur une sequence non monotone', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-monotone-'))
    const store = new TraceStore(root)
    store.append(event('evt-0', 0)).append(event('evt-1', 1))
    expect(() => store.append({ ...event('evt-2', 1), parentId: 'evt-1' })).toThrow(
      /sequence non monotone/
    )
  })
})

/*
 * COUT DU COMPTEUR DE SEQUENCE (gels du 2026-09-12).
 *
 * 62 gels nommant un fichier `.conv-N.sequence`, 198 s cumulees, jusqu'a 3,5 s pour LIRE quelques
 * octets. Chaque evenement relisait ce compteur alors que le dernier a l'avoir ecrit etait, presque
 * toujours, CE store une ligne plus haut. Ce test borne le nombre de lectures REELLES ; le verrou
 * entre processus, lui, reste exerce par les deux tests de reservation ci-dessus.
 */
describe('compteur de sequence — lectures disque', () => {
  it('ne relit pas le compteur quand personne d’autre ne l’a touche', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-compteur-'))
    const store = new TraceStore(root)
    store.append(event('evt-0', 0))
    const depart = store.counterReads

    for (let i = 1; i <= 20; i += 1) {
      const sequence = store.nextSequence('conv-1')
      store.append({ ...event(`evt-${i}`, sequence), parentId: `evt-${i - 1}` })
    }

    expect(store.counterReads - depart).toBe(0)
    expect(store.readConversation('conv-1').map((e) => e.sequence)).toEqual(
      Array.from({ length: 21 }, (_, i) => i)
    )
  })

  /*
   * RETIRE A LA FUSION DU 2026-09-13 (branche autowin/recovery/run-315e68922bd7-1).
   * Ce test attendait une RELECTURE immediate du compteur des qu'un autre ecrivain l'avance. Il
   * decrit l'ancienne conception « une lecture par evenement ». La conception retenue dans le tronc
   * reserve une PLAGE d'avance, dont la borne HAUTE est ecrite sur disque AVANT d'etre distribuee :
   * un ecrivain concurrent qui respecte le verrou lit donc cette borne et passe apres. Le scenario
   * du test ecrase le fichier en ignorant le verrou, cas que la nouvelle conception ne promet pas.
   * L'invariant inter-processus reste couvert : « conserve le verrou-fichier » ci-dessus.
   */
})

/*
 * UN STORE SE REFERME (2026-10-11). `append` garde le descripteur d'ecriture ouvert, et
 * rien ne permettait de le relacher. Sous Windows, effacer un fichier encore ouvert le laisse « en
 * attente de suppression » : son dossier ne se vide plus, et `supprimerArbre` echoue en EPERM. C'est
 * ce qui rendait `commands.test.ts` et `e2e-chaine.test.ts` rouges a la suppression de leur dossier.
 * Entree qui ferait echouer ce test : un `fermer` qui oublie un descripteur du cache.
 */
describe('un store se referme', () => {
  it('relache ses descripteurs : le dossier s efface, et une ecriture suivante rouvre', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-trace-fermer-'))
    const store = new TraceStore(root)
    store.append(event('evt-0', 0))
    store.append({ ...event('evt-x', 0), conversationId: 'conv-2', parentId: undefined })
    store.fermer()
    expect(
      (store as unknown as { descriptors: Map<string, number> }).descriptors.size
    ).toBe(0)
    store.append(event('evt-1', 1))
    expect(store.readConversation('conv-1').map((e) => e.id)).toEqual(['evt-0', 'evt-1'])
    store.fermer()
    supprimerArbre(root)
    expect(existsSync(root)).toBe(false)
  })
})
