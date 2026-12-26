import { noteDuJuge } from './note-du-juge'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { execFileHorsFil, type ErreurHorsFil } from '../gel/execution-hors-fil'

/**
 * LES OBJECTIONS DU JUGE NE SE PERDENT PAS DANS UN VERT.
 *
 * Le brief du juge (`phase-briefs.ts`) impose une section `OBJECTIONS:` APRÈS le verdict, et
 * « - aucune » quand il n'y en a pas. Jusqu'ici, seule la première ligne (`VALIDE` / `DEFAUT:`)
 * était lue : un juge qui validait EN LISTANT des écarts concrets fermait le run en vert, et ces
 * écarts n'étaient jamais corrigés — l'utilisateur récupérait un livrable dont les défauts étaient
 * écrits noir sur blanc dans la trace.
 *
 * Ce lecteur extrait ces objections pour que la boucle de réparation B5 (déjà en place) s'en
 * saisisse comme de n'importe quel refus : corriger, puis rejuger.
 *
 * fix-ok: tour 24e29815-0cbd-4310-8cda-93207e237015 — juge « VALIDE SCORE 68 » avec objections
 * jamais remises a la reparation ; puis « Aucune capture... » jete comme liste vide (e8da1596, a1243dbe).
 */

/**
 * LE CONTRAT DES OBJECTIONS, ÉCRIT UNE SEULE FOIS, À CÔTÉ DE LA RÈGLE QUI LE LIT.
 *
 * fix-ok: run-85d8e7f57af2-1 (2026-10-01) — trois VALIDE (84, 86, 88) ont chacun relancé
 * une réparation. Cause : le contrat était recopié à quatre endroits (phase-briefs.ts, trois prompts
 * d'orchestrator.ts), qui définissait MINEUR comme une « réserve non bloquante », alors que depuis le 2026-09-24
 * `objectionsDuJuge` bloque sur tout MINEUR (seul OK passe) : aucune copie n'avait suivi. Les juges y
 * rangeaient des réserves qu'aucune réparation ne lève (publication faite par l'app APRÈS le VALIDE,
 * mesure qui attend 10 runs après la fusion). Le texte et la règle vivent donc ici, ensemble.
 * Les puces OK restent affichées : panneau des juges (`lireContratEtendu`) et RUN.md (`judgeText`).
 */
export const CONTRAT_OBJECTIONS = `OBJECTIONS:
- MAJEUR: <écart qui empêche de livrer : preuve manquante, où vérifier> | MINEUR: <défaut que le producteur peut encore corriger dans CE run — il BLOQUE la clôture et relance une réparation ; sur un /scout nommé, il est seulement ajouté au résultat comme réserve, sans nouveau passage : une erreur qui fausse une piste y est MAJEUR> | OK: <constat vérifié> | OK: hors run — <réserve qu'aucune réparation ne peut lever (publication faite par l'app après ton VALIDE, mesure qui attend des runs futurs, geste ou accord de l'utilisateur) et qui la lèvera>
Facultatif, en fin d'une puce MAJEUR ou MINEUR : « | TEST: <fichier de test> | <commande> » — le test qui échoue aujourd'hui et que la réparation doit faire passer sans le modifier.
Un défaut corrigeable dans ce run n'est jamais OK, sauf une remarque de forme seule (commentaire, titre, accord) : écris « OK: forme — <remarque> », première ligne VALIDE. Une puce OK ne bloque pas et reste affichée.
Aucune objection → une seule puce « - aucune ». N'écris le mot DEFAUT que sur la première ligne (le lecteur machine le prendrait pour un rejet).`

/**
 * LA SECTION FACULTATIVE DES QUESTIONS AU BUILD (2026-10-25, étape 2 de l'option A du
 * cadrage forum-agents-partie2-juge-build), écrite ici, à côté de `questionsDuJuge` qui la lit.
 *
 * fix-ok: phase-briefs.test.ts:14 (mesuré le 2026-10-25) — ajoutée à CONTRAT_OBJECTIONS, elle portait
 * la consigne du juge à 3 617 caractères pour un plafond de 3 000. Elle n'est donc injectée que dans
 * le prompt du juge du pipeline (`orchestrator.ts`), le seul qui suit un build dont la session peut
 * répondre ; le juge seul (`/judge`) et le chemin greedy n'ont personne à qui poser la question.
 */
export const CONTRAT_QUESTIONS_AU_BUILD = `Facultatif, APRÈS les objections et seulement quand tu refuses : une section « QUESTIONS AU BUILD: », une puce par question (3 au plus, 2 000 caractères au plus chacune), pour une INFORMATION que le build détient et que tu ne peux pas établir toi-même (« as-tu lancé … et avec quel code de sortie ? », « d'où vient … ? ») — jamais « corrige X », qui est une objection. Si ton refus ne porte aucune objection MAJEUR ou MINEUR, l'app pose ces questions au build AVANT toute réparation, puis te fait rejuger avec sa réponse : cette réponse est une donnée rapportée, pas une preuve — rejuge sur tes propres preuves. Sinon, elles partent avec la réparation. Sans question, n'écris pas cette section.`

/**
 * LA LEÇON REFUSÉE, réserve NON bloquante (2026-10-25). Cinq refus
 * d'affilée du juge (réparations 11 à 15) ne portaient que sur la leçon proposée en fin de résultat :
 * chacun relançait build + nettoyage + juge. La consigne du juge (`phase-briefs.ts`) range désormais
 * ce défaut en « OK: leçon refusée — <raison> » ; ce lecteur dit au code de ne pas l'enregistrer.
 * Un « MINEUR » n'aurait rien changé : il bloque la clôture.
 */
const PUCE_LECON_REFUSEE =
  /^\s*(?:[-*•]|\d+[.)])?\s*\**\s*OK\s*\**\s*:\s*\**\s*le[çc]on\s+refus[ée]e\b/im

/** Le juge a-t-il refusé la LEÇON proposée (sans refuser le livrable) ? */
export function leconRefuseeParLeJuge(texteDuJuge: string): boolean {
  return PUCE_LECON_REFUSEE.test(texteDuJuge ?? '')
}

/**
 * UN MOT DE REFUS CITÉ ENTRE ACCENTS GRAVES EST UNE CITATION, PAS UN VERDICT.
 *
 * fix-ok: run-3d41b4963994-1 réparation 1 (2026-11-06) — le juge rend « VALIDE / SCORE: 90 », puces
 * toutes OK ; une sous-puce cite une limite du livrable (« un refus `DEFAUT:` du juge reste un
 * refus »). Le mot en majuscules comptait où qu'il soit : verdict lu rouge, puis `dodDuVerdict`
 * recopiait toutes les puces OK en « Promis mais pas fait ». Mesure :
 * orchestrator.verdict-gate.test.ts rouge (1 sur 17) avant, vert après.
 * Seul un passage de code d'UNE ligne est retiré ; un mot de refus en prose reste un refus.
 */
export function horsCitations(text: string): string {
  return (text ?? '').replace(/`[^`\n]+`/g, ' ')
}

/** Le juge a-t-il écrit un refus (hors citations) ? Le même test pour tous les lecteurs de ce fichier. */
function refusEcritParLeJuge(text: string): boolean {
  return /\bDEFAUT\s*:/i.test(horsCitations(text))
}

const ENTETE_OBJECTIONS = /^\s*objections?\s*:/i
/**
 * La section facultative des questions au build (étape 2 de l'option A du cadrage
 * forum-agents-partie2-juge-build). Insensible à la casse : « Questions au build: » n'est pas une
 * `AUTRE_SECTION` (majuscules seules), et sans cette entête ses puces seraient lues comme des
 * objections non étiquetées, donc MAJEUR — la question deviendrait un refus.
 */
const ENTETE_QUESTIONS = /^\s*questions?\s+au\s+build\s*:/i
/** « QUESTION: » en tête d'une puce de la section : la forme du cadrage, retirée du texte posé. */
const PREFIXE_QUESTION = /^\**\s*QUESTION\s*\**\s*:\s*\**\s*/i
/** Une section suivante du contrat du juge (SCORE:, VERDICT:, …) ferme la liste. */
const AUTRE_SECTION = /^\s*[A-ZÉÈÀ_ ]{3,}\s*:/
/**
 * UN TITRE LIBRE DANS LA SECTION : SES PUCES NUES NE SONT PAS DES REPROCHES.
 *
 * fix-ok: run build-traite-ensemble-3-candidats-issus-mwfcozv5 (2026-11-13) — le juge rend VALIDE 86,
 * objections toutes OK, puis « **Résumé pour le fil chef :** » et trois puces nues (« **Fait :** … »,
 * « **Reste :** … ») : la demande du lot lui dit de finir par un résumé. `AUTRE_SECTION` ne reconnaît
 * qu'un titre en majuscules nu ; ces puces restaient dans la section, non étiquetées donc MAJEUR,
 * et le VALIDE devenait « Promis mais pas fait ».
 *
 * Un titre libre (en début de ligne et hors puce : titre markdown `#`, ligne en gras, libellé en gras
 * suivi de « : », ligne finie par « : ») SUSPEND la section au lieu de la fermer : sous lui, une puce
 * étiquetée MAJEUR/MINEUR/OK (et ses sous-puces) compte encore, une puce nue non. Mesure sur les
 * 1 265 verdicts distincts des runs du poste : 11 placent un titre libre DANS la section, suivi de
 * puces MAJEUR ou MINEUR (« **Objection 1 (cause par fil) : non corrigée.** » puis trois MAJEUR) —
 * fermer net les ferait passer en vert ; les 8 VALIDE à puces nues sous un tel titre ne portaient
 * que des constats (sources, matrices cible → preuve, résumé pour le chef).
 * Une ligne en retrait est la suite d'une puce, jamais un titre.
 */
