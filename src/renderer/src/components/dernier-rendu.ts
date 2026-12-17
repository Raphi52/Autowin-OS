import { useCallback, useRef } from 'react'

/**
 * Les valeurs du DERNIER rendu, pour ce qui agit plus tard : un minuteur qui sonne des heures après,
 * un rappel dont l'identité ne doit pas changer.
 *
 * Écrites PENDANT le rendu, à la différence de `useTenirRefAJour` (au commit) : les lignes du fil
 * interrogent `doitAutoLancerCandidats` pendant leur propre rendu, où l'ancienne valeur ferait
 * rater la fin du tour affiché.
 */
export function useDernierRendu<T>(valeur: T): React.RefObject<T> {
  const ref = useRef(valeur)
  // eslint-disable-next-line react-hooks/refs -- lu par les lignes du fil pendant leur rendu : un effet arriverait trop tard
  ref.current = valeur
  return ref
}

/**
 * Un rappel d'identité STABLE qui appelle toujours la version du dernier rendu. Les lignes du fil
 * sont mémoïsées : une fonction neuve à chaque rendu les redessinerait toutes.
 */
export function useRappelStable<A extends unknown[], R>(
  rappel: (...args: A) => R
): (...args: A) => R {
  const ref = useDernierRendu(rappel)
  return useCallback((...args: A) => ref.current(...args), [ref])
}
