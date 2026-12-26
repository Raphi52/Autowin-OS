/**
 * UNE PROPOSITION /draft QUI EST UNE COLLECTION (un jeu d'icônes, une série de cartes, des avatars).
 *
 * Une proposition ne portait qu'un seul `html` : une série de dix icônes y devenait une image d'un
 * bloc, où l'on ne pouvait ni regarder un élément en grand, ni en garder trois sur dix, ni prendre
 * les autres dans une autre proposition. Elle déclare maintenant ses éléments à la place du `html` :
 *
 *   { "nom": "Trait fin", "colonnes": 4,
 *     "collection": [ { "nom": "Accueil", "html": "<svg …>" }, { "nom": "Réglages", "html": "…" } ] }
 *
 * `deplierCollections` en fait le `html` de la proposition (une grille nommée) : vignettes, états,
 * réglages, planche et contrôle de diversité la lisent alors comme n'importe quelle maquette. Le
 * script de la page ajoute les gestes sur la diapositive seule : cliquer un élément le garde, ⤢ le
 * montre en grand et fait défiler la série. Les éléments gardés se cumulent d'une proposition à
 * l'autre, et le message affiché est celui qui part dans la saisie.
 *
 * Un élément est un dessin (`html`), une image (`image` : un fichier, voir draft-collections-images.mjs)
 * ou un objet en volume (`scene3d`, voir draft-collections-3d.mjs). Chaque objet a SA scène, dans sa
 * case : jamais une scène commune, qui n'en montrerait qu'un alors qu'on peut en garder plusieurs.
 *
 * Sans `collection`, rien n'est ajouté : le carrousel reste octet pour octet le même.
 */

import { defautDeCode3d, scriptObjets3d, styleObjets3d } from './draft-collections-3d.mjs'

export const COLLECTION_MAX = 24
export const COLONNES_MAX = 8
const NOM_MAX = 40

const echapper = (texte) =>
  String(texte)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

export const propositionsAvecCollection = (propositions) =>
  Array.isArray(propositions) && propositions.some((p) => p?.collection !== undefined)

/** Les objets 3D de toutes les collections ; leur rang ici est le `data-ob` de leur case. */
const objets3d = (propositions) =>
  propositions.flatMap((p, i) =>
    (Array.isArray(p?.collection) ? p.collection : [])
      .filter((e) => e?.scene3d !== undefined)
      .map((e) => ({ n: i + 1, nom: String(e.nom).trim(), code: e.scene3d }))
  )

export const collectionsEnVolume = (propositions) =>
  Array.isArray(propositions) && objets3d(propositions).length > 0

const defautDeContenu = (e) => {
  const formes = ['html', 'image', 'scene3d'].filter((cle) => e?.[cle] !== undefined)
  if (formes.length !== 1) return 'un seul de « html », « image » ou « scene3d » attendu'
  const [forme] = formes
  if (typeof e[forme] !== 'string' || !e[forme].trim()) return `« ${forme} » manquant`
  if (forme === 'scene3d') {
    const defaut = defautDeCode3d(e.scene3d)
    return defaut && `« scene3d » : ${defaut}`
  }
  if (forme === 'image' && !/^data:image\/[\w.+-]+;base64,[\w+/=]+$/.test(e.image))
    return '« image » pas encore embarquée (chargerImages, draft-collections-images.mjs)'
  return null
}

/** Les raisons pour lesquelles ces collections ne peuvent pas s'afficher ; [] si aucune. */
export function verifierCollections(propositions) {
  const erreurs = []
  propositions.forEach((p, i) => {
    const rang = `proposition ${i + 1}`
    if (p?.collection === undefined) {
      if (p?.colonnes !== undefined) erreurs.push(`${rang} : « colonnes » sans « collection »`)
      return
    }
    if (p.html !== undefined)
      erreurs.push(`${rang} : « html » ou « collection », pas les deux — la série EST la maquette`)
    if (
      p.colonnes !== undefined &&
      !(Number.isInteger(p.colonnes) && p.colonnes >= 1 && p.colonnes <= COLONNES_MAX)
    )
      erreurs.push(`${rang} : « colonnes » : un entier de 1 à ${COLONNES_MAX}`)
    if (
      !Array.isArray(p.collection) ||
      p.collection.length < 2 ||
      p.collection.length > COLLECTION_MAX
    ) {
      erreurs.push(`${rang} : « collection » : de 2 à ${COLLECTION_MAX} éléments attendus`)
      return
    }
    const vus = new Set()
    p.collection.forEach((e, k) => {
      const nom = typeof e?.nom === 'string' ? e.nom.trim() : ''
      if (!nom || nom.length > NOM_MAX)
        erreurs.push(
          `${rang}, élément ${k + 1} : « nom » attendu, ${NOM_MAX} caractères au plus — c'est lui qui part dans le message`
        )
      else if (vus.has(nom)) erreurs.push(`${rang} : deux éléments nommés « ${nom} »`)
      vus.add(nom)
      const defaut = defautDeContenu(e)
      if (defaut) erreurs.push(`${rang}, élément ${k + 1} : ${defaut}`)
    })
  })
  return erreurs
}

