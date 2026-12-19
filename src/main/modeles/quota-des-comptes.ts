/**
 * LA MARGE DE CHAQUE COMPTE BRANCHÉ, lue avant de choisir où part un appel (`bascule-auto.ts`).
 *
 * Ce relevé passe devant un tour : il ne doit ni le retarder, ni le casser, ni coûter du quota de plus.
 * D'où ses bornes : les seules sondes de la barre de quota, une par compte et par minute, quatre
 * secondes d'attente en tout, et jamais d'exception. Un compte sans mesure reste un compte possible :
 * c'est `choisirCibles` qui le classe après les autres.
 */
import { resolveAgyBin } from '../providers/agy'
import type { ComptesAgy } from '../providers/agy-comptes'
import type { CompteMesure } from '../providers/bascule-auto'
import type { ClaudeAccountsStore } from '../providers/claude-accounts'
import {
  mesureAgyDuCompteActif,
  mesureClaudeDuCompte,
  mesureCodexDuCompte,
  sessionClaudePresente,
  sessionCodexPresente,
  type MesureDeCompte
} from './model-quotas'

const GARDE_MS = 60_000
const PLAFOND_MS = 4_000

/** Les magasins de comptes de l'app, dont ce relevé ne lit que la liste. */
export interface MagasinsDeComptes {
  claude: Pick<ClaudeAccountsStore, 'decrire'>
  codex: Pick<ClaudeAccountsStore, 'decrire'>
  agy: Pick<ComptesAgy, 'charge'>
}

/** Une mesure impossible se dit par une exception : son message part au journal. */
export interface SondesDeCompte {
  claudeConnecte: (dossier: string | undefined) => Promise<boolean>
  codexConnecte: (dossier: string | undefined) => Promise<boolean>
  agyInstalle: () => boolean
  claude: (dossier: string | undefined) => Promise<MesureDeCompte>
  codex: (dossier: string | undefined) => Promise<MesureDeCompte>
  /** Le compte Gemini actif : agy n'a qu'une session, les autres comptes sont illisibles. */
  agy: () => Promise<MesureDeCompte>
}

const sondesDeLaBarre: SondesDeCompte = {
  claudeConnecte: (dossier) => sessionClaudePresente(dossier),
  codexConnecte: (dossier) => sessionCodexPresente(dossier),
  agyInstalle: () => resolveAgyBin() !== undefined,
  claude: (dossier) => mesureClaudeDuCompte(dossier),
  codex: (dossier) => mesureCodexDuCompte(dossier),
  agy: () => mesureAgyDuCompteActif()
}

let magasinsBranches: MagasinsDeComptes | undefined

/** Injecté par `index.ts`, comme les comptes eux-mêmes : non branché, le relevé est vide et ne sonde rien. */
export function configureReleveDesComptes(magasins: MagasinsDeComptes): void {
  magasinsBranches = magasins
}

interface CompteBranche extends Pick<
  CompteMesure,
  'fournisseur' | 'compte' | 'nom' | 'organisation' | 'autrePersonne'
> {
  /** Absent : ce compte ne se mesure pas sans en changer. */
  mesurer?: () => Promise<MesureDeCompte>
}

interface SondeGardee {
  departLe: number
  mesure?: MesureDeCompte
  /** Réglée à la réponse, ou au plafond de l'appel qui l'a lancée : une sonde muette ne retient qu'une fois. */
  attente: Promise<void>
}

const sondesGardees = new Map<string, SondeGardee>()

export function resetReleveDesComptesForTests(): void {
  sondesGardees.clear()
  magasinsBranches = undefined
}

function motif(erreur: unknown): string {
  return erreur instanceof Error ? erreur.message : String(erreur)
}

/** Un compte sans session n'est pas une cible : y envoyer un tour finirait sur une demande de connexion. */
async function comptesADossier(
  fournisseur: string,
  magasin: Pick<ClaudeAccountsStore, 'decrire'>,
  connecte: SondesDeCompte['claudeConnecte'],
  mesurer: SondesDeCompte['claude']
): Promise<CompteBranche[]> {
  const accounts = magasin.decrire()
  const connectes = await Promise.all(accounts.map((compte) => connecte(compte.dir)))
  return accounts
    .filter((_, rang) => connectes[rang])
    .map(({ id, dir, displayName, orgName, autrePersonne }) => ({
      fournisseur,
      compte: id,
      nom: displayName,
      organisation: orgName?.trim(),
      autrePersonne: autrePersonne === true,
      mesurer: () => mesurer(dir)
    }))
}

