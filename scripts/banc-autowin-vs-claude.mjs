#!/usr/bin/env node
/**
 * banc-autowin-vs-claude — compare claude.exe SEUL et claude.exe lancé comme Autowin le lance, sur de vrais défauts.
 *
 * Même CLI, même modèle, même effort : la seule différence est ce qu'Autowin ajoute (consigne, préambule
 * du message, gardes, outils, drapeaux). Les défauts, la copie jetable et le test caché viennent de
 * scripts/banc-modeles-petits-defauts.mjs : la réussite est un code de sortie, pas un avis.
 *
 * `--reglages` est un dossier relevé sur un vrai tour : system.md, settings.json et ses gardes,
 * preambule.md (le texte avant la demande), outils-mcp.json (la réponse de `tools/list`). Les outils de
 * l'app y sont déclarés mais INERTES : un essai ne doit pas agir sur l'app ouverte.
 *
 * Le bilan dit aussi OÙ part ce que chaque camp écrit : réflexion, commandes, texte, relectures.
 *
 * Ne mesure pas ce qui entoure le CLI (préparation du tour, contrôles d'après) : voir temps-des-tours.mjs.
 *
 * Usage :
 *   node scripts/banc-autowin-vs-claude.mjs --reglages <dossier> [--defauts poids,veille] [--repliques 2]
 *        [--effort low] [--modele claude-opus-5-6] [--camps claude,autowin] [--parallele 2] [--budget 3]
 *        [--sortie <dossier>]
 *   node scripts/banc-autowin-vs-claude.mjs --bilan <dossier>
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  capturerDiff,
  choisirDefauts,
  environnementPropre,
  nettoyer,
  oracle,
  preparer,
  prompt,
  resoudreClaude
} from './banc-modeles-petits-defauts.mjs'

const ICI = fileURLToPath(import.meta.url)
const DEPOT = path.resolve(path.dirname(ICI), '..')
const MOD = path.join(DEPOT, 'mods', 'autowin')
const CAMPS = ['claude', 'autowin']
const OUTILS =
  'Read,Grep,Glob,Bash,Write,Edit,MultiEdit,WebFetch,WebSearch,TaskCreate,TaskUpdate,TaskList,Monitor,TaskStop,ToolSearch'

/** Les arguments d'un camp. Ceux d'Autowin suivent `ajouterOutils` de src/main/providers/claude.ts. */
export function argumentsDuCamp(camp, { modele, effort, budget, dossier, reglages, outils = [] }) {
  const communs = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--no-session-persistence',
    '--model',
    modele,
    '--effort',
    effort,
    '--max-budget-usd',
    String(budget)
  ]
  if (camp === 'claude')
    return [...communs, '--setting-sources', 'project', '--dangerously-skip-permissions']
  return [
    ...communs,
    '--thinking-display',
    'summarized',
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--plugin-dir',
    MOD,
    '--mcp-config',
    path.join(reglages, 'mcp-inerte.json'),
    '--permission-mode',
    'bypassPermissions',
    '--add-dir',
    dossier,
    '--tools',
    OUTILS,
    '--allowedTools',
    ...OUTILS.split(','),
    ...outils.map((n) => `mcp__autowin__${n}`),
    '--settings',
    path.join(reglages, 'settings-banc.json'),
    '--system-prompt-file',
    path.join(reglages, 'system.md'),
    '--autocompact',
    '300000'
  ]
}

/**
 * Ce que le flux du CLI dit de l'essai : premier signe, gestes, temps passé dans les outils, et ce que
 * l'agent a écrit (en caractères). `debordements` : résultats trop gros, rendus par un simple aperçu, que
 * l'agent doit relire autrement.
 */
