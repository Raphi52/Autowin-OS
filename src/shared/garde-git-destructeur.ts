// fix-ok: cause mesurée — le hook PreToolUse (matcher Bash|PowerShell seul) ne vérifiait que git destructeur ; prod-niveau/autorite/passphrase.json passaient par Bash et Edit/Write (test rouge 3/4 : « Unexpected end of JSON input », « expected [Bash, PowerShell] to include Edit »).
// Le MODULE importe ; les fonctions de garde, elles, restent autoportées (sérialisées dans le hook).
import { refusEcriturePythonCrlf } from './garde-python-crlf'
import { AVIS_COMMANDE_EN_FOND, commandeLongueEnFond } from './garde-commande-longue'
import { refusRechercheRecursive } from './garde-recherche-recursive'
import { decouperHeredocs, sansHeredocsDeDonnees } from './heredocs'
import { sansTexteDeTest } from './heredocs-de-test'
import { AVIS_TMP_DU_FIL, commandeDansLeTmpDuFil } from './tmp-du-fil'
import { refusArretHote, refusBoucle } from './garde-hote-et-boucle'
import { refusTacheWindows } from './garde-tache-windows'
import { refusSuiteEntiere, suiteDemandeeParLUtilisateur } from './garde-suite-entiere-scout'
import { refusEcritureModAutowin } from './garde-mod-autowin'
import {
  MOTIF_BILAN_GROW,
  NOM_DOSSIER_GROW,
  gesteDeTravail,
  nomDuFichierGrow
} from './garde-grow-avant-travail'
import {
  gesteAttente,
  noterRefusReservation,
  refusSommeilReservation,
  scriptAttente
} from './attente-fichier-reserve'
import {
  refusCommitReserve,
  reserverOuRefuser,
  verrouillerReservations
} from './reservation-fichiers'
import {
  MESSAGES_PAR_LIVRAISON,
  NOM_JOURNAL_MESSAGES_FILS,
  lignesDuJournal,
  livrerMessagesEnAttente
} from './messages-entre-fils'
import { NOM_JOURNAL_ORIENTATIONS, livrerOrientationsEnAttente } from './orientations-en-cours'
import { BORNES_RAPPELS, rappelsDeLAppel } from './rappels-outils'
import {
  ATTENTE_COPIE_MS,
  NOM_CONF_COPIE_A_LA_DEMANDE,
  cibleDEcritureDansLeDepot,
  copieAvantLEcriture,
  copieAvantLEcritureSurDisque,
  ecritureRedirigee
} from './copie-a-la-demande'

/**
 * GARDE : UN `git reset --hard` N'EFFACE PAS LE TRAVAIL EN COURS DE L'UTILISATEUR.
 *
 * Mesure (2026-09-16, saisie ts=1789550244094) : pour nettoyer un `git revert -n` d'essai,
 * l'agent a lance `git reset --hard`. La commande porte sur TOUT l'arbre de travail : elle a detruit
 * trois fichiers modifies non commites et sans rapport avec la tache (skills/kaizen/SKILL.md,
 * src/main/providers/claude.ts, src/main/providers/claude-bin-resolution.test.ts). Perte
 * IRREVERSIBLE : `git fsck --lost-found` n'a rendu aucun blob correspondant, aucun revert ne repare.
 *
 * La constitution l'interdit deja en prose — et la prose n'a pas tenu. Ce garde refuse le geste
 * AVANT qu'il parte, et NOMME la voie recuperable.
 *
 * PORTEE VOLONTAIREMENT ETROITE : seules les formes qui effacent l'arbre ENTIER sont refusees.
 * `git checkout HEAD -- <chemin>`, `git restore <chemin>`, `git revert --abort` restent libres :
 * ce sont precisement les sorties de secours proposees.
 *
 * CONTRAINTE : fonction AUTOPORTEE (aucun import) — elle est serialisee telle quelle dans le script
 * de hook du CLI (`scriptHookGardes`).
 */
