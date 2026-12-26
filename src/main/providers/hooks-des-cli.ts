/**
 * LA GARDE NPM DANS LES CONTRÔLES PERSONNELS DE GROK ET DE CODEX.
 *
 * Les copies de travail des agents relient le `node_modules` du dépôt (`dependances-copie-agent.ts`) :
 * un `npm install` lancé dans une copie réécrit celui de l'app ouverte. Claude reçoit la garde par ses
 * réglages de lancement (`claude.ts`) ; Grok et Codex n'en ont pas d'équivalent, d'où un contrôle
 * « avant commande » (PreToolUse) dans leurs fichiers personnels :
 *  - Grok lancé sans fenêtre (`--prompt-file`) fait tourner `~/.grok/hooks/*.json` sans dossier de
 *    confiance (`~/.grok/docs/user-guide/10-hooks.md`, lignes 68 et 84). Le fichier est à nous seuls.
 *  - Codex lit `$CODEX_HOME/hooks.json` malgré `--ignore-user-config`, mais pas la validation rangée
 *    dans `config.toml` : un contrôle n'y tourne qu'avec `--dangerously-bypass-hook-trust`, option
 *    prévue pour un lanceur qui vérifie lui-même ses contrôles. `verifierControlesCodex` joue ce rôle.
 *    Ce fichier porte aussi le contrôle du Brain : on y ajoute une entrée, on ne réécrit jamais la sienne.
 *
 * La garde d'écriture hors copie (`scripts/garde-ecriture-hors-copie.mjs`) suit le même chemin : un
 * fil dans sa copie n'écrit pas dans le dossier partagé d'où tourne l'app. Elle juge aussi les outils
 * qui écrivent des fichiers, d'où un contrôle à part (`garde-ecriture.json`, groupe `Bash|apply_patch`).
 *  - agy (Antigravity) lit `~/.gemini/config/hooks.json`, y compris lancé sans fenêtre (`-p`) : une
 *    entrée NOMMÉE par contrôle (`~/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md`).
 *
 * C'est aussi ce contrôle qui ouvre la copie d'un fil à sa première écriture
 * (`src/shared/copie-a-la-demande.ts`) : `controleDeCopiePret` dit si un CLI le fera vraiment tourner.
 *
 * Aucun import hors `node:` : le module se lance aussi seul, `node src/main/providers/hooks-des-cli.ts
 * <chemin absolu de garde-npm-modules.mjs>`, pour installer les contrôles sur un poste (la garde
 * d'écriture aussi, quand elle est à côté de la garde npm).
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { formeDuChemin, memeCheminSurDisque } from '../fichiers/meme-chemin'

export const FICHIER_GARDE_NPM_GROK = 'garde-npm.json'
export const FICHIER_GARDE_ECRITURE_GROK = 'garde-ecriture.json'
/** La garde d'écriture hors copie vit à côté de la garde npm, dans `<dépôt>/scripts`. */
export const SCRIPT_GARDE_ECRITURE = 'garde-ecriture-hors-copie.mjs'
/** Le pont des gardes de tour d'agy vit au même endroit (`scripts/garde-agy-tour.mjs`). */
export const SCRIPT_GARDES_TOUR_AGY = 'garde-agy-tour.mjs'

/** Le relais des scripts de début et de fin de tour du projet, pour Codex et agy. */
export const SCRIPT_SCRIPTS_DE_TOUR = 'scripts-de-tour-du-projet.mjs'

/** `run_terminal_command` est le nom réel de l'outil shell de Grok (entrée tracée le 2026-11-06). */
const OUTILS_SHELL_GROK = 'Bash|run_terminal_command'
/** Codex présente ses commandes shell sous le nom `Bash` (https://learn.chatgpt.com/docs/hooks). */
const OUTIL_SHELL_CODEX = 'Bash'
/**
 * La garde d'écriture juge aussi les outils qui écrivent des fichiers. Grok : ses noms réels
 * (`search_replace`, `write`, `write_file`, `hashline_edit`) et les noms Claude, qu'il fait
 * correspondre aux siens (`~/.grok/docs/user-guide/10-hooks.md`, « Tool Name Aliases »).
 */
const OUTILS_ECRITURE_GROK = `${OUTILS_SHELL_GROK}|Edit|Write|MultiEdit|NotebookEdit|search_replace|write|write_file|hashline_edit`
/** Codex : ses éditions de fichiers passent par `apply_patch` (https://learn.chatgpt.com/docs/hooks). */
const OUTILS_ECRITURE_CODEX = `${OUTIL_SHELL_CODEX}|apply_patch`
/** Un `node` qui démarre tient en une seconde ; Codex attendrait 600 s par défaut sur un blocage. */
const DELAI_GARDE_S = 10
/**
 * agy : ses outils qui écrivent (`run_command`, `write_file`, `edit_file` relevés sur agy 1.5 ; les
 * autres noms sont ceux que porte son programme).
 */
const OUTILS_ECRITURE_AGY =
  'run_command|write_file|edit_file|write_to_file|create_file|delete_file|notebook_edit|apply_patch'
/** agy laisse son contrôle attendre : de quoi couvrir l'ouverture entière d'une copie (150 s). */
const DELAI_GARDE_AGY_S = 180
/** De quoi couvrir les scripts de tour d'un projet ; chacun garde son propre délai, plus court. */
const DELAI_SCRIPTS_DE_TOUR_AGY_S = 600
/** Le nom de nos entrées dans le fichier d'agy : les autres entrées ne sont jamais touchées. */
export const NOM_GARDE_ECRITURE_AGY = 'autowin-garde-ecriture'
export const NOM_GARDE_NPM_AGY = 'autowin-garde-npm'
export const NOM_GARDES_TOUR_AGY = 'autowin-gardes-tour'

