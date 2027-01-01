import { describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  bureauxGeres,
  choisirExecutable,
  creerBureau,
  dependancesCreation,
  fermerBureauGere,
  lireGestes,
  lireRecents,
  listerTousLesBureaux,
  scriptEnveloppeCreation,
  type DependancesCreation
} from './hdesk-gestion'
import { CapteurHdesk, type DemandeFermeture, type ResultatFermeture } from './hdesk-tv'
import { proposerIdentifiant, refusCreation } from '../../shared/hdesk-gestion'

const RACINE = join('C:', 'autowin')
const vivantSauf =
  (...morts: number[]) =>
  (pid: number): boolean =>
    !morts.includes(pid)

function registre(fiches: Array<Record<string, unknown>>): string {
  const d = mkdtempSync(join(tmpdir(), 'hdesk-gestion-'))
  for (const f of fiches) writeFileSync(join(d, `${String(f.id)}.json`), JSON.stringify(f))
  return d
}

describe('vue Bureaux cachés — TOUS les bureaux, quel que soit le fil (conv-951)', () => {
  it('liste les bureaux de deux fils différents, exclut l’application morte, garde le bureau sans fiche', () => {
    const liste = listerTousLesBureaux(
      ['a', 'b', 'mort', 'orphelin'],
      [
        { id: 'a', travail: 'ZOX', conversationId: 'conv-1', pid: 10, lanceLe: '2026-10-16T10:00' },
        {
          id: 'b',
          travail: 'Teams',
          conversationId: 'conv-2',
          pid: 20,
          lanceLe: '2026-10-16T11:00'
        },
        { id: 'mort', travail: 'fini', conversationId: 'conv-1', pid: 30 }
      ],
      vivantSauf(30)
    )
    expect(liste.map((b) => b.id)).toEqual(['b', 'a', 'orphelin'])
    expect(liste.find((b) => b.id === 'a')).toMatchObject({ conversationId: 'conv-1', relie: true })
    expect(liste.find((b) => b.id === 'b')).toMatchObject({ conversationId: 'conv-2', relie: true })
    expect(liste.find((b) => b.id === 'orphelin')).toEqual({
      id: 'orphelin',
      travail: 'travail non relié',
      relie: false
    })
  })

  it('aucun bureau vivant → liste vide (l’écran affiche son état vide, pas une erreur)', () => {
    expect(listerTousLesBureaux([], [{ id: 'a', conversationId: 'conv-1', pid: 1 }])).toEqual([])
  })

  it.runIf(process.platform === 'win32')(
    'numéro de processus repris par un autre programme → bureau fini, comme la TV (conv-1592)',
    async () => {
      // Ce processus de test est né après 2020 : la fiche « ancien » décrit un programme mort depuis.
      const fiches = [
        {
          id: 'ancien',
          conversationId: 'conv-1',
          pid: process.pid,
          lanceLe: '2020-01-01T00:00:00Z'
        },
        {
          id: 'recent',
          conversationId: 'conv-1',
          pid: process.pid,
          lanceLe: new Date().toISOString()
        }
      ]
      // La sonde ne bloque jamais : la 1re lecture part en fond, une lecture suivante tranche.
      await attendreQue(
        () =>
          listerTousLesBureaux(['ancien', 'recent'], fiches)
            .map((b) => b.id)
            .join() === 'recent',
        200
      )
    },
    20_000
  )

  it('une liste illisible est une ERREUR, jamais une liste vide', async () => {
    const r = await bureauxGeres(
      async () => ({ ok: false as const, message: 'capture morte' }),
      registre([])
    )
    expect(r).toEqual({ ok: false, message: 'capture morte' })
  })

  // scout n°7 : la liste passe par le processus de capture DÉJÀ ouvert (CapteurHdesk),
  // plus par un PowerShell neuf à chaque tour. bureauxGeres ne lance plus rien lui-même.
  it('chaque tour interroge la source donnée, une fois, et relie les fiches', async () => {
    const lire = vi.fn(async () => ({ ok: true as const, vivants: ['zox'] }))
    const d = registre([{ id: 'zox', conversationId: 'conv-1', travail: 'Essai' }])
    for (let i = 0; i < 3; i++) {
      const r = await bureauxGeres(lire, d)
      expect(r).toMatchObject({ ok: true, bureaux: [{ id: 'zox', travail: 'Essai', relie: true }] })
    }
    expect(lire).toHaveBeenCalledTimes(3)
  })
})

