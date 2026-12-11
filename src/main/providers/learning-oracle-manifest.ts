import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { TrustedLearningOracle } from './types'

interface PackageShape {
  autowin?: { learningOracles?: unknown }
}

interface EntreeOracleNormalisee {
  index: number
  command: string
  covers: string[]
  attestedPaths: string[]
  parArguments: boolean
  couvreSesArguments: boolean
}

interface CacheEmpreinteFichier {
  mtimeMs: number
  size: number
  sha256: string
}

interface CacheManifestePaquet {
  mtimeMs: number
  size: number
  entrees: readonly EntreeOracleNormalisee[]
}

// Plafonds de cache en mémoire : les copies de travail créées au fil des jours ont chacune leurs
// chemins ; borner la taille évite une croissance infinie sans jamais perturber le travail actif.
const PLAFOND_CACHE_FICHIERS = 512
const PLAFOND_CACHE_PAQUETS = 64

const CACHE_EMPREINTES = new Map<string, CacheEmpreinteFichier>()
const CACHE_PAQUETS = new Map<string, CacheManifestePaquet>()

function memoriserBorne<V>(cache: Map<string, V>, cle: string, valeur: V, plafond: number): void {
  if (cache.has(cle)) cache.delete(cle)
  else if (cache.size >= plafond) {
    const plusAncien = cache.keys().next().value
    if (plusAncien !== undefined) cache.delete(plusAncien)
  }
  cache.set(cle, valeur)
}

function safeCoveragePattern(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 240 &&
    !isAbsolute(value) &&
    !value.replace(/\\/gu, '/').split('/').includes('..')
  )
}

function safeAttestedFile(value: unknown): value is string {
  return safeCoveragePattern(value) && !value.includes('*')
}

function normaliserOraclesDuPaquet(configured: unknown): EntreeOracleNormalisee[] {
  if (!Array.isArray(configured)) return []
  return configured.slice(0, 16).flatMap((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    const record = value as Record<string, unknown>
    const command =
      typeof record.command === 'string' ? record.command.replace(/\s+/gu, ' ').trim() : ''
    const covers = Array.isArray(record.covers)
      ? [
          ...new Set(
            record.covers.filter(safeCoveragePattern).map((item) => item.replace(/\\/gu, '/'))
          )
        ].slice(0, 32)
      : []
    const attestedPaths = Array.isArray(record.attests)
      ? [
          ...new Set(
            record.attests.filter(safeAttestedFile).map((item) => item.replace(/\\/gu, '/'))
          )
        ].slice(0, 64)
      : []
    const parArguments = record.couvreSesArguments === true
    // `covers` reste EXIGE pour la forme classique : sans lui, un oracle exact n'atteste rien et
    // le declarer serait un piege silencieux. La forme par arguments en est dispensee, sa portee
    // venant de la commande elle-meme.
    if (
      !command ||
      command.length > 500 ||
      (!parArguments && covers.length === 0) ||
      attestedPaths.length === 0
    )
      return []
    /*
     * `couvreSesArguments` autorise UNE seule chose : que la couverture vienne des arguments de la
     * commande au lieu de `covers`. Elle est donc lue STRICTEMENT (`=== true`), et une entree qui
     * la porte n'a pas besoin de `covers` -- sa portee se prouve, elle ne se declare pas.
     */
    const couvreSesArguments = record.couvreSesArguments === true
    return [{ index, command, covers, attestedPaths, parArguments, couvreSesArguments }]
  })
}

async function lireOraclesDeclares(cwd: string): Promise<readonly EntreeOracleNormalisee[]> {
  const cheminPaquet = resolve(cwd, 'package.json')
  const info = await stat(cheminPaquet)
  if (!info.isFile()) return []
  const enCache = CACHE_PAQUETS.get(cheminPaquet)
  if (enCache && enCache.mtimeMs === info.mtimeMs && enCache.size === info.size) {
    return enCache.entrees
  }
  const rawPackage = await readFile(cheminPaquet, 'utf8')
  const configured = (JSON.parse(rawPackage) as PackageShape).autowin?.learningOracles
  const entrees = normaliserOraclesDuPaquet(configured)
  memoriserBorne(
    CACHE_PAQUETS,
    cheminPaquet,
    { mtimeMs: info.mtimeMs, size: info.size, entrees },
    PLAFOND_CACHE_PAQUETS
  )
  return entrees
}

async function sha256FichierAtteste(cheminComplet: string): Promise<string> {
  const info = await stat(cheminComplet)
  if (!info.isFile()) throw new Error('Le fichier attesté n’est pas un fichier ordinaire')
  const enCache = CACHE_EMPREINTES.get(cheminComplet)
  if (enCache && enCache.mtimeMs === info.mtimeMs && enCache.size === info.size) {
    return enCache.sha256
  }
  const contenu = await readFile(cheminComplet)
  const sha256 = createHash('sha256').update(contenu).digest('hex')
  memoriserBorne(
    CACHE_EMPREINTES,
    cheminComplet,
    { mtimeMs: info.mtimeMs, size: info.size, sha256 },
    PLAFOND_CACHE_FICHIERS
  )
  return sha256
}

/**
 * Charge en asynchrone une déclaration opérateur présente AVANT l'exécution du modèle.
 * Chaque fichier attesté et `package.json` sont mis en cache sur `(mtimeMs, size)` pour supprimer
 * les `readFileSync` bloquants qui figeaient le processus principal au lancement des runs.
 */
export async function loadTrustedLearningOracles(cwd: string): Promise<TrustedLearningOracle[]> {
  try {
    const entrees = await lireOraclesDeclares(cwd)
    const resultats: TrustedLearningOracle[] = []
    for (const entree of entrees) {
      const attestedFiles: Array<{ path: string; sha256: string }> = []
      let lectureOk = true
      for (const path of entree.attestedPaths) {
        const cheminComplet = resolve(cwd, path)
        try {
          const sha256 = await sha256FichierAtteste(cheminComplet)
          attestedFiles.push({ path, sha256 })
        } catch {
          CACHE_EMPREINTES.delete(cheminComplet)
          lectureOk = false
          break
        }
      }
      if (!lectureOk) continue
      const attestation = createHash('sha256')
        .update(
          JSON.stringify({
            index: entree.index,
            command: entree.command,
            covers: entree.covers,
            attestedFiles,
            parArguments: entree.parArguments
          })
        )
        .digest('hex')
      resultats.push({
        command: entree.command,
        covers: entree.covers,
        attestedFiles: entree.attestedPaths,
        attestation,
        ...(entree.couvreSesArguments ? { couvreSesArguments: entree.couvreSesArguments } : {})
      })
    }
    return resultats
  } catch {
    CACHE_PAQUETS.delete(resolve(cwd, 'package.json'))
    return []
  }
}
