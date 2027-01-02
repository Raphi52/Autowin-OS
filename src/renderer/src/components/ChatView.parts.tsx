import { useEffect, useState } from 'react'
import { dureeLisible } from '../../../shared/duree-lisible'
import type { EtapeDatee } from '../../../shared/etapes-du-tour'
import { Glyphe, IconeGeste } from '../apparence/icones'
import { langueCourante } from '../langue'
import { traduireChatFil, useTextesChatFil } from '../textes-ecrans/chat-fil'
import { libelleSortieCommande } from './evidence-label'
import { porteUnRefusFauteDHistorique, useHistoriqueLocal } from './historique-local-geste'
import { groupOutcomeSummary } from './action-outcome-summary'
import { failedActionRunId } from './run-trace-target'
import { hasConsultableRun, localActionDetail } from './action-detail-target'
import { HumanJson } from './HumanJson'
import { BrainMarkdown } from './BrainMarkdown'
import { estArretParStop } from '../../../shared/arret-par-stop'
import {
  STEP_META,
  groupSubagentSteps,
  costByModel,
  formatTokens,
  type ChatActionPart,
  type EvidencePart,
  type OrchStep,
  type PipelineChoice
} from './chat-view-model'
import './ChatView.css'
import './Evidence.css'
import './ChatView.capsule-orchestration.css'
import {
  LegendeDesOutils,
  RondDIcone,
  RondDuCompte,
  RefletDuCadre,
  VerdictDeVerre
} from './anneau-activite'
import { useAtterrissage, type EtatArc } from './anneau-activite-calcul'
import {
  decouperBattement,
  failedTask,
  iconeFamille,
  interruptedTask,
  raisonDuLien,
  ligneEtatLancement,
  resumeCible
} from './chat-parts-helpers'
import { useDureeVivante } from './duree-vivante'

// Libellés lus à l'affichage, dans la langue de l'interface. « Navigation », « Message »
// et « Orchestration » s'écrivent pareil en anglais : ils restent tels quels.
const CMD_LABEL: Record<string, string> = {
  navigate: 'Navigation',
  chat_send: 'Message',
  orchestrate: 'Orchestration',
  get create_conversation() {
    return traduireChatFil('commande.conversationCreee', langueCourante())
  },
  get rename_conversation() {
    return traduireChatFil('commande.conversationRenommee', langueCourante())
  },
  get remove_conversation() {
    return traduireChatFil('commande.conversationSupprimee', langueCourante())
  },
  get set_role() {
    return traduireChatFil('commande.roleRegle', langueCourante())
  },
  get resolve_decision() {
    return traduireChatFil('commande.decisionResolue', langueCourante())
  },
  get load_graph() {
    return traduireChatFil('commande.grapheCharge', langueCourante())
  },
  get get_state() {
    return traduireChatFil('commande.lectureEtat', langueCourante())
  },
  // Skill choisie par le modèle : le fil montrait « skill_charger » brut.
  get skill_charger() {
    return traduireChatFil('commande.skillChargee', langueCourante())
  }
}

/**
 * UNE LIGNE de pipeline, depliable pour elle-meme.
 *
 * Demande utilisateur (2026-09-03) : « chacune des lignes meriterait d'etre depliable et montrer le
 * prompt envoye, et pour la gate la decision rendue et pourquoi ». La ligne ne disait que QUI joue ;
 * le prompt envoye et le motif du controle final existaient deja dans l'etape, sans etre montres.
 *
 * Le chevron n'apparait QUE si la ligne porte vraiment quelque chose : promettre un depliage vide
 * se lit comme casse. Arbitrage utilisateur du 2026-09-03 (« une fleche seulement quand il y a
 * quelque chose a voir ») : on a d'abord essaye l'autre reponse — garder la fleche partout et
 * afficher « aucun detail recu » a l'ouverture. Elle est ECARTEE : pas de fleche, donc pas de
 * message de vide non plus. Une etape sans prompt ni resultat rend juste son identite.
 */
function LignePipeline({ choix }: { choix: PipelineChoice }): React.JSX.Element {
  const { t } = useTextesChatFil()
  const [ouvert, setOuvert] = useState(false)
  const detaille = Boolean(choix.prompt || choix.raisonnement || choix.outcome)
  const nom = [choix.phase, choix.role].filter(Boolean).join(' ') || t('pipeline.etapeSansAccent')
  const estControle = choix.phase === 'gate' || choix.role === 'gate'
  return (
    <li className={detaille ? 'is-depliable' : undefined} data-testid="activity-pipeline-line">
      <div className="activity-pipeline-head">
        {detaille && (
          <button
            type="button"
            className="activity-step-toggle activity-pipeline-chevron"
            data-testid="activity-pipeline-toggle"
            aria-expanded={ouvert}
            aria-label={
              ouvert ? t('pipeline.replier', { nom }) : t('pipeline.deplierSansAccent', { nom })
            }
            onClick={() => setOuvert((etat) => !etat)}
          >
            <Glyphe>{ouvert ? '▼' : '▶'}</Glyphe>
          </button>
        )}
        <span className="activity-pipeline-identite">
          {choix.phase && <span className="activity-step-phase">{choix.phase}</span>}
          {choix.role && <span className="activity-step-role">{choix.role}</span>}
          {(choix.provider || choix.model) && (
            <span className="activity-step-agent">
              {[choix.provider, choix.model].filter(Boolean).join(' · ')}
            </span>
          )}
        </span>
      </div>
      {ouvert && choix.prompt && (
        <>
          <div className="activity-pipeline-titre">{t('pipeline.promptEnvoye')}</div>
          <pre className="activity-step-detail" data-testid="activity-pipeline-prompt">
            {choix.prompt}
          </pre>
        </>
      )}
      {ouvert && choix.raisonnement && (
        <>
          <div className="activity-pipeline-titre">{t('pipeline.raisonnement')}</div>
          <pre className="activity-step-detail" data-testid="activity-pipeline-reasoning">
            {choix.raisonnement}
          </pre>
        </>
      )}
      {ouvert && choix.outcome && (
        <>
          <div className="activity-pipeline-titre">
            {estControle ? t('pipeline.decisionEtMotif') : t('pipeline.rendu')}
          </div>
          <pre
            className={`activity-step-detail${choix.ok === false ? ' failed' : ''}`}
            data-testid="activity-pipeline-outcome"
          >
            {choix.outcome}
          </pre>
        </>
      )}
    </li>
  )
}

/** Cible : l'icone de famille d'`orchestrate`, dessinee en SVG comme celles des capsules. */
const ICONE_ORCHESTRATION = (
  <IconeGeste nom="cible" taille={17}>
    <svg viewBox="0 0 16 16" focusable="false">
      <circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="8" cy="8" r="3.1" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="8" cy="8" r="1.1" fill="currentColor" />
    </svg>
  </IconeGeste>
)

