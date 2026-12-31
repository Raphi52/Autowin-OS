import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Glyphe } from '../apparence/icones'
import { useTextesChatDecisions } from '../textes-ecrans/chat-decisions'
import { AskDecisionBlock } from './AskDecision'
import {
  ouvrirLeFilDeLaDecision,
  repondreALaDecision,
  useDecisionsEnAttente,
  type DecisionEnAttente
} from './decisions-en-attente'
import type { Conv } from './chat-view-types'
import { formaterQuand } from './enregistrements'
import { traceSilentFailure } from './chat-view-outils'
import './DecisionsEnAttente.css'

const LARGEUR = 460
const MARGE = 12

type Place = { left: number; top: number; width: number; maxHeight: number }

function placeSous(bouton: HTMLElement): Place {
  const boite = bouton.getBoundingClientRect()
  const width = Math.min(LARGEUR, window.innerWidth - 2 * MARGE)
  const top = boite.bottom + 6
  return {
    left: Math.max(MARGE, Math.min(boite.left, window.innerWidth - width - MARGE)),
    top,
    width,
    maxHeight: Math.max(160, window.innerHeight - top - MARGE)
  }
}

/** Les arrêts des flèches ↑ et ↓ : les questions, et les réponses de celle qui est dépliée. */
const ARRETS =
  '.decisions-ligne, .decisions-ouvrir, button.askd-choix:not(:disabled), .askd-coche input'

/**
 * LE COMPTEUR « À DÉCIDER » ET SA LISTE : toutes les questions qui attendent l'utilisateur, d'où
 * qu'elles viennent. On répond sur place, ou on ouvre le fil. Sans question, rien ne s'affiche.
 */
