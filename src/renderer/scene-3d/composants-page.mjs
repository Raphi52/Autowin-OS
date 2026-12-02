/*
 * COMPOSANTS TOUT FAITS DES PAGES REACT DU FIL — `autowin.Tableau`, `autowin.Onglets`,
 * `autowin.Chiffres` et le hook `autowin.useMemoire`, posés par react-page.js dans le `autowin` que
 * reçoit le code du modèle.
 *
 * Pourquoi : chaque page réécrivait son tableau triable, ses onglets et ses cartes de chiffres. Ce
 * texte, le modèle l'écrit à chaque page (l'utilisateur l'attend et le paie), et les pages ne se
 * ressemblaient pas. Ici, une balise suffit ; les trois suivent le thème du fil (variables CSS et
 * classes `aw-*` de la page, jamais de couleur en dur).
 *
 * Rangés sous `autowin`, jamais en noms nus : le code du modèle peut déclarer son propre `Tableau`
 * sans heurter celui-ci. Données invalides (pas un tableau, ligne nulle) : rien de cassé, la page
 * montre ce qui reste.
 *
 * MÉMOIRE DE LA PAGE : `useMemoire(cle, initiale)` est un `useState` gardé dans le stockage de la
 * page, que le FIL garde pour toutes ses pages React (BlocPageReact.tsx). La page suivante retrouve
 * donc le filtre, l'onglet ou la saisie de la précédente, et le message d'un clic les joint pour
 * l'agent (page-react-fil.ts). Le tableau et les onglets s'en servent avec leur propriété `memoire`.
 */
/* eslint-disable react/prop-types -- JavaScript regroupé tel quel dans la page isolée, en React de
   production (qui ignore les PropTypes) : les propriétés de chaque composant sont décrites au-dessus de
   lui, et des données invalides sont tolérées par le code, pas refusées. */
import * as React from 'react'
import { PREFIXE_MEMOIRE } from '../../shared/ui-generative'
import { creerModele } from './modeles-page.mjs'

const h = React.createElement
const { useCallback, useId, useRef, useState } = React

function lireMemoire(nom, initiale) {
  try {
    const lu = globalThis.localStorage?.getItem(nom)
    return lu === null || lu === undefined ? initiale : JSON.parse(lu)
  } catch {
    return initiale
  }
}

/**
 * `const [filtre, setFiltre] = autowin.useMemoire('filtre', '')` — comme `useState`, mais gardé par le
 * fil d'une page à la suivante. Sans clé (null), un `useState` ordinaire : les composants tout faits
 * n'écrivent dans la mémoire que si la page le demande.
 */
export function useMemoire(cle, initiale) {
  const nom = estVide(cle) ? null : PREFIXE_MEMOIRE + String(cle)
  const [valeur, setValeur] = useState(() => (nom ? lireMemoire(nom, initiale) : initiale))
  const poser = useCallback(
    (suivante) =>
      setValeur((avant) => {
        const nouvelle = typeof suivante === 'function' ? suivante(avant) : suivante
        if (nom) {
          try {
            globalThis.localStorage?.setItem(nom, JSON.stringify(nouvelle))
          } catch {
            // Stockage plein ou absent : la page garde la valeur à l'écran, seule la mémoire manque.
          }
        }
        return nouvelle
      }),
    [nom]
  )
  return [valeur, poser]
}

const FORMAT_NOMBRE = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 })

const estVide = (valeur) => valeur === null || valeur === undefined || valeur === ''
const estNombre = (valeur) => typeof valeur === 'number' && Number.isFinite(valeur)
const objets = (liste) =>
  Array.isArray(liste) ? liste.filter((x) => x !== null && typeof x === 'object') : []

/** Une valeur telle qu'on la lit : nombre à la française, unité après une espace, tiret si vide. */
function texteDeValeur(valeur, unite) {
  if (estVide(valeur)) return '—'
  const texte = estNombre(valeur) ? FORMAT_NOMBRE.format(valeur) : String(valeur)
  return unite ? `${texte} ${unite}` : texte
}

/** Pour le filtre : « Élan » et « elan » se valent. */
const pourChercher = (texte) => String(texte).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Nombres comme des nombres (9 avant 10), texte sans tenir compte de la casse ; le vide à la fin. */
function comparer(a, b, sens) {
  if (estVide(a) || estVide(b)) return estVide(a) === estVide(b) ? 0 : estVide(a) ? 1 : -1
  const ecart =
    estNombre(a) && estNombre(b)
      ? a - b
      : String(a).localeCompare(String(b), 'fr', { numeric: true, sensitivity: 'base' })
  return sens === 'decroissant' ? -ecart : ecart
}

function colonnesDe(colonnes, lignes) {
  const source =
    Array.isArray(colonnes) && colonnes.length > 0 ? colonnes : Object.keys(lignes[0] ?? {})
  return source
    .map((c) => (typeof c === 'string' ? { cle: c } : c))
    .filter((c) => c !== null && typeof c === 'object' && !estVide(c.cle))
    .map((c) => ({ ...c, titre: c.titre ?? String(c.cle) }))
}