export function lireFlux(lignes) {
  const r = { premierTexteMs: null, outils: {}, outilsMs: 0, resultat: null }
  r.ecrit = { commandes: 0, texte: 0, gestes: 0, debordements: 0 }
  const ouverts = new Map()
  let debutOutils = null
  for (const { t, e } of lignes) {
    if (e.type === 'stream_event' && e.event?.delta?.type === 'text_delta') r.premierTexteMs ??= t
    const blocs = Array.isArray(e.message?.content) ? e.message.content : []
    for (const b of blocs) {
      if (e.type === 'assistant' && b.type === 'text') r.ecrit.texte += b.text.length
      if (
        b.type === 'tool_result' &&
        /Output too large/.test(JSON.stringify(b.content)?.slice(0, 200))
      )
        r.ecrit.debordements++
      if (e.type === 'assistant' && b.type === 'tool_use') {
        r.ecrit.gestes++
        r.ecrit.commandes += JSON.stringify(b.input ?? {}).length
        r.outils[b.name] = (r.outils[b.name] ?? 0) + 1
        if (!ouverts.size) debutOutils = t
        ouverts.set(b.id, t)
      }
      if (e.type === 'user' && b.type === 'tool_result' && ouverts.delete(b.tool_use_id))
        if (!ouverts.size) r.outilsMs += t - debutOutils
    }
    if (e.type === 'result') r.resultat = e
  }
  return r
}

const moyenne = (v) => {
  const s = v.filter((x) => typeof x === 'number')
  return s.length ? Math.round((100 * s.reduce((a, x) => a + x, 0)) / s.length) / 100 : null
}

const mediane = (v) => {
  const s = v.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  if (!s.length) return null
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Un résumé par camp. Le rapport se prend défaut par défaut, sinon le plus long décide seul. */
export function bilan(resultats) {
  const camps = {}
  for (const camp of [...new Set(resultats.map((r) => r.camp))]) {
    const l = resultats.filter((r) => r.camp === camp)
    camps[camp] = {
      essais: l.length,
      reussis: l.filter((r) => r.atteint).length,
      dureeS: mediane(l.map((r) => r.dureeMs / 1000)),
      horsOutilsS: mediane(l.map((r) => (r.dureeMs - r.outilsMs) / 1000)),
      coutUsd: mediane(l.map((r) => r.coutUsd)),
      tours: mediane(l.map((r) => r.tours)),
      sortie: mediane(l.map((r) => r.jetonsSortie)),
      // Où part ce que l'agent écrit, en moyenne : réflexion en jetons, commandes et texte en caractères.
      ecrit: {
        jetons: moyenne(l.map((r) => r.jetonsSortie)),
        reflexion: moyenne(l.map((r) => r.usage?.output_tokens_details?.thinking_tokens)),
        ...Object.fromEntries(
          ['commandes', 'texte', 'gestes', 'debordements'].map((k) => [
            k,
            moyenne(l.map((r) => r.ecrit?.[k]))
          ])
        )
      }
    }
  }
  const rapports = { duree: [], cout: [] }
  for (const d of new Set(resultats.map((r) => r.defaut))) {
    const de = (camp, k) =>
      mediane(resultats.filter((r) => r.defaut === d && r.camp === camp).map((r) => r[k]))
    for (const [nom, k] of [
      ['duree', 'dureeMs'],
      ['cout', 'coutUsd']
    ]) {
      const [a, c] = [de('autowin', k), de('claude', k)]
      if (a && c) rapports[nom].push(a / c)
    }
  }
  const geo = (v) => (v.length ? Math.exp(v.reduce((s, x) => s + Math.log(x), 0) / v.length) : null)
  return { camps, autowinSurClaude: { duree: geo(rapports.duree), cout: geo(rapports.cout) } }
}

function jouer({ args, env, dossier, texte, journal }) {
  return new Promise((fin) => {
    const debut = Date.now()
    const p = spawn(resoudreClaude(), args, { cwd: dossier, env, windowsHide: true })
    const lignes = []
    let reste = ''
    let err = ''
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (b) => {
      const morceaux = (reste + b).split('\n')
      reste = morceaux.pop()
      for (const m of morceaux)
        try {
          lignes.push({ t: Date.now() - debut, e: JSON.parse(m) })
        } catch {
          /* ligne hors JSON : rien à mesurer */
        }
    })
    p.stderr.on('data', (b) => (err += b))
    const minuteur = setTimeout(() => p.kill(), 30 * 60 * 1000)
    p.on('close', (code) => {
      clearTimeout(minuteur)
      const utiles = lignes.filter((l) => l.e.type !== 'stream_event')
      writeFileSync(journal, utiles.map((l) => JSON.stringify(l)).join('\n'))
      fin({ code, dureeMs: Date.now() - debut, err: err.slice(-800), ...lireFlux(lignes) })
    })
    p.stdin.end(texte)
  })
}

