import { dureeEnMots } from '../attentes/phrase-attente'
import { ligneDAttente } from '../../shared/attente-du-tour'

/** Une photo ordinaire dure moins d'une seconde : elle ne se dit pas. */
const AVANT_DE_DIRE_MS = 3_000
const PAS_MS = 30_000

/**
 * LA PHOTO DU DOSSIER SE DIT QUAND ELLE DURE. Le tour la prend avant d'appeler le modèle et après sa
 * réponse, et l'envoi automatique du travail en dépend : elle ne se saute pas. Le 31/12/2026, sur un
 * dossier à 1 224 fichiers non suivis et un poste saturé, elle a retenu des départs jusqu'à 15 min sans
 * un mot dans le fil ; l'utilisateur a cru le tour planté et fermé l'app.
 */
export async function direLaPhotoLongue<T>(
  photo: Promise<T>,
  dire: (ligne: string) => void
): Promise<T> {
  const depart = Date.now()
  let dite = ''
  let minuteur: ReturnType<typeof setTimeout> | undefined
  const parler = (): void => {
    const ligne = ligneDAttente({
      etat: 'attente-legitime',
      phrase: `Autowin relève les fichiers du projet depuis ${dureeEnMots(Date.now() - depart)}`
    })
    if (ligne !== dite) dire(ligne)
    dite = ligne
    minuteur = setTimeout(parler, PAS_MS)
  }
  minuteur = setTimeout(parler, AVANT_DE_DIRE_MS)
  try {
    return await photo
  } finally {
    clearTimeout(minuteur)
    if (dite) dire(ligneDAttente({ etat: 'finie', phrase: '' }))
  }
}
