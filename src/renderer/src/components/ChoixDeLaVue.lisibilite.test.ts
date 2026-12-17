import { readdirSync, readFileSync } from 'node:fs'
import postcss from 'postcss'
import { describe, expect, it } from 'vitest'
import { THEMES } from '../theme-mode'

/**
 * LE MOT CHOISI DU SÉLECTEUR ÉTAT / PROJET / JOUR RESTE LISIBLE DANS CHAQUE THÈME. Il est posé sur le
 * dégradé `--violet` → `--rose`, que chaque thème recolore : le blanc par défaut y tombait à 1,3:1 sur
 * « Machine à écrire » et à 1,8:1 sur « Malvoyant sombre ».
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : retirer `--conv-sur-vif` de l'un de ces thèmes, ou ajouter
 * un thème dont le violet est clair sans y poser un texte sombre.
 */
const dossier = new URL('../assets/', import.meta.url)
const NOMS = ['--violet', '--rose', '--on-accent', '--bg-0', '--conv-sur-vif']

/** Chaque bloc de jetons des feuilles de thème : son sélecteur et ce qu'il déclare. */
const blocs = [
  ...readdirSync(dossier)
    .filter((f) => /^theme.*\.css$/.test(f) && !/genere|planchers/.test(f))
    .map((f) => new URL(f, dossier)),
  new URL('./ChatView.css', import.meta.url)
].flatMap((feuille) => {
  const trouves: Array<{ selecteur: string; jetons: Record<string, string> }> = []
  postcss.parse(readFileSync(feuille, 'utf8')).walkRules((regle) => {
    const jetons: Record<string, string> = {}
    regle.walkDecls((d) => {
      if (NOMS.includes(d.prop)) jetons[d.prop] = d.value
    })
    if (Object.keys(jetons).length > 0)
      for (const selecteur of regle.selectors) trouves.push({ selecteur, jetons })
  })
  return trouves
})

/** Les jetons d'un thème, la page nue d'abord, puis sa base claire, puis ses propres blocs. */
function jetonsDe(id: string, base: string): (nom: string) => string {
  const siens = blocs.filter(({ selecteur: s }) => s.includes(`[data-theme='${id}']`))
  const valeurs = Object.assign(
    {},
    ...blocs.filter(({ selecteur: s }) => s === ':root' || s === '.conv-pane').map((b) => b.jetons),
    ...(base === 'clair'
      ? blocs.filter(({ selecteur: s }) => s === ":root[data-base='clair']").map((b) => b.jetons)
      : []),
    ...siens.filter(({ selecteur: s }) => /^:root\S*( \.conv-pane)?$/.test(s)).map((b) => b.jetons)
  ) as Record<string, string>
  const lire = (nom: string): string => {
    const renvoi = /^var\((--[\w-]+)\)$/.exec(valeurs[nom] ?? '')
    return renvoi ? lire(renvoi[1]) : valeurs[nom]
  }
  return lire
}

function luminance(hexa: string): number {
  const [r, v, b] = [1, 3, 5]
    .map((i) => parseInt(hexa.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * v + 0.0722 * b
}
function contraste(a: string, b: string): number {
  const [clair, sombre] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (clair + 0.05) / (sombre + 0.05)
}

describe('le mot choisi du sélecteur', () => {
  it.each(THEMES)('tient 3:1 aux deux bouts du dégradé — $libelle', ({ id, base }) => {
    const jeton = jetonsDe(id, base)
    for (const bout of ['--violet', '--rose'])
      expect(contraste(jeton('--conv-sur-vif'), jeton(bout)), bout).toBeGreaterThanOrEqual(3)
  })
})
