import { describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readFileSync } from 'node:fs'
import {
  applicationDuBureauVivante,
  processusVivant,
  CapteurHdesk,
  type EntreeRegistre,
  type LanceurCapture,
  fusionnerBureaux,
  interpreterCapture,
  lireRegistre,
  purgerBureauxFermes,
  purgerDossiersOrphelins,
  racineScriptsHorsArchive
} from './hdesk-tv'
import { existsSync, mkdirSync } from 'node:fs'

const png = (): Buffer => Buffer.from('png')

describe('bureau caché fermé — nettoyage disque', () => {
  it('efface la fiche et le dossier WebView2 des bureaux fermés, garde les vivants', async () => {
    const d = mkdtempSync(join(tmpdir(), 'hdesk-purge-'))
    for (const id of ['vivant', 'mort']) {
      writeFileSync(join(d, `${id}.json`), JSON.stringify({ id }))
      mkdirSync(join(d, 'webview2', id, 'EBWebView'), { recursive: true })
      writeFileSync(join(d, 'webview2', id, 'EBWebView', 'x'), 'x')
    }
    expect(await purgerBureauxFermes(d, ['vivant'], lireRegistre(d))).toEqual(['mort'])
    expect(existsSync(join(d, 'mort.json'))).toBe(false)
    expect(existsSync(join(d, 'webview2', 'mort'))).toBe(false)
    expect(existsSync(join(d, 'vivant.json'))).toBe(true)
    expect(existsSync(join(d, 'webview2', 'vivant', 'EBWebView', 'x'))).toBe(true)
    rmSync(d, { recursive: true, force: true })
  })
})

describe('petite TV — application installée', () => {
  it('lit ses scripts hors de l’archive app.asar, que PowerShell ne sait pas ouvrir', () => {
    expect(racineScriptsHorsArchive('C:\\App\\resources\\app.asar')).toBe(
      join('C:', 'App', 'resources', 'app.asar.unpacked')
    )
    expect(racineScriptsHorsArchive('D:/depot')).toBe(join('D:', 'depot'))
  })

  it('les trois fichiers de capture sont extraits de l’archive au packaging', () => {
    const config = readFileSync(join(process.cwd(), 'electron-builder.yml'), 'utf8')
    for (const f of [
      'scripts/hdesk-tv.ps1',
      'scripts/hdesk-observe.ps1',
      'scripts/hdesk-shot.cs',
      'scripts/hdesk-act.ps1',
      'scripts/hdesk-act.cs',
      'scripts/hdesk-basculer.ps1'
    ])
      expect(config).toContain(`- ${f}`)
  })
})

describe('petite TV du bureau caché — cas limites', () => {
  it('aucun bureau actif : liste vide, même si le registre garde des entrées périmées', () => {
    expect(
      fusionnerBureaux([], [{ id: 'vieux', travail: 'fini', conversationId: 'conv-1' }], 'conv-1')
    ).toEqual([])
  })

  it('plusieurs bureaux : chacun relié à son travail, ceux du fil seulement, plus récent d’abord', () => {
    const registre = [
      { id: 'a', travail: 'Roblox', conversationId: 'conv-1', lanceLe: '2026-09-13T10:00:00' },
      { id: 'b', travail: 'Excel', conversationId: 'conv-1', lanceLe: '2026-09-13T11:00:00' },
      { id: 'c', travail: 'Autre fil', conversationId: 'conv-2' }
    ]
    const r = fusionnerBureaux(['a', 'b', 'c', 'libre'], registre, 'conv-1')
    expect(r.map((b) => [b.id, b.travail])).toEqual([
      ['b', 'Excel'],
      ['a', 'Roblox']
    ])
  })

  it('bureaux non reliés à ce fil (restes de tests, autres fils) : aucun onglet', () => {
    expect(fusionnerBureaux(['libre'], [], 'conv-9')).toEqual([])
    expect(fusionnerBureaux(['c'], [{ id: 'c', conversationId: 'conv-2' }], 'conv-9')).toEqual([])
    expect(fusionnerBureaux(['libre'], [], undefined)).toEqual([])
  })

  it('le lanceur refuse un bureau sans travail ni conversation : il ne peut pas naître orphelin', () => {
    const src = readFileSync(join(process.cwd(), 'scripts', 'hdesk-lancer.ps1'), 'utf8')
    expect(src).toMatch(
      /\[Parameter\(Mandatory = \$true\)\]\[ValidateNotNullOrEmpty\(\)\]\[string\]\$Travail/
    )
    // Le fil vient de -Conversation OU de AUTOWIN_CONVERSATION_ID ; sans les deux, refus (prouvé
    // en exécution réelle dans orchestrator.fil-pour-agent.test.ts).
    expect(src).toMatch(/Fil absent/)
  })

  it('bureau fermé pendant qu’on regarde : « introuvable » devient l’état ferme', () => {
    const r = interpreterCapture(
      'a',
      { erreur: "Bureau 'AutowinTest_a' introuvable (Win32 2)." },
      png
    )
    expect(r).toEqual({ statut: 'ferme', id: 'a' })
  })

  it('capture unie : signalée comme telle, jamais comme une observation', () => {
    expect(interpreterCapture('a', { uni: true }, png).statut).toBe('uni')
    expect(interpreterCapture('a', { uni: false, width: 10, height: 5 }, png)).toMatchObject({
      statut: 'ok',
      width: 10
    })
  })

  it('le registre ignore les ids invalides et les fichiers illisibles', () => {
    const d = mkdtempSync(join(tmpdir(), 'reg-'))
    writeFileSync(join(d, 'ok.json'), '\uFEFF{"id":"ok","travail":"t"}')
    writeFileSync(join(d, 'mauvais.json'), '{"id":"../x"}')
    writeFileSync(join(d, 'casse.json'), '{')
    expect(lireRegistre(d).map((e) => e.id)).toEqual(['ok'])
  })
})

// Preuve réelle : processus ouvert, bureau lancé, capturé, fermé, puis constaté fermé.
describe.skipIf(process.platform !== 'win32' || !process.env.AUTOWIN_HDESK_REEL)(
  'TV — bureau réel',
  () => {
    it('liste, capture, fermeture observée', async () => {
      const racine = process.cwd()
      const reg = mkdtempSync(join(tmpdir(), 'reg-'))
      const id = `tvreel${Date.now()}`
      const sortie = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-File',
          'scripts/hdesk-lancer.ps1',
          '-Id',
          id,
          '-Executable',
          'C:/Windows/System32/charmap.exe',
          '-AttenteSecondes',
          '15',
          '-Travail',
          'preuve',
          '-Conversation',
          'conv-t'
        ],
        { encoding: 'utf8' }
      )
      const pid = JSON.parse(sortie).pid as number
      writeFileSync(
        join(reg, `${id}.json`),
        JSON.stringify({ id, travail: 'preuve', conversationId: 'conv-t' })
      )
      const c = new CapteurHdesk(racine, reg)
      try {
        expect((await c.bureaux('conv-t')).map((b) => b.travail)).toEqual(['preuve'])
        expect((await c.image(id)).statut).toBe('ok')
        process.kill(pid)
        await attendreQue(async () => !(await c.bureaux('conv-t')).some((b) => b.id === id), 100)
        expect((await c.image(id)).statut).toBe('ferme')
      } finally {
        c.detruire()
        // fix-ok: src/main/bureau/hdesk-tv.test.ts — hdesk-lancer.ps1 inscrit tvreel<id>.json dans %LOCALAPPDATA%/autowin-hdesk et rien ne l'effaçait (mesuré 2026-09-13 : 30+ restes).
        rmSync(join(process.env.LOCALAPPDATA ?? '', 'autowin-hdesk', `${id}.json`), { force: true })
      }
    }, 60000)
  }
)

