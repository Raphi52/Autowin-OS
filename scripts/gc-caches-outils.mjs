#!/usr/bin/env node
/**
 * LES CACHES DES OUTILS, ET CE QUI DORT SUR LE POSTE, POUR LE `/gc` (2026-12-10).
 *
 * Mesuré le 10/12/2026 sur le poste de dev : le `/gc` pesait les restes d'Autowin, pas ceux des outils —
 * 8,9 Go de cache npm dont 1 832 entrées sur 2 119 n'avaient pas été écrites depuis 30 jours, 4,6 Go de
 * cache uv, 0,7 Go de pip, des images Docker d'un banc arrêté depuis 7 semaines, Rust et les
 * navigateurs Playwright intouchés depuis 50 à 77 jours.
 *
 * DEUX RÈGLES, parce que tout ne se rattrape pas de la même façon :
 *  1. UN CACHE D'OUTIL se re-télécharge tout seul. Ce qui n'y a pas servi depuis `--jours` (30) part
 *     DIRECTEMENT, sans corbeille : elle garderait la place 14 jours pour un contenu que le réseau rend.
 *     Décision de l'utilisateur du 10/12/2026 (« que ça nettoie tout »). La commande de l'outil quand elle
 *     sait trier (`uv cache prune`, `docker builder prune`, images Docker orphelines), sinon l'âge :
 *     fichier par fichier pour un cache à fichiers indépendants (pip, NuGet, electron, yarn), entrée par
 *     entrée pour npm (une entrée = son fichier d'index ; son contenu part s'il n'est plus cité).
 *  2. CE QUI NE SE RE-TÉLÉCHARGE PAS SANS PERTE — conteneurs Docker arrêtés, outils installés, dépôts
 *     de code — est seulement SIGNALÉ dans `dormants`, avec sa taille, son âge et la commande : la
 *     décision revient à l'utilisateur. Aucun volume Docker n'est jamais touché. Chaque commande porte le
 *     marqueur de retrait du `/gc` (`[gc:retrait]`, src/shared/marqueur-retrait-gc.ts) : recopiée dans
 *     une suite, elle attend l'utilisateur, le mode auto ne l'envoie jamais seul.
 *
 * Chaque nettoyage a sa ligne dans `<données>/autowin-os/gc-caches.jsonl`, écrite AVANT le geste.
 *
 * Usage, depuis le dépôt Autowin :
 *   node --no-warnings scripts/gc-caches-outils.mjs [--nettoyer] [--jours 30] [--donnees <chemin>]
 *
 * Sortie : JSON. Code 0 = passe faite, 1 = une sonde ou un nettoyage a échoué (dit dans
 * `sondesEnEchec` et `nettoyages[].erreur`), 2 = commande refusée.
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { marquerRetraitGc } from '../src/shared/marqueur-retrait-gc.ts'
import { depotEtDonnees, peser } from './gc-disque.mjs'

const JOUR_MS = 86_400_000
const JOURS_PAR_DEFAUT = 30
/** Un outil installé ou un dépôt sans rien d'écrit depuis ce délai dort. */
const JOURS_DORMANT = 60
const DUREE_MAX_PESEE_MS = 120_000

const lister = (dossier) => {
  try {
    return readdirSync(dossier).map((nom) => join(dossier, nom))
  } catch {
    return []
  }
}

