/**
 * RÈGLES PURES DES MODS D'AUTOWIN — aucune dépendance au CLI, testables seules.
 *
 * Quatre usages, les trois premiers choisis dans conv-58 (« fais le 1 2 3 ») :
 *  1. une app graphique lancée par un run est REDIRIGÉE vers son bureau caché au lieu de s'ouvrir
 *     sur l'écran de l'utilisateur ;
 *  2. le compte à rebours `<total_tokens>… tokens left</total_tokens>` que Claude Code glisse à
 *     chaque requête est retiré : il contredit la règle de l'utilisateur « pas de budget, on récupère
 *     le nécessaire » (src/main/orchestration/orchestrator.ts, src/main/brain/brain-protocol.ts) ;
 *  3. la règle du bureau caché est écrite DANS la description de l'outil shell, là où elle sert ;
 *     la même description y perd sa promesse fausse sur les tâches de fond (conv-1602) ;
 *  4. une commande Bash n'attend jamais une saisie que personne ne fera.
 *
 * Pourquoi rediriger et pas refuser : le refus déterministe a été RETIRÉ le 2026-09-17 à la demande
 * de l'utilisateur (conv-631, src/shared/garde-git-destructeur.ts) parce qu'il ne laissait aucune
 * issue. D'où trois portes de sortie ici : hors d'un run (pas d'identifiant de bureau) rien ne
 * change ; la marque `# ecran-utilisateur` laisse passer une ouverture voulue sur l'écran réel ; et
 * une commande déjà passée par le lanceur n'est jamais touchée.
 *
 * La détection reprend celle de l'ancien garde (git show 03c78e56:src/shared/garde-lancement-graphique.ts).
 */

/** Marque qui laisse partir une ouverture VOULUE sur l'écran de l'utilisateur. */
export const MARQUE_ECRAN_UTILISATEUR = '# ecran-utilisateur'

const GRAPHIQUES =
  /^(robloxstudio\w*|robloxplayer\w*|notepad|mspaint|calc|charmap|wordpad|winword|excel|powerpnt|outlook|msedge|chrome|firefox|brave|code|devenv|unity|unityhub|blender|godot\w*|obs64|spotify|teams|ms-teams)(\.exe)?$/i

/** Le corps d'un heredoc est du texte, pas des commandes (faux positif conv-597). */
function sansHeredocs(commande) {
  return commande.replace(
    /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[\s\S]*?^\s*\2\s*$/gm,
    '<<HEREDOC'
  )
}

/** Lit un jeton en tête : "…", '…' ou un mot. Rend [valeur, reste]. */
function jeton(texte) {
  const m = texte.match(/^\s*(?:"([^"]*)"|'([^']*)'|(\S+))/)
  if (!m) return ['', '']
  return [m[1] ?? m[2] ?? m[3] ?? '', texte.slice(m[0].length)]
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Base64 de l'UTF-16LE (format de -EncodedCommand), sans Buffer : le module d'un mod n'est pas forcément Node. */
function base64Utf16le(texte) {
  const o = []
  for (let i = 0; i < texte.length; i++) {
    const c = texte.charCodeAt(i)
    o.push(c & 0xff, c >> 8)
  }
  let r = ''
  for (let i = 0; i < o.length; i += 3) {
    const n = (o[i] << 16) | ((o[i + 1] ?? 0) << 8) | (o[i + 2] ?? 0)
    r += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63]
    r += i + 1 < o.length ? ALPHABET[(n >> 6) & 63] : '='
    r += i + 2 < o.length ? ALPHABET[n & 63] : '='
  }
  return r
}

