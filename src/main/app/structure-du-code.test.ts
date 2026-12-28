import { describe, expect, it } from 'vitest'
import {
  affectations,
  analyser,
  appelUnique,
  appels,
  auChargement,
  ecouteur,
  filetAutourDe,
  option
} from './structure-du-code.test-helpers'

describe('lire un branchement par sa structure', () => {
  it('ne voit ni les retours à la ligne, ni les commentaires, ni l’appel facultatif', () => {
    for (const texte of ['a.b.c(1)', 'a\n  // pourquoi\n  .b?.c(\n 1,\n)', '(a.b!).c(1)'])
      expect(appels(analyser(texte), 'a.b.c')).toHaveLength(1)
  })

  it('un appel cité dans un commentaire ou un texte ne compte pas', () => {
    expect(appels(analyser('// a.b()\nconst t = "a.b()"'), 'a.b')).toHaveLength(0)
  })

  it('refuse de choisir entre deux appels', () => {
    expect(() => appelUnique(analyser('f(); f()'), 'f')).toThrow(/2 appel/)
    expect(() => appelUnique(analyser(''), 'f')).toThrow(/0 appel/)
  })

  it('rend l’option d’un appel ou d’un `new`, raccourci et méthode compris', () => {
    for (const texte of ['f({ libre: g })', 'new f({ libre })', 'f({ libre() {} })'])
      expect(option(appelUnique(analyser(texte), 'f'), 'libre')).toBeDefined()
    expect(option(appelUnique(analyser('f({ autre: libre })'), 'f'), 'libre')).toBeUndefined()
  })

  it('distingue l’affectation de la déclaration', () => {
    expect(affectations(analyser('let x = false; x = true'), 'x')).toHaveLength(1)
  })

  it('trouve l’écouteur de l’évènement nommé, pas d’un autre', () => {
    const code = analyser("app.on('a', () => un()); app.on('b', () => deux())")
    expect(appels(ecouteur(code, 'app', 'b'), 'deux')).toHaveLength(1)
    expect(() => ecouteur(code, 'app', 'c')).toThrow(/0 pose/)
  })

  it('le filet est celui qui rattrape vraiment', () => {
    const filet = (texte: string): boolean =>
      Boolean(filetAutourDe(appelUnique(analyser(texte), 'f')))
    expect(filet('try { f() } catch (e) { dire(e) }')).toBe(true)
    expect(filet('try { autre() } catch (e) { f() }')).toBe(false)
    expect(filet('try { plusTard(() => f()) } catch (e) { dire(e) }')).toBe(false)
  })

  it('distingue ce qui s’exécute au chargement de ce qui attend un appel', () => {
    expect(auChargement(appelUnique(analyser('f()'), 'f'))).toBe(true)
    expect(auChargement(appelUnique(analyser('const g = () => f()'), 'f'))).toBe(false)
  })
})