/** Prépare les réglages relevés : gardes lues dans ce dossier, outils de l'app inertes. */
function installerReglages(reglages) {
  const settings = JSON.parse(readFileSync(path.join(reglages, 'settings.json'), 'utf8'))
  const ici = reglages.split('\\').join('/')
  const texte = JSON.stringify(settings).replace(/[^"\\]*autowin-os-settings-[^/"\\]+/g, ici)
  writeFileSync(path.join(reglages, 'settings-banc.json'), texte)
  const catalogue = path.join(reglages, 'outils-mcp.json')
  writeFileSync(
    path.join(reglages, 'mcp-inerte.json'),
    JSON.stringify({
      mcpServers: { autowin: { command: process.execPath, args: [ICI, '--serveur', catalogue] } }
    })
  )
  return JSON.parse(readFileSync(catalogue, 'utf8')).map((o) => o.name)
}

/** Serveur MCP inerte (stdio) : mêmes noms et descriptions que l'app, aucun effet. */
function serveurInerte(catalogue) {
  const tools = JSON.parse(readFileSync(catalogue, 'utf8'))
  let reste = ''
  process.stdin.setEncoding('utf8').on('data', (b) => {
    const morceaux = (reste + b).split('\n')
    reste = morceaux.pop()
    for (const m of morceaux.filter((x) => x.trim())) {
      const q = JSON.parse(m)
      if (q.id === undefined) continue
      const result =
        q.method === 'initialize'
          ? {
              protocolVersion: q.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'autowin', version: 'banc' }
            }
          : q.method === 'tools/list'
            ? { tools }
            : q.method === 'tools/call'
              ? { content: [{ type: 'text', text: 'Indisponible dans ce banc.' }], isError: true }
              : {}
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: q.id, result })}\n`)
    }
  })
}

/** Ce qui fige ce processus avant l'essai : copie et réglages. Rend de quoi le lancer. */
function preparerEssai(o) {
  const nom = `${o.defaut}-${o.camp}-${o.replique}`
  const dossier = preparer(o.defaut, path.join(o.copies, nom))
  const res = path.join(o.sortie, nom)
  mkdirSync(res, { recursive: true })
  const env = environnementPropre()
  let texte = prompt(o.defaut)
  if (o.camp === 'autowin') {
    Object.assign(env, {
      BASH_DEFAULT_TIMEOUT_MS: '300000',
      BASH_MAX_TIMEOUT_MS: '7200000',
      CLAUDE_ENV_FILE: path.join(MOD, 'runtime', 'raccourci-npx.sh').split('\\').join('/')
    })
    const avant = readFileSync(path.join(o.reglages, 'preambule.md'), 'utf8')
    texte = `${avant}UTILISATEUR: <message_utilisateur>${texte}</message_utilisateur>\n\n(Réponds à l'utilisateur / agis.)`
  }
  const appel = {
    args: argumentsDuCamp(o.camp, { ...o, dossier }),
    env,
    dossier,
    texte,
    journal: path.join(res, 'flux.jsonl')
  }
  return { o, nom, dossier, res, appel }
}

