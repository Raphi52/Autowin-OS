import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

/** Le vrai disque, avec des pannes posées sur UN geste et UN chemin, et le relevé des fichiers ouverts. */
const disque = vi.hoisted(() => ({
  pannes: new Map<string, (chemin: string) => boolean>(),
  descripteurs: [] as Array<{ fd: number }>,
  poignees: [] as Array<{ fd: number }>
}))
const panne = (geste: string, motif: string, fois = Infinity): void => {
  let reste = fois
  disque.pannes.set(geste, (chemin) => chemin.includes(motif) && reste-- > 0)
}
const verifier = (geste: string, chemin: unknown): void => {
  if (disque.pannes.get(geste)?.(String(chemin)))
    throw Object.assign(new Error(`EIO: ${geste} ${String(chemin)}`), { code: 'EIO' })
}

vi.mock('node:fs', async (original) => {
  const reel = await original<typeof import('node:fs')>()
  const garde =
    (geste: 'readdirSync' | 'statSync') =>
    (...args: unknown[]) => {
      verifier(geste, args[0])
      return (reel[geste] as (...a: unknown[]) => unknown)(...args)
    }
  const remplace = {
    readdirSync: garde('readdirSync'),
    statSync: garde('statSync'),
    openSync: (...args: Parameters<typeof reel.openSync>) => {
      verifier('openSync', args[0])
      const fd = reel.openSync(...args)
      disque.descripteurs.push({ fd })
      return fd
    },
    closeSync: (fd: number) => {
      reel.closeSync(fd)
      const ouvert = disque.descripteurs.find((d) => d.fd === fd)
      if (ouvert) ouvert.fd = -1
    }
  }
  return { ...reel, ...remplace, default: { ...reel, ...remplace } }
})
vi.mock('node:fs/promises', async (original) => {
  const reel = await original<typeof import('node:fs/promises')>()
  const garde =
    (geste: 'readdir' | 'stat' | 'readFile' | 'appendFile') =>
    async (...args: unknown[]) => {
      verifier(geste, args[0])
      return (reel[geste] as (...a: unknown[]) => Promise<unknown>)(...args)
    }
  const remplace = {
    readdir: garde('readdir'),
    stat: garde('stat'),
    readFile: garde('readFile'),
    appendFile: garde('appendFile'),
    open: async (...args: Parameters<typeof reel.open>) => {
      verifier('open', args[0])
      const poignee = await reel.open(...args)
      disque.poignees.push(poignee)
      return poignee
    }
  }
  return { ...reel, ...remplace, default: { ...reel, ...remplace } }
})

const {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} = await import('node:fs')
const {
  appendTurnEvent,
  flushAllTurnJournals,
  flushTurnJournal,
  attendreEcrituresJournal,
  listConversationTurnIds,
  listUnfinishedTurns,
  listUnfinishedTurnsAsync,
  listUnfinishedTurnsPuisMenageAsync,
  pruneFinishedTurnJournals,
  readConversationTurnJournals,
  readTurnJournal,
  readTurnJournalByIdAsync,
  removeConversationTurnJournals,
  resumerGestesDesTours,
  turnJournalPath
} = await import('./turn-journal')

let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'journal-trous-'))
  disque.pannes.clear()
  disque.descripteurs.length = 0
  disque.poignees.length = 0
})
afterEach(async () => {
  disque.pannes.clear()
  flushAllTurnJournals()
  await attendreEcrituresJournal()
  rmSync(racine, { recursive: true, force: true })
})

const ligne = (kind: string, plus: object = {}): string => JSON.stringify({ kind, at: 1, ...plus })
function ecrire(conv: string, tour: string, lignes: string[], ageMs = 0): string {
  mkdirSync(join(racine, conv), { recursive: true })
  const chemin = join(racine, conv, `${tour}.jsonl`)
  writeFileSync(chemin, lignes.map((l) => `${l}\n`).join(''))
  if (ageMs) utimesSync(chemin, new Date(Date.now() - ageMs), new Date(Date.now() - ageMs))
  return chemin
}
/** Les deux inventaires, bloquant et non bloquant : même contrat. */
const INVENTAIRES = [
  ['bloquant', async (r: string) => listUnfinishedTurns(r)],
  ['non bloquant', (r: string) => listUnfinishedTurnsAsync(r)]
] as const
const noms = (tours: Array<{ conversationId: string; turnId: string; events: number }>): string[] =>
  tours.map((t) => `${t.conversationId}/${t.turnId}:${t.events}`).sort()