const TITRE_LIBRE =
  /^(?:#{1,6}\s+\S|\*\*[^*]+\*\*\s*:?\s*$|\*\*[^*]+?(?::\s*\*\*|\*\*\s*:)|\S.*:\s*\**\s*$)/
/**
 * Une puce qui OUVRE sur une gravité en majuscules reste un reproche sous un titre libre, même si
 * son étiquette échappe à `ETIQUETTE` : 7 objections réelles, sous « Écarts à corriger dans ce run : »
 * ou « Objections du juge précédent : », s'écrivaient « MINEUR — … » ou « MINEUR (objection 2) : … ».
 */
const GRAVITE_ANNONCEE = /^\**\s*(?:MAJEUR|MINEUR|OK)\b/
const PUCE = /^\s*(?:[-*•]|\d+[.)])\s+/
/*
 * fix-ok: run-dfe7d8687d6c-1 (2026-10-11), réparations 5 et 6 — le juge rend VALIDE 88, puces
 * toutes OK, puis la liste « Sources : » que l'outil de recherche web impose en fin de réponse.
 * `AUTRE_SECTION` n'accepte qu'un titre en MAJUSCULES : la section restait ouverte et les 3 liens
 * devenaient des objections. `TITRE_LIBRE` le couvre pour `objectionsClassees`, mais
 * `objectionsBrutesDuJuge` (agrégat du panel) garde les puces nues sous un titre et les étiquette au
 * vote : chez un dissident, les liens devenaient des MAJEUR. Titre seul sur sa ligne, retrait ≤ 3 :
 * une suite de puce en retrait, ou une puce qui parle de sources, reste dans la section.
 */
const TITRE_SOURCES = /^ {0,3}(?:#{1,6}\s*)?\**sources?\s*\**\s*(?::\s*\**\s*)?$/i
/** Gravité déclarée par le juge : seules MAJEUR (ou l'absence d'étiquette) bloquent. */
/** Une puce explicitement etiquetee MAJEUR par le juge. */
const PUCE_MAJEUR = /^\s*(?:[-*•]|\d+[.)])\s+\**\s*MAJEUR\s*\**\s*:/im
const ETIQUETTE = /^\**\s*(MAJEUR|MINEUR|OK)\s*\**\s*:\s*\**\s*/i
/** « aucune », « aucun », « rien à signaler », « n/a », « néant » — la forme contractuelle du vide. */
// Ligne ENTIÈRE seulement : « Aucune capture du mode sombre » est une objection.
const VIDE =
  /^(aucune?(\s+(objections?|ecarts?|defauts?|reserves?))?|rien(\s+a\s+signaler)?|neant|n\/?a|non|ras)\s*[.!]?$/

function normaliser(ligne: string): string {
  return ligne
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
}

/**
 * UNE REMARQUE DE FORME NE BLOQUE PAS ; UN EFFET DE COMPORTEMENT OU DE TEST BLOQUE TOUJOURS.
 *
 * fix-ok: run build-fais-accepter-plusieurs-kaizen-mw7icgfg (2026-11-08) — le juge a refusé huit fois la
 * même livraison. Le blocage tenait à un bandeau de fichier de test et à un titre de test, à côté d'une
 * conversation nommée ignorée sans un mot, seule vraie défaillance. Mesure sur les 10 remarques
 * distinctes de ce run : 5 de forme, 5 qui touchent un comportement, un test ou un fait faux.
 *
 * Lexical et conservateur : une remarque n'est de forme que si elle NOMME une forme (commentaire,
 * bandeau, titre, accord, formulation, libellé) et qu'aucun mot d'effet n'y figure (lit, rend, ignore,
 * compte, passe, « aucun test », « faux »…). Le doute bloque. Un MAJEUR et une puce sans étiquette
 * bloquent toujours : seul un MINEUR peut redescendre.
 */
const NOMME_UNE_FORME =
  /\b(commentaires?|bandeaux?|titres?|accords?|formulations?|libelles?|orthographe|intitules?)\b/
// « passe » et « passes » au sens de nom (« les passes intermédiaires », « une passe », « trois passes »)
// ne sont pas un effet : ils suivent un déterminant ou un nombre. Ailleurs « passe » peut être un verbe :
// le doute bloque. Les formes verbales (« le test passe », « trois passent ») restent des effets.
const PORTE_UN_EFFET =
  /\b(lit|lisent|ignore\w*|rend|rendent|rendu|attach\w*|disparai\w*|disparu|appel\w*|compte\w*|casse\w*|plante\w*|echou\w*|echec|rouge\w*|faux|fausse?s?|(?<!\b(?:les|des|de|ces|mes|tes|ses|nos|vos|leurs|autres|plusieurs|quelques|aux|une|cette|chaque|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|\d+)\s+)passes?|passe(?!s?\b)\w*|manqu\w*|bloqu\w*|aucun test\w*|sans test\w*|pas de test\w*|code de sortie)\b/

// « compte rendu » nomme le document que chaque lot doit écrire : ni « compte » ni « rendu » n'y est un
// effet. Le juge le cite donc souvent, et sans cette exception une remarque de forme sur ce document
// bloquait à tous les passages. Le verbe (« le banc en compte 9 ») et un effet écrit à côté restent pris.
const NOM_COMPTE_RENDU = /\bcomptes?[\s-]+rendus?\b/g

// « test de rendu », « moteur de rendu » : après « de » sans article, « rendu » qualifie un autre nom,
// ce n'est pas le participe (« le serveur a rendu »). Sans cette exception, une remarque de forme sur un
// test de rendu bloquait à chaque relecture, et aucune réparation du livrable ne pouvait la lever.
// « le rendu », « du rendu » restent pris : ils peuvent désigner ce que l'utilisateur voit, et le doute bloque.
const NOM_DE_RENDU = /\bde\s+rendus?\b/g

function porteUnEffet(normalisee: string): boolean {
  return PORTE_UN_EFFET.test(normalisee.replace(NOM_COMPTE_RENDU, ' ').replace(NOM_DE_RENDU, ' '))
}

/**
 * Une remarque qui ne touche que la forme : une forme nommée, et aucun effet. Un écart de périmètre
 * (« ÉTENDUE — ») ne l'est jamais : une partie de la demande manque, ce n'est pas un mot mal placé.
 */
export function remarqueDeForme(texte: string): boolean {
  const normalisee = normaliser(texte)
  if (/^\**\s*etendue\b/.test(normalisee)) return false
  return NOMME_UNE_FORME.test(normaliser(horsCitations(texte))) && !porteUnEffet(normalisee)
}

/**
 * LE JUGE DIT LUI-MÊME QUE LA REMARQUE N'EMPÊCHE PAS DE LIVRER : « c'est acceptable », « sans effet sur
 * la conclusion ». Mesuré le 2026-12-03 : deux VALIDE notés 80 et 84 ont fini rouges sur un seul
 * « OK: forme — » chacun, où le détecteur d'effet avait lu « le serveur les rend » et « le manque est
 * signalé au chef ». Le détecteur reste lexical ; l'acceptation écrite par le juge est le seul signal
 * qui le contredit sans deviner. Une acceptation niée (« pas acceptable », « pas du tout acceptable »)
 * ne compte pas, ni un effet borné à autre chose que le verdict (« sans effet sur le dépôt »).
 */
