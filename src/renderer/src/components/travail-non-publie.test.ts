import { describe, expect, it } from 'vitest'
import {
  messageTravailNonPublie,
  promptTravauxNonPublies,
  type EntreeTravail
} from './travail-non-publie'

/**
 * Mesuré le 2026-08-23 : trois travaux finis, testés et prouvés ont été perdus de vue le même jour —
 * un fond d'écran d'accueil, un correctif d'historique, un export Markdown. Chacun dormait sur une
 * branche que personne n'a fusionnée, PENDANT que l'utilisateur écrivait « T'as toujours pas fais le
 * fond d'ecran de l'accueuil ». Le travail existait ; rien ne le lui disait.
 *
 * Ce bandeau ne répare rien et n'accuse rien : il dit qu'il y a quelque chose à aller chercher.
 */
describe('dire qu’un travail fini n’a jamais été publié', () => {
  it('se tait quand tout est publié — un bandeau permanent cesse d’être lu', () => {
    expect(messageTravailNonPublie([])).toBeNull()
    expect(messageTravailNonPublie([{ agentId: 'a', travailNonPublie: false }])).toBeNull()
    expect(messageTravailNonPublie([{ agentId: 'a' }])).toBeNull()
  })

  it('annonce un travail non publié au singulier', () => {
    const m = messageTravailNonPublie([{ agentId: 'run-1', travailNonPublie: true }])
    expect(m).toContain('1 travail')
    expect(m).toContain('terminé')
    expect(m).not.toContain('travaux')
  })

  it('compte les travaux non publiés, et eux seuls', () => {
    const m = messageTravailNonPublie([
      { agentId: 'run-1', travailNonPublie: true },
      { agentId: 'run-2', travailNonPublie: true },
      { agentId: 'run-3' },
      { agentId: 'run-4', travailNonPublie: false }
    ])
    expect(m).toContain('2 travaux')
  })

  it('nomme où le retrouver — un avertissement sans adresse est une inquiétude, pas une information', () => {
    const m = messageTravailNonPublie([{ agentId: 'run-abc', travailNonPublie: true }])
    expect(m).toContain('autowin/recovery/run-abc')
  })

  it('ne cite que les premières branches quand il y en a beaucoup, et le dit', () => {
    const beaucoup = Array.from({ length: 14 }, (_, i) => ({
      agentId: `run-${i}`,
      travailNonPublie: true
    }))
    const m = messageTravailNonPublie(beaucoup) ?? ''
    expect(m).toContain('14 travaux')
    // Quatorze chemins dans un bandeau, personne ne les lit : on en montre trois et on annonce le reste.
    expect((m.match(/autowin\/recovery\//g) ?? []).length).toBe(3)
    expect(m).toContain('11 autres')
  })
})

describe('nommer un travail par ce qu’il touche, pas par son identifiant', () => {
  it('affiche le fichier plutôt que l’UUID — « app-shell.css » se reconnaît, pas un GUID', () => {
    const m = messageTravailNonPublie([
      {
        agentId: 'command-edit-04789dcc-e999-401d-8c6e-6e5a5dbf9cd2',
        travailNonPublie: true,
        fichiersNonPublies: ['src/renderer/src/assets/app-shell.css'],
        dateNonPublie: '2026-08-21'
      }
    ])
    expect(m).toContain('app-shell.css')
    expect(m).toContain('2026-08-21')
    expect(m).not.toContain('04789dcc')
  })

  it('dit combien d’autres fichiers accompagnent le premier', () => {
    const m = messageTravailNonPublie([
      { agentId: 'r', travailNonPublie: true, fichiersNonPublies: ['a/b.ts', 'c.ts', 'd.ts'] }
    ])
    expect(m).toContain('b.ts +2')
  })

  it('retombe sur la branche quand les fichiers sont inconnus — une adresse vaut mieux que rien', () => {
    const m = messageTravailNonPublie([{ agentId: 'run-9', travailNonPublie: true }])
    expect(m).toContain('autowin/recovery/run-9')
  })
})

describe('ne pas gâcher les trois places avec la même information', () => {
  it('dédoublonne les reprises d’un même travail, sans minorer le total', () => {
    // Vu à l'écran : trois branches pour un seul fichier, donc trois fois la même ligne.
    const m =
      messageTravailNonPublie([
        { agentId: 'a', travailNonPublie: true, fichiersNonPublies: ['x/spool.ts'] },
        { agentId: 'b', travailNonPublie: true, fichiersNonPublies: ['x/spool.ts'] },
        { agentId: 'c', travailNonPublie: true, fichiersNonPublies: ['x/spool.ts'] },
        { agentId: 'd', travailNonPublie: true, fichiersNonPublies: ['y/autre.css'] }
      ]) ?? ''
    expect((m.match(/spool\.ts/g) ?? []).length).toBe(1)
    expect(m).toContain('autre.css')
    // Le total reste celui des branches RÉELLES : c'est ce qu'il y a à aller chercher.
    expect(m).toContain('4 travaux')
  })
})

describe('le prompt que « Traiter » dépose', () => {
  /*
   * POURQUOI ce prompt existe : l'utilisateur a cliqué « Traiter », lu la liste de quatorze lignes,
   * et demandé « et après je fais quoi avec ça ? ». Un panneau qui informe sans permettre d'agir
   * déplace le problème sur lui.
   */
  const enAttente = (agentId: string, fichiers: string[], date?: string): EntreeTravail => ({
    agentId,
    travailNonPublie: true,
    fichiersNonPublies: fichiers,
    ...(date ? { dateNonPublie: date } : {})
  })

  it('ne dit rien quand il n’y a rien à publier', () => {
    expect(promptTravauxNonPublies([])).toBeNull()
    expect(promptTravauxNonPublies([{ agentId: 'a' }])).toBeNull()
  })

  it('donne l’adresse de chaque travail, pas seulement leur nombre', () => {
    const prompt = promptTravauxNonPublies([enAttente('run-1', ['src/a.ts'], '2026-08-20')])

    expect(prompt).toContain('autowin/recovery/run-1')
    expect(prompt).toContain('src/a.ts')
    expect(prompt).toContain('2026-08-20')
  })

  it('nomme le DÉPÔT et la base de chaque travail : la conversation neuve s’ouvre dans le projet actif', () => {
    // Mesuré le 2026-11-21 (conv-2109) : trois travaux d'un dépôt A traités depuis une conversation
    // ouverte dans un dépôt B — les trois pistes « n'existaient pas » là, alors que leurs branches
    // étaient intactes dans le dépôt A. Le prompt ne disait pas où chercher.
    const prompt =
      promptTravauxNonPublies([
        {
          ...enAttente('run-1', ['Pont/Plan.cs']),
          workspacePath: 'D:\\DepotA',
          baseSha: '40624c2c83dd05a1bd2e49050cf05bed68e3c8cd'
        }
      ]) ?? ''

    expect(prompt).toContain('dépôt D:\\DepotA')
    expect(prompt).toContain('base 40624c2c83dd05a1bd2e49050cf05bed68e3c8cd')
    expect(prompt).toContain('git -C <dépôt>')
  })

  it('ne parle pas de dépôt quand l’interface ne le connaît pas', () => {
    const prompt = promptTravauxNonPublies([enAttente('run-1', ['src/a.ts'])]) ?? ''
    expect(prompt).not.toContain('— dépôt ')
    expect(prompt).not.toContain('git -C <dépôt>')
  })

  it('EXIGE un diagnostic avant republication — sinon il promettrait ce qui ne peut pas marcher', () => {
    // Mesuré le 2026-08-24 : les quatorze travaux réels étaient TOUS refusés pour ascendance rompue.
    // Un prompt qui dirait « republie-les » enverrait l'agent contre un mur, quatorze fois.
    const prompt = promptTravauxNonPublies([enAttente('run-1', ['src/a.ts'])]) ?? ''

    expect(prompt).toMatch(/merge-base --is-ancestor/)
    /*
     * PIEGE TROUVE PAR SABOTAGE : la premiere version de ce test se contentait de
     * `indexOf('DIAGNOSTIQUE') < indexOf('Republie')`. Retirer l'exigence de diagnostic rendait donc
     * `indexOf` = -1, et `-1 < n` reste VRAI : le test passait au vert sur un prompt qui envoyait
     * l'agent republier quatorze travaux impubliables. On exige donc la PRESENCE avant l'ordre.
     */
    const positionDiagnostic = prompt.indexOf('DIAGNOSTIQUE')
    const positionRepublie = prompt.indexOf('Republie')
    expect(positionDiagnostic).toBeGreaterThanOrEqual(0)
    expect(positionRepublie).toBeGreaterThanOrEqual(0)
    expect(positionDiagnostic).toBeLessThan(positionRepublie)
  })

  it('INTERDIT de supprimer une branche de secours — c’est le seul endroit où le travail existe', () => {
    const prompt = promptTravauxNonPublies([enAttente('run-1', ['src/a.ts'])]) ?? ''

    expect(prompt).toMatch(/Ne supprime AUCUNE branche/)
  })

  it('borne la liste et dit combien il en reste, au lieu de produire un mur', () => {
    const beaucoup = Array.from({ length: 20 }, (_, i) => enAttente(`run-${i}`, [`src/f${i}.ts`]))

    const prompt = promptTravauxNonPublies(beaucoup) ?? ''

    expect(prompt).toContain('20 travaux')
    expect(prompt).toMatch(/et 8 autres/)
    expect(prompt).not.toContain('autowin/recovery/run-19')
  })

  it('compte les travaux EN ATTENTE, sans se laisser gonfler par les autres entrées', () => {
    const prompt =
      promptTravauxNonPublies([
        enAttente('run-1', ['src/a.ts']),
        { agentId: 'vivant' },
        { agentId: 'publie', travailNonPublie: false }
      ]) ?? ''

    expect(prompt).toContain('1 travail terminé') // le COMPTE vaut 1, quel que soit son accord
    expect(prompt).not.toContain('vivant')
  })
})

describe('« Traiter » lance /git, il ne réinvente pas la procédure', () => {
  const enAttente = [
    {
      agentId: 'run-aaa-1',
      travailNonPublie: true as const,
      fichiersNonPublies: ['src/renderer/src/components/UpdateBanner.tsx'],
      dateNonPublie: '2026-08-26'
    },
    {
      agentId: 'run-bbb-1',
      travailNonPublie: true as const,
      fichiersNonPublies: ['src/renderer/src/components/HomeView.css'],
      dateNonPublie: '2026-08-26'
    }
  ]

  it('INVOQUE la compétence dès le premier caractère', () => {
    // `invokedSkillId` ne reconnaît un skill qu'en TÊTE de message (`/^\s*\/nom\b/`). Une mention
    // au milieu du texte ne déclencherait rien : le prompt parlerait de /git sans le lancer.
    // Depuis le 2026-10-29, « Traiter » lance `/git` et non plus `/salvage` : `/git`
    // trie comme salvage PUIS publie et range, ce que l'utilisateur tapait à la main après chaque tri.
    const prompt = promptTravauxNonPublies(enAttente) ?? ''

    expect(prompt.split('\n')[0]).toBe('/git')
    expect(prompt).not.toMatch(/^\s*\/salvage\b/)
  })

  it('porte le CONTEXTE que la compétence ne peut pas deviner', () => {
    const prompt = promptTravauxNonPublies(enAttente) ?? ''

    expect(prompt).toContain('run-aaa-1')
    expect(prompt).toContain('UpdateBanner.tsx')
  })

  it('ne réécrit PAS une procédure concurrente de celle du skill', () => {
    // Le prompt d'avant déroulait ses 4 étapes à la main. Deux procédures pour un même travail, et
    // c'est la moins tenue qui gagne — celle du prompt, écrite une fois, jamais éprouvée.
    const prompt = promptTravauxNonPublies(enAttente) ?? ''

    expect(prompt).not.toContain('CE QU’IL FAUT FAIRE, dans cet ordre')
    expect(prompt).not.toMatch(/^\s*1\.\s/m)
  })

  it('rend null quand rien n’attend — pas de bandeau vide', () => {
    expect(promptTravauxNonPublies([])).toBeNull()
  })
})

/**
 * CONV-623 — le prompt affirmait une adresse qu'il n'avait pas verifiee.
 *
 * Tour `ee2cae40-7dca-4c58-8ebb-9fb9aeadbcbb` : le texte envoye disait « Chacun vit sur une branche
 * de secours » et donnait `- autowin/recovery/run-7336f6dd2bd2-1`. Le raisonnement du meme tour
 * (journal des tours, at 1789584706380) constate « la branche mentionnee dans le prompt n'existait
 * pas en realite — le travail se trouvait dans une copie detachee ». L'agent a corrige la premisse
 * en silence ; l'utilisateur n'en a jamais rien su.
 *
 * L'interface connait l'identifiant du travail, pas l'endroit ou il a survecu : elle doit donner
 * l'adresse comme une PISTE a verifier, jamais comme un fait.
 */
describe('le prompt ne certifie pas une adresse qu il n a pas verifiee', () => {
  const unTravail = [
    { agentId: 'run-7336f6dd2bd2-1', travailNonPublie: true, dateNonPublie: '2026-09-16', fichiersNonPublies: ['src/main/a.ts'] }
  ] as never

  it('n affirme pas que chaque travail vit sur une branche de secours', () => {
    const prompt = promptTravauxNonPublies(unTravail) ?? ''
    expect(prompt).not.toContain('Chacun vit sur une branche de')
    expect(prompt.toLowerCase()).toContain('piste')
  })

  it('accorde le nombre : 1 travail, pas « 1 travaux »', () => {
    const prompt = promptTravauxNonPublies(unTravail) ?? ''
    expect(prompt).not.toContain('1 travaux')
    expect(prompt).toContain('1 travail terminé')
  })
})
