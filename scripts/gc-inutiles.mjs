#!/usr/bin/env node
/**
 * Ce qui est GROS et INUTILE sur le poste, proposé en UNE question par le `/gc`, puis retiré sur réponse.
 *
 * Né le 10/12/2026. L'utilisateur veut que le `/gc` ramasse aussi les déchets d'Autowin et
 * propose de virer d'un coup tout ce qui est volumineux et inutile. Ce jour-là, `gc-disque.mjs` et
 * `gc-caches-outils.mjs` SIGNALAIENT ces restes sans jamais les retirer : 14 copies git laissées par les
 * fils dans `.autowin-tmp/` et `%TEMP%` (environ 12 Go, « son tri relève de /git »), un banc Docker
 * arrêté depuis 51 jours, Playwright intouché depuis 77 jours. Ce script en fait UNE liste, avec la
 * preuve que rien ne se perd, et retire ce que l'utilisateur a choisi.
 *
 * CE QUI EST PROPOSÉ, et la preuve exigée :
 *  - une COPIE GIT signalée par l'inventaire (`aVerifier`, motif « copie git ») dans les brouillons, le
 *    temporaire, les instances de capture, les restes ignorés du dépôt ou les Téléchargements — jamais
 *    `copies-de-taches`, que l'app reprend et range elle-même. Il faut : 7 jours sans écriture, aucune
 *    modification non commitée, et rien que cette copie ne porte. Copie liée à un dépôt (`.git`
 *    fichier) : sa branche survit à son retrait ; détachée, son commit doit être dans une référence.
 *    Clone (`.git` dossier) : un dépôt distant, aucun commit non poussé, HEAD détachée contenue dans
 *    une branche distante, aucune remise de côté. Dans les deux cas, aucun fichier ignoré par git hors
 *    dossiers de construction (`.env`, base locale : un re-clone ne les rend pas) ;
 *  - un OUTIL dormant (`gc-caches-outils.mjs`, type `outil`) sans réglages ni identifiants de
 *    l'utilisateur (`reglages`) : il se réinstalle ;
 *  - un CONTENEUR Docker arrêté depuis 30 jours qui n'a rien écrit hors de ses volumes (1 Mo au plus,
 *    `docker inspect --size`), puis son image si plus aucun conteneur ne s'en sert. Ses volumes ne
 *    sont JAMAIS retirés : ils portent des données ;
 *  - un DÉPÔT dormant (60 jours sans écriture) propre et entièrement poussé : il se re-clone. Un dépôt
 *    modifié est refusé, avec son motif : son tri relève de `/git`.
 * Tout ce qui est refusé sort dans `refusees`, avec le motif. Rien n'est jamais proposé sans preuve.
 *
 * LE RETRAIT (`--retirer tout --question <bilan montré>` ou `--retirer <id>,<id>`) ne se lance que sur la réponse de
 * l'utilisateur à la question du `/gc`, dans ce fil (`skills/gc/SKILL.md`, étape 7). Chaque élément est
 * REVÉRIFIÉ juste avant d'agir (une copie modifiée, un conteneur relancé depuis la question restent en
 * place) ; « tout » ne retire que la liste MONTRÉE, lue dans le bilan de la question. Sa ligne
 * part dans `<données>/autowin-os/gc-inutiles.jsonl` AVANT le geste. Copies, outils et dépôts vont dans
 * la corbeille de leur disque par `balayer` (simple renommage, ligne de `MANIFEST.txt`) : ils se
 * restaurent jusqu'à la purge (`gc-restaurer.mjs`). Une copie liée voit ensuite son inscription retirée du dépôt
 * (`git worktree prune`). Les conteneurs et images Docker se suppriment, sans corbeille possible.
 *
 * Usage, depuis le dépôt Autowin, avec les bilans JSON des deux passes du `/gc` :
 *   node --no-warnings scripts/gc-inutiles.mjs --inventaire <bilan gc-disque> --caches <bilan gc-caches-outils>
 *     [--retirer tout --question <bilan JSON montré à la question> | --retirer <id>,<id>]
 *
 * Sortie : JSON (`propositions`, `refusees`, `total`, `parType`, et `retrait` après `--retirer` :
 * `enCorbeille`, rendu à la purge, et `supprimeDansDocker`, rendu quand Docker réduit son disque).
 * Code 0 = passe faite, 1 = un retrait a échoué (dit dans `retrait.echecs`), 2 = commande refusée.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { balayer, depotEtDonnees, peser } from './gc-disque.mjs'

const JOUR_MS = 86_400_000
/** Une copie git écrite dans la semaine sert peut-être encore à un fil. */
const JOURS_CALME_COPIE = 7
const DUREE_MAX_PESEE_MS = 120_000
/** Zones où une copie git est un reste de fil. `copies-de-taches` n'y est pas : l'app la gère. */
const ZONES_DE_RESTES = new Set([
  'brouillons',
  'temp-windows',
  'temp-agents',
  'instances-de-capture',
  'restes-du-depot',
  'telechargements'
])

