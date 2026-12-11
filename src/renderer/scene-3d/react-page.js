/*
 * REACT DE LA PAGE ISOLÉE `page-react.html` — point d'entrée regroupé par esbuild en UN script
 * (`page-scene-3d.mjs`), posé en texte dans la page et évalué par l'amorce au premier code reçu.
 *
 * Il sert les blocs ```page-react du fil : le modèle écrit un composant React, le fil le renvoie à
 * chaque morceau reçu, et la page affiche ce qui est déjà complet (`compiler-jsx.mjs`). Pendant l'écriture,
 * une erreur ne s'affiche pas : la page garde son dernier rendu réussi et attend la suite. À la fin
 * (`fin`), l'erreur est rendue à l'amorce, qui la montre et la signale au fil.
 *
 * Expose `autowinPageReact.afficher(element, source, fin, surErreur)`.
 */
/* eslint-disable @typescript-eslint/explicit-function-return-type, react/prop-types -- JavaScript
   regroupe tel quel dans la page isolee : ni annotation de type, ni PropTypes (le composant `Garde`
   n'est monte que par `afficher`, avec ses trois proprietes). */
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { aAfficher, compilerJsx, prefixeCompilable } from './compiler-jsx.mjs'
import { COMPOSANTS_PAGE } from './composants-page.mjs'

const h = React.createElement

/**
 * Le `autowin` que reçoit le code du modèle : celui de l'amorce (`graphique`, `remplirSaisie`),
 * garni des composants tout faits. Sans amorce (banc, test), un objet neuf qui les porte quand même.
 */
function autowinDeLaPage() {
  const autowin =
    globalThis.autowin && typeof globalThis.autowin === 'object' ? globalThis.autowin : {}
  return Object.assign(autowin, COMPOSANTS_PAGE)
}

/** Une section qui casse n'emporte pas les autres ; à la fin, son erreur remonte à l'amorce. */
class Garde extends React.Component {
  constructor(props) {
    super(props)
    this.state = { erreur: null }
  }

  static getDerivedStateFromError(erreur) {
    return { erreur }
  }

  componentDidCatch(erreur) {
    if (this.props.fin) this.props.surErreur(erreur)
  }

  render() {
    return this.state.erreur ? null : this.props.children
  }
}

let racine = null
let dernierCode = null
let version = 0

export function afficher(element, source, fin, surErreur) {
  let compile
  try {
    compile = fin ? compilerJsx(source) : prefixeCompilable(source)
  } catch (erreur) {
    return { erreur }
  }
  if (!compile) return { attente: true }
  // Rien de neuf depuis le dernier rendu : pas de remontage (la page garderait son état).
  if (compile.code === dernierCode && !fin) return {}
  let composants
  try {
    composants = new Function('React', 'autowin', compile.code)(React, autowinDeLaPage())
  } catch (erreur) {
    return fin ? { erreur } : {}
  }
  const { app, sections } = aAfficher(compile, fin)
  const noms = app ? [app] : sections
  if (noms.length === 0) return fin ? { erreur: new Error('Aucun composant à afficher') } : {}
  dernierCode = compile.code
  version += 1
  racine ??= createRoot(element)
  racine.render(
    h(
      React.Fragment,
      null,
      ...noms.map((nom) =>
        h(Garde, { key: `${version}-${nom}`, fin, surErreur }, h(composants[nom]))
      )
    )
  )
  return {}
}