/**
 * scout n°7 : la vue « Bureaux cachés » lançait un PowerShell NEUF à chaque tour de liste
 * (toutes les 4 s, 0,92 s mesurées par appel) alors que le processus de capture déjà ouvert sait
 * répondre `list`. Et seule la TV purgeait les fiches des bureaux fermés (scout n°13).
 * Faux hdesk-tv.ps1 : même protocole que le vrai, il compte ses démarrages dans un fichier.
 */
describe.skipIf(process.platform !== 'win32')(
  'processus de capture — liste brute pour la vue Bureaux cachés',
  () => {
    const fauxCapteur = (reponse: string): { racine: string; compteur: string } => {
      const racine = mkdtempSync(join(tmpdir(), 'tv-liste-'))
      mkdirSync(join(racine, 'scripts'))
      const compteur = join(racine, 'demarrages.txt')
      writeFileSync(
        join(racine, 'scripts', 'hdesk-tv.ps1'),
        [
          `Add-Content -LiteralPath '${compteur}' -Value 'demarrage'`,
          '[Console]::Out.WriteLine(\'{"pret":true}\'); [Console]::Out.Flush()',
          'while ($null -ne ($l = [Console]::In.ReadLine())) {',
          `  if ($l.Trim() -eq 'list') { [Console]::Out.WriteLine('${reponse}'); [Console]::Out.Flush() }`,
          '}'
        ].join('\n'),
        'utf8'
      )
      return { racine, compteur }
    }
    const fiches = (reg: string): void => {
      for (const id of ['vivant', 'mort'])
        writeFileSync(join(reg, `${id}.json`), JSON.stringify({ id, conversationId: 'conv-1' }))
      writeFileSync(join(reg, 'historique.jsonl'), '{"id":"mort"}\n')
    }

    it('trois tours de liste = UN seul PowerShell, et la fiche du bureau fermé est purgée', async () => {
      const { racine, compteur } = fauxCapteur('{"bureaux":["vivant","sans-fiche"]}')
      const reg = mkdtempSync(join(tmpdir(), 'tv-liste-reg-'))
      fiches(reg)
      const c = new CapteurHdesk(racine, reg)
      try {
        for (let i = 0; i < 3; i++)
          expect(await c.listeVivants()).toEqual({ ok: true, vivants: ['vivant', 'sans-fiche'] })
        expect(readFileSync(compteur, 'utf8').trim().split(/\r?\n/)).toEqual(['demarrage'])
        expect(existsSync(join(reg, 'mort.json'))).toBe(false)
        expect(existsSync(join(reg, 'vivant.json'))).toBe(true)
        // L'historique des lancements n'est pas une fiche : la purge n'y touche pas.
        expect(existsSync(join(reg, 'historique.jsonl'))).toBe(true)
      } finally {
        c.detruire()
        rmSync(racine, { recursive: true, force: true })
        rmSync(reg, { recursive: true, force: true })
      }
    }, 30000)

    it('liste en erreur : une ERREUR, jamais une liste vide, et rien n’est purgé', async () => {
      const { racine } = fauxCapteur('{"erreur":"EnumDesktops a echoue"}')
      const reg = mkdtempSync(join(tmpdir(), 'tv-liste-reg-'))
      fiches(reg)
      const c = new CapteurHdesk(racine, reg)
      try {
        expect(await c.listeVivants()).toEqual({ ok: false, message: 'EnumDesktops a echoue' })
        expect(existsSync(join(reg, 'mort.json'))).toBe(true)
        expect(existsSync(join(reg, 'vivant.json'))).toBe(true)
      } finally {
        c.detruire()
        rmSync(racine, { recursive: true, force: true })
        rmSync(reg, { recursive: true, force: true })
      }
    }, 30000)

    it('processus de capture mort : une erreur nommée, rien n’est purgé', async () => {
      const racine = mkdtempSync(join(tmpdir(), 'tv-liste-mort-'))
      mkdirSync(join(racine, 'scripts'))
      writeFileSync(join(racine, 'scripts', 'hdesk-tv.ps1'), 'exit 1\n')
      const reg = mkdtempSync(join(tmpdir(), 'tv-liste-reg-'))
      fiches(reg)
      const c = new CapteurHdesk(racine, reg)
      try {
        const r = await c.listeVivants()
        expect(r.ok).toBe(false)
        expect(existsSync(join(reg, 'mort.json'))).toBe(true)
      } finally {
        c.detruire()
        rmSync(racine, { recursive: true, force: true })
        rmSync(reg, { recursive: true, force: true })
      }
    }, 30000)
  }
)

/**
 * 2026-10-22 : boucle de lancements PowerShell pendant le disque lent du 21/10. `spawn`
 * fige le fil principal ~20 s ; le minuteur d'inactivité (8 s) était armé AVANT le lancement, donc
 * expiré à son retour : le processus était tué avant de répondre, la TV réessayait 500 ms plus tard.
 * 6 lancements = 120,2 s figées sur 148,3 s de gels (gels.jsonl, `spawn powershell.exe`).
 * Faux processus : même protocole que scripts/hdesk-tv.ps1, réponses APRÈS une vraie E/S (minuteur).
 * fix-ok: entrées qui font échouer si le correctif est faux — minuteur armé avant le lancement (rouge : « Processus de capture arrete. »), garde sans fiche retirée (rouge : 1 lancement au lieu de 0) ; réinjectées le 2026-10-22.
 */
