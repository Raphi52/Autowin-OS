/**
 * PLANCHE DE RELECTURE d'un tour /draft : toutes les propositions empilées, en grand, dans chacun de
 * leurs états (thèmes compris), sur UNE page — pour relire les 6 maquettes d'un coup avant de poser le
 * carrousel. Le contrôle du carrousel (html-interactif-apercu.mjs) ne capture que la proposition
 * affichée, en petit : une maquette fausse ailleurs passe inaperçue.
 *
 * Pourquoi il existe (conv-2011, 2026-11-19) : la planche a été improvisée deux fois dans le même
 * fil, et c'est elle qui a montré que l'onglet ouvert d'une maquette gardait la couleur de la barre
 * (une règle CSS plus spécifique effaçait son fond) — défaut invisible dans le carrousel du tour 1.
 *
 * Usage : node scripts/draft-planche.mjs <propositions.json> [--etats repos,clair,violet] [--instants 900,2100] [--une-page]
 *           [--largeur 760] [--theme <id>] [--clair] [--out <planche.html>] [--sans-apercu]
 *   - `--theme <id>` et `--clair` : transmis tels quels à html-interactif-apercu.mjs pour relire les
 *     six maquettes en grand dans les thèmes sombre et clair réels de l'application ;
 *   - `--vivant 600,1800` : JOUE le code des maquettes (`scene3d`), que la planche ordinaire laisse de
 *     côté, et capture chaque proposition à ces instants (draft-planche-vivante.mjs) ;
 *   - `--exige "conv-3075|30,99 $"` (avec `--vivant`) : ces textes doivent se lire sans aucun geste ;
 *   - `--instants` : liste de millisecondes (ex. `900,2100`) pour figer les animations CSS à ces instants précis
 *     (`document.getAnimations()`), une page par (état, instant) — pour relire impact et état final d'un /draft animé ;
 *   - UNE PAGE PAR ÉTAT dès qu'il y en a plusieurs (`<planche>-<état>.html`, une capture chacune, listées
 *     dans `pages`) : 6 maquettes × 5 thèmes sur une page dépassaient le cadre de 4 000 px et la capture
 *     perdait les derniers thèmes (conv-2323). `--une-page` remet tout sur une page ;
 *   - « repos » = la proposition sans classe d'état ; les autres posent `dk-etat-<état>` autour de
 *     la maquette, comme le carrousel. Par défaut : l'état de repos de la 1ʳᵉ proposition puis les
 *     `etats` de TOUTES ; une proposition n'est montrée dans un état déclaré par d'autres que si elle
 *     le déclare aussi ;
 *   - les `reglages` du JSON sont posés à leur `valeur` (une maquette qui lit `var(--x)` sans repli
 *     s'afficherait sinon sans elle) ;
 *   - sans `--sans-apercu`, la planche passe par html-interactif-apercu.mjs (même moteur que le fil)
 *     à la largeur demandée, et le chemin de la capture à LIRE est rendu dans le JSON.
 *   Le verdict de l'aperçu (débordement, fond opaque…) est rapporté dans `defauts` et `codeApercu`.
 * Codes : 0 = planche écrite (et capturée) ; 2 = usage ou JSON invalide ; 1 = aperçu en échec technique
 *   ou page vide ; 3 = un texte de `--exige` ne se lit pas sans geste.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chargerImages } from './draft-collections-images.mjs'
import { deplierCollections, propositionsAvecCollection, styleSerie } from './draft-collections.mjs'
import { relireVivant } from './draft-planche-vivante.mjs'

const echapper = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Valide l'option `--instants` (millisecondes ≥ 0 séparées par des virgules). */
export function lireInstants(brut, option = '--instants') {
  if (brut === undefined) return { ok: true, instants: [] }
  const morceaux = String(brut)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (!morceaux.length)
    return { ok: false, raison: `« ${option} » : liste de millisecondes ≥ 0 attendue, ex. 900,2100` }
  const instants = []
  for (const m of morceaux) {
    const n = Number(m)
    if (!Number.isFinite(n) || n < 0)
      return { ok: false, raison: `« ${option} » : valeur « ${m} » invalide (millisecondes ≥ 0 attendues)` }
    instants.push(n)
  }
  return { ok: true, instants }
}

