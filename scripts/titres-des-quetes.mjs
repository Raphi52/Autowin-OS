/**
 * TITRES DES QUÊTES — rejoue le vrai calcul des quêtes sur les fils du poste et signale les titres mal coupés ou obscurs.
 *
 * Usage : node scripts/titres-des-quetes.mjs [--donnees <dossier>] [--tout] [--json]
 *   sans option : les titres signalés, avec leur motif et le texte entier ; code 1 s'il y en a
 *   --tout      : tous les titres, pour une relecture à l'œil (le signalement ne juge que la forme)
 *
 * Lecture seule : les données sont copiées dans un dossier jetable avant d'être ouvertes. Le calcul est
 * celui des sources de cette copie de travail, pas celui de l'app ouverte.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { copierDonnees, trouverSource } from './banc-memoire-conversations.mjs'

const RACINE = fileURLToPath(new URL('..', import.meta.url))
const INTERNE = '--calcul-interne'
const RESULTAT = 'quetes.json'

const pair = (texte, ouvrant, fermant) =>
  texte.split(ouvrant).length === texte.split(fermant).length

const FIN_EN_SUSPENS =
  /(?:^|\s)(?:et|ou|de|du|des|la|le|les|à|au|aux|pour|sur|dans|par|un|une|que|qui|avec|sans|en|ne|ce|cette|ces|son|sa|ses|ton|ta|tes|mes|mon|ma|[dlnscj]['’])…?$/iu

/** Ce qui, dans la seule FORME d'un titre, le rend illisible. Vide : rien à redire. */
export function defautsDuTitre(titre) {
  const defauts = []
  if (!pair(titre, '«', '»') || !pair(titre, '(', ')')) defauts.push('signe jamais refermé')
  if (titre.endsWith('…')) defauts.push('coupé en pleine phrase')
  if (FIN_EN_SUSPENS.test(titre)) defauts.push('fini sur un mot de liaison')
  if (/https?:\/\/|[A-Z]:\\|(?:[\w.-]+[\\/]){2,}/u.test(titre)) defauts.push('chemin ou adresse')
  if ((titre.match(/\p{L}{2,}/gu) ?? []).length < 3) defauts.push('trop court pour dire quoi')
  return defauts
}

/** Dans le processus enfant : compile les sources, charge la copie, calcule, écrit les quêtes. */
async function calculer(dossier) {
  const sortie = join(dossier, 'quetes.mjs')
  await createRequire(import.meta.url)('esbuild').build({
    stdin: {
      contents: `export { ConversationStore } from './src/main/store/conversations'
export { persistConversations } from './src/main/store/conversations-disk'
export { creerFichesDeDemande } from './src/main/board/fiches-de-demande'
export { creerCalculateurDeCarte } from './src/main/board/carte-des-besoins'
export { quetesDeLaCarte } from './src/main/board/quetes'`,
      resolveDir: RACINE,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: sortie,
    external: ['electron'],
    logLevel: 'silent'
  })
  const code = await import(pathToFileURL(sortie).href)
  const fils = new code.ConversationStore()
  await code.persistConversations(fils, join(dossier, 'conversations.json')).archivesChargees
  const conversations = fils.listAvecTexte()
  const carte = await code
    .creerCalculateurDeCarte({
      lireConversations: () => conversations,
      lireRuns: async () => [],
      lireFiches: code.creerFichesDeDemande({ racine: dossier }).fichesParDemande
    })
    .calculer()
  const quetes = await code.quetesDeLaCarte({ carte, conversations, maintenant: Date.now() })
  writeFileSync(join(dossier, RESULTAT), JSON.stringify(quetes))
}

/** Les quêtes du poste. Un processus à part : la base des archives reste ouverte jusqu'à sa fin, et Windows refuse d'effacer un fichier ouvert. */
function quetesDuPoste(source) {
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-titres-'))
  try {
    copierDonnees(source, dossier)
    mkdirSync(join(dossier, 'demandes'))
    cpSync(join(source, 'demandes', 'index.jsonl'), join(dossier, 'demandes', 'index.jsonl'))
    const enfant = spawnSync(
      process.execPath,
      ['--no-warnings', fileURLToPath(import.meta.url), INTERNE, dossier],
      { cwd: RACINE, encoding: 'utf8', windowsHide: true }
    )
    if (enfant.status !== 0) throw new Error(enfant.stderr || `calcul arrêté (${enfant.status})`)
    return JSON.parse(readFileSync(join(dossier, RESULTAT), 'utf8'))
  } finally {
    rmSync(dossier, { recursive: true, force: true, maxRetries: 5 })
  }
}

function principal(argv) {
  const quetes = quetesDuPoste(trouverSource(argv))
  const titres = quetes.flatMap((q) => [
    { sorte: 'quête', fil: q.conversationId, titre: q.titre, texte: q.etapes[0]?.texte },
    ...q.etapes.map((e) => ({
      sorte: e.etat,
      fil: e.conversationId,
      titre: e.titre,
      texte: e.texte
    }))
  ])
  const juges = titres.map((t) => ({ ...t, defauts: defautsDuTitre(t.titre) }))
  const signales = juges.filter((t) => t.defauts.length)
  const montres = argv.includes('--tout') ? juges : signales
  if (argv.includes('--json')) console.log(JSON.stringify(montres, null, 1))
  else
    for (const { sorte, fil, titre, texte, defauts } of montres) {
      console.log(
        `[${fil} · ${sorte}] ${titre}${defauts.length ? `  ⟵ ${defauts.join(', ')}` : ''}`
      )
      if (texte && texte !== titre)
        console.log(`      ${texte.slice(0, 260).replace(/\s+/gu, ' ')}`)
    }
  console.error(`${quetes.length} quêtes, ${titres.length} titres, ${signales.length} signalés`)
  process.exitCode = signales.length ? 1 : 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, dossier] = process.argv.slice(2)
  // Le store garde des minuteries : sans sortie franche, l'enfant ne finirait pas.
  if (mode === INTERNE) calculer(dossier).then(() => process.exit(0))
  else principal(process.argv.slice(2))
}