describe('processus de capture — lancement lent et fil sans bureau (conv-1077)', () => {
  const fauxLanceur = (
    /** Les bureaux vivants que rend `list`, ou l'erreur qu'il rend à la place. */
    bureaux: string[] | { erreur: string },
    bloqueMs = 0,
    demarrageMs = 5
  ): { lancer: LanceurCapture; lancements: number[]; tues: number[] } => {
    const lancements: number[] = []
    const tues: number[] = []
    const lancer: LanceurCapture = () => {
      // `spawn` synchrone qui fige le fil principal : aucun minuteur ne peut tourner pendant ce temps.
      const debut = Date.now()
      while (Date.now() - debut < bloqueMs) {
        // attente active voulue
      }
      // Comme hdesk-tv.ps1 : la demande attend dans le tube que le script soit prêt (`pret`).
      const pretA = Date.now() + demarrageMs
      const n = lancements.push(Date.now())
      const stdout = new PassThrough()
      const stdin = new PassThrough()
      const proc = Object.assign(new EventEmitter(), {
        stdout,
        stdin,
        killed: false,
        kill(): boolean {
          proc.killed = true
          tues.push(n)
          proc.emit('exit', null)
          return true
        }
      })
      stdin.setEncoding('utf8')
      stdin.on('data', (ligne: string) => {
        if (ligne.trim() === 'list')
          setTimeout(
            () =>
              stdout.write(`${JSON.stringify(Array.isArray(bureaux) ? { bureaux } : bureaux)}\n`),
            Math.max(0, pretA - Date.now()) + 10
          )
      })
      setTimeout(() => stdout.write('{"pret":true}\n'), demarrageMs)
      return proc as unknown as ChildProcessWithoutNullStreams
    }
    return { lancer, lancements, tues }
  }

  it('lancement plus lent que le délai d’inactivité : le processus survit à sa première demande', async () => {
    // ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST si le minuteur est armé avant le lancement :
    // un lancement qui fige 300 ms pour un délai d'inactivité de 100 ms.
    const f = fauxLanceur(['a'], 300)
    const reg = mkdtempSync(join(tmpdir(), 'tv-lent-reg-'))
    const c = new CapteurHdesk(tmpdir(), reg, { lancer: f.lancer, inactiviteMs: 100 })
    try {
      expect(await c.listeVivants()).toEqual({ ok: true, vivants: ['a'] })
      expect(f.lancements).toHaveLength(1)
      // Jumeau : l'inactivité arrête toujours le processus, une fois la demande servie.
      expect(f.tues).toHaveLength(0)
      await attendreQue(() => f.tues.length > 0)
      expect(f.tues).toHaveLength(1)
    } finally {
      c.detruire()
      rmSync(reg, { recursive: true, force: true })
    }
  })

  /*
   * 2026-11-13 : le même cercle, une marche plus loin. `spawn powershell.exe` a encore figé l'app
   * jusqu'à 20 s, 17 fois dans la journée (gels.jsonl : 11 entre 10:23 et 10:29 UTC, 6 entre 16:20 et
   * 16:23). Chaque lancement repartait 8,5 à 8,8 s après la fin du précédent : les 8 s du minuteur
   * d'inactivité, plus le délai de la nouvelle demande (0,5 s après un autre gel qui le retenait).
   * Une fois lancé, le script mettait plus de 8 s à se dire prêt (0,5 s en temps normal). Le minuteur
   * le tuait alors que sa première demande attendait encore sa réponse.
   * fix-ok: entrée qui fait échouer si le correctif est faux — script prêt 300 ms après son lancement pour 100 ms d'inactivité (rouge mesuré avant correction : « expected { ok: false, …(1) } »).
   */
  it('démarrage plus lent que le délai d’inactivité : la demande en attente n’est pas tuée', async () => {
    // ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST si le minuteur court pendant une demande : un script qui
    // se dit prêt 300 ms après son lancement, pour 100 ms d'inactivité.
    const f = fauxLanceur(['a'], 0, 300)
    const reg = mkdtempSync(join(tmpdir(), 'tv-demarrage-reg-'))
    const c = new CapteurHdesk(tmpdir(), reg, { lancer: f.lancer, inactiviteMs: 100 })
    try {
      expect(await c.listeVivants()).toEqual({ ok: true, vivants: ['a'] })
      expect(f.tues).toHaveLength(0)
      // La demande suivante reprend le MÊME processus : pas de nouveau lancement qui figerait l'app.
      expect(await c.listeVivants()).toEqual({ ok: true, vivants: ['a'] })
      expect(f.lancements).toHaveLength(1)
      // Jumeau : sans demande en attente, l'inactivité arrête toujours le processus.
      await attendreQue(() => f.tues.length > 0)
      expect(f.tues).toHaveLength(1)
    } finally {
      c.detruire()
      rmSync(reg, { recursive: true, force: true })
    }
  })

  it('aucune fiche pour ce fil : aucun lancement de PowerShell, liste vide', async () => {
    const f = fauxLanceur(['autre'])
    const reg = mkdtempSync(join(tmpdir(), 'tv-sansfiche-reg-'))
    writeFileSync(
      join(reg, 'autre.json'),
      JSON.stringify({ id: 'autre', conversationId: 'conv-x' })
    )
    const c = new CapteurHdesk(tmpdir(), reg, { lancer: f.lancer })
    try {
      expect(await c.bureaux('conv-1')).toEqual([])
      expect(await c.bureaux(undefined)).toEqual([])
      expect(f.lancements).toHaveLength(0)
    } finally {
      c.detruire()
      rmSync(reg, { recursive: true, force: true })
    }
  })

  it('jumeau : une fiche pour ce fil → UN lancement, et son bureau vivant est rendu', async () => {
    const f = fauxLanceur(['vivant'])
    const reg = mkdtempSync(join(tmpdir(), 'tv-fiche-reg-'))
    writeFileSync(
      join(reg, 'vivant.json'),
      JSON.stringify({ id: 'vivant', travail: 'preuve', conversationId: 'conv-1' })
    )
    const c = new CapteurHdesk(tmpdir(), reg, { lancer: f.lancer })
    try {
      expect(await c.bureaux('conv-1')).toEqual([
        { id: 'vivant', travail: 'preuve', conversationId: 'conv-1' }
      ])
      expect(f.lancements).toHaveLength(1)
    } finally {
      c.detruire()
      rmSync(reg, { recursive: true, force: true })
    }
  })

  /*
   * 2026-11-21 : le guet du fil retire 1 au chiffre rouge pour chaque bureau absent de la liste.
   * Une liste en erreur rendue vide les aurait tous « fermés » d'un coup.
   */
  it('liste en erreur : la lecture échoue, elle ne rend pas « aucun bureau », la fiche reste', async () => {
    const f = fauxLanceur({ erreur: 'capture indisponible' })
    const reg = mkdtempSync(join(tmpdir(), 'tv-erreur-reg-'))
    writeFileSync(
      join(reg, 'vivant.json'),
      JSON.stringify({ id: 'vivant', travail: 'preuve', conversationId: 'conv-1' })
    )
    const c = new CapteurHdesk(tmpdir(), reg, { lancer: f.lancer })
    try {
      await expect(c.bureaux('conv-1')).rejects.toThrow('capture indisponible')
      expect(lireRegistre(reg).map((e) => e.id)).toEqual(['vivant'])
    } finally {
      c.detruire()
      rmSync(reg, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.platform !== 'win32')(
  'petite TV — repli quand le processus de capture meurt',
  () => {
    it('le processus ouvert plante : l’image vient de hdesk-observe.ps1', async () => {
      const racine = mkdtempSync(join(tmpdir(), 'tv-repli-'))
      const scripts = join(racine, 'scripts')
      execFileSync('cmd', ['/c', 'mkdir', scripts])
      // Processus ouvert qui meurt aussitôt, sans jamais répondre.
      writeFileSync(join(scripts, 'hdesk-tv.ps1'), 'exit 1\n')
      // Script de repli : écrit l’image demandée et rend le JSON réel de hdesk-observe.ps1.
      writeFileSync(
        join(scripts, 'hdesk-observe.ps1'),
        'param([string]$InstanceId, [string]$Output)\n' +
          "[IO.File]::WriteAllText($Output, 'png-repli')\n" +
          '@{ instanceId = $InstanceId; width = 640; height = 480; uni = $false } | ConvertTo-Json -Compress\n'
      )
      const capteur = new CapteurHdesk(racine, mkdtempSync(join(tmpdir(), 'tv-repli-reg-')))
      try {
        const img = await capteur.image('repli1')
        expect(img).toMatchObject({ statut: 'ok', id: 'repli1', width: 640, height: 480 })
        if (img.statut === 'ok')
          expect(Buffer.from(img.dataUrl.split(',')[1], 'base64').toString()).toBe('png-repli')
      } finally {
        capteur.detruire()
      }
    }, 30000)
  }
)

describe('petite TV — disque propre', () => {
  it('purge les dossiers de capture laissés par une app tuée, et seulement eux', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'tv-purge-'))
    mkdtempSync(join(racine, 'autowin-hdesk-tv-'))
    const garde = mkdtempSync(join(racine, 'autowin-hdesk-tv-'))
    writeFileSync(join(racine, 'autre.txt'), 'x')
    // Le dossier du capteur qui démarre reste : la purge tourne pendant qu'il travaille.
    expect(await purgerDossiersOrphelins(racine, garde)).toBe(1)
    expect(await purgerDossiersOrphelins(racine)).toBe(1)
    expect(execFileSync('cmd', ['/c', 'dir', '/b', racine]).toString().trim()).toBe('autre.txt')
    rmSync(racine, { recursive: true, force: true })
  })
})

describe('fusionnerBureaux — application morte', () => {
  it('écarte un bureau dont le processus inscrit est mort, garde celui qui vit ou sans pid', () => {
    const registre = [
      { id: 'mort', travail: 'A', conversationId: 'c', pid: 11 },
      { id: 'vif', travail: 'B', conversationId: 'c', pid: 22 },
      { id: 'sanspid', travail: 'C', conversationId: 'c' }
    ]
    const ids = fusionnerBureaux(
      ['mort', 'vif', 'sanspid'],
      registre,
      'c',
      (pid) => pid === 22
    ).map((b) => b.id)
    expect(ids.sort()).toEqual(['sanspid', 'vif'])
  })

  it('processusVivant : vrai pour ce processus, faux pour un pid inexistant', () => {
    expect(processusVivant(process.pid)).toBe(true)
    expect(processusVivant(2 ** 30)).toBe(false)
  })
})

/**
 * NUMÉRO DE PROCESSUS REPRIS : Windows réattribue les numéros de
 * processus. Un numéro vivant ne prouvait pas que l'application du bureau vivait encore : la TV
 * restait « en direct » sur un bureau vide dès qu'un autre programme héritait du numéro.
 */
describe('fusionnerBureaux — numéro de processus repris par un autre programme', () => {
  const lanceLe = '2026-11-05T09:00:00.0000000+01:00'
  // Empreinte Windows de la sonde partagée : « ticks .NET UTC du démarrage | chemin ».
  const ne = (iso: string, exe = 'C:\\Windows\\notepad.exe'): string =>
    `${BigInt(Date.parse(iso)) * 10_000n + 621_355_968_000_000_000n}|${exe}`

  it('écarte le numéro né APRÈS l’inscription du bureau, garde le reste', () => {
    const empreintes = new Map<number, string | null | undefined>([
      [11, ne('2026-11-05T09:30:00+01:00', 'C:\\Autre\\autre.exe')],
      [22, ne('2026-11-05T08:59:58+01:00')],
      [33, null],
      [44, undefined],
      [55, '4242|/usr/bin/x'],
      [66, ne('2026-11-05T09:00:04+01:00')]
    ])
    const sonde = (pid: number): string | null | undefined => empreintes.get(pid)
    const fiche = (id: string, pid: number, avecDate = true): EntreeRegistre => ({
      id,
      conversationId: 'c',
      pid,
      ...(avecDate ? { lanceLe } : {})
    })
    expect(applicationDuBureauVivante(fiche('repris', 11), sonde)).toBe(false)
    expect(applicationDuBureauVivante(fiche('vif', 22), sonde)).toBe(true)
    // Empreinte pas encore lue : on garde, le passage suivant (5 s) tranche.
    expect(applicationDuBureauVivante(fiche('nonlu', 33), sonde)).toBe(true)
    expect(applicationDuBureauVivante(fiche('mort', 44), sonde)).toBe(false)
    // Empreinte qui n'est pas une date Windows (Linux : tops d'horloge) : illisible, on garde.
    expect(applicationDuBureauVivante(fiche('linux', 55), sonde)).toBe(true)
    // Même marge de 5 s que hdesk-lancer.ps1 / hdesk-fermer.ps1.
    expect(applicationDuBureauVivante(fiche('marge', 66), sonde)).toBe(true)
    // Fiche ancienne sans date : seule la mort se prouve.
    expect(applicationDuBureauVivante(fiche('sansdate', 11, false), sonde)).toBe(true)
    expect(applicationDuBureauVivante({ id: 'sanspid', conversationId: 'c' }, sonde)).toBe(true)
  })

  it.runIf(process.platform === 'win32')(
    'par défaut, la vraie sonde écarte un numéro vivant né après l’inscription',
    async () => {
      // Ce processus de test est né APRÈS 2020 : une fiche inscrite en 2020 sur son numéro décrit
      // donc un autre programme, mort depuis. La fiche inscrite maintenant, elle, reste.
      const registre: EntreeRegistre[] = [
        { id: 'ancien', conversationId: 'c', pid: process.pid, lanceLe: '2020-01-01T00:00:00Z' },
        { id: 'recent', conversationId: 'c', pid: process.pid, lanceLe: new Date().toISOString() }
      ]
      // La sonde ne bloque jamais : la 1re lecture part en fond, une lecture suivante tranche.
      await vi.waitFor(
        () =>
          expect(fusionnerBureaux(['ancien', 'recent'], registre, 'c').map((b) => b.id)).toEqual([
            'recent'
          ]),
        { timeout: 15_000, interval: 200 }
      )
    },
    20_000
  )
})

import {
  argumentsAct,
  argumentsElement,
  agirHdesk,
  refusAct,
  texteDuGeste,
  TOUCHES_TV
} from './hdesk-tv'
describe('TV interactive — geste vers hdesk-act', () => {
  it('construit l’appel de hdesk-act.ps1 avec clic arrondi, texte et Entrée', () => {
    const a = argumentsAct('R', { id: 'run-1', x: 10.6, y: 4.2, texte: 'abc', entree: true })
    expect(a.slice(5)).toEqual([
      '-InstanceId',
      'run-1',
      '-X',
      '11',
      '-Y',
      '4',
      '-TexteEntree',
      '-Entree'
    ])
    expect(a[4]).toBe(join('R', 'scripts', 'hdesk-act.ps1'))
  })
  // La ligne de commande d'un processus se lit depuis tout le poste (Gestionnaire des tâches, WMI) :
  // un code de connexion tapé y passait en clair. Il part désormais sur l'entrée standard.
  it('le texte tapé ne passe JAMAIS dans la ligne de commande : il part sur l’entrée standard', () => {
    const g = { id: 'run-1', x: 1, y: 2, texte: 'CODE-SECRET-42' }
    expect(argumentsAct('R', g).join(' ')).not.toContain('CODE-SECRET-42')
    expect(texteDuGeste(g)).toBe('CODE-SECRET-42')
    expect(texteDuGeste({ id: 'run-1', x: 1, y: 2 })).toBeUndefined()
    expect(argumentsAct('R', { id: 'run-1', x: 1, y: 2 })).not.toContain('-TexteEntree')
  })
  it('refuse un identifiant hors ^[a-zA-Z0-9_-]+$ sans rien lancer', async () => {
    expect(() => argumentsAct('R', { id: 'a b;calc', x: 1, y: 1 })).toThrow(/invalide/)
    // Refusé avant le script : rien n'est parti, le refaire ne double rien.
    expect(await agirHdesk('R', { id: '../x', x: 1, y: 1 })).toEqual({
      ok: false,
      message: 'Identifiant de bureau invalide.',
      arrive: 'non',
      refaisable: true
    })
  })
  it('refuse des coordonnées non finies ou négatives', () => {
    expect(() => argumentsAct('R', { id: 'a', x: NaN, y: 1 })).toThrow()
    expect(() => argumentsAct('R', { id: 'a', x: -1, y: 1 })).toThrow()
    expect(() => argumentsAct('R', { id: 'a', x: 1 })).toThrow(/Coordonnées invalides/)
  })
  // « Appuie, puis tape sans recliquer » ne donne pas de point : la frappe part vers le focus clavier
  // (scripts/hdesk-act.cs). Un clic ou la molette sans point restent refusés.
  it('sans x/y : frappe sans clic acceptée, sans -X/-Y ; clic ou molette refusés', () => {
    const a = argumentsAct('R', { id: 'a', sansClic: true, touche: 'Entree' })
    expect(a.slice(5)).toEqual(['-InstanceId', 'a', '-Touche', 'Entree', '-SansClic'])
    expect(() => argumentsAct('R', { id: 'a', touche: 'Entree' })).toThrow(/focus clavier/)
    expect(() => argumentsAct('R', { id: 'a', sansClic: true, molette: 2 })).toThrow(
      /focus clavier/
    )
  })
  // Hdesk-act.cs range x et y sur 16 bits (lParam) — x = 70000 cliquait AILLEURS, sans erreur.
  it('refuse des coordonnées énormes (> 32767) ; jumeau accepté à 32767', () => {
    expect(() => argumentsAct('R', { id: 'a', x: 70000, y: 1 })).toThrow(/hors bornes/)
    expect(() => argumentsAct('R', { id: 'a', x: 1, y: 32768 })).toThrow(/hors bornes/)
    expect(argumentsAct('R', { id: 'a', x: 32767, y: 32767 })).toContain('32767')
  })
  it('refuse une frappe énorme (> 1000 caractères) ; jumeau accepté à 1000', () => {
    expect(() => argumentsAct('R', { id: 'a', x: 1, y: 1, texte: 'x'.repeat(1001) })).toThrow(
      /trop long/
    )
    expect(argumentsAct('R', { id: 'a', x: 1, y: 1, texte: 'x'.repeat(1000) })).toContain(
      '-TexteEntree'
    )
  })
  it('un registre donné (tests) part en -Registre ; sans lui, rien n’est ajouté', () => {
    expect(argumentsAct('R', { id: 'a', x: 1, y: 1 }, 'C:\\reg').slice(-2)).toEqual([
      '-Registre',
      'C:\\reg'
    ])
    expect(argumentsAct('R', { id: 'a', x: 1, y: 1 })).not.toContain('-Registre')
  })
})

/**
 * scout n°5 : chaque geste — de la TV, de la vue ou d'un agent — est noté dans
 * `<registre>/<id>.gestes.jsonl`, réussi ou refusé, SANS le texte tapé (seulement son nombre de
 * caractères). La carte du bureau montre les derniers. Vrai hdesk-act.ps1, registre temporaire.
 */
describe.skipIf(process.platform !== 'win32')('journal des gestes — vrai hdesk-act.ps1', () => {
  const lignes = (reg: string, id: string): Array<Record<string, unknown>> =>
    readFileSync(join(reg, `${id}.gestes.jsonl`), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l) as Record<string, unknown>)

  it('geste refusé (aucun bureau) : noté ok=false, avec le nombre de caractères, jamais le texte', async () => {
    const reg = mkdtempSync(join(tmpdir(), 'hdesk-gestes-'))
    const id = `kzgeste${process.pid}`
    try {
      const r = await agirHdesk(
        process.cwd(),
        { id, x: 10, y: 20, texte: 'secret123', entree: true },
        reg
      )
      expect(r.ok).toBe(false)
      // Ligne JSON du vrai script sur stdout : le bureau n'existe pas, rien n'est parti.
      expect(r).toMatchObject({ arrive: 'non', refaisable: true })
      const brut = readFileSync(join(reg, `${id}.gestes.jsonl`), 'utf8')
      expect(brut).not.toContain('secret123')
      expect(lignes(reg, id)).toEqual([
        expect.objectContaining({
          ok: false,
          x: 10,
          y: 20,
          clic: true,
          caracteres: 9,
          entree: true,
          erreur: expect.any(String)
        })
      ])
      expect(typeof lignes(reg, id)[0].quand).toBe('string')
    } finally {
      rmSync(reg, { recursive: true, force: true })
    }
  }, 30000)

  it('geste réussi sur une vraie fenêtre : noté ok=true avec la cible', async () => {
    const reg = mkdtempSync(join(tmpdir(), 'hdesk-gestes-ok-'))
    const fixtures = mkdtempSync(join(tmpdir(), 'hdesk-gestes-app-'))
    const id = `kzgesteok${process.pid}`
    const ps = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    )
    const fenetre = join(fixtures, 'fenetre.ps1')
    writeFileSync(
      fenetre,
      "Add-Type -AssemblyName System.Windows.Forms\n$f = New-Object System.Windows.Forms.Form; $f.Text = 'gestes'; $f.StartPosition = 'Manual'; $f.Location = New-Object System.Drawing.Point(0, 0); $f.Size = New-Object System.Drawing.Size(400, 300)\n[void]$f.ShowDialog()\n"
    )
    const script = (nom: string, args: string[]): string =>
      execFileSync(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join('scripts', nom), ...args],
        { encoding: 'utf8' }
      )
    try {
      script('hdesk-lancer.ps1', [
        '-Id',
        id,
        '-Executable',
        ps,
        '-Arguments',
        `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${fenetre}"`,
        '-Travail',
        'test journal',
        '-Conversation',
        'conv-344',
        '-Registre',
        reg,
        '-SurvieSecondes',
        '1'
      ])
      const r = await agirHdesk(process.cwd(), { id, x: 120, y: 150 }, reg)
      expect(r.ok, JSON.stringify(r)).toBe(true)
      expect(lignes(reg, id).at(-1)).toMatchObject({ ok: true, x: 120, y: 150, clic: true })
    } finally {
      try {
        script('hdesk-fermer.ps1', [
          '-Id',
          id,
          '-Conversation',
          'conv-344',
          '-Registre',
          reg,
          '-DelaiDouxSecondes',
          '1'
        ])
      } catch {
        /* le filet ne doit pas masquer l'échec du test */
      }
      rmSync(reg, { recursive: true, force: true })
      rmSync(fixtures, { recursive: true, force: true })
    }
  }, 90000)

  it('journal borné aux 200 dernières lignes', async () => {
    const reg = mkdtempSync(join(tmpdir(), 'hdesk-gestes-'))
    const id = `kzgesteb${process.pid}`
    writeFileSync(
      join(reg, `${id}.gestes.jsonl`),
      Array.from({ length: 205 }, (_, i) => JSON.stringify({ n: i })).join('\n') + '\n'
    )
    try {
      await agirHdesk(process.cwd(), { id, x: 1, y: 2, touche: 'Tab', sansClic: true }, reg)
      const l = lignes(reg, id)
      expect(l).toHaveLength(200)
      expect(l.at(-1)).toMatchObject({ touche: 'Tab', clic: false, x: 1, y: 2 })
      expect(l[0]).toEqual({ n: 6 })
    } finally {
      rmSync(reg, { recursive: true, force: true })
    }
  }, 30000)
})

