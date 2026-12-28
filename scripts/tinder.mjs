/**
 * TRI PAR GLISSEMENT (/tinder) : une page du fil qui montre des propositions UNE PAR UNE. À droite on garde,
 * à gauche on refuse ; les deux listes se remplissent dessous, puis un bouton pose le tri dans la saisie.
 *
 * Usage :
 *   node scripts/tinder.mjs <cartes.json> [--out <tour.md>]     fabrique la page (à poser par `montrer_bloc`)
 *   node scripts/tinder.mjs <cartes.json> --noter "<message>"   range le tri reçu dans liste.json
 *
 * cartes.json : { "titre", "fond"?, "css"?, "cartes": [ { "nom", "resume"?, "image" | "html" } ] }
 *   - 2 à 20 cartes, noms uniques, sans « ; » ni « — » (ils séparent les noms dans le message) ;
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
const PAGE_MAX = 300_000
const BUDGET_IMAGES = 270_000
const CARTES_MAX = 20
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
.tr{max-width:560px;margin:0 auto;font-size:14px;line-height:1.45;user-select:none}
.tr-haut{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.tr-pile{position:relative;height:430px;margin:8px 0;overflow:hidden}
.tr-carte{position:absolute;inset:4px 10%;display:flex;flex-direction:column;align-items:center;border:1px solid color-mix(in srgb,var(--text) 22%,transparent);border-radius:16px;padding:12px;box-sizing:border-box;cursor:grab;touch-action:pan-y}
.tr-carte.part{transition:transform .28s ease-out,opacity .28s;pointer-events:none}
.tr-carte.revient{transition:transform .2s ease-out}
.tr-carte.arrive{animation:tr-arrive .25s ease-out}
@keyframes tr-arrive{from{transform:scale(.92);opacity:0}}
.tr-visuel{flex:1;min-height:0;width:100%;display:flex;align-items:center;justify-content:center;overflow:hidden}
.tr-visuel img{max-width:100%;height:100%;aspect-ratio:auto;object-fit:contain;border-radius:10px;pointer-events:none}
.tr-nom{font-size:20px;font-weight:700;margin-top:6px;text-align:center}
.tr-resume{text-align:center;color:var(--text-dim)}
.tr-avis{position:absolute;top:18px;padding:2px 10px;border:3px solid;border-radius:8px;font-size:22px;font-weight:800;opacity:0;pointer-events:none}
.tr-avis.oui{left:16px;color:var(--ok);transform:rotate(-12deg)}
.tr-avis.non{right:16px;color:var(--err);transform:rotate(12deg)}
.tr-gestes{display:flex;justify-content:center;gap:10px;flex-wrap:wrap}
.tr button{font:inherit;color:var(--text);background:transparent;border:1px solid color-mix(in srgb,var(--text) 28%,transparent);border-radius:999px;padding:8px 18px;cursor:pointer}
.tr button:hover:not(:disabled){border-color:currentColor}
.tr button:focus-visible{outline:2px solid var(--gold-clair);outline-offset:2px}
.tr button:disabled{opacity:.4;cursor:default}
.tr #tr-non{color:var(--err);font-weight:700}
.tr #tr-oui{color:var(--ok);font-weight:700}
.tr-listes{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:10px 0}
.tr-liste{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.tr .tr-mini{display:flex;flex-direction:column;align-items:center;width:76px;padding:4px;border-radius:10px;font-size:11px;overflow-wrap:anywhere}
.tr-mini img{width:56px;height:56px;object-fit:contain;border-radius:8px}
.tr-fin{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:12px}
.tr-envoi{text-align:center}`

/** Tourne DANS la page (envoyée par toString()) : n'y cite rien de ce module. */
function piloter(titre, cartes) {
  const $ = (id) => document.getElementById(id)
  const pile = $('tr-pile')
  const CLE = 'tinder'
  const SEUIL = 90
  let choix = []
  try {
    const lu = JSON.parse(localStorage.getItem(CLE) || '[]')
    if (Array.isArray(lu)) choix = lu.filter((c) => cartes[c.i])
  } catch {
    choix = []
  }
  const restantes = () => cartes.map((_, i) => i).filter((i) => !choix.some((c) => c.i === i))
  const camp = (oui) => choix.filter((c) => c.oui === oui).map((c) => c.i)
  const noms = (liste) => liste.map((i) => cartes[i].nom).join(' ; ') || 'aucun'
  const visuel = (c) => (c.image ? `<img alt="" draggable="false" src="${c.image}">` : c.html)

  function message() {
    const oui = camp(true)
    const non = camp(false)
    const reste = restantes()
    return (
      `Tri « ${titre} » — GARDÉS (${oui.length}) : ${noms(oui)} — REFUSÉS (${non.length}) : ${noms(non)}` +
      (reste.length ? ` — PAS VUS (${reste.length}) : ${noms(reste)}` : '')
    )
  }

  function peindreListe(id, oui) {
    const zone = $(id)
    zone.textContent = ''
    for (const i of camp(oui)) {
      const bouton = document.createElement('button')
      bouton.className = 'tr-mini'
      bouton.title = oui ? 'Passer dans les refusés' : 'Passer dans les gardés'
      if (cartes[i].image) bouton.innerHTML = visuel(cartes[i])
      const nom = document.createElement('span')
      nom.textContent = cartes[i].nom
      bouton.append(nom)
      bouton.onclick = () => {
        choix.find((c) => c.i === i).oui = !oui
        peindreListes()
      }
      zone.append(bouton)
    }
    $(`${id}-n`).textContent = camp(oui).length
  }

  function peindreListes() {
    try {
      localStorage.setItem(CLE, JSON.stringify(choix))
    } catch {
      // Stockage indisponible : le tri reste dans la page ouverte.
    }
    peindreListe('tr-gardes', true)
    peindreListe('tr-refuses', false)
    const reste = restantes().length
    $('tr-compte').textContent = `${cartes.length - reste} / ${cartes.length}`
    $('tr-non').disabled = $('tr-oui').disabled = !reste
    $('tr-retour').disabled = $('tr-envoyer').disabled = !choix.length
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
      e.classList.remove('arrive', 'revient')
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

  function peindreCarte() {
    pile.querySelectorAll('.tr-carte:not(.part),.tr-fin').forEach((e) => e.remove())
    const carte = cartes[restantes()[0]]
    const e = document.createElement('div')
    pile.append(e)
    if (!carte) {
      e.className = 'tr-fin'
      e.textContent = 'Tout est trié. Clique une miniature pour la changer de camp.'
      return
    }
    e.id = 'tr-carte'
    e.className = 'tr-carte arrive'
    e.innerHTML =
      `<div class="tr-visuel">${visuel(carte)}</div><div class="tr-nom"></div><div class="tr-resume"></div>` +
      '<div class="tr-avis oui">GARDÉ</div><div class="tr-avis non">REFUSÉ</div>'
    e.querySelector('.tr-nom').textContent = carte.nom
    e.querySelector('.tr-resume').textContent = carte.resume || ''
    rendreGlissable(e)
  }

  function trier(oui) {
    const i = restantes()[0]
    if (i === undefined) return
    const e = $('tr-carte')
    e.removeAttribute('id')
    e.classList.remove('arrive', 'revient')
    e.classList.add('part')
    void e.offsetWidth // pose l'état de départ, sinon la carte disparaît sans glisser
    incliner(e, oui ? 700 : -700)
    e.style.opacity = 0
    setTimeout(() => e.remove(), 300)
    choix.push({ i, oui })
    peindreListes()
    peindreCarte()
  }

  function revenir() {
    if (!choix.length) return
    choix.pop()
    peindreListes()
    peindreCarte()
  }

  $('tr-oui').onclick = () => trier(true)
  $('tr-non').onclick = () => trier(false)
  $('tr-retour').onclick = revenir
  $('tr-envoyer').onclick = () => window.autowin.remplirSaisie(message())
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight') trier(true)
    else if (ev.key === 'ArrowLeft') trier(false)
    else if (ev.key === 'Backspace') revenir()
    else return
    ev.preventDefault()
  })
  peindreListes()
  peindreCarte()
}