/** Les caches connus du poste. `regle` : `fichiers-anciens`, `index-npm` ou `commande`. */
export function cachesDuPoste({ localAppData, appData, home }) {
  const caches = []
  const ajouter = (id, libelle, chemin, regle, extra = {}) =>
    caches.push({ id, libelle, chemin, regle, ...extra })
  if (localAppData) {
    ajouter('npm', 'Cache npm', join(localAppData, 'npm-cache', '_cacache'), 'index-npm')
    // Un `uvx` qui tourne (serveur MCP…) tient le verrou du cache : 10 s d'attente, pas 300, et la
    // passe suivante réessaie. Jamais `--force` : il élaguerait sous un programme en marche.
    ajouter('uv', 'Cache uv (Python)', join(localAppData, 'uv', 'cache'), 'commande', {
      commande: ['uv', ['cache', 'prune']],
      env: { UV_LOCK_TIMEOUT: '10' }
    })
    ajouter('pip', 'Cache pip', join(localAppData, 'pip', 'cache'), 'fichiers-anciens')
    ajouter(
      'nuget-http',
      'Cache HTTP NuGet',
      join(localAppData, 'NuGet', 'v3-cache'),
      'fichiers-anciens'
    )
    ajouter(
      'nuget-plugins',
      'Cache des greffons NuGet',
      join(localAppData, 'NuGet', 'plugins-cache'),
      'fichiers-anciens'
    )
    ajouter(
      'electron',
      'Cache des téléchargements Electron',
      join(localAppData, 'electron', 'Cache'),
      'fichiers-anciens'
    )
    ajouter('yarn', 'Cache yarn', join(localAppData, 'Yarn', 'Cache'), 'fichiers-anciens')
    ajouter('pnpm', 'Magasin pnpm', join(localAppData, 'pnpm', 'store'), 'commande', {
      commande: ['pnpm', ['store', 'prune']]
    })
  }
  // L'ancien emplacement par défaut de npm, encore présent sur des postes installés avant npm 7.
  if (appData)
    ajouter(
      'npm-ancien',
      'Cache npm (ancien emplacement)',
      join(appData, 'npm-cache', '_cacache'),
      'index-npm'
    )
  if (home)
    ajouter(
      'nuget-paquets-http',
      'Cache HTTP NuGet (profil)',
      join(home, '.nuget', 'v3-cache'),
      'fichiers-anciens'
    )
  return caches.filter((c) => existsSync(c.chemin))
}

/**
 * Les outils installés qu'on peut ne plus utiliser : seulement signalés, jamais retirés ici.
 * `reglages` : les fichiers de l'UTILISATEUR rangés dans leurs dossiers (réglages, identifiants), qui
 * existent sur ce poste. Une réinstallation ne les rend pas : `gc-inutiles.mjs` refuse alors l'outil
 * (relecture du 10/12/2026, chemins tirés de la documentation de chaque outil).
 */
export function outilsDuPoste({ localAppData, home }) {
  const outils = []
  if (home) {
    const cargo = join(home, '.cargo')
    const gradle = join(home, '.gradle')
    const m2 = join(home, '.m2')
    const hf = join(home, '.cache', 'huggingface')
    outils.push(
      {
        nom: 'Rust (rustup et cargo)',
        chemins: [join(home, '.rustup'), cargo],
        commande: 'rustup self uninstall',
        reglages: ['config.toml', 'config', 'credentials.toml', 'credentials'].map((f) =>
          join(cargo, f)
        )
      },
      {
        nom: 'Gradle',
        chemins: [gradle],
        commande: 'supprimer le dossier .gradle',
        reglages: ['gradle.properties', 'init.gradle', 'init.gradle.kts', 'init.d'].map((f) =>
          join(gradle, f)
        )
      },
      {
        nom: 'Maven',
        chemins: [m2],
        commande: 'supprimer le dossier .m2',
        reglages: ['settings.xml', 'settings-security.xml', 'toolchains.xml'].map((f) =>
          join(m2, f)
        )
      },
      {
        nom: 'Modèles Hugging Face',
        chemins: [hf],
        commande: 'huggingface-cli delete-cache',
        reglages: [join(hf, 'token'), join(hf, 'stored_tokens')]
      }
    )
  }
  if (localAppData)
    outils.push({
      nom: 'Navigateurs Playwright',
      chemins: [join(localAppData, 'ms-playwright')],
      commande: 'npx playwright uninstall --all',
      reglages: []
    })
  return outils
    .map((o) => ({
      ...o,
      chemins: o.chemins.filter((c) => existsSync(c)),
      reglages: o.reglages.filter((c) => existsSync(c))
    }))
    .filter((o) => o.chemins.length > 0)
}