describe('bureau caché fermé — le journal des gestes part avec lui', () => {
  it('efface <id>.gestes.jsonl des bureaux fermés, fiche ou pas ; garde celui des vivants', async () => {
    const d = mkdtempSync(join(tmpdir(), 'hdesk-purge-gestes-'))
    writeFileSync(join(d, 'mort.json'), JSON.stringify({ id: 'mort' }))
    for (const id of ['mort', 'vivant', 'ui-capture-1'])
      writeFileSync(join(d, `${id}.gestes.jsonl`), '{"ok":true}\n')
    await purgerBureauxFermes(d, ['vivant'], lireRegistre(d))
    expect(existsSync(join(d, 'mort.gestes.jsonl'))).toBe(false)
    expect(existsSync(join(d, 'ui-capture-1.gestes.jsonl'))).toBe(false)
    expect(existsSync(join(d, 'vivant.gestes.jsonl'))).toBe(true)
    rmSync(d, { recursive: true, force: true })
  })
  // Les lectures gardées (repères de scripts/hdesk-arbre.cs) portent les noms des éléments lus.
  it('efface aussi <id>.lectures.txt des bureaux fermés ; garde celui des vivants', async () => {
    const d = mkdtempSync(join(tmpdir(), 'hdesk-purge-lectures-'))
    for (const id of ['mort', 'vivant']) writeFileSync(join(d, `${id}.lectures.txt`), 'L\tabc\t1\n')
    await purgerBureauxFermes(d, ['vivant'], lireRegistre(d))
    expect(existsSync(join(d, 'mort.lectures.txt'))).toBe(false)
    expect(existsSync(join(d, 'vivant.lectures.txt'))).toBe(true)
    rmSync(d, { recursive: true, force: true })
  })
})

