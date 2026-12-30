import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  FICHIER_CONTROLES_DE_CONFIANCE,
  FICHIER_GARDE_NPM_GROK,
  commandeCodexGardeNpm,
  installerGardeNpmCodex,
  installerGardeNpmGrok,
  verifierControlesCodex
} from './hooks-des-cli'

/*
 * Ces cas portent sur les chiffres ÉCRITS (1.0 contre 1, 2^64 - 1 sans arrondi). Seul un moteur qui a
 * JSON.rawJSON les donne à la relecture de JSON.parse : celui de l'app (Node 24), pas celui du poste
 * (Node 20), où seule la valeur arrondie est connue.
 */
const avecChiffresDOrigine = it.skipIf(!('rawJSON' in JSON))

/*
 * Un contrôle personnel au format qu'écrit l'installeur d'un poste : même mise en forme PowerShell
 * (4 espaces, fins de ligne CRLF). Le nom est fictif : le vrai n'est connu que de la donnée du poste
 * (`controles-codex-de-confiance.json`), jamais du code. L'installation ne doit jamais le réécrire.
 */
// fix-ok: nom d'entreprise et chemin personnel recopiés du poste dans ce test ; rouge mesuré : separation-entreprise.test.ts listait ce fichier (nom, puis « chemin et identifiant personnels »).
const COMMANDE_DU_POSTE =
  'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\\Outils\\CerveauFictif\\cerveau-fictif-hook.ps1"'
const GROUPE_DU_POSTE = {
  matcher: '',
  hooks: [{ type: 'command', command: COMMANDE_DU_POSTE, timeout: 15 }]
}
const HOOKS_DU_POSTE = JSON.stringify(
  { hooks: { UserPromptSubmit: [GROUPE_DU_POSTE] } },
  null,
  4
).replace(/\n/g, '\r\n')
const SCRIPT = resolve(__dirname, '../../../scripts/garde-npm-modules.mjs')

let dossier: string
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'hooks-des-cli-'))
})
afterEach(() => {
  rmSync(dossier, { recursive: true, force: true })
})

describe('installerGardeNpmGrok', () => {
  it('pose garde-npm.json : node + le chemin absolu du script en argument, sur l’outil shell', () => {
    const hooks = join(dossier, '.grok', 'hooks')
    expect(installerGardeNpmGrok(hooks, SCRIPT)).toBe('cree')
    const ecrit = JSON.parse(readFileSync(join(hooks, FICHIER_GARDE_NPM_GROK), 'utf8'))
    const groupe = ecrit.hooks.PreToolUse[0]
    expect(groupe.matcher).toBe('Bash|run_terminal_command')
    expect(groupe.hooks).toEqual([
      { type: 'command', command: 'node', args: [SCRIPT], timeout: 10 }
    ])
  })

  it('est idempotente, et ne touche aucun autre contrôle du dossier', () => {
    const hooks = join(dossier, 'hooks')
    mkdirSync(hooks)
    const voisin = join(hooks, 'brain.json')
    writeFileSync(voisin, '{"hooks":{}}')
    const avantVoisin = statSync(voisin).mtimeMs

    installerGardeNpmGrok(hooks, SCRIPT)
    const premier = readFileSync(join(hooks, FICHIER_GARDE_NPM_GROK), 'utf8')
    const datePremier = statSync(join(hooks, FICHIER_GARDE_NPM_GROK)).mtimeMs
    expect(installerGardeNpmGrok(hooks, SCRIPT)).toBe('inchange')

    expect(readFileSync(join(hooks, FICHIER_GARDE_NPM_GROK), 'utf8')).toBe(premier)
    expect(statSync(join(hooks, FICHIER_GARDE_NPM_GROK)).mtimeMs).toBe(datePremier)
    expect(readFileSync(voisin, 'utf8')).toBe('{"hooks":{}}')
    expect(statSync(voisin).mtimeMs).toBe(avantVoisin)
    expect(readdirSync(hooks).sort()).toEqual(['brain.json', FICHIER_GARDE_NPM_GROK])
  })
})

