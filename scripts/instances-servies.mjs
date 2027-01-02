import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/*
 * QUELLES INSTANCES SERVENT CE DÉPÔT À L'UTILISATEUR, ET MONTRENT-ELLES DÉJÀ LE DERNIER CHANGEMENT ?
 *
 * Usage : node scripts/instances-servies.mjs <dossier du dépôt> [--json]
 * Code de sortie : 0 = rien de périmé · 3 = au moins une instance compilée AVANT le dernier commit · 2 = usage.
 *
 * Liste les serveurs en écoute dont le processus (ou un parent, jusqu'à 5 niveaux) cite le dépôt, et les
 * conteneurs Docker Compose du dépôt (dossier de travail dans le dépôt, ou même nom de projet ailleurs).
 * Pour chacun : adresse, genre (« à chaud » : se recharge seul ; « compilée » / « image » : sert une
 * compilation figée) et date du contenu servi, comparée au dernier commit du dépôt.
 *
 * DÉFAUT VÉCU (conv-400, 12/12/2026) : une icône d'onglet ajoutée à uniwork-immo a été « vérifiée » sur un
 * serveur de test lancé par l'agent (next dev, port 3417, depuis sa copie de travail). L'utilisateur, lui,
 * ouvrait `next start` sur 3001 (compilé à 11 h 49) et la pile Docker (image de 11 h 36) : Ctrl+Maj+R n'y
 * pouvait rien. Il fallait recompiler puis relancer ces deux instances, que rien ne nommait.
 */

const GENRES = [
  {
    genre: 'compilée',
    motif:
      /\bnext(\.js)?["']?\s+start\b|next-prod\.mjs["']?\s+start\b|\bvite(\.js)?["']?\s+preview\b|\bserve\s+-s\b|\bhttp-server\b/i
  },
  {
    genre: 'à chaud',
    motif:
      /\bnext(\.js)?["']?\s+dev\b|\bvite(\.js)?["']?(\s|$)|webpack(-dev-server|\s+serve)|--reload\b|\bnodemon\b|electron-vite(\.js)?["']?\s+dev\b|\bdev-rapide\.mjs\b/i
  }
]

/** Le dépôt cité dans un texte (ligne de commande, chemin), sans la casse ni le sens des barres. */
export function citeLeDepot(texte, depot) {
  if (!texte) return false
  const norme = (s) => String(s).replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
  const t = norme(texte)
  const d = norme(depot)
  const i = t.indexOf(d)
  // Le dépôt entier, pas un préfixe : D:\uniwork-immo ne doit pas prendre D:\uniwork-immo-ancien.
  return i >= 0 && !/[\w-]/.test(t.charAt(i + d.length))
}

/** « à chaud » (le serveur relit les sources), « compilée » (il sert une compilation figée) ou « inconnu ». */
export function genreDeServeur(ligneDeCommande) {
  for (const { genre, motif } of GENRES) if (motif.test(ligneDeCommande ?? '')) return genre
  return 'inconnu'
}

/**
 * Rattache un serveur au dépôt quand lui-même ou un parent (5 niveaux au plus) le cite. Rend le serveur
 * et son lanceur : le plus HAUT parent qui cite le dépôt — un gardien qui le relance, s'il y en a un.
 * Null quand rien dans la lignée ne cite le dépôt.
 */
export function rattacherAuDepot(pid, processus, depot) {
  const parPid = new Map(processus.map((p) => [p.pid, p]))
  const serveur = parPid.get(pid)
  let lanceur = null
  let courant = serveur
  for (let niveau = 0; courant && niveau < 6; niveau++) {
    if (citeLeDepot(courant.ligne, depot)) lanceur = courant
    courant = courant.parent === courant.pid ? null : parPid.get(courant.parent)
  }
  return lanceur ? { serveur, lanceur } : null
}