function executerParDefaut(cmd, args, { timeout = 60_000 } = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    maxBuffer: 64 * 1024 * 1024
  })
  if (r.error) return { code: -1, sortie: '', erreur: String(r.error.message ?? r.error) }
  return { code: r.status ?? -1, sortie: r.stdout ?? '', erreur: r.stderr ?? '' }
}

const idDe = (cle) => createHash('sha1').update(cle).digest('hex').slice(0, 8)

/**
 * Dossiers que git ignore et qu'une construction ou une installation refait : les perdre ne coûte
 * rien. Tout autre fichier ignoré (`.env`, base locale, réglages) ne revient pas avec un re-clone :
 * relecture du 10/12/2026, `D:\PortailNouvelArrivant` portait `.env` et `data/portail.db`.
 */
const REGENERABLES = new Set([
  'node_modules',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.vite',
  '.parcel-cache',
  '.cache',
  'dist',
  'build',
  'out',
  'bin',
  'obj',
  'target',
  'coverage',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  '.vs',
  'testresults',
  '.gradle'
])

/**
 * Ce qu'un conteneur peut avoir écrit hors de ses volumes sans que rien ne s'y perde (journaux, fichiers
 * de pid) : au-delà, `docker rm`, sans corbeille, emporterait une base ou des réglages.
 */
const ECRIT_MAX_CONTENEUR = 1_048_576
const mo = (octets) => `${Math.round(octets / 1_048_576)} Mo`

/** Pourquoi un conteneur ne peut pas partir sans perte, ou `null`. `ecrit` = SizeRw de Docker. */
function conteneurARisque(ecrit) {
  if (!Number.isFinite(ecrit))
    return 'contenu propre du conteneur illisible (docker inspect --size) : rien ne se conclut'
  if (ecrit > ECRIT_MAX_CONTENEUR)
    return `${mo(ecrit)} écrits dans le conteneur hors volume : ils partiraient avec lui`
  return null
}

/** Les chemins ignorés par git qu'aucune construction ne refait (sortie de `status --ignored -z`). */
export function ignoresQuiSePerdent(sortie) {
  return sortie
    .split('\0')
    .filter((l) => l.startsWith('!! '))
    .map((l) => l.slice(3))
    .filter((chemin) => !chemin.split('/').some((s) => REGENERABLES.has(s.toLowerCase())))
}

/**
 * Ce que la copie git porte que rien d'autre n'a. `motif` nul = rien ne se perd à la retirer.
 * `genre` : 'liee' (fichier `.git`, copie liée à un dépôt) ou 'clone' (dossier `.git`).
 */
