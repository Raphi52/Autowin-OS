/*
 * COMPILATEUR JSX DE LA PAGE REACT ISOLÉE (`page-react.html`) — le code React qu'un modèle écrit
 * pour un bloc ```page-react du fil devient du JavaScript que la page exécute, PENDANT qu'il s'écrit.
 *
 * Pourquoi ici et pas dans l'app : la page est isolée (ni réseau, ni accès à l'app) ; le code du
 * modèle n'y arrive que sous forme de texte. La compilation se fait donc dans la page, avec le seul
 * analyseur embarqué : @babel/parser, dont l'arbre donne les positions exactes de chaque balise JSX.
 * La réécriture en `React.createElement` se fait sur le TEXTE (tranches de la source), sans
 * générateur : tout ce qui n'est pas du JSX reste octet pour octet ce que le modèle a écrit.
 *
 * AU FIL DE L'ÉCRITURE : une source coupée en plein milieu ne s'analyse pas. `prefixeCompilable`
 * cherche la dernière déclaration de premier niveau COMPLÈTE (une ligne qui commence en colonne 0) et
 * compile tout ce qui la précède. La consigne demande au modèle d'écrire la page en composants
 * `Section…`, dans l'ordre d'affichage, puis `App` : chaque section s'affiche dès qu'elle est finie.
 */
import { parse } from '@babel/parser'

const CLES_IGNOREES = new Set([
  'type',
  'start',
  'end',
  'loc',
  'range',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments'
])

/** Les hooks et `Fragment` sont donnés tout prêts : le modèle n'a pas d'import à écrire. */
const PRELUDE =
  '"use strict";\n' +
  'const { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useReducer, ' +
  'useId, useContext, createContext, Fragment } = React;\n'

const estJsx = (n) => n.type === 'JSXElement' || n.type === 'JSXFragment'

function* enfantsDe(noeud) {
  for (const cle of Object.keys(noeud)) {
    if (CLES_IGNOREES.has(cle)) continue
    const valeur = noeud[cle]
    if (Array.isArray(valeur)) {
      for (const v of valeur) if (v && typeof v.type === 'string') yield v
    } else if (valeur && typeof valeur.type === 'string') {
      yield valeur
    }
  }
}

/** Les balises JSX les plus extérieures sous `noeud` : chacune réécrit elle-même ses enfants. */
function jsxExterieurs(noeud, acc = []) {
  for (const enfant of enfantsDe(noeud)) {
    if (estJsx(enfant)) acc.push(enfant)
    else jsxExterieurs(enfant, acc)
  }
  return acc
}

/** Le texte de `noeud`, ses balises JSX remplacées par des appels à `React.createElement`. */
function expression(source, noeud) {
  if (estJsx(noeud)) return balise(source, noeud)
  const jsx = jsxExterieurs(noeud).sort((a, b) => a.start - b.start)
  let sortie = ''
  let curseur = noeud.start
  for (const j of jsx) {
    sortie += source.slice(curseur, j.start) + balise(source, j)
    curseur = j.end
  }
  return sortie + source.slice(curseur, noeud.end)
}

function nomDObjet(n) {
  return n.type === 'JSXMemberExpression' ? `${nomDObjet(n.object)}.${n.property.name}` : n.name
}

function nomDeBalise(n) {
  if (n.type === 'JSXMemberExpression') return nomDObjet(n)
  if (n.type === 'JSXNamespacedName') return JSON.stringify(`${n.namespace.name}:${n.name.name}`)
  // Minuscule ou tiret : un élément du DOM, nommé par une chaîne ; sinon un composant.
  return /^[a-z]/u.test(n.name) || n.name.includes('-') ? JSON.stringify(n.name) : n.name
}

const CLE_SIMPLE = /^[A-Za-z_$][\w$]*$/u

function proprietes(source, attributs) {
  if (attributs.length === 0) return 'null'
  const parties = attributs.map((a) => {
    if (a.type === 'JSXSpreadAttribute') return `...(${expression(source, a.argument)})`
    const nom =
      a.name.type === 'JSXNamespacedName'
        ? `${a.name.namespace.name}:${a.name.name.name}`
        : a.name.name
    const cle = CLE_SIMPLE.test(nom) ? nom : JSON.stringify(nom)
    const v = a.value
    if (!v) return `${cle}: true`
    if (v.type === 'StringLiteral') return `${cle}: ${JSON.stringify(v.value)}`
    if (v.type === 'JSXExpressionContainer') return `${cle}: ${expression(source, v.expression)}`
    return `${cle}: ${balise(source, v)}`
  })
  return `{${parties.join(', ')}}`
}

/**
 * Le texte d'une balise tel que React le rend : les lignes sont rognées, les lignes vides tombent,
 * les autres sont jointes par une espace (règle de `cleanJSXElementLiteralChild` de Babel).
 */
export function texteJsx(valeur) {
  const lignes = valeur.split(/\r\n|\n|\r/u)
  let derniereNonVide = 0
  lignes.forEach((l, i) => {
    if (/[^ \t]/u.test(l)) derniereNonVide = i
  })
  let texte = ''
  lignes.forEach((brute, i) => {
    let ligne = brute.replace(/\t/gu, ' ')
    if (i !== 0) ligne = ligne.replace(/^[ ]+/u, '')
    if (i !== lignes.length - 1) ligne = ligne.replace(/[ ]+$/u, '')
    if (!ligne) return
    texte += i !== derniereNonVide ? `${ligne} ` : ligne
  })
  return texte
}