/** Le contrôle Grok : `command` + `args`, donc lancé sans shell (forme exigée sans dossier de confiance). */
export function controleGrokGardeNpm(script: string): Record<string, unknown> {
  return controleGrok(OUTILS_SHELL_GROK, script)
}

/** Même forme pour la garde d'écriture, sur le shell ET les outils qui écrivent des fichiers. */
export function controleGrokGardeEcriture(script: string): Record<string, unknown> {
  return controleGrok(OUTILS_ECRITURE_GROK, script)
}

function controleGrok(matcher: string, script: string): Record<string, unknown> {
  return {
    hooks: {
      PreToolUse: [
        {
          matcher,
          hooks: [{ type: 'command', command: 'node', args: [script], timeout: DELAI_GARDE_S }]
        }
      ]
    }
  }
}

/** Codex ne connaît pas `args` : la commande passe par son shell, le chemin entre guillemets. */
export function commandeCodexGardeNpm(script: string): string {
  return `node "${script}"`
}

export function dossierHooksGrok(maison: string = homedir()): string {
  return join(maison, '.grok', 'hooks')
}

/** Le fichier que Codex lit : `$CODEX_HOME/hooks.json`, `~/.codex` par défaut. */
export function fichierHooksCodex(
  env: NodeJS.ProcessEnv = process.env,
  maison: string = homedir()
): string {
  return join(env.CODEX_HOME?.trim() || join(maison, '.codex'), 'hooks.json')
}

