/**
 * BLOC ```page-react DU FIL : la page React écrite par l'agent quand l'interrupteur « page React » du
 * fil est allumé (`chat-view-page-react.ts`). Elle s'affiche PENDANT qu'elle s'écrit : le cadre
 * (`CadreReactGenere.tsx`) reçoit chaque version du code, la page isolée n'en montre que les sections
 * complètes, puis la page entière à la fermeture du bloc.
 *
 * Un lien `#autowin-prompt` de la page : dans un fil en page React, il ENVOIE son libellé comme
 * message suivant (l'agent écrit la page d'après), avec la mémoire de la page ; ailleurs, il remplit
 * la saisie, comme dans une page interactive. Dans les deux cas, seulement juste après un vrai clic :
 * le code de la page est écrit par le modèle, il ne doit pas pouvoir parler seul à la place de
 * l'utilisateur.
 *
 * Ce que le bloc ajoute autour de la page (page-react-fil.ts pour les pages du fil) :
 *   - une barre comme celle des pages interactives : voir le code, relancer, copier, agrandir,
 *     enregistrer en .html ;
 *   - « Corriger » sous une erreur : l'erreur repart vers l'agent, sans rien recopier ;
 *   - les pages déjà écrites du fil, réaffichées dans ce cadre sans appel au modèle ;
 *   - une ```page-react suite, lue par-dessus la page précédente du fil.
 */
import { Glyphe } from '../apparence/icones'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { CadreReactGenere } from './CadreReactGenere'
import { EnvoyerDepuisLaPage, RemplirSaisieDuFil } from './saisie-du-fil'
import {
  DELAI_RESSOURCES_MS,
  STYLE_PAGE_INTERACTIVE,
  ajouterAvis,
  gesteRecentDeLUtilisateur,
  lireThemePourPage,
  type AvisPage
} from './page-interactive'
import { pageReactAutonome, telecharger, type RessourcesPage } from './page-autonome'
import {
  PagesReactDuFil,
  cleMemoireDuFil,
  fusionnerPages,
  memoireLisible,
  placeDansLeFil,
  sansDerniereDeclaration,
  sourcesResolues
} from './page-react-fil'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import { useTextesArtefactsEtBandeaux } from '../textes-ecrans/artefacts-et-bandeaux'
import './BlocHtmlInteractif.css'
import './BlocPageReact.css'

