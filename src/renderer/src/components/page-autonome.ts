/*
 * « ENREGISTRER EN .HTML » (2026-10-30) — une page interactive du fil, en fichier qu'on
 * garde ou qu'on envoie a un collegue. Elle doit tourner SEULE, dans un navigateur ordinaire :
 *   - la feuille de base et le theme du moment, recopies : ils ne traversent pas le fichier ;
 *   - `autowin.graphique` et, pour une page 3D, le moteur three.js, recopies en ligne ;
 *   - `autowin.remplirSaisie` et les boutons de choix : il n'y a plus de fil, le texte part dans le
 *     presse-papiers.
 *
 * LE FICHIER RESTE HORS LIGNE. Dans le fil, la page n'a aucun reseau. Hors du fil, le fichier tourne
 * sans le cadre isole, avec tout le reseau d'un navigateur : c'est du code ecrit par un modele, et
 * l'utilisateur peut l'envoyer. La meme politique (sauf l'empreinte : les scripts sont en ligne)
 * voyage donc dans le fichier, posee AVANT tout script, et WebRTC, qu'elle ne couvre pas, y est coupe.
 *
 * Ce qui part : le code de la page, pas ce que l'utilisateur y a saisi. Un fichier envoye a un
 * collegue ne doit pas emporter en silence ses chiffres.
 */
import type { ThemePage } from './page-interactive'

export interface RessourcesPage {
  moteur: string
  graphiques: string
  /** React et le compilateur JSX de la page isolée (react-page.js) : seulement d'une page React. */
  react?: string
}

/** La politique de la page du fil (page-scene-3d.mjs), sans `sha256` : tout est en ligne ici. */
export const POLITIQUE_PAGE_AUTONOME = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

/* Pose dans le fichier : aucun caractere a echapper, et le meme nettoyage que l'amorce. */
const COUPE_WEBRTC = `for (const nom of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {
  try { Object.defineProperty(window, nom, { value: undefined, configurable: false, writable: false }) } catch {}
}`

const CALE_AUTOWIN = `window.autowin = window.autowin || {};
autowin.remplirSaisie = (texte) => {
  const message = String(texte === undefined || texte === null ? '' : texte).trim();
  if (!message || !navigator.clipboard) return false;
  navigator.clipboard.writeText(message).catch(() => {});
  return true;
};
document.addEventListener('click', (event) => {
  const lien = event.target && event.target.closest ? event.target.closest('a[href="#autowin-prompt"]') : null;
  if (!lien) return;
  event.preventDefault();
  autowin.remplirSaisie(lien.textContent);
});
document.addEventListener('submit', (event) => { if (!event.defaultPrevented) event.preventDefault(); });`

/** La page a-t-elle besoin de la boite a outils ? Meme test que l'appel qui l'evalue dans le cadre. */
export function pageUtiliseGraphiques(html: string): boolean {
  return /\bautowin\s*\.\s*graphique\b/u.test(html)
}

const sansFinDeStyle = (texte: string): string => texte.replace(/<\/?style/giu, '')

function styleDuTheme(theme: ThemePage): string {
  const declarations = Object.entries(theme.variables)
    .filter(([nom]) => /^--[a-z0-9-]{1,40}$/iu.test(nom))
    .map(([nom, valeur]) => `${nom}:${valeur}`)
  const fond = theme.variables['--bg-0'] ?? 'Canvas'
  return sansFinDeStyle(
    `:root{${declarations.join(';')};color-scheme:${theme.colorScheme === 'normal' ? 'light dark' : theme.colorScheme}}` +
      `html[data-mode=page]{background:${fond};min-height:100%}` +
      'body{max-width:980px;margin:0 auto;padding:24px 20px;box-sizing:border-box}'
  )
}

