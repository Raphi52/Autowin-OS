import { describe, expect, it } from 'vitest'
import { lireSuites } from '../../shared/prompt-suivant'
import { defautDeCloture, INTITULES_DE_CLOTURE } from '../../shared/rubriques-de-cloture'
import { CONSTITUTION } from './constitution'
import { CONCISE_STRUCTURED_RESPONSE_INSTRUCTION, STYLE_TON } from './response-style'

describe('concise structured response policy', () => {
  it('requires the exact compact closing block for substantial work', () => {
    const headings = ['✅ Fait', '📍 Maintenant', '⏳ Reste à faire', '👉 Recommandé']
    // La consigne prend ses intitulés au lecteur qui contrôle la réponse : mêmes noms, même ordre.
    expect(INTITULES_DE_CLOTURE).toEqual(headings)
    expect(defautDeCloture(headings.map((titre) => `${titre} : dit.`).join('\n\n'))).toBeUndefined()
    const positions = headings.map((heading) =>
      CONCISE_STRUCTURED_RESPONSE_INSTRUCTION.indexOf(heading)
    )

    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((left, right) => left - right))
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /contenu.*(?:factuel|actions, preuves, limites et suites réelles)/iu
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /une seule (?:prochaine )?action|une seule recommandation/iu
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /(?:sans|absence de|supprime).*(?:répétition|répéter)/iu
    )
    // Le FORMAT d'une consigne de phase ne vaut que pour les étapes de run (revue 2026-11-06).
    expect(STYLE_TON).toMatch(
      /format imposée par ta tâche passe devant ce profil.*rang 3 contre rang 4/iu
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).not.toMatch(/rubrique vide.*masqu/iu)
  })

  // 2026-11-12 : l'utilisateur veut une place, dans le bloc, où le modèle lui pose ses questions.
  // ENTRÉE QUI DOIT FAIRE ÉCHOUER : la rubrique rendue obligatoire, sans plafond de questions, ou
  // posée après « 👉 Recommandé » (dont les lecteurs prendraient les questions pour la suite).
  it('ouvre une rubrique FACULTATIVE « ❓ À éclaircir » de 1 à 3 questions, avant la recommandation', () => {
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /entre « ⏳ Reste à faire » et « 👉 Recommandé », une rubrique FACULTATIVE « ❓ À éclaircir » pose à l'utilisateur de UNE à TROIS questions/u
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /omets-la entièrement quand rien n'est à éclaircir/u
    )
  })

  it('does not impose a closing block on trivial conversational answers', () => {
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /réponse conversationnelle triviale.*aucun bloc/iu
    )
  })
})

/**
 * PARLER SIMPLEMENT — demande explicite de l'utilisateur, mesuree le 2026-09-01.
 *
 * Ses mots : « les termes employes sont trop pousses », « faut simplifier un max, que l'humain
 * comprenne vite ». Le cout n'est pas cosmetique : il decode du jargon a chaque reponse, sur chaque
 * tache. Sans ces assertions, la clause se ferait effacer au premier remaniement du profil, et le
 * defaut reviendrait sans que personne ne le voie.
 */