/** Ce qui fige ce processus après l'essai : diff, test caché, ménage. */
function jugerEssai({ o, nom, dossier, res }, r) {
  const { touches, diff } = capturerDiff(dossier)
  writeFileSync(path.join(res, 'diff.patch'), diff)
  const juge = oracle(o.defaut, dossier, touches, { mode: 'comportement' })
  writeFileSync(path.join(res, 'oracle.txt'), `${juge.tests.sortie}\n---\n${juge.typage.sortie}`)
  const f = r.resultat ?? {}
  const resultat = {
    defaut: o.defaut,
    camp: o.camp,
    replique: o.replique,
    atteint: juge.vert,
    dureeMs: r.dureeMs,
    outilsMs: r.outilsMs,
    premierTexteMs: r.premierTexteMs,
    coutUsd: f.total_cost_usd ?? null,
    tours: f.num_turns ?? null,
    jetonsSortie: f.usage?.output_tokens ?? null,
    usage: f.usage,
    modeles: Object.keys(f.modelUsage ?? {}),
    outils: r.outils,
    ecrit: r.ecrit,
    touches,
    fin: f.subtype ?? `code ${r.code} ${r.err}`,
    texteFinal: f.result
  }
  writeFileSync(path.join(res, 'resultat.json'), JSON.stringify(resultat, null, 2))
  nettoyer(dossier)
  console.log(
    `${juge.vert ? 'VERT ' : 'ROUGE'} ${nom} · ${Math.round(r.dureeMs / 1000)} s (outils ${Math.round(r.outilsMs / 1000)} s) · ${resultat.coutUsd?.toFixed(3)} $ · ${resultat.tours} tours · ${resultat.jetonsSortie} jetons écrits · ${JSON.stringify(r.outils)}`
  )
}

export function lireResultats(dossier) {
  return readdirSync(dossier)
    .map((n) => path.join(dossier, n, 'resultat.json'))
    .filter((f) => existsSync(f))
    .map((f) => JSON.parse(readFileSync(f, 'utf8')))
}

async function principal(args) {
  const opt = (nom, defaut) => {
    const k = args.indexOf(`--${nom}`)
    return k >= 0 ? args[k + 1] : defaut
  }
  if (args[0] === '--serveur') return serveurInerte(args[1])
  if (args[0] === '--bilan') {
    console.log(JSON.stringify(bilan(lireResultats(args[1])), null, 2))
    return
  }
  const camps = opt('camps', CAMPS.join(',')).split(',')
  if (!opt('reglages') || camps.some((c) => !CAMPS.includes(c))) {
    console.error('usage : --reglages <dossier> [--camps claude,autowin] … (voir l’en-tête)')
    process.exitCode = 2
    return
  }
  const reglages = path.resolve(opt('reglages'))
  const horodatage = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const commun = {
    reglages,
    outils: installerReglages(reglages),
    modele: opt('modele', 'claude-opus-5-6'),
    effort: opt('effort', 'low'),
    budget: Number(opt('budget', 3)),
    copies: path.join(os.tmpdir(), 'banc-autowin', `${horodatage}-${process.pid}`),
    sortie: path.resolve(
      opt('sortie', path.join(DEPOT, '.autowin-data/autowin-os/banc-autowin', horodatage))
    )
  }
  const file = []
  for (let replique = 1; replique <= Number(opt('repliques', 2)); replique++)
    for (const defaut of choisirDefauts(opt('defauts')))
      // Les deux camps d'un même essai partent ensemble : même charge du poste.
      for (const camp of camps) file.push({ ...commun, defaut, camp, replique })
  console.log(`${file.length} essais → ${commun.sortie}`)
  const essayer = async (nom, geste) => {
    try {
      return await geste()
    } catch (err) {
      console.log(`CASSE ${nom} : ${err.message}`)
      process.exitCode = 1
      return undefined
    }
  }
  const nomDe = (e) => `${e.defaut}-${e.camp}-${e.replique}`
  const parallele = Number(opt('parallele', 2))
  // Un lot à la fois : préparer et juger figent ce processus. Faits pendant qu'un agent tourne, ils
  // retardaient sa consigne jusqu'à 48 s et la lecture de sa fin, comptées dans son temps.
  while (file.length) {
    const lot = []
    for (const e of file.splice(0, parallele)) {
      const pret = await essayer(nomDe(e), () => preparerEssai(e))
      if (pret) lot.push(pret)
    }
    const joues = await Promise.all(lot.map((x) => essayer(x.nom, () => jouer(x.appel))))
    for (const [k, x] of lot.entries())
      if (joues[k]) await essayer(x.nom, () => jugerEssai(x, joues[k]))
  }
  console.log(JSON.stringify(bilan(lireResultats(commun.sortie)), null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await principal(process.argv.slice(2))