export function etatGit(chemin, executer = executerParDefaut) {
  let genre
  try {
    genre = lstatSync(join(chemin, '.git')).isDirectory() ? 'clone' : 'liee'
  } catch {
    return { genre: null, motif: 'pas de .git à sa racine' }
  }
  const lire = (...args) => {
    // Sans verrou optionnel : un `git status` ordinaire réécrit l'index et rajeunirait la copie.
    const r = executer('git', ['--no-optional-locks', '-C', chemin, ...args], { timeout: 60_000 })
    if (!r || r.code !== 0) {
      const detail = String(r?.erreur ?? 'git absent')
        .trim()
        .slice(0, 160)
      throw new Error(`git illisible (${args.join(' ')}) : ${detail}`)
    }
    return r.sortie.trim()
  }
  try {
    const statut = lire('status', '--porcelain')
    const modifications = statut ? statut.split('\n').filter(Boolean).length : 0
    if (modifications) return { genre, motif: `${modifications} modification(s) non commitée(s)` }
    const perdus = ignoresQuiSePerdent(lire('status', '--porcelain', '--ignored', '-z'))
    if (perdus.length) {
      const noms = `${perdus.slice(0, 3).join(', ')}${perdus.length > 3 ? '…' : ''}`
      return {
        genre,
        motif: `${perdus.length} fichier(s) ignoré(s) par git qu’un re-clone ne rend pas : ${noms}`
      }
    }
    const detachee = lire('rev-parse', '--abbrev-ref', 'HEAD') === 'HEAD'
    if (genre === 'liee') {
      const contenue =
        !detachee || lire('for-each-ref', '--contains', 'HEAD', '--count=1', '--format=%(refname)')
      if (!contenue)
        return { genre, motif: 'commits que seule cette copie porte (HEAD détachée hors branche)' }
      const depotCommun = lire('rev-parse', '--path-format=absolute', '--git-common-dir')
      return { genre, motif: null, depotCommun }
    }
    if (!lire('remote')) return { genre, motif: 'aucun dépôt distant : c’est la seule copie' }
    const nonPousses = Number(
      lire('rev-list', '--count', '--branches', '--tags', '--not', '--remotes')
    )
    if (!Number.isInteger(nonPousses)) return { genre, motif: 'git illisible (rev-list)' }
    if (nonPousses > 0) return { genre, motif: `${nonPousses} commit(s) non poussé(s)` }
    if (detachee && !lire('branch', '-r', '--contains', 'HEAD'))
      return { genre, motif: 'HEAD détachée sur des commits non poussés' }
    if (lire('stash', 'list')) return { genre, motif: 'remise de côté (git stash) à trier' }
    return { genre, motif: null }
  } catch (erreur) {
    return { genre, motif: erreur.message }
  }
}

/**
 * Les copies git sous `racine` : chaque dossier qui porte un `.git`, sans descendre dans une copie
 * trouvée, dans un `node_modules`, ni à travers un lien ou une jonction. Forme lue le 10/12 : les
 * brouillons d'un fil rangent leurs copies plus bas (`.autowin-tmp/conv-2246/{rv3,cap}/.git`).
 */
export function copiesGitDans(racine) {
  const trouvees = []
  const pile = [racine]
  while (pile.length) {
    const dossier = pile.pop()
    let entrees
    try {
      entrees = readdirSync(dossier, { withFileTypes: true })
    } catch {
      return null
    }
    if (entrees.some((e) => e.name === '.git')) {
      trouvees.push(dossier)
      continue
    }
    for (const e of entrees)
      if (e.isDirectory() && e.name !== 'node_modules') pile.push(join(dossier, e.name))
  }
  return trouvees.sort()
}

/** La première copie qui porte du travail, `{ motif }` ; sinon `{ motif: null, depotsCommuns }`. */
function verifierCopies(chemin, copies, executer) {
  const depotsCommuns = new Set()
  for (const copieGit of copies) {
    const etat = etatGit(copieGit, executer)
    if (etat.motif) {
      const ou = copieGit === chemin ? '' : `${relative(chemin, copieGit)} : `
      return { motif: `${ou}${etat.motif}` }
    }
    if (etat.depotCommun) depotsCommuns.add(etat.depotCommun)
  }
  return { motif: null, depotsCommuns: [...depotsCommuns] }
}