describe('profil de reponse — langage simple', () => {
  const consigne = CONCISE_STRUCTURED_RESPONSE_INSTRUCTION

  it('exige de traduire le vocabulaire de mecanique interne', () => {
    expect(consigne).toMatch(/jargon|terme de mécanique|mécanique interne/iu)
    // Les mots les plus coûteux sont NOMMÉS : une consigne abstraite ne se déclenche sur rien.
    for (const mot of ['gate', 'livrable', 'worktree', 'scope', 'verdict', 'token']) {
      expect(consigne.toLowerCase()).toContain(mot)
    }
  })

  it('demande de dire ce qui s’est passe, pas le nom des rouages', () => {
    expect(consigne).toMatch(/rouages|ce que ça change|ce qui s'est passé/iu)
  })

  it('garde le droit de nommer une CIBLE technique — un chemin ne se paraphrase pas', () => {
    expect(consigne).toMatch(/chemin de fichier|commande|identifiant/iu)
  })

  it('interdit d’acheter la simplicite avec de l’imprecision', () => {
    // Le risque de cette regle, et la raison pour laquelle elle est testee : « simple » ne doit
    // jamais devenir « vague ». Un echec adouci serait pire que le jargon qu'on retire.
    expect(consigne).toMatch(/jamais sur la preuve|ne veut pas dire arrondir|exacte/iu)
  })
})

describe('prompt suivant prérempli dans le composer', () => {
  it('demande la ligne technique, APRÈS les rubriques, et dit qu’elle est invisible', () => {
    const consigne = CONCISE_STRUCTURED_RESPONSE_INSTRUCTION
    expect(consigne).toContain('AUTOWIN_PROMPT_V1:')
    // La ligne vient après la rubrique Recommandé : sinon elle s'insère dans le bloc lu par l'humain.
    expect(consigne.indexOf('AUTOWIN_PROMPT_V1:')).toBeGreaterThan(
      consigne.indexOf('👉 Recommandé')
    )
    // Le modèle doit savoir que la ligne n'est pas affichée, sinon il l'annonce ou la commente.
    expect(consigne).toMatch(/invisible|jamais affich|retir/iu)
  })

  it('décrit le cumul explicite et sépare note et autorisation', () => {
    const consigne = CONCISE_STRUCTURED_RESPONSE_INSTRUCTION
    expect(consigne).toContain('AUTOWIN_PROMPT_V1: [<note>] [cumulable] <le message>')
    expect(consigne).toContain('alternatives')
    expect(consigne).toContain('chaque tâche')
    expect(consigne).toMatch(/aucune autorisation/iu)
    expect(consigne).not.toContain('les envoie TOUTES')
    // Le format enseigné est celui que le lecteur lit, et « go » prend bien la première.
    const reponse = ['[90] Relis le rapport.', '[70] Relance les tests.']
      .map((ligne) => `AUTOWIN_PROMPT_V1: ${ligne}`)
      .join('\n')
    expect(consigne).toContain('Tab et « go » prennent la première')
    expect(lireSuites(`👉 Recommandé : relire.\n${reponse}`).principale).toBe('Relis le rapport.')
  })

  it('exige un prompt à la DEUXIÈME personne, pas une redite de la recommandation', () => {
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /deuxième personne|impératif|comme si (?:tu|l'utilisateur)|que l'utilisateur (?:taperait|écrirait)/iu
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /pas (?:une )?(?:simple )?(?:copie|redite|reformulation)/iu
    )
  })
})

/**
 * AGIR PLUTOT QUE RECOMMANDER.
 *
 * Defaut mesure le 2026-08-27, trois tours d'affilee. Le profil rendait le bloc de
 * cloture OBLIGATOIRE sur tout travail substantiel, « 👉 Recommandé » y contient « une seule
 * prochaine action », et `AUTOWIN_PROMPT_V1` la reecrit a l'imperatif pour que l'utilisateur la
 * renvoie. Rien n'indiquait quand cette action doit simplement etre FAITE. Le tour 3 s'est donc
 * clos sur « Diagnostique les branches ... puis dis-moi lesquelles je peux supprimer » : un
 * diagnostic en LECTURE SEULE, a un SHA connu, deja execute deux fois dans le meme fil. Sur
 * 13 679 caracteres produits, 11 118 (81 %) etaient de la mise en forme.
 *
 * CES ASSERTIONS PORTENT SUR LE LIVRABLE LUI-MEME. Le livrable EST ce texte de consigne : verifier
 * qu'une regle y figure n'est pas un proxy, contrairement a un test qui lirait le source d'un
 * module pour deviner son comportement. Leur limite est reelle et declaree : elles prouvent que la
 * consigne est ECRITE et qu'elle atteint les points d'injection, jamais que le modele y obeit —
 * seule une execution reelle le montre.
 */
describe('agir plutot que recommander — la cloture ne sert pas a rendre le travail', () => {
  // Règle fusionnée le 2026-09-18 : elle vit UNE fois, au réflexe 10 de la CONSTITUTION (injectée
  // avec ce profil à chaque appel). Le profil ne garde qu'un renvoi, posé sur la phrase qui dit ce
  // que contient « 👉 Recommandé » : la ligne « AGIR PLUTÔT QUE RECOMMANDER » du ton, servie aussi
  // aux étapes de run qui n'ont pas cette rubrique, n'était qu'une redite du réflexe.
  const consigne = CONSTITUTION

  it('pose un renvoi sur la phrase de la rubrique Recommandé, la ou la decision se prend', () => {
    const style = CONCISE_STRUCTURED_RESPONSE_INSTRUCTION
    const renvoi = style.search(
      /« 👉 Recommandé » contient une seule prochaine action, que tu ne peux pas faire toi-même \(réflexe 10\)/u
    )
    expect(renvoi).toBeGreaterThanOrEqual(0)
    // Dans le paragraphe CLÔTURE, avant que la relance « go » n'exécute cette rubrique.
    expect(renvoi).toBeGreaterThan(style.indexOf('CLÔTURE'))
    expect(renvoi).toBeLessThan(style.indexOf('RELANCE SANS CIBLE'))
    expect(style).not.toMatch(/AGIR PLUT[ÔO]T QUE RECOMMANDER/u)
  })

  it('ne recopie plus la regle dans le profil : un seul endroit', () => {
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).not.toMatch(/ne se recommandent JAMAIS/u)
  })

  it('ordonne d EXECUTER l action sure, bornee et reversible au lieu de l ecrire', () => {
    expect(consigne).toMatch(/ex[ée]cute-la dans ce tour/iu)
    expect(consigne).toMatch(/s[ûu]re, born[ée]e et r[ée]versible/u)
  })

  it('reserve « Recommandé » a ce que l agent ne peut PAS faire lui-meme', () => {
    expect(consigne).toMatch(/acte destructeur/iu)
    expect(consigne).toMatch(/hors p[ée]rim[èe]tre/iu)
    expect(consigne).toMatch(/d[ée]cision qui appartient [àa] l'utilisateur/iu)
  })

  it('nomme les actes qui ne se recommandent JAMAIS : lecture seule, diagnostic, verification', () => {
    expect(consigne).toMatch(
      /diagnostic, une lecture seule, une v[ée]rification, une recherche ne se recommandent JAMAIS/iu
    )
  })

  it('interdit la question dont l agent prendrait lui-meme l option recommandee', () => {
    expect(consigne).toMatch(/QCM dont tu prendrais l'option recommandée de toute fa/iu)
  })
})

/**
 * RELANCE SANS CIBLE.
 *
 * Defaut mesure le 2026-08-31. Le tour precedent s'etait clos sur « 👉 Recommandé :
 * corriger l'include de tsconfig.node.json ». L'utilisateur a repondu « go ». L'agent a lu ce
 * « go » comme une demande VIDE — « go sans cible » — et a substitue sa propre idee du plus utile
 * (lancer la suite de tests complete) au lieu d'executer la recommandation qu'il venait lui-meme
 * d'ecrire. Le profil imposait la rubrique et son prompt prerempli, mais ne disait NULLE PART ce
 * qu'un simple accord doit declencher : la boucle « je recommande / tu acceptes » n'etait pas
 * fermee. Un accord est un ORDRE, et son objet est la derniere recommandation.
 *
 * Ces assertions portent sur le livrable lui-meme (le texte de consigne) : elles prouvent que la
 * regle est ECRITE et injectee, jamais que le modele y obeit.
 */
describe('relance sans cible — un accord execute la derniere recommandation', () => {
  const consigne = CONCISE_STRUCTURED_RESPONSE_INSTRUCTION

  it('nomme les formes courtes d accord qui declenchent la regle', () => {
    expect(consigne).toMatch(/«\s*go\s*»/iu)
    expect(consigne).toMatch(/vas-y|continue|ok/iu)
  })

  it('ordonne d executer la rubrique Recommandé plutot que d inventer une action', () => {
    expect(consigne).toMatch(/RELANCE SANS CIBLE/u)
    expect(consigne).toMatch(/n['’]invente|ne substitue|sans inventer/iu)
  })

  /**
   * Defaut mesure le 2026-09-02. Tour 2 : « et kaizen doit pouvoir editer les skills
   * les tools le code autowin les fichiers.md le brain bref faut lui lister ses leviers » ->
   * annulation par l'utilisateur apres 93 s, 0 token, message affiche « Tour annule avant toute
   * reponse — rien n'a ete execute » (causal-trace/conv-122.jsonl, sequence 8-9). Tour 3 : « go ».
   * L'agent a applique la regle a la LETTRE — la derniere rubrique « Recommandé » ecrite datait du
   * tour 1 — et est parti sur le tri, laissant la demande annulee sans reponse. Cout
   * pour l'utilisateur : il a re-tape sa phrase MOT POUR MOT dans une nouvelle conversation
   * (09:03:38Z) pour l'obtenir. Le paragraphe ne prevoyait pas le tour interrompu.
   */
  it('traite le tour INTERROMPU : la relance reprend la demande abandonnee', () => {
    expect(consigne).toMatch(/interrompu|annul[ée]/iu)
    expect(consigne).toMatch(/reprend/iu)
  })
})

/**
 * PARLE COMME À UN COLLÈGUE (ex-« LANGAGE SIMPLE », fusionné : c'était un doublon strict).
 *
 * Demande de l'utilisateur du 2026-09-01 : « les termes employés sont trop poussés »,
 * puis, apres levee d'ambiguite, « je parlais uniquement des réponses du model, faut simplifier un
 * max, que l'humain comprenne vite ». Le profil imposait deja « phrases courtes » et « supprime le
 * verbiage » — donc la LONGUEUR — mais rien sur le VOCABULAIRE. Un texte court en jargon reste
 * illisible : « ⛔ Bloqué : gate refuse le livrable, verdict a-verifier » fait 8 mots et n'apprend
 * rien a qui ne connait pas la mecanique.
 *
 * Le garde-fou qui compte est le DERNIER : simplifier ne doit jamais servir a effacer une reserve
 * ou un echec. Sans lui, cette regle entre en collision frontale avec le reflexe 2 (aucun « fait »
 * sans preuve) et fabrique des faux verts polis.
 *
 * Ces assertions portent sur le livrable lui-meme (ce texte de consigne) : elles prouvent que la
 * regle est ECRITE et injectee, jamais que le modele y obeit.
 */
describe('langage simple — le vocabulaire, pas seulement la longueur', () => {
  const consigne = CONCISE_STRUCTURED_RESPONSE_INSTRUCTION

  it('pose la regle et nomme les termes de mecanique a traduire', () => {
    expect(consigne).toMatch(/PARLE COMME À UN COLLÈGUE/u)
    for (const jargon of ['gate', 'worktree', 'livrable', 'verdict', 'provider']) {
      expect(consigne).toContain(jargon)
    }
  })

  it('donne des remplacements CONCRETS, pas seulement l ordre de simplifier', () => {
    expect(consigne).toMatch(/contr[ôo]le final/iu)
    expect(consigne).toMatch(/copie de travail/iu)
    expect(consigne).toMatch(/mod[èe]le IA/iu)
  })

  it('exempte les noms de fichier, de commande et de branche — ce sont des adresses', () => {
    expect(consigne).toMatch(/nom de fichier.*reste tel quel|adresse, pas du jargon/iu)
  })

  // Ce contrepoids vit dans STYLE_TON, pas dans la CONSTITUTION : les deux appels du juge
  // (orchestrator-parcours-glouton.ts, orchestrator-parcours-sequentiel.ts) reçoivent ce ton SANS
  // la constitution. Placé là seulement, il ne les atteignait plus, alors qu'ils gardent l'ordre
  // de simplifier.
  it('interdit de simplifier au prix de la verite : reserves et echecs restent dits', () => {
    expect(STYLE_TON).toMatch(/Simplifier porte sur les mots, jamais sur la preuve/u)
    expect(STYLE_TON).toMatch(/une r[ée]serve, une incertitude ou un [ée]chec/iu)
    // Un seul endroit : la constitution, servie avec ce ton au chat et aux étapes, ne le redit pas.
    expect(CONSTITUTION).not.toMatch(/Simplifier (les mots|porte sur les mots)/u)
  })

  it('place la regle AVANT le bloc de cloture, la ou le ton se decide', () => {
    const regle = consigne.indexOf('PARLE COMME À UN COLLÈGUE')
    const cloture = consigne.indexOf('✅ Fait')

    // Les deux repères doivent EXISTER : un indexOf à -1 rendrait la comparaison vraie pour rien.
    expect(regle).toBeGreaterThanOrEqual(0)
    expect(cloture).toBeGreaterThan(0)
    expect(regle).toBeLessThan(cloture)
  })
})

/**
 * CLÔTURE = MÊME CRITÈRE QUE LE CODE (2026-09-18). La consigne disait « après une tâche
 * substantielle » — jugement laissé au modèle — alors que `exigeUneConclusion` (chat-turn-messages.ts)
 * ne réclame les rubriques QUE si le tour a exécuté une commande. L'écart produisait des blocs de
 * clôture sur des réponses sans action (réponses verbeuses).
 */
describe('STYLE_CLOTURE_CHAT — critère « a agi »', () => {
  it('lie la clôture à une commande exécutée, pas à « substantielle »', () => {
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).not.toMatch(/après une tâche substantielle/iu)
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /seulement si ce tour a AGI — un bloc <cmd> ou un outil direct/u
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(/sans action.*aucun bloc de clôture/iu)
  })

  // Trois tours de suite ont livré du code par Edit/Bash sans « ✅ Fait » : la règle ne comptait que
  // les commandes de l'app, comme la garde `relanceDeFin` (relances-du-tour.ts).
  // ENTRÉE QUI DOIT FAIRE ÉCHOUER : retirer « qui MODIFIE un fichier » de la règle.
  it('compte un fichier modifié par les outils du modèle, pas une simple lecture', () => {
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /ou un de tes outils qui MODIFIE un fichier \(Edit, Write, Bash qui écrit\), une lecture seule ne compte pas/u
    )
  })

  // Le contrôle de fin compte le changement réel, même si plusieurs lectures l'ont précédé.
  it('réserve la clôture aux changements, outil direct compris', () => {
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /un bloc <cmd> ou un outil direct `mcp__autowin__…` qui change quelque chose, ou un de tes outils/u
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /sans action \(lecture ou conversation\), n'ajoute aucun bloc de clôture/u
    )
  })

  // 2026-11-06 : après un `/git`, chaque tour suivant du fil finissait sur « lance `/git` » alors
  // que l'app publie elle-même le travail du tour. ENTRÉE QUI DOIT FAIRE ÉCHOUER : la seule
  // condition « l'utilisateur a parlé de publier » pour recommander `/git`.
  it('ne fait pas recommander /git pour le travail du tour, que l app publie elle-même', () => {
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /le travail de CE tour, l'app le commite et le pousse elle-même APRÈS le tour.*pas déjà visible à l'écran.*ne recommande jamais `\/git` pour lui/u
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).toMatch(
      /`\/git` ne se recommande que si l'utilisateur a lui-même parlé de publier ET qu'il reste ce que l'app ne publie pas seule/u
    )
    expect(CONCISE_STRUCTURED_RESPONSE_INSTRUCTION).not.toMatch(
      /ne recommande un commit, un push ou un tri de travaux non publiés que si l'utilisateur a lui-même parlé de publier, et alors en `\/git`/u
    )
  })
})