describe('vue Bureaux cachés — Fermer passe le fil de la FICHE', () => {
  const resultat = (r: Partial<ResultatFermeture>): ResultatFermeture => ({
    ok: true,
    code: 0,
    ...r
  })

  it('le fil donné au script est celui de la fiche, jamais une valeur de l’écran', async () => {
    const d = registre([{ id: 'zox', conversationId: 'conv-autre', pid: 1 }])
    const fermer = vi.fn(async (_r: string, _d: DemandeFermeture) => resultat({ ferme: true }))
    const r = await fermerBureauGere(RACINE, 'zox', d, fermer)
    expect(fermer).toHaveBeenCalledWith(RACINE, { id: 'zox', conversationId: 'conv-autre' })
    expect(r).toMatchObject({ ok: true, code: 0 })
  })

  it('bureau déjà vide : succès sans erreur', async () => {
    const d = registre([{ id: 'zox', conversationId: 'conv-1' }])
    const r = await fermerBureauGere(RACINE, 'zox', d, async () => resultat({ dejaFerme: true }))
    expect(r).toMatchObject({ ok: true, dejaFerme: true })
  })

  it('fiche SANS fil : erreur, rien n’est lancé', async () => {
    const d = registre([{ id: 'zox', pid: 1 }])
    const fermer = vi.fn()
    const r = await fermerBureauGere(RACINE, 'zox', d, fermer)
    expect(fermer).not.toHaveBeenCalled()
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/fil/)
  })

  // scout n°1 : ce cas rendait « Ce bureau n'a pas de fiche » alors que le script sait
  // fermer ces bureaux depuis le 17/10 (-SansFiche, commit 41359673) — la vue ne le lui demandait pas.
  it('bureau sans fiche : fermé en mode « sans fiche », SANS fil — jumeau du cas avec fiche', async () => {
    const fermer = vi.fn(async (_r: string, _d: DemandeFermeture) =>
      resultat({ ferme: true, sansFiche: true })
    )
    const r = await fermerBureauGere(RACINE, 'ui-capture-7208', registre([]), fermer)
    expect(fermer).toHaveBeenCalledTimes(1)
    expect(fermer).toHaveBeenCalledWith(RACINE, { id: 'ui-capture-7208', sansFiche: true })
    expect(r).toMatchObject({ ok: true, code: 0 })
  })

  it('bureau sans fiche disparu entre la liste et le clic (code 2) : dit « n’existe plus », pas un échec', async () => {
    const r = await fermerBureauGere(RACINE, 'ui-capture-1', registre([]), async () => ({
      ok: false,
      code: 2,
      ferme: false,
      sansFiche: true,
      erreur: "Aucun bureau cache 'AutowinTest_ui-capture-1' vivant : rien n'a ete ferme."
    }))
    expect(r).toMatchObject({ ok: true, code: 2, dejaFerme: true })
    expect(r.message).toMatch(/n’existe plus/)
  })

  // 2026-10-31 : hdesk-fermer.ps1 rend aussi 2 pour un bureau VIVANT absent du registre
  // (fiche disparue entre la lecture et l'appel, `sansFiche: false`). Le traduire « n'existe plus »
  // annoncerait fermé un bureau qui tourne encore.
  it('bureau vivant absent du registre (code 2, sansFiche: false) : échec, le message du script remonte', async () => {
    const d = registre([{ id: 'zox', conversationId: 'conv-1' }])
    const erreur =
      "Bureau 'zox' vivant (1 fenetre(s)) mais absent du registre : aucun fil n'en repond, seule la vue Bureaux caches le ferme. Rien n'a ete touche."
    const r = await fermerBureauGere(RACINE, 'zox', d, async () => ({
      ok: false,
      code: 2,
      ferme: false,
      sansFiche: false,
      erreur
    }))
    expect(r).toEqual({ ok: false, code: 2, message: erreur })
  })

  it('identifiant invalide : refus avant toute lecture', async () => {
    const fermer = vi.fn()
    expect((await fermerBureauGere(RACINE, '../x', registre([]), fermer)).ok).toBe(false)
    expect(fermer).not.toHaveBeenCalled()
  })

  it('refus du script : son message remonte tel quel', async () => {
    const d = registre([{ id: 'zox', conversationId: 'conv-1' }])
    const r = await fermerBureauGere(RACINE, 'zox', d, async () => ({
      ok: false,
      code: 6,
      survivants: [42]
    }))
    expect(r).toMatchObject({ ok: false, code: 6 })
    expect(r.message).toContain('42')
  })
})

