import { describe, expect, it } from 'vitest'
import { MODELES_DE_REPONSE, pageDesBlocs } from './modeles-de-reponse'
import { defautDeCloture, INTITULES_DE_CLOTURE } from './rubriques-de-cloture'

/**
 * UNE VRAIE CLÔTURE, PAS SES SIGNES. Le contrôle acceptait n'importe quel « ✅ » suivi d'un « 👉 » :
 * un exemple cité, deux emojis dans une phrase, trois rubriques sur quatre. Rejoué sur 1 449 réponses
 * réelles que l'ancien contrôle acceptait : 1 437 passent, 12 sont refusées, toutes incomplètes.
 */
const BLOC = [
  '✅ Fait',
  '1. Test rouge puis vert.',
  '',
  '📍 Maintenant',
  'Corrigé.',
  '',
  '⏳ Reste à faire',
  'Rien.',
  '',
  '👉 Recommandé',
  'Relire la capture.'
]
const bloc = (remplacer: (lignes: string[]) => string[] = (l) => l): string =>
  remplacer([...BLOC]).join('\n')
const sans = (...rangs: number[]): string =>
  bloc((l) => l.filter((_, rang) => !rangs.includes(rang)))

describe('les quatre rubriques, nommées, dans l’ordre, avec un contenu', () => {
  it.each<[string, string]>([
    ['titres seuls', bloc()],
    [
      'sur une ligne',
      '✅ Fait : posé.\n📍 Maintenant : vert.\n⏳ Reste à faire : rien.\n👉 Recommandé : relire.'
    ],
    ['titres Markdown', bloc((l) => l.map((x) => (/^[✅📍⏳👉]/u.test(x) ? `### ${x}` : x)))],
    ['en gras', bloc((l) => l.map((x) => (/^[✅📍⏳👉]/u.test(x) ? `**${x}**` : x)))],
    [
      'titres Markdown en gras',
      bloc((l) => l.map((x) => (/^[✅📍⏳👉]/u.test(x) ? `### __${x}__` : x)))
    ],
    [
      'gras sur le nom',
      '✅ **Fait** : a\n📍 **Maintenant :** b\n⏳ **Reste à faire** : c\n👉 **Recommandé** : d'
    ],
    ['en liste', '- ✅ Fait : a\n- 📍 Maintenant : b\n- ⏳ Reste à faire : c\n- 👉 Recommandé : d'],
    ['fins de ligne Windows', bloc().replace(/\n/g, '\r\n')],
    ['suivies des lignes de l’app', `${bloc()}\n\nAUTOWIN_BESOIN_V1: suite`],
    [
      'question facultative à sa place',
      bloc((l) => [...l.slice(0, 9), '❓ À éclaircir', '1. Quel port ?', '', ...l.slice(9)])
    ],
    ['une commande pour seul contenu', `${sans(10)}\n\`\`\`bash\nnpm run dev\n\`\`\``],
    ['dernière de plusieurs clôtures', `${sans(3, 4)}\n\n${bloc()}`]
  ])('accepte : %s', (_cas, texte) => {
    expect(defautDeCloture(texte)).toBeUndefined()
  })

  it.each<[string, string, string]>([
    ['deux emojis', 'C’est en place ✅\n\n👉 Regarde la page.', 'il manque'],
    ['une rubrique absente', sans(3, 4), 'il manque « 📍 Maintenant »'],
    [
      'les mots sans leur emoji',
      'Fait : a\nMaintenant : b\nReste à faire : c\nRecommandé : d',
      'il manque'
    ],
    [
      'rubriques inversées',
      bloc((l) => [...l.slice(3, 6), ...l.slice(0, 3), ...l.slice(6)]),
      'ordre'
    ],
    ['recommandation en tête', bloc((l) => [...l.slice(9), '', ...l.slice(0, 9)]), 'ordre'],
    ['rubrique vide', sans(4), '« 📍 Maintenant » est vide'],
    [
      'numéro de liste seul',
      bloc((l) => l.map((x) => (x === 'Corrigé.' ? '1. …' : x))),
      'est vide'
    ],
    ['bloc de code vide', `${sans(10)}\n\x60\x60\x60bash\n\x60\x60\x60`, 'est vide'],
    [
      'dernière rubrique vide',
      `${sans(10)}\n\nAUTOWIN_BESOIN_V1: suite`,
      '« 👉 Recommandé » est vide'
    ],
    [
      'contenu de pure forme',
      bloc((l) => l.map((x) => (x === 'Corrigé.' ? '- …' : x))),
      'est vide'
    ],
    ['exemple dans un bloc de code', `Le format :\n\`\`\`\n${bloc()}\n\`\`\``, 'il manque'],
    ['exemple indenté', `Le format :\n\n${bloc((l) => l.map((x) => `    ${x}`))}`, 'il manque'],
    [
      'question vide',
      bloc((l) => [...l.slice(0, 9), '❓ À éclaircir', '', ...l.slice(9)]),
      '« ❓ À éclaircir » est vide'
    ],
    ['question après la recommandation', `${bloc()}\n\n❓ À éclaircir\n1. Quel port ?`, 'se place']
  ])('refuse : %s', (_cas, texte, defaut) => {
    expect(defautDeCloture(texte)).toContain(defaut)
  })
})

