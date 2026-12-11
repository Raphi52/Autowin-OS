/*
 * MODÈLES DE RÉPONSE DANS LA PAGE REACT — `autowin.Modele`, posé par composants-page.mjs dans le
 * `autowin` de la page.
 *
 * Pourquoi : l'outil `composer_reponse` (src/shared/modeles-de-reponse.ts) écrit une page dont chaque
 * section est `<autowin.Modele bloc={{ modele: 'statuts', … }} />`. Le modèle IA ne donne que le
 * contenu ; l'apparence vient d'ici, la même d'une réponse à l'autre, dans le style du fil (surtitre
 * or, filet entre les sections, variables CSS du thème, jamais de couleur en dur). Le modèle peut
 * aussi écrire `<autowin.Modele>` lui-même dans un bloc ```page-react, au milieu de son propre JSX.
 *
 * Données imparfaites : un champ absent ou d'une autre forme ne casse rien, le bloc montre ce qui
 * reste ; un modèle inconnu s'annonce en une ligne discrète. Les textes acceptent **gras** et
 * `puce`.
 */
/* eslint-disable react/prop-types -- JavaScript regroupé tel quel dans la page isolée, en React de
   production (qui ignore les PropTypes) : les blocs sont décrits et validés par
   src/shared/modeles-de-reponse.ts avant d'arriver ici. */
import * as React from 'react'

const h = React.createElement
const { useEffect, useRef } = React

const CLASSES_DES_TONS = { ok: 'aw-ok', ko: 'aw-ko', attention: 'aw-attention' }
const COULEURS_DES_TONS = { ok: 'var(--ok)', ko: 'var(--err)', attention: 'var(--warn)' }
const MOTS_DES_TONS = { ok: 'ok', ko: 'échec', attention: 'à surveiller' }
const MONO = 'ui-monospace, Consolas, monospace'
const FORMAT_NOMBRE = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 })

const liste = (v) => (Array.isArray(v) ? v : [])
const texte = (v) =>
  v === null || v === undefined
    ? ''
    : typeof v === 'number' && Number.isFinite(v)
      ? FORMAT_NOMBRE.format(v)
      : String(v)
const ton = (v) => (typeof v === 'string' && CLASSES_DES_TONS[v.trim()] ? v.trim() : null)

/** `ok`, `ko`, `attention`, ou `ok:mot affiché`. */
function lireStatut(statut) {
  if (typeof statut !== 'string') return null
  const [premier, ...reste] = statut.split(':')
  const t = ton(premier)
  return t ? { ton: t, mot: reste.join(':').trim() || MOTS_DES_TONS[t] } : null
}

