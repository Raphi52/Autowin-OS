import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureAutowinAppData } from './app-data'
import { readDurableJson, writeDurableJson } from '../fichiers/durable-json'
import { isRecord as isPlainObject } from '../../shared/is-record'

/**
 * REGISTRE NATIF — source LOCALE unique des capacités, sans aucun sous-processus externe :
 *  - inventaire skills = scan disque des racines de skills (SKILL.md), déjà présent sur le poste ;
 *  - inventaire tools/plugins/hooks = un CATALOGUE local déclaratif (`catalog.v1.json`), amorçable une
 *    fois via un snapshot puis figé (ces vues sont de l'AFFICHAGE — jamais injectées aux modèles) ;
 *  - état enabled/disabled = un fichier de préférences local (`enablement.v1.json`).
 *
 * `capability-controls.ts` lit exclusivement ce registre (générique tous providers).
 */

export interface RegistryItem {
  id: string
  label: string
  description: string
  enabled: boolean
  mutable: boolean
  source?: string
}
export type RegistryKind = 'skills' | 'hooks' | 'tools' | 'plugins'

interface Enablement {
  schemaVersion?: 1
  skills?: Record<string, boolean>
  tools?: Record<string, boolean>
  plugins?: Record<string, boolean>
  hooks?: Record<string, boolean>
}
interface Catalog {
  tools?: Omit<RegistryItem, 'enabled'>[]
  plugins?: Omit<RegistryItem, 'enabled'>[]
  hooks?: Omit<RegistryItem, 'enabled'>[]
}

const REGISTRY_KINDS: RegistryKind[] = ['skills', 'hooks', 'tools', 'plugins']

function booleanRecord(value: unknown): Record<string, boolean> | undefined {
  if (!isPlainObject(value)) return undefined
  const entries = Object.entries(value)
  if (entries.some(([id, enabled]) => !id.trim() || typeof enabled !== 'boolean')) return undefined
  return Object.fromEntries(entries) as Record<string, boolean>
}

function decodeEnablementMaps(value: Record<string, unknown>): Enablement | undefined {
  const decoded: Enablement = {}
  for (const kind of REGISTRY_KINDS) {
    if (value[kind] === undefined) return undefined
    const state = booleanRecord(value[kind])
    if (!state) return undefined
    decoded[kind] = state
  }
  return decoded
}

function decodeEnablement(value: unknown): Enablement | undefined {
  if (!isPlainObject(value)) return undefined
  if (value.schemaVersion !== 1) return undefined
  const decoded = decodeEnablementMaps(value)
  return decoded ? { schemaVersion: 1, ...decoded } : undefined
}

function decodeLegacyPartialEnablement(value: unknown): Enablement | undefined {
  if (!isPlainObject(value)) return undefined
  if (value.schemaVersion !== undefined) return undefined
  if (Object.keys(value).some((key) => !REGISTRY_KINDS.includes(key as RegistryKind))) {
    return undefined
  }

  const decoded: Enablement = {}
  let hasKnownMap = false
  for (const kind of REGISTRY_KINDS) {
    if (value[kind] === undefined) continue
    const state = booleanRecord(value[kind])
    if (!state) return undefined
    decoded[kind] = state
    hasKnownMap = true
  }
  return hasKnownMap ? decoded : undefined
}

function completeEnablement(value: Enablement): Enablement {
  return {
    schemaVersion: 1,
    skills: value.skills ?? {},
    tools: value.tools ?? {},
    plugins: value.plugins ?? {},
    hooks: value.hooks ?? {}
  }
}

function readEnablement(path: string): Enablement {
  try {
    return readDurableJson(path, decodeEnablement) ?? {}
  } catch (error) {
    // L'ancien writer ne produisait pas de backup. S'il en existe un, la paire
    // appartient au format durable courant et doit rester fail-closed.
    if (existsSync(`${path}.bak`)) throw error

    let unversioned: Enablement | undefined
    try {
      unversioned = readDurableJson(path, decodeLegacyPartialEnablement)
    } catch {
      throw error
    }
    if (!unversioned) return {}

    const migrated = completeEnablement(unversioned)
    // Le décodeur précédent protège le legacy pendant la première publication.
    // La seconde remplace ensuite ce backup par le snapshot courant versionné.
    writeDurableJson(path, migrated, decodeEnablement, {
      decodePrevious: decodeLegacyPartialEnablement
    })
    writeDurableJson(path, migrated, decodeEnablement)
    return migrated
  }
}