describe('refus de hdesk-act — code en tête', () => {
  it('sépare le code « [PERIME] » du message', () => {
    expect(refusAct('[PERIME] L’élément a changé.\nReessai : relis l’arbre.')).toEqual({
      ok: false,
      code: 'PERIME',
      message: 'L’élément a changé.\nReessai : relis l’arbre.'
    })
  })
  it('un refus sans code reste un message, sans code inventé', () => {
    expect(refusAct('Bureau introuvable.')).toEqual({ ok: false, message: 'Bureau introuvable.' })
  })
  // Le refus dit aussi, par sa ligne JSON de stdout, si le geste est parti et s'il peut être refait.
  it('lit `arrive` et `refaisable` de la ligne JSON de stdout ; valeurs inconnues ignorées', () => {
    expect(
      refusAct(
        '[REFUSE] Appui par l’accessibilite refuse.',
        '{"instanceId":"a","arrive":"incertain","refaisable":false}\n'
      )
    ).toEqual({
      ok: false,
      code: 'REFUSE',
      message: 'Appui par l’accessibilite refuse.',
      arrive: 'incertain',
      refaisable: false
    })
    expect(refusAct('x', '{"arrive":"peut-etre","refaisable":"oui"}')).toEqual({
      ok: false,
      message: 'x'
    })
    expect(refusAct('x', 'pas de json')).toEqual({ ok: false, message: 'x' })
  })
})

