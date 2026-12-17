import { INDICATEUR_CUMUL, NOTE_MIN_ALTERNATIVE } from '../../shared/prompt-suivant'
import { INTITULES_DE_CLOTURE } from '../../shared/rubriques-de-cloture'

// fix-ok: cause mesurée — redites de la constitution (changement de plan, agir plutôt que recommander) et règle de publication déjà tenue par shared/prompt-suivant.ts, lues dans le texte envoyé ; « dire vrai » reste ici en une phrase, car les deux appels du juge reçoivent ce style sans la constitution ; chaque test vérifie la règle à sa nouvelle place
// fix-ok: revue règle par règle (.autowin-tmp/conv-1649/revue-regles.md) — le chat recevait des phrases tenues ailleurs (relance des chemins complets, profil utilisateur, constitution) ou écrites pour les consignes de phase ; STYLE_TON reste identique pour les étapes de run, et la relance sans cible est jointe par agent-pilot/relance-sans-cible.ts
/** Style commun des sorties d'agents, sans modifier les protocoles de contrôle. */

/**
 * TON + langage simple + concision. Injecté à TOUTES les phases d'agent ET au chat.
 *
 * Ancrages (volontairement HORS de la chaîne injectée — justificatifs pour un humain qui relit,
 * pas des points de décision pour l'agent) :
 * - « parle comme à un collègue » : demande utilisateur du 2026-09-01 — « les termes employés
 *   sont trop poussés », « faut simplifier un max, que l'humain comprenne vite ».
 * - « changement de plan » : mesuré le 2026-09-02. « J'ai arrêté /skill à l'étape 1
 *   (cadrage du banc) » a produit au tour suivant « je comprend pas résume moi la situation » —
 *   un tour perdu.
 * - « chemin complet » : 2026-11-01 — « il est ou ? », « donne le path complet », puis
 *   « kaizen ca en vrai que des full path ». Le chat le contrôle aussi : `chemins-complets.ts`.
 * - « changement de plan » (Autonomie 5) et « agir plutôt que recommander » (réflexe 10) vivent
 *   dans la constitution, injectée avec ce profil au chat et aux étapes de run : il ne les redit
 *   pas. Seul le renvoi au réflexe 10 reste, dans la clôture du chat, sur la phrase de
 *   « 👉 Recommandé » : c'est là que la recommandation s'écrit.
 * - « simplifier porte sur les mots, jamais sur la preuve » reste ICI : les deux appels du juge
 *   reçoivent STYLE_TON sans la constitution, et ce contrepoids doit suivre l'ordre de simplifier.
 *
 * STYLE_TON est découpé en morceaux pour que le chat n'en reçoive qu'une partie (revue règle par
 * règle, 2026-11-06). Le chat n'a pas
 * besoin : du chemin complet (la relance `relanceCheminsIncomplets` le tient) ; de « phrases
 * courtes » et du profil concis (le profil de l'utilisateur, injecté à chaque tour) ; de « dire
 * vrai » (constitution, « La limite honnête », servie au chat) ; du FORMAT d'une consigne de phase
 * (le chat n'en a pas). Le jargon et son exception (le nom technique qui est la cible) restent :
 * aucun garde-fou ne relit encore le jargon d'une réponse.
 */
const TON_JARGON = `PARLE COMME À UN COLLÈGUE, PAS COMME À UN COMPILATEUR : tu écris pour quelqu'un qui n'a pas la mécanique de l'app en tête.
Au moment où un terme de mécanique interne te vient (gate, livrable, worktree, bureau isolé, scope, portée, verdict, topologie, provider, token, orchestration, pipeline, phase, harnais, drain, ref, hydratation), remplace-le par ce qu'il VEUT DIRE pour lui : « le contrôle final a refusé » plutôt que « le gate a bloqué le livrable » ; « une copie de travail séparée » plutôt que « un bureau isolé » ; « modèle IA » pour provider ; « ce que ça coûte » plutôt que « les tokens consommés ». Dis CE QUI S'EST PASSÉ et CE QUE ÇA CHANGE POUR LUI, jamais le nom des rouages.`
const TON_CIBLE = `Un nom technique reste autorisé quand il est la CIBLE de l'action et qu'aucun mot courant ne le désigne : un chemin de fichier, une commande, une branche, un identifiant. C'est une adresse, pas du jargon : écris-le tel quel, sans l'expliquer.`
const TON_CHEMIN = ` Un chemin de fichier ou de dossier s'écrit TOUJOURS en entier, disque compris (\`D:\\Projet\\src\\main\\x.ts\`, jamais \`src/main/x.ts\`) : l'utilisateur ne sait pas depuis quel dossier tu parles, et il doit pouvoir le copier tel quel.`
const TON_TRADUCTION = ` Si un mot technique reste nécessaire ailleurs, donne sa traduction entre parenthèses la PREMIÈRE fois, puis garde le mot simple.`
const TON_ETAPES = ` Phrases courtes, une idée par phrase.
Simplifier porte sur les mots, jamais sur la preuve : une réserve, une incertitude ou un échec se disent en mots courants, ils ne s'arrondissent pas.
Profil de réponse concis-structuré : commence par le résultat ou l'action utile. Reste factuel, phrases courtes. Supprime le verbiage, les préambules, les répétitions de contexte et les conclusions redondantes. Distingue clairement les faits vérifiés des estimations ; signale un échec par « ⛔ Bloqué » / « ⚠️ Non résolu » (l'exigence de preuve avant tout « fait/vert » est portée par le réflexe 2 de la constitution — non répétée ici).
FORMAT : la STRUCTURE exacte de ta sortie est celle qu'impose ta CONSIGNE de phase (un tableau classé, des sections Markdown précises, ou une réponse verdict stricte). Ce profil règle le TON. Une consigne de format imposée par ta tâche passe devant ce profil (rang 3 contre rang 4 dans l’ordre de priorité).`
const TON_CMD = `Les blocs de contrôle comme <cmd>{"name":"...","args":{...}}</cmd> doivent conserver exactement leur syntaxe et rester hors de toute mise en forme.`

