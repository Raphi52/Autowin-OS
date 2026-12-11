/**
 * MODÈLES DE RÉPONSE — l'apparence d'une réponse du chat, assemblée à partir de gabarits tout faits.
 *
 * Pourquoi : une page React écrite à la main coûtait en moyenne 10 791 caractères (16 pages relevées
 * le 02/12/2026), dont 254 `style={{…}}` et 39 débuts de section recopiés. Avec l'outil
 * `composer_reponse`, le modèle ne donne que le CONTENU : une liste ordonnée de blocs
 * `{ modele, …champs }`. Ce module dit quels modèles existent, refuse un bloc mal formé avec un
 * message qui nomme le bloc et le champ (le modèle corrige avant que l'utilisateur ne voie rien), et
 * écrit la page React que le fil affiche. Chaque bloc y devient un `<autowin.Modele bloc={…} />`,
 * rendu dans la page isolée par `src/renderer/scene-3d/modeles-page.mjs`.
 *
 * Ce qui n'a pas de modèle s'écrit en bloc `libre` : du JSX (`jsx`) ou des composants entiers
 * (`code`), posés tels quels dans la page, à leur place dans l'ordre des blocs.
 */

export type TypeDeChamp = 'texte' | 'liste' | 'nombre' | 'oui-non' | 'objet'

export interface ChampDeModele {
  type: TypeDeChamp
  obligatoire?: boolean
  /** Ce que le modèle doit y mettre, en quelques mots : recopié dans la description de l'outil. */
  aide: string
}

export interface ModeleDeReponse {
  /** À quoi sert le modèle, en quelques mots. */
  role: string
  champs: Readonly<Record<string, ChampDeModele>>
  /** Un bloc complet et valide : sert aux tests (chaque modèle se rend sans erreur). */
  exemple: Readonly<Record<string, unknown>>
}

const TITRE: ChampDeModele = { type: 'texte', aide: 'surtitre de la section' }