describe('remplir un champ — valeur sur l’entrée standard', () => {
  it('-Remplir -TexteEntree, la valeur jamais dans la ligne de commande ; vide = vider', () => {
    const g = { id: 'b1', element: '@k3f9a2:e4', valeur: 'mot-a-garder' }
    const a = argumentsElement('R', g)
    expect(a).toEqual(expect.arrayContaining(['-Element:@k3f9a2:e4', '-Remplir', '-TexteEntree']))
    expect(a.join(' ')).not.toContain('mot-a-garder')
    expect(texteDuGeste(g)).toBe('mot-a-garder')
    expect(texteDuGeste({ id: 'b1', element: 'x', valeur: '' })).toBe('')
    expect(argumentsElement('R', { id: 'b1', element: 'x', valeur: '' })).toContain('-Remplir')
  })
  it('sans valeur : un appui, ni -Remplir ni entrée standard', () => {
    const a = argumentsElement('R', { id: 'b1', element: 'OK' })
    expect(a).not.toContain('-Remplir')
    expect(a).not.toContain('-TexteEntree')
    expect(texteDuGeste({ id: 'b1', element: 'OK' })).toBeUndefined()
  })
  it('valeur trop longue (> 5000) refusée ; jumeau accepté à 5000', () => {
    expect(() =>
      argumentsElement('R', { id: 'b1', element: 'x', valeur: 'v'.repeat(5001) })
    ).toThrow(/5000/)
    expect(argumentsElement('R', { id: 'b1', element: 'x', valeur: 'v'.repeat(5000) })).toContain(
      '-Remplir'
    )
  })
})

import { resultatAct } from './hdesk-tv'
describe('TV interactive — retour de hdesk-act', () => {
  it('rend le JSON de hdesk-act (cible, messages) au lieu d’un simple ok', () => {
    const out = 'bruit\n{"instanceId":"a","x":1,"y":2,"cible":"RICHEDIT50W","messages":3}\n'
    expect(resultatAct(out)).toEqual({
      ok: true,
      action: { instanceId: 'a', x: 1, y: 2, cible: 'RICHEDIT50W', messages: 3 }
    })
  })
  it('reste ok sans JSON lisible', () => {
    expect(resultatAct('rien')).toEqual({ ok: true })
  })
  it('garde `arrive` et `refaisable` du geste réussi', () => {
    const out = '{"instanceId":"a","x":1,"y":2,"messages":2,"arrive":"oui","refaisable":false}'
    expect(resultatAct(out)).toMatchObject({
      ok: true,
      action: { arrive: 'oui', refaisable: false }
    })
  })
})