/** La page de relecture : une rangée par (état, proposition), libellée. `instantMs` fige les animations CSS. */
export function planche(brut, etats, instantMs) {
  const spec = deplierCollections(brut)
  const vars = (spec.reglages ?? [])
    // Un réglage de couleur ne porte que `couleur`, sans `valeur` (draft-reglages.mjs).
    .filter((r) => r.variable && (r.couleur !== undefined || r.valeur !== undefined))
    .map((r) => `${r.variable}:${r.couleur ? r.couleur : r.valeur + (r.unite ?? '')}`)
    .join(';')
  let html = `<style>body{margin:0;padding:10px;box-sizing:border-box;color:var(--text-dim);font:12px system-ui,sans-serif}
.dkp-l{margin:14px 0 4px}.dkp-l b{color:var(--text)}.dkp{${vars}}${propositionsAvecCollection(spec.propositions) ? styleSerie() : ''}${spec.css ?? ''}</style>`
  const declare = (p, etat) => Array.isArray(p.etats) && p.etats.includes(etat)
  const marqueInstant = instantMs === undefined ? '' : ` · ${instantMs} ms`
  for (const etat of etats)
    spec.propositions.forEach((p, i) => {
      const repos = etat === 'repos' || etat === p.etatRepos
      // Un état que d'autres propositions déclarent n'a pas de bouton sur celle-ci dans le carrousel :
      // la recopier sans effet doublerait la planche pour rien. Un état que personne ne déclare
      // (`--etats sombre`) reste posé sur toutes.
      if (!repos && !declare(p, etat) && spec.propositions.some((q) => declare(q, etat))) return
      const classe = repos ? '' : `dk-etat-${etat}`
      html += `<div class="dkp-l">${echapper(etat)}${marqueInstant} · <b>${i + 1} ${echapper(p.nom)}</b></div>`
      html += `<div class="dkp ${classe}"><style>${p.css ?? ''}</style>${p.html}</div>`
    })
  if (instantMs !== undefined) {
    html += `<script>(function(){var t=${instantMs};function f(){for(var a of document.getAnimations()){a.pause();a.currentTime=t}}f();requestAnimationFrame(function(){f();requestAnimationFrame(f)})})();</script>`
  }
  return html
}

/** Les pages à écrire : UNE PAR ÉTAT, suffixée de son nom, dès qu'il y en a plusieurs (conv-2323 : 6 logos
 *  × 5 thèmes sur une seule page dépassaient les 4 000 px du cadre — HAUTEUR_MAX_PAGE, page-interactive.ts —
 *  et la capture s'arrêtait au 3ᵉ thème, sans que rien ne le dise). `unePage` remet tout sur une page.
 *  Avec `instants`, une page par (état, instant), suffixée `-<t>ms` dès qu'il y a plusieurs instants. */
export function pagesParEtat(sortie, etats, unePage = false, instants = []) {
  const base =
    unePage || etats.length < 2
      ? [{ etats, fichier: sortie }]
      : etats.map((etat) => ({ etats: [etat], fichier: sortie.replace(/(\.html)?$/i, `-${etat}.html`) }))
  if (!instants.length) return base
  return base.flatMap((page) =>
    instants.map((instant) => ({
      etats: page.etats,
      instant,
      fichier:
        instants.length > 1 ? page.fichier.replace(/(\.html)?$/i, `-${instant}ms.html`) : page.fichier
    }))
  )
}

/** Les états relus sans `--etats` : le repos de la 1ʳᵉ proposition, puis ceux de TOUTES les propositions
 *  (conv-2185 : l'état « menu-ouvert » de la 6ᵉ seule n'était jamais relu). */
export function etatsParDefaut(spec) {
  const etats = [spec.propositions[0]?.etatRepos ?? 'repos']
  for (const p of spec.propositions)
    for (const e of Array.isArray(p.etats) ? p.etats : []) if (!etats.includes(e)) etats.push(e)
  return etats
}

/** Construit les arguments transmis à html-interactif-apercu.mjs, thème et mode clair compris. */
export function argsApercu(apercu, fichierPlanche, dossier, { largeur = '760', theme, clair = false } = {}) {
  return [
    apercu,
    fichierPlanche,
    '--largeurs',
    String(largeur),
    '--attente',
    '500',
    '--out',
    dossier,
    ...(clair ? ['--clair'] : []),
    ...(theme ? ['--theme', theme] : [])
  ]
}