export const MODELES_DE_REPONSE: Readonly<Record<string, ModeleDeReponse>> = {
  entete: {
    role: 'en-tête de la réponse',
    champs: {
      titre: { type: 'texte', obligatoire: true, aide: 'la phrase qui dit le résultat' },
      surtitre: { type: 'texte', aide: 'sujet, en petites capitales' },
      sous: { type: 'texte', aide: 'date, source, version' }
    },
    exemple: {
      modele: 'entete',
      surtitre: 'Recette du 02/12',
      titre: 'Les **13 options** se choisissent à nouveau',
      sous: 'main `e14e9de`'
    }
  },
  chiffres: {
    role: 'rangée de chiffres clés',
    champs: {
      titre: TITRE,
      chiffres: {
        type: 'liste',
        obligatoire: true,
        aide: '[valeur, libellé, ton?, détail?] ou {valeur, libelle, unite, detail, ton}'
      }
    },
    exemple: {
      modele: 'chiffres',
      chiffres: [
        ['491/491', 'tests unitaires', 'ok'],
        [12.5, 'secondes', '', 'médiane']
      ]
    }
  },
  texte: {
    role: 'paragraphe, avec statut facultatif',
    champs: {
      titre: TITRE,
      statut: { type: 'texte', aide: 'ok|ko|attention, ou ok:mot affiché' },
      texte: { type: 'texte', obligatoire: true, aide: 'lignes ; « - » en tête fait une liste' }
    },
    exemple: {
      modele: 'texte',
      titre: 'Correction 1',
      statut: 'ok:corrigé',
      texte: 'Le choix est gardé · `Choix.cs`\n- premier point\n- second point'
    }
  },
  statuts: {
    role: 'lignes libellé → valeur colorée (preuves, contrôles)',
    champs: {
      titre: TITRE,
      lignes: { type: 'liste', obligatoire: true, aide: '[libellé, valeur, ton?]' }
    },
    exemple: {
      modele: 'statuts',
      titre: 'Preuves',
      lignes: [
        ['Tests unitaires', '491/491', 'ok'],
        ['Journal.cs:59', 'non corrigé', 'attention']
      ]
    }
  },
  tableau: {
    role: 'tableau triable (autowin.Tableau)',
    champs: {
      titre: TITRE,
      lignes: { type: 'liste', obligatoire: true, aide: 'objets {colonne: valeur}' },
      colonnes: { type: 'liste', aide: "['cle'] ou [{cle, titre, unite}]" },
      filtre: { type: 'oui-non', aide: 'champ de recherche' },
      tri: { type: 'objet', aide: '{cle, sens: croissant|decroissant}' },
      memoire: { type: 'texte', aide: 'garde tri et filtre d’une page à la suivante' }
    },
    exemple: {
      modele: 'tableau',
      lignes: [
        { ville: 'Lyon', ventes: 120 },
        { ville: 'Brest', ventes: 9 }
      ],
      filtre: true
    }
  },
  graphique: {
    role: 'graphique (autowin.graphique)',
    champs: {
      titre: TITRE,
      type: { type: 'texte', obligatoire: true, aide: 'barres|lignes|aires|secteurs|points' },
      categories: { type: 'liste', obligatoire: true, aide: 'libellés' },
      valeurs: { type: 'liste', obligatoire: true, aide: 'les nombres' },
      unite: { type: 'texte', aide: 'unité des valeurs' },
      hauteur: { type: 'nombre', aide: 'en pixels, 120 à 900' }
    },
    exemple: {
      modele: 'graphique',
      type: 'barres',
      categories: ['lun', 'mar'],
      valeurs: [3, 5],
      unite: 'runs'
    }
  },
  etapes: {
    role: 'déroulé vertical à points de statut',
    champs: {
      titre: TITRE,
      etapes: { type: 'liste', obligatoire: true, aide: '[titre, détail?, ton?]' }
    },
    exemple: {
      modele: 'etapes',
      etapes: [
        ['Rouge reproduit', '4 échecs', 'ok'],
        ['Reste', '`Journal.cs:59`', 'attention']
      ]
    }
  },
  code: {
    role: 'extrait de code ou commande',
    champs: {
      titre: TITRE,
      code: { type: 'texte', obligatoire: true, aide: 'le texte, tel quel' },
      langage: { type: 'texte', aide: 'nom affiché' }
    },
    exemple: { modele: 'code', langage: 'bash', code: 'npm run typecheck' }
  },
  liens: {
    role: 'liens vers la suite (chaque clic t’envoie son libellé)',
    champs: {
      titre: TITRE,
      liens: { type: 'liste', obligatoire: true, aide: 'libellés explicites et autonomes' }
    },
    exemple: { modele: 'liens', liens: ['Détail de la correction 2', 'Comparer avec la veille'] }
  },
  onglets: {
    role: 'onglets, chacun avec ses blocs',
    champs: {
      onglets: { type: 'liste', obligatoire: true, aide: '[{titre, blocs: [...]}]' },
      memoire: { type: 'texte', aide: 'garde l’onglet ouvert' }
    },
    exemple: {
      modele: 'onglets',
      onglets: [
        { titre: 'Résumé', blocs: [{ modele: 'texte', texte: 'Tout est vert.' }] },
        { titre: 'Détail', blocs: [{ modele: 'code', code: 'ok' }] }
      ]
    }
  },
  colonnes: {
    role: 'blocs côte à côte (passent à la ligne si la colonne est étroite)',
    champs: {
      colonnes: { type: 'liste', obligatoire: true, aide: '[[blocs], [blocs]]' }
    },
    exemple: {
      modele: 'colonnes',
      colonnes: [
        [{ modele: 'texte', titre: 'Avant', texte: 'lent' }],
        [{ modele: 'texte', titre: 'Après', texte: 'rapide' }]
      ]
    }
  },
  cloture: {
    role: 'les rubriques de fin d’un tour qui a agi',
    champs: {
      fait: { type: 'liste', obligatoire: true, aide: 'actions faites, avec leur preuve' },
      maintenant: { type: 'texte', obligatoire: true, aide: 'état présent' },
      reste: { type: 'texte', obligatoire: true, aide: 'reste à faire' },
      eclaircir: { type: 'liste', aide: '1 à 3 questions' },
      recommande: { type: 'texte', obligatoire: true, aide: 'une seule prochaine action' }
    },
    exemple: {
      modele: 'cloture',
      fait: ['Test rouge puis vert (`npx vitest run x.test.ts`)'],
      maintenant: 'Corrigé dans la copie de travail.',
      reste: 'Rien.',
      recommande: 'Relire la capture.'
    }
  },
  libre: {
    role: 'ce qu’aucun modèle ne fait : ton propre JSX',
    champs: {
      jsx: { type: 'texte', aide: 'du JSX, par ex. <svg>…</svg>' },
      code: {
        type: 'texte',
        aide: 'des déclarations (function Carte() {…}), hooks et autowin.* disponibles'
      },
      composant: { type: 'texte', aide: 'le composant de `code` à afficher (défaut : le dernier)' }
    },
    exemple: { modele: 'libre', jsx: '<p style={{ fontSize: 13 }}>Fait <b>main</b>.</p>' }
  }
}

/** Au-delà, la page n'est plus un assemblage lisible : refus nommé. */
export const BLOCS_MAX = 80
export const PROFONDEUR_MAX = 3