/** « 45 s », « 12 min », « 1 h 5 min » : une durée qui change chaque seconde ne se lit pas. */
function dureeDEtape(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes === 0) return dureeLisible(Math.floor(Math.max(0, ms) / 1000))
  const reste = minutes % 60
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h${reste ? ` ${reste} min` : ''}`
}

const CLE_ETAT_ETAPE = {
  pending: 'capsule.etat.pending',
  in_progress: 'capsule.etat.in_progress',
  completed: 'capsule.etat.completed'
} as const satisfies Record<EtapeDatee['statut'], string>

/**
 * LA LISTE COCHÉE (choix de l'utilisateur sur maquettes : « voir en un coup d'œil où on en est ») :
 * une ligne par étape tenue par l'agent — cochée avec sa durée, surlignée « depuis … » pour celle qui
 * tourne, pâle pour celles à venir. Une étape ouverte dans une phase FINIE n'a pas été menée au bout :
 * elle le dit, sans chrono.
 */
function ListeCochee({
  etapes,
  enCours
}: {
  etapes: readonly EtapeDatee[]
  enCours: boolean
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const [maintenant, setMaintenant] = useState(Date.now)
  const vivante = enCours && etapes.some((e) => e.statut === 'in_progress')
  useEffect(() => {
    if (!vivante) return
    const id = window.setInterval(() => setMaintenant(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [vivante])
  const valeur = (e: EtapeDatee): string => {
    if (e.statut === 'pending') return ''
    if (e.statut === 'in_progress' && !enCours) return t('capsule.etapeNonTerminee')
    if (e.debut === undefined) return ''
    const duree = dureeDEtape((e.fin ?? maintenant) - e.debut)
    return e.statut === 'completed' ? duree : t('capsule.etapeDepuis', { duree })
  }
  return (
    <ol className="orch-etapes" data-testid="orch-etapes">
      {etapes.map((e) => (
        <li
          key={e.id}
          data-statut={e.statut === 'in_progress' && !enCours ? 'arretee' : e.statut}
          title={t(CLE_ETAT_ETAPE[e.statut])}
          {...(vivante && e.statut === 'in_progress' ? { 'aria-current': 'step' as const } : {})}
        >
          <span className="orch-etape-marque" aria-hidden="true">
            {e.statut === 'completed' && <Glyphe>✓</Glyphe>}
          </span>
          <span className="orch-etape-sujet">{e.sujet || `${t('capsule.etape')} ${e.id}`}</span>
          <span className="orch-etape-duree">{valeur(e)}</span>
        </li>
      ))}
    </ol>
  )
}

/** Un texte long du corps (prompt, raisonnement), replié sous son titre. */
function RepliDeLaCapsule({
  titre,
  children
}: {
  titre: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <details className="orch-repli">
      <summary>
        <span className="orch-repli-chevron" aria-hidden="true">
          <Glyphe>›</Glyphe>
        </span>
        <span className="orch-titre orch-repli-titre">{titre}</span>
      </summary>
      {children}
    </details>
  )
}

/**
 * UNE PHASE dans le corps de la capsule d'orchestration : ses ETAPES et ce qu'elle a rendu, visibles
 * des que la capsule est ouverte ; le prompt envoye et le raisonnement, longs, replies dessous.
 * Les regles des lignes depliables restent : rien d'invente (un champ absent n'est pas affiche),
 * et le controle final rend sa « décision et motif ». Le seul texte d'attente, « pas encore », est
 * reserve a la phase qui TOURNE : c'est un etat vrai, pas un depliage vide.
 */
function PhaseDeLaCapsule({
  choix,
  enCours,
  plusieurs
}: {
  choix: PipelineChoice
  enCours: boolean
  /** Le run a plusieurs phases : chacune porte alors son nom au-dessus de sa liste. */
  plusieurs: boolean
}): React.JSX.Element {
  // La PHASE nomme l'etape ; le role vient a part, apres un point median, et seulement s'il dit
  // autre chose qu'elle. Colle au nom, il donnait « prompt envoyé à scout subagent » (capture du
  // 2026-10-10) — une phase qui n'existe pas.
  const { t } = useTextesChatFil()
  const nom = choix.phase ?? choix.role ?? t('capsule.etape')
  const role = choix.role && choix.role !== nom ? choix.role : undefined
  const estControle = choix.phase === 'gate' || choix.role === 'gate'
  const identite = [nom, role, choix.model ?? choix.provider].filter(Boolean)
  return (
    <section className="orch-section" data-testid="activity-pipeline-line">
      {/* Le prompt replié porte déjà l'identité de la phase : ne pas l'écrire deux fois. */}
      {(!choix.prompt || plusieurs) && (
        <div className="orch-titre">{(choix.prompt ? [nom] : identite).join(' · ')}</div>
      )}
      {choix.etapes && choix.etapes.length > 0 && (
        <ListeCochee etapes={choix.etapes} enCours={enCours} />
      )}
      {choix.outcome ? (
        <>
          <div className="orch-titre">
            {estControle ? t('pipeline.decisionEtMotif') : t('capsule.rendu')}
          </div>
          <pre
            className={`orch-texte${choix.ok === false ? ' failed' : ''}`}
            data-testid="activity-pipeline-outcome"
          >
            {choix.outcome}
          </pre>
        </>
      ) : enCours && !choix.etapes?.length ? (
        <div className="orch-attente">{t('capsule.pasEncore', { nom })}</div>
      ) : null}
      {(choix.prompt || choix.raisonnement) && (
        <div className="orch-replis">
          {choix.prompt && (
            <RepliDeLaCapsule titre={t('capsule.promptEnvoyeA', { nom })}>
              {identite.length > 1 && (
                <div className="orch-repli-identite">{identite.slice(1).join(' · ')}</div>
              )}
              <pre className="orch-texte" data-testid="activity-pipeline-prompt">
                {choix.prompt}
              </pre>
            </RepliDeLaCapsule>
          )}
          {/* LE RAISONNEMENT, en entier (2026-10-13) : c'est lui dont la ligne repliee
          montrait des bouts. Tant que la phase tourne, la zone reste calee sur la FIN — ce qui
          s'ecrit a l'instant —, sans empecher de remonter. */}
          {choix.raisonnement && (
            <RepliDeLaCapsule
              titre={enCours ? t('capsule.raisonnementDirect') : t('pipeline.raisonnement')}
            >
              <pre
                className={`orch-texte orch-raisonnement${enCours ? ' is-direct' : ''}`}
                data-testid="activity-pipeline-reasoning"
              >
                <span>{choix.raisonnement}</span>
              </pre>
            </RepliDeLaCapsule>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * UN ETAGE = une action, avec sa pastille de famille, sa cible, et son PROPRE bouton d'extension.
 *
 * Le depliage vivait au niveau du GROUPE : ouvrir montrait tous les details en vrac, sans dire
 * lequel appartient a quelle etape. L'utilisateur a demande l'inverse — « un bouton pour extend et
 * voir le detail de chaque step ». Le bouton n'existe QUE si l'etape a quelque chose a montrer :
 * promettre un depliage vide se lit comme casse.
 */
function EtageActivite({
  etape,
  lien
}: {
  etape: ChatActionPart
  lien?: string
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const detail = localActionDetail(etape)
  /**
   * SKILLS ET AGENTS CHOISIS pour la tache (demande du 2026-09-02, capture jointe). Une
   * orchestration EN COURS n'a aucun `data` : `detail` est vide, donc l'etape n'offrait AUCUN
   * chevron et le fil ne nommait ni la phase jouee ni le modele qui la joue — alors que le run
   * l'annonce a chaque phase. Rien de devine : sans choix recu, rien ne s'affiche.
   */
  const pipeline = etape.pipeline ?? []
  const depliable = Boolean(detail) || pipeline.length > 0
  // Un ECHEC s'ouvre d'office : sa cause est la seule information qui compte quand ca casse.
  // Un succes attend le clic. (Comportement herite du bloc de details supprime le 2026-08-31.)
  const [ouvert, setOuvert] = useState(detail ? !detail.ok : false)
  const cible = resumeCible(etape.args)
  const libelle = CMD_LABEL[etape.name] ?? etape.name
  return (
    <li
      className="activity-step"
      data-testid="activity-step"
      data-state={
        etape.ok === false
          ? 'ko'
          : etape.interrupted
            ? 'interrupted'
            : etape.ok === true
              ? 'ok'
              : 'running'
      }
    >
      <div className="activity-step-head">
        {lien && (
          <span className="activity-step-link" data-testid="activity-step-link">
            {lien}
          </span>
        )}
        <span className="activity-step-icon" data-testid="activity-step-icon" aria-hidden="true">
          <Glyphe>{iconeFamille(etape.name)}</Glyphe>
        </span>
        <span className="activity-step-label">{libelle}</span>
        {/* PAS DE CIBLE ICI (2026-09-03) : elle etait ecrite une seconde fois plus bas, sous le meme
            `data-testid`, et l'ecran affichait donc la meme tache deux lignes de suite. Celle du bas
            est la seule qui porte le clic de depliage — c'est cette copie muette qui part. */}
        {/* UN SEUL tourniquet par tour, sur la ligne « Agent » (demande du 2026-09-12). L'etape en
            cours reste signalee par son icone et son libelle, sans animation propre. */}
        {depliable && (
          <button
            type="button"
            className="activity-step-toggle"
            data-testid="activity-step-toggle"
            aria-expanded={ouvert}
            aria-label={
              ouvert
                ? t('pipeline.replier', { nom: libelle })
                : t('pipeline.deplier', { nom: libelle })
            }
            onClick={() => setOuvert((etat) => !etat)}
          >
            <Glyphe>{ouvert ? '▾' : '▸'}</Glyphe>
          </button>
        )}
      </div>
      {/* DEMANDE (2026-08-31) : la CIBLE se lit SOUS le nom de l'action, et c'est ELLE qu'on clique
          pour deplier le detail — viser un chevron de 10px pour savoir « sur quoi ca a agi » etait
          la friction rapportee. Sans detail a montrer, la cible reste un simple texte : un bouton
          qui ne deplie rien se lit comme casse. */}
      {cible &&
        (depliable ? (
          <button
            type="button"
            className="activity-step-target is-clickable"
            data-testid="activity-step-target"
            aria-expanded={ouvert}
            title={
              ouvert ? t('pipeline.replier', { nom: cible }) : t('pipeline.deplier', { nom: cible })
            }
            onClick={() => setOuvert((etat) => !etat)}
          >
            <IconeGeste nom="deplier" tours={ouvert ? undefined : 3} />
            {cible}
          </button>
        ) : (
          <span className="activity-step-target" data-testid="activity-step-target" title={cible}>
            {cible}
          </span>
        ))}
      {/* LES AGENTS CHOISIS, dans l'ordre ou le pipeline les engage : phase (ou skill) puis le
          modele qui la joue. Un champ absent n'est pas comble — on affiche ce que le run a dit. */}
      {ouvert && pipeline.length > 0 && (
        <ul className="activity-step-pipeline" data-testid="activity-step-pipeline">
          {pipeline.map((choix, index) => (
            <LignePipeline
              key={`${choix.phase ?? ''}-${choix.model ?? ''}-${index}`}
              choix={choix}
            />
          ))}
        </ul>
      )}
      {ouvert && detail && (
        <pre
          className={`activity-step-detail${detail.ok ? '' : ' failed'}`}
          data-testid="activity-step-detail"
        >
          {detail.text}
        </pre>
      )}
    </li>
  )
}

/** Sortie texte d'un sous-agent : repliée par défaut (160px), dépliable sur demande. */
/**
 * `.subagent-text` plafonne a 160px pour une ligne de 16.5px (11px x 1.5), soit ~9 lignes visibles.
 * On ESTIME le nombre de lignes rendues plutot que de le MESURER (scrollHeight via une ref + effet) :
 * la mesure ne rend rien sous jsdom/happy-dom (pas de layout, scrollHeight = 0), donc intestable, la
 * ou le seuil est une fonction pure verifiable. Largeur du panneau approchee a 100 caracteres par
 * ligne : surestimer masquerait le bouton sur un texte qui deborde (le bloc reste scrollable, degat
 * mineur), sous-estimer ramenerait le bouton sans effet qu'on corrige ici.
 */
const LIGNES_VISIBLES = 9
const CHARS_PAR_LIGNE = 100

function sortieDebordante(text: string): boolean {
  let lignes = 0
  for (const brute of text.split('\n')) {
    lignes += Math.max(1, Math.ceil(brute.length / CHARS_PAR_LIGNE))
    if (lignes > LIGNES_VISIBLES) return true
  }
  return false
}

export function SubAgentText({ text }: { text: string }): React.JSX.Element {
  const { t } = useTextesChatFil()
  const [ouvert, setOuvert] = useState(false)
  // Pas de bouton quand tout tient deja : promettre un depliage sans effet visible se lit comme casse.
  const depliable = sortieDebordante(text)
  return (
    <div className={`subagent-text-wrap${ouvert ? ' open' : ''}`}>
      <div className={`subagent-text c-dim${ouvert ? ' open' : ''}`}>{text}</div>
      {depliable && (
        <button
          type="button"
          className="subagent-text-toggle"
          onClick={() => setOuvert(!ouvert)}
          aria-expanded={ouvert}
          aria-label={ouvert ? t('sortie.replier') : t('sortie.deplier')}
          title={ouvert ? t('sortie.replier') : t('sortie.deplier')}
        >
          <Glyphe>{ouvert ? '▾' : '▸'}</Glyphe>
        </button>
      )}
    </div>
  )
}

/**
 * CE QUI A ETE ENVOYE au modele, replie par defaut.
 *
 * UN SEUL balisage pour DEUX endroits : le fil des sous-agents (ci-dessous) et la ligne de phase du
 * bloc orchestration, qui montre desormais le meme prompt (demande du 2026-09-03). Le dupliquer
 * ferait deriver les deux affichages du meme fait.
 */
function EnveloppeDePrompt({
  prompt,
  testid
}: {
  prompt: NonNullable<OrchStep['prompt']>
  testid?: string
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  return (
    <details className="prompt-envelope" data-testid={testid}>
      <summary>{t('prompt.voir')}</summary>
      <div className="prompt-envelope-meta">
        <span>{prompt.provider}</span>
        {prompt.model && <span>{prompt.model}</span>}
        <span>{prompt.transport}</span>
      </div>
      <p className="prompt-envelope-limit">{prompt.limitation}</p>
      <strong>{t('prompt.systeme')}</strong>
      <div className="prompt-envelope-system" data-testid="prompt-system-md">
        <BrainMarkdown source={prompt.system || t('prompt.aucunSysteme')} />
      </div>
      <strong>{t('prompt.messages')}</strong>
      {prompt.messages.map((message, messageIndex) => (
        <section key={`${message.role}-${messageIndex}`}>
          <small>{message.role}</small>
          <pre>{message.content}</pre>
        </section>
      ))}
      <strong>{t('prompt.options')}</strong>
      <HumanJson value={prompt.options} />
    </details>
  )
}

/** Rendu d'UN step de sous-agent (prompt, raisonnement, echec, texte, preuves). */
export function SubAgentStep({ step: s }: { step: OrchStep }): React.JSX.Element {
  // Le détail et l'erreur d'une étape restent tels qu'ils arrivent : c'est le texte du modèle ou du
  // contrôle, que d'autres parties du code relisent.
  const { t } = useTextesChatFil()
  const meta = STEP_META[s.step] ?? { icon: '•', label: s.step }
  // UN SOUS-AGENT COUPÉ PAR LE BOUTON STOP EST « ANNULÉ », PAS « EN ÉCHEC ». Le run
  // l'écrit `failed` — l'étape ne s'est pas terminée — mais son erreur porte le motif du Stop. Sa
  // pastille rouge « échec » se lisait comme une panne ; le texte de l'arrêt reste affiché dessous.
  const annule = s.status === 'failed' && estArretParStop(s.error)
  const echec = s.status === 'failed' && !annule
  return (
    <div className={`subagent-step${echec ? ' failed' : annule ? ' cancelled' : ''}`}>
      <div className="row gap2" style={{ fontSize: 'calc(11px * var(--taille-texte, 1))' }}>
        <span>
          <Glyphe>{meta.icon}</Glyphe>
        </span>
        <span className="c-dim" style={{ fontWeight: 600 }}>
          {meta.label}
        </span>
        {s.model ? (
          <span className="mono c-accent">{s.model}</span>
        ) : (
          s.provider && <span className="mono c-accent">{s.provider}</span>
        )}
        {echec && <span className="subagent-failed-pill">{t('sousAgent.echec')}</span>}
        {annule && (
          <span className="subagent-failed-pill is-cancelled">{t('sousAgent.annule')}</span>
        )}
        {s.detail && <span className="c-faint">{s.detail}</span>}
        {typeof s.costUsd === 'number' ? (
          <span className="c-faint tnum" style={{ marginLeft: 'auto' }}>
            {s.costUsd.toFixed(4)} $
          </span>
        ) : (
          // Provider muet sur le coût : on montre le VOLUME plutôt que rien. Un tour à 795k tokens
          // sans aucune indication de poids se lit comme un tour anodin.
          typeof s.tokens === 'number' &&
          s.tokens > 0 && (
            <span
              className="c-faint tnum"
              style={{ marginLeft: 'auto' }}
              title={t('sousAgent.coutNonChiffre')}
            >
              {formatTokens(s.tokens)}
            </span>
          )
        )}
      </div>
      {s.status === 'failed' && s.error && (
        <div className={`subagent-error${annule ? ' is-cancelled' : ''}`}>{s.error}</div>
      )}
      {s.thinking && (
        <details className="subagent-thinking">
          <summary>{t('sousAgent.raisonnement')}</summary>
          <pre>{s.thinking}</pre>
        </details>
      )}
      {s.text && <SubAgentText text={s.text} />}
      {s.prompt && <EnveloppeDePrompt prompt={s.prompt} />}
      {s.evidence && s.evidence.length > 0 && <EvidenceList items={s.evidence} />}
    </div>
  )
}

/** Fil des sous-agents (exec/juge/gate) — réutilisé en direct et dans le détail d'un run.
 *  Les membres d'un même fan-out (≥2 modèles d'une phase) sont rendus CÔTE À CÔTE pour comparaison. */
export function StepThread({ steps }: { steps: OrchStep[] }): React.JSX.Element {
  const { t } = useTextesChatFil()
  const groups = groupSubagentSteps(steps)
  const perModel = costByModel(steps)
  return (
    <div className="col" style={{ gap: 'var(--s2)' }}>
      {perModel.length >= 2 && (
        <div className="run-cost-recap" data-testid="run-cost-recap">
          <span className="c-faint">{t('cout.parModele')}</span>
          {perModel.map((m) => (
            <span key={m.model} className="run-cost-chip">
              <span className="mono">{m.model}</span>
              {/* Montant affiché SEULEMENT s'il couvre quelque chose : sinon « 0.0000 $ » se lit
                  « gratuit » alors que le provider n'a rien chiffré (mesuré : 532M de tokens codex
                  comptés à zéro). Le volume non chiffré prend alors la place du montant. */}
              {m.costUsd > 0 && <b className="tnum">{m.costUsd.toFixed(4)} $</b>}
              {m.unpricedCalls > 0 && (
                <b className="tnum run-cost-uncosted" data-testid="cost-uncosted">
                  {t(m.unpricedCalls > 1 ? 'cout.nonChiffres' : 'cout.nonChiffre', {
                    volume: formatTokens(m.unpricedTokens)
                  })}
                </b>
              )}
              <i className="c-faint">×{m.count}</i>
            </span>
          ))}
        </div>
      )}
      {groups.map((g, i) =>
        g.kind === 'fanout' ? (
          <div key={i} className="fanout-grid" data-count={g.steps.length}>
            {g.steps.map((s, j) => (
              <SubAgentStep key={j} step={s} />
            ))}
          </div>
        ) : (
          <SubAgentStep key={i} step={g.step} />
        )
      )}
    </div>
  )
}

/** Les traces enregistrées peuvent fournir un seul chemin ou une liste de chemins. */
function cheminsModifies(preuve: EvidencePart): string | undefined {
  if (preuve.path) return preuve.path
  if (!('paths' in preuve) || !Array.isArray(preuve.paths)) return
  if (!preuve.paths.every((chemin) => typeof chemin === 'string')) return
  return preuve.paths.join(', ')
}

/** Preuves d'exécution rendues LISIBLEMENT inline : diff pour un file_change, stdout+exit pour une
 *  commande. Remplace le dump JSON générique — c'est ce qui rend le travail « visible » dans le Chat. */
function EvidenceList({ items }: { items: EvidencePart[] }): React.JSX.Element {
  const { t } = useTextesChatFil()
  return (
    <div className="evidence-list">
      {items.map((e, i) => (
        <details key={i} className={`evidence-item${e.ok ? '' : ' failed'}`} open={!e.ok}>
          <summary>
            <span className={`status-dot ${e.ok ? 'st-ok' : 'st-err'}`} />
            {e.type === 'file_change' ? (
              <span className="mono">
                <Glyphe>📝</Glyphe> {cheminsModifies(e) || t('preuve.fichierModifie')}
              </span>
            ) : (
              <>
                <span className="mono">{e.command ? `$ ${e.command}` : e.type}</span>
                {(() => {
                  // « exit 1 » ne dit rien a un humain : on met devant ce que le code SIGNIFIE, et
                  // le decompte des tests quand la sortie le porte. Le code reste affiche en cas
                  // d'echec — c'est la preuve verifiable, elle ne se cache pas derriere une phrase.
                  const libelle = libelleSortieCommande({ exitCode: e.exitCode, stdout: e.stdout })
                  if (!libelle) return null
                  return (
                    <span
                      className={`evidence-exit ${libelle.ok ? 'st-ok' : 'st-err'}`}
                      title={t('preuve.codeDeSortie', { code: String(e.exitCode) })}
                    >
                      {libelle.texte}
                    </span>
                  )
                })()}
              </>
            )}
          </summary>
          {e.diff && (
            <pre className="evidence-diff">
              {e.diff.split('\n').map((line, li) => (
                <span
                  key={li}
                  className={
                    line.startsWith('+')
                      ? 'diff-add'
                      : line.startsWith('-')
                        ? 'diff-del'
                        : undefined
                  }
                >
                  {line + '\n'}
                </span>
              ))}
            </pre>
          )}
          {e.stdout && <pre className="evidence-stdout">{e.stdout}</pre>}
          {!e.diff && !e.stdout && <pre className="evidence-stdout c-faint">{e.summary}</pre>}
        </details>
      ))}
    </div>
  )
}

export function AssistantActivityGroup({
  actions,
  onOpenLiveAction,
  onResume,
  conversationId,
  filOccupe = false
}: {
  actions: ChatActionPart[]
  /** Ouvre Workflows : `live` = carte du run en cours, `history` = activité passée. */
  onOpenLiveAction?: (mode: 'live' | 'history', runId?: string) => void
  /**
   * Relance la tâche interrompue (reprise sur l'acquis persisté), sans la retaper.
   * Peut renvoyer une promesse : le bouton l'ATTEND (état de chargement) et affiche
   * l'échec au lieu de le laisser disparaître dans le vide.
   */
  onResume?: (task: string) => void | Promise<{ ok?: boolean; error?: string } | void>
  /** Le fil, pour proposer l'historique local quand son dossier n'en a pas. */
  conversationId?: string | null
  /** Le fil travaille encore : un agent lancé maintenant partirait d'un état à moitié écrit. */
  filOccupe?: boolean
}): React.JSX.Element {
  // État LOCAL au bouton : le clic n'a sinon aucun retour visible tant que le tour persisté
  // n'est pas revenu du main, et un second clic relançait la même tâche en double.
  const { t } = useTextesChatFil()
  const [resumePending, setResumePending] = useState(false)
  const [resumeError, setResumeError] = useState<string | null>(null)
  /*
   * POURQUOI DEPLIE SUR PLACE. La pastille est bornee a une ligne : elle tronque et ne montre que le
   * premier motif. le second motif — la DoD non tenue, la seule chose qui dit ce qu'il
   * aurait fallu produire — n'etait visible NULLE PART, et le clic renvoyait vers Workflows, hors du
   * fil, pour une information qui tient en deux lignes. Le clic la deplie donc ICI ; l'acces au run
   * garde son propre bouton, rien n'est perdu.
   */
  const [whyOpen, setWhyOpen] = useState(false)
  /**
   * PLI DES ETAGES. Le chevron de l'en-tete REPLIE la liste des etapes affichee sous le bloc — c'est
   * tout ce qu'il doit faire (demande du 2026-08-31 : « c'est juste censé me hide les lignes Run
   * d'en dessous »). L'ancien pli ouvrait un SECOND bloc de details sous le premier : ce doublon a
   * ete supprime, chaque etage porte deja son propre depliage.
   */
  const [pliManuel, setPliManuel] = useState<boolean | null>(null)
  /*
   * UNE ACTION QUI PORTE UN REFUS N'EST PAS « TERMINEE ».
   *
   * Vu par l'utilisateur le 2026-08-26 : « 1 action terminee · remember » ecrit AU-DESSUS de
   * l'erreur rouge. `action.ok === false` ne suffit pas — un depot Brain refuse est une commande qui
   * a parfaitement REUSSI a rendre un refus. Le resume, lui, le sait deja (`state: 'refused'`) ; il
   * etait simplement calcule plus bas et l'en-tete ne le lisait pas.
   *
   * Le mot « terminee » pose au-dessus d'un refus est ce qui rend un faux vert credible.
   */
  const resumeDesActions = groupOutcomeSummary(actions)
  const failed =
    actions.some((action) => action.ok === false) ||
    resumeDesActions?.state === 'refused' ||
    // `failed` couvre aussi le DEPOT qui echoue apres validation (Brain injoignable, jeton absent) :
    // la commande reussit a rendre un echec, donc `action.ok` reste vrai et l'en-tete affichait
    // « terminee » au-dessus d'un fait perdu (mesure du 2026-09-11 sur les traces causales).
    resumeDesActions?.state === 'failed'
  // « En cours » = sans résultat ET non interrompue. Une action interrompue (tour clos sans son
  // résultat) n'est PAS en cours : c'est ce qui laissait l'indicateur tourner indéfiniment.
  const runningCount = actions.filter(
    (action) => action.ok === undefined && !action.interrupted
  ).length
  const interruptedCount = actions.filter((action) => action.interrupted).length
  const completedCount = actions.filter((action) => action.ok === true).length
  const running = runningCount > 0
  const etatOrchestration = failed
    ? 'failed'
    : running
      ? 'running'
      : interruptedCount > 0
        ? 'interrupted'
        : 'done'
  // Le verdict qui « atterrit » sur le rond du run : appele avant toute sortie anticipee.
  const [atterrissage, effacerAtterrissage] = useAtterrissage(etatOrchestration)
  /*
   * SIGNE DE VIE de l'action encore en vol. Sans lui, le groupe se resume a « 1 action en cours »
   * et rien d'autre — c'est litteralement ce que l'utilisateur a rapporte le 2026-08-25 : « ca me
   * met une action en cours mais je le vois rien faire », devant un `verify` qui rejouait la suite
   * unitaire depuis dix minutes. On prend la DERNIERE action vivante qui en porte un : c'est celle
   * qui travaille encore, les precedentes ont deja rendu leur verdict.
   */
  const battement = [...actions]
    .reverse()
    .find((action) => action.ok === undefined && !action.interrupted && action.progress)?.progress
  // Avant le premier battement, la ligne d'etat du lancement dit QUOI tourne et OU.
  const ligneEtat = battement ?? ligneEtatLancement(actions)
  // La duree du battement n'arrive que toutes les 5 s : l'ecran l'avance seul chaque seconde, comme
  // le bloc Raisonnement (duree-vivante.ts). Pose AVANT le retour de la capsule
  // d'orchestration : un hook ne vit pas sous un `if`.
  const dureeVivante = useDureeVivante(
    battement ? decouperBattement(battement).duree : undefined,
    running
  )
  const plural = (n: number, word: string): string => `${n} ${word}${n > 1 ? 's' : ''}`
  // « n action(s) » s'écrit pareil dans les deux langues ; seul l'état se traduit.
  const terminees = (n: number): string =>
    t(n > 1 ? 'activite.terminees' : 'activite.terminee', { actions: plural(n, 'action') })
  const interrompues = (n: number): string =>
    t(n > 1 ? 'activite.interrompues' : 'activite.interrompue', { actions: plural(n, 'action') })
  const status = running
    ? completedCount > 0
      ? `${terminees(completedCount)} · ${t('activite.enCours', { actions: plural(runningCount, 'action') })}`
      : t('activite.enCours', { actions: plural(actions.length, 'action') })
    : failed
      ? resumeDesActions?.state === 'refused' && !actions.some((action) => action.ok === false)
        ? t('activite.sansEffet', { actions: plural(actions.length, 'action') })
        : t('activite.avecErreur', { actions: plural(actions.length, 'action') })
      : interruptedCount > 0
        ? completedCount > 0
          ? `${terminees(completedCount)} · ${interrompues(interruptedCount)}`
          : interrompues(interruptedCount)
        : terminees(actions.length)
  // Bloc NON dépliable : le détail (prompt envoyé au sous-agent, résultats, trace) vit dans
  // Workflows, pas au milieu du fil. Le bloc est donc un simple bouton qui y renvoie — vers la
  // carte du run si ça tourne, vers l'historique d'activité si c'est déjà terminé/interrompu.
  const tools = actions.map((action) => CMD_LABEL[action.name] ?? action.name).join(' · ')
  /**
   * Verdict d'une VERIFICATION, lisible sans quitter le fil. `verify` a tourne trois
   * fois et seul « 1 action terminee verify » s'affichait : l'exit code — la seule chose qui prouve —
   * restait invisible. On n'ouvre rien de plus (le detail vit toujours dans Workflows), on montre la
   * ligne qui porte le verdict. Un echec passe devant une reussite.
   */
  const outcome = resumeDesActions
  const why = outcome?.why ?? []
  /**
   * Ne PROMETTRE Workflows que s'il y a un run a y voir. Constate en usage reel : sur
   * « edit_file · verify », le clic ne faisait RIEN — ces commandes locales ne creent aucun run, donc
   * le scroll visait une carte inexistante. Un bouton qui promet ce qu'il ne peut pas tenir laisse
   * l'utilisateur sans savoir si c'est casse ou si c'est lui ; on montre donc le detail SUR PLACE.
   */
  const runConsultable = hasConsultableRun(actions)
  /**
   * PLIE PAR DEFAUT QUAND C'EST TERMINE (demande du 2026-09-01 : « les blocs actions terminé doivent
   * tous être pliés à l'origine et c'est le user qui les déplie si besoin »). Un groupe encore en
   * vol, en erreur ou interrompu garde ses etapes visibles : c'est la seule chose a regarder. Le
   * choix EXPLICITE de l'utilisateur (`pliManuel`) prime toujours sur ce defaut.
   */
  const termine = !running && !failed && interruptedCount === 0
  const etapesOuvertes = pliManuel ?? !termine
  const basculerEtapes = (): void => setPliManuel(!etapesOuvertes)
  // Action INTERROMPUE -> on REPREND (acquis persisté) ; ÉCHOUÉE -> on RELANCE (re-run). Les deux
  // passent par le même canal `onResume`, seul le mot change. Sans la branche échec, une action en
  // erreur n'offrait AUCUN levier -> « erreur » sans quoi faire (frustration, conv veille 2026-08-14).
  const retryable = onResume
    ? interruptedCount > 0
      ? { task: interruptedTask(actions), verb: 'Reprendre' as const }
      : failed
        ? { task: failedTask(actions), verb: 'Relancer' as const }
        : undefined
    : undefined
  const resumable = retryable?.task
  const retryVerb = retryable?.verb ?? 'Reprendre'
  // Le verbe choisit la phrase entière, dans la langue de l'interface.
  const estRelance = retryVerb === 'Relancer'
  // Les deux boutons arretent le clic : dans la capsule d'orchestration, ils vivent DANS l'en-tete
  // depliable, et un clic sur ↗ ou Relancer ne doit pas plier/deplier le bloc au passage.
  const boutonRun = runConsultable ? (
    <button
      type="button"
      className="activity-open-run"
      data-testid="activity-open-run"
      title={t('activite.voirTrace')}
      // Annule le depliage DES LA CAPTURE : un moteur qui deplie le <details> pendant la remontee
      // du clic (avant le gestionnaire de React, pose a la racine) ne le ferait plus.
      onClickCapture={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation()
        onOpenLiveAction?.(running ? 'live' : 'history', failedActionRunId(actions))
      }}
    >
      <Glyphe>↗</Glyphe>
    </button>
  ) : null
  const historique = useHistoriqueLocal({
    refuse: porteUnRefusFauteDHistorique(actions),
    tache: failedTask(actions),
    conversationId,
    filOccupe,
    lancer: onResume
  })
  const boutonReprise = historique.remplaceRelancer ? (
    historique.bouton
  ) : resumable ? (
    <button
      type="button"
      className={`activity-resume${resumeError ? ' failed' : ''}`}
      data-testid="activity-resume"
      disabled={resumePending}
      aria-busy={resumePending}
      {...(resumeError ? { 'data-resume-error': resumeError } : {})}
      title={
        resumePending
          ? t(estRelance ? 'reprise.relanceEnCours' : 'reprise.repriseEnCours', {
              tache: resumable
            })
          : resumeError
            ? t(estRelance ? 'reprise.relanceEchouee' : 'reprise.repriseEchouee', {
                erreur: resumeError
              })
            : t(estRelance ? 'reprise.relancer' : 'reprise.reprendre', { tache: resumable })
      }
      onClickCapture={(event) => event.preventDefault()}
      onClick={async (event) => {
        event.stopPropagation()
        if (resumePending) return
        setResumePending(true)
        setResumeError(null)
        try {
          const outcome = await onResume?.(resumable)
          if (outcome && outcome.ok === false) {
            setResumeError(outcome.error || t('reprise.refusee'))
          }
        } catch (error) {
          setResumeError(error instanceof Error ? error.message : String(error))
        } finally {
          setResumePending(false)
        }
      }}
    >
      <Glyphe>
        {resumePending
          ? t(estRelance ? 'reprise.boutonRelance' : 'reprise.boutonReprise')
          : resumeError
            ? t('reprise.boutonReessayer')
            : t(estRelance ? 'reprise.boutonRelancer' : 'reprise.boutonReprendre')}
      </Glyphe>
    </button>
  ) : null
  /*
   * CAPSULE D'ORCHESTRATION (2026-10-10 — /draft sur maquettes, choix « Capsule » puis
   * « Go sur la capsule 2 · Phase dans la capsule »). SYMPTOME : « j'arrive pas a me rendre compte
   * de comment voir le detail » — le prompt envoye vivait a DEUX clics (pastille de la tache, puis
   * le ▶ de chaque phase) et l'en-tete ne disait que « 1 action en cours · Orchestration ».
   *
   * Un groupe fait UNIQUEMENT d'orchestrations devient donc le meme bloc que « Actions » (classes
   * `thinking-block` / `thinking-capsule` : rond degrade, pastille de duree, chevron, signe de vie a
   * droite, barre de temps dessous), avec la PHASE en cours ecrite dans la capsule et un corps qui
   * montre directement le prompt envoye a chaque phase. « 1 action en cours » quitte l'ecran : l'etat
   * se lit au reflet (vivant / eteint) et a la couleur du segment ; la phrase reste en infobulle.
   * Un groupe MIXTE (orchestration + verify…) garde la barre d'actions ci-dessous.
   *
   * CADRE « GRAND, DEUX LIGNES » (2026-10-12 : « ce bloc orchestration doit etre comme
   * celui de Actions », apres qu'un fil a redessine Actions). La capsule prend le cadre de
   * BlocRepliable (ThinkingBlock.tsx) : le rond de verre a gauche — l'icone de l'orchestration,
   * TEINTEE par le verdict comme le rond de compte —, « Orchestration · phase » et la duree en
   * premiere ligne, dessous la legende des phases et le signe de vie ou le verdict en capsule de
   * verre, puis ↗, Relancer et le chevron DANS le cadre. Le rond et la legende remplacent la barre
   * de temps, comme dans Actions.
   */
  if (actions.length > 0 && actions.every((action) => action.name === 'orchestrate')) {
    const pipeline = actions.flatMap((action) => action.pipeline ?? [])
    const derniere = pipeline[pipeline.length - 1]
    const phaseCourante = derniere?.phase ?? derniere?.role
    const decoupe = battement ? decouperBattement(battement, phaseCourante) : undefined
    // PLIEE par defaut, en cours comme finie, echec compris : « replié par défaut : le fil reste
    // lisible » (ChatView.parts.pourquoi.test.tsx). Un echec se lit deja sans clic — segment rouge
    // et issue en rouge a droite de la capsule ; son pourquoi entier est a un clic.
    const capsuleOuverte = pliManuel ?? false
    const etatDeFin = failed ? 'ko' : interruptedCount > 0 ? 'interrompu' : 'ok'
    const segments: Array<'ok' | 'ko' | 'encours' | 'interrompu'> = pipeline.length
      ? pipeline.map((choix, index) =>
          // Une phase coupée par le bouton Stop n'a pas échoué : l'attente grise, pas le rouge.
          choix.annule
            ? 'interrompu'
            : choix.ok === false
              ? 'ko'
              : index < pipeline.length - 1
                ? 'ok'
                : running
                  ? 'encours'
                  : etatDeFin
        )
      : [running ? 'encours' : etatDeFin]
    // Le verdict de chaque phase, dans la langue du rond et de la legende (« interrompu » = attente).
    const etatsDesPhases: EtatArc[] = segments.map((etat) =>
      etat === 'interrompu' ? 'attente' : etat
    )
    // La legende ne nomme les phases qu'a partir de DEUX : une seule est deja ecrite en premiere
    // ligne (« Orchestration · scout »), la redire dessous ne ferait que doubler le mot.
    const phasesDeLegende =
      pipeline.length > 1
        ? pipeline.map((choix, index) => ({
            nom: choix.phase ?? choix.role ?? t('capsule.etape'),
            etat: etatsDesPhases[index]!
          }))
        : []
    const taches = actions
      .map((action) => (action.args as { task?: unknown } | undefined)?.task)
      .filter((task): task is string => typeof task === 'string' && task.trim().length > 0)
      .map((task) => task.trim())
    // Le resultat du run, SEULEMENT quand aucune phase n'a parle (tour relu apres redemarrage : les
    // phases ne sont pas conservees). Sinon il redisait la tache, deja dans le prompt, et le statut,
    // deja a droite de la capsule (capture du 2026-10-10). Un echec montre deja sa cause
    // dans le pourquoi : la repeter dessous la ferait lire deux fois.
    const resultats =
      why.length || pipeline.length
        ? []
        : actions
            .map((action) => localActionDetail(action))
            .filter((detail): detail is NonNullable<typeof detail> => Boolean(detail))
    const vie = running ? (decoupe?.fait ?? ligneEtat) : undefined
    return (
      <>
        <details
          className={`thinking-block thinking-block--deux-lignes cadre-anneau thinking-block--orchestration${running ? ' is-live' : ' is-done'}`}
          data-state={etatOrchestration}
          open={capsuleOuverte}
        >
          <summary
            data-testid="activity-group"
            aria-expanded={capsuleOuverte}
            onClick={(event) => {
              event.preventDefault()
              setPliManuel(!capsuleOuverte)
            }}
          >
            <RefletDuCadre actif={running} />
            <span className="anneau-tete">
              <RondDIcone
                etats={etatsDesPhases}
                atterrissage={atterrissage}
                onAtterri={effacerAtterrissage}
                testid="activity-rond"
              >
                {ICONE_ORCHESTRATION}
              </RondDIcone>
              <span className="anneau-col">
                <span className="anneau-l1" data-testid="activity-capsule" title={status}>
                  <span className="thinking-label">Orchestration</span>
                  {(running || phaseCourante) && (
                    <>
                      <span className="orch-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className="orch-phase">{phaseCourante ?? t('capsule.enCours')}</span>
                    </>
                  )}
                  {dureeVivante && (
                    <span className="thinking-duree" data-testid="activity-duree">
                      {dureeVivante}
                    </span>
                  )}
                </span>
                {(phasesDeLegende.length > 0 ||
                  vie ||
                  outcome ||
                  failed ||
                  interruptedCount > 0) && (
                  <span className="anneau-l2">
                    <LegendeDesOutils outils={phasesDeLegende} />
                    {/* Le signe de vie tant que ca tourne, sinon le verdict en capsule de verre,
                      comme la barre d'activite. */}
                    {vie ? (
                      <span className="thinking-status" data-testid="activity-progress" title={vie}>
                        {vie}
                      </span>
                    ) : outcome ? (
                      <VerdictDeVerre label={outcome.label} etat={outcome.state} />
                    ) : failed || interruptedCount > 0 ? (
                      // Sans resume chiffre, la phrase d'etat reste le seul verdict : « 1 action avec
                      // erreur », « 1 action interrompue ». Ne rien ecrire laisserait un echec muet.
                      <span
                        className="thinking-status orch-issue"
                        data-etat={failed ? 'failed' : 'interrompu'}
                        title={status}
                      >
                        {status}
                      </span>
                    ) : null}
                  </span>
                )}
              </span>
              {boutonRun}
              {boutonReprise}
              <span className="anneau-chevron" aria-hidden="true">
                <IconeGeste nom="deplier" taille={12} />
              </span>
            </span>
          </summary>
          {/* Rendu SEULEMENT ouvert : un prompt fait des milliers de caracteres, et rien de cache
            ne doit trainer dans le fil replie. */}
          {capsuleOuverte && (
            <div className="thinking-body orch-corps" data-testid="activity-steps">
              {pipeline.length > 0
                ? pipeline.map((choix, index) => (
                    <PhaseDeLaCapsule
                      key={`${choix.phase ?? ''}-${choix.model ?? ''}-${index}`}
                      choix={choix}
                      enCours={running && index === pipeline.length - 1}
                      plusieurs={pipeline.length > 1}
                    />
                  ))
                : resultats.length === 0 &&
                  taches.length > 0 && (
                    <section className="orch-section">
                      <div className="orch-titre">{t('capsule.travailDemande')}</div>
                      <pre className="orch-texte">{taches.join('\n\n')}</pre>
                    </section>
                  )}
              {resultats.map((detail, index) => (
                <section className="orch-section" key={`resultat-${index}`}>
                  <div className="orch-titre">{t('capsule.demandeEtResultat')}</div>
                  <pre
                    className={`orch-texte${detail.ok ? '' : ' failed'}`}
                    data-testid="activity-step-detail"
                  >
                    {detail.text}
                  </pre>
                </section>
              ))}
              {why.length > 0 && (
                <div className="activity-why" data-testid="activity-why">
                  {why.map((ligne, index) => (
                    <p key={index}>{ligne}</p>
                  ))}
                </div>
              )}
            </div>
          )}
        </details>
        {historique.compteRendu}
      </>
    )
  }
  /*
   * LE VERDICT DE CHAQUE ACTION (2026-10-12 — /draft, « Pleine largeur » + « couleur sur
   * l'exception », puis « Rond de verre ») : il colore la legende et la pastille au coin du rond. Un
   * groupe en echec ou sans effet dont aucune action ne porte `ok === false` (depot Brain refuse,
   * commande qui REUSSIT a rendre un echec) colore sa DERNIERE action terminee : sans cela l'en-tete
   * dirait « avec erreur » au-dessus d'un rond sans pastille — le faux vert que ce bloc refuse
   * depuis le 2026-08-26.
   */
  const etatsDesArcs: EtatArc[] = actions.map((action) =>
    action.ok === false
      ? 'ko'
      : action.interrupted
        ? 'attente'
        : action.ok === undefined
          ? 'encours'
          : 'ok'
  )
  if (failed && !etatsDesArcs.includes('ko')) {
    const derniere = etatsDesArcs.lastIndexOf('ok')
    if (derniere >= 0)
      etatsDesArcs[derniere] = resumeDesActions?.state === 'refused' ? 'attente' : 'ko'
  }
  const outilsDeLegende = actions.map((action, index) => ({
    nom: CMD_LABEL[action.name] ?? action.name,
    etat: etatsDesArcs[index]!
  }))
  // Le battement s'ecrit « <duree> · <fait> » : la duree va dans sa pastille, sur la ligne du titre,
  // comme dans les capsules Actions et Orchestration ; le fait reste sur la ligne de la legende.
  const decoupeDuBattement = battement ? decouperBattement(battement) : undefined
  const vie = decoupeDuBattement?.duree ? decoupeDuBattement.fait : ligneEtat
  const ouvert = why.length ? whyOpen : etapesOuvertes
  const etat = failed
    ? 'failed'
    : running
      ? 'running'
      : interruptedCount > 0
        ? 'interrupted'
        : 'done'
  return (
    <>
      {/* La barre est un CONTENEUR : « voir » et « reprendre » y cohabitent sans s'imbriquer
        (un bouton dans un bouton est invalide, et rendrait un clic « voir » ambigu). */}
      {/* Le cadre porte `data-state` : le verdict se lit dans la PASTILLE du rond et la legende, l'etat du
        groupe dans le cadre (reflet allume tant que ca tourne). Un echec prime sur toute action
        reussie du groupe. */}
      <div
        className={`activity-anneau cadre-anneau${running ? ' is-live' : ''}${failed ? ' failed' : ''}`}
        data-state={etat}
        data-testid="activity-anneau"
      >
        <RefletDuCadre actif={running} />
        {/* TOUTE LA LIGNE deplie, fleche comprise, comme le <summary> des autres blocs du fil :
            la fleche vivait A COTE du bouton et ne reagissait pas, alors que c'est la qu'on vise
            pour deplier. Le geste est donc pose sur la ligne ; le bouton reste la cible du clavier
            (Entree, Espace) et son clic remonte ici. ↗ et Relancer arretent leur clic avant. */}
        <div
          className="anneau-tete"
          // On transmet le run FAUTIF : sans lui, un clic sur « avec erreur » n'ouvrait que la
          // liste des runs de la conversation, laissant l'utilisateur chercher lequel regarder.
          onClick={() => {
            if (why.length) {
              setWhyOpen((estOuvert) => !estOuvert)
              return
            }
            if (actions.length) {
              basculerEtapes()
              return
            }
            if (!runConsultable) return
            onOpenLiveAction?.(running ? 'live' : 'history', failedActionRunId(actions))
          }}
        >
          <button
            type="button"
            className="activity-group-main"
            data-testid="activity-group"
            title={
              !runConsultable
                ? t('activite.actionLocale')
                : running
                  ? t('activite.ouvrirEnCours')
                  : t('activite.voirDetail')
            }
            aria-disabled={!runConsultable && !why.length && !actions.length}
            {...(why.length
              ? { 'aria-expanded': whyOpen }
              : actions.length
                ? { 'aria-expanded': etapesOuvertes }
                : {})}
          >
            <RondDuCompte etats={etatsDesArcs} testid="activity-compte" />
            <span className="anneau-col">
              <span className="anneau-l1">
                <span className="activity-group-title">{status}</span>
                {dureeVivante && (
                  <span className="thinking-duree" data-testid="activity-duree">
                    {dureeVivante}
                  </span>
                )}
              </span>
              <span className="anneau-l2 activity-group-tools" title={tools}>
                <LegendeDesOutils outils={outilsDeLegende} />
                {/* Une INFORMATION qui change toute seule : le signe de vie tant que ca tourne,
                    sinon le verdict chiffre (exit code, refus, controle final). */}
                {vie ? (
                  <span className="activity-progress" data-testid="activity-progress" title={vie}>
                    {vie}
                  </span>
                ) : (
                  outcome && <VerdictDeVerre label={outcome.label} etat={outcome.state} />
                )}
              </span>
            </span>
          </button>
          {/* Le clic principal deplie le pourquoi : l'ouverture du run garde donc son propre
              bouton, sinon deplier couterait l'acces a la trace complete. */}
          {boutonRun}
          {boutonReprise}
          {/* Le chevron DESSINE des capsules du fil (pas un glyphe) : droite replie, haut ouvert.
              Un groupe sans rien a deplier mais avec un run garde la fleche vers Workflows. */}
          {why.length || actions.length ? (
            <span
              className={`anneau-chevron activity-group-go${ouvert ? ' is-open' : ''}`}
              aria-hidden="true"
            >
              <IconeGeste nom="deplier" taille={12} />
            </span>
          ) : (
            runConsultable && (
              <span className="activity-group-go" aria-hidden="true">
                <Glyphe>↗</Glyphe>
              </span>
            )
          )}
        </div>
        {/* ETAGES (design converge) : une sous-ligne par action, reliees par un trait POINTILLE,
            chacune avec sa pastille de famille et, quand une regle s'applique, l'etiquette L4 qui
            NOMME la raison de l'enchainement. La ligne d'en-tete ne dit que « A · B » : elle perd
            l'ordre, le verdict de chaque etage et le lien entre eux. */}
        {actions.length > 0 && etapesOuvertes && (
          <ol className="activity-steps" data-testid="activity-steps">
            {actions.map((etape, index) => (
              <EtageActivite
                key={`${etape.name}-${index}`}
                etape={etape}
                lien={raisonDuLien(actions[index - 1], etape)}
              />
            ))}
          </ol>
        )}
      </div>
      {whyOpen && why.length > 0 && (
        <div className="activity-why" data-testid="activity-why">
          {why.map((ligne, index) => (
            <p key={index}>{ligne}</p>
          ))}
        </div>
      )}
      {historique.compteRendu}
    </>
  )
}
