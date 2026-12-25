import { describe, expect, it } from 'vitest'
import {
  constatsDesMurs,
  genesParOutil,
  ligneQuiProduit,
  morceauxDuMessage,
  mursRecurrents,
  phraseDuMessage,
  type RegistreDesMurs
} from './murs-recurrents'
import type { FichierAudite } from './audit-interne'

/*
 * Les signatures viennent du VRAI registre du poste (`murs-rencontres.json`, relevé du 2026-11-13),
 * recopiées telles que `signatureDEchec` les écrit : minuscules, nombres en `<n>`, coupées par
 * les deux bouts au-delà de 80 caractères.
 */
const INTROUVABLE = 'conversation_read::conversation introuvable: conv-<n>'
const RELIRE =
  'verify::{"allowed":true,"ok":false,"exitcode":<n…: agis sur la cause au lieu de relire."}'
const BUREAU =
  'bureau_cache_agir::{"ok":false,"id":"chat-conv-<n>","detail…e fenetre en (<n>,<n>) dans ce bureau."}'
const TYPAGE =
  'verify::{"allowed":true,"ok":false,"exitcode":<n… does not exist on type \'commandspec\'."}'
const TYPE_CITE =
  'verify::{"allowed":true,"ok":false,"exitcode":<n…uvrirlot: (rang: number) => void; }>\'."}'

/** `fils` fils récents (4 par défaut) qui ont tous buté sur chacune des `signatures`. */
function registre(signatures: string | string[], fils = 4): RegistreDesMurs {
  return Object.fromEntries(
    Array.from({ length: fils }, (_, i) => [`conv-${100 + i}`, [signatures].flat()])
  )
}

const fichier = (chemin: string, ...lignes: string[]): FichierAudite => ({
  chemin,
  contenu: lignes.join('\n')
})

const CODE: FichierAudite[] = [
  fichier(
    'src/main/commands/conversations.ts',
    '// conversation introuvable: on le dit sans planter',
    "  if (!c) throw new Error(`conversation introuvable: ${s('id')}`)"
  ),
  fichier(
    'src/main/commands/rejeu.ts',
    "  'Rien n’a pu ' +",
    "  'fait changer entre-temps : agis sur la cause au lieu de relire.'"
  ),
  fichier(
    'src/main/commands/outils-bureau.ts',
    "  if (!travail) return refus('Refusé : passe `travail`, ce que tu fais dans ce bureau.')"
  ),
  fichier(
    'src/renderer/textes.ts',
    "  'Auto mode: {fichier} still does not exist after {heures} h.'"
  ),
  fichier('src/renderer/SuperConvMosaique.tsx', '  onOuvrirLot: (rang: number) => void'),
  fichier(
    'src/main/commands/conversations.test.ts',
    "  expect(() => lire()).toThrow('conversation introuvable: conv-9')"
  )
]

describe('mursRecurrents — les murs que plusieurs fils ont rencontrés', () => {
  it('compte chaque fil une fois, lit l’ancien format et le format daté, et garde ceux du seuil', () => {
    const date = '2026-11-13T10:00:00.000Z'
    const murs: RegistreDesMurs = {
      'conv-1': [INTROUVABLE, INTROUVABLE],
      'conv-2': [{ signature: INTROUVABLE, derniereFois: date }],
      'conv-3': [INTROUVABLE, RELIRE],
      'conv-4': [{ signature: INTROUVABLE, derniereFois: date }, RELIRE],
      'conv-5': [RELIRE, 12, { pas: 'une entrée' }, 'pas une signature'],
      'conv-6': 'pas une liste'
    }
    expect(mursRecurrents(murs)).toEqual([{ signature: INTROUVABLE, fils: 4 }])
    // Une chaîne sans `outil::` n'est pas une signature : ignorée même au seuil le plus bas.
    expect(mursRecurrents(murs, { seuil: 1 }).map((m) => m.signature)).not.toContain(
      'pas une signature'
    )
    expect(mursRecurrents(murs, { seuil: 3 })).toEqual([
      { signature: INTROUVABLE, fils: 4 },
      { signature: RELIRE, fils: 3 }
    ])
  })

  it('ne relit que les fils les plus récents, rangés par leur numéro', () => {
    const murs: RegistreDesMurs = {
      'conv-9': [RELIRE],
      'conv-10': [RELIRE],
      'conv-100': [INTROUVABLE],
      'conv-101': [INTROUVABLE]
    }
    expect(mursRecurrents(murs, { seuil: 2, fils: 2 })).toEqual([
      { signature: INTROUVABLE, fils: 2 }
    ])
  })
})