/** Noms que la page générée déclare elle-même : un bloc libre ne peut pas les redéclarer. */
export const NOMS_RESERVES = /^(App|LIBRES|Section\d+|Libre\d+)$/u

export type Bloc = Record<string, unknown> & { modele: string }

export type BlocsLus = { ok: true; blocs: Bloc[] } | { ok: false; erreurs: string[] }

const estObjet = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

function typeLu(valeur: unknown): TypeDeChamp | 'autre' {
  if (typeof valeur === 'string') return 'texte'
  if (typeof valeur === 'number' && Number.isFinite(valeur)) return 'nombre'
  if (typeof valeur === 'boolean') return 'oui-non'
  if (Array.isArray(valeur)) return 'liste'
  if (estObjet(valeur)) return 'objet'
  return 'autre'
}

const NOMS_DES_TYPES: Record<TypeDeChamp, string> = {
  texte: 'un texte',
  liste: 'une liste',
  nombre: 'un nombre',
  'oui-non': 'true ou false',
  objet: 'un objet'
}

/**
 * Les blocs tels que l'outil les reçoit : une liste, ou son texte JSON (chemin `<cmd>`, ou modèle
 * qui l'a mise entre guillemets). Chaque erreur nomme le bloc par sa place (« bloc 3 », « bloc 2.1 »).
 */
export function lireBlocs(entree: unknown): BlocsLus {
  let liste = entree
  if (typeof entree === 'string') {
    try {
      liste = JSON.parse(entree)
    } catch {
      return { ok: false, erreurs: ['`blocs` n’est ni une liste ni du JSON lisible'] }
    }
  }
  if (!Array.isArray(liste) || liste.length === 0)
    return { ok: false, erreurs: ['`blocs` doit être une liste non vide de { modele, …champs }'] }
  const erreurs: string[] = []
  const compte = { n: 0 }
  liste.forEach((bloc, i) => verifierBloc(bloc, String(i + 1), 1, erreurs, compte))
  if (compte.n > BLOCS_MAX)
    erreurs.push(`${compte.n} blocs : au plus ${BLOCS_MAX}, sous-blocs compris`)
  return erreurs.length > 0 ? { ok: false, erreurs } : { ok: true, blocs: liste as Bloc[] }
}

function verifierBloc(
  bloc: unknown,
  place: string,
  profondeur: number,
  erreurs: string[],
  compte: { n: number }
): void {
  compte.n += 1
  const nom = `bloc ${place}`
  if (!estObjet(bloc)) {
    erreurs.push(`${nom} : un objet { modele, …champs } est attendu`)
    return
  }
  const modele = MODELES_DE_REPONSE[String(bloc.modele)]
  if (!modele) {
    erreurs.push(
      `${nom} : modèle « ${String(bloc.modele)} » inconnu — modèles : ${Object.keys(MODELES_DE_REPONSE).join(', ')}`
    )
    return
  }
  const ici = `${nom} (${String(bloc.modele)})`
  for (const cle of Object.keys(bloc)) {
    if (cle === 'modele') continue
    const champ = modele.champs[cle]
    if (!champ) {
      erreurs.push(
        `${ici} : champ « ${cle} » inconnu — champs : ${Object.keys(modele.champs).join(', ')}`
      )
      continue
    }
    const lu = typeLu(bloc[cle])
    // Un nombre là où un texte est attendu (une valeur écrite sans guillemets) se lit sans peine.
    const accepte = lu === champ.type || (champ.type === 'texte' && lu === 'nombre')
    if (!accepte) erreurs.push(`${ici} : « ${cle} » doit être ${NOMS_DES_TYPES[champ.type]}`)
  }
  for (const [cle, champ] of Object.entries(modele.champs))
    if (champ.obligatoire && (bloc[cle] === undefined || bloc[cle] === ''))
      erreurs.push(`${ici} : « ${cle} » manque (${champ.aide})`)

  if (bloc.modele === 'libre') {
    const jsx = typeof bloc.jsx === 'string' && bloc.jsx.trim() !== ''
    const code = typeof bloc.code === 'string' && bloc.code.trim() !== ''
    if (jsx === code) erreurs.push(`${ici} : donne soit « jsx », soit « code »`)
    if (bloc.composant !== undefined && !code)
      erreurs.push(`${ici} : « composant » ne sert qu’avec « code »`)
    return
  }
  const sousBlocs = (liste: unknown, ou: string): void => {
    if (profondeur >= PROFONDEUR_MAX) {
      erreurs.push(`${ou} : trop d’imbrication (au plus ${PROFONDEUR_MAX} niveaux)`)
      return
    }
    if (!Array.isArray(liste) || liste.length === 0) {
      erreurs.push(`${ou} : une liste non vide de blocs est attendue`)
      return
    }
    liste.forEach((sous, i) =>
      verifierBloc(sous, `${place}.${i + 1}`, profondeur + 1, erreurs, compte)
    )
  }
  if (bloc.modele === 'onglets' && Array.isArray(bloc.onglets))
    bloc.onglets.forEach((onglet, i) => {
      const ou = `${ici} onglet ${i + 1}`
      if (!estObjet(onglet) || typeof onglet.titre !== 'string')
        erreurs.push(`${ou} : { titre, blocs } est attendu`)
      else sousBlocs(onglet.blocs, ou)
    })
  if (bloc.modele === 'colonnes' && Array.isArray(bloc.colonnes))
    bloc.colonnes.forEach((colonne, i) => sousBlocs(colonne, `${ici} colonne ${i + 1}`))
}

