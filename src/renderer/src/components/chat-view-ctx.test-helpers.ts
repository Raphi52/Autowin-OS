import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'

/**
 * Les fonctions sorties de `ChatView.tsx` reçoivent les valeurs du rendu en premier argument. Ici, tout ce
 * que le test ne pose pas est un geste espionné (`vi.fn`) ou, pour un nom en `Ref`, une référence vide.
 */
export function fauxCtx<T extends object>(valeurs: Partial<T>): T {
  const tenues: Record<PropertyKey, unknown> = { ...valeurs }
  return new Proxy(tenues, {
    get: (cible, nom) =>
      nom in cible || nom === 'then' // jamais pris pour une promesse par un `await`
        ? cible[nom]
        : (cible[nom] = String(nom).endsWith('Ref') ? { current: null } : vi.fn())
  }) as T
}

/** Un état React tenu à la main : `poser` accepte une valeur ou une fonction, comme `useState`. */
export function etat<V>(depart: V): { valeur: V; poser: (v: V | ((avant: V) => V)) => void } {
  const tenu = {
    valeur: depart,
    poser: (v: V | ((avant: V) => V)): void => {
      tenu.valeur = typeof v === 'function' ? (v as (avant: V) => V)(tenu.valeur) : v
    }
  }
  return tenu
}

/** Laisse finir les suites déjà prêtes (promesses enchaînées), sans aucune horloge. */
export const suites = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

/** Monte un crochet React seul (environnement happy-dom) et rend ce qu'il a rendu en dernier. */
export function monterCrochet<R>(crochet: () => R): {
  lire: () => R
  redessiner: (suivant?: () => R) => void
  demonter: () => void
} {
  ;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  let courant = crochet
  let rendu: { valeur: R } | undefined
  const Hote = (): null => {
    rendu = { valeur: courant() }
    return null
  }
  const racine = createRoot(document.createElement('div'))
  const dessiner = (): void => act(() => racine.render(createElement(Hote)))
  dessiner()
  return {
    lire: () => (rendu as { valeur: R }).valeur,
    redessiner: (suivant) => {
      if (suivant) courant = suivant
      dessiner()
    },
    demonter: () => {
      act(() => racine.unmount())
    }
  }
}

/** Pose les seuls appels au processus principal dont le test a besoin. */
export const poserPont = (api: Record<string, unknown>): void => {
  ;(window as unknown as { api: unknown }).api = api
}
