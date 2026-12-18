import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { empaqueterScene, lireAlias, main } from './draft-scene3d.mjs'

/**
 * Une scène 3D de /draft s'écrit en plusieurs modules (elle importe `three` et les vrais objets du
 * projet), mais le carrousel n'accepte qu'un script seul dans `scene3d`, où THREE est déjà chargé.
 */

const dossier = () => mkdtempSync(join(tmpdir(), 'draft-scene3d-'))

describe('empaqueterScene', () => {
  it('relie les modules, prend three sur window.THREE et suit autowin.surChoix', async () => {
    const d = dossier()
    writeFileSync(
      join(d, 'forme.js'),
      "import { BoxGeometry } from 'three'\nexport const boite = () => new BoxGeometry(1, 1, 1)\n"
    )
    writeFileSync(
      join(d, 'scene.js'),
      "import { boite } from 'objets'\nconst g = boite()\nautowin.surChoix((n) => { g.userData.n = n })\n"
    )
    const code = await empaqueterScene(join(d, 'scene.js'), {
      alias: { objets: join(d, 'forme.js') }
    })
    expect(code).toContain('window.THREE')
    expect(code).toMatch(/autowin\.surChoix\s*\(/)
    expect(code).not.toMatch(/^\s*import\s/m)
  })

  it('neutralise « </script » et les lignes en ``` qui casseraient la page du carrousel', async () => {
    const d = dossier()
    // Un gabarit sur plusieurs lignes dont une commence par trois accents graves, et une fin de script dans une chaîne.
    writeFileSync(
      join(d, 'scene.js'),
      "const t = `a\n\\`\\`\\` b`\nconst f = '</script>'\nautowin.surChoix(() => t + f)\n"
    )
    const code = await empaqueterScene(join(d, 'scene.js'), { minifier: false })
    expect(code).not.toMatch(/<\/script/i)
    expect(code).not.toMatch(/^\s*`{3,}/m)
    // Le sens reste : le script empaqueté rend toujours le même texte.
    let rendu = null
    new Function('autowin', 'window', code)(
      {
        surChoix: (f) => {
          rendu = f(1)
        }
      },
      { THREE: {} }
    )
    expect(rendu).toBe('a\n``` b</script>')
  })

  it('refuse une scène qui ne suit pas la proposition affichée', async () => {
    const d = dossier()
    writeFileSync(join(d, 'scene.js'), 'console.log(1)\n')
    await expect(empaqueterScene(join(d, 'scene.js'))).rejects.toThrow(/surChoix/)
  })

  it('pose le code dans le champ scene3d du JSON des propositions', async () => {
    const d = dossier()
    writeFileSync(join(d, 'scene.js'), 'autowin.surChoix((n) => n)\n')
    writeFileSync(join(d, 'p.json'), JSON.stringify({ titre: 'x', propositions: [] }))
    await main([join(d, 'scene.js'), '--propositions', join(d, 'p.json')])
    expect(JSON.parse(readFileSync(join(d, 'p.json'), 'utf8')).scene3d).toMatch(/surChoix/)
  })
})

describe('lireAlias', () => {
  it('lit les --alias nom=chemin, plusieurs fois', () => {
    expect(lireAlias(['--alias', 'objets=D:/a/objets.ts', '--alias', 'terre=./t.js'])).toEqual({
      objets: 'D:/a/objets.ts',
      terre: './t.js'
    })
  })
})