/** Parcourt les blocs dans l'ordre d'affichage, sous-blocs compris. */
export function parcourirBlocs(blocs: Bloc[], visite: (bloc: Bloc) => void): void {
  for (const bloc of blocs) {
    visite(bloc)
    if (bloc.modele === 'onglets' && Array.isArray(bloc.onglets))
      for (const onglet of bloc.onglets) parcourirBlocs((onglet as { blocs: Bloc[] }).blocs, visite)
    if (bloc.modele === 'colonnes' && Array.isArray(bloc.colonnes))
      for (const colonne of bloc.colonnes) parcourirBlocs(colonne as Bloc[], visite)
  }
}

/**
 * La page React des blocs. `nomDuLibre` donne, pour un bloc `code`, le composant qu'il déclare et
 * qu'il faut afficher (lu par l'appelant, qui analyse le code) ; un bloc `jsx` devient `LibreN`.
 *
 * Forme de la page : les blocs libres d'abord (leurs déclarations, telles quelles), puis `LIBRES`
 * qui les nomme, une `SectionN` par bloc de premier niveau, et `App`. Chaque section rend
 * `<autowin.Modele>` avec le bloc en JSON : un bloc libre y est remplacé par `{ ref: nom }`.
 */
export function pageDesBlocs(blocs: Bloc[], nomDuLibre: (bloc: Bloc) => string): string {
  const declarations: string[] = []
  const refs = new Map<Bloc, string>()
  let n = 0
  parcourirBlocs(blocs, (bloc) => {
    if (bloc.modele !== 'libre') return
    if (typeof bloc.jsx === 'string' && bloc.jsx.trim() !== '') {
      n += 1
      const nom = `Libre${n}`
      declarations.push(`function ${nom}() {\n  return (\n<>\n${bloc.jsx.trim()}\n</>\n  )\n}`)
      refs.set(bloc, nom)
    } else {
      declarations.push(String(bloc.code).trim())
      refs.set(bloc, nomDuLibre(bloc))
    }
  })
  const pourLaPage = (bloc: Bloc): Record<string, unknown> => {
    const ref = refs.get(bloc)
    if (ref) return { modele: 'libre', ref }
    if (bloc.modele === 'onglets' && Array.isArray(bloc.onglets))
      return {
        ...bloc,
        onglets: bloc.onglets.map((o) => ({
          ...(o as object),
          blocs: (o as { blocs: Bloc[] }).blocs.map(pourLaPage)
        }))
      }
    if (bloc.modele === 'colonnes' && Array.isArray(bloc.colonnes))
      return { ...bloc, colonnes: bloc.colonnes.map((c) => (c as Bloc[]).map(pourLaPage)) }
    return bloc
  }
  const noms = [...new Set(refs.values())]
  const libres = noms.length > 0 ? ' libres={LIBRES}' : ''
  const sections = blocs.map(
    (bloc, i) =>
      `function Section${i + 1}() {\n  return <autowin.Modele bloc={${JSON.stringify(pourLaPage(bloc))}}${libres}${i === 0 ? ' premier' : ''} />\n}`
  )
  return [
    ...declarations,
    ...(noms.length > 0 ? [`const LIBRES = { ${noms.join(', ')} }`] : []),
    ...sections,
    `function App() {\n  return (\n    <>\n${blocs.map((_, i) => `      <Section${i + 1} />`).join('\n')}\n    </>\n  )\n}`
  ].join('\n\n')
}

/** La ligne de chaque modèle pour la description de l'outil : `nom (champ*: aide ; …) — rôle`. */
export function resumeDesModeles(): string {
  return Object.entries(MODELES_DE_REPONSE)
    .map(([nom, m]) => {
      const champs = Object.entries(m.champs)
        .map(([cle, c]) => `${cle}${c.obligatoire ? '*' : ''}: ${c.aide}`)
        .join(' ; ')
      return `${nom} (${champs}) — ${m.role}`
    })
    .join('\n')
}
