import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  CHRONOLOGIE_COMMITEE,
  FAMILLES_EXIGEES,
  REPRESENTANTS,
  chargerMoteur,
  famillesDe,
  jugementBrut,
  lireChronologie,
  observer,
  raisonsDInterdire,
  reduireFlux,
  rejouerFlux
} from './rejeu-des-attentes.mjs'

const MIN = 60_000
let moteur
let chronologie
let bilan
beforeAll(async () => {
  moteur = await chargerMoteur()
  chronologie = lireChronologie(CHRONOLOGIE_COMMITEE)
  bilan = rejouerFlux(chronologie, moteur)
})

const flux = (...evenements) => [{ debut: '2026-12-27T12:00:00.000Z', evenements }]

describe('chronologie commitée', () => {
  it('ne contient que des heures, des natures, des noms d’outil et des familles', () => {
    const natures = new Set(['signe', 'ouvre', 'ferme', 'fin', 'processus-fini'])
    const familles = new Set([...FAMILLES_EXIGEES, 'fichier réservé'])
    const intrus = new Set()
    for (const { debut, evenements, ...reste } of chronologie) {
      if (Object.keys(reste).length || new Date(debut).toISOString() !== debut) intrus.add(debut)
      for (const [t, nature, numero, detail, liste, ...trop] of evenements) {
        const admis =
          typeof t === 'number' &&
          natures.has(nature) &&
          (numero === undefined || Number.isInteger(numero)) &&
          (detail === undefined ||
            (nature === 'ouvre'
              ? /^(?:mcp__autowin__)?[A-Za-z_]{2,40}$/u.test(detail)
              : ['delai', 'resultat'].includes(detail))) &&
          (liste ?? []).every((famille) => familles.has(famille)) &&
          trop.length === 0
        if (!admis) intrus.add(JSON.stringify([nature, detail, liste]))
      }
    }
    expect([...intrus]).toEqual([])
  })

  it('un flux brut perd ses textes, ses commandes et ses événements sans heure', () => {
    const a = (s, e) =>
      JSON.stringify({ written_at: new Date(Date.UTC(2026, 11, 27) + s * 1000), ...e })
    const contenu = (c) => ({ type: 'assistant', message: { content: [c] } })
    const texte = [
      a(0, { type: 'system', subtype: 'init', cwd: 'C:/secret' }),
      '{"type":"stream_event","event":{"delta":{"text":"secret"}}}',
      a(
        20,
        contenu({
          type: 'tool_use',
          id: 'x',
          name: 'Bash',
          input: { command: 'npx vitest run secret' }
        })
      ),
      a(50, { type: 'tool_progress', parent_tool_use_id: 'x' }),
      a(110, { type: 'system', subtype: 'task_notification', tool_use_id: 'x', summary: 'secret' }),
      a(111, {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'secret' }] }
      }),
      a(130, { type: 'result', result: 'secret' }),
      '{"type":"assist'
    ].join('\n')
    expect(reduireFlux(texte)).toEqual({
      debut: '2026-12-27T00:00:00.000Z',
      evenements: [
        [0, 'signe'],
        [20, 'signe'],
        [20, 'ouvre', 0, 'Bash', ['tests longs', 'programme Node']],
        [110, 'processus-fini', 0],
        [111, 'ferme', 0, 'resultat'],
        [130, 'fin']
      ]
    })
  })
})

it.each([
  ['npx vitest run a.test.ts', ['tests longs', 'programme Node']],
  ['until [ -f x ]; do sleep 10; done', ['sleep et until']],
  ['curl -s https://x', ['réseau']],
  ["python - <<'E'\nsleep 5\ngit push\nE", ['script Python']],
  [
    "cat > a <<'E'\nnpx vitest\nE\nnpx eslint a",
    ['lint et typage', 'programme Node', 'git et fichiers']
  ],
  ['powershell -File x.ps1', ['PowerShell']],
  ['ffmpeg -i a b', ['inclassable']]
])('famille de %j', (commande, familles) => {
  expect(famillesDe(commande)).toEqual(familles)
})

it('un test qui a fait la queue compte aussi dans la file des tests', () => {
  expect(famillesDe('npx vitest', "[places de tests] départ après 1 min d'attente")).toContain(
    "file d'attente des tests"
  )
})