/** Le titre de la page pour le fichier enregistré : son premier surtitre, à défaut un nom neutre. */
function titreDuCode(code: string): string {
  const kicker = /className="aw-kicker"[^>]*>([^<{]{2,80})</u.exec(code)
  return kicker?.[1]?.trim() || 'Page React'
}

export function BlocPageReact({
  code,
  fin,
  suite = false
}: {
  code: string
  fin: boolean
  /** ```page-react suite : seules les sections changées, lues par-dessus la page précédente. */
  suite?: boolean
}): React.JSX.Element {
  const envoyer = useContext(EnvoyerDepuisLaPage)
  const remplir = useContext(RemplirSaisieDuFil)
  const pagesDuFil = useContext(PagesReactDuFil)
  const { t: tf } = useTextesChatFil()
  const { t } = useTextesArtefactsEtBandeaux()
  const hoteRef = useRef<HTMLElement>(null)
  const [avis, setAvis] = useState<AvisPage[]>([])
  const [voirCode, setVoirCode] = useState(false)
  const [version, setVersion] = useState(0)
  const [codeCopie, setCodeCopie] = useState(false)
  const [agrandi, setAgrandi] = useState(false)
  const [vue, setVue] = useState<number | null>(null)
  const [demande, setDemande] = useState(0)
  const enregistrementRef = useRef<number | null>(null)
  // La mémoire de la page (`autowin.useMemoire`), lue au moment d'un clic de lien.
  const memoireRef = useRef<Record<string, string>>({})

  const pages = useMemo(() => pagesDuFil?.pages ?? [], [pagesDuFil])
  const resolues = useMemo(() => sourcesResolues(pages), [pages])
  const place = placeDansLeFil(pages, code)
  // Le code complet de CE bloc : une suite se lit par-dessus la page qui la précède dans le fil.
  // Pendant l'écriture, sa dernière déclaration est peut-être coupée : elle attend la suivante.
  const precedente = place > 0 ? resolues[place - 1] : undefined
  const sienne = useMemo(
    () =>
      suite && precedente !== undefined
        ? fusionnerPages(precedente, fin ? code : sansDerniereDeclaration(code))
        : code,
    [suite, precedente, code, fin]
  )
  const total = Math.max(pages.length, place + 1)
  const rangAffiche = vue ?? place
  const codeAffiche = vue === null ? sienne : (resolues[vue] ?? sienne)
  const finAffichee = vue === null ? fin : true

  const avertir = useCallback(
    (message: string) =>
      setAvis((courants) => ajouterAvis(courants, { ton: 'avertissement', message })),
    []
  )

  const surLien = useCallback(
    (texte: string) => {
      if (!gesteRecentDeLUtilisateur()) {
        avertir(tf('pageReact.clicSansGeste'))
        return
      }
      if (envoyer) envoyer(texte, memoireLisible(memoireRef.current))
      else if (remplir) remplir(texte)
      else avertir(tf('pageReact.saisieAbsente', { texte }))
    },
    [envoyer, remplir, avertir, tf]
  )
  const surErreur = useCallback(
    (erreur: string) =>
      setAvis((courants) => ajouterAvis(courants, { ton: 'erreur', message: erreur })),
    []
  )
  const surStockage = useCallback((donnees: Record<string, string>) => {
    memoireRef.current = donnees
  }, [])

  const surRessources = useCallback(
    (numero: number, ressources: RessourcesPage) => {
      const hote = hoteRef.current
      if (numero !== enregistrementRef.current || !hote) return
      enregistrementRef.current = null
      telecharger(
        pageReactAutonome({
          code: codeAffiche,
          style: STYLE_PAGE_INTERACTIVE,
          theme: lireThemePourPage(hote),
          titre: titreDuCode(codeAffiche),
          ressources
        }),
        `${
          titreDuCode(codeAffiche)
            .replace(/[^\p{L}\p{N}]+/gu, '-')
            .replace(/^-+|-+$/gu, '')
            .slice(0, 60) || 'page-react'
        }.html`
      )
    },
    [codeAffiche]
  )

  // Une page qui ne répond pas à « Enregistrer » le dit au lieu d'un bouton mort.
  useEffect(() => {
    if (demande === 0) return
    const minuterie = window.setTimeout(() => {
      if (enregistrementRef.current !== demande) return
      enregistrementRef.current = null
      avertir(t('pageInteractive.enregistrementImpossible'))
    }, DELAI_RESSOURCES_MS)
    return () => window.clearTimeout(minuterie)
  }, [demande, avertir, t])

  // Vue agrandie : le bloc passe dans la couche supérieure du navigateur (`popover`) sans bouger dans
  // la page, comme une page interactive ; on suit l'état du navigateur (Échap, clic à côté).
  useEffect(() => {
    const hote = hoteRef.current
    if (!hote) return
    const suivre = (event: Event): void => setAgrandi((event as ToggleEvent).newState === 'open')
    hote.addEventListener('toggle', suivre)
    return () => hote.removeEventListener('toggle', suivre)
  }, [])

  const relancer = (): void => {
    setAvis([])
    setVoirCode(false)
    setVersion((valeur) => valeur + 1)
  }
  const copierLeCode = (): void => {
    void navigator.clipboard?.writeText(codeAffiche).then(() => {
      setCodeCopie(true)
      window.setTimeout(() => setCodeCopie(false), 1500)
    })
  }
  const basculerAgrandi = (): void => {
    const hote = hoteRef.current
    if (!hote) return
    if (agrandi) hote.hidePopover?.()
    else hote.showPopover?.()
  }
  const enregistrer = (): void => {
    const numero = demande + 1
    enregistrementRef.current = numero
    setDemande(numero)
  }
  const aller = (rang: number): void => {
    setAvis([])
    setVue(rang === place ? null : rang)
  }
  // « Corriger » : un clic DANS LE FIL, pas dans la page. Dans un fil en page React, l'erreur part
  // vers l'agent comme un clic de lien ; ailleurs, elle remplit la saisie.
  const corriger = (probleme: string): void => {
    const message = tf('pageReact.corrigerMessage', { probleme })
    if (envoyer) envoyer(message)
    else remplir?.(message)
  }

  return (
    <section
      ref={hoteRef}
      className="bloc-html-interactif bloc-page-react"
      data-testid="chat-inline-page-react"
      data-agrandi={agrandi ? 'oui' : undefined}
      popover="auto"
    >
      <CadreReactGenere
        key={version}
        code={codeAffiche}
        fin={finAffichee}
        surLien={surLien}
        surErreur={surErreur}
        cleStockage={cleMemoireDuFil(pagesDuFil?.fil ?? null)}
        surStockage={surStockage}
        demandeRessources={demande}
        surRessources={surRessources}
        agrandi={agrandi}
        surEchap={() => hoteRef.current?.hidePopover?.()}
        masque={voirCode}
      />
      {voirCode && (
        <pre className="md-code bloc-html-interactif__code" data-testid="page-react-code">
          <code>{codeAffiche}</code>
        </pre>
      )}
      {avis.length > 0 && (
        <ul className="bloc-html-interactif__avis" data-testid="page-react-avis">
          {avis.map((un, rang) => (
            <li
              key={`${un.ton}-${rang}`}
              className={`bloc-html-interactif__avis-${un.ton}`}
              role={un.ton === 'erreur' ? 'alert' : 'status'}
            >
              {un.ton === 'erreur' ? tf('pageReact.erreur', { erreur: un.message }) : un.message}
              {un.fois > 1 && <span className="bloc-html-interactif__fois"> ×{un.fois}</span>}
              {un.ton === 'erreur' && (envoyer || remplir) && (
                <button
                  type="button"
                  className="bloc-html-interactif__corriger"
                  data-action="page-react-corriger"
                  onClick={() => corriger(un.message)}
                >
                  {t('pageInteractive.corriger')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="bloc-page-react__pied">
        {pagesDuFil && total > 1 && (
          <nav className="bloc-page-react__pages" aria-label={tf('pageReact.navigation')}>
            <button
              type="button"
              data-action="page-react-precedente"
              disabled={rangAffiche <= 0}
              onClick={() => aller(rangAffiche - 1)}
            >
              <Glyphe>{tf('pageReact.precedente')}</Glyphe>
            </button>
            <span data-testid="page-react-position">
              {tf('pageReact.position', { rang: rangAffiche + 1, total })}
              {vue !== null && ` · ${tf('pageReact.dejaEcrite')}`}
            </span>
            <button
              type="button"
              data-action="page-react-suivante"
              disabled={rangAffiche >= total - 1}
              onClick={() => aller(rangAffiche + 1)}
            >
              <Glyphe>{tf('pageReact.suivante')}</Glyphe>
            </button>
            {vue !== null && (
              <button type="button" data-action="page-react-revenir" onClick={() => aller(place)}>
                {tf('pageReact.revenir')}
              </button>
            )}
          </nav>
        )}
        {fin && (
          <div
            className="bloc-html-interactif__barre"
            role="toolbar"
            aria-label={tf('pageReact.barre')}
          >
            <button
              type="button"
              data-action="page-react-code"
              aria-pressed={voirCode}
              onClick={() => setVoirCode((valeur) => !valeur)}
            >
              {/* Identiques dans les deux langues, comme dans la barre des pages interactives. */}
              {voirCode ? 'Page' : 'Code'}
            </button>
            <button type="button" data-action="page-react-relancer" onClick={relancer}>
              {t('pageInteractive.relancer')}
            </button>
            <button
              type="button"
              data-action="page-react-copier"
              data-copie={codeCopie ? 'oui' : undefined}
              onClick={copierLeCode}
            >
              {codeCopie ? t('pageInteractive.codeCopie') : t('pageInteractive.copierCode')}
            </button>
            <button type="button" data-action="page-react-agrandir" onClick={basculerAgrandi}>
              {agrandi ? t('pageInteractive.reduire') : t('pageInteractive.agrandir')}
            </button>
            <button type="button" data-action="page-react-enregistrer" onClick={enregistrer}>
              {t('pageInteractive.enregistrer')}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
