// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CandidatVeille } from '../../../main/veille/candidats'
import type { StockVeille } from '../../../main/veille/candidats-store'
import { VeilleCandidatsSection } from './VeilleCandidatsSection'

/**
 * La section de veille, et les trois zéros qu'elle refuse d'afficher comme s'ils voulaient dire « rien
 * de neuf » : la lecture pas encore revenue, la lecture en échec, et les sources muettes.
 *
 * C'est le même défaut que ce dépôt a corrigé deux fois aujourd'hui ailleurs — un compteur à zéro qui
 * se lit « aucun » alors qu'il veut dire « pas su ».
 */

let conteneur: HTMLDivElement | undefined
let racine: Root | undefined

afterEach(() => {
  act(() => racine?.unmount())
  conteneur?.remove()
  conteneur = undefined
  racine = undefined
})

const candidat = (partiel: Partial<CandidatVeille> = {}): CandidatVeille => ({
  id: 'codex|https://x.test/releases|support mcp',
  concurrent: 'Codex',
  titre: 'Support MCP distant',
  url: 'https://x.test/releases',
  dateSource: '2026-08-07',
  citation: 'Added support for remote MCP servers with OAuth authentication',
  type: 'ajout',
  prompt: 'Étudie cette nouveauté',
  vuLe: '2026-08-13T00:00:00.000Z',
  statut: 'nouveau',
  ...partiel
})

const stock = (partiel: Partial<StockVeille> = {}): StockVeille => ({
  candidats: [candidat()],
  echecs: [],
  ...partiel
})

async function rendre(props: Parameters<typeof VeilleCandidatsSection>[0]): Promise<void> {
  conteneur = document.createElement('div')
  document.body.appendChild(conteneur)
  racine = createRoot(conteneur)
  await act(async () => {
    racine!.render(<VeilleCandidatsSection {...props} />)
  })
}

/** Les pistes des concurrents sont repliées : on les ouvre comme le ferait l'utilisateur. */
async function rendreReste(props: Parameters<typeof VeilleCandidatsSection>[0]): Promise<void> {
  await rendre(props)
  await act(async () => trouver('veille-reste')!.click())
}

const texte = (): string => conteneur?.textContent ?? ''
const trouver = (id: string): HTMLElement | null =>
  conteneur?.querySelector(`[data-testid="${id}"]`) ?? null

describe('ce que la section affiche', () => {
  it('liste un candidat avec sa citation et sa source cliquable', async () => {
    await rendreReste({ charger: async () => stock() })

    expect(texte()).toContain('Support MCP distant')
    // La citation est la PREUVE que la feature existe : elle doit être lisible, pas cachée.
    expect(texte()).toContain('Added support for remote MCP servers')
    const lien = conteneur?.querySelector('a.veille-source') as HTMLAnchorElement | null
    expect(lien?.getAttribute('href')).toBe('https://x.test/releases')
  })

  it('dit que la lecture est EN COURS, au lieu d’afficher zéro candidat', async () => {
    // Une promesse qui ne se résout pas : c'est l'état réel pendant qu'une passe tourne.
    await rendre({ charger: () => new Promise<StockVeille>(() => {}) })
    expect(trouver('veille-attente')).not.toBeNull()
    expect(trouver('veille-liste')).toBeNull()
  })

  it('dit qu’une lecture a ÉCHOUÉ, au lieu d’afficher une liste vide', async () => {
    await rendre({
      charger: async () => {
        throw new Error('stock illisible')
      }
    })
    expect(trouver('veille-erreur')?.textContent).toContain('stock illisible')
    expect(trouver('veille-liste')).toBeNull()
  })

  it('AFFICHE les sources muettes : sans elles, zéro candidat mentirait', async () => {
    // Cas concret du premier jour : la source Kimi n'avait rien publié depuis novembre 2025.
    await rendre({
      charger: async () =>
        stock({
          candidats: [],
          echecs: [{ concurrent: 'Kimi', url: 'https://k.test/log', detail: 'HTTP 404', vuLe: 'x' }]
        })
    })
    expect(trouver('veille-echecs')?.textContent).toContain('Kimi')
    expect(trouver('veille-echecs')?.textContent).toContain('HTTP 404')
    expect(trouver('veille-vide')).not.toBeNull()
  })

  it('distingue « jamais lu » de « rien trouvé »', async () => {
    await rendre({ charger: async () => stock({ candidats: [] }) })
    expect(trouver('veille-jamais-lue')).not.toBeNull()
  })

  it('SCINDE en deux colonnes : ajouts d’un côté, corrections de l’autre', async () => {
    // Mesuré sur un seul CHANGELOG : 19 corrections pour 2 ajouts. Mélangées, les nouveautés étaient
    // noyées ; refusées, l'information disparaissait. Deux colonnes gardent les deux.
    await rendreReste({
      charger: async () =>
        stock({
          candidats: [
            candidat(),
            candidat({ id: 'fix', titre: 'Corrige un crash UNC', type: 'correction' }),
            candidat({ id: 'autre', titre: 'Documentation revue', type: 'autre' })
          ]
        })
    })
    const ajouts = trouver('veille-colonne-ajouts')
    const corrections = trouver('veille-colonne-corrections')
    expect(ajouts?.textContent).toContain('Support MCP distant')
    expect(ajouts?.textContent).not.toContain('Corrige un crash UNC')
    expect(corrections?.textContent).toContain('Corrige un crash UNC')
    // `autre` n'est pas un ajout prouvé : il n'a rien à faire dans la colonne où l'on pioche.
    expect(corrections?.textContent).toContain('Documentation revue')
  })

  it('cache les candidats écartés, mais dit combien ils sont', async () => {
    await rendreReste({
      charger: async () =>
        stock({ candidats: [candidat(), candidat({ id: 'b', statut: 'ecarte' })] })
    })
    expect(conteneur?.querySelectorAll('.veille-ligne')).toHaveLength(1)
    // Un écarté masqué SANS compteur donnerait l'impression que la veille n'a rien trouvé de plus.
    expect(texte()).toContain('1 écarté')
  })
})