/** Le bloc complet ; les `image` sont déjà des adresses `data:`. */
export function blocDuTri(spec) {
  const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c')
  const cartes = spec.cartes.map(({ nom, resume, image, html }) => ({ nom, resume, image, html }))
  return `\`\`\`html-interactif
<style>${CSS}
${spec.css ?? ''}</style>
<div class="tr">
<div class="tr-haut"><span class="aw-kicker">${echapper(spec.titre)}</span><span id="tr-compte" class="aw-chiffre"></span></div>
<div id="tr-pile" class="tr-pile"></div>
<div class="tr-gestes"><button id="tr-non">✕ Refuser</button><button id="tr-retour">Annuler</button><button id="tr-oui">♥ Garder</button></div>
<div class="tr-listes">
<div><b class="aw-ok">Gardés</b> <span id="tr-gardes-n"></span><div id="tr-gardes" class="tr-liste"></div></div>
<div><b class="aw-ko">Refusés</b> <span id="tr-refuses-n"></span><div id="tr-refuses" class="tr-liste"></div></div>
</div>
<div class="tr-envoi"><button id="tr-envoyer">Mettre mon tri dans la saisie</button></div>
</div>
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

/** Ajoute un tri à la liste ; une carte retriée change de camp. Rend `{ liste, erreurs }`. */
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
  const camp = (anciennes, noms) => [
    ...anciennes.filter((c) => !nommees.includes(c.nom)),
    ...noms.map((nom) => {
      const { resume, image } = connues.get(nom)
      return { nom, resume, image, le }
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