/** Dépendances de création simulées : `etat` est ce que l'enveloppe écrirait dans son fichier. */
function depsCreation(
  etat: Record<string, unknown> | null,
  sortieLancement = '{"pid":4242,"horsJob":true}'
) {
  const executer = vi.fn(async (_args: string[], _delaiMs: number) => ({
    code: 0,
    sortie: sortieLancement
  }))
  let t = 0
  const deps: DependancesCreation = {
    executer,
    lire: async () => (etat ? JSON.stringify(etat) : null),
    supprimer: () => undefined,
    attendre: async (ms) => {
      t += ms
    },
    maintenant: () => t,
    fichierStatut: () => join(tmpdir(), 'statut.json')
  }
  return { deps, executer }
}

const enveloppeDecodee = (args: string[]): string => {
  const commande = args[args.indexOf('-Commande') + 1]
  return Buffer.from(commande.split('-EncodedCommand ')[1], 'base64').toString('utf16le')
}

describe('vue Bureaux cachés — Créer', () => {
  const demande = { id: 'zox2', executable: 'C:\\zox\\exe\\Zox.exe', travail: 'Essai ZOX' }

  it('passe par lancer-detache.ps1, lance hdesk-lancer.ps1 avec -Travail et -Conversation', async () => {
    const { deps, executer } = depsCreation({
      code: 0,
      sortie: '{"id":"zox2","pid":77,"pret":true}',
      erreur: ''
    })
    const r = await creerBureau(RACINE, demande, deps)
    expect(r).toEqual({ ok: true, id: 'zox2', pid: 77, message: 'Bureau « zox2 » prêt.' })
    const args = executer.mock.calls[0][0]
    expect(args).toContain(join(RACINE, 'scripts', 'lancer-detache.ps1'))
    const script = enveloppeDecodee(args)
    expect(script).toContain(join(RACINE, 'scripts', 'hdesk-lancer.ps1'))
    expect(script).toContain("-Travail 'Essai ZOX'")
    // Fil laissé vide → « manuel » : le lanceur refuse un bureau sans fil.
    expect(script).toContain("-Conversation 'manuel'")
  })

  it('le fil saisi est respecté, les apostrophes et guillemets survivent', () => {
    const script = scriptEnveloppeCreation(
      RACINE,
      { ...demande, travail: "l'essai", arguments: '"C:\\a b\\c.txt"', conversationId: 'conv-9' },
      'C:\\t\\s.json'
    )
    expect(script).toContain("-Travail 'l''essai'")
    expect(script).toContain('-Arguments \'"C:\\a b\\c.txt"\'')
    expect(script).toContain("-Conversation 'conv-9'")
  })

  it('identifiant occupé (code 5) : remonte l’identifiant libre proposé, sans relancer', async () => {
    const { deps, executer } = depsCreation({
      code: 5,
      sortie:
        '{"id":"zox2","pret":false,"pidOccupant":9,"conversationOccupante":"conv-1","travailOccupant":"ZOX","idLibre":"zox2-manuel-55","erreur":"Identifiant deja utilise"}',
      erreur: 'occupe'
    })
    const r = await creerBureau(RACINE, demande, deps)
    expect(r).toMatchObject({
      ok: false,
      code: 5,
      idLibre: 'zox2-manuel-55',
      travailOccupant: 'ZOX',
      conversationOccupante: 'conv-1'
    })
    expect(executer).toHaveBeenCalledTimes(1)
  })

  // scout n°3 : le lanceur rend 2 quand l'app meurt AVANT sa fenêtre (instance unique qui
  // passe la main, plantage au démarrage) — avant, 30 s d'attente puis « aucune fenêtre » (code 3).
  it('app arrêtée avant sa fenêtre (code 2) : le dit en clair, avec son code de sortie', async () => {
    const { deps } = depsCreation({
      code: 2,
      sortie:
        '{"id":"zox2","pret":false,"fenetresVisibles":0,"codeSortie":7,"journalWindows":[],"erreur":"arretee AVANT"}',
      erreur: 'arrete avant toute fenetre'
    })
    const r = await creerBureau(RACINE, demande, deps)
    expect(r).toMatchObject({ ok: false, code: 2 })
    expect(r.message).toMatch(/avant d’ouvrir sa fenêtre \(code de sortie 7\)/)
    expect(r.message).toMatch(/passé la main à une copie déjà ouverte/)
    expect(r.message).toMatch(/planté au démarrage/)
  })

  it('exécutable introuvable (code 1) : le message du lanceur est rendu tel quel', async () => {
    const { deps } = depsCreation({
      code: 1,
      sortie: '',
      erreur: 'Executable introuvable : C:\\x.exe'
    })
    expect(await creerBureau(RACINE, demande, deps)).toMatchObject({
      ok: false,
      code: 1,
      message: 'Executable introuvable : C:\\x.exe'
    })
  })

  it.each([
    ['identifiant vide', { ...demande, id: '  ' }],
    ['identifiant avec espace', { ...demande, id: 'mon bureau' }],
    ['identifiant accentué', { ...demande, id: 'bureau-é' }],
    ['identifiant avec /', { ...demande, id: 'a/b' }],
    ['exécutable vide', { ...demande, executable: '' }],
    ['libellé vide', { ...demande, travail: '   ' }],
    ['fil invalide', { ...demande, conversationId: 'conv 1' }]
  ])('%s : refusé sans aucun lancement', async (_cas, d) => {
    const { deps, executer } = depsCreation(null)
    const r = await creerBureau(RACINE, d, deps)
    expect(r).toMatchObject({ ok: false, code: null })
    expect(r.message).toBe(refusCreation(d))
    expect(executer).not.toHaveBeenCalled()
  })

  it('jumeau accepté : identifiant à tirets et soulignés, fil vide → manuel', () => {
    expect(refusCreation({ ...demande, id: 'Zox_2-b', conversationId: '' })).toBeNull()
  })

  it('le lanceur ne démarre pas : erreur, pas d’attente', async () => {
    const { deps } = depsCreation(null, '{"erreur":"Win32_Process.Create a rendu 9"}')
    const r = await creerBureau(RACINE, demande, deps)
    expect(r).toMatchObject({ ok: false, code: null })
    expect(r.message).toContain('Win32_Process.Create a rendu 9')
  })

  // Poste chargé (conv-630 à 646, 2026-12-31) : le lanceur détaché était tué à 30 s alors que l'application
  // s'ouvrait ; l'agent recevait « code null », et le verdict « prêt » restait sur le disque, lu par personne.
  it('lanceur encore en route quand le verdict arrive : le verdict compte', async () => {
    const { deps } = depsCreation({
      code: 0,
      sortie: '{"id":"zox2","pid":77,"pret":true}',
      erreur: ''
    })
    deps.executer = () => new Promise(() => undefined)
    expect(await creerBureau(RACINE, demande, deps, 1000)).toMatchObject({ ok: true, pid: 77 })
  })

  it('lanceur lent : il reçoit tout le délai de la création, pas un délai plus court à lui', async () => {
    const { deps, executer } = depsCreation({
      code: 0,
      sortie: '{"pid":77,"pret":true}',
      erreur: ''
    })
    await creerBureau(RACINE, demande, deps, 90_000)
    expect(executer.mock.calls[0][1]).toBe(90_000)
  })

  it('lanceur sans réponse jusqu’au bout : le dit en clair, jamais « code null »', async () => {
    const { deps } = depsCreation(null)
    deps.executer = async () => ({ code: null, sortie: '', interrompu: true })
    const r = await creerBureau(RACINE, demande, deps, 90_000)
    expect(r).toMatchObject({ ok: false, code: null })
    expect(r.message).toMatch(/pas répondu en 90 s/)
    expect(r.message).not.toContain('null')
  })

  it('aucun verdict dans le délai : le dit, sans prétendre au succès', async () => {
    const { deps } = depsCreation(null)
    const r = await creerBureau(RACINE, demande, deps, 1000)
    expect(r).toMatchObject({ ok: false, code: null })
    expect(r.message).toMatch(/aucun verdict en 1 s/)
  })
})