describe('prompter un candidat', () => {
  it('envoie le prompt et marque le candidat comme prompté', async () => {
    const prompter = vi.fn()
    const marquer = vi.fn(async () => stock({ candidats: [candidat({ statut: 'prompte' })] }))
    await rendreReste({ charger: async () => stock(), marquer, prompter })

    const bouton = conteneur?.querySelector('button.veille-prompter') as HTMLButtonElement
    await act(async () => {
      bouton.click()
    })

    expect(prompter).toHaveBeenCalledTimes(1)
    expect(prompter.mock.calls[0][0]).toMatchObject({ titre: 'Support MCP distant' })
    // Le marquage évite de reproposer indéfiniment ce qu'on vient de lancer.
    expect(marquer).toHaveBeenCalledWith('codex|https://x.test/releases|support mcp', 'prompte')
    expect(conteneur?.querySelector('.veille-statut')?.textContent).toBe('pris')
  })

  it('écarter marque le candidat, sans l’envoyer', async () => {
    const prompter = vi.fn()
    const marquer = vi.fn(async () => stock({ candidats: [candidat({ statut: 'ecarte' })] }))
    await rendreReste({ charger: async () => stock(), marquer, prompter })

    const boutons = [...(conteneur?.querySelectorAll('button') ?? [])] as HTMLButtonElement[]
    const ecarter = boutons.find((b) => b.textContent?.includes('Écarter'))
    await act(async () => {
      ecarter?.click()
    })

    expect(marquer).toHaveBeenCalledWith('codex|https://x.test/releases|support mcp', 'ecarte')
    expect(prompter).not.toHaveBeenCalled()
  })
})

