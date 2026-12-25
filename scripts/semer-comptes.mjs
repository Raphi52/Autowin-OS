/**
 * PLUSIEURS COMPTES CLAUDE ET CHATGPT DANS L'INSTANCE CACHÉE : `ui-capture.mjs --comptes` les montre et les bascule.
 *
 * Un profil neuf n'a qu'un compte par service : le popup des quotas s'y capture sans rien à choisir, et un clic
 * de bascule ne s'y prouve pas. Ce module pose dans les données de l'INSTANCE des comptes inventés, qui portent
 * les identifiants des mesures d'essai de l'app (`margesDeTest`, src/main/ipc/models.ts) : chaque compte s'affiche
 * donc avec ses jauges. Aucune session n'est posée, les vrais comptes ne sont ni lus ni écrits.
 *
 * Après la capture, `comptesActifs` relit sur le disque de l'instance le compte actif de chaque service : c'est
 * la preuve qu'un clic a changé le compte de l'app, et pas seulement la couleur d'une puce.
 *
 * Pas de compte Gemini : sa bascule passe par le coffre Windows du poste, commun à toutes les instances.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Mêmes noms que dans src/main/index.ts : le fichier d'état et le dossier des sessions de chaque service. */
const SERVICES = {
  claude: {
    etat: 'claude-accounts.json',
    dossiers: 'claude-accounts',
    actif: 'fixture-vide',
    comptes: [
      { id: 'fixture-vide', label: 'vide@exemple.fr' },
      { id: 'fixture-relais', label: 'relais@exemple.fr' }
    ]
  },
  codex: {
    etat: 'codex-comptes.json',
    dossiers: 'codex-comptes',
    actif: 'default',
    comptes: [{ id: 'fixture-presque-vide', label: 'presque-vide@exemple.fr' }]
  }
}

/** Pose les comptes dans `destination`, la racine de données de l'instance. Des comptes déjà là restent intacts. */
export function semerComptes(destination, maintenant = new Date().toISOString()) {
  for (const { etat } of Object.values(SERVICES)) {
    const fichier = join(destination, etat)
    if (existsSync(fichier)) return { ok: false, echec: `comptes-deja-la(${fichier})` }
  }
  for (const { etat, dossiers, actif, comptes } of Object.values(SERVICES)) {
    const accounts = comptes.map(({ id, label }) => {
      const dir = join(destination, dossiers, id)
      mkdirSync(dir, { recursive: true })
      return { id, label, dir, addedAt: maintenant }
    })
    writeFileSync(
      join(destination, etat),
      JSON.stringify({
        version: 1,
        activeId: actif,
        accounts: [{ id: 'default', addedAt: maintenant }, ...accounts]
      }),
      'utf8'
    )
  }
  return { ok: true, actifs: comptesActifs(destination) }
}

/** Le compte actif de chaque service, relu sur le disque ; `null` quand son fichier est illisible. */
export function comptesActifs(destination) {
  return Object.fromEntries(
    Object.entries(SERVICES).map(([service, { etat }]) => {
      try {
        return [service, JSON.parse(readFileSync(join(destination, etat), 'utf8')).activeId ?? null]
      } catch {
        return [service, null]
      }
    })
  )
}

/** Retire ce que `semerComptes` a posé, et ce que les CLI ont écrit dans ces dossiers. */
export function retirerComptes(destination) {
  for (const { etat, dossiers } of Object.values(SERVICES)) {
    rmSync(join(destination, etat), { force: true })
    rmSync(join(destination, dossiers), { recursive: true, force: true })
  }
}
