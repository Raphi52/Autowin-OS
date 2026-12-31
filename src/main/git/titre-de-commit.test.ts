import { describe, expect, it } from 'vitest'
import { titreDeCommitAuto } from './titre-de-commit'

/**
 * Le titre d'un commit automatique dit ce qui a changé, au format `type(zone): phrase (conv-NNN)`.
 * Une demande elliptique (« vazy ») n'en dit rien : elle ne doit jamais devenir le titre.
 *
 * L'entrée qui ferait échouer ces tests si la correction était fausse : la demande ELLIPTIQUE
 * « vazy » avec un compte rendu « ✅ Fait » — un titre encore tiré de la demande rend « vazy ».
 */
const COMPTE_RENDU = [
  'Le gel venait de la relecture complète du journal.',
  '',
  '### ✅ Fait',
  '1. **Corrigé** le gel de `journal-saisie.ts` : lecture par la fin du fichier',
  '2. Ajouté 6 tests',
  '',
  '📍 Maintenant : vert'
].join('\n')

describe('titreDeCommitAuto', () => {
  it('prend la 1re action de « ✅ Fait », pas la demande elliptique', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1075',
        demande: 'vazy',
        compteRendu: COMPTE_RENDU,
        fichiers: ['src/main/store/journal-saisie.ts', 'src/main/store/journal-saisie.test.ts']
      })
    ).toBe(
      'fix(journal-saisie): Corrigé le gel de journal-saisie.ts : lecture par la fin du fichier (conv-1075)'
    )
  })

  /**
   * Une réponse en anglais (réglage Settings · Interface) donne un « ✅ Fait » en anglais, chemin
   * `D:\…` compris. Le message de commit suit la règle du projet (AGENTS.md : français), pas la langue
   * de l'interface. ENTRÉE QUI DOIT FAIRE ÉCHOUER UN MAUVAIS CORRECTIF : la réponse anglaise
   * ci-dessous avec `langueDuCompteRendu: 'en'` — un titre encore tiré du « ✅ Fait » commence par
   * « Created ».
   */
  const COMPTE_RENDU_ANGLAIS = [
    '### ✅ Fait',
    '1. Created D:\\AutoWinOS\\src\\main\\git\\titre-bandeau-git.ts. It turns the git report into a status',
    '2. Added 4 tests'
  ].join('\n')

  it('réponse en anglais : le titre vient de la demande, jamais du « ✅ Fait » traduit', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1573',
        demande: 'le titre du bloc git doit dire si le push a réussi',
        compteRendu: COMPTE_RENDU_ANGLAIS,
        langueDuCompteRendu: 'en',
        fichiers: ['src/main/git/titre-bandeau-git.ts', 'src/main/git/titre-bandeau-git.test.ts']
      })
    ).toBe(
      'feat(titre-bandeau-git): le titre du bloc git doit dire si le push a réussi (conv-1573)'
    )
  })

  it('réponse en anglais et demande elliptique : le titre décrit les fichiers, en français', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1573',
        demande: 'vazy',
        compteRendu: COMPTE_RENDU_ANGLAIS,
        langueDuCompteRendu: 'en',
        fichiers: ['src/main/git/titre-bandeau-git.ts', 'src/main/git/titre-bandeau-git.test.ts']
      })
    ).toBe('feat(titre-bandeau-git): modifie titre-bandeau-git.ts et 1 fichier de test (conv-1573)')
  })

  // Jumeau accepté : la MÊME réponse, déclarée française, garde sa 1re action.
  it('réponse en français : le « ✅ Fait » reste la source, chemin absolu réduit au nom du fichier', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1573',
        demande: 'vazy',
        compteRendu:
          '### ✅ Fait\n1. Créé D:\\AutoWinOS\\src\\main\\git\\titre-bandeau-git.ts : un statut lisible',
        langueDuCompteRendu: 'fr',
        fichiers: ['src/main/git/titre-bandeau-git.ts']
      })
    ).toBe('feat(titre-bandeau-git): Créé titre-bandeau-git.ts : un statut lisible (conv-1573)')
  })

  it('lit le DERNIER bloc « ✅ Fait » quand la réponse en porte plusieurs', () => {
    const deux = `### ✅ Fait\n1. ancienne action\n\n### ✅ Fait\n1. ajoute le bouton Exporter\n`
    expect(titreDeCommitAuto({ id: 'conv-9', demande: 'go', compteRendu: deux })).toBe(
      'feat(chat): ajoute le bouton Exporter (conv-9)'
    )
  })

  it('sans « ✅ Fait », prend la 1re ligne d’une vraie demande', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1068',
        demande: 'enleve le bord blanc dans les coins\net garde le reste',
        fichiers: ['src/renderer/src/components/ChatComposer.tsx']
      })
    ).toBe('feat(ChatComposer): enleve le bord blanc dans les coins (conv-1068)')
  })

  it('trois mots suffisent à nommer un changement ; deux restent une relance', () => {
    const fichiers = ['src/main/git/a.ts']
    expect(titreDeCommitAuto({ id: 'conv-4', demande: 'ajoute un bouton', fichiers })).toBe(
      'feat(a): ajoute un bouton (conv-4)'
    )
    expect(titreDeCommitAuto({ id: 'conv-4', demande: 'corriges tout', fichiers })).toBe(
      'feat(a): modifie a.ts (conv-4)'
    )
  })

  it('REPLI : demande elliptique et aucun « ✅ Fait » → l’ancien format, rien d’inventé', () => {
    expect(titreDeCommitAuto({ id: 'conv-1062', demande: 'corriges tout' })).toBe(
      'auto(conv-1062): corriges tout'
    )
    expect(titreDeCommitAuto({ id: 'run-1', demande: '  ', repli: 'travail agent' })).toBe(
      'auto(run-1): travail agent'
    )
  })

  it('borne la phrase à 72 caractères, sur une limite de mot', () => {
    const longue = `ajoute ${'une très longue description '.repeat(10)}`
    const titre = titreDeCommitAuto({ id: 'conv-1', demande: longue })
    const phrase = titre.replace(/^feat\(chat\): /, '').replace(/ \(conv-1\)$/, '')
    expect(phrase.length).toBeLessThanOrEqual(72)
    expect(phrase.endsWith('…')).toBe(true)
    expect(phrase).not.toMatch(/\s…$/)
  })

  it('type : test si seuls des tests partent, docs si seuls des .md, fix sur un verbe de réparation', () => {
    const base = { id: 'conv-2', demande: 'ajoute la couverture du parseur' }
    expect(titreDeCommitAuto({ ...base, fichiers: ['src/a.test.ts'] })).toMatch(/^test\(a\): /)
    expect(titreDeCommitAuto({ ...base, fichiers: ['docs/guide.md'] })).toMatch(/^docs\(guide\): /)
    expect(titreDeCommitAuto({ id: 'conv-2', demande: 'répare le bouton Stop' })).toMatch(/^fix\(/)
  })

  it('zone : dossier commun de plusieurs fichiers, sinon le 1er fichier, sinon la commande slash', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-3',
        demande: 'ajoute la reprise',
        fichiers: ['src/main/runs/a.ts', 'src/main/runs/b.ts']
      })
    ).toMatch(/^feat\(runs\): /)
    expect(
      titreDeCommitAuto({
        id: 'conv-3',
        demande: 'ajoute la reprise',
        fichiers: ['src/main/dashboards/runs.ts', 'src/shared/run-blocked.ts']
      })
    ).toMatch(/^feat\(runs\): /)
    expect(
      titreDeCommitAuto({
        id: 'run-3e2',
        demande: '/scout comment améliorer ce graph',
        zoneParDefaut: 'agent'
      })
    ).toBe('feat(scout): comment améliorer ce graph (run-3e2)')
  })
})

