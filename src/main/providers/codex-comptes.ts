import { constants, copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ClaudeAccountsStore,
  DEFAULT_ACCOUNT_ID,
  type AccountsStoreDeps,
  type ClaudeIdentity
} from './claude-accounts'
import {
  fichierHooksCodex,
  installerGardesCodex,
  installerGardeNpmCodex,
  SCRIPT_GARDE_ECRITURE
} from './hooks-des-cli'

/**
 * Plusieurs comptes ChatGPT (Codex) avec bascule en un clic, comme les comptes Claude.
 *
 * MÉCANISME, mesuré sur codex-cli 0.177.4 le 2026-12-14 : le CLI range sa session dans
 * `$CODEX_HOME/auth.json` (`~/.codex` par défaut). `codex login status` rend « Logged in using
 * ChatGPT » (code 0) ; la même commande avec `CODEX_HOME` sur un dossier vide rend « Not logged in »
 * (code 1). Un compte est donc exactement un dossier, et basculer revient à poser `CODEX_HOME` au
 * lancement du CLI : le magasin des comptes Claude sert tel quel, avec cette variable.
 *
 * LE COMPTE PAR DÉFAUT N'A PAS DE DOSSIER : rien n'est posé, le CLI garde `~/.codex` (ou le
 * `CODEX_HOME` du poste). Tant qu'aucun second compte n'existe, Codex se lance comme avant.
 */
export const VARIABLE_COMPTE_CODEX = 'CODEX_HOME'

const ADRESSE_INDISPONIBLE = 'Adresse indisponible'

export class ComptesCodex extends ClaudeAccountsStore {
  protected override nomParDefaut = ADRESSE_INDISPONIBLE

  /** Seul un retour explicite de Codex confirme la déconnexion. Cet état reste en mémoire. */
  actualiserIdentite(id: string, lu: unknown): void {
    if (id === DEFAULT_ACCOUNT_ID) {
      if (lu === null) this.nomParDefaut = 'Déconnecté'
      else if (typeof lu === 'object' && 'type' in lu && lu.type === 'apiKey') {
        this.nomParDefaut = 'Clé API'
      } else this.nomParDefaut = ADRESSE_INDISPONIBLE
    }
    // Une lecture en échec ne doit pas effacer l'adresse déjà vérifiée.
    if (lu !== undefined) this.setIdentity(id, identiteCodexLue(lu))
  }
}

export function creerComptesCodex(
  cheminEtat: string,
  racine: string,
  deps: Omit<AccountsStoreDeps, 'famille'> = {}
): ComptesCodex {
  return new ComptesCodex(cheminEtat, racine, {
    ...deps,
    famille: { nom: 'ChatGPT', variableEnv: VARIABLE_COMPTE_CODEX }
  })
}

/** Ce que les lancements de Codex lisent du compte actif : son id et l'env à poser. */
export interface CompteCodexActif {
  id: string
  env: Record<string, string>
}

/**
 * Injecté par `index.ts`, comme pour les comptes Claude : les modules qui lancent Codex sont testés
 * sans Electron. Non configuré, il ne rend rien, donc Codex se lance exactement comme avant.
 */
let compteActifCodex: () => CompteCodexActif | undefined = () => undefined
let nomDuCompteCodex: (id: string) => string | undefined = () => undefined
let envDuCompteCodex: (id: string) => Record<string, string> | undefined = () => undefined
let gardeDuPoste: string | undefined

export function gardeNpmCodex(): string | undefined {
  return gardeDuPoste
}

export function configureComptesCodex(branchements: {
  actif: () => CompteCodexActif | undefined
  nom: (id: string) => string | undefined
  /** L'env d'un compte qui n'est pas forcément l'actif ; `{}` pour le compte par défaut. */
  env?: (id: string) => Record<string, string> | undefined
  scriptNpm?: string
}): void {
  gardeDuPoste = branchements.scriptNpm
  compteActifCodex = branchements.actif
  nomDuCompteCodex = branchements.nom
  envDuCompteCodex = branchements.env ?? (() => undefined)
}

function lireCompteActif(): CompteCodexActif | undefined {
  try {
    return compteActifCodex()
  } catch {
    return undefined // jamais casser un appel Codex à cause du magasin de comptes
  }
}

export function codexAccountEnv(): Record<string, string> {
  return lireCompteActif()?.env ?? {}
}

/**
 * Ce qu'il faut poser pour CET appel : le compte imposé (`SendOptions.compteImpose`), sinon rien (le
 * compte actif). Un compte imposé introuvable arrête l'appel : le laisser partir viderait un autre compte.
 */