/** Les fichiers d'un cache non modifiés depuis `seuilMs`, sans suivre les liens ni les jonctions. */
export function fichiersAnciens(racine, seuilMs) {
  const anciens = []
  const pile = [racine]
  while (pile.length) {
    const courant = pile.pop()
    let infos
    try {
      infos = lstatSync(courant)
    } catch {
      continue
    }
    if (infos.isSymbolicLink()) continue
    if (infos.isDirectory()) {
      pile.push(...lister(courant))
      continue
    }
    if (infos.mtimeMs < seuilMs) anciens.push({ chemin: courant, taille: infos.size })
  }
  return anciens
}

/** Retire les dossiers vides sous `racine` (jamais `racine` elle-même), du plus profond au plus haut. */
function retirerDossiersVides(racine) {
  const visiter = (dossier) => {
    for (const enfant of lister(dossier)) {
      let infos
      try {
        infos = lstatSync(enfant)
      } catch {
        continue
      }
      if (!infos.isDirectory() || infos.isSymbolicLink()) continue
      visiter(enfant)
      try {
        rmdirSync(enfant)
      } catch {
        // pas vide, ou tenu : il reste
      }
    }
  }
  visiter(racine)
}

/** Le chemin du contenu cacache d'une empreinte `sha512-<base64>` : `content-v2/sha512/ab/cd/<reste>`. */
export function cheminDuContenu(cacache, integrite) {
  const premiere = String(integrite ?? '')
    .trim()
    .split(/\s+/u)[0]
  const tiret = premiere.indexOf('-')
  if (tiret <= 0) return null
  const algo = premiere.slice(0, tiret)
  const hex = Buffer.from(premiere.slice(tiret + 1).split('?')[0], 'base64').toString('hex')
  if (!/^[a-z0-9]+$/u.test(algo) || hex.length < 8) return null
  return join(cacache, 'content-v2', algo, hex.slice(0, 2), hex.slice(2, 4), hex.slice(4))
}

/** Les entrées d'un fichier d'index cacache : une ligne `<empreinte>\t<json>` par écriture. */
function entreesDuSeau(chemin) {
  let texte
  try {
    texte = readFileSync(chemin, 'utf8')
  } catch {
    return null
  }
  const entrees = []
  for (const ligne of texte.split('\n')) {
    const tab = ligne.indexOf('\t')
    if (tab < 0) continue
    try {
      entrees.push(JSON.parse(ligne.slice(tab + 1)))
    } catch {
      // ligne tronquée : cacache l'ignore aussi
    }
  }
  return entrees
}

/**
 * Le tri du cache npm : une entrée dort quand son fichier d'index n'a pas été écrit depuis `seuilMs`
 * (npm le réécrit à chaque revalidation). Son contenu part s'il n'est cité par aucune entrée qui reste.
 * `null` si le cache n'a pas la forme attendue (`index-v5`, `content-v2`) : on ne devine pas.
 */
export function triDuCacheNpm(cacache, seuilMs) {
  const index = join(cacache, 'index-v5')
  if (!existsSync(index) || !existsSync(join(cacache, 'content-v2'))) return null
  const seaux = fichiersAnciens(index, Infinity)
  const garder = new Set()
  const anciens = []
  for (const seau of seaux) {
    let mtime
    try {
      mtime = lstatSync(seau.chemin).mtimeMs
    } catch {
      continue
    }
    const entrees = entreesDuSeau(seau.chemin) ?? []
    const integrites = entrees.map((e) => e?.integrity).filter(Boolean)
    if (mtime >= seuilMs) for (const i of integrites) garder.add(i)
    else anciens.push({ chemin: seau.chemin, taille: seau.taille, integrites })
  }
  const contenus = new Map()
  for (const seau of anciens)
    for (const integrite of seau.integrites) {
      if (garder.has(integrite) || contenus.has(integrite)) continue
      const chemin = cheminDuContenu(cacache, integrite)
      if (!chemin) continue
      try {
        contenus.set(integrite, { chemin, taille: lstatSync(chemin).size })
      } catch {
        // contenu déjà absent
      }
    }
  return { seaux: anciens, contenus: [...contenus.values()], entreesTotales: seaux.length }
}

const taille = (liste) => liste.reduce((s, f) => s + f.taille, 0)

