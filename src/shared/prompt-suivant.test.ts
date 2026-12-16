import { describe, expect, it } from 'vitest'
import {
  extrairePromptSuivant,
  lireSuites,
  signalFinExplicite,
  extrairePropositionsSuite,
  NOTE_MIN_ALTERNATIVE,
  retirerLignePromptSuivant,
  estPromptDePublication,
  ordreDeTriDejaJoue,
  PROMPT_SALVAGE
} from './prompt-suivant'
import { skillNommeeEnTete } from './skill-nommee'

const LIGNE = 'AUTOWIN_PROMPT_V1: Lance le terrain sur le build du pari.'

describe('extraction du prompt suivant', () => {
  it('lit le prompt émis en fin de tour', () => {
    expect(extrairePromptSuivant(`travail fait\n${LIGNE}`)).toBe(
      'Lance le terrain sur le build du pari.'
    )
  })

  it('rend null quand aucun prompt n’a été émis', () => {
    expect(extrairePromptSuivant('👉 **Recommandé** — passer en terrain')).toBeNull()
  })

  it('retient le DERNIER prompt si le modèle en émet deux', () => {
    expect(
      extrairePromptSuivant('AUTOWIN_PROMPT_V1: le premier\nAUTOWIN_PROMPT_V1: le second')
    ).toBe('le second')
  })

  it('IGNORE un marqueur cité dans un bloc de code — un exemple n’est pas une consigne', () => {
    const texte = 'Format :\n```\nAUTOWIN_PROMPT_V1: ceci est un exemple\n```\nfin'
    expect(extrairePromptSuivant(texte)).toBeNull()
  })

  it('refuse un prompt vide ou réduit à de la ponctuation', () => {
    expect(extrairePromptSuivant('AUTOWIN_PROMPT_V1:    ')).toBeNull()
    expect(extrairePromptSuivant('AUTOWIN_PROMPT_V1: —')).toBeNull()
  })

  // 2026-10-28 : un pavé est ÉCARTÉ, jamais coupé — un ordre tronqué partait au clic
  // comme s'il était entier (prompt-suivant.jamais-coupe.test.ts).
  it('écarte un prompt délirant plutôt que de remplir le composer d’un pavé', () => {
    const long = 'a'.repeat(3_000)
    expect(extrairePromptSuivant(`AUTOWIN_PROMPT_V1: ${long}`)).toBeNull()
  })

  it('retire le gras et les accents graves du markdown, un composer n’est pas du markdown', () => {
    expect(extrairePromptSuivant('AUTOWIN_PROMPT_V1: relance **`npm test`** ici')).toBe(
      'relance npm test ici'
    )
  })

  it('ne jette pas sur une entrée absente', () => {
    expect(extrairePromptSuivant(undefined)).toBeNull()
    expect(extrairePromptSuivant('')).toBeNull()
  })
})

/*
 * TROIS SUITES NOTÉES (2026-10-16) : l'utilisateur choisit d'un clic, le mode auto
 * envoie la mieux notée — c'est `extrairePromptSuivant` qu'il lit.
 */