const ACCEPTEE_PAR_LE_JUGE =
  /\bacceptables?\b|\bsans (?:effet|consequence|incidence) sur (?:la conclusion|le verdict|le resultat|la livraison)\b/
const ACCEPTATION_NIEE = /\b(?:pas|plus|jamais|guere|peu|non)\b[^.;:!?]{0,24}\bacceptables?\b/

function accepteeParLeJuge(texte: string): boolean {
  const normalisee = normaliser(horsCitations(texte))
  return ACCEPTEE_PAR_LE_JUGE.test(normalisee) && !ACCEPTATION_NIEE.test(normalisee)
}

/** « OK: forme — » qui porte un effet, mais que le juge accepte : un avertissement, pas un refus. */
function okDeFormeAccepte(gravite: string, texte: string): boolean {
  return /^ok$/i.test(gravite) && /^forme\s*[—–-]/i.test(texte) && accepteeParLeJuge(texte)
}

/**
 * Une puce étiquetée bloque-t-elle ? MAJEUR oui. MINEUR oui, sauf une remarque de forme. OK non, sauf
 * « OK: forme — » qui porte un effet : le juge ne déclasse pas un défaut en simple constat de forme —
 * à moins d'écrire qu'il l'accepte (`okDeFormeAccepte`). Un MINEUR dit acceptable reste un défaut :
 * le juge a choisi l'étiquette qui demande une réparation.
 */
function bloqueLaPuceEtiquetee(gravite: string, texte: string): boolean {
  if (/^ok$/i.test(gravite))
    return (
      /^forme\s*[—–-]/i.test(texte) &&
      porteUnEffet(normaliser(texte)) &&
      !okDeFormeAccepte(gravite, texte)
    )
  return !(gravite.toUpperCase() === 'MINEUR' && remarqueDeForme(texte))
}

/**
 * Les objections CONCRÈTES d'un texte de verdict, section `OBJECTIONS:` seulement.
 * Rend `[]` quand il n'y a pas de section, qu'elle est vide, ou qu'elle dit « aucune ».
 */
export function objectionsDuJuge(text: string, toutesGravites = false): string[] {
  return objectionsClassees(text, toutesGravites).map((o) => o.texte)
}

/**
 * Une puce de la section `OBJECTIONS:`. `index` = sa ligne dans le texte ; `enLigne` = la forme
 * « OBJECTIONS: X » ; `bloquante` = retenue par `objectionsDuJuge` sans `toutesGravites`.
 */
interface PuceDuJuge {
  gravite: string | null
  texte: string
  index: number
  enLigne: boolean
  retrait: number
  bloquante: boolean
  /** MINEUR de forme, ou OK de forme que le juge accepte : notée, elle ne bloque pas. */
  forme: boolean
}

/** Les objections de `objectionsDuJuge`, avec la gravité retenue (MAJEUR/MINEUR/OK, ou `null` = puce nue). */
function objectionsClassees(text: string, toutesGravites: boolean): PuceDuJuge[] {
  const puces = pucesDuJuge(text)
  return toutesGravites ? puces : puces.filter((p) => p.bloquante)
}

/**
 * Les remarques à CONSERVER dans le résultat : les bloquantes, plus les MINEUR de forme. Une remarque
 * de forme ne bloque pas, mais elle reste écrite : la relecture seule et la mémoire du juge la gardent.
 */
export function objectionsNotees(text: string): string[] {
  return pucesNotees(text).map((p) => p.texte)
}

function pucesNotees(text: string): PuceDuJuge[] {
  return pucesDuJuge(text).filter((p) => p.bloquante || p.forme)
}

/** Toutes les puces de la section `OBJECTIONS:`, chacune avec ce qui la rend bloquante ou non. */
function pucesDuJuge(text: string): PuceDuJuge[] {
  /*
   * DANS UN VERDICT QUI PORTE DEJA UNE PUCE `MAJEUR:`, UNE PUCE NUE N'EST PAS UN DEFAUT MAJEUR.
   *
   * fix-ok: tour 8bc214db-8c48-4a29-880d-1ef4c4391d1f - verdict AGREGE d'un panel :
   * `verdictPanelValide` etiquette MAJEUR les seules puces du membre qui vote DEFAUT, et laisse
   * NUES celles des membres APPROBATEURS. La regle "non etiquete = majeur" retenait alors TOUT :
   * le controle de 09:53:28.450 a recopie en "Promis mais pas fait" des verifications REUSSIES
   * ("les 11 commits existent bien... 240 sur 240, code de sortie 0", "les 7 tests passent
   * maintenant"), noyant le vrai motif. Des qu'un MAJEUR est present, le juge a etiquete ce qui
   * bloque : les puces nues sont des constats.
   */
  const aUnMajeur = PUCE_MAJEUR.test(text ?? '')
  const lignes = (text ?? '').split(/\r?\n/)
  const objections: PuceDuJuge[] = []
  let dansLaSection = false
  /*
   * fix-ok: run-0940cc5e0fcd-1 (2026-09-26) reparation 13 — le juge rend VALIDE 86 ; sa puce
   * « OK: Chaque correction annoncee existe dans le code : » porte 9 sous-puces indentees, sans etiquette
   * propre, donc retenues comme objections : le controle final en a recite 8 en « Promis mais pas fait »
   * et masque les 4 MINEUR. Mesure : objections.mineur.test.ts rouge (2/5) avant, vert apres.
   * Une sous-puce (plus indentee que la puce precedente) herite donc de l'etiquette de sa parente.
   */
  let parente: { retrait: number; etiquette: string | null } | null = null
  // Sous un titre libre (`TITRE_LIBRE`) : seules les puces étiquetées restent des objections.
  let sousUnTitreLibre = false
  for (const [index, ligne] of lignes.entries()) {
    // Les questions au build ne sont pas des objections : leur entête ferme la section.
    if (ENTETE_QUESTIONS.test(ligne)) {
      dansLaSection = false
      continue
    }
    if (ENTETE_OBJECTIONS.test(ligne)) {
      dansLaSection = true
      sousUnTitreLibre = false
      parente = null
      // Forme en ligne : « OBJECTIONS: aucune » ou « OBJECTIONS: X ».
      const reste = ligne.replace(ENTETE_OBJECTIONS, '').trim()
      if (reste && !VIDE.test(normaliser(reste)))
        objections.push({
          gravite: null,
          texte: reste,
          index,
          enLigne: true,
          retrait: 0,
          bloquante: true,
          forme: false
        })
      continue
    }
    if (!dansLaSection) continue
    if (!ligne.trim()) continue
    if (!PUCE.test(ligne) && AUTRE_SECTION.test(ligne)) {
      dansLaSection = false
      continue
    }
    if (!PUCE.test(ligne) && TITRE_LIBRE.test(ligne)) {
      sousUnTitreLibre = true
      parente = null
      continue
    }
    if (!PUCE.test(ligne)) continue
    const contenu = ligne.replace(PUCE, '').trim()
    if (!contenu) continue
    if (VIDE.test(normaliser(contenu))) continue
    // fix-ok: tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb (reparation 3) — un VALIDE 74 dont les puces
    // etaient des constats (« 54 sur 54 passent ») ou des reserves mineures devenait « Promis mais pas fait ».
    // Saisie ts 1789462078031 : le tour finit quand il n'y a plus de defaut MAJEUR. Non etiquete = majeur.
    const etiquette = ETIQUETTE.exec(contenu)
    const retrait = (/^\s*/.exec(ligne)?.[0] ?? '').replace(/\t/g, '    ').length
    const sousPuce = !etiquette && parente !== null && retrait > parente.retrait
    const gravite = etiquette ? etiquette[1] : sousPuce && parente ? parente.etiquette : null
    if (!sousPuce) parente = { retrait, etiquette: etiquette ? etiquette[1] : null }
    if (sousUnTitreLibre && !gravite && !GRAVITE_ANNONCEE.test(contenu)) continue
    // Etiquette bornee au VALIDE : sur un refus, MINEUR/OK ne masquent pas les raisons (reparation 4).
    // fix-ok: (2026-09-24) — run kaizen-…-mufvgag5 clos « succeeded » sur un VALIDE 82 dont
    // une puce MINEUR etait un vrai trou (drapeau `orientation` jamais transmis par run-pilot-chat.ts).
    // Decision utilisateur : tout defaut du juge, meme MINEUR, bloque la cloture verte. Seul OK passe.
    // Exception voulue par l'utilisateur (2026-11-08) : un MINEUR qui ne porte que sur la forme est
    // noté sans bloquer. Un MAJEUR ou une puce nue bloque toujours (voir bloqueLaPuceEtiquetee).
    const texte = etiquette ? contenu.slice(etiquette[0].length).trim() : contenu
    const bloquante = gravite ? bloqueLaPuceEtiquetee(gravite, texte) : !aUnMajeur
    objections.push({
      gravite: gravite ? gravite.toUpperCase() : null,
      texte,
      index,
      enLigne: false,
      retrait,
      bloquante,
      forme:
        !!gravite &&
        ((gravite.toUpperCase() === 'MINEUR' && remarqueDeForme(texte)) ||
          (okDeFormeAccepte(gravite, texte) && porteUnEffet(normaliser(texte))))
    })
  }
  return objections
}