function proposerCopies({ inventaire, maintenant, executer, peserChemin }, bilan) {
  for (const reste of inventaire?.aVerifier ?? []) {
    if (!String(reste.motif ?? '').startsWith('copie git') || !ZONES_DE_RESTES.has(reste.zone))
      continue
    const chemin = reste.chemin
    if (!existsSync(chemin)) continue
    const pesee = peserChemin(chemin, { echeance: Date.now() + DUREE_MAX_PESEE_MS })
    const copies = pesee.complete ? copiesGitDans(chemin) : null
    if (!copies?.length) {
      const motif = 'pesée incomplète ou copie git introuvable : rien ne se conclut'
      bilan.refusees.push({ type: 'copie-git', chemin, taille: pesee.taille, motif })
      continue
    }
    const ageJours = Math.floor((maintenant - pesee.plusRecentMs) / JOUR_MS)
    if (ageJours < JOURS_CALME_COPIE) continue
    const { motif, depotsCommuns } = verifierCopies(chemin, copies, executer)
    if (motif) {
      bilan.refusees.push({ type: 'copie-git', chemin, taille: pesee.taille, motif })
      continue
    }
    const aLaRacine = copies.length === 1 && copies[0] === chemin
    bilan.propositions.push({
      id: idDe(`copie-git|${chemin}`),
      type: 'copie-git',
      quoi: aLaRacine
        ? 'copie de travail git'
        : `brouillon de fil avec ${copies.length} copie(s) git`,
      chemin,
      taille: pesee.taille,
      ageJours,
      preuve: `propre, rien que ${aLaRacine ? 'cette copie' : 'ses copies'} ne porte, ${ageJours} j sans écriture`,
      geste: 'corbeille',
      copies,
      depotsCommuns
    })
  }
}

function proposerDormants({ caches, executer }, bilan) {
  for (const dormant of caches?.dormants ?? []) {
    if (dormant.type === 'outil') {
      const chemins = (dormant.chemins ?? []).filter((c) => existsSync(c))
      if (!chemins.length) continue
      // « Se réinstalle » ne vaut que pour l'outil : ses réglages et identifiants sont à l'utilisateur.
      const reglages = dormant.reglages
      const refus = !Array.isArray(reglages)
        ? 'réglages de l’outil pas relus (bilan ancien de gc-caches-outils) : rien ne se conclut'
        : reglages.length
          ? `porte tes réglages ou identifiants (${reglages.slice(0, 3).join(', ')}) : une réinstallation ne les rend pas`
          : null
      if (refus) {
        bilan.refusees.push({
          type: 'outil',
          nom: dormant.nom,
          chemin: chemins[0],
          taille: dormant.taille ?? 0,
          motif: refus
        })
        continue
      }
      bilan.propositions.push({
        id: idDe(`outil|${dormant.nom}`),
        type: 'outil',
        quoi: dormant.nom,
        chemin: chemins[0],
        chemins,
        taille: dormant.taille ?? 0,
        ageJours: dormant.ageJours,
        preuve: `rien d’écrit depuis ${dormant.ageJours} j ; se réinstalle`,
        geste: 'corbeille'
      })
    } else if (dormant.type === 'conteneur-docker') {
      const volumes = dormant.volumes ?? []
      const risque = conteneurARisque(dormant.ecritDansLeConteneur)
      if (risque) {
        bilan.refusees.push({
          type: 'conteneur-docker',
          nom: dormant.nom,
          taille: dormant.tailleImage ?? 0,
          motif: risque
        })
        continue
      }
      // Construite sur le poste ou illisible au relevé, l'image reste : la question ne l'annonce pas et ne
      // compte que ce que le conteneur a écrit (troisième relecture du 10/12/2026 : le total était trop gros).
      const garderImage = dormant.imageDuRegistre !== true
      const ecrit = `rien d’écrit hors volume (${Math.ceil(dormant.ecritDansLeConteneur / 1024)} Ko)`
      bilan.propositions.push({
        id: idDe(`conteneur-docker|${dormant.nom}`),
        type: 'conteneur-docker',
        quoi: garderImage
          ? `conteneur Docker ${dormant.nom} (image ${dormant.image} gardée)`
          : `conteneur Docker ${dormant.nom} et son image ${dormant.image}`,
        nom: dormant.nom,
        image: dormant.image,
        finiLe: dormant.finiLe,
        taille: garderImage ? dormant.ecritDansLeConteneur : (dormant.tailleImage ?? 0),
        ageJours: dormant.ageJours,
        preuve: garderImage
          ? `arrêté depuis ${dormant.ageJours} j ; ${ecrit} ; image sans empreinte de registre lue : elle ne se re-télécharge pas, elle reste`
          : `arrêté depuis ${dormant.ageJours} j ; ${ecrit} ; image venue d’un registre, elle se re-télécharge`,
        geste: 'docker',
        ...(garderImage ? { garderImage } : {}),
        ...(volumes.length ? { garde: `volumes gardés : ${volumes.join(', ')}` } : {})
      })
    } else if (dormant.type === 'depot') {
      const chemin = dormant.chemin
      if (dormant.modifications !== 0) {
        bilan.refusees.push({
          type: 'depot',
          chemin,
          taille: dormant.taille,
          motif:
            dormant.modifications > 0
              ? `${dormant.modifications} modification(s) non commitée(s)`
              : 'git illisible'
        })
        continue
      }
      const etat = etatGit(chemin, executer)
      if (etat.motif) {
        bilan.refusees.push({ type: 'depot', chemin, taille: dormant.taille, motif: etat.motif })
        continue
      }
      bilan.propositions.push({
        id: idDe(`depot|${chemin}`),
        type: 'depot',
        quoi: 'dépôt git dormant',
        chemin,
        taille: dormant.taille ?? 0,
        ageJours: dormant.ageJours,
        preuve: `rien d’écrit depuis ${dormant.ageJours} j, propre, tout est poussé, aucun fichier ignoré hors construction : se re-clone`,
        geste: 'corbeille'
      })
    }
  }
}

