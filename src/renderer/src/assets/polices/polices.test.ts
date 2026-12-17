import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Les polices d'Autowin : Geist pour lire, Geist Mono pour le code, Sora pour les chiffres.
 * Une police absente du poste ne casse rien à l'écran : elle est remplacée en silence par Segoe UI.
 * Ce test tient donc ce que l'œil ne voit pas : les fichiers sont là, les jetons les nomment, et
 * aucune feuille n'écrit une famille en dur à côté des jetons.
 */
const SOURCES = 'src/renderer/src'
const lire = (chemin: string): string => readFileSync(`${SOURCES}/${chemin}`, 'utf8')
const sansCommentaires = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** La valeur d'un jeton dans la dernière règle qui porte exactement ce sélecteur. */
function jeton(feuille: string, selecteur: string, nom: string): string | undefined {
  const regles = [...sansCommentaires(lire(feuille)).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].trim() === selecteur)
    .map((m) => new RegExp(`${nom}:\\s*([^;]+);`).exec(m[2])?.[1].replace(/\s+/g, ' ').trim())
  return regles.filter(Boolean).pop()
}

describe('polices embarquées', () => {
  const css = lire('assets/polices/polices.css')
  const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1])

  it('chaque @font-face pointe un fichier présent, et chaque fichier est déclaré', () => {
    const declares = faces.map((f) => /url\('\.\/([^']+)'\)/.exec(f)?.[1] ?? '')
    expect(declares.filter((f) => !existsSync(`${SOURCES}/assets/polices/${f}`))).toEqual([])
    const presents = readdirSync(`${SOURCES}/assets/polices`).filter((f) => f.endsWith('.woff2'))
    expect([...declares].sort()).toEqual(presents.sort())
  })

  it('la licence libre de chaque famille est livrée avec elle', () => {
    for (const famille of ['geist', 'geist-mono', 'sora'])
      expect(lire(`assets/polices/${famille}.OFL.txt`)).toContain('SIL OPEN FONT LICENSE')
  })

  it('la feuille est chargée avant les thèmes', () => {
    expect(lire('assets/main.css')).toMatch(/@import '\.\/polices\/polices\.css';/)
  })
})

describe('jetons de police', () => {
  const HOLO = ":root[data-theme='nebuleuse-verre']"
  const HOLO_BLANC = ":root[data-theme='holographique-clair']"
  it.each([
    ['assets/theme.css', ':root'],
    ['assets/theme-nebuleuse-verre.css', HOLO],
    ['assets/theme-holographique-clair.css', HOLO_BLANC]
  ])('%s : Geist partout, Geist Mono pour le code', (feuille, selecteur) => {
    expect(jeton(feuille, selecteur, '--font')).toMatch(/^'Geist Variable',/)
    expect(jeton(feuille, selecteur, '--display')).toMatch(/^'Geist Variable',/)
    expect(jeton(feuille, selecteur, '--mono')).toMatch(/^'Geist Mono Variable',/)
  })

  it('les chiffres sont en Sora, de très fins en grand à normaux en petit', () => {
    expect(jeton('assets/theme.css', ':root', '--chiffres')).toMatch(/^'Sora Variable',/)
    expect(jeton('assets/theme.css', ':root', '--chiffres-fin')).toBe('200')
    expect(jeton('assets/theme.css', ':root', '--chiffres-petit')).toBe('400')
  })

  it.each([
    ['assets/theme-ninja-claude.css', ":root[data-theme='ninja-claude']"],
    ['assets/theme-vanilla-claude.css', ":root[data-theme='vanilla-claude'][data-base='clair']"],
    ['assets/theme-nier-automata.css', ":root[data-theme='nier-automata'][data-base='clair']"],
    ['assets/theme-modes.css', ":root[data-theme^='malvoyant-']"]
  ])('%s : un thème qui a SA police la garde, chiffres compris', (feuille, selecteur) => {
    expect(jeton(feuille, selecteur, '--chiffres')).toBe('var(--font)')
    // Sans Sora, un trait de 200 n'est plus un style : c'est un texte illisible.
    expect(jeton(feuille, selecteur, '--chiffres-fin')).toBe('400')
  })

  it('la machine à écrire garde Courier, chiffres compris', () => {
    const machine = ":root[data-theme='machine-a-ecrire']"
    expect(jeton('assets/theme-modes.css', machine, '--chiffres')).toMatch(/^'Courier Prime',/)
    expect(jeton('assets/theme-modes.css', machine, '--display')).toMatch(/^Georgia,/)
  })
})

it('boutons, champs et code prennent la police du thème, pas celle du navigateur', () => {
  const css = sansCommentaires(lire('assets/theme.css'))
  expect(css).toMatch(/:where\(button, input, select, textarea\)\s*\{\s*font-family:\s*inherit;/)
  expect(css).toMatch(/:where\(code, kbd, pre, samp\)\s*\{\s*font-family:\s*var\(--mono\);/)
})

it('aucune feuille d’interface n’écrit une police en dur à côté des jetons', () => {
  const enDur: string[] = []
  for (const dossier of ['components', 'assets'])
    for (const f of readdirSync(`${SOURCES}/${dossier}`)) {
      if (!f.endsWith('.css') || f.startsWith('theme')) continue
      // Une police voulue en dur le dit sur sa ligne : `police-fixe: <raison>`.
      const css = sansCommentaires(
        lire(`${dossier}/${f}`).replace(/\/\*\s*police-fixe:[\s\S]*?\*\/\s*font[^;]*;/g, '')
      )
      for (const m of css.matchAll(/(?<![\w-])font(?:-family)?:\s*([^;{}]+)/g)) {
        // Une valeur de secours dans `var(--mono, …)` ne s'applique jamais : le jeton est défini.
        const reste = m[1].replace(/var\([^()]*\)/g, '')
        if (/['"]|monospace|serif|Consolas|Menlo|Georgia/.test(reste))
          enDur.push(`${f} : ${m[1].trim()}`)
      }
    }
  expect(enDur).toEqual([])
})
