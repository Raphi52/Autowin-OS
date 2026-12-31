import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { supprimerArbre } from '../src/main/fichiers/fs-supprimer.ts'
import {
  DEFAUTS,
  ZONES,
  atelier,
  bilan,
  emplacements,
  importateurs,
  injecter,
  jouerUnDefaut,
  lireArguments,
  listerLesSources,
  principal,
  testsConcernes,
  tirer,
  zoneDe
} from './defauts-injectes.mjs'

const FICHIER = 'src/shared/garde-essai.ts'
const SOURCE = `export function garde(age: number, max = 3, nom?: string) {
  if (age < max) throw new Error('trop jeune')
  try {
    prevenir(age)
  } catch (e) {
    noter(e)
    return false
  }
  console.log('vu')
  return nom ?? ''
}
`

const defautsDe = (texte) =>
  emplacements(FICHIER, texte).map((e) => [e.defaut, injecter(texte, e).split('\n')[e.ligne - 1]])

describe('les cinq défauts', () => {
  it('écrit chacun à sa place, et ne retire jamais une simple trace', () => {
    const vus = defautsDe(SOURCE)
    expect(vus).toContainEqual([
      'condition inversée',
      "  if (!(age < max)) throw new Error('trop jeune')"
    ])
    expect(vus).toContainEqual(['borne décalée', "  if (age <= max) throw new Error('trop jeune')"])
    expect(vus).toContainEqual(['appel retiré', '    void 0'])
    expect(vus).toContainEqual(['erreur avalée', '  if (age < max) return undefined;'])
    expect(vus).toContainEqual(['erreur avalée', '  } catch (e) {}'])
    expect(vus).toContainEqual([
      'valeur par défaut fausse',
      'export function garde(age: number, max = 0, nom?: string) {'
    ])
    expect(vus).toContainEqual(['valeur par défaut fausse', "  return nom ?? 'valeur fausse'"])
    // prevenir et noter ; console.log est une trace.
    expect(vus.filter(([d]) => d === 'appel retiré')).toHaveLength(2)
  })

  it('garde la même identité quand le fichier bouge au-dessus', () => {
    const ids = (t) => emplacements(FICHIER, t).map((e) => e.id)
    expect(ids(`// une ligne de plus\n${SOURCE}`)).toEqual(ids(SOURCE))
    expect(new Set(ids(SOURCE)).size).toBe(ids(SOURCE).length)
  })
})

describe('les zones', () => {
  it.each([
    ['src/main/store/worktree-manager-copies.ts', 'publication et fusion'],
    ['src/main/store/conversations-disk.ts', 'conversations sur disque'],
    ['src/main/runs/relais-run-repris.ts', 'reprise des tours'],
    ['src/shared/plan-de-lots-transitions.ts', 'plans de lots'],
    ['src/main/orchestration/plans-de-lots-app.ts', 'plans de lots'],
    ['src/shared/garde-git-destructeur.ts', 'gardes destructrices'],
    ['src/main/modeles/model-quotas.ts', 'coûts et quotas'],
    ['src/main/scout/scout-plafond.ts', undefined],
    ['src/renderer/src/components/chat-auto-mode.ts', 'chat côté interface'],
    ['src/main/chat/pilot-evenements.ts', undefined],
    ['src/main/store/conversations.test.ts', undefined]
  ])('%s → %s', (fichier, zone) => expect(zoneDe(fichier)).toBe(zone))
})

describe('le tirage', () => {
  const tous = ZONES.flatMap(({ nom }) =>
    DEFAUTS.flatMap((defaut) =>
      Array.from({ length: 6 }, (_, i) => ({
        id: `${nom}-${defaut}-${i}`,
        zone: nom,
        defaut,
        fichier: `${nom}/${i}.ts`
      }))
    )
  )

  it('rend le même tirage pour la même graine, un autre pour une autre', () => {
    const ids = (graine) => tirer(tous, graine, 35).map((e) => e.id)
    expect(ids('a')).toEqual(ids('a'))
    expect(tirer([...tous].reverse(), 'a', 35).map((e) => e.id)).toEqual(ids('a'))
    expect(ids('b')).not.toEqual(ids('a'))
  })

  it('donne la même part à chaque zone et à chaque défaut, deux par fichier au plus', () => {
    const pris = tirer(tous, 'a', 35)
    for (const { nom } of ZONES) expect(pris.filter((e) => e.zone === nom)).toHaveLength(5)
    for (const d of DEFAUTS) expect(pris.filter((e) => e.defaut === d)).toHaveLength(7)
    const parFichier = Object.groupBy(tirer(tous, 'a', 70), (e) => e.fichier)
    expect(Math.max(...Object.values(parFichier).map((g) => g.length))).toBeLessThanOrEqual(2)
  })

  it("n'y remet rien d'un tirage écarté", () => {
    const premier = new Set(tirer(tous, 'a', 35).map((e) => e.id))
    const second = tirer(tous, 'b', 35, premier)
    expect(second).toHaveLength(35)
    expect(second.filter((e) => premier.has(e.id))).toEqual([])
  })

  it('finit quand il ne reste plus rien à tirer', () => {
    expect(tirer(tous.slice(0, 3), 'a', 70)).toHaveLength(3)
  })
})