describe('trois suites notées', () => {
  const TROIS = [
    'bilan',
    'AUTOWIN_PROMPT_V1: [62] Relance la suite de tests complète.',
    'AUTOWIN_PROMPT_V1: [91] Corrige le libellé du bouton Envoyer dans ChatComposer.tsx.',
    'AUTOWIN_PROMPT_V1: [40] Ajoute une capture de la vue chat.'
  ].join('\n')

  it('les rend de la mieux notée à la moins bien notée, note détachée du texte', () => {
    expect(extrairePropositionsSuite(TROIS)).toEqual([
      { texte: 'Corrige le libellé du bouton Envoyer dans ChatComposer.tsx.', score: 91 },
      { texte: 'Relance la suite de tests complète.', score: 62 }
    ])
  })

  it('applique le seuil à chaque proposition, même si elle est seule', () => {
    expect(NOTE_MIN_ALTERNATIVE).toBe(60)
    const texte = [
      'AUTOWIN_PROMPT_V1: [75] Vérifie le compteur après un changement de fil.',
      'AUTOWIN_PROMPT_V1: [60] Prouve-le plutôt par un test du composant.',
      'AUTOWIN_PROMPT_V1: [45] Ajoute une fermeture automatique à la carte.'
    ].join('\n')
    expect(extrairePropositionsSuite(texte).map((p) => p.score)).toEqual([75, 60])
    expect(extrairePropositionsSuite('AUTOWIN_PROMPT_V1: [40] Relis le journal.')).toEqual([])
  })

  it.each([
    '[15]',
    '[59]',
    '[101]',
    '[9999]',
    '[-2]',
    '[abc]',
    '[90',
    '[85.5]',
    '110/100',
    '90/99',
    '85/abc',
    '85/',
    '[80] [inconnu]'
  ])('ne confond pas %s avec un fil sans note', (note) => {
    expect(extrairePropositionsSuite('AUTOWIN_PROMPT_V1: ' + note + ' Relis le rapport.')).toEqual(
      []
    )
  })

  it.each(['85/1000', '98/100.5', '[70] [80]', '[cumulable]', '[85] `[cumulable]`'])(
    'écarte le champ ambigu %s',
    (champ) => {
      expect(extrairePropositionsSuite('AUTOWIN_PROMPT_V1: ' + champ + ' Relis A')).toEqual([])
    }
  )

  it('ne mêle pas les boutons de deux recommandations successives', () => {
    const texte = [
      '👉 Recommandé : Relis A',
      'AUTOWIN_PROMPT_V1: [95] Relis A',
      '👉 Recommandé : Relis B',
      'AUTOWIN_PROMPT_V1: [67] Relis B'
    ].join('\n')
    expect(extrairePropositionsSuite(texte)).toEqual([{ score: 67, texte: 'Relis B' }])
  })

  it('ne reconnaît le cumul que dans son champ, après une note valide', () => {
    expect(
      extrairePropositionsSuite('AUTOWIN_PROMPT_V1: [60] [cumulable] Relis le rapport.')
    ).toEqual([{ texte: 'Relis le rapport.', score: 60, cumulable: true }])
    expect(extrairePropositionsSuite('AUTOWIN_PROMPT_V1: Relis le rapport.')).toEqual([
      { texte: 'Relis le rapport.', score: null }
    ])
  })

  it.each(['> ', '    ', '\t', 'Exemple : ', '- ', '« ', '`', '**'])(
    'laisse visible et inerte une citation préfixée par %j',
    (debut) => {
      const exemple = debut + LIGNE + '\r\n' + debut + 'AUTOWIN_FIN_V1'
      expect(extrairePropositionsSuite(exemple)).toEqual([])
      expect(signalFinExplicite(exemple)).toBe(false)
      expect(retirerLignePromptSuivant(exemple)).toBe(exemple)
    }
  )

  it.each([
    '````markdown',
    '~~~html-render',
    '```aw-tableau',
    '~~~page-react',
    '```html-interactif'
  ])('ne lit pas de commande dans %s même inachevé', (ouverture) => {
    const exemple = [ouverture, LIGNE, 'AUTOWIN_FIN_V1'].join('\r\n')
    expect(extrairePropositionsSuite(exemple)).toEqual([])
    expect(signalFinExplicite(exemple)).toBe(false)
    expect(retirerLignePromptSuivant(exemple)).toBe(exemple)
  })

  it('une fin explicite neutralise même une proposition admise', () => {
    expect(extrairePropositionsSuite(LIGNE + '\nAUTOWIN_FIN_V1')).toEqual([])
    expect(signalFinExplicite('`AUTOWIN_FIN_V1`')).toBe(false)
  })

  it.each([
    ['«', '»'],
    ['«\r\nIl dit « Bonjour ».', '»'],
    ['Voici « sa réponse :\r\nIl dit « Bonjour ».', '»'],
    ['“\r\n« Il dit “Bonjour”. »', '”'],
    ['<blockquote>', '</blockquote>'],
    ['<BLOCKQUOTE cite="exemple">\r\n<blockquote>Texte</blockquote>', '</BLOCKQUOTE>'],
    ['<pre><code>', '</code></pre>'],
    ['<code class="lang-fr">', '</code>'],
    ['<!--', '-->'],
    ['<!-- </blockquote> <pre> «', '-->'],
    ['<blockquote>\r\n<!-- </blockquote> -->', '</blockquote>'],
    ['<pre>\r\n```markdown', '</pre>'],
    ['Exemple « voici', 'la fin »'],
    ['Il écrit "', '".'],
    ['Il écrit "ceci', 'puis cela".'],
    ['    «', '    »'],
    ['“', '”'],
    ['"', '"'],
    ["'Voilà l'exemple", "d'arrêt'"],
    ['‘', '’'],
    ['`', '`'],
    ['> Exemple', '> fin\r\n'],
    ['> Exemple', '']
  ])('préserve les citations multilignes %s sans en lire les marqueurs', (debut, fin) => {
    const citation = [
      debut,
      '### **👉 Recommandé**',
      'Relis le rapport.',
      'AUTOWIN_PROMPT_V1: [95] Relis le rapport.',
      'AUTOWIN_FIN_V1',
      fin
    ].join('\r\n')
    const texte = citation + '\r\nAUTOWIN_PROMPT_V1: [80] Relis les tests.'
    expect(retirerLignePromptSuivant(texte)).toBe(citation)
    expect(lireSuites(texte)).toMatchObject({
      principale: 'Relis les tests.',
      recommandation: null,
      finExplicite: false,
      propositions: [{ texte: 'Relis les tests.', score: 80 }]
    })
  })

  it.each([
    '«',
    '"',
    "'",
    '“',
    '`',
    '> Citation',
    'Voici son message : «',
    'Exemple : « début',
    '«\nIl dit « Bonjour ».',
    '<blockquote>',
    '<pre><code>',
    '<!--',
    '<pre>\n</code>'
  ])('ne transforme pas une citation inachevée %s en action', (debut) => {
    const citation = [debut, '👉 Recommandé', 'Relis A', LIGNE, 'AUTOWIN_FIN_V1'].join('\n')
    expect(retirerLignePromptSuivant(citation)).toBe(citation)
    expect(lireSuites(citation)).toMatchObject({
      recommandation: null,
      principale: null,
      finExplicite: false
    })
  })

  it('les apostrophes de la phrase et les exemples fermés ne cachent pas la suite', () => {
    const texte = [
      'Le code `<pre>` et `<!--` est cité ici.',
      "J'ai relu l'arrêt de l'agent et son fichier `a.ts`.",
      "👉 Recommandé : Relis l'arrêt.",
      "AUTOWIN_PROMPT_V1: [85] Relis l'arrêt."
    ].join('\n')
    expect(lireSuites(texte)).toMatchObject({
      recommandation: "Relis l'arrêt.",
      principale: "Relis l'arrêt."
    })
  })

  it('un deuxième libellé tronqué ne peut pas fermer le premier', () => {
    const texte = [
      '✅ Fait — Vérification du libellé « premier',
      '⏳ Reste à faire — Comparaison « A »/«',
      '👉 Recommandé — Relis B.',
      'AUTOWIN_PROMPT_V1: [80] Relis B.'
    ].join('\n')
    expect(lireSuites(texte).principale).toBe('Relis B.')
  })

  it.each([
    '👉 Recommandé\n- **« Relis A. »**',
    '👉 Recommandé : <code>Relis A.</code>',
    'AUTOWIN_PROMPT_V1: [80] <q>Relis A.</q>',
    'AUTOWIN_PROMPT_V1: [80] __« Relis A. »__',
    "AUTOWIN_PROMPT_V1: [85] 'Relis A.'",
    '👉 Recommandé : Relis A.\nAUTOWIN_PROMPT_V1: [15] «\nRelis A.\n»'
  ])('une citation mise en forme ou interrompue interdit le repli %s', (reponse) => {
    expect(lireSuites(reponse).principale).toBeNull()
  })

  it('la suite unique (Tab, mode auto) est la MIEUX notée, pas la dernière écrite', () => {
    expect(extrairePromptSuivant(TROIS)).toBe(
      'Corrige le libellé du bouton Envoyer dans ChatComposer.tsx.'
    )
  })

  it('lit aussi la note en 85/100, en gras, et avec un séparateur', () => {
    expect(
      extrairePropositionsSuite('AUTOWIN_PROMPT_V1: **[85/100]** — Relis le journal.')
    ).toEqual([{ texte: 'Relis le journal.', score: 85 }])
    expect(extrairePropositionsSuite('AUTOWIN_PROMPT_V1: 70/100 | Relis le journal.')).toEqual([
      { texte: 'Relis le journal.', score: 70 }
    ])
  })

  it('un message qui COMMENCE par un nombre ne perd pas son début', () => {
    expect(
      extrairePropositionsSuite('AUTOWIN_PROMPT_V1: 3 fichiers à relire, commence par a.ts')
    ).toEqual([{ texte: '3 fichiers à relire, commence par a.ts', score: null }])
  })

  it('en garde trois au plus, et jamais deux fois la même', () => {
    const cinq = [95, 80, 80, 60, 10]
      .map((n, i) => `AUTOWIN_PROMPT_V1: [${n}] ${i === 2 ? 'suite 1' : `suite ${i}`}`)
      .join('\n')
    expect(extrairePropositionsSuite(cinq).map((p) => p.texte)).toEqual([
      'suite 0',
      'suite 1',
      'suite 3'
    ])
  })

  it('une suite notée passe devant une ligne à l’ancien format, sans note', () => {
    const melange = 'AUTOWIN_PROMPT_V1: sans note\nAUTOWIN_PROMPT_V1: [60] notée'
    expect(extrairePromptSuivant(melange)).toBe('notée')
  })

  it('une publication jamais demandée sort de la liste, les autres suites restent', () => {
    const texte =
      'AUTOWIN_PROMPT_V1: [90] Commit et push la correction.\nAUTOWIN_PROMPT_V1: [60] Relance les tests du composer.'
    expect(extrairePropositionsSuite(texte, 'corrige le bouton Envoyer')).toEqual([
      { texte: 'Relance les tests du composer.', score: 60 }
    ])
  })

  it('une publication demandée devient /salvage, une seule fois', () => {
    const texte =
      'AUTOWIN_PROMPT_V1: [90] Commit la correction.\nAUTOWIN_PROMPT_V1: [70] Push sur main.'
    expect(extrairePropositionsSuite(texte, 'corrige et publie')).toEqual([
      { texte: PROMPT_SALVAGE, score: 90 }
    ])
  })

  it('les lignes notées disparaissent toutes de l’affichage', () => {
    expect(retirerLignePromptSuivant(`avant\n${TROIS}`)).toBe('avant\nbilan')
  })
})