export function DecisionsEnAttente({
  fils,
  onOuvrirLeChat
}: {
  /** La liste des fils, quand l'écran la tient déjà à jour. */
  fils?: readonly Conv[]
  /** Hors du chat : l'afficher quand un fil s'ouvre. */
  onOuvrirLeChat?: () => void
}): React.JSX.Element | null {
  const { t } = useTextesChatDecisions()
  const decisions = useDecisionsEnAttente(fils)
  const [place, setPlace] = useState<Place | null>(null)
  const [depliee, setDepliee] = useState<string | null>(null)
  const [avis, setAvis] = useState<{ texte: string; id: string; echec?: true } | null>(null)
  const [maintenant, setMaintenant] = useState(0)
  const bouton = useRef<HTMLButtonElement>(null)
  const panneau = useRef<HTMLElement>(null)
  const n = decisions.length
  const ouvert = place !== null

  const ouvrir = (): void => {
    if (!bouton.current) return
    setPlace(placeSous(bouton.current))
    setMaintenant(Date.now())
    setAvis(null)
    // La plus ancienne est prête à répondre dès l'ouverture.
    setDepliee(decisions[0]?.decision ? decisions[0].id : null)
  }
  const fermer = (rendreLeFocus: boolean): void => {
    setPlace(null)
    if (rendreLeFocus) bouton.current?.focus()
  }

  // Une réponse retire sa question, et le focus avec elle : il revient à la suivante.
  useLayoutEffect(() => {
    const hote = panneau.current
    if (!ouvert || !hote || hote.contains(document.activeElement)) return
    ;(hote.querySelector<HTMLElement>('.decisions-ligne') ?? hote).focus()
  }, [ouvert, n])

  useEffect(() => {
    if (!ouvert) return
    const auDehors = (event: MouseEvent): void => {
      const cible = event.target as Node
      if (!panneau.current?.contains(cible) && !bouton.current?.contains(cible)) setPlace(null)
    }
    const replacer = (): void => {
      if (bouton.current) setPlace(placeSous(bouton.current))
    }
    document.addEventListener('mousedown', auDehors)
    window.addEventListener('resize', replacer)
    return () => {
      document.removeEventListener('mousedown', auDehors)
      window.removeEventListener('resize', replacer)
    }
  }, [ouvert])

  const allerAuFil = (id: string): void => {
    fermer(false)
    ouvrirLeFilDeLaDecision(id)
    onOuvrirLeChat?.()
  }
  const repondre = async (d: DecisionEnAttente, texte: string): Promise<void> => {
    setAvis(null)
    try {
      const partie = await repondreALaDecision(d, texte)
      const cle = partie ? 'decisions.envoyee' : 'decisions.dejaRepondue'
      setAvis({ texte: t(cle, { titre: d.titre }), id: d.id })
    } catch (erreur) {
      traceSilentFailure('reponse-a-la-decision', erreur)
      setAvis({ texte: t('decisions.echec'), id: d.id, echec: true })
    }
  }

  const auClavier = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      fermer(true)
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const arrets = [...(panneau.current?.querySelectorAll<HTMLElement>(ARRETS) ?? [])]
    if (arrets.length === 0) return
    event.preventDefault()
    const ici = arrets.indexOf(document.activeElement as HTMLElement)
    const pas = event.key === 'ArrowDown' ? 1 : -1
    arrets[ici < 0 ? 0 : (ici + pas + arrets.length) % arrets.length].focus()
  }

  const compte = t(n > 1 ? 'decisions.compte.plusieurs' : 'decisions.compte.un', { n })
  // La question est revenue dans la liste (l'envoi a échoué) : « envoyée » serait faux.
  const avisVisible = avis && (avis.echec || !decisions.some((d) => d.id === avis.id)) ? avis : null

  if (n === 0 && !ouvert) return null
  return (
    <>
      {n > 0 && (
        <button
          ref={bouton}
          type="button"
          className="decisions-bouton"
          data-testid="decisions-bouton"
          aria-expanded={ouvert}
          aria-haspopup="dialog"
          aria-label={`${t('decisions.titre')} — ${compte}`}
          title={compte}
          onClick={ouvert ? () => fermer(true) : ouvrir}
        >
          <span>{t('decisions.titre')}</span>
          <b data-testid="decisions-compte">{n}</b>
        </button>
      )}
      {place &&
        createPortal(
          <section
            ref={panneau}
            className="decisions-panneau"
            data-testid="decisions-panneau"
            role="dialog"
            aria-label={t('decisions.titre')}
            tabIndex={-1}
            style={place}
            onKeyDown={auClavier}
          >
            <header className="decisions-tete">
              <b>{n > 0 ? compte : t('decisions.titre')}</b>
              <button
                type="button"
                aria-label={t('decisions.fermer')}
                title={t('decisions.fermer')}
                onClick={() => fermer(true)}
              >
                <Glyphe>×</Glyphe>
              </button>
            </header>
            <p className="decisions-avis" role="status" hidden={!avisVisible}>
              {avisVisible?.texte}
            </p>
            <ul className="decisions-liste">
              {decisions.map((d) => {
                const deplie = depliee === d.id && d.decision !== undefined
                return (
                  <li key={d.id} data-testid="decisions-fil" data-conv-id={d.id}>
                    <button
                      type="button"
                      className="decisions-ligne"
                      aria-expanded={d.decision ? deplie : undefined}
                      title={d.decision ? undefined : t('decisions.ouvrirLeFil')}
                      onClick={() =>
                        d.decision ? setDepliee(deplie ? null : d.id) : allerAuFil(d.id)
                      }
                    >
                      <span className="decisions-titre">{d.titre}</span>
                      <time>{formaterQuand(d.depuis, maintenant)}</time>
                      {!deplie && <span className="decisions-question">{d.question}</span>}
                      {!d.decision && (
                        <span className="decisions-question">
                          {t('decisions.plusieursQuestions')}
                        </span>
                      )}
                    </button>
                    {deplie && d.decision && (
                      <div className="decisions-reponse">
                        <AskDecisionBlock
                          // Une nouvelle question du même fil repart d'un bloc ouvert.
                          key={d.depuis}
                          decision={d.decision}
                          horsDuFil
                          onPick={(texte) => void repondre(d, texte)}
                        />
                        <button
                          type="button"
                          className="decisions-ouvrir"
                          data-testid="decisions-ouvrir"
                          onClick={() => allerAuFil(d.id)}
                        >
                          {t('decisions.ouvrirLeFil')}
                        </button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>,
          document.body
        )}
    </>
  )
}
