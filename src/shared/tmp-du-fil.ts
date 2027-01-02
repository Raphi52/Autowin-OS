import type { Heredoc } from './heredocs'

/**
 * `/tmp` D'UN AGENT = LE DOSSIER TEMPORAIRE DE SON FIL.
 *
 * Tous les agents du poste partagent `/tmp`, et y prennent les mêmes noms courts (`ed.py`, `t.txt`).
 * Mesuré du 26/12/2026 au 02/01/2027 : 34 noms écrits par plusieurs fils, 6 fois à moins d'une heure.
 * Dans un essai à 4 agents, l'un a exécuté le script d'un autre à la place du sien.
 *
 * LA COMMANDE EST RÉÉCRITE, pas l'environnement : sous Windows, le `/tmp` de Git Bash est fixé une fois
 * pour tout le poste, et changer TMP ou TEMP pour un seul agent ne le déplace pas (essayé).
 *
 * SEULS LES CHEMINS CHANGENT, jamais un texte qui parle de `/tmp` : message de commit, motif cherché,
 * fichier du projet écrit par un heredoc. Le texte d'un script posé dans `/tmp` ou donné à un
 * interpréteur change aussi, sinon il écrirait à un endroit et la commande relirait à un autre.
 *
 * CONTRAINTE : fonction AUTOPORTÉE, sérialisée dans le script du hook du CLI (`scriptHookGardes`).
 */
export function commandeDansLeTmpDuFil(
  commande: string,
  dossier: string,
  decoupeHeredocs: (c: string) => { lignes: string[]; heredocs: Heredoc[] },
  /** Dossier déjà partagé (`/tmp/claude/…`, un dossier de l'app) : il garde son adresse. */
  reste: (nom: string) => boolean
): string {
  if (!commande.includes('/tmp')) return commande
  // Un chemin commence après un séparateur : `C:/tmp`, `.../tmp` et `http://h/tmp` ne comptent pas.
  const chemin =
    /(^|[\s"'`=<>(|&;,@[{])\/tmp(?:\/([\w.$-][^\s"'`/;|&<>(),\]}]*)|(?=\/?(?:$|[\s"'`;|&)])))/g
  const remplacer = (t: string): string =>
    t.replace(chemin, (tout: string, avant: string, nom?: string) =>
      nom !== undefined && (nom.startsWith('tmp-fil-') || reste(nom))
        ? tout
        : `${avant}/tmp/${dossier}${nom === undefined ? '' : `/${nom}`}`
    )
  const dansLeShell = (t: string): string => {
    let sortie = ''
    let i = 0
    while (i < t.length) {
      const c = t[i]
      if (c === '\\') {
        sortie += t.slice(i, i + 2)
        i += 2
        continue
      }
      // Un commentaire : son apostrophe (`# l'essai`) n'ouvre pas un texte.
      if (c === '#' && (i === 0 || /\s/.test(t[i - 1]))) {
        const fin = t.indexOf('\n', i)
        const j = fin < 0 ? t.length : fin
        sortie += t.slice(i, j)
        i = j
        continue
      }
      if (c !== '"' && c !== "'") {
        let j = i + 1
        while (j < t.length && !/["'\\]/.test(t[j]) && !(t[j] === '#' && /\s/.test(t[j - 1]))) j++
        sortie += remplacer(t.slice(i, j))
        i = j
        continue
      }
      let j = i + 1
      while (j < t.length && t[j] !== c) j += c === '"' && t[j] === '\\' ? 2 : 1
      const texte = t.slice(i, j + 1)
      const geste = sortie.slice(
        Math.max(...['\n', ';', '|', '&', '('].map((s) => sortie.lastIndexOf(s))) + 1
      )
      const code =
        /\s(?:-\w*[ce]|-p|--eval)\s*$/.test(geste) &&
        /\b(?:ba|z|da)?sh\b|\bnode\b|\bpython|\bpy\b|\btsx\b/.test(geste)
      const cherche = /^\s*(?:\w+=\S*\s+)*(?:git|grep|egrep|rg|sed|awk)\b/.test(geste)
      const execute = c === '"' && /\$\(|`/.test(texte)
      const estUnChemin = texte.slice(1).startsWith('/tmp') && !cherche
      sortie += code || execute || estUnChemin ? remplacer(texte) : texte
      i = j + 1
    }
    return sortie
  }
  const { lignes, heredocs } = decoupeHeredocs(commande)
  const morceaux: string[] = []
  let debut = 0
  const shell = (fin: number): void => {
    if (fin > debut) morceaux.push(dansLeShell(lignes.slice(debut, fin).join('\n')))
  }
  for (const h of heredocs) {
    shell(h.debut)
    const corps = lignes.slice(h.debut, h.fin + 1).join('\n')
    const script = h.cible
      ? /^\/tmp\//.test(h.cible)
      : /(?:^|[\s/|])(?:(?:ba|z|da)?sh|node|python[\d.]*|py|tsx)(?:\.exe)?(?=\s|$)/.test(h.tube)
    morceaux.push(script ? remplacer(corps) : corps)
    debut = h.fin + 1
  }
  shell(lignes.length)
  return morceaux.join('\n')
}

/** Dit une seule fois par fil, quand son dossier se crée. */
export const AVIS_TMP_DU_FIL =
  'Autowin donne à ce fil son propre dossier temporaire : dans tes commandes, /tmp/x devient ' +
  '/tmp/DOSSIER/x. Garde les mêmes noms, ils restent valables d’un appel à l’autre ; aucun autre fil ' +
  'n’y écrit. Son chemin Windows : `cygpath -w /tmp`.'