export function pageAutonome({
  html,
  style,
  theme,
  titre,
  ressources
}: {
  html: string
  style: string
  theme: ThemePage
  titre: string
  ressources: RessourcesPage
}): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  // Comme dans le cadre (amorce.js) : ni redirection, ni base, ni feuille externe.
  for (const inutile of doc.querySelectorAll('meta, base, link')) inutile.remove()
  doc.documentElement.setAttribute('data-mode', 'page')
  if (!doc.documentElement.hasAttribute('lang')) doc.documentElement.setAttribute('lang', 'fr')

  const meta = (attributs: Record<string, string>): HTMLMetaElement => {
    const noeud = doc.createElement('meta')
    for (const [nom, valeur] of Object.entries(attributs)) noeud.setAttribute(nom, valeur)
    return noeud
  }
  const script = (texte: string): HTMLScriptElement => {
    const noeud = doc.createElement('script')
    noeud.textContent = texte
    return noeud
  }
  const feuille = (texte: string): HTMLStyleElement => {
    const noeud = doc.createElement('style')
    noeud.textContent = texte
    return noeud
  }

  const entete: Node[] = [
    meta({ charset: 'utf-8' }),
    meta({ 'http-equiv': 'Content-Security-Policy', content: POLITIQUE_PAGE_AUTONOME }),
    meta({ name: 'referrer', content: 'no-referrer' }),
    meta({ name: 'viewport', content: 'width=device-width, initial-scale=1' }),
    feuille(sansFinDeStyle(style)),
    feuille(styleDuTheme(theme)),
    script(COUPE_WEBRTC)
  ]
  // Les couleurs des feuilles de la page passent apres celles de base, comme dans le fil.
  if (ressources.moteur) entete.push(script(ressources.moteur))
  entete.push(script(CALE_AUTOWIN))
  if (pageUtiliseGraphiques(html) && ressources.graphiques) {
    entete.push(script(`autowin.graphique = ${ressources.graphiques.replace(/;\s*$/u, '')};`))
  }
  doc.head.prepend(...entete)
  if (!doc.querySelector('title')) {
    const noeud = doc.createElement('title')
    noeud.textContent = titre
    doc.head.appendChild(noeud)
  }
  return `<!doctype html>\n${doc.documentElement.outerHTML}\n`
}

/**
 * Dans un script en ligne, `<` s'écrit par son échappement JSON (\u003c) : le code de la page ne
 * ferme jamais la balise, et la chaîne relue reste identique.
 */
const pourScript = (valeur: unknown): string => JSON.stringify(valeur).replace(/</gu, '\\u003c')

/**
 * Une page React du fil en fichier autonome : la même racine que dans le fil, le moteur React de la
 * page isolée (qui pose `autowinPageReact`, composants tout faits compris) et le code de la page,
 * compilé à l'ouverture comme dans le fil. Une erreur s'affiche dans la page au lieu d'un blanc.
 */
export function pageReactAutonome({
  code,
  style,
  theme,
  titre,
  ressources
}: {
  code: string
  style: string
  theme: ThemePage
  titre: string
  ressources: RessourcesPage
}): string {
  const lancer =
    "const racine = document.getElementById('autowin-racine-react');" +
    'const montrer = (erreur) => { const p = document.createElement("pre");' +
    ' p.textContent = String(erreur && erreur.message ? erreur.message : erreur); document.body.appendChild(p) };' +
    `const issue = autowinPageReact.afficher(racine, ${pourScript(code)}, true, montrer);` +
    'if (issue && issue.erreur) montrer(issue.erreur);'
  return pageAutonome({
    html:
      '<div id="autowin-racine-react"></div>' +
      // Le moteur arrive déjà sans fermeture de balise (page-scene-3d.mjs) ; on le garantit ici.
      `<script>${(ressources.react ?? '').replace(/<\/script/giu, '<\\/script')}</script>` +
      `<script>${lancer}</script>`,
    style,
    theme,
    titre,
    // La boîte à graphiques n'est posée que si le code s'en sert : le test lit le code dans le HTML.
    // Le moteur three.js, seulement si la page l'avait chargé (page React 3D, amorce.js) : posé dans
    // l'en-tête, il précède le code React qui s'en sert.
    ressources
  })
}

/**
 * Le fichier part par le telechargement de Chromium, donc par la boite « Enregistrer sous » de
 * Windows. Ancre posee HORS du fil : le clic des liens du Markdown ne doit pas la voir.
 */
export function telecharger(contenu: string, nom: string): void {
  const adresse = URL.createObjectURL(new Blob([contenu], { type: 'text/html;charset=utf-8' }))
  const ancre = document.createElement('a')
  ancre.href = adresse
  ancre.download = nom
  ancre.hidden = true
  document.body.appendChild(ancre)
  ancre.click()
  ancre.remove()
  window.setTimeout(() => URL.revokeObjectURL(adresse), 60_000)
}