function registryDir(base = ensureAutowinAppData()): string {
  const dir = join(base, 'registry')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}
export function enablementPath(base = ensureAutowinAppData()): string {
  return join(registryDir(base), 'enablement.v1.json')
}
function catalogPath(base = ensureAutowinAppData()): string {
  return join(registryDir(base), 'catalog.v1.json')
}

function readJson<T>(path: string, fallback: T): T {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback
  } catch {
    return fallback
  }
}

/**
 * Emplacements possibles des skills EMBARQUÉES avec l'application, par ordre de préférence.
 *
 * Le chemin doit résoudre en dev ET en application packagée : `process.cwd()` vaut la racine du dépôt
 * en dev mais pas après empaquetage, où le code vit dans `app.asar`. On tente donc plusieurs candidats
 * et on garde le premier qui porte réellement des skills — vérifier plutôt que supposer un layout.
 * `__dirname` est absent quand ce module tourne en ESM (vitest) : on le sonde au lieu de le supposer.
 */
function bundledSkillsCandidates(): string[] {
  const candidates: string[] = []
  if (process.env.AUTOWIN_SKILLS_ROOT) candidates.push(process.env.AUTOWIN_SKILLS_ROOT)
  candidates.push(join(process.cwd(), 'skills'))
  const here = typeof __dirname === 'string' ? __dirname : undefined
  // Packagé : le bundle vit dans `<app>/out/main` → la racine `skills/` est deux niveaux au-dessus.
  if (here) candidates.push(join(here, '..', '..', 'skills'), join(here, '..', 'skills'))
  const resources = (process as { resourcesPath?: string }).resourcesPath
  if (resources) candidates.push(join(resources, 'app.asar', 'skills'), join(resources, 'skills'))
  return candidates
}

/** Première racine embarquée qui porte VRAIMENT des skills (sinon undefined — jamais un chemin deviné). */
export function bundledSkillsRoot(
  candidates = bundledSkillsCandidates()
): string | undefined {
  return candidates.find(
    (candidate) =>
      existsSync(join(candidate, '_engine', 'ENGINE.md')) ||
      existsSync(join(candidate, 'build', 'SKILL.md'))
  )
}

/**
 * Racines de skills scannées — UNIQUEMENT celles d'Autowin : la racine EMBARQUÉE (dépôt `skills/`) en
 * tête, puis la racine Autowin du poste `%LOCALAPPDATA%/autowin-os/skills`.
 *
 * Décision utilisateur du 2026-09-26 : « je garde que les skills d'autowin ». Avant, les kits
 * externes `~/.codex/skills` et `~/.claude/skills` étaient lus aussi : leurs skills (`_engine`,
 * `autowin-setup`, `capafy-publisher`) entraient dans la palette `/` et dans l'état remis au modèle à
 * chaque tour. `_engine` en est le cas d'école : ignoré dans le dépôt (il n'y porte pas de SKILL.md),
 * il revenait par `~/.claude`, où l'installeur du kit Claude Code lui en pose un. Ces dossiers restent
 * INTACTS — Claude Code s'en sert ; seule l'app cesse de les lire. L'ancienne échappatoire
 * `AUTOWIN_SKILLS_PREFER_LOCAL`, qui remettait `~/.claude` devant, disparaît avec eux.
 */
export function skillRoots(
  localAppData = process.env.LOCALAPPDATA,
  bundled = bundledSkillsRoot()
): string[] {
  const roots = bundled ? [bundled] : []
  if (localAppData) roots.push(join(localAppData, 'autowin-os', 'skills'))
  return roots
}

interface SkillLue {
  /** Le champ `name:` du SKILL.md ; à défaut le nom du dossier. */
  id: string
  /**
   * Description declaree dans le front-matter. Sert de libelle a la palette `/` du chat : une skill
   * sans phrase utile s'y affichait « Skill (SKILL.md) », ce qui n'aide personne a choisir.
   */
  description?: string
}