/**
 * La liste. `ctx` : `{ inventaire, caches, maintenant, executer, peser }` — `inventaire` est le bilan
 * de `gc-disque.mjs`, `caches` celui de `gc-caches-outils.mjs` ; l'un ou l'autre peut manquer.
 */
export function proposer({
  inventaire,
  caches,
  maintenant = Date.now(),
  executer = executerParDefaut,
  peser: peserChemin = peser
}) {
  const bilan = { propositions: [], refusees: [] }
  proposerCopies({ inventaire, maintenant, executer, peserChemin }, bilan)
  proposerDormants({ caches, executer }, bilan)
  bilan.propositions.sort((a, b) => b.taille - a.taille)
  bilan.total = bilan.propositions.reduce((s, p) => s + p.taille, 0)
  bilan.parType = {}
  for (const p of bilan.propositions) {
    const t = (bilan.parType[p.type] ??= { nombre: 0, taille: 0 })
    t.nombre += 1
    t.taille += p.taille
  }
  return bilan
}

/** Ce qui a changé pour ce conteneur depuis la question, ou `null` s'il est tel qu'il a été montré. */
function conteneurChange(p, executer) {
  const vu = executer('docker', ['inspect', '--size', '--format', '{{json .}}', p.nom])
  let d
  try {
    d = JSON.parse(
      String(vu?.sortie ?? '')
        .trim()
        .split('\n')[0]
    )
  } catch {
    return 'docker inspect illisible'
  }
  if (d?.State?.Status !== 'exited') return `il est maintenant ${d?.State?.Status ?? 'inconnu'}`
  if (p.finiLe && d.State.FinishedAt !== p.finiLe) return 'relancé puis arrêté depuis'
  return conteneurARisque(d.SizeRw)
}

