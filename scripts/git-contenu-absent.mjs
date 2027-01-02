// CE QU'UN TRAVAIL NON PUBLIÉ APPORTE VRAIMENT — pour /git (étape 2) : lignes déjà en ligne, publiées puis réécrites, ou JAMAIS publiées.
//   node scripts/git-contenu-absent.mjs --depot <dépôt> [--base origin/main] [--detail 40] <commit|branche|copie de travail>...
//
// Lecture seule. Né le 2026-12-16 (conv-2596) : deux commits au même titre portaient deux écritures différentes ;
// le message les disait identiques, seules les lignes jamais publiées montraient l'écart.
// « JAMAIS 0 » : le contenu est en ligne ou y a été remplacé. Au-delà, rien n'est conclu : ces lignes se LISENT, car la
// même fonction a pu être réécrite autrement. L'historique n'est lu que sur les fichiers du travail : une ligne publiée
// dans un autre fichier puis retirée compte « jamais » — l'erreur va toujours vers une lecture de trop.
// Chaque fichier aux lignes « jamais » dit son état sur la base : présent, supprimé (date, commit) ou jamais dedans —
// un écran retiré exprès et un travail perdu ne se lisent pas pareil (conv-3026).
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
const nette = (ligne) => ligne.trim().replace(/\s+/g, ' ')
/** Une accolade seule ou `});` se retrouve partout : elle ne prouve rien. */
const parlante = (ligne) => ligne.length > 5 && /[\p{L}\p{N}]{3}/u.test(ligne)

function lignesAjoutees(diff) {
  const ajouts = []
  let fichier = ''
  for (const ligne of diff.split('\n')) {
    if (ligne.startsWith('+++ ')) {
      fichier = ligne.slice(4).replace(/^b\//, '').trim()
      continue
    }
    const texte = ligne.startsWith('+') ? nette(ligne.slice(1)) : ''
    if (parlante(texte)) ajouts.push({ fichier, texte })
  }
  return ajouts
}

/** Sans ancêtre commun avec la base (une photo d'agent enregistrée seule) : tout son contenu compte comme ajouté. */
const ARBRE_VIDE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
function soucheCommune(cwd, revision, base) {
  try {
    return git(cwd, 'merge-base', revision, base).trim()
  } catch (erreur) {
    // Code 1 sans message : git n'a trouvé aucun ancêtre. Le reste (révision inconnue) est une vraie erreur.
    if (erreur.status === 1 && !erreur.stderr) return undefined
    throw erreur
  }
}

/** Les lignes qu'un commit, ou une copie de travail (fichiers non suivis compris), ajoute depuis sa souche commune. */
function apport(depot, base, porteur) {
  const copie = existsSync(porteur) && statSync(porteur).isDirectory()
  const cwd = copie ? porteur : depot
  const souche = soucheCommune(cwd, copie ? 'HEAD' : porteur, base)
  const depart = souche ?? ARBRE_VIDE
  const bornes = copie ? [depart] : [depart, porteur]
  const ajouts = lignesAjoutees(
    git(cwd, 'diff', '-U0', '--no-color', '--no-ext-diff', ...bornes, '--')
  )
  if (copie) {
    const neufs = git(cwd, 'ls-files', '-z', '--others', '--exclude-standard')
    for (const fichier of neufs.split('\0').filter(Boolean))
      for (const ligne of readFileSync(join(cwd, fichier), 'utf8').split('\n'))
        if (parlante(nette(ligne))) ajouts.push({ fichier, texte: nette(ligne) })
  }
  return { nom: copie ? basename(resolve(porteur)) : porteur, souche: souche ?? 'aucune', ajouts }
}

export function comparerAuPublie({ depot, base = 'origin/main', porteurs }) {
  const apports = porteurs.map((porteur) => apport(depot, base, porteur))
  const enLigne = new Set(
    git(depot, 'grep', '-h', '-I', '-e', '', base, '--').split('\n').map(nette)
  )
  const fichiers = [...new Set(apports.flatMap((a) => a.ajouts.map((x) => x.fichier)))]
  const publiees = new Set()
  for (let i = 0; i < fichiers.length; i += 100) {
    const lot = fichiers.slice(i, i + 100)
    const histoire = git(
      depot,
      ...['log', '-p', '-m', '-U0', '--no-color', '--no-ext-diff', base, '--', ...lot]
    )
    for (const { texte } of lignesAjoutees(histoire)) publiees.add(texte)
  }
  const etats = new Map()
  return apports.map(({ nom, souche, ajouts }) => {
    const absentes = ajouts.filter((x) => !enLigne.has(x.texte))
    const jamais = absentes.filter((x) => !publiees.has(x.texte))
    const fichiersJamais = [...new Set(jamais.map((x) => x.fichier))]
    for (const f of fichiersJamais) if (!etats.has(f)) etats.set(f, etatSurLaBase(depot, base, f))
    return {
      nom,
      souche,
      ajouts: ajouts.length,
      enLigne: ajouts.length - absentes.length,
      reecrites: absentes.length - jamais.length,
      jamais,
      fichiers: Object.fromEntries(fichiersJamais.map((f) => [f, etats.get(f)]))
    }
  })
}

/** Un fichier aux lignes jamais publiées : encore sur la base, retiré de la base (quand, par quel commit), ou jamais dedans. */
function etatSurLaBase(depot, base, fichier) {
  if (git(depot, 'ls-tree', '--name-only', base, '--', fichier).trim()) return { etat: 'present' }
  const retrait = git(depot, 'log', '-1', '--diff-filter=D', '--format=%H %cs', base, '--', fichier).trim()
  if (!retrait) return { etat: 'jamais' }
  const [commit, date] = retrait.split(' ')
  return { etat: 'supprime', commit, date }
}

const LIBELLE_ETAT = {
  present: () => 'sur la base',
  supprime: ({ commit, date }) => `supprimé de la base le ${date} (${commit.slice(0, 9)})`,
  jamais: () => 'jamais sur la base'
}

function afficher(resultat, detail) {
  const { nom, souche, ajouts, enLigne, reecrites, jamais, fichiers } = resultat
  console.log(
    `${nom} · souche ${souche.slice(0, 9)} · ${ajouts} lignes ajoutées · en ligne ${enLigne} · publiées puis réécrites ${reecrites} · JAMAIS ${jamais.length}`
  )
  const parFichier = new Map()
  for (const { fichier } of jamais) parFichier.set(fichier, (parFichier.get(fichier) ?? 0) + 1)
  for (const [fichier, n] of parFichier) {
    const etat = fichiers[fichier]
    console.log(`    ${n} ${fichier} · ${LIBELLE_ETAT[etat.etat](etat)}`)
  }
  for (const { fichier, texte } of jamais.slice(0, detail))
    console.log(`      ${basename(fichier)} > ${texte.slice(0, 190)}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const option = (nom, defaut) => {
    const i = args.indexOf(nom)
    return i < 0 ? defaut : args.splice(i, 2)[1]
  }
  const depot = option('--depot', '.')
  const base = option('--base', 'origin/main')
  const detail = Number(option('--detail', 0))
  if (!args.length) {
    console.error('Usage : --depot <dépôt> [--base origin/main] [--detail 40] <commit|copie>...')
    process.exit(2)
  }
  for (const r of comparerAuPublie({ depot, base, porteurs: args })) afficher(r, detail)
}
