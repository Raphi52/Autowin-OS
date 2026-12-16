import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REGLES_ECRAN_UTILISATEUR } from './chat-pilotage-prompt'
import { CONSTITUTION } from './constitution'
import {
  REFLEXES_CONTROLES,
  REGLES_TRANSVERSES,
  type Controle,
  type LigneReflexe,
  type LigneTransverse
} from './reflexes-controles'
import { STYLE_CLOTURE_CHAT } from './response-style'

/*
 * CHAQUE RÈGLE A SA LIGNE, ET CHAQUE CONTRÔLE CITÉ EXISTE, BRANCHÉ.
 *
 * Entrées qui feraient échouer ce test si le tableau mentait : une ligne retirée, une ligne sans
 * contrôle ni part de jugement, un fichier de contrôle déplacé, un symbole renommé ou que plus rien
 * n'appelle, un 15e réflexe sans ligne, une règle transverse dont la phrase a quitté le texte servi.
 */

const RACINE = join(__dirname, '..', '..', '..')

/** Les numéros des réflexes, lus dans la constitution elle-même (section « Les 14 réflexes »). */
function numerosDesReflexes(constitution: string): number[] {
  const debut = constitution.indexOf('## Les 14 réflexes')
  const fin = constitution.indexOf('**Pas de pansement', debut)
  const section = constitution.slice(debut, fin)
  return [...section.matchAll(/^(\d+)\.\s/gm)].map((m) => Number(m[1]))
}

/** Ce qui ne va pas dans les contrôles d'une règle, face aux fichiers du dépôt. */
function ecartsDesControles(
  nom: string,
  ligne: { controles: readonly Controle[]; jugement?: string; regle: string; signe: string },
  lire: (chemin: string) => string | null
): string[] {
  const ecarts: string[] = []
  if (!ligne.regle.trim()) ecarts.push(`${nom} sans énoncé`)
  if (!ligne.signe.trim()) ecarts.push(`${nom} sans signe`)
  if (ligne.controles.length === 0 && !ligne.jugement?.trim())
    ecarts.push(`${nom} : ni contrôle ni part de jugement`)
  for (const { fichier, symbole } of ligne.controles) {
    const contenu = lire(fichier)
    if (contenu === null) ecarts.push(`${nom} : ${fichier} absent`)
    else if (!new RegExp(`\\b${symbole}\\b`).test(contenu))
      ecarts.push(`${nom} : ${symbole} absent de ${fichier}`)
  }
  return ecarts
}

function ecartsDuTableau(
  tableau: readonly LigneReflexe[],
  attendus: readonly number[],
  lire: (chemin: string) => string | null
): string[] {
  const numeros = tableau.map((l) => l.numero)
  return [
    ...attendus.filter((n) => !numeros.includes(n)).map((n) => `réflexe ${n} sans ligne`),
    ...numeros.filter((n) => !attendus.includes(n)).map((n) => `ligne ${n} sans réflexe`),
    ...(new Set(numeros).size === numeros.length ? [] : ['numéro en double']),
    ...tableau.flatMap((ligne) => ecartsDesControles(`réflexe ${ligne.numero}`, ligne, lire))
  ]
}

const TEXTES_SERVIS: Record<LigneTransverse['texte'], string> = {
  constitution: CONSTITUTION,
  cloture: STYLE_CLOTURE_CHAT,
  ecran: REGLES_ECRAN_UTILISATEUR
}

function ecartsTransverses(
  tableau: readonly LigneTransverse[],
  lire: (chemin: string) => string | null
): string[] {
  return tableau.flatMap((ligne) => [
    ...(TEXTES_SERVIS[ligne.texte].split(ligne.ancre).length === 2
      ? []
      : [`« ${ligne.ancre} » n’est pas écrite une seule fois (${ligne.texte})`]),
    ...ecartsDesControles(`« ${ligne.regle} »`, ligne, lire)
  ])
}

const lireDansLeDepot = (chemin: string): string | null => {
  const absolu = join(RACINE, chemin)
  return existsSync(absolu) ? readFileSync(absolu, 'utf8') : null
}

/** Le code du produit : les sources et les scripts, sans les tests ni ce tableau. */
function sourcesDuProduit(): string[] {
  return ['src', 'scripts'].flatMap((dossier) =>
    readdirSync(join(RACINE, dossier), { recursive: true, encoding: 'utf8' })
      .filter(
        (nom) =>
          /\.(?:ts|tsx|mjs)$/u.test(nom) &&
          !/\.test\./u.test(nom) &&
          !nom.endsWith('reflexes-controles.ts')
      )
      .map((nom) => readFileSync(join(RACINE, dossier, nom), 'utf8'))
  )
}

