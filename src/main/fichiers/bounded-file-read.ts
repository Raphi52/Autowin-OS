import { constants, realpath as realpathRappel } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { promisify } from 'node:util'

/** La canonisation de `realpathSync` : celle de `fs/promises` développe les noms courts de Windows. */
const realpath = promisify(realpathRappel)

async function dansUneRacine(canonical: string, allowedRoots: readonly string[]): Promise<boolean> {
  for (const root of allowedRoots) {
    const racine = await realpath(root).catch(() => undefined)
    if (racine === undefined) continue
    const rel = relative(racine, canonical)
    if (rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))) return true
  }
  return false
}

async function readFromHandle(
  path: string,
  byteLimit: number,
  allowedRoots: readonly string[]
): Promise<Buffer> {
  const noFollow = constants.O_NOFOLLOW ?? 0
  const fichier = await open(path, constants.O_RDONLY | noFollow)
  try {
    const ouvert = await fichier.stat()
    if (!ouvert.isFile()) throw new Error('La cible Behaviour doit être un fichier')
    const finalPath = await realpath(path)
    if (!(await dansUneRacine(finalPath, allowedRoots)))
      throw new Error('La cible finale du fichier est hors des racines autorisées')
    const finalStat = await stat(finalPath)
    if (ouvert.dev !== finalStat.dev || ouvert.ino !== finalStat.ino)
      throw new Error('Le fichier Behaviour a changé pendant son ouverture')
    const buffer = Buffer.allocUnsafe(byteLimit)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await fichier.read(buffer, offset, buffer.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    return buffer.subarray(0, offset)
  } finally {
    await fichier.close()
  }
}

/** Lit un fichier autorisé, borné en taille, sans tenir le fil principal. */
export async function readBoundedUtf8FileWithin(
  path: string,
  allowedRoots: string[],
  maxBytes: number
): Promise<string> {
  const canonical = await realpath(path)
  if (!(await dansUneRacine(canonical, allowedRoots)))
    throw new Error('Fichier hors des racines autorisées')
  const contents = await readFromHandle(canonical, maxBytes + 1, allowedRoots)
  if (contents.length > maxBytes)
    throw new Error(`Fichier trop volumineux (limite ${maxBytes} octets)`)
  return contents.toString('utf8')
}
