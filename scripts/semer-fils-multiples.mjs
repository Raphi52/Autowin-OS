/**
 * QUATORZE FILS D'ESSAI DANS L'INSTANCE CACHÉE : `ui-capture.mjs --fils-multiples` montre un écran qui en réunit plusieurs.
 *
 * `--conversation` n'en copie qu'un, et de vraies conversations ne se montrent pas sur une capture. Les
 * fils posés ici couvrent ce qu'une vue d'ensemble doit distinguer : un fil en cours (agent sans fin), un
 * fil en échec, un run refusé puis repris, un fil dense, un titre très long, un fil vieux de trois jours.
 *
 * AUCUN MODÈLE N'EST APPELÉ : le fil en cours est un appel « dont le programme a survécu à l'app », sans
 * reçu de sortie. L'app attend ce reçu, elle ne relance rien ; sans lui, elle clôt le tour au bout de 2 h.
 * `semer-fils-multiples.test.mjs` passe ces fichiers par les vrais lecteurs de l'app.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const MINUTE = 60_000
/** Le fil qui tourne encore, celui qui a échoué, celui dont un run a été refusé. */
export const FIL_EN_COURS = 'conv-901'
export const FIL_EN_ECHEC = 'conv-902'
export const FIL_REFUSE = 'conv-903'

/** [titre, âge du dernier geste en minutes, nombre de gestes, minutes entre deux gestes] */
const FILS = [
  ['Ajouter le paiement en trois fois', 0, 26, 2],
  ['Importer le catalogue du fournisseur', 48, 12, 4],
  ['Refaire la page de connexion', 95, 18, 3],
  ['Relances des paniers abandonnés', 130, 9, 6],
  [
    'Comprendre pourquoi la recherche renvoie des articles supprimés depuis la migration du mois dernier',
    170,
    60,
    1
  ],
  ['Traduire les fiches produit en anglais', 260, 14, 5],
  ['Alléger les images de l’accueil', 340, 8, 9],
  ['Préparer la facture de décembre', 420, 5, 12],
  ['Corriger le total après un code promo', 510, 22, 2],
  ['Mettre à jour les conditions de vente', 640, 4, 20],
  ['Mesurer la vitesse du panier', 780, 16, 7],
  ['Ranger les anciens rapports', 960, 6, 15],
  ['Vérifier les sauvegardes', 1200, 3, 30],
  ['Choisir un nom pour la newsletter', 60 * 74, 7, 10]
]
const OUTILS = ['Read', 'Grep', 'Edit', 'Bash']

function traceDuFil(id, rang, [titre, age, gestes, pas], maintenant) {
  const tour = `${id}-tour-1`
  const fin = maintenant - age * MINUTE
  const depart = fin - gestes * pas * MINUTE
  const lignes = []
  const ecrire = (suffixe, type, a, contenu, plus = {}) =>
    lignes.push({
      schema: 'autowin.trace/v1',
      id: `${tour}:${suffixe}`,
      conversationId: id,
      turnId: tour,
      timestamp: new Date(a).toISOString(),
      sequence: lignes.length + 1,
      type,
      status: 'completed',
      actor: { id: 'orchestrator', kind: 'agent', label: 'Orchestrateur' },
      channel: 'internal',
      payloads: [{ kind: 'app-state', content: contenu }],
      observation: { boundary: 'capture', fidelity: 'exact' },
      ...plus
    })
  const agent = (
    nom,
    essai,
    debut,
    minutes,
    contenu,
    { type = 'handoff', ouvert = false } = {}
  ) => {
    const execution = { phase: nom.split(':')[0], agentId: nom, attemptId: essai }
    ecrire(`${essai}:start`, type, debut, 'exec démarré', { status: 'running', execution })
    if (ouvert) return
    ecrire(`${essai}:end`, type, debut + minutes * MINUTE, contenu, {
      execution,
      metrics: { durationMs: minutes * MINUTE }
    })
  }

  ecrire('demande-recue', 'message', depart, titre, { channel: 'user' })
  for (let i = 0; i < gestes; i += 1) {
    const nom = OUTILS[(i + rang) % OUTILS.length]
    const echec = id === FIL_EN_ECHEC && i >= gestes - 2
    const autowin = i % 7 === 5
    ecrire(
      autowin ? `action:${i}:command` : `geste:${i}`,
      'tool-call',
      depart + (i + 0.5) * pas * MINUTE,
      `${nom} src/boutique/etape-${i}.ts`,
      {
        channel: 'tool',
        payloads: [
          {
            kind: 'tool-call',
            name: autowin ? 'verify' : nom,
            content: `${nom} src/boutique/etape-${i}.ts`
          }
        ],
        ...(echec ? { status: 'failed' } : {})
      }
    )
    if (autowin)
      ecrire(
        `action:${i}:result`,
        'tool-result',
        depart + (i + 0.8) * pas * MINUTE,
        'Tests verts.',
        {
          parentId: `${tour}:action:${i}:command`,
          channel: 'tool'
        }
      )
  }
  if (id === FIL_EN_COURS) {
    agent('build:subagent', 'essai-1', maintenant - 34 * MINUTE, 16, 'Formulaire construit.')
    agent('judge:single', 'essai-2', maintenant - 9 * MINUTE, 0, '', {
      type: 'verdict',
      ouvert: true
    })
    return lignes
  }
  if (id === FIL_REFUSE) {
    agent('build:subagent', 'essai-1', depart + 4 * MINUTE, 14, 'Page refaite.')
    agent('judge:single', 'essai-2', depart + 19 * MINUTE, 5, 'BLOQUÉ : bouton illisible.', {
      type: 'verdict'
    })
    ecrire('refus-1', 'gate', depart + 24 * MINUTE + 1000, 'BLOQUÉ: bouton illisible', {
      parentId: `${tour}:essai-2:end`,
      actor: { id: 'gate', kind: 'system', label: 'Contrôle' },
      execution: { phase: 'judge', agentId: 'judge:single', attemptId: 'essai-2' }
    })
    agent('build:subagent', 'essai-3', depart + 27 * MINUTE, 11, 'Bouton corrigé.')
    ecrire('run:r1:closure:1', 'gate', depart + 40 * MINUTE, 'Contrôle final réussi')
  }
  if (rang % 4 === 0) agent('scout:usage', 'essai-0', depart + 2 * MINUTE, 6, 'Repérage rendu.')
  if (id === FIL_EN_ECHEC)
    ecrire('panne', 'error', fin, 'Le fichier du fournisseur est illisible.', { status: 'failed' })
  else ecrire('reponse', 'model-response', fin, 'C’est fait.', { channel: 'assistant' })
  return lignes
}

