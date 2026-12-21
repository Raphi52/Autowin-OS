import type { ModelQuotaWindow } from '../../shared/model-quotas'
import { MODELE_PAR_DEFAUT } from '../../shared/profil-defaut-id'
import { lireModeleClaude } from './claude-advisor'
import { modeleDeRepliApresRefus } from './provider-failure-diagnosis'

/** Au-delà de cette part utilisée, un compte n'est plus choisi : il se viderait au milieu du travail. */
export const SEUIL_DE_BASCULE = 95

export interface CompteMesure {
  fournisseur: string
  compte: string
  nom?: string
  organisation?: string
  /**
   * Compte d'une autre personne, branché ici avec son accord : le vider la prive de son travail.
   * Réglé par l'utilisateur, l'app ne le déduit pas : son organisation est souvent la même que la sienne.
   */
  autrePersonne?: boolean
  fenetres?: ModelQuotaWindow[]
  mesureLe?: number
  murJusqua?: number | 'inconnu'
}

export type Cible = Pick<CompteMesure, 'fournisseur' | 'compte' | 'nom'> & {
  modele?: string
  raison: string
}

export type Bascule = { de: Cible; vers: Cible; raison: string; phrase: string }

interface Demande {
  fournisseur: string
  modele?: string
  /** Identifiant choisi pour le fil, ou identifiant actif en l'absence de choix. */
  compteChoisi: string
  comptes: readonly CompteMesure[]
  maintenant: number
  seuil?: number
}

function bloque({ murJusqua }: CompteMesure, maintenant: number): boolean {
  return murJusqua === 'inconnu' || (murJusqua !== undefined && murJusqua > maintenant)
}

// Deux lignes du même compte peuvent porter chacune une limite. Garder la première cible
// admissible laisserait passer la ligne sans mesure malgré le refus porté par l'autre.
function parCompte(mesures: readonly CompteMesure[], maintenant: number): CompteMesure[] {
  const comptes = new Map<string, CompteMesure>()
  for (const mesure of mesures) {
    const cle = JSON.stringify([mesure.fournisseur, mesure.compte])
    const compte = comptes.get(cle)
    if (!compte) {
      comptes.set(cle, { ...mesure })
      continue
    }
    compte.nom ??= mesure.nom
    compte.organisation ??= mesure.organisation
    compte.autrePersonne ||= mesure.autrePersonne
    compte.fenetres = [...(compte.fenetres ?? []), ...(mesure.fenetres ?? [])]
    if (bloque(mesure, maintenant)) compte.murJusqua = mesure.murJusqua
  }
  return [...comptes.values()]
}

function examiner(
  compte: CompteMesure,
  modele: string | undefined,
  maintenant: number,
  seuil: number
): { usage?: number; refus?: string; modeleSeul?: boolean } {
  if (bloque(compte, maintenant)) return { refus: 'quota épuisé' }

  const identifiant = modele?.toLowerCase()
  let pire: ModelQuotaWindow | undefined
  let comptePlein = false
  for (const f of compte.fenetres ?? []) {
    // Une mesure locale sans plafond ne donne aucun pourcentage exploitable.
    if (f.limitKnown === false || !Number.isFinite(f.usedPercent)) continue
    if (f.modelFamily && !identifiant?.includes(f.modelFamily.toLowerCase())) continue
    if (!f.modelFamily && f.usedPercent >= seuil) comptePlein = true
    if (!pire || f.usedPercent > pire.usedPercent) pire = f
  }
  if (pire && pire.usedPercent >= seuil) {
    // Arrondi vers le bas : 99,9 % affiché 100 dirait plein un compte qui répond encore.
    const pourcent = Math.floor(pire.usedPercent)
    return { refus: `${pourcent} % sur ${pire.label}`, modeleSeul: !comptePlein }
  }
  return { usage: pire?.usedPercent }
}

function modeleVoisin(modele: string | undefined): string | undefined {
  const famille = lireModeleClaude(modele)?.famille
  if (famille === 'opus') return modeleDeRepliApresRefus(modele) ?? 'sonnet'
  // Fable 5.2 et Opus n'ont pas la même numérotation : on prend l'Opus du profil par défaut.
  if (famille === 'fable') return MODELE_PAR_DEFAUT
  return undefined
}

function cible(
  { fournisseur, compte, nom }: CompteMesure,
  modele: string | undefined,
  raison: string
): Cible {
  return { fournisseur, compte, ...(nom && { nom }), ...(modele && { modele }), raison }
}

