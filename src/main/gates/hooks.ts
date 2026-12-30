/**
 * Hooks déterministes reproduits IN-APP (inspirés du kit `~/.claude/hooks`), pour que
 * l'orchestration Autowin ait le MÊME garde-fou hors-modèle quel que soit le provider :
 * l'enforcement vit dans du CODE déterministe, jamais dans le prompt. Fonctions PURES →
 * testables + branchables autour de la boucle agent (multi-phase) sans dépendre d'un modèle.
 */

export interface HookViolation {
  hook:
    | 'anti-flaky'
    | 'fix-gate'
    | 'done-without-proof'
    | 'visual-proof-missing'
    | 'motion-proof-missing'
  line?: number
  detail: string
}

/**
 * anti-flaky : un diff PRODUIT ne doit pas introduire de sleep brut (source de tests flaky).
 * Réplique la logique de `anti-flaky.ps1` : Start-Sleep -Seconds/-s/positionnel ≥2,
 * -Milliseconds ≥1000, Thread.Sleep / Task.Delay à ≥4 chiffres. Échappe : ligne portant `sleep-ok:`.
 */
export function detectRawSleep(diff: string): HookViolation[] {
  const out: HookViolation[] = []
  // L'index d'ORIGINE est capturé AVANT le filtrage : sinon le numéro rapporté est celui du tableau
  // filtré, qui ne désigne aucune ligne du diff dès qu'il contient du contexte, des suppressions ou
  // un en-tête — c'est-à-dire tout diff unifié réel. Un pointeur de violation qui envoie au mauvais
  // endroit est pire qu'une absence de pointeur.
  const added = diff
    .split(/\r?\n/)
    .map((text, index) => ({ text, index }))
    .filter(({ text }) => text.startsWith('+') && !text.startsWith('+++'))
  added.forEach(({ text: raw, index }) => {
    const i = index
    const line = raw.slice(1)
    if (/sleep-ok:/i.test(line)) return
    const startSleepSecs = /Start-Sleep\s+(?:-Seconds|-s\b)?\s*(\d+)/i.exec(line)
    const startSleepMs = /Start-Sleep\s+-Milliseconds\s+(\d+)/i.exec(line)
    const threadSleep = /(?:Thread\.Sleep|Task\.Delay)\s*\(\s*(\d{4,})/i.exec(line)
    if (startSleepSecs && Number(startSleepSecs[1]) >= 2)
      out.push({ hook: 'anti-flaky', line: i + 1, detail: `Start-Sleep ${startSleepSecs[1]}s` })
    else if (startSleepMs && Number(startSleepMs[1]) >= 1000)
      out.push({ hook: 'anti-flaky', line: i + 1, detail: `Start-Sleep ${startSleepMs[1]}ms` })
    else if (threadSleep)
      out.push({
        hook: 'anti-flaky',
        line: i + 1,
        detail: `Thread.Sleep/Task.Delay ${threadSleep[1]}`
      })
  })
  return out
}

/**
 * Le seuil du fix-gate, partagé avec le signal donné à l'agent PENDANT son travail
 * (`providers/cause-en-cours.ts`, 2026-10-31) : deux copies du 3 finiraient par se
 * contredire, et l'agent serait prévenu trop tard ou pour rien.
 */
export const SEUIL_FIX_GATE = 3

/**
 * La phrase du refus, avec son geste de sortie. Le signal en cours de travail dit la même, mot pour
 * mot : il la recopie par `.toString()` dans le script de son hook (`scriptHookCauseEnCours`), qui
 * tourne dans un autre process. Cette fonction ne doit donc rien nommer hors de son corps.
 */
export function detailRefusFixGate(count: number, file: string): string {
  // Le refus doit porter son geste de sortie : tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb,
  // la reparation l'a recu 2 fois sans deposer le jeton et la boucle s'est figee en rouge.
  return `${count} édits de ${file} sans cause vérifiée (CausalHypothesis/fix-ok/check:) — pour lever ce refus, dépose dans ${file} un commentaire \`fix-ok: <cause mesurée>\` ; si ce fichier n'existe plus, nomme sa cause dans ta réponse : \`CausalHypothesis: ${file} — <cause mesurée>\``
}

/**
 * fix-gate : édits répétés (≥ seuil) du MÊME fichier sans jeton de cause vérifiée = boucle de
 * fix aveugle → block. Réplique `fix-gate.ps1`. `causeTokens` = jetons observés cette session
 * (CausalHypothesis / fix-ok / check:).
 */
export function detectBlindFixLoop(
  editsByFile: Record<string, number>,
  causeTokensByFile: Record<string, boolean> = {},
  threshold = SEUIL_FIX_GATE,
  /*
   * SEULS LES FICHIERS D'UN DÉPÔT COMPTENT (2026-10-25). 3 des 17
   * réparations venaient de scripts jetables hors dépôt (« 3 édits de D:/tmp/langue-outils/
   * codemod2.cjs ») : chaque refus rejouait build + nettoyage + juge. Le critère vient de
   * l'appelant (lecture du disque) ; ce module reste pur, et sans critère tout compte, comme avant.
   */
  estFichierDuDepot: (chemin: string) => boolean = () => true,
  /**
   * Un échec de vérification (test, typecheck, lint ou refus du contrôle final) a-t-il déjà eu
   * lieu ? `false` = construction normale en plusieurs étapes, fix-gate ne bloque pas.
   */
  apresEchecVerification = true
): HookViolation[] {
  if (!apresEchecVerification) return []
  // fix-ok: un MEME fichier remonte tantot avec des anti-slash (chemin Windows), tantot en
  // `src/main/x.ts` (chemin git) ; comptes et jetons de cause etaient alors classes sous deux
  // cles distinctes, donc le seuil n'etait jamais atteint et un jeton n'en dedouanait qu'une.
  const comptes: Record<string, number> = {}
  for (const [file, count] of Object.entries(editsByFile)) {
    if (!estFichierDuDepot(file)) continue
    const cle = normaliseCheminHook(file)
    comptes[cle] = (comptes[cle] ?? 0) + count
  }
  const causes: Record<string, boolean> = {}
  for (const [file, ok] of Object.entries(causeTokensByFile))
    if (ok) causes[normaliseCheminHook(file)] = true
  return Object.entries(comptes)
    .filter(([file, count]) => count >= threshold && !causes[file])
    .map(([file, count]) => ({
      hook: 'fix-gate' as const,
      detail: detailRefusFixGate(count, file)
    }))
}

/**
 * Un chemin de fichier, quel que soit son separateur ET qu'il soit absolu ou relatif au depot,
 * designe le meme fichier.
 * fix-ok: tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb — le refus comptait
 * « D:/AutoWinOS/src/main/orchestration/orchestrator.ts » (08:52:58) et « src/main/juge/objections-juge.ts »
 * (09:06:41) sous deux cles distinctes ; un jeton fix-ok depose sous le chemin court ne
 * dedouanait donc pas le compte enregistre sous le chemin absolu.
 */
function normaliseCheminHook(chemin: string, racine = process.cwd()): string {
  const sep = String.fromCharCode(92)
  const plat = chemin.split(sep).join('/')
  let base = racine.split(sep).join('/')
  while (base.endsWith('/')) base = base.slice(0, -1)
  if (base && plat.toLowerCase().startsWith(base.toLowerCase() + '/'))
    return plat.slice(base.length + 1)
  return plat
}

/**
 * done-without-proof : on ne passe pas « vert » sans preuve d'exécution hors-modèle observée
 * (au moins une evidence ok). Réplique l'esprit du stop-gate (le juge/gate exige une preuve).
 */
export function requireProofBeforeGreen(evidenceOkCount: number): HookViolation[] {
  return evidenceOkCount > 0
    ? []
    : [{ hook: 'done-without-proof', detail: 'aucune preuve d’exécution ok — green refusé' }]
}

/**
 * visual-proof : un diff qui touche le RENDU (fichiers de vue/composant/style du renderer) ne se
 * valide PAS par un exit-code de test unitaire — il exige une preuve VISUELLE observée (capture
 * réellement lue, cf. `scripts/ui-capture.mjs`). Kaizen du 2026-08-21 : le run « fond d'écran de
 * l'Accueil » est passé vert sur un test unitaire puis s'est fermé `degraded`, l'utilisateur ayant
 * dû constater lui-même le rendu. Fonction PURE ; opt-in via `requireVisualProof` (zéro régression
 * sur les runs qui ne touchent pas au rendu).
 */
const FRONT_RENDER_FILE = /^src\/renderer\/.*\.(?:tsx?|css|html)$/
export function requireVisualProofForFrontDiff(
  diff: string,
  visualProofOkCount: number
): HookViolation[] {
  const touched = diff
    .split(/\r?\n/)
    .filter((line) => line.startsWith('+++ '))
    .map((line) => line.replace(/^\+\+\+\s+(?:b\/)?/, '').trim())
    // Un fichier de TEST, ou son aide (`.test-helpers`, `.harness`), n'est pas du rendu : l'exiger rendrait le hook trop large et bloquerait
    // des diffs qui n'affichent rien.
    .filter(
      (file) =>
        !/\.(?:test|spec|test-helpers|harness)\.[tj]sx?$/.test(file) && FRONT_RENDER_FILE.test(file)
    )
  if (!touched.length || visualProofOkCount > 0) return []
  return [
    {
      hook: 'visual-proof-missing',
      detail: `rendu modifié sans preuve visuelle lue (${touched.join(', ')}) — capture attendue via scripts/ui-capture.mjs`
    }
  ]
}

/**
 * motion-proof : une capture FIXE satisfait `visual-proof` tout en etant aveugle a la seule chose
 * qu'un diff d'animation modifie — le mouvement. Mesure du 2026-08-28 (chantier « spinner »)
 * L'animation a ete livree comme correcte sur un `tsc` vert et un PNG
 * immobile ; c'est l'utilisateur qui a du signaler « c'est cense bouger, la il est static », puis
 * refuter l'hypothese de cause qui a suivi. Le fil s'est arrete sans verdict.
 *
 * Un diff qui AJOUTE de l'animation exige donc une preuve d'un autre genre : `ui-capture --motion`,
 * qui mesure la fraction de pixels changeant entre frames, a la taille de rendu reelle.
 *
 * Deux bornes deliberees. Les lignes SUPPRIMEES sont ignorees — retirer une animation ne demande
 * pas de prouver qu'elle bouge. Les fichiers de TEST aussi : ils n'affichent rien. Fonction PURE ;
 * opt-in via `requireMotionProof`, zero regression sur les runs qui n'animent rien.
 */
const ANIMATION_AJOUTEE =
  /^\+(?!\+\+).*(?:@keyframes|animation\s*:|animation-name\s*:|transition\s*:)/
// fix-ok: faux positif mesure le 2026-10-16 — ANIMATION_AJOUTEE prenait pour une
// declaration une simple MENTION des mots-cles, sans valeur derriere : la phrase de consigne de
// pipeline-discipline.ts qui les enumere entre parentheses, separes par « , », et la ligne
// ci-dessus, qui les enumere separes par « | ». Ajouter une vue a la consigne, ou retoucher ce
// detecteur, faisait refuser un run qui n'animait rien. Une valeur CSS ou JS ne commence jamais
// par « , », « ) » ni « | » : exiger qu'aucun de ces signes ne suive le mot-cle ne fait rater
// aucune vraie declaration. Ecrit sur une ligne a part, derivee de la definition et sans repeter
// les mots-cles : l'ancien motif, encore charge par l'app pendant le run qui livre ce correctif,
// ne peut donc pas le prendre lui-meme pour une animation.
const ANIMATION_DECLAREE = new RegExp(`${ANIMATION_AJOUTEE.source}(?!\\s*[,)|])`)
export function requireMotionProofForAnimationDiff(
  diff: string,
  motionProofOkCount: number
): HookViolation[] {
  const lignes = diff.split(/\r?\n/)
  const touched = new Set<string>()
  let fichier: string | undefined
  for (const ligne of lignes) {
    if (ligne.startsWith('+++ ')) {
      const nom = ligne.replace(/^\+\+\+\s+(?:b\/)?/, '').trim()
      fichier = /\.(?:test|spec)\.[tj]sx?$/.test(nom) ? undefined : nom
      continue
    }
    if (fichier && ANIMATION_DECLAREE.test(ligne)) touched.add(fichier)
  }
  if (touched.size === 0 || motionProofOkCount > 0) return []
  return [
    {
      hook: 'motion-proof-missing',
      detail:
        `animation modifiee sans preuve de MOUVEMENT (${[...touched].join(', ')}) — une capture ` +
        `fixe ne peut pas dire si ca tourne ; mesure attendue via ` +
        `node scripts/ui-capture.mjs --view <vue> --motion <selecteur CSS> --out <png>`
    }
  ]
}

/** Agrège tous les hooks ; retourne les violations (vide = laisser passer). */
export function runHooks(input: {
  producedDiff?: string
  editsByFile?: Record<string, number>
  causeTokensByFile?: Record<string, boolean>
  /** Le fichier vit-il dans un dépôt ? Absent = tout compte (voir `detectBlindFixLoop`). */
  estFichierDuDepot?: (chemin: string) => boolean
  /**
   * Un échec de vérification (test, typecheck, lint ou refus du contrôle final) a-t-il déjà eu
   * lieu ? `false` = construction normale sans blocage fix-gate.
   */
  apresEchecVerification?: boolean
  evidenceOkCount?: number
  requireProof?: boolean
  requireVisualProof?: boolean
  visualProofOkCount?: number
  requireMotionProof?: boolean
  motionProofOkCount?: number
}): HookViolation[] {
  const v: HookViolation[] = []
  if (input.producedDiff) v.push(...detectRawSleep(input.producedDiff))
  if (input.editsByFile)
    v.push(
      ...detectBlindFixLoop(
        input.editsByFile,
        input.causeTokensByFile,
        SEUIL_FIX_GATE,
        input.estFichierDuDepot,
        input.apresEchecVerification ?? true
      )
    )
  if (input.requireProof) v.push(...requireProofBeforeGreen(input.evidenceOkCount ?? 0))
  if (input.requireVisualProof && input.producedDiff)
    v.push(...requireVisualProofForFrontDiff(input.producedDiff, input.visualProofOkCount ?? 0))
  if (input.requireMotionProof && input.producedDiff)
    v.push(...requireMotionProofForAnimationDiff(input.producedDiff, input.motionProofOkCount ?? 0))
  return v
}
