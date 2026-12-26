/**
 * LES OBJETS 3D D'UNE COLLECTION /draft : une scène PAR objet, chacune dans sa case.
 *
 * Une scène commune à toute la série trompait : on pouvait garder dix objets, la caméra n'en
 * montrait qu'un. Ici chaque élément porte son code three.js, et rien n'est partagé entre deux cases :
 *
 *   { "nom": "Cube", "scene3d": "scene.add(new THREE.Mesh(…)); return (t) => { … }" }
 *
 * Ce code est le CORPS d'une fonction : `scene`, `camera`, `n` (la proposition) et `nom` y sont donnés,
 * `THREE` est global. Il ajoute ses objets à `scene` et rend, s'il est animé, une fonction appelée avec
 * le temps en secondes. `outils3d`, en tête du JSON, porte ce que plusieurs éléments se partagent
 * (matières, formes). Cadrage, lumières et rotation à la souris sont faits ici.
 *
 * UN SEUL MOTEUR WebGL dessine toutes les cases, tour à tour, puis recopie ses pixels dans chacune : le
 * navigateur coupe les plus anciens au-delà d'environ 16 moteurs, et une série × 6 propositions en
 * demanderait des dizaines.
 */

/** La raison pour laquelle ce code ne peut pas entrer dans la page, ou null. */
export function defautDeCode3d(code) {
  if (typeof code !== 'string' || !code.trim()) return 'code three.js attendu'
  if (/^\s*(`{3,}|~{3,})/m.test(code)) return 'une ligne en ``` fermerait le bloc dans le fil'
  if (/<\/script/i.test(code)) return '« </script » fermerait le script de la page'
  try {
    new Function(code)
  } catch (e) {
    return `code illisible — ${e.message}`
  }
  return null
}

export const styleObjets3d = () => `
.dk-ob{display:block;width:100%;aspect-ratio:1;touch-action:pan-y}
.dkc-sl .dk-ob{cursor:grab}
.dkc-sl .dk-ob:active{cursor:grabbing}
.dkc-seul .dk-ob{aspect-ratio:auto;height:340px}`

const MOTEUR = `
  const surface = new OffscreenCanvas(256, 256)
  const moteur = new THREE.WebGLRenderer({ canvas: surface, antialias: true, alpha: true })
  const relais = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
  // Des panneaux clairs à refléter : sans rien autour, une matière métallique sort noire.
  const studio = new THREE.Scene()
  studio.background = new THREE.Color(0x30343c)
  for (const [x, y, z, force] of [[0, 6, 0, 5], [6, 2, 3, 3], [-6, 1, 2, 1.6], [0, 1, -6, 1.2]]) {
    const panneau = new THREE.Mesh(new THREE.PlaneGeometry(5, 5), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
    panneau.material.color.setScalar(force)
    panneau.position.set(x, y, z)
    panneau.lookAt(0, 0, 0)
    studio.add(panneau)
  }
  const reflets = new THREE.PMREMGenerator(moteur).fromScene(studio, 0.03).texture
  const calme = matchMedia('(prefers-reduced-motion: reduce)').matches
  const tout = document.getElementById('dkall')

  const objets = CODES.map(([n, nom, code], rang) => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 1000)
    let animer
    try {
      animer = code(scene, camera, n, nom)
    } catch (e) {
      throw new Error('« ' + nom + ' » de la ' + n + ' : ' + e.message)
    }
    scene.updateMatrixWorld(true)
    const boite = new THREE.Box3().setFromObject(scene)
    if (boite.isEmpty()) throw new Error('« ' + nom + ' » de la ' + n + ' : rien n’est ajouté à la scène')
    const centre = boite.getCenter(new THREE.Vector3())
    // La sphère de la boîte est trop large pour un objet rond : il paraîtrait petit dans sa case.
    let rayon = 0
    let eclaire = false
    scene.traverse((o) => {
      if (o.isLight) eclaire = true
      if (!o.geometry || o.isInstancedMesh || o.isSkinnedMesh) { if (o.geometry || o.isSprite) rayon = Infinity; return }
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere()
      const s = o.geometry.boundingSphere.clone().applyMatrix4(o.matrixWorld)
      rayon = Math.max(rayon, s.center.distanceTo(centre) + s.radius)
    })
    rayon = Math.min(rayon, boite.getSize(new THREE.Vector3()).length() / 2) || 1
    if (!eclaire) {
      // Portées par la caméra : l'objet reste éclairé de tous les côtés quand on le tourne.
      const cle = new THREE.DirectionalLight(0xffffff, 2.2)
      cle.position.set(-1, 1.4, 1)
      camera.add(cle, new THREE.HemisphereLight(0xffffff, 0x667088, 0.9))
      scene.add(camera)
    }
    if (!scene.environment) { scene.environment = reflets; scene.environmentIntensity = 0.55 }
    const toiles = [...document.querySelectorAll('canvas[data-ob="' + rang + '"]')]
    const diapo = toiles.map((t) => t.closest('.dkc-sl')).find(Boolean)
    const choix = diapo && document.getElementById('dkp' + n)
    return { scene, camera, centre, rayon, toiles, choix, animer: typeof animer === 'function' ? animer : null, tour: 0.55, pente: 0.38, survol: false }
  })

  const aFaire = new Set()
  let demande = 0
  const reveiller = () => { if (!demande) demande = requestAnimationFrame(image) }
  const dessiner = (o, toile) => {
    const vue = toile.getBoundingClientRect()
    const cran = Math.min(devicePixelRatio || 1, 2, 1024 / Math.max(vue.width, vue.height, 1))
    const l = Math.round(vue.width * cran)
    const h = Math.round(vue.height * cran)
    if (!l || !h) return
    if (surface.width !== l || surface.height !== h) moteur.setSize(l, h, false)
    const { camera, centre } = o
    camera.aspect = l / h
    const demi = Math.tan((camera.fov * Math.PI) / 360) * Math.min(1, camera.aspect)
    const loin = (o.rayon * 1.06) / Math.sin(Math.atan(demi))
    camera.near = loin / 100
    camera.far = loin * 10
    camera.updateProjectionMatrix()
    camera.position.set(Math.sin(o.tour) * Math.cos(o.pente), Math.sin(o.pente), Math.cos(o.tour) * Math.cos(o.pente)).multiplyScalar(loin).add(centre)
    camera.lookAt(centre)
    moteur.render(o.scene, camera)
    // Relu en mémoire, jamais laissé à la carte graphique : Electron y efface les cases immobiles quand
    // le fil change la hauteur du cadre (un élément gardé ajoute le récapitulatif).
    relais.canvas.width = toile.width = l
    relais.canvas.height = toile.height = h
    relais.drawImage(surface, 0, 0)
    toile.getContext('2d', { willReadFrequently: true }).putImageData(relais.getImageData(0, 0, l, h), 0, 0)
  }
  let avant = 0
  function image(ms) {
    demande = 0
    const pas = Math.min(0.05, (ms - avant) / 1000)
    avant = ms
    let encore = false
    for (const o of objets) {
      const affiche = !o.choix || o.choix.checked || tout.checked
      const bouge = affiche && ((o.animer && !calme) || (o.survol && !calme))
      if (bouge) {
        if (o.survol && !o.tenu) o.tour += pas * 0.7
        if (o.animer) o.animer(ms / 1000)
        encore = true
      }
      for (const toile of o.toiles)
        if (aFaire.delete(toile) || (bouge && toile.closest('.dkc-sl'))) dessiner(o, toile)
    }
    if (encore) reveiller()
  }
  const suivi = new ResizeObserver((vues) => { for (const v of vues) aFaire.add(v.target); reveiller() })
  for (const o of objets)
    for (const toile of o.toiles) {
      suivi.observe(toile)
      if (!toile.closest('.dkc-sl')) continue
      const redessiner = () => { aFaire.add(toile); reveiller() }
      let glisse = 0
      let depuis = null
      toile.addEventListener('pointerenter', (e) => { o.survol = e.pointerType === 'mouse'; reveiller() })
      toile.addEventListener('pointerleave', () => { o.survol = false })
      toile.addEventListener('pointerdown', (e) => { o.tenu = true; glisse = 0; depuis = e; toile.setPointerCapture(e.pointerId) })
      toile.addEventListener('pointermove', (e) => {
        if (!o.tenu) return
        // Pas \`movementX\` : il vaut 0 pour un geste simulé et dépend de l'échelle de l'écran.
        const dx = e.clientX - depuis.clientX
        const dy = e.clientY - depuis.clientY
        depuis = e
        glisse += Math.abs(dx) + Math.abs(dy)
        o.tour -= dx * 0.012
        o.pente = Math.max(-1.4, Math.min(1.4, o.pente + dy * 0.012))
        redessiner()
      })
      for (const fin of ['pointerup', 'pointercancel']) toile.addEventListener(fin, () => { o.tenu = false })
      // Tourner un objet n'est pas le garder : seul un clic sans glisser remonte à la case.
      toile.addEventListener('click', (e) => { if (glisse > 5) e.stopPropagation() })
    }
  document.addEventListener('change', reveiller)`

/** Le script de la page : `objets` = [{ n, nom, code }], dans l'ordre des `data-ob` des cases. */
export const scriptObjets3d = (objets, outils = '') => `;(() => {
${outils}
  const CODES = [
${objets.map(({ n, nom, code }) => `[${n}, ${JSON.stringify(nom).replace(/</g, '\\u003c')}, function (scene, camera, n, nom) {\n${code}\n}]`).join(',\n')}
  ]
${MOTEUR}
})()`