function retirerDocker(p, executer, resultat) {
  const change = conteneurChange(p, executer)
  if (change) {
    resultat.echecs.push({ id: p.id, nom: p.nom, motif: `a changé depuis la question : ${change}` })
    return
  }
  const rm = executer('docker', ['rm', p.nom], { timeout: 120_000 })
  if (rm?.code !== 0) {
    resultat.echecs.push({
      id: p.id,
      nom: p.nom,
      motif: String(rm?.erreur ?? 'docker muet').trim()
    })
    return
  }
  resultat.retires.push({ id: p.id, nom: p.nom, taille: 0 })
  // La question l'a montrée gardée : elle le reste, quoi qu'en dise une relecture d'empreinte.
  if (p.garderImage) {
    resultat.notes.push(`${p.image} gardée, comme annoncé à la question`)
    return
  }
  const autres = executer('docker', ['ps', '-a', '-q', '--filter', `ancestor=${p.image}`])
  if (autres?.code !== 0 || autres.sortie.trim()) {
    resultat.notes.push(`${p.image} gardée : un autre conteneur s’en sert`)
    return
  }
  // « Se re-télécharge » ne vaut que pour une image venue d'un registre : construite sur le poste, elle
  // n'a pas d'empreinte (RepoDigests vide) et `docker rmi` la perdrait (seconde relecture du 10/12/2026).
  const vue = executer('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', p.image])
  let empreintes = null
  try {
    empreintes = vue?.code === 0 ? JSON.parse(String(vue.sortie).trim()) : null
  } catch {
    empreintes = null
  }
  if (!Array.isArray(empreintes)) {
    resultat.notes.push(`${p.image} gardée : empreinte de registre illisible`)
    return
  }
  if (!empreintes.length) {
    resultat.notes.push(
      `${p.image} gardée : construite sur le poste (aucune empreinte de registre), elle ne se re-télécharge pas`
    )
    return
  }
  const rmi = executer('docker', ['rmi', p.image], { timeout: 120_000 })
  if (rmi?.code !== 0) {
    resultat.notes.push(
      `${p.image} gardée : ${String(rmi?.erreur ?? '')
        .trim()
        .slice(0, 160)}`
    )
    return
  }
  resultat.retires.push({ id: p.id, image: p.image, taille: p.taille })
  // Dans le disque virtuel de Docker : Windows ne récupère cette place que quand Docker le réduit.
  resultat.supprimeDansDocker += p.taille
}

/**
 * Retire les propositions choisies. `'tout'` = la liste MONTRÉE à la question (`ctx.montrees`, ses ids),
 * pas celle recalculée à la réponse : ce qui n'a pas été montré reste, ce qui a été montré et n'est plus
 * proposable est dit dans `echecs`. Une liste d'ids : un id inconnu refuse TOUT, avant le moindre geste.
 * `ctx` : `{ executer, journal, maintenant, donnees, localAppData, montrees }`.
 * Le bilan ne dit jamais « libéré » : `enCorbeille` ne rend sa place qu'à la purge, `supprimeDansDocker`
 * qu'à la réduction du disque virtuel de Docker (relecture du 10/12/2026).
 */