function enfantsJsx(source, enfants) {
  const parties = []
  for (const e of enfants) {
    if (e.type === 'JSXText') {
      const t = texteJsx(e.value)
      if (t) parties.push(JSON.stringify(t))
    } else if (e.type === 'JSXExpressionContainer') {
      if (e.expression.type !== 'JSXEmptyExpression') parties.push(expression(source, e.expression))
    } else if (e.type === 'JSXSpreadChild') {
      parties.push(`...(${expression(source, e.expression)})`)
    } else {
      parties.push(balise(source, e))
    }
  }
  return parties.map((p) => `, ${p}`).join('')
}

function balise(source, n) {
  if (n.type === 'JSXFragment') {
    return `React.createElement(React.Fragment, null${enfantsJsx(source, n.children)})`
  }
  const ouverture = n.openingElement
  return (
    `React.createElement(${nomDeBalise(ouverture.name)}, ` +
    `${proprietes(source, ouverture.attributes)}${enfantsJsx(source, n.children)})`
  )
}

function nomsDeclares(declaration) {
  if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
    return declaration.id ? [declaration.id.name] : []
  }
  if (declaration.type === 'VariableDeclaration') {
    return declaration.declarations.filter((d) => d.id.type === 'Identifier').map((d) => d.id.name)
  }
  return []
}

/**
 * Compile une source COMPLÈTE. Rend le corps d'une fonction `(React, autowin) => composants` :
 * `code`, les noms déclarés au premier niveau (`noms`, dans l'ordre) et le composant exporté par
 * défaut (`defaut`), s'il y en a un. Une source qui ne s'analyse pas lève `SyntaxError`.
 */
export function compilerJsx(source) {
  const arbre = parse(source, { sourceType: 'module', plugins: ['jsx'] })
  const morceaux = []
  const noms = []
  let defaut = null
  const declarer = (declaration) => {
    morceaux.push(expression(source, declaration))
    noms.push(...nomsDeclares(declaration))
  }
  for (const instruction of arbre.program.body) {
    if (instruction.type === 'ImportDeclaration') continue
    if (instruction.type === 'ExportNamedDeclaration') {
      if (instruction.declaration) declarer(instruction.declaration)
      continue
    }
    if (instruction.type === 'ExportDefaultDeclaration') {
      const d = instruction.declaration
      if (d.type === 'Identifier') {
        defaut = d.name
      } else if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id) {
        declarer(d)
        defaut = d.id.name
      } else {
        morceaux.push(`const __defaut = ${expression(source, d)};`)
        noms.push('__defaut')
        defaut = '__defaut'
      }
      continue
    }
    declarer(instruction)
  }
  const uniques = [...new Set(noms)]
  // Le code du modèle dans son propre bloc : il peut redéclarer `useState` sans heurter le prélude.
  const code = `${PRELUDE}{\n${morceaux.join('\n')}\nreturn { ${uniques.join(', ')} };\n}`
  return { code, noms: uniques, defaut }
}

/** Les débuts de déclarations de premier niveau : une ligne qui commence en colonne 0. */
function coupures(source) {
  const positions = []
  const motif = /\n(?=[^\s}\])])/gu
  for (let m = motif.exec(source); m; m = motif.exec(source)) positions.push(m.index)
  return positions
}

/** Au-delà, une source en cours d'écriture attend le morceau suivant plutôt que d'essayer encore. */
const ESSAIS_MAX = 6

/**
 * La plus longue partie de `source`, encore en cours d'écriture, qui se compile : la source entière
 * si elle l'est déjà, sinon tout ce qui précède l'une des dernières déclarations commencées. `null`
 * tant qu'aucune déclaration n'est complète.
 */
export function prefixeCompilable(source) {
  try {
    return compilerJsx(source)
  } catch {
    // Coupée en plein milieu : normal pendant l'écriture, on recule à la déclaration précédente.
  }
  const positions = coupures(source)
  for (let i = positions.length - 1, essais = 0; i >= 0 && essais < ESSAIS_MAX; i--, essais++) {
    try {
      return compilerJsx(source.slice(0, positions[i]))
    } catch {
      // Cette coupe tombe encore dans une déclaration inachevée : on essaie la précédente.
    }
  }
  return null
}

const estUneSection = (nom) => /^Section(?:[A-Z0-9_]|$)/u.test(nom)

/**
 * Ce que la page affiche. Pendant l'écriture : les sections déjà finies, dans l'ordre. À la fin :
 * `App` (ou le composant exporté par défaut), à défaut les sections, à défaut le dernier composant
 * déclaré (nom en majuscule).
 */
export function aAfficher({ noms, defaut }, fin) {
  const sections = noms.filter(estUneSection)
  const app = noms.includes('App') ? 'App' : defaut
  if (!fin && sections.length > 0) return { app: null, sections }
  if (app) return { app, sections: [] }
  if (sections.length > 0 || !fin) return { app: null, sections }
  const dernier = [...noms].reverse().find((n) => /^[A-Z]/u.test(n))
  return { app: dernier ?? null, sections: [] }
}