describe('une page dessinée est une réponse lue, pas un exemple', () => {
  const html = (corps: string): string => `Voilà.\n\n\`\`\`html-render\n${corps}\n\`\`\``

  it('html-render : c’est son texte visible qui compte', () => {
    expect(defautDeCloture(html(`<pre><code>${bloc()}</code></pre>`))).toContain('il manque')
    expect(
      defautDeCloture(
        html(
          '<div><b class="aw-ok">✅ Fait</b><ol><li>Posé</li></ol><b>📍 Maintenant</b><br>Vert<br>' +
            '<b>⏳ Reste à faire</b> : rien<br><b>👉 Recommandé</b><p>Relire</p></div>'
        )
      )
    ).toBeUndefined()
    expect(
      defautDeCloture(html('<b>✅ Fait</b><p>Posé</p><b>👉 Recommandé</b><p>x</p>'))
    ).toContain('il manque')
  })

  it('page React : écrite à la main, ou par le modèle de page « cloture »', () => {
    const react = (code: string): string => `\`\`\`page-react suite\n${code}\n\`\`\``
    expect(
      defautDeCloture(
        react(
          `<div>{titre('✅ Fait')}<li>Posé</li>{titre('📍 Maintenant')}<p>Vert</p>` +
            `{titre('⏳ Reste à faire')}<p>Rien</p>{titre('👉 Recommandé')}<p>Relire</p></div>`
        )
      )
    ).toBeUndefined()
    expect(defautDeCloture(react('<p>{titre("✅ Fait")} 👉</p>'))).toContain('il manque')
    const page = (champs: Record<string, unknown>): string =>
      react(pageDesBlocs([{ modele: 'cloture', ...champs }], () => ''))
    const exemple = MODELES_DE_REPONSE.cloture.exemple
    expect(defautDeCloture(page(exemple))).toBeUndefined()
    expect(defautDeCloture(page({ fait: ['a'] }))).toBeDefined()
    expect(defautDeCloture(page({ ...exemple, fait: [] }))).toBeDefined()
    expect(defautDeCloture(page({ ...exemple, reste: '…' }))).toBeDefined()
    expect(defautDeCloture(react('const exemple = {"modele":"cloture"}'))).toBeDefined()
  })
})

it('les intitulés que la consigne du chat impose sont ceux du lecteur', () => {
  expect(INTITULES_DE_CLOTURE).toEqual([
    '✅ Fait',
    '📍 Maintenant',
    '⏳ Reste à faire',
    '👉 Recommandé'
  ])
})