export function refusGitDestructeur(commande: string): string | undefined {
  const c = String(commande ?? '')
  if (!c.trim()) return undefined
  const motif = (quoi: string, voie: string): string =>
    `Effacement du travail en cours refusé (${quoi}) : cette commande porte sur TOUT l'arbre de travail ` +
    `et supprime définitivement les fichiers modifiés non commités, y compris ceux qui n'ont rien à voir ` +
    `avec ta tâche (mesuré : 3 fichiers perdus, irrécupérables). ` +
    `Voie récupérable : ${voie}. ` +
    `Si l'effacement large est vraiment voulu, demande-le à l'utilisateur en nommant ce qui disparaît.`

  /** Un APPEL de git (mots de la commande, `mots[0]` = git) : efface-t-il le travail en cours ? */
  const jugerGit = (appel: string[]): string | undefined => {
    // La SOUS-COMMANDE, pas un mot quelconque de la ligne : `git log -S "reset --hard"` cherche du
    // texte, il n'efface rien. Les options globales (-C <chemin>, -c k=v, --no-pager) sont sautees.
    const mots = appel.slice(1)
    let i = 0
    while (i < mots.length && /^-/.test(mots[i])) {
      i += /^(-C|-c|--git-dir|--work-tree|--exec-path)$/i.test(mots[i]) ? 2 : 1
    }
    const sous = (mots[i] ?? '').toLowerCase()
    const reste = mots.slice(i + 1)
    const a = (re: RegExp): boolean => reste.some((m) => re.test(m))
    // 1. reset --hard : git refuse de toute facon `reset --hard <chemin>`, la portee est l'arbre entier.
    if (sous === 'reset' && a(/^--hard$/i)) {
      return motif(
        'git reset --hard',
        'git revert --abort, git checkout HEAD -- <chemin>, ou copie la version commitée à part : git show HEAD:<chemin> > /tmp/<nom>'
      )
    }
    // 2. checkout/restore de l'arbre entier : le dernier argument vise tout (`.`, `:/`, `*`).
    if (
      (sous === 'checkout' || sous === 'restore') &&
      /^(\.|:\/|\*)$/.test(reste[reste.length - 1] ?? '')
    ) {
      return motif(
        "rétablissement de tout l'arbre",
        'vise le seul fichier concerné : git checkout HEAD -- <chemin>'
      )
    }
    // 4. stash (hors lectures list/show) : la pile refs/stash est PARTAGEE par tous les worktrees du
    // depot principal. Un stash d'agent y melange son etat a celui de l'utilisateur ; un pop/drop/clear
    // peut emporter la remise de cote de quelqu'un d'autre. On lit la version commitee a part.
    if (sous === 'stash' && !/^(list|show)$/i.test(reste[0] ?? '')) {
      return (
        `git stash refusé pour un agent : la pile de remises de côté est partagée avec le dépôt principal ` +
        `de l'utilisateur, un stash/pop/drop peut y mélanger ou perdre son travail. ` +
        `Voie sûre : lis la version commitée à part, sans toucher l'arbre — git show HEAD:<chemin> > /tmp/<nom>.`
      )
    }
    // 3. clean -f : les fichiers non suivis n'ont AUCUN objet git, rien ne les recupere.
    if (sous === 'clean' && a(/^-[a-z]*f/i) && !a(/^(-n|--dry-run)$/i)) {
      return motif('git clean', "git clean -n d'abord, puis supprime nommément ce que tu as vérifié")
    }
    return undefined
  }

  /*
   * REFORMATAGE DE TOUT LE DÉPÔT (2026-11-05) : `npm run format` (= `prettier --write .`)
   * réécrit AUSSI les fichiers non commités des autres fils du même dossier. La règle vivait en prose
   * dans AGENTS.md (« AUCUN contrôle ne les bloque ») et avait déjà été enfreinte. Une cible de
   * prettier est LARGE quand elle est un dossier ou un motif : pas d'extension de fichier, ou `*`/`?`.
   * Un formatage nommé (`prettier --write src/x.ts`) et `--check` restent libres.
   */
  const motifFormatage =
    'Reformatage de tout le dépôt refusé : plusieurs fils travaillent dans ce même dossier, et ce ' +
    'formatage réécrit aussi leurs fichiers non commités. Voie sûre : formate seulement les fichiers ' +
    'que tu as modifiés — npx prettier --write <chemin> [<chemin>…].'
  const valeurDOptionPrettier =
    /^--(config|ignore-path|log-level|loglevel|plugin|parser|stdin-filepath|cache-location|cache-strategy|end-of-line|trailing-comma|arrow-parens|prose-wrap|quote-props|print-width|tab-width|html-whitespace-sensitivity|embedded-language-formatting|object-wrap)$/i
  // Une REDIRECTION du shell n'est pas une cible de prettier (2026-11-05) : `>/dev/null`
  // était lu comme un chemin sans extension, donc « large », et refusait un formatage de deux
  // fichiers nommés. Opérateur collé à sa cible (`>/dev/null`, `2>&1`) : un seul mot ; opérateur
  // seul (`>`, `2>`, `>>`) : il emporte le mot suivant.
  const redirection = /^\d*(>>?|<)/
  const redirectionSeule = /^\d*(>>?|<)&?$/
  /**
   * Les fichiers qu'une cible désigne quand la commande les écrit EN CLAIR : variable posée plus haut
   * (`F="a.ts b.ts"`, `dossier/$F`, toutes ses affectations comptent) ou liste `dossier/{a.ts,b.ts}`. Sans valeur
   * littérale (`F=$(…)`, `F=$G`, variable héritée) la cible reste telle quelle, donc large.
   */
  const depliees = (cible: string): string[] => {
    const liste = /^([^{}]*)\{([^{}]*,[^{}]*)\}([^{}]*)$/.exec(cible)
    if (liste) return liste[2].split(',').map((m) => liste[1] + m + liste[3])
    const nom = /^([\w./-]*)\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})([\w./-]*)$/.exec(cible)
    if (!nom) return [cible]
    const affectation = new RegExp(
      `(?<![\\w$])${nom[2] ?? nom[3]}\\+?=(?:"([^"]*)"|'([^']*)'|([^\\s;&|"']*)(?=[\\s;&|]|$))?`,
      'g'
    )
    const valeurs = [...c.matchAll(affectation)].map((m) => m[1] ?? m[2] ?? m[3] ?? '')
    // Collée à du texte (`dossier/$F`), une variable ne vaut qu'un seul mot.
    const colle = Boolean(nom[1] || nom[4])
    if (colle && valeurs.some((v) => /\s/.test(v.trim()))) return [cible]
    const fichiers = valeurs.flatMap((v) =>
      v.split(/\s+/).flatMap((f) => (f ? [nom[1] + f + nom[4]] : []))
    )
    return valeurs.every((v) => v.trim() && !/[$`]/.test(v)) && fichiers.length ? fichiers : [cible]
  }
  const jugerPrettier = (args: string[]): string | undefined => {
    if (!args.some((m) => /^(--write|-w)$/i.test(m))) return undefined
    const cibles: string[] = []
    for (let j = 0; j < args.length; j++) {
      if (valeurDOptionPrettier.test(args[j])) j++
      else if (redirection.test(args[j])) {
        if (redirectionSeule.test(args[j])) j++
      } else if (!args[j].startsWith('-')) cibles.push(args[j])
    }
    const large = (t: string): boolean => /[*?]/.test(t) || !/\.[A-Za-z0-9]+$/.test(t)
    return cibles.flatMap(depliees).some(large) ? motifFormatage : undefined
  }
  /** Un APPEL de npm/pnpm/yarn/npx/prettier (`appel[0]` = le programme) : reformate-t-il tout ? */
  const jugerFormatage = (appel: string[]): string | undefined => {
    const prog = (appel[0].split(/[\\/]/).pop() ?? '')
      .toLowerCase()
      .replace(/\.(exe|cmd|bat|ps1)$/, '')
    const args = appel.slice(1)
    if (prog === 'prettier') return jugerPrettier(args)
    if (prog === 'npx') {
      const i = args.findIndex((m) => !m.startsWith('-'))
      return i >= 0 && /^prettier(@.*)?$/i.test(args[i])
        ? jugerPrettier(args.slice(i + 1))
        : undefined
    }
    if (prog === 'npm' || prog === 'pnpm' || prog === 'yarn') {
      const mots = args.filter((m) => !m.startsWith('-'))
      const script = /^(run|run-script)$/i.test(mots[0] ?? '')
        ? mots[1]
        : prog === 'npm'
          ? undefined
          : mots[0]
      return script === 'format' ? motifFormatage : undefined
    }
    return undefined
  }

  /*
   * SEUL UN APPEL EST REFUSE, jamais une simple MENTION (2026-09-28). L'ancienne lecture
   * coupait la ligne sur `;` `|` `&&` MEME ENTRE GUILLEMETS : `grep -o 'x\|git stash [a-z]' f` y
   * devenait un segment `git stash [a-z]'` et etait refuse, comme `git commit -m "a; git reset
   * --hard"`. Elle laissait pourtant passer de vrais appels : `bash -c "git reset --hard"`,
   * `cmd /c git clean -fd`, `"C:\…\git.exe" reset --hard`, `sudo git stash`.
   * On lit donc la ligne comme un shell : guillemets respectes, sous-commandes `$(…)` et `` `…` ``,
   * code passe a `bash -c` / `cmd /c` / `powershell -Command` / `eval`, prefixes (`sudo`, `env`,
   * `xargs`, `VAR=x`…). DANS LE DOUTE — guillemet non ferme, imbrication trop profonde —
   * l'ancienne lecture s'applique : elle coupe partout, donc elle refuse PLUS, jamais moins.
   * Meme construction que `refusSqlAgent` (src/main/prod/prod-run-guard.ts). Limite : le texte d'un
   * heredoc est lu ligne a ligne comme avant (refus en trop possible, jamais en moins).
   */
  const lectureLarge = (texte: string): string | undefined => {
    for (const brut of texte.split(/;|&&|\|\||\||\r?\n/)) {
      const seg = brut.trim().replace(/^&\s*/, '')
      if (/^(npm|pnpm|yarn|npx|prettier)\b/i.test(seg)) {
        const refus = jugerFormatage(seg.split(/\s+/))
        if (refus) return refus
        continue
      }
      if (!/^git\b/i.test(seg)) continue
      const refus = jugerGit(seg.split(/\s+/))
      if (refus) return refus
    }
    return undefined
  }
  const nomDe = (mot: string): string =>
    (mot.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '')
  const prefixes =
    /^(sudo|exec|env|time|nohup|command|builtin|call|start|start-process|xargs|timeout|nice)$/
  const optionAValeur = /^(-u|-g|-c|-s|-k|-i|--user|--group|--chdir|--signal|--kill-after)$/
  const coquilles = /^(bash|sh|zsh|dash|cmd|powershell|pwsh|eval|iex|invoke-expression)$/
  const analyser = (mots: string[], profondeur: number): string | undefined => {
    let k = 0
    while (k < mots.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(mots[k])) k++
    for (let tour = 0; tour < 8 && k < mots.length; tour++) {
      const nom = nomDe(mots[k])
      if (nom === 'git') return jugerGit(mots.slice(k))
      if (/^(npm|pnpm|yarn|npx|prettier)$/.test(nom)) return jugerFormatage(mots.slice(k))
      if (prefixes.test(nom)) {
        k++
        while (k < mots.length) {
          const m = mots[k].toLowerCase()
          // `sudo -i git …` : `-i` est un drapeau ici, pas une option a valeur. Une option ne mange
          // donc jamais le mot suivant quand c'est git, un shell ou un autre prefixe.
          const suivant = nomDe(mots[k + 1] ?? '')
          const mange = suivant !== 'git' && !coquilles.test(suivant) && !prefixes.test(suivant)
          if (optionAValeur.test(m) && mange) k += 2
          else if (
            m.startsWith('-') ||
            /^\d+[smhd]?$/.test(m) ||
            /^[A-Za-z_][A-Za-z0-9_]*=/.test(m)
          )
            k++
          else break
        }
        continue
      }
      if (coquilles.test(nom)) {
        const reste = mots.slice(k + 1)
        const i = reste.findIndex((m) => /^(-c|-command|\/c|\/k)$/i.test(m))
        const code = (i >= 0 ? reste.slice(i + 1) : reste.filter((m) => !m.startsWith('-'))).join(
          ' '
        )
        return code ? chercher(code, profondeur + 1) : undefined
      }
      return undefined
    }
    return undefined
  }
  /** Accolades DANS un mot (`src/{a,b}.ts`, `${F}`), pas un bloc de commandes `{ …; }`. */
  const accolades = (source: string, i: number, mot: string): boolean =>
    mot.endsWith('$')
      ? /^\{[A-Za-z_]\w*\}(?=[\w./\s;&|)-]|$)/.test(source.slice(i))
      : mot.includes('/') && /^\{[^\s{}$`"';&|()]*,[^\s{}$`"';&|()]*\}/.test(source.slice(i))
  function chercher(source: string, profondeur: number): string | undefined {
    if (profondeur > 4) return lectureLarge(source)
    const commandes: string[][] = [[]]
    const imbriques: string[] = []
    let mot = ''
    let ouvert = false
    let q: string | null = null
    const finMot = (): void => {
      if (ouvert) commandes[commandes.length - 1].push(mot)
      mot = ''
      ouvert = false
    }
    for (let i = 0; i < source.length; i++) {
      const ch = source[i]
      if (q === "'") {
        if (ch === "'") q = null
        else mot += ch
        continue
      }
      if (ch === '$' && source[i + 1] === '(') {
        // Sous-commande `$(…)` : executee, meme entre guillemets doubles.
        let prof = 0
        let fin = -1
        for (let j = i + 1; j < source.length; j++) {
          if (source[j] === '(') prof++
          else if (source[j] === ')' && --prof === 0) {
            fin = j
            break
          }
        }
        if (fin < 0) return lectureLarge(source)
        imbriques.push(source.slice(i + 2, fin))
        i = fin
        ouvert = true
        continue
      }
      if (ch === '`') {
        if (q === '"' && source[i + 1] === '"') {
          mot += '"'
          i++
          continue
        }
        const fin = source.indexOf('`', i + 1)
        if (fin > i) {
          imbriques.push(source.slice(i + 1, fin))
          i = fin
          ouvert = true
          continue
        }
      }
      if (q === '"') {
        if (ch === '"') q = null
        else if (ch === '\\' && source[i + 1] === '"') {
          mot += '"'
          i++
        } else mot += ch
        continue
      }
      if (ch === "'" || ch === '"') {
        q = ch
        ouvert = true
      } else if (ch === ' ' || ch === '\t') finMot()
      else if (ch === '{' && accolades(source, i, mot)) {
        const fin = source.indexOf('}', i)
        mot += source.slice(i, fin + 1)
        i = fin
      } else if ('\r\n;|&(){}'.includes(ch)) {
        finMot()
        commandes.push([])
      } else {
        mot += ch
        ouvert = true
      }
    }
    if (q) return lectureLarge(source)
    finMot()
    for (const code of imbriques) {
      const refus = chercher(code, profondeur + 1)
      if (refus) return refus
    }
    for (const mots of commandes) {
      const refus = analyser(mots, profondeur)
      if (refus) return refus
    }
    return undefined
  }
  return chercher(c, 0)
}

/**
 * INVENTAIRE des gardes portées par le script de hook — ce que la vue Settings › Hooks affiche.
 * Un test vérifie que cette liste et la ligne `const motif = …` du script nomment
 * EXACTEMENT les mêmes fonctions : ajouter une garde sans l'inscrire ici fait échouer le test.
 * `tousOutils` : la garde voit aussi les outils hors terminal/édition (2e entrée du réglage).
 */
export const GARDES_DU_HOOK: readonly { fn: string; label: string; description: string; tousOutils?: true }[] = [
  {
    fn: 'refusBoucle',
    label: 'Détecteur de boucle',
    description: "Refuse le 3e appel d'outil identique d'affilée (même outil, mêmes arguments) dans une même session.",
    tousOutils: true
  },
  {
    fn: 'refusArretHote',
    label: "Arrêt de l'app hôte",
    description: "Refuse l'arrêt d'Electron/node PAR NOM (taskkill /IM, Stop-Process -Name, pkill…) : il tuerait Autowin. Un arrêt par PID reste libre."
  },
  {
    fn: 'refusGitDestructeur',
    label: 'Effacement de travail git',
    description: "Refuse git reset --hard, checkout/restore de tout l'arbre, clean -f et stash : ils détruisent du travail non commité. Refuse aussi le reformatage de tout le dépôt (npm run format, prettier --write .), qui réécrit les fichiers des autres fils."
  },
  {
    fn: 'refusRechercheRecursive',
    label: 'Recherche dans tout le dossier',
    description:
      'Refuse un grep récursif lancé sur toute la racine : il lit aussi les copies de travail des autres fils et dure plusieurs minutes. La voie est git grep, 1 à 2 secondes.'
  },
  {
    fn: 'commandeLongueEnFond',
    label: 'Commande longue au premier plan',
    description:
      "Passe en fond une commande lancée au premier plan avec un délai de plus de 10 min : l'agent attendrait sans rien faire. Il avance sur le reste pendant qu'elle tourne. L'attente finale (attendre-fin.ps1) reste libre."
  },
  {
    fn: 'refusSuiteEntiere',
    label: 'Suite de tests entière',
    description:
      "Refuse à un agent la suite de tests entière, et à un scout le lint de tout le dépôt : plusieurs minutes d'attente à chaque fois. La voie est de viser un fichier, ou de borner la commande à 2 minutes. Une suite demandée par l'utilisateur passe, comme les contrôles de l'app."
  },
  {
    fn: 'refusTacheWindows',
    label: 'Tâche Windows invisible',
    description: "Refuse la création ou la modification d'une tâche du Planificateur Windows (schtasks /create, Register-ScheduledTask…) : elle n'apparaîtrait pas dans le Task Manager d'Autowin. La voie est task_create."
  },
  {
    fn: 'refusEcriturePythonCrlf',
    label: 'Écriture Python en CRLF',
    description: 'Refuse une écriture Python en mode texte qui passerait un fichier du dépôt en fins de ligne CRLF.'
  },
  {
    fn: 'refusReglageProd',
    label: 'Réglages de la protection de prod',
    description: "Refuse toute écriture des fichiers de la protection de prod, par le terminal comme par les outils d'édition."
  },
  {
    fn: 'refusEcritureModAutowin',
    label: 'Mod Autowin du dépôt principal',
    description:
      "Refuse à un agent de run toute écriture dans le mods/autowin chargé par tous les runs, par les outils d'édition comme par le terminal : il travaille dans le mods/autowin de sa copie (plan-387b99e7)."
  },
  {
    fn: 'refusSqlAgent',
    label: 'Client SQL vers la prod',
    description: 'Refuse un client SQL lancé par un agent, sauf vers une base déclarée non-prod.'
  },
  {
    fn: 'refusAvantBilanGrow',
    label: 'Grow avant le travail',
    description:
      "Refuse la première modification d'une demande d'action tant que l'agent n'a pas rendu son balayage grow (outil grow_bilan). Lectures et recherches restent libres.",
    tousOutils: true
  },
  {
    fn: 'refusFichierReserve',
    label: 'Fichier réservé par un autre fil',
    description:
      "Refuse l'édition d'un fichier qu'un autre fil a modifié depuis moins de 30 min et pas encore commité, en nommant ce fil (conv-1083)."
  },
  {
    fn: 'refusCommitDeFichierReserve',
    label: "Commit qui emporte le travail d'un autre fil",
    description:
      'Refuse un git commit qui emporterait un fichier réservé par un autre fil (commit -a, git add -A, fichier nommé ou déjà indexé), en nommant ce fil (conv-1083).'
  },
  {
    fn: 'refusPauseDeReservation',
    label: 'Pause pour attendre un fichier réservé',
    description:
      "Refuse un sleep ou une boucle lancés pour attendre un fichier réservé par un autre fil, et donne la commande qui rend la main dès que le fichier est libre. Les autres pauses restent libres."
  }
]

/**
 * Corps du script de hook PreToolUse (Bash) du CLI. Refus = JSON `permissionDecision: deny` sur
 * stdout (https://code.claude.com/docs/en/hooks). Mesure 2026-09-13 : avec exit 2 + stderr, l'appel
 * etait bien bloque mais l'agent recevait un resultat VIDE, sans le motif ni la voie a suivre.
 *
 * Porte aussi, depuis le 2026-10-01, l'écriture Python en mode texte qui passe un fichier en CRLF
 * (`refusEcriturePythonCrlf`, garde-python-crlf.ts : 47 fichiers du dépôt réécrits ainsi).
 *
 * NE PORTE PLUS QUE L'EFFACEMENT DE TRAVAIL. Le refus des lancements graphiques au
 * premier plan a ete RETIRE le 2026-09-17 sur demande explicite de l'utilisateur : il
 * bloquait l'ouverture d'un simple fichier sur son propre ecran, qu'il demandait nommement, et
 * aucun chemin de contournement ne restait. Le bureau cache (`scripts/hdesk-lancer.ps1`) reste la
 * VOIE PAR DEFAUT, portee par la consigne en prose du prompt de pilotage — plus par un blocage.
 */
export function scriptHookGardes(
  // Garde des réglages de la protection de prod (`refusReglageProd`, src/main/prod/prod-run-guard.ts),
  // passée par l'appelant : shared/ n'importe pas main/. Fonction autoportée, sérialisée telle quelle.
  refusReglageProd: (texte: string) => string | undefined,
  // Garde SQL des agents (`refusSqlAgent`, même module) et bases déclarées non-prod : sans elles,
  // aucun client SQL n'est bloqué (compatibilité des appelants qui ne portent pas la prod).
  refusSqlAgent?: (texte: string, basesNonProd: readonly string[]) => string | undefined,
  basesNonProd: readonly string[] = [],
  // Dossier du mod Autowin CHARGÉ par les runs (`dossierModsAutowin`, providers/claude.ts) : un agent
  // de run n'y écrit pas (garde-mod-autowin.ts). Absent → garde muette.
  dossierModProtege?: string,
  // fix-ok: fonctionnalité neuve, pas un correctif : 4 édits = import, paramètre, sérialisation, appel ; banc rappels-outils.test.ts rouge avant (module absent).
  // RAPPELS AU BON MOMENT (shared/rappels-outils.ts) : chemin complet de
  // `mods/autowin/rappels-outils.json`, relu à chaque appel d'outil. Absent → aucun rappel.
  fichierRappels?: string,
  // conv-2195 : le fichier de déclaration de la prod (`prod-autorite.json`) et sa lecture
  // (`basesNonProdDuTexte`, prod-run-guard.ts). Fournis → la liste non-prod est RELUE à chaque appel
  // SQL : une base déclarée pendant le tour s'ouvre tout de suite (fichier illisible → aucune).
  // Absents → la liste figée `basesNonProd` (appelants qui ne portent pas la prod).
  fichierAutoriteProd?: string,
  basesNonProdDuTexte?: (texte: string) => string[]
): string {
  // Le découpage des heredocs est PASSÉ aux fonctions qui en ont besoin, jamais appelé par nom :
  // vitest et les bundlers réécrivent un appel importé (voir src/shared/heredocs.ts).
  return `const decouperHeredocs = ${decouperHeredocs.toString()};
const sansHeredocsDeDonnees = ${sansHeredocsDeDonnees.toString()};
const sansTexteDeTest = ${sansTexteDeTest.toString()};
const commandeDansLeTmpDuFil = ${commandeDansLeTmpDuFil.toString()};
const refusGitDestructeur = ${refusGitDestructeur.toString()};
const refusRechercheRecursive = ${refusRechercheRecursive.toString()};
const commandeLongueEnFond = ${commandeLongueEnFond.toString()};
const refusEcriturePythonCrlf = ${refusEcriturePythonCrlf.toString()};
const refusArretHote = ${refusArretHote.toString()};
const refusBoucle = ${refusBoucle.toString()};
const refusTacheWindows = ${refusTacheWindows.toString()};
const refusSuiteEntiere = ${refusSuiteEntiere.toString()};
const suiteDemandeeParLUtilisateur = ${suiteDemandeeParLUtilisateur.toString()};
const refusReglageProd = ${refusReglageProd.toString()};
const refusSqlAgent = ${refusSqlAgent ? refusSqlAgent.toString() : '() => undefined'};
const basesNonProd = ${JSON.stringify(basesNonProd)};
const fichierAutoriteProd = ${JSON.stringify(fichierAutoriteProd ?? '')};
const basesNonProdDuTexte = ${basesNonProdDuTexte ? basesNonProdDuTexte.toString() : 'undefined'};
const basesNonProdCourantes = () => {
  if (!fichierAutoriteProd || !basesNonProdDuTexte) return basesNonProd;
  try {
    return basesNonProdDuTexte(process.getBuiltinModule('node:fs').readFileSync(fichierAutoriteProd, 'utf8'));
  } catch { return []; }
};
// fix-ok: 4 édits = construction du branchement (import, paramètre, sérialisation, appel) ; rouge mesuré avant : garde-mod-autowin.hook.test.ts 4/5 en échec, le script ne refusait aucune écriture sous mods/autowin.
const refusEcritureModAutowin = ${refusEcritureModAutowin.toString()};
const dossierModProtege = ${JSON.stringify(dossierModProtege ?? '')};
const rappelsDeLAppel = ${rappelsDeLAppel.toString()};
const fichierRappels = ${JSON.stringify(fichierRappels ?? '')};
const bornesRappels = ${JSON.stringify(BORNES_RAPPELS)};
const gesteDeTravail = ${gesteDeTravail.toString()};
const nomDuFichierGrow = ${nomDuFichierGrow.toString()};
const reserverOuRefuser = ${reserverOuRefuser.toString()};
const verrouillerReservations = ${verrouillerReservations.toString()};
const refusCommitReserve = ${refusCommitReserve.toString()};
const noterRefusReservation = ${noterRefusReservation.toString()};
const refusSommeilReservation = ${refusSommeilReservation.toString()};
const gesteAttente = ${gesteAttente.toString()};
const sourceAttente = ${JSON.stringify(scriptAttente())};
const lignesDuJournal = ${lignesDuJournal.toString()};
const livrerMessagesEnAttente = ${livrerMessagesEnAttente.toString()};
const livrerOrientationsEnAttente = ${livrerOrientationsEnAttente.toString()};
// Réservation des fichiers entre fils (conv-1083, shared/reservation-fichiers.ts). Le fil qui écrit
// est posé par Autowin dans reservation.json, à côté de ce script ; sans lui, rien n'est réservé.
const OUTILS_D_EDITION = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const confReservation = () => {
  const fs = process.getBuiltinModule('node:fs');
  const path = process.getBuiltinModule('node:path');
  let conf;
  try {
    conf = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[1]), 'reservation.json'), 'utf8'));
  } catch { return undefined; }
  return conf && typeof conf.fil === 'string' && conf.fil && typeof conf.registre === 'string' ? conf : undefined;
};
const ioReservation = (correctif, appel) => {
  const fs = process.getBuiltinModule('node:fs');
  const path = process.getBuiltinModule('node:path');
  const cp = process.getBuiltinModule('node:child_process');
  const git = (dossier, args) => cp.spawnSync('git', args, { cwd: dossier, encoding: 'utf8', timeout: 5000, windowsHide: true });
  return {
    correctif,
    appel,
    lancement: path.dirname(process.argv[1]),
    actif: fs.existsSync,
    verrouiller: verrouillerReservations,
    lire: (p) => {
      try { return fs.readFileSync(p, 'utf8'); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
    ecrire: (p, t) => {
      const tmp = p + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, t);
      try { fs.renameSync(tmp, p); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
    },
    estPropre: (c) => {
      const r = git(path.dirname(c), ['status', '--porcelain', '--', c]);
      return r.status === 0 ? !String(r.stdout || '').trim() : undefined;
    },
    estIndexe: (c) => {
      const r = git(path.dirname(c), ['diff', '--cached', '--name-only', '--', c]);
      return r.status === 0 ? !!String(r.stdout || '').trim() : undefined;
    },
    racineDepot: (d) => {
      const r = git(d, ['rev-parse', '--show-toplevel']);
      const s = r.status === 0 ? String(r.stdout || '').trim() : '';
      return s || undefined;
    }
  };
};
const refusFichierReserve = (j, chemin, fichiers, etape) => {
  if (!fichiers && (!chemin || !OUTILS_D_EDITION.test(String(j.tool_name || '')))) return undefined;
  const conf = confReservation();
  if (!conf) return undefined;
  const path = process.getBuiltinModule('node:path');
  const windows = process.platform === 'win32';
  // Le fichier refusé, retenu pour le rang d'attente : c'est celui dont le refus donne le geste.
  let refuse;
  const geste = (c) => { refuse = c; return gesteAttente(conf.registre, sourceAttente, conf.fil, c); };
  const motif = reserverOuRefuser(ioReservation(etape, j.tool_use_id), { ...conf, geste }, fichiers || path.resolve(chemin), Date.now(), windows);
  if (motif && refuse) noterRefusReservation(ioReservation(), conf, refuse, Date.now(), windows);
  return motif;
};
// Une pause lancée pour attendre une réservation part avec la commande d'attente à la place.
const refusPauseDeReservation = (j, shell) => {
  if (!/sleep/i.test(shell)) return undefined;
  try {
    const conf = confReservation();
    if (!conf) return undefined;
    const description = String((j.tool_input && j.tool_input.description) || '');
    return refusSommeilReservation(ioReservation(), conf, { commande: shell, description }, Date.now(), (c) => gesteAttente(conf.registre, sourceAttente, conf.fil, c));
  } catch { return undefined; }
};
// Le COMMIT d'un agent consulte le même registre (objection du contrôle final, conv-1083) : refus
// d'un commit qui emporterait le travail non commité d'un autre fil.
const refusCommitDeFichierReserve = (j, shell) => {
  if (!/\\bcommit\\b/.test(shell)) return undefined;
  try {
    const conf = confReservation();
    if (!conf) return undefined;
    return refusCommitReserve(ioReservation(), conf, shell, String(j.cwd || process.cwd()), Date.now(), process.platform === 'win32');
  } catch { return undefined; }
};
// MESSAGES D'AUTRES FILS, LIVRÉS EN PLEIN TOUR (conv-1139, shared/messages-entre-fils.ts). Le
// journal vit à côté du registre des réservations. Banc réel du 2026-10-24 (CLI 2.1.309, -p) :
// l'agent recopie le code glissé par additionalContext. Toute panne = aucun message, jamais un refus.
// Un agent d'étape de run (son fil vient de AUTOWIN_CONVERSATION_ID) n'a pas les outils de l'app pour
// répondre : il reçoit une COPIE, sans marque « livré », pour que le message reste dû au fil. Avant le
// 2026-10-30 il ne recevait rien : conv-1333 a écrit « dis-le-moi avant d'écrire » à conv-1332 pendant
// son kaizen (msg-0e75e0e8, 17:43), le kaizen a écrit 7 min plus tard dans le fichier en cause, qui est
// resté refusé à conv-1333 jusqu'à 18:21. Ce qu'une étape a lu se note à côté du script, par session.
const messagesEnAttente = (j) => {
  try {
    const conf = confReservation();
    if (!conf) return undefined;
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    const io = {
      lire: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return ''; throw e; } },
      ajouter: (p, ligne) => fs.appendFileSync(p, ligne + '\\n', 'utf8')
    };
    const journal = path.join(path.dirname(conf.registre), ${JSON.stringify(NOM_JOURNAL_MESSAGES_FILS)});
    if (process.env.AUTOWIN_CONVERSATION_ID === conf.fil) {
      const sid = String(j.session_id || '').replace(/[^A-Za-z0-9_-]/g, '');
      if (!sid) return undefined;
      const p = path.join(path.dirname(process.argv[1]), 'messages-lus-' + sid + '.json');
      let lus = [];
      try { const v = JSON.parse(fs.readFileSync(p, 'utf8')); if (Array.isArray(v)) lus = v; } catch {}
      const copie = livrerMessagesEnAttente(io, { fil: conf.fil, journal }, Date.now(), 'controle', lignesDuJournal, ${MESSAGES_PAR_LIVRAISON}, lus);
      if (copie) fs.writeFileSync(p, JSON.stringify(lus.concat(copie.ids)));
      return copie ? copie.texte : undefined;
    }
    const r = livrerMessagesEnAttente(io, { fil: conf.fil, journal }, Date.now(), 'controle', lignesDuJournal, ${MESSAGES_PAR_LIVRAISON});
    return r ? r.texte : undefined;
  } catch { return undefined; }
};
// ORIENTATIONS DE L'UTILISATEUR, REMISES EN PLEIN APPEL (conv-1241, shared/orientations-en-cours.ts).
// conv-1240 (tour 2e218711, saisie ts 1793225455947) : l'orientation tapée 3 s après les étapes a
// attendu tout le premier appel (16 min, 22:10:38 → 22:27:00) et n'a été lue qu'au second (22:27:07) —
// la boucle pilote ne la relit qu'entre deux appels.
// Même chemin que les messages entre fils ; seules celles déposées depuis le début de CET appel
// (« depuis », posé par Autowin dans reservation.json) partent. Toute panne = rien, jamais un refus.
// Lues UNE fois par outil : la remise les solde, une seconde lecture ne rendrait plus rien.
let orientationsLues = null;
const lireOrientations = () => {
  if (orientationsLues === null) orientationsLues = orientationsDuJournal() || false;
  return orientationsLues || undefined;
};
const orientationsEnAttente = () => {
  const r = lireOrientations();
  return r && !r.coupe ? r.texte : undefined;
};
const orientationsDuJournal = () => {
  try {
    const conf = confReservation();
    if (!conf || process.env.AUTOWIN_CONVERSATION_ID === conf.fil || typeof conf.depuis !== 'number') return undefined;
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    const io = {
      lire: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return ''; throw e; } },
      ajouter: (p, ligne) => fs.appendFileSync(p, ligne + '\\n', 'utf8')
    };
    const journal = path.join(path.dirname(conf.registre), ${JSON.stringify(NOM_JOURNAL_ORIENTATIONS)});
    return livrerOrientationsEnAttente(io, { fil: conf.fil, journal, depuis: conf.depuis }, Date.now(), lignesDuJournal);
  } catch { return undefined; }
};
// RAPPELS AU BON MOMENT (shared/rappels-outils.ts) : le texte d'une règle d'AGENTS.md que rien ne
// bloque part avec l'appel qui l'enfreint. Les règles déjà données sont notées PAR SESSION quand le
// fil est connu : la transcription de la session les porte déjà et le reprise (resume) la relit, donc un
// nouvel appel du CLI ne doit pas les redonner (mesure du 2026-11-10 : 4 sessions sur 49). Sans fil,
// la note reste à côté du script, par appel. État illisible ou impossible à écrire : le rappel part
// quand même — mieux vaut une répétition qu'un silence.
// Toute panne = aucun rappel, jamais un refus ni une exception.
const etatDesRappels = (j, fs, path) => {
  const sid = String((j && j.session_id) || '').replace(/[^A-Za-z0-9_-]/g, '');
  const conf = confReservation();
  if (sid && conf) {
    const dossier = path.join(path.dirname(conf.registre), 'rappels-donnes');
    try { fs.mkdirSync(dossier, { recursive: true }); } catch {}
    return path.join(dossier, sid + '.json');
  }
  return path.join(path.dirname(process.argv[1]), 'rappels-donnes.json');
};
const rappelsAuBonMoment = (j, shell) => {
  try {
    if (!fichierRappels) return undefined;
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    let brut;
    try { brut = fs.readFileSync(fichierRappels, 'utf8'); } catch { return undefined; }
    const etat = etatDesRappels(j, fs, path);
    let deja = [];
    try { const v = JSON.parse(fs.readFileSync(etat, 'utf8')); if (Array.isArray(v)) deja = v.filter((x) => typeof x === 'string'); } catch {}
    const t = j && j.tool_input && typeof j.tool_input === 'object' ? j.tool_input : {};
    const r = rappelsDeLAppel(brut, String((j && j.tool_name) || ''), [shell, t.file_path, t.notebook_path, t.path, t.pattern, t.url], deja, bornesRappels);
    if (!r) return undefined;
    try { fs.writeFileSync(etat, JSON.stringify(deja.concat(r.ids))); } catch {}
    return r.texte;
  } catch { return undefined; }
};
// LA COPIE DU FIL S'OUVRE À SA PREMIÈRE ÉCRITURE DANS LE CODE (shared/copie-a-la-demande.ts).
// Autowin pose copie-a-la-demande.json à côté de ce script quand le tour part sans copie dans le
// dépôt partagé. Toute panne = rien, l'appel passe comme avant les copies.
const cibleDEcritureDansLeDepot = ${cibleDEcritureDansLeDepot.toString()};
const copieAvantLEcriture = ${copieAvantLEcriture.toString()};
const copieAvantLEcritureSurDisque = ${copieAvantLEcritureSurDisque.toString()};
const ecritureRedirigee = ${ecritureRedirigee.toString()};
const confDeLaCopie = () => {
  const fs = process.getBuiltinModule('node:fs');
  const path = process.getBuiltinModule('node:path');
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[1]), ${JSON.stringify(NOM_CONF_COPIE_A_LA_DEMANDE)}), 'utf8')); } catch { return undefined; }
};
const copieALaDemande = (j, chemin, shell) => {
  try {
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    const cp = process.getBuiltinModule('node:child_process');
    const conf = confDeLaCopie();
    if (!conf) return undefined;
    return copieAvantLEcritureSurDisque(
      [{ outil: String(j.tool_name || ''), chemin, shell, cwd: String(j.cwd || process.cwd()) }],
      { attenteMs: ${ATTENTE_COPIE_MS}, ...conf },
      { fs, path, cp, decoupeHeredocs: decouperHeredocs },
      cibleDEcritureDansLeDepot,
      copieAvantLEcriture
    );
  } catch { return undefined; }
};
// LA SUITE ENTIÈRE DEMANDÉE PAR L'UTILISATEUR (shared/garde-suite-entiere-scout.ts) : lue dans son dernier
// message de ce fil. Journal ou fil absent = pas de demande connue.
const suiteDemandee = () => {
  try {
    const conf = confReservation();
    if (!conf) return false;
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    return suiteDemandeeParLUtilisateur(fs.readFileSync(path.join(path.dirname(conf.registre), 'saisies-utilisateur.jsonl'), 'utf8'), conf.fil);
  } catch { return false; }
};
// GROW D'ABORD (shared/garde-grow-avant-travail.ts) : tant que l'app attend le balayage de ce fil, son
// agent de chat ne modifie rien. Une étape de run porte le fil dans AUTOWIN_CONVERSATION_ID et n'a pas
// l'outil grow_bilan : jamais bloquée. Toute panne = l'appel passe.
const refusAvantBilanGrow = (j, shell) => {
  try {
    const conf = confReservation();
    if (!conf || process.env.AUTOWIN_CONVERSATION_ID === conf.fil) return undefined;
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    const cp = process.getBuiltinModule('node:child_process');
    if (!fs.existsSync(path.join(path.dirname(conf.registre), ${JSON.stringify(NOM_DOSSIER_GROW)}, nomDuFichierGrow(conf.fil)))) return undefined;
    const ecritDansLeCode = () => {
      // Nom réel : git rend le chemin long, un cwd en nom court Windows (8.3) n'y serait pas retrouvé.
      const cwd = fs.realpathSync.native(String(j.cwd || process.cwd()));
      const git = (args) => cp.spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 5000, windowsHide: true });
      const depot = String(git(['rev-parse', '--show-toplevel']).stdout || '').trim();
      if (!depot) return false;
      return cibleDEcritureDansLeDepot({ outil: String(j.tool_name || ''), chemin: '', shell, cwd }, path.resolve(depot), {
        path,
        windows: process.platform === 'win32',
        estIgnore: (c) => { const r = git(['check-ignore', '-q', '--', c]); return r.status === 0 ? true : r.status === 1 ? false : undefined; },
        decoupeHeredocs: decouperHeredocs,
        existe: fs.existsSync
      }) !== undefined;
    };
    return gesteDeTravail(String(j.tool_name || ''), j.tool_input || {}, ecritDansLeCode) ? ${JSON.stringify(MOTIF_BILAN_GROW)} : undefined;
  } catch { return undefined; }
};
// LE /tmp DU FIL (shared/tmp-du-fil.ts). Le dossier est créé ici, avant la commande. Toute panne, ou un
// appel sans fil connu = la commande part telle quelle.
const dansLeTmpDuFil = (j) => {
  try {
    const t = j.tool_input || {};
    if (!/^(?:Bash|Monitor)$/.test(String(j.tool_name || '')) || typeof t.command !== 'string' || !t.command.includes('/tmp')) return undefined;
    const fil = String(process.env.AUTOWIN_CONVERSATION_ID || process.env.AUTOWIN_FIL_DU_CHAT || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!fil) return undefined;
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    const windows = process.platform === 'win32';
    const partage = windows ? process.getBuiltinModule('node:os').tmpdir() : '/tmp';
    const dossier = 'tmp-fil-' + fil;
    const ailleurs = (nom) => {
      try { return !fs.existsSync(path.join(partage, dossier, nom)) && fs.statSync(path.join(partage, nom)).isDirectory(); } catch { return false; }
    };
    const command = commandeDansLeTmpDuFil(t.command, dossier, decouperHeredocs, ailleurs);
    if (command === t.command) return undefined;
    const neuf = fs.mkdirSync(path.join(partage, dossier), { recursive: true }) !== undefined;
    // Sous Windows, Python et Node lisent /tmp comme un dossier à la racine du disque.
    const racine = path.resolve(String(j.cwd || process.cwd()), '/tmp');
    if (windows && fs.existsSync(racine)) fs.mkdirSync(path.join(racine, dossier), { recursive: true });
    return { entree: { ...t, command }, avis: neuf ? ${JSON.stringify(AVIS_TMP_DU_FIL)}.replace('DOSSIER', dossier) : undefined };
  } catch { return undefined; }
};
// fix-ok: en lecture seule le script d'écriture peut manquer. Le refus reste disponible dans la garde commune.
export function sortieDuRefus(motif) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: motif } };
}
// Un correctif Codex est UN appel. Juger toutes ses cibles avant de solder le moindre message.
export function controlerAppel(j, fichiers, confirme) {
  // Les contrôles avant écriture tournent ensemble. Seule la confirmation prouve qu'aucun n'a refusé.
  // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/engine/dispatcher.rs#L159-L201
  if (fichiers && j.hook_event_name === 'PostToolUse') {
    const motif = refusFichierReserve(j, fichiers[0], fichiers, confirme ? 'confirmation' : 'annulation');
    if (motif) return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: motif } };
    return;
  }
  // AU RETOUR D'UNE COMMANDE : ce qui est arrivé pendant qu'elle tournait est lu avant la suivante. Remis au
  // seul lancement, l'ordre « arrête ces simulations » partait AVEC la simulation suivante et n'était lu
  // qu'à sa fin (conv-565, 29/12/2026 : 17 puis 36 min). La commande a déjà tourné : aucun refus ici.
  if (!fichiers && (j.hook_event_name === 'PostToolUse' || j.hook_event_name === 'PostToolUseFailure')) {
    // Le prochain outil coupera l'appel : les messages attendent l'appel relancé.
    if ((lireOrientations() || {}).coupe) return;
    const arrives = [orientationsEnAttente(), messagesEnAttente(j)].filter(Boolean).join('\\n\\n');
    if (arrives) return { hookSpecificOutput: { hookEventName: j.hook_event_name, additionalContext: arrives } };
    return;
  }
  const t = j.tool_input || {};
  const cmd = fichiers ? '' : t.command || '';
  const chemins = fichiers || [t.file_path || t.notebook_path || ''];
  // Le corps d'un heredoc de simple texte n'est pas du shell (rejeu du 2026-10-01, heredocs.ts).
  const shell = sansHeredocsDeDonnees(cmd, decouperHeredocs);
  // Détecteur de boucle (conv-58) : historique PAR SESSION, à côté du script (dossier temporaire du
  // run, nettoyé avec lui). Sans session_id, aucun état : le garde se tait.
  let motifBoucle;
  try {
    const sid = String(j.session_id || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (sid) {
      // Script .mjs : pas de require ; getBuiltinModule existe depuis Node 20.16.
      const fs = process.getBuiltinModule('node:fs');
      const path = process.getBuiltinModule('node:path');
      const p = path.join(path.dirname(process.argv[1]), 'boucle-' + sid + '.json');
      let h = [];
      try { h = JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
      const cle = String(j.tool_name || '') + ' ' + JSON.stringify(j.tool_input || {});
      // La commande d'attente se relance à l'identique tant que le fichier est tenu : son refus le demande.
      if (!/\\.attendre\\.mjs"? /.test(cmd)) motifBoucle = refusBoucle(h, cle);
      fs.writeFileSync(p, JSON.stringify(h.concat([cle]).slice(-20)));
    }
  } catch {}
  const cible = chemin => fichiers ? { ...j, tool_name: 'Edit', tool_input: { file_path: chemin } } : j;
  const motifDuChemin = chemin => refusReglageProd(chemin) || refusEcritureModAutowin({ outil: String(cible(chemin).tool_name || ''), chemin, shell, cwd: String(j.cwd || process.cwd()), estUnRun: !!process.env.AUTOWIN_HDESK_ID }, dossierModProtege);
  let motif = motifBoucle || refusArretHote(shell) || refusGitDestructeur(shell) || refusTacheWindows(shell) || refusEcriturePythonCrlf(cmd, decouperHeredocs) || refusReglageProd(shell) || refusSuiteEntiere(shell, process.env.AUTOWIN_PHASE, suiteDemandee);
  for (const chemin of chemins) {
    motif ||= motifDuChemin(chemin);
    if (motif) break;
  }
  // Un client nommé dans le texte d'un test écrit par la commande n'est pas un appel (heredocs-de-test.ts).
  const shellSql = sansTexteDeTest(shell, decouperHeredocs);
  motif ||= refusSqlAgent(shellSql, []) && refusSqlAgent(shellSql, basesNonProdCourantes());
  motif ||= refusRechercheRecursive(shell, String(j.cwd || process.cwd()), dossier => {
    const { existsSync } = process.getBuiltinModule('node:fs');
    return existsSync(dossier + '/.autowin-tmp') || existsSync(dossier + '/.autowin-data');
  });
  // Avant la copie du fil : un geste refusé ici n'a pas à en ouvrir une.
  motif ||= refusAvantBilanGrow(cible(chemins[0]), shell);
  let versLaCopie, alerte;
  if (!motif) {
    for (const chemin of chemins) {
      motif = copieALaDemande(cible(chemin), chemin, shell);
      if (motif) break;
    }
    // Un correctif Codex vise plusieurs fichiers d'un coup : il se refait dans la copie.
    versLaCopie = motif && !fichiers
      ? ecritureRedirigee({ outil: String(j.tool_name || ''), chemin: chemins[0], cwd: String(j.cwd || process.cwd()) }, confDeLaCopie() || {}, { fs: process.getBuiltinModule('node:fs'), path: process.getBuiltinModule('node:path') })
      : undefined;
    // La suite juge l'écriture LÀ OÙ ELLE VA, comme si l'agent l'avait retapée dans la copie.
    if (versLaCopie && !motifDuChemin(versLaCopie.chemin)) {
      // Les fichiers changés sans auteur sûr pendant le tour (« ⚠️ … ») se disent aussi sans refus.
      alerte = motif.includes('⚠️') ? ' ' + motif.slice(motif.indexOf('⚠️')) : '';
      motif = undefined;
      chemins[0] = versLaCopie.chemin;
      j = { ...j, tool_input: { ...t, file_path: versLaCopie.chemin } };
    } else versLaCopie = undefined;
  }
  if (!fichiers) motif ||= refusFichierReserve(j, chemins[0]);
  motif ||= refusCommitDeFichierReserve(j, shell);
  motif ||= refusPauseDeReservation(j, shell);
  if (motif) return sortieDuRefus(motif);
  // UNE ORIENTATION DEMANDE LA COUPE (« ultrathink » tapé pendant le tour) : le niveau de réflexion du
  // CLI se fixe à son lancement, donc l'appel s'arrête ici et Autowin le relance plus haut avec
  // l'orientation, restée dans sa file. Mesuré sur le CLI 2.1.321 : l'outil en cours finit, puis
  // l'appel se clôt sans erreur (terminal_reason « hook_stopped »), session reprenable. Avant les
  // messages entre fils : ils resteraient notés remis sans avoir été lus.
  const coupe = lireOrientations();
  if (coupe && coupe.coupe) {
    return { continue: false, stopReason: 'Autowin relance cet appel avec le message de l’utilisateur, à un niveau de réflexion plus haut.' };
  }
  if (fichiers) {
    const refus = refusFichierReserve(j, chemins[0], fichiers, 'verification');
    if (refus) return sortieDuRefus(refus);
  }
  // Pas de refus : les orientations de l'utilisateur PUIS les messages en attente partent avec cet
  // appel d'outil (un refus les laisse pour le suivant), et les rappels à la suite (conv-1457).
  const avis = versLaCopie && '📂 Ce fil travaille dans sa copie ' + versLaCopie.copie + ', pas dans le dossier partagé. Autowin y a envoyé cette écriture : le fichier est ' + versLaCopie.chemin + '. C’est voulu, ne la refais pas. Jusqu’à la fin du tour, lis et écris sous ' + versLaCopie.copie + ' (et \`cd "' + versLaCopie.copie + '"\` pour le terminal) : c’est ce qui entre dans le dépôt à la fin du tour.' + alerte;
  const enFond = fichiers ? undefined : commandeLongueEnFond(String(j.tool_name || ''), j.tool_input);
  // En dernier : les gardes ont jugé la commande telle que l'agent l'a écrite.
  const isole = fichiers ? undefined : dansLeTmpDuFil(enFond ? { ...j, tool_input: enFond } : j);
  const entree = (isole && isole.entree) || enFond || (versLaCopie ? j.tool_input : undefined);
  const recus = [avis, isole && isole.avis, enFond && ${JSON.stringify(AVIS_COMMANDE_EN_FOND)}, orientationsEnAttente(), messagesEnAttente(j), ...chemins.map(chemin => rappelsAuBonMoment(cible(chemin), shell))].filter(Boolean).join('\\n\\n');
  // Sans décision : la redirection ne donne aucune autorisation, et le refus d'une autre garde l'emporte.
  // https://code.claude.com/docs/en/hooks.md#pretooluse-decision-control
  if (recus || entree) return { hookSpecificOutput: { hookEventName: 'PreToolUse', ...(entree ? { updatedInput: entree } : {}), ...(recus ? { additionalContext: recus } : {}) } };
}
// fix-ok: node résout les liens de import.meta.url, pas ceux de argv[1]. Un dossier temporaire atteint
// par un lien laissait passer « git reset --hard » sans un mot. Comparer les deux chemins réels.
if (import.meta.url === process.getBuiltinModule('node:url').pathToFileURL(process.getBuiltinModule('node:fs').realpathSync(process.argv[1])).href) {
  let entree;
  try { entree = JSON.parse(process.getBuiltinModule('node:fs').readFileSync(0, 'utf8')); } catch { entree = {}; }
  const sortie = controlerAppel(entree || {});
  if (sortie) process.stdout.write(JSON.stringify(sortie));
}
`
}