export function choisirCibles(demande: Demande): Cible[] {
  const { fournisseur, compteChoisi, modele, maintenant, seuil = SEUIL_DE_BASCULE } = demande
  const comptes = parCompte(demande.comptes, maintenant)
  const choisi: CompteMesure = comptes.find(
    (c) => c.fournisseur === fournisseur && c.compte === compteChoisi
  ) ?? { fournisseur, compte: compteChoisi }
  const depart = examiner(choisi, modele, maintenant, seuil)
  const cibles: Cible[] = []

  // Le compte choisi pour le fil reste le choix de l'utilisateur, même s'il appartient à une autre personne.
  const dAutrui = (c: CompteMesure): boolean => c !== choisi && !!c.autrePersonne

  function ajouter(
    service: string,
    modeleVise: string | undefined,
    raison: string,
    autrui: boolean
  ): void {
    const candidats = comptes
      .filter(
        (c) =>
          c.fournisseur === service &&
          dAutrui(c) === autrui &&
          (c !== choisi || modeleVise !== modele)
      )
      .map((c) => ({
        compte: c,
        memeOrganisation: !!choisi.organisation && choisi.organisation === c.organisation,
        ...examiner(c, modeleVise, maintenant, seuil)
      }))
      .filter((c) => !c.refus)
      .sort(
        (a, b) =>
          Number(b.compte === choisi) - Number(a.compte === choisi) ||
          Number(a.usage === undefined) - Number(b.usage === undefined) ||
          Number(b.memeOrganisation) - Number(a.memeOrganisation) ||
          (a.usage ?? 0) - (b.usage ?? 0)
      )

    for (const { compte } of candidats) {
      cibles.push(cible(compte, modeleVise, depart.refus ?? raison))
    }
  }

  // Le compte choisi peut être vide en entier pendant qu'un autre n'a perdu que ce modèle : regarder le seul
  // compte choisi ferait passer ChatGPT devant lui, ou arrêterait le tour faute de ChatGPT.
  const claudeLimiteAuModele = comptes.some(
    (c) => c.fournisseur === 'claude' && examiner(c, modele, maintenant, seuil).modeleSeul
  )

  function avantChatgpt(autrui: boolean): void {
    ajouter(fournisseur, modele, 'Autre compte pour le même modèle', autrui)
    if (fournisseur !== 'claude') {
      ajouter('claude', undefined, 'Relais sur Claude', autrui)
    } else if (claudeLimiteAuModele) {
      const voisin = modeleVoisin(modele)
      if (voisin) ajouter('claude', voisin, 'Autre modèle Claude', autrui)
    }
  }

  if (!depart.refus) cibles.push(cible(choisi, modele, 'Compte choisi'))
  // Les comptes de l'utilisateur d'abord, tous modèles Claude compris : celui d'une autre personne ne
  // sert qu'une fois ceux-là pleins, et passe encore avant le relais sur ChatGPT.
  avantChatgpt(false)
  avantChatgpt(true)
  if (fournisseur !== 'codex' || modele) {
    ajouter('codex', undefined, 'Relais sur ChatGPT', false)
    ajouter('codex', undefined, 'Relais sur ChatGPT', true)
  }

  // Sans relais, l'appel initial garde son refus et son éventuelle heure de reprise.
  return cibles.length ? cibles : [cible(choisi, modele, depart.refus ?? 'Compte choisi')]
}

function nomModele(modele: string | undefined): string {
  if (!modele) return 'le modèle par défaut'
  const famille = lireModeleClaude(modele)?.famille
  return famille ? famille[0].toUpperCase() + famille.slice(1) : modele
}

/** « vide », ou « presque vide » pour un compte quitté sur sa jauge avant d'être plein. */
export function etatDuCompteQuitte(raison: string): string {
  const pourcent = /^(\d+) % sur /.exec(raison)?.[1]
  return pourcent !== undefined && Number(pourcent) < 100 ? 'presque vide' : 'vide'
}

export function phraseDeBascule(de: Cible, vers: Cible, raison: string, nomDe?: string): string {
  const origine = nomDe || de.nom || de.compte
  const destination = vers.nom || vers.compte
  if (de.fournisseur === vers.fournisseur && de.compte === vers.compte && de.modele) {
    return `Limite du modèle ${nomModele(de.modele)} (${raison}) → suite avec ${nomModele(vers.modele)} sur « ${vers.nom || origine} »`
  }
  // Ne dire que le compte cacherait que la réponse change aussi de modèle.
  const avec =
    de.modele && vers.modele && de.modele !== vers.modele ? `avec ${nomModele(vers.modele)} ` : ''
  return `Compte « ${origine} » ${etatDuCompteQuitte(raison)} (${raison}) → suite ${avec}sur « ${destination} »`
}
