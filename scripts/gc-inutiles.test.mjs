import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { etatGit, proposer, retirer } from './gc-inutiles.mjs'

/*
 * Un poste factice : des copies git posées à la main (`.git` fichier = copie liée à un dépôt, `.git`
 * dossier = clone) et un `executer` qui répond comme git et docker. Les dates se règlent par
 * `utimes` : l'âge est lu sur les fichiers, comme au `/gc`.
 */
const MAINTENANT = Date.UTC(2026, 11, 10, 8)
const JOUR = 86_400_000

let racine
let donnees

/** Une copie git : `genre` 'liee' (fichier `.git`) ou 'clone' (dossier `.git`), vieillie de `ageJours`. */
function copie(nom, { genre = 'liee', ageJours = 20, octets = 1000 } = {}) {
  const dossier = join(racine, nom)
  mkdirSync(join(dossier, 'src'), { recursive: true })
  const date = new Date(MAINTENANT - ageJours * JOUR)
  const fichier = join(dossier, 'src', 'a.txt')
  writeFileSync(fichier, 'x'.repeat(octets))
  utimesSync(fichier, date, date)
  if (genre === 'liee') {
    const lien = join(dossier, '.git')
    writeFileSync(lien, 'gitdir: D:/depot/.git/worktrees/x\n')
    utimesSync(lien, date, date)
  } else mkdirSync(join(dossier, '.git'))
  return dossier
}

/**
 * Un git et un docker factices. La clé d'une réponse est `<cmd> <dossier>|<arguments>` : le dossier
 * est le dernier segment du `-C`, vide sans `-C` ; `--no-optional-locks` est ignoré. Toute commande
 * lancée est notée dans `lancees`, sous cette même clé.
 */
function faux(reponses = {}) {
  const lancees = []
  const executer = (cmd, args) => {
    const utiles = args.filter((a) => a !== '--no-optional-locks')
    const iC = utiles.indexOf('-C')
    const ou = iC >= 0 ? utiles[iC + 1].split(/[\\/]/u).pop() : ''
    const reste = iC >= 0 ? [...utiles.slice(0, iC), ...utiles.slice(iC + 2)] : utiles
    const cle = `${cmd} ${ou}|${reste.join(' ')}`
    lancees.push(cle)
    const r = reponses[cle]
    return r
      ? { code: r.code ?? 0, sortie: r.sortie ?? '', erreur: r.erreur ?? '' }
      : { code: 0, sortie: '', erreur: '' }
  }
  return { executer, lancees }
}

/** Git d'une copie liée propre, sur une branche (la branche survit à la copie). */
const lieePropre = (nom) => ({
  [`git ${nom}|status --porcelain`]: { sortie: '' },
  [`git ${nom}|rev-parse --abbrev-ref HEAD`]: { sortie: 'autowin/tache\n' },
  [`git ${nom}|rev-parse --path-format=absolute --git-common-dir`]: { sortie: 'D:/depot/.git\n' }
})

/** Git d'un clone propre dont tout est poussé. */
const clonePropre = (nom) => ({
  [`git ${nom}|status --porcelain`]: { sortie: '' },
  [`git ${nom}|remote`]: { sortie: 'origin\n' },
  [`git ${nom}|rev-list --count --branches --tags --not --remotes`]: { sortie: '0\n' },
  [`git ${nom}|rev-parse --abbrev-ref HEAD`]: { sortie: 'main\n' },
  [`git ${nom}|stash list`]: { sortie: '' }
})

/** Date de fin d'un conteneur arrêté du banc, telle que le relevé l'a lue. */
const FINI = '2026-10-20T08:00:00Z'

/** Réponse de `docker inspect --size` pour un conteneur : arrêté à FINI, rien d'écrit hors volume. */
const inspecte = (nom, etat = {}, ecrit = 0) => ({
  [`docker |inspect --size --format {{json .}} ${nom}`]: {
    sortie: JSON.stringify({
      State: { Status: 'exited', FinishedAt: FINI, ...etat },
      SizeRw: ecrit
    })
  }
})

