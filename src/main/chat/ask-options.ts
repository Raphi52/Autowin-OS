/**
 * Normalise les reponses d'une question `ask`.
 *
 * Contrat elargi le 20/08. L'ancien etait `options: string[]`, donc le libelle portait TOUT le
 * raisonnement — chemins de fichiers, parentheses, mises en garde — et le front ne pouvait etre
 * honnete : ni recommandation marquee, ni consequence, ni residu. Une reponse porte desormais un
 * libelle court et sa consequence. Les chaines nues restent acceptees : un modele qui emet
 * l'ancienne forme obtient un bloc degrade mais valide, jamais une erreur.
 *
 * Ce module ne DECIDE rien : il borne des longueurs et laisse tomber ce qui n'est pas exploitable.
 */

export interface ReponseAskDetail {
  fait?: string
  touche?: string
  neReglePas?: string
}

export interface ReponseAsk {
  libelle: string
  /** Une partie du choix manque à l'écran. Le clic reste possible, jamais la décision automatique. */
  incomplete?: true
  consequence?: string
  recommande?: true
  detail?: ReponseAskDetail
  envoi?: string
}

const PLAFOND_LIBELLE = 200
const PLAFOND_LIGNE = 400
const PLAFOND_REPONSES = 10

function borne(valeur: unknown, plafond: number): string | undefined {
  if (typeof valeur !== 'string') return undefined
  const propre = valeur.trim()
  if (!propre) return undefined
  return propre.slice(0, plafond)
}

function detail(valeur: unknown): ReponseAskDetail | undefined {
  if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return undefined
  const brut = valeur as Record<string, unknown>
  const fait = borne(brut.fait, PLAFOND_LIGNE)
  const touche = borne(brut.touche, PLAFOND_LIGNE)
  const neReglePas = borne(brut.neReglePas, PLAFOND_LIGNE)
  if (!fait && !touche && !neReglePas) return undefined
  return { ...(fait && { fait }), ...(touche && { touche }), ...(neReglePas && { neReglePas }) }
}

function reponse(valeur: unknown): ReponseAsk | null {
  const objet = typeof valeur === 'string' ? { libelle: valeur } : valeur
  if (!objet || typeof objet !== 'object' || Array.isArray(objet)) return null
  const brut = objet as Record<string, unknown>
  const libelle = borne(brut.libelle, PLAFOND_LIBELLE)
  if (!libelle) return null
  const consequence = borne(brut.consequence, PLAFOND_LIGNE)
  const envoi = borne(brut.envoi, PLAFOND_LIGNE)
  const detaille = detail(brut.detail)
  const incomplete =
    libelle !== String(brut.libelle).trim() ||
    (brut.envoi !== undefined && envoi !== String(brut.envoi).trim()) ||
    (brut.consequence !== undefined && !consequence) ||
    (brut.detail !== undefined && !detaille)
  return {
    libelle,
    ...(incomplete && { incomplete: true }),
    ...(consequence && { consequence }),
    ...(brut.recommande === true && { recommande: true as const }),
    ...(detaille && { detail: detaille }),
    ...(envoi && { envoi })
  }
}

/**
 * Les reponses exploitables, plafonnees a dix (releve de 4 a 10 le 2026-09-10 : une galerie
 * `draft` propose 6 directions par tour, le plafond a quatre en tronquait deux en silence). Deux « recommande » ne recommandent rien : la
 * premiere garde la marque, les suivantes la perdent — l'option reste, seule la marque tombe.
 */
/**
 * Vrai quand la question accepte PLUSIEURS reponses.
 *
 * Certaines questions ne sont pas un choix exclusif : « lesquels de ces correctifs veux-tu ? ». Les
 * cocher une par une et envoyer d'un coup evite quatre tours de conversation. Le drapeau est
 * DECLARE par le modele, jamais devine a partir du libelle des options.
 */
export function choixMultipleDemande(brut: unknown): boolean {
  return brut === true
}

export function normaliserReponsesAsk(brut: unknown): ReponseAsk[] {
  if (!Array.isArray(brut)) return []
  const reponses = brut
    .map(reponse)
    .filter((option): option is ReponseAsk => option !== null)
    .slice(0, PLAFOND_REPONSES)
  // Aucun sous-ensemble issu d'une question invalide ne doit passer pour le choix complet.
  if (reponses.length >= 2 && reponses.length !== brut.length) reponses[0].incomplete = true
  let dejaRecommandee = false
  return reponses.map((option) => {
    if (!option.recommande) return option
    if (dejaRecommandee) {
      // On retire la marque sans jeter l'option : ce qui tombe, c'est la recommandation en double.
      const sansMarque = { ...option }
      delete sansMarque.recommande
      return sansMarque
    }
    dejaRecommandee = true
    return option
  })
}
