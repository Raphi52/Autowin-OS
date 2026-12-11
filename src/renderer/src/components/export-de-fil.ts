import type {
  ResultatDEnvoiDeFil,
  ResultatExportDeFil,
  ResultatImportDeFil
} from '../../../shared/export-de-fil'
import type { ResultatCopieDUnFil } from '../../../shared/fils-partages'
import { traduireChatFilsEtLots } from '../textes-ecrans/chat-fils-et-lots'
import { langueCourante } from '../langue'

/**
 * Ce que l'écran dit après l'export ou l'import d'un fil avec son plan de lots (menu du fil, pied
 * de la liste). Une seule phrase par fait utile au geste suivant : où est le fichier, ce qui reste
 * sur ce poste, et chez le collègue ce qu'il doit faire avant « Reprendre ».
 */

const t = (
  cle: Parameters<typeof traduireChatFilsEtLots>[0],
  valeurs?: Record<string, string | number>
): string => traduireChatFilsEtLots(cle, langueCourante(), valeurs)

/** Le pont manque : preload chargé avant cette fonction, il faut un redémarrage. */
export const texteIndisponible = (geste: 'export' | 'import' | 'envoi' | 'copie'): string =>
  t(`${geste}.indisponible`)

/** Après l'envoi d'un fil exporté au collègue `nom` ; `undefined` : geste annulé, rien à dire. */
export function texteDeLEnvoi(r: ResultatDEnvoiDeFil, nom: string): string | undefined {
  if (!r.ok) return r.raison === 'annulé' ? undefined : t('envoi.echec', { nom, raison: r.raison })
  return t('envoi.fait', { titre: r.titre, nom })
}

/** Après « Importer chez moi » sur un fil du collègue `nom`. */
export function texteDeLaCopie(r: ResultatCopieDUnFil, nom: string): string {
  return r.ok
    ? t('copie.fait', { titre: r.titre, nom, messages: r.messages })
    : t('copie.echec', { nom, raison: r.raison })
}

/** `undefined` : geste annulé par l'utilisateur, rien à dire. */
export function texteDeLExport(r: ResultatExportDeFil): string | undefined {
  if (!r.ok) return r.raison === 'annulé' ? undefined : t('export.echec', { raison: r.raison })
  const phrases = [t('export.fait', { chemin: r.chemin, fils: r.fils })]
  if (r.plan) phrases.push(t('export.fait.plan', { ...r.plan }))
  if (r.nonPublies.length)
    phrases.push(t('export.nonPublies', { rangs: r.nonPublies.map((l) => l.rang).join(', ') }))
  if (r.nonPousse && r.commit) phrases.push(t('export.nonPousse', { commit: r.commit }))
  return phrases.join(' ')
}

/** `undefined` : geste annulé par l'utilisateur, rien à dire. */
export function texteDeLImport(r: ResultatImportDeFil): string | undefined {
  if (!r.ok) return r.raison === 'annulé' ? undefined : t('import.echec', { raison: r.raison })
  const phrases = [t('import.fait', { poste: r.poste, fils: r.fils })]
  if (r.plan) phrases.push(t('import.fait.plan', { ...r.plan }))
  const dossier = r.dossier ?? ''
  if (r.code === 'a-jour') phrases.push(t('import.code.a-jour', { dossier }))
  else if (r.code === 'a-tirer') phrases.push(t('import.code.a-tirer', { dossier }))
  else if (r.code === 'manquant')
    phrases.push(
      r.distant
        ? t('import.code.manquant', { dossier, distant: r.distant })
        : t('import.code.manquantSansDistant', { dossier })
    )
  return phrases.join(' ')
}