function lireSiPresent(fichier: string, decodeur?: TextDecoder): string | undefined {
  try {
    return decodeur ? decodeur.decode(readFileSync(fichier)) : readFileSync(fichier, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

/** Écrit à côté puis renomme : un Codex qui lit pendant l'écriture ne voit jamais un fichier à moitié. */
function ecrireEntier(fichier: string, contenu: string): void {
  mkdirSync(dirname(fichier), { recursive: true })
  const provisoire = `${fichier}.${process.pid}.tmp`
  writeFileSync(provisoire, contenu, 'utf8')
  renameSync(provisoire, fichier)
}

/**
 * Pose `garde-npm.json` dans le dossier des contrôles de Grok. Idempotent : déjà identique → rien
 * n'est écrit. Les autres fichiers du dossier ne sont jamais lus ni touchés.
 */
export function installerGardeNpmGrok(
  dossierHooks: string,
  script: string
): 'cree' | 'inchange' | 'mis-a-jour' {
  return poserControleGrok(join(dossierHooks, FICHIER_GARDE_NPM_GROK), controleGrokGardeNpm(script))
}

/** Pose `garde-ecriture.json` à côté de `garde-npm.json`, avec les mêmes règles. */
export function installerGardeEcritureGrok(
  dossierHooks: string,
  script: string
): 'cree' | 'inchange' | 'mis-a-jour' {
  return poserControleGrok(
    join(dossierHooks, FICHIER_GARDE_ECRITURE_GROK),
    controleGrokGardeEcriture(script)
  )
}

function poserControleGrok(
  fichier: string,
  controle: Record<string, unknown>
): 'cree' | 'inchange' | 'mis-a-jour' {
  const voulu = `${JSON.stringify(controle, null, 2)}\n`
  const actuel = lireSiPresent(fichier)
  if (actuel === voulu) return 'inchange'
  ecrireEntier(fichier, voulu)
  return actuel === undefined ? 'cree' : 'mis-a-jour'
}

/** Le fichier qu'agy lit pour tout le poste : `~/.gemini/config/hooks.json`. */
export function fichierHooksAgy(maison: string = homedir()): string {
  return join(maison, '.gemini', 'config', 'hooks.json')
}

/**
 * L'entrée d'agy, ou `undefined` si le chemin du script porte un espace. agy lance la commande par
 * `cmd /c` et y laisse les guillemets tels quels (mesuré sur agy 1.5 : le chemin entre guillemets
 * devient un module introuvable) ; or un contrôle qui échoue bloque TOUS ses outils. Mieux vaut pas
 * de contrôle qu'un agy qui ne peut plus rien faire.
 */
export function controleAgyGardeEcriture(script: string): Record<string, unknown> | undefined {
  if (/\s/.test(script)) return undefined
  return {
    PreToolUse: [
      {
        matcher: OUTILS_ECRITURE_AGY,
        hooks: [{ type: 'command', command: `node ${script}`, timeout: DELAI_GARDE_AGY_S }]
      }
    ]
  }
}

/** Garde npm dans `~/.gemini/config/hooks.json` : protège `node_modules` sur `run_command`. */
export function controleAgyGardeNpm(script: string): Record<string, unknown> | undefined {
  if (/\s/.test(script)) return undefined
  return {
    PreToolUse: [
      {
        matcher: 'run_command',
        hooks: [{ type: 'command', command: `node ${script}`, timeout: DELAI_GARDE_S }]
      }
    ]
  }
}

/**
 * Pont des gardes de tour Autowin pour agy : `PreToolUse` sur tous les outils (git destructeur,
 * boucle, SQL, prod, réservation), `PreInvocation` (format plat d'agy : orientations en direct,
 * messages entre fils, alertes sur les outils finis, script de début de tour du projet) et `Stop`
 * (script de fin de tour du projet). Ces deux derniers jouent les scripts du projet, d'où leur délai.
 * Sans `AUTOWIN_AGY_GARDES_SCRIPT`, le script sort en silence.
 */
export function controleAgyGardesTour(script: string): Record<string, unknown> | undefined {
  if (/\s/.test(script)) return undefined
  return {
    PreToolUse: [
      {
        matcher: '*',
        hooks: [{ type: 'command', command: `node ${script}`, timeout: DELAI_GARDE_S }]
      }
    ],
    PreInvocation: [
      { type: 'command', command: `node ${script}`, timeout: DELAI_SCRIPTS_DE_TOUR_AGY_S }
    ],
    Stop: [{ type: 'command', command: `node ${script}`, timeout: DELAI_SCRIPTS_DE_TOUR_AGY_S }]
  }
}

function lireHooksAgy(brut: string): Record<string, unknown> {
  const racine = JSON.parse(brut.charCodeAt(0) === 0xfeff ? brut.slice(1) : brut) as unknown
  if (!racine || typeof racine !== 'object' || Array.isArray(racine))
    throw new Error('hooks.json : la racine n’est pas un objet')
  return racine as Record<string, unknown>
}

function installerEntreeAgy(
  fichierHooks: string,
  nom: string,
  controle: Record<string, unknown> | undefined,
  horodatage: string
): { issue: 'cree' | 'inchange' | 'mis-a-jour' | 'chemin-avec-espace'; sauvegarde?: string } {
  if (!controle) return { issue: 'chemin-avec-espace' }
  const brut = lireSiPresent(fichierHooks)
  if (brut === undefined) {
    ecrireEntier(fichierHooks, `${JSON.stringify({ [nom]: controle }, null, 2)}\n`)
    return { issue: 'cree' }
  }
  const racine = lireHooksAgy(brut)
  if (JSON.stringify(racine[nom]) === JSON.stringify(controle)) return { issue: 'inchange' }
  const sauvegarde = `${fichierHooks}.${horodatage}.bak`
  copyFileSync(fichierHooks, sauvegarde, constants.COPYFILE_EXCL)
  ecrireEntier(fichierHooks, `${JSON.stringify({ ...racine, [nom]: controle }, null, 2)}\n`)
  return { issue: 'mis-a-jour', sauvegarde }
}

/**
 * Pose notre entrée d'écriture dans le fichier d'agy. Idempotent ; les entrées des autres sont
 * recopiées telles quelles, après une copie horodatée du fichier. Fichier illisible → exception.
 */
export function installerGardeEcritureAgy(
  fichierHooks: string,
  script: string,
  horodatage: string = new Date().toISOString().replace(/[:.]/g, '-')
): { issue: 'cree' | 'inchange' | 'mis-a-jour' | 'chemin-avec-espace'; sauvegarde?: string } {
  return installerEntreeAgy(
    fichierHooks,
    NOM_GARDE_ECRITURE_AGY,
    controleAgyGardeEcriture(script),
    horodatage
  )
}

/** Pose la garde npm dans `~/.gemini/config/hooks.json`, avec les mêmes garanties. */
export function installerGardeNpmAgy(
  fichierHooks: string,
  script: string,
  horodatage: string = new Date().toISOString().replace(/[:.]/g, '-')
): { issue: 'cree' | 'inchange' | 'mis-a-jour' | 'chemin-avec-espace'; sauvegarde?: string } {
  return installerEntreeAgy(fichierHooks, NOM_GARDE_NPM_AGY, controleAgyGardeNpm(script), horodatage)
}

/** Pose le pont des gardes de tour Autowin dans `~/.gemini/config/hooks.json`. */
export function installerGardesTourAgy(
  fichierHooks: string,
  script: string,
  horodatage: string = new Date().toISOString().replace(/[:.]/g, '-')
): { issue: 'cree' | 'inchange' | 'mis-a-jour' | 'chemin-avec-espace'; sauvegarde?: string } {
  return installerEntreeAgy(
    fichierHooks,
    NOM_GARDES_TOUR_AGY,
    controleAgyGardesTour(script),
    horodatage
  )
}

/**
 * Met à jour le pont des gardes d'agy au démarrage de l'app, quand le poste l'a déjà installé depuis CE
 * dépôt : sans ça, un événement ajouté au pont (`Stop`) n'atteindrait jamais un poste déjà équipé. Un
 * poste sans le pont, ou dont le pont vient d'un autre dossier, n'est pas touché.
 */
export function rafraichirGardesTourAgy(
  fichierHooks: string,
  script: string
): 'absent' | ReturnType<typeof installerGardesTourAgy>['issue'] {
  const brut = lireSiPresent(fichierHooks)
  const pose = brut === undefined ? undefined : lireHooksAgy(brut)[NOM_GARDES_TOUR_AGY]
  if (!JSON.stringify(pose ?? '').includes(JSON.stringify(`node ${script}`))) return 'absent'
  return installerGardesTourAgy(fichierHooks, script).issue
}

interface ControleCodex {
  type?: unknown
  command?: unknown
  [cle: string]: unknown
}
interface GroupeCodex {
  matcher?: unknown
  hooks?: unknown
  [cle: string]: unknown
}

// fix-ok: la lecture utf8 remplaçait un octet invalide par « � » et validait une description que
// Codex ne peut pas lire. Laisser aussi la marque de début de fichier au décodeur JSON, comme Codex.
const utf8Codex = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function lireHooksCodex(brut: string): { hooks?: Record<string, unknown>; [cle: string]: unknown } {
  // Codex écarte le fichier entier pour un seul champ invalide.
  // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/hook_config.rs#L11-L18
  // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/protocol/src/hooks.rs#L134-L159
  // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/engine/discovery.rs#L391-L400
  let champsLus = 0
  const racine = JSON.parse(
    brut,
    function (this: ControleCodex, cle, valeur: unknown, contexte?: { source?: string }) {
      if (!cle.isWellFormed() || (typeof valeur === 'string' && !valeur.isWellFormed()))
        throw new Error('hooks.json : caractère Unicode incomplet')
      if (valeur && typeof valeur === 'object' && !Array.isArray(valeur))
        champsLus += Object.keys(valeur).length
      if (cle === 'timeout' && this.type === 'command' && valeur !== null) {
        const secondes = contexte?.source
        if (secondes === undefined) {
          // Sous Node 20, JSON.parse ne donne pas les chiffres écrits : seule la valeur se juge.
          if (!Number.isSafeInteger(valeur) || (valeur as number) < 0)
            throw new Error('hooks.json : timeout doit être un entier positif ou nul')
          return valeur
        }
        if (!/^\d{1,20}$/.test(secondes) || BigInt(secondes) > 18_446_744_073_709_551_615n)
          throw new Error('hooks.json : timeout doit être un entier positif ou nul sur 64 bits')
        // Garder les chiffres d'origine aussi pour JSON.stringify lors d'une mise à jour.
        if (!Number.isSafeInteger(valeur)) {
          if (!('rawJSON' in JSON) || typeof JSON.rawJSON !== 'function')
            throw new Error('Impossible de conserver le délai exact sans JSON.rawJSON')
          return JSON.rawJSON(secondes)
        }
      }
      return valeur
    }
  ) as unknown
  // Dans du JSON valide, chaque « : » hors chaîne annonce un champ. JSON.parse ne garde que
  // le dernier de chaque nom dans un objet, même quand les deux noms ont des échappements différents.
  const champsEcrits = brut.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/:/g)?.length ?? 0
  if (champsLus !== champsEcrits) throw new Error('hooks.json : champ déclaré plusieurs fois')
  if (!racine || typeof racine !== 'object' || Array.isArray(racine)) {
    throw new Error('hooks.json : la racine n’est pas un objet')
  }
  const inconnu = Object.keys(racine).find((cle) => cle !== 'description' && cle !== 'hooks')
  if (inconnu !== undefined)
    throw new Error('hooks.json : champ racine inconnu « ' + inconnu + ' »')
  const { description, hooks } = racine as Record<string, unknown>
  if (description != null && typeof description !== 'string')
    throw new Error('hooks.json : description doit être un texte ou null')
  if (hooks !== undefined && (!hooks || typeof hooks !== 'object' || Array.isArray(hooks))) {
    throw new Error('hooks.json : « hooks » n’est pas un objet')
  }
  for (const evenement of Object.values(hooks ?? {})) {
    for (const groupe of groupesDe(evenement)) {
      if (groupe?.matcher != null && typeof groupe.matcher !== 'string')
        throw new Error('hooks.json : matcher doit être un texte ou null')
    }
  }
  return racine as { hooks?: Record<string, unknown> }
}

function groupesDe(evenement: unknown): GroupeCodex[] {
  return Array.isArray(evenement) ? (evenement as GroupeCodex[]) : []
}
function controlesDe(groupe: GroupeCodex): ControleCodex[] {
  return Array.isArray(groupe?.hooks) ? (groupe.hooks as ControleCodex[]) : []
}

function cheminDeGarde(controle: ControleCodex): string | undefined {
  const m = typeof controle?.command === 'string' ? /^node "([^"]+)"$/.exec(controle.command) : null
  // Codex lance la commande depuis le dossier du fil. Résoudre ici un chemin relatif approuverait
  // un autre script, local au projet. N'accepter que le chemin complet sans segment à interpréter.
  if (controle?.type !== 'command' || !m || !isAbsolute(m[1])) return undefined
  return /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(m[1]) ? undefined : m[1]
}

