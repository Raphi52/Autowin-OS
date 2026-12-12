import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  cachesDuPoste,
  cheminDuContenu,
  docker,
  nettoyer,
  octetsDocker,
  passe,
  triDuCacheNpm
} from './gc-caches-outils.mjs'

/*
 * Un poste jetable : %LOCALAPPDATA%, dossier personnel et dépôts factices. Les formes reprennent celles
 * mesurées le 10/12/2026 (cache npm `_cacache` en index-v5/content-v2, cache pip, conteneurs Docker
 * d'un banc arrêté depuis 7 semaines).
 */
const MAINTENANT = new Date(2026, 11, 10, 8, 0, 0).getTime()
const JOUR = 86_400_000

let poste
let ctx
let journal

function fichier(chemin, ageJours, contenu = 'x') {
  mkdirSync(dirname(chemin), { recursive: true })
  writeFileSync(chemin, contenu)
  const quand = new Date(MAINTENANT - ageJours * JOUR)
  utimesSync(chemin, quand, quand)
}

/** Une entrée du cache npm : son fichier d'index (âge = dernière écriture) et son contenu. */
function entreeNpm(cacache, cle, contenu, ageJours) {
  const integrity = `sha512-${createHash('sha512').update(contenu).digest('base64')}`
  fichier(cheminDuContenu(cacache, integrity), 90, contenu)
  const seau = createHash('sha256').update(cle).digest('hex')
  const ligne = JSON.stringify({ key: cle, integrity, time: MAINTENANT, size: contenu.length })
  fichier(
    join(cacache, 'index-v5', seau.slice(0, 2), seau.slice(2, 4), seau.slice(4)),
    ageJours,
    `\nabc\t${ligne}`
  )
  return { integrity, contenu: cheminDuContenu(cacache, integrity) }
}

beforeEach(() => {
  poste = mkdtempSync(join(tmpdir(), 'autowin-gc-caches-'))
  journal = []
  ctx = {
    localAppData: join(poste, 'Local'),
    home: join(poste, 'home'),
    maintenant: MAINTENANT,
    docker: false,
    journal: (l) => journal.push(l),
    executer: () => null
  }
})

describe('cache npm', () => {
  it('retire les entrées non écrites depuis 30 jours et leur contenu, garde un contenu encore cité', () => {
    const cacache = join(ctx.localAppData, 'npm-cache', '_cacache')
    const vieille = entreeNpm(
      cacache,
      'make-fetch-happen:request-cache:https://r/vieux.tgz',
      'vieux',
      45
    )
    const recente = entreeNpm(
      cacache,
      'make-fetch-happen:request-cache:https://r/neuf.tgz',
      'neuf',
      2
    )
    // Même contenu sous deux clés : l'une dort, l'autre sert encore.
    const partagee = entreeNpm(cacache, 'pacote:tarball:partage@1', 'partage', 60)
    entreeNpm(cacache, 'make-fetch-happen:request-cache:https://r/partage.tgz', 'partage', 1)

    const bilan = passe({ ...ctx, nettoyer: true })

    expect(existsSync(vieille.contenu)).toBe(false)
    expect(existsSync(recente.contenu)).toBe(true)
    expect(existsSync(partagee.contenu)).toBe(true)
    expect(triDuCacheNpm(cacache, MAINTENANT - 30 * JOUR).seaux).toEqual([])
    expect(bilan.caches[0]).toMatchObject({ id: 'npm', entreesDormantes: 2, entreesTotales: 4 })
    expect(bilan.nettoyages[0]).toMatchObject({ id: 'npm' })
    expect(bilan.nettoyages[0].libere).toBeGreaterThan(0)
    // Le journal dit le geste AVANT de le faire.
    expect(journal.map((l) => l.geste)).toEqual(['nettoyage', 'fait'])
  })

  it('ne trie pas un cache npm de forme inconnue, et le dit', () => {
    fichier(join(ctx.localAppData, 'npm-cache', '_cacache', 'autre', 'x'), 90)

    const bilan = passe({ ...ctx, nettoyer: true })

    expect(bilan.nettoyages).toEqual([])
    expect(bilan.sondesEnEchec).toEqual([
      { id: 'npm', motif: 'forme inattendue (ni index-v5 ni content-v2) : non trié' }
    ])
    expect(existsSync(join(ctx.localAppData, 'npm-cache', '_cacache', 'autre', 'x'))).toBe(true)
  })
})

