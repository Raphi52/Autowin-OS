import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { exigerAJour, FEUILLES, messageDeRetard, regenerer } from './feuilles-generees.mjs'

const ASSETS = fileURLToPath(new URL('../src/renderer/src/assets', import.meta.url))
const couche = (carte, bouton) =>
  `/* ---- components/Carte.css ---- */\n.x { color: ${carte} }\n/* ---- components/Bouton.css ---- */\n.y { color: ${bouton} }\n`

describe('feuilles de thème générées', () => {
  it('dit en UNE ligne la feuille en retard, la feuille modifiée et la commande à lancer', () => {
    expect(
      messageDeRetard('theme-x.genere.css', couche('red', 'blue'), couche('red', 'green'))
    ).toBe(
      'theme-x.genere.css est en retard (écart venu de components/Bouton.css) : lance « node scripts/feuilles-generees.mjs »'
    )
  })

  it('ne dit rien d’une feuille à jour, et nomme quand même la commande sans origine connue', () => {
    expect(messageDeRetard('a.css', 'x', 'x')).toBeNull()
    expect(messageDeRetard('a.css', 'x', 'y')).toBe(
      'a.css est en retard : lance « node scripts/feuilles-generees.mjs »'
    )
  })

  it('connaît toute feuille du dossier nommée « .genere.css »', () => {
    const generees = readdirSync(ASSETS).filter((nom) => nom.endsWith('.genere.css'))
    expect(generees.length).toBeGreaterThan(6)
    expect(generees.filter((nom) => !(nom in FEUILLES))).toEqual([])
  })

  it('n’écrit que les feuilles en retard, et s’arrête si elles ne se stabilisent pas', () => {
    const vraies = { ...FEUILLES }
    try {
      for (const nom of Object.keys(FEUILLES))
        FEUILLES[nom] = () => readFileSync(join(ASSETS, nom), 'utf8')
      const ecrire = vi.fn()
      expect(regenerer(ecrire)).toEqual([])
      expect(ecrire).not.toHaveBeenCalled()
      FEUILLES['theme-clair-gris.css'] = () => '.neuf {}'
      expect(() => exigerAJour('theme-clair-gris.css')).toThrow(
        /^theme-clair-gris\.css est en retard.*lance « node scripts\/feuilles-generees\.mjs »$/
      )
      expect(() => exigerAJour('theme-nier-automata.genere.css')).not.toThrow()
      // L'écriture factice ne change rien au disque : la feuille reste en retard à chaque passe.
      expect(() => regenerer(ecrire)).toThrow('theme-clair-gris.css')
      expect(new Set(ecrire.mock.calls.map(([nom]) => nom))).toEqual(
        new Set(['theme-clair-gris.css'])
      )
    } finally {
      Object.assign(FEUILLES, vraies)
    }
  })
})
