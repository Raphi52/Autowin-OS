/**
 * LA SEULE PORTE VERS `fs.watch` DANS LE PROCESSUS PRINCIPAL — elle canonicalise TOUJOURS le chemin.
 *
 * Défaut reproduit deux fois. Le 2026-08-31 : `fs.watch` sur un dossier atteint par un nom court
 * 8.3 de Windows (`C:\Users\PRENOM~1.NOM\...`, la forme que rend `os.tmpdir()` sur ce poste) fait
 * ABORTER le processus : `Assertion failed: !_wcsnicmp(filename, dir, dirlen), file
 * src\win\fs-event.c, line 72`, code 127. libuv compare le nom LONG que Windows lui rend dans
 * l'événement au chemin COURT qu'on lui a donné : ils diffèrent, il assert. Corrigé alors par
 * `realCanonique`, mais dans `providers/workspace-mutation-evidence.ts` SEULEMENT. Le 2026-10-19,
 * un nouveau veilleur (`store/surveillance-references-git.ts`, 0d1b527a) a rappelé `watch` en
 * direct : la suite entière mourait de nouveau en code 127 (contrôle final,
 * 2026-10-22).
 *
 * La cause de la RÉCIDIVE n'était pas un oubli isolé : chaque nouveau veilleur devait se souvenir
 * de canonicaliser. Désormais il passe par ici, et `surveiller-dossier.test.ts` refuse tout autre
 * fichier de `src/main` qui importerait `watch` de `node:fs`.
 *
 * Un `abort()` en C n'est pas une exception JS : ni `try/catch` ni `watcher.on('error')` ne le
 * rattrapent. Seule la canonicalisation AVANT l'appel protège.
 *
 * SECOND DÉFAUT (22/12/2026) : UN DOSSIER SURVEILLÉ PUIS SUPPRIMÉ TOURNE SANS FIN. Depuis Node 22
 * (https://github.com/libuv/libuv/pull/4376), Windows signale la disparition du dossier par un
 * « rename » qui porte son chemin COMPLET, puis libuv se remet à l'écoute du dossier mort : le même
 * signal revient aussitôt, sans fin et sans jamais lever `error`. Mesuré : 466 145 rappels en 4 s.
 * Dans l'app, une copie de travail effacée suffisait à occuper un cœur entier et à faire plus de
 * 100 000 opérations disque par seconde jusqu'au redémarrage (fenêtre figée 701 s dans la journée).
 * La poignée restée ouverte empêchait aussi d'effacer le dossier parent (ENOTEMPTY).
 */
import { errorMonitor, type EventEmitter } from 'node:events'
import { realpathSync, watch, type FSWatcher, type WatchListener } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

/**
 * Forme CANONIQUE (nom long, casse réelle) d'un chemin — la seule que `fs.watch` accepte sans tuer
 * le processus. Un chemin encore absent (cas normal : on surveille l'apparition d'un fichier) n'a
 * pas de realpath : on canonicalise alors son parent et on rattache le nom.
 */
export function realCanonique(chemin: string): string {
  try {
    return realpathSync.native(chemin)
  } catch {
    const parent = dirname(chemin)
    if (parent === chemin) return chemin
    try {
      return join(realpathSync.native(parent), basename(chemin))
    } catch {
      return chemin
    }
  }
}

/**
 * `fs.watch` sur la forme canonique de `chemin` ; mêmes options, même veilleur rendu. Le dossier
 * disparaît : le veilleur se FERME, l'annonce par `close` et lève `error` (ENOENT, ou EPERM quand Windows
 * le signale lui-même, avant Node 22) — l'appelant y range déjà sa panne.
 */
export function surveillerDossier(
  chemin: string,
  options: { persistent?: boolean; recursive?: boolean },
  ecouteur: WatchListener<string>
): FSWatcher {
  const dossier = realCanonique(chemin)
  let fermetureAnnoncee = false
  const veilleur = watch(dossier, options, (evenement, nom) => {
    // Un changement ordinaire porte toujours un nom RELATIF au dossier : un chemin complet est la
    // seule marque de sa disparition.
    if (nom === null || !isAbsolute(nom)) {
      ecouteur(evenement, nom)
      return
    }
    fermetureAnnoncee = true
    veilleur.close()
    // Sans écouteur, `error` tuerait le processus : la fermeture suffit alors.
    if (veilleur.listenerCount('error') > 0) {
      veilleur.emit(
        'error',
        Object.assign(new Error(`dossier surveillé disparu : ${dossier}`), { code: 'ENOENT' })
      )
    }
  })
  // Sur une erreur de Windows, Node ferme sa poignée sans émettre `close`. `errorMonitor` écoute sans
  // compter comme un écouteur d'`error` : une erreur que personne ne traite reste visible.
  ;(veilleur as EventEmitter).on(errorMonitor, () => {
    if (!fermetureAnnoncee) veilleur.emit('close')
  })
  return veilleur
}
