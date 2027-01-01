/**
 * TRI PAR GLISSEMENT (/swipe) : une page du fil qui montre des propositions UNE PAR UNE. À droite on garde,
 * à gauche on refuse ; les deux listes se remplissent dessous, un clic sur une miniature remet sa carte en grand
 * pour la rejuger, puis un bouton pose le tri dans la saisie. Chaque carte peut recevoir une remarque écrite,
 * gardée ou refusée : elle part dans le message (« Remarque « nom » : … ») et reste dans liste.json.
 *
 * Usage :
 *   node scripts/swipe.mjs <cartes.json> [--out <tour.md>]     fabrique la page (à poser par `montrer_bloc`)
 *   node scripts/swipe.mjs <cartes.json> --noter "<message>"   range le tri reçu dans liste.json
 *
 * cartes.json : { "titre", "fond"?, "css"?, "cartes": [ { "nom", "resume"?, "image" | "html" } ] }
 *   - 2 à 150 cartes, TOUTES dans la même page ; noms uniques, sans « ; » ni « — » (ils séparent les noms dans le message) ;
 *   - `image` : fichier, chemin relatif au JSON, réduit et embarqué ; `html` : maquette sans script ;
 *   - `fond` (« #a99be8 ») : couleur derrière les images transparentes. Sans elle, un contour noir se perd dans un
 *     thème sombre et l'image, bien plus lourde, est réduite davantage.
 * liste.json, à côté de cartes.json, garde le tri de TOUTES les fournées : une carte déjà triée n'est pas
 * reproposée (refus, code 2). Un nouveau message qui la nomme dans l'autre camp l'y déplace.
 *
 * Codes de sortie : 0 fait · 2 usage, cartes ou message refusés (raisons sur stderr).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chargerImages } from './draft-collections-images.mjs'

/** Limite d'une page du fil (MAX_PAGE_INTERACTIVE_CHARS, src/shared/scene-3d.ts). */
export const PAGE_MAX = 2_000_000
/** Place des images : le reste va à la page et aux textes des cartes. */
const BUDGET_IMAGES = 1_850_000
export const CARTES_MAX = 150
const NOM_MAX = 60

const echapper = (t) =>
  String(t).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
  )