const GRAS = 'x'.repeat(9_000)

describe.each(INVENTAIRES)('inventaire %s des tours inachevés', (nom, inventaire) => {
  const synchrone = nom === 'bloquant'

  it('ne laisse aucun fichier ouvert derrière lui, tour fini ou en vol', async () => {
    ecrire('conv-a', 'fini', [ligne('delta'), ligne('done')])
    ecrire('conv-a', 'en-vol', [ligne('delta')])
    expect(noms(await inventaire(racine))).toEqual(['conv-a/en-vol:1'])
    // La fermeture se relève au geste (-1, comme une vraie poignée) : interroger le numéro après
    // coup lirait un autre fichier, le système le réattribuant aussitôt.
    const ouverts = synchrone ? disque.descripteurs : disque.poignees
    expect(ouverts.map((o) => o.fd)).toEqual([-1, -1])
  })

  it('un dossier illisible ou un fichier perdu à la racine n’emporte pas les autres tours', async () => {
    ecrire('conv-a', 't', [ligne('delta')])
    ecrire('conv-illisible', 't', [ligne('delta')])
    ecrire('conv-z', 't', [ligne('delta'), ligne('delta')])
    writeFileSync(join(racine, 'conv-fichier'), 'pas un dossier')
    writeFileSync(join(racine, 'conv-z', 'note.txt'), ligne('delta'))
    panne(synchrone ? 'readdirSync' : 'readdir', 'conv-illisible')
    expect(noms(await inventaire(racine))).toEqual(['conv-a/t:1', 'conv-z/t:2'])
  })

  it('une queue qu’on ne sait pas ouvrir fait relire le journal entier', async () => {
    ecrire('conv-a', 'en-vol', [ligne('delta')])
    ecrire('conv-a', 'fini', [ligne('done')])
    panne(synchrone ? 'openSync' : 'open', '.jsonl')
    expect(noms(await inventaire(racine))).toEqual(['conv-a/en-vol:1'])
  })

  it('une dernière ligne coupée ne fait conclure ni « fini » ni « en vol » : le début tranche', async () => {
    ecrire('conv-a', 'fini-avant', [ligne('done'), '{"kind":"del'])
    ecrire('conv-a', 'en-vol', [ligne('delta'), '{"kind":"done'])
    expect(noms(await inventaire(racine))).toEqual(['conv-a/en-vol:1'])
  })

  it('un journal long : la clôture se lit dans le dernier bloc, une ligne coupée en tête ne compte pas', async () => {
    ecrire('conv-a', 'long-fini', [ligne('delta', { text: GRAS }), ligne('done')])
    ecrire('conv-a', 'long-en-vol', [ligne('delta', { text: GRAS }), ligne('delta')])
    // Le bloc de queue commence au milieu de cette ligne, juste sur un morceau qui ressemble à une fin.
    const fausseFin = `{"kind":"delta","text":"${'y'.repeat(4_000)}"}`
    ecrire('conv-a', 'piege', [fausseFin, fausseFin, fausseFin])
    expect(noms(await inventaire(racine))).toEqual(['conv-a/long-en-vol:2', 'conv-a/piege:3'])
  })

  it('les plus récents d’abord, avec leur vraie date', async () => {
    const ancien = ecrire('conv-a', 'ancien', [ligne('delta')], 50_000)
    ecrire('conv-b', 'recent', [ligne('delta')], 10_000)
    const tours = await inventaire(racine)
    expect(tours.map((t) => t.turnId)).toEqual(['recent', 'ancien'])
    expect(tours[1].updatedAt).toBe(statSync(ancien).mtimeMs)
  })

  it('ne relit pas un journal fini et inchangé, relit celui qui a grandi', async () => {
    const chemin = ecrire('conv-a', 't', [ligne('done')], 60_000)
    const ouverts = (): number => (synchrone ? disque.descripteurs : disque.poignees).length
    await inventaire(racine)
    expect(ouverts()).toBe(1)
    await inventaire(racine)
    expect(ouverts()).toBe(1)
    writeFileSync(chemin, `${ligne('delta')}\n`)
    expect(noms(await inventaire(racine))).toEqual(['conv-a/t:1'])
  })

  it('un tour encore en mémoire est compté ; clos en mémoire, il ne l’est plus ; une autre racine l’ignore', async () => {
    const autre = mkdtempSync(join(tmpdir(), 'journal-autre-'))
    panne('appendFile', 'journal-')
    appendTurnEvent(racine, 'conv-a', 'neuf', { kind: 'delta' })
    appendTurnEvent(racine, 'conv-a', 'neuf', { kind: 'delta' })
    appendTurnEvent(racine, 'conv-a', 'clos', { kind: 'done' })
    expect(noms(await inventaire(racine))).toEqual(['conv-a/neuf:2'])
    expect(await inventaire(autre)).toEqual([])
    rmSync(autre, { recursive: true, force: true })
  })
})