// Vrai PowerShell, vrai WMI : prouve que l'enveloppe S'EXÉCUTE réellement (le bouton ⇄ répondait ok
// sans que son script ne tourne jamais — leçon du 2026-10-16). Aucun bureau n'est créé ici.
describe.skipIf(process.platform !== 'win32')('vue Bureaux cachés — chaîne réelle', () => {
  const racine = process.cwd()

  it('liste les bureaux vivants par le vrai processus de capture', async () => {
    const reg = mkdtempSync(join(tmpdir(), 'hdesk-gestion-reel-'))
    const capteur = new CapteurHdesk(racine, reg)
    try {
      const r = await bureauxGeres(() => capteur.listeVivants(), reg)
      expect(r.ok).toBe(true)
    } finally {
      capteur.detruire()
    }
  }, 30_000)

  it('un processus qui dépasse son délai est dit interrompu, pas « code null » sans raison', async () => {
    const r = await dependancesCreation().executer(
      ['-NoProfile', '-Command', 'Start-Sleep -Seconds 20'],
      300
    )
    expect(r).toMatchObject({ code: null, interrompu: true })
  }, 30_000)

  // Apostrophes TYPOGRAPHIQUES (’ ‘) : PowerShell les prend aussi pour des fins de chaîne. Courantes
  // en français (« l’essai »), elles cassaient l'enveloppe si seule « ' » était doublée.
  it('exécutable introuvable : le lanceur part par WMI et son refus revient, valeurs intactes', async () => {
    const exe = join(tmpdir(), `n’existe-pas-‘${process.pid}’.exe`)
    const r = await creerBureau(racine, {
      id: `test-gestion-introuvable-${process.pid}`,
      executable: exe,
      travail: "test d’un exécutable ‘introuvable’ et d'une apostrophe droite",
      arguments: '"C:\\un chemin\\avec espace.txt" -x’'
    })
    expect(r).toMatchObject({ ok: false, code: 1 })
    expect(r.message).toBe(`Executable introuvable : ${exe}`)
  }, 60_000)
})