/**
 * Trois tours de chat réels, sans bloc « ✅ Fait ». La demande tapée ne devient jamais le titre quand
 * c'est une relance ou un symptôme : le titre nomme alors les fichiers publiés. La réponse est neutre.
 */
describe('titre sans « ✅ Fait » : la relance et le symptôme ne deviennent pas le titre', () => {
  const REPONSE_SANS_FAIT =
    'Le test échoue pour la bonne raison. Je corrige la logique et je relance les tests.'

  it('relance « oui fais le » : le titre nomme les fichiers publiés', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1711',
        demande: 'oui fais le',
        compteRendu: REPONSE_SANS_FAIT,
        fichiers: [
          'src/renderer/src/components/ChatView.branche-copie-du-fil.test.tsx',
          'src/renderer/src/components/ChatView.tsx',
          'src/renderer/src/components/copie-du-fil-entete.test.ts',
          'src/renderer/src/components/copie-du-fil-entete.ts',
          'src/renderer/src/textes-ecrans/chat-fil.ts'
        ]
      })
    ).toBe('feat(ChatView): modifie ChatView.tsx, copie-du-fil-entete.ts, chat-fil.ts (conv-1711)')
  })

  it('symptôme « je vois encore… » : un bug signalé donne fix, et le titre nomme les fichiers', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1699',
        demande: 'je vois encore les tanukis de mes collegues leur /gc et /curation',
        compteRendu: REPONSE_SANS_FAIT,
        fichiers: [
          'skills/gc/SKILL.md',
          'src/main/ipc/chat.ts',
          'src/main/skills/skill-pipeline.test.ts',
          'src/main/skills/skill-pipeline.ts',
          'src/main/task-manager/chat-dispatch.test.ts',
          'src/main/task-manager/chat-dispatch.ts',
          'src/main/task-manager/curate-seed.test.ts',
          'src/main/task-manager/curate-seed.ts',
          'src/main/task-manager/gc-seed.test.ts',
          'src/main/task-manager/gc-seed.ts',
          'src/main/task-manager/menage-sur-cet-ordinateur.ts'
        ]
      })
    ).toBe('fix(SKILL): modifie SKILL.md, chat.ts, skill-pipeline.ts et 4 autres (conv-1699)')
  })

  it('symptôme « quand … devrait… » : même règle, le titre nomme les fichiers', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1719',
        demande: 'quand ca fait ca ca devrait remonter a la superconv',
        compteRendu: REPONSE_SANS_FAIT,
        fichiers: [
          'src/main/commands/catalogue.ts',
          'src/main/orchestration/plans-de-lots-app.ts',
          'src/main/orchestration/plans-de-lots-app.valider.test.ts',
          'src/shared/plan-de-lots.test.ts',
          'src/shared/plan-de-lots.ts'
        ]
      })
    ).toBe(
      'fix(catalogue): modifie catalogue.ts, plans-de-lots-app.ts, plan-de-lots.ts (conv-1719)'
    )
  })

  it('relance seule, sans fichier : le repli ne recopie pas la relance', () => {
    expect(titreDeCommitAuto({ id: 'conv-5', demande: 'oui', repli: 'travail du chat' })).toBe(
      'auto(conv-5): travail du chat'
    )
  })

  it('« ✅ Fait » réduit à une relance : le titre vient de la demande, puis des fichiers, jamais de « ok »', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-6',
        demande: 'oui fais le',
        compteRendu: '### ✅ Fait\n1. ok',
        fichiers: ['src/main/git/a.ts']
      })
    ).toBe('feat(a): modifie a.ts (conv-6)')
  })

  it('nature : découper ou renommer un module est un refactor', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-7',
        demande: 'découpe le module de titre en deux fichiers',
        fichiers: ['src/main/git/titre-de-commit.ts']
      })
    ).toBe('refactor(titre-de-commit): découpe le module de titre en deux fichiers (conv-7)')
  })
})

