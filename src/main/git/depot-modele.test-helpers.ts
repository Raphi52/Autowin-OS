import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * Un dépôt de départ construit UNE fois par fichier de test, puis recopié pour chaque cas.
 *
 * `init`, `add` et `commit` remplacent des fichiers par renommage, et c'est là que Windows se fige sur ce poste :
 * jusqu'à 21 s pour un seul renommage (2026-12-31). Un cas les payait tous avant de commencer. La copie ne lance
 * aucun git et ne renomme rien.
 *
 * À appeler au niveau du fichier, pas dans un cas : le modèle est retiré à la fin du fichier.
 */
export function depotModele(construire: (racine: string) => void): (cible: string) => void {
  let modele: string | undefined
  afterAll(() => {
    if (modele) supprimerArbre(modele)
  })
  return (cible) => {
    if (!modele) {
      const racine = mkdtempSync(join(tmpdir(), 'autowin-modele-'))
      try {
        construire(racine)
      } catch (erreur) {
        supprimerArbre(racine)
        throw erreur
      }
      modele = racine
    }
    // Sous l'Electron de l'app, `cpSync` date sinon la copie de maintenant : git la croirait modifiée.
    cpSync(modele, cible, { recursive: true, preserveTimestamps: true })
    daterLIndex(cible)
  }
}

/**
 * Note dans l'index la date de création des fichiers recopiés, la seule que la copie change. Sans elle, le dépôt
 * paraît modifié aux commandes qui ne comparent que les dates. `git update-index --refresh` ferait de même, mais
 * en renommant un fichier. Format : https://git-scm.com/docs/index-format (version 2, celle de git par défaut).
 */
function daterLIndex(depot: string): void {
  const chemin = join(depot, '.git', 'index')
  if (!existsSync(chemin)) return
  const index = readFileSync(chemin)
  if (index.toString('latin1', 0, 4) !== 'DIRC' || index.readUInt32BE(4) !== 2) {
    throw new Error(`index git d'une version inattendue : ${chemin}`)
  }
  let debut = 12
  for (let reste = index.readUInt32BE(8); reste > 0; reste--) {
    const nom = index.toString('utf8', debut + 62, index.indexOf(0, debut + 62))
    const fichier = statSync(join(depot, nom), { bigint: true })
    // Git pour Windows range la date de création là où les autres systèmes ont celle du dernier changement.
    const date = process.platform === 'win32' ? fichier.birthtimeNs : fichier.ctimeNs
    index.writeUInt32BE(Number(date / 1_000_000_000n), debut)
    index.writeUInt32BE(Number(date % 1_000_000_000n), debut + 4)
    debut += Math.ceil((62 + Buffer.byteLength(nom) + 1) / 8) * 8
  }
  const corps = index.subarray(0, -20)
  writeFileSync(chemin, Buffer.concat([corps, createHash('sha1').update(corps).digest()]))
}

/**
 * `git init` sans les exemples de crochets que git recopie dans chaque dépôt : quatorze fichiers jamais lus,
 * qu'il faudrait recopier puis effacer à chaque cas. Les dossiers `hooks` et `info` restent, comme d'habitude.
 */
export function initSansExemples(racine: string, ...options: string[]): void {
  execFileSync('git', ['init', '-q', '--template=', '-b', 'main', ...options], { cwd: racine })
  const git = options.includes('--bare') ? racine : join(racine, '.git')
  mkdirSync(join(git, 'hooks'), { recursive: true })
  mkdirSync(join(git, 'info'), { recursive: true })
  writeFileSync(join(git, 'info', 'exclude'), '')
}