describe('candidat PÉRIMÉ — sa ligne citée a disparu du fichier', () => {
  const perime = (partiel: Partial<CandidatVeille> = {}): CandidatVeille =>
    candidat({
      id: 'corr',
      concurrent: 'Autowin OS',
      titre: 'La mise à jour propose d’abord rebaser',
      url: 'src/shared/update-contract.ts:52',
      type: 'correction',
      statut: 'perime',
      ...partiel
    })

  it('est masqué par défaut, compté, et ne peut pas être prompté une fois affiché', async () => {
    await rendreReste({ charger: async () => stock({ candidats: [candidat(), perime()] }) })
    expect(texte()).toContain('1 périmé')
    expect(texte()).not.toContain('La mise à jour propose')

    const voir = [...(conteneur?.querySelectorAll('button') ?? [])].find((b) =>
      b.textContent?.includes('périmé')
    ) as HTMLButtonElement
    await act(async () => {
      voir.click()
    })
    const ligne = conteneur?.querySelector('li.is-perime') as HTMLElement
    expect(ligne?.textContent).toContain('périmé')
    const bouton = ligne.querySelector('button.veille-prompter') as HTMLButtonElement
    expect(bouton.disabled).toBe(true)
  })

  it('RE-VÉRIFIE au clic : devenu périmé depuis l’affichage → rien n’est envoyé, et on le dit', async () => {
    let lectures = 0
    const charger = vi.fn(async () => {
      lectures++
      // 1re lecture : à l'ouverture de la vue, la ligne existait encore. 2e : au clic, elle a disparu.
      return stock({ candidats: [perime({ statut: lectures === 1 ? 'nouveau' : 'perime' })] })
    })
    const prompter = vi.fn()
    const marquer = vi.fn(async () => stock())
    await rendreReste({ charger, prompter, marquer })

    const bouton = conteneur?.querySelector('button.veille-prompter') as HTMLButtonElement
    expect(bouton.disabled).toBe(false)
    await act(async () => {
      bouton.click()
    })

    expect(charger).toHaveBeenCalledTimes(2)
    expect(prompter).not.toHaveBeenCalled()
    expect(marquer).not.toHaveBeenCalled()
    expect(trouver('veille-avis')?.textContent).toMatch(/plus dans le fichier/)
  })
})