/** **gras** et `puce` dans un texte ; le reste tel quel. */
export function enLigne(valeur) {
  const morceaux = texte(valeur).split(/(\*\*[^*]+\*\*|`[^`]+`)/u)
  return morceaux.map((m, i) =>
    m.startsWith('**') && m.endsWith('**') && m.length > 4
      ? h('b', { key: i }, m.slice(2, -2))
      : m.startsWith('`') && m.endsWith('`') && m.length > 2
        ? h('span', { key: i, className: 'aw-chip' }, m.slice(1, -1))
        : m
  )
}

function Surtitre({ titre, statut }) {
  const s = lireStatut(statut)
  if (!titre && !s) return null
  return h(
    'div',
    { className: 'aw-kicker', style: { margin: '0 0 4px' } },
    titre ? enLigne(titre) : null,
    s
      ? h(
          'span',
          {
            className: CLASSES_DES_TONS[s.ton],
            style: { marginLeft: titre ? 8 : 0, fontWeight: 600 }
          },
          s.mot
        )
      : null
  )
}

function Entete({ bloc }) {
  return h(
    'div',
    null,
    bloc.surtitre ? h('div', { className: 'aw-kicker' }, enLigne(bloc.surtitre)) : null,
    h('div', { style: { fontSize: 17, lineHeight: 1.35, margin: '2px 0' } }, enLigne(bloc.titre)),
    bloc.sous
      ? h('div', { className: 'aw-discret', style: { fontSize: 12 } }, enLigne(bloc.sous))
      : null
  )
}

function Texte({ bloc }) {
  const lignes = texte(bloc.texte).split('\n')
  const rendu = []
  let puces = []
  const fermer = () => {
    if (puces.length)
      rendu.push(
        h('ul', { key: `l${rendu.length}`, style: { margin: '2px 0', paddingLeft: 18 } }, puces)
      )
    puces = []
  }
  lignes.forEach((ligne, i) => {
    if (/^\s*-\s+/u.test(ligne))
      puces.push(h('li', { key: i }, enLigne(ligne.replace(/^\s*-\s+/u, ''))))
    else {
      fermer()
      if (ligne.trim()) rendu.push(h('div', { key: i }, enLigne(ligne)))
    }
  })
  fermer()
  return h(
    'div',
    null,
    h(Surtitre, { titre: bloc.titre, statut: bloc.statut }),
    h('div', { style: { fontSize: 14, lineHeight: 1.5 } }, rendu)
  )
}

/** `[libellé, valeur, ton]` ou `{ libelle, valeur, ton }`. */
function Statuts({ bloc }) {
  return h(
    'div',
    null,
    h(Surtitre, { titre: bloc.titre }),
    liste(bloc.lignes).map((l, i) => {
      const [libelle, valeur, t] = Array.isArray(l) ? l : [l?.libelle, l?.valeur, l?.ton]
      return h(
        'div',
        {
          key: i,
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            gap: 10,
            borderBottom: '1px solid var(--line)',
            padding: '2px 0',
            fontSize: 13
          }
        },
        h('span', { style: { minWidth: 0 } }, enLigne(libelle)),
        h(
          'b',
          { style: { color: COULEURS_DES_TONS[ton(t)] ?? 'var(--text)', whiteSpace: 'nowrap' } },
          enLigne(valeur)
        )
      )
    })
  )
}

function Graphique({ bloc }) {
  const ref = useRef(null)
  const cle = JSON.stringify(bloc)
  useEffect(() => {
    const dessiner = globalThis.autowin?.graphique
    if (!ref.current || typeof dessiner !== 'function') return
    dessiner(ref.current, {
      type: bloc.type,
      titre: bloc.titre,
      categories: liste(bloc.categories),
      valeurs: liste(bloc.valeurs),
      unite: bloc.unite,
      ...(Number.isFinite(bloc.hauteur) ? { hauteur: bloc.hauteur } : {})
    })
    // `cle` porte tout le bloc : le graphique se redessine seulement si ses données changent.
  }, [cle])
  return h('div', { ref, style: { width: '100%' } })
}

/** `[titre, détail, ton]` ou `{ titre, detail, ton }` : un point par étape, reliés par un fil. */
function Etapes({ bloc }) {
  const etapes = liste(bloc.etapes)
  return h(
    'div',
    null,
    h(Surtitre, { titre: bloc.titre }),
    etapes.map((e, i) => {
      const [titre, detail, t] = Array.isArray(e) ? e : [e?.titre, e?.detail, e?.ton]
      const dernier = i === etapes.length - 1
      return h(
        'div',
        { key: i, style: { display: 'flex', gap: 10 } },
        h(
          'div',
          {
            style: {
              flex: '0 0 12px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center'
            }
          },
          h('span', {
            style: {
              width: 11,
              height: 11,
              borderRadius: '50%',
              border: `2px solid ${COULEURS_DES_TONS[ton(t)] ?? 'var(--text-dim)'}`,
              marginTop: 5,
              boxSizing: 'border-box',
              flex: '0 0 auto'
            }
          }),
          dernier
            ? null
            : h('span', {
                style: { flex: '1 1 auto', width: 1, background: 'var(--line)', marginTop: 2 }
              })
        ),
        h(
          'div',
          { style: { flex: '1 1 0', minWidth: 0, paddingBottom: dernier ? 0 : 8, fontSize: 14 } },
          h('div', { style: { fontWeight: 600 } }, enLigne(titre)),
          detail
            ? h('div', { className: 'aw-discret', style: { fontSize: 13 } }, enLigne(detail))
            : null
        )
      )
    })
  )
}

function Code({ bloc }) {
  return h(
    'div',
    null,
    h(Surtitre, { titre: bloc.titre ?? bloc.langage }),
    h(
      'pre',
      {
        style: {
          margin: 0,
          padding: 8,
          border: '1px solid var(--line)',
          borderRadius: 6,
          fontFamily: MONO,
          fontSize: 12,
          lineHeight: 1.45,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere'
        }
      },
      texte(bloc.code)
    )
  )
}

/*
 * BOUTONS DE SUITE (conv-2343, 2026-12-03 : « au lieu d'avoir ce bloc on ait des boutons dans la
 * réponse, ça serait bcp plus interactif » — le bloc montrait des liens soulignés). Chaque suite
 * reste une ancre `#autowin-prompt` : c'est elle que l'amorce intercepte (amorce.js), et son texte
 * est exactement ce qui part — la flèche est un `::after`, hors du texte. Survol et focus demandent
 * une feuille : un style en ligne l'emporterait sur `:hover`.
 */
const CLASSE_BOUTON = 'aw-modele-bouton'
const FEUILLE_BOUTONS = [
  `.${CLASSE_BOUTON}{display:inline-flex;align-items:center;gap:6px;max-width:100%;box-sizing:border-box;padding:5px 12px;border-width:1px;border-style:solid;border-color:color-mix(in srgb,var(--gold-clair) 45%,transparent);border-radius:999px;background-color:color-mix(in srgb,var(--gold-clair) 7%,transparent);color:var(--gold-clair);text-decoration:none;font-size:13px;line-height:1.35;cursor:pointer;transition:background-color .12s,border-color .12s}`,
  `.${CLASSE_BOUTON}::after{content:'→';opacity:.65}`,
  `.${CLASSE_BOUTON}:hover{background-color:color-mix(in srgb,var(--gold-clair) 16%,transparent);border-color:var(--gold-clair)}`,
  `.${CLASSE_BOUTON}:focus-visible{outline:2px solid var(--gold-clair);outline-offset:2px}`
].join('\n')

/** Espace active un bouton ; une ancre ne répond qu'à Entrée. */
function activerAuClavier(event) {
  if (event.key !== ' ') return
  event.preventDefault()
  event.currentTarget.click()
}

function Liens({ bloc }) {
  return h(
    'div',
    null,
    h('style', null, FEUILLE_BOUTONS),
    h(Surtitre, { titre: bloc.titre }),
    h(
      'div',
      { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
      liste(bloc.liens).map((l, i) =>
        h(
          'a',
          {
            key: i,
            href: '#autowin-prompt',
            role: 'button',
            className: CLASSE_BOUTON,
            onKeyDown: activerAuClavier
          },
          texte(l)
        )
      )
    )
  )
}

function Cloture({ bloc }) {
  const rubrique = (titre, contenu) =>
    contenu ? h('div', null, h('b', null, titre), ' : ', enLigne(contenu)) : null
  const questions = liste(bloc.eclaircir)
  return h(
    'div',
    { style: { fontSize: 13, lineHeight: 1.5 } },
    h('div', null, h('b', null, '✅ Fait')),
    h(
      'ol',
      { style: { margin: '2px 0 6px', paddingLeft: 20 } },
      liste(bloc.fait).map((f, i) => h('li', { key: i }, enLigne(f)))
    ),
    rubrique('📍 Maintenant', bloc.maintenant),
    rubrique('⏳ Reste à faire', bloc.reste),
    questions.length
      ? h(
          'div',
          null,
          h('b', null, '❓ À éclaircir'),
          h(
            'ol',
            { style: { margin: '2px 0', paddingLeft: 20 } },
            questions.map((q, i) => h('li', { key: i }, enLigne(q)))
          )
        )
      : null,
    rubrique('👉 Recommandé', bloc.recommande)
  )
}

function Inconnu({ bloc }) {
  return h(
    'div',
    { className: 'aw-discret', style: { fontSize: 12 } },
    `Modèle « ${texte(bloc?.modele)} » inconnu dans cette page.`
  )
}

/**
 * Fabrique `autowin.Modele` avec les composants tout faits de la page (composants-page.mjs) : reçus
 * ici plutôt qu'importés, pour que les deux modules ne s'importent pas l'un l'autre.
 */
export function creerModele({ Tableau, Onglets, Chiffres }) {
  /** Des blocs les uns sous les autres, sans filet : le contenu d'un onglet ou d'une colonne. */
  function Blocs({ blocs, libres }) {
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 } },
      liste(blocs).map((b, i) => h(Modele, { key: i, bloc: b, libres, imbrique: true }))
    )
  }

  const RENDUS = {
    entete: Entete,
    texte: Texte,
    statuts: Statuts,
    graphique: Graphique,
    etapes: Etapes,
    code: Code,
    liens: Liens,
    cloture: Cloture,
    chiffres: ({ bloc }) =>
      h(
        'div',
        null,
        h(Surtitre, { titre: bloc.titre }),
        h(Chiffres, {
          chiffres: liste(bloc.chiffres).map((c) =>
            Array.isArray(c)
              ? { valeur: c[0], libelle: c[1], ton: ton(c[2]) ?? undefined, detail: c[3] }
              : c
          )
        })
      ),
    tableau: ({ bloc }) =>
      h(
        'div',
        null,
        h(Surtitre, { titre: bloc.titre }),
        h(Tableau, {
          lignes: bloc.lignes,
          colonnes: bloc.colonnes,
          filtre: bloc.filtre === true,
          tri: bloc.tri,
          memoire: bloc.memoire
        })
      ),
    onglets: ({ bloc, libres }) =>
      h(Onglets, {
        memoire: bloc.memoire,
        onglets: liste(bloc.onglets).map((o) => ({
          titre: o?.titre,
          contenu: h(Blocs, { blocs: o?.blocs, libres })
        }))
      }),
    colonnes: ({ bloc, libres }) =>
      h(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: '10px 20px' } },
        liste(bloc.colonnes).map((c, i) =>
          h(
            'div',
            { key: i, style: { flex: '1 1 260px', minWidth: 0 } },
            h(Blocs, { blocs: c, libres })
          )
        )
      ),
    libre: ({ bloc, libres }) => {
      const Composant = libres?.[bloc.ref]
      return typeof Composant === 'function'
        ? h(Composant)
        : h(
            'div',
            { className: 'aw-discret', style: { fontSize: 12 } },
            `Bloc libre « ${texte(bloc.ref)} » introuvable.`
          )
    }
  }

  /**
   * `<autowin.Modele bloc={{ modele, …champs }} libres={{ Nom }} premier />` — un filet le sépare du
   * bloc précédent, sauf le premier de la page (`premier`) et les blocs d'un onglet ou d'une colonne.
   */
  function Modele({ bloc, libres, premier = false, imbrique = false }) {
    const Rendu = (bloc && RENDUS[bloc.modele]) || Inconnu
    const contenu = h(Rendu, { bloc: bloc ?? {}, libres })
    if (premier || imbrique) return contenu
    return h(React.Fragment, null, h('hr', { className: 'aw-filet' }), contenu)
  }

  return Modele
}
