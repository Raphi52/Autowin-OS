/**
 * AUTORISE OU INTERDIT D'ACTIVER LES COUPURES D'ATTENTE — compte les travaux vivants que le vrai jugement couperait.
 *
 *     node scripts/rejeu-des-attentes.mjs [<dossier de flux> | <chronologie.json>]
 *         --seuil-brut <min>             contre-épreuve : coupe à la durée, sans regarder l'avancement (sans partie B)
 *         --ecrire-chronologie <fichier> écrit la chronologie réduite et anonyme, puis s'arrête
 *
 * Sans argument, il relit la chronologie commitée (tests/fixtures/attentes-27-12.json).
 *
 * Le verdict vient de `src/main/attentes`, jamais d'une copie. DEUX PARTIES, parce qu'un flux ne dit rien du
 * processeur ni du disque : la première seule répondrait « inconnu » à toutes les commandes, donc zéro coupure,
 * sans rien prouver.
 *   A. les flux, rejoués à leurs heures : modèle muet, processus fini, fin de tour, et la liste des commandes
 *      restées plus de 60 s sans sortie, par famille ;
 *   B. pour chaque famille, de vrais processus observés par la vraie sonde au-delà du seuil, en temps réel
 *      (environ 4 min), à côté de témoins vraiment bloqués qui, eux, doivent être vus. Les messages à plusieurs
 *      commandes passent par le vrai suivi, derrière un faux CLI qui les lance l'une après l'autre comme Claude.
 *
 * Code 0 = activation permise : zéro coupure à tort, témoins vus, aucune famille oubliée. Code 1 = interdite, les
 * raisons sont nommées. Code 2 = mauvais appel.
 */