describe('pertinence — la note du scout, affichee et triable', () => {
  const av = (id: string, titre: string, pertinence: number | undefined): CandidatVeille =>
    candidat({ id, titre, ...(pertinence !== undefined ? { pertinence } : {}) })

  it('affiche la note a cote du candidat, et « non note » quand elle manque', async () => {
    await rendreReste({
      charger: async () =>
        stock({ candidats: [av('a', 'Avec note', 82), av('b', 'Sans note', undefined)] })
    })
    const notes = [...(conteneur?.querySelectorAll('[data-testid="veille-pertinence"]') ?? [])]
    expect(notes.some((n) => n.textContent?.includes('82'))).toBe(true)
    expect(trouver('veille-pertinence-absente')?.textContent).toContain('non noté')
  })

  it('trie par pertinence DECROISSANTE par defaut, le non-note en dernier', async () => {
    await rendreReste({
      charger: async () =>
        stock({
          candidats: [av('a', 'Moyen', 40), av('b', 'Fort', 95), av('c', 'Inconnu', undefined)]
        })
    })
    const titres = [...(conteneur?.querySelectorAll('.veille-titre') ?? [])].map(
      (t) => t.textContent
    )
    expect(titres.indexOf('Fort')).toBeLessThan(titres.indexOf('Moyen'))
    expect(titres.indexOf('Moyen')).toBeLessThan(titres.indexOf('Inconnu'))
  })

  it('bascule sur l’ordre de lecture quand on choisit « date »', async () => {
    await rendreReste({
      charger: async () => stock({ candidats: [av('a', 'Premier', 10), av('b', 'Second', 90)] })
    })
    const select = trouver('veille-tri') as HTMLSelectElement
    await act(async () => {
      select.value = 'date'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const titres = [...(conteneur?.querySelectorAll('.veille-titre') ?? [])].map(
      (t) => t.textContent
    )
    // Ordre d'origine conserve : « Premier » avant « Second » malgre sa note plus faible.
    expect(titres.indexOf('Premier')).toBeLessThan(titres.indexOf('Second'))
  })

  it('le corps de la vue defile : min-height 0 + overflow, sinon la liste deborde', () => {
    // happy-dom ne calcule pas le layout ; on verifie la REGLE, pas le rendu — c'est la propriete qui
    // rendait la liste inatteignable en bas quand `.tickets-view` est `overflow: hidden`.
    const css = readFileSync(join(__dirname, 'VeilleCandidatsSection.css'), 'utf8')
    const regle = css.match(/\.veille-corps\s*{[^}]*}/s)?.[0] ?? ''
    expect(regle).toMatch(/overflow-y:\s*auto/)
    expect(regle).toMatch(/min-height:\s*0/)
  })
})

describe('« En générer plus » — le scout interne depuis la vue', () => {
  it('déclenche la génération, montre l’état occupé, puis RELIT le stock', async () => {
    let resoudre!: (v: unknown) => void
    const generer = vi.fn(() => new Promise((r) => (resoudre = r)))
    const charges: StockVeille[] = [
      stock(),
      stock({
        candidats: [
          candidat(),
          candidat({
            id: 'interne|src/x.ts:1|vue cout',
            concurrent: 'Autowin OS',
            titre: 'Vue coût par rôle',
            url: 'src/x.ts:1'
          })
        ]
      })
    ]
    const charger = vi.fn(async () => charges.shift() ?? stock())
    const ouvrirConversationScout = vi.fn(async () => 'conv-scout-42')
    await rendreReste({ charger, generer, ouvrirConversationScout })

    const bouton = trouver('veille-generer') as HTMLButtonElement
    expect(bouton).not.toBeNull()
    await act(async () => {
      bouton.click()
    })
    // Pendant la passe : bouton désactivé et libellé d'attente — un double-clic ne repaie rien.
    expect((trouver('veille-generer') as HTMLButtonElement).disabled).toBe(true)
    expect(texte()).toContain('Génération en cours…')

    await act(async () => {
      resoudre({ retenus: 1 })
    })
    expect(generer).toHaveBeenCalledTimes(1)
    // La conversation du scout est créée et OUVERTE par la vue AVANT le lancement, et son
    // identifiant est transmis au main : le tour tourne là où l'utilisateur regarde.
    expect(ouvrirConversationScout).toHaveBeenCalledTimes(1)
    expect(generer).toHaveBeenCalledWith('conv-scout-42')
    // Le stock a été RELU après la passe : le nouveau candidat interne est affiché.
    expect(charger).toHaveBeenCalledTimes(2)
    expect(texte()).toContain('Vue coût par rôle')
    expect((trouver('veille-generer') as HTMLButtonElement).disabled).toBe(false)
  })

  it('une génération en échec est NOMMÉE à l’écran, pas avalée', async () => {
    const generer = vi.fn(async () => {
      throw new Error('génération interne non câblée sur ce poste')
    })
    await rendre({
      charger: async () => stock(),
      generer,
      ouvrirConversationScout: async () => 'conv-scout-43'
    })
    await act(async () => {
      ;(trouver('veille-generer') as HTMLButtonElement).click()
    })
    expect(texte()).toContain('non câblée')
  })
})

describe('le dernier modèle choisi pour les sous-agents', () => {
  const FABLE = { provider: 'claude', model: 'fable', reasoningEffort: 'low' }
  const conversationsCreate = vi.fn(async () => ({ id: 'conv-veille' }))

  beforeEach(() => {
    conversationsCreate.mockClear()
    localStorage.setItem('autowin.chat.modeleSousAgentsNouveauFil', JSON.stringify(FABLE))
    vi.stubGlobal('api', {
      models: async () => [{ id: 'claude/fable', ...FABLE, reasoningEfforts: ['low'] }],
      roles: async () => ({ orchestrator: { provider: 'claude' } }),
      conversationsCreate
    })
  })
  afterEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
  })

  const cliquer = async (bouton: Element | null | undefined): Promise<void> => {
    expect(bouton).toBeTruthy()
    await act(async () => {
      ;(bouton as HTMLButtonElement).click()
      for (let i = 0; i < 20; i++) await Promise.resolve()
    })
  }

  it('vaut pour le fil ouvert par « Prompter »', async () => {
    await rendreReste({ charger: async () => stock(), marquer: async () => stock() })
    await cliquer(trouver('veille-deplier'))
    await cliquer(conteneur?.querySelector('button.veille-prompter'))
    expect(conversationsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ modeleSousAgents: FABLE })
    )
  })

  it('vaut pour le fil ouvert par « En générer plus »', async () => {
    await rendre({ charger: async () => stock(), generer: async () => undefined })
    await cliquer(trouver('veille-generer'))
    expect(conversationsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ modeleSousAgents: FABLE })
    )
  })
})