/** Réponse de `docker image inspect` : les empreintes de registre de l'image (`[]` = construite ici). */
const empreinte = (image, empreintes) => ({
  [`docker |image inspect --format {{json .RepoDigests}} ${image}`]: {
    sortie: JSON.stringify(empreintes)
  }
})

const inventaire = (...chemins) => ({
  aVerifier: chemins.map((chemin) => ({
    chemin,
    zone: 'brouillons',
    taille: 1000,
    motif: 'copie git : son tri relève de /git'
  }))
})

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'gc-inutiles-'))
  donnees = join(racine, 'donnees')
  mkdirSync(join(donnees, 'autowin-os'), { recursive: true })
})

describe('etatGit — une copie ne part que si rien ne se perd', () => {
  it('copie liée propre sur une branche : rien ne se perd', () => {
    const c = copie('conv-1')
    const { executer } = faux(lieePropre('conv-1'))
    expect(etatGit(c, executer)).toMatchObject({
      genre: 'liee',
      motif: null,
      depotCommun: 'D:/depot/.git'
    })
  })

  it('modifications non commitées : refusée, avec leur nombre', () => {
    const c = copie('conv-1')
    const { executer } = faux({
      'git conv-1|status --porcelain': { sortie: ' M a.txt\n?? b.txt\n' }
    })
    expect(etatGit(c, executer).motif).toBe('2 modification(s) non commitée(s)')
  })

  it('copie liée détachée sur des commits que rien d’autre ne porte : refusée', () => {
    const c = copie('conv-1')
    const { executer } = faux({
      ...lieePropre('conv-1'),
      'git conv-1|rev-parse --abbrev-ref HEAD': { sortie: 'HEAD\n' },
      'git conv-1|for-each-ref --contains HEAD --count=1 --format=%(refname)': { sortie: '' }
    })
    expect(etatGit(c, executer).motif).toMatch(/commits que seule cette copie porte/u)
  })

  it('copie liée détachée sur un commit déjà dans une branche : rien ne se perd', () => {
    const c = copie('conv-1')
    const { executer } = faux({
      ...lieePropre('conv-1'),
      'git conv-1|rev-parse --abbrev-ref HEAD': { sortie: 'HEAD\n' },
      'git conv-1|for-each-ref --contains HEAD --count=1 --format=%(refname)': {
        sortie: 'refs/heads/main\n'
      }
    })
    expect(etatGit(c, executer).motif).toBeNull()
  })

  it('clone sans dépôt distant : refusé, c’est la seule copie', () => {
    const c = copie('clone-1', { genre: 'clone' })
    const { executer } = faux({ ...clonePropre('clone-1'), 'git clone-1|remote': { sortie: '' } })
    expect(etatGit(c, executer).motif).toMatch(/aucun dépôt distant/u)
  })

  it('clone avec des commits non poussés : refusé', () => {
    const c = copie('clone-1', { genre: 'clone' })
    const { executer } = faux({
      ...clonePropre('clone-1'),
      'git clone-1|rev-list --count --branches --tags --not --remotes': { sortie: '3\n' }
    })
    expect(etatGit(c, executer).motif).toBe('3 commit(s) non poussé(s)')
  })

  it('clone avec une remise de côté : refusé', () => {
    const c = copie('clone-1', { genre: 'clone' })
    const { executer } = faux({
      ...clonePropre('clone-1'),
      'git clone-1|stash list': { sortie: 'stash@{0}: WIP\n' }
    })
    expect(etatGit(c, executer).motif).toMatch(/remise de côté/u)
  })

  it('git en échec : refusée, on ne conclut pas sur une lecture ratée', () => {
    const c = copie('conv-1')
    const { executer } = faux({ 'git conv-1|status --porcelain': { code: 128, erreur: 'fatal' } })
    expect(etatGit(c, executer).motif).toMatch(/git illisible/u)
  })

  // Relecture du 10/12/2026 : D:\PortailNouvelArrivant, « propre, tout poussé : se re-clone », portait
  // un `.env` et `data/portail.db` que git ignore ; un re-clone ne les rend pas.
  it('fichiers ignorés par git hors construction : refusée, avec leurs noms', () => {
    const c = copie('Portail', { genre: 'clone' })
    const { executer } = faux({
      ...clonePropre('Portail'),
      'git Portail|status --porcelain --ignored -z': {
        sortie: '!! .env\0!! .next/\0!! data/portail.db\0!! node_modules/\0'
      }
    })
    const { motif } = etatGit(c, executer)
    expect(motif).toMatch(/2 fichier\(s\) ignoré\(s\) par git/u)
    expect(motif).toMatch(/\.env, data\/portail\.db/u)
    expect(motif).not.toMatch(/node_modules|\.next/u)
  })

  it('seuls des dossiers de construction ignorés : rien ne se perd', () => {
    const c = copie('conv-1')
    const { executer } = faux({
      ...lieePropre('conv-1'),
      'git conv-1|status --porcelain --ignored -z': {
        sortie: '!! node_modules/\0!! src/App/bin/\0!! src/App/obj/\0!! .vs/\0!! dist/\0'
      }
    })
    expect(etatGit(c, executer).motif).toBeNull()
  })
})