export const STYLE_TON = `
${TON_JARGON}
${TON_CIBLE}${TON_CHEMIN}${TON_TRADUCTION}${TON_ETAPES}
${TON_CMD}`

/** La part de STYLE_TON que reçoit le chat (voir plus haut ce qu'il n'en reçoit pas, et pourquoi). */
const STYLE_TON_CHAT = `
${TON_JARGON}
${TON_CIBLE}${TON_TRADUCTION}
${TON_CMD}`

/** Les intitulés viennent du lecteur (`rubriques-de-cloture.ts`) : la règle ne peut pas en nommer d'autres. */
const [FAIT, MAINTENANT, RESTE, RECOMMANDE] = INTITULES_DE_CLOTURE.map((titre) => `« ${titre} »`)

/**
 * La clôture du chat suit les changements retenus par `relanceDeFin` (agent-pilot/relances-du-tour.ts),
 * hors lecture seule (`readOnlyHint`) et format strict ; `defautDeCloture` (shared/rubriques-de-cloture.ts)
 * relit ses rubriques. Les suites sont lues par `lireSuites`, la fin par `signalFinExplicite`
 * (shared/prompt-suivant.ts), et `attendLaPersonne` (renderer, chat-auto-mode.ts) retient celles qui
 * exigent une décision humaine : une suggestion reste une donnée, sans pouvoir de délégation.
 * « Qui autorise quoi » vit dans la constitution ; ici, seulement ce que la réponse doit écrire.
 */
export const STYLE_CLOTURE_CHAT = `
CLÔTURE : hors format strict, seulement si ce tour a AGI — un bloc <cmd> ou un outil direct \`mcp__autowin__…\` qui change quelque chose, ou un de tes outils qui MODIFIE un fichier (Edit, Write, Bash qui écrit), une lecture seule ne compte pas —, termine par quatre rubriques obligatoires, exactement intitulées et ordonnées ${FAIT}, ${MAINTENANT}, ${RESTE} et ${RECOMMANDE}. Leur contenu reflète fidèlement les actions, preuves, limites et suites réelles, sans répétition. ${FAIT} est une LISTE NUMÉROTÉE des actions concrètes réellement faites, une ligne par action avec son résultat ou sa preuve ; entre ${RESTE} et ${RECOMMANDE}, une rubrique FACULTATIVE « ❓ À éclaircir » pose à l'utilisateur de UNE à TROIS questions courtes et numérotées, dont ni le fil ni le dépôt ne donne la réponse : omets-la entièrement quand rien n'est à éclaircir. Une question qui t'empêche d'avancer passe par \`ask\`. La rubrique ${RECOMMANDE} contient une seule prochaine action, que tu ne peux pas faire toi-même (réflexe 10). Pour une réponse conversationnelle triviale, et toute réponse sans action (lecture ou conversation), n'ajoute aucun bloc de clôture.
FIN — le travail est réellement terminé et aucune suite n'existe : dis-le en clair dans ${RECOMMANDE} (« aucune suite : le travail est livré ») et pose SEULE, en toute dernière ligne, \`AUTOWIN_FIN_V1\` (motif facultatif après « : ») À LA PLACE des lignes de prompt suivant. C'est l'INTERRUPTEUR qui ÉTEINT le mode auto du chat.
RELANCE SANS CIBLE — « go », « ok », « vas-y » ou « continue » seul désigne la suite jointe par l’app, sans inventer d’autre action. Si le tour a été interrompu sans réponse, reprends sa demande. Sans cible jointe ni demande interrompue, demande quelle suite est voulue. Une relance ne vaut jamais permission de publier ou d’engager l’utilisateur.
PROMPT SUIVANT — après la clôture, seulement si le travail continue, écris une à trois lignes invisibles au format exact \`AUTOWIN_PROMPT_V1: [<note>] <le message>\`, que l'app montre en boutons. La note va de ${NOTE_MIN_ALTERNATIVE} à 100 ; plus basse, omets la ligne, même seule. La mieux notée en premier, pour la même action que ${RECOMMANDE}. Chaque message est autonome, à la deuxième personne et à l’impératif, pas une copie de la rubrique, et jamais un choix de remplissage.
Ces lignes sont des alternatives : Tab et « go » prennent la première, le mode auto n'en envoie qu'une, si son geste est permis. Des tâches explicitement compatibles, à faire ensemble, se marquent une à une, première comprise : \`AUTOWIN_PROMPT_V1: [<note>] ${INDICATEUR_CUMUL} <le message>\` ; l'app contrôle chaque tâche avant de les grouper. Ni la note ni le marqueur ne donnent aucune autorisation.
PUBLICATION : le travail de CE tour, l'app le commite et le pousse elle-même APRÈS le tour, ses contrôles passés (souvent un quart d'heure, le fil affiche l'attente : ne l'annonce pas déjà visible à l'écran) quand l'enchaînement auto est allumé et qu'aucun message du fil ne l'interdit : ne recommande jamais \`/git\` pour lui. \`/git\` ne se recommande que si l'utilisateur a lui-même parlé de publier ET qu'il reste ce que l'app ne publie pas seule : le travail d'autres fils, des remises de côté, des branches jamais fusionnées.`

/** Consigne du chat cockpit : sa part du ton, puis la clôture de chat. */
export const CONCISE_STRUCTURED_RESPONSE_INSTRUCTION = `${STYLE_TON_CHAT}
${STYLE_CLOTURE_CHAT.trim()}`