/**
 * La question de départ : « pk je suis obligé de choisir un path de programme ? ». Le
 * chemin reste obligatoire (un bureau vide est détruit par Windows), mais il se CHOISIT (scout n°10)
 * et l'identifiant se PROPOSE (n°11).
 */
describe('vue Bureaux cachés — choisir l’application (conv-344)', () => {
  it('« Parcourir… » annulé : aucun chemin, aucun message', async () => {
    expect(await choisirExecutable(async () => null)).toEqual({ ok: false })
  })

  it('un fichier qui n’est pas un .exe est refusé, nommé', async () => {
    const r = await choisirExecutable(async () => 'C:\\docs\\notes.txt')
    expect(r).toEqual({ ok: false, message: 'Choisis un fichier .exe.' })
  })

  it('jumeau accepté : un .exe, majuscules comprises', async () => {
    expect(await choisirExecutable(async () => 'C:\\Apps\\Zox.EXE')).toEqual({
      ok: true,
      chemin: 'C:\\Apps\\Zox.EXE'
    })
  })

  it.each([
    ['nominal, accent et espaces', 'C:\\x\\Mon Appli é 2.exe', [], 'mon-appli-e-2'],
    ['vide après nettoyage', 'C:\\x\\日本.exe', [], 'appli'],
    ['seulement « .exe »', 'C:\\x\\.exe', [], 'appli'],
    ['énorme : coupé à 40', `C:\\x\\${'a'.repeat(200)}.exe`, [], 'a'.repeat(40)],
    ['déjà pris deux fois', 'C:\\Windows\\notepad.exe', ['notepad', 'Notepad-2'], 'notepad-3'],
    ['chemin à barres obliques', 'D:/outils/Roblox Studio.exe', [], 'roblox-studio']
  ])('identifiant proposé — %s', (_cas, exe, pris, attendu) => {
    const id = proposerIdentifiant(exe, pris)
    expect(id).toBe(attendu)
    expect(refusCreation({ id, executable: exe, travail: 'x' })).toBeNull()
  })
})