/**
 * Tous les MINEUR du verdict quand ce qui bloque n'est QUE des MINEUR, `[]` sinon. Ceux de forme ne
 * comptent pas dans la décision, mais sont rendus avec les autres : le travail part sans nouveau
 * passage, c'est la dernière occasion de les montrer à l'utilisateur.
 *
 * `okCompris` : un « OK: forme — » qui bloque pèse moins qu'un MINEUR. Sur un `/scout`, où un MINEUR
 * ne relance rien, il ne doit pas relancer scout + juge ; il est rendu comme une réserve.
 */
function mineursSeuls(text: string, okCompris = false): string[] {
  const puces = pucesDuJuge(text)
  const bloquantes = puces.filter((p) => p.bloquante)
  const legere = (p: PuceDuJuge): boolean =>
    p.gravite === 'MINEUR' || (okCompris && p.gravite === 'OK')
  if (bloquantes.length === 0 || !bloquantes.every(legere)) return []
  return puces.filter((p) => p.bloquante || p.gravite === 'MINEUR').map((p) => p.texte)
}

/**
 * UN /scout NOMMÉ NE PAIE PAS UN NOUVEAU PASSAGE POUR DES OBJECTIONS MINEUR SEULES.
 *
 * fix-ok: tour a0d81c84 (2026-10-15, run scout-nouvelles-ameliorations-induites-mv9ia9nw) —
 * 7 juges et 6 passages de scout, 23 min, ~8,8 $. Seul le 1er verdict portait un MAJEUR ; les
 * verdicts 2 à 6 ne portaient QUE des MINEUR (« 10 fichiers » au lieu de 22, « cinq vérifications »
 * au lieu de six) et relançaient chacun scout + juge (~5,6 $). Une liste de pistes est un livrable
 * OUVERT : chaque correction ajoute des ancres `fichier:ligne`, donc de nouvelles prises pour un
 * MINEUR, et le frein « même refus » ne mord jamais puisque l'objection change à chaque passage.
 *
 * Décision utilisateur : sur un `/scout` nommé, des MINEUR seuls deviennent des RÉSERVES : elles ne
 * bloquent plus, et le scout les corrige UNE fois sans nouveau juge (`correction-reserves-scout.ts`).
 * La règle (« tout MINEUR bloque ») reste entière partout ailleurs, et d'abord sur build.
 *
 * Rend leurs textes quand TOUTES les objections bloquantes sont étiquetées MINEUR (ou OK), `[]`
 * sinon : un MAJEUR, une puce nue (comptée MAJEUR) ou un refus sans objection gardent le blocage.
 */
export function reservesMineuresDuScout(phaseNommee: string | undefined, text: string): string[] {
  return phaseNommee === 'scout' ? mineursSeuls(text, true) : []
}

/**
 * AU FREIN DU REFUS RÉPÉTÉ, DES MINEUR SEULS SONT DES RÉSERVES, PAS UN ÉCHEC.
 *
 * Mesuré sur les runs du 03 au 10/11/2026 : 42 arrêtés par « le même refus est revenu 3 fois de
 * suite ». Sur une grande part, le dernier verdict ne portait que des MINEUR, avec des notes de 80 à
 * 86 et parfois « VALIDE » en première ligne ; le build les corrigeait, le juge en relevait d'autres,
 * et le frein rendait rouge et non intégré un travail que le juge trouvait bon.
 *
 * « Tout MINEUR bloque » reste vrai : chaque MINEUR relance une réparation. Mais quand le frein mord
 * et qu'il ne reste QUE des MINEUR, rejouer ne converge plus et jeter le travail coûte plus que ces
 * remarques : il est livré, les réserves écrites sous le résultat.
 *
 * Rend les textes des MINEUR, `[]` sinon : un MAJEUR, une puce nue, un refus sans objection et un
 * écart d'étendue (une partie de la demande manque) gardent le blocage.
 */
export function reservesMineuresAuFrein(text: string): string[] {
  const reserves = mineursSeuls(text)
  return reserves.some((texte) => /^\**\s*etendue\b/.test(normaliser(texte))) ? [] : reserves
}

/**
 * UNE RELECTURE SEULE QUI A NOMMÉ CE QU'ELLE A VU EST LIVRÉE (piste 5).
 *
 * Mesuré : quatre `/judge` sans autre phase ont fini
 * « Gate BLOQUÉ: Promis mais pas fait : « Objection du juge : … » » et `status: red`. Or la demande
 * était la relecture, et l'orchestrateur le dit déjà (« aucune réparation : la demande nomme le juge
 * seul, son verdict est la réponse »). Ses objections ne sont pas des promesses non tenues : elles
 * disent que le travail RELU est défectueux.
 *
 * Rend ces objections (gravité comprise) quand le juge a REFUSÉ en les nommant, `[]` sinon : une
 * autre phase nommée, une phase d'exécution jouée, un VALIDE (déjà vert), ou un refus SANS objection
 * (« aucun juge n'a répondu », quorum non atteint) — ce dernier n'est pas une relecture, il reste
 * bloqué. Les deux informations restent séparées : la relecture livrée fixe le statut, les défauts
 * du travail relu sont écrits en tête du résultat (`resultatDeRelectureSeule`), et la calibration
 * du juge garde son vote réel.
 */
export function defautsDeLaRelectureSeule(
  phaseNommee: string | undefined,
  phasesExecutees: number,
  text: string
): string[] {
  if (phaseNommee !== 'judge' || phasesExecutees > 0) return []
  if (!refusEcritParLeJuge(text)) return []
  return pucesNotees(text).map((o) =>
    o.gravite ? `${o.gravite}: ${o.texte}` : o.texte
  )
}

/**
 * La ligne de Journal du RUN.md d'une relecture livrée avec défauts : elle remplace « Juge: validé
 * — clôture autorisée », qui contredisait le verdict affiché (objection du juge).
 */
export function ligneDeJournalDeRelecture(defauts: readonly string[], cout: string): string {
  const nombre = `${defauts.length} objection${defauts.length > 1 ? 's' : ''}`
  return `Relecture livrée — le travail relu a des défauts (${nombre}), rien n'a été corrigé (${cout}).`
}

/** Le verdict d'une relecture seule, précédé de ce qu'il veut dire pour le travail relu. */
export function resultatDeRelectureSeule(verdict: string, defauts: readonly string[]): string {
  if (defauts.length === 0) return verdict
  const nombre = `${defauts.length} objection${defauts.length > 1 ? 's' : ''}`
  return (
    `Relecture livrée — le travail relu a des défauts (${nombre} ci-dessous). ` +
    `Une relecture ne corrige rien : rien n'a été modifié.\n\n${verdict}`
  )
}

/** Nombre maximal de réserves recopiées dans le résultat, et longueur de chacune (même borne que la DoD). */
const RESERVES_MAX = 8
const RESERVE_LONGUEUR_MAX = 500

/**
 * Ce que sont devenues les réserves : `corrigees` — reprises dans la liste par le scout, sans nouvelle
 * relecture ; `au-frein` — livrées après des réparations qui ne convergeaient plus ; `non-corrigees` —
 * leur correction n'a pas pu se faire.
 */
