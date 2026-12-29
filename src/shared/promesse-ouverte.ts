export interface PromesseOuverte<T> {
  promise: Promise<T>
  resolve: (valeur: T | PromiseLike<T>) => void
  reject: (raison?: unknown) => void
}

/**
 * Une promesse dont l'issue se décide ailleurs : `Promise.withResolvers`, que Node 20 n'a pas. L'app l'a (Node
 * d'Electron), mais ses contrôles d'avant envoi jouent les tests avec le Node installé sur le poste.
 */
export function promesseOuverte<T>(): PromesseOuverte<T> {
  let resolve!: PromesseOuverte<T>['resolve']
  let reject!: PromesseOuverte<T>['reject']
  const promise = new Promise<T>((accepter, refuser) => {
    resolve = accepter
    reject = refuser
  })
  return { promise, resolve, reject }
}