describe('les 3 propositions à trancher', () => {
  const interne = (id: string, partiel: Partial<CandidatVeille> = {}): CandidatVeille =>
    candidat({
      id,
      titre: `Piste ${id}`,
      concurrent: 'Autowin OS',
      url: `src/main/${id}.ts:12`,
      type: 'correction',
      ...partiel
    })
  const servi = (propositions: CandidatVeille[], autres: CandidatVeille[] = []): StockVeille =>
    stock({ candidats: [...propositions, ...autres], propositions })
  const cartes = (): HTMLElement[] => [
    ...(conteneur?.querySelectorAll<HTMLElement>('.veille-ligne') ?? [])
  ]
  const bouton = (carte: HTMLElement, libelle: string): HTMLButtonElement =>
    [...carte.querySelectorAll('button')].find((b) => b.textContent === libelle)!

  it('n’affiche que les propositions ; le reste s’ouvre et se replie à la demande', async () => {
    const trois = [interne('a'), interne('b'), interne('c')]
    await rendre({ charger: async () => servi(trois, [candidat(), interne('d')]) })
    expect(cartes()).toHaveLength(3)
    expect(trouver('veille-compte')?.textContent).toBe('3propositions à trancher')
    expect(texte()).not.toContain('Support MCP distant')
    for (const carte of cartes()) {
      expect(bouton(carte, 'Prendre').disabled).toBe(false)
      expect(bouton(carte, 'Écarter').disabled).toBe(false)
    }
    expect(trouver('veille-reste')?.textContent).toBe('Voir les autres pistes (2)')

    await act(async () => trouver('veille-reste')!.click())
    // Une proposition n'est pas répétée dans les colonnes.
    expect(cartes()).toHaveLength(5)
    expect(texte()).toContain('Support MCP distant')
    await act(async () => trouver('veille-reste')!.click())
    expect(cartes()).toHaveLength(3)
  })

  it('une piste interne montre son fichier et sa ligne, sans lien mort', async () => {
    await rendre({ charger: async () => servi([interne('a')]) })
    expect(conteneur?.querySelector('code.veille-source')?.textContent).toBe('src/main/a.ts:12')
    expect(conteneur?.querySelector('a.veille-source')).toBeNull()
  })

  it('après un choix, la piste reste affichée avec ce choix et n’est plus à trancher', async () => {
    const marquer = vi.fn(async () => servi([interne('a', { statut: 'ecarte' }), interne('b')]))
    await rendre({ charger: async () => servi([interne('a'), interne('b')]), marquer })
    await act(async () => bouton(cartes()[0], 'Écarter').click())
    expect(marquer).toHaveBeenCalledWith('a', 'ecarte')
    expect(cartes()).toHaveLength(2)
    expect(cartes()[0].querySelector('.veille-statut')?.textContent).toBe('écarté')
    expect(bouton(cartes()[0], 'Écarter').disabled).toBe(true)
    expect(trouver('veille-compte')?.textContent).toBe('1proposition à trancher')
  })

  it('« Prendre » envoie la piste, enregistre le choix, et ne se rejoue pas', async () => {
    const prompter = vi.fn()
    const marquer = vi.fn(async () => servi([interne('a', { statut: 'prompte' })]))
    await rendre({ charger: async () => servi([interne('a')]), marquer, prompter })
    await act(async () => bouton(cartes()[0], 'Prendre').click())
    expect(marquer).toHaveBeenCalledWith('a', 'prompte')
    expect(bouton(cartes()[0], 'Prendre').disabled).toBe(true)
    await act(async () => bouton(cartes()[0], 'Prendre').click())
    expect(prompter).toHaveBeenCalledTimes(1)
  })

  it('« Prendre » un AJOUT dont la ligne a disparu entre-temps : rien ne part, et on dit pourquoi', async () => {
    const ajout = interne('a', { type: 'ajout' })
    const lectures = [servi([ajout]), stock({ candidats: [{ ...ajout, blocage: 'ligne' }] })]
    const prompter = vi.fn()
    const marquer = vi.fn(async () => stock())
    await rendre({ charger: async () => lectures.shift()!, prompter, marquer })
    await act(async () => bouton(cartes()[0], 'Prendre').click())
    expect(prompter).not.toHaveBeenCalled()
    expect(marquer).not.toHaveBeenCalled()
    expect(trouver('veille-avis')?.textContent).toMatch(/plus dans le fichier/)
  })

  it('une piste périmée par l’âge le dit, sans prétendre que le défaut est corrigé', async () => {
    const vieille = interne('a', { statut: 'perime', blocage: 'age' })
    await rendreReste({ charger: async () => stock({ candidats: [vieille] }) })
    const voir = [...conteneur!.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('1 périmé')
    )!
    await act(async () => voir.click())
    expect(bouton(cartes()[0], 'Prendre').title).toMatch(/plus de 30 jours/)
  })

  it('aucune proposition vérifiée : le dit, et laisse le reste consultable', async () => {
    await rendre({ charger: async () => stock({ propositions: [] }) })
    expect(trouver('veille-vide')?.textContent).toMatch(/Aucune proposition vérifiée/)
    expect(trouver('veille-reste')).not.toBeNull()
  })
})

