import { memo, useMemo, useState } from 'react'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import { TAILLE_RECENT } from './conversation-groups'
import type { ConversationSearchHit } from './conversation-search'
import type { Conv } from './chat-view-types'
import { Spinner } from './Spinner'
import {
  sectionsDuVolet,
  type CibleVolet,
  type IndexVolet,
  type SectionVolet
} from './volet-conversations'
import './VoletConversations.css'

export type Volet = {
  index: IndexVolet
  ouvert: boolean
  choisirDossier: (chemin: string) => void
  rendreLigne: (
    c: Conv,
    snippet: string | undefined,
    depth: number,
    lot?: string,
    projet?: string
  ) => React.JSX.Element
}

function initiales(nom: string): string {
  const mots = nom
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  return (mots.length > 1 ? mots[0][0] + mots[1][0] : nom.slice(0, 2)).toUpperCase()
}

export function RailDesConversations({
  index,
  cible,
  choisir,
  nouveau
}: {
  index: IndexVolet
  cible: CibleVolet | null
  choisir: (cible: CibleVolet, bouton: HTMLButtonElement) => void
  nouveau: () => void
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const bouton = (
    vue: CibleVolet,
    libelle: string,
    icone: React.ReactNode,
    nombre = 0
  ): React.JSX.Element => {
    const projet = typeof vue === 'object'
    const ouvert = projet
      ? cible && typeof cible === 'object' && cible.key === vue.key
      : cible === vue
    const titre = projet && vue.kind === 'dossier' ? vue.key : libelle
    const nom = nombre ? `${projet ? titre + ' · ' : ''}${t('volet.traiter')} (${nombre})` : titre
    return (
      <button
        type="button"
        key={projet ? 'projet-' + vue.key : vue}
        className="volet-raccourci"
        data-testid={projet ? undefined : 'volet-' + vue}
        data-projet={projet ? vue.key : undefined}
        aria-controls="volet-conversations"
        aria-expanded={!!ouvert}
        aria-label={nom}
        title={nom}
        onClick={(event) => choisir(vue, event.currentTarget)}
      >
        <span className="volet-monogramme" aria-hidden="true">
          {icone}
          {nombre > 0 && <b className="volet-pastille tnum">{nombre}</b>}
        </span>
        <span className="volet-nom">{libelle}</span>
      </button>
    )
  }
  return (
    <nav className="volet-rail" aria-label={t('volet.projets')}>
      {bouton(
        'tous',
        t('volet.traiter'),
        <svg viewBox="0 0 24 24">
          <path d="M5 10a7 7 0 0 1 14 0v3l2 4H3l2-4zM10 20a2.5 2.5 0 0 0 4 0" />
        </svg>,
        index.aTraiter
      )}
      <div className="volet-projets scroll-y">
        {index.projets.map((projet) =>
          bouton(projet, projet.label, initiales(projet.label), projet.aTraiter)
        )}
      </div>
      {bouton(
        'classement',
        t('volet.classement'),
        <svg viewBox="0 0 24 24">
          <path d="M3 19V5h7l2 3h9v11zM3 11h18" />
        </svg>
      )}
      <button
        type="button"
        className="volet-en-cours tnum"
        data-testid="volet-en-cours"
        aria-controls="volet-conversations"
        aria-expanded={cible === 'en-cours'}
        aria-label={`${t('etat.enCours')} (${index.enCours})`}
        title={`${t('etat.enCours')} (${index.enCours})`}
        onClick={(event) => choisir('en-cours', event.currentTarget)}
      >
        {index.enCours > 0 ? (
          <Spinner size={14} label={t('etat.enCours')} />
        ) : (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 6v6l4 2" />
          </svg>
        )}
        {index.enCours}
      </button>
      <button
        className="volet-nouveau"
        type="button"
        aria-label={t('liste.nouveau')}
        title={t('liste.nouveau.titre')}
        onClick={nouveau}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4v16M4 12h16" />
        </svg>
      </button>
    </nav>
  )
}

const SectionDuVolet = memo(function SectionDuVolet({
  section,
  titre,
  fils,
  replie,
  projet,
  rendreLigne
}: {
  section: SectionVolet
  titre: string
  fils: ReturnType<typeof sectionsDuVolet>[SectionVolet]
  replie: boolean
  projet: boolean
  rendreLigne: Volet['rendreLigne']
}): React.JSX.Element | null {
  const { t } = useTextesChatFil()
  const [ouvert, ouvrir] = useState(!replie)
  const [nombre, montrer] = useState(TAILLE_RECENT)
  if (!fils.length) return null
  return (
    <section className={`volet-section volet-section-${section}`}>
      <button
        className="volet-rubrique"
        type="button"
        aria-expanded={ouvert}
        onClick={() => ouvrir(!ouvert)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="m6 3 5 5-5 5" />
        </svg>
        {titre}
        <b className="tnum">{fils.length}</b>
      </button>
      {ouvert &&
        fils
          .slice(0, nombre)
          .map(({ conversation, snippet, projet: groupe }) =>
            rendreLigne(conversation, snippet, 0, undefined, projet ? '' : groupe.label)
          )}
      {ouvert && nombre < fils.length && (
        <button
          type="button"
          className="volet-rubrique volet-suite"
          onClick={() => montrer(nombre + TAILLE_RECENT)}
        >
          {t('volet.anciens')} <b className="tnum">{fils.length - nombre}</b>
        </button>
      )}
    </section>
  )
})

export function FilsDuVolet({
  volet,
  cible,
  recherche
}: {
  volet: Volet
  cible: CibleVolet
  recherche: ConversationSearchHit<Conv>[] | null
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const { index, rendreLigne } = volet
  const sections = useMemo(
    () => sectionsDuVolet(index, cible, recherche),
    [index, cible, recherche]
  )
  const vide = !sections.traiter.length && !sections.actif.length && !sections.termine.length
  const rubriques = [
    ['traiter', t('volet.traiter')],
    ['actif', t('etat.enCours')],
    ['termine', t('volet.termine')]
  ] as const
  return (
    <div className="conv-list volet-liste scroll-y">
      {vide && (
        <div className="conv-search-empty">
          {recherche
            ? t('liste.aucunResultat')
            : cible === 'en-cours'
              ? t('volet.aucun')
              : t('liste.vide')}
        </div>
      )}
      {rubriques.map(([section, titre]) => (
        <SectionDuVolet
          key={section}
          section={section}
          titre={titre}
          fils={sections[section]}
          projet={typeof cible === 'object'}
          replie={section === 'termine' && cible === 'tous' && !recherche}
          rendreLigne={rendreLigne}
        />
      ))}
    </div>
  )
}