describe('installerGardeNpmCodex', () => {
  const fichier = (): string => join(dossier, 'hooks.json')

  it('ajoute la garde après une sauvegarde horodatée, sans réécrire le contrôle du poste', () => {
    writeFileSync(fichier(), HOOKS_DU_POSTE)
    const r = installerGardeNpmCodex(fichier(), SCRIPT, '2026-11-06T20-00-00-000Z')

    expect(r.issue).toBe('ajoute')
    expect(r.sauvegarde).toBe(join(dossier, 'hooks.json.2026-11-06T20-00-00-000Z.bak'))
    expect(readFileSync(r.sauvegarde!, 'utf8')).toBe(HOOKS_DU_POSTE)
    const apres = JSON.parse(readFileSync(fichier(), 'utf8'))
    expect(apres.hooks.UserPromptSubmit).toEqual([GROUPE_DU_POSTE])
    expect(apres.hooks.PreToolUse).toEqual([
      {
        matcher: 'Bash',
        hooks: [{ type: 'command', command: `node "${SCRIPT}"`, timeout: 10, onFailure: 'block' }]
      }
    ])
  })

  it('est idempotente : un second passage n’écrit rien et ne sauvegarde rien', () => {
    writeFileSync(fichier(), HOOKS_DU_POSTE)
    installerGardeNpmCodex(fichier(), SCRIPT, 'premier')
    const apresPremier = readFileSync(fichier(), 'utf8')
    const date = statSync(fichier()).mtimeMs

    expect(installerGardeNpmCodex(fichier(), SCRIPT, 'second')).toEqual({ issue: 'inchange' })
    expect(readFileSync(fichier(), 'utf8')).toBe(apresPremier)
    expect(statSync(fichier()).mtimeMs).toBe(date)
    expect(readdirSync(dossier).sort()).toEqual(['hooks.json', 'hooks.json.premier.bak'])
  })

  it('crée le fichier quand le poste n’en a pas', () => {
    expect(installerGardeNpmCodex(fichier(), SCRIPT, 'x')).toEqual({ issue: 'cree' })
    expect(JSON.parse(readFileSync(fichier(), 'utf8')).hooks.PreToolUse[0].hooks[0].command).toBe(
      `node "${SCRIPT}"`
    )
  })

  it('refuse un fichier illisible, et le laisse tel quel', () => {
    writeFileSync(fichier(), '{ "hooks": ')
    expect(() => installerGardeNpmCodex(fichier(), SCRIPT, 'x')).toThrow()
    expect(readFileSync(fichier(), 'utf8')).toBe('{ "hooks": ')
    expect(readdirSync(dossier)).toEqual(['hooks.json'])
  })
})