const STYLE_BOUTON_NU = {
  font: 'inherit',
  color: 'inherit',
  background: 'transparent',
  border: 0,
  padding: 0,
  cursor: 'pointer'
}

/**
 * `<autowin.Tableau colonnes={[{ cle, titre, unite, rendu }] | ['cle']} lignes={[{…}]}
 * tri={{ cle, sens: 'croissant' | 'decroissant' }} filtre vide="…" memoire="commandes" />` — un clic
 * sur un en-tête trie (croissant, puis décroissant) ; `filtre` ajoute un champ qui cherche dans
 * toutes les colonnes ; `memoire` garde tri et filtre d'une page à la suivante.
 */
export function Tableau({ colonnes, lignes, tri, filtre = false, vide = 'Aucune ligne', memoire }) {
  const [ordre, setOrdre] = useMemoire(
    estVide(memoire) ? null : `${memoire}.tri`,
    tri && !estVide(tri.cle)
      ? { cle: tri.cle, sens: tri.sens === 'decroissant' ? 'decroissant' : 'croissant' }
      : null
  )
  const [recherche, setRecherche] = useMemoire(estVide(memoire) ? null : `${memoire}.filtre`, '')

  const toutes = objets(lignes)
  const cols = colonnesDe(colonnes, toutes)
  const cherche = pourChercher(String(recherche ?? '').trim())
  const visibles = toutes.filter(
    (ligne) =>
      !cherche || cols.some((c) => pourChercher(texteDeValeur(ligne[c.cle])).includes(cherche))
  )
  // Une mémoire d'une autre forme (page précédente qui l'écrivait autrement) est ignorée.
  const ordreValide = ordre && typeof ordre === 'object' && !estVide(ordre.cle)
  if (ordreValide) visibles.sort((a, b) => comparer(a[ordre.cle], b[ordre.cle], ordre.sens))

  const trier = (cle) =>
    setOrdre((avant) =>
      avant && typeof avant === 'object' && avant.cle === cle
        ? { cle, sens: avant.sens === 'croissant' ? 'decroissant' : 'croissant' }
        : { cle, sens: 'croissant' }
    )
  // Une colonne de nombres s'aligne à droite, comme dans un tableur.
  const aDroite = (c) => {
    const valeurs = toutes.map((l) => l[c.cle]).filter((v) => !estVide(v))
    return valeurs.length > 0 && valeurs.every(estNombre)
  }
  const cellule = (c, ligne) =>
    typeof c.rendu === 'function'
      ? c.rendu(ligne[c.cle], ligne)
      : texteDeValeur(ligne[c.cle], c.unite)

  const barre = filtre
    ? h(
        'div',
        {
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '4px 10px',
            margin: '0 0 6px'
          }
        },
        h('input', {
          type: 'search',
          value: recherche,
          placeholder: 'Filtrer…',
          'aria-label': 'Filtrer le tableau',
          onChange: (e) => setRecherche(e.target.value),
          style: {
            font: 'inherit',
            fontSize: 13,
            color: 'var(--text)',
            background: 'transparent',
            border: '1px solid var(--line)',
            borderRadius: 6,
            padding: '3px 8px',
            flex: '0 1 220px',
            minWidth: 0
          }
        }),
        h(
          'span',
          { className: 'aw-discret', style: { fontSize: 12 } },
          `${visibles.length} / ${toutes.length} lignes`
        )
      )
    : null

  const entetes = cols.map((c, i) => {
    const actif = ordreValide && ordre.cle === c.cle
    const croissant = actif && ordre.sens === 'croissant'
    return h(
      'th',
      {
        key: i,
        scope: 'col',
        'aria-sort': actif ? (croissant ? 'ascending' : 'descending') : 'none',
        style: {
          textAlign: aDroite(c) ? 'right' : 'left',
          padding: '4px 8px',
          borderBottom: '1px solid var(--line)',
          fontWeight: 600,
          whiteSpace: 'nowrap',
          color: actif ? 'var(--gold-clair)' : 'var(--text-dim)'
        }
      },
      h(
        'button',
        { type: 'button', onClick: () => trier(c.cle), style: STYLE_BOUTON_NU },
        c.titre,
        h(
          'span',
          {
            'aria-hidden': true,
            style: { marginLeft: 4, opacity: actif ? 1 : 0.35, fontSize: 10 }
          },
          actif ? (croissant ? '▲' : '▼') : '↕'
        )
      )
    )
  })

  const corps =
    visibles.length === 0
      ? h(
          'tr',
          null,
          h(
            'td',
            {
              colSpan: Math.max(cols.length, 1),
              className: 'aw-discret',
              style: { padding: '6px 8px' }
            },
            vide
          )
        )
      : visibles.map((ligne, i) =>
          h(
            'tr',
            { key: i },
            cols.map((c, j) =>
              h(
                'td',
                {
                  key: j,
                  style: {
                    textAlign: aDroite(c) ? 'right' : 'left',
                    padding: '4px 8px',
                    borderBottom: '1px solid color-mix(in srgb, var(--line) 55%, transparent)',
                    verticalAlign: 'top'
                  }
                },
                cellule(c, ligne)
              )
            )
          )
        )

  return h(
    'div',
    { className: 'aw-tableau', style: { width: '100%', minWidth: 0 } },
    barre,
    h(
      'div',
      { style: { width: '100%', overflowX: 'auto' } },
      h(
        'table',
        {
          style: {
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: 13,
            fontVariantNumeric: 'tabular-nums'
          }
        },
        h('thead', null, h('tr', null, entetes)),
        h('tbody', null, corps)
      )
    )
  )
}

