import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RetenueDesDeparts } from '../chat/retenue-des-departs'
import {
  armerRelanceAutoMoteur,
  changementSansEffetSurLeMoteur,
  empreinteDuCodeCompile,
  relanceAutoMoteurPermise,
  resumerErreurDeCompilation,
  type ReglagesRelanceMoteur,
  type ResultatCompilation
} from './relance-auto-moteur'

/**
 * Relance automatique du moteur en dev : « l'app recompile le moteur et ne se relance
 * que quand aucun agent ne tourne ». Chaque test vise une façon de relancer À TORT (agent coupé,
 * code cassé, modification sans effet) ou de NE PAS relancer alors qu'il le fallait.
 */

const REGLAGES: ReglagesRelanceMoteur = {
  attenteApresModificationMs: 100,
  intervalleVerificationMs: 50,
  reposMinimalMs: 200,
  preavisMs: 300,
  attenteInterfaceMaxMs: 1_000
}

function harnais(
  options: {
    initiale?: ResultatCompilation
    modifieesAvant?: boolean
    preparerInterface?: () => Promise<string>
  } = {}
) {
  let surChangement: (chemin: string) => void = () => {}
  const etat = {
    prochaine: options.initiale ?? ({ ok: true, empreinte: 'A' } as ResultatCompilation),
    repos: true,
    annonces: [] as string[],
    relances: [] as string[],
    surveillanceCoupee: false
  }
  const compiler = vi.fn(async (): Promise<ResultatCompilation> => etat.prochaine)
  const armee = armerRelanceAutoMoteur(
    {
      surveiller: (cb) => {
        surChangement = cb
        return () => {
          etat.surveillanceCoupee = true
        }
      },
      compiler,
      auRepos: () => etat.repos,
      annoncer: (texte) => etat.annonces.push(texte),
      relancer: (cause) => etat.relances.push(cause),
      sourcesModifieesDepuisLeDemarrage: async () => options.modifieesAvant ?? false,
      preparerInterface: options.preparerInterface
    },
    REGLAGES
  )
  return {
    etat,
    compiler,
    armee,
    modifier: (chemin = 'src/main/x.ts') => surChangement(chemin)
  }
}