/** Les fichiers à poser, par chemin relatif à la racine de données. Pure, sauf `destination` recopiée. */
export function fichiersDesFils(destination, maintenant = Date.now()) {
  const fichiers = {}
  const conversations = FILS.map((fil, rang) => {
    const id = `conv-${901 + rang}`
    const turnId = `${id}-tour-1`
    const trace = traceDuFil(id, rang, fil, maintenant)
    const debut = Date.parse(trace[0].timestamp)
    const fin = maintenant - fil[1] * MINUTE
    fichiers[join('causal-trace', `${id}.jsonl`)] =
      `${trace.map((ligne) => JSON.stringify(ligne)).join('\n')}\n`
    const enCours = id === FIL_EN_COURS
    const texte = enCours ? 'Je construis le formulaire.' : 'C’est fait.'
    return {
      id,
      title: fil[0],
      provider: 'claude',
      schemaVersion: 3,
      createdAt: debut,
      updatedAt: fin,
      messages: [
        { messageId: `${id}-m1`, role: 'user', content: fil[0], ts: debut },
        {
          messageId: `${id}-m2`,
          role: 'assistant',
          content: texte,
          parts: [{ kind: 'text', text: texte }],
          ts: fin,
          turnId,
          status: enCours ? 'streaming' : id === FIL_EN_ECHEC ? 'failed' : 'completed'
        }
      ]
    }
  })
  const sortie = join('run-stdout', 'fil-en-cours.stdout.jsonl')
  fichiers[sortie] = ''
  fichiers[join('turn-journals', FIL_EN_COURS, `${FIL_EN_COURS}-tour-1.jsonl`)] = `${JSON.stringify(
    {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'fil-en-cours',
      journalPath: join(destination, sortie),
      iteration: 0,
      attempt: 0,
      streamId: '0:0',
      requestId: 'fil-en-cours',
      policy: { readOnly: true, maxIterations: 1 },
      at: maintenant
    }
  )}\n`
  fichiers['conversations.json'] = JSON.stringify(conversations)
  return fichiers
}

/** Pose les fils dans une instance VIERGE : un stockage déjà là n'est jamais écrasé. */
export function semerFilsMultiples(destination, { maintenant = Date.now() } = {}) {
  const stockage = join(destination, 'conversations.json')
  if (existsSync(stockage)) return { ok: false, echec: `instance-deja-peuplee(${stockage})` }
  const fichiers = fichiersDesFils(destination, maintenant)
  for (const [relatif, contenu] of Object.entries(fichiers)) {
    mkdirSync(dirname(join(destination, relatif)), { recursive: true })
    writeFileSync(join(destination, relatif), contenu, 'utf8')
  }
  return { ok: true, fils: FILS.length, fichiers: Object.keys(fichiers) }
}

/** Retire ce que `semerFilsMultiples` a posé. */
export function retirerFilsMultiples(destination, rapport) {
  if (!rapport?.ok) return
  for (const relatif of rapport.fichiers) rmSync(join(destination, relatif), { force: true })
}