describe('retrait de la ligne technique de l’affichage', () => {
  it('retire la ligne et rien d’autre', () => {
    expect(retirerLignePromptSuivant(`avant\n${LIGNE}\napres`)).toBe('avant\napres')
  })

  it('retire aussi une ligne PARTIELLE pendant le streaming — pas de clignotement', () => {
    expect(retirerLignePromptSuivant('texte\nAUTOWIN_PROMPT_V1: Lance le ter')).toBe('texte')
  })

  it('retire même le marqueur seul, encore sans ses deux-points', () => {
    expect(retirerLignePromptSuivant('texte\nAUTOWIN_PROMPT_V')).toBe('texte')
  })

  it.each(['\n', '\r\n'])('préserve la ligne vide qui termine la citation en %j', (saut) => {
    const cite = ['> Exemple', 'AUTOWIN_FIN_V1', ''].join(saut)
    for (const fin of ['', saut]) {
      const texte = cite + saut + LIGNE + fin
      expect(retirerLignePromptSuivant(texte)).toBe(cite)
      expect(lireSuites(texte).principale).toBe('Lance le terrain sur le build du pari.')
    }
  })

  it('laisse intact un texte qui n’en porte pas', () => {
    expect(retirerLignePromptSuivant('rien a retirer')).toBe('rien a retirer')
  })

  it('PRÉSERVE la ligne citée dans un bloc de code : c’est de la documentation, pas du bruit', () => {
    const texte = 'Format :\n```\nAUTOWIN_PROMPT_V1: exemple\n```\nfin'
    expect(retirerLignePromptSuivant(texte)).toBe(texte)
  })

  it('CRLF : ne laisse pas de « \\r\\n » en fin, et garde l’alignement des autres lignes', () => {
    expect(retirerLignePromptSuivant(`fin\r\n${LIGNE}\r\n`)).toBe('fin')
    expect(retirerLignePromptSuivant(`avant\r\n${LIGNE}\r\napres\r\n`)).toBe('avant\r\napres\r\n')
  })

  it('ne laisse pas une ligne vide en fin de texte à la place de la ligne retirée', () => {
    expect(retirerLignePromptSuivant(`fin du travail\n${LIGNE}`)).toBe('fin du travail')
  })
})

