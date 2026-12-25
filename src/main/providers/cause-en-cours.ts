import { detailRefusFixGate, SEUIL_FIX_GATE } from '../gates/hooks'

/**
 * LE CONTRÔLE « CAUSE VÉRIFIÉE » SE SIGNALE PENDANT LE TRAVAIL (2026-10-31).
 *
 * Mesure : (run-7b7d533c318e-1) a appris à la 134e minute, au contrôle final, que 14
 * modifications de src/main/bureau/navigateur-integre.ts n'avaient pas de cause vérifiée. Ce refus a rejoué
 * un passage complet, alors que l'agent aurait pu noter sa cause dès la 3e modification.
 *
 * `detectBlindFixLoop` ne change pas et refuse toujours pareil. Ce module ajoute seulement un hook
 * du CLI, APRÈS chaque outil d'édition, qui prévient l'agent à côté du résultat de son outil. Le CLI
 * lance le script dans un autre process, sans ce module : son état tient dans un fichier.
 *
 * UN ÉTAT PAR RUN, comme le contrôle final qui additionne toutes les étapes du run. Tenu par lancement
 * (dans le dossier de réglages de l'agent), il oubliait le jeton écrit par l'agent précédent : sur
 * 233 avertissements relus dans les transcriptions, 41 visaient un fichier qui portait déjà son jeton
 * (run-080cb6b764d3-1, chemins-cites). Sans run connu, l'état reste dans le dossier de réglages.
 */

/**
 * Les outils observés par le hook du signal de cause : les outils de modification (`Edit`, `Write`,
 * `MultiEdit`) pour compter les retouches, et `Bash` pour détecter le premier échec de vérification
 * (test, typecheck, lint ou build) avant lequel aucune retouche ne compte.
 */
export const OUTILS_D_EDITION = 'Edit|Write|MultiEdit|Bash'

const OUTILS_DE_MUTATION = 'Edit|Write|MultiEdit'

/**
 * Ce qu'on saute avant une commande : un texte entre guillemets d'un bloc, car le `;` de
 * `grep "a; npm test"` n'y lance rien. L'apostrophe de « l'essai » et un guillemet jamais refermé ne
 * délimitent rien : ils passent comme un caractère ordinaire.
 */
const A_SAUTER = [
  /[^"']/,
  /"[^"]*"/,
  /"(?![^"]*")/,
  /(?<=[A-Za-zÀ-ÿ0-9])'/,
  /(?<![A-Za-zÀ-ÿ0-9])'[^']*'/,
  /(?<![A-Za-zÀ-ÿ0-9])'(?![^']*')/
]

