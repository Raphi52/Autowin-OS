/** Ce que l'écran et le processus principal se disent de la corbeille des conversations. */

export const JOURS_DE_CORBEILLE = 30

export interface FilEnCorbeille {
  id: string
  titre: string
  messages: number
  /** Absent : date illisible, le fil n'est alors jamais effacé tout seul. */
  supprimeLe?: number
  joursRestants?: number
}

export interface ContenuDeLaCorbeille {
  /** Du plus récemment supprimé au plus ancien. */
  fils: FilEnCorbeille[]
  /** Noms des fichiers illisibles : gardés sur le disque, jamais effacés tout seuls. */
  illisibles: string[]
}

export type IssueRestauration =
  | { ok: true }
  /** `deja-present` : le fil est dans la liste, il gagne et n'est jamais écrasé. */
  | { ok: false; raison: 'absent' | 'deja-present' | 'illisible' }

export interface IssueMiseEnCorbeille {
  removed: string[]
  /** Les fils qui n'ont pas pu être copiés : ils restent dans la liste. */
  echecs: Array<{ id: string; raison: string }>
}