it('non bloquant : un journal effacé pendant l’inventaire est sauté, les suivants restent', async () => {
  ecrire('conv-a', 'parti', [ligne('delta')])
  ecrire('conv-a', 'reste', [ligne('delta')])
  let lectures = 0
  disque.pannes.set('stat', (chemin) => chemin.includes('parti') && ++lectures > 1)
  expect(noms(await listUnfinishedTurnsAsync(racine))).toEqual(['conv-a/reste:1'])
})

describe('écriture', () => {
  it('une écriture refusée ne perd rien : relisible, puis posée une fois, dans l’ordre', async () => {
    panne('appendFile', racine, 1)
    appendTurnEvent(racine, 'conv-a', 't', { kind: 'error', error: 'un', at: 1 })
    await attendreEcrituresJournal()
    expect(readTurnJournal(racine, 'conv-a', 't').map((e) => e.error)).toEqual(['un'])
    expect(() => statSync(turnJournalPath(racine, 'conv-a', 't'))).toThrow()
    appendTurnEvent(racine, 'conv-a', 't', { kind: 'error', error: 'deux', at: 2 })
    await attendreEcrituresJournal()
    // Une seconde fois : la mémoire est rendue, rien n'est posé en double à l'arrêt de l'app.
    flushAllTurnJournals()
    const relu = readTurnJournal(racine, 'conv-a', 't').map((e) => e.error)
    expect(relu).toEqual(['un', 'deux'])
  })

  it('le lot part au 64e événement, pas avant', async () => {
    const chemin = turnJournalPath(racine, 'conv-a', 't')
    for (let i = 0; i < 63; i++) appendTurnEvent(racine, 'conv-a', 't', { kind: 'delta', at: i })
    await attendreEcrituresJournal()
    expect(() => statSync(chemin)).toThrow()
    appendTurnEvent(racine, 'conv-a', 't', { kind: 'delta', at: 63 })
    await attendreEcrituresJournal()
    expect(statSync(chemin).size).toBeGreaterThan(0)
    expect(readTurnJournal(racine, 'conv-a', 't').map((e) => e.at)).toEqual(
      Array.from({ length: 64 }, (_, i) => i)
    )
  })

  it('un événement isolé part après le délai', async () => {
    vi.useFakeTimers()
    try {
      appendTurnEvent(racine, 'conv-a', 't', { kind: 'delta', at: 1 })
      vi.advanceTimersByTime(249)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
    await attendreEcrituresJournal()
    expect(statSync(turnJournalPath(racine, 'conv-a', 't')).size).toBeGreaterThan(0)
  })

  it('vider un journal ne vide que lui, et recrée un dossier effacé entre-temps', () => {
    appendTurnEvent(racine, 'conv-a', 'un', { kind: 'delta' })
    appendTurnEvent(racine, 'conv-a', 'deux', { kind: 'delta' })
    flushTurnJournal(racine, 'conv-a', 'un')
    expect(readdirSync(join(racine, 'conv-a'))).toEqual(['un.jsonl'])
    rmSync(join(racine, 'conv-a'), { recursive: true })
    flushTurnJournal(racine, 'conv-a', 'deux')
    expect(readdirSync(join(racine, 'conv-a'))).toEqual(['deux.jsonl'])
    // Rien en attente : un second passage n'écrit rien.
    const taille = statSync(turnJournalPath(racine, 'conv-a', 'deux')).size
    flushTurnJournal(racine, 'conv-a', 'deux')
    expect(statSync(turnJournalPath(racine, 'conv-a', 'deux')).size).toBe(taille)
  })

  it('prélecture en panne : la clôture déjà sur le disque reste refusée', async () => {
    ecrire('conv-a', 't', [ligne('failed', { error: 'quota' })])
    panne('readFile', racine)
    appendTurnEvent(racine, 'conv-a', 't', { kind: 'delta', at: 1 })
    await attendreEcrituresJournal()
    expect(() =>
      appendTurnEvent(racine, 'conv-a', 't', { kind: 'failed', error: 'quota' })
    ).toThrow(/déjà écrite/)
  })

  it('une ligne coupée du journal ne gêne ni le refus du doublon ni une clôture différente', () => {
    ecrire('conv-a', 't', ['{"kind":"fai', ligne('delta'), ligne('failed', { error: 'quota' })])
    expect(() =>
      appendTurnEvent(racine, 'conv-a', 't', { kind: 'failed', error: 'quota' })
    ).toThrow(/déjà écrite/)
    appendTurnEvent(racine, 'conv-a', 't', { kind: 'failed', error: 'réseau' })
    expect(readTurnJournal(racine, 'conv-a', 't').map((e) => e.error)).toEqual([
      undefined,
      'quota',
      'réseau'
    ])
  })

  it('en service, un doublon est écarté sans lever ni laisser de ligne', () => {
    vi.stubEnv('VITEST', '')
    vi.stubEnv('NODE_ENV', 'production')
    try {
      ecrire('conv-a', 't', [ligne('done')])
      appendTurnEvent(racine, 'conv-a', 't', { kind: 'done' })
      expect(readTurnJournal(racine, 'conv-a', 't')).toHaveLength(1)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('relecture', () => {
  it('par identifiant, hors du fil : lignes coupées et valeurs sans type sautées, mémoire recollée', async () => {
    ecrire('conv-a', 't', [ligne('delta', { n: 1 }), '', '{"kind', '12', 'null', '{"kind":3}'])
    appendTurnEvent(racine, 'conv-a', 't', { kind: 'delta', n: 2 })
    expect((await readTurnJournalByIdAsync(racine, 'conv-a', 't')).map((e) => e.n)).toEqual([1, 2])
    expect(await readTurnJournalByIdAsync(racine, 'conv-a', 'absent')).toEqual([])
  })

  it('les derniers tours, du plus ancien au plus récent, trois par défaut', () => {
    for (const n of [1, 2, 3, 4]) ecrire('conv-a', `t${n}`, [ligne('delta', { n })], (10 - n) * 1e4)
    writeFileSync(join(racine, 'conv-a', 'note.txt'), '')
    expect(listConversationTurnIds(racine, 'conv-a')).toEqual(['t1', 't2', 't3', 't4'])
    const tours = (max?: number): string[] =>
      readConversationTurnJournals(racine, 'conv-a', max).map((t) => t.turnId)
    expect(tours()).toEqual(['t2', 't3', 't4'])
    expect(tours(1)).toEqual(['t4'])
    expect(readConversationTurnJournals(racine, 'conv-a', 1)[0].events[0].n).toBe(4)
  })

  it('conversation absente ou illisible : aucune liste, aucune erreur', () => {
    expect(listConversationTurnIds(racine, 'conv-absente')).toEqual([])
    ecrire('conv-a', 't', [ligne('delta')])
    panne('readdirSync', 'conv-a')
    expect(listConversationTurnIds(racine, 'conv-a')).toEqual([])
  })

  it('gestes : un journal illisible est sauté, les autres tours gardent les leurs', async () => {
    const geste = ligne('command', { name: 'Edit', ok: true, args: { file_path: 'a.ts' } })
    ecrire('conv-a', 'casse', [geste])
    ecrire('conv-a', 'sain', [geste])
    const tous = await resumerGestesDesTours(racine, 'conv-a')
    disque.pannes.set('stat', (chemin) => chemin.includes('casse'))
    const partiel = await resumerGestesDesTours(racine, 'conv-a')
    expect(partiel).not.toHaveProperty('casse')
    expect(partiel.sain).toEqual(tous.sain)
  })
})

describe('ménage', () => {
  const FINI = [ligne('done')]
  const restants = (conv: string): string[] => readdirSync(join(racine, conv)).sort()

  it('l’âge limite se garde, un de plus part', () => {
    const chemin = ecrire('conv-a', 't', FINI, 100_000)
    const date = statSync(chemin).mtimeMs
    expect(pruneFinishedTurnJournals(racine, 1_000, date + 1_000)).toBe(0)
    expect(pruneFinishedTurnJournals(racine, 1_000, date + 1_001)).toBe(1)
  })

  it('le nombre demandé, pas un de plus ; la passe suivante finit', () => {
    for (const n of [1, 2, 3]) ecrire('conv-a', `t${n}`, FINI, 1e6)
    expect(pruneFinishedTurnJournals(racine, 0, Date.now(), { maxSuppressions: 2 })).toBe(2)
    expect(restants('conv-a')).toEqual(['t3.jsonl'])
    expect(pruneFinishedTurnJournals(racine, 0, Date.now(), { maxSuppressions: 2 })).toBe(1)
  })

  it('temps épuisé : la passe s’arrête avant de toucher au disque', () => {
    ecrire('conv-a', 't', FINI, 1e6)
    expect(pruneFinishedTurnJournals(racine, 0, Date.now(), { budgetMs: -1 })).toBe(0)
    expect(restants('conv-a')).toEqual(['t.jsonl'])
  })

  it('un dossier, puis un fichier qu’on ne sait pas dater, n’arrêtent pas le ménage', () => {
    for (const c of ['conv-a', 'conv-b', 'conv-c']) ecrire(c, 't', FINI, 1e6)
    ecrire('conv-c', 'illisible', FINI, 1e6)
    writeFileSync(join(racine, 'conv-c', 'note.txt'), '')
    disque.pannes.set(
      'statSync',
      (chemin) => chemin.endsWith('conv-b') || chemin.includes('illisible')
    )
    expect(pruneFinishedTurnJournals(racine, 0)).toBe(2)
    disque.pannes.clear()
    expect(restants('conv-b')).toEqual(['t.jsonl'])
    expect(restants('conv-c')).toEqual(['illisible.jsonl', 'note.txt'])
  })

  it.each([
    [
      'purgé',
      (chemin: string) => {
        utimesSync(chemin, new Date(1), new Date(1))
        pruneFinishedTurnJournals(racine, 0)
      }
    ],
    ['effacé avec sa conversation', () => removeConversationTurnJournals(racine, 'conv-a')]
  ])(
    'un journal %s repart de zéro : la même clôture y est de nouveau permise',
    async (_c, effacer) => {
      const clore = (): void => appendTurnEvent(racine, 'conv-a', 't', { kind: 'done' })
      appendTurnEvent(racine, 'conv-a', 't', { kind: 'delta' })
      await attendreEcrituresJournal()
      clore()
      await attendreEcrituresJournal()
      expect(clore).toThrow(/déjà écrite/)
      effacer(turnJournalPath(racine, 'conv-a', 't'))
      clore()
      expect(readTurnJournal(racine, 'conv-a', 't').map((e) => e.kind)).toEqual(['done'])
    }
  )
})

describe('inventaire des tours à l’ouverture (sans bloquer)', () => {
  it('rend la liste d’abord, et le ménage passe ensuite, une fois', async () => {
    appendTurnEvent(racine, 'conv-a', 'en-vol', { kind: 'delta', text: 'x' })
    const taches: Array<() => void> = []
    let menages = 0
    const liste = await listUnfinishedTurnsPuisMenageAsync(racine, {
      menage: () => void (menages += 1),
      planifier: (tache) => void taches.push(tache)
    })
    expect(liste.map((t) => t.turnId)).toEqual(['en-vol'])
    expect(menages).toBe(0)
    taches.forEach((tache) => tache())
    expect(menages).toBe(1)
  })
})