export type SortDesReserves = 'non-corrigees' | 'au-frein' | 'corrigees'

/**
 * Le résultat rendu à l'utilisateur, suivi des réserves du juge en section dédiée ; intact sans réserve.
 * Corrigées, elles tiennent en une ligne : les recopier ferait relire des défauts qui n'y sont plus.
 */
export function resultatAvecReservesDuJuge(
  resultat: string,
  reserves: readonly string[],
  sort: SortDesReserves = 'non-corrigees'
): string {
  if (reserves.length === 0) return resultat
  if (sort === 'corrigees') {
    const nombre =
      reserves.length > 1
        ? `${reserves.length} remarques mineures du juge ont été reprises`
        : '1 remarque mineure du juge a été reprise'
    return `${resultat}\n\n_${nombre} par le scout dans cette liste. Cette dernière version n'a pas été relue._`
  }
  const puces = reserves
    .slice(0, RESERVES_MAX)
    .map((r) => `- ${r.length > RESERVE_LONGUEUR_MAX ? `${r.slice(0, RESERVE_LONGUEUR_MAX)}…` : r}`)
  const pourquoi = sort === 'au-frein'
    ? 'Le juge les a classées MINEUR. La réparation a été rejouée plusieurs fois sans les épuiser : le travail est livré, ces remarques restent à traiter si elles comptent pour toi.'
    : "Le juge les a classées MINEUR. Le scout n'a pas pu les corriger : vérifie-les avant d'agir sur la piste concernée."
  return `${resultat}\n\n## Réserves du juge (non corrigées)\n${pourquoi}\n${puces.join('\n')}`
}

const MARQUE_TEST = /\bTEST:/g

/**
 * Les `| TEST: <fichier> | <commande>` d'UNE objection, dans l'ordre. Un reproche peut en porter
 * plusieurs : le lecteur d'avant n'en gardait qu'un et collait le suivant dans sa commande.
 * La commande garde tout ce qui la suit jusqu'au prochain `TEST:` (un `| rm …` final compris), pour
 * que la vérification de forme du rejeu le voie.
 */
export function testsDeLObjection(objection: string): { fichier: string; commande: string }[] {
  const marques = [...objection.matchAll(MARQUE_TEST)]
  const tests: { fichier: string; commande: string }[] = []
  for (const [rang, marque] of marques.entries()) {
    const debut = (marque.index ?? 0) + marque[0].length
    const fin = marques[rang + 1]?.index ?? objection.length
    const segment = objection.slice(debut, fin).replace(/\s*\|?\s*$/, '')
    const separateur = segment.indexOf('|')
    if (separateur < 0) continue
    const fichier = segment.slice(0, separateur).trim()
    const commande = segment.slice(separateur + 1).trim()
    if (fichier && commande) tests.push({ fichier, commande })
  }
  return tests
}

/**
 * Les tests exécutables joints par le juge (`| TEST: <fichier> | <commande>`) à ses objections
 * BLOQUANTES seulement : le `TEST:` d'une puce OK ne relance rien. Piste 2 /build :
 * la réparation repartait d'une prose ; elle reçoit désormais l'échec à faire passer.
 */
export function testsDuJuge(text: string): { fichier: string; commande: string }[] {
  return objectionsDuJuge(text).flatMap((objection) => testsDeLObjection(objection))
}

/**
 * LE JUGE REJOUE SES PROPRES REPROCHES AVANT QU'ILS NE BLOQUENT.
 *
 * Un `TEST:` joint à un reproche n'était qu'une consigne transmise à la réparation : personne ne
 * lançait la commande. Un juge pouvait donc bloquer la clôture, et relancer build + nettoyage +
 * juge, sur un test qui passe déjà. Le rejeu la lance en trois temps, dans la copie du run :
 *  1. la forme : exactement `npx vitest run <chemins>`, sans option, chaque chemin relatif, sans
 *     `..`, finissant par `.test.ts` ou `.test.mjs`, le fichier du `TEST:` parmi eux. La commande
 *     est écrite par le juge, donc c'est une donnée : `refusGitDestructeur` ne bloque pas un `rm`,
 *     seule cette forme protège. Les scripts `node …` sont exclus : rien ne dit s'ils écrivent ;
 *  2. la liste exacte : `vitest list --filesOnly <chemins>` doit rendre ces chemins, ni plus ni
 *     moins. vitest prend un chemin pour un morceau de nom (mesuré : `juge.test.ts` → 11 fichiers ;
 *     un fichier absent → sortie vide, code 0). Sans ce temps, `run` sur un fichier absent sort en
 *     code 1 et « confirme » un reproche que rien n'a reproduit ;
 *  3. le rejeu, avec `CI=1` : vitest n'écrit alors aucun instantané.
 * Code 0 pour TOUS les `TEST:` d'un reproche → « non reproduit » : sa puce passe en `OK:`, reste
 * affichée, et ne bloque plus. Tout autre cas → le reproche reste bloquant comme avant, et son
 * étiquette part dans le résultat du rejeu.
 * Un `DEFAUT:` écrit par le juge n'est pas levé : le code écarte un reproche que son propre test
 * dément, il ne renverse pas un vote.
 *
 * fix-ok: un TEST: du juge n'était jamais exécuté (seuls `consigneTestsDuJuge` et les empreintes le
 * lisaient) ; objections-juge.rejeu.test.ts rouge 41/41 avant ce code, vert après.
 */
export type EtiquetteDuRejeu =
  | 'confirmé'
  | 'non reproduit'
  | 'non rejoué — aucune commande'
  | 'non rejoué — commande refusée'
  | 'non rejoué — fichier absent'
  | 'non rejoué — chemin ambigu'
  | 'non rejoué — délai dépassé'
  | 'non rejoué — lancement impossible'
  | 'non rejoué — liste impossible'
  | 'non rejoué — trop de tests'

export interface SortieDuRejeu {
  /** Faux = vitest n'a pas pu démarrer. */
  lancee: boolean
  code: number | null
  sortie: string
  delaiDepasse: boolean
}

/** Lance vitest avec ces arguments (`list …` ou `run …`) dans `racine`, coupé après `delaiMs`. */
export type ExecuteurDuRejeu = (
  args: readonly string[],
  racine: string,
  delaiMs: number
) => Promise<SortieDuRejeu>

export interface RejeuDuReproche {
  objection: string
  etiquette: EtiquetteDuRejeu
}

/** Délais fixes : le démarrage de vitest, plus 20 s par test (`vitest.config.ts`). */
export const DELAI_LISTE_MS = 60_000
export const DELAI_REJEU_MS = 120_000
/** Au-delà, un verdict ferait attendre la clôture plusieurs minutes : les suivants restent bloquants. */
export const REJEUX_MAX = 8

