/**
 * VISER VITE — la roche du village compte des dizaines de milliers de facettes, et three les teste
 * toutes à chaque rayon. Rangées par cases, seules celles que le rayon traverse sont testées : le
 * résultat est le même, sans l'à-coup.
 */
import * as T from 'three'

/** Le côté d'une case, en unités de la scène. */
const COTE = 3

/** Range les facettes de `piece` par cases, une fois pour toutes : sa géométrie ne doit plus changer. */
export function viserParCases(piece: T.Mesh): void {
  const { position } = piece.geometry.attributes
  const { index } = piece.geometry
  const cases = new Map<string, number[]>()
  const [a, b, c] = [new T.Vector3(), new T.Vector3(), new T.Vector3()]
  const sommets = index?.count ?? position.count
  for (let i = 0; i + 2 < sommets; i += 3) {
    ;[a, b, c].forEach((p, j) => p.fromBufferAttribute(position, index ? index.getX(i + j) : i + j))
    const cle = [a.x + b.x + c.x, a.y + b.y + c.y, a.z + b.z + c.z]
      .map((somme) => Math.floor(somme / 3 / COTE))
      .join()
    const siennes = cases.get(cle) ?? []
    if (!siennes.length) cases.set(cle, siennes)
    siennes.push(...a.toArray(), ...b.toArray(), ...c.toArray())
  }
  const morceaux = [...cases.values()].map((points) => {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(points, 3))
    const morceau = new T.Mesh(g, piece.material)
    morceau.matrixWorld = piece.matrixWorld
    return morceau
  })
  piece.raycast = (visee, touches) => {
    for (const morceau of morceaux) morceau.raycast(visee, touches)
  }
}
