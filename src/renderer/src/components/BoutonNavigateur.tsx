/**
 * LES BOUTONS DES PANNEAUX, au bout de la barre du haut du fil : navigateur intégré, bureaux cachés,
 * Détails. Même classe pour les trois : deux voisins ne peuvent pas diverger.
 *
 * Le navigateur vit à part parce qu'il écoute CHAQUE changement de page (chargement, titre) : dans la
 * vue chat, cet état re-rendrait tout le fil à chaque événement (« NAVIGATEUR INTÉGRÉ DU CHAT »,
 * ChatView.tsx). Il écrit le site ouvert à côté du globe quand tout le reste de la barre tient déjà.
 */
import { useEffect, useState } from 'react'
import type { EtatNavigateur } from '../../../shared/navigateur'
import { Icone } from '../apparence/icones'
import { PanelIcon } from './chat-view-icons'
import { texteFil } from './chat-view-outils'
import { apiNavigateur, siteDeLAdresse, texteNavigateur } from './navigateur-integre-outils'
import { useTextesWorktreesEtBureaux } from '../textes-ecrans/worktrees-et-bureaux'
import './BarreDuFil.css'

/**
 * LE PETIT CHIFFRE ROUGE SOUS L'ICÔNE (2026-11-19 : « quand un bureau caché se lance, au lieu de
 * m'ouvrir le panel, ça doit me mettre un petit 1 rouge sous l'icône ; pareil pour les
 * navigateurs ») : ce que l'agent a ouvert dans ce fil depuis le dernier regard sur le panneau.
 * Caché aux lecteurs d'écran : le nom du bouton porte déjà le compte, en toutes lettres.
 */
function PastilleNonVus({ nombre }: { nombre: number }): React.JSX.Element | null {
  if (nombre <= 0) return null
  return (
    <span
      className="barre-fil-bouton-pastille"
      data-testid="barre-fil-bouton-pastille"
      aria-hidden="true"
    >
      {nombre > 9 ? '9+' : nombre}
    </span>
  )
}

/** Le nom du bouton, suivi du compte quand l'agent a ouvert quelque chose de pas encore vu. */
const avecLeCompte = (nom: string, compte: string | null): string =>
  compte ? `${nom} — ${compte}` : nom

export interface PropsBoutonNavigateur {
  /** Le fil affiché ; `null` sans fil ouvert : ses onglets lui appartiennent, rien à montrer. */
  conversationId: string | null
  ouvert: boolean
  /** Pages ouvertes par l'agent dans ce fil, panneau fermé ; 0 = pas de pastille. */
  nonVus?: number
  onBasculer: () => void
  /** Pourquoi le panneau ne vaut pas ici : le bouton reste à sa place, éteint, et le dit. */
  eteint?: string
}

export function BoutonNavigateur({
  conversationId,
  ouvert,
  nonVus = 0,
  onBasculer,
  eteint
}: PropsBoutonNavigateur): React.JSX.Element {
  const [etat, setEtat] = useState<EtatNavigateur | null>(null)

  useEffect(() => {
    const api = apiNavigateur()
    if (!api || !conversationId) return
    let vivant = true
    const recevoir = (suivant: EtatNavigateur): void => {
      // `surEtat` pousse tous les fils confondus.
      if (vivant && suivant.conversationId === conversationId) setEtat(suivant)
    }
    const desabonner = api.surEtat(recevoir)
    void api.etat(conversationId).then(recevoir)
    return () => {
      vivant = false
      desabonner()
    }
  }, [conversationId])

  // Comparé au fil affiché : au changement de fil, l'ancien état n'est pas encore remplacé, et son
  // site ne doit pas s'afficher sur le nouveau fil le temps de la lecture.
  const etatDuFil = etat?.conversationId === conversationId ? etat : null
  const adresse = etatDuFil?.onglets.find((o) => o.id === etatDuFil.ongletActif)?.url ?? ''
  const site = siteDeLAdresse(adresse)
  const action = texteNavigateur(ouvert ? 'fermerPanneau' : 'ouvrirPanneau')
  const compte =
    nonVus > 1
      ? texteNavigateur('pagesNonVues', { n: nonVus })
      : nonVus === 1
        ? texteNavigateur('pageNonVue')
        : null

  return (
    <button
      type="button"
      className="barre-fil-bouton"
      data-testid="chat-navigateur-toggle"
      // Les onglets appartiennent à un fil : sans fil ouvert, le clic n'aurait rien à montrer.
      // fix-ok: cause mesurée (2026-10-29) — capture réelle sans conversation : clic sans effet visible ; sans cette ligne, NavigateurIntegre.test.tsx « aucun fil ouvert » échoue (code 1), avec elle 31/31 (code 0).
      disabled={!conversationId}
      aria-pressed={ouvert}
      aria-label={avecLeCompte(site ? `${action} : ${site}` : action, compte)}
      title={eteint ?? avecLeCompte(site ? `${action}\n${adresse}` : action, compte)}
      onClick={onBasculer}
    >
      <Icone
        nom="navigateur"
        defaut={
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
            <path
              d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.2-3.6-8.5S9.6 5.9 12 3.5Z"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
          </svg>
        }
      />
      {site && (
        <span className="barre-fil-site" data-testid="chat-navigateur-site">
          {site}
        </span>
      )}
      <PastilleNonVus nombre={nonVus} />
    </button>
  )
}

