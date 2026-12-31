import { useEffect, useRef, useState } from 'react'
import { Glyphe, IconeGeste } from '../apparence/icones'
import './AskDecision.css'
import { useTextesChatDecisions } from '../textes-ecrans/chat-decisions'
import {
  optionsRepondues,
  promptDeLOption,
  promptDesOptions,
  type AskDecision,
  type AskOption
} from './ask-choices'

/*
 * SPEC GELEE — bloc de decision `ask` (20/08, apres trois tours de convergence visuelle).
 *
 * STRUCTURE   Une ligne par reponse, EMPILEE. Jamais cote a cote, a aucune largeur : l'ancien bloc
 *             rendait une rangee de pilules dimensionnees par la longueur du texte, illisible et
 *             cassee des que le panneau Workflows reduisait la place.
 * LIGNE       [ triangle ] [ libelle court + consequence d'une ligne ] [ touche ]
 * DEPLIABLE   Meme grammaire que le panneau de candidats du scout (triangle, aria-expanded), mais
 *             le triplet est celui d'une DECISION : ce que ca fait · ce que ca touche · ce que ca
 *             ne regle PAS. Le residu est nomme, jamais tu.
 * ETATS       repos : aucune surface. survol : liseré or qui pousse du haut (scaleY 0→1, 160 ms)
 *             + lavis blanc 3 % + touche qui passe en or. focus clavier : idem + filet or interne.
 *             recommandee : liseré permanent a pleine opacite, donc distincte d'un simple survol.
 * TOKENS      or --gold-doux → --gold-clair · texte #dde3ee · secondaire #a9b2c4 · separateur blanc 7 %
 * GARDE-FOUS  aucun panneau, aucun halo, aucune ombre decorative ; le seul ornement est le filet
 *             or et il est fonctionnel. Moins de deux reponses = pas de bloc (un bouton unique
 *             ressemblerait a une validation) — garde anterieure, conservee dans le parseur.
 *
 * Ce qui repart au clic : `envoi` s'il est fourni, sinon le libelle — comme un prompt ordinaire,
 * donc l'action reelle emprunte le chemin normal et ses autorisations.
 */

/** Fenetre d'attente d'un second chiffre, quand le prefixe tape peut encore grandir. */
const ATTENTE_SECOND_CHIFFRE = 600

/*
 * LA CROIX DU MESSAGE DU RUN : parite avec la carte « Message from subagent » de
 * claude.exe, qu'on ferme sans repondre. Fermer n'est PAS repondre — rien ne part, la question
 * reste close a la saisie comme avant. La fermeture est retenue sur le poste (par tour et par
 * question) : sans cela, la carte revenait au moindre remontage du fil.
 */
const CLE_FERMES = 'autowin:messages-du-run-fermes'
const FERMES_MAX = 200

