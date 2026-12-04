/**
 * CADRE D'UNE PAGE REACT ÉCRITE PAR L'AGENT — bloc ```page-react du fil (BlocPageReact.tsx).
 *
 * La page tourne dans `page-react.html`, page isolée de l'app (même amorce, même politique et même
 * filtre de navigation que les pages ```html-interactif du fil : origine opaque, aucun réseau, ni
 * `window.api` ni le DOM de l'app). Le cadre lance la page avec une racine vide, puis lui renvoie le
 * code à CHAQUE changement : pendant l'écriture (`fin` faux), la page affiche les sections déjà
 * complètes ; à la fin, la page entière, et son erreur s'il y en a une.
 *
 * Même cadre du début à la fin d'une écriture (le fil garde la clé du bloc) : la page se complète
 * sous les yeux de l'utilisateur au lieu de se recharger. Une exception (2026-12-03) : le code qui
 * se met à nommer three.js passe dans `page-react-3d.html` (`pageReactPour`), une fois, et la page
 * s'y réaffiche entière ; une page sans 3D ne télécharge jamais le moteur.
 *
 * MÉMOIRE : le stockage de la page (`localStorage`, où `autowin.useMemoire` écrit) est chargé avant
 * la page et gardé sous `cleStockage` — la clé du FIL, pas de la page : la page suivante du fil le
 * retrouve. Chaque changement remonte aussi au bloc (`surStockage`), qui le joint au message d'un clic.
 */
import { useEffect, useRef, useState } from 'react'
import { TYPE_MESSAGE_SCENE_3D } from '../../../shared/scene-3d'
import {
  HAUTEUR_INITIALE_PAGE,
  SANDBOX_PAGE_INTERACTIVE,
  STYLE_PAGE_INTERACTIVE,
  chargerStockageDeLaPage,
  lireMessagePage,
  lireThemePourPage,
  pageReactPour,
  reponseALaPage,
  retenirStockageDeLaPage
} from './page-interactive'
import type { RessourcesPage } from './page-autonome'

/** La racine où react-page.js monte la page (lue par l'amorce, `afficherReact`). */
const RACINE_REACT = '<div id="autowin-racine-react"></div>'

export interface ProprietesCadreReact {
  /** Le code React de la page, complet ou en cours d'écriture. */
  code: string
  /** Vrai quand le modèle a fini : la page entière s'affiche, et son erreur éventuelle remonte. */
  fin: boolean
  /** Un lien `#autowin-prompt` cliqué dans la page : son libellé. */
  surLien: (texte: string) => void
  /** Une erreur de la page terminée (compilation ou rendu). */
  surErreur: (message: string) => void
  /** Où le fil garde le stockage de ses pages ; null : la page n'a qu'un stockage de passage. */
  cleStockage?: string | null
  /** Le stockage de la page a changé (mémoire de la page). */
  surStockage?: (donnees: Record<string, string>) => void
  /** Numéro de la dernière demande du moteur de la page (« Enregistrer ») ; 0 : aucune. */
  demandeRessources?: number
  surRessources?: (demande: number, ressources: RessourcesPage) => void
  /** Vue agrandie : le cadre prend la hauteur que lui donne le bloc, pas celle de la page. */
  agrandi?: boolean
  /** Échap dans la page, que le fil ne voit pas. */
  surEchap?: () => void
  /** Masqué (lecture du code) sans être démonté : la page garde son état. */
  masque?: boolean
}

