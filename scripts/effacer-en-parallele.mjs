/**
 * EFFACE UN DOSSIER PLUSIEURS FICHIERS À LA FOIS — module à importer, pas une commande.
 *
 * POURQUOI PLUSIEURS À LA FOIS : sur ce poste, l'antivirus retient chaque suppression. Mesuré le
 * 2026-12-24 sur D:, 1 000 à 4 000 petits fichiers par essai, disque plus ou moins chargé : 23 à 52
 * fichiers/s un par un, 39 à 48 avec 4 fils, 68 à 364 avec 32. Avec 48 fils, pas mieux (180 à 350),
 * pour 200 Mo de mémoire de plus.
 *
 * POURQUOI DES FILS (`worker_threads`) et non `fs/promises` : les gestes asynchrones de Node passent
 * par quatre fils en tout, et sous Windows ce nombre ne se règle qu'avant le lancement du processus.
 *
 * CE QUI NE CHANGE PAS : chaque élément est retiré par `supprimerArbre`, le seul moyen sûr du dépôt
 * (un lien est retiré sans être suivi, la lecture seule est levée, un verrou passager est réessayé).
 * Ce module ne décide que de l'ordre :
 *   1. les fichiers et les liens, à plusieurs ; un élément bloqué n'arrête pas les autres ;
 *   2. les dossiers vidés, du plus profond au moins profond ;
 *   3. `enDernier`, puis le dossier lui-même, seulement si rien n'est resté.
 * Une passe coupée ou bloquée laisse donc `enDernier` en place : une corbeille du `/gc` garde son
 * manifeste, et la passe suivante la reprend au lieu de la mettre de côté.
 */
import { once } from 'node:events'
import { lstatSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import { require as exiger } from 'tsx/cjs/api'

/*
 * Par le `require` de tsx et non par `import` : le Node 20 du poste ne lit pas le TypeScript, et un fil
 * n'y hérite pas de `tsx`, même lancé avec `--import tsx` (« Unknown file extension ".ts" »).
 */
const { motifDeRefus, supprimerArbre } = exiger(
  '../src/main/fichiers/fs-supprimer.ts',
  import.meta.url
)
const { enParallele } = exiger('../src/main/fichiers/parallele-borne.ts', import.meta.url)

const FILS = 32
/** Éléments confiés à un fil en une fois. Un seul lot se fait sur place, sans démarrer de fil. */
const LOT = 40
/** Distingue nos fils des autres : Vitest importe ce module depuis un fil à lui. */
const ROLE = 'effacer-en-parallele'

/** Retire chaque élément, et rend le message d'erreur de ceux qui restent. */
function effacerLot(chemins) {
  const echecs = []
  for (const chemin of chemins) {
    try {
      supprimerArbre(chemin)
    } catch (erreur) {
      echecs.push(erreur.message)
    }
  }
  return echecs
}

/** Fichiers et liens de `racine` (sauf `enDernier`), et ses dossiers par profondeur. Aucun lien suivi. */
function parcourir(racine, enDernier) {
  const feuilles = []
  const niveaux = []
  let niveau = [racine]
  while (niveau.length > 0) {
    const suivant = []
    for (const dossier of niveau) {
      for (const entree of readdirSync(dossier, { withFileTypes: true })) {
        const chemin = join(dossier, entree.name)
        const garde = dossier === racine && entree.name.toLowerCase() === enDernier?.toLowerCase()
        if (entree.isDirectory()) suivant.push(chemin)
        else if (!garde) feuilles.push(chemin)
      }
    }
    niveaux.push(suivant)
    niveau = suivant
  }
  return { feuilles, niveaux }
}

function enLots(chemins) {
  const lots = []
  for (let i = 0; i < chemins.length; i += LOT) lots.push(chemins.slice(i, i + LOT))
  return lots
}

/**
 * Efface `racine` et tout son contenu. `enDernier` nomme le fichier de la racine à retirer après tout
 * le reste. Rejette si le chemin est refusé (`motifDeRefus`) ou si un élément reste bloqué ; dans ce
 * cas `racine` et `enDernier` sont encore là.
 */
export async function effacerEnParallele(racine, { enDernier } = {}) {
  const refus = motifDeRefus(racine)
  if (refus) throw new Error(`effacerEnParallele : ${refus}`)
  const cible = resolve(racine)
  // Un lien, un fichier ou un chemin absent n'a pas de contenu à répartir.
  if (!lstatSync(cible, { throwIfNoEntry: false })?.isDirectory()) return supprimerArbre(cible)

  const { feuilles, niveaux } = parcourir(cible, enDernier)
  const lots = enLots(feuilles)
  const nombre = lots.length > 1 ? Math.min(FILS, lots.length) : 0
  const ouvriers = Array.from(
    { length: nombre },
    () => new Worker(new URL(import.meta.url), { workerData: ROLE })
  )
  const libres = [...ouvriers]
  const confier = async (lot) => {
    const ouvrier = libres.pop()
    if (!ouvrier) return effacerLot(lot)
    const reponse = once(ouvrier, 'message')
    ouvrier.postMessage(lot)
    const [echecs] = await reponse
    libres.push(ouvrier)
    return echecs
  }
  const effacerTous = async (aEffacer) => {
    const echecs = (await enParallele(aEffacer, nombre || 1, confier)).flat()
    if (echecs.length > 0)
      throw new Error(`${echecs.length} élément(s) non supprimé(s), dont : ${echecs[0]}`)
  }
  try {
    await effacerTous(lots)
    for (const niveau of niveaux.reverse()) await effacerTous(enLots(niveau))
  } finally {
    await Promise.all(ouvriers.map((ouvrier) => ouvrier.terminate()))
  }
  // Il ne reste que `enDernier` et le dossier lui-même.
  supprimerArbre(cible)
}

if (workerData === ROLE) {
  parentPort.on('message', (lot) => parentPort.postMessage(effacerLot(lot)))
}