describe('caches à fichiers indépendants', () => {
  it('pip et NuGet : seuls les fichiers de plus de 30 jours partent, et rien sans --nettoyer', () => {
    const pip = join(ctx.localAppData, 'pip', 'cache', 'http-v2', 'a', 'b')
    fichier(join(pip, 'vieux.body'), 31, 'xxxx')
    fichier(join(pip, 'neuf.body'), 3, 'yy')
    fichier(join(ctx.localAppData, 'NuGet', 'v3-cache', 'feed', 'list.dat'), 90, 'zz')

    const lecture = passe(ctx)
    expect(lecture.caches.map((c) => [c.id, c.aLiberer])).toEqual([
      ['pip', 4],
      ['nuget-http', 2]
    ])
    expect(existsSync(join(pip, 'vieux.body'))).toBe(true)

    const bilan = passe({ ...ctx, nettoyer: true })
    expect(existsSync(join(pip, 'vieux.body'))).toBe(false)
    expect(existsSync(join(pip, 'neuf.body'))).toBe(true)
    // Le dossier vidé part aussi, jamais la racine du cache.
    expect(existsSync(join(ctx.localAppData, 'NuGet', 'v3-cache', 'feed'))).toBe(false)
    expect(existsSync(join(ctx.localAppData, 'NuGet', 'v3-cache'))).toBe(true)
    expect(bilan.libere).toBe(6)
  })
})

describe('caches qui ont leur commande', () => {
  it('uv passe par « uv cache prune » ; absent, le cache reste et le bilan le dit', () => {
    fichier(join(ctx.localAppData, 'uv', 'cache', 'wheels-v5', 'a.whl'), 90)
    const appels = []
    const executer = (p, a) => {
      appels.push([p, ...a])
      return { code: 0, sortie: '', erreur: '' }
    }

    passe({ ...ctx, nettoyer: true, executer })
    const absent = passe({ ...ctx, nettoyer: true })

    expect(appels).toEqual([['uv', 'cache', 'prune']])
    expect(absent.nettoyages[0].erreur).toBe('uv introuvable : cache laissé tel quel')
  })

  it('verrou tenu par un autre uv : 10 s d’attente, rien de compté comme libéré', () => {
    // 10/12/2026 : `uvx blender-mcp` tenait le verrou ; 300 s d'attente puis 4,6 Go « libérés » à tort.
    fichier(join(ctx.localAppData, 'uv', 'cache', 'archive-v0', 'env', 'python.exe'), 1, 'xxxxx')
    const options = []
    const verrouille = (p, a, o) => {
      options.push(o)
      return { code: 2, sortie: '', erreur: 'error: Timeout (10s) when waiting for lock' }
    }

    const bilan = passe({ ...ctx, nettoyer: true, executer: verrouille })
    const cache = cachesDuPoste(ctx).find((c) => c.id === 'uv')
    const echue = nettoyer(cache, MAINTENANT, {
      journal: () => {},
      executer: verrouille,
      echeance: Date.now() - 1,
      avant: 5
    })

    expect(options[0]).toEqual({ env: { UV_LOCK_TIMEOUT: '10' } })
    expect(bilan.nettoyages[0]).toMatchObject({ id: 'uv', avant: 5, apres: 5, libere: 0 })
    expect(bilan.nettoyages[0].erreur).toMatch(/code 2 error: Timeout \(10s\)/u)
    // Une échéance déjà passée pendant le geste ne fait plus croire à un cache vidé.
    expect(echue).toMatchObject({ apres: 5, libere: 0 })
    expect(bilan.libere).toBe(0)
  })
})