import {
  argumentsBascule,
  argumentsLancementBascule,
  basculerHdesk,
  dependancesBascule,
  type DependancesBascule
} from './hdesk-tv'
describe('bascule de l’écran réel vers un bureau caché', () => {
  /** Faux système : la sortie de lancer-detache.ps1, puis la suite des lectures du fichier d'état. */
  const fauxSysteme = (
    sortie: string,
    lectures: Array<string | null>,
    code: number | null = 0
  ): DependancesBascule & { lances: string[][]; horloge: number } => {
    const f = {
      lances: [] as string[][],
      horloge: 0,
      executer: async (args: string[]) => {
        f.lances.push(args)
        return { code, sortie }
      },
      lire: () => (lectures.length > 1 ? lectures.shift()! : (lectures[0] ?? null)),
      supprimer: () => undefined,
      attendre: async (ms: number) => {
        f.horloge += ms
      },
      maintenant: () => f.horloge,
      fichierStatut: (id: string) => join('T', `statut-${id}.json`)
    }
    return f
  }
  const lance = '{"pid":4242,"horsJob":true,"commande":"x"}'
  const decoder = (args: string[]): string =>
    Buffer.from(args.at(-1)!, 'base64').toString('utf16le')

  it('appelle hdesk-basculer.ps1 avec l’id et une minuterie de retour bornée', () => {
    const a = argumentsBascule('R', 'run-1')
    expect(a[4]).toBe(join('R', 'scripts', 'hdesk-basculer.ps1'))
    expect(a.slice(5)).toEqual(['-InstanceId', 'run-1', '-MaxSecondes', '120'])
    expect(argumentsBascule('R', 'a', 99999).at(-1)).toBe('600')
    expect(argumentsBascule('R', 'a', 1).at(-1)).toBe('5')
  })
  it('refuse un identifiant invalide sans rien lancer', async () => {
    const f = fauxSysteme(lance, [])
    expect(await basculerHdesk('R', 'x;calc', f)).toEqual({
      ok: false,
      message: 'Identifiant de bureau invalide.'
    })
    expect(f.lances).toEqual([])
  })
  it('passe par lancer-detache.ps1 (WMI), jamais par un PowerShell détaché qui ne s’exécute pas', () => {
    const a = argumentsLancementBascule('D:\\Racine', 'run-1', "C:\\Temp dir\\o'k.json")
    expect(a.slice(0, 4)).toEqual(['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'])
    const ps = decoder(a)
    expect(ps).toContain(`& '${join('D:\\Racine', 'scripts', 'lancer-detache.ps1')}'`)
    expect(ps).toContain(
      `-File ${join('D:\\Racine', 'scripts', 'hdesk-basculer.ps1')} -InstanceId run-1`
    )
    // Le chemin d'état à espace est entre guillemets, l'apostrophe doublée pour la chaîne PowerShell.
    expect(ps).toContain(`-Statut "C:\\Temp dir\\o''k.json"`)
    expect(ps).toContain(`-Dossier 'D:\\Racine'`)
  })
  it('rend ok seulement quand le script annonce que l’écran a basculé', async () => {
    const f = fauxSysteme(lance, [null, null, '{"etat":"bascule"}'])
    expect(await basculerHdesk('R', 'run-1', f)).toEqual({ ok: true })
    expect(f.lances).toHaveLength(1)
  })
  it('remonte le message d’erreur écrit par le script', async () => {
    const f = fauxSysteme(lance, [
      null,
      '\uFEFF{"etat":"erreur","message":"Bureau cache introuvable : AutowinTest_run-1 (Win32 2)."}'
    ])
    expect(await basculerHdesk('R', 'run-1', f)).toEqual({
      ok: false,
      message: 'Bureau cache introuvable : AutowinTest_run-1 (Win32 2).'
    })
  })
  it('dit que le lancement a échoué quand lancer-detache.ps1 ne rend aucun processus', async () => {
    const f = fauxSysteme('{"erreur":"Win32_Process.Create a rendu 9","commande":"x"}', [], 1)
    const r = await basculerHdesk('R', 'run-1', f)
    expect(r).toEqual({
      ok: false,
      message: expect.stringContaining('Win32_Process.Create a rendu 9')
    })
  })
  it('ne prétend pas avoir basculé quand le script ne donne aucune nouvelle', async () => {
    const f = fauxSysteme(lance, [null])
    const r = await basculerHdesk('R', 'run-1', f, 1000)
    expect(r).toEqual({ ok: false, message: expect.stringContaining('aucune nouvelle') })
  })
  // VRAI lancement, sans toucher à l'écran : le bureau visé n'existe pas, donc le script échoue AVANT
  // de basculer. Avant la correction, le PowerShell détaché ne s'exécutait jamais et l'app rendait
  // { ok: true } : ce test prouve que le script tourne vraiment et que son erreur remonte.
  it.runIf(process.platform === 'win32')(
    'lance réellement le script et remonte son erreur (bureau inexistant, écran intact)',
    async () => {
      const racine = process.cwd()
      expect(existsSync(join(racine, 'scripts', 'hdesk-basculer.ps1'))).toBe(true)
      const dossier = mkdtempSync(join(tmpdir(), 'bascule avec espace-'))
      try {
        const id = `inexistant-${process.pid}-${Date.now()}`
        const r = await basculerHdesk(racine, id, {
          ...dependancesBascule(),
          fichierStatut: (i) => join(dossier, `statut-${i}.json`)
        })
        expect(r).toEqual({
          ok: false,
          message: expect.stringContaining(`Bureau cache introuvable : AutowinTest_${id}`)
        })
      } finally {
        rmSync(dossier, { recursive: true, force: true })
      }
    },
    60_000
  )
})