const borne = (rang, nombre) => (Number.isInteger(rang) && rang >= 0 && rang < nombre ? rang : 0)

/**
 * `<autowin.Onglets onglets={[{ titre, contenu }]} initial={0} memoire="vue" />` — `contenu` : du JSX, ou un
 * composant (rendu seulement quand son onglet est ouvert, ses hooks marchent). Flèches gauche et
 * droite, Début et Fin pour passer d'un onglet à l'autre.
 */
export function Onglets({ onglets, initial = 0, memoire }) {
  const base = useId()
  const liste = objets(onglets)
  const [actif, setActif] = useMemoire(
    estVide(memoire) ? null : `${memoire}.onglet`,
    borne(initial, liste.length)
  )
  const boutons = useRef([])
  if (liste.length === 0) return null
  const rang = borne(actif, liste.length)

  const aller = (cible) => {
    const n = (cible + liste.length) % liste.length
    setActif(n)
    boutons.current[n]?.focus()
  }
  const surTouche = (e) => {
    const cibles = { ArrowRight: rang + 1, ArrowLeft: rang - 1, Home: 0, End: liste.length - 1 }
    if (!(e.key in cibles)) return
    e.preventDefault()
    aller(cibles[e.key])
  }
  const contenu = liste[rang].contenu

  return h(
    'div',
    { className: 'aw-onglets', style: { width: '100%', minWidth: 0 } },
    h(
      'div',
      {
        role: 'tablist',
        onKeyDown: surTouche,
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0 4px',
          borderBottom: '1px solid var(--line)',
          margin: '0 0 8px'
        }
      },
      liste.map((o, i) =>
        h(
          'button',
          {
            key: i,
            ref: (el) => {
              boutons.current[i] = el
            },
            type: 'button',
            role: 'tab',
            id: `${base}-onglet-${i}`,
            'aria-selected': i === rang,
            'aria-controls': `${base}-panneau`,
            tabIndex: i === rang ? 0 : -1,
            onClick: () => setActif(i),
            style: {
              ...STYLE_BOUTON_NU,
              fontSize: 13,
              padding: '4px 10px',
              marginBottom: -1,
              borderBottom: `2px solid ${i === rang ? 'var(--gold-clair)' : 'transparent'}`,
              color: i === rang ? 'var(--gold-clair)' : 'var(--text-dim)',
              fontWeight: i === rang ? 600 : 400
            }
          },
          o.titre ?? `Onglet ${i + 1}`
        )
      )
    ),
    h(
      'div',
      {
        key: rang,
        role: 'tabpanel',
        id: `${base}-panneau`,
        'aria-labelledby': `${base}-onglet-${rang}`
      },
      typeof contenu === 'function' ? h(contenu) : (contenu ?? null)
    )
  )
}

const TONS = { ok: 'aw-ok', ko: 'aw-ko', attention: 'aw-attention' }

/**
 * `<autowin.Chiffres chiffres={[{ libelle, valeur, unite, detail, ton: 'ok' | 'ko' | 'attention' }]} />`
 * — une rangée de chiffres clés qui passe à la ligne ; `ton` colore le détail.
 */
export function Chiffres({ chiffres }) {
  const liste = objets(chiffres)
  if (liste.length === 0) return null
  return h(
    'div',
    {
      className: 'aw-chiffres',
      style: { display: 'flex', flexWrap: 'wrap', gap: '8px 20px', width: '100%' }
    },
    liste.map((c, i) =>
      h(
        'div',
        {
          key: i,
          style: {
            flex: '1 1 120px',
            minWidth: 0,
            borderLeft: '2px solid var(--line)',
            paddingLeft: 10
          }
        },
        h('div', { className: 'aw-discret', style: { fontSize: 12 } }, c.libelle ?? ''),
        h(
          'div',
          { className: 'aw-chiffre', style: { fontSize: 22, lineHeight: 1.25 } },
          texteDeValeur(c.valeur),
          c.unite ? h('span', { style: { fontSize: 13, marginLeft: 3 } }, c.unite) : null
        ),
        c.detail
          ? h('div', { className: TONS[c.ton] ?? 'aw-discret', style: { fontSize: 12 } }, c.detail)
          : null
      )
    )
  )
}

/** Un bloc de l'outil `composer_reponse` (modeles-page.mjs), bâti sur les composants ci-dessus. */
export const Modele = creerModele({ Tableau, Onglets, Chiffres })

/** Ce que react-page.js pose dans le `autowin` de la page. */
export const COMPOSANTS_PAGE = { Tableau, Onglets, Chiffres, Modele, useMemoire }