it('les tests concernés vont du plus proche au plus lointain', () => {
  const textes = {
    'src/a.ts': '',
    'src/a.test.ts': "import { x } from './a'",
    'src/b.ts': "export * from './a'",
    'src/loin.test.ts': "import { toucher } from './b'",
    'src/loin-aussi.test.ts': "import { y } from './b'",
    'src/direct.test.ts': "const m = await import('./a')",
    'src/etranger.test.ts': "import './rien'"
  }
  const lire = (f) => textes[f]
  const inverse = importateurs(Object.keys(textes), lire)
  expect(
    testsConcernes({ fichier: 'src/a.ts', conteneur: 'toucher', ligne: 1 }, inverse, lire)
  ).toEqual(['src/a.test.ts', 'src/direct.test.ts', 'src/loin.test.ts', 'src/loin-aussi.test.ts'])
})

it('parmi des tests à égale distance, celui qui parle des lignes touchées passe avant l’alphabet', () => {
  const textes = {
    'src/a.ts': "export const autre = 1\nconst n = 'effacer-projet'",
    'src/b.test.ts': "import { autre } from './a'",
    'src/c.test.ts': "import { autre } from './a'",
    'src/z.test.ts': "import { autre } from './a'\nclic('effacer-projet')"
  }
  const lire = (f) => textes[f]
  const inverse = importateurs(Object.keys(textes), lire)
  const defaut = { fichier: 'src/a.ts', conteneur: '', ligne: 2 }
  expect(testsConcernes(defaut, inverse, lire)[0]).toBe('src/z.test.ts')
})

it('un test plus lointain mais qui parle des lignes touchées n’attend pas la fin de la liste', () => {
  const textes = {
    'src/a.ts': "const n = 'effacer-projet'",
    'src/relais.ts': "import './a'",
    'src/loin.test.ts': "import './relais'\nclic('effacer-projet')"
  }
  for (const n of [1, 2, 3, 4]) textes['src/pres' + n + '.test.ts'] = "import './a'"
  const lire = (f) => textes[f]
  const inverse = importateurs(Object.keys(textes), lire)
  const defaut = { fichier: 'src/a.ts', conteneur: '', ligne: 1 }
  expect(testsConcernes(defaut, inverse, lire).slice(0, 2)).toContain('src/loin.test.ts')
})

describe('parmi trente tests voisins, le bon ne se noie pas', () => {
  /** Des noms du code cassé, portés chacun par un voisin sur trois : ensemble, ils pèsent plus qu'un nom unique. */
  const COMMUNS = Array.from({ length: 12 }, (_, i) => `refreshPart${String.fromCharCode(65 + i)}`)
  /** Le code cassé en ligne 2, trente tests voisins, et le bon : dernier de l'alphabet. */
  const choisir = (ligneCassee, conteneur, bonTest) => {
    const textes = { 'src/a.ts': `${COMMUNS.join(' ')}\n${ligneCassee}` }
    for (let i = 10; i < 40; i++) {
      const portes = COMMUNS.filter((_, k) => (i + k) % 3 === 0).join(' ')
      textes[`src/a${i}.test.ts`] = `import './a'\nit('affiche la liste', () => ${portes})`
    }
    textes['src/z.test.ts'] = `import './a'\n${bonTest}`
    const lire = (f) => textes[f]
    const inverse = importateurs(Object.keys(textes), lire)
    return testsConcernes({ fichier: 'src/a.ts', conteneur, ligne: 2 }, inverse, lire)
  }

  it('le seul test qui cite le canal cassé passe avant ceux qui partagent beaucoup d’autres noms', () => {
    const choix = choisir('poser = conversationsSetInactive', '', 'conversationsSetInactive()')
    expect(choix.slice(0, 3)).toContain('src/z.test.ts')
  })

  it('un test qui n’écrit aucun nom du code se trouve par son titre', () => {
    const choix = choisir('throw refus', 'exigerMotifs', "it('refuse une file sans motif', vide)")
    expect(choix[0]).toBe('src/z.test.ts')
  })
})