const grille = ({ collection, colonnes }, contenu) => {
  // Au plus `colonnes` par ligne, moins quand la colonne du fil est étroite.
  const cran = colonnes
    ? ` style="--dk-col:max(84px,calc((100% - ${(colonnes - 1) * 8}px)/${colonnes}))"`
    : ''
  return `<div class="dk-serie"${cran}>${collection
    .map(
      ({ nom, ...e }) =>
        `<div class="dk-pc" data-piece="${echapper(nom.trim())}"><div class="dk-pv"><div class="dk-pi">${contenu({ nom, ...e })}</div></div><div class="dk-pn">${echapper(nom.trim())}</div></div>`
    )
    .join('')}</div>`
}

/** La même spécification, chaque collection valide devenue le `html` de sa proposition. */
export function deplierCollections(spec) {
  if (!propositionsAvecCollection(spec?.propositions)) return spec
  // Une image va dans le CSS, une seule fois : la vignette recopie le `html`, et la doublerait.
  const images = []
  let objet = 0
  const contenu = ({ nom, html, image, scene3d }) => {
    const titre = echapper(nom.trim())
    if (scene3d !== undefined)
      return `<canvas class="dk-ob" data-ob="${objet++}" role="img" aria-label="${titre}"></canvas>`
    if (image === undefined) return html
    if (!images.includes(image)) images.push(image)
    return `<img class="dk-im dk-im${images.indexOf(image)}" alt="${titre}">`
  }
  const propositions = spec.propositions.map((p) =>
    p?.collection !== undefined ? { ...p, html: grille(p, contenu) } : p
  )
  const css = images.map((uri, i) => `.dk-im${i}{content:url(${uri})}`)
  return {
    ...spec,
    propositions,
    ...(css.length ? { css: [...css, spec.css].filter(Boolean).join('\n') } : {})
  }
}

/** Le récapitulatif des éléments gardés, toutes propositions confondues ; caché tant qu'il est vide. */
export const panneauCollections = () =>
  '<div class="dkc-pz" hidden><output></output><div class="dkc-pzb">' +
  '<button type="button" data-verbe="Affiner avec">Affiner avec ces éléments</button>' +
  '<button type="button" data-verbe="Implémenter">Implémenter ces éléments</button>' +
  '<button type="button" data-vider>Tout décocher</button></div></div>'

/** La grille elle-même : aussi utilisée par la planche de relecture, sans le carrousel. */
export function styleSerie() {
  return `
.dk-serie{display:grid;grid-template-columns:repeat(auto-fill,minmax(var(--dk-col,118px),1fr));gap:8px}
.dk-pc{position:relative;min-width:0;display:flex;flex-direction:column;flex-wrap:nowrap;box-sizing:border-box;padding:8px;border:1px solid transparent;border-radius:10px;background:linear-gradient(var(--dk-gris,transparent),var(--dk-gris,transparent)) padding-box}
.dk-pv{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;flex-wrap:nowrap;justify-content:center}
.dk-pi>*{margin-inline:auto}
.dk-pi>svg,.dk-pi>img{display:block;max-width:100%}
.dk-pn{margin-top:6px;font-size:11.5px;line-height:1.3;text-align:center;overflow-wrap:anywhere;color:var(--dk-dim,var(--text-dim))}`
}

/** Le script qui dessine les objets 3D de ces collections. */
export const scriptVolume = (spec) => scriptObjets3d(objets3d(spec.propositions), spec.outils3d)