/** scout n°6 : « Relancer » un bureau fermé sans tout retaper. */
describe('vue Bureaux cachés — Récents (historique des lancements)', () => {
  const histo = (lignes: string[]): string => {
    const d = mkdtempSync(join(tmpdir(), 'hdesk-recents-'))
    writeFileSync(join(d, 'historique.jsonl'), lignes.join('\n') + '\n')
    return d
  }
  const ligne = (id: string, quand: string, extra: Record<string, unknown> = {}): string =>
    JSON.stringify({
      id,
      executable: `C:\\apps\\${id}.exe`,
      arguments: '',
      travail: `travail ${id}`,
      conversationId: 'manuel',
      lanceLe: quand,
      ...extra
    })

  it('historique absent : aucun récent', () => {
    expect(lireRecents(mkdtempSync(join(tmpdir(), 'hdesk-recents-vide-')), [])).toEqual([])
  })

  it('plus récent d’abord, une ligne abîmée ignorée, le même lancement répété compte une fois', () => {
    const d = histo([
      ligne('zox', '2026-10-19T08:00:00+02:00'),
      '{pas du json',
      ligne('zox', '2026-10-19T09:00:00+02:00'),
      ligne('zox', '2026-10-19T10:00:00+02:00'),
      ligne('roblox', '2026-10-19T11:00:00+02:00', { arguments: '-mode test' }),
      JSON.stringify({ id: 'sans-executable', travail: 'x' })
    ])
    const r = lireRecents(d, [])
    expect(r.map((e) => e.id)).toEqual(['roblox', 'zox'])
    expect(r[0]).toEqual({
      id: 'roblox',
      executable: 'C:\\apps\\roblox.exe',
      arguments: '-mode test',
      travail: 'travail roblox',
      conversationId: 'manuel',
      lanceLe: '2026-10-19T11:00:00+02:00'
    })
    expect(r[1].lanceLe).toBe('2026-10-19T10:00:00+02:00')
  })

  it('un bureau encore vivant n’est pas « récent » : il est dans la liste', () => {
    const d = histo([
      ligne('zox', '2026-10-19T08:00:00+02:00'),
      ligne('a', '2026-10-19T09:00:00+02:00')
    ])
    expect(lireRecents(d, ['zox']).map((e) => e.id)).toEqual(['a'])
  })

  it('au plus 5', () => {
    const d = histo(
      Array.from({ length: 9 }, (_, i) => ligne(`b${i}`, `2026-10-19T0${i}:00:00+02:00`))
    )
    expect(lireRecents(d, []).map((e) => e.id)).toEqual(['b8', 'b7', 'b6', 'b5', 'b4'])
  })

  it('la liste de la vue porte les récents', async () => {
    const d = histo([ligne('zox', '2026-10-19T08:00:00+02:00')])
    const r = await bureauxGeres(async () => ({ ok: true as const, vivants: [] }), d)
    expect(r).toMatchObject({ ok: true, bureaux: [], recents: [{ id: 'zox' }] })
  })
})

/** scout n°5 : le journal des gestes (écrit par hdesk-act.ps1) sur la carte du bureau. */
describe('vue Bureaux cachés — derniers gestes du bureau', () => {
  it('journal absent : aucun geste', () => {
    expect(lireGestes(mkdtempSync(join(tmpdir(), 'hdesk-gestes-vide-')), 'zox')).toEqual([])
  })

  it('les 5 derniers, dans l’ordre ; une ligne abîmée est ignorée', () => {
    const d = mkdtempSync(join(tmpdir(), 'hdesk-gestes-lus-'))
    const lignes = Array.from({ length: 8 }, (_, i) =>
      JSON.stringify({ quand: `2026-10-19T10:00:0${i}+02:00`, ok: true, x: i, y: i, clic: true })
    )
    lignes.splice(6, 0, '{abîmé')
    writeFileSync(join(d, 'zox.gestes.jsonl'), lignes.join('\n') + '\n')
    expect(lireGestes(d, 'zox').map((g) => g.x)).toEqual([3, 4, 5, 6, 7])
  })

  it('identifiant invalide : rien n’est lu', () => {
    expect(lireGestes(mkdtempSync(join(tmpdir(), 'hdesk-gestes-inv-')), '../x')).toEqual([])
  })

  it('la liste attache les gestes à leur bureau', async () => {
    const d = registre([{ id: 'zox', conversationId: 'conv-1', travail: 'Essai' }])
    writeFileSync(
      join(d, 'zox.gestes.jsonl'),
      JSON.stringify({ quand: '2026-10-19T10:00:00+02:00', ok: true, x: 1, y: 2, clic: true }) +
        '\n'
    )
    const r = await bureauxGeres(async () => ({ ok: true as const, vivants: ['zox'] }), d)
    expect(r).toMatchObject({
      ok: true,
      bureaux: [{ id: 'zox', gestes: [{ ok: true, x: 1, y: 2, clic: true }] }]
    })
  })
})