export interface PropsBoutonBureauxCaches {
  ouvert: boolean
  /** Bureaux lancés par le fil, panneau fermé ; 0 = pas de pastille. */
  nonVus?: number
  onBasculer: () => void
  /** Comme pour le navigateur : la raison pour laquelle le bouton est éteint. */
  eteint?: string
}

/**
 * L'ICÔNE DES BUREAUX CACHÉS (2026-10-31) : « à côté de celui du navigateur ». Elle vaut
 * sans fil ouvert, contrairement au globe : les bureaux n'appartiennent pas à un fil.
 */
export function BoutonBureauxCaches({
  ouvert,
  nonVus = 0,
  onBasculer,
  eteint
}: PropsBoutonBureauxCaches): React.JSX.Element {
  const { t } = useTextesWorktreesEtBureaux()
  const compte =
    nonVus > 1
      ? t('hdesk.panneau.nouveau.plusieurs', { n: nonVus })
      : nonVus === 1
        ? t('hdesk.panneau.nouveau.un')
        : null
  const action = avecLeCompte(t(ouvert ? 'hdesk.panneau.fermer' : 'hdesk.panneau.ouvrir'), compte)

  return (
    <button
      type="button"
      className="barre-fil-bouton"
      data-testid="chat-bureaux-toggle"
      disabled={eteint !== undefined}
      aria-pressed={ouvert}
      aria-label={action}
      title={eteint ?? action}
      onClick={onBasculer}
    >
      <Icone
        nom="bureaux"
        defaut={
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true">
            <rect
              x="3.5"
              y="4.5"
              width="17"
              height="12"
              rx="2"
              stroke="currentColor"
              strokeWidth="1.7"
            />
            <path
              d="M12 16.5v3.5M8 20h8"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        }
      />
      <PastilleNonVus nombre={nonVus} />
    </button>
  )
}

export interface PropsBoutonDetails {
  ouvert: boolean
  libelle: string
  titre: string
  /** Runs encore ouverts du fil ; 0 = pas de compteur. */
  runsOuverts: number
  onBasculer: () => void
  /** Comme pour le navigateur : la raison pour laquelle le bouton est éteint. */
  eteint?: string
}

export function BoutonDetails({
  ouvert,
  libelle,
  titre,
  runsOuverts,
  onBasculer,
  eteint
}: PropsBoutonDetails): React.JSX.Element {
  // Plus de badge « N green » (2026-10-15 : « enlève le badge 2 green du bouton détail ») :
  // seuls les runs encore ouverts méritent un compteur ici.
  const compteur = runsOuverts > 0 ? `${runsOuverts} open` : null

  return (
    <button
      type="button"
      className="barre-fil-bouton workflow-toggle"
      disabled={eteint !== undefined}
      aria-pressed={ouvert}
      aria-label={compteur ? `${libelle}, ${compteur}` : libelle}
      title={eteint ?? titre}
      onClick={onBasculer}
    >
      <Icone nom="details" defaut={<PanelIcon />} />
      <span className="barre-fil-libelle">{libelle}</span>
      {compteur && <span className="thinking-duree">{compteur}</span>}
    </button>
  )
}

/**
 * Les trois boutons à leur place, éteints : ces panneaux parlent de MA conversation, ils ne valent pas
 * dans le fil d'un collègue. `aide` dit pourquoi au survol, comme sur les outils de la saisie.
 */
export function BoutonsHorsCollegue({
  aide
}: {
  aide: (outil: string) => string
}): React.JSX.Element {
  const { t } = useTextesWorktreesEtBureaux()
  const details = texteFil('entete.details')
  const sansEffet = (): void => {}
  return (
    <>
      <BoutonNavigateur
        conversationId={null}
        ouvert={false}
        onBasculer={sansEffet}
        eteint={aide(texteNavigateur('titre'))}
      />
      <BoutonBureauxCaches ouvert={false} onBasculer={sansEffet} eteint={aide(t('hdesk.titre'))} />
      <BoutonDetails
        ouvert={false}
        libelle={details}
        titre={details}
        runsOuverts={0}
        onBasculer={sansEffet}
        eteint={aide(details)}
      />
    </>
  )
}
