import * as T from 'three'
import { describe, expect, it } from 'vitest'
import { hasard } from './ville-monde'
import { viserParCases } from './ville-rayon'

describe('viserParCases', () => {
  it('touche exactement ce que three toucherait en testant toutes les facettes', () => {
    const g = new T.TorusKnotGeometry(9, 3, 160, 24)
    const temoin = new T.Mesh(g, new T.MeshBasicMaterial())
    const rangee = new T.Mesh(g, new T.MeshBasicMaterial())
    for (const m of [temoin, rangee]) {
      m.position.set(2, -1, 4)
      m.updateMatrixWorld()
    }
    viserParCases(rangee)
    const tirer = hasard(5)
    const point = (r: number): T.Vector3 =>
      new T.Vector3(tirer() - 0.5, tirer() - 0.5, tirer() - 0.5).multiplyScalar(r)
    const visee = new T.Raycaster()
    let touches = 0
    for (let i = 0; i < 300; i += 1) {
      const depart = point(60)
      visee.set(depart, point(20).sub(depart).normalize())
      visee.far = i % 2 ? 20 : Infinity
      const lire = (m: T.Mesh): number[] =>
        visee.intersectObject(m, false).map((t) => Number(t.distance.toFixed(4)))
      const attendu = lire(temoin)
      expect(lire(rangee)).toEqual(attendu)
      touches += attendu.length
    }
    expect(touches).toBeGreaterThan(100)
  })
})