/**
 * fix-ok: cause mesurée — la liste fermée des relances laisse passer « vas-y, lance-le maintenant », et
 * le repli recopie « /build fais le » ainsi que les symptômes sans verbe de travail. La garde tient donc
 * sur une preuve positive : une demande ne devient titre que si elle nomme un changement.
 * Chaque refus a son jumeau accepté, plus bas.
 */
describe('relance et symptôme sous une autre forme : jamais en titre', () => {
  it.each([
    'vas-y, lance-le maintenant',
    'oui fais le ca marche',
    'allez, on continue et on pousse',
    'tu peux le lancer maintenant',
    'parfait, on valide'
  ])('avec un fichier, « %s » ne devient pas le titre : le titre nomme le fichier', (demande) => {
    expect(titreDeCommitAuto({ id: 'conv-1', demande, fichiers: ['src/main/git/a.ts'] })).toBe(
      'feat(a): modifie a.ts (conv-1)'
    )
  })

  it.each([
    '/build fais le',
    'vas-y, lance-le maintenant',
    'oui fais le ca marche',
    'je vois encore les tanukis de mes collegues',
    'je vois encore un doublon, il faut le corriger'
  ])('sans fichier, « %s » tombe sur le repli, jamais sur la phrase tapée', (demande) => {
    expect(titreDeCommitAuto({ id: 'conv-3', demande })).toBe('auto(conv-3): travail du chat')
  })

  it('jumeau accepté : « oui, ajoute … » garde la demande, sans l’interjection', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1',
        demande: 'oui, ajoute le bouton Exporter',
        fichiers: ['src/main/git/a.ts']
      })
    ).toBe('feat(a): ajoute le bouton Exporter (conv-1)')
  })

  it('jumeau accepté : « vas-y, corrige … » est une réparation, pas une relance', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-1',
        demande: 'vas-y, corrige le bouton Stop',
        fichiers: ['src/main/git/a.ts']
      })
    ).toBe('fix(a): corrige le bouton Stop (conv-1)')
  })
})