describe('morceauxDuMessage — le texte littéral, sans ce que la normalisation a remplacé', () => {
  it('coupe aux nombres, aux chemins, au JSON et à la coupure, la tête d’abord', () => {
    const [tete, ...reste] = morceauxDuMessage(BUREAU.slice(BUREAU.indexOf('::') + 2))
    expect(tete![0]).toBe('e fenetre en (')
    expect(reste.map((suites) => suites[0])).toEqual([') dans ce bureau.'])
  })

  it('garde les suites de deux mots et plus, assez longues pour ne pas être partout', () => {
    const [tete] = morceauxDuMessage('conversation introuvable: conv-<n>')
    // « conv- » seul (un mot) et « introuvable: » seul ne sont pas des suites : trop communs.
    expect(tete).toEqual([
      'conversation introuvable: conv-',
      'conversation introuvable:',
      'introuvable: conv-'
    ])
    expect(morceauxDuMessage('{"allowed":true,"ok":false}')).toEqual([])
  })
})

describe('ligneQuiProduit — la ligne du dépôt qui écrit le message', () => {
  it('trouve la chaîne qui produit le message, pas le commentaire ni le test qui le citent', () => {
    expect(ligneQuiProduit(INTROUVABLE, CODE)).toMatchObject({
      chemin: 'src/main/commands/conversations.ts',
      ligne: 2,
      tete: 'conversation introuvable: conv'
    })
  })

  it('retrouve la fin d’un message coupé, posée par l’outil après un résultat JSON', () => {
    expect(ligneQuiProduit(RELIRE, CODE)).toMatchObject({
      chemin: 'src/main/commands/rejeu.ts',
      ligne: 2
    })
  })

  it.each([
    ['ne partage que la fin du message (script PowerShell non lu)', BUREAU],
    ['ne partage qu’un bout de phrase anglaise (erreur de typage)', TYPAGE],
    ['cite un type, hors de toute chaîne (erreur de typage)', TYPE_CITE]
  ])('aucun ancrage quand la seule ligne proche %s', (_cas, signature) => {
    expect(ligneQuiProduit(signature, CODE)).toBeUndefined()
  })

  it('à recouvrement égal, src/ passe devant scripts/', () => {
    const doublon = [
      fichier('scripts/outil.mjs', "throw new Error('conversation introuvable: ' + id)"),
      fichier('src/main/a.ts', "throw new Error('conversation introuvable: ' + id)")
    ]
    expect(ligneQuiProduit(INTROUVABLE, doublon)?.chemin).toBe('src/main/a.ts')
  })
})