describe('publication → /git (conv-1250)', () => {
  it('la suite proposée invoque /git, qui trie, publie selon le dépôt et range', () => {
    expect(skillNommeeEnTete(PROMPT_SALVAGE, ['git', 'salvage'])).toMatchObject({
      skill: 'git',
      barre: true
    })
  })
  it('/git compte comme l’ordre de tri, au même titre que /salvage', () => {
    expect(ordreDeTriDejaJoue('/git')).toBe(true)
    expect(ordreDeTriDejaJoue('/git pr')).toBe(true)
    expect(ordreDeTriDejaJoue('/salvage push main origin')).toBe(true)
    expect(estPromptDePublication('Lance /git pour publier le lot.')).toBe(false)
  })
  it('un chemin qui contient /git ou /salvage n’est pas un ordre de tri', () => {
    expect(ordreDeTriDejaJoue('regarde src/main/git/git-read-main.ts')).toBe(false)
    expect(ordreDeTriDejaJoue('lance scripts/salvage-resurrection.mjs')).toBe(false)
    const publier = 'Pousse sur main la correction de src/main/git/git-read-main.ts.'
    expect(estPromptDePublication(publier)).toBe(true)
  })
})

describe('publication → /salvage', () => {
  it('réécrit un prompt de publication en /salvage', () => {
    expect(
      extrairePromptSuivant('AUTOWIN_PROMPT_V1: Commit et push les deux corrections sur main.')
    ).toBe(PROMPT_SALVAGE)
    expect(extrairePromptSuivant('AUTOWIN_PROMPT_V1: Ouvre une pull request pour ce lot.')).toBe(
      PROMPT_SALVAGE
    )
  })
  it('laisse intact un prompt qui ne publie rien', () => {
    expect(extrairePromptSuivant('AUTOWIN_PROMPT_V1: Lance le terrain sur X.')).toBe(
      'Lance le terrain sur X.'
    )
  })

  /*
   * Vecu le 2026-09-03 : le tri venait d'etre TERMINE dans le tour, et la suite utile
   * etait de restaurer un fichier precis. Le garde-fou a quand meme tout remplace par `/salvage`,
   * effacant la seule cible que le tour avait identifiee.
   */
  it("ne reecrit pas quand publier n'est que la SUITE d'un autre acte", () => {
    const prompt =
      'Restaure skills/arena/SKILL.md pour recuperer la journalisation des 4 bras, puis publie le curseur de volume.'
    expect(extrairePromptSuivant(`AUTOWIN_PROMPT_V1: ${prompt}`)).toBe(prompt)
  })

  it('ne reecrit pas un prompt qui EST deja un ordre de tri', () => {
    const prompt = 'Lance /salvage sur les 2 travaux ChatComposer.tsx avant de publier.'
    expect(extrairePromptSuivant(`AUTOWIN_PROMPT_V1: ${prompt}`)).toBe(prompt)
  })

  it("reecrit toujours quand publier EST l'acte principal, meme suivi d'une suite", () => {
    expect(
      extrairePromptSuivant('AUTOWIN_PROMPT_V1: Publie le lot sur main, puis relance les tests.')
    ).toBe(PROMPT_SALVAGE)
  })
})