/** Les gestes et le récapitulatif. Aplats en `background-image` (thème clair, voir draft-carrousel.mjs). */
export function styleCollections() {
  return `${styleSerie()}${styleObjets3d()}
.dkc-seul .dk-im{max-height:340px;object-fit:contain}
.dkc-sl .dk-pc{padding-top:31px;cursor:pointer}
.dkc-sl .dk-pc:hover .dk-pn{color:var(--dk-texte)}
.dkc-sl .dk-pc.dkc-garde{background:linear-gradient(var(--dk-gris-clair),var(--dk-gris-clair)) padding-box,var(--dk-nacre) border-box}
.dkc-pg,.dkc-px,.dkc-pf button,.dkc-pzb button{border:0;font:inherit;color:var(--dk-texte);cursor:pointer;background-image:linear-gradient(var(--dk-gris-clair),var(--dk-gris-clair))}
.dkc-pg,.dkc-px{position:absolute;top:5px;z-index:2;display:flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border-radius:7px;font-size:13px;line-height:1}
.dkc-pg{left:5px;border:1px solid transparent;background:linear-gradient(var(--dk-plaque),var(--dk-plaque)) padding-box,linear-gradient(var(--dk-pale),var(--dk-pale)) border-box}
.dkc-px{right:5px}
.dkc-pg svg{width:12px;height:12px;opacity:0}
.dkc-pg[aria-pressed=true]{background:var(--dk-degrade) border-box}
.dkc-pg[aria-pressed=true] svg{opacity:1}
.dkc-pf{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px;font-size:12.5px;color:var(--dk-dim)}
.dkc-pf[hidden],.dkc-pz[hidden]{display:none}
.dkc-pf button{min-height:26px;padding:0 10px;border-radius:999px;font-size:12px}
.dkc-pf b{color:var(--dk-texte)}
.dk-serie.dkc-seul{display:block}
.dkc-seul .dk-pc{display:none}
.dkc-seul .dk-pc.dkc-vu{display:flex;min-height:220px;padding:34px 12px 12px}
.dkc-seul .dkc-px{display:none}
.dkc-pz{flex:0 0 100%;min-width:0;margin-top:10px;padding:8px 10px;box-sizing:border-box;border-radius:10px;background-image:linear-gradient(var(--dk-gris),var(--dk-gris))}
.dkc-pz output{display:block;color:var(--dk-texte);font-size:12.5px;overflow-wrap:anywhere}
.dkc-pzb{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.dkc-pzb button{min-height:32px;padding:0 14px;border-radius:999px;font-size:12.5px;font-weight:600}
.dkc-pzb button:first-child{background-image:var(--dk-degrade);color:#ffffff;-webkit-text-fill-color:#ffffff}`
}

/**
 * Le script de la page. Les boutons sont posés sur la diapositive seule : la vignette est une copie du
 * même `html`, elle ne doit porter ni bouton ni sélection. Le choix est retenu par la page, que
 * le fil démonte loin de l'écran quand elle est en 3D. Le message porte les réglages des propositions citées.
 */