describe('relance automatique du moteur', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('moteur modifié + aucun agent : préavis, puis relance — une seule fois', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.armee.etat().empreinteChargee).toBe('A')

    h.etat.prochaine = { ok: true, empreinte: 'B' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(100 + 200 + 50)
    expect(h.etat.annonces.at(-1)).toMatch(/^Moteur modifié : Autowin redémarre dans/)
    expect(h.etat.relances).toEqual([])

    await vi.advanceTimersByTimeAsync(400)
    expect(h.etat.relances).toHaveLength(1)
    expect(h.etat.relances[0]).toMatch(/aucun agent/)
    expect(h.etat.surveillanceCoupee).toBe(true)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('une modification qui ne change pas le code compilé (commentaire) ne relance rien', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.modifier()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.compiler).toHaveBeenCalledTimes(2)
    expect(h.etat.annonces).toEqual([])
    expect(h.etat.relances).toEqual([])
  })

  it('l’attente d’un repos garde sa première date, et s’efface si le code revient à celui chargé', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.armee.etat().attendDepuis).toBeNull()
    h.etat.repos = false
    h.etat.prochaine = { ok: true, empreinte: 'B' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(150)
    const debut = h.armee.etat().attendDepuis
    expect(debut).toBeTypeOf('number')
    h.etat.prochaine = { ok: true, empreinte: 'C' }
    await vi.advanceTimersByTimeAsync(5_000)
    h.modifier()
    await vi.advanceTimersByTimeAsync(150)
    expect(h.armee.etat().attendDepuis).toBe(debut)
    h.etat.prochaine = { ok: true, empreinte: 'A' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(150)
    expect(h.armee.etat().attendDepuis).toBeNull()
  })

  it('un moteur qui ne compile pas ne relance JAMAIS, et le motif est dit une fois', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.etat.prochaine = {
      ok: false,
      erreur: 'vite v7\nERROR: Expected ";" but found "}"\n  at src/main/x.ts:3:1'
    }
    h.modifier()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.etat.relances).toEqual([])
    expect(h.etat.annonces).toEqual([
      'Le moteur modifié ne compile pas : Autowin ne redémarre pas. ERROR: Expected ";" but found "}"'
    ])
    h.modifier()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.etat.annonces).toHaveLength(1)
  })

  it('une casse APRÈS un changement valide annule la relance qui attendait', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.etat.repos = false
    h.etat.prochaine = { ok: true, empreinte: 'B' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(150)
    expect(h.armee.etat().relanceEnAttente).toBe(true)

    h.etat.prochaine = { ok: false, erreur: 'error TS: cannot find module' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(150)
    h.etat.repos = true
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.armee.etat().relanceEnAttente).toBe(false)
    expect(h.etat.relances).toEqual([])
  })

  it('tant qu’un agent tourne, aucune relance ; elle part au repos suivant', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.etat.repos = false
    h.etat.prochaine = { ok: true, empreinte: 'B' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.etat.annonces).toEqual([])
    expect(h.etat.relances).toEqual([])

    h.etat.repos = true
    await vi.advanceTimersByTimeAsync(600)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('un agent qui démarre pendant le préavis reporte la relance, et le dit', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.etat.prochaine = { ok: true, empreinte: 'B' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(100 + 250)
    expect(h.armee.etat().preavisEnCours).toBe(true)

    h.etat.repos = false
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.etat.relances).toEqual([])
    expect(h.etat.annonces.at(-1)).toMatch(/^Redémarrage reporté/)

    h.etat.repos = true
    await vi.advanceTimersByTimeAsync(600)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('un fichier de test modifié ne déclenche aucune compilation', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.modifier('src/main/x.test.ts')
    h.modifier('src/main/__tests__/y.ts')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.compiler).toHaveBeenCalledTimes(1)
  })

  it('une rafale de modifications donne UNE compilation', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 10; i++) {
      h.modifier(`src/main/f${i}.ts`)
      await vi.advanceTimersByTimeAsync(50)
    }
    await vi.advanceTimersByTimeAsync(150)
    expect(h.compiler).toHaveBeenCalledTimes(2)
  })

  it('sources modifiées avant la surveillance : la mesure ne décrit pas le moteur chargé, on relance', async () => {
    const h = harnais({ modifieesAvant: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.armee.etat().empreinteChargee).toBeNull()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('une modification PENDANT la mesure initiale n’est pas perdue', async () => {
    let libererMesure: (r: ResultatCompilation) => void = () => {}
    let surChangement: (c: string) => void = () => {}
    const relances: string[] = []
    let appels = 0
    armerRelanceAutoMoteur(
      {
        surveiller: (cb) => {
          surChangement = cb
          return () => {}
        },
        compiler: () => {
          appels++
          if (appels === 1) return new Promise((r) => (libererMesure = r))
          return Promise.resolve({ ok: true, empreinte: 'B' })
        },
        auRepos: () => true,
        annoncer: () => {},
        relancer: (c) => relances.push(c)
      },
      REGLAGES
    )
    surChangement('src/main/x.ts')
    libererMesure({ ok: true, empreinte: 'B' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(relances).toHaveLength(1)
  })

  /**
   * Sous Windows, une simple LECTURE d'un fichier (compilation de la mesure, grep d'un agent)
   * remet à jour sa date d'accès, que la surveillance signale comme un changement. Prise pour une
   * modification pendant la mesure, elle relançait l'app sur le même code (2026-12-02 19:02 :
   * moteur ac911da6cc10 avant et après, la page de la vue UI générative perdue).
   */
  function mesureLente(sourcesPlusRecentes: boolean) {
    let libererMesure: (r: ResultatCompilation) => void = () => {}
    let surChangement: (c: string) => void = () => {}
    const relances: string[] = []
    let appels = 0
    const armee = armerRelanceAutoMoteur(
      {
        surveiller: (cb) => {
          surChangement = cb
          return () => {}
        },
        compiler: () => {
          appels++
          if (appels === 1) return new Promise((r) => (libererMesure = r))
          return Promise.resolve({ ok: true, empreinte: 'B' })
        },
        auRepos: () => true,
        annoncer: () => {},
        relancer: (c) => relances.push(c),
        sourcesModifieesDepuisLeDemarrage: async () => sourcesPlusRecentes
      },
      REGLAGES
    )
    return {
      armee,
      relances,
      signal: () => surChangement('src/main/x.ts'),
      libererMesure: (r: ResultatCompilation) => libererMesure(r)
    }
  }

  it('un signal pendant la mesure SANS source plus récente que le démarrage (lecture) ne relance pas', async () => {
    const m = mesureLente(false)
    m.signal()
    // Le signal compile avant la fin de la mesure : sa décision attend l'empreinte du moteur chargé.
    await vi.advanceTimersByTimeAsync(150)
    m.libererMesure({ ok: true, empreinte: 'B' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(m.armee.etat().empreinteChargee).toBe('B')
    expect(m.relances).toEqual([])
  })

  it('un signal pendant la mesure AVEC une source plus récente que le démarrage relance', async () => {
    const m = mesureLente(true)
    m.signal()
    await vi.advanceTimersByTimeAsync(150)
    m.libererMesure({ ok: true, empreinte: 'B' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(m.armee.etat().empreinteChargee).toBeNull()
    expect(m.relances).toHaveLength(1)
  })
})

/**
 * Conv-304 (2026-10-17, tour 48eb0f5b-a0df-4028-876a-557d9c7e88eb) : l'agent devait redémarrer
 * pendant qu'un fil tournait. Son seul outil coupait : il a posé un `ask` (« attends, je
 * relancerai moi-même » / « redémarre et coupe conv-303 »). L'utilisateur : « j'ai un système pour
 * mettre le redémarrage en queue, tu aurais dû l'utiliser ». La demande entre dans CETTE file.
 */
describe('redémarrage demandé, mis en file', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('attend que plus aucun agent ne tourne, prévient, repose la consigne PUIS relance', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    const ordre: string[] = []
    h.etat.repos = false
    expect(
      h.armee.mettreEnFile({
        cause: 'restart_app (conv-304)',
        avantRelance: () => ordre.push(`consigne (relances=${h.etat.relances.length})`)
      })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.etat.relances).toEqual([])
    expect(h.armee.etat().demandeEnFile).toBe('restart_app (conv-304)')

    h.etat.repos = true
    await vi.advanceTimersByTimeAsync(250)
    expect(h.etat.annonces.at(-1)).toMatch(/^Redémarrage demandé \(restart_app \(conv-304\)\)/)
    await vi.advanceTimersByTimeAsync(400)
    expect(ordre).toEqual(['consigne (relances=0)'])
    expect(h.etat.relances).toHaveLength(1)
    expect(h.etat.relances[0]).toMatch(/^restart_app \(conv-304\) — redémarrage en file/)
  })

  /*
   * 2026-10-30 : un fil met un redémarrage en file à 15:31, :50. La
   * seconde demande REMPLAÇAIT la première : une seule consigne reposée à la relance, et la
   * vérification promise (« rejouera la consigne dans cette conversation ») perdue.
   */
  it('deux fils en file : UNE relance, et la consigne de CHACUN reposée avant elle', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    const reposees: string[] = []
    h.etat.repos = false
    h.armee.mettreEnFile({
      cause: 'restart_app (conv-1306)',
      avantRelance: () => reposees.push('conv-1306')
    })
    h.armee.mettreEnFile({
      cause: 'restart_app (conv-1329)',
      avantRelance: () => reposees.push('conv-1329')
    })
    expect(h.armee.etat().demandeEnFile).toBe('restart_app (conv-1306) · restart_app (conv-1329)')
    h.etat.repos = true
    await vi.advanceTimersByTimeAsync(700)
    expect(reposees).toEqual(['conv-1306', 'conv-1329'])
    expect(h.etat.relances).toHaveLength(1)
  })

  it('une consigne qui ne se repose pas n’empêche pas celle de l’autre fil', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    const reposees: string[] = []
    h.etat.repos = false
    h.armee.mettreEnFile({
      cause: 'restart_app (conv-1)',
      avantRelance: () => {
        throw new Error('disque plein')
      }
    })
    h.armee.mettreEnFile({
      cause: 'restart_app (conv-2)',
      avantRelance: () => reposees.push('conv-2')
    })
    h.etat.repos = true
    await vi.advanceTimersByTimeAsync(700)
    expect(reposees).toEqual(['conv-2'])
    expect(h.etat.relances).toHaveLength(1)
  })

  it('une modification sans effet sur le code compilé ne retire PAS la demande', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.etat.repos = false
    h.armee.mettreEnFile({ cause: 'restart_app (conv-304)' })
    h.modifier()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.armee.etat().relanceEnAttente).toBe(true)
    h.etat.repos = true
    await vi.advanceTimersByTimeAsync(700)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('moteur cassé : la demande attend la correction, jamais une relance vers du code cassé', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.etat.prochaine = { ok: false, erreur: 'error TS2304: cannot find name' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(200)
    h.armee.mettreEnFile({ cause: 'restart_app (conv-304)' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.etat.relances).toEqual([])

    h.etat.prochaine = { ok: true, empreinte: 'A' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('file déjà partie : la demande est refusée au lieu d’être promise', async () => {
    const h = harnais()
    await vi.advanceTimersByTimeAsync(0)
    h.armee.arreter()
    expect(h.armee.mettreEnFile({ cause: 'restart_app (conv-304)' })).toBe(false)
  })
})

describe('interface compilée préparée avant la relance', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('en file : le préavis attend que l’interface soit prête, puis la relance part', async () => {
    let prete: (etat: string) => void = () => {}
    const preparerInterface = vi.fn(() => new Promise<string>((ok) => (prete = ok)))
    const h = harnais({ preparerInterface })
    await vi.advanceTimersByTimeAsync(0)
    h.armee.mettreEnFile({ cause: 'demandé' })
    await vi.advanceTimersByTimeAsync(800)
    expect(preparerInterface).toHaveBeenCalledOnce()
    expect(h.etat.annonces).toEqual([])

    prete('prête')
    await vi.advanceTimersByTimeAsync(100)
    expect(h.etat.annonces).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('moteur modifié : une interface qui ne répond jamais ne retient la relance que le délai maximal', async () => {
    const h = harnais({ preparerInterface: () => new Promise<string>(() => {}) })
    await vi.advanceTimersByTimeAsync(0)
    h.etat.prochaine = { ok: true, empreinte: 'B' }
    h.modifier()
    await vi.advanceTimersByTimeAsync(1_200)
    expect(h.etat.annonces).toEqual([])
    await vi.advanceTimersByTimeAsync(700)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('une préparation en échec n’empêche pas la relance', async () => {
    const h = harnais({
      preparerInterface: async () => {
        throw new Error('serveur injoignable')
      }
    })
    await vi.advanceTimersByTimeAsync(0)
    h.armee.mettreEnFile({ cause: 'demandé' })
    await vi.advanceTimersByTimeAsync(800)
    expect(h.etat.relances).toHaveLength(1)
  })

  it('un agent qui démarre entre-temps : l’interface est redemandée au repos suivant', async () => {
    const preparerInterface = vi.fn(async () => 'prête')
    const h = harnais({ preparerInterface })
    await vi.advanceTimersByTimeAsync(0)
    h.armee.mettreEnFile({ cause: 'demandé' })
    await vi.advanceTimersByTimeAsync(350)
    expect(h.etat.annonces).toHaveLength(1)
    h.etat.repos = false
    await vi.advanceTimersByTimeAsync(500)
    expect(h.etat.relances).toEqual([])
    h.etat.repos = true
    await vi.advanceTimersByTimeAsync(800)
    expect(preparerInterface).toHaveBeenCalledTimes(2)
    expect(h.etat.relances).toHaveLength(1)
  })
})

describe('relanceAutoMoteurPermise', () => {
  const base = {
    isPackaged: false,
    instanceIsolee: false,
    executionDeTache: false,
    env: { ELECTRON_RENDERER_URL: 'http://localhost:5173' }
  }
  it('active en dev principal sous le serveur de développement', () => {
    expect(relanceAutoMoteurPermise(base)).toBe(true)
  })
  it.each([
    ['version installée', { isPackaged: true }],
    ['instance de test isolée', { instanceIsolee: true }],
    ['exécution de tâche programmée', { executionDeTache: true }],
    ['hors serveur de développement', { env: {} }],
    ['interrupteur coupé', { env: { ...base.env, AUTOWIN_RELANCE_AUTO_MOTEUR: '0' } }]
  ])('désactivée : %s', (_nom, ecart) => {
    expect(relanceAutoMoteurPermise({ ...base, ...ecart })).toBe(false)
  })
})

/**
 * Mesuré le 2026-12-25 : les tours se chevauchaient sans un creux de 30 s de 10 h 25 à 21 h 44, et le
 * redémarrage demandé n'arrivait jamais. Les agents simulés ici passent par la vraie retenue.
 */
describe('des agents qui se relaient sans pause', () => {
  let dossier = ''
  beforeEach(() => {
    vi.useFakeTimers()
    dossier = mkdtempSync(join(tmpdir(), 'relais-'))
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(dossier, { recursive: true, force: true })
  })

  function relais(compilation: () => ResultatCompilation = () => ({ ok: true, empreinte: 'A' })) {
    const departs = new RetenueDesDeparts()
    departs.brancher(dossier)
    let surChangement: (chemin: string) => void = () => {}
    const vu = {
      enCours: 0,
      finis: 0,
      relances: [] as number[],
      annonces: [] as string[],
      suite: false
    }
    const armee = armerRelanceAutoMoteur(
      {
        surveiller: (cb) => {
          surChangement = cb
          return () => {}
        },
        compiler: async () => compilation(),
        auRepos: () => vu.enCours === 0 && !vu.suite,
        annoncer: (texte) => vu.annonces.push(texte),
        relancer: () => vu.relances.push(vu.enCours),
        retenirDeparts: (retenir) => (retenir ? departs.retenir() : departs.relacher())
      },
      REGLAGES
    )
    /** Un tour de 1 s ; le suivant démarre à mi-course : jamais un instant de repos. */
    const tour = async (n: number): Promise<void> => {
      const parti = await departs.passer({
        conversationId: `conv-${n}`,
        messages: [{ role: 'user', content: `tour ${n}` }]
      })
      if (!parti) return
      vu.enCours++
      setTimeout(() => void tour(n + 1), 500)
      setTimeout(() => {
        vu.enCours--
        vu.finis++
      }, 1_000)
    }
    void tour(1)
    return { armee, departs, vu, modifier: () => surChangement('src/main/x.ts') }
  }

  it('un redémarrage en file ne retient jamais les nouveaux départs, même après des heures', async () => {
    const r = relais()
    await vi.advanceTimersByTimeAsync(0)
    r.armee.mettreEnFile({ cause: 'restart_app (conv-524)' })
    await vi.advanceTimersByTimeAsync(4 * 60 * 60_000)
    expect(r.departs.active).toBe(false)
    expect(r.departs.fils()).toEqual([])
    expect(r.vu.relances).toEqual([])
    expect(r.armee.etat()).toMatchObject({ relanceEnAttente: true, departsRetenus: false })
  })

  it('le bouton « redémarrer » laisse finir les tours en cours et garde les messages', async () => {
    const r = relais()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.armee.presser('bouton')).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    // Zéro agent en cours à l'instant de la relance : personne n'est coupé.
    expect(r.vu.relances).toEqual([0])
    const [retenu] = r.departs.fils()
    const rouverte = new RetenueDesDeparts()
    rouverte.brancher(dossier)
    expect(rouverte.heritage().map(({ depart }) => depart.conversationId)).toEqual([retenu])
  })

  it('un moteur cassé pendant l’attente rend la main aux agents retenus', async () => {
    let compilation: ResultatCompilation = { ok: true, empreinte: 'A' }
    const r = relais(() => compilation)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.armee.presser('bouton')).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    expect(r.departs.fils()).toHaveLength(1)

    compilation = { ok: false, erreur: 'error TS2304: cannot find name' }
    r.modifier()
    await vi.advanceTimersByTimeAsync(200)
    expect(r.departs.active).toBe(false)
    expect(r.vu.enCours).toBeGreaterThan(0)
    expect(r.vu.relances).toEqual([])
    // Et le bouton ne promet pas un redémarrage vers un moteur cassé.
    expect(r.armee.presser('bouton')).toBe(false)
  })

  it('« laisser repartir » relâche les agents et garde le redémarrage en file', async () => {
    const r = relais()
    await vi.advanceTimersByTimeAsync(0)
    r.armee.presser('bouton')
    await vi.advanceTimersByTimeAsync(700)
    r.armee.laisserRepartir()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(r.vu.relances).toEqual([])
    expect(r.vu.finis).toBeGreaterThan(5)
    expect(r.armee.etat()).toMatchObject({ relanceEnAttente: true, departsRetenus: false })
  })
})

describe('changementSansEffetSurLeMoteur', () => {
  it.each([
    ['src/main/a.test.ts', true],
    ['src\\main\\a.spec.tsx', true],
    ['src/main/__tests__/a.ts', true],
    ['src/main/a.ts', false],
    ['src/shared/test-utils.ts', false]
  ])('%s → %s', (chemin, attendu) => {
    expect(changementSansEffetSurLeMoteur(chemin)).toBe(attendu)
  })
})

describe('empreinteDuCodeCompile', () => {
  let dossier = ''
  afterEach(() => {
    if (dossier) rmSync(dossier, { recursive: true, force: true })
  })

  it('ne regarde que les .js : une carte de sources (.map) ne change pas l’empreinte', async () => {
    dossier = mkdtempSync(join(tmpdir(), 'empreinte-moteur-'))
    mkdirSync(join(dossier, 'main', 'chunks'), { recursive: true })
    writeFileSync(join(dossier, 'main', 'index.js'), 'a()')
    writeFileSync(join(dossier, 'main', 'chunks', 'x.js'), 'b()')
    const avant = await empreinteDuCodeCompile(dossier)
    writeFileSync(join(dossier, 'main', 'index.js.map'), '{"sourcesContent":["// commentaire"]}')
    expect(await empreinteDuCodeCompile(dossier)).toBe(avant)
    writeFileSync(join(dossier, 'main', 'chunks', 'x.js'), 'c()')
    expect(await empreinteDuCodeCompile(dossier)).not.toBe(avant)
  })

  // Valeur figée le 2026-10-22 avec la version SYNCHRONE : passer en lecture asynchrone
  // ne doit pas changer l'empreinte, sinon la première compilation après la mise à jour verrait un
  // « moteur changé » qui n'existe pas et relancerait l'app pour rien.
  it('garde exactement l’empreinte de la version synchrone (ordre, séparateurs, sous-dossiers)', async () => {
    dossier = mkdtempSync(join(tmpdir(), 'empreinte-moteur-'))
    mkdirSync(join(dossier, 'main', 'chunks'), { recursive: true })
    mkdirSync(join(dossier, 'preload'), { recursive: true })
    writeFileSync(join(dossier, 'main', 'index.js'), 'a()')
    writeFileSync(join(dossier, 'main', 'chunks', 'x.js'), 'b()')
    writeFileSync(join(dossier, 'main', 'index.js.map'), '{}')
    writeFileSync(join(dossier, 'preload', 'index.js'), 'p()')
    writeFileSync(join(dossier, 'Z.js'), 'z()')
    expect(await empreinteDuCodeCompile(dossier)).toBe('fa5c7119302fd9c84129a06fb9e9dcd7bddeaca4')
  })

  // Gels : la lecture synchrone de tout le code compilé, faite dans le `close` de la
  // compilation, figeait la fenêtre (22 lectures lentes, 56,6 s du 15 au 22/10, gels.jsonl). Une
  // lecture qui rend la main laisse passer la boucle d'événements avant d'avoir fini.
  it('rend la main à la boucle d’événements pendant le calcul', async () => {
    dossier = mkdtempSync(join(tmpdir(), 'empreinte-moteur-'))
    mkdirSync(join(dossier, 'main'), { recursive: true })
    writeFileSync(join(dossier, 'main', 'index.js'), 'a()')
    let bouclePassee = false
    const calcul = empreinteDuCodeCompile(dossier)
    setImmediate(() => {
      bouclePassee = true
    })
    await calcul
    expect(bouclePassee).toBe(true)
  })
})

describe('resumerErreurDeCompilation', () => {
  // Sortie RÉELLE d'un `electron-vite build` en échec, capturée le 13/10 : picocolors force les
  // couleurs sous Windows même quand la sortie part dans un tube, et la ligne « Build failed »
  // arrive AVANT le motif. Le bandeau affichait « □[31m□□[39m Build failed in 270ms ».
  const ESC = '\u001b'
  const SORTIE_VITE = [
    `${ESC}[31m✗${ESC}[39m Build failed in 72ms`,
    `${ESC}[31merror during build:`,
    `${ESC}[31m[vite:esbuild] Transform failed with 1 error:`,
    `D:/AutoWinOS/src/main/x.ts:3:0: ERROR: Unexpected "}"${ESC}[31m`,
    `file: ${ESC}[36mD:/AutoWinOS/src/main/x.ts:3:0${ESC}[31m`,
    `${ESC}[33m`,
    `${ESC}[33mUnexpected "}"${ESC}[33m`,
    '3  |  }',
    `${ESC}[31m`,
    // Barres obliques DOUBLÉES : `'D:\A…\node_modules'` donnait un vrai saut de ligne (`\n`) et
    // ôtait les autres barres — la pile n'était pas celle de la vraie sortie (lint rouge le 14/10).
    '    at failureErrorWithLog (D:\\AutoWinOS\\node_modules\\esbuild\\lib\\main.js:1748:15)'
  ].join('\n')

  it('rend le MOTIF réel, sans code couleur ni la ligne « Build failed in … »', () => {
    expect(resumerErreurDeCompilation(SORTIE_VITE)).toBe(
      'D:/AutoWinOS/src/main/x.ts:3:0: ERROR: Unexpected "}"'
    )
  })

  it('une erreur de résolution Rollup sans le mot « error » reste le motif rendu', () => {
    const sortie = [
      '✗ Build failed in 40ms',
      'error during build:',
      'src/main/a.ts (1:9): "foo" is not exported by "src/main/b.ts", imported by "src/main/a.ts".',
      'file: D:/AutoWinOS/src/main/a.ts:1:9',
      '    at getRollupError (D:\\AutoWinOS\\node_modules\\rollup\\dist\\shared\\parseAst.js:1:1)'
    ].join('\n')
    expect(resumerErreurDeCompilation(sortie)).toBe(
      'src/main/a.ts (1:9): "foo" is not exported by "src/main/b.ts", imported by "src/main/a.ts".'
    )
  })

  // Sorties réelles d'electron-vite 6 et Vite 8 : le motif et son emplacement sont sur deux lignes.
  it('Vite 8 : rend le motif ET le fichier fautif, pas « Build failed with 1 error »', () => {
    const sortie = (motif: string): string =>
      [
        '✗ Build failed in 251ms',
        'error during build:',
        'Build failed with 1 error:',
        '',
        motif,
        '   ╭─[ src/main/index.ts:1:11 ]',
        '   │',
        ' 1 │ const x = <<<',
        '───╯',
        '    at aggregateBindingErrorsIntoJsError (file:///C:/rolldown/dist/shared/error.mjs:48:18)'
      ].join('\n')
    expect(resumerErreurDeCompilation(sortie('[builtin:vite-transform] Unexpected token'))).toBe(
      '[builtin:vite-transform] Unexpected token (src/main/index.ts:1:11)'
    )
    expect(
      resumerErreurDeCompilation(
        sortie('[MISSING_EXPORT] "absent" is not exported by "src/main/cle.ts".')
      )
    ).toBe(
      '[MISSING_EXPORT] "absent" is not exported by "src/main/cle.ts". (src/main/index.ts:1:11)'
    )
  })

  it('sans aucune ligne parlante, le dit au lieu de rendre « Build failed »', () => {
    expect(resumerErreurDeCompilation('✗ Build failed in 5ms\nerror during build:')).toBe(
      'motif non rapporté'
    )
  })
})
