import { Fragment, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Glyphe } from '../apparence/icones'
import { useLangue } from '../langue'
import type { Conv } from './chat-view-types'
import type { FilsDesCollegues } from '../../../shared/fils-partages'
import {
  LigneConversation,
  rangerSousLeurChef,
  TeteDeGroupe,
  texteFil,
  type ActionsLigneConversation
} from './chat-view-outils'
import { ouvrirChezLeCollegue, type SelectionCollegue } from './chat-collegue-choisi'
import { replierPourRecherche } from './conversation-search'
import { useJourCourant } from './heure-de-la-liste'
import type { VueDesFils } from './vue-des-fils'
import {
  dateDuFil,
  groupesDuCollegue,
  liensDuCollegue,
  lignesDuCollegue,
  lotsDesChefs,
  signeDuChef,
  vueChezLeCollegue
} from './lots-chez-le-collegue'
import { codeDuSigne } from './signe-super-conv'

type Collegue = FilsDesCollegues['collegues'][number]

type MenuOuvert = { conv: Conv; top: number; left: number } | null

/**
 * LE MENU ⋮ D'UN FIL DE COLLÈGUE (2026-12-11 : « le menu Actions à droite de chaque conv aussi »).
 * Le même bouton et la même boîte que mon menu (`MenuConversation`, mêmes classes), mais pas ses
 * gestes : renommer, ranger, archiver, signaler ou supprimer partent sur le fil de MON poste qui
 * porte le même identifiant. Il n'offre que ce qui vaut pour le fil d'un autre ; son infobulle dit
 * où se font les autres. « Importer chez moi » copie son fil dans MA liste pour que je le continue.
 */
function MenuDUnFilDeCollegue({
  menu,
  nom,
  onFermer,
  onOuvrir,
  onImporter
}: {
  menu: NonNullable<MenuOuvert>
  nom: string
  onFermer: () => void
  onOuvrir: (conversationId: string) => void
  /** Absent : l'écran n'a pas le geste (rendu sans liste à moi), l'entrée ne s'offre pas. */
  onImporter?: (conversationId: string) => void
}): React.JSX.Element {
  const id = menu.conv.id
  return createPortal(
    <>
      <div className="conv-menu-backdrop" onClick={onFermer} />
      <div
        className="conv-menu-pop"
        role="menu"
        data-testid="conv-menu-collegue"
        title={texteFil('collegues.menu.titre', { nom })}
        style={{ top: menu.top, left: menu.left }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onFermer()
        }}
      >
        <button
          role="menuitem"
          data-testid="conv-menu-collegue-ouvrir"
          onClick={() => {
            onFermer()
            onOuvrir(id)
          }}
        >
          <span className="conv-menu-ic" aria-hidden="true">
            <Glyphe>↗</Glyphe>
          </span>
          {texteFil('collegues.menu.ouvrir')}
        </button>
        {onImporter && (
          <button
            role="menuitem"
            data-testid="conv-menu-collegue-importer"
            title={texteFil('collegues.menu.importer.titre', { nom })}
            onClick={() => {
              onFermer()
              onImporter(id)
            }}
          >
            <span className="conv-menu-ic" aria-hidden="true">
              ⤓
            </span>
            {texteFil('collegues.menu.importer')}
          </button>
        )}
        <button
          role="menuitem"
          data-testid="conv-menu-collegue-copier"
          onClick={() => {
            onFermer()
            void navigator.clipboard?.writeText(id).catch(() => undefined)
          }}
        >
          <span className="conv-menu-ic" aria-hidden="true">
            <Glyphe>⧉</Glyphe>
          </span>
          {texteFil('collegues.menu.copier')}
        </button>
      </div>
    </>,
    document.body
  )
}

/**
 * LA LISTE DES FILS D'UN COLLÈGUE, CELLE DE MES FILS (2026-12-11 : « tout le reste que t'as oublié
 * en oubliant de regarder l'existant »). Elle avait ses propres lignes, sans perle d'état, et ses
 * fils à plat. Elle prend maintenant mes pièces : les groupes de ma liste (par projet ou par
 * jour, repliables, avec leur compte), l'en-tête de groupe (`TeteDeGroupe`) et la ligne de mes fils
 * (`LigneConversation`), en lecture : ses identifiants désignent aussi MES fils, ni glisser ni menu ⋮
 * ne s'y offrent. Un clic ouvre son fil dans la colonne principale (`FilDUnCollegue.tsx`).
 */