/** Le dossier d'un projet Next cité par la ligne de commande (`…\frontend\node_modules\next\…` → `…\frontend`). */
export function dossierNextCite(ligneDeCommande) {
  const m = /([a-z]:[\\/][^"]*?)[\\/]node_modules[\\/]next[\\/]/i.exec(ligneDeCommande ?? '')
  return m ? m[1] : null
}

/**
 * Le contenu servi est périmé quand il a été figé (compilé, image construite, serveur démarré) avant le
 * dernier commit. Un serveur à chaud relit les sources : il suit le dépôt sans relance.
 */
export function etatDuContenu({ genre, contenuDu }, dernierCommit) {
  if (genre === 'à chaud') return 'à jour'
  // Un serveur non reconnu (base de données, API sans --reload…) : on ne sait pas ce qu'il a figé.
  if (genre === 'inconnu' || !contenuDu || !dernierCommit) return 'inconnu'
  return Date.parse(contenuDu) < Date.parse(dernierCommit) ? 'périmée' : 'à jour'
}

/** Les étiquettes d'un conteneur `docker ps --format json` (`a=b,c=d`) en objet. */
export function etiquettesDocker(texte) {
  const sortie = {}
  for (const paire of String(texte ?? '').split(',')) {
    const i = paire.indexOf('=')
    if (i > 0) sortie[paire.slice(0, i)] = paire.slice(i + 1)
  }
  return sortie
}

/** `2026-12-12 18:11:54 +0100 CET` (docker ps) → ISO. */
export function dateDocker(texte) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})/.exec(String(texte ?? ''))
  return m ? new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`).toISOString() : null
}

/**
 * Les instances qui servent le dépôt. Pure : toutes les lectures du poste sont fournies.
 * `ecoutes` [{port, adresse, pid}], `processus` [{pid, parent, nom, ligne, debut}],
 * `conteneurs` [{nom, image, etiquettes, ports, imageCreee}], `buildNext(dossier)` → date ISO ou null,
 * `commitDuDossier(dossier)` → date ISO du dernier commit qui touche ce dossier, ou null.
 */
export function instancesServies({
  depot,
  dernierCommit,
  ecoutes,
  processus,
  conteneurs,
  buildNext = () => null,
  commitDuDossier = () => null
}) {
  const instances = []
  const vus = new Set()
  for (const e of ecoutes) {
    const lien = rattacherAuDepot(e.pid, processus, depot)
    if (!lien || vus.has(`${e.pid}:${e.port}`)) continue
    vus.add(`${e.pid}:${e.port}`)
    const ligne = lien.serveur.ligne ?? ''
    const genre = genreDeServeur(ligne)
    const dossier = dossierNextCite(ligne)
    const compileLe = genre === 'compilée' && dossier ? buildNext(dossier) : null
    // Le contenu servi date de la compilation chargée au démarrage : la plus ancienne des deux dates.
    const dates = [lien.serveur.debut, compileLe].filter(Boolean).sort()
    const instance = {
      adresse: `http://${e.adresse === '0.0.0.0' || e.adresse === '::' ? 'localhost' : e.adresse}:${e.port}`,
      genre,
      contenuDu: dates[0] ?? null,
      commande: ligne,
      lanceur: lien.lanceur === lien.serveur ? null : lien.lanceur.ligne
    }
    // Un projet Next identifié se compare au dernier commit de SON dossier, pas à celui du dépôt entier.
    const reference = (dossier && commitDuDossier(dossier)) || dernierCommit
    instances.push({ ...instance, etat: etatDuContenu(instance, reference) })
  }
  const projet = path.basename(depot).toLowerCase()
  for (const c of conteneurs) {
    const et = c.etiquettes
    const dossierCompose = et['com.docker.compose.project.working_dir']
    const duDepot = citeLeDepot(dossierCompose, depot)
    if (!duDepot && (et['com.docker.compose.project'] ?? '').toLowerCase() !== projet) continue
    const instance = {
      adresse: c.ports || '(aucun port publié)',
      genre: 'image',
      contenuDu: c.imageCreee,
      commande: `conteneur ${c.nom} (${c.image})`,
      lanceur: duDepot ? null : `construit depuis un AUTRE dossier : ${dossierCompose}`
    }
    instances.push({
      ...instance,
      etat: duDepot ? etatDuContenu(instance, dernierCommit) : 'autre dossier'
    })
  }
  return instances
}

const SUITE = {
  périmée: 'recompile puis relance : un rechargement du navigateur ne suffit pas',
  'autre dossier': 'sert le code d’un autre dossier que ce dépôt'
}