function estGardeNpm(controle: ControleCodex, script: string): boolean {
  const chemin = cheminDeGarde(controle)
  return chemin !== undefined && memeCheminSurDisque(chemin, script)
}

/** La garde d'écriture du même dépôt que la garde npm `scriptNpm`, et d'aucun autre. */
function estGardeEcriture(controle: ControleCodex, scriptNpm: string): boolean {
  return estGardeNpm(controle, join(dirname(scriptNpm), SCRIPT_GARDE_ECRITURE))
}

/**
 * Ajoute la garde npm aux contrôles « avant commande » de Codex. Idempotent : déjà présente → rien
 * n'est écrit. Sinon, copie horodatée du fichier d'abord, puis ajout d'UN groupe : les autres
 * entrées (le contrôle du Brain) sont recopiées telles quelles. Fichier illisible → exception, et
 * rien n'est écrit : on ne remplace pas ce qu'on ne sait pas relire.
 */
export function installerGardeNpmCodex(
  fichierHooks: string,
  script: string,
  horodatage: string = new Date().toISOString().replace(/[:.]/g, '-')
): { issue: 'cree' | 'inchange' | 'ajoute'; sauvegarde?: string } {
  return ajouterControlesCodex(fichierHooks, [[OUTIL_SHELL_CODEX, script]], horodatage)
}