async function comptesGemini(
  magasin: MagasinsDeComptes['agy'],
  sondes: SondesDeCompte
): Promise<CompteBranche[]> {
  if (!sondes.agyInstalle()) return []
  const { accounts, addPending } = magasin.charge()
  return accounts.map(({ id, displayName, active }) => ({
    fournisseur: 'agy',
    compte: id,
    nom: displayName,
    // Pendant un ajout, la session qu'agy lit n'est déjà plus celle du compte noté actif.
    ...(active && !addPending ? { mesurer: sondes.agy } : {})
  }))
}

async function comptesBranches(
  { claude, codex, agy }: MagasinsDeComptes,
  sondes: SondesDeCompte
): Promise<CompteBranche[]> {
  const listes = [
    comptesADossier('claude', claude, sondes.claudeConnecte, sondes.claude),
    comptesADossier('codex', codex, sondes.codexConnecte, sondes.codex),
    comptesGemini(agy, sondes)
  ]
  // Un magasin illisible ne prive pas l'appel des comptes des deux autres.
  return (
    await Promise.all(
      listes.map((liste) =>
        liste.catch((erreur): CompteBranche[] => {
          console.warn('[quotas] liste de comptes illisible —', motif(erreur))
          return []
        })
      )
    )
  ).flat()
}

const cleDe = ({ fournisseur, compte }: CompteBranche): string =>
  JSON.stringify([fournisseur, compte])

function lancerLaSonde(
  compte: CompteBranche,
  mesurer: () => Promise<MesureDeCompte>,
  departLe: number,
  plafond: Promise<void>
): SondeGardee {
  // L'identifiant, jamais `nom` : c'est une adresse, elle n'a rien à faire dans un journal.
  const dire = (raison: string): void =>
    console.warn(`[quotas] ${compte.fournisseur}/${compte.compte} relevé sans mesure — ${raison}`)
  const gardee: SondeGardee = { departLe, attente: plafond }
  let repondu = false
  const reponse = (async () => {
    try {
      gardee.mesure = await mesurer()
    } catch (erreur) {
      dire(motif(erreur))
    }
    repondu = true
  })()
  const muette = plafond.then(() => {
    if (!repondu) dire(`pas de réponse en ${PLAFOND_MS / 1_000} s`)
  })
  gardee.attente = Promise.race([reponse, muette])
  return gardee
}

/**
 * Tous les comptes connectés, avec leurs fenêtres quand elles sont mesurées. Ne jette jamais. Une
 * mesure arrivée après le plafond n'est pas perdue : le relevé suivant la sert sans resonder.
 */
export async function releverLesComptes(
  deps: {
    magasins?: MagasinsDeComptes
    sondes?: SondesDeCompte
    maintenant?: () => number
  } = {}
): Promise<CompteMesure[]> {
  const { magasins = magasinsBranches, sondes = sondesDeLaBarre, maintenant = Date.now } = deps
  if (!magasins) return []
  const debut = maintenant()
  let minuteur: ReturnType<typeof setTimeout> | undefined
  const plafond = new Promise<void>((regler) => {
    minuteur = setTimeout(regler, PLAFOND_MS)
  })
  const gardee = (compte: CompteBranche): SondeGardee | undefined => {
    const sonde = sondesGardees.get(cleDe(compte))
    return sonde && debut - sonde.departLe < GARDE_MS ? sonde : undefined
  }
  try {
    const comptes = await Promise.race([comptesBranches(magasins, sondes), plafond])
    if (!comptes) {
      console.warn(`[quotas] liste des comptes illisible en ${PLAFOND_MS / 1_000} s`)
      return []
    }
    // Un compte seul n'a pas de relais : connaître sa marge ne changerait rien. À partir de deux, il y en
    // a toujours un, du même fournisseur, sur Claude ou sur ChatGPT.
    if (comptes.length > 1) {
      for (const compte of comptes) {
        if (!compte.mesurer || gardee(compte)) continue
        sondesGardees.set(cleDe(compte), lancerLaSonde(compte, compte.mesurer, debut, plafond))
      }
      await Promise.all(comptes.map((compte) => gardee(compte)?.attente))
    }
    const fin = maintenant()
    return comptes.map((compte) => {
      const { fournisseur, nom, organisation, autrePersonne } = compte
      const mesure = gardee(compte)?.mesure
      // Une fenêtre repartie à zéro depuis sa mesure ne dit plus rien : la garder condamnerait le compte.
      const fenetres = mesure?.fenetres.filter(
        ({ resetsAt }) => !resetsAt || Date.parse(resetsAt) > fin
      )
      return {
        fournisseur,
        compte: compte.compte,
        ...(nom ? { nom } : {}),
        ...(organisation ? { organisation } : {}),
        ...(autrePersonne ? { autrePersonne } : {}),
        ...(mesure && fenetres?.length ? { fenetres, mesureLe: mesure.mesureLe } : {})
      }
    })
  } finally {
    clearTimeout(minuteur)
  }
}