describe('toutes les formes de « publier »', () => {
  const formes = [
    'Publie ce lot sur main.',
    'Publication des deux commits.',
    'Ce travail est publié, enchaîne dessus.',
    'Déploie la version.',
    'Fais la mise en ligne.',
    'Prépare la release.',
    'Fusionne la branche dans main.'
  ]
  for (const forme of formes) {
    it(`réécrit « ${forme} » en /salvage`, () => {
      expect(extrairePromptSuivant(`AUTOWIN_PROMPT_V1: ${forme}`)).toBe(PROMPT_SALVAGE)
    })
  }
  it('ne se déclenche pas sur un prompt sans acte de publication', () => {
    expect(
      extrairePromptSuivant('AUTOWIN_PROMPT_V1: Relis le journal des gels et résume-le.')
    ).toBe('Relis le journal des gels et résume-le.')
  })
})

/*
 * VECU LE 2026-09-11. Un tour qui corrige le comptage du budget termine par
 * « …sans créer de doublon avec les lignes déjà PRÉSENTES ». L'utilisateur n'a vu AUCUN prompt
 * dans son champ de saisie.
 *
 * Cause : l'alternative `\bPR\b` du detecteur d'actes de publication. En JavaScript, `\b` est une
 * frontiere ASCII — `é` n'est pas un caractere de mot. Le « pr » de « présentes » est donc encadre
 * de deux frontieres et matche le sigle « PR » (pull request). Le prompt a ete classe publication,
 * puis SUPPRIME par la regle « publication jamais demandee ».
 *
 * Le francais est plein de « pr » suivis d'un accent : présentes, prêt, prévois, prépare.
 */
