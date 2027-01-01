import { Glyphe } from '../apparence/icones'
import { BrainMarkdown } from './BrainMarkdown'
import { HumanJson } from './HumanJson'
import { champsDeConnaissance } from './node-detail-fields'
import { brainScoreChannelLabel, nodeThemeIds, type GraphNode } from './graph-view-model'
import { Spinner } from './Spinner'
import { useState } from 'react'
import { useTextesKnowledge } from '../textes-ecrans/knowledge'

/**
 * Sous-composants de présentation de l'observatoire 3D (GraphView) : sections de
 * réglages et panneaux de détail. Purs (props only), extraits pour alléger GraphView.tsx.
 */

/**
 * LA MARQUE « PERSO » d'une note du Brain perso (2026-10-28 : « affiche le Brain perso
 * dans la vue Knowledge, à côté du Brain d'équipe, avec ses notes marquées perso »). Une seule
 * forme, posée partout où la vue liste ou ouvre une note perso.
 */
export function MarquePerso(): React.JSX.Element {
  const { t } = useTextesKnowledge()
  return (
    <em className="note-perso" data-testid="note-perso" title={t('graphe.notePerso.titre')}>
      {t('graphe.notePerso')}
    </em>
  )
}

export function SettingsSection({
  title,
  onReset,
  children
}: {
  title: string
  onReset?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const { t } = useTextesKnowledge()
  return (
    <section className="settings-section">
      <div className="settings-section__heading">
        <span>{title}</span>
        {onReset && <button onClick={onReset}>{t('panneau.reinitialiser')}</button>}
      </div>
      {children}
    </section>
  )
}

export function ToggleRow({
  label,
  checked,
  onChange
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
}): React.JSX.Element {
  return (
    <label className="toggle-row">
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <i aria-hidden="true" />
    </label>
  )
}

export function RangeRow({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  display: string
  onChange: (value: number) => void
}): React.JSX.Element {
  return (
    <label className="range-row">
      <span>
        {label} <strong>{display}</strong>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  )
}

/**
 * Champs du NŒUD lui-même, tels que le graphe les porte : identifiant, thèmes, scores de recherche,
 * relations déclarées, position dans l'arbre. Le tri de ce qui est réellement affichable — et la
 * raison pour laquelle il ne peut PAS être une simple liste de noms techniques — vit dans
 * `node-detail-fields.ts` (cause du gel total de la vue).
 */
const nodeDetailFields = (node: GraphNode): Record<string, unknown> => champsDeConnaissance(node)

export function NodePanel({
  node,
  file,
  fileErr,
  linkedNodes,
  onNavigate,
  degre,
  deuxiemeSaut,
  onRetry,
  onRetract,
  onSupersede,
  onClose,
  perso = false
}: {
  node: GraphNode
  file: { path: string; content: string } | null
  fileErr: string
  linkedNodes: Array<{ node: GraphNode; direction: 'incoming' | 'outgoing'; relation?: string }>
  onNavigate: (node: GraphNode) => void
  /** Combien de liens entrent et sortent — le poids reel du noeud dans le graphe. */
  degre?: { entrants: number; sortants: number }
  /** Noeuds atteints en DEUX liens, avec le relais par lequel on y arrive. */
  deuxiemeSaut?: Array<{ node: GraphNode; via: GraphNode }>
  onRetry?: () => void
  onRetract?: () => void
  onSupersede?: () => void
  /** Ferme le panneau de droite (désélectionne le nœud). */
  onClose?: () => void
  /** La note vient du Brain PERSO : elle porte la marque « perso ». */
  perso?: boolean
}): React.JSX.Element {
  const { t } = useTextesKnowledge()
  // Les liens d'une fiche fournie se comptent par dizaines et melangent toutes les relations :
  // sans ce filtre, retrouver « qui me cite » revenait a lire la liste entiere a l'oeil.
  const [relation, setRelation] = useState('')
  const relationsPresentes = [
    ...new Set(
      linkedNodes.map((lien) => lien.relation).filter((nom): nom is string => Boolean(nom))
    )
  ]
  const liensVisibles = relation
    ? linkedNodes.filter((lien) => lien.relation === relation)
    : linkedNodes
  return (
    <div className="node-panel">
      <nav className="node-links" aria-label={t('panneau.liens.aria')}>
        <div className="node-links__heading">
          <strong>{t('commun.liens')}</strong>
          <span>
            {liensVisibles.length === linkedNodes.length
              ? linkedNodes.length
              : `${liensVisibles.length}/${linkedNodes.length}`}
          </span>
          {degre && (
            <small className="node-links__degre">
              <Glyphe>↓</Glyphe>
              {degre.entrants} <Glyphe>↑</Glyphe>
              {degre.sortants}
            </small>
          )}
        </div>
        {relationsPresentes.length > 1 && (
          <select
            className="node-links__relation"
            aria-label={t('panneau.liens.filtre')}
            value={relation}
            onChange={(event) => setRelation(event.target.value)}
          >
            <option value="">{t('panneau.liens.toutes')}</option>
            {relationsPresentes.map((nom) => (
              <option key={nom} value={nom}>
                {nom}
              </option>
            ))}
          </select>
        )}

        {liensVisibles.length === 0 && <p>{t('panneau.liens.aucun')}</p>}
        {liensVisibles.map((linked) => (
          <button
            key={`${linked.direction}:${linked.node.id}`}
            type="button"
            onClick={() => onNavigate(linked.node)}
          >
            <span aria-hidden="true">
              <Glyphe>{linked.direction === 'outgoing' ? '→' : '←'}</Glyphe>
            </span>
            <strong>{linked.node.label}</strong>
            {linked.relation && <small>{linked.relation}</small>}
          </button>
        ))}
        {deuxiemeSaut && deuxiemeSaut.length > 0 && (
          <details className="node-links__saut" data-testid="node-second-hop">
            <summary>{t('panneau.deuxSauts', { n: deuxiemeSaut.length })}</summary>
            {deuxiemeSaut.map((saut) => (
              <button key={saut.node.id} type="button" onClick={() => onNavigate(saut.node)}>
                <span aria-hidden="true">
                  <Glyphe>⇢</Glyphe>
                </span>
                <strong>{saut.node.label}</strong>
                <small>via {saut.via.label}</small>
              </button>
            ))}
          </details>
        )}
      </nav>
      <article className="node-content">
        {onClose && (
          <button
            type="button"
            className="node-panel__close"
            aria-label={t('panneau.fermer.aria')}
            title={t('panneau.fermer')}
            onClick={onClose}
          >
            <Glyphe>×</Glyphe>
          </button>
        )}

        <span className="node-panel__theme">
          {perso && <MarquePerso />}
          {nodeThemeIds(node).join(' · ')}
        </span>
        <h2>{node.label}</h2>
        <div className="node-panel__path">
          <span>{node.file ?? t('panneau.aucunFichier')}</span>
          {node.file && (
            <button
              type="button"
              className="node-panel__copier"
              onClick={() => void navigator.clipboard?.writeText(String(node.file))}
            >
              {t('panneau.copierChemin')}
            </button>
          )}
        </div>

        {onRetract && (
          <div>
            <button type="button" className="node-panel__retry" onClick={onRetract}>
              {t('panneau.retirer')}
            </button>
            {onSupersede && (
              <button type="button" className="node-panel__retry" onClick={onSupersede}>
                {t('panneau.remplacer')}
              </button>
            )}
          </div>
        )}
        {fileErr && (
          <div className="node-panel__error" role="alert">
            <span>{fileErr}</span>
            {/* La fiche ET son voisinage passent par le même chargement : un seul réessai les couvre. */}
            {onRetry && (
              <button type="button" className="node-panel__retry" onClick={onRetry}>
                {t('commun.reessayer')}
              </button>
            )}
          </div>
        )}
        {!file && !fileErr && (
          <div className="node-panel__loading">
            <Spinner /> {t('panneau.chargement')}
          </div>
        )}
        {/* DÉTAIL DU NŒUD — l'information existait déjà dans le nœud, elle n'était simplement
            jamais rendue. Repliée par défaut : le contenu de la fiche reste la lecture première. */}
        <details className="node-panel__details" data-testid="node-panel-details">
          <summary>{t('panneau.detail')}</summary>
          <dl className="node-panel__meta">
            <dt>{t('panneau.detail.id')}</dt>
            <dd>{node.id}</dd>
            <dt>{t('commun.themes')}</dt>
            <dd>{nodeThemeIds(node).join(' · ') || '—'}</dd>
            <dt>{t('panneau.detail.scores')}</dt>
            <dd>{brainScoreChannelLabel(node)}</dd>
            <dt>{t('panneau.detail.relations')}</dt>
            <dd>{node.relations?.length ?? 0}</dd>
          </dl>
          {node.relations && node.relations.length > 0 && (
            <ul className="node-panel__relations">
              {node.relations.map((relation, index) => (
                <li key={`${relation.type}:${relation.target}:${index}`}>
                  <em>{relation.type}</em>
                  <span>{relation.target}</span>
                </li>
              ))}
            </ul>
          )}
          <HumanJson className="node-panel__json" value={nodeDetailFields(node)} />
        </details>
        {file &&
          (/\.md$/i.test(file.path) ? (
            <BrainMarkdown source={file.content} />
          ) : (
            <HumanJson value={file.content} />
          ))}
      </article>
    </div>
  )
}

export function ThemeNodesPanel({
  nodes,
  onNavigate,
  perso = false
}: {
  nodes: GraphNode[]
  onNavigate: (node: GraphNode) => void
  /** Les notes viennent du Brain PERSO : chacune porte la marque « perso ». */
  perso?: boolean
}): React.JSX.Element {
  const { t } = useTextesKnowledge()
  return (
    <div className="theme-nodes-panel">
      <div className="theme-nodes-panel__heading">
        <span>{t('panneau.theme.titre')}</span>
        <strong>{nodes.length}</strong>
      </div>
      <nav className="node-links" aria-label={t('panneau.theme.aria')}>
        {nodes.length === 0 && <p>{t('panneau.theme.vide')}</p>}
        {nodes.map((themeNode) => (
          <button key={themeNode.id} type="button" onClick={() => onNavigate(themeNode)}>
            <span aria-hidden="true">
              <Glyphe>✦</Glyphe>
            </span>
            <strong>{themeNode.label}</strong>
            {perso && <MarquePerso />}
          </button>
        ))}
      </nav>
    </div>
  )
}