/**
 * Un titre qui nomme l'entreprise fait refuser TOUT le commit par le contrôle de séparation : le travail
 * n'entre pas dans main. Le « ✅ Fait » d'un travail fait sous `entreprise/` cite naturellement ses
 * fichiers ; son nom de fichier survit au retrait du chemin. Le titre passe alors à la source suivante.
 */
describe('titreDeCommitAuto — titre sans nom réservé', () => {
  const estReserve = (texte: string): boolean => /zorglub/iu.test(texte)
  const faitReserve = [
    '✅ Fait',
    '1. Script `D:\\Depot\\entreprise\\acme\\scripts\\mesure-zorglub.py` complété, 30 tests verts',
    '2. Outil d’export ajouté'
  ].join('\n')

  it('un « ✅ Fait » qui nomme un terme réservé cède la place à la demande', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-7',
        demande: 'ajoute un tableau du nombre de commits',
        compteRendu: faitReserve,
        fichiers: ['scripts/office-apercu.ps1'],
        estReserve
      })
    ).toBe('feat(office-apercu): ajoute un tableau du nombre de commits (conv-7)')
  })

  it('demande réservée elle aussi : le titre vient des fichiers publiés', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-7',
        demande: 'ajoute le tableau zorglub',
        compteRendu: faitReserve,
        fichiers: ['scripts/office-apercu.ps1'],
        estReserve
      })
    ).toBe('feat(office-apercu): modifie office-apercu.ps1 (conv-7)')
  })

  it('sans source libre, le repli neutre, jamais le texte réservé', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-7',
        demande: 'ajoute le tableau zorglub',
        compteRendu: faitReserve,
        estReserve
      })
    ).toBe('auto(conv-7): travail du chat')
  })

  it('jumeau : sans règle de réservation, le « ✅ Fait » reste le titre', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-7',
        demande: 'ajoute un tableau du nombre de commits',
        compteRendu: faitReserve,
        fichiers: ['scripts/office-apercu.ps1']
      })
    ).toMatch(/^feat\(office-apercu\): Script mesure-zorglub\.py complété/u)
  })
})

/**
 * Le « ✅ Fait » d'un agent est souvent un compte rendu (« Cause vérifiée », « Refus reproduit… ») :
 * il ne dit pas ce qui a changé. Mesuré sur `git log --author=Autowin` (décembre 2026) : 19 titres sur
 * 100 étaient de cette forme, et 75 finissaient par « … », coupés en pleine phrase. Les cinq entrées
 * ci-dessous sont des « ✅ Fait » réels de ces commits. ENTRÉE QUI FAIT ÉCHOUER UN MAUVAIS CORRECTIF :
 * « Cause vérifiée » — un titre encore tiré du « ✅ Fait » le recopie.
 */