const TOUS = [...REFLEXES_CONTROLES, ...REGLES_TRANSVERSES]

describe('tableau règle → contrôle → part de jugement → signe', () => {
  it('la constitution compte bien 14 réflexes numérotés 1 à 14', () => {
    expect(numerosDesReflexes(CONSTITUTION)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1))
  })

  it('chaque réflexe a sa ligne, et chaque contrôle cité existe dans son fichier', () => {
    expect(
      ecartsDuTableau(REFLEXES_CONTROLES, numerosDesReflexes(CONSTITUTION), lireDansLeDepot)
    ).toEqual([])
  })

  it('chaque règle transverse est écrite UNE fois dans son texte, et ses contrôles existent', () => {
    expect(ecartsTransverses(REGLES_TRANSVERSES, lireDansLeDepot)).toEqual([])
  })

  it('chaque contrôle cité est APPELÉ par le produit, pas seulement défini', () => {
    const sources = sourcesDuProduit()
    const sansAppelant = [
      ...new Set(TOUS.flatMap((ligne) => ligne.controles.map(({ symbole }) => symbole)))
    ].filter((symbole) => {
      const motif = new RegExp(`\\b${symbole}\\b`, 'gu')
      return sources.reduce((n, texte) => n + (texte.match(motif)?.length ?? 0), 0) < 2
    })
    expect(sansAppelant).toEqual([])
  })

  it('les chemins sont écrits depuis la racine du dépôt, sans `\\` ni `..`', () => {
    for (const { fichier } of TOUS.flatMap((ligne) => ligne.controles))
      expect(fichier).toMatch(/^(src|scripts)\/[^\\]+$/)
  })

  // L'ordre des rangs EST la règle : une interdiction lue après une préférence n'aurait plus le dessus.
  it('l’interdiction passe avant la demande, la préférence puis l’autonomie', () => {
    const rangs = [
      "une interdiction de l'utilisateur",
      'sa demande explicite autorise',
      'sa préférence permanente (profil)',
      'ton autonomie couvre le reste'
    ].map((debut) => CONSTITUTION.indexOf(debut))
    expect(rangs.every((rang) => rang > 0)).toBe(true)
    expect(rangs).toEqual([...rangs].sort((a, b) => a - b))
  })

  // Le jumeau : les contrôles ci-dessus MORDENT sur un tableau faux (sinon ils passeraient toujours).
  describe('le contrôle refuse un tableau faux', () => {
    const attendus = numerosDesReflexes(CONSTITUTION)
    const avec = (numero: number, change: Partial<LigneReflexe>): string[] =>
      ecartsDuTableau(
        REFLEXES_CONTROLES.map((l) => (l.numero === numero ? { ...l, ...change } : l)),
        attendus,
        lireDansLeDepot
      )
    it('une ligne retirée', () => {
      const sans9 = REFLEXES_CONTROLES.filter((l) => l.numero !== 9)
      expect(ecartsDuTableau(sans9, attendus, lireDansLeDepot)).toContain('réflexe 9 sans ligne')
    })
    it('un fichier de contrôle déplacé', () => {
      expect(
        avec(14, {
          controles: [{ fichier: 'src/shared/garde-git.ts', symbole: 'refusGitDestructeur' }]
        })
      ).toContain('réflexe 14 : src/shared/garde-git.ts absent')
    })
    it('un symbole renommé', () => {
      expect(
        avec(7, { controles: [{ fichier: 'src/main/gates/hooks.ts', symbole: 'detecterBoucle' }] })
      ).toContain('réflexe 7 : detecterBoucle absent de src/main/gates/hooks.ts')
    })
    it('une règle sans contrôle qui ne dit pas ce qui reste à juger', () => {
      expect(avec(5, { jugement: undefined })).toContain(
        'réflexe 5 : ni contrôle ni part de jugement'
      )
    })
    it('un 15e réflexe ajouté à la constitution sans ligne', () => {
      expect(ecartsDuTableau(REFLEXES_CONTROLES, [...attendus, 15], lireDansLeDepot)).toContain(
        'réflexe 15 sans ligne'
      )
    })
    it('une règle transverse dont la phrase a quitté le texte servi', () => {
      const perdue = { ...REGLES_TRANSVERSES[0], ancre: 'une phrase que personne ne sert' }
      expect(ecartsTransverses([perdue], lireDansLeDepot)).toEqual([
        '« une phrase que personne ne sert » n’est pas écrite une seule fois (constitution)'
      ])
    })
  })
})