describe('frontieres de mots — un accent ne coupe pas un mot', () => {
  const PROMPT_SANS_PUBLICATION =
    'Écris un script de rattrapage qui rejoue les événements chat-usage dans cost.jsonl, sans créer de doublon avec les lignes déjà présentes.'

  it('« présentes » ne fait pas passer un prompt pour une pull request', () => {
    expect(estPromptDePublication(PROMPT_SANS_PUBLICATION)).toBe(false)
  })

  it.each(['prépare le terrain', 'prêt à relire', 'prévois un test de reprise'])(
    'ni %s',
    (prompt) => {
      expect(estPromptDePublication(prompt)).toBe(false)
    }
  )

  it('le prompt survit donc jusqu au champ de saisie', () => {
    expect(
      extrairePromptSuivant(
        `bilan\n\nAUTOWIN_PROMPT_V1: ${PROMPT_SANS_PUBLICATION}`,
        'Corrige ce defaut du comptage de budget'
      )
    ).toBe(PROMPT_SANS_PUBLICATION)
  })

  it('mais le VRAI sigle PR reste detecte', () => {
    expect(estPromptDePublication('Ouvre la PR sur main')).toBe(true)
    expect(estPromptDePublication('ouvre une pull request')).toBe(true)
  })
})

describe('dossier de travail sans depot git', () => {
  // Mesure des saisies des 09 et 10/09/2026 : trois relances de l'utilisateur pour le meme motif
  // (« j'ai pas de git arrete de me casser les couilles pour publier ») sur un dossier sans `.git`.
  it('ne reecrit plus une suite de publication en ordre de tri quand il n’y a aucun depot', () => {
    expect(estPromptDePublication('Commit et push la correction sur main', undefined, false)).toBe(
      false
    )
    expect(estPromptDePublication('Ouvre une pull request', 'corrige le bouton', false)).toBe(false)
  })

  it('garde le garde-fou quand le depot existe, et quand l’appelant ne sait pas', () => {
    expect(estPromptDePublication('Commit et push la correction sur main', undefined, true)).toBe(
      true
    )
    expect(estPromptDePublication('Commit et push la correction sur main')).toBe(true)
  })
})