describe('proposer — une seule liste de ce qui est gros et inutile', () => {
  it('copies git : propre et calme proposée, récente ignorée, modifiée refusée avec motif', () => {
    const propre = copie('conv-1', { ageJours: 20 })
    const recente = copie('conv-2', { ageJours: 2 })
    const modifiee = copie('conv-3', { ageJours: 20 })
    const { executer } = faux({
      ...lieePropre('conv-1'),
      ...lieePropre('conv-2'),
      'git conv-3|status --porcelain': { sortie: ' M a.txt\n' }
    })
    const bilan = proposer({
      inventaire: inventaire(propre, recente, modifiee),
      maintenant: MAINTENANT,
      executer
    })
    expect(bilan.propositions.map((p) => p.chemin)).toEqual([propre])
    expect(bilan.propositions[0]).toMatchObject({
      type: 'copie-git',
      geste: 'corbeille',
      ageJours: 20
    })
    expect(bilan.propositions[0].id).toMatch(/^[0-9a-f]{8}$/u)
    expect(bilan.refusees).toEqual([
      expect.objectContaining({ chemin: modifiee, motif: '1 modification(s) non commitée(s)' })
    ])
  })

  // Forme lue le 10/12 : `.autowin-tmp/conv-2246/{rv3,cap}/.git`, à côté des brouillons du fil.
  it('brouillon qui range ses copies git plus bas : proposé entier si toutes sont sauvegardées', () => {
    const brouillon = join(racine, 'conv-9')
    mkdirSync(brouillon)
    const a = copie(join('conv-9', 'rv3'))
    const b = copie(join('conv-9', 'outils', 'cap'), { genre: 'clone' })
    const { executer } = faux({ ...lieePropre('rv3'), ...clonePropre('cap') })
    const bilan = proposer({ inventaire: inventaire(brouillon), maintenant: MAINTENANT, executer })
    expect(bilan.propositions).toEqual([
      expect.objectContaining({
        chemin: brouillon,
        copies: [b, a],
        depotsCommuns: ['D:/depot/.git']
      })
    ])
    expect(bilan.propositions[0].quoi).toMatch(/2 copie\(s\) git/u)
  })

  it('brouillon dont UNE copie porte du travail : refusé, avec la copie fautive', () => {
    const brouillon = join(racine, 'conv-9')
    mkdirSync(brouillon)
    copie(join('conv-9', 'rv3'))
    copie(join('conv-9', 'cap'))
    const { executer } = faux({
      ...lieePropre('rv3'),
      'git cap|status --porcelain': { sortie: ' M x\n' }
    })
    const bilan = proposer({ inventaire: inventaire(brouillon), maintenant: MAINTENANT, executer })
    expect(bilan.propositions).toEqual([])
    expect(bilan.refusees[0].motif).toBe('cap : 1 modification(s) non commitée(s)')
  })

  it('ne propose jamais les copies que l’app gère elle-même (copies-de-taches) ni un autre motif', () => {
    const c = copie('run-1')
    const { executer } = faux(lieePropre('run-1'))
    const bilan = proposer({
      inventaire: {
        aVerifier: [
          {
            chemin: c,
            zone: 'copies-de-taches',
            taille: 9,
            motif: 'copie git : son tri relève de /git'
          },
          {
            chemin: c,
            zone: 'temp-windows',
            taille: 9,
            motif: 'disque virtuel : peut être monté (WSL, Docker)'
          }
        ]
      },
      maintenant: MAINTENANT,
      executer
    })
    expect(bilan.propositions).toEqual([])
  })

  it('dormants du /gc : outil et conteneur proposés, dépôt modifié refusé, volume Docker gardé', () => {
    const outil = join(racine, 'ms-playwright')
    mkdirSync(outil)
    const { executer } = faux()
    const bilan = proposer({
      caches: {
        dormants: [
          {
            type: 'outil',
            nom: 'Navigateurs Playwright',
            chemins: [outil],
            taille: 740,
            ageJours: 77,
            reglages: []
          },
          {
            type: 'conteneur-docker',
            nom: 'banc-grafana',
            image: 'grafana/grafana:11',
            tailleImage: 500,
            ageJours: 51,
            ecritDansLeConteneur: 0,
            volumes: ['grafana-data']
          },
          { type: 'depot', chemin: 'D:/VieuxProjet', taille: 9, ageJours: 90, modifications: 50 }
        ]
      },
      maintenant: MAINTENANT,
      executer
    })
    expect(bilan.propositions.map((p) => p.type)).toEqual(['outil', 'conteneur-docker'])
    expect(bilan.propositions[1].geste).toBe('docker')
    expect(bilan.propositions[1].garde).toMatch(/grafana-data/u)
    expect(bilan.refusees).toEqual([
      expect.objectContaining({
        chemin: 'D:/VieuxProjet',
        motif: '50 modification(s) non commitée(s)'
      })
    ])
  })

  // Relecture du 10/12/2026 : `docker rm` n'a pas de corbeille ; ce que le conteneur a écrit hors de
  // ses volumes partirait avec lui.
  it('conteneur qui a écrit hors de ses volumes, ou dont on ne sait pas le lire : refusé', () => {
    const { executer } = faux()
    const conteneur = (nom, ecrit) => ({
      type: 'conteneur-docker',
      nom,
      image: `img/${nom}:1`,
      tailleImage: 10,
      ageJours: 51,
      ...(ecrit === undefined ? {} : { ecritDansLeConteneur: ecrit })
    })
    const bilan = proposer({
      caches: {
        dormants: [conteneur('base', 52_428_800), conteneur('muet'), conteneur('vide', 4096)]
      },
      maintenant: MAINTENANT,
      executer
    })
    expect(bilan.propositions.map((p) => p.nom)).toEqual(['vide'])
    expect(bilan.propositions[0].preuve).toMatch(/rien d’écrit hors volume/u)
    expect(bilan.refusees).toEqual([
      expect.objectContaining({ nom: 'base', motif: expect.stringMatching(/50 Mo écrits/u) }),
      expect.objectContaining({ nom: 'muet', motif: expect.stringMatching(/illisible/u) })
    ])
  })

  // Relecture du 10/12/2026 : « se réinstalle » ne rend ni settings.xml ni credentials.toml.
  it('outil qui porte des réglages ou identifiants, ou dont on ne les a pas relus : refusé', () => {
    const m2 = join(racine, '.m2')
    const hf = join(racine, 'huggingface')
    mkdirSync(m2)
    mkdirSync(hf)
    const { executer } = faux()
    const bilan = proposer({
      caches: {
        dormants: [
          {
            type: 'outil',
            nom: 'Maven',
            chemins: [m2],
            taille: 9,
            ageJours: 70,
            reglages: [join(m2, 'settings.xml')]
          },
          { type: 'outil', nom: 'Modèles Hugging Face', chemins: [hf], taille: 8, ageJours: 70 }
        ]
      },
      maintenant: MAINTENANT,
      executer
    })
    expect(bilan.propositions).toEqual([])
    expect(bilan.refusees).toEqual([
      expect.objectContaining({ type: 'outil', motif: expect.stringMatching(/settings\.xml/u) }),
      expect.objectContaining({ type: 'outil', motif: expect.stringMatching(/pas relus/u) })
    ])
  })

  it('dépôt dormant propre et tout poussé : proposé', () => {
    const depot = copie('Vieux', { genre: 'clone', ageJours: 90 })
    const { executer } = faux(clonePropre('Vieux'))
    const bilan = proposer({
      caches: {
        dormants: [{ type: 'depot', chemin: depot, taille: 5, ageJours: 90, modifications: 0 }]
      },
      maintenant: MAINTENANT,
      executer
    })
    expect(bilan.propositions).toEqual([expect.objectContaining({ type: 'depot', chemin: depot })])
  })

  it('dépôt dormant qui porte un .env ignoré par git : refusé, jamais « se re-clone »', () => {
    const depot = copie('Portail', { genre: 'clone', ageJours: 90 })
    const { executer } = faux({
      ...clonePropre('Portail'),
      'git Portail|status --porcelain --ignored -z': { sortie: '!! .env\0' }
    })
    const bilan = proposer({
      caches: {
        dormants: [{ type: 'depot', chemin: depot, taille: 5, ageJours: 90, modifications: 0 }]
      },
      maintenant: MAINTENANT,
      executer
    })
    expect(bilan.propositions).toEqual([])
    expect(bilan.refusees).toEqual([
      expect.objectContaining({ chemin: depot, motif: expect.stringMatching(/ignoré.*\.env/u) })
    ])
  })

  it('totalise la place et trie du plus gros au plus petit', () => {
    const petite = copie('conv-1', { octets: 10 })
    const grosse = copie('conv-2', { octets: 5000 })
    const { executer } = faux({ ...lieePropre('conv-1'), ...lieePropre('conv-2') })
    const bilan = proposer({
      inventaire: inventaire(petite, grosse),
      maintenant: MAINTENANT,
      executer
    })
    expect(bilan.propositions.map((p) => p.chemin)).toEqual([grosse, petite])
    expect(bilan.total).toBe(bilan.propositions.reduce((s, p) => s + p.taille, 0))
  })
})