export function verifierCartes(spec, liste = { gardes: [], refuses: [] }) {
  const erreurs = []
  const cartes = Array.isArray(spec?.cartes) ? spec.cartes : []
  if (typeof spec?.titre !== 'string' || !spec.titre.trim()) erreurs.push('« titre » manquant')
  if (cartes.length < 2 || cartes.length > CARTES_MAX)
    erreurs.push(`${cartes.length} carte(s) : il en faut 2 à ${CARTES_MAX}`)
  if (spec?.fond !== undefined && !/^#[0-9a-f]{6}$/i.test(spec.fond))
    erreurs.push('« fond » : une couleur « #rrggbb » attendue')
  const vus = new Set()
  const tries = new Set([...liste.gardes, ...liste.refuses].map((c) => c.nom))
  cartes.forEach((c, i) => {
    const nom = typeof c?.nom === 'string' ? c.nom : ''
    const ou = `carte ${i + 1} « ${nom} »`
    if (!nom || nom !== nom.trim().replace(/\s+/g, ' ') || nom.length > NOM_MAX)
      erreurs.push(`${ou} : nom vide, trop long (${NOM_MAX} au plus) ou espaces en trop`)
    if (/[;—]/.test(nom)) erreurs.push(`${ou} : « ; » et « — » sont interdits dans un nom`)
    if (vus.has(nom)) erreurs.push(`${ou} : nom en double`)
    vus.add(nom)
    if (tries.has(nom)) erreurs.push(`${ou} : déjà triée dans liste.json`)
    if ((typeof c?.image === 'string') === (typeof c?.html === 'string'))
      erreurs.push(`${ou} : donne « image » ou « html », un seul des deux`)
    if (/<\/?(?:script|style)\b/i.test(c?.html ?? ''))
      erreurs.push(`${ou} : ni <script> ni <style> dans « html » (le CSS va dans « css »)`)
  })
  return erreurs
}

const CSS = `
.tr{--trait:color-mix(in srgb,var(--text) 16%,transparent);max-width:600px;height:max(320px,min(900px,var(--aw-hauteur-fil,900px)));margin:0 auto;font-size:14px;line-height:1.45;user-select:none;container-type:size}
.tr-corps{display:grid;height:100%;grid-template:"haut" auto "jauge" auto "pile" minmax(0,1fr) "note" auto "gestes" auto "listes" 24% "envoi" auto/minmax(0,1fr)}
.tr-haut{grid-area:haut}.tr-jauge{grid-area:jauge}.tr-pile{grid-area:pile}.tr-note{grid-area:note}.tr-gestes{grid-area:gestes}.tr-listes{grid-area:listes}.tr-envoi{grid-area:envoi}
.tr-haut{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.tr-jauge{display:flex;gap:min(4px,calc(120px/var(--tr-n)));margin:8px 0 4px}
.tr-jauge i{flex:1;height:4px;border-radius:4px;background:var(--trait)}
.tr-jauge i.oui{background:var(--ok)}
.tr-jauge i.non{background:var(--err)}
.tr-jauge i.ici{background:var(--gold-clair)}
.tr-pile{position:relative;overflow:hidden}
.tr-carte,.tr-dessous{position:absolute;inset:10px 0 20px;width:min(400px,86%);margin:0 auto;box-sizing:border-box;border-radius:24px;background:var(--tr-fond,var(--bg-1,Canvas));color:var(--tr-encre,var(--text));border:1px solid var(--trait)}
.tr-dessous{transform:translateY(23px) scale(.95);opacity:.45}
.tr-carte{display:flex;flex-direction:column;overflow:hidden;cursor:grab;touch-action:pan-y}
.tr-carte:active{cursor:grabbing}
.tr-carte.part{transition:transform .28s ease-out,opacity .28s;pointer-events:none}
.tr-carte.revient{transition:transform .2s ease-out}
.tr-carte.arrive{animation:tr-arrive .22s ease-out}
.tr-carte.remonte{animation:tr-remonte .28s ease-out}
@keyframes tr-arrive{from{transform:translateY(23px) scale(.95)}}
@keyframes tr-remonte{from{transform:translateY(220px) scale(.3);opacity:0}}
.tr-visuel{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden;padding:12px 12px 0}
.tr-visuel img{width:100%;height:100%;object-fit:contain;pointer-events:none}
.tr-maquette{flex:none;align-self:flex-start;display:flex;align-items:safe center;justify-content:safe center;width:100%;height:100%;transform-origin:0 0}
.tr-visuel:has(.tr-maquette){justify-content:flex-start}
.tr-texte{padding:8px 20px 18px;text-align:center}
.tr-nom{font-size:24px;line-height:1.2;font-weight:800;letter-spacing:-.01em}
.tr-resume{margin-top:4px;opacity:.85}
.tr-avis{position:absolute;top:22px;padding:4px 14px;border-radius:999px;font-size:18px;font-weight:800;color:#fff;opacity:0;pointer-events:none}
.tr-avis.oui{left:18px;background:#16794a;transform:rotate(-8deg)}
.tr-avis.non{right:18px;background:#b3261e;transform:rotate(8deg)}
.tr button{font:inherit;color:var(--text);background:transparent;border:1px solid var(--trait);cursor:pointer;transition:transform .12s,border-color .12s}
.tr button:hover:not(:disabled){border-color:currentColor}
.tr button:active:not(:disabled){transform:scale(.94)}
.tr button:focus-visible{outline:2px solid var(--gold-clair);outline-offset:2px}
.tr button:disabled{opacity:.35;cursor:default}
.tr-gestes{display:flex;justify-content:center;align-items:flex-start;gap:26px}
.tr-geste{display:flex;flex-direction:column;align-items:center;gap:4px;width:64px;font-size:12px;color:var(--text-dim)}
.tr .tr-geste button{display:grid;place-items:center;width:60px;height:60px;padding:0;border-radius:50%;border-width:2px}
.tr-geste svg{width:26px;height:26px;fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
.tr .tr-geste #tr-retour{width:44px;height:44px;margin:8px 0}
.tr-geste #tr-retour svg{width:18px;height:18px}
.tr #tr-non{color:var(--err);border-color:currentColor}
.tr #tr-oui{color:var(--ok);border-color:currentColor}
.tr #tr-oui svg{fill:currentColor}
.tr button[aria-pressed=true]{outline:3px solid currentColor;outline-offset:3px}
.tr-note{display:block;box-sizing:border-box;width:min(400px,86%);margin:0 auto 14px;padding:9px 16px;font:inherit;color:var(--text);background:transparent;border:1px solid var(--trait);border-radius:999px;user-select:text}
.tr-note::placeholder{color:var(--text-dim);opacity:1}
.tr-note:focus{outline:2px solid var(--gold-clair);outline-offset:1px}
.tr-note:disabled{opacity:.35}
.tr-listes{display:grid;grid-template-columns:1fr 1fr;gap:20px;min-height:0;margin:12px 0 10px}
.tr-listes>div{display:flex;flex-direction:column;min-height:0}
.tr-titre{display:flex;gap:6px;align-items:baseline;padding-bottom:6px;border-bottom:1px solid var(--trait)}
.tr-liste{flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--trait) transparent;padding:3px;display:grid;grid-template-columns:repeat(auto-fill,minmax(72px,1fr));align-items:start;align-content:start;gap:8px;margin-top:8px}
.tr-vide{grid-column:1/-1;color:var(--text-dim);font-size:12px}
.tr .tr-mini{padding:0;border:0;border-radius:12px;font-size:11px;line-height:1.25;overflow-wrap:anywhere}
.tr-mini img,.tr-lettre{display:block;box-sizing:border-box;width:100%;aspect-ratio:1;object-fit:contain;margin-bottom:4px;border-radius:12px;background:var(--tr-fond,transparent);border:1px solid var(--trait)}
.tr-lettre{display:grid;place-items:center;font-size:22px;font-weight:800;color:var(--tr-encre,var(--text))}
.tr-mini:hover img,.tr-mini:hover .tr-lettre{border-color:var(--text)}
.tr .tr-mini[aria-current=true]{outline:2px solid var(--gold-clair);outline-offset:3px}
.tr-fin{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:12px}
.tr-fin b{font-size:22px}
.tr-envoi{text-align:center}
.tr .tr-envoi button{padding:10px 24px;border-radius:999px;border-color:var(--gold-clair);font-weight:700}
@container (max-height:680px){
.tr-jauge{margin:4px 0 2px}
.tr-carte,.tr-dessous{inset:6px 0 16px}
.tr-dessous{transform:translateY(16px) scale(.95)}
.tr-texte{padding:4px 14px 10px}
.tr-nom{font-size:19px}
.tr-note{margin-bottom:8px;padding:5px 14px}
.tr-geste span{display:none}
.tr .tr-geste button{width:46px;height:46px}
.tr .tr-geste #tr-retour{width:36px;height:36px;margin:5px 0}
.tr-listes{margin:8px 0 6px}
.tr-titre{padding-bottom:2px}
.tr-liste{margin-top:4px}
.tr .tr-envoi button{padding:5px 20px}
}
@container (max-height:560px) and (min-width:480px){
.tr-corps{column-gap:20px;grid-template:"haut haut" auto "jauge jauge" auto "pile note" auto "pile gestes" auto "pile listes" minmax(0,1fr) "pile envoi" auto/minmax(0,1fr) minmax(0,1fr)}
.tr-note{width:100%;margin-top:6px}
.tr-carte,.tr-dessous{width:94%}
}
@container (max-height:480px) and (max-width:479.9px){
.tr-corps{grid-template-rows:auto auto minmax(0,1fr) auto auto 84px auto}
.tr-liste{grid-template-columns:repeat(auto-fill,minmax(30px,1fr));gap:4px}
.tr-mini span:not(.tr-lettre){display:none}
.tr-lettre{font-size:14px}
.tr-resume{margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
}
@media (prefers-reduced-motion:reduce){.tr *{animation:none!important;transition:none!important}}`

/** Tourne DANS la page (envoyée par toString()) : n'y cite rien de ce module. */
function piloter(titre, cartes) {
  const $ = (id) => document.getElementById(id)
  const pile = $('tr-pile')
  const CLE = 'swipe'
  const CLE_REMARQUES = 'swipe-remarques'
  const SEUIL = 90
  let choix = []
  /** Carte triée rouverte en grand, ou null : la file normale. */
  let revue = null
  const avant = []
  /** Remarque écrite par carte, par son numéro : elle survit à un changement d'avis. */
  let remarques = {}
  try {
    const lu = JSON.parse(localStorage.getItem(CLE) || '[]')
    if (Array.isArray(lu)) choix = lu.filter((c) => cartes[c.i])
    remarques = JSON.parse(localStorage.getItem(CLE_REMARQUES) || '{}') || {}
  } catch {
    choix = []
  }
  const remarqueDe = (i) => (remarques[i] || '').replace(/\s+/g, ' ').trim()
  const restantes = () => cartes.map((_, i) => i).filter((i) => !choix.some((c) => c.i === i))
  const courante = () => revue ?? restantes()[0]
  const avisDe = (i) => choix.find((c) => c.i === i)?.oui
  const camp = (oui) => choix.filter((c) => c.oui === oui).map((c) => c.i)
  const noms = (liste) => liste.map((i) => cartes[i].nom).join(' ; ') || 'aucun'
  const visuel = (c) =>
    c.image
      ? `<img alt="" draggable="false" src="${c.image}">`
      : `<div class="tr-maquette">${c.html}</div>`

  function message() {
    const oui = camp(true)
    const non = camp(false)
    const reste = restantes()
    return (
      `Tri « ${titre} » — GARDÉS (${oui.length}) : ${noms(oui)} — REFUSÉS (${non.length}) : ${noms(non)}` +
      (reste.length ? ` — PAS VUS (${reste.length}) : ${noms(reste)}` : '') +
      cartes
        .map((c, i) => (remarqueDe(i) ? ` — Remarque « ${c.nom} » : ${remarqueDe(i)}` : ''))
        .join('')
    )
  }

  function peindreListe(id, oui) {
    const zone = $(id)
    zone.textContent = ''
    for (const i of camp(oui)) {
      const bouton = document.createElement('button')
      bouton.className = 'tr-mini'
      bouton.title = `Revoir ${cartes[i].nom} en grand`
      if (i === revue) bouton.setAttribute('aria-current', 'true')
      if (cartes[i].image) bouton.innerHTML = visuel(cartes[i])
      else {
        const lettre = document.createElement('span')
        lettre.className = 'tr-lettre'
        lettre.textContent = cartes[i].nom[0]
        bouton.append(lettre)
      }
      const nom = document.createElement('span')
      nom.textContent = (remarqueDe(i) ? '✎ ' : '') + cartes[i].nom
      if (remarqueDe(i)) bouton.title += ` · ${remarqueDe(i)}`
      bouton.append(nom)
      bouton.onclick = () => rouvrir(i)
      zone.append(bouton)
    }
    if (!camp(oui).length) {
      const vide = document.createElement('span')
      vide.className = 'tr-vide'
      vide.textContent = 'Rien pour l’instant'
      zone.append(vide)
    }
    $(`${id}-n`).textContent = camp(oui).length
  }

  function peindreJauge() {
    $('tr-jauge').innerHTML = cartes
      .map((_, i) => {
        const avis = avisDe(i)
        const etat = i === courante() ? 'ici' : avis === undefined ? '' : avis ? 'oui' : 'non'
        return `<i class="${etat}"></i>`
      })
      .join('')
  }

  function peindreListes() {
    try {
      localStorage.setItem(CLE, JSON.stringify(choix))
      localStorage.setItem(CLE_REMARQUES, JSON.stringify(remarques))
    } catch {
      // Stockage indisponible : le tri reste dans la page ouverte.
    }
    peindreListe('tr-gardes', true)
    peindreListe('tr-refuses', false)
    peindreJauge()
    const reste = restantes().length
    $('tr-compte').textContent = `${cartes.length - reste} / ${cartes.length}`
    $('tr-non').disabled = $('tr-oui').disabled = courante() === undefined
    $('tr-oui').setAttribute('aria-pressed', String(revue !== null && avisDe(revue) === true))
    $('tr-non').setAttribute('aria-pressed', String(revue !== null && avisDe(revue) === false))
    $('tr-retour').disabled = revue === null && !choix.length
    const mot = revue === null ? 'Annuler' : 'Fermer'
    $('tr-retour-mot').textContent = mot
    $('tr-retour').setAttribute('aria-label', mot)
    $('tr-envoyer').disabled = !choix.length
  }

  /** Une miniature remet sa carte en grand ; son avis ne change que si on la trie de nouveau. */
  function rouvrir(i) {
    revue = i
    peindreListes()
    peindreCarte()
    pile.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }

  function incliner(e, dx) {
    e.style.transform = dx ? `translateX(${dx}px) rotate(${dx / 18}deg)` : ''
    e.querySelector('.oui').style.opacity = Math.max(0, Math.min(1, dx / SEUIL))
    e.querySelector('.non').style.opacity = Math.max(0, Math.min(1, -dx / SEUIL))
  }

  function rendreGlissable(e) {
    let depart = null
    const reposer = () => {
      depart = null
      e.classList.add('revient')
      incliner(e, 0)
    }
    e.onpointerdown = (ev) => {
      if (ev.button) return
      depart = ev.clientX
      e.classList.remove('arrive', 'remonte', 'revient')
      e.setPointerCapture(ev.pointerId)
    }
    e.onpointermove = (ev) => {
      if (depart !== null) incliner(e, ev.clientX - depart)
    }
    e.onpointerup = (ev) => {
      if (depart === null) return
      const dx = ev.clientX - depart
      if (Math.abs(dx) < SEUIL) return reposer()
      depart = null
      trier(dx > 0)
    }
    e.onpointercancel = reposer
  }

  /** Une maquette plus grande que sa carte est réduite en entier, jamais coupée. */
  function ajusterMaquette() {
    const m = pile.querySelector('#tr-carte .tr-maquette')
    if (!m) return
    m.style.cssText = ''
    const part = Math.min(1, m.clientHeight / m.scrollHeight, m.clientWidth / m.scrollWidth)
    if (!(part < 1)) return
    m.style.cssText = `width:${100 / part}%;height:${100 / part}%;transform:scale(${part})`
  }

  function peindreCarte() {
    pile.querySelectorAll('.tr-carte:not(.part),.tr-dessous,.tr-fin').forEach((e) => e.remove())
    const carte = cartes[courante()]
    $('tr-remarque').disabled = !carte
    $('tr-remarque').value = remarques[courante()] || ''
    const e = document.createElement('div')
    // Le dos d'une carte dépasse tant qu'il en reste une autre à trier.
    if (carte && restantes().some((i) => i !== courante())) {
      const dessous = document.createElement('div')
      dessous.className = 'tr-dessous'
      pile.append(dessous)
    }
    pile.append(e)
    if (!carte) {
      e.className = 'tr-fin'
      e.innerHTML = '<b>Tout est trié</b><span>Clique une miniature pour la revoir en grand.</span>'
      return
    }
    e.id = 'tr-carte'
    e.className = `tr-carte ${revue === null ? 'arrive' : 'remonte'}`
    e.innerHTML =
      `<div class="tr-visuel">${visuel(carte)}</div><div class="tr-texte"><div class="tr-nom"></div><div class="tr-resume"></div></div>` +
      '<div class="tr-avis oui">GARDÉ</div><div class="tr-avis non">REFUSÉ</div>'
    e.querySelector('.tr-nom').textContent = carte.nom
    e.querySelector('.tr-resume').textContent = carte.resume || ''
    rendreGlissable(e)
    ajusterMaquette()
  }

  function trier(oui) {
    const i = courante()
    if (i === undefined) return
    avant.push(choix.map((c) => ({ ...c })))
    const e = $('tr-carte')
    e.removeAttribute('id')
    e.classList.remove('arrive', 'remonte', 'revient')
    e.classList.add('part')
    void e.offsetWidth // pose l'état de départ, sinon la carte disparaît sans glisser
    incliner(e, oui ? 700 : -700)
    e.style.opacity = 0
    setTimeout(() => e.remove(), 300)
    const deja = choix.find((c) => c.i === i)
    if (deja) deja.oui = oui
    else choix.push({ i, oui })
    revue = null
    peindreListes()
    peindreCarte()
  }

  function revenir() {
    if (revue !== null) revue = null
    else if (choix.length) choix = avant.pop() ?? choix.slice(0, -1)
    else return
    peindreListes()
    peindreCarte()
  }

  $('tr-oui').onclick = () => trier(true)
  $('tr-non').onclick = () => trier(false)
  $('tr-retour').onclick = revenir
  $('tr-envoyer').onclick = () => window.autowin.remplirSaisie(message())
  $('tr-remarque').oninput = (ev) => {
    remarques[courante()] = ev.target.value
    peindreListes()
  }
  // Le cadre change de taille avec le fil : la maquette se remet à l'échelle de sa carte.
  window.addEventListener('resize', ajusterMaquette)
  document.addEventListener('keydown', (ev) => {
    if (ev.target === $('tr-remarque')) {
      // Dans le champ, les touches écrivent ; Entrée en sort et rend les flèches au tri.
      if (ev.key === 'Enter') ev.target.blur()
      return
    }
    if (ev.key === 'ArrowRight') trier(true)
    else if (ev.key === 'ArrowLeft') trier(false)
    else if (ev.key === 'Backspace') revenir()
    else return
    ev.preventDefault()
  })
  peindreListes()
  peindreCarte()
}

/** Noir ou blanc : le plus lisible sur cette couleur (luminance relative WCAG, seuil 0,179). */
function encreSur(fond) {
  const [r, v, b] = [1, 3, 5].map((i) => {
    const c = parseInt(fond.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * v + 0.0722 * b > 0.179 ? '#16121f' : '#ffffff'
}

/**
 * Longueur d'une remarque telle que le message tienne toujours dans la saisie : au-delà de 30 000 caractères
 * (MAX_TEXTE_SAISIE, page-interactive.ts), l'app l'ignore sans rien dire. Chaque nom y paraît deux fois.
 */
export function longueurRemarque(cartes) {
  const noms = cartes.reduce((n, c) => n + c.nom.length, 0)
  return Math.min(300, Math.floor((29_700 - 2 * noms) / cartes.length) - 25)
}

/** Le bloc complet ; les `image` sont déjà des adresses `data:`. */
export function blocDuTri(spec) {
  const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c')
  const cartes = spec.cartes.map(({ nom, resume, image, html }) => ({ nom, resume, image, html }))
  const couleurs = spec.fond ? `;--tr-fond:${spec.fond};--tr-encre:${encreSur(spec.fond)}` : ''
  const geste = (id, mot, trace) =>
    `<div class="tr-geste"><button id="${id}" aria-label="${mot}"><svg viewBox="0 0 24 24" aria-hidden="true">${trace}</svg></button><span id="${id}-mot">${mot}</span></div>`
  return `\`\`\`html-interactif
<style>${CSS}
${spec.css ?? ''}</style>
<div class="tr" style="--tr-n:${cartes.length}${couleurs}"><div class="tr-corps">
<div class="tr-haut"><span class="aw-kicker">${echapper(spec.titre)}</span><span id="tr-compte" class="aw-chiffre"></span></div>
<div id="tr-jauge" class="tr-jauge" aria-hidden="true"></div>
<div id="tr-pile" class="tr-pile"></div>
<input id="tr-remarque" class="tr-note" type="text" maxlength="${longueurRemarque(spec.cartes)}" autocomplete="off" aria-label="Remarque sur cette carte" placeholder="Une remarque ? (facultatif)">
<div class="tr-gestes">
${geste('tr-non', 'Refuser', '<path d="M6 6l12 12M18 6L6 18"/>')}
${geste('tr-retour', 'Annuler', '<path d="M9 5L4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3"/>')}
${geste('tr-oui', 'Garder', '<path d="M12 20S4 15 4 9a4.2 4.2 0 0 1 8-2 4.2 4.2 0 0 1 8 2c0 6-8 11-8 11z"/>')}
</div>
<div class="tr-listes">
<div><div class="tr-titre"><b class="aw-ok">Gardés</b><span id="tr-gardes-n"></span></div><div id="tr-gardes" class="tr-liste"></div></div>
<div><div class="tr-titre"><b class="aw-ko">Refusés</b><span id="tr-refuses-n"></span></div><div id="tr-refuses" class="tr-liste"></div></div>
</div>
<div class="tr-envoi"><button id="tr-envoyer">Mettre mon tri dans la saisie</button></div>
</div></div>
<script>(${piloter})(${json(spec.titre)}, ${json(cartes)})</script>
\`\`\`
`
}

/** « Tri « X » — GARDÉS (2) : A ; B — REFUSÉS (1) : C » → les deux listes de noms, ou null. */
export function lireMessage(message) {
  const lire = (mot) => {
    const m = new RegExp(`${mot} \\((\\d+)\\) : ([^—\\n]*)`).exec(message)
    if (!m) return null
    const noms = m[2].split(';').map((n) => n.trim())
    if (Number(m[1]) === 0) return []
    return noms.length === Number(m[1]) ? noms : null
  }
  const gardes = lire('GARDÉS')
  const refuses = lire('REFUSÉS')
  return gardes && refuses ? { gardes, refuses } : null
}

/** Les « — Remarque « nom » : texte » du message, par nom. */
export function lireRemarques(message) {
  return new Map(
    [...message.matchAll(/ — Remarque « (.+?) » : (.+?)(?= — Remarque « |\n|$)/g)].map((m) => [
      m[1],
      m[2].trim()
    ])
  )
}

/** Ajoute un tri à la liste ; une carte retriée change de camp et garde sa remarque sauf nouvelle. Rend `{ liste, erreurs }`. */
export function noterTri(liste, spec, message, le) {
  const tri = lireMessage(message)
  if (!tri)
    return { liste, erreurs: ['message illisible : « GARDÉS (n) : … — REFUSÉS (n) : … » attendu'] }
  const connues = new Map(
    [...liste.gardes, ...liste.refuses, ...spec.cartes].map((c) => [c.nom, c])
  )
  const nommees = [...tri.gardes, ...tri.refuses]
  const erreurs = nommees
    .filter((n, i) => !connues.has(n) || nommees.indexOf(n) !== i)
    .map((n) => `« ${n} » : carte inconnue ou citée deux fois`)
  if (erreurs.length) return { liste, erreurs }
  const remarques = lireRemarques(message)
  const camp = (anciennes, noms) => [
    ...anciennes.filter((c) => !nommees.includes(c.nom)),
    ...noms.map((nom) => {
      const { resume, image, remarque: ancienne } = connues.get(nom)
      const remarque = remarques.get(nom) ?? ancienne
      return { nom, resume, image, le, ...(remarque ? { remarque } : {}) }
    })
  ]
  return {
    erreurs,
    liste: { gardes: camp(liste.gardes, tri.gardes), refuses: camp(liste.refuses, tri.refuses) }
  }
}

function refuser(erreurs) {
  console.error(erreurs.join('\n'))
  process.exitCode = 2
}

async function principal(args) {
  const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined)
  const [fichier] = args
  if (!fichier || !existsSync(fichier))
    return refuser(['usage : <cartes.json> [--out <tour.md>] | <cartes.json> --noter "<message>"'])
  const dossier = dirname(resolve(fichier))
  const spec = JSON.parse(readFileSync(fichier, 'utf8'))
  const cheminListe = join(dossier, 'liste.json')
  const liste = existsSync(cheminListe)
    ? JSON.parse(readFileSync(cheminListe, 'utf8'))
    : { gardes: [], refuses: [] }

  if (args.includes('--noter')) {
    const r = noterTri(liste, spec, opt('--noter') ?? '', new Date().toISOString().slice(0, 10))
    if (r.erreurs.length) return refuser(r.erreurs)
    writeFileSync(cheminListe, JSON.stringify(r.liste, null, 2) + '\n')
    const noms = (camp) => camp.map((c) => c.nom)
    const { gardes, refuses } = r.liste
    console.log(
      JSON.stringify({ liste: cheminListe, gardes: noms(gardes), refuses: noms(refuses) })
    )
    return
  }

  const erreurs = verifierCartes(spec, liste)
  if (erreurs.length) return refuser(erreurs)
  // `chargerImages` lit des collections /draft : les cartes en prennent la forme le temps du chargement.
  const enCollection = { propositions: [{ collection: spec.cartes }] }
  const charge = await chargerImages(enCollection, dossier, BUDGET_IMAGES, spec.fond)
  if (charge.erreurs.length) return refuser(charge.erreurs)
  const bloc = blocDuTri({ ...spec, cartes: charge.spec.propositions[0].collection })
  if (bloc.length > PAGE_MAX)
    return refuser([`page de ${bloc.length} caractères, ${PAGE_MAX} au plus : moins de cartes`])
  const sortie = resolve(opt('--out') ?? join(dossier, 'tour.md'))
  writeFileSync(sortie, bloc)
  console.log(
    JSON.stringify({
      sortie,
      cartes: spec.cartes.length,
      caracteres: bloc.length,
      images: charge.images
    })
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await principal(process.argv.slice(2))
