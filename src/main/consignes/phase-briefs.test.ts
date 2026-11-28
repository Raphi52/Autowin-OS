import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GARDE_TACHE, PHASE_BRIEFS, phaseBrief } from './phase-briefs'
import { PIPELINE_PHASES } from '../skills/skill-pipeline'
import { sandboxForPhase } from '../orchestration/orchestrator'
import { parseScoutTable } from '../../shared/scout-table'
import { CONSTITUTION } from './constitution'
import { buildBehaviourComposition } from '../behaviour/behaviour-composition'
import { RoleModelConfig } from '../profil/roles'

/** Ce qu'une étape reçoit en système, d'après la composition décrite par l'app. */
function blocsDeLEtape(phase: string): Array<{ label: string; excerpt?: string }> {
  return buildBehaviourComposition(new RoleModelConfig(), {}, undefined, null)
    .orchestrated.systemPrompt.filter((p) => p.phase === phase)
    .flatMap((p) => p.blocks)
    .map(({ label, excerpt }) => ({ label, excerpt }))
}

describe('phase-briefs (consignes courtes in-app)', () => {
  it('couvre les 6 phases avec un brief non vide et COURT', () => {
    for (const phase of PIPELINE_PHASES) {
      const b = PHASE_BRIEFS[phase]
      expect(b, phase).toBeTruthy()
      // Consigne = ~1-2k, jamais le pavé de 8-22k du SKILL.md brut.
      expect(b.length, phase).toBeGreaterThan(150)
      expect(b.length, phase).toBeLessThan(3000)
    }
  })
  it('le brief scout impose la colonne Score (table Score | Type | What | Why | How, tri décroissant)', () => {
    const scout = PHASE_BRIEFS.scout
    expect(scout).toContain('Score')
    // Colonnes dans l'ordre attendu, Score en tête.
    expect(scout).toMatch(/Score\b[^\n]*Type[^\n]*What[^\n]*Why[^\n]*How/)
    // Score agrégé /100 + tri décroissant explicites.
    expect(scout).toMatch(/\/100/)
    expect(scout).toMatch(/d[ée]croissant/i)
  })

  // Piste 3 : la colonne de la commande de preuve n'existe que si le scout l'écrit. Le
  // nom annoncé par la consigne doit être celui que le lecteur du tableau reconnaît.
  it('le nom de la colonne de preuve annoncé au scout est celui que le lecteur du tableau lit', () => {
    const nom = /colonne `(\w+)`/u.exec(PHASE_BRIEFS.scout)?.[1]
    expect(nom).toBeTruthy()
    const tableau = [
      `| # | Score | Type | What | Why | How | ${nom} |`,
      '|---|---|---|---|---|---|---|',
      '| 1 | 82 | 🔧 fix | A | B | C | npx vitest run src/a.test.ts |'
    ].join('\n')
    expect(parseScoutTable(tableau)?.[0]?.commande).toBe('npx vitest run src/a.test.ts')
  })

  // Defaut vecu le 2026-08-18 : le modele a rempli la colonne Score avec « 🟢 ».
  // Le brief disait « un seul nombre par ligne » — assez faible pour qu'une pastille passe.
  // Mesure du 2026-08-18 : le brief INTERDISAIT la pastille en l'AFFICHANT, et l'historique de la
  // conversation active portait 16 lignes a pastille pour 0 chiffree. Un exemple negatif ancre le
  // motif qu'il pretend bannir ; le modele recopie ce qu'il voit. Le brief ne montre donc plus AUCUNE
  // pastille, et porte une ligne d'exemple CHIFFREE a imiter.
  it('ne montre aucune pastille de couleur, et donne un exemple chiffre', () => {
    const scout = PHASE_BRIEFS.scout
    for (const pastille of ['🟢', '🟡', '🔴']) {
      expect(scout, 'le brief ne doit pas afficher ' + pastille).not.toContain(pastille)
    }
    // Les emojis de TYPE restent : eux sont voulus dans la colonne Type.
    expect(scout).toContain('🔧')
    // Une ligne d'exemple avec un vrai nombre, que le modele peut imiter.
    expect(scout).toMatch(/\|\s*\d{2}\s*\|/)
  })

  it('le brief scout exige un ENTIER dans Score, pas une pastille', () => {
    const scout = PHASE_BRIEFS.scout
    // « note ENTIÈRE » : la même phrase sert au scout et à la fusion de son panel (TABLEAU_SCOUT).
    expect(scout).toMatch(/ENTI[EÈ]RE?/)
    expect(scout).toMatch(/en chiffres/)
    // La formulation NEGATIVE (« jamais une pastille ») a ete remplacee le 2026-08-18 par la raison
    // positive : elle disait quoi eviter en MONTRANT ce qu'il fallait eviter, ce qui ancrait le motif.
    expect(scout).toMatch(/TRIABLE/)
  })

  /*
   * La consigne scout est bornee a 3000 caracteres par le premier test de ce fichier. L'unification a
   * ramene la marge de 103 a ~380 caracteres : ce test la rend VISIBLE avec son chiffre exact, au lieu
   * de laisser la limite se decouvrir par un rouge opaque sur le fichier le plus edite de la journee.
   */
  it('la consigne scout garde une marge annoncee sous son plafond', () => {
    const restant = 3000 - PHASE_BRIEFS.scout.length
    expect(restant).toBeGreaterThan(0)
    // Si ce test tombe, ce n'est pas un bug : c'est le signal qu'il faut CONDENSER avant d'ajouter.
    expect(
      restant,
      `marge restante sous le plafond de 3000 : ${restant} caracteres`
    ).toBeGreaterThan(60)
  })

  /*
   * LA CONSIGNE QUE L'APP ENVOIE ETAIT AMPUTEE (2026-09-30). Le pipeline in-app ne lit
   * jamais skills/scout/SKILL.md (`orchestrator.ts`, `phasePrompt` : `corpsSkill` vaut '' pour une
   * phase du pipeline) : ce brief est le SEUL texte qui arrive au modele. Il notait en
   * « valeur × faisabilite » — l'inverse de la regle de la skill (« l'impact domine ») — et ne
   * connaissait ni la recherche web, ni la demande « comment faire X », ni le doublon contre
   * l'existant. Mesure sur 31 runs avec un scout : 0 URL citee, 2 recherches web lancees.
   * fix-ok: rouge sur le brief d'origine (valeur × faisabilite, ni web ni DOUBLON), vert apres ; brief
   * mesure a 2 930 caracteres (etape REFUTE comprise), sous la borne de 3 000 de ce fichier.
   */
  it('la consigne scout porte les regles de la skill qui n arrivaient jamais au modele', () => {
    const scout = PHASE_BRIEFS.scout
    // L'impact prime, la faisabilite ne degonfle plus la note.
    expect(scout).not.toMatch(/valeur\s*×\s*faisabilit/iu)
    expect(scout).toMatch(/IMPACT prime/u)
    // Recherche web DATEE, source citee, quand la cible a un equivalent externe.
    expect(scout).toMatch(/web/iu)
    expect(scout).toMatch(/30 [àa] 90/u)
    expect(scout).toMatch(/URL/u)
    // La demande est LUE avant de chercher : « comment faire X » n'attend pas une liste d'ameliorations.
    expect(scout).toMatch(/comment faire/iu)
    expect(scout).toMatch(/trouve une t[âa]che/iu)
    // Doublon contre ce qui EXISTE, pas seulement a l'interieur de la liste.
    expect(scout).toMatch(/DOUBLON/u)
    expect(scout).toMatch(/EXISTE/u)
  })

  /*
   * LA RÉFUTATION AVANT LA LISTE. Un fil a noté 88 une piste dont l'ancrage (`Program.cs:300-304`)
   * disait lui-même que la classe citée avait disparu : l'étape suivante l'a découvert, après l'avoir
   * payée (trace du run « traite-ensemble »). Un contrôle en code ne voit que la FORME
   * (`scout-plafond.ts`) : une piste fausse mais bien ancrée le passe. Pratique externe retenue :
   * Chain-of-Verification (Dhuliawala et al., ACL Findings 2024) — le MÊME modèle pose la question qui
   * tuerait sa réponse et y répond par une lecture séparée ; mesurée sur des réponses EN LISTE.
   */
  it('la consigne scout fait réfuter chaque piste haute par une lecture neuve avant de rendre', () => {
    const scout = PHASE_BRIEFS.scout
    expect(scout).toMatch(/REFUTE/u)
    expect(scout).toMatch(/> 50/u)
    expect(scout).toMatch(/lecture NEUVE/u)
    // La réfutation se VOIT : le Why dit ce qui a été cherché, sinon la piste sort.
    expect(scout).toMatch(/ce que tu as cherche/u)
  })

  it('phaseBrief enveloppe la consigne avec un en-tête de phase', () => {
    expect(phaseBrief('scout')).toContain('=== CONSIGNE SCOUT ===')
    expect(phaseBrief('scout')).toContain('SCOUT')
  })

  /**
   * Defaut vecu le 2026-09-02 : un run lance sur « distinguer les messages humains des
   * messages injectes par l'app » a livre une option `--depuis <date>` — une AUTRE tache, substituee
   * en route, jamais signalee. Aucune consigne ne portait cette obligation : la garde est commune,
   * donc elle se verifie sur TOUTES les phases, pas sur une.
   */
  it('toute phase recoit la garde « la tache donnee ne se remplace pas »', () => {
    for (const phase of PIPELINE_PHASES) {
      const rendu = phaseBrief(phase)
      expect(rendu, phase).toContain(GARDE_TACHE)
      // PRECISER reste autorise (c'est le travail de frame) ; SUBSTITUER ne l'est pas.
      expect(rendu, phase).toMatch(/PRÉCISER/)
      expect(rendu, phase).toMatch(/SUBSTITUER/)
      // Deja faite / infaisable -> on s'arrete en le disant, avec la preuve.
      expect(rendu, phase).toMatch(/DÉJÀ FAITE/)
      expect(rendu, phase).toMatch(/preuve/i)
    }
  })

  it('les phases d analyse savent que la lecture seule est leur contrat normal', () => {
    for (const phase of ['scout', 'frame', 'terrain'] as const) {
      expect(PHASE_BRIEFS[phase], phase).toMatch(/lecture seule/i)
      expect(PHASE_BRIEFS[phase], phase).toMatch(/pas un blocage/i)
      expect(PHASE_BRIEFS[phase], phase).toMatch(/tu n'es pas BUILD/i)
    }
  })

  // Defaut vecu le 2026-08-17 : 21 tours utilisateur pour une demande d'un tour. BUILD a
  // rendu la main trois fois sur des blocages qu'il s'etait inventes — « vazy » declare
  // « n'identifie aucun dossier cible » alors que le tour precedent nommait l'action, un id de run
  // absent du depot traite comme un mur, et « reessaye en boucle » interprete comme une reecriture du
  // moteur de retry au lieu d'une reprise de la tache. Le brief autorisait « si bloque, dis bloque »
  // sans jamais borner QUAND un blocage est legitime.
  it('le brief build borne le droit de se declarer bloque', () => {
    const build = PHASE_BRIEFS.build

    // Une demande elliptique herite de l'intention du tour precedent, elle ne la redemande pas.
    expect(build).toMatch(/ELLIPTIQUE/)
    expect(build).toMatch(/RECOMMANDATION du tour pr[ée]c[ée]dent/)
    // Interdiction de rendre la main sur une question derivable : la constitution la porte
    // (reflexe 1, Autonomie 3) et passe avant la consigne de l'etape build, qui ne la redit plus.
    expect(CONSTITUTION).toMatch(/Pose-le en hypothèse .* et avance/u)
    expect(CONSTITUTION).toMatch(
      /information ordinaire manquante se déduit : hypothèse en une ligne/u
    )
    expect(blocsDeLEtape('build')).toContainEqual({
      label: 'constitution',
      excerpt: CONSTITUTION.trim()
    })
    // Jumeau : le juge ne la reçoit pas, d'où sa consigne qui garde ce que la constitution redit.
    expect(blocsDeLEtape('judge').map((b) => b.label)).not.toContain('constitution')
    expect(blocsDeLEtape('judge').length).toBeGreaterThan(0)
    // « Introuvable » et « un outil a echoue » ne sont pas des murs.
    expect(build).toMatch(/"Introuvable" n'est pas "bloqu[ée]"/)
    expect(build).toMatch(/n'est pas un mur/)
    // Un blocage exige l'inventaire de ce qui a ete reellement sonde.
    expect(build).toMatch(/[ÉE]NUM[ÈE]RE l'espace atteignable/)
    expect(build).toMatch(/NOMME ce qui a [ée]t[ée] sond[ée]/)
  })

  /**
   * DOCTRINE TRANCHEE PAR L'UTILISATEUR le 2026-08-28 : « application direct ». kaizen APPLIQUE ses
   * editions, il n'attend plus un accord humain — l'assertion `/ne modifie|lecture seule/` verrouillait
   * l'inverse et rendait ce fichier rouge apres 3f0923e0.
   *
   * Ce qui remplace le gate n'est PAS rien : c'est la REVERSIBILITE. On verrouille donc les trois
   * garde-fous qui la rendent vraie, plus stricts qu'un simple mot-cle de lecture seule. Desserrer
   * ici sans les exiger aurait fait de ce test une coquille.
   */
  /**
   * PLAFOND KAIZEN — le brief avait depasse 3000 en prefixant 14 chemins de `src/main/`. Le
   * prefixe est desormais DIT une fois ; ce test garde les SEPT leviers ET la marge, pour qu'un
   * futur enrichissement ne reprenne pas le depassement par le meme chemin. Conv-475.
   */
  it('garde ses SEPT leviers sous le plafond, sans re-prefixer chaque chemin', () => {
    const b = PHASE_BRIEFS.kaizen

    for (const n of [1, 2, 3, 4, 5, 6, 7])
      expect(b, `levier ${n}`).toContain(`
${n}. `)
    expect(b).not.toMatch(/^8\. /mu)
    // Les sept cibles restent NOMMEES : un levier sans son chemin n'oriente plus personne.
    for (const cible of [
      'SKILL.md',
      'constitution.ts',
      'commands.ts',
      'gates/',
      'settings.json',
      'docs/',
      'brain-'
    ])
      expect(b, cible).toContain(cible)
    // Le prefixe est dit UNE fois, et n'est plus recopie sur chaque chemin.
    expect(b).toContain('Chemin nu = sous')
    expect(b.match(/src\/main\//gu) ?? []).toHaveLength(1)
    // Marge REELLE sous le plafond du test de taille, pas juste un passage de justesse.
    expect(b.length).toBeLessThan(2980)
  })

  it('kaizen couvre les mécanismes Autowin et garde ses éditions RÉVERSIBLES', () => {
    const brief = phaseBrief('kaizen')
    expect(brief).toContain('conversation')
    expect(brief).toContain('worktree')
    expect(brief).toContain('RAG')
    expect(brief).toContain('coût')
    // 1. annoncee AVANT d'etre faite — une edition silencieuse est un defaut.
    expect(brief).toMatch(/ANNONC[ÉE]E avant/i)
    // 2. prouvee par un signal HORS-MODELE — le producteur ne se decerne pas son vert.
    expect(brief).toMatch(/hors-mod[èe]le/i)
    // 3. revocable SEULE — un commit dedie, jamais noyee dans un fourre-tout.
    expect(brief).toMatch(/COMMIT D[ÉE]DI[ÉE]/i)
    expect(brief).toMatch(/r[ée]vocable seule|r[ée]versibilit[ée]/i)
  })
  it('ne contient pas de renvois kit qui pendouillent (ENGINE Ch., [[fiche]], → autre-skill)', () => {
    for (const phase of PIPELINE_PHASES) {
      expect(PHASE_BRIEFS[phase], phase).not.toMatch(/ENGINE Ch\.|\[\[|→ `\w+`/)
    }
  })

  // 4 runs juges 96/100 sur un AUTRE fichier que la cible ancree par l'utilisateur.
  // Le gate ne bloque que le miss TOTAL ; la couverture partielle, c'est le juge qui la releve.
  it('le brief juge exige la matrice cible demandee -> fichier modifie -> preuve DoD', () => {
    const juge = PHASE_BRIEFS.judge
    expect(juge).toMatch(/cible\s+demandee\s*->\s*fichier\s+modifie\s*->\s*preuve\s+DoD/i)
    expect(juge).toMatch(/chemin:ligne/)
    // `every` : TOUTE cible ancree non couverte doit etre signalee, pas seulement le miss total.
    expect(juge).toMatch(/TOUTE cible ancree non couverte/)
    expect(juge).toMatch(/couverture partielle/i)
  })

  // fix-ok: rouge sur l’ancien brief juge (aucune réfutation par piste), vert après.
  // Piste 3 : un VÉRIFICATEUR SÉPARÉ qui cherche à réfuter chaque piste avant la liste
  // finale. Une piste notée 88 était fausse (`Program.cs:300` est un commentaire), et seul
  // le run suivant l'a vu. Le juge est déjà un appel distinct du scout : c'est lui qui réfute.
  it('le brief juge fait réfuter CHAQUE piste d’un scout en relisant son ancrage', () => {
    const juge = PHASE_BRIEFS.judge
    expect(juge).toMatch(/V[ÉE]RIFICATEUR s[ée]par[ée]/u)
    expect(juge).toMatch(/CHAQUE piste not[ée]e > 50/u)
    expect(juge).toMatch(/R[ÉE]FUTE/u)
    expect(juge).toMatch(/fichier:ligne/u)
    expect(juge).toMatch(/MAJEUR[^\n]*r[ée]fut[ée]e/u)
  })

  /*
   * La consigne PARI est la SEULE cause d'existence d'un pari : supprimee, tout l'appareil de mesure
   * (parse, journal, liaison, lecteur) tourne a vide EN SILENCE, puisque le dispositif est fail-open
   * par choix. Aucun rouge ne le signalerait. La taille du brief est gardee par le test suivant,
   * ecrit par une session concurrente : il exige la place SANS autoriser a sacrifier une clause.
   */
  it('le brief build EXIGE le pari, et garde une marge visible sous le plafond', () => {
    expect(PHASE_BRIEFS.build).toContain('AUTOWIN_PARI_V1')
    expect(PHASE_BRIEFS.build).toMatch(/confiance/i)
    expect(PHASE_BRIEFS.build).toMatch(/refutateur|réfutateur/i)
  })

  /*
   * LA MARGE ETAIT UNE FICTION — mesure du 2026-08-21 : brief build a 2949 caracteres pour un garde
   * a 2960. Onze caracteres. La prochaine clause ne « heurtera » pas la limite : elle la creve, et
   * l'arbitrage se fera dans l'urgence, sur la clause la plus recente plutot que sur la plus faible.
   *
   * Ce test achete de la place SANS payer en exigences. Les deux assertions sont indissociables :
   * la longueur seule inviterait a supprimer une regle, la liste seule laisserait le brief enfler.
   *
   * L'ENTREE QUI DOIT LE FAIRE TOMBER si le raccourcissement etait faux : un brief qui atteint la
   * cible de taille en sacrifiant une clause — le bloc PARI, un item ANTI-BLOCAGE, le contrat
   * lecture-seule ou le gabarit d'echec de la lecon. Chacune est reclamee nommement ci-dessous.
   */
  it('la consigne build tient sous 2600 caracteres SANS perdre une exigence', () => {
    const build = PHASE_BRIEFS.build
    const exigences: Array<[string, RegExp]> = [
      ['rouge avant le fix', /rouge AVANT/],
      ['fix minimal', /fix minimal/],
      ['dire bloque sans le deguiser', /d[ée]guise/],
      ['lecture seule : pas d exit-code invente', /LECTURE SEULE/],
      ['demande elliptique', /ELLIPTIQUE/],
      // « pas de question dérivable du fil » vit dans la constitution : voir le test du blocage.
      ['introuvable n est pas bloque', /Introuvable/],
      ['enumerer avant de dire bloque', /[EÉ]NUM[ÈE]RE/],
      ['un outil qui echoue n est pas un mur', /mur/],
      ['pari', /AUTOWIN_PARI_V1/],
      ['lecon', /AUTOWIN_LESSON_V1/],
      ['gabarit d echec de la lecon', /Cause \(prouv[ée]e\)/]
    ]
    for (const [nom, motif] of exigences) expect(build, nom).toMatch(motif)
    expect(build.length, 'place reelle pour la prochaine clause').toBeLessThan(2600)
  })
  /*
   * CONTRADICTION MESUREE (garde recuperee le 2026-09-06 d'un commit orphelin du 2026-09-04) : les
   * briefs scout/frame/terrain disaient « l'absence de Write/Edit/Bash est normale », alors que
   * `pipeline-discipline.ts` accorde Bash a TOUTES les phases. Un agent d'observation croyait donc
   * ne pas pouvoir lancer une commande. Le contrat de lecture seule porte sur Write/Edit — les
   * outils qui MODIFIENT — jamais sur Bash. Le correctif est dans le depot depuis le 2026-09-04 ;
   * cette garde, elle, ne l'avait jamais rejoint : sans elle, la contradiction peut revenir muette.
   */
  it('aucun brief ne declare Bash absent : la lecture seule porte sur Write/Edit', () => {
    for (const phase of PIPELINE_PHASES) {
      expect(PHASE_BRIEFS[phase], phase).not.toMatch(/Write\/Edit\/Bash/u)
    }
    // La garde exigeait « absence de Write/Edit », une phrase FAUSSE depuis que
    // `sandboxForPhase` donne à toutes les phases les droits du chat (2026-09-04). La lecture
    // seule reste le contrat ; elle ne se justifie plus par un outil prétendu absent.
    for (const phase of ['scout', 'frame', 'terrain', 'judge'] as const) {
      expect(sandboxForPhase('tâche', phase), phase).not.toBe('read-only')
      expect(PHASE_BRIEFS[phase], phase).not.toMatch(/absence de Write\/Edit|ni Edit ni Write/u)
      expect(PHASE_BRIEFS[phase], phase).toMatch(/lecture seule/iu)
    }
    for (const phase of ['scout', 'frame', 'terrain'] as const) {
      // Entrée qui rend ce test rouge : un brief qui reparle d'outils manquants, ou qui ne dit
      // plus qu'il a Edit/Write sans s'en servir.
      expect(PHASE_BRIEFS[phase], phase).toMatch(/as Edit\/Write/u)
      expect(PHASE_BRIEFS[phase], phase).toMatch(/pas un blocage/u)
    }
  })
})

describe('fusion : la regle « tache donnee » vit dans la constitution, la consigne n est qu un renvoi', async () => {
  const { CONSTITUTION } = await import('./constitution')
  it('la constitution porte la preuve du constat ; GARDE_TACHE ne la recopie pas', () => {
    expect(CONSTITUTION).toMatch(/fichier lu et sa ligne/)
    expect(CONSTITUTION).toMatch(/tu peux la préciser/iu)
    expect(GARDE_TACHE).toMatch(/réflexe \(5\)/)
    expect(GARDE_TACHE.length).toBeLessThan(300)
  })
})

/*
 * SCOUT : LA SKILL LONGUE SUIT LA CONSIGNE LÀ OÙ ELLES SE RECOUPENT (piste 6 du scout du
 * 05/11). Les deux textes restent : un run lit la consigne (`orchestrator.ts`, `corpsSkill` vaut ''
 * pour une étape), mais le fil charge encore `skills/scout/SKILL.md` — nom sans barre suivi d'une
 * question, outil `skill_charger`. Mesure du 05/11 sur ce poste : `skill_charger` a chargé `judge`
 * et `clean`, et 9 saisies commençaient par « frame », « build » ou « clean » sans barre.
 *
 * L'ancien test cherchait des mots-clés en deux langues (« ANCRAGE ROUVERT|ANCHOR REOPENED ») : il
 * restait vert pendant que la skill écrivait `Quoi | Pourquoi | Comment` et la consigne
 * `What | Why | How`. Ces deux contrôles lisent leur attendu DANS la consigne, sans liste écrite à
 * la main : changer une colonne ou ajouter une règle d'un seul côté les fait tomber.
 * (Les sections du cadrage sont comparées par `phase-briefs.contrat-frame.test.ts`.)
 * fix-ok: cause mesurée — rouge sur la skill d'avant (Quoi/Pourquoi/Comment, CLOTURE NEGATIVE et
 * REFUTE absents), vert après alignement de skills/scout/SKILL.md.
 */
describe('scout — la skill et la consigne de l’app ne divergent pas', () => {
  const skill = readFileSync('skills/scout/SKILL.md', 'utf8').replace(/\r\n/g, '\n')
  const cellules = (ligne: string): string[] =>
    ligne
      .trim()
      .replace(/^\||\|$/gu, '')
      .split('|')
      .map((c) => c.trim())

  it('le tableau a les MÊMES colonnes dans la skill et dans la consigne', () => {
    const attendu = /`(# \| Score \|[^`]*)`/u.exec(PHASE_BRIEFS.scout)?.[1]
    expect(attendu, 'la consigne scout ne déclare plus son en-tête de tableau').toBeTruthy()
    // Chaque en-tête de tableau de la skill qui porte une colonne Score, c.-à-d. le tableau classé.
    const lignes = skill.split('\n')
    const entetes = lignes.filter(
      (l, i) => /^\|.*\bScore\b/u.test(l) && /^\|[\s|:-]+\|$/u.test(lignes[i + 1] ?? '')
    )
    expect(entetes.length, 'aucun tableau classé trouvé dans la skill').toBeGreaterThan(0)
    for (const entete of entetes) expect(cellules(entete)).toEqual(cellules(attendu!))
  })

  it('chaque règle de « la preuve avant la liste » de la consigne figure dans la skill', () => {
    // Les titres en capitales de la liste numérotée de la consigne : « 1. ANCRAGE ROUVERT : … ».
    const regles = [...PHASE_BRIEFS.scout.matchAll(/^\d+\. ([A-Z][A-Z ]*[A-Z])\b/gmu)].map(
      (m) => m[1]
    )
    expect(regles.length, 'liste de règles introuvable dans la consigne').toBeGreaterThanOrEqual(4)
    expect(regles.filter((r) => !skill.includes(r))).toEqual([])
  })
})