describe('TV interactive — touches et molette (conv-35)', () => {
  it('transmet une touche nommée, la molette et -SansClic', () => {
    expect(
      argumentsAct('R', { id: 'a', x: 1, y: 2, touche: 'CtrlV', sansClic: true }).slice(9)
    ).toEqual(['-Y', '2', '-Touche', 'CtrlV', '-SansClic'])
    expect(argumentsAct('R', { id: 'a', x: 1, y: 2, molette: -3 }).slice(-2)).toEqual([
      '-Molette',
      '-3'
    ])
  })
  it('refuse une touche hors liste et une molette hors bornes', () => {
    expect(() => argumentsAct('R', { id: 'a', x: 1, y: 1, touche: 'F13; calc' })).toThrow(/Touche/)
    expect(() => argumentsAct('R', { id: 'a', x: 1, y: 1, molette: 21 })).toThrow(/Molette/)
    expect(() => argumentsAct('R', { id: 'a', x: 1, y: 1, molette: 0.5 })).toThrow(/Molette/)
  })
  it('la liste des touches est alignée sur hdesk-act.cs', () => {
    const cs = readFileSync(join(process.cwd(), 'scripts', 'hdesk-act.cs'), 'utf8')
    const dansCs = [...cs.matchAll(/\{"(\w+)", new\[\]/g)].map((m) => m[1]).sort()
    expect(dansCs).toEqual([...TOUCHES_TV].sort())
  })
})

/**
 * CLIC DÉCALÉ DANS UNE IMAGE RECADRÉE (2026-10-16) : « Action refusée : Aucune fenetre en
 * (362,144) dans ce bureau. dans la view bureaux virtuels les clicks marchent mal ». La TV et la vue
 * « Bureaux cachés » montrent une capture RECADRÉE autour des fenêtres (hdesk-shot.cs, recadrer=true),
 * mais le clic partait comme si l'image commençait au coin de l'écran. Mesure : boîte de dialogue en
 * (755,465) sur AutowinTest_ui-capture-38332, image recadrée depuis (747,457) ; le point (362,144) de
 * l'image est l'écran (1109,601), hdesk-act le cherchait en (362,144) où il n'y a rien.
 */
import { pointEcran } from './hdesk-tv'
describe('TV interactive — clic dans une image recadrée', () => {
  it('ramène le point de l’image au point de l’écran du bureau caché', () => {
    expect(pointEcran({ id: 'a', x: 362, y: 144 }, { x: 747, y: 457 })).toEqual({
      id: 'a',
      x: 1109,
      y: 601
    })
  })
  it('sans recadrage connu, le point reste celui de l’image (capture plein écran)', () => {
    expect(pointEcran({ id: 'a', x: 5, y: 6, texte: 't' }, undefined)).toEqual({
      id: 'a',
      x: 5,
      y: 6,
      texte: 't'
    })
  })
  it('laisse les coordonnées invalides au refus de argumentsAct, sans les maquiller', () => {
    const g = pointEcran({ id: 'a', x: NaN, y: 1 }, { x: 10, y: 10 })
    expect(() => argumentsAct('R', g)).toThrow(/Coordonnées/)
  })
})

describe.skipIf(process.platform !== 'win32')('TV interactive — origine de la capture', () => {
  it('garde l’origine du recadrage de CHAQUE bureau et l’applique à ses gestes', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'tv-origine-'))
    mkdirSync(join(racine, 'scripts'))
    // Faux processus de capture : même protocole que scripts/hdesk-tv.ps1 (pret, puis une ligne par demande).
    writeFileSync(
      join(racine, 'scripts', 'hdesk-tv.ps1'),
      [
        '[Console]::Out.WriteLine(\'{"pret":true}\'); [Console]::Out.Flush()',
        'while ($true) {',
        '  $l = [Console]::In.ReadLine(); if ($null -eq $l) { break }',
        "  $p = $l.Trim() -split '\\s+', 3",
        '  if ($p[1] -eq \'parti\') { $s = \'{"id":"parti","erreur":"Bureau introuvable (Win32 2)."}\' }',
        '  else { [IO.File]::WriteAllText($p[2], \'png\'); $s = \'{"id":"\' + $p[1] + \'","width":443,"height":182,"uni":false,"origineX":747,"origineY":457}\' }',
        '  [Console]::Out.WriteLine($s); [Console]::Out.Flush()',
        '}'
      ].join('\n')
    )
    const capteur = new CapteurHdesk(racine, mkdtempSync(join(tmpdir(), 'tv-origine-reg-')))
    try {
      expect((await capteur.image('dialogue')).statut).toBe('ok')
      expect(capteur.versEcran({ id: 'dialogue', x: 362, y: 144 })).toMatchObject({
        x: 1109,
        y: 601
      })
      // La même origine est lue par les outils du chat (hdesk-arbre.ts).
      expect(capteur.origine('dialogue')).toEqual({ x: 747, y: 457 })
      // Un autre bureau jamais capturé : aucun décalage inventé.
      expect(capteur.versEcran({ id: 'autre', x: 362, y: 144 })).toMatchObject({ x: 362, y: 144 })
      expect(capteur.origine('autre')).toBeUndefined()
      // Bureau fermé : son origine est oubliée.
      expect((await capteur.image('parti')).statut).toBe('ferme')
      expect(capteur.versEcran({ id: 'parti', x: 1, y: 2 })).toMatchObject({ x: 1, y: 2 })
      expect(capteur.origine('parti')).toBeUndefined()
    } finally {
      capteur.detruire()
      rmSync(racine, { recursive: true, force: true })
    }
  }, 30000)
})

// Preuve réelle du scénario utilisateur : fenêtre loin du coin de l'écran, clic au CENTRE de l'image
// recadrée. Sans conversion, hdesk-act ne trouve aucune fenêtre (le message vu par l'utilisateur).
describe.skipIf(process.platform !== 'win32' || !process.env.AUTOWIN_HDESK_REEL)(
  'TV interactive — clic réel dans une image recadrée',
  () => {
    it('le centre de l’image atteint la fenêtre posée en (600,400)', async () => {
      const racine = process.cwd()
      const dossier = mkdtempSync(join(tmpdir(), 'tv-clic-reel-'))
      const formulaire = join(dossier, 'formulaire.ps1')
      writeFileSync(
        formulaire,
        'Add-Type -AssemblyName System.Windows.Forms\n' +
          '$f = New-Object System.Windows.Forms.Form\n' +
          "$f.StartPosition = 'Manual'; $f.Location = New-Object System.Drawing.Point(600, 400)\n" +
          '$f.Size = New-Object System.Drawing.Size(320, 220); $f.Text = "cible"\n' +
          '[System.Windows.Forms.Application]::Run($f)\n'
      )
      const id = `tvclic${Date.now()}`
      const reg = mkdtempSync(join(tmpdir(), 'reg-'))
      const sortie = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-File',
          'scripts/hdesk-lancer.ps1',
          '-Id',
          id,
          '-Executable',
          'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
          '-Arguments',
          `-NoProfile -ExecutionPolicy Bypass -File ${formulaire}`,
          '-AttenteSecondes',
          '30',
          '-Travail',
          'preuve clic recadre',
          '-Conversation',
          'conv-t',
          '-Registre',
          reg
        ],
        { encoding: 'utf8' }
      )
      const pid = JSON.parse(sortie.trim().split(/\r?\n/).pop() as string).pid as number
      const c = new CapteurHdesk(racine, reg)
      try {
        const img = await c.image(id)
        expect(img.statut).toBe('ok')
        if (img.statut !== 'ok') return
        expect(img.width).toBeLessThan(1000)
        const centre = {
          id,
          x: Math.round(img.width / 2),
          y: Math.round(img.height / 2),
          sansClic: true
        }
        const vise = await agirHdesk(racine, c.versEcran(centre))
        expect(vise).toMatchObject({
          ok: true,
          action: { cible: expect.stringMatching(/WindowsForms/) }
        })
        const brut = await agirHdesk(racine, centre)
        expect(brut).toMatchObject({ ok: false, message: expect.stringMatching(/Aucune fenetre/) })
        // 2026-10-31 : le refus dit OU sont les fenetres (titre + rectangle ecran),
        // sans quoi l'agent retente a l'aveugle (6 echecs sur 16 en 10 jours).
        expect(brut).toMatchObject({
          message: expect.stringMatching(
            /Fenetres visibles .*"[^"]*" \(-?\d+,-?\d+\)-\(-?\d+,-?\d+\)/
          )
        })
      } finally {
        c.detruire()
        process.kill(pid)
        rmSync(dossier, { recursive: true, force: true })
      }
    }, 90000)
  }
)