function skillDuTexte(md: string, dossier: string): SkillLue {
  return {
    id: /^name:\s*(.+)$/m.exec(md)?.[1].trim() ?? dossier,
    description: descriptionDuFrontMatter(md)
  }
}

/**
 * La description d'un SKILL.md, SOURCE UNIQUE pour la palette `/` et pour la vue Settings › Skills
 * (`skill-registry.ts`). Cette vue avait son propre lecteur : il affichait « >- » pour une
 * description repliée et coupait à la première apostrophe (« À utiliser quand l »).
 */
export function descriptionDuFrontMatter(md: string): string | undefined {
  const lignes = md.replace(/\r/gu, '').split('\n')
  const index = lignes.findIndex((ligne) => /^description:/u.test(ligne))
  if (index < 0) return undefined
  const tete = lignes[index].replace(/^description:\s*/u, '').trim()
  /**
   * `description: >-` ou `|` — scalaire YAML replié : la valeur vit sur les lignes INDENTÉES qui
   * suivent. Lire la seule première ligne rendait littéralement « >- », et c'est ce qui se serait
   * affiché comme libellé dans la palette (vérifié sur build/frame/judge/kaizen/scout/terrain).
   */
  if (/^[|>][-+\d]*$/u.test(tete)) {
    const suite: string[] = []
    for (const ligne of lignes.slice(index + 1)) {
      if (!/^\s+\S/u.test(ligne)) break
      suite.push(ligne.trim())
    }
    const replie = suite.join(' ').trim()
    return replie.length > 0 ? replie : undefined
  }
  const texte = tete.replace(/^["']|["']$/gu, '').trim()
  return texte.length > 0 ? texte : undefined
}

/** Les skills d'une racine : chaque dossier qui porte un SKILL.md, dans l'ordre du disque. */
function lireLaRacine(root: string): SkillLue[] {
  const skills: SkillLue[] = []
  let dossiers: string[]
  try {
    dossiers = readdirSync(root)
  } catch {
    return skills
  }
  for (const dossier of dossiers) {
    try {
      skills.push(skillDuTexte(readFileSync(join(root, dossier, 'SKILL.md'), 'utf8'), dossier))
    } catch {
      // Un fichier, ou un dossier sans SKILL.md : pas une skill.
    }
  }
  return skills
}

async function lireLaRacineHorsFil(root: string): Promise<SkillLue[]> {
  const dossiers = await readdir(root).catch(() => [] as string[])
  const skills = await Promise.all(
    dossiers.map((dossier) =>
      readFile(join(root, dossier, 'SKILL.md'), 'utf8').then(
        (md) => skillDuTexte(md, dossier),
        () => undefined
      )
    )
  )
  return skills.filter((skill) => skill !== undefined)
}

/**
 * LES SKILLS DÉJÀ LUES, PAR RACINE. Chaque message, chaque tour et chaque ouverture des réglages les
 * demande : tous les SKILL.md, relus en bloquant, ont figé la fenêtre 56 s d'un coup. La date du dossier
 * dit tout de suite si une skill est arrivée ou partie ; un texte modifié dans une skill déjà connue est
 * vu à la demande qui suit sa relecture, faite hors du fil de la fenêtre.
 */
const racinesLues = new Map<
  string,
  { date: number; skills: SkillLue[]; relecture?: Promise<void> }
>()

function skillsDeLaRacine(root: string): SkillLue[] {
  let date: number
  try {
    date = statSync(root).mtimeMs
  } catch {
    racinesLues.delete(root)
    return []
  }
  const lue = racinesLues.get(root)
  if (lue?.date === date) {
    void relireLaRacine(root)
    return lue.skills
  }
  const skills = lireLaRacine(root)
  racinesLues.set(root, { date, skills })
  return skills
}

async function relireLaRacine(root: string): Promise<void> {
  const lue = racinesLues.get(root)
  if (lue?.relecture) return lue.relecture
  const relecture = (async () => {
    // La date d'AVANT la lecture : un ajout pendant qu'on lit la rendra périmée, donc relue.
    const date = (await stat(root).catch(() => null))?.mtimeMs
    const skills = await lireLaRacineHorsFil(root)
    if (racinesLues.get(root) !== lue) return
    if (date === undefined) racinesLues.delete(root)
    else racinesLues.set(root, { date, skills })
  })()
  if (lue) lue.relecture = relecture
  return relecture
}

/** Relit toutes les skills sans tenir la fenêtre : `nativeSkills` les rend ensuite de mémoire. */
export async function relireLesSkillsHorsFil(): Promise<void> {
  await Promise.all(skillRoots().map(relireLaRacine))
}

export function nativeSkills(base = ensureAutowinAppData()): RegistryItem[] {
  const enablement = readEnablement(enablementPath(base)).skills ?? {}
  const seen = new Set<string>()
  const items: RegistryItem[] = []
  for (const root of skillRoots()) {
    for (const { id, description } of skillsDeLaRacine(root)) {
      if (seen.has(id)) continue // premier-gagne (dédup cross-racines)
      seen.add(id)
      items.push({
        id,
        label: id,
        description: description ?? 'Skill (SKILL.md)',
        enabled: enablement[id] !== false, // actif par défaut ; seul un false explicite désactive
        mutable: true,
        source: 'disque'
      })
    }
  }
  return items
}

function catalogControls(
  kind: 'tools' | 'plugins' | 'hooks',
  base = ensureAutowinAppData()
): RegistryItem[] {
  const catalog = readJson<Catalog>(catalogPath(base), {})
  const decls = catalog[kind] ?? []
  const enablement = readEnablement(enablementPath(base))[kind] ?? {}
  return decls.map((d) => ({ ...d, enabled: enablement[d.id] !== false }))
}

/** Inventaire natif d'un type de capacité (source locale, sans sous-processus). */
export function listNativeRegistry(
  kind: RegistryKind,
  base = ensureAutowinAppData()
): RegistryItem[] {
  if (kind === 'skills') return nativeSkills(base)
  return catalogControls(kind, base)
}

/** Active/désactive un élément dans l'état local (persisté). Pas de redémarrage forcé requis. */
export function setNativeEnablement(
  kind: RegistryKind,
  id: string,
  enabled: boolean,
  base = ensureAutowinAppData()
): RegistryItem[] {
  const path = enablementPath(base)
  const state = readEnablement(path)
  const kindState = { ...(state[kind] ?? {}) }
  kindState[id] = enabled
  const next = completeEnablement({ ...state, [kind]: kindState })
  writeDurableJson(path, next, decodeEnablement)
  return listNativeRegistry(kind, base)
}

/** Amorçage : rafraîchit le catalogue des types fournis, sans écraser l'activation déjà choisie. */
export function seedRegistrySnapshot(
  snapshot: Partial<Record<RegistryKind, RegistryItem[]>>,
  base = ensureAutowinAppData()
): void {
  const enablementFile = enablementPath(base)
  const catalogFile = catalogPath(base)
  const existingEnablement = readEnablement(enablementFile)
  const enablement: Enablement = { ...existingEnablement }
  // Le catalogue est RAFRAÎCHI à chaque amorçage pour les types fournis (les autres sont gardés) :
  // figé au premier démarrage, il masquait toute commande ajoutée ensuite (34 outils au 2026-08-31).
  const catalog: Catalog = readJson<Catalog>(catalogFile, {})
  for (const kind of ['skills', 'tools', 'plugins', 'hooks'] as RegistryKind[]) {
    const items = snapshot[kind]
    if (!items) continue
    enablement[kind] = {
      ...Object.fromEntries(items.map((i) => [i.id, i.enabled])),
      ...(existingEnablement[kind] ?? {})
    }
    if (kind !== 'skills') {
      catalog[kind] = items.map(({ id, label, description, mutable, source }) => ({
        id,
        label,
        description,
        mutable,
        source
      }))
    }
  }
  // Un toggle peut créer enablement.v1.json avant que le catalogue soit amorcé :
  // chaque fichier est donc initialisé indépendamment, sans écraser l'état déjà choisi.
  writeFileSync(catalogFile, JSON.stringify(catalog, null, 2), 'utf8')
  writeDurableJson(enablementFile, completeEnablement(enablement), decodeEnablement)
}
