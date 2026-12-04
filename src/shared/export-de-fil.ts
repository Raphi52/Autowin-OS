/**
 * Ce que rendent l'export et l'import d'un fil avec son plan de lots (canaux `os:fils:exporter` et
 * `os:fils:importer`, `src/main/ipc/export-de-fil.ts`). Partagé : le pont et l'écran les lisent.
 */

export interface LotNonPublie {
  rang: number
  titre: string
}

export type ResultatExportDeFil =
  | {
      ok: true
      chemin: string
      /** Fils emportés : le chef et chaque fil de lot déjà ouvert, ou le fil seul. */
      fils: number
      plan?: { titre: string; lots: number; faits: number }
      /** Lots dont le travail n'est pas encore publié dans le dépôt : il reste sur ce poste. */
      nonPublies: LotNonPublie[]
      /** Commit du dossier noté dans le paquet (8 caractères) ; absent : dossier hors git. */
      commit?: string
      /** Vrai quand ce commit n'est sur aucun distant : le collègue ne pourra pas le tirer. */
      nonPousse?: boolean
    }
  | { ok: false; raison: string }

/**
 * État du code du plan dans le dossier choisi à l'import : `a-jour` (la branche courante contient
 * le commit noté), `a-tirer` (le dépôt a ce commit, au besoin après `git fetch`, mais la branche
 * courante pas encore : un `git pull` l'y amène), `manquant` (aucun distant ne l'a donné),
 * `inconnu` (aucun commit noté, ou dossier hors git).
 */
export type EtatDuCodeImporte = 'a-jour' | 'a-tirer' | 'manquant' | 'inconnu'

export type ResultatImportDeFil =
  | {
      ok: true
      /** Le fil à ouvrir : le nouvel id, sur ce poste, du fil exporté. */
      depart: string
      fils: number
      poste: string
      plan?: { titre: string; lots: number; faits: number }
      dossier?: string
      code: EtatDuCodeImporte
      /** Un distant du dépôt d'origine, à tirer quand le code manque. */
      distant?: string
    }
  | { ok: false; raison: string }