export const SCRIPT_COLLECTIONS = `;(() => {
  const panneau = document.querySelector('.dkc-pz')
  if (!panneau) return
  const CLE = 'dkc-pieces'
  const COCHE = '<svg viewBox="0 0 10 10"><path d="M2 5l2 2 4-4" fill="none" stroke="#ffffff" stroke-width="1.8"/></svg>'
  const gardes = new Set()
  const series = []
  const bouton = (classe, texte, titre) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = classe
    b.innerHTML = texte
    if (titre) { b.title = titre; b.setAttribute('aria-label', titre) }
    return b
  }
  const message = (verbe) => {
    const parts = []
    const valeurs = []
    for (const s of series) {
      const noms = s.pieces.filter((p) => gardes.has(p.cle)).map((p) => p.nom)
      if (!noms.length) continue
      parts.push(noms.join(' + ') + ' de la ' + s.n + ' · ' + s.nom)
      if (s.diapo.dataset.reglages) valeurs.push('la ' + s.n + ' : ' + s.diapo.dataset.reglages)
    }
    return verbe + ' les éléments : ' + parts.join(' ; ') + (valeurs.length ? ' — ' + valeurs.join(' ; ') : '')
  }
  const actualiser = () => {
    for (const s of series)
      for (const p of s.pieces) {
        const oui = gardes.has(p.cle)
        p.el.classList.toggle('dkc-garde', oui)
        p.garder.setAttribute('aria-pressed', String(oui))
      }
    panneau.hidden = !gardes.size
    panneau.querySelector('output').textContent = gardes.size ? message('Affiner avec') : ''
    try { localStorage.setItem(CLE, JSON.stringify([...gardes])) } catch { /* sans stockage, le choix vit le temps de la page */ }
  }
  const basculer = (p) => {
    if (!gardes.delete(p.cle)) gardes.add(p.cle)
    actualiser()
  }
  for (const grille of document.querySelectorAll('.dkc-sl .dk-serie')) {
    const diapo = grille.closest('.dkc-sl')
    const s = {
      diapo,
      n: diapo.querySelector('.dkc-no').textContent,
      nom: diapo.querySelector('.dkc-nm').textContent,
      pieces: [],
      vue: -1
    }
    const barre = document.createElement('div')
    barre.className = 'dkc-pf'
    barre.hidden = true
    const avant = bouton('', '‹', 'Élément précédent')
    const apres = bouton('', '›', 'Élément suivant')
    const lu = document.createElement('span')
    const tout = bouton('', 'Toute la série')
    barre.append(avant, lu, apres, tout)
    grille.before(barre)
    const montrer = (rang) => {
      if (s.vue >= 0) {
        s.pieces[s.vue].el.classList.remove('dkc-vu')
        s.pieces[s.vue].el.querySelector('.dk-pi').style.zoom = ''
      }
      s.vue = rang
      grille.classList.toggle('dkc-seul', s.vue >= 0)
      barre.hidden = s.vue < 0
      if (s.vue < 0) return
      const p = s.pieces[s.vue]
      p.el.classList.add('dkc-vu')
      lu.textContent = s.vue + 1 + ' / ' + s.pieces.length + ' · '
      const nom = document.createElement('b')
      nom.textContent = p.nom
      lu.append(nom)
      // Agrandi à la place disponible : une icône de 40 px reste sinon une icône de 40 px.
      const contenu = p.el.querySelector('.dk-pi')
      const plage = document.createRange()
      plage.selectNodeContents(contenu)
      const r = plage.getBoundingClientRect()
      if (r.width && r.height)
        contenu.style.zoom = Math.max(1, Math.min(4, contenu.clientWidth / r.width, 340 / r.height))
    }
    const pas = (sens) => montrer((s.vue + sens + s.pieces.length) % s.pieces.length)
    avant.addEventListener('click', () => pas(-1))
    apres.addEventListener('click', () => pas(1))
    tout.addEventListener('click', () => montrer(-1))
    grille.querySelectorAll('.dk-pc').forEach((el, rang) => {
      const nom = el.dataset.piece
      const p = { el, nom, cle: s.n + '|' + nom, garder: bouton('dkc-pg', COCHE, 'Garder ' + nom) }
      const grand = bouton('dkc-px', '⤢', 'Voir ' + nom + ' en grand')
      grand.addEventListener('click', (e) => { e.stopPropagation(); montrer(rang) })
      // Le bouton « Garder » n'a pas d'écouteur : son clic remonte à l'élément, comme tout le reste.
      el.addEventListener('click', () => basculer(p))
      el.append(p.garder, grand)
      s.pieces.push(p)
    })
    series.push(s)
  }
  try {
    const connus = new Set(series.flatMap((s) => s.pieces.map((p) => p.cle)))
    for (const cle of JSON.parse(localStorage.getItem(CLE) || '[]')) if (connus.has(cle)) gardes.add(cle)
  } catch { /* choix retenu illisible : on repart de rien */ }
  for (const b of panneau.querySelectorAll('button'))
    b.addEventListener('click', () => {
      if (b.dataset.verbe) window.autowin.remplirSaisie(message(b.dataset.verbe))
      else { gardes.clear(); actualiser() }
    })
  // Un réglage bougé, ou remis à l'origine d'un clic, change le message : il reste celui qui part.
  const racine = document.querySelector('.dkc-w')
  racine.addEventListener('input', actualiser)
  racine.addEventListener('click', actualiser)
  actualiser()
})()`
