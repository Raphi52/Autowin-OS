/**
 * Rédaction générique des secrets dans une trace (clés sensibles + motifs de valeurs).
 * Utilitaire NEUTRE, indépendant de toute source de trace — réutilisé par le spool natif et la
 * lecture des traces. Aucune sémantique provider-spécifique.
 */

/**
 * Le motif est SÉPARÉ en deux moitiés de natures différentes — distinction imposée par l'audit du
 * 2026-07-30 :
 *  - `KEYED` reconnaît « <mot-clé> = <n'importe quoi> ». Sans exigence sur la valeur, il attrape aussi
 *    « le champ token: obligatoire ». C'est SANS DANGER pour rédiger (sur-rédiger ne coûte rien) mais
 *    inacceptable pour un garde qui ACCEPTE ou REFUSE : un faux refus bloquerait un fait légitime.
 *  - `SHAPES` reconnaît des formes intrinsèquement discriminantes (clé AWS, JWT, `ghp_`, clé privée…) :
 *    quasi aucun faux positif, donc réutilisable par un garde de décision.
 * La rédaction utilise les DEUX ; `brain-remember.ts` n'importe que `SHAPES`.
 */
const KEYED = String.raw`(Bearer\s+)[^\s"']+|((?:api[_-]?key|token|secret|password|mdp|mot de passe)["']?\s*(?::\s*[A-Za-z_$][\w.$<>\[\]| ]*)?(?:\/\*[\s\S]*?\*\/\s*)?[=:]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;]+)`
const SHAPES = String.raw`\b(?:sk-(?:proj-)?|gh[pousr]_|gsk_)[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|\bAKIA[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{30,}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----`

/**
 * Identifiant collé en clair : « adresse@domaine.tld <mot de passe> ». Mesuré, saisie
 * ts 1790334398650 : l'utilisateur a tapé son mail puis son mot de passe dans le chat, et le texte a été
 * recopié tel quel dans le dossier kaizen suivant. La valeur doit mêler lettre ET chiffre/symbole pour
 * épargner « mail@x.com merci » ; sur-rédiger reste sans danger ici (redaction seulement, jamais un garde).
 *
 * `(?<![\w.+-])` : l'adresse ne commence qu'au DÉBUT d'une suite de caractères d'adresse. Sans lui, le
 * moteur relançait `[\w.+-]+@` à chaque caractère d'une longue suite sans « @ » — coût quadratique,
 * mesuré le 2026-10-15 : 568 ms pour 30 000 « x », contre 0,5 ms pour 20 000 caractères de code. Le
 * détail des gestes de l'agent (sorties d'outil entières, base64, fichiers minifiés) passe par ici.
 * Mêmes correspondances : un départ au milieu de la suite bute sur le même « @ » que son début.
 */
const EMAIL_CREDENTIAL = String.raw`(?<![\w.+-])([\w.+-]+@[\w-]+(?:\.[\w-]+)+\s+)(?=\S*[A-Za-z])(?=\S*[\d!#$%^&*?])[^\s@]{6,}`

/**
 * Mot de passe donné SANS séparateur : « mon mdp Tr0ub4dor&3 », « le mot de passe est Secr3t! ». Mesuré le
 * 2026-12-25 dans le journal des saisies : l'utilisateur écrit « mdp » ou « mot de passe », que `KEYED` ne
 * connaissait pas. Même discrimination que le mail : la valeur mêle lettre ET chiffre/symbole, pour
 * épargner « mot de passe oublié » ou « le mdp du compte ».
 */
const MOT_DE_PASSE_NU = String.raw`\b((?:mdp|mot de passe|password)\s+(?:est\s+)?)(?=\S*[A-Za-z])(?=\S*[\d!#$%^&*?])\S{6,}`

const SECRET_VALUE = new RegExp(`${KEYED}|${SHAPES}|${EMAIL_CREDENTIAL}|${MOT_DE_PASSE_NU}`, 'gi')

/**
 * Les formes de jetons à faible faux-positif, exposées en SOURCE pour qu'un consommateur choisisse sa
 * sensibilité à la casse.
 *
 * Encore la distinction « rédiger ≠ décider » : la rédaction reste insensible à la casse (sur-rédiger est
 * gratuit), mais un garde de DÉCISION doit être sensible — sinon `SK-10023847`, une référence article, se
 * fait refuser comme un jeton `sk-` (faux refus mesuré le 2026-07-30). Les préfixes de tous ces formats
 * sont imposés par leurs éditeurs : `ghp_`, `gsk_`, `xoxb-`, `sk-`, `eyJ`, `AKIA`, `AIza`.
 */
export const SECRET_SHAPES_SOURCE = SHAPES

function secretKey(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
  return (
    normalized === 'authorization' ||
    normalized === 'proxyauthorization' ||
    normalized === 'cookie' ||
    normalized === 'setcookie' ||
    normalized === 'token' ||
    normalized.endsWith('apikey') ||
    normalized.endsWith('accesstoken') ||
    normalized.endsWith('refreshtoken') ||
    normalized.endsWith('idtoken') ||
    normalized.endsWith('secret') ||
    normalized.endsWith('password') ||
    normalized.endsWith('credential') ||
    normalized.includes('privatekey')
  )
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function redact(value: unknown, key = ''): unknown {
  if (secretKey(key)) return '[REDACTED]'
  if (typeof value === 'string') {
    return value.replace(
      SECRET_VALUE,
      (_match, bearer: string, assignment: string, email: string, motDePasse: string) =>
        `${bearer || assignment || email || motDePasse || ''}[REDACTED]`
    )
  }
  if (Array.isArray(value)) return value.map((item) => redact(item))
  const object = toRecord(value)
  if (!object) return value
  return Object.fromEntries(
    Object.entries(object).map(([name, item]) => [name, redact(item, name)])
  )
}

/** Rédige récursivement toute valeur (clés sensibles → [REDACTED], motifs secrets masqués). */
export function redactTrace(value: unknown): unknown {
  return redact(value)
}

/**
 * Rédige un texte libre (titre, première ligne d'une demande) avant qu'il ne soit écrit sur disque ou
 * affiché : une clé collée dans le chat ne doit pas remonter dans un titre.
 */
export function redigerTexte(texte: string): string {
  return String(redact(texte))
}

/** Exposé pour réutilisation ciblée (ex. normalisation). */
export { secretKey, toRecord as recordOf }