describe('constatsDesMurs — des candidats de la veille ancrés dans le code', () => {
  it('rend le mur ancré, la ligne recopiée en citation, et laisse les murs sans ancrage', () => {
    // Douze fils ont buté sur les deux murs ; seul celui que le code produit devient un constat.
    const constats = constatsDesMurs(registre([INTROUVABLE, BUREAU], 12), CODE)
    expect(constats).toEqual([
      {
        classe: 'mur-recurrent',
        titre:
          'L’outil « conversation_read » bute au même endroit dans plusieurs fils : « conversation introuvable: conv »'.replace(
            '’',
            "'"
          ),
        ancrage: 'src/main/commands/conversations.ts:2',
        citation: "if (!c) throw new Error(`conversation introuvable: ${s('id')}`)",
        consequence: expect.stringContaining('12 des 100 derniers fils qui ont buté sur un outil'),
        effort: 'petit',
        valeur: 'forte'
      }
    ])
  })

  it('un message coupé en plein mot retrouve son premier mot dans la ligne du code', () => {
    // Forme relevée dans le registre du poste le 2026-12-25 : le titre affichait « es numéros… ).
    const signature =
      'navigateur_agir::{"ok":false,"refus":"cible-introuvable",…es numéros changent à chaque lecture)."}'
    const code = [
      {
        chemin: 'src/main/bureau/navigateur-integre.ts',
        contenu: `const M =\n  "La page a changé. Relis-la (les numéros changent à chaque lecture)."\n`
      }
    ]
    const [constat] = constatsDesMurs(registre(signature, 4), code)
    expect(constat?.titre).toContain('« les numéros changent à chaque lecture »')
    expect(constat?.ancrage).toBe('src/main/bureau/navigateur-integre.ts:2')
  })

  it('le titre ne bouge pas avec le nombre de fils : la veille déduplique sur lui', () => {
    const quatre = constatsDesMurs(registre(INTROUVABLE, 4), CODE)[0]!
    const neuf = constatsDesMurs(registre(INTROUVABLE, 9), CODE)[0]!
    expect(neuf.titre).toBe(quatre.titre)
    expect(quatre.valeur).toBe('moyenne')
  })
})

describe('phraseDuMessage — la phrase utile d’un résultat JSON, même coupé', () => {
  // Formes relevées dans le registre du poste le 2026-12-24.
  it.each([
    [
      'coupé dans sa phrase',
      '{"ok":false,"reason":"vue système à port…» sort du périmètre de la base ciblée."}',
      'vue système à port…» sort du périmètre de la base ciblée.'
    ],
    [
      'coupé avant sa phrase, une autre clé derrière',
      '{"ok":false,"code":"ambigu","arrive":"no…un des candidats.","id":"chat-conv-<n>"}',
      '…un des candidats.'
    ],
    [
      'coupé dans le nom de la clé',
      '{"ok":false,"id":"chat-conv-<n>","detail…e fenetre en (<n>,<n>) dans ce bureau."}',
      '…e fenetre en (<n>,<n>) dans ce bureau.'
    ],
    [
      'la fin gardée n’est que du code : le début seul',
      '{"allowed":false,"reason":"le projet ne …exitcode":null,"command":"","output":""}',
      'le projet ne …'
    ],
    [
      'entier',
      '{"ok":false,"code":<n>,"reason":"nom de base invalide : « »."}',
      'nom de base invalide : « ».'
    ],
    [
      'coupé avant sa clé, la phrase entière derrière',
      '{"lance":true,"commande":"git config --l…>,"detail":"error: no action specified"}',
      'error: no action specified'
    ],
    [
      'entier, avec des points de suspension d’origine',
      '{"ok":false,"detail":"attends… puis relance.","id":"x"}',
      'attends… puis relance.'
    ],
    [
      'caractères échappés',
      '{"ok":false,"reason":"sql-prod\\\\prod dit \\"non\\"\\nfin"}',
      'sql-prod\\prod dit "non" fin'
    ]
  ])('%s', (_cas, message, phrase) => {
    expect(phraseDuMessage(message)).toBe(phrase)
  })

  it.each([
    ['du texte simple', 'conversation introuvable: conv-<n>'],
    ['du texte qui cite du JSON', 'attendu {"reason":"x"}, reçu rien'],
    [
      'un résultat sans phrase',
      '{"allowed":true,"stored":false,"detail":…,"confidence":"high","truncated":false}}'
    ],
    [
      'un bout de commande, qui n’est pas une phrase',
      '{"ok":false,"arrive":"incertain","refais…<n> -originey <n>","id":"chat-conv-<n>"}'
    ],
    ['vide', '']
  ])('laisse tel quel %s', (_cas, message) => {
    expect(phraseDuMessage(message)).toBe(message)
  })
})

