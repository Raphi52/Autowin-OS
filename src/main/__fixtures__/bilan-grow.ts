import { FAMILLES_GROW } from '../../shared/garde-grow-avant-travail'

/** Un bilan grow complet où rien ne manque : une raison par groupe de familles. */
export function bilanSansManque(): { constats: Record<string, string>; retenu: string } {
  const groupes = [...new Set(FAMILLES_GROW.map((f) => f.groupe))]
  return {
    constats: Object.fromEntries(
      groupes.map((groupe) => [
        FAMILLES_GROW.filter((f) => f.groupe === groupe)
          .map((f) => f.id)
          .join(', '),
        'rien : cette demande ne le réclame pas'
      ])
    ),
    retenu: 'aucun : la demande tient en un geste connu'
  }
}

/**
 * Ce même bilan, écrit en commande texte. Sur une demande d'action, un faux modèle le rend comme un
 * vrai : sans lui, son `orchestrate` n'est pas lancé.
 */
export const commandeBilanGrow = (): string =>
  `<cmd>${JSON.stringify({ name: 'grow_bilan', args: bilanSansManque() })}</cmd>`