describe('« ✅ Fait » qui ne nomme aucun changement : la source suivante', () => {
  it.each([
    {
      id: 'conv-3179',
      fait: 'Refus reproduit : même conflit, sur les deux mêmes fichiers',
      fichiers: [
        'src/renderer/src/components/AnimationAccueilChat.test.tsx',
        'src/renderer/src/components/BarreDuFil.css',
        'src/renderer/src/components/teaser-accueil-calcul.test.ts'
      ],
      titre: 'feat(BarreDuFil): modifie BarreDuFil.css et 2 fichiers de test (conv-3179)'
    },
    {
      id: 'conv-2856',
      fait: 'Cause vérifiée',
      fichiers: ['src/main/index.ts', 'src/main/runs/run-reattach.test.ts'],
      titre: 'feat(index): modifie index.ts et 1 fichier de test (conv-2856)'
    }
  ])('compte rendu « $fait » et relance : le titre nomme les fichiers', (cas) => {
    expect(
      titreDeCommitAuto({
        id: cas.id,
        demande: 'vazy',
        compteRendu: `### ✅ Fait\n1. ${cas.fait}`,
        fichiers: cas.fichiers
      })
    ).toBe(cas.titre)
  })

  it('compte rendu « Les 4 tests refusés passent… » : le titre vient de la demande', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-3102',
        demande: 'corrige les 4 tests refusés par le contrôle final',
        compteRendu:
          "### ✅ Fait\n1. Les 4 tests refusés passent sur main (26 sur 26). Je n'ai pas touché au code.",
        fichiers: [
          'src/main/chat/chat-turn-publication.copie-de-fil.test.ts',
          'src/main/chat/chat-turn-publication.test.ts',
          'src/main/chat/chat-turn-publication.ts'
        ]
      })
    ).toBe(
      'fix(chat-turn-publication): corrige les 4 tests refusés par le contrôle final (conv-3102)'
    )
  })

  // Jumeau accepté : un participe de changement (« retiré », « allégées ») garde le « ✅ Fait ».
  it('jumeau : « J’ai retiré… » nomme un changement, il reste le titre', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-2855',
        demande: 'vazy',
        compteRendu: "### ✅ Fait\n1. J'ai retiré le chiffre du bouton",
        fichiers: ['src/renderer/src/components/ChatView.tsx']
      })
    ).toBe("feat(ChatView): J'ai retiré le chiffre du bouton (conv-2855)")
  })
})

describe('phrase trop longue : coupée à la fin d’une phrase ou d’une proposition, sans « … »', () => {
  it('coupe à la fin de la 1re phrase', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-3130',
        demande: 'vazy',
        compteRendu:
          "### ✅ Fait\n1. Vignettes allégées : plus de verre flouté ni d'animation. Les cartes restent lisibles en mosaïque.",
        fichiers: ['src/renderer/src/components/page-interactive.ts']
      })
    ).toBe(
      "feat(page-interactive): Vignettes allégées : plus de verre flouté ni d'animation (conv-3130)"
    )
  })

  it('1re phrase trop longue : coupe à la dernière proposition qui tient', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-2838',
        demande: 'vazy',
        compteRendu:
          '### ✅ Fait\n1. Gemini — refus du modèle exact corrigé avant toute question, zéro faux vote dans le trio du conseil',
        fichiers: ['src/main/council/council-appel.ts']
      })
    ).toBe(
      'fix(council-appel): Gemini — refus du modèle exact corrigé avant toute question (conv-2838)'
    )
  })

  it('sans ponctuation : coupe avant un mot de liaison', () => {
    expect(
      titreDeCommitAuto({
        id: 'conv-2902',
        demande: 'vazy',
        compteRendu:
          '### ✅ Fait\n1. Corrigé ChatView.tsx pour conserver le trio du deuxième /council après un refus du premier',
        fichiers: ['src/renderer/src/components/ChatView.tsx']
      })
    ).toBe(
      'fix(ChatView): Corrigé ChatView.tsx pour conserver le trio du deuxième /council (conv-2902)'
    )
  })
})