describe('« pris » veut dire que le fil existe, et que le choix est enregistré', () => {
  const autowin = (id: string, partiel: Partial<CandidatVeille> = {}): CandidatVeille =>
    candidat({
      id,
      titre: `Piste ${id}`,
      concurrent: 'Autowin OS',
      url: `src/${id}.ts:1`,
      ...partiel
    })
  const servi = (...pistes: CandidatVeille[]): StockVeille =>
    stock({ candidats: pistes, propositions: pistes })
  const boutons = (libelle: string): HTMLButtonElement[] =>
    [...conteneur!.querySelectorAll('button')].filter((b) => b.textContent === libelle)
  const laisserFinir = async (): Promise<void> => {
    for (let i = 0; i < 30; i++) await Promise.resolve()
  }
  const cliquer = async (libelle: string, rang = 0): Promise<void> => {
    await act(async () => {
      boutons(libelle)[rang].click()
      await laisserFinir()
    })
  }
  const avis = (): string => trouver('veille-avis')?.textContent ?? ''

  /** Le VRAI chemin d'ouverture : seul le pont vers le processus principal est simulé. */
  const brancherApi = (
    partiel: Record<string, unknown> = {}
  ): { conversationsCreate: ReturnType<typeof vi.fn> } => {
    const conversationsCreate = vi.fn(async () => ({ id: 'conv-neuf' }))
    const api = {
      models: async () => [],
      roles: async () => ({ orchestrator: { provider: 'claude' } }),
      conversationsCreate,
      ...partiel
    }
    vi.stubGlobal('api', api)
    return api as { conversationsCreate: ReturnType<typeof vi.fn> }
  }
  const prefills: CustomEvent[] = []
  const noter = (e: Event): void => void prefills.push(e as CustomEvent)
  beforeEach(() => {
    prefills.length = 0
    window.addEventListener('autowin:prefill-conversation', noter)
  })
  afterEach(() => {
    window.removeEventListener('autowin:prefill-conversation', noter)
    vi.unstubAllGlobals()
  })

  it('ouvre le fil prérempli, sans l’envoyer, PUIS enregistre', async () => {
    let creer!: (fil: { id: string }) => void
    brancherApi({ conversationsCreate: vi.fn(() => new Promise((r) => (creer = r))) })
    const marquer = vi.fn(async () => servi(autowin('a', { statut: 'prompte' })))
    await rendre({ charger: async () => servi(autowin('a')), marquer })
    await cliquer('Prendre')
    expect(marquer).not.toHaveBeenCalled()
    await act(async () => {
      creer({ id: 'conv-neuf' })
      await laisserFinir()
    })
    expect(prefills.map((e) => e.detail)).toEqual([
      { conversationId: 'conv-neuf', prompt: 'Étudie cette nouveauté', send: false }
    ])
    expect(marquer).toHaveBeenCalledExactlyOnceWith('a', 'prompte')
  })

  it('aucun modèle IA réglé : ni fil, ni choix enregistré, la raison est dite', async () => {
    const api = brancherApi({ roles: async () => ({}) })
    const marquer = vi.fn(async () => servi(autowin('a', { statut: 'prompte' })))
    await rendre({ charger: async () => servi(autowin('a')), marquer })
    await cliquer('Prendre')
    expect(api.conversationsCreate).not.toHaveBeenCalled()
    expect(marquer).not.toHaveBeenCalled()
    expect(avis()).toMatch(/Piste a.*Aucun modèle IA/)
    expect(boutons('Prendre')[0].disabled).toBe(false)
  })

  it('création du fil refusée : rien d’enregistré, la raison est dite, et un nouvel essai aboutit', async () => {
    const conversationsCreate = vi
      .fn()
      .mockRejectedValueOnce(new Error('disque plein'))
      .mockResolvedValue({ id: 'conv-neuf' })
    brancherApi({ conversationsCreate })
    const marquer = vi.fn(async () => servi(autowin('a', { statut: 'prompte' })))
    await rendre({ charger: async () => servi(autowin('a')), marquer })
    await cliquer('Prendre')
    expect(marquer).not.toHaveBeenCalled()
    expect(avis()).toMatch(/Piste a.*disque plein/)
    await cliquer('Prendre')
    expect(marquer).toHaveBeenCalledTimes(1)
    expect(avis()).toBe('')
  })

  it('deux clics rapides : un seul fil, un seul enregistrement', async () => {
    const api = brancherApi()
    const marquer = vi.fn(async () => servi(autowin('a', { statut: 'prompte' })))
    await rendre({ charger: async () => servi(autowin('a')), marquer })
    await act(async () => {
      boutons('Prendre')[0].click()
      boutons('Prendre')[0].click()
      await laisserFinir()
    })
    expect(api.conversationsCreate).toHaveBeenCalledTimes(1)
    expect(marquer).toHaveBeenCalledTimes(1)
  })

  it('deux pistes cliquées coup sur coup aboutissent toutes les deux', async () => {
    const prompter = vi.fn()
    const marquer = vi.fn(async () => servi(autowin('a'), autowin('b')))
    await rendre({ charger: async () => servi(autowin('a'), autowin('b')), prompter, marquer })
    await act(async () => {
      boutons('Prendre')[0].click()
      boutons('Prendre')[1].click()
      await laisserFinir()
    })
    expect(prompter.mock.calls.map(([c]) => c.id).sort()).toEqual(['a', 'b'])
    expect(marquer).toHaveBeenCalledTimes(2)
  })

  it('fil ouvert mais choix non enregistré : le dit, et le clic suivant n’ouvre pas un second fil', async () => {
    const api = brancherApi()
    const marquer = vi
      .fn()
      .mockRejectedValueOnce(new Error('fichier verrouillé'))
      .mockResolvedValue(servi(autowin('a', { statut: 'prompte' })))
    await rendre({ charger: async () => servi(autowin('a')), marquer })
    await cliquer('Prendre')
    expect(avis()).toMatch(/Piste a.*ouvert.*fichier verrouillé/)
    expect(trouver('veille-propositions')).not.toBeNull()
    await cliquer('Prendre')
    expect(api.conversationsCreate).toHaveBeenCalledTimes(1)
    expect(marquer).toHaveBeenCalledTimes(2)
    expect(avis()).toBe('')
    expect(conteneur?.querySelector('.veille-statut')?.textContent).toBe('pris')
  })

  it('« Écarter » non enregistré : le dit, la liste reste, la piste ne bouge pas', async () => {
    const marquer = vi.fn().mockRejectedValue(new Error('fichier verrouillé'))
    await rendre({ charger: async () => servi(autowin('a')), marquer })
    await cliquer('Écarter')
    expect(avis()).toMatch(/Piste a.*fichier verrouillé/)
    expect(conteneur?.querySelector('.veille-statut')?.textContent).toBe('nouveau')
    expect(boutons('Écarter')[0].disabled).toBe(false)
  })

  it('stock illisible au moment du clic : le dit sans effacer la liste', async () => {
    const charger = vi
      .fn()
      .mockResolvedValueOnce(servi(autowin('a')))
      .mockRejectedValue(new Error('lecture coupée'))
    const prompter = vi.fn()
    await rendre({ charger, prompter })
    await cliquer('Prendre')
    expect(prompter).not.toHaveBeenCalled()
    expect(avis()).toMatch(/lecture coupée/)
    expect(trouver('veille-propositions')).not.toBeNull()
  })

  it('passage à l’écran du chat refusé : le fil existe, le choix est enregistré', async () => {
    brancherApi({ appCommand: vi.fn().mockRejectedValue(new Error('refusé')) })
    const marquer = vi.fn(async () => servi(autowin('a', { statut: 'prompte' })))
    await rendre({ charger: async () => servi(autowin('a')), marquer })
    await cliquer('Prendre')
    expect(prefills).toHaveLength(1)
    expect(marquer).toHaveBeenCalledWith('a', 'prompte')
    expect(avis()).toBe('')
  })
})