describe('retirer — seulement ce qui a été choisi, revérifié juste avant', () => {
  const ctx = (executer, journal, montrees) => ({
    executer,
    journal,
    montrees: montrees?.map((p) => p.id),
    maintenant: MAINTENANT,
    donnees,
    localAppData: undefined
  })

  it('« tout » : copie en corbeille (manifeste écrit), puis le registre du dépôt nettoyé', () => {
    const c = copie('conv-1')
    const { executer, lancees } = faux(lieePropre('conv-1'))
    const lignes = []
    const { propositions } = proposer({
      inventaire: inventaire(c),
      maintenant: MAINTENANT,
      executer
    })
    const bilan = retirer(
      propositions,
      'tout',
      ctx(executer, (l) => lignes.push(l), propositions)
    )
    expect(bilan.echecs).toEqual([])
    expect(existsSync(c)).toBe(false)
    const jour = readdirSync(join(donnees, 'gc-corbeille'))[0]
    expect(readFileSync(join(donnees, 'gc-corbeille', jour, 'MANIFEST.txt'), 'utf8')).toContain(c)
    expect(lancees).toContain('git |--git-dir=D:/depot/.git worktree prune')
    expect(lignes[0]).toMatchObject({ geste: 'retrait', chemin: c })
    // Relecture du 10/12/2026 : en corbeille, rien n'est encore libéré sur le disque.
    expect(bilan).not.toHaveProperty('libere')
    expect(bilan.enCorbeille).toBe(propositions[0].taille)
    expect(bilan.supprimeDansDocker).toBe(0)
  })

  it('une liste d’ids : le reste ne bouge pas', () => {
    const a = copie('conv-1')
    const b = copie('conv-2')
    const { executer } = faux({ ...lieePropre('conv-1'), ...lieePropre('conv-2') })
    const { propositions } = proposer({
      inventaire: inventaire(a, b),
      maintenant: MAINTENANT,
      executer
    })
    const idA = propositions.find((p) => p.chemin === a).id
    retirer(
      propositions,
      [idA],
      ctx(executer, () => {})
    )
    expect(existsSync(a)).toBe(false)
    expect(existsSync(b)).toBe(true)
  })

  it('brouillon : chaque copie revérifiée, et une seule modifiée garde tout le brouillon', () => {
    const brouillon = join(racine, 'conv-9')
    mkdirSync(brouillon)
    copie(join('conv-9', 'rv3'))
    copie(join('conv-9', 'cap'))
    const reponses = { ...lieePropre('rv3'), ...lieePropre('cap') }
    const { executer } = faux(reponses)
    const { propositions } = proposer({
      inventaire: inventaire(brouillon),
      maintenant: MAINTENANT,
      executer
    })
    reponses['git cap|status --porcelain'] = { sortie: '?? nouveau.txt\n' }
    const bilan = retirer(
      propositions,
      'tout',
      ctx(executer, () => {}, propositions)
    )
    expect(existsSync(brouillon)).toBe(true)
    expect(bilan.echecs[0].motif).toMatch(/a changé depuis la question : cap : 1 modification/u)
  })

  it('une copie modifiée depuis la question reste en place', () => {
    const c = copie('conv-1')
    const reponses = lieePropre('conv-1')
    const { executer } = faux(reponses)
    const { propositions } = proposer({
      inventaire: inventaire(c),
      maintenant: MAINTENANT,
      executer
    })
    reponses['git conv-1|status --porcelain'] = { sortie: ' M a.txt\n' }
    const bilan = retirer(
      propositions,
      'tout',
      ctx(executer, () => {}, propositions)
    )
    expect(existsSync(c)).toBe(true)
    expect(bilan.echecs).toEqual([
      expect.objectContaining({
        chemin: c,
        motif: expect.stringMatching(/a changé depuis la question/u)
      })
    ])
  })

  it('conteneur Docker : retiré, puis son image si plus rien ne s’en sert ; jamais son volume', () => {
    const { executer, lancees } = faux({
      ...inspecte('otel'),
      ...empreinte('otel/col:1', ['otel/col@sha256:abc'])
    })
    const { propositions } = proposer({
      caches: {
        dormants: [
          {
            type: 'conteneur-docker',
            nom: 'otel',
            image: 'otel/col:1',
            imageDuRegistre: true,
            tailleImage: 9,
            ageJours: 51,
            finiLe: FINI,
            ecritDansLeConteneur: 0,
            volumes: ['v1']
          }
        ]
      },
      maintenant: MAINTENANT,
      executer
    })
    const bilan = retirer(
      propositions,
      'tout',
      ctx(executer, () => {}, propositions)
    )
    expect(bilan.echecs).toEqual([])
    expect(lancees.filter((l) => l.startsWith('docker'))).toEqual([
      'docker |inspect --size --format {{json .}} otel',
      'docker |rm otel',
      'docker |ps -a -q --filter ancestor=otel/col:1',
      'docker |image inspect --format {{json .RepoDigests}} otel/col:1',
      'docker |rmi otel/col:1'
    ])
    // L'image part dans le disque virtuel de Docker : ni corbeille, ni place rendue au disque de Windows.
    expect(bilan.supprimeDansDocker).toBe(9)
    expect(bilan.enCorbeille).toBe(0)
  })

  // Seconde relecture du 10/12/2026 : « l'image se re-télécharge » n'est vrai que pour une image
  // venue d'un registre. Construite sur le poste, elle n'a pas d'empreinte : `docker rmi` la perdrait.
  it('image sans empreinte au moment du retrait : gardée, avec une note', () => {
    const { executer, lancees } = faux({ ...inspecte('otel'), ...empreinte('otel/col:1', []) })
    const { propositions } = proposer({
      caches: {
        dormants: [
          {
            type: 'conteneur-docker',
            nom: 'otel',
            image: 'otel/col:1',
            // Le relevé l'a lue venue d'un registre ; le retrait la relit quand même avant `docker rmi`.
            imageDuRegistre: true,
            tailleImage: 9,
            ageJours: 51,
            finiLe: FINI,
            ecritDansLeConteneur: 0
          }
        ]
      },
      maintenant: MAINTENANT,
      executer
    })
    const bilan = retirer(
      propositions,
      'tout',
      ctx(executer, () => {}, propositions)
    )
    expect(lancees).toContain('docker |rm otel')
    expect(lancees).not.toContain('docker |rmi otel/col:1')
    expect(bilan.notes).toEqual([
      expect.stringMatching(/otel\/col:1 gardée : construite sur le poste/u)
    ])
    expect(bilan.supprimeDansDocker).toBe(0)
  })

  // Troisième relecture du 10/12/2026 : la question annonçait « et son image » et comptait sa taille,
  // alors qu'une image construite sur le poste est gardée au retrait. Le chiffre montré était trop gros.
  it('image construite sur le poste : la question ne l’annonce pas et ne compte pas sa taille', () => {
    const { executer } = faux()
    const conteneur = (nom, imageDuRegistre) => ({
      type: 'conteneur-docker',
      nom,
      image: `img/${nom}:1`,
      ...(imageDuRegistre === undefined ? {} : { imageDuRegistre }),
      tailleImage: 500_000_000,
      ageJours: 51,
      finiLe: FINI,
      ecritDansLeConteneur: 4096
    })
    const bilan = proposer({
      caches: {
        dormants: [conteneur('registre', true), conteneur('local', false), conteneur('illisible')]
      },
      maintenant: MAINTENANT,
      executer
    })
    const parNom = Object.fromEntries(bilan.propositions.map((p) => [p.nom, p]))
    expect(parNom.registre).toMatchObject({
      taille: 500_000_000,
      quoi: expect.stringMatching(/et son image/u)
    })
    for (const nom of ['local', 'illisible']) {
      expect(parNom[nom].quoi).not.toMatch(/et son image/u)
      expect(parNom[nom].quoi).toMatch(/image img\/\w+:1 gardée/u)
      expect(parNom[nom]).toMatchObject({ taille: 4096, garderImage: true })
    }
    expect(bilan.total).toBe(500_000_000 + 2 * 4096)
  })

  it('image annoncée gardée : le retrait ne la relit ni ne la supprime', () => {
    const { executer, lancees } = faux({
      ...inspecte('local'),
      ...empreinte('img/local:1', ['img/local@sha256:abc'])
    })
    const { propositions } = proposer({
      caches: {
        dormants: [
          {
            type: 'conteneur-docker',
            nom: 'local',
            image: 'img/local:1',
            imageDuRegistre: false,
            tailleImage: 9,
            ageJours: 51,
            finiLe: FINI,
            ecritDansLeConteneur: 0
          }
        ]
      },
      maintenant: MAINTENANT,
      executer
    })
    const bilan = retirer(
      propositions,
      'tout',
      ctx(executer, () => {}, propositions)
    )
    expect(lancees).toContain('docker |rm local')
    expect(lancees.some((l) => /image inspect|rmi/u.test(l))).toBe(false)
    expect(bilan.notes).toEqual([expect.stringMatching(/img\/local:1 gardée, comme annoncé/u)])
    expect(bilan.supprimeDansDocker).toBe(0)
  })

  it('une image encore servie par un autre conteneur reste', () => {
    const { executer, lancees } = faux({
      ...inspecte('otel'),
      'docker |ps -a -q --filter ancestor=otel/col:1': { sortie: 'abc123\n' }
    })
    const { propositions } = proposer({
      caches: {
        dormants: [
          {
            type: 'conteneur-docker',
            nom: 'otel',
            image: 'otel/col:1',
            tailleImage: 9,
            ageJours: 51,
            finiLe: FINI,
            ecritDansLeConteneur: 0
          }
        ]
      },
      maintenant: MAINTENANT,
      executer
    })
    const bilan = retirer(
      propositions,
      'tout',
      ctx(executer, () => {}, propositions)
    )
    expect(lancees).not.toContain('docker |rmi otel/col:1')
    expect(bilan.supprimeDansDocker).toBe(0)
  })

  it('conteneur relancé ou qui a écrit depuis la question : il reste, rien n’est retiré', () => {
    const dormant = (nom) => ({
      type: 'conteneur-docker',
      nom,
      image: `img/${nom}:1`,
      tailleImage: 9,
      ageJours: 51,
      finiLe: FINI,
      ecritDansLeConteneur: 0
    })
    const { executer, lancees } = faux({
      ...inspecte('relance', { Status: 'running' }),
      ...inspecte('rearrete', { FinishedAt: '2026-12-10T07:00:00Z' }),
      ...inspecte('ecrit', {}, 52_428_800)
    })
    const { propositions } = proposer({
      caches: { dormants: [dormant('relance'), dormant('rearrete'), dormant('ecrit')] },
      maintenant: MAINTENANT,
      executer
    })
    const bilan = retirer(
      propositions,
      'tout',
      ctx(executer, () => {}, propositions)
    )
    expect(lancees.some((l) => l.includes('|rm '))).toBe(false)
    expect(bilan.echecs.map((e) => e.motif)).toEqual([
      expect.stringMatching(/a changé depuis la question : .*running/u),
      expect.stringMatching(/a changé depuis la question : .*relancé/u),
      expect.stringMatching(/a changé depuis la question : .*50 Mo écrits/u)
    ])
  })

  // Relecture du 10/12/2026 : « tout » retirait la liste recalculée à la réponse, pas celle montrée.
  it('« tout » sans la liste montrée à la question : refusé, rien ne bouge', () => {
    const c = copie('conv-1')
    const { executer } = faux(lieePropre('conv-1'))
    const { propositions } = proposer({
      inventaire: inventaire(c),
      maintenant: MAINTENANT,
      executer
    })
    expect(() =>
      retirer(
        propositions,
        'tout',
        ctx(executer, () => {})
      )
    ).toThrow(/liste montrée/u)
    expect(existsSync(c)).toBe(true)
  })

  it('« tout » : ce qui n’a pas été montré reste, ce qui a été montré et n’est plus proposable le dit', () => {
    const montree = copie('conv-1')
    const partie = copie('conv-2')
    const { executer } = faux({ ...lieePropre('conv-1'), ...lieePropre('conv-2') })
    const question = proposer({
      inventaire: inventaire(montree, partie),
      maintenant: MAINTENANT,
      executer
    }).propositions
    // Entre la question et la réponse : conv-2 a disparu, conv-3 a atteint ses 7 jours calmes.
    const nouvelle = copie('conv-3')
    const reponse = faux({ ...lieePropre('conv-1'), ...lieePropre('conv-3') })
    const { propositions } = proposer({
      inventaire: inventaire(montree, nouvelle),
      maintenant: MAINTENANT,
      executer: reponse.executer
    })
    const bilan = retirer(
      propositions,
      'tout',
      ctx(reponse.executer, () => {}, question)
    )
    expect(existsSync(montree)).toBe(false)
    expect(existsSync(nouvelle)).toBe(true)
    expect(bilan.notes).toEqual([expect.stringMatching(/pas dans la liste montrée/u)])
    expect(bilan.echecs).toEqual([
      expect.objectContaining({ motif: expect.stringMatching(/n’est plus proposable/u) })
    ])
  })

  it('un id inconnu est refusé, rien ne bouge', () => {
    const c = copie('conv-1')
    const { executer } = faux(lieePropre('conv-1'))
    const { propositions } = proposer({
      inventaire: inventaire(c),
      maintenant: MAINTENANT,
      executer
    })
    expect(() =>
      retirer(
        propositions,
        ['deadbeef'],
        ctx(executer, () => {})
      )
    ).toThrow(/inconnu/u)
    expect(existsSync(c)).toBe(true)
  })
})