describe('le verdict sur un défaut', () => {
  const vert = { verts: 3, rouges: [] }
  const rouge = (motif = 'expected 1 to be 2', test = 'compte') => ({
    verts: 0,
    rouges: [{ fichier: 'a.test.ts', test, motif }]
  })
  /** Rend les lancements dans l'ordre, et note si le code était cassé à chacun. */
  const jouer = async (tests, ...lancements) => {
    let casse = false
    const etats = []
    const banc = { casser: () => (casse = true), rendre: () => (casse = false) }
    const lancer = async () => {
      etats.push(casse ? 'cassé' : 'sain')
      return lancements.shift()
    }
    return { ...(await jouerUnDefaut({}, tests, { banc, lancer })), etats }
  }

  it('attrapé : le même rouge deux fois avec le défaut, vert sans', async () => {
    const r = await jouer(['a.test.ts'], rouge(), rouge(), vert)
    expect(r).toMatchObject({ resultat: 'attrapé', par: 'a.test.ts — compte' })
    expect(r.etats).toEqual(['cassé', 'cassé', 'sain'])
  })
  it('manqué : tout reste vert, sur tous les paquets', async () => {
    const r = await jouer(['a', 'b', 'c', 'd'], vert, vert)
    expect(r).toMatchObject({ resultat: 'manqué', joues: ['a', 'b', 'c', 'd'] })
  })
  it('manqué quand aucun test ne concerne le fichier', async () => {
    expect((await jouer([])).resultat).toBe('manqué')
  })
  it('un test instable ne passe pas pour une détection, et il est nommé', async () => {
    expect(await jouer(['a.test.ts'], rouge(), vert)).toMatchObject({
      resultat: 'manqué',
      instables: ['a.test.ts|compte']
    })
  })
  it('un test instable qui tombe le premier ne cache pas la vraie détection', async () => {
    const vrai = rouge('expected 1 to be 2', 'publie')
    expect(await jouer(['a.test.ts'], rouge(), vrai, vrai, vert)).toMatchObject({
      resultat: 'attrapé',
      par: 'a.test.ts — publie'
    })
  })
  it('un test déjà rouge sans le défaut ne prouve rien', async () => {
    expect((await jouer(['a.test.ts'], rouge(), rouge(), rouge())).resultat).toBe('incertain')
  })
  it('un défaut qui empêche les tests de finir est attrapé', async () => {
    const blocage = { verts: 0, rouges: [], blocage: true }
    expect((await jouer(['a.test.ts'], blocage, blocage, vert)).resultat).toBe('attrapé')
  })
  it('un lancement sans rapport ne passe pas pour un manqué', async () => {
    const panne = { verts: 0, rouges: [], echec: 'mémoire' }
    expect((await jouer(['a.test.ts'], panne, panne, panne)).resultat).toBe('incertain')
    const vide = { verts: 0, rouges: [] }
    expect((await jouer(['a.test.ts'], vide, vide, vide)).resultat).toBe('incertain')
  })
})

it('le taux écarte les défauts sans effet, mais les compte et ne couvre pas un attrapé', () => {
  const notes = new Map([
    ['a', { resultat: 'attrapé' }],
    ['b', { resultat: 'manqué' }],
    ['c', { resultat: 'manqué' }]
  ])
  const tirage = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
  expect(
    bilan(tirage, notes, { a: 'erreur de jugement', b: 'borne jamais atteinte' })
  ).toMatchObject({
    attrapes: 1,
    manques: 1,
    sansEffet: 1,
    nonJoues: 1,
    taux: 0.5
  })
})

it.each([
  [[], '--graine'],
  [['--graine', 'a', '--nombre', '0'], '--nombre'],
  [['--graine', 'a', '--part', '3/2'], '--part'],
  [['--graine', 'a', '--ailleurs', 'x'], 'inconnue'],
  [['--graine', 'a', '--zones', 'plans de lots,la cave'], 'la cave']
])('mauvais appel %j', (argv, mot) => expect(lireArguments(argv).erreur).toContain(mot))