function lireFermes(): string[] {
  try {
    const brut = JSON.parse(window.localStorage.getItem(CLE_FERMES) ?? '[]') as unknown
    return Array.isArray(brut) ? brut.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function retenirFerme(id: string): void {
  try {
    const suivants = [...lireFermes().filter((autre) => autre !== id), id].slice(-FERMES_MAX)
    window.localStorage.setItem(CLE_FERMES, JSON.stringify(suivants))
  } catch {
    // Stockage indisponible : la carte reste fermee jusqu'au prochain remontage, rien de plus.
  }
}

function Detail({ detail }: { detail: NonNullable<AskOption['detail']> }): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  return (
    <div className="askd-detail">
      {detail.fait && (
        <div className="askd-q">
          <b>{t('ask.detail.fait')}</b>
          <p>{detail.fait}</p>
        </div>
      )}
      {detail.touche && (
        <div className="askd-q">
          <b>{t('ask.detail.touche')}</b>
          <p>{detail.touche}</p>
        </div>
      )}
      {detail.neReglePas && (
        <div className="askd-q est-residuel">
          <b>{t('ask.detail.neReglePas')}</b>
          <p>{detail.neReglePas}</p>
        </div>
      )}
    </div>
  )
}

export function AskDecisionBlock({
  decision,
  dejaRepondu,
  reponseDuFil,
  onPick,
  idDurable,
  horsDuFil
}: {
  decision: AskDecision
  /**
   * La question a DEJA sa reponse dans le fil (un message utilisateur suit ce tour). Source
   * DURABLE, calculee depuis les messages : elle survit a un remontage, a un changement de
   * conversation et a un redemarrage, contrairement a l'etat local qui, lui, repartait a zero.
   */
  dejaRepondu?: boolean
  /**
   * Le TEXTE du message du fil qui a repondu (`askReponseDuFil`). Il dit QUELLE reponse a ete
   * retenue apres un remontage ou un redemarrage, quand l'etat local du clic est perdu (
   * « apres avoir repondu ca doit me highlight celui qui a ete choisi par un cadre »).
   */
  reponseDuFil?: string
  onPick?: (prompt: string) => void
  /**
   * Identite DURABLE du bloc (tour + question), pour retenir qu'un message du run a ete ferme.
   * Absente : la croix ferme la carte jusqu'au prochain remontage seulement.
   */
  idDurable?: string
  /** Montré ailleurs que dans son fil : ni saisie où « écrire autre chose », ni carte à fermer. */
  horsDuFil?: boolean
}): React.JSX.Element | null {
  const { t } = useTextesChatDecisions()
  const run = decision.provenance?.source === 'run' ? decision.provenance : undefined
  const [ferme, setFerme] = useState(() =>
    run && idDurable ? lireFermes().includes(idDurable) : false
  )
  const fermer = (): void => {
    setFerme(true)
    if (idDurable) retenirFerme(idDurable)
  }
  // La recommandee s'ouvre d'office : c'est celle dont la justification compte le plus.
  const [ouvertes, setOuvertes] = useState<ReadonlySet<number>>(() => {
    const index = decision.options.findIndex((option) => option.recommande && option.detail)
    return new Set(index >= 0 ? [index] : [])
  })
  const basculer = (index: number): void =>
    setOuvertes((precedent) => {
      const suivant = new Set(precedent)
      if (!suivant.delete(index)) suivant.add(index)
      return suivant
    })

  /*
   * UNE QUESTION NE SE REPOND QU'UNE FOIS -- verrou a DEUX etages.
   *
   * VECU le 2026-08-25 puis le 2026-08-26 : le premier verrou etait un `useState` local. Deux
   * fuites, et le spam-clic passait par les deux. (1) `setState` est ASYNCHRONE : deux clics dans
   * le meme lot de rendu lisaient tous les deux `repondu === undefined` et deux envois partaient.
   * (2) le bloc etait monte sous une cle d'INDEX ; la moindre part ajoutee au flux le remontait et
   * l'etat local disparaissait avec lui -- le bloc redevenait vierge alors que la reponse etait
   * deja partie.
   *
   * Etage 1 : un `ref`, ecrit SYNCHRONEMENT au premier clic -- il ferme la porte avant meme que
   * React ait re-rendu, donc le second clic du double-clic ne trouve plus rien d'ouvert.
   * Etage 2 : `dejaRepondu`, derive du FIL (un message utilisateur apres ce tour). C'est la source
   * durable : rien a persister, et elle est vraie apres un remontage comme apres un redemarrage.
   */
  const [repondu, setRepondu] = useState<string | undefined>(undefined)
  const verrou = useRef(false)
  const hote = useRef<HTMLDivElement>(null)
  // Lu au RENDU : l'etat et le fil seulement. Le `ref` ne sert qu'au clic (garde synchrone) —
  // le lire ici serait une lecture de ref pendant le rendu, que React interdit.
  const verrouille = repondu !== undefined || dejaRepondu === true
  // La reponse retenue : celle du clic, sinon celle du fil. Rien n'est retenu tant que le bloc est
  // ouvert, et un texte libre tape dans la saisie n'en retient aucune (`optionsRepondues`).
  const retenues = verrouille
    ? optionsRepondues(decision.options, repondu ?? reponseDuFil)
    : new Set<number>()
  const repondre = (prompt: string): void => {
    /*
     * AUCUN DESTINATAIRE = AUCUNE REPONSE (2026-09-01).
     *
     * `ChatMosaic` rendait la ligne de message sans `onAnswerAsk` : le bloc recevait `onPick`
     * indefini, armait quand meme son verrou, et le pied passait a « Répondu » alors qu'aucun
     * message ne pouvait partir. Le verrou empeche un SECOND envoi ; il ne doit jamais fermer un
     * bloc dont le PREMIER envoi n'a pas eu lieu.
     */
    if (!onPick) return
    if (verrou.current || repondu !== undefined || dejaRepondu === true) return
    verrou.current = true
    setRepondu(prompt)
    onPick?.(prompt)
  }

  const auMoinsUnDetail = decision.options.some((option) => option.detail)
  /*
   * CHOIX MULTIPLE. Certaines questions ne sont pas exclusives (« lesquels de ces correctifs ? ») :
   * les cocher une par une et envoyer d'un coup evite autant de tours que de reponses. Le drapeau
   * est DECLARE par le modele — deviner a partir des libelles ferait basculer « Les deux » et
   * « Seulement A » du mauvais cote.
   */
  const [cochees, setCochees] = useState<ReadonlySet<number>>(() => new Set())
  const cocher = (index: number): void =>
    setCochees((precedent) => {
      const suivant = new Set(precedent)
      if (!suivant.delete(index)) suivant.add(index)
      return suivant
    })
  const selection = decision.options.filter((_, index) => cochees.has(index))
  const envoyerLaSelection = (): void => {
    if (!selection.length || verrouille) return
    // Meme verrou que le choix simple : `repondre` refuse un second envoi.
    repondre(promptDesOptions(selection))
  }

  /*
   * L'AMBIGUITE DE `1` DEPUIS QUE LE PLAFOND EST A DIX REPONSES (2026-09-10, commit 87346be0).
   *
   * Le plafond de reponses est passe de 4 a 10 sans que ce raccourci suive : `Number(event.key)`
   * tranchait des le PREMIER chiffre. Sur une question a dix lignes, taper `10` envoyait la ligne
   * `1`, et le bloc se verrouillait aussitot sur une reponse que personne n'avait choisie
   * (« les choix sont grises alors que j'ai pas repondu »). La dixieme etait injoignable au clavier.
   *
   * On accumule donc les chiffres tant que le prefixe peut encore grandir (`1` alors qu'une ligne
   * 10 existe) et on tranche apres une courte fenetre. Les questions de moins de dix lignes ne
   * changent pas d'un poil : aucun prefixe n'y est ambigu, la reponse part immediatement.
   */
  const tampon = useRef('')
  const minuterie = useRef<ReturnType<typeof setTimeout> | null>(null)
  const choisirRang = (rang: number): void => {
    const option = decision.options[rang - 1]
    if (!option) return
    // Choix multiple : le chiffre COCHE, il n'envoie pas — l'envoi reste un geste explicite.
    if (decision.choixMultiple) cocher(rang - 1)
    else repondre(promptDeLOption(option))
  }

  /*
   * LES TOUCHES 1..N REPONDENT VRAIMENT.
   *
   * Le bloc AFFICHAIT deja `1`, `2`, `3` a droite de chaque ligne — sans aucun gestionnaire
   * derriere. Une etiquette qui ment : l'utilisateur tape `2`, rien ne se passe, et il retourne a
   * la souris. Parite claude.exe, qui repond au chiffre. Le raccourci ne mord PAS quand la frappe
   * appartient a un champ (composer, recherche) ni quand un modificateur est enfonce, et il meurt
   * avec le verrou — un bloc repondu n'ecoute plus rien.
   */
  useEffect(() => {
    if (verrouille) return
    const auClavier = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const cible = event.target as HTMLElement | null
      if (cible?.isContentEditable) return
      const balise = cible?.tagName
      if (balise === 'INPUT' || balise === 'TEXTAREA' || balise === 'SELECT') return
      /*
       * LE CHIFFRE N'EST ECOUTE QUE PAR LE BLOC QUI A LE FOCUS (demande du 2026-09-11 : « le chiffre
       * ne doit repondre que si le bloc de questions a le focus, pas quand je tape n'importe ou »).
       *
       * L'ancienne garde visait le DERNIER bloc encore ouvert du fil, ou que soit le curseur. Une
       * frappe egaree — un chiffre tape alors que le champ de saisie n'avait pas le focus — partait
       * donc comme une REPONSE, et la question se verrouillait sur un choix que personne n'avait
       * fait. Exiger le focus regle du meme coup le cas de deux blocs ouverts : un seul l'a.
       */
      const actif = document.activeElement
      if (!hote.current || !actif || !hote.current.contains(actif)) return
      if (!/^[0-9]$/u.test(event.key)) return
      const candidat = `${tampon.current}${event.key}`
      const rang = Number(candidat)
      // Un chiffre qui ne mene a aucune ligne remet le compteur a zero plutot que de deriver.
      if (!Number.isInteger(rang) || rang < 1 || rang > decision.options.length) {
        tampon.current = ''
        if (minuterie.current) clearTimeout(minuterie.current)
        return
      }
      event.preventDefault()
      // PREFIXE ENCORE OUVERT (`1` quand une ligne 10 existe) : on attend le second chiffre.
      if (decision.options.length >= rang * 10) {
        tampon.current = candidat
        if (minuterie.current) clearTimeout(minuterie.current)
        minuterie.current = setTimeout(() => {
          tampon.current = ''
          choisirRang(rang)
        }, ATTENTE_SECOND_CHIFFRE)
        return
      }
      tampon.current = ''
      if (minuterie.current) clearTimeout(minuterie.current)
      choisirRang(rang)
    }
    document.addEventListener('keydown', auClavier)
    return () => document.removeEventListener('keydown', auClavier)
  })

  // Apres TOUS les hooks : un retour anticipe plus haut changerait leur ordre d'un rendu a l'autre.
  if (run && ferme) return null

  return (
    <div
      ref={hote}
      className={`askd${verrouille ? ' est-repondu' : ''}${run ? ' est-du-run' : ''}`}
      data-testid="ask-decision"
      data-repondu={verrouille ? 'oui' : undefined}
      data-provenance={run ? 'run' : undefined}
      aria-disabled={verrouille}
    >
      {run && (
        /* Qui parle, avant ce qu'il dit : la carte de claude.exe s'ouvre sur « Message from
           subagent ». Le nom du run n'est pas un lien — rien ne sait encore ouvrir un run depuis
           le fil, et un chevron qui ne mene nulle part mentirait. */
        <div className="askd-provenance" data-testid="ask-decision-provenance">
          <span className="askd-provenance-de">{t('ask.run.de')}</span>
          {run.run && <code className="askd-provenance-run">{run.run}</code>}
          {!horsDuFil && (
            <button
              type="button"
              className="askd-fermer"
              onClick={fermer}
              aria-label={t('ask.run.fermerAria')}
              title={t('ask.run.fermerTitre')}
              data-testid="ask-decision-fermer"
            >
              <Glyphe>×</Glyphe>
            </button>
          )}
        </div>
      )}
      {run?.resume && (
        <p className="askd-resume" data-testid="ask-decision-resume">
          {run.resume}
        </p>
      )}
      <div className="askd-tete">
        {/* « run » et « ask » restent tels quels dans les deux langues : le nom de la commande `ask`
            et celui d'un run, que l'utilisateur retrouve ailleurs sous ce nom. */}
        <span className="askd-badge">{run ? 'run' : 'ask'}</span>
        <span className="askd-question">{decision.question}</span>
      </div>
      <div className="askd-liste">
        {decision.options.map((option, index) => {
          const deplie = ouvertes.has(index)
          return (
            <div
              key={index}
              className={`askd-item${option.recommande ? ' est-reco' : ''}`}
              data-testid="ask-decision-option"
            >
              <div className="askd-ligne">
                {option.detail ? (
                  <button
                    type="button"
                    className="askd-tri"
                    aria-expanded={deplie}
                    aria-label={deplie ? t('ask.replierDetail') : t('ask.deplierDetail')}
                    onClick={() => basculer(index)}
                  >
                    <Glyphe>{deplie ? '▾' : '▸'}</Glyphe>
                  </button>
                ) : (
                  <span className="askd-tri" aria-hidden="true">
                    <Glyphe>▸</Glyphe>
                  </span>
                )}
                {decision.choixMultiple ? (
                  <label
                    className="askd-choix askd-coche"
                    data-choisi={retenues.has(index) ? 'oui' : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={cochees.has(index) || retenues.has(index)}
                      disabled={verrouille}
                      onChange={() => cocher(index)}
                    />
                    <span>
                      <span className="askd-libelle">
                        {option.libelle}
                        {option.recommande && (
                          <span className="askd-tag">{t('ask.recommande')}</span>
                        )}
                      </span>
                      {option.consequence && (
                        <span className="askd-consequence">{option.consequence}</span>
                      )}
                    </span>
                  </label>
                ) : (
                  <button
                    type="button"
                    className="askd-choix"
                    disabled={verrouille}
                    aria-disabled={verrouille}
                    data-choisi={retenues.has(index) ? 'oui' : undefined}
                    onClick={() => repondre(promptDeLOption(option))}
                  >
                    <span className="askd-libelle">
                      {option.libelle}
                      {option.recommande && <span className="askd-tag">{t('ask.recommande')}</span>}
                      {retenues.has(index) && <IconeGeste nom="valider" />}
                    </span>
                    {option.consequence && (
                      <span className="askd-consequence">{option.consequence}</span>
                    )}
                  </button>
                )}
                <div className="askd-droite">
                  {/*
                   * Le mot plutot que le glyphe ⏎ : la police du rendu ne le porte pas partout et
                   * il sortait en tofu (rectangle vide) sur la capture du 20/08.
                   */}
                  {!decision.choixMultiple && (
                    <span className="askd-entree">{t('ask.entree')}</span>
                  )}
                  <span className="askd-touche">{index + 1}</span>
                </div>
              </div>
              {deplie && option.detail && <Detail detail={option.detail} />}
            </div>
          )
        })}
      </div>
      <div className="askd-pied">
        {verrouille ? (
          /* Ce que claude.exe fait aussi : la question reste LISIBLE, mais elle est close. Le bloc
             ne redevient jamais cliquable -- la suite de la conversation est la reponse. */
          <span data-testid="ask-decision-close">{t('ask.repondu')}</span>
        ) : decision.choixMultiple ? (
          <>
            <button
              type="button"
              className="askd-envoyer"
              onClick={envoyerLaSelection}
              disabled={selection.length === 0 || verrouille}
              data-testid="ask-decision-envoyer"
            >
              {/* Le compte en pastille, plus « (1) » (variante 6). L'espace garde un nom
                  lisible (« Envoyer 2 ») ; dans le flex du bouton, il ne se dessine pas. */}
              {t('ask.envoyer')}{' '}
              {selection.length > 0 && (
                <span className="askd-envoyer-compte" data-testid="ask-decision-compte">
                  {selection.length}
                </span>
              )}
            </button>
            <span>{t('ask.plusieurs')}</span>
          </>
        ) : (
          <span>
            <span className="askd-k">{t('ask.entree')}</span> {t('ask.surUneLigne')}
          </span>
        )}
        {auMoinsUnDetail && (
          <span>
            <span className="askd-k">
              <Glyphe>▸</Glyphe>
            </span>{' '}
            {t('ask.pourDeplier')}
          </span>
        )}
        {!horsDuFil && <span>{t('ask.ouEcrivez')}</span>}
      </div>
    </div>
  )
}
