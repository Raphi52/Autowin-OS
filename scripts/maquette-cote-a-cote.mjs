/**
 * MAQUETTE ET APPLI CÔTE À CÔTE : chaque image de référence (maquette du client, écran d'origine) posée à côté de la
 * capture de l'écran ENTIER de l'appli, à la même largeur, en une image par paire, pour juger la conformité d'un regard.
 *
 * Pourquoi il existe (conv-2257, SaisieAudienceWeb, 02/12/2026) : un plan de 11 lots devait appliquer la maquette
 * d'un client. Chaque lot a été reçu sur SON bloc, capturé seul (une alerte, une liste d'événements) et comparé au
 * morceau de maquette correspondant ; personne n'a jamais posé l'écran entier à côté de l'image entière. Résultat :
 * « les 8 points marchent » et « tu peux faire la démo », alors que l'écran ne ressemblait pas à la maquette (polices,
 * couleurs, champs), puis une page entière (le tableau annuel de la maquette 5) restée différente et déclarée
 * « volontairement » différente, et des listes qui sortaient de leur carte. L'utilisateur a dû le voir lui-même, deux
 * fois : « c'est pas normal de faire du travail aussi bâclé ».
 *
 * Usage : node scripts/maquette-cote-a-cote.mjs --paire <maquette.png> <capture.png> [--paire …] [--out <dossier>]
 *           [--largeur 900] [--titre "Fiche PLASMALEX"]…
 *   Chaque --paire produit <out>/cote-a-cote-<n>.png : la maquette à gauche, l'appli à droite, chacune ramenée à
 *   --largeur pixels (900 par défaut), son nom de fichier en légende. --titre (répétable, dans l'ordre des paires)
 *   remplace la légende commune. Défaut de --out : .autowin-tmp/maquette-cote-a-cote.
 *   Lire ensuite CHAQUE image produite et lister TOUTE différence visible : elle se corrige ou se pose à
 *   l'utilisateur ; elle ne se déclare jamais « voulue » par celui qui a fait le travail.
 *
 * Codes de sortie (un JSON est toujours écrit sur stdout) : 0 = images produites ; 2 = arguments invalides ou image
 * absente ; 3 = aucun Chrome trouvé (AUTOWIN_NAVIGATEUR pour en donner un).
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const NAVIGATEURS = [
  process.env.AUTOWIN_NAVIGATEUR,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')
].filter(Boolean)

/** Lit la ligne de commande : les paires, le dossier de sortie, la largeur, les titres ; `erreur` dit ce qui ne va pas. */
export function lireArguments(argv) {
  const paires = []
  const titres = []
  let out = '.autowin-tmp/maquette-cote-a-cote'
  let largeur = 900
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--paire') {
      const [maquette, capture] = [argv[i + 1], argv[i + 2]]
      if (!maquette || !capture || maquette.startsWith('--') || capture.startsWith('--'))
        return { erreur: '--paire attend deux images : la maquette, puis la capture de l’appli.' }
      paires.push({ maquette, capture })
      i += 2
    } else if (a === '--out') out = argv[++i]
    else if (a === '--largeur') largeur = Number(argv[++i])
    else if (a === '--titre') titres.push(argv[++i] ?? '')
    else return { erreur: `argument inconnu : ${a}` }
  }
  if (paires.length === 0) return { erreur: 'aucune --paire : node scripts/maquette-cote-a-cote.mjs --paire <maquette.png> <capture.png>' }
  if (!Number.isFinite(largeur) || largeur < 200 || largeur > 2400) return { erreur: '--largeur doit aller de 200 à 2400 pixels.' }
  return { paires: paires.map((p, n) => ({ ...p, titre: titres[n] ?? null })), out, largeur }
}

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

/** La page qui pose les deux images côte à côte, chacune à `largeur` pixels, légendées ; les images en data: (aucun réseau). */
export function pageCoteACote({ maquette, capture, titre }, largeur, lire = (f) => readFileSync(f)) {
  const image = (f) => `data:${TYPES[extname(f).toLowerCase()] ?? 'image/png'};base64,${lire(f).toString('base64')}`
  const echapper = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  const colonne = (libelle, fichier) =>
    `<figure><figcaption><b>${libelle}</b> · ${echapper(basename(fichier))}</figcaption><img src="${image(fichier)}" width="${largeur}"></figure>`
  return `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;font:14px system-ui,sans-serif;color:#1d1f24}
h1{font-size:15px;margin:10px 12px 0}
main{display:flex;gap:16px;align-items:flex-start;padding:10px 12px 12px}
figure{margin:0;width:${largeur}px}
figcaption{margin-bottom:6px;color:#4a4d55}
img{display:block;height:auto;outline:1px solid #c9c6bf}
</style>${titre ? `<h1>${echapper(titre)}</h1>` : ''}<main>${colonne('Maquette', maquette)}${colonne('Appli', capture)}</main>`
}

async function principal() {
  const args = lireArguments(process.argv.slice(2))
  if (args.erreur) {
    console.log(JSON.stringify({ ok: false, erreur: args.erreur }))
    return 2
  }
  const absentes = args.paires.flatMap((p) => [p.maquette, p.capture]).filter((f) => !existsSync(f))
  if (absentes.length) {
    console.log(JSON.stringify({ ok: false, erreur: 'image absente', absentes }))
    return 2
  }
  const executablePath = NAVIGATEURS.find((chemin) => existsSync(chemin))
  if (!executablePath) {
    console.log(JSON.stringify({ ok: false, erreur: 'aucun Chrome trouvé (AUTOWIN_NAVIGATEUR)' }))
    return 3
  }
  const { chromium } = await import('playwright-core')
  mkdirSync(args.out, { recursive: true })
  const browser = await chromium.launch({ executablePath, headless: true })
  const produites = []
  try {
    const page = await browser.newPage({ viewport: { width: args.largeur * 2 + 40, height: 600 } })
    for (const [n, paire] of args.paires.entries()) {
      await page.setContent(pageCoteACote(paire, args.largeur))
      await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0))
      const sortie = resolve(args.out, `cote-a-cote-${n + 1}.png`)
      await page.screenshot({ path: sortie, fullPage: true })
      produites.push({ image: sortie, maquette: resolve(paire.maquette), capture: resolve(paire.capture), titre: paire.titre })
    }
  } finally {
    await browser.close()
  }
  console.log(JSON.stringify({ ok: true, produites, aFaire: 'Lis chaque image et liste toute différence visible : corrigée, ou posée à l’utilisateur.' }, null, 2))
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await principal()