/**
 * Ajoute la garde d'écriture (`script` = son chemin absolu) aux contrôles « avant outil » de Codex,
 * sur `Bash` et `apply_patch`. Mêmes règles que la garde npm : idempotent, copie horodatée d'abord,
 * les autres entrées recopiées telles quelles, fichier illisible → exception sans rien écrire.
 */
export function installerGardeEcritureCodex(
  fichierHooks: string,
  script: string,
  horodatage: string = new Date().toISOString().replace(/[:.]/g, '-')
): { issue: 'cree' | 'inchange' | 'ajoute'; sauvegarde?: string } {
  return ajouterControlesCodex(fichierHooks, [[OUTILS_ECRITURE_CODEX, script]], horodatage)
}

/** Une seule écriture pour la paire, y compris au passage entre développement et version installée. */
export function installerGardesCodex(fichier: string, npm: string, date: string): void {
  // Les deux éditions peuvent vivre dans des dossiers indépendants. Seul le chemin fourni par
  // l'application qui démarre fait foi. Ne jamais apprendre une origine en lisant hooks.json.
  const origine = fichierOrigine(fichier, estInstallee(npm))
  const precedente = lireSiPresent(origine)
  const empreinte = empreinteGarde(npm)
  if (precedente !== undefined && !/^[a-f0-9]{64}$/.test(precedente)) {
    throw new Error('Origine des contrôles Codex illisible dans ' + origine)
  }
  ajouterControlesCodex(
    fichier,
    [
      [OUTIL_SHELL_CODEX, npm],
      [OUTILS_ECRITURE_CODEX, join(dirname(npm), SCRIPT_GARDE_ECRITURE)]
    ],
    date
  )
  if (precedente !== empreinte) ecrireEntier(origine, empreinte)
}

function groupeCodex(matcher: string, script: string): GroupeCodex {
  return {
    matcher,
    // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/config.schema.json (HookHandlerConfig)
    hooks: [
      {
        type: 'command',
        command: commandeCodexGardeNpm(script),
        timeout: DELAI_GARDE_S,
        onFailure: 'block'
      }
    ]
  }
}

function estInstallee(chemin: string): boolean {
  return /[\\/]resources[\\/]app\.asar\.unpacked[\\/]scripts[\\/][^\\/]+$/i.test(chemin)
}

function fichierOrigine(fichier: string, installee: boolean): string {
  return fichier + (installee ? '.autowin-installee' : '.autowin-dev')
}

function empreinteGarde(npm: string): string {
  return createHash('sha256').update(formeDuChemin(npm)).digest('hex')
}

/** fix-ok: reconnaître les deux scripts par leur seul nom remplaçait aussi deux contrôles tiers.
 * Sans origine enregistrée, seul le paquet du même dépôt permet de rattacher les deux chemins
 * (scripts/refresh-desktop-shortcut.ps1). */
function autreEditionConnue(fichier: string, npm: string, ancien: string): boolean {
  const installee = estInstallee(npm)
  if (installee === estInstallee(ancien)) return false
  const origine = lireSiPresent(fichierOrigine(fichier, !installee))
  if (origine !== undefined) return empreinteGarde(ancien) === origine
  const dev = installee ? ancien : npm
  const paquet = installee ? npm : ancien
  const distribution = join(dirname(dirname(dev)), 'dist', 'win-unpacked')
  const scripts = join(distribution, 'resources', 'app.asar.unpacked', 'scripts')
  return memeCheminSurDisque(paquet, join(scripts, basename(dev)))
}

/** fix-ok: comparer le délai au défaut de 10 s doublait les gardes à 20 s. Le délai déjà
 * validé suit le compte. Une paire incomplète ou personnalisée reste intacte pour la vérification. */
function changerEdition(
  fichier: string,
  groupes: GroupeCodex[],
  demandes: [string, string][]
): GroupeCodex[] {
  const npm = demandes[0][1]
  const exact = (g: GroupeCodex, matcher: string, script: string): boolean => {
    const controles = controlesDe(g)
    const [controle] = controles
    return (
      g?.matcher === matcher &&
      Object.keys(g).length === 2 &&
      controles.length === 1 &&
      estGardeNpm(controle, script) &&
      Object.keys(controle).every(
        (cle) => CHAMPS_CONNUS.has(cle) || (cle === 'onFailure' && controle.onFailure === 'block')
      )
    )
  }
  for (const groupe of groupes) {
    const ancien = cheminDeGarde(controlesDe(groupe)[0])
    if (
      !ancien ||
      basename(ancien) !== 'garde-npm-modules.mjs' ||
      basename(dirname(ancien)) !== 'scripts' ||
      !exact(groupe, OUTIL_SHELL_CODEX, ancien) ||
      !autreEditionConnue(fichier, npm, ancien)
    )
      continue
    const voisin = join(dirname(ancien), SCRIPT_GARDE_ECRITURE)
    const ecriture = groupes.find((g) => exact(g, OUTILS_ECRITURE_CODEX, voisin))
    if (!ecriture) continue
    const avant = groupes.filter((g) => g !== groupe && g !== ecriture)
    for (const [matcher, script] of demandes) {
      if (avant.some((g) => exact(g, matcher, script))) continue
      const ancienGroupe = matcher === OUTIL_SHELL_CODEX ? groupe : ecriture
      const [controle] = controlesDe(ancienGroupe)
      controle.command = commandeCodexGardeNpm(script)
      controle.onFailure = 'block'
      avant.push(ancienGroupe)
    }
    return avant
  }
  return groupes
}