export function ListeDUnCollegue({
  collegue,
  convQuery,
  vue,
  selection,
  importerChezMoi
}: {
  collegue: Collegue
  convQuery: string
  vue: VueDesFils
  selection: SelectionCollegue | null
  /** « Importer chez moi » (menu ⋮) : son fil copié dans MA liste, puis ouvert. */
  importerChezMoi?: (compte: string, conversationId: string, nom: string) => Promise<void>
}): React.JSX.Element {
  const langue = useLangue()
  const jourCourant = useJourCourant()
  const [replis, setReplis] = useState<Readonly<Record<string, boolean>>>({})
  const [menu, setMenu] = useState<MenuOuvert>(null)
  const terme = replierPourRecherche(convQuery.trim())
  const recherche = Boolean(terme)
  // Ses lots se rangent sous leur chef, comme dans ma liste ; une recherche les montre tous, sur le
  // titre ou le projet.
  const groupes = useMemo(() => {
    const lignes = lignesDuCollegue(collegue.fils, recherche).filter(
      (f) =>
        !terme ||
        replierPourRecherche(f.titre).includes(terme) ||
        replierPourRecherche(f.projet.libelle).includes(terme)
    )
    return groupesDuCollegue(lignes, replis, recherche, langue, vue, jourCourant)
  }, [collegue, terme, recherche, replis, langue, vue, jourCourant])
  const liens = useMemo(() => liensDuCollegue(collegue.fils), [collegue])
  // Le signe de chacun de ses fils chefs, encodé comme ceux de ma liste.
  const chefs = useMemo(() => {
    const parChef = new Map<string, { signe: string; occupe: boolean; question: boolean }>()
    for (const [chef, lots] of lotsDesChefs(collegue.fils)) {
      const signe = signeDuChef(lots)
      parChef.set(chef, {
        signe: codeDuSigne(signe),
        occupe: signe.segments.includes('cours'),
        question: Boolean(signe.question)
      })
    }
    return parChef
  }, [collegue])
  // Le lot ouvert n'a pas de ligne hors recherche : c'est son chef qui dit où l'on est.
  const ouvert =
    selection?.nouveau === false && selection.compte === collegue.compte
      ? selection.conversationId
      : null
  const surligne =
    ouvert && !recherche
      ? (collegue.fils.find((f) => f.conversationId === ouvert)?.lot?.chef ?? ouvert)
      : ouvert
  const compte = collegue.compte
  // Les gestes de ses lignes ne dépendent que de lui : un objet stable par collègue garde la
  // mémoire des lignes (`LigneConversation`, `memo`).
  const actionsRef = useMemo((): { readonly current: ActionsLigneConversation } => {
    const ouvrir = (conversationId: string): void =>
      ouvrirChezLeCollegue({ compte, conversationId, nouveau: false })
    return {
      current: {
        loadConv: async (c) => ouvrir(c.id),
        // En mosaïque aussi, son fil s'ouvre dans la colonne principale : il n'a pas de fenêtre ici.
        basculerDansMosaique: async (id) => ouvrir(id),
        toggleConvSelection: () => undefined,
        ouvrirLot: ouvrir
      }
    }
  }, [compte])
  const total = groupes.reduce((n, g) => n + g.items.length, 0)

  return (
    <div
      className="conv-list scroll-y"
      role="list"
      aria-label={texteFil('collegues.liste.aria', { nom: collegue.nom })}
      data-testid="chat-fils-collegue"
    >
      {total === 0 && <div className="conv-search-empty">{texteFil('liste.aucunResultat')}</div>}
      {groupes.map((groupe) => {
        const replie = !recherche && Boolean(replis[groupe.key])
        return (
          <Fragment key={groupe.key}>
            <TeteDeGroupe
              cle={groupe.key}
              libelle={groupe.label}
              kind={groupe.kind}
              depth={groupe.depth}
              nombre={groupe.items.length}
              replie={replie}
              onBasculer={() => setReplis((avant) => ({ ...avant, [groupe.key]: !replie }))}
            />
            {!replie &&
              rangerSousLeurChef(groupe.items, liens, langue).map(({ entree, niveau, lot }) => {
                const c = entree.hit.conversation
                const chef = chefs.get(c.id)
                return (
                  <LigneConversation
                    key={c.id}
                    c={c}
                    date={dateDuFil(entree.fil)}
                    vue={vueChezLeCollegue(vue)}
                    depth={groupe.depth + niveau}
                    lot={lot}
                    actif={c.id === surligne}
                    occupe={chef?.occupe ?? entree.fil.lot?.etat === 'cours'}
                    nonVue={false}
                    questionDUnLot={chef?.question ?? false}
                    superConv={chef?.signe}
                    selectionnee={false}
                    mosaiqueOuverte={false}
                    convQuery={convQuery}
                    convSelectionMode={false}
                    convViewMode="list"
                    actionsRef={actionsRef}
                    setConvMenu={setMenu}
                    collegue={collegue.nom}
                  />
                )
              })}
          </Fragment>
        )
      })}
      {menu && (
        <MenuDUnFilDeCollegue
          menu={menu}
          nom={collegue.nom}
          onFermer={() => setMenu(null)}
          onOuvrir={(id) => actionsRef.current.ouvrirLot?.(id)}
          {...(importerChezMoi
            ? { onImporter: (id: string) => void importerChezMoi(compte, id, collegue.nom) }
            : {})}
        />
      )}
    </div>
  )
}
