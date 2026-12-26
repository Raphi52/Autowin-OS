#!/usr/bin/env node
/**
 * RENDEMENT, LES LEVIERS : ce que coûtent les causes de gaspillage, et ce que chaque changement a vraiment rapporté.
 *
 *   npm run rendement                     bilan : causes des 7 derniers jours, puis chaque levier avant/après
 *   npm run rendement -- amorcer          relit tous les journaux passés (rejouable sans doubler)
 *   npm run rendement -- noter --cause <id> --geste pousse|coupe --membre "<quoi>" --annuler "<comment défaire>" [--depuis <date ISO>]
 *   npm run rendement -- clore <id du levier> --motif "<gardé ou retiré, et pourquoi>"
 *   [--donnees <dossier autowin-os>] sur chaque commande
 *
 * Les règles (seuils, verdict) vivent dans `src/main/chat/rendement-fin-de-tache.ts`, que l'app joue après
 * chaque tâche : ce script les importe, il ne les recopie pas.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  FENETRE_MS,
  LIBELLE_DES_CAUSES,
  TOURS_POUR_JUGER,
  ajouterReleves,
  ecrireLeviers,
  effetDuLevier,
  lireLeviers,
  lireReleves,
  relevesDuFil
} from '../src/main/chat/rendement-fin-de-tache.ts'
import { dossierDonneesParDefaut } from './autowin-client.mjs'
import { ajouterArchives, texteDuMessage } from './conversations-sur-disque.mjs'

const lireJsonl = (fichier) => {
  try {
    return readFileSync(fichier, 'utf8')
      .split('\n')
      .flatMap((l) => {
        try {
          return l.trim() ? [JSON.parse(l)] : []
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

/** Demande et échec de chaque tour, lus dans les conversations (instantané, archives, puis journal). */
function toursConnus(donnees) {
  const fichier = join(donnees, 'conversations.json')
  const base = JSON.parse(readFileSync(fichier, 'utf8'))
  const fils = ajouterArchives(new Map(base.map((c) => [c.id, c])), fichier)
  for (const r of lireJsonl(`${fichier}.journal.jsonl`)) {
    if (r.op === 'upsert' && r.conversation?.id) fils.set(r.conversation.id, r.conversation)
    else if (r.op === 'append-messages') fils.get(r.id)?.messages?.push(...(r.messages ?? []))
  }
  const demandes = new Map()
  const echoues = new Set()
  for (const fil of fils.values()) {
    let demande = ''
    for (const m of fil.messages ?? []) {
      if (m.role === 'user') demande = texteDuMessage(m)
      else if (m.turnId) {
        demandes.set(m.turnId, demande)
        if (m.status === 'failed') echoues.add(m.turnId)
      }
    }
  }
  return { demandes, echoues }
}

export async function amorcer(donnees) {
  const { demandes, echoues } = toursConnus(donnees)
  const connus = new Set((await lireReleves(donnees)).map((r) => r.tour))
  const neufs = readdirSync(join(donnees, 'activity'))
    .filter((f) => /^conv-\d+\.jsonl$/u.test(f))
    .flatMap((f) =>
      relevesDuFil(f.slice(0, -6), lireJsonl(join(donnees, 'activity', f)), demandes, echoues)
    )
    .filter((r) => !connus.has(r.tour))
  await ajouterReleves(donnees, neufs)
  return neufs.length
}

const usd = (n) => `${n.toFixed(2)} $`

export async function bilan(donnees, maintenant = Date.now()) {
  const releves = await lireReleves(donnees)
  const recents = releves.filter((r) => maintenant - r.ts < FENETRE_MS)
  const total = recents.reduce((s, r) => s + r.usd, 0)
  const lignes = [
    `${recents.length} tours en 7 jours, ${usd(total)}.`,
    '',
    'Causes (un tour peut en porter plusieurs) :'
  ]
  for (const [cause, libelle] of Object.entries(LIBELLE_DES_CAUSES)) {
    const tours = recents.filter((r) => r.causes.includes(cause))
    const somme = tours.reduce((s, r) => s + r.usd, 0)
    lignes.push(
      `  ${cause} : ${tours.length} tours, ${usd(somme)} (${total ? Math.round((100 * somme) / total) : 0} %) — ${libelle}`
    )
  }
  lignes.push('', 'Leviers :')
  const leviers = await lireLeviers(donnees)
  if (!leviers.length) lignes.push('  aucun')
  for (const l of leviers) {
    const e = effetDuLevier(l, releves)
    lignes.push(
      `  ${l.id} · ${l.geste} « ${l.membre} » (${l.cause}) : ${l.clos ?? e.verdict}`,
      `    ${e.reglage || 'aucun tour depuis'} — avant ${e.avant.tours} tours, ${usd(e.avant.usd)}, ${e.avant.minutes.toFixed(1)} min ; après ${e.apres.tours} tours, ${usd(e.apres.usd)}, ${e.apres.minutes.toFixed(1)} min (médianes ; jugé à partir de ${TOURS_POUR_JUGER} de chaque côté)`
    )
  }
  return lignes.join('\n')
}

export async function noter(
  donnees,
  { cause, geste, membre, annuler, depuis },
  maintenant = Date.now()
) {
  if (!Object.hasOwn(LIBELLE_DES_CAUSES, cause ?? ''))
    throw new Error(`--cause parmi : ${Object.keys(LIBELLE_DES_CAUSES).join(', ')}`)
  if (geste !== 'pousse' && geste !== 'coupe') throw new Error('--geste pousse ou coupe')
  if (!membre?.trim()) throw new Error('--membre : ce qui a été ajouté ou retiré')
  if (!annuler?.trim())
    throw new Error('--annuler : comment défaire ; sans retour arrière, pas de levier')
  const quand = depuis ? Date.parse(depuis) : maintenant
  if (!Number.isFinite(quand)) throw new Error(`--depuis illisible : ${depuis}`)
  const leviers = await lireLeviers(donnees)
  const id = `L${leviers.length + 1}`
  await ecrireLeviers(donnees, [...leviers, { id, depuis: quand, cause, geste, membre, annuler }])
  return id
}

export async function clore(donnees, id, motif) {
  if (!motif?.trim()) throw new Error('--motif : gardé ou retiré, et pourquoi')
  const leviers = await lireLeviers(donnees)
  if (!leviers.some((l) => l.id === id)) throw new Error(`levier inconnu : ${id}`)
  await ecrireLeviers(
    donnees,
    leviers.map((l) => (l.id === id ? { ...l, clos: motif } : l))
  )
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2)
  const opt = (nom) => {
    const i = args.indexOf(`--${nom}`)
    return i >= 0 ? args[i + 1] : undefined
  }
  const donnees = resolve(
    opt('donnees') ?? dossierDonneesParDefaut(dirname(fileURLToPath(import.meta.url)))
  )
  const commande = args[0]?.startsWith('--') ? undefined : args[0]
  try {
    if (commande === 'amorcer') console.log(`${await amorcer(donnees)} tours relevés.`)
    else if (commande === 'noter')
      console.log(
        `Levier ${await noter(donnees, {
          cause: opt('cause'),
          geste: opt('geste'),
          membre: opt('membre'),
          annuler: opt('annuler'),
          depuis: opt('depuis')
        })} noté.`
      )
    else if (commande === 'clore') {
      await clore(donnees, args[1], opt('motif'))
      console.log(`Levier ${args[1]} clos.`)
    } else if (commande && commande !== 'bilan') throw new Error(`commande inconnue : ${commande}`)
    else console.log(await bilan(donnees))
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exitCode = 1
  }
}