function ajouterControlesCodex(
  fichierHooks: string,
  demandes: [string, string][],
  horodatage: string
): { issue: 'cree' | 'inchange' | 'ajoute'; sauvegarde?: string } {
  const brut = lireSiPresent(fichierHooks, utf8Codex)
  if (brut === undefined) {
    const PreToolUse = demandes.map(([matcher, script]) => groupeCodex(matcher, script))
    ecrireEntier(fichierHooks, `${JSON.stringify({ hooks: { PreToolUse } }, null, 2)}\n`)
    return { issue: 'cree' }
  }
  const racine = lireHooksCodex(brut)
  const hooks = racine.hooks ?? {}
  if (hooks.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse))
    throw new Error('hooks.json : PreToolUse n’est pas une liste')
  const groupes = groupesDe(hooks.PreToolUse)
  const avant = demandes.length === 2 ? changerEdition(fichierHooks, groupes, demandes) : groupes
  let modifie = avant !== groupes
  for (const [matcher, script] of demandes) {
    const existant = avant.find((g) => controlesDe(g).some((c) => estGardeNpm(c, script)))
    if (!existant) {
      avant.push(groupeCodex(matcher, script))
      modifie = true
      continue
    }
    // Seule la déclaration exacte installée par l'app peut être mise à jour. Un champ inconnu
    // doit rester visible pour la vérification, jamais disparaître au démarrage.
    const [controle] = controlesDe(existant)
    if (
      existant.matcher !== matcher ||
      controlesDe(existant).length !== 1 ||
      Object.keys(controle).some((c) => !CHAMPS_CONNUS.has(c))
    )
      continue
    controle.onFailure = 'block'
    modifie = true
  }
  if (!modifie) return { issue: 'inchange' }
  const sauvegarde = `${fichierHooks}.${horodatage}.bak`
  // COPYFILE_EXCL : une sauvegarde déjà là n'est jamais écrasée.
  copyFileSync(fichierHooks, sauvegarde, constants.COPYFILE_EXCL)
  const nouveau = { ...racine, hooks: { ...hooks, PreToolUse: avant } }
  ecrireEntier(fichierHooks, `${JSON.stringify(nouveau, null, 2)}\n`)
  return { issue: 'ajoute', sauvegarde }
}

/**
 * Les contrôles personnels que le poste déclare de confiance (celui du Brain, par exemple), rangés
 * dans le dossier de données de l'app, hors git : le code ne connaît aucun contrôle tiers par son
 * nom, il ne fait que comparer. Forme : `{ "controles": [{ "evenement": …, "command": … }] }`.
 */
// fix-ok: le nom de l'entreprise était écrit en dur dans l'expression du contrôle reconnu ; rouge mesuré : separation-entreprise.test.ts listait ce fichier.
export const FICHIER_CONTROLES_DE_CONFIANCE = 'controles-codex-de-confiance.json'

export interface ControleDeConfiance {
  evenement: string
  command: string
}

/**
 * Lit la liste du poste. Absente → liste vide : sans elle, seul ce que l'app écrit elle-même est
 * connu. Mal formée → exception : une liste à moitié lue ferait confiance à ce qu'on n'a pas relu.
 */
export function lireControlesDeConfiance(fichier: string | undefined): ControleDeConfiance[] {
  const brut = fichier ? lireSiPresent(fichier) : undefined
  if (brut === undefined) return []
  const racine = JSON.parse(brut.charCodeAt(0) === 0xfeff ? brut.slice(1) : brut) as unknown
  const liste = (racine as { controles?: unknown } | null)?.controles
  if (!Array.isArray(liste)) throw new Error('« controles » n’est pas une liste')
  return liste.map((entree: unknown, i) => {
    const { evenement, command } = (entree ?? {}) as Record<string, unknown>
    if (typeof evenement !== 'string' || !evenement || typeof command !== 'string' || !command) {
      throw new Error(
        `entrée ${i} : « evenement » et « command » doivent être des textes non vides`
      )
    }
    return { evenement, command }
  })
}

/** Champs qu'un contrôle connu peut porter. Un autre (`commandWindows`, `async`…) change ce qui tourne. */
const CHAMPS_CONNUS = new Set(['type', 'command', 'timeout'])

/** Égalité exacte, événement compris : jamais un motif, qui ferait confiance à un voisin. */
function estDeConfiance(
  evenement: string,
  controle: ControleCodex,
  liste: readonly ControleDeConfiance[]
): boolean {
  return (
    controle.type === 'command' &&
    typeof controle.command === 'string' &&
    liste.some((c) => c.evenement === evenement && c.command === controle.command)
  )
}

export interface VerdictControlesCodex {
  /** Vrai seulement si les contrôles sont connus et les gardes requises présentes. */
  contourner: boolean
  /** Le CLI doit exclure les réglages de ce profil comme source de contrôles de projet. */
  profilAIsoler?: string
  avertissement?: string
}

/**
 * Codex peut-il partir avec `--dangerously-bypass-hook-trust` ? Cette option fait tourner TOUS les
 * contrôles activés sans leur relecture : on ne la passe que si chacun est une garde de l'app ou un
 * contrôle listé, à l'identique, par le poste (`controlesDeConfiance`). La garde npm est obligatoire.
 * Tout lancement pouvant modifier des fichiers exige aussi la garde d'écriture.
 *
 * `cwd` : les dossiers `.codex` d'un projet, du dossier du tour jusqu'à la racine de son dépôt, sont
 * des contrôles que l'app ne relit pas. Leur seule présence suffit à refuser l'option.
 */
