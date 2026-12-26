import { useEffect, useMemo, useState } from 'react'
import type { CoupureParLimiteDeModele } from '../../../shared/reprise-quota'
import type { Conv } from './chat-view-types'

/*
 * LES FILS COUPÉS QUE L'UTILISATEUR NE VEUT PAS REPRENDRE. Sans ce retrait, un fil abandonné gardait la
 * pastille allumée pour toujours. Retenu sur ce poste, et pour CETTE coupure seulement : dès que le fil
 * n'est plus coupé (il est reparti), son retrait s'oublie, et une nouvelle coupure se voit.
 */
const CLE = 'autowin:fils-coupes-retires'
/** Un fil supprimé ne repasse jamais par la liste : sans borne, son retrait resterait pour toujours. */
const RETIRES_MAX = 200

function lire(): string[] {
  try {
    const brut = JSON.parse(window.localStorage.getItem(CLE) ?? '[]') as unknown
    return Array.isArray(brut) ? brut.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function useFilsCoupesRetires(
  convs: Conv[],
  coupees: Conv[],
  parModele: CoupureParLimiteDeModele[]
): {
  coupees: Conv[]
  parModele: CoupureParLimiteDeModele[]
  retirer: (ids: string[]) => void
} {
  const [retires, setRetires] = useState(lire)

  // Un fil absent de la liste n'a rien prouvé (liste pas encore chargée) : son retrait reste.
  const encore = useMemo(() => {
    const coupes = new Set([...coupees.map((c) => c.id), ...parModele.flatMap(({ ids }) => ids)])
    const repartis = new Set(convs.map((c) => c.id).filter((id) => !coupes.has(id)))
    return retires.filter((id) => !repartis.has(id))
  }, [retires, convs, coupees, parModele])
  if (encore.length !== retires.length) setRetires(encore)

  useEffect(() => {
    try {
      window.localStorage.setItem(CLE, JSON.stringify(encore))
    } catch {
      // Stockage indisponible : le retrait tient jusqu'à la fermeture de la fenêtre.
    }
  }, [encore])

  return useMemo(() => {
    const caches = new Set(encore)
    return {
      coupees: coupees.filter((c) => !caches.has(c.id)),
      parModele: parModele
        .map((c) => ({ ...c, ids: c.ids.filter((id) => !caches.has(id)) }))
        .filter((c) => c.ids.length > 0),
      retirer: (ids) => setRetires((avant) => [...new Set([...avant, ...ids])].slice(-RETIRES_MAX))
    }
  }, [encore, coupees, parModele])
}