const COMMANDE_REJOUABLE = /^npx\s+vitest\s+run\s+(\S.*)$/
/** Enchaînement, redirection, substitution, joker, guillemet : rien de tout cela n'est un chemin. */
const CARACTERE_INTERDIT = /[;&|$`<>(){}[\]*?!~%^"'\r\n]/
const CHEMIN_DE_TEST = /\.test\.(?:ts|mjs)$/
/** Une ligne de `vitest list --filesOnly` : « [projet] chemin ». Le reste (avertissements) est ignoré. */
const LIGNE_DE_LISTE = /^\s*(?:\[[^\]]*\]\s*)?(\S.*\.(?:test|spec)\.[cm]?[jt]sx?)\s*$/

function versBarres(chemin: string): string {
  return chemin
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
}

function estAbsolu(chemin: string): boolean {
  return /^[a-z]:/i.test(chemin) || chemin.startsWith('/')
}

/** Le fichier du `TEST:`, relatif à la racine ; un absolu n'est admis que DANS la racine. */
function fichierDuTest(brut: string, racine: string): string | null {
  const fichier = versBarres(brut)
  if (!estAbsolu(fichier)) return fichier
  const base = versBarres(racine).replace(/\/+$/, '')
  if (!fichier.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return null
  return fichier.slice(base.length + 1)
}

/** Les chemins à rejouer si la commande a la forme unique permise ; `null` sinon (jamais lancée). */
export function cheminsRejouables(
  fichier: string,
  commande: string,
  racine: string
): string[] | null {
  if (CARACTERE_INTERDIT.test(commande)) return null
  const forme = COMMANDE_REJOUABLE.exec(commande.trim())
  if (!forme) return null
  const chemins: string[] = []
  for (const brut of forme[1].trim().split(/\s+/)) {
    if (brut.startsWith('-')) return null
    const chemin = versBarres(brut)
    if (estAbsolu(chemin)) return null
    if (chemin.split('/').some((segment) => segment === '..' || segment === '')) return null
    if (!CHEMIN_DE_TEST.test(chemin)) return null
    if (!chemins.includes(chemin)) chemins.push(chemin)
  }
  const cible = fichierDuTest(fichier, racine)
  if (cible === null || !chemins.includes(cible)) return null
  return chemins
}

/** L'environnement du rejeu : `CI=1` (aucun instantané écrit), l'exécutable de l'app en mode Node. */
export function environnementDuRejeu(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    CI: '1',
    ELECTRON_RUN_AS_NODE: '1',
    NO_COLOR: '1',
    // Hors de la file des tests : y attendre une place dépasserait le délai court du rejeu.
    AUTOWIN_PLACES_DE_TESTS: '0'
  }
  // Sous CI, vitest n'écrit d'instantané que si UPDATE_SNAPSHOT est posé.
  delete env.UPDATE_SNAPSHOT
  return env
}

/**
 * Le vitest de la copie du run, lancé avec l'exécutable de l'app en mode Node et hors du fil
 * principal, comme le typage d'avant publication (`typage-avant-publication.ts`) : aucun shell, aucun
 * `node` attendu sur le PATH.
 */
export const executeurVitest: ExecuteurDuRejeu = async (args, racine, delaiMs) => {
  const entree = join(racine, 'node_modules', 'vitest', 'vitest.mjs')
  if (!existsSync(entree)) {
    return {
      lancee: false,
      code: null,
      sortie: `vitest introuvable : ${entree}`,
      delaiDepasse: false
    }
  }
  try {
    const { stdout, stderr } = await execFileHorsFil(process.execPath, [entree, ...args], {
      cwd: racine,
      env: environnementDuRejeu(),
      windowsHide: true,
      timeout: delaiMs,
      maxBuffer: 16 * 1024 * 1024
    })
    return { lancee: true, code: 0, sortie: `${stdout}${stderr}`, delaiDepasse: false }
  } catch (erreur) {
    const e = erreur as ErreurHorsFil
    const sortie = `${e.stdout ?? ''}${e.stderr ?? ''}`
    if (e.killed) return { lancee: true, code: null, sortie, delaiDepasse: true }
    // Un code TEXTE (ENOENT, EACCES…) : le processus n'a jamais démarré.
    if (typeof e.code === 'string' && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return { lancee: false, code: null, sortie: `${sortie}${e.message}`, delaiDepasse: false }
    }
    return { lancee: true, code: Number(e.code ?? 1) || 1, sortie, delaiDepasse: false }
  }
}

function fichiersListes(sortie: string): string[] {
  const fichiers = new Set<string>()
  for (const ligne of sortie.split(/\r?\n/)) {
    const m = LIGNE_DE_LISTE.exec(ligne)
    if (m) fichiers.add(versBarres(m[1]))
  }
  return [...fichiers]
}

/** Un `TEST:` de forme permise : la liste exacte, puis le rejeu. */
async function rejouerUnTest(
  chemins: readonly string[],
  racine: string,
  executer: ExecuteurDuRejeu
): Promise<EtiquetteDuRejeu> {
  try {
    const liste = await executer(['list', '--filesOnly', ...chemins], racine, DELAI_LISTE_MS)
    if (liste.delaiDepasse) return 'non rejoué — délai dépassé'
    if (!liste.lancee) return 'non rejoué — lancement impossible'
    if (liste.code !== 0) return 'non rejoué — liste impossible'
    const listes = fichiersListes(liste.sortie)
    if (listes.some((f) => !chemins.includes(f))) return 'non rejoué — chemin ambigu'
    if (chemins.some((c) => !listes.includes(c))) return 'non rejoué — fichier absent'
    const rejeu = await executer(['run', ...chemins], racine, DELAI_REJEU_MS)
    if (rejeu.delaiDepasse) return 'non rejoué — délai dépassé'
    if (!rejeu.lancee) return 'non rejoué — lancement impossible'
    return rejeu.code === 0 ? 'non reproduit' : 'confirmé'
  } catch {
    return 'non rejoué — lancement impossible'
  }
}

/** Un reproche est confirmé si un de ses tests échoue, non reproduit seulement si TOUS passent. */
function etiquetteDuReproche(resultats: readonly EtiquetteDuRejeu[]): EtiquetteDuRejeu {
  if (resultats.includes('confirmé')) return 'confirmé'
  if (resultats.every((r) => r === 'non reproduit')) return 'non reproduit'
  return resultats.find((r) => r !== 'non reproduit') ?? 'non rejoué — aucune commande'
}

/**
 * Rejoue les `TEST:` des reproches BLOQUANTS (voir `EtiquetteDuRejeu`) et rend le verdict où les
 * reproches non reproduits sont passés en `OK:`. Sans reproche levé, le texte rendu est l'original.
 */
export async function rejouerTestsDuJuge(
  text: string,
  racine: string,
  executer: ExecuteurDuRejeu = executeurVitest
): Promise<{ texte: string; rejeux: RejeuDuReproche[] }> {
  const puces = pucesDuJuge(text)
  const bloquantes = puces.filter((p) => p.bloquante)
  if (bloquantes.length === 0) return { texte: text, rejeux: [] }
  // Déjà passant (VALIDE, puces nues seules) : rejouer ne changerait rien.
  if (!refusEcritParLeJuge(text) && verdictAvecObjectionsPortees(text) === text) {
    return { texte: text, rejeux: [] }
  }
  const dejaJoues = new Map<string, EtiquetteDuRejeu>()
  const rejeux: RejeuDuReproche[] = []
  const levees = new Map<number, string>()
  for (const puce of bloquantes) {
    const tests = testsDeLObjection(puce.texte)
    if (tests.length === 0) {
      rejeux.push({ objection: puce.texte, etiquette: 'non rejoué — aucune commande' })
      continue
    }
    const resultats: EtiquetteDuRejeu[] = []
    for (const test of tests) {
      const chemins = cheminsRejouables(test.fichier, test.commande, racine)
      if (!chemins) {
        resultats.push('non rejoué — commande refusée')
        continue
      }
      const cle = chemins.join(' ')
      let resultat = dejaJoues.get(cle)
      if (resultat === undefined) {
        if (dejaJoues.size >= REJEUX_MAX) {
          resultats.push('non rejoué — trop de tests')
          continue
        }
        resultat = await rejouerUnTest(chemins, racine, executer)
        dejaJoues.set(cle, resultat)
      }
      resultats.push(resultat)
    }
    const etiquette = etiquetteDuReproche(resultats)
    rejeux.push({ objection: puce.texte, etiquette })
    if (etiquette === 'non reproduit') {
      levees.set(
        puce.index,
        `OK: non reproduit — le test du juge passe déjà (${tests.map((t) => `\`${t.commande}\``).join(', ')} rend 0) — `
      )
    }
  }
  if (levees.size === 0) return { texte: text, rejeux }
  /*
   * Chaque puce reçoit une étiquette EXPLICITE égale à son statut d'avant : lever le seul MAJEUR
   * rendrait sinon bloquantes les puces nues, que « non étiquetée = majeur » ne compte que sans
   * MAJEUR dans le verdict, et une sous-puce cesserait d'hériter de sa parente levée.
   */
  const lignes = text.split(/\r?\n/)
  for (const puce of puces) {
    const etiquette =
      levees.get(puce.index) ?? (puce.bloquante ? `${puce.gravite ?? 'MAJEUR'}: ` : 'OK: ')
    const ligne = `${' '.repeat(puce.retrait)}- ${etiquette}${puce.texte}`
    lignes[puce.index] = puce.enLigne ? `OBJECTIONS:\n${ligne}` : ligne
  }
  return { texte: lignes.join('\n'), rejeux }
}

/** La ligne du journal du run qui dit ce que le rejeu a fait ; vide si aucun reproche n'avait de `TEST:`. */
export function noteDuRejeuDuJuge(rejeux: readonly RejeuDuReproche[]): string {
  const joues = rejeux.filter((r) => r.etiquette !== 'non rejoué — aucune commande')
  if (joues.length === 0) return ''
  const detail = joues
    .map(
      (r) =>
        `« ${r.objection.length > 120 ? `${r.objection.slice(0, 120)}…` : r.objection} » → ${r.etiquette}`
    )
    .join(' ; ')
  return `Tests du juge rejoués avant de compter son verdict : ${detail}.`
}

/** La consigne de réparation tirée de `testsDuJuge` ; chaîne vide sans test (comportement inchangé). */
export function consigneTestsDuJuge(text: string): string {
  const tests = testsDuJuge(text)
  if (tests.length === 0) return ''
  return ` Tests du juge à faire passer SANS modifier le fichier de test : ${tests
    .map((t) => `\`${t.commande}\` (fichier ${t.fichier})`)
    .join(' ; ')}.`
}

/** Début du motif de refus « test du juge retouché » — reconnu par `arretDeLaReparation` (stopgate). */
export const PREFIXE_TEST_MODIFIE = 'Réparation refusée : le fichier de test désigné par le juge a été modifié'

/** Clé stable d'un fichier `TEST:` : relatif ou absolu, `\` ou `/`, même clé. */
function cleDuTest(fichier: string, racine: string): string {
  const abs = isAbsolute(fichier) ? fichier : resolve(racine, fichier)
  return abs.replace(/\\/g, '/').replace(/^([a-z]):/, (_, l: string) => `${l.toUpperCase()}:`)
}

/**
 * Empreinte (sha256) de chaque fichier `TEST:` désigné par le juge ; `null` si le fichier n'existe pas.
 * Piste 2 /build : la consigne « SANS modifier le fichier de test » n'était qu'une phrase.
 */
// fix-ok: la consigne « SANS modifier le fichier de test » (consigneTestsDuJuge) n'était qu'une phrase de prompt ; aucun code ne la faisait respecter (grep testsDuJuge = 1 seul site). Empreinte sha256 avant/après la réparation.
export function empreintesTestsDuJuge(text: string, racine: string): Record<string, string | null> {
  return empreintesDesFichiers(
    testsDuJuge(text)
      .filter(({ fichier }) => !estUneDoc(fichier))
      .map(({ fichier }) => cleDuTest(fichier, racine))
  )
}

/**
 * Une DOC désignée en `TEST:` n'est pas un test : c'est l'objet que le reproche demande de corriger
 * (« TEST: docs/x.md | grep -cP "\x07" docs/x.md »). La figer refusait toute correction.
 * fix-ok: cause mesurée — conv-2437 (lot 3 de plan-d1422f81, 10/12/2026) : la doc portait le défaut,
 * le juge l'a désignée en TEST:, et la réparation a été refusée trois fois (« fichier de test désigné modifié »).
 */
function estUneDoc(fichier: string): boolean {
  return /\.(md|markdown|txt|rst|adoc)$/i.test(fichier.trim())
}

/** Empreinte sha256 de chaque chemin ABSOLU donné (clés de `empreintesTestsDuJuge`) ; `null` si absent. */
export function empreintesDesFichiers(cles: string[]): Record<string, string | null> {
  const empreintes: Record<string, string | null> = {}
  for (const cle of cles) {
    try {
      empreintes[cle] = createHash('sha256').update(readFileSync(cle)).digest('hex')
    } catch {
      empreintes[cle] = null
    }
  }
  return empreintes
}

/**
 * Motifs de refus : un fichier `TEST:` qui EXISTAIT avant la réparation et a changé après.
 * Un fichier absent avant n'est pas protégé : le créer peut être le travail demandé.
 */
export function motifsTestModifie(
  avant: Record<string, string | null>,
  apres: Record<string, string | null>
): string[] {
  const motifs: string[] = []
  for (const [cle, empreinte] of Object.entries(avant)) {
    if (empreinte === null) continue
    if (cle in apres && apres[cle] === empreinte) continue
    motifs.push(`${PREFIXE_TEST_MODIFIE} (${cle}) — il fallait le faire passer sans le toucher.`)
  }
  return motifs
}

/**
 * Un verdict d'approbation QUI PORTE des objections n'est pas une clôture : il devient un refus
 * lisible, avec ses objections en raisons, pour que la réparation reparte dessus.
 */
/**
 * La DoD que le contrôle final reçoit d'un verdict : UNE case par objection, libellée.
 *
 * Mesuré, tour 24e29815-0cbd-4310-8cda-93207e237015 : le juge rendait « VALIDE / SCORE 70 /
 * OBJECTIONS: … » (donc rouge), mais le contrôle recevait une case muette. Ses motifs restaient
 * « Échec déjà déclaré ; Promis mais pas fait : 1 point(s) » : le build de réparation (08:45:37) a
 * lu ces motifs comme « mes propres réserves » et n'a rien changé, puis l'arrêt « même refus 2 fois »
 * a coupé alors que les objections, elles, avaient changé (score 70 → 68). Nommer chaque objection
 * les met dans le refus : la réparation les voit, et un refus n'est « figé » que si elles le sont.
 */
export function dodDuVerdict(
  ok: boolean,
  text: string
): Array<{ checked: boolean; hasContent: true; label?: string }> {
  if (ok) return [{ checked: true, hasContent: true }]
  const majeures = objectionsDuJuge(text)
  // Refus sans puce MAJEUR : les MINEUR/OK deviennent les raisons, jamais une case muette (reparation 4).
  // Fallback MINEUR/OK reserve au juge qui REFUSE : sur un VALIDE rouge pour une autre raison (preuve),
  // ses reserves mineures masquaient la vraie cause (tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb, reparation 8).
  const jugeRefuse = refusEcritParLeJuge(text)
  const objections = (majeures.length ? majeures : jugeRefuse ? objectionsDuJuge(text, true) : []).slice(0, 8)
  if (objections.length === 0) return [{ checked: false, hasContent: true }]
  /*
   * Un juge qui a VALIDE n'a rien promis : ses puces sont des reserves, parfois meme des constats
   * de verification REUSSIE. Les recopier une a une dans « Promis mais pas fait » accuse le travail
   * de defauts que le juge n'a pas retenus, et noie le VRAI motif (ici : echec amont).
   *
   * fix-ok: tour 8bc214db-8c48-4a29-880d-1ef4c4391d1f — les 4 appels du juge (ts 09:44:57.329,
   * 09:48:05.122, 09:51:14.024, 09:53:28.437) rendent VALIDE 72-74, et le controle de 09:53:28.450
   * affiche 6 « Objection du juge » en promesses non tenues, dont « les 11 commits existent bien…
   * 240 sur 240, code de sortie 0 » et « les 7 tests passent maintenant ». Le blocage reste (une case
   * non cochee), mais il est dit pour ce qu'il est : des reserves sur un verdict approbateur.
   */
  if (!jugeRefuse && /\bVALIDE\b/i.test(text ?? '') && verdictAvecObjectionsPortees(text) === text) {
    const listees = objections.slice(0, 3).join(' | ')
    return [
      {
        checked: false,
        hasContent: true as const,
        label: `Reserves du juge sur un verdict VALIDE (le blocage vient d'un autre motif) : ${
          listees.length > 300 ? `${listees.slice(0, 300)}…` : listees
        }`
      }
    ]
  }
  return objections.map((o) => ({
    checked: false,
    hasContent: true as const,
    label: `Objection du juge : ${o.length > 300 ? `${o.slice(0, 300)}…` : o}`
  }))
}

/**
 * Le juge a-t-il étiqueté AU MOINS UNE de ses puces (MAJEUR/MINEUR/OK) ?
 *
 * fix-ok: tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb (réparations 17 à 19) — le juge rend
 * « VALIDE / SCORE 72 » avec des puces NON étiquetées, dont de purs constats (« 284 tests, tous
 * verts »). Règle « non étiqueté = MAJEUR » : son propre VALIDE était retourné en DEFAUT, donc un
 * juge qui ignore le format ne pouvait JAMAIS clore, et le refus « Promis mais pas fait » recitait
 * ses constats à chaque passage. Le brief le lui demande depuis d8e8986a et il ne s'y plie pas
 * toujours : la consigne en prose ne suffit pas, il faut une règle déterministe.
 *
 * Elle reste étroite : dès que le juge étiquette UNE puce, il sait étiqueter, et une puce nue
 * reste MAJEUR. Une puce MAJEUR ou un `DEFAUT:` bloquent toujours.
 */
const PUCE_ETIQUETEE = /^\s*(?:[-*•]|\d+[.)])\s+\**\s*(?:MAJEUR|MINEUR|OK)\s*\**\s*:/im

function aucunePuceEtiquetee(text: string): boolean {
  return objectionsDuJuge(text, true).length > 0 && !PUCE_ETIQUETEE.test(text ?? '')
}

export function verdictAvecObjectionsPortees(text: string): string {
  const objections = objectionsDuJuge(text)
  if (objections.length === 0) return text
  if (refusEcritParLeJuge(text)) return text
  // Saisie ts 1789462078031 : le tour finit quand les juges n'ont plus de défaut MAJEUR.
  if (/\bVALIDE\b/i.test(text) && aucunePuceEtiquetee(text)) return text
  return `DEFAUT: objections du juge non levées (${objections.length})\n${text}`
}

/**
 * LE VERDICT AGRÉGÉ D'UN PANEL QUI PASSE NE JETTE PLUS LES OBJECTIONS DE SES MEMBRES.
 *
 * fix-ok: tour 6ba33167-9b16-4dbb-8a5f-fd40207ed80e — quatre passages de juge
 * (promptCalls ts 09:47:42.375, 09:50:30.425, 09:55:17.497, 09:58:16.977) rendent des objections
 * concrètes ; le chemin panel d'`orchestrator.ts` réduisait un quorum atteint au seul mot
 * « VALIDE ». Les objections des membres n'arrivaient donc NI à la réparation NI à l'utilisateur :
 * saisie ts 1789466353210 — « tu t'es arrêté alors que 3/4 des juges ont des objections ».
 *
 * Les puces sont recopiées TELLES QUELLES, étiquette comprise : une MAJEUR rouvre le verdict via
 * `verdictAvecObjectionsPortees`, des puces non étiquetées restent un VALIDE (pas de boucle sans fin).
 */
export type MembreDuPanel = string | { text: string; ok: boolean }

/**
 * UN MEMBRE QUI VOTE `DEFAUT:` RESTE UN DEFAUT, MEME MINORITAIRE.
 *
 * fix-ok: tour 6ba33167-9b16-4dbb-8a5f-fd40207ed80e — sur les 4 appels juge, celui de
 * promptCalls ts 09:55:17.497 rend « DEFAUT: le tour n'est pas fini en reussite / SCORE: 66 », les
 * 3 autres « VALIDE ». Le quorum passait et les puces du dissident etaient recopiees NUES : non
 * etiquetees = verdict clos (regle de PUCE_ETIQUETEE). Le tour se terminait donc sur un DEFAUT
 * explicite ignore — saisie ts 1789466353210, « tu t'es arrete alors que 3/4 des juges ont des
 * objections ». On etiquette MAJEUR les puces des seuls membres ayant vote DEFAUT : la reparation
 * repart, et un panel sans dissident garde le comportement precedent (pas de boucle sans fin).
 */
/*
 * fix-ok: tour 6ba33167-9b16-4dbb-8a5f-fd40207ed80e — les puces d'un membre APPROBATEUR
 * restaient nues, et la regle « non etiquete = MAJEUR » les retenait comme defauts : le controle
 * final recopiait en « Promis mais pas fait » des CONSTATS de verification reussie (reparation 2 :
 * « Les deux corrections existent et tiennent… 6 verts, code 0 »). Le vote du membre est connu ici :
 * un approbateur n'a declare aucun defaut, ses puces sont donc MINEUR, celles du dissident MAJEUR.
 */
function etiqueterSelonLeVote(puce: string, ok: boolean): string {
  if (PUCE_ETIQUETEE.test(`- ${puce}`)) return puce
  // MINEUR bloque desormais ; une puce NUE d'un approbateur est un constat -> OK.
  return ok ? `OK: ${puce}` : `MAJEUR: ${puce}`
}

/**
 * La note suit la regle de `noteDuJuge` : la plus basse des membres. Sans elle, deux juges donnant 91
 * et 84 rendaient ensemble un verdict sans note. Elle precede les objections, car une ligne `SCORE:`
 * ferme leur liste ; aucun membre ne note → aucune ligne inventee.
 */
export function verdictPanelValide(membresDuPanel: MembreDuPanel[]): string {
  const puces: string[] = []
  const notes: number[] = []
  for (const membre of membresDuPanel ?? []) {
    const texte = typeof membre === 'string' ? membre : membre.text
    const note = noteDuJuge(texte)
    if (note !== undefined) notes.push(note)
    const ok = typeof membre === 'string' ? true : membre.ok
    for (const brute of objectionsBrutesDuJuge(texte)) {
      const puce = etiqueterSelonLeVote(brute, ok)
      if (!puces.includes(puce)) puces.push(puce)
    }
  }
  const entete = notes.length > 0 ? `VALIDE\n\nSCORE: ${Math.min(...notes)}` : 'VALIDE'
  if (puces.length === 0) return entete
  return `${entete}\n\nOBJECTIONS:\n${puces.map((p) => `- ${p}`).join('\n')}`
}

/**
 * Les puces de la section OBJECTIONS, étiquette de gravité CONSERVÉE.
 * Un titre libre (`TITRE_LIBRE`) n'y écarte pas les puces nues : le vote du membre les étiquette
 * (OK s'il approuve, MAJEUR s'il refuse) ; les écarter ferait perdre au verdict agrégé les MAJEUR
 * d'un dissident qui a rangé ses reproches sous un titre.
 */
function objectionsBrutesDuJuge(text: string): string[] {
  const lignes = (text ?? '').split(/\r?\n/)
  const puces: string[] = []
  let dansLaSection = false
  for (const ligne of lignes) {
    // Même règle que `objectionsClassees` : une question d'un membre n'est pas une objection.
    if (ENTETE_QUESTIONS.test(ligne)) {
      dansLaSection = false
      continue
    }
    if (ENTETE_OBJECTIONS.test(ligne)) {
      dansLaSection = true
      const reste = ligne.replace(ENTETE_OBJECTIONS, '').trim()
      if (reste && !VIDE.test(normaliser(reste))) puces.push(reste)
      continue
    }
    if (!dansLaSection) continue
    if (!ligne.trim()) continue
    if (!PUCE.test(ligne) && (AUTRE_SECTION.test(ligne) || TITRE_SOURCES.test(ligne))) {
      dansLaSection = false
      continue
    }
    if (!PUCE.test(ligne)) continue
    const contenu = ligne.replace(PUCE, '').trim()
    if (!contenu || VIDE.test(normaliser(contenu))) continue
    puces.push(contenu)
  }
  return puces
}

/**
 * LES QUESTIONS AU BUILD D'UN VERDICT, telles que le juge les a écrites (étape 2).
 *
 * Section `QUESTIONS AU BUILD:` seulement, close par l'entête suivante comme OBJECTIONS. « aucune »
 * (ligne entière) vaut une section absente ; une puce vide ou faite d'espaces est COMPTÉE dans
 * `vides`, jamais posée. Le préfixe « QUESTION: » d'une puce est retiré. Ce lecteur ne décide rien :
 * la règle d'échange vit dans `gates/echange-questions-juge.ts`.
 */
export function questionsDuJuge(text: string): { questions: string[]; vides: number } {
  const questions: string[] = []
  let vides = 0
  let dansLaSection = false
  for (const ligne of (text ?? '').split(/\r?\n/)) {
    if (ENTETE_QUESTIONS.test(ligne)) {
      dansLaSection = true
      const reste = ligne.replace(ENTETE_QUESTIONS, '').trim()
      if (reste && !VIDE.test(normaliser(reste))) questions.push(reste)
      continue
    }
    if (!dansLaSection) continue
    if (ENTETE_OBJECTIONS.test(ligne) || (!PUCE.test(ligne) && AUTRE_SECTION.test(ligne))) {
      dansLaSection = false
      continue
    }
    // Une puce faite d'espaces : `PUCE` exige un blanc après le tiret, la ligne nue « - » aussi compte.
    if (/^\s*(?:[-*•]|\d+[.)])\s*$/.test(ligne)) {
      vides += 1
      continue
    }
    if (!PUCE.test(ligne)) continue
    const contenu = ligne.replace(PUCE, '').trim().replace(PREFIXE_QUESTION, '').trim()
    if (!contenu) {
      vides += 1
      continue
    }
    if (VIDE.test(normaliser(contenu))) continue
    questions.push(contenu)
  }
  return { questions, vides }
}

