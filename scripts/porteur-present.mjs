// UN PORTEUR (commit perdu, branche de secours, copie de travail) A-T-IL ENCORE DU CONTENU ABSENT DE LA CIBLE ?
//   node scripts/porteur-present.mjs --depot <dépôt> --cible origin/master [--copie <chemin>]... [<commit ou ref>]...
//
// Pour `/git` (étape 2, « trier par contenu ») : un diff textuel dit « manquant » à tort dès que le travail est arrivé
// réécrit, déplacé ou dans un autre ordre. Ici, chaque LIGNE AJOUTÉE par le porteur (par rapport à son parent pour un
// commit, à son HEAD pour une copie, fichiers non suivis compris) est cherchée telle quelle, espaces de bord ôtés, dans
// la version de la cible du même fichier. Lignes vides et ponctuation seule (« }); ») ignorées.
// Verdict : VIDE (le porteur n'ajoute rien), DOUBLON (toutes ses lignes sont déjà sur la cible), A_LIRE (des lignes
// manquent : elles sont listées, fichier par fichier, pour juger à la main — réécrit autrement, dépassé ou unique).
// Lecture seule : aucun git qui écrit. Né en conv-150 (2026-12-13), sur 30 porteurs du dépôt Clautilde.
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ARBRE_VIDE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const MAX_MANQUANTES = 20

const git = (dossier, ...a) =>
  execFileSync('git', a, {
    cwd: dossier,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore']
  })

/** Lignes qui portent du contenu : espaces de bord ôtés, sans les vides ni la ponctuation seule. */
export function lignesUtiles(texte) {
  return String(texte ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^[\s{}()[\];,]*$/.test(l))
}

/** Combien de ces lignes figurent (n'importe où, dans n'importe quel ordre) dans le texte de la cible. */
export function partPresente(ajoutees, texteCible) {
  const cible = new Set(lignesUtiles(texteCible))
  const manquantes = ajoutees.filter((l) => !cible.has(l))
  return { total: ajoutees.length, presentes: ajoutees.length - manquantes.length, manquantes }
}

function texteSurCible(depot, cible, chemin) {
  try {
    return git(depot, 'show', `${cible}:${chemin}`)
  } catch {
    return null
  }
}

/** Lignes ajoutées d'un diff -U0, par fichier. */
function ajoutsParFichier(sortieDiff) {
  const parFichier = new Map()
  let courant = null
  for (const l of sortieDiff.split(/\r?\n/)) {
    if (l.startsWith('+++ ')) {
      courant = l === '+++ /dev/null' ? null : l.slice(6)
      if (courant && !parFichier.has(courant)) parFichier.set(courant, [])
    } else if (courant && l.startsWith('+') && !l.startsWith('+++')) {
      parFichier.get(courant).push(...lignesUtiles(l.slice(1)))
    }
  }
  return parFichier
}

/** Fichiers supprimés par le porteur (`git diff --name-status`). */
function supprimesDe(sortieNameStatus) {
  return sortieNameStatus
    .split(/\r?\n/)
    .filter((l) => l.startsWith('D\t'))
    .map((l) => l.slice(2))
}

/**
 * Verdict d'un porteur. `porteur` : un commit ou une ref, comparé à son premier parent. `copie` : une copie de travail,
 * ses changements non commités (fichiers non suivis compris) comparés à son HEAD.
 */
export function jugerPorteur({ depot, cible, porteur = null, copie = null }) {
  let ajouts
  let supprimes
  if (copie) {
    ajouts = ajoutsParFichier(git(copie, 'diff', '-U0', '--no-renames', '--no-color', 'HEAD'))
    supprimes = supprimesDe(git(copie, 'diff', '--name-status', '--no-renames', 'HEAD'))
    const nonSuivis = git(copie, 'ls-files', '--others', '--exclude-standard')
      .split(/\r?\n/)
      .filter(Boolean)
    for (const f of nonSuivis) {
      const chemin = join(copie, f)
      if (existsSync(chemin)) ajouts.set(f, lignesUtiles(readFileSync(chemin, 'utf8')))
    }
  } else {
    let parent
    try {
      parent = git(depot, 'rev-parse', `${porteur}^`).trim()
    } catch {
      parent = ARBRE_VIDE
    }
    ajouts = ajoutsParFichier(
      git(depot, 'diff', '-U0', '--no-renames', '--no-color', parent, porteur)
    )
    supprimes = supprimesDe(git(depot, 'diff', '--name-status', '--no-renames', parent, porteur))
  }
  const fichiers = []
  let total = 0
  let presentes = 0
  for (const [chemin, lignes] of ajouts) {
    const surCible = texteSurCible(depot, cible, chemin)
    const r = partPresente(lignes, surCible ?? '')
    total += r.total
    presentes += r.presentes
    if (r.manquantes.length > 0) {
      fichiers.push({
        chemin,
        total: r.total,
        presentes: r.presentes,
        manquantes: r.manquantes.slice(0, MAX_MANQUANTES),
        absentDeLaCible: surCible == null
      })
    }
  }
  // Une suppression que la cible n'a pas faite est aussi du contenu à juger.
  const supprimesEncorePresents = supprimes.filter((f) => texteSurCible(depot, cible, f) != null)
  const verdict =
    total === 0 && supprimesEncorePresents.length === 0
      ? 'VIDE'
      : fichiers.length === 0 && supprimesEncorePresents.length === 0
        ? 'DOUBLON'
        : 'A_LIRE'
  return {
    ...(copie ? { copie } : { porteur }),
    verdict,
    total,
    presentes,
    fichiers,
    ...(supprimesEncorePresents.length ? { supprimesEncorePresents } : {})
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const a = process.argv.slice(2)
  const valeur = (nom) => (a.includes(nom) ? a[a.indexOf(nom) + 1] : null)
  const depot = valeur('--depot') ?? process.cwd()
  const cible = valeur('--cible') ?? 'origin/main'
  const copies = []
  const porteurs = []
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] === '--depot' || a[i] === '--cible') i += 1
    else if (a[i] === '--copie') copies.push(a[(i += 1)])
    else porteurs.push(a[i])
  }
  const resultats = [
    ...porteurs.map((porteur) => jugerPorteur({ depot, cible, porteur })),
    ...copies.map((copie) => jugerPorteur({ depot, cible, copie }))
  ]
  console.log(JSON.stringify(resultats, null, 2))
}