export function retirer(propositions, choix, ctx) {
  const executer = ctx.executer ?? executerParDefaut
  const resultat = { retires: [], echecs: [], notes: [], enCorbeille: 0, supprimeDansDocker: 0 }
  let voulues
  if (choix === 'tout') {
    if (!Array.isArray(ctx.montrees))
      throw new Error('« tout » sans la liste montrée à la question (--question) — rien n’a bougé')
    const montrees = new Set(ctx.montrees)
    voulues = propositions.filter((p) => montrees.has(p.id))
    for (const id of ctx.montrees)
      if (!propositions.some((p) => p.id === id))
        resultat.echecs.push({
          id,
          motif: 'montré à la question, mais n’est plus proposable : resté en place'
        })
    for (const p of propositions)
      if (!montrees.has(p.id))
        resultat.notes.push(
          `${p.quoi} (${p.chemin ?? p.nom}) : pas dans la liste montrée, gardé pour la prochaine question`
        )
  } else
    voulues = choix.map((id) => {
      const p = propositions.find((x) => x.id === id)
      if (!p) throw new Error(`id inconnu : ${id} — rien n'a bougé`)
      return p
    })
  const ctxCorbeille = {
    donnees: ctx.donnees,
    localAppData: ctx.localAppData,
    maintenant: ctx.maintenant ?? Date.now()
  }
  for (const p of voulues) {
    ctx.journal({
      geste: 'retrait',
      id: p.id,
      type: p.type,
      ...(p.chemin ? { chemin: p.chemin } : { nom: p.nom }),
      taille: p.taille,
      preuve: p.preuve
    })
    if (p.geste === 'docker') {
      retirerDocker(p, executer, resultat)
      continue
    }
    if (p.type === 'copie-git' || p.type === 'depot') {
      const { motif } = verifierCopies(p.chemin, p.copies ?? [p.chemin], executer)
      if (motif) {
        resultat.echecs.push({
          id: p.id,
          chemin: p.chemin,
          motif: `a changé depuis la question : ${motif}`
        })
        continue
      }
    }
    const chemins = p.chemins ?? [p.chemin]
    const balayage = balayer(
      chemins.map((chemin) => ({
        chemin,
        taille: chemins.length === 1 ? p.taille : 0,
        zone: 'inutiles',
        motif: `${p.quoi} : ${p.preuve}`
      })),
      ctxCorbeille
    )
    if (balayage.echecs.length) {
      for (const e of balayage.echecs) resultat.echecs.push({ id: p.id, ...e })
      continue
    }
    resultat.retires.push({ id: p.id, chemin: p.chemin, taille: p.taille })
    resultat.enCorbeille += p.taille
    for (const depotCommun of p.depotsCommuns ?? []) {
      // La copie n'est plus là : son inscription au dépôt bloquerait sa branche ailleurs.
      const prune = executer('git', [`--git-dir=${depotCommun}`, 'worktree', 'prune'])
      if (prune?.code !== 0)
        resultat.notes.push(`${depotCommun} : git worktree prune a échoué, inscription restée`)
    }
  }
  return resultat
}

function lireJson(chemin) {
  return JSON.parse(readFileSync(chemin, 'utf8').replace(/^\uFEFF/u, ''))
}

function principal() {
  let options
  try {
    options = parseArgs({
      options: {
        inventaire: { type: 'string' },
        caches: { type: 'string' },
        retirer: { type: 'string' },
        question: { type: 'string' },
        donnees: { type: 'string' }
      }
    }).values
  } catch (erreur) {
    console.error(`commande refusée : ${erreur.message}`)
    process.exit(2)
  }
  if (!options.inventaire && !options.caches) {
    console.error('commande refusée : --inventaire ou --caches attendu (bilans JSON du /gc)')
    process.exit(2)
  }
  let inventaire
  let caches
  try {
    inventaire = options.inventaire ? lireJson(options.inventaire) : undefined
    caches = options.caches ? lireJson(options.caches) : undefined
  } catch (erreur) {
    console.error(`commande refusée : bilan illisible : ${erreur.message}`)
    process.exit(2)
  }
  const donnees = resolve(
    options.donnees ?? depotEtDonnees(dirname(fileURLToPath(import.meta.url))).donnees
  )
  const bilan = { date: new Date().toISOString(), ...proposer({ inventaire, caches }) }
  if (options.retirer !== undefined) {
    const choix =
      options.retirer === 'tout'
        ? 'tout'
        : options.retirer
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
    const cheminJournal = join(donnees, 'autowin-os', 'gc-inutiles.jsonl')
    let montrees
    if (options.question) {
      try {
        montrees = lireJson(options.question).propositions.map((p) => p.id)
      } catch (erreur) {
        console.error(`commande refusée : bilan de la question illisible : ${erreur.message}`)
        process.exit(2)
      }
    }
    try {
      bilan.retrait = retirer(bilan.propositions, choix, {
        montrees,
        donnees,
        localAppData: process.env.LOCALAPPDATA,
        maintenant: Date.now(),
        journal: (ligne) => {
          mkdirSync(dirname(cheminJournal), { recursive: true })
          appendFileSync(
            cheminJournal,
            `${JSON.stringify({ date: new Date().toISOString(), ...ligne })}\n`
          )
        }
      })
    } catch (erreur) {
      console.error(`commande refusée : ${erreur.message}`)
      process.exit(2)
    }
  }
  console.log(JSON.stringify(bilan, null, 2))
  process.exit(bilan.retrait?.echecs.length ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) principal()