/** Ce que la passe retirerait d'un cache, sans rien toucher. */
export function estimer(cache, seuilMs) {
  if (cache.regle === 'fichiers-anciens') {
    const anciens = fichiersAnciens(cache.chemin, seuilMs)
    return { aLiberer: taille(anciens), fichiers: anciens.length }
  }
  if (cache.regle === 'index-npm') {
    const tri = triDuCacheNpm(cache.chemin, seuilMs)
    if (!tri) return { erreur: 'forme inattendue (ni index-v5 ni content-v2) : non trié' }
    return {
      aLiberer: taille(tri.contenus) + taille(tri.seaux),
      entreesDormantes: tri.seaux.length,
      entreesTotales: tri.entreesTotales
    }
  }
  return { aLiberer: null, motif: `la commande ${cache.commande[0]} décide elle-même` }
}

/** Supprime une liste de fichiers ; rend ce qui a été retiré et les échecs. */
function supprimerFichiers(fichiers) {
  let retire = 0
  const echecs = []
  for (const f of fichiers) {
    try {
      unlinkSync(f.chemin)
      retire += f.taille
    } catch (erreur) {
      if (erreur?.code !== 'ENOENT')
        echecs.push({ chemin: f.chemin, code: erreur?.code ?? String(erreur) })
    }
  }
  return { retire, echecs }
}

/** Lance un outil sans fenêtre ; `null` s'il n'est pas installé. */
function executerParDefaut(programme, args, { timeout = 600_000, env } = {}) {
  const r = spawnSync(programme, args, {
    encoding: 'utf8',
    timeout,
    env: env ? { ...process.env, ...env } : process.env,
    windowsHide: true,
    // npm, pnpm, yarn sont des `.cmd` sous Windows : sans shell, spawn ne les trouve pas.
    shell: process.platform === 'win32' && ['npm', 'pnpm', 'yarn', 'npx'].includes(programme),
    maxBuffer: 32 * 1024 * 1024
  })
  if (r.error?.code === 'ENOENT') return null
  return { code: r.status, sortie: r.stdout ?? '', erreur: r.stderr ?? r.error?.message ?? '' }
}

/** Nettoie un cache selon sa règle. Le journal est écrit AVANT le geste. */
export function nettoyer(
  cache,
  seuilMs,
  {
    journal,
    executer = executerParDefaut,
    echeance = Infinity,
    avant = peser(cache.chemin, { echeance }).taille
  }
) {
  journal({ geste: 'nettoyage', id: cache.id, chemin: cache.chemin, regle: cache.regle, avant })
  let resultat
  if (cache.regle === 'fichiers-anciens') {
    resultat = supprimerFichiers(fichiersAnciens(cache.chemin, seuilMs))
    retirerDossiersVides(cache.chemin)
  } else if (cache.regle === 'index-npm') {
    const tri = triDuCacheNpm(cache.chemin, seuilMs)
    if (!tri) resultat = { erreur: 'forme inattendue (ni index-v5 ni content-v2) : non trié' }
    else {
      // L'index d'abord : un contenu sans index n'est qu'un reste, une entrée sans contenu casserait npm.
      const index = supprimerFichiers(tri.seaux)
      const contenus = supprimerFichiers(tri.contenus)
      for (const dossier of ['index-v5', 'content-v2'])
        retirerDossiersVides(join(cache.chemin, dossier))
      resultat = {
        retire: index.retire + contenus.retire,
        echecs: [...index.echecs, ...contenus.echecs]
      }
    }
  } else {
    const [programme, args] = cache.commande
    const sortie = executer(programme, args, { env: cache.env })
    if (!sortie) resultat = { erreur: `${programme} introuvable : cache laissé tel quel` }
    else if (sortie.code !== 0)
      resultat = {
        erreur: `${programme} ${args.join(' ')} : code ${sortie.code} ${sortie.erreur.trim().slice(0, 300)}`
      }
    else resultat = { commande: `${programme} ${args.join(' ')}` }
  }
  // Une échéance neuve : le geste a pu prendre des minutes (10/12/2026 : `uv cache prune` a attendu
  // 300 s un verrou, et la pesée d'après, coupée net, comptait 0 octet — 4,6 Go « libérés » à tort).
  const pesee = peser(cache.chemin, { echeance: Date.now() + DUREE_MAX_PESEE_MS })
  const apres = pesee.coupee ? null : pesee.taille
  const bilan = {
    id: cache.id,
    chemin: cache.chemin,
    avant,
    apres,
    libere: apres === null ? null : Math.max(0, avant - apres),
    ...resultat
  }
  if (bilan.echecs && !bilan.echecs.length) delete bilan.echecs
  delete bilan.retire
  journal({ geste: 'fait', ...bilan, echecs: bilan.echecs?.length ?? 0 })
  return bilan
}