describe('rejeu des flux avec le vrai verdict', () => {
  it('zéro coupure à tort, chaque fin de tour vue, chaque modèle rendu muet détecté', () => {
    expect(bilan.jours['2026-12-27']).toBe(129)
    expect(bilan.coupuresATort).toEqual([])
    expect(bilan.commandesMuettes).toBeGreaterThan(50)
    expect(bilan.finsAttendues).toBeGreaterThanOrEqual(129)
    expect(bilan.finsVues).toBe(bilan.finsAttendues)
    expect(bilan.muetsAttendus).toBeGreaterThanOrEqual(129)
    expect(bilan.muetsVus).toBe(bilan.muetsAttendus)
    // Les flux ne disent rien du processeur : ces commandes sont le travail de la partie B.
    expect(bilan.inconnus.commande).toBeGreaterThan(0)
  })

  it('contre-épreuve : 5 min sans regarder l’avancement coupe des tests vivants, 25 min aucun', () => {
    const { coupuresATort } = rejouerFlux(chronologie, moteur, jugementBrut(5 * MIN))
    expect(coupuresATort.filter((c) => c.quoi.includes('tests longs')).length).toBeGreaterThan(1)
    expect(raisonsDInterdire({ ...bilan, coupuresATort }, [])[0]).toMatch(
      /coupure à tort \(flux\)/u
    )
    expect(rejouerFlux(chronologie, moteur, jugementBrut(25 * MIN)).coupuresATort).toEqual([])
  })

  it('un modèle qui reparle après 5 min est une coupure à tort, après 3 min non', () => {
    const parle = (t) => rejouerFlux(flux([0, 'signe'], [t, 'signe'], [t + 1, 'fin']), moteur)
    expect(parle(300).coupuresATort).toMatchObject([{ quoi: 'modèle', motif: 'modèle muet' }])
    expect(parle(180).coupuresATort).toEqual([])
  })

  it('un résultat arrivé longtemps après la fin du processus est une coupure à tort', () => {
    const arrive = (t) =>
      rejouerFlux(
        flux(
          [0, 'ouvre', 0, 'Bash'],
          [10, 'processus-fini', 0],
          [t, 'ferme', 0, 'resultat'],
          [t, 'fin']
        ),
        moteur
      ).coupuresATort
    expect(arrive(60)).toMatchObject([{ motif: 'processus terminé' }])
    expect(arrive(20)).toEqual([])
  })
})