export function verifierControlesCodex(entree: {
  fichierHooks: string
  script: string | undefined
  cwd?: string
  maison?: string
  lectureSeule?: boolean
  existe?: (chemin: string) => boolean
  /** Chemin de `FICHIER_CONTROLES_DE_CONFIANCE` sur ce poste ; absent → aucun contrôle tiers connu. */
  controlesDeConfiance?: string
}): VerdictControlesCodex {
  const existe = entree.existe ?? existsSync
  const sans = (raison: string): VerdictControlesCodex => ({
    contourner: false,
    avertissement: raison
  })
  if (!entree.script) return sans('scripts/garde-npm-modules.mjs introuvable à côté de l’app')
  const { fichier, profilAIsoler } = controlesDeProjet(
    entree.cwd,
    dirname(entree.fichierHooks),
    entree.maison ?? homedir(),
    existe
  )
  if (fichier) return sans(`${fichier} porte des contrôles de projet que l’app ne relit pas`)
  let racine: ReturnType<typeof lireHooksCodex>
  try {
    const brut = lireSiPresent(entree.fichierHooks, utf8Codex)
    if (brut === undefined) return sans(`${entree.fichierHooks} n’existe pas`)
    racine = lireHooksCodex(brut)
  } catch (e) {
    return sans(`${entree.fichierHooks} illisible (${(e as Error).message})`)
  }
  let deConfiance: ControleDeConfiance[]
  try {
    deConfiance = lireControlesDeConfiance(entree.controlesDeConfiance)
  } catch (e) {
    return sans(`${entree.controlesDeConfiance} illisible (${(e as Error).message})`)
  }
  const inconnus: string[] = []
  let gardeNpmBloquante: boolean | undefined
  let ecritureBloquante: boolean | undefined
  for (const [evenement, valeur] of Object.entries(racine.hooks ?? {})) {
    if (!Array.isArray(valeur)) {
      inconnus.push(`${evenement} : entrée non reconnue`)
      continue
    }
    for (const groupe of groupesDe(valeur)) {
      if (!Array.isArray(groupe?.hooks)) {
        inconnus.push(`${evenement} : groupe sans liste de contrôles`)
        continue
      }
      for (const controle of controlesDe(groupe)) {
        const npm =
          evenement === 'PreToolUse' &&
          groupe.matcher === OUTIL_SHELL_CODEX &&
          estGardeNpm(controle, entree.script)
        const ecriture =
          evenement === 'PreToolUse' &&
          groupe.matcher === OUTILS_ECRITURE_CODEX &&
          estGardeEcriture(controle, entree.script)
        const champsEnPlus = Object.keys(controle ?? {}).filter(
          (cle) =>
            !CHAMPS_CONNUS.has(cle) &&
            !(cle === 'onFailure' && (npm || ecriture) && controle.onFailure === 'block')
        )
        const connu =
          controle &&
          champsEnPlus.length === 0 &&
          (npm || ecriture || estDeConfiance(evenement, controle, deConfiance))
        // fix-ok: la déclaration npm seule suffisait, même sans script sur disque ni blocage en cas de panne.
        // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/config.schema.json#L2770-L2777
        // Codex lance chaque déclaration, même deux fois dans un groupe. Une ancienne garde
        // non bloquante compte aussi, d'où la distinction entre absente et présente sans blocage.
        // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/engine/discovery.rs#L920-L945
        if (connu && (npm || ecriture)) {
          if ((npm ? gardeNpmBloquante : ecritureBloquante) !== undefined) {
            const nom = npm ? 'npm' : 'd’écriture'
            return sans(`la garde ${nom} est déclarée plusieurs fois dans ${entree.fichierHooks}`)
          }
          if (npm) gardeNpmBloquante = controle.onFailure === 'block'
          else ecritureBloquante = controle.onFailure === 'block'
        }
        if (!connu) {
          const quoi =
            typeof controle?.command === 'string'
              ? controle.command
              : `type ${String(controle?.type)}`
          inconnus.push(
            `${evenement} : ${quoi}${champsEnPlus.length ? ` (${champsEnPlus.join(', ')})` : ''}`
          )
        }
      }
    }
  }
  if (inconnus.length > 0) {
    return sans(
      `${entree.fichierHooks} contient un contrôle que l’app ne connaît pas — ${inconnus.join(' ; ')}`
    )
  }
  if (!gardeNpmBloquante)
    return sans(
      `la garde npm manque ou ne bloque pas les commandes en cas de panne (${entree.fichierHooks})`
    )
  if (!existe(entree.script)) return sans(`garde npm introuvable — ${entree.script}`)
  if (!ecritureBloquante && entree.lectureSeule !== true)
    return sans(
      `la garde d’écriture bloquante sur Bash et apply_patch manque dans ${entree.fichierHooks}`
    )
  // fix-ok: même en lecture seule, Codex lance la garde déclarée sur Bash, y compris pour git status.
  if (ecritureBloquante) {
    const scriptEcriture = join(dirname(entree.script), SCRIPT_GARDE_ECRITURE)
    if (!existe(scriptEcriture)) return sans(`garde d’écriture introuvable — ${scriptEcriture}`)
  }
  return profilAIsoler ? { contourner: true, profilAIsoler } : { contourner: true }
}