function depuisBase64Utf16le(b64) {
  const o = []
  const propre = b64.replace(/=+$/, '')
  for (let i = 0; i < propre.length; i += 4) {
    const n = [0, 1, 2, 3].reduce(
      (acc, k) => (acc << 6) | Math.max(0, ALPHABET.indexOf(propre[i + k] ?? 'A')),
      0
    )
    o.push((n >> 16) & 255, (n >> 8) & 255, n & 255)
  }
  const octets = o.slice(0, Math.floor((propre.length * 6) / 8))
  let r = ''
  for (let i = 0; i + 1 < octets.length; i += 2)
    r += String.fromCharCode(octets[i] | (octets[i + 1] << 8))
  return r
}

/** Littéral PowerShell entre apostrophes. */
function litteralPs(v) {
  return "'" + String(v).split("'").join("''") + "'"
}

/**
 * Lit UN morceau de commande. Rend :
 *  - `{ exe, args }` pour un lancement redirigeable ;
 *  - `{ refus }` pour un lancement qui ouvre une fenêtre sans programme à rediriger ;
 *  - `undefined` sinon.
 */
function lireLancement(segment) {
  let seg = segment.trim().replace(/^&\s*/, '')
  const affectation = /^[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|\S*)\s*/
  while (affectation.test(seg)) seg = seg.replace(affectation, '')
  if (!seg) return undefined

  if (/^(start-process|saps)\b/i.test(seg)) {
    if (/-windowstyle\s+hidden|-nonewwindow/i.test(seg)) return undefined
    let reste = seg.replace(/^(start-process|saps)\b/i, '').replace(/^\s*-filepath\b/i, '')
    const [exe, apres] = jeton(reste)
    if (!exe || exe.startsWith('-')) return undefined
    reste = apres
    let args = ''
    const ma = reste.match(/-(?:argumentlist|args)\s+/i)
    if (ma) {
      const [a] = jeton(reste.slice((ma.index ?? 0) + ma[0].length))
      args = a
    } else {
      // Deuxième jeton positionnel = ArgumentList.
      const [a] = jeton(reste)
      if (a && !a.startsWith('-')) args = a
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(exe) && !/^[a-z]:[\\/]/i.test(exe)) {
      return { refus: `ouverture d'une adresse (${exe})` }
    }
    return { exe, args }
  }
  if (/^(invoke-item|ii)\s/i.test(seg)) return { refus: 'Invoke-Item' }
  if (/^(cmd(\.exe)?\s+\/c\s+)?start\s+("|[a-z]:|\/)/i.test(seg)) return { refus: 'start' }
  if (/^explorer(\.exe)?\s+\S/i.test(seg)) return { refus: 'explorer' }

  const [programme, args] = jeton(seg)
  const chemin = programme.split('/').join('\\')
  const base = chemin.split('\\').pop() ?? ''
  if (GRAPHIQUES.test(base)) return { exe: programme, args: args.trim() }
  if (/\.exe$/i.test(chemin) && /program files|appdata\\local\\programs/i.test(chemin)) {
    return { exe: programme, args: args.trim() }
  }
  return undefined
}

/**
 * La commande de remplacement : un `powershell -EncodedCommand`, identique quel que soit le shell
 * de l'outil (PowerShell ou Bash) — aucun guillemet à échapper d'un shell à l'autre. Le script
 * encodé résout un nom nu (`notepad`) en chemin complet : hdesk-lancer.ps1 exige un fichier.
 */
export function commandeBureauCache({ exe, args, idBureau, lanceur, travail }) {
  const script =
    `$e = ${litteralPs(exe)}; ` +
    `if (-not (Test-Path -LiteralPath $e -PathType Leaf)) { $e = (Get-Command $e -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }; ` +
    `& ${litteralPs(lanceur)} -Id ${litteralPs(idBureau)} -Executable $e` +
    (args ? ` -Arguments ${litteralPs(args)}` : '') +
    ` -Travail ${litteralPs(travail)}`
  const b64 = base64Utf16le(script)
  return `powershell -NoProfile -EncodedCommand ${b64}`
}

/** Décode une commande rendue par `commandeBureauCache` (tests, journal). */
export function decoderCommande(commande) {
  const m = String(commande).match(/-EncodedCommand\s+(\S+)/)
  return m ? depuisBase64Utf16le(m[1]) : ''
}

/**
 * Décision du mod 1 pour UNE commande shell.
 * @returns {{ action: 'laisser' } | { action: 'reecrire', commande: string } | { action: 'refuser', motif: string }}
 */
export function redirigerLancementGraphique(commande, { idBureau, lanceur } = {}) {
  const texte = typeof commande === 'string' ? commande : ''
  if (!texte.trim()) return { action: 'laisser' }
  // Hors d'un run : aucune règle nouvelle (conv-631).
  if (!idBureau || !/^[a-zA-Z0-9_-]+$/.test(idBureau) || !lanceur) return { action: 'laisser' }
  if (texte.includes(MARQUE_ECRAN_UTILISATEUR)) return { action: 'laisser' }
  if (
    /hdesk-lancer\.ps1|autowin-headless\.ps1|avec-instance-headless\.mjs|hors-ecran-capture\.ps1/i.test(
      texte
    )
  ) {
    return { action: 'laisser' }
  }
  const lisible = sansHeredocs(texte)
  let resultat = texte
  let change = false
  for (const brut of lisible.split(/;|&&|\|\||\||\r?\n/)) {
    const lu = lireLancement(brut)
    if (!lu) continue
    if (lu.refus) {
      return {
        action: 'refuser',
        motif:
          `Ouverture au premier plan non redirigée (${lu.refus}) : elle s'afficherait sur l'écran de l'utilisateur et je ne sais pas quel programme lancer. ` +
          `Lance le programme toi-même dans ton bureau caché : powershell -NoProfile -File scripts/hdesk-lancer.ps1 -Id ${idBureau} -Executable "<chemin.exe>" -Arguments "<fichier>" -Travail "<ce que tu fais>". ` +
          `Si l'utilisateur a demandé nommément de l'ouvrir sur SON écran, ajoute la marque ${MARQUE_ECRAN_UTILISATEUR} en fin de commande.`
      }
    }
    const morceau = brut.trim()
    const travail = `Redirigé par le mod Autowin : ${morceau}`.slice(0, 200)
    const remplacement = commandeBureauCache({
      exe: lu.exe,
      args: lu.args,
      idBureau,
      lanceur,
      travail
    })
    const i = resultat.indexOf(morceau)
    if (i < 0) continue
    resultat = resultat.slice(0, i) + remplacement + resultat.slice(i + morceau.length)
    change = true
  }
  return change ? { action: 'reecrire', commande: resultat } : { action: 'laisser' }
}

/* ---------------------------------------------- mod 4 : jamais d'attente de saisie */

const ENTREE_FERMEE = 'exec </dev/null\n'

/**
 * UNE COMMANDE D'AGENT N'ATTEND JAMAIS UNE SAISIE. Personne ne tape dans le terminal d'un agent, et le
 * CLI le sait : il branche l'entrée standard sur /dev/null. MAIS il s'en abstient dès que la commande
 * contient un `<` (heredoc, redirection, ou simple texte `"a << b"`) : elle hérite alors d'un tube que
 * personne n'écrit ni ne ferme, et un `cat`, un `python -` ou une question oui/non y attend jusqu'au
 * délai de la commande (`DELAI_COMMANDE_DEFAUT_MS`, src/main/providers/claude.ts).
 * Les commandes suivantes du tour font la queue derrière. Mesuré le 2026-12-25 sur le CLI installé :
 * `timeout 5 cat` rend la main tout de suite sans `<`, et n'est coupé qu'au bout des 5 s avec un `<`
 * ailleurs dans la commande. Le même matin, deux scouts y ont perdu 20 min chacun.
 *
 * Le préfixe ne change que l'entrée PAR DÉFAUT : un heredoc, un `< fichier` et un tube gardent la leur.
 * Même condition que le CLI (`<`) : ailleurs la commande part telle quelle.
 */
export function fermerLaSaisie(commande) {
  if (typeof commande !== 'string' || !commande.includes('<')) return commande
  return commande.startsWith(ENTREE_FERMEE) ? commande : ENTREE_FERMEE + commande
}

/* ------------------------------------------------------- portée des mods */

/**
 * `valeur` = `AUTOWIN_APP_DATA_ROOT`, posée par Autowin dans chaque session du CLI qu'il lance
 * (src/main/index.ts, héritée par `withClaudeAccountEnv`). Depuis conv-1582 (2026-11-05), le mod peut
 * aussi être activé par le réglage administrateur du poste (scripts/mod-autowin-admin.mjs), qui vaut
 * pour TOUTES les sessions Claude Code : hors d'Autowin, les mods 2 et 3 ne changent alors rien. Le
 * mod 1 a déjà son propre filtre (`AUTOWIN_HDESK_ID`, posé seulement pour un run).
 */
export function sessionAutowin(valeur) {
  return typeof valeur === 'string' && valeur.trim() !== ''
}

/* ---------------------------------------------------------------- mod 2 */

/** Types de rappels automatiques retirés, avec la raison. Stable : même réponse à chaque requête. */
export const RAPPELS_RETIRES = Object.freeze({
  // « <total_tokens>14974989 tokens left</total_tokens> » à chaque requête (mesuré le 2026-10-02) :
  // un compte à rebours pousse à économiser, contre « pas de budget, on récupère le nécessaire ».
  total_tokens_reminder: 'pas de budget (règle utilisateur du 2026-09-27)'
})

export function rappelRetire(type) {
  return Object.prototype.hasOwnProperty.call(RAPPELS_RETIRES, type)
}

/* ---------------------------------------------------------------- mod 3 */

export const REGLE_BUREAU_CACHE =
  "\n\nAutowin — application graphique : ne l'ouvre JAMAIS sur l'écran de l'utilisateur. " +
  'Lance-la dans ton bureau caché : powershell -NoProfile -File scripts/hdesk-lancer.ps1 -Id <ton bureau> -Executable "<chemin.exe>" -Arguments "<args>" -Travail "<ce que tu fais>", ' +
  'puis capture avec scripts/hdesk-observe.ps1 -InstanceId <ton bureau> -Output <png>. ' +
  'Dans un run, un lancement direct (Start-Process, notepad, chrome…) est réécrit vers ce bureau automatiquement. ' +
  `Ouverture demandée nommément sur l'écran de l'utilisateur : ajoute ${MARQUE_ECRAN_UTILISATEUR} en fin de commande.`

/** Rend la main à la vraie fin d'un travail de fond. Écrit depuis la racine d'Autowin : voir `descriptionAvecRegle`. */
const SCRIPT_ATTENDRE_FIN = 'scripts/attendre-fin.ps1'

/**
 * LE LONG D'ABORD, EN FOND, LE RESTE PENDANT CE TEMPS. Un agent qui attend au premier plan ne fait rien
 * d'autre : plus de 80 % du temps des agents passe dans les commandes. Attendre n'a de sens qu'une fois
 * le reste fini, et il le faut alors : l'app ferme le CLI peu après la fin du tour, commande comprise.
 * Le `timeout` se donne aussi en fond : sans lui, le CLI arrête la commande à 10 min.
 */
export const REGLE_COMMANDE_LONGUE =
  '\n\nAutowin — commande longue (plus d’une minute : suite de tests, typecheck, lint, build, export) : ' +
  'commence par la plus longue, celle que rien ne raccourcit, avec `run_in_background` et un `timeout` large (jusqu’à 7200000 ; sans lui elle est coupée à 10 min), ' +
  'puis fais tout le reste pendant qu’elle tourne. Ne modifie pas les fichiers qu’elle lit : avance sur d’autres, ou fais-la tourner dans une copie (git worktree). ' +
  'Sa fin t’est signalée : ne la relance pas et ne la guette pas avec sleep. ' +
  `Quand il ne reste vraiment rien d’autre à faire, et seulement là, attends-la avant de finir ton tour : \`powershell -NoProfile -ExecutionPolicy Bypass -File ${SCRIPT_ATTENDRE_FIN} <fichier .output>\`, au premier plan avec un \`timeout\` large. ` +
  'Une commande courte qui atteint sa limite est sans doute bloquée : lis sa sortie avant tout.'

/**
 * PROMESSE FAUSSE DE CLAUDE CODE SUR LES TÂCHES DE FOND (conv-1602, piste 4 du scout du 05/11).
 * Texte du CLI 2.1.318, copié de son binaire le 2026-11-05 : « runs the command detached: it keeps
 * running across turns and re-invokes you when it exits. » puis « at that limit it is stopped and you
 * are re-invoked ». Dans Autowin, chaque tour est une session `-p` distincte : le CLI arrête la tâche
 * à la fin du tour. Ensuite, deux chemins : un tour de CHAT relance la commande depuis le début, hors du
 * tour, et rouvre un tour de reprise avec son résultat (src/main/chat/relance-taches-de-fond.ts,
 * `relancerTachesDeFond` posé par src/main/agent-pilot/agent-pilot.ts) ; une étape de RUN ne relance rien, le
 * résultat est perdu (avis « Son résultat ne reviendra pas tout seul », src/main/providers/claude.ts).
 * L'ancien hooks/logique.mjs, que hooks.json ne chargeait pas, disait « never comes back » partout.
 * Appliquée AVANT le test « déjà complétée », pour qu'un second passage rende le même texte.
 * fix-ok: 3e édit de regles.js — le texte porté de logique.mjs (« its result never comes back ») est faux en chat depuis relance-taches-de-fond.ts, mesuré par lecture de agent-pilot.ts:2806 et claude.ts:3070 (conv-1602)
 */
const PROMESSES_TACHE_DE_FOND = [
  [
    ': it keeps running across turns and re-invokes you when it exits.',
    ': in Autowin OS it is STOPPED when the current turn ends (each turn is a separate session). ' +
      'In a chat turn, Autowin then re-runs the shell command from the start outside the turn and brings its result back in an automatic follow-up turn; ' +
      'in a run step, its result is lost. So keep working while it runs, and before ending the turn wait for the ones still running. ' +
      // conv-2123 : Docker Desktop relancé par `docker desktop start` depuis le tour est mort à la fin du tour (Job
      // KILL_ON_JOB_CLOSE, src/main/runs/survivable-spawn.ts), et la page de connexion d'une appli en ligne avec lui.
      "Anything the turn starts, even in the foreground (Start-Process, an app, `docker desktop start`), is in the turn's Windows job " +
      'and is killed when the turn ends: a program that must outlive the turn (a service such as Docker Desktop) is started with ' +
      'scripts/lancer-detache.ps1, which checks it runs outside the job.'
  ],
  ['at that limit it is stopped and you are re-invoked.', 'at that limit it is stopped.']
]

/**
 * Description complétée UNE fois : un second passage rend le même texte (cache stable). `racine` = le
 * dossier d'Autowin : un agent travaille le plus souvent dans un autre dépôt, où `scripts/…` n'existe pas.
 */
export function descriptionAvecRegle(description, racine = '') {
  const attendreFin = racine ? `${racine}/${SCRIPT_ATTENDRE_FIN}` : SCRIPT_ATTENDRE_FIN
  const commandeLongue = REGLE_COMMANDE_LONGUE.split(SCRIPT_ATTENDRE_FIN).join(attendreFin)
  let d = typeof description === 'string' ? description : ''
  for (const [fausse, juste] of PROMESSES_TACHE_DE_FOND) d = d.split(fausse).join(juste)
  for (const regle of [commandeLongue, REGLE_BUREAU_CACHE])
    if (!d.includes(regle.trim())) d += regle
  return d
}
