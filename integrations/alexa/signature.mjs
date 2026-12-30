/**
 * L'adresse du relais est publique : seules les requêtes signées par Amazon pour NOTRE skill passent.
 * https://developer.amazon.com/en-US/docs/alexa/custom-skills/host-a-custom-skill-as-a-web-service.html
 */
import { X509Certificate, verify } from 'node:crypto'
import { rootCertificates } from 'node:tls'

const TOLERANCE_MS = 150_000
const chaines = new Map()

export function urlDeCertificatValide(brute) {
  let u
  try {
    u = new URL(brute)
  } catch {
    return false
  }
  return (
    u.protocol === 'https:' &&
    u.hostname === 's3.amazonaws.com' &&
    u.port === '' && // URL retire déjà le 443 par défaut
    u.pathname.replace(/\/{2,}/g, '/').startsWith('/echo.api/')
  )
}

const emisPar = (c, parent) => c.checkIssued(parent) && c.verify(parent.publicKey)

export function chaineValide(pem, { racines = rootCertificates, maintenant = Date.now() } = {}) {
  const blocs = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
  const certs = blocs.map((b) => new X509Certificate(b))
  if (!certs.length) throw new Error('chaîne de certificats vide')
  const [feuille] = certs
  if (maintenant < Date.parse(feuille.validFrom) || maintenant > Date.parse(feuille.validTo))
    throw new Error('certificat hors validité')
  if (!feuille.checkHost('echo-api.amazon.com')) throw new Error('certificat d’un autre domaine')
  const ancres = racines.map((r) => new X509Certificate(r))
  for (let i = 0; i < certs.length; i++) {
    if (ancres.some((r) => r.fingerprint256 === certs[i].fingerprint256 || emisPar(certs[i], r)))
      return feuille
    if (!certs[i + 1] || !emisPar(certs[i], certs[i + 1])) break
  }
  throw new Error('chaîne non reliée à une autorité connue')
}

/** Lève une erreur si la requête ne vient pas d'Amazon pour cette skill ; sinon rend le corps lu. */
export async function verifierRequete(entetes, brut, skillId, o = {}) {
  const maintenant = o.maintenant ?? Date.now()
  if (!skillId) throw new Error('skillId absent de config.json')
  const url = entetes.signaturecertchainurl
  if (!urlDeCertificatValide(url)) throw new Error('adresse de certificat refusée')
  let pem = chaines.get(url)
  if (!pem) {
    const r = await (o.fetch ?? fetch)(url, { signal: AbortSignal.timeout(4000) })
    if (!r.ok) throw new Error(`certificat introuvable (${r.status})`)
    pem = await r.text()
  }
  const feuille = chaineValide(pem, { ...o, maintenant })
  chaines.set(url, pem)
  const signature = Buffer.from(entetes['signature-256'] ?? '', 'base64')
  if (!verify('RSA-SHA256', brut, feuille.publicKey, signature)) throw new Error('signature fausse')
  const corps = JSON.parse(brut.toString('utf8'))
  if (!(Math.abs(maintenant - Date.parse(corps.request?.timestamp)) <= TOLERANCE_MS))
    throw new Error('requête trop ancienne')
  const id =
    corps.context?.System?.application?.applicationId ?? corps.session?.application?.applicationId
  if (id !== skillId) throw new Error('requête d’une autre skill')
  return corps
}