export function rapportTexte(depot, dernierCommit, instances) {
  const lignes = [`Instances qui servent ${depot} (dernier commit ${dernierCommit ?? 'inconnu'}) :`]
  if (instances.length === 0) lignes.push('  aucune : rien n’écoute pour ce dépôt sur ce poste.')
  for (const i of instances) {
    lignes.push(
      `  ${i.etat.toUpperCase().padEnd(13)} ${i.adresse}  ${i.genre}, contenu du ${i.contenuDu ?? '?'}  ${i.commande}`
    )
    if (i.lanceur) lignes.push(`  ${' '.repeat(13)} lancée par : ${i.lanceur}`)
    if (SUITE[i.etat]) lignes.push(`  ${' '.repeat(13)} → ${SUITE[i.etat]}`)
  }
  return lignes.join('\n')
}

// ---- lectures du poste (Windows) ----

/**
 * Joue un script PowerShell qui rend du JSON, et le lit. Sortie forcée en UTF-8 : la page de code de la
 * console change « “ » en « " » sans l'échapper, et le JSON ne se lit plus.
 */
export function lireJsonPowershell(script) {
  const enUtf8 = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${script}`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', enUtf8], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  if (r.status !== 0) throw new Error(`lecture des ports impossible : ${r.stderr}`)
  return JSON.parse(r.stdout)
}

function lireEcoutesEtProcessus() {
  const ps = [
    '$e = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | % { @{port=$_.LocalPort; adresse=$_.LocalAddress; pid=$_.OwningProcess} }',
    "$p = Get-CimInstance Win32_Process | % { @{pid=$_.ProcessId; parent=$_.ParentProcessId; nom=$_.Name; ligne=$_.CommandLine; debut=$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') })} }",
    '@{ecoutes=@($e); processus=@($p)} | ConvertTo-Json -Depth 3 -Compress'
  ].join('; ')
  return lireJsonPowershell(ps)
}

function executableDocker() {
  const candidats = [
    path.join(
      process.env.LOCALAPPDATA ?? '',
      'Programs',
      'DockerDesktop',
      'resources',
      'bin',
      'docker.exe'
    ),
    path.join(
      process.env.ProgramFiles ?? 'C:\\Program Files',
      'Docker',
      'Docker',
      'resources',
      'bin',
      'docker.exe'
    )
  ]
  return candidats.find((c) => existsSync(c)) ?? 'docker'
}

function lireConteneurs() {
  const docker = executableDocker()
  const r = spawnSync(docker, ['ps', '--format', '{{json .}}'], { encoding: 'utf8' })
  if (r.status !== 0) return [] // Docker absent ou arrêté : aucune instance de ce côté.
  return r.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((ligne) => {
      const c = JSON.parse(ligne)
      const i = spawnSync(docker, ['image', 'inspect', '-f', '{{.Created}}', c.Image], {
        encoding: 'utf8'
      })
      return {
        nom: c.Names,
        image: c.Image,
        etiquettes: etiquettesDocker(c.Labels),
        ports: /->/.test(c.Ports) ? c.Ports : '',
        imageCreee:
          i.status === 0 ? new Date(i.stdout.trim()).toISOString() : dateDocker(c.CreatedAt)
      }
    })
}

function dateDuDernierCommit(depot, dossier) {
  const r = spawnSync(
    'git',
    ['-C', depot, 'log', '-1', '--format=%cI', ...(dossier ? ['--', dossier] : [])],
    { encoding: 'utf8' }
  )
  return r.status === 0 && r.stdout.trim() ? new Date(r.stdout.trim()).toISOString() : null
}

function buildNext(dossier) {
  const f = path.join(dossier, '.next', 'BUILD_ID')
  return existsSync(f) ? statSync(f).mtime.toISOString() : null
}

function principal(argv) {
  const json = argv.includes('--json')
  const depot = argv.find((a) => !a.startsWith('--'))
  if (!depot || !existsSync(depot)) {
    console.error('Usage : node scripts/instances-servies.mjs <dossier du dépôt> [--json]')
    return 2
  }
  const absolu = path.resolve(depot)
  const { ecoutes, processus } = lireEcoutesEtProcessus()
  const dernierCommit = dateDuDernierCommit(absolu)
  const instances = instancesServies({
    depot: absolu,
    dernierCommit,
    ecoutes,
    processus,
    conteneurs: lireConteneurs(),
    buildNext,
    commitDuDossier: (dossier) => dateDuDernierCommit(absolu, dossier)
  })
  console.log(
    json
      ? JSON.stringify({ depot: absolu, dernierCommit, instances }, null, 2)
      : rapportTexte(absolu, dernierCommit, instances)
  )
  return instances.some((i) => i.etat === 'périmée') ? 3 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exitCode = principal(process.argv.slice(2))