describe('ce qui dort : signalé, jamais retiré', () => {
  it('un outil installé sans écriture depuis 60 jours, un dépôt voisin endormi', () => {
    fichier(join(ctx.home, '.rustup', 'toolchains', 'stable', 'rustc.exe'), 70)
    fichier(join(ctx.home, '.cargo', 'bin', 'cargo.exe'), 65)
    fichier(join(ctx.localAppData, 'ms-playwright', 'chromium-1', 'chrome.exe'), 10)
    const racine = join(poste, 'D')
    fichier(join(racine, 'AutoWinOS', '.git', 'HEAD'), 0)
    fichier(join(racine, 'VieuxProjet', '.git', 'HEAD'), 77)
    fichier(join(racine, 'VieuxProjet', 'index.html'), 77, 'xxx')
    fichier(join(racine, 'ProjetActif', '.git', 'HEAD'), 7)
    const appels = []
    const executer = (p, a) => {
      appels.push([p, ...a])
      return { code: 0, sortie: ' M a.txt\n', erreur: '' }
    }

    const bilan = passe({ ...ctx, nettoyer: true, depot: join(racine, 'AutoWinOS'), executer })

    expect(bilan.dormants).toEqual([
      expect.objectContaining({
        type: 'outil',
        nom: 'Rust (rustup et cargo)',
        ageJours: 65,
        // Marqueur de retrait du /gc (src/shared/marqueur-retrait-gc.ts) : la suite qui recopie cette
        // commande attend l'utilisateur, le mode auto ne l'envoie pas seul.
        commande: '[gc:retrait] rustup self uninstall'
      }),
      expect.objectContaining({
        type: 'depot',
        chemin: join(racine, 'VieuxProjet'),
        ageJours: 77,
        modifications: 1,
        commande: '[gc:retrait] à archiver ou supprimer si tu n’y travailles plus'
      })
    ])
    expect(existsSync(join(ctx.home, '.rustup', 'toolchains', 'stable', 'rustc.exe'))).toBe(true)
    // `git status` sans verrou optionnel : il ne réécrit pas l'index, le dépôt ne rajeunit pas.
    expect(appels).toEqual([
      ['git', '--no-optional-locks', '-C', join(racine, 'VieuxProjet'), 'status', '--porcelain']
    ])
  })
})

describe('réglages des outils dormants', () => {
  // Relecture du 10/12/2026 : retirer un outil en entier emportait settings.xml, credentials.toml…
  it('nomme les réglages et identifiants de l’utilisateur que porte chaque outil', () => {
    fichier(join(ctx.home, '.m2', 'repository', 'a.jar'), 70)
    fichier(join(ctx.home, '.m2', 'settings.xml'), 70)
    fichier(join(ctx.home, '.cargo', 'credentials.toml'), 70)
    fichier(join(ctx.home, '.rustup', 'toolchains', 'x'), 70)
    fichier(join(ctx.localAppData, 'ms-playwright', 'chromium-1', 'chrome.exe'), 70)
    const depot = join(poste, 'D', 'AutoWinOS')
    fichier(join(depot, '.git', 'HEAD'), 0)

    const bilan = passe({
      ...ctx,
      nettoyer: false,
      depot,
      executer: () => ({ code: 0, sortie: '', erreur: '' })
    })

    const reglages = Object.fromEntries(
      bilan.dormants.filter((d) => d.type === 'outil').map((d) => [d.nom, d.reglages])
    )
    expect(reglages).toEqual({
      'Rust (rustup et cargo)': [join(ctx.home, '.cargo', 'credentials.toml')],
      Maven: [join(ctx.home, '.m2', 'settings.xml')],
      'Navigateurs Playwright': []
    })
  })
})