/** Ce qui précède le vrai verbe : sous-shell, affectations, lanceurs, commande portée par un autre shell. */
const AVANT_LE_VERBE = [
  /\(\s*/,
  /[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'`(])*\s+/,
  /(?:sudo|command|time|nice|(?:env|set)(?=\s+[\w.]+=))\s+/,
  /timeout\s+(?:(?:-[ks]|--kill-after|--signal)\s+\S+\s+|--?[\w-]+(?:=\S+)?\s+)*\d+(?:\.\d+)?[smhd]?\s+/,
  /(?:pwsh|powershell|bash|sh|zsh|cmd)(?:\.exe)?\s+(?:-c|-Command|\/c)\s+["']?/
]

const VERBES_DE_VERIFICATION = [
  /(?:npx|npm(?:\.cmd)?|pnpm|yarn)\s+(?:(?:run(?:-script)?\s+)?(?:test|t|typecheck|lint|build|check)\b|(?:vitest|jest|tsc|eslint|pytest)\b)/,
  /(?:vitest|jest|pytest|tsc|eslint|ctest)\b/,
  /(?:npx\s+)?playwright\s+test\b/,
  /cargo\s+(?:\+\S+\s+)?test\b/,
  /(?:go|dotnet)\s+test\b/,
  /node(?:\.exe)?\s+(?:[^\r\n;&|]*\s)?--test(?![\w-])/,
  /(?:python3?|py)(?:\.exe)?\s+(?:-m\s+(?:pytest|unittest)\b|(?:[^\r\n;&|]*[\s\\/"'_-])?tests?(?:[_-][\w.-]*)?\.py\b)/,
  /(?:pwsh|powershell)(?:\.exe)?\s+[^\r\n;&|]*test[^\r\n;&|]*\.ps1\b/,
  /lune(?:\.exe)?\s+run\s+[^\r\n;&|]*(?:bancs?|tests?)/
]

const auChoix = (formes: RegExp[]): string => `(?:${formes.map((f) => f.source).join('|')})`

/**
 * Commandes shell de vérification (alignées sur `evidence-vocabulary.ts`) : seul l'échec d'une de
 * ces commandes arme le compteur de retouches en cours de travail. UNE expression à l'arrivée, sans
 * import : le script du hook la reçoit en texte. Le test « même réponse que evidence-vocabulary »
 * les compare.
 */
// fix-ok: accepter les espaces d'indentation en début de commande pour qu'une vérification indentée en échec arme aussi le compteur
export const COMMANDE_VERIFICATION = new RegExp(
  String.raw`^${auChoix(A_SAUTER)}*?(?<![^\r\n;&|])\s*${auChoix(AVANT_LE_VERBE)}*${auChoix(VERBES_DE_VERIFICATION)}`,
  'i'
)

export const FICHIER_D_ETAT = 'cause-en-cours.json'

/**
 * Même expression que `JETON_DE_CAUSE` (`hooks/default-gate-hooks.ts`), recopiée et non importée :
 * pour l'exporter il faudrait modifier ce fichier, dont le dernier changement sert de témoin à trois
 * tests (voir `gates/echange-sans-cause.ts`). Le test « même règle de jeton » les tient liées.
 */
const JETON_DE_CAUSE = /\b(?:CausalHypothesis|fix-ok|check)\s*:/

interface ReglageDuSignal {
  /** Dossier du run : la clé d'un fichier est relative à lui, comme au contrôle final. */
  racine: string
  seuil: number
  outils: string
  /** Expression des commandes shell de vérification qui arment le compteur en cas d'échec. */
  commandeVerif: string
  jeton: string
  /** Vrai si le lancement suit déjà un échec de vérification ou un refus du contrôle final. */
  apresEchec?: boolean
}

/** Le disque vu par le hook : passé en paramètre pour que la décision reste autoportée. */
interface DisqueDuHook {
  etat: string
  existe(chemin: string): boolean
  lire(chemin: string): string
  ecrire(chemin: string, texte: string): void
  parent(chemin: string): string
  resoudre(base: string, chemin: string): string
}

/** Seul l'échec est conservé, jamais la commande ni sa sortie. */
export function memoriserEchecVerification(
  disque: Pick<DisqueDuHook, 'etat' | 'existe' | 'lire' | 'ecrire'>
): void {
  const etat: Record<string, unknown> = disque.existe(disque.etat)
    ? JSON.parse(disque.lire(disque.etat))
    : {}
  etat.__echecVerification = true
  disque.ecrire(disque.etat, JSON.stringify(etat))
}

interface SuiviDuFichier {
  editions: number
  /** Les lignes de jeton écrites par le run, telles qu'elles doivent se retrouver dans le fichier. */
  jetons?: string[]
  /**
   * Les sessions déjà prévenues pour CE fichier : chacune ne l'est qu'une fois, tant qu'aucun jeton
   * n'a été présent entre-temps. Une liste, et non la dernière session : deux agents qui alternent
   * se re-prévenaient à chaque retour.
   */
  signales?: string[]
}

/**
 * Compte une modification et rend la sortie du hook, ou rien.
 *
 * AUTOPORTÉE : le script du hook la recopie par `.toString()`, comme `lecteurDeTests`. Rien ici ne
 * doit nommer quoi que ce soit hors de son corps et de ses paramètres : un bundler peut renommer un
 * nom de module, jamais un nom local à la fonction.
 */
export function decisionSignalDeCause(
  brut: string,
  reglage: ReglageDuSignal,
  disque: DisqueDuHook,
  detail: (compte: number, fichier: string) => string,
  memoriserEchec: typeof memoriserEchecVerification = memoriserEchecVerification
): string | undefined {
  const entree = JSON.parse(brut)
  if (!entree) return
  const nomOutil = String(entree.tool_name ?? '')
  const evenement =
    entree.hook_event_name === 'PostToolUseFailure' ? 'PostToolUseFailure' : 'PostToolUse'
  if (entree.is_interrupt) return
  const outil = entree.tool_input ?? {}

  // Un échec de commande de vérification (test, typecheck, lint, build) arme le compteur.
  if (nomOutil === 'Bash') {
    const resp = entree.tool_response
    if (resp?.interrupted) return
    const commande = String(outil.command ?? '')
    if (!reglage.commandeVerif || !new RegExp(reglage.commandeVerif, 'i').test(commande)) return
    const codeSortie =
      typeof resp?.exitCode === 'number'
        ? resp.exitCode
        : typeof resp?.exit_code === 'number'
          ? resp.exit_code
          : undefined
    const enEchec =
      evenement === 'PostToolUseFailure' ||
      (codeSortie !== undefined && codeSortie !== 0) ||
      resp?.is_error === true
    if (enEchec) memoriserEchec(disque)
    return
  }

  if (!new RegExp(`^(?:${reglage.outils})$`).test(nomOutil)) return
  // Même lecture que la preuve d'une édition (`part.input?.file_path`, `claude.ts`).
  const plat = String(outil.file_path ?? '')
    .trim()
    .replace(/\\/g, '/')
  if (!plat) return

  /*
   * MÊME EXCLUSION QUE LE CONTRÔLE FINAL (`estDansUnDepotGit`) : un `.git`, dossier ou
   * fichier d'une copie de travail, au-dessus du fichier. Un chemin relatif est relatif au dépôt du
   * run, il compte. Un autre dépôt que celui du run compte aussi. `.autowin-tmp/`, le dossier des scripts
   * jetables ignoré par git, ne compte jamais.
   */
  if (/(?:^|\/)\.autowin-tmp\//i.test(plat)) return
  const absolu = /^[a-z]:\//i.test(plat) || plat.startsWith('/')
  if (absolu || plat.startsWith('../')) {
    let dossier = disque.parent(disque.resoudre(reglage.racine, plat))
    while (!disque.existe(disque.resoudre(dossier, '.git'))) {
      const parent = disque.parent(dossier)
      if (parent === dossier) return
      dossier = parent
    }
  }

  // Même clé que `fichiersEditesParLeRun` : le chemin relatif au run quand il est dessous.
  const base = `${reglage.racine.replace(/\\/g, '/').replace(/\/+$/, '')}/`
  const cle = plat.toLowerCase().startsWith(base.toLowerCase()) ? plat.slice(base.length) : plat

  /*
   * Le jeton compté est celui que l'agent ÉCRIT, jamais un ancien du fichier : navigateur-integre.ts
   * portait déjà 21 `fix-ok:` dans le cas, et le contrôle final ne crédite que les
   * lignes ajoutées (sources 1 et 3 de `jetonsDeCauseParFichier`). Une ligne reprise telle quelle
   * dans le texte remplacé n'est donc pas écrite. Une modification en échec n'écrit rien.
   */
  // Codex ne renvoie rien après un correctif rejeté. Compter la tentative autorisée avant
  // l'écriture et ne créditer ses lignes qu'après confirmation, sans recompter la tentative.
  const reussie = evenement === 'PostToolUse' && entree.etapeCodex !== 'tentative'
  const lignes = (texte: unknown): string[] =>
    typeof texte === 'string' ? texte.split(/\r?\n/) : []
  const neuves = (apres: unknown, avant: unknown): string[] => {
    const anciennes = new Set(lignes(avant))
    return lignes(apres).filter((ligne) => !anciennes.has(ligne))
  }
  const remplacements: { old_string?: unknown; new_string?: unknown }[] = Array.isArray(outil.edits)
    ? outil.edits
    : []
  const ecrites = [
    ...neuves(outil.new_string, outil.old_string),
    // `originalFile` : mesuré dans le résultat réel de `Write` (null à la création).
    ...neuves(outil.content, entree.tool_response?.originalFile),
    ...remplacements.flatMap((r) => neuves(r?.new_string, r?.old_string))
  ]
  const jeton = new RegExp(reglage.jeton)

  const etat: Record<string, unknown> = disque.existe(disque.etat)
    ? JSON.parse(disque.lire(disque.etat))
    : {}
  const echecObserve = Boolean(reglage.apresEchec || etat.__echecVerification)
  const existant = etat[cle]
  const suivi: SuiviDuFichier =
    existant && typeof existant === 'object' && !Array.isArray(existant)
      ? (existant as SuiviDuFichier)
      : { editions: 0 }
  // Les retouches ne comptent qu'après un échec de vérification : une construction normale en
  // plusieurs étapes ne déclenche pas le signal. Après un échec, chaque appel compte (même raté).
  if (echecObserve && entree.etapeCodex !== 'confirmation') suivi.editions += 1
  const jetons = new Set(Array.isArray(suivi.jetons) ? suivi.jetons : [])
  if (reussie)
    for (const ligne of ecrites) if (jeton.test(ligne) && ligne.trim()) jetons.add(ligne.trim())
  /*
   * UN JETON NE VAUT QUE TANT QUE SA LIGNE EST DANS LE FICHIER : l'état dure tout le run, et une
   * réécriture ou un retour arrière peut l'avoir retirée entre deux agents. Recherche par inclusion,
   * car un jeton peut être écrit au milieu d'une ligne. Fichier illisible : rien ne prouve que la
   * ligne a disparu, le jeton reste (le hook ne doit jamais avertir sur une panne de lecture).
   */
  let contenu: string | undefined
  try {
    contenu = disque.lire(disque.resoudre(reglage.racine, plat))
  } catch {
    contenu = undefined
  }
  const presents = [...jetons].filter((ligne) => contenu === undefined || contenu.includes(ligne))
  // Plafond : un fichier très réécrit ne fait pas grossir l'état du run sans fin.
  suivi.jetons = presents.slice(-20)
  // Un jeton présent efface les avertissements donnés : s'il disparaît ensuite, chaque agent est prévenu à nouveau.
  if (presents.length) delete suivi.signales
  const session = String(entree.session_id ?? '')
  const prevenus = Array.isArray(suivi.signales) ? suivi.signales : []
  const signaler =
    echecObserve &&
    suivi.editions >= reglage.seuil &&
    !presents.length &&
    !prevenus.includes(session)
  if (signaler) suivi.signales = [...prevenus, session]
  etat[cle] = suivi
  disque.ecrire(disque.etat, JSON.stringify(etat))
  if (!signaler) return

  // fix-ok: un correctif rejeté peut ne donner aucun retour. Une cause proposée reste à confirmer.
  const motif = detail(suivi.editions, cle)
  const texte =
    entree.etapeCodex === 'tentative' && ecrites.some((ligne) => jeton.test(ligne))
      ? `Si ce correctif échoue, le contrôle final refusera le fichier pour ${motif}. Vérifie que la cause est bien écrite.`
      : `Refus à venir au contrôle final : ${motif}. ` +
        'Écris-le maintenant, avec la cause réellement mesurée : ce refus ferait rejouer tout le passage en fin de travail.'
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: evenement, additionalContext: texte }
  })
}

/**
 * Le script du hook PostToolUse / PostToolUseFailure des agents de run. Entrée et sortie :
 * https://code.claude.com/docs/en/hooks (`hookSpecificOutput.additionalContext` est rendu à l'agent
 * à côté du résultat de son outil). Toute panne = aucun message, jamais un refus : l'outil a déjà
 * tourné, et ce hook ne porte aucun `onFailure`.
 *
 * @param racine dossier de travail du run, fixé au lancement : le `cwd` lu par le hook suit les
 * `cd` de l'agent, et la clé d'un fichier changerait en cours de route.
 * @param fichierDEtat l'état du RUN, commun à tous ses agents. Absent : un fichier à côté du script,
 * donc propre à ce lancement.
 */
export function scriptHookCauseEnCours(
  racine: string,
  fichierDEtat?: string,
  options?: { apresEchec?: boolean }
): string {
  const reglage: ReglageDuSignal = {
    racine,
    seuil: SEUIL_FIX_GATE,
    outils: OUTILS_DE_MUTATION,
    commandeVerif: COMMANDE_VERIFICATION.source,
    jeton: JETON_DE_CAUSE.source,
    ...(options?.apresEchec ? { apresEchec: true } : {})
  }
  return `import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
const decision = ${decisionSignalDeCause.toString()};
const memoriserEchec = ${memoriserEchecVerification.toString()};
const detail = ${detailRefusFixGate.toString()};
const reglage = ${JSON.stringify(reglage)};
const disque = {
  etat: ${fichierDEtat ? JSON.stringify(fichierDEtat) : `join(dirname(process.argv[1]), ${JSON.stringify(FICHIER_D_ETAT)})`},
  existe: existsSync,
  lire: (chemin) => readFileSync(chemin, 'utf8'),
  ecrire: (chemin, texte) => writeFileSync(chemin, texte, 'utf8'),
  parent: dirname,
  resoudre: resolve
};
export function signalerCause(d) {
  try {
    return decision(d, reglage, disque, detail, memoriserEchec);
  } catch {}
}
// fix-ok: node résout les liens de import.meta.url, pas ceux de argv[1] : même cause que garde-git-destructeur.ts.
if (import.meta.url === process.getBuiltinModule('node:url').pathToFileURL(realpathSync(process.argv[1])).href) {
  const sortie = signalerCause(readFileSync(0, 'utf8'));
  if (sortie) process.stdout.write(sortie);
}
`
}