describe('vrais processus : ce qui autorise et ce qui interdit', () => {
  /** Horloge et sonde fournies : `vie(a)` rend le processeur consommé, ou lève une panne de sonde. */
  async function jouer(vies, sorti) {
    let a = Date.UTC(2026, 11, 27)
    const depart = a
    const lances = vies.map(({ vie: _vie, ...lance }, i) => ({ ...lance, pid: i + 1, sorti }))
    return observer(lances, moteur, {
      dureeMs: 210_000,
      horloge: () => a,
      attendre: async (ms) => void (a += ms),
      sonder: async (attente, horloge, reglages) => {
        if (!moteur.fautIlSonder(attente, horloge(), reglages)) return undefined
        const processeurMs = vies[attente.processus.pid - 1].vie(horloge() - depart)
        if (processeurMs === undefined) return { a: horloge(), echec: 'accès refusé' }
        const p = { pid: 1, creeA: 0, nom: 'x', processeurMs, octetsLus: 0, octetsEcrits: 0 }
        return { a: horloge(), processus: [p], connexions: 0, reconnue: null }
      }
    })
  }
  const actif = (ms) => ms
  const immobile = () => 0
  const aveugle = () => undefined
  const familles = (vie) =>
    [...FAMILLES_EXIGEES, 'fichier réservé'].map((famille) => ({ famille, nom: famille, vie }))
  const temoin = (vie) => ({ temoin: true, nom: 'témoin', vie })

  it('tout vivant et témoin vu : permis', async () => {
    const suivis = await jouer([...familles(actif), temoin(immobile)])
    expect(raisonsDInterdire(bilan, suivis)).toEqual([])
  })

  it('« inconnu » partout ne coupe rien et interdit quand même', async () => {
    const raisons = raisonsDInterdire(bilan, await jouer([...familles(aveugle), temoin(aveugle)]))
    expect(raisons).toContain('témoin figé non détecté : témoin')
    expect(raisons.filter((r) => r.startsWith('famille non prouvée'))).toHaveLength(
      FAMILLES_EXIGEES.length + 1
    )
  })

  it('« inconnu » attendu : admis si la sonde a vu le programme, jamais coupé', async () => {
    const pause = { famille: 'réseau', nom: 'pause opaque', inconnuAttendu: true }
    const jugee = (reste) => ({ ...pause, mesures: 3, etats: { inconnu: 5 }, ...reste })
    const suivis = await jouer([...familles(actif), temoin(immobile)])
    expect(raisonsDInterdire(bilan, [...suivis, jugee()])).toEqual([])
    expect(raisonsDInterdire(bilan, [...suivis, jugee({ inconnuAttendu: false })])).toHaveLength(1)
    expect(raisonsDInterdire(bilan, [...suivis, jugee({ mesures: 0 })])).toHaveLength(1)
    const coupee = jugee({ coupure: { apresS: 107, motif: 'x' } })
    expect(raisonsDInterdire(bilan, [...suivis, coupee])).toEqual([
      'coupure à tort (vrai processus) : réseau, pause opaque, à 107 s (x)'
    ])
  })

  it('les cas qui ont trompé un feu vert restent joués, et aucun témoin n’est une pause', () => {
    const noms = REPRESENTANTS.filter((r) => !r.temoin).map((r) => r.nom)
    expect(noms).toEqual(
      expect.arrayContaining([
        'pause Perl',
        'setTimeout simple',
        'silencieux 75 s, en file derrière une autre',
        'recherche faite par un service Windows',
        'objet COM d’un autre programme',
        'fichier guetté (fs.watch)',
        'réponse attendue sur un tuyau Windows'
      ])
    )
    const temoins = REPRESENTANTS.filter((r) => r.temoin)
    expect(temoins.some((r) => r.message?.({ d: 'd' }).fond)).toBe(true)
    const terrain = { d: 'd', port: 1 }
    for (const { nom, script, message } of temoins) {
      const jouee = script ? script(terrain) : message(terrain).commandes.at(-1)
      expect(jouee, nom).not.toMatch(/setTimeout|sleep|pipe|listen|watch/iu)
    }
  })

  it('un vivant coupé est nommé', async () => {
    const suivis = await jouer([
      ...familles(actif),
      { famille: 'réseau', nom: 'sans trace', vie: immobile },
      temoin(immobile)
    ])
    expect(raisonsDInterdire(bilan, suivis)).toEqual([
      'coupure à tort (vrai processus) : réseau, sans trace, à 105 s (ni sortie, ni processeur, ni disque)'
    ])
  })

  it('famille sans représentant, commande inclassable, témoin absent, partie B absente : interdit', async () => {
    const suivis = await jouer(familles(actif).slice(1))
    const avecInconnue = { ...bilan, silences: { ...bilan.silences, inclassable: 1 } }
    expect(raisonsDInterdire(avecInconnue, suivis)).toEqual([
      'aucun témoin figé',
      'famille oubliée : tests longs',
      'famille oubliée : inclassable'
    ])
    expect(raisonsDInterdire(bilan)).toEqual(['vrais processus non joués (partie B)'])
  })

  it('un représentant sorti trop tôt ne prouve rien', async () => {
    const suivis = await jouer([...familles(actif), temoin(immobile)], () => true)
    expect(raisonsDInterdire(bilan, suivis)).toHaveLength(suivis.length)
  })

  it('chaque famille vue le 27/12 a un représentant', () => {
    const couvertes = new Set(REPRESENTANTS.map((r) => r.famille))
    const vues = [...FAMILLES_EXIGEES, ...Object.keys(bilan.silences)]
    expect(vues.filter((famille) => !couvertes.has(famille))).toEqual([])
    expect(REPRESENTANTS.some((r) => r.temoin)).toBe(true)
  })
})

it(
  'la commande : code 1 en contre-épreuve, code 2 sur un mauvais appel',
  { timeout: 60_000 },
  () => {
    // Sans la variable de vitest : la commande charge le TypeScript comme en vrai.
    const { VITEST: _vitest, ...env } = process.env
    const lancer = (...args) =>
      spawnSync(process.execPath, [resolve('scripts/rejeu-des-attentes.mjs'), ...args], {
        encoding: 'utf8',
        env
      })
    const brute = lancer('--seuil-brut', '5')
    expect(brute.stdout).toMatch(/coupure à tort \(flux\) : tests longs/u)
    expect(brute.status).toBe(1)
    expect(lancer('--seuil-brut', '0').status).toBe(2)
    expect(lancer('--inconnu').status).toBe(2)
  }
)
