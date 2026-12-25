/**
 * LES VRAIS NOMS, DANS LE REFUS. SQL Server répond « Invalid column name 'X' » sans dire ce qui existe :
 * l'agent devine un autre nom, est refusé encore, puis finit par lire le schéma.
 *
 * Mesuré du 18 au 25/12/2026 : 175 des 325 lectures refusées par `sql_query` étaient un nom de colonne
 * ou de table deviné (Msg 207 et 208), et une sur trois était suivie d'une lecture du schéma. Le schéma
 * des tables citées est donc lu ici, une fois, et joint au refus.
 *
 * Ce module ne parle pas au serveur : il compose la lecture et met en forme sa réponse.
 */

/** Assez pour lister deux grandes tables, sans noyer le contexte du modèle. */
const MAX_AIDE = 2_500
const PROCHES_MAX = 5
/** En dessous, deux noms n'ont en commun que des bouts sans rapport. */
const RESSEMBLANCE_MIN = 0.3

export interface NomsInvalides {
  colonnes: string[]
  objets: string[]
}

export interface LigneDeSchema {
  t: string
  c?: string
}

const uniques = (noms: string[]): string[] => [...new Set(noms)]

/** Les noms que SQL Server vient de refuser, lus dans son message. */
export function nomsInvalides(detail: string): NomsInvalides {
  const lire = (motif: RegExp): string[] => uniques([...detail.matchAll(motif)].map((m) => m[1]))
  return {
    colonnes: lire(/Invalid column name '([^']+)'/g),
    objets: lire(/Invalid object name '([^']+)'/g)
  }
}

/** Le dernier segment d'un nom, sans crochets ni guillemets : `[dbo].[DEMANDE]` → `DEMANDE`. */
const nomSimple = (nom: string): string => (nom.split('.').at(-1) ?? nom).replace(/["[\]]/g, '')

const SEGMENT = String.raw`(?:\[[^\]]+\]|"[^"]+"|[\w$#]+)`
const TABLE_LUE = new RegExp(
  String.raw`\b(?:FROM|JOIN)\s+(${SEGMENT}(?:\s*\.\s*${SEGMENT})*)`,
  'gi'
)

/** Les tables que la requête lit. Une chaîne ou un commentaire peut contenir « from » : ils sont retirés. */
export function tablesDeLaRequete(query: string): string[] {
  const nue = query
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
  return uniques([...nue.matchAll(TABLE_LUE)].map((m) => nomSimple(m[1].replace(/\s+/g, ''))))
}

const litteral = (texte: string): string => `'${texte.replaceAll("'", "''")}'`

/**
 * La lecture du schéma qui répond à ces noms refusés, ou `undefined` si rien d'utile n'est à lire.
 * Une colonne se cherche dans les tables de la requête ; une table, parmi celles qui partagent un mot.
 */
export function requeteDuSchema(noms: NomsInvalides, query: string): string | undefined {
  if (noms.objets.length) {
    const mots = uniques(
      noms.objets.flatMap((o) => nomSimple(o).split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/))
    ).filter((m) => m.length >= 4)
    if (!mots.length) return undefined
    const filtre = mots.map((m) => `TABLE_NAME LIKE ${litteral(`%${m}%`)}`).join(' OR ')
    return `SELECT TABLE_SCHEMA + '.' + TABLE_NAME AS t FROM INFORMATION_SCHEMA.TABLES WHERE ${filtre}`
  }
  const tables = tablesDeLaRequete(query)
  if (!noms.colonnes.length || !tables.length) return undefined
  return (
    'SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM INFORMATION_SCHEMA.COLUMNS ' +
    `WHERE TABLE_NAME IN (${tables.map(litteral).join(', ')}) ORDER BY TABLE_NAME, ORDINAL_POSITION`
  )
}

function paires(nom: string): Set<string> {
  const n = nom.toUpperCase()
  return new Set(Array.from({ length: Math.max(0, n.length - 1) }, (_, i) => n.slice(i, i + 2)))
}

/** Part des paires de lettres communes (indice de Dice) : tolère un mot en plus, en moins ou déplacé. */
export function ressemblance(a: string, b: string): number {
  const [pa, pb] = [paires(a), paires(b)]
  if (!pa.size || !pb.size) return 0
  let communes = 0
  for (const p of pa) if (pb.has(p)) communes += 1
  return (2 * communes) / (pa.size + pb.size)
}

function lesPlusProches(vise: string, candidats: readonly string[]): string[] {
  return candidats
    .map((nom) => ({ nom, note: ressemblance(nomSimple(vise), nomSimple(nom)) }))
    .filter((x) => x.note >= RESSEMBLANCE_MIN)
    .sort((a, b) => b.note - a.note)
    .slice(0, PROCHES_MAX)
    .map((x) => x.nom)
}

function aideSurLesTables(objets: readonly string[], tables: readonly string[]): string {
  return objets
    .map((o) => {
      const proches = lesPlusProches(o, tables)
      return proches.length
        ? `« ${o} » n’existe pas dans cette base. Tables proches : ${proches.join(', ')}.`
        : `« ${o} » n’existe pas dans cette base, et aucune table n’a un nom proche.`
    })
    .join(' ')
    .slice(0, MAX_AIDE)
}

/** La phrase jointe au refus : les noms proches d'abord, puis les colonnes de chaque table. */
export function aideSurLesNoms(noms: NomsInvalides, lignes: readonly LigneDeSchema[]): string {
  if (noms.objets.length) return aideSurLesTables(noms.objets, uniques(lignes.map((l) => l.t)))
  const parTable = new Map<string, string[]>()
  for (const { t, c } of lignes) if (c) parTable.set(t, [...(parTable.get(t) ?? []), c])
  const toutes = [...parTable].flatMap(([t, cs]) => cs.map((c) => `${t}.${c}`))
  const phrases = noms.colonnes.flatMap((nom) => {
    const proches = lesPlusProches(nom, toutes)
    return proches.length ? [`Proches de « ${nom} » : ${proches.join(', ')}.`] : []
  })
  for (const [table, colonnes] of parTable) {
    const place = MAX_AIDE - phrases.join(' ').length
    const liste = `Colonnes de ${table} : ${colonnes.join(', ')}.`
    // Une liste coupée au milieu d'un nom ferait deviner de nouveau : elle s'arrête à une virgule.
    if (liste.length <= place) phrases.push(liste)
    else if (place > 200)
      phrases.push(
        `${liste.slice(0, place).replace(/, [^,]*$/, '')}… (${colonnes.length} en tout).`
      )
  }
  return phrases.join(' ')
}