async function principal(args) {
  const optionsAvecValeur = new Set(['--etats', '--instants', '--largeur', '--out', '--theme', '--vivant', '--exige'])
  let fichier
  for (let i = 0; i < args.length; i++) {
    if (optionsAvecValeur.has(args[i])) {
      i++
      continue
    }
    if (!args[i].startsWith('--')) {
      fichier = args[i]
      break
    }
  }
  const option = (nom) => {
    const i = args.indexOf(nom)
    return i >= 0 ? args[i + 1] : undefined
  }
  if (!fichier) {
    console.log(
      'usage : node scripts/draft-planche.mjs <propositions.json> [--etats a,b] [--instants 900,2100] [--vivant 600,1800 [--exige "a|b"]] [--une-page] [--largeur 760] [--theme <id>] [--clair] [--out x.html] [--sans-apercu]'
    )
    return 2
  }
  let spec
  try {
    spec = JSON.parse(readFileSync(fichier, 'utf8'))
  } catch (e) {
    console.log(`JSON illisible : ${e.message}`)
    return 2
  }
  if (!Array.isArray(spec?.propositions) || !spec.propositions.length) {
    console.log('« propositions » absent ou vide')
    return 2
  }
  const charge = await chargerImages(spec, dirname(resolve(fichier)))
  if (charge.erreurs.length) {
    console.log(charge.erreurs.join('\n'))
    return 2
  }
  spec = charge.spec
  const etats = option('--etats')?.split(',').filter(Boolean) ?? etatsParDefaut(spec)
  const instantsLu = lireInstants(option('--instants'))
  if (!instantsLu.ok) {
    console.log(instantsLu.raison)
    return 2
  }
  const sortie = resolve(option('--out') ?? fichier.replace(/\.json$/i, '') + '-planche.html')
  if (args.includes('--vivant')) {
    const vivant = lireInstants(option('--vivant') ?? '', '--vivant')
    if (!vivant.ok) {
      console.log(vivant.raison)
      return 2
    }
    const releve = await relireVivant(spec, {
      etats,
      instants: vivant.instants,
      largeur: Number(option('--largeur') ?? 860),
      dossier: dirname(sortie),
      exige: (option('--exige') ?? '').split('|').filter((t) => t.trim())
    })
    const code = releve.erreurs.length ? 1 : releve.manquants.length ? 3 : 0
    console.log(JSON.stringify({ ok: !code, etats, instants: vivant.instants, ...releve }, null, 2))
    return code
  }
  const pages = pagesParEtat(sortie, etats, args.includes('--une-page'), instantsLu.instants).map((page) => {
    writeFileSync(page.fichier, planche(spec, page.etats, page.instant))
    return page.instant === undefined
      ? { etats: page.etats, planche: page.fichier }
      : { etats: page.etats, instant: page.instant, planche: page.fichier }
  })
  const theme = option('--theme')
  const clair = args.includes('--clair')
  const rendu = {
    ok: true,
    etats,
    ...(instantsLu.instants.length ? { instants: instantsLu.instants } : {}),
    ...(theme ? { theme } : {}),
    ...(clair ? { clair: true } : {}),
    propositions: spec.propositions.length,
    pages
  }
  if (!args.includes('--sans-apercu')) {
    const largeur = option('--largeur') ?? '760'
    const apercu = join(dirname(fileURLToPath(import.meta.url)), 'html-interactif-apercu.mjs')
    for (const page of pages) {
      const dossier = page.planche.replace(/\.html$/i, '') + '-apercu'
      // Le verdict de l'apercu est RAPPORTE, jamais tu : un debordement (5) ou un fond opaque (7)
      // de la planche se dit dans `defauts`, la capture reste a lire. Seul l'echec technique (1, 2)
      // ou une page vide (4) arretent : il n'y a alors rien a relire.
      let sortieApercu = ''
      let code = 0
      try {
        sortieApercu = execFileSync(
          process.execPath,
          argsApercu(apercu, page.planche, dossier, { largeur, theme, clair }),
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        )
      } catch (e) {
        code = e.status ?? 1
        sortieApercu = String(e.stdout ?? '')
      }
      let verdict = {}
      try {
        verdict = JSON.parse(sortieApercu)
      } catch {
        // Sortie non JSON (aperçu planté) : son code d'échec, juste en dessous, la rend telle quelle.
      }
      if ([1, 2, 4].includes(code)) {
        console.log(JSON.stringify({ ...rendu, ok: false, erreur: `apercu en code ${code} (${page.etats.join(', ')})`, defauts: verdict.defauts ?? [], sortie: sortieApercu.slice(0, 800) }, null, 2))
        return 1
      }
      page.codeApercu = code
      page.defauts = verdict.defauts ?? []
      page.debordementPx = verdict.largeurs?.[0]?.debordementPx ?? null
      page.capture = join(dossier, `page-${largeur}.png`)
    }
    rendu.suite = `LIS ${pages.length > 1 ? `les ${pages.length} captures (une par état)` : 'la capture'} avant de poser le carrousel`
  }
  console.log(JSON.stringify(rendu, null, 2))
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await principal(process.argv.slice(2))
