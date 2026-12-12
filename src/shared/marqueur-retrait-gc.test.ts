import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MARQUEUR_RETRAIT_GC,
  marquerRetraitGc,
  porteLeMarqueurRetraitGc
} from './marqueur-retrait-gc'

describe('marqueur de retrait du /gc', () => {
  it.each([
    `${MARQUEUR_RETRAIT_GC} Vire les 15`,
    'Retire tout ce qui dort [gc:retrait]',
    '[GC:Retrait] Supprime-les',
    '[ gc : retrait ] Supprime-les',
    // Le Markdown échappe parfois les crochets recopiés.
    '\\[gc:retrait\\] Supprime-les'
  ])('se lit où qu’il soit, sous les formes qu’un texte recopié lui donne : %s', (texte) => {
    expect(porteLeMarqueurRetraitGc(texte)).toBe(true)
  })

  it.each([
    'Retire tout ce qui dort',
    'Lance gc-retrait.mjs',
    '[gc] retrait des copies',
    'gc:retrait sans crochets'
  ])('jumeau : sans le marqueur entier, rien n’est lu : %s', (texte) => {
    expect(porteLeMarqueurRetraitGc(texte)).toBe(false)
  })

  it('se pose en tête, une seule fois', () => {
    expect(marquerRetraitGc('docker rm banc-grafana')).toBe('[gc:retrait] docker rm banc-grafana')
    expect(marquerRetraitGc(marquerRetraitGc('docker rm banc-grafana'))).toBe(
      '[gc:retrait] docker rm banc-grafana'
    )
  })

  // Le /gc est un modèle qui suit sa consigne : le marqueur n'existe pour lui que s'il y est écrit,
  // à l'identique, avec la règle de le poser sur les suites et la rubrique « Recommandé ».
  it('skills/gc/SKILL.md documente le marqueur exact et dit où le poser', () => {
    const consigne = readFileSync(join(process.cwd(), 'skills/gc/SKILL.md'), 'utf8')
    const section = /^## Le marqueur de retrait\n([\s\S]*?)(?=^## )/mu.exec(consigne)?.[1] ?? ''
    expect(section).toContain(`\`${MARQUEUR_RETRAIT_GC}\``)
    expect(section).toContain('AUTOWIN_PROMPT_V1')
    expect(section).toContain('👉 Recommandé')
    expect(section).toContain('src/shared/marqueur-retrait-gc.ts')
  })
})