/** « 6.102GB », « 563.4MB », « 0B » → octets (format de `docker system df`). */
export function octetsDocker(texte) {
  const m = /^([\d.]+)\s*([kKMGT]?B)$/u.exec(String(texte).trim())
  if (!m) return 0
  const facteur = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2]] ?? 1
  return Math.round(Number(m[1]) * facteur)
}

const lignesJson = (texte) =>
  texte
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)]
      } catch {
        return []
      }
    })

/**
 * Docker : ce qu'il occupe, les conteneurs arrêtés depuis `joursDormant` (signalés avec leur image),
 * et, avec `nettoyer`, le cache de construction de plus de `jours` et les images orphelines (sans nom,
 * qu'aucun conteneur n'utilise) — deux gestes que Docker sait refaire. Les volumes ne sont jamais touchés.
 */
export function docker({
  executer = executerParDefaut,
  maintenant,
  jours,
  joursDormant,
  nettoyer: agir,
  journal,
  disque
}) {
  const info = executer('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 30_000 })
  if (!info) return { etat: 'absent' }
  if (info.code !== 0) return { etat: 'arrete', motif: info.erreur.trim().slice(0, 200) }
  const occupation = () =>
    lignesJson(executer('docker', ['system', 'df', '--format', '{{json .}}'])?.sortie ?? '').map(
      (l) => ({
        type: l.Type,
        taille: octetsDocker(l.Size),
        recuperable: octetsDocker(String(l.Reclaimable ?? '').split(' ')[0])
      })
    )
  const bilan = { etat: 'demarre', occupation: occupation(), nettoyages: [], dormants: [] }
  if (disque && existsSync(disque)) {
    const contenu = bilan.occupation.reduce((s, o) => s + o.taille, 0)
    bilan.disque = { fichier: disque, taille: lstatSync(disque).size, contenu }
  }
  // Conteneurs arrêtés depuis longtemps : leur date de fin vient de `docker inspect`.
  const arretes = lignesJson(
    executer('docker', ['ps', '-a', '--filter', 'status=exited', '--format', '{{json .}}'])
      ?.sortie ?? ''
  )
  if (arretes.length) {
    const details = lignesJson(
      // --size : sans lui, SizeRw (ce que le conteneur a écrit hors de ses volumes) n'est pas rendu, et
      // `docker rm` l'emporterait sans corbeille (relecture du 10/12/2026).
      executer('docker', [
        'inspect',
        '--size',
        '--format',
        '{{json .}}',
        ...arretes.map((c) => c.ID)
      ])?.sortie ?? ''
    )
    const tailles = new Map(
      lignesJson(executer('docker', ['images', '--format', '{{json .}}'])?.sortie ?? '').map(
        (i) => [`${i.Repository}:${i.Tag}`, octetsDocker(i.Size)]
      )
    )
    // Une image ne se re-télécharge que si elle vient d'un registre (RepoDigests non vide) : sinon la
    // question de l'étape 7 ne l'annonce pas et ne compte pas sa taille (troisième relecture du 10/12/2026).
    // `null` : illisible, donc gardée elle aussi.
    const duRegistre = new Map()
    const imageDuRegistre = (image) => {
      if (!duRegistre.has(image)) {
        const vue = executer('docker', [
          'image',
          'inspect',
          '--format',
          '{{json .RepoDigests}}',
          image
        ])
        let empreintes = null
        try {
          empreintes = vue?.code === 0 ? JSON.parse(String(vue.sortie).trim()) : null
        } catch {
          empreintes = null
        }
        duRegistre.set(image, Array.isArray(empreintes) ? empreintes.length > 0 : null)
      }
      return duRegistre.get(image)
    }
    for (const d of details) {
      const fin = Date.parse(d?.State?.FinishedAt ?? '')
      if (!Number.isFinite(fin) || fin <= 0) continue
      const ageJours = Math.floor((maintenant - fin) / JOUR_MS)
      if (ageJours < joursDormant) continue
      const nom = String(d.Name ?? '').replace(/^\//u, '')
      const image = d?.Config?.Image
      bilan.dormants.push({
        type: 'conteneur-docker',
        nom,
        image,
        imageDuRegistre: imageDuRegistre(image),
        tailleImage: tailles.get(image) ?? tailles.get(`${image}:latest`) ?? 0,
        ageJours,
        finiLe: d.State.FinishedAt,
        ecritDansLeConteneur: Number.isFinite(d.SizeRw) ? d.SizeRw : null,
        volumes: (d.Mounts ?? []).filter((m) => m.Type === 'volume').map((m) => m.Name),
        commande: marquerRetraitGc(`docker rm ${nom}`)
      })
    }
  }
  if (agir) {
    for (const [libelle, args] of [
      ['cache de construction', ['builder', 'prune', '-f', '--filter', `until=${jours * 24}h`]],
      ['images orphelines', ['image', 'prune', '-f']]
    ]) {
      journal({ geste: 'nettoyage', id: `docker-${args[0]}`, commande: `docker ${args.join(' ')}` })
      const r = executer('docker', args)
      bilan.nettoyages.push({
        id: `docker-${args[0]}`,
        libelle,
        commande: `docker ${args.join(' ')}`,
        ...(r?.code === 0
          ? { sortie: r.sortie.trim().split('\n').pop() }
          : { erreur: r?.erreur?.trim().slice(0, 200) ?? 'docker muet' })
      })
    }
    bilan.occupationApres = occupation()
  }
  return bilan
}

/** Les dépôts voisins du dépôt Autowin où rien n'a été écrit depuis `joursDormant`. */
export function depotsDormants({
  depot,
  maintenant,
  joursDormant,
  echeanceParDepot = 30_000,
  executer = executerParDefaut
}) {
  const dormants = []
  for (const voisin of lister(dirname(resolve(depot)))) {
    if (resolve(voisin) === resolve(depot) || !existsSync(join(voisin, '.git'))) continue
    const pesee = peser(voisin, { echeance: Date.now() + echeanceParDepot })
    if (pesee.coupee) continue
    const ageJours = Math.floor((maintenant - pesee.plusRecentMs) / JOUR_MS)
    if (ageJours < joursDormant) continue
    // Sans verrou optionnel : un `git status` ordinaire réécrit l'index et rajeunirait le dépôt.
    const statut = executer('git', ['--no-optional-locks', '-C', voisin, 'status', '--porcelain'], {
      timeout: 60_000
    })
    dormants.push({
      type: 'depot',
      chemin: voisin,
      taille: pesee.taille,
      ageJours,
      modifications: statut?.code === 0 ? statut.sortie.split('\n').filter(Boolean).length : null,
      commande: marquerRetraitGc('à archiver ou supprimer si tu n’y travailles plus')
    })
  }
  return dormants
}

/** La passe entière. `ctx` : chemins du poste, `jours`, `nettoyer`, `maintenant`, `executer`, `journal`. */
export function passe(ctx) {
  const maintenant = ctx.maintenant ?? Date.now()
  const jours = ctx.jours ?? JOURS_PAR_DEFAUT
  const joursDormant = ctx.joursDormant ?? JOURS_DORMANT
  const seuilMs = maintenant - jours * JOUR_MS
  const journal = ctx.journal ?? (() => {})
  const bilan = {
    date: new Date(maintenant).toISOString(),
    jours,
    caches: [],
    nettoyages: [],
    dormants: [],
    sondesEnEchec: []
  }

  for (const cache of cachesDuPoste(ctx)) {
    const echeance = Date.now() + DUREE_MAX_PESEE_MS
    const pesee = peser(cache.chemin, { echeance })
    const estimation = estimer(cache, seuilMs)
    bilan.caches.push({
      id: cache.id,
      libelle: cache.libelle,
      chemin: cache.chemin,
      taille: pesee.taille,
      ...estimation
    })
    if (estimation.erreur) bilan.sondesEnEchec.push({ id: cache.id, motif: estimation.erreur })
    if (!ctx.nettoyer || estimation.erreur || estimation.aLiberer === 0) continue
    try {
      const fait = nettoyer(cache, seuilMs, {
        journal,
        executer: ctx.executer,
        echeance,
        avant: pesee.taille
      })
      bilan.nettoyages.push(fait)
    } catch (erreur) {
      bilan.nettoyages.push({
        id: cache.id,
        chemin: cache.chemin,
        erreur: String(erreur?.message ?? erreur)
      })
    }
  }

  for (const outil of outilsDuPoste(ctx)) {
    const pesees = outil.chemins.map((c) => peser(c, { echeance: Date.now() + DUREE_MAX_PESEE_MS }))
    const plusRecent = Math.max(...pesees.map((p) => p.plusRecentMs))
    const ageJours = Math.floor((maintenant - plusRecent) / JOUR_MS)
    if (ageJours >= joursDormant)
      bilan.dormants.push({
        type: 'outil',
        nom: outil.nom,
        chemins: outil.chemins,
        taille: pesees.reduce((s, p) => s + p.taille, 0),
        ageJours,
        commande: marquerRetraitGc(outil.commande),
        reglages: outil.reglages
      })
  }

  if (ctx.docker !== false) {
    const d = docker({
      executer: ctx.executer,
      maintenant,
      jours,
      joursDormant: Math.min(joursDormant, 30),
      nettoyer: ctx.nettoyer,
      journal,
      disque:
        ctx.localAppData && join(ctx.localAppData, 'Docker', 'wsl', 'disk', 'docker_data.vhdx')
    })
    bilan.docker = { ...d, dormants: undefined, nettoyages: undefined }
    bilan.dormants.push(...(d.dormants ?? []))
    bilan.nettoyages.push(...(d.nettoyages ?? []))
  }

  if (ctx.depot)
    bilan.dormants.push(
      ...depotsDormants({ depot: ctx.depot, maintenant, joursDormant, executer: ctx.executer })
    )

  bilan.libere = bilan.nettoyages.reduce((s, n) => s + (n.libere ?? 0), 0)
  return bilan
}

function principal() {
  let options
  try {
    options = parseArgs({
      options: {
        nettoyer: { type: 'boolean', default: false },
        jours: { type: 'string' },
        donnees: { type: 'string' },
        'sans-docker': { type: 'boolean', default: false }
      }
    }).values
  } catch (erreur) {
    console.error(`commande refusée : ${erreur.message}`)
    process.exit(2)
  }
  const jours = options.jours === undefined ? JOURS_PAR_DEFAUT : Number(options.jours)
  if (!Number.isInteger(jours) || jours < 7) {
    console.error('commande refusée : --jours attend un entier d’au moins 7')
    process.exit(2)
  }
  const defauts = depotEtDonnees(dirname(fileURLToPath(import.meta.url)))
  const donnees = resolve(options.donnees ?? defauts.donnees)
  const cheminJournal = join(donnees, 'autowin-os', 'gc-caches.jsonl')
  const bilan = passe({
    localAppData: process.env.LOCALAPPDATA,
    appData: process.env.APPDATA,
    home: homedir(),
    depot: defauts.depot,
    jours,
    nettoyer: options.nettoyer,
    docker: !options['sans-docker'],
    journal: (ligne) => {
      mkdirSync(dirname(cheminJournal), { recursive: true })
      appendFileSync(
        cheminJournal,
        `${JSON.stringify({ date: new Date().toISOString(), ...ligne })}\n`
      )
    }
  })
  console.log(JSON.stringify(bilan, null, 2))
  const echec =
    bilan.sondesEnEchec.length > 0 || bilan.nettoyages.some((n) => n.erreur || n.echecs?.length)
  process.exit(echec ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) principal()