describe('Docker', () => {
  /**
   * Un Docker factice qui rejoue les sorties mesurées le 10/12/2026. `empreintes` : les RepoDigests de
   * chaque image (absente = `[]`, construite sur le poste).
   */
  function dockerFactice(
    appels,
    empreintes = { 'grafana/grafana:latest': ['grafana/grafana@sha256:abc'] }
  ) {
    const json = (...objets) => ({
      code: 0,
      sortie: objets.map((o) => JSON.stringify(o)).join('\n'),
      erreur: ''
    })
    const fini = (jours) => new Date(MAINTENANT - jours * JOUR).toISOString()
    return (programme, args) => {
      appels.push(args.join(' '))
      if (args[0] === 'info') return { code: 0, sortie: '29.7.2', erreur: '' }
      if (args[0] === 'system')
        return json(
          { Type: 'Images', Size: '6.102GB', Reclaimable: '0B (0%)' },
          { Type: 'Local Volumes', Size: '14.27GB', Reclaimable: '0B (0%)' }
        )
      if (args[0] === 'ps') return json({ ID: 'a1' }, { ID: 'b2' })
      // Comme le vrai Docker : SizeRw (ce que le conteneur a écrit hors volume) n'existe qu'avec --size.
      const taille = (octets) => (args.includes('--size') ? { SizeRw: octets } : {})
      if (args[0] === 'inspect')
        return json(
          {
            Name: '/banc-grafana',
            State: { FinishedAt: fini(49) },
            Config: { Image: 'grafana/grafana:latest' },
            Mounts: [{ Type: 'volume', Name: 'grafana-data' }],
            ...taille(4096)
          },
          {
            Name: '/banc-sql',
            State: { FinishedAt: fini(10) },
            Config: { Image: 'mcr.microsoft.com/mssql/server:2022-latest' },
            Mounts: [],
            ...taille(0)
          }
        )
      if (args[0] === 'images')
        return json({ Repository: 'grafana/grafana', Tag: 'latest', Size: '1.91GB' })
      if (args[0] === 'image' && args[1] === 'inspect')
        return { code: 0, sortie: JSON.stringify(empreintes[args.at(-1)] ?? []), erreur: '' }
      return { code: 0, sortie: 'Total reclaimed space: 0B', erreur: '' }
    }
  }
  const options = { maintenant: MAINTENANT, jours: 30, joursDormant: 30, journal: () => {} }

  it('signale un conteneur arrêté depuis 30 jours avec son image et ses volumes, sans le retirer', () => {
    const appels = []

    const bilan = docker({ ...options, executer: dockerFactice(appels), nettoyer: false })

    expect(bilan.dormants).toEqual([
      {
        type: 'conteneur-docker',
        nom: 'banc-grafana',
        image: 'grafana/grafana:latest',
        // Troisième relecture du 10/12/2026 : la question ne compte l'image que si elle se re-télécharge.
        imageDuRegistre: true,
        tailleImage: 1_910_000_000,
        ageJours: 49,
        finiLe: new Date(MAINTENANT - 49 * JOUR).toISOString(),
        // Relecture du 10/12/2026 : sans --size, ce qu'un conteneur a écrit hors volume n'était jamais lu.
        ecritDansLeConteneur: 4096,
        volumes: ['grafana-data'],
        commande: '[gc:retrait] docker rm banc-grafana'
      }
    ])
    expect(bilan.occupation[0]).toEqual({ type: 'Images', taille: 6_102_000_000, recuperable: 0 })
    expect(appels.some((a) => a.startsWith('rm') || a.includes('volume'))).toBe(false)
  })

  it('image construite sur le poste (aucune empreinte) ou illisible : relevée comme telle', () => {
    expect(
      docker({ ...options, executer: dockerFactice([], {}), nettoyer: false }).dormants[0]
    ).toMatchObject({ imageDuRegistre: false })
    const muet = dockerFactice([])
    const sansImage = (programme, args) =>
      args[0] === 'image' ? { code: 1, sortie: '', erreur: 'No such image' } : muet(programme, args)
    expect(docker({ ...options, executer: sansImage, nettoyer: false }).dormants[0]).toMatchObject({
      imageDuRegistre: null
    })
  })

  it('avec --nettoyer : vieux cache de construction et images orphelines seulement, jamais un volume', () => {
    const appels = []

    docker({ ...options, executer: dockerFactice(appels), nettoyer: true })

    expect(appels).toContain('builder prune -f --filter until=720h')
    expect(appels).toContain('image prune -f')
    expect(appels.some((a) => /volume|system prune|image prune -a|\brm\b/u.test(a))).toBe(false)
  })

  it('Docker arrêté ou absent : rien n’est tenté', () => {
    expect(docker({ ...options, executer: () => null })).toEqual({ etat: 'absent' })
    const arrete = () => ({ code: 1, sortie: '', erreur: 'daemon not running' })
    expect(docker({ ...options, executer: arrete })).toEqual({
      etat: 'arrete',
      motif: 'daemon not running'
    })
  })

  it('lit les tailles de docker system df', () => {
    expect(['6.102GB', '563.4MB', '0B', 'n/a'].map(octetsDocker)).toEqual([
      6_102_000_000, 563_400_000, 0, 0
    ])
  })
})

describe('journal', () => {
  it('chaque nettoyage écrit sa ligne avant et après, avec ce qui a été libéré', () => {
    fichier(join(ctx.localAppData, 'pip', 'cache', 'vieux.body'), 40, 'xxxx')
    const chemin = join(poste, 'gc-caches.jsonl')
    const ecrire = (l) => writeFileSync(chemin, `${JSON.stringify(l)}\n`, { flag: 'a' })

    passe({ ...ctx, nettoyer: true, journal: ecrire })

    const lignes = readFileSync(chemin, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(lignes).toEqual([
      expect.objectContaining({ geste: 'nettoyage', id: 'pip', avant: 4 }),
      expect.objectContaining({
        geste: 'fait',
        id: 'pip',
        avant: 4,
        apres: 0,
        libere: 4,
        echecs: 0
      })
    ])
  })
})