describe('dans un vrai dossier', () => {
  let racine
  let lignes
  const dire = (l) => lignes.push(l)
  const chemin = (f) => join(racine, f)
  const ecrire = (f, texte) => {
    mkdirSync(dirname(chemin(f)), { recursive: true })
    writeFileSync(chemin(f), texte)
  }
  /** Fins de ligne Windows et accent : le fichier doit revenir à l'octet près. */
  const ORIGINE = SOURCE.replaceAll('\n', '\r\n').replace('trop jeune', 'trop âgé')

  beforeEach(() => {
    lignes = []
    racine = mkdtempSync(join(tmpdir(), 'defauts-injectes-test-'))
    // Une copie liée se reconnaît à son FICHIER .git, comme après un vrai `git worktree add`.
    ecrire('.git', 'gitdir: ailleurs')
    ecrire(FICHIER, ORIGINE)
    ecrire('src/shared/garde-essai.test.ts', "import { garde } from './garde-essai'\n")
  })
  afterEach(() => supprimerArbre(racine))

  /** Sans processus git : sur un poste chargé, un seul `git init` a dépassé les 20 s d'une préparation. */
  const banc = () => ({
    lister: () =>
      readdirSync(chemin('src'), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) =>
          join(f.parentPath, f.name)
            .slice(racine.length + 1)
            .replaceAll('\\', '/')
        )
  })

  it('relève aussi un fichier que git ne suit pas encore, jamais un fichier ignoré', () => {
    rmSync(chemin('.git'))
    expect(spawnSync('git', ['init', '-q'], { cwd: racine, windowsHide: true }).status).toBe(0)
    ecrire('.gitignore', 'src/genere\n')
    ecrire('src/genere/ignore.ts', '')
    ecrire('src/note.md', '')
    expect(listerLesSources(racine).sort()).toEqual(['src/shared/garde-essai.test.ts', FICHIER])
  })

  const intact = () => expect(readFileSync(chemin(FICHIER), 'utf8')).toBe(ORIGINE)

  it('injecte chaque défaut pendant les tests seulement, et reprend où il en était', async () => {
    const vus = []
    const lancer = async () => {
      vus.push(readFileSync(chemin(FICHIER), 'utf8'))
      return { verts: 1, rouges: [] }
    }
    const argv = ['--graine', 'g', '--nombre', '2']
    expect(await principal(argv, dire, { ...banc(), racine, lancer })).toBe(1)
    expect(vus).toHaveLength(2)
    for (const texte of vus) expect(texte).not.toBe(ORIGINE)
    intact()
    expect(lignes.at(-1)).toContain('2 défauts : 0 attrapés, 2 manqués')
    await principal(argv, dire, { ...banc(), racine, lancer })
    expect(vus).toHaveLength(2)
  })

  it('--zones ne tire que dans les zones nommées, comme si le reste du code n’existait pas', async () => {
    ecrire('src/main/runs/relais-essai.ts', SOURCE)
    const tire = (graine) =>
      JSON.parse(
        readFileSync(chemin(`.autowin-tmp/defauts-injectes/${graine}.tirage.json`), 'utf8')
      )
    const zones = ['--zones', 'gardes destructrices']
    const argv = ['--graine', 'g', '--nombre', '2', '--tirage-seul']
    expect(await principal([...argv, ...zones], dire, { ...banc(), racine })).toBe(0)
    expect(tire('g')).toEqual(tirer(emplacements(FICHIER, ORIGINE), 'g', 2).map((e) => e.id))

    // Une graine déjà tirée dans tout le code ne se relit pas comme un tirage de zone.
    expect(
      await principal(['--graine', 'tout', ...argv.slice(2)], dire, { ...banc(), racine })
    ).toBe(0)
    expect(await principal(['--graine', 'tout', ...zones], dire, { ...banc(), racine })).toBe(2)
    expect(lignes.at(-1)).toContain('hors de ces zones')
  })

  it('rend le fichier quand un lancement plante', async () => {
    const lancer = async () => {
      throw new Error('plantage')
    }
    await expect(principal(['--graine', 'g'], dire, { ...banc(), racine, lancer })).rejects.toThrow(
      'plantage'
    )
    intact()
  })

  it('rend, au lancement suivant, le fichier laissé cassé par un arrêt brutal', async () => {
    atelier(racine).casser(emplacements(FICHIER, ORIGINE)[0])
    expect(readFileSync(chemin(FICHIER), 'utf8')).not.toBe(ORIGINE)
    // Le processus qui tenait la fiche est mort.
    const fiche = chemin('.autowin-tmp/defauts-injectes/en-cours.json')
    const mort = 2_147_483_646
    writeFileSync(fiche, JSON.stringify({ ...JSON.parse(readFileSync(fiche, 'utf8')), pid: mort }))
    expect(await principal(['--graine', 'g', '--tirage-seul'], dire, { ...banc(), racine })).toBe(0)
    expect(lignes[0]).toContain(FICHIER)
    intact()
  })

  it('refuse si un autre lancement travaille dans la copie', async () => {
    atelier(racine).casser(emplacements(FICHIER, ORIGINE)[0])
    const fiche = chemin('.autowin-tmp/defauts-injectes/en-cours.json')
    writeFileSync(
      fiche,
      JSON.stringify({ ...JSON.parse(readFileSync(fiche, 'utf8')), pid: process.ppid })
    )
    expect(await principal(['--graine', 'g'], dire, { ...banc(), racine })).toBe(2)
    expect(lignes[0]).toContain('un autre lancement')
  })

  it('refuse le dossier partagé, sans rien lancer ni écrire', async () => {
    rmSync(chemin('.git'))
    mkdirSync(chemin('.git'))
    const lancer = async () => expect.unreachable()
    expect(await principal(['--graine', 'g'], dire, { ...banc(), racine, lancer })).toBe(2)
    expect(lignes[0]).toContain('dossier partagé')
    intact()
  })
})