describe('genesParOutil — les outils qui bloquent le plus de fils', () => {
  const MAINTENANT = Date.parse('2026-12-24T12:00:00.000Z')
  const JOUR = 86_400_000
  const mur = (signature: string, ageMs = 0): unknown => ({
    signature,
    derniereFois: new Date(MAINTENANT - ageMs).toISOString()
  })
  const genes = (registre: RegistreDesMurs): unknown => genesParOutil(registre, MAINTENANT)

  it('réunit les variantes d’un outil et montre l’erreur vue dans le plus de fils', () => {
    expect(
      genes({
        'conv-1': [mur('grow_bilan::a'), mur('grow_bilan::b'), mur('verify::rouge')],
        'conv-2': [mur('grow_bilan::b')],
        'conv-3': [mur('grow_bilan::c')]
      })
    ).toEqual([
      { outil: 'grow_bilan', fils: 3, message: 'b' },
      { outil: 'verify', fils: 1, message: 'rouge' }
    ])
  })

  it('montre la phrase d’un résultat JSON, et réunit les résultats qui disent la même', () => {
    expect(
      genes({
        'conv-1': [mur('sql_query::{"ok":false,"reason":"hors périmètre."}')],
        'conv-2': [mur('sql_query::{"ok":false,"code":<n>,"reason":"hors périmètre."}')],
        'conv-3': [mur('sql_query::autre refus')]
      })
    ).toEqual([{ outil: 'sql_query', fils: 3, message: 'hors périmètre.' }])
  })

  it('une phrase passe devant un résultat illisible plus fréquent, montré faute de mieux', () => {
    const brut = '{"lance":true,"exitcode":<n>,"detail":""}'
    expect(
      genes({
        'conv-1': [mur(`run::${brut}`), mur(`verify::${brut}`)],
        'conv-2': [mur(`run::${brut}`)],
        'conv-3': [mur('run::commande refusée')]
      })
    ).toEqual([
      { outil: 'run', fils: 3, message: 'commande refusée' },
      { outil: 'verify', fils: 1, message: brut }
    ])
  })

  it('rend 5 outils au plus ; à égalité, l’ordre alphabétique', () => {
    const outils = ['f', 'b', 'e', 'a', 'd', 'c']
    const registre = { 'conv-1': outils.map((o) => mur(`${o}::x`)), 'conv-2': [mur('f::x')] }
    expect(genesParOutil(registre, MAINTENANT).map((g) => g.outil)).toEqual([
      'f',
      'a',
      'b',
      'c',
      'd'
    ])
  })

  it('registre vide : rien, sans erreur', () => {
    expect(genes({})).toEqual([])
  })

  it('compte 7 jours pile, ignore au-delà et dans le futur', () => {
    expect(
      genes({
        'conv-1': [mur('pile::x', 7 * JOUR)],
        'conv-2': [mur('vieux::x', 7 * JOUR + 1)],
        'conv-3': [mur('futur::x', -1)]
      })
    ).toEqual([{ outil: 'pile', fils: 1, message: 'x' }])
  })

  it('ignore une entrée sans date, sans outil, mal datée ou mal formée, et compte les autres', () => {
    expect(
      genes({
        'conv-1': ['ancien::sans date', mur('sans outil'), mur('::sans nom'), null, 3],
        'conv-2': [{ signature: 'x::y', derniereFois: 'hier' }, { signature: 'x::y' }],
        'conv-3': 'pas une liste',
        'conv-4': [mur('bon::ok')]
      })
    ).toEqual([{ outil: 'bon', fils: 1, message: 'ok' }])
  })
})