export function CadreReactGenere({
  code,
  fin,
  surLien,
  surErreur,
  cleStockage = null,
  surStockage,
  demandeRessources = 0,
  surRessources,
  agrandi = false,
  surEchap,
  masque = false
}: ProprietesCadreReact): React.JSX.Element {
  const cadreRef = useRef<HTMLIFrameElement>(null)
  const hoteRef = useRef<HTMLDivElement>(null)
  // La page isolée qui sert ce code : avec three.js seulement s'il le nomme.
  const pageIsolee = pageReactPour(code)
  // La page lancée, par son nom : un changement de page relance le cadre, qui attend son « prêt ».
  const [pageLancee, setPageLancee] = useState<string | null>(null)
  const prete = pageLancee === pageIsolee
  const [hauteur, setHauteur] = useState(HAUTEUR_INITIALE_PAGE)
  // Lus par l’écouteur, abonné une seule fois : il doit voir le dernier état et les derniers rappels.
  const dernier = useRef({
    pageIsolee,
    fin,
    surLien,
    surErreur,
    cleStockage,
    surStockage,
    surRessources,
    surEchap
  })
  useEffect(() => {
    dernier.current = {
      pageIsolee,
      fin,
      surLien,
      surErreur,
      cleStockage,
      surStockage,
      surRessources,
      surEchap
    }
  }, [pageIsolee, fin, surLien, surErreur, cleStockage, surStockage, surRessources, surEchap])

  useEffect(() => {
    const lancer = (cadre: Window, stockage: Record<string, string>): void => {
      // La page a pu être relancée pendant la lecture du disque : ce cadre n'existe plus.
      if (cadreRef.current?.contentWindow !== cadre) return
      const hote = hoteRef.current
      cadre.postMessage(
        {
          type: TYPE_MESSAGE_SCENE_3D,
          page: {
            html: RACINE_REACT,
            style: STYLE_PAGE_INTERACTIVE,
            theme: hote ? lireThemePourPage(hote) : undefined,
            stockage
          }
        },
        '*'
      )
      dernier.current.surStockage?.(stockage)
      setPageLancee(dernier.current.pageIsolee)
    }
    const ecouter = (event: MessageEvent): void => {
      const cadre = cadreRef.current?.contentWindow
      if (!cadre || event.source !== cadre) return
      const message = lireMessagePage(event.data)
      if (!message) return
      const { cleStockage: cle } = dernier.current
      switch (message.etat) {
        case 'pret':
          if (cle) chargerStockageDeLaPage(cle, (stockage) => lancer(cadre, stockage ?? {}))
          else lancer(cadre, {})
          return
        case 'hauteur':
          setHauteur(message.hauteur)
          return
        case 'prompt':
          dernier.current.surLien(message.texte)
          return
        case 'erreur':
          if (dernier.current.fin) dernier.current.surErreur(message.message)
          return
        case 'stockage':
          if (cle) retenirStockageDeLaPage(cle, message.donnees)
          dernier.current.surStockage?.(message.donnees)
          return
        case 'ressources':
          dernier.current.surRessources?.(message.demande, message)
          return
        case 'echap':
          dernier.current.surEchap?.()
          return
        case 'copier':
          // Le presse-papiers n'est pas servi à une page React : elle le sait au lieu d'attendre.
          cadre.postMessage(
            reponseALaPage(message.demande, false, 'Copie indisponible dans une page React'),
            '*'
          )
          return
        default:
      }
    }
    window.addEventListener('message', ecouter)
    return () => window.removeEventListener('message', ecouter)
  }, [])

  // Chaque version du code part à la page, qui n'affiche que ce qui a changé.
  useEffect(() => {
    if (!prete) return
    cadreRef.current?.contentWindow?.postMessage(
      { type: TYPE_MESSAGE_SCENE_3D, react: { code, fin } },
      '*'
    )
  }, [prete, code, fin])

  // « Enregistrer » : le moteur React et la boîte à graphiques vivent dans la page isolée.
  useEffect(() => {
    if (!prete || demandeRessources <= 0) return
    cadreRef.current?.contentWindow?.postMessage(
      { type: TYPE_MESSAGE_SCENE_3D, ressources: demandeRessources },
      '*'
    )
  }, [prete, demandeRessources])

  // Changement de thème (attributs de la racine) : la page suit sans se recharger.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return
    const observateur = new MutationObserver(() => {
      const cadre = cadreRef.current?.contentWindow
      const hote = hoteRef.current
      if (cadre && hote) {
        cadre.postMessage({ type: TYPE_MESSAGE_SCENE_3D, theme: lireThemePourPage(hote) }, '*')
      }
    })
    observateur.observe(document.documentElement, { attributes: true })
    return () => observateur.disconnect()
  }, [])

  return (
    <div ref={hoteRef} className="page-react-cadre" hidden={masque}>
      <iframe
        // Un cadre neuf par page isolée : son « prêt » relance la page, puis le code repart.
        key={pageIsolee}
        ref={cadreRef}
        className="bloc-html-interactif__cadre"
        title="Page générée"
        data-testid="page-react-cadre"
        style={agrandi ? undefined : { height: `${hauteur}px` }}
        // Une page isolée React, l'une des seules adresses que le filtre de navigation de la fenêtre
        // accepte pour un cadre (isSceneFrameUrl).
        src={pageIsolee}
        sandbox={SANDBOX_PAGE_INTERACTIVE}
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'; xr-spatial-tracking 'none'"
      />
    </div>
  )
}