describe('titreDeCommitAuto — aux limites exactes', () => {
  const phraseDe = (entree: Partial<Parameters<typeof titreDeCommitAuto>[0]>): string => {
    const titre = titreDeCommitAuto({ id: 'c', demande: 'go', zoneParDefaut: 'z', ...entree })
    return /^\w+\([^)]*\): (.*) \(c\)$/u.exec(titre)?.[1] ?? titre
  }
  /** Une demande qui nomme un changement, complétée d'une seule traite jusqu'à `longueur`. */
  const demandeDe = (longueur: number, fin = 'x'): string =>
    'ajoute un bouton '.padEnd(longueur, fin)

  it('72 caractères tiennent entiers, même s’ils contiennent une fin de proposition', () => {
    const juste = `ajoute le bouton de partage, ${'x'.repeat(43)}`
    expect(juste).toHaveLength(72)
    expect(phraseDe({ demande: juste })).toBe(juste)
    expect(phraseDe({ demande: `${juste}x` })).toBe('ajoute le bouton de partage')
  })

  it('une coupe de 72 caractères est gardée, à la fin de la phrase comme de la proposition', () => {
    expect(phraseDe({ demande: `${demandeDe(72)}. Et le reste suit` })).toBe(demandeDe(72))
    const proposition = `ajoute un bouton, puis ${'x'.repeat(49)}`
    expect(proposition).toHaveLength(72)
    expect(phraseDe({ demande: `${proposition}, encore autre chose` })).toBe(proposition)
  })

  it('une coupe de 20 caractères dit quelque chose, une de 19 non', () => {
    const suite = 'y'.repeat(80)
    for (const limite of ['. ', ', ']) {
      expect(phraseDe({ demande: `${demandeDe(20)}${limite}${suite}` })).toBe(demandeDe(20))
      expect(phraseDe({ demande: `${demandeDe(19)}${limite}${suite}` })).toMatch(/y…$/u)
    }
    // Sans aucune limite, un mot entier n'est gardé seul qu'au-delà de 20 caractères.
    expect(phraseDe({ demande: `${demandeDe(20)} ${suite}` })).toMatch(/xxx y+…$/u)
    expect(phraseDe({ demande: `${demandeDe(21)} ${suite}` })).toBe(`${demandeDe(21)}…`)
  })

  it('la liste des fichiers : trois noms, puis le compte des autres, au singulier et au pluriel', () => {
    const fichiers = ['s/a.ts', 's/b.ts', 's/c.ts', 's/d.ts', 's/e.ts']
    expect(phraseDe({ fichiers: fichiers.slice(0, 3) })).toBe('modifie a.ts, b.ts, c.ts')
    expect(phraseDe({ fichiers: fichiers.slice(0, 4) })).toBe('modifie a.ts, b.ts, c.ts et 1 autre')
    expect(phraseDe({ fichiers })).toBe('modifie a.ts, b.ts, c.ts et 2 autres')
  })

  it('les tests sont comptés à part, sauf quand rien d’autre ne part', () => {
    expect(phraseDe({ fichiers: ['s/a.ts'] })).toBe('modifie a.ts')
    expect(phraseDe({ fichiers: ['s/a.test.ts'] })).toBe('modifie a.test.ts')
    expect(phraseDe({ fichiers: ['s/a.ts', 's/a.test.ts'] })).toBe(
      'modifie a.ts et 1 fichier de test'
    )
    expect(phraseDe({ fichiers: ['s/a.ts', 's/a.test.ts', 's/b.test.ts'] })).toBe(
      'modifie a.ts et 2 fichiers de test'
    )
  })

  it('une liste trop longue perd les tests, puis les noms', () => {
    const nom = (longueur: number): string => `${'n'.repeat(longueur - 3)}.ts`
    const [tests, sansTests] = [' et 1 fichier de test', 'modifie ']
    const place = 72 - sansTests.length
    const avec = nom(place - tests.length)
    expect(phraseDe({ fichiers: [avec, 'a.test.ts'] })).toBe(`${sansTests}${avec}${tests}`)
    expect(phraseDe({ fichiers: [`n${avec}`, 'a.test.ts'] })).toBe(`${sansTests}n${avec}`)
    expect(phraseDe({ fichiers: [nom(place)] })).toBe(`${sansTests}${nom(place)}`)
    expect(phraseDe({ fichiers: [nom(place), 'a.test.ts'] })).toBe(`${sansTests}${nom(place)}`)
    expect(phraseDe({ fichiers: [nom(place + 1), 'a.test.ts'] })).toBe('modifie 1 fichier')
    expect(phraseDe({ fichiers: [nom(place), 'b.ts'] })).toBe('modifie 2 fichiers')
    const essai = `${'n'.repeat(80)}.test.ts`
    expect(phraseDe({ fichiers: [essai] })).toBe('modifie 1 fichier')
  })

  it('sans dossier commun, la zone est le premier fichier ; sans demande, le repli', () => {
    expect(titreDeCommitAuto({ id: 'c', demande: 'go', fichiers: ['x/a.ts', 'y/b.ts'] })).toBe(
      'feat(a): modifie a.ts, b.ts (c)'
    )
    expect(titreDeCommitAuto({ id: 'c', demande: ' ' })).toBe('auto(c): travail du chat')
  })
})