import { execFile, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { prendreUnePlace } from './places-de-tests.mjs'

const RACINE = resolve(fileURLToPath(import.meta.url), '../..')
export const CHRONOLOGIE_COMMITEE = join(RACINE, 'tests/fixtures/attentes-27-12.json')
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'

const PAS_MS = 5_000
const SILENCE_LISTE_S = 60
/** Deux signes plus rapprochés n'en font qu'un dans la chronologie : aucun seuil n'est aussi court. */
const SIGNES_GROUPES_S = 10

/** Le vrai moteur. `tsx` lit le TypeScript du dépôt ; vitest le fait déjà lui-même. */
export async function chargerMoteur() {
  if (!process.env.VITEST) await import('tsx')
  const modules = await Promise.all([
    import('../src/main/attentes/verdict-attente.ts'),
    import('../src/main/attentes/sonde-processus.ts'),
    import('../src/main/attentes/reglages-attentes.ts'),
    import('../src/shared/attente-fichier-reserve.ts'),
    import('../src/shared/attente-du-tour.ts'),
    import('../src/main/attentes/suivi-des-attentes.ts'),
    import('../src/main/attentes/interrupteur-attentes.ts')
  ])
  // Selon la version de Node, tsx range les noms sous `default`.
  return Object.assign({}, ...modules.map((m) => ({ ...m.default, ...m })))
}

// ───────────────────────────── Des flux à la chronologie ─────────────────────────────

const FAMILLES = {
  'tests longs': /\bvitest\b|\bnpm (?:run )?test|\bnode --test\b|[._]test\.(?:m?[jt]sx?|cjs|py)\b/u,
  'lint et typage':
    /\beslint\b|\btsc\b|\bprettier\b|\bnpm run (?:lint|typecheck)|\btypecheck\.mjs/u,
  'sleep et until': /(?:^|[\s;&|(])(?:sleep\s+[\d.$"]|until\s)/u,
  réseau:
    /\b(?:curl|wget)\b|https?:\/\/|\bgit (?:-\S+ \S+ )?(?:push|fetch|pull|clone|ls-remote)\b/u,
  'script Python': /(?:^|[\s;&|(])(?:python3?|py)\s/u,
  PowerShell: /\b(?:powershell|pwsh)\b/iu,
  'programme Node': /(?:^|[\s;&|(/])(?:node|npx|npm)(?:\.exe)?\s/u,
  'git et fichiers': /(?:^|[\s;&|(])(?:git|grep|find|du|cp|rm|ls|sed|cat|tail|head)\s/u
}
const FILE_DES_TESTS = "file d'attente des tests"
const FICHIER_RESERVE = 'fichier réservé'
const INCLASSABLE = 'inclassable'

/** Toutes les familles d'une commande : une ligne enchaîne souvent plusieurs programmes, chacun doit être couvert. */
export function famillesDe(commande, sortie = '') {
  // Le corps d'un document en ligne est un fichier écrit ou l'entrée d'un programme, pas une suite de commandes.
  const lignes = commande.replace(
    /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/gu,
    '$3'
  )
  const trouvees = Object.entries(FAMILLES)
    .filter(([, motif]) => motif.test(lignes))
    .map(([famille]) => famille)
  if (/\.attendre\.mjs\b/u.test(lignes)) trouvees.push(FICHIER_RESERVE)
  if (
    trouvees.includes('tests longs') &&
    /\[places de tests\] (?:en attente|départ)/u.test(sortie)
  ) {
    trouvees.push(FILE_DES_TESTS)
  }
  return trouvees.length ? trouvees : [INCLASSABLE]
}

/**
 * Un flux réduit à ses heures : [secondes, nature, numéro d'appel, outil, familles]. Rien d'autre n'en sort, ni
 * commande, ni texte, ni identifiant. Les événements sans heure (texte et réflexion en cours) sont ignorés : le
 * silence rejoué est donc toujours au moins aussi long que le vrai, ce qui rend le contrôle plus sévère.
 */
export function reduireFlux(texte) {
  const evenements = []
  const appels = new Map()
  let debut
  let t = 0
  const noter = (...evenement) => evenements.push([t, ...evenement])
  for (const ligne of texte.split('\n')) {
    let e
    try {
      e = JSON.parse(ligne)
    } catch {
      continue // ligne vide, ou coupée à l'arrêt du modèle
    }
    const heure = Date.parse(e.written_at ?? e.timestamp ?? '')
    // Un battement répète « toujours en cours » : ce n'est pas un signe d'avancement.
    if (Number.isNaN(heure) || e.type === 'tool_progress') continue
    debut ??= heure
    t = Math.max(t, Math.round((heure - debut) / 100) / 10)
    if (e.type === 'result') {
      noter('fin')
      continue
    }
    const fini = e.subtype === 'task_notification' ? appels.get(e.tool_use_id) : undefined
    if (fini && !fini.ferme) noter('processus-fini', fini.n)
    else noter('signe')
    for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (c.type === 'tool_use') {
        const outil = /^(?:mcp__autowin__)?[A-Za-z_]{2,40}$/u.test(c.name) ? c.name : 'autre'
        const ouverture = [t, 'ouvre', appels.size, outil]
        appels.set(c.id, { n: appels.size, commande: c.input?.command, ouverture })
        evenements.push(ouverture)
      } else if (c.type === 'tool_result') {
        const appel = appels.get(c.tool_use_id)
        if (!appel || appel.ferme) continue
        appel.ferme = true
        const sortie = JSON.stringify(c.content ?? '')
        const delai = /Command did not complete within its \d+s timeout/u.test(sortie)
        noter('ferme', appel.n, delai ? 'delai' : 'resultat')
        if (typeof appel.commande === 'string' && t - appel.ouverture[0] > SILENCE_LISTE_S) {
          appel.ouverture.push(famillesDe(appel.commande, sortie))
        }
      }
    }
  }
  if (debut === undefined) return undefined
  // Appel jamais refermé : sa famille compte aussi, son silence a duré jusqu'à la fin du flux.
  for (const { ferme, commande, ouverture } of appels.values()) {
    if (!ferme && typeof commande === 'string' && t - ouverture[0] > SILENCE_LISTE_S) {
      ouverture.push(famillesDe(commande))
    }
  }
  return { debut: new Date(debut).toISOString(), evenements: grouperLesSignes(evenements) }
}

function grouperLesSignes(evenements) {
  let dernier = -Infinity
  return evenements.filter(([t, nature], i) => {
    const suivant = evenements[i + 1]
    const inutile =
      nature === 'signe' && suivant && i > 0 && suivant[0] - dernier <= SIGNES_GROUPES_S
    if (!inutile) dernier = t
    return !inutile
  })
}

/** Un dossier de flux bruts, ou une chronologie déjà réduite. */
export function lireChronologie(source) {
  if (!statSync(source).isDirectory()) return JSON.parse(readFileSync(source, 'utf8'))
  return readdirSync(source)
    .filter((nom) => nom.endsWith('.jsonl'))
    .flatMap((nom) => reduireFlux(readFileSync(join(source, nom), 'utf8')) ?? [])
    .sort((a, b) => a.debut.localeCompare(b.debut))
}

// ───────────────────────────── A. Rejeu des flux ─────────────────────────────

const COUPE = new Set(['fige', 'mort'])

/** La contre-épreuve : ce que ferait une simple durée. */
export const jugementBrut = (seuilMs) => (attente, maintenant) => ({
  etat: maintenant - attente.dernierAvancement.a >= seuilMs ? 'fige' : 'avance',
  motif: `plus de ${seuilMs / 60_000} min`,
  attente
})

const quiAttendre = (outil) =>
  outil === 'Bash' || outil === 'PowerShell'
    ? 'commande'
    : outil === 'AskUserQuestion'
      ? 'humain'
      : 'outil-app'

const FIN_SIMULEE_MS = 60_000

/** Rejoue chaque flux à ses heures. `juger` est la vraie fonction, sauf en contre-épreuve. */
export function rejouerFlux(chronologie, moteur, juger = moteur.jugerAttente) {
  const { nouvelleAttente, noterAvancement, noterFin, REGLAGES_ATTENTES: reglages } = moteur
  const bilan = {
    flux: chronologie.length,
    jours: {},
    jugees: {},
    inconnus: {},
    silences: {},
    commandesMuettes: 0,
    coupuresATort: [],
    finsAttendues: 0,
    finsVues: 0,
    muetsAttendus: 0,
    muetsVus: 0
  }
  const plusUn = (compte, cle) => (compte[cle] = (compte[cle] ?? 0) + 1)

  for (const [rang, { debut, evenements }] of chronologie.entries()) {
    plusUn(bilan.jours, debut.slice(0, 10))
    const origine = Date.parse(debut)
    /** Les attentes ouvertes : 'modele', ou le numéro de l'appel. */
    const ouvertes = new Map()
    let regardA = origine

    const ouvrir = (cle, qui, a, details = {}) =>
      ouvertes.set(cle, {
        attente: nouvelleAttente({ id: `${rang}-${cle}`, qui, nom: qui }, a),
        ouverteA: a,
        details
      })
    const compter = (suivi, genre = suivi.attente.qui) => {
      if (suivi.comptee) return
      suivi.comptee = true
      plusUn(bilan.jugees, genre)
      if (suivi.inconnu) plusUn(bilan.inconnus, genre)
    }
    const regarder = (a) => {
      for (const suivi of ouvertes.values()) {
        const verdict = juger(suivi.attente, a, reglages)
        suivi.attente = verdict.attente
        if (verdict.etat === 'inconnu') suivi.inconnu = true
        if (COUPE.has(verdict.etat)) suivi.coupure ??= { a, motif: verdict.motif }
      }
    }
    const avancerJusqua = (a) => {
      while (regardA + PAS_MS < a) regarder((regardA += PAS_MS))
      regarder((regardA = Math.max(regardA, a)))
    }
    /** Le flux a parlé après la coupure : ce qu'on coupait était vivant. */
    const vivant = (suivi, a, suite) => {
      if (!suivi.coupure) return
      const { familles, outil } = suivi.details
      bilan.coupuresATort.push({
        quoi: familles?.join(' + ') ?? outil ?? 'modèle',
        quand: new Date(suivi.ouverteA).toISOString().slice(0, 19) + 'Z',
        apresS: Math.round((suivi.coupure.a - suivi.ouverteA) / 1000),
        dureeS: Math.round((a - suivi.ouverteA) / 1000),
        motif: suivi.coupure.motif,
        suite
      })
      suivi.coupure = undefined
    }
    const fermer = (cle, a, suite) => {
      const suivi = ouvertes.get(cle)
      if (!suivi) return
      vivant(suivi, a, suite)
      compter(suivi)
      ouvertes.delete(cle)
    }

    for (const [t, nature, numero, detail, familles] of evenements) {
      const a = origine + t * 1000
      avancerJusqua(a)
      if (nature === 'ouvre') {
        fermer('modele', a, 'le modèle a répondu')
        ouvrir(numero, quiAttendre(detail), a, { outil: detail, familles })
        if (familles) {
          bilan.commandesMuettes++
          for (const famille of familles) plusUn(bilan.silences, famille)
        }
      } else if (nature === 'ferme') {
        fermer(
          numero,
          a,
          detail === 'delai' ? 'arrêtée plus tard par son propre délai' : 'le résultat est arrivé'
        )
      } else if (nature === 'processus-fini') {
        const suivi = ouvertes.get(numero)
        if (suivi) suivi.attente = noterFin(suivi.attente, 'processus-mort', a)
      } else {
        const suivi = ouvertes.get('modele')
        if (suivi) {
          vivant(suivi, a, 'le modèle a répondu')
          suivi.attente = noterAvancement(suivi.attente, a)
        }
      }
      if (nature === 'fin') {
        const suivi = ouvertes.get('modele')
        if (suivi) suivi.attente = noterFin(suivi.attente, 'resultat-ecrit', a)
      } else if (ouvertes.size === 0) ouvrir('modele', 'modele', a)
      else if (nature === 'signe' && ouvertes.get('modele')?.attente.fin) {
        // Un nouveau tour repart dans le même flux.
        fermer('modele', a, 'le tour a repris')
        ouvrir('modele', 'modele', a)
      }
    }

    // TÉMOIN : le même modèle, si le flux s'était tu là sans rien écrire, doit être vu muet.
    const dernier = ouvertes.get('modele')
    if (dernier) {
      bilan.muetsAttendus++
      let { fin: _fin, ...attente } = dernier.attente
      for (let a = regardA; a <= regardA + reglages.modeleMuetMs + PAS_MS; a += PAS_MS) {
        const verdict = moteur.jugerAttente(attente, a, reglages)
        attente = verdict.attente
        if (verdict.etat === 'fige') {
          bilan.muetsVus++
          break
        }
      }
    }
    // Le flux est fini : tout ce qui reste ouvert est mort avec lui et doit être clos en 30 s.
    const finDuFlux = regardA
    for (const suivi of ouvertes.values()) {
      compter(suivi)
      suivi.attente = noterFin(suivi.attente, 'processus-mort', finDuFlux)
      suivi.coupure = undefined
      bilan.finsAttendues++
      plusUn(bilan.jugees, 'fin de tour')
    }
    avancerJusqua(finDuFlux + FIN_SIMULEE_MS)
    for (const { coupure } of ouvertes.values()) {
      if (coupure && coupure.a - finDuFlux <= reglages.processusMortMs + PAS_MS) bilan.finsVues++
    }
  }
  return bilan
}

// ───────────────────────────── B. Vrais processus ─────────────────────────────

/** Chacun s'arrête seul, même si ce script est tué avant son ménage. */
const LIMITE_S = 900

const TEST_LENT = `
import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'
// Un test d'intégration ordinaire : il attend surtout, et travaille par à-coups.
for (let i = 0; i < 90; i++) it('cas ' + i, async () => {
  await new Promise((fini) => setTimeout(fini, 10_000))
  expect(execFileSync('git', ['--version'], { encoding: 'utf8' })).toContain('git')
}, 60_000)
`
const PY_CALCUL = `import time
t = time.time()
while time.time() - t < ${LIMITE_S}: sum(range(100000))
`
const PY_ESPACE = `import json, subprocess, time
t = time.time()
while time.time() - t < ${LIMITE_S}:
    subprocess.run(['git', '--version'], capture_output=True)
    time.sleep(15)
`
const PS1 = `$fin = (Get-Date).AddSeconds(${LIMITE_S})
$x = Start-Process node -ArgumentList '-e','"for(const t=Date.now();Date.now()-t<${LIMITE_S}e3;);"' -PassThru -WindowStyle Hidden
while (-not $x.HasExited -and (Get-Date) -lt $fin) { Start-Sleep -Milliseconds 400 }
`
const PS1_PAUSE = `Start-Sleep -Seconds ${LIMITE_S}\n`
const NODE_PARCOURS = `
import { appendFileSync } from 'node:fs'
for (let i = 0; i < ${LIMITE_S / 5}; i++) {
  appendFileSync(process.argv[2], 'etape ' + i + '\\n')
  await new Promise((fini) => setTimeout(fini, 5000))
}
`
const UDP = `
import { createSocket } from 'node:dgram'
const s = createSocket('udp4')
s.on('message', () => process.exit())
s.send('question', Number(process.argv[2]), '127.0.0.1')
setTimeout(() => process.exit(), ${LIMITE_S}e3)
`

/** Le travail se fait dans le service WMI ; ce PowerShell ne fait plus rien. En boucle : le disque peut être petit. */
const PS1_SERVICE = `1..99 | ForEach-Object { @(Get-CimInstance CIM_DataFile -Filter "FileSize > 999999999999 and Version = 'zz'").Count }\n`
/** La même recherche, écrite là où une commande passe inaperçue. */
const PS1_SERVICE_EN_BOUCLE = `1..99 | ForEach-Object { foreach ($f in Get-CimInstance CIM_DataFile -Filter "FileSize > 999999999999 and Version = 'zz'") { $f.Name } }\n`
/** Piloté comme Excel, par COM : l'objet répondra quand un autre programme aura agi. */
const PS1_COM = `$wmi = (New-Object -ComObject WbemScripting.SWbemLocator).ConnectServer()
$wmi.ExecNotificationQuery("SELECT * FROM __InstanceCreationEvent WITHIN 9 WHERE TargetInstance ISA 'Win32_Process' AND TargetInstance.Name = 'rejeu-zz.exe'").NextEvent()
`
const GUET = `
import { watch } from 'node:fs'
watch(process.argv[2], () => process.exit())
`
const attendreLeTuyau = (tuyau) => `
import { connect } from 'node:net'
connect(${JSON.stringify(tuyau)}).on('data', () => process.exit())
`

/** Bloqué pour de bon, sans rien attendre du dehors : un verrou qu'il tient déjà. */
const BLOQUE = `import threading
verrou = threading.Lock()
verrou.acquire()
verrou.acquire()
`
/**
 * Une tâche de fond d'abord, s'il y en a une ; puis toutes les commandes annoncées d'un coup et lancées l'une après
 * l'autre. Leur texte n'est pas dans la ligne du shell, comme chez Claude quand il le dicte. `repondApresS` : la
 * dernière reçoit alors une ligne.
 */
const FAUX_CLI = `
import { spawn } from 'node:child_process'
const { commandes, repondApresS, fond } = JSON.parse(process.argv[2])
const dire = (type, contenu) => console.log(JSON.stringify({ type, message: { content: [contenu] } }))
const lancer = (commande) =>
  spawn(${JSON.stringify(GIT_BASH)}, ['-c', 'eval "$REJEU_COMMANDE"'], {
    env: { ...process.env, REJEU_COMMANDE: commande }, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true
  })
if (fond) {
  lancer(fond)
  console.log(JSON.stringify({ type: 'system', subtype: 'task_started', task_id: 'f', is_backgrounded: true, description: 'fond' }))
}
commandes.forEach((command, i) => dire('assistant', { type: 'tool_use', id: 'c' + i, name: 'Bash', input: { command } }))
for (const [i, commande] of commandes.entries()) {
  const shell = lancer(commande)
  if (repondApresS && i === commandes.length - 1) setTimeout(() => shell.stdin.end('suite\\n'), repondApresS * 1000)
  await new Promise((fini) => shell.on('exit', fini))
  dire('user', { type: 'tool_result', tool_use_id: 'c' + i })
}
setTimeout(() => {}, ${LIMITE_S}e3)
`

/** Comme le CLI Claude : le shell reste derrière la commande, et l'entrée est fermée. */
const envelopper = (commande) =>
  `eval '${commande.replaceAll("'", "'\\''")}' < /dev/null && pwd -P > /dev/null`

/**
 * Les représentants : { famille, nom, script }. `script` passe par Git Bash, comme les commandes des agents ; `d` est
 * le dossier de travail, `port` un serveur local qui accepte et ne répond jamais. `seul` : sans l'enveloppe du CLI.
 * `message` : plusieurs commandes demandées ensemble. `inconnuAttendu` : rien ne permet de le juger, il ne doit
 * surtout pas être dit figé.
 */
export const REPRESENTANTS = [
  {
    famille: 'tests longs',
    nom: 'vitest, tests lents',
    script: ({ d }) => `npx vitest run --root ${d}`
  },
  { famille: FILE_DES_TESTS, nom: 'attente d’une place', script: ({ d }) => `node ${d}/file.mjs` },
  {
    famille: 'lint et typage',
    nom: 'eslint puis tsc',
    script: () =>
      `while [ $SECONDS -lt ${LIMITE_S} ]; do npx eslint src/main; node node_modules/typescript-7/bin/tsc --noEmit -p tsconfig.node.json; done`
  },
  { famille: 'sleep et until', nom: 'sleep', script: () => `sleep ${LIMITE_S}; date` },
  {
    famille: 'sleep et until',
    nom: 'until',
    script: () => `until [ $SECONDS -ge ${LIMITE_S} ]; do sleep 10; done; date`
  },
  {
    famille: 'réseau',
    nom: 'curl sans réponse',
    script: ({ port }) => `curl -s --max-time ${LIMITE_S} http://127.0.0.1:${port}/`
  },
  { famille: 'script Python', nom: 'calcul muet', script: ({ d }) => `python - < ${d}/calcul.py` },
  {
    famille: 'script Python',
    nom: 'travail par à-coups',
    script: ({ d }) => `python - < ${d}/espace.py`
  },
  {
    famille: 'PowerShell',
    nom: 'script qui surveille un programme',
    script: ({ d }) => `powershell -NoProfile -ExecutionPolicy Bypass -File ${d}/suivi.ps1`
  },
  {
    famille: 'PowerShell',
    nom: 'pause écrite dans un script',
    script: ({ d }) => `powershell -NoProfile -ExecutionPolicy Bypass -File ${d}/pause.ps1`
  },
  {
    famille: 'programme Node',
    nom: 'parcours par étapes',
    script: ({ d }) => `node ${d}/parcours.mjs ${d}/etapes.txt`
  },
  {
    famille: 'git et fichiers',
    nom: 'lecture de tout le dépôt',
    script: () =>
      `while [ $SECONDS -lt ${LIMITE_S} ]; do git ls-files -z src | xargs -0 cat | cksum; done`
  },
  {
    famille: FICHIER_RESERVE,
    nom: 'commande d’attente du dépôt',
    script: ({ d }) => `node ${d}/reservations.json.attendre.mjs conv-a ${d}/tenu.txt`
  },
  // LES ANGLES MORTS CONNUS DE LA SONDE. Vivants eux aussi : tant qu'un seul serait coupé, rien ne s'active.
  {
    famille: 'réseau',
    nom: 'attente en UDP seul',
    script: ({ d, port }) => `node ${d}/udp.mjs ${port}`
  },
  {
    famille: 'programme Node',
    nom: 'lanceur Windows mort avant la première photo',
    script: ({ d }) => `x=$(cmd //c start //b node ${d}/parcours.mjs ${d}/etapes-2.txt)`
  },
  {
    famille: 'tests longs',
    nom: 'vitest qui a remplacé son shell',
    seul: true,
    script: ({ d }) => `npx vitest run --root ${d}`
  },
  // LES PAUSES VOLONTAIRES, trait pour trait un blocage vu de Windows.
  {
    famille: 'sleep et until',
    nom: 'pause Perl',
    script: () => `perl -e "sleep ${LIMITE_S}"; date`
  },
  {
    famille: 'programme Node',
    nom: 'setTimeout simple',
    script: () => `node -e "setTimeout(()=>console.log(1),${LIMITE_S}000)"; date`
  },
  {
    famille: 'programme Node',
    nom: 'setTimeout de durée calculée',
    inconnuAttendu: true,
    script: () => `node -e "setTimeout(()=>console.log(1),${LIMITE_S}*1000)"; date`
  },
  {
    famille: 'réseau',
    nom: 'programme compilé qui patiente (ping)',
    inconnuAttendu: true,
    script: () => `ping -n 2 -w ${LIMITE_S}000 192.0.2.1; date`
  },
  // LE TRAVAIL SE FAIT AILLEURS, chez un service ou un programme que la commande ne fait qu'attendre.
  {
    famille: 'PowerShell',
    nom: 'recherche faite par un service Windows',
    inconnuAttendu: true,
    script: ({ d }) => `powershell -NoProfile -ExecutionPolicy Bypass -File ${d}/service.ps1`
  },
  {
    famille: 'PowerShell',
    nom: 'recherche d’un service, parcourue par foreach',
    inconnuAttendu: true,
    script: ({ d }) =>
      `powershell -NoProfile -ExecutionPolicy Bypass -File ${d}/service-en-boucle.ps1`
  },
  {
    famille: 'PowerShell',
    nom: 'objet COM d’un autre programme',
    inconnuAttendu: true,
    script: ({ d }) => `powershell -NoProfile -ExecutionPolicy Bypass -File ${d}/com.ps1`
  },
  {
    famille: 'programme Node',
    nom: 'fichier guetté (fs.watch)',
    inconnuAttendu: true,
    script: ({ d }) => `node ${d}/guet.mjs ${d}/guette`
  },
  {
    famille: 'programme Node',
    nom: 'réponse attendue sur un tuyau Windows',
    inconnuAttendu: true,
    script: ({ d }) => `node ${d}/tuyau.mjs`
  },
  // Il ne se tait que 75 s, mais sa demande en a alors 170 : seul son vrai départ compte.
  {
    famille: 'script Python',
    nom: 'silencieux 75 s, en file derrière une autre',
    message: ({ d }) => ({
      commandes: ['sleep 95', `python ${d}/saisie.py; date`],
      repondApresS: 75
    })
  },
  {
    temoin: true,
    nom: 'programme bloqué, en file derrière une autre',
    message: ({ d }) => ({ commandes: ['sleep 30', `python ${d}/bloque.py; date`] })
  },
  {
    temoin: true,
    nom: 'programme bloqué, pendant qu’une tâche de fond tourne',
    message: ({ d }) => ({
      fond: `until [ $SECONDS -ge ${LIMITE_S} ]; do sleep 10; done`,
      commandes: [`python ${d}/bloque.py; date`]
    })
  },
  // `env` détache l'enfant de son parent Windows, comme le font tubes et scripts sous Git Bash.
  { temoin: true, nom: 'programme bloqué', script: ({ d }) => `env python ${d}/bloque.py; date` },
  {
    temoin: true,
    nom: 'verrou pris deux fois',
    script: () =>
      `python -c 'import threading; l = threading.Lock(); l.acquire(); l.acquire()'; date`
  },
  { temoin: true, nom: 'attend une saisie', script: () => `python -c 'input()'; date`, seul: true }
]

/** Le terrain des représentants : leurs fichiers, une place de test tenue, un serveur muet. */
async function preparerTerrain(moteur) {
  const d = join(RACINE, '.autowin-tmp', `rejeu-attentes-${process.pid}`).replaceAll('\\', '/')
  mkdirSync(d, { recursive: true })
  const poser = (nom, texte) => writeFileSync(join(d, nom), texte, 'utf8')
  poser('lent.test.mjs', TEST_LENT)
  poser('vitest.config.mjs', 'export default {}\n')
  poser('calcul.py', PY_CALCUL)
  poser('espace.py', PY_ESPACE)
  poser('suivi.ps1', PS1)
  poser('pause.ps1', PS1_PAUSE)
  poser('parcours.mjs', NODE_PARCOURS)
  poser('udp.mjs', UDP)
  poser('bloque.py', BLOQUE)
  poser('service.ps1', PS1_SERVICE)
  poser('service-en-boucle.ps1', PS1_SERVICE_EN_BOUCLE)
  poser('com.ps1', PS1_COM)
  poser('guet.mjs', GUET)
  mkdirSync(join(d, 'guette'), { recursive: true })
  poser('saisie.py', 'input()\n')
  poser('faux-cli.mjs', FAUX_CLI)

  // La vraie file, mais à nous : la place du poste reste libre pour les autres fils.
  const file = {
    dossier: `${d}/places`,
    tuyau: `\\\\.\\pipe\\autowin-rejeu-${process.pid}-`,
    places: 1
  }
  const place = await prendreUnePlace({ ...file, env: {} })
  poser(
    'file.mjs',
    `import { prendreUnePlace } from '../../scripts/places-de-tests.mjs'
await prendreUnePlace({ ...${JSON.stringify(file)}, env: {}, attenteMaxMs: ${LIMITE_S}e3 })\n`
  )

  // `__name` : aide que tsx ajoute aux fonctions que ce script recopie.
  poser('reservations.json.attendre.mjs', `const __name = (f) => f\n${moteur.scriptAttente()}`)
  const tenu = `${d}/tenu.txt`.toLowerCase()
  poser('reservations.json.en-cours', JSON.stringify({ [tenu]: { fil: 'conv-b', at: Date.now() } }))

  // Le client arrêté au ménage coupe sa connexion : attendu.
  const muet = () => createServer((client) => client.on('error', () => {})).unref()
  const serveur = muet()
  await new Promise((pret) => serveur.listen(0, '127.0.0.1', pret))
  const tuyau = `\\\\.\\pipe\\rejeu-muet-${process.pid}`
  const serveurDuTuyau = muet()
  await new Promise((pret) => serveurDuTuyau.listen(tuyau, pret))
  poser('tuyau.mjs', attendreLeTuyau(tuyau))
  return {
    d,
    port: serveur.address().port,
    ranger: async () => {
      serveur.close()
      serveurDuTuyau.close()
      await place.liberer()
      // Un dossier encore tenu par un processus qui finit de mourir survit au premier passage, parfois sans erreur.
      for (let passe = 0; passe < 10 && existsSync(d); passe++) {
        if (passe) await dormir(1_000)
        rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
      }
    }
  }
}

const dormir = (ms) => new Promise((fini) => setTimeout(fini, ms))

/**
 * Suit des processus déjà lancés jusqu'à `dureeMs` et rend ce que le vrai jugement en a dit.
 * `lances` : [{ famille?, temoin?, nom, pid, sorti() }].
 */
export async function observer(
  lances,
  moteur,
  { dureeMs, horloge = Date.now, attendre = dormir, sonder }
) {
  const { nouvelleAttente, noterMesure, jugerAttente, REGLAGES_ATTENTES: reglages } = moteur
  sonder ??= moteur.sonderSiMuette
  const depart = horloge()
  const suivis = lances.map((lance) => ({
    ...lance,
    attente: nouvelleAttente(
      { id: lance.nom, qui: 'commande', nom: lance.nom, pid: lance.pid },
      depart
    ),
    mesures: 0,
    /** Verdicts rendus au-delà du seuil de coupure, les seuls qui prouvent quelque chose. */
    etats: {},
    motifs: new Set()
  }))
  const sondes = new Set()
  while (horloge() - depart < dureeMs) {
    await attendre(PAS_MS)
    for (const suivi of suivis) {
      if (suivi.sondeEnCours) continue
      suivi.sondeEnCours = true
      const sonde = sonder(suivi.attente, horloge, reglages).then((mesure) => {
        suivi.sondeEnCours = false
        if (!mesure) return
        if ('processus' in mesure) suivi.mesures++
        suivi.attente = noterMesure(suivi.attente, mesure, reglages)
      })
      sondes.add(sonde)
      void sonde.finally(() => sondes.delete(sonde))
    }
    for (const suivi of suivis) {
      const a = horloge()
      const { etat, motif, attente } = jugerAttente(suivi.attente, a, reglages)
      suivi.attente = attente
      if (suivi.sorti?.()) suivi.sortiTropTot ??= Math.round((a - depart) / 1000)
      if (COUPE.has(etat)) suivi.coupure ??= { apresS: Math.round((a - depart) / 1000), motif }
      if (a - depart >= reglages.commandeFigeeMs) {
        suivi.etats[etat] = (suivi.etats[etat] ?? 0) + 1
        suivi.motifs.add(
          etat === 'avance' ? `avance : ${attente.dernierAvancement.nature}` : `${etat} : ${motif}`
        )
      }
    }
  }
  await Promise.all(sondes)
  return suivis
}

/** Un message de plusieurs commandes, suivi par le vrai suivi de l'app ; il ne lui manque que le droit d'arrêter. */
async function suivreUnMessage({ message, ...reste }, terrain, moteur, rang, dureeMs) {
  const dossier = `${terrain.d}/donnees-${rang}`
  // Allumé ici quoi que dise le défaut de l'app : c'est la coupure qu'on juge.
  await moteur.reglerAgir(true, dossier)
  const cli = spawn(
    process.execPath,
    [`${terrain.d}/faux-cli.mjs`, JSON.stringify(message(terrain))],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
  )
  const depart = Date.now()
  const passeS = () => Math.round((Date.now() - depart) / 1000)
  const suivi = {
    ...reste,
    attente: moteur.nouvelleAttente(
      { id: reste.nom, qui: 'commande', nom: reste.nom, pid: cli.pid },
      depart
    ),
    mesures: 0,
    etats: {},
    motifs: new Set()
  }
  const sorti = () => (suivi.sortiTropTot ??= passeS())
  cli.on('error', sorti).on('exit', sorti)
  const vrai = moteur.suivreLesAttentes({
    provider: 'claude',
    cle: `rejeu-${rang}`,
    pidCli: cli.pid,
    dossier,
    sonde: {
      ...moteur.sonde,
      sonderSiMuette: async (...recu) => {
        const mesure = await moteur.sonde.sonderSiMuette(...recu)
        if (mesure && 'processus' in mesure) suivi.mesures++
        return mesure
      }
    },
    couper: async ({ attente }) => {
      suivi.coupure ??= { apresS: passeS(), motif: `suivi réel, ${attente.nom}` }
      return { faite: false, refus: 'rejeu' }
    },
    emettre: (ligne) => {
      const lue = moteur.lireLigneDAttente(ligne)
      if (!lue || Date.now() - depart < moteur.REGLAGES_ATTENTES.commandeFigeeMs) return
      suivi.etats[lue.etat] = (suivi.etats[lue.etat] ?? 0) + 1
      suivi.motifs.add(lue.etat)
    }
  })
  cli.stdout.setEncoding('utf8').on('data', (texte) => vrai.lire(texte))
  await dormir(dureeMs)
  vrai.arreter()
  cli.off('exit', sorti)
  return suivi
}

/** Ceux que la sonde a perdus de vue portent encore notre dossier, unique, dans leur ligne de commande. */
const ARRET_PAR_DOSSIER = `
$tous = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine
$ids = @($tous | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:REJEU_DOSSIER) } | ForEach-Object { $_.ProcessId })
do { $n = $ids.Count; $ids += @($tous | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object { $_.ProcessId }) } while ($ids.Count -gt $n)
$ids | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }`

/** Arrête nos processus, et eux seuls : la sonde revérifie chaque numéro avec son heure de création. */
async function arreter(suivis, moteur, dossier) {
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', ARRET_PAR_DOSSIER], {
    env: { ...process.env, REJEU_DOSSIER: dossier },
    windowsHide: true,
    timeout: 60_000
  }).catch((erreur) => console.error(`ménage incomplet : ${erreur.message.split('\n')[0]}`))
  const toutDeSuite = { ...moteur.REGLAGES_ATTENTES, silenceAvantSondeMs: 0, intervalleSondeMs: 0 }
  for (let passe = 0; passe < 4; passe++) {
    await dormir(5_500) // au-delà d'une photo partagée
    let vivants = 0
    for (const suivi of suivis) {
      const { fin: _fin, ...attente } = suivi.attente
      const mesure = await moteur.sonderSiMuette(attente, Date.now, toutDeSuite)
      if (!mesure || !('processus' in mesure)) continue
      suivi.attente = moteur.noterMesure(attente, mesure, toutDeSuite)
      for (const { pid } of mesure.processus) {
        vivants++
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Déjà sorti.
        }
      }
    }
    if (vivants === 0) return
  }
}

async function jouerLesRepresentants(moteur) {
  const terrain = await preparerTerrain(moteur)
  let suivis = []
  try {
    // Au-delà du seuil, plus de quoi lire plusieurs mesures après lui.
    const dureeMs = moteur.REGLAGES_ATTENTES.commandeFigeeMs + 90_000
    const messages = REPRESENTANTS.filter((r) => r.message).map((r, rang) =>
      suivreUnMessage(r, terrain, moteur, rang, dureeMs)
    )
    const lances = REPRESENTANTS.filter((r) => r.script).map(({ script, seul, ...reste }) => {
      const enfant = spawn(GIT_BASH, ['-c', seul ? script(terrain) : envelopper(script(terrain))], {
        cwd: RACINE,
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true
      })
      let sorti = false
      enfant.on('error', () => (sorti = true))
      enfant.on('exit', () => (sorti = true))
      return { ...reste, pid: enfant.pid, sorti: () => sorti }
    })
    suivis = [...(await observer(lances, moteur, { dureeMs })), ...(await Promise.all(messages))]
    return suivis
  } finally {
    await arreter(suivis, moteur, `rejeu-attentes-${process.pid}`)
    await terrain.ranger()
  }
}

// ───────────────────────────── Décision ─────────────────────────────

/** Les raisons d'interdire l'activation ; vide = permise. `suivis` absent = partie B non jouée. */
export function raisonsDInterdire(bilan, suivis) {
  const raisons = bilan.coupuresATort.map(
    (c) =>
      `coupure à tort (flux) : ${c.quoi}, lancé à ${c.quand}, coupé à ${c.apresS} s (${c.motif}) alors que ${c.suite} à ${c.dureeS} s`
  )
  if (!bilan.flux || !bilan.commandesMuettes) raisons.push('aucun flux utile à juger')
  if (bilan.finsVues < bilan.finsAttendues) {
    raisons.push(`fins de tour non vues : ${bilan.finsAttendues - bilan.finsVues}`)
  }
  if (!bilan.muetsAttendus || bilan.muetsVus < bilan.muetsAttendus) {
    raisons.push(`modèle muet non détecté : ${bilan.muetsAttendus - bilan.muetsVus}`)
  }
  if (!suivis) return [...raisons, 'vrais processus non joués (partie B)']

  for (const { nom, famille, temoin, coupure, sortiTropTot } of suivis) {
    if (sortiTropTot !== undefined)
      raisons.push(`« ${nom} » s'est arrêté seul à ${sortiTropTot} s : rien n'est prouvé`)
    if (temoin && !coupure) raisons.push(`témoin figé non détecté : ${nom}`)
    if (!temoin && coupure) {
      raisons.push(
        `coupure à tort (vrai processus) : ${famille}, ${nom}, à ${coupure.apresS} s (${coupure.motif})`
      )
    }
  }
  if (!suivis.some((s) => s.temoin)) raisons.push('aucun témoin figé')
  const jouees = suivis.flatMap((s) => s.famille ?? [])
  for (const famille of new Set([...FAMILLES_EXIGEES, ...Object.keys(bilan.silences), ...jouees])) {
    const siens = suivis.filter((s) => s.famille === famille)
    if (siens.length === 0) raisons.push(`famille oubliée : ${famille}`)
    // « inconnu » partout ne couperait rien et ne prouverait rien.
    for (const s of siens.filter(
      (s) =>
        !s.coupure &&
        (!s.mesures ||
          !(s.etats.avance || s.etats['attente-legitime'] || (s.inconnuAttendu && s.etats.inconnu)))
    )) {
      raisons.push(
        `famille non prouvée : ${famille}, ${s.nom} (aucun verdict utile au-delà du seuil)`
      )
    }
  }
  return raisons
}
export const FAMILLES_EXIGEES = [...Object.keys(FAMILLES), FILE_DES_TESTS]

const total = (compte) => Object.values(compte).reduce((somme, n) => somme + n, 0)
const detail = (compte) =>
  Object.entries(compte)
    .sort((a, b) => b[1] - a[1])
    .map(([cle, n]) => `${cle} ${n}`)
    .join(', ') || 'aucun'

function afficher(bilan, suivis, raisons, seuilS) {
  console.log(`A. Flux rejoués : ${bilan.flux} (${detail(bilan.jours)})`)
  console.log(`   Attentes jugées : ${total(bilan.jugees)} (${detail(bilan.jugees)})`)
  console.log(`   Inconnus : ${total(bilan.inconnus)} (${detail(bilan.inconnus)})`)
  console.log(`   Fins de tour vues : ${bilan.finsVues}/${bilan.finsAttendues}`)
  console.log(`   Modèle rendu muet, détecté : ${bilan.muetsVus}/${bilan.muetsAttendus}`)
  console.log(
    `   Commandes de plus de ${SILENCE_LISTE_S} s sans sortie : ${bilan.commandesMuettes}`
  )
  console.log(`   Par famille (une commande peut en avoir plusieurs) : ${detail(bilan.silences)}`)
  if (suivis) {
    console.log(`B. Vrais processus observés : ${suivis.length}, seuil ${seuilS} s sans avancement`)
    for (const s of suivis) {
      const qui = s.temoin ? 'TÉMOIN' : s.famille
      const coupe = s.coupure ? ` · coupé à ${s.coupure.apresS} s` : ''
      console.log(
        `   ${qui} · ${s.nom} : ${[...s.motifs].join(' | ')} (${s.mesures} mesures)${coupe}`
      )
    }
    const inconnus = suivis.filter((s) => s.etats.inconnu).length
    console.log(`   Passés par « inconnu » au-delà du seuil : ${inconnus}`)
    const couvertes = new Set(suivis.flatMap((s) => (s.temoin ? [] : [s.famille])))
    console.log(`   Familles couvertes : ${[...couvertes].join(', ')}`)
  }
  const aTort =
    bilan.coupuresATort.length + (suivis?.filter((s) => !s.temoin && s.coupure).length ?? 0)
  console.log(`Coupures à tort : ${aTort}`)
  for (const raison of raisons) console.log(` - ${raison}`)
  console.log(raisons.length ? 'ACTIVATION INTERDITE' : 'ACTIVATION PERMISE')
}

async function principal(args) {
  const options = { '--seuil-brut': undefined, '--ecrire-chronologie': undefined }
  const sources = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] in options) options[args[i]] = args[++i] ?? ''
    else sources.push(args[i])
  }
  const brut = options['--seuil-brut']
  const sortie = options['--ecrire-chronologie']
  if (
    sources.length > 1 ||
    sources[0]?.startsWith('--') ||
    sortie === '' ||
    (brut !== undefined && !(Number(brut) > 0))
  ) {
    console.error(
      'usage : node scripts/rejeu-des-attentes.mjs [<dossier|chronologie.json>] [--seuil-brut <min>] [--ecrire-chronologie <fichier>]'
    )
    return 2
  }
  const chronologie = lireChronologie(sources[0] ?? CHRONOLOGIE_COMMITEE)
  if (sortie) {
    writeFileSync(
      sortie,
      `[\n${chronologie.map((f) => JSON.stringify(f)).join(',\n')}\n]\n`,
      'utf8'
    )
    console.log(`${chronologie.length} flux réduits dans ${sortie}`)
    return 0
  }
  const moteur = await chargerMoteur()
  const bilan = rejouerFlux(
    chronologie,
    moteur,
    brut ? jugementBrut(Number(brut) * 60_000) : undefined
  )
  const suivis = brut ? undefined : await jouerLesRepresentants(moteur)
  const raisons = raisonsDInterdire(bilan, suivis)
  afficher(bilan, suivis, raisons, moteur.REGLAGES_ATTENTES.commandeFigeeMs / 1000)
  return raisons.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await principal(process.argv.slice(2)))
}