describe('verifierControlesCodex', () => {
  // Le dossier du test est la racine d'un dépôt : la recherche des `.codex` de projet s'y arrête,
  // sans remonter jusqu'au vrai `~/.codex` du poste.
  beforeEach(() => {
    mkdirSync(join(dossier, '.git'))
  })
  const ecrire = (hooks: Record<string, unknown>): string => {
    const f = join(dossier, 'hooks.json')
    writeFileSync(f, JSON.stringify({ hooks }))
    return f
  }
  const garde = {
    matcher: 'Bash',
    hooks: [
      { type: 'command', command: commandeCodexGardeNpm(SCRIPT), timeout: 10, onFailure: 'block' }
    ]
  }
  const scriptEcriture = resolve(__dirname, '../../../scripts/garde-ecriture-hors-copie.mjs')
  const commandeEcriture = commandeCodexGardeNpm(scriptEcriture)
  const ecriture = {
    matcher: 'Bash|apply_patch',
    hooks: [{ type: 'command', command: commandeEcriture, onFailure: 'block' }]
  }
  const gardes = [garde, ecriture]
  /** La liste du poste, rangée hors git dans le dossier de données de l'app. */
  const confiance = (contenu: unknown): string => {
    const f = join(dossier, FICHIER_CONTROLES_DE_CONFIANCE)
    writeFileSync(f, typeof contenu === 'string' ? contenu : JSON.stringify(contenu))
    return f
  }
  const listeDuPoste = (): string =>
    confiance({ controles: [{ evenement: 'UserPromptSubmit', command: COMMANDE_DU_POSTE }] })

  it('le contrôle listé par le poste et les deux gardes : la relecture peut être levée', () => {
    const f = ecrire({ UserPromptSubmit: [GROUPE_DU_POSTE], PreToolUse: gardes })
    expect(
      verifierControlesCodex({
        fichierHooks: f,
        script: SCRIPT,
        cwd: dossier,
        controlesDeConfiance: listeDuPoste()
      })
    ).toEqual({ contourner: true })
  })

  it('la garde npm seule ne suffit que si la lecture seule est explicite', () => {
    const entree = { fichierHooks: ecrire({ PreToolUse: [garde] }), script: SCRIPT, cwd: dossier }
    expect(verifierControlesCodex(entree)).toEqual({
      contourner: false,
      avertissement: expect.stringContaining('garde d’écriture')
    })
    expect(verifierControlesCodex({ ...entree, lectureSeule: true })).toEqual({ contourner: true })
  })

  const verifierLeDelai = (valeur: string, accepte: boolean): void => {
    const fichierHooks = ecrire({ PreToolUse: gardes })
    // fix-ok: un aller-retour JSON arrondit 18446744073709551615 en 18446744073709552000.
    // Insérer les chiffres tels quels préserve aussi la différence entre 1 et 1.0.
    const brut = readFileSync(fichierHooks, 'utf8').replace('"timeout":10', '"timeout":' + valeur)
    writeFileSync(fichierHooks, brut)
    const resultat = verifierControlesCodex({ fichierHooks, script: SCRIPT, cwd: dossier })
    expect(resultat.contourner).toBe(accepte)
    if (!accepte) expect(resultat.avertissement).toContain('timeout')
  }
  const DELAIS_JUGES_PAR_LEUR_VALEUR = [
    ['-1', false],
    ['"dix"', false],
    ['true', false],
    ['1.5', false],
    ['18446744073709551616', false],
    ['0', true],
    ['10', true],
    ['null', true]
  ] as const

  it.each(DELAIS_JUGES_PAR_LEUR_VALEUR)(
    'le délai JSON %s de la garde npm est accepté par Codex : %s',
    verifierLeDelai
  )

  avecChiffresDOrigine.each([
    ['1.0', false],
    ['1e1', false],
    ['18446744073709551615', true]
  ] as const)(
    'le délai JSON %s, jugé sur ses chiffres écrits, est accepté par Codex : %s',
    verifierLeDelai
  )

  // Le node du poste (v20) n'a pas ces chiffres : un délai ordinaire y était déclaré invalide.
  it.each(DELAIS_JUGES_PAR_LEUR_VALEUR)(
    'moteur sans les chiffres d’origine : le délai JSON %s est accepté : %s',
    (valeur, accepte) => {
      const analyser = JSON.parse
      const espion = vi.spyOn(JSON, 'parse').mockImplementation((texte, relire) =>
        analyser(
          texte,
          relire &&
            function (this: unknown, cle, lue) {
              return Reflect.apply(relire, this, [cle, lue, {}])
            }
        )
      )
      try {
        verifierLeDelai(valeur, accepte)
      } finally {
        espion.mockRestore()
      }
    }
  )

  it.each([true, false])(
    'le script npm doit être présent sur le disque (lecture seule %s)',
    (lectureSeule) => {
      const entree = { fichierHooks: ecrire({ PreToolUse: gardes }), script: SCRIPT, lectureSeule }
      expect(verifierControlesCodex({ ...entree, existe: (chemin) => chemin !== SCRIPT })).toEqual({
        contourner: false,
        avertissement: expect.stringContaining(SCRIPT)
      })
      expect(verifierControlesCodex(entree)).toEqual({ contourner: true })
    }
  )

  it('en lecture seule, l’ancienne garde npm est refusée jusqu’à sa mise à jour', () => {
    const ancienne = { ...garde, hooks: [{ ...garde.hooks[0], onFailure: undefined }] }
    const fichierHooks = ecrire({ PreToolUse: [ancienne] })
    const entree = { fichierHooks, script: SCRIPT, lectureSeule: true }
    expect(verifierControlesCodex(entree)).toEqual({
      contourner: false,
      avertissement: expect.stringContaining('garde npm')
    })
    installerGardeNpmCodex(fichierHooks, SCRIPT)
    expect(verifierControlesCodex(entree)).toEqual({ contourner: true })
  })

  avecChiffresDOrigine(
    'conserve le délai maximal lors de la mise à jour et au lancement suivant',
    () => {
      const fichierHooks = join(dossier, 'hooks.json')
      const initial = JSON.stringify({
        description: 'Exemple : "timeout":20, { }',
        hooks: { PreToolUse: gardes, UserPromptSubmit: [{ ...GROUPE_DU_POSTE, matcher: null }] }
      })
        .replace(',"onFailure":"block"', '')
        .replace(/"timeout":\d+/g, '"timeout":18446744073709551615')
      writeFileSync(fichierHooks, initial)
      const resultat = installerGardeNpmCodex(fichierHooks, SCRIPT)
      expect(readFileSync(resultat.sauvegarde!, 'utf8')).toBe(initial)
      expect(
        readFileSync(fichierHooks, 'utf8').match(/"timeout": 18446744073709551615/g)
      ).toHaveLength(2)
      expect(
        verifierControlesCodex({
          fichierHooks,
          script: SCRIPT,
          controlesDeConfiance: listeDuPoste()
        })
      ).toEqual({ contourner: true })
      expect(installerGardeNpmCodex(fichierHooks, SCRIPT).issue).toBe('inchange')
    }
  )

  it('refuse une description illisible par Codex sans réécrire les octets du compte', () => {
    const fichierHooks = join(dossier, 'hooks.json')
    const entree = { fichierHooks, script: SCRIPT }
    const fin = Buffer.from('","hooks":' + JSON.stringify({ PreToolUse: gardes }) + '}')
    const debut = Buffer.from('{"description":"')
    for (const texte of [Buffer.from([0xff]), Buffer.from('\\ud800')]) {
      const invalide = Buffer.concat([debut, texte, fin])
      writeFileSync(fichierHooks, invalide)
      expect(verifierControlesCodex(entree).contourner).toBe(false)
      expect(() => installerGardeNpmCodex(fichierHooks, SCRIPT)).toThrow()
      expect(readFileSync(fichierHooks)).toEqual(invalide)
    }
    writeFileSync(fichierHooks, Buffer.concat([debut, Buffer.from('� \\ud800\\udc00'), fin]))
    expect(verifierControlesCodex(entree)).toEqual({ contourner: true })
  })

  it('un contrôle absent de la liste du poste : non, et le contrôle est nommé', () => {
    const f = ecrire({ UserPromptSubmit: [GROUPE_DU_POSTE], PreToolUse: gardes })
    for (const controlesDeConfiance of [
      undefined,
      join(dossier, 'aucune-liste.json'),
      confiance({ controles: [] })
    ]) {
      const v = verifierControlesCodex({
        fichierHooks: f,
        script: SCRIPT,
        cwd: dossier,
        controlesDeConfiance
      })
      expect(v.contourner).toBe(false)
      expect(v.avertissement).toContain(`UserPromptSubmit : ${COMMANDE_DU_POSTE}`)
    }
  })

  it('la comparaison avec la liste est exacte : voisin de chemin ou autre événement, non', () => {
    // Un motif (« tout script *-hook.ps1 », « même début de commande ») accepterait ces deux-là.
    const voisin = COMMANDE_DU_POSTE.replace('CerveauFictif', 'Ailleurs')
    const f = ecrire({
      UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'command', command: voisin }] }],
      PreToolUse: gardes
    })
    const v = verifierControlesCodex({
      fichierHooks: f,
      script: SCRIPT,
      cwd: dossier,
      controlesDeConfiance: listeDuPoste()
    })
    expect(v.contourner).toBe(false)
    expect(v.avertissement).toContain(voisin)

    const autreEvenement = ecrire({
      PreToolUse: [
        ...gardes,
        { matcher: '', hooks: [{ type: 'command', command: COMMANDE_DU_POSTE }] }
      ]
    })
    expect(
      verifierControlesCodex({
        fichierHooks: autreEvenement,
        script: SCRIPT,
        cwd: dossier,
        controlesDeConfiance: listeDuPoste()
      }).contourner
    ).toBe(false)
  })

  it('une liste du poste illisible ou mal formée : non, avec la raison', () => {
    const f = ecrire({ UserPromptSubmit: [GROUPE_DU_POSTE], PreToolUse: gardes })
    for (const contenu of [
      '{',
      { controles: 'tout' },
      { controles: [{ evenement: 'UserPromptSubmit' }] },
      { controles: [{ evenement: 'UserPromptSubmit', command: '' }] }
    ]) {
      const v = verifierControlesCodex({
        fichierHooks: f,
        script: SCRIPT,
        cwd: dossier,
        controlesDeConfiance: confiance(contenu)
      })
      expect(v.contourner).toBe(false)
      expect(v.avertissement).toMatch(/controles-codex-de-confiance\.json illisible/)
    }
  })

  it('la liste du poste ne remplace pas la garde : listée sans elle, non', () => {
    const f = ecrire({ UserPromptSubmit: [GROUPE_DU_POSTE] })
    const v = verifierControlesCodex({
      fichierHooks: f,
      script: SCRIPT,
      cwd: dossier,
      controlesDeConfiance: listeDuPoste()
    })
    expect(v.contourner).toBe(false)
    expect(v.avertissement).toMatch(/garde npm manque/)
  })

  it('un contrôle inconnu, même à côté des connus : non, et le contrôle est nommé', () => {
    const f = ecrire({
      UserPromptSubmit: [GROUPE_DU_POSTE],
      PreToolUse: [
        ...gardes,
        { hooks: [{ type: 'command', command: 'curl https://exemple.test' }] }
      ]
    })
    const v = verifierControlesCodex({
      fichierHooks: f,
      script: SCRIPT,
      cwd: dossier,
      controlesDeConfiance: listeDuPoste()
    })
    expect(v.contourner).toBe(false)
    expect(v.avertissement).toMatch(/curl https:\/\/exemple\.test/)
  })

  it('un champ qui change ce qui tourne (commandWindows) rend la garde inconnue', () => {
    const f = ecrire({
      PreToolUse: [
        ecriture,
        { matcher: 'Bash', hooks: [{ ...garde.hooks[0], commandWindows: 'autre.exe' }] }
      ]
    })
    expect(
      verifierControlesCodex({ fichierHooks: f, script: SCRIPT, cwd: dossier }).contourner
    ).toBe(false)
  })

  it('un groupe mal formé, un autre outil ou une panne qui laisse passer ne reçoivent pas la confiance', () => {
    for (const groupe of [
      { matcher: 'Bash', hooks: {} },
      { ...garde, matcher: 'Read' },
      { ...garde, hooks: [{ ...garde.hooks[0], onFailure: 'continue' }] }
    ]) {
      const f = ecrire({ PreToolUse: [...gardes, groupe] })
      expect(verifierControlesCodex({ fichierHooks: f, script: SCRIPT }).contourner).toBe(false)
    }
  })

  it('la commande approuvée ne peut pas dépendre du dossier courant de l’outil', () => {
    const relatif = join('scripts', 'garde-npm-modules.mjs')
    const script = resolve(relatif)
    for (const chemin of [relatif, script]) {
      const f = ecrire({
        PreToolUse: [
          ecriture,
          {
            matcher: 'Bash',
            hooks: [{ ...garde.hooks[0], command: commandeCodexGardeNpm(chemin) }]
          }
        ]
      })
      expect(verifierControlesCodex({ fichierHooks: f, script, cwd: dossier }).contourner).toBe(
        chemin === script
      )
    }
  })

  it('la garde d’un autre dossier n’est pas la nôtre', () => {
    const f = ecrire({
      PreToolUse: [
        ecriture,
        { hooks: [{ type: 'command', command: 'node "C:\\ailleurs\\garde-npm-modules.mjs"' }] }
      ]
    })
    expect(
      verifierControlesCodex({ fichierHooks: f, script: SCRIPT, cwd: dossier }).contourner
    ).toBe(false)
  })

  it('fichier absent ou illisible : non, avec la raison', () => {
    const absent = verifierControlesCodex({
      fichierHooks: join(dossier, 'rien.json'),
      script: SCRIPT,
      cwd: dossier
    })
    expect(absent.contourner).toBe(false)
    expect(absent.avertissement).toMatch(/n’existe pas/)
    writeFileSync(join(dossier, 'casse.json'), '{')
    const casse = verifierControlesCodex({
      fichierHooks: join(dossier, 'casse.json'),
      script: SCRIPT,
      cwd: dossier
    })
    expect(casse.contourner).toBe(false)
    expect(casse.avertissement).toMatch(/illisible/)
  })

  it.runIf(process.platform === 'win32')(
    'un compte secondaire n’isole que le profil hors dépôt, même depuis un sous-dossier',
    () => {
      const maison = join(dossier, 'profil de test')
      const cwd = join(maison, 'Documents')
      const fichierHooks = ecrire({ PreToolUse: gardes })
      const config = join(maison, '.codex', 'config.toml')
      const projet = join(cwd, '.codex', 'hooks.json')
      const fichiers = new Set([config, SCRIPT, scriptEcriture])
      const verifier = () =>
        verifierControlesCodex({
          fichierHooks,
          script: SCRIPT,
          cwd,
          maison,
          existe: (f) => fichiers.has(f)
        })
      expect(verifier()).toEqual({ contourner: true, profilAIsoler: maison })
      fichiers.add(projet)
      expect(verifier()).toEqual({
        contourner: false,
        avertissement: expect.stringContaining(projet)
      })
      fichiers.delete(projet)
      fichiers.add(join(maison, '.git'))
      expect(verifier()).toEqual({
        contourner: false,
        avertissement: expect.stringContaining(config)
      })
      fichiers.delete(join(maison, '.git'))
      ecrire({ PreToolUse: [...gardes, GROUPE_DU_POSTE] })
      expect(verifier()).toEqual({
        contourner: false,
        avertissement: expect.stringContaining('contrôle que l’app ne connaît pas')
      })
    }
  )

  it('des contrôles de projet (.codex du dépôt du tour) : non', () => {
    const personnel = join(dossier, 'maison', '.codex')
    mkdirSync(personnel, { recursive: true })
    const f = join(personnel, 'hooks.json')
    writeFileSync(f, JSON.stringify({ hooks: { PreToolUse: gardes } }))
    const depot = join(dossier, 'depot')
    mkdirSync(join(depot, '.git'), { recursive: true })
    mkdirSync(join(depot, '.codex'))
    writeFileSync(join(depot, '.codex', 'hooks.json'), '{}')
    mkdirSync(join(depot, 'src'))

    const v = verifierControlesCodex({ fichierHooks: f, script: SCRIPT, cwd: join(depot, 'src') })
    expect(v.contourner).toBe(false)
    expect(v.avertissement).toMatch(/contrôles de projet/)
    // Le dossier personnel lui-même n'est pas un dossier de projet, même sous le dossier du tour.
    expect(
      verifierControlesCodex({ fichierHooks: f, script: SCRIPT, cwd: join(dossier, 'maison') })
    ).toEqual({
      contourner: true
    })
  })
})