export function codexEnvDeLAppel(
  compteImpose: string | undefined
): Record<string, string> | undefined {
  if (!compteImpose) return undefined
  const env = envDuCompteCodex(compteImpose)
  if (!env) throw new Error(`Compte ChatGPT imposé introuvable : ${compteImpose}`)
  return env
}

/** Pour le mur de quota du registre : le quota appartient à l'abonnement, pas au CLI. */
export function codexActiveAccountId(): string | undefined {
  return lireCompteActif()?.id
}

/** Le nom de la carte d'un compte, pour qu'un refus de quota dise QUEL compte est vide. */
export function codexNomDuCompte(id: string): string | undefined {
  try {
    return nomDuCompteCodex(id)
  } catch {
    return undefined
  }
}

/**
 * L'env d'un processus Codex pour un compte : `CODEX_HOME` posé pour un compte ajouté, l'env reçu
 * inchangé pour le compte par défaut (son `CODEX_HOME` éventuel est celui que le poste a choisi).
 */
export function withCodexAccountEnv(
  base: NodeJS.ProcessEnv,
  envDuCompte: Record<string, string> = codexAccountEnv()
): NodeJS.ProcessEnv {
  const dossier = envDuCompte[VARIABLE_COMPTE_CODEX]
  return dossier ? { ...base, [VARIABLE_COMPTE_CODEX]: dossier } : { ...base }
}

/**
 * L'identité d'un compte, lue dans la réponse `account/read` de `codex app-server` (mesuré le
 * 2026-12-14 : `{ type: 'chatgpt', email, planType, workspaceName }`, `null` sans session).
 * Le forfait (`plus`, `pro`, `prolite`…) tient le rôle du niveau d'abonnement Claude : deux comptes
 * de même adresse se distinguent par lui, puis par l'espace de travail.
 */
export function identiteCodexLue(compte: unknown): ClaudeIdentity | undefined {
  if (!compte || typeof compte !== 'object') return undefined
  const champs = compte as Record<string, unknown>
  if (champs.type !== 'chatgpt') return undefined
  const texte = (valeur: unknown): string | undefined =>
    typeof valeur === 'string' && valeur.trim() && valeur !== 'unknown' ? valeur.trim() : undefined
  return {
    email: texte(champs.email),
    subscriptionType: texte(champs.planType),
    orgName: texte(champs.workspaceName)
  }
}

/**
 * Les contrôles personnels de Codex (garde npm, garde d'écriture, contrôle du Brain) vivent dans
 * `$CODEX_HOME/hooks.json`, installé une fois sur le poste dans le dossier par défaut. Un compte
 * ajouté en hérite à sa création. Ensuite, seules les gardes de l'app sont mises à jour :
 * recopier tout le fichier effacerait les contrôles propres à ce compte.
 */
export function recopierControlesCodex(
  dossierDuCompte: string | undefined,
  source: string = fichierHooksCodex(process.env),
  copier: (de: string, vers: string) => void = (de, vers) =>
    copyFileSync(de, vers, constants.COPYFILE_EXCL),
  existe: (chemin: string) => boolean = existsSync,
  scriptNpm = gardeDuPoste
): boolean {
  const actualiser = (fichier: string): void => {
    if (!scriptNpm || !existe(scriptNpm)) return
    const date = new Date().toISOString().replace(/[:.]/g, '-')
    const ecriture = join(dirname(scriptNpm), SCRIPT_GARDE_ECRITURE)
    if (existe(ecriture)) installerGardesCodex(fichier, scriptNpm, date + '-gardes')
    else installerGardeNpmCodex(fichier, scriptNpm, date + '-npm')
  }
  let sourceValide = true
  try {
    actualiser(source)
  } catch (erreur) {
    // fix-ok: une description invalide du compte par défaut interrompait aussi la mise à jour
    // du compte actif. Seule la création d'un compte dépend des contrôles de la source.
    sourceValide = false
    console.error('[comptes ChatGPT] contrôles du compte par défaut non mis à jour :', erreur)
  }
  try {
    if (!dossierDuCompte) return false
    const cible = join(dossierDuCompte, 'hooks.json')
    if (cible === source) return false
    const nouveau = !existe(cible)
    if (nouveau) {
      if (!sourceValide || !existe(source)) return false
      copier(source, cible)
    }
    // La copie ne transporte pas l'origine des gardes. L'établir aussi dès le premier lancement.
    actualiser(cible)
    return nouveau
  } catch (erreur) {
    console.error('[comptes ChatGPT] contrôles Codex non recopiés :', erreur)
    return false
  }
}