function controlesDeProjet(
  cwd: string | undefined,
  dossierDuCompte: string,
  maison: string,
  existe: (chemin: string) => boolean
): { fichier?: string; profilAIsoler?: string } {
  let fichierProfil: string | undefined
  let d = cwd ? resolve(cwd) : undefined
  for (let i = 0; d && i < 40; i++) {
    const dossier = join(d, '.codex')
    if (!memeCheminSurDisque(dossier, dossierDuCompte)) {
      const fichier = [join(dossier, 'hooks.json'), join(dossier, 'config.toml')].find(existe)
      if (fichier) {
        // Avec un autre CODEX_HOME, le CLI voit aussi le profil Windows comme un projet.
        // Ne l'isoler que hors dépôt, sans dispenser de contrôle le moindre dossier voisin.
        if (process.platform !== 'win32' || !memeCheminSurDisque(d, maison)) return { fichier }
        fichierProfil = fichier
      }
    }
    if (existe(join(d, '.git'))) return { fichier: fichierProfil }
    const parent = dirname(d)
    if (parent === d) return fichierProfil ? { profilAIsoler: maison } : {}
    d = parent
  }
  return { fichier: fichierProfil }
}

/**
 * LE CONTRÔLE QUI OUVRE LA COPIE D'UN FIL TOURNERA-T-IL POUR CE CLI ? Un tour ne part sans copie
 * (pour l'ouvrir à sa première écriture) que si c'est certain : sinon il écrirait dans le dossier
 * partagé sans que personne ne demande la copie. Lit les réglages personnels du CLI, tels qu'ils
 * sont sur le disque à cet instant ; toute lecture en panne = faux.
 *  - Grok : son `garde-ecriture.json` est exactement le nôtre ;
 *  - agy : notre entrée est exactement la nôtre dans son `hooks.json` ;
 *  - Codex : la garde d'écriture est dans son `hooks.json`, sur `apply_patch` aussi, ET Codex fera
 *    tourner ses contrôles (`verifierControlesCodex`).
 */
export function controleDeCopiePret(entree: {
  provider: string
  /** `scripts/garde-npm-modules.mjs` du dépôt de l'app ; la garde d'écriture vit à côté. */
  scriptNpm: string | undefined
  cwd?: string
  controlesDeConfiance?: string
  env?: NodeJS.ProcessEnv
  maison?: string
}): boolean {
  const scriptNpm = entree.scriptNpm
  if (!scriptNpm) return false
  try {
    if (entree.provider === 'codex') {
      return verifierControlesCodex({
        fichierHooks: fichierHooksCodex(entree.env, entree.maison),
        script: scriptNpm,
        cwd: entree.cwd,
        maison: entree.maison,
        controlesDeConfiance: entree.controlesDeConfiance
      }).contourner
    }
    const ecriture = join(dirname(scriptNpm), SCRIPT_GARDE_ECRITURE)
    if (!existsSync(ecriture)) return false
    if (entree.provider === 'grok') {
      const fichier = join(dossierHooksGrok(entree.maison), FICHIER_GARDE_ECRITURE_GROK)
      return (
        lireSiPresent(fichier) ===
        `${JSON.stringify(controleGrokGardeEcriture(ecriture), null, 2)}\n`
      )
    }
    if (entree.provider === 'agy') {
      const brut = lireSiPresent(fichierHooksAgy(entree.maison))
      const voulu = controleAgyGardeEcriture(ecriture)
      return (
        brut !== undefined &&
        voulu !== undefined &&
        JSON.stringify(lireHooksAgy(brut)[NOM_GARDE_ECRITURE_AGY]) === JSON.stringify(voulu)
      )
    }
  } catch {
    return false
  }
  return false
}

/** Installation sur ce poste, lancée à la main : les deux contrôles, avec le chemin donné. */
function principal(): void {
  const script = process.argv[2]
  if (!script || !isAbsolute(script) || !existsSync(script)) {
    process.stderr.write(
      'Usage : node hooks-des-cli.ts <chemin absolu de scripts/garde-npm-modules.mjs>\n'
    )
    process.exitCode = 2
    return
  }
  const grok = installerGardeNpmGrok(dossierHooksGrok(), script)
  const codex = installerGardeNpmCodex(fichierHooksCodex(), script)
  const horodatage = new Date().toISOString().replace(/[:.]/g, '-')
  const agyNpm = installerGardeNpmAgy(fichierHooksAgy(), script, `${horodatage}-npm`)
  // La garde d'écriture et le pont des gardes de tour, quand le dépôt les porte à côté.
  const ecriture = join(dirname(script), SCRIPT_GARDE_ECRITURE)
  const gardesTour = join(dirname(script), SCRIPT_GARDES_TOUR_AGY)
  const enPlus = {
    ...(existsSync(ecriture)
      ? {
          grokEcriture: installerGardeEcritureGrok(dossierHooksGrok(), ecriture),
          codexEcriture: installerGardeEcritureCodex(fichierHooksCodex(), ecriture),
          agyEcriture: installerGardeEcritureAgy(
            fichierHooksAgy(),
            ecriture,
            `${horodatage}-ecriture`
          )
        }
      : {}),
    ...(existsSync(gardesTour)
      ? {
          agyGardesTour: installerGardesTourAgy(
            fichierHooksAgy(),
            gardesTour,
            `${horodatage}-gardes`
          )
        }
      : {})
  }
  process.stdout.write(`${JSON.stringify({ grok, codex, agyNpm, ...enPlus })}\n`)
}

if (/hooks-des-cli\.ts$/i.test(process.argv[1] ?? '')) principal()
