/**
 * ICÔNE DU SITE (favicon) d'un onglet du navigateur intégré, rendue en `data:`.
 *
 * Pourquoi `data:` : l'interface n'accepte que `img-src 'self' data: blob:` (src/renderer/index.html).
 * Une adresse d'icône envoyée telle quelle y serait refusée, et la faire charger par l'interface la
 * ferait parler au site. Le processus principal la lit donc avec la session de l'onglet (mêmes
 * cookies, même proxy que la page) et ne passe à l'interface que l'image.
 */
import { extname } from 'node:path'

/** Une icône d'onglet pèse quelques Ko ; au-delà, ce n'est pas une icône qu'on veut dans l'interface. */
export const TAILLE_MAX_ICONE = 96 * 1024

/** Les premières propositions de la page suffisent : elles arrivent dans l'ordre de ses balises. */
const PROPOSITIONS_LUES = 4

const TYPES_PAR_EXTENSION: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

export interface IconeRecuperee {
  ok: boolean
  /** En-tête `Content-Type` de la réponse, s'il y en a un. */
  type: string | null
  octets: Uint8Array
}

/** Lit une adresse d'icône ; rend `ok: false` (sans octets) pour une icône trop lourde ou absente. */
export type RecupererIcone = (url: string) => Promise<IconeRecuperee>

/**
 * Le type d'image à poser dans le `data:`. Une page d'erreur servie avec un code 200 (`text/html`)
 * n'est pas une icône ; un serveur qui ne dit rien de précis (`application/octet-stream`, aucun
 * en-tête) est jugé sur l'extension de l'adresse.
 */
export function typeDIcone(url: string, entete: string | null): string | null {
  const type = (entete ?? '').split(';')[0].trim().toLowerCase()
  if (type.startsWith('image/')) return type
  if (type && type !== 'application/octet-stream') return null
  try {
    return TYPES_PAR_EXTENSION[extname(new URL(url).pathname).toLowerCase()] ?? null
  } catch {
    return null // adresse illisible : pas d'extension à lire, donc pas de type
  }
}

/** L'image en `data:`, ou null quand elle est vide ou trop lourde. */
export function iconeEnDonnees(type: string, octets: Uint8Array): string | null {
  if (octets.byteLength === 0 || octets.byteLength > TAILLE_MAX_ICONE) return null
  return `data:${type};base64,${Buffer.from(octets).toString('base64')}`
}

/**
 * La première icône proposée par la page qui se lit vraiment, en `data:` ; null si aucune ne se lit.
 * Seules les adresses web (`http:`, `https:`) sont lues ; une icône déjà en `data:image/…` passe telle
 * quelle si elle n'est pas trop lourde.
 */
export async function lireIconeDuSite(
  propositions: readonly string[],
  recuperer: RecupererIcone
): Promise<string | null> {
  for (const url of propositions.slice(0, PROPOSITIONS_LUES)) {
    if (/^data:image\//i.test(url)) {
      // Base64 : 4 caractères pour 3 octets ; on borne la chaîne comme l'image décodée.
      if (url.length <= (TAILLE_MAX_ICONE * 4) / 3 + 64) return url
      continue
    }
    if (!/^https?:\/\//i.test(url)) continue
    let reponse: IconeRecuperee
    try {
      reponse = await recuperer(url)
    } catch {
      // Site injoignable, délai dépassé : cette proposition ne donne pas d'icône, la suivante peut-être.
      // Sans aucune icône, l'onglet garde simplement son allure d'avant : il n'y a rien à signaler.
      continue
    }
    if (!reponse.ok) continue
    const type = typeDIcone(url, reponse.type)
    const donnees = type ? iconeEnDonnees(type, reponse.octets) : null
    if (donnees) return donnees
  }
  return null
}
