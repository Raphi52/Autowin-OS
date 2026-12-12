/**
 * Les données des demandes entre postes pour la vue « Équipe » (plan « Vue Équipe », lot 4) : les
 * demandes reçues et mes envois, lus par `window.api` (câblé au lot 3), et les petites règles qui
 * les trient. Les composants qui les montrent vivent dans `EquipeDemandes.tsx` : un fichier de
 * composants n'exporte que des composants, sinon le rechargement à chaud de la fenêtre se perd.
 */
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { EnvoiSuivi, EtatDesDemandesRecues } from '../../../main/board/demandes-entre-postes'
import type { ProjetDuFilPartage } from '../../../shared/fils-partages'
import { formaterDate } from '../langue'
import type { ValeursDeTexte } from '../textes'
import type { CleEquipe } from '../textes-ecrans/equipe'

export type Traduire = (cle: CleEquipe, valeurs?: ValeursDeTexte) => string

export const messageDErreur = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export const dateCourte = (iso: string): string =>
  formaterDate(iso, { dateStyle: 'short', timeStyle: 'short' })

/** « de » devant une consonne, « d’ » devant une voyelle ou un h : « Fils d’Alice », « Fils de Bruno ». */
export function commenceParUneVoyelle(nom: string): boolean {
  return /^[aeiouyhàâäéèêëîïôöùûüœæ]/i.test(nom.trim())
}

/** Même compte, quelle que soit la casse : Windows ne distingue pas `Alice` de `alice`. */
export const memeCompte = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

// ———————————————————————————————————————————————————————————————— demandes reçues

/**
 * Ce qui vient du processus principal est déjà validé ; ceci garde la vue d'une réponse tronquée.
 * `toutAccepter` n'est pas exigé : un processus principal d'avant ce réglage ne le porte pas, et la
 * vue garde alors la case « Toujours accepter de … » de chaque demande.
 */
function etatLisible(v: unknown): v is EtatDesDemandesRecues {
  const o = v as Partial<EtatDesDemandesRecues> | null
  return Boolean(o) && Array.isArray(o?.demandes) && Array.isArray(o?.autorises)
}

/**
 * Les demandes qui attendent et mes réglages de l'accord : lus une fois au montage, puis tenues par l'événement
 * `onDemandesRecues`. Un événement arrivé avant la première lecture l'emporte : il est plus récent.
 */
export function useDemandesRecues(): {
  etat: EtatDesDemandesRecues | null
  poser: Dispatch<SetStateAction<EtatDesDemandesRecues | null>>
} {
  const [etat, poser] = useState<EtatDesDemandesRecues | null>(null)
  useEffect(() => {
    const api = window.api
    let vivant = true
    let evenementRecu = false
    const desabonner = api?.onDemandesRecues?.((lu) => {
      evenementRecu = true
      if (vivant && etatLisible(lu)) poser(lu)
    })
    api?.demandesRecues?.().then(
      (lu) => {
        if (vivant && !evenementRecu && etatLisible(lu)) poser(lu)
      },
      (e: unknown) => {
        if (vivant && !evenementRecu)
          // Réglages illisibles : la vue montre celui par défaut, tout accepter.
          poser({ demandes: [], toutAccepter: true, autorises: [], erreur: messageDErreur(e) })
      }
    )
    return () => {
      vivant = false
      desabonner?.()
    }
  }, [])
  return { etat, poser }
}

// ———————————————————————————————————————————————————————————————— mes envois

/**
 * Mes envois et ce que leurs destinataires en ont fait, relus à l'activation puis toutes les
 * `delaiMs`. Un envoi tout juste fait (`ajouter`) s'affiche aussitôt, jusqu'à ce que la relecture du
 * partage le rende à son tour. Ce n'est pas un historique : un envoi répondu quitte le partage
 * peu après avoir été lu (lot 5), et donc cette liste.
 */
export function useMesEnvois(
  active: boolean,
  delaiMs: number
): { envois: EnvoiSuivi[]; erreur: string | null; ajouter: (envoi: EnvoiSuivi) => void } {
  const [lus, setLus] = useState<EnvoiSuivi[]>([])
  const [locaux, setLocaux] = useState<EnvoiSuivi[]>([])
  const [erreur, setErreur] = useState<string | null>(null)

  useEffect(() => {
    const lire = window.api?.mesEnvois
    if (!active || !lire) return
    let vivant = true
    let enCours = false
    const relire = (): void => {
      // Un partage lent n'empile pas les lectures : la suivante attend la fin de celle-ci.
      if (enCours) return
      enCours = true
      lire()
        .then(
          (lu) => {
            if (!vivant || !Array.isArray(lu?.envois)) return
            const ids = new Set(lu.envois.map((e) => e.id))
            setLus(lu.envois)
            setLocaux((avant) => avant.filter((e) => !ids.has(e.id)))
            setErreur(lu.erreur ?? null)
          },
          (e: unknown) => {
            if (vivant) setErreur(messageDErreur(e))
          }
        )
        .finally(() => {
          enCours = false
        })
    }
    relire()
    const minuterie = setInterval(relire, delaiMs)
    return () => {
      vivant = false
      clearInterval(minuterie)
    }
  }, [active, delaiMs])

  const envois = [...lus, ...locaux.filter((l) => !lus.some((e) => e.id === l.id))].sort(
    (x, y) => Date.parse(x.creeA) - Date.parse(y.creeA)
  )
  const ajouter = (envoi: EnvoiSuivi): void => setLocaux((avant) => [...avant, envoi])
  return { envois, erreur, ajouter }
}

/** Les envois qui visent CE fil du collègue, ou ses fils neufs (`conversationId` nul). */
export function envoisVers(
  envois: readonly EnvoiSuivi[],
  compte: string,
  conversationId: string | null
): EnvoiSuivi[] {
  return envois.filter(
    (e) =>
      memeCompte(e.a, compte) &&
      (conversationId === null
        ? 'nouveauFil' in e.cible
        : 'conversationId' in e.cible && e.cible.conversationId === conversationId)
  )
}

/** Les projets où ouvrir un fil chez un collègue : ceux de ses fils partagés, une fois chacun. */
export function projetsDesFils(
  fils: readonly { projet: ProjetDuFilPartage }[]
): ProjetDuFilPartage[] {
  const vus = new Map<string, ProjetDuFilPartage>()
  for (const f of fils) if (!vus.has(f.projet.cle)) vus.set(f.projet.cle, f.projet)
  return [...vus.values()].sort((a, b) => a.libelle.localeCompare(b.libelle))
}
