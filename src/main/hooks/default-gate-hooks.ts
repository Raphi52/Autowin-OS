import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { HookBus, type HookContext, type HookResult } from './hook-bus'
import { createVerifyReplayHook, type VerifyRunner } from './verify-replay-hook'
import {
  runHooks,
  requireVisualProofForFrontDiff,
  requireMotionProofForAnimationDiff
} from '../gates/hooks'
import type { HookHandler } from './hook-bus'
import type { ExecutionEvidence } from '../providers/types'
import { isVerificationCommand } from '../providers/evidence-vocabulary'
import { exigenceAppuiSourcesNeuves } from '../kaizen/autowin-kaizen-context'

const REFUS_CONTROLE_FINAL =
  /(?:refus du contrôle final|contrôle final|hook fix-gate|le gate a bloqué|gate_refusal|controle_final|\[RÉPARATION\b)/i

/** Marqueur injecté dans une reprise après refus du contrôle final (jamais de la prose libre). */
const MARQUEUR_REPARATION_CONTROLE_FINAL = /\[RÉPARATION\s+\d+\]/i

/**
 * Une preuve d'exécution représente-t-elle un échec de vérification (test, typecheck, lint ou
 * refus du contrôle final) ? Une commande réussie ou un simple `Edit` en échec n'en est pas un.
 */
export function estEchecDeVerification(item: ExecutionEvidence): boolean {
  if (item.testsLus?.some((t) => t.codeDeSortie !== 0)) return true
  const enEchec =
    !item.ok ||
    (item.exitCode !== undefined && item.exitCode !== 0) ||
    item.status === 'failed' ||
    item.status === 'error' ||
    item.status === 'blocked'
  if (!enEchec) return false
  if (item.kind === 'verification') return true
  if (item.command && isVerificationCommand(item.command)) return true
  if (item.kind !== 'mutation' && REFUS_CONTROLE_FINAL.test(`${item.type} ${item.summary}`)) {
    return true
  }
  return false
}

/**
 * Retouches par fichier comptées UNIQUEMENT après un premier échec de vérification (test,
 * typecheck, lint ou refus du contrôle final). Une construction normale en plusieurs passes avant
 * tout échec ne déclenche pas fix-gate.
 */
export function fichiersEditesApresEchec(
  evidence: readonly ExecutionEvidence[] | undefined,
  cwd?: string,
  dejaEnEchec = false
): Record<string, number> {
  if (!evidence?.length) return {}
  let apresEchec = dejaEnEchec
  const apres: ExecutionEvidence[] = []
  for (const item of evidence) {
    if (!apresEchec) {
      if (estEchecDeVerification(item)) apresEchec = true
      continue
    }
    apres.push(item)
  }
  return apres.length ? fichiersEditesParLeRun(apres, cwd) : {}
}

function aRefusDuControleFinal(ctx: HookContext): boolean {
  // fix-ok: ne jamais traiter une mention libre de « contrôle final » dans la tâche ou le résumé comme un refus préalable ; seul un marqueur [RÉPARATION n] signale une reprise après refus du contrôle final
  return MARQUEUR_REPARATION_CONTROLE_FINAL.test(ctx.task ?? '')
}

/**
 * Un handler pre-green qui RÉUTILISE les hooks synchrones existants (gates/hooks.ts :
 * anti-flaky / fix-gate / done-without-proof). On ne réécrit PAS leur logique — on la branche
 * comme handler du bus (unification demandée, zéro duplication).
 */
async function syncGateHooksHandler(ctx: HookContext): Promise<HookResult> {
  // fix-ok: ne compter les retouches fix-gate qu'après un échec de vérification (test, typecheck, lint ou refus du contrôle final) afin qu'une construction normale en plusieurs étapes ne déclenche plus de faux blocage
  const aDesPreuves = Boolean(ctx.evidence && ctx.evidence.length > 0)
  const refusControleFinal = aRefusDuControleFinal(ctx)
  const editsPourFixGate = aDesPreuves
    ? fichiersEditesApresEchec(ctx.evidence, ctx.cwd, refusControleFinal)
    : ctx.editsByFile
  const apresEchecVerification = aDesPreuves
    ? Object.keys(editsPourFixGate ?? {}).length > 0
    : true
  const violations = runHooks({
    requireProof: ctx.requireProof,
    evidenceOkCount: ctx.evidenceOkCount,
    producedDiff: ctx.producedDiff,
    editsByFile: editsPourFixGate,
    estFichierDuDepot: estDansUnDepotGit(ctx.cwd),
    apresEchecVerification,
    causeTokensByFile:
      ctx.causeTokensByFile ??
      (await jetonsDeCauseParFichier(
        ctx.output,
        ctx.evidence,
        Object.keys(editsPourFixGate ?? {}),
        ctx.cwd
      ))
  })
  return violations.length
    ? { block: true, reason: violations.map((h) => `hook ${h.hook}: ${h.detail}`).join('; ') }
    : { block: false }
}

/**
 * Un fichier édité par le run vit-il dans un dépôt git ? (2026-10-25)
 *
 * fix-ok: (run-ec2036c0932d-1) — le contrôle « sans cause » comptait les brouillons hors
 * dépôt : trois réparations complètes relancées pour `D:/tmp/langue-outils/codemod2.cjs` (lu dans
 * `activity/conv-1146.jsonl`, réparations 5, 6 et 10). On ne se borne
 * PAS au dossier du run : un run peut travailler sur un AUTRE projet (D:/GIT/..., cas réel de
 * `jetons-de-cause.test.ts`), dont les fichiers doivent rester comptés. D'où le critère : un `.git`
 * (dossier, ou fichier d'une copie de travail) au-dessus du fichier. Un chemin relatif est relatif au
 * dépôt du run : il compte. Le résultat est mémorisé par dossier le temps d'un contrôle.
 *
 * `.autowin-tmp/` est DANS le dépôt sans en faire partie : c'est le dossier des scripts jetables, ignoré par
 * git. Compté, il refusait un travail bon pour les retouches de sa propre sonde, et le refus était sans
 * issue : il demande un `fix-ok:` dans le fichier, alors que les jetons se lisent dans git.
 */
export function estDansUnDepotGit(cwd?: string): (chemin: string) => boolean {
  const memo = new Map<string, boolean>()
  return (chemin) => {
    const plat = chemin.trim().replace(/\\/g, '/')
    if (/(?:^|\/)\.autowin-tmp\//i.test(plat)) return false
    const absolu = /^[a-z]:\//i.test(plat) || plat.startsWith('/')
    if (!absolu && !plat.startsWith('../')) return true
    let dossier = dirname(resolve(cwd ?? process.cwd(), plat))
    const vus: string[] = []
    for (;;) {
      const connu = memo.get(dossier)
      if (connu !== undefined) {
        for (const vu of vus) memo.set(vu, connu)
        return connu
      }
      vus.push(dossier)
      if (existsSync(resolve(dossier, '.git'))) {
        for (const vu of vus) memo.set(vu, true)
        return true
      }
      const parent = dirname(dossier)
      if (parent === dossier) {
        for (const vu of vus) memo.set(vu, false)
        return false
      }
      dossier = parent
    }
  }
}

/**
 * APPUI SUR LES SOURCES NEUVES — contrôle hors modèle d'un rendu de /kaizen.
 *
 * Mesuré : le dossier de preuve joignait les appels modèle, le journal des tours et
 * les saisies, l'exigence de s'en servir était écrite dans la consigne, et le rendu n'en citait
 * aucun — les corrections portaient sur le mécanisme qui fabrique le dossier. Une exigence
 * seulement écrite ne tient pas : elle est donc VÉRIFIÉE ici, sur le texte produit. Le contrôle ne
 * juge pas la pertinence de la correction, seulement qu'un identifiant réel est cité ; il ne
 * s'applique ni hors kaizen, ni quand le dossier ne porte aucune de ces trois sources.
 */
export function appuiSourcesNeuvesHandler(ctx: HookContext): HookResult {
  if (!ctx.output) return { block: false }
  const verdict = exigenceAppuiSourcesNeuves(ctx.task, ctx.output)
  return verdict.manque
    ? { block: true, reason: `hook kaizen-appui-sources-neuves: ${verdict.motif}` }
    : { block: false }
}

function cheminsDeMutation(item: ExecutionEvidence): string[] {
  const paths = item.paths ?? []
  const path = item.path
  // fix-ok: Codex affiche les deux chemins réunis dans `path`. Compter aussi ce libellé créait
  // un troisième fichier sans cause. Une virgule seule peut appartenir à un vrai nom de fichier.
  const libelle = item.type === 'file_change' && paths.length > 1 && path === paths.join(', ')
  return [
    ...paths,
    ...(path && !libelle ? [path] : []),
    ...Object.keys(item.pathFingerprints ?? {})
  ]
}

/**
 * Les fichiers que le RUN a REELLEMENT edites, derives de ses propres preuves d execution.
 *
 * Une `ExecutionEvidence` de `kind: 'mutation'` nomme ses chemins (`paths`, `path`, ou les cles
 * de `pathFingerprints`). Cette information existait deja dans le contexte des hooks ; personne
 * ne la lisait, et `editsByFile` restait vide en production — le fix-gate etait donc muet, et les
 * garde-fous de preuve devaient DEVINER le perimetre du run par soustraction sur `git status`.
 *
 * Une lecture ou une verification n'est PAS une edition : seules les mutations comptent.
 */
export function fichiersEditesParLeRun(
  evidence: readonly ExecutionEvidence[] | undefined,
  cwd?: string
): Record<string, number> {
  const compte: Record<string, number> = {}
  // fix-ok: tour 24e29815 — le meme fichier compte sous son chemin relatif ET absolu.
  const racine = cwd ? cwd.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : ''
  const normalise = (brut: string): string => {
    const chemin = brut.replace(/\\/g, '/').trim()
    return racine && chemin.toLowerCase().startsWith(racine.toLowerCase())
      ? chemin.slice(racine.length)
      : chemin
  }
  /*
   * fix-ok: UNE EDITION = UN COMPTE (run-52d36e67e4de-1 : 9 fichiers modifies une fois,
   * refuses comme 3 fois). Deux causes mesurees dans sa trace :
   *  - la preuve d'un `Edit` nomme le fichier en relatif (`paths`) ET en absolu (`path`) : on
   *    dedoublonne APRES normalisation, sinon une edition compte deux fois ;
   *  - le releve de fin d'etape (`workspace_delta`) dit QU'un fichier a change, pas combien de
   *    fois : il ne compte, une seule fois, que les fichiers qu'aucune edition ne signale (un
   *    fichier regenere par une commande).
   */
  const releves = new Set<string>()
  for (const item of evidence ?? []) {
    if (item.kind !== 'mutation') continue
    const chemins = new Set(cheminsDeMutation(item).map(normalise).filter(Boolean))
    if (item.type === 'workspace_delta') {
      for (const chemin of chemins) releves.add(chemin)
      continue
    }
    for (const chemin of chemins) compte[chemin] = (compte[chemin] ?? 0) + 1
  }
  for (const chemin of releves) if (!compte[chemin]) compte[chemin] = 1
  return compte
}

/**
 * LE PRODUCTEUR DE JETONS DE CAUSE — ce qui manquait pour armer le fix-gate.
 *
 * `detectBlindFixLoop` refuse un vert des `3` editions du MEME fichier sans jeton de cause, et
 * nomme lui-meme les trois jetons attendus : `CausalHypothesis`, `fix-ok:`, `check:`. Personne ne
 * les collectait — le hook ne pouvait donc qu etre desarme, ou etre un piege sans porte de sortie.
 *
 * Deux sources REELLES, toutes deux deja pratiquees dans ce depot :
 *  - le commentaire depose dans le fichier corrige (`// fix-ok: ...`), lisible dans le diff de la
 *    preuve de mutation — la forme majoritaire ici ;
 *  - le texte du run, quand la ligne du jeton NOMME le fichier.
 *
 * Attribution deliberement ETROITE : un jeton ne desarme que les fichiers qu il NOMME, sur SA
 * ligne. Un `check:` isole ne vaut pas laissez-passer global, sinon le garde-fou ne mord jamais.
 * Un nom de fichier seul (sans dossier) n est resolu que s il designe UN SEUL fichier edite :
 * deviner entre deux `index.ts` reviendrait a desarmer le mauvais.
 */
const JETON_DE_CAUSE = /\b(?:CausalHypothesis|fix-ok|check)\s*:/

export async function jetonsDeCauseParFichier(
  texteDuRun: string | undefined,
  evidence: readonly ExecutionEvidence[] | undefined,
  fichiersEdites: readonly string[],
  /** Le dossier du run : un chemin relatif s'y lit, jamais dans le dossier où tourne l'app. */
  dossierDuRun: string = process.cwd()
): Promise<Record<string, boolean>> {
  const jetons: Record<string, boolean> = {}
  const norm = (f: string): string => f.replace(/\\/g, '/').trim()

  // Source 1 — le jeton depose DANS le fichier, vu par le diff (ou resume) de sa mutation.
  for (const item of evidence ?? []) {
    if (item.kind !== 'mutation') continue
    // fix-ok: tour 4dfe2821 — la preuve reelle (workspace_delta) n a jamais de `diff`, seulement les empreintes des lignes ecrites : le jeton depose dans le fichier etait invisible et le refus revenait
    for (const [chemin, empreintes] of Object.entries(item.writtenLineFingerprintsByPath ?? {})) {
      if (!item.workspaceRoot || !norm(chemin) || !empreintes.length) continue
      let contenu = ''
      try {
        // Hors du fil de la fenêtre : 5 gels, 118 s cumulées, pire 49 s (gels.jsonl, 2027-01-01, disque saturé).
        contenu = await readFile(resolve(item.workspaceRoot, chemin), 'utf8')
      } catch {
        continue
      }
      const ecrites = new Set(empreintes)
      if (
        contenu
          .split(/\r?\n/)
          .some((l) => JETON_DE_CAUSE.test(l) && ecrites.has(exactLineFingerprint(l)))
      )
        jetons[norm(chemin)] = true
    }
    if (!JETON_DE_CAUSE.test(`${item.diff ?? ''}\n${item.summary ?? ''}`)) continue
    for (const c of cheminsDeMutation(item)) if (norm(c)) jetons[norm(c)] = true
  }

  // Source 2 — le jeton ecrit dans le texte du run, sur une ligne qui nomme un fichier edite.
  const connus = fichiersEdites.map(norm).filter(Boolean)
  const parBase = new Map<string, string[]>()
  for (const f of connus) {
    const base = f.split('/').pop() as string
    parBase.set(base, [...(parBase.get(base) ?? []), f])
  }
  for (const ligne of (texteDuRun ?? '').split(/\r?\n/)) {
    if (!JETON_DE_CAUSE.test(ligne)) continue
    // fix-ok: un dossier non suivi arrive de `git status` comme `.autowin-preuve/` (sans extension) :
    // la regex de chemin ci-dessous exige une extension, il ne pouvait donc JAMAIS etre nomme (recupere de run-febaa41f9647-1).
    const ligneNorm = norm(ligne)
    for (const f of connus) if (f.endsWith('/') && ligneNorm.includes(f)) jetons[f] = true
    // fix-ok: la classe excluait « : » — un chemin absolu Windows (D:/...) perdait sa lettre de lecteur et ne pouvait jamais desarmer le fichier (refus « 5 edits de D:/AutoWinOS/scripts/ui-capture.mjs »)
    // fix-ok: l'extension exigeait des lettres seules — un « .ps1 » ne pouvait jamais desarmer son fichier (refus « 7 edits de resources/hdesk-tv.ps1 » malgre le jeton ; recupere de run-0e76c99a3021-1)
    // fix-ok: run-36461be778d0-1 reparations 1-4 — l'extension etait bornee a 5 caracteres : un « .csproj » (6) ne pouvait jamais desarmer son fichier
    const candidats = ligne.match(/(?:\b[A-Za-z]:)?[\w./\\-]+\.[A-Za-z][A-Za-z0-9]{0,9}\b/g) ?? []
    for (const brut of candidats) {
      const c = norm(brut)
      if (connus.includes(c)) {
        jetons[c] = true
        continue
      }
      const homonymes = parBase.get(c.split('/').pop() as string)
      if (c.includes('/') || !homonymes || homonymes.length !== 1) continue
      jetons[homonymes[0]] = true
    }
  }

  // Source 3 — le jeton depose dans le fichier par un tour PRECEDENT de la meme session.
  // fix-ok: tour 4e502786-4887-4101-85b3-ea2dee304091 — le compte d'edits est cumule
  // sur la session, mais la source 1 ne creditait le jeton que s'il figurait parmi les lignes
  // ecrites par CE run : le `fix-ok:` depose a la reparation 1 (commit a9126f34) ne desarmait
  // pas la reparation 2, et le meme refus revenait a l'identique. Portee etroite : seul un jeton
  // AJOUTE par le dernier changement du fichier (non commite, ou dernier commit qui le touche)
  // compte — un vieux `fix-ok:` sans rapport ne vaut pas laissez-passer perpetuel.
  for (const f of connus) {
    // fix-ok: tour 4e502786-4887-4101-85b3-ea2dee304091 — le filtre excluait « : », donc
    // un chemin absolu Windows (D:/AutoWinOS/src/main/x.ts), forme sous laquelle editsByFile
    // remonte souvent, ne pouvait JAMAIS etre credite : meme refus fix-gate rejoue 3 fois.
    if (jetons[f] || !/^(?:[A-Za-z]:)?[\w./-]+$/.test(f)) continue
    const ajoutees = await lignesAjouteesAuDernierChangement(f, dossierDuRun)
    if (ajoutees.some((l) => JETON_DE_CAUSE.test(l))) jetons[f] = true
  }
  return jetons
}

/**
 * Les lignes AJOUTEES par le dernier changement d'un fichier : d'abord ce qui n'est pas encore
 * commite, sinon le dernier commit qui le touche. Sert a dater un jeton de cause.
 */
async function lignesAjouteesAuDernierChangement(
  fichier: string,
  dossierDuRun: string
): Promise<string[]> {
  // fix-ok: gels.jsonl — 17 gels du process principal venaient de ce `execFileSync('git')` (jusqu a
  // 4 appels git par fichier edite, sur le fil principal) : git passe desormais par `execFile`.
  // fix-ok: tour 4e502786-4887-4101-85b3-ea2dee304091 — un run s'execute dans un worktree
  // en HEAD DETACHE anterieur au commit qui depose le jeton : `git log -1 -- <fichier>` y renvoie
  // l'ancien commit et le jeton reste invisible (meme refus fix-gate rejoue 4 fois). On interroge
  // donc le depot QUI CONTIENT le fichier (-C), et toutes les refs (--all), pas le seul HEAD local.
  const surDisque = (() => {
    try {
      // fix-ok: un chemin relatif se lisait dans le dossier de l'app, pas dans la copie du run : un
      // jeton bien déposé restait invisible, et celui de la version publiée couvrait la copie.
      const chemin = resolve(dossierDuRun, fichier)
      return existsSync(chemin) ? chemin : ''
    } catch {
      return ''
    }
  })()
  const dossier = surDisque ? dirname(surDisque) : dossierDuRun
  const cible = surDisque || fichier
  const git = (args: string[]): Promise<string> =>
    new Promise((ok) => {
      execFile('git', ['-C', dossier, ...args], { encoding: 'utf8', windowsHide: true }, (err, out) =>
        ok(err ? '' : out)
      )
    })
  const ajoutees = (diff: string): string[] =>
    diff
      .split(/\r?\n/)
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
      .map((l) => l.slice(1))
  const enCours = ajoutees(await git(['diff', 'HEAD', '--', cible]))
  // fix-ok: kaizen reparation 3 — lire l'attente ET le dernier commit (d1b97289, annule)
  // laissait un vieux `fix-ok:` commite crediter de NOUVELLES lignes en attente sans jeton : un
  // laissez-passer perpetuel. Des qu'il y a de l'attente, elle seule date le jeton
  // (jeton-de-cause-perime.test.ts : rouge sous d1b97289, vert ici).
  if (enCours.length) return enCours
  // fix-ok: run-36461be778d0-1 reparations 1-3 — un fichier NON SUIVI (deplace, `??`) n'apparait
  // ni dans `git diff HEAD` ni dans `git log` : son `fix-ok:` restait invisible. Toutes ses lignes
  // sont nouvelles, donc toutes comptent comme ajoutees.
  // fix-ok: conv-2814 — un DOSSIER neuf arrive de `git status` comme `tests/Banc/` : le lire comme
  // un fichier levait EISDIR et faisait echouer tout le pre-green. On lit donc les fichiers que
  // git liste comme non suivis (le fichier lui-meme, ou chacun de ceux du dossier).
  const nonSuivis = surDisque
    ? (await git(['ls-files', '--others', '--exclude-standard', '--', cible]))
        .split(/\r?\n/)
        .filter(Boolean)
    : []
  if (nonSuivis.length) {
    const lignes: string[] = []
    // L'un après l'autre : un dossier neuf peut en compter des centaines.
    for (const f of nonSuivis)
      lignes.push(...(await readFile(resolve(dossier, f), 'utf8')).split(/\r?\n/))
    return lignes
  }
  const shas = new Set(
    await Promise.all([
      git(['log', '-1', '--format=%H', '--', cible]).then((o) => o.trim()),
      git(['log', '-1', '--all', '--format=%H', '--', cible]).then((o) => o.trim())
    ])
  )
  const diffs = await Promise.all(
    [...shas].filter(Boolean).map((sha) => git(['show', sha, '--format=', '--', cible]))
  )
  return diffs.flatMap(ajoutees)
}

/**
 * Le CHEMIN porte par une ligne de `git status --porcelain`, prefixe d etat retire.
 *
 * DEFAUT MESURE le 2026-09-12 : la lecture faisait `.trim()` sur la ligne AVANT de couper 3
 * caracteres. Or le porcelain ecrit DEUX colonnes d etat + un espace, et une modification non
 * indexee commence par un ESPACE (« _M_chemin ») : le trim mangeait cet espace, et la coupe
 * emportait alors la premiere lettre du chemin — `src/renderer/...` devenait `rc/renderer/...`.
 * On coupe donc sur la ligne BRUTE, et on garde la CIBLE d un renommage.
 */
export function cheminPorcelain(ligneBrute: string): string {
  const sansPrefixe = /^[ MADRCU?!]{2} /.test(ligneBrute) ? ligneBrute.slice(3) : ligneBrute
  const chemin = sansPrefixe.includes(' -> ') ? sansPrefixe.split(' -> ')[1] : sansPrefixe
  return chemin.trim()
}

/**
 * Ce que le RUN a touche : l etat courant MOINS ce qui etait deja sale a son demarrage.
 *
 * Sans etat de depart connu (`undefined`), on ne soustrait rien : un garde-fou prefere refuser a
 * tort que laisser passer un faux vert. Avec une liste VIDE, le run est seul responsable.
 */
export function attribuablesAuRun(
  touchesMaintenant: readonly string[],
  avantLeRun: readonly string[] | undefined
): readonly string[] {
  if (!avantLeRun) return touchesMaintenant
  const deja = new Set(avantLeRun.map((f) => f.replace(/\\/g, "/")))
  return touchesMaintenant.filter((f) => !deja.has(f.replace(/\\/g, "/")))
}

/**
 * PREUVE VISUELLE — le hook existait, personne ne l'allumait.
 *
 * `requireVisualProofForFrontDiff` (gates/hooks.ts) refuse un vert quand le RENDU est modifié sans
 * capture réellement lue. Il était écrit, testé... et passé par AUCUN site de production : `grep -rn
 * requireVisualProof src/main` ne rendait que sa propre définition. L'exigence ne vivait donc qu'en
 * PROSE (pipeline-discipline.ts), et une prose ne refuse rien.
 *
 * Mesure (tour `24bf5294-7ab1-4104-aa0c-1c0f62009fb8`) : un run modifie
 * `ModelActivityLogPane.tsx` + `.css`, se clôture VERT, et l'agent écrit lui-même « je ne l'ai pas
 * observé à l'écran — aucune capture, aucun verdict visuel de ma part ».
 *
 * Le diff n'est pas transporté jusqu'ici : on reconstruit la liste des fichiers TOUCHÉS depuis le
 * dépôt de travail (état non enregistré + écart avec HEAD), au format `+++ b/<chemin>` que le hook
 * sait lire. Injectable pour les tests ; en cas d'échec git, on rend une liste vide — un garde-fou
 * ne doit pas inventer un refus sur un dépôt qu'il n'a pas su lire.
 */
// fix-ok: gels.jsonl du 2026-09-24 — 21 gels du process principal (78 s cumules, jusqu'a 24,5 s
// d'affilee) venaient d'un git SYNCHRONE ici : `git status` sur un arbre partage tres sale,
// au demarrage de CHAQUE run et a chaque garde-fou de preuve. Git passe desormais par `execFile`.
function gitHorsFil(cwd: string, args: string[], maxBuffer?: number): Promise<string> {
  return new Promise((ok) => {
    execFile(
      'git',
      args,
      { cwd, encoding: 'utf8', windowsHide: true, ...(maxBuffer ? { maxBuffer } : {}) },
      (err, out) => ok(err ? '' : String(out))
    )
  })
}

export async function fichiersTouchesGit(cwd: string): Promise<readonly string[]> {
  const lignes = (out: string, brut = false): string[] =>
    out
      .split(/\r?\n/)
      .map((l) => (brut ? l : l.trim()))
      .filter(Boolean)
  const [status, diff] = await Promise.all([
    // fix-ok: run-2cf57a8a0dcf-1 — un dossier non suivi sortait replie en « ?? mods/ » et le controle final le lisait comme un fichier (EISDIR)
    gitHorsFil(cwd, ['status', '--porcelain', '--untracked-files=all']),
    gitHorsFil(cwd, ['diff', '--name-only', 'HEAD'])
  ])
  const porcelain = lignes(status, true).map(cheminPorcelain).filter(Boolean)
  return [...new Set([...porcelain, ...lignes(diff)])]
}

/** Une capture est une preuve VISUELLE seulement si elle a réellement été exécutée et rendue ok. */
function capturesLues(evidence: HookContext['evidence']): number {
  return (evidence ?? []).filter((e) => e.ok && /ui-capture/.test(e.command ?? '')).length
}

export function creerPreuveVisuelleHandler(
  listerFichiersTouches: (
    cwd: string
  ) => readonly string[] | Promise<readonly string[]> = fichiersTouchesGit
): HookHandler {
  return async (ctx: HookContext): Promise<HookResult> => {
    // `requireProof` marque déjà les tâches MUTANTES : hors de là, aucun rendu n'est en jeu.
    if (!ctx.requireProof || !ctx.cwd) return { block: false }
    // Le diff du RUN fait foi quand il existe ; sinon seulement, on deduit par soustraction.
    const mutes = Object.keys(ctx.editsByFile ?? fichiersEditesParLeRun(ctx.evidence))
    const perimetre = mutes.length
      ? mutes
      : attribuablesAuRun(await listerFichiersTouches(ctx.cwd), ctx.fichiersTouchesAvantLeRun)
    const diff = perimetre
      .map((f) => `+++ b/${f.replace(/\\/g, '/')}`)
      .join('\n')
    if (!diff) return { block: false }
    const violations = requireVisualProofForFrontDiff(diff, capturesLues(ctx.evidence))
    return violations.length
      ? { block: true, reason: violations.map((h) => `hook ${h.hook}: ${h.detail}`).join('; ') }
      : { block: false }
  }
}

/**
 * Le DIFF reduit aux fichiers attribuables au run : on retire les sections `diff --git` des
 * fichiers deja sales au demarrage. Un diff unifie se decoupe sur ses en-tetes `diff --git`.
 */
export function diffAttribuable(
  diff: string,
  avantLeRun: readonly string[] | undefined
): string {
  if (!avantLeRun || !diff) return diff
  const deja = new Set(avantLeRun.map((f) => f.replace(/\\/g, "/")))
  const sections = diff.split(/^(?=diff --git )/m).filter(Boolean)
  return sections
    .filter((section) => {
      const m = /^\+\+\+ b\/(.+)$/m.exec(section)
      return !m || !deja.has(m[1].trim())
    })
    .join('')
}

/**
 * Le DIFF reduit aux seuls fichiers NOMMES (perimetre du run). Complement exact de
 * `diffAttribuable`, qui lui RETIRE une liste : ici on ne GARDE que ce que le run a mute.
 */
export function diffLimiteAux(diff: string, fichiers: readonly string[]): string {
  if (!diff || !fichiers.length) return diff
  const garder = new Set(fichiers.map((f) => f.replace(/\\/g, "/")))
  return diff
    .split(/^(?=diff --git )/m)
    .filter(Boolean)
    .filter((section) => {
      const m = /^\+\+\+ b\/(.+)$/m.exec(section)
      return m ? garder.has(m[1].trim()) : false
    })
    .join('')
}

/**
 * PREUVE DE MOUVEMENT — meme trou que la preuve visuelle, autre hook.
 *
 * `requireMotionProofForAnimationDiff` n'etait lui non plus passe par AUCUN appelant de production.
 * Une capture FIXE satisfait la preuve visuelle tout en etant aveugle a la seule chose qu'un diff
 * d'animation modifie : le mouvement. On lui donne donc le VRAI diff du depot de travail (`git diff
 * HEAD`), seul texte ou les lignes ajoutees `animation:` / `@keyframes` sont lisibles. Diff illisible
 * ou vide => aucun refus invente.
 */
export function diffGit(cwd: string): Promise<string> {
  return gitHorsFil(cwd, ['diff', 'HEAD'], 32 * 1024 * 1024)
}

/**
 * L'instrument de la preuve de mouvement est-il dans ce depot ? `ui-capture --motion` ne filme que
 * les vues d'Autowin : dans un autre depot, la preuve est impossible a produire, et l'exiger fait
 * de ce controle un mur. Un dossier qu'on ne voit pas (inexistant, illisible) reste tenu : on ne
 * relache rien sur ce qu'on n'a pas lu.
 */
export function instrumentDeMouvementPresent(cwd: string): boolean {
  return !existsSync(cwd) || existsSync(resolve(cwd, 'scripts', 'ui-capture.mjs'))
}

export function creerPreuveMouvementHandler(
  lireDiff: (cwd: string) => string | Promise<string> = diffGit
): HookHandler {
  return async (ctx: HookContext): Promise<HookResult> => {
    if (!ctx.requireProof || !ctx.cwd) return { block: false }
    // fix-ok: run build-porte-vue-enveloppes-web-src-mxs75em4 (18/12/2026) — refuse dans un depot
    // sans scripts/ui-capture.mjs, ou aucune mesure --motion ne pouvait etre prise
    if (!instrumentDeMouvementPresent(ctx.cwd)) return { block: false }
    // Un diff d animation ne se lit que dans le TEXTE du diff : on garde la lecture git, mais
    // bornee au perimetre du run quand il est connu.
    const mutes = Object.keys(ctx.editsByFile ?? fichiersEditesParLeRun(ctx.evidence))
    const diff = mutes.length
      ? diffLimiteAux(await lireDiff(ctx.cwd), mutes)
      : diffAttribuable(await lireDiff(ctx.cwd), ctx.fichiersTouchesAvantLeRun)
    if (!diff) return { block: false }
    const mesures = (ctx.evidence ?? []).filter(
      (e) => e.ok && /ui-capture/.test(e.command ?? '') && /--motion/.test(e.command ?? '')
    ).length
    const violations = requireMotionProofForAnimationDiff(diff, mesures)
    return violations.length
      ? { block: true, reason: violations.map((h) => `hook ${h.hook}: ${h.detail}`).join('; ') }
      : { block: false }
  }
}

/**
 * PROMOTION D'UN MOD (2026-11-02). Un run qui modifie `mods/autowin/**` promeut une
 * modification du harnais partagé : chaque agent la chargera. Pratique reprise d'arXiv 2608.10178 —
 * la modif annonce ce qu'elle corrige et ce qu'elle risque de casser, et n'est retenue que sans
 * régression. Refus tant que (a) `.autowin/mod-run/PROMOTION.md` ne porte pas les lignes
 * `Corrige:` et `Risque:`, et (b) aucune preuve verte ne rejoue `mod-autowin.test`. Le commit
 * reste à l'humain : ce contrôle ne publie rien.
 */
export function creerPromotionModHandler(
  lire: (chemin: string) => string | undefined = (c) => {
    try {
      return readFileSync(c, 'utf8')
    } catch {
      return undefined
    }
  }
): HookHandler {
  return (ctx: HookContext): HookResult => {
    const mutes = Object.keys(ctx.editsByFile ?? fichiersEditesParLeRun(ctx.evidence))
    const promus = mutes.filter((f) => /(^|\/)mods\/autowin\//.test(f.replace(/\\/g, '/')))
    if (!promus.length || !ctx.cwd) return { block: false }
    const manque: string[] = []
    const annonce = lire(resolve(ctx.cwd, '.autowin', 'mod-run', 'PROMOTION.md')) ?? ''
    if (!/^\s*Corrige\s*:\s*\S/im.test(annonce) || !/^\s*Risque\s*:\s*\S/im.test(annonce)) {
      manque.push('.autowin/mod-run/PROMOTION.md avec les lignes « Corrige: » et « Risque: »')
    }
    if (!(ctx.evidence ?? []).some((e) => e.ok && /mod-autowin\.test/.test(e.command ?? ''))) {
      manque.push('une preuve verte de `npx vitest run src/shared/mod-autowin.test.ts`')
    }
    return manque.length
      ? {
          block: true,
          reason: `hook promotion-mod: ${promus.join(', ')} modifie le mod partagé sans ${manque.join(' ni ')}`
        }
      : { block: false }
  }
}

/** Cap du re-jeu de vérification (comme le stop-gate CC) : au-delà → kill → bloque. */
const VERIFY_TIMEOUT_MS = 120_000

/** Runner réel par défaut (verify-replay) : exécute la commande via le shell et rend son exit code. */
const defaultVerifyRunner: VerifyRunner = (cmd, cwd) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      {
        cwd,
        shell: true,
        windowsHide: true,
        timeout: VERIFY_TIMEOUT_MS,
        // Hors de la file des tests : y attendre une place dépasserait ce délai court et ferait un faux rouge.
        env: { ...process.env, AUTOWIN_PLACES_DE_TESTS: '0' }
      },
      (error) => {
        // timeout → error.killed=true → exitCode non-zéro → block (jamais un faux-vert sur dépassement).
        const exitCode =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code as number)
            : error
              ? 1
              : 0
        resolve({ exitCode })
      }
    )
  })

/**
 * Construit le HookBus par défaut d'Autowin : les hooks synchrones existants + verify-replay,
 * tous branchés sur `pre-green`. Sans bus fourni à l'orchestrateur, celui-ci utilise CE bus →
 * comportement d'enforcement identique à l'existant (rétrocompat) + verify-replay en plus.
 * Les events pre-exec/post-exec/run-stop existent (extensibles) mais n'ont pas de handler par défaut.
 */
export function createDefaultHookBus(verifyRunner: VerifyRunner = defaultVerifyRunner): HookBus {
  return new HookBus()
    .register('pre-green', syncGateHooksHandler)
    .register('pre-green', appuiSourcesNeuvesHandler)
    .register('pre-green', creerPreuveVisuelleHandler())
    .register('pre-green', creerPreuveMouvementHandler())
    .register('pre-green', creerPromotionModHandler())
    .register('pre-green', createVerifyReplayHook(verifyRunner))
}
