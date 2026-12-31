import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  ECHO_MAX_BLOCK_CHARS,
  ECHO_MAX_BODY_CHARS,
  ECHO_MAX_FACTS,
  evictedCount,
  forgetEcho,
  configureSessionMemoryEcho,
  noteRemembered,
  rememberedFacts,
  sessionMemoryBlock,
  type RememberedFact
} from './session-memory-echo'
import { buildChatPilotagePrompt } from '../consignes/chat-pilotage-prompt'
import { AppCommandBus, CATALOG } from '../commands/commands'
import { outilsDuChat } from '../chat/chat-mcp'
import { outilsPublies } from '../skills/skill-node-mcp'
import { buildTurnMessages } from '../chat/chat-turn-messages'
import { systemeDuTour } from '../agent-pilot/systeme-du-tour'
import { configureAutowinAppDataBase } from '../app/app-data'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * ÉCHO DE MÉMOIRE — la moitié manquante de la mécanique de claude.exe.
 *
 * Un audit du 2026-07-30 a établi que `remember` livrait l'écriture sans la relecture : la régression
 * face à claude.exe était DÉPLACÉE et honnêtement dite, pas fermée. Ces tests gardent les deux exigences
 * qui s'opposent : le modèle doit RETROUVER ce qu'il a retenu, et l'écho ne doit JAMAIS redevenir le
 * robinet de 552 Ko qu'on avait coupé.
 */
beforeEach(() => {
  configureSessionMemoryEcho()
  forgetEcho()
})

describe('persistance locale de la memoire provisoire', () => {
  it('survit a un redemarrage du processus quand un store local est configure', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-memory-echo-'))
    const store = join(root, 'session-memory.json')
    try {
      configureSessionMemoryEcho(store)
      noteRemembered('conv-durable', { title: 'Decision', body: 'utiliser le runtime local' })

      configureSessionMemoryEcho()
      expect(rememberedFacts('conv-durable')).toHaveLength(0)
      configureSessionMemoryEcho(store)

      expect(rememberedFacts('conv-durable')).toEqual([
        { title: 'Decision', body: 'utiliser le runtime local' }
      ])
    } finally {
      configureSessionMemoryEcho()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reste cloisonnee par workspace apres redemarrage et conserve les faits globaux', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-memory-workspace-'))
    const store = join(root, 'session-memory.json')
    try {
      configureSessionMemoryEcho(store)
      noteRemembered('conv-shared', {
        title: 'CONTOSO seulement',
        body: 'utiliser gacRig avant build',
        scope: 'CONTOSO',
        workspace: 'D:\\DevSrc\\ContosoApp'
      })
      noteRemembered('conv-shared', {
        title: 'Partage explicite',
        body: 'garder une preuve reproductible',
        scope: 'global',
        workspace: 'global'
      })

      configureSessionMemoryEcho(store)

      expect(
        rememberedFacts('conv-shared', 'C:\\Travail\\Autowin OS').map((fact) => fact.title)
      ).toEqual(['Partage explicite'])
      expect(
        rememberedFacts('conv-shared', 'D:\\DevSrc\\ContosoApp').map((fact) => fact.title)
      ).toEqual(['CONTOSO seulement', 'Partage explicite'])
    } finally {
      configureSessionMemoryEcho()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('migre le store v1 sans exposer ses faits non scopes dans un workspace actif', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-memory-v1-'))
    const store = join(root, 'session-memory.json')
    try {
      writeFileSync(
        store,
        JSON.stringify({
          version: 1,
          conversations: [
            {
              id: 'conv-v1',
              facts: [{ title: 'Ancien fait', body: 'workspace inconnu' }],
              evicted: 2
            }
          ]
        })
      )

      configureSessionMemoryEcho(store)

      expect(rememberedFacts('conv-v1')).toHaveLength(1)
      expect(rememberedFacts('conv-v1', 'C:\\Travail\\Autowin OS')).toEqual([])
      expect(evictedCount('conv-v1', 'C:\\Travail\\Autowin OS')).toBe(0)
    } finally {
      configureSessionMemoryEcho()
      rmSync(root, { recursive: true, force: true })
    }
  })
})

const fait = (n: number) => ({ title: `Fait ${n}`, body: `le contenu numéro ${n}` })

describe('l’écho rend ce qui a été retenu — dans CE fil seulement', () => {
  it('un fait déposé est retrouvé au tour suivant', () => {
    noteRemembered('conv-1', fait(1))
    const bloc = sessionMemoryBlock(rememberedFacts('conv-1'))
    expect(bloc).toContain('Fait 1')
    expect(bloc).toContain('le contenu numéro 1')
  })

  it('les fils sont CLOISONNÉS — un autre fil ne voit rien', () => {
    noteRemembered('conv-1', fait(1))
    expect(rememberedFacts('conv-2')).toHaveLength(0)
    expect(sessionMemoryBlock(rememberedFacts('conv-2'))).toBe('')
  })

  it('un meme fil ne laisse pas fuiter les faits d un autre workspace', () => {
    noteRemembered('conv-1', {
      title: 'CONTOSO',
      body: 'fait du depot CONTOSO',
      scope: 'CONTOSO',
      workspace: 'D:\\DevSrc\\ContosoApp'
    })
    noteRemembered('conv-1', {
      title: 'Global',
      body: 'fait partage explicitement',
      scope: 'global',
      workspace: 'global'
    })
    expect(rememberedFacts('conv-1', 'C:\\Travail\\Autowin OS').map((fact) => fact.title)).toEqual([
      'Global'
    ])
  })

  it('sans rien de retenu, AUCUN bloc n’est produit', () => {
    // Un bloc vide laisserait un trou dans le prompt et coûterait des tokens pour rien.
    expect(sessionMemoryBlock(rememberedFacts(undefined))).toBe('')
    expect(sessionMemoryBlock([])).toBe('')
  })

  it('le bloc DIT la mécanique : relisible ici, pas encore partagé', () => {
    noteRemembered('conv-1', fait(1))
    const bloc = sessionMemoryBlock(rememberedFacts('conv-1'))
    expect(bloc).toMatch(/écho local/i)
    expect(bloc).toMatch(/promotion humaine/i)
    // Surtout : ne pas laisser croire que brain_query le trouverait deja.
    expect(bloc).toMatch(/pas encore/i)
  })

  it('un même fait re-déposé ne s’empile pas deux fois', () => {
    noteRemembered('conv-1', fait(1))
    noteRemembered('conv-1', fait(1))
    expect(rememberedFacts('conv-1')).toHaveLength(1)
  })

  it('un fait sans titre ou sans contenu n’entre pas dans l’écho', () => {
    noteRemembered('conv-1', { title: '  ', body: 'du contenu' })
    noteRemembered('conv-1', { title: 'un titre', body: '   ' })
    noteRemembered('', fait(9))
    expect(rememberedFacts('conv-1')).toHaveLength(0)
  })
})

describe('l’écho reste PLAFONNÉ — le robinet de 552 Ko ne se rouvre pas', () => {
  it('au-delà du plafond, les plus anciens sortent', () => {
    for (let n = 1; n <= ECHO_MAX_FACTS + 5; n += 1) noteRemembered('conv-1', fait(n))
    const gardes = rememberedFacts('conv-1')
    expect(gardes).toHaveLength(ECHO_MAX_FACTS)
    // Le plus recent est garde, le premier est sorti.
    expect(gardes.at(-1)?.title).toBe(`Fait ${ECHO_MAX_FACTS + 5}`)
    expect(gardes.some((f) => f.title === 'Fait 1')).toBe(false)
  })

  it('le bloc respecte son plafond de caractères, et DIT ce qu’il a coupé', () => {
    for (let n = 1; n <= ECHO_MAX_FACTS; n += 1) {
      noteRemembered('conv-1', { title: `Fait ${n}`, body: 'x'.repeat(400) })
    }
    const bloc = sessionMemoryBlock(rememberedFacts('conv-1'), 600)
    expect(bloc.length).toBeLessThanOrEqual(700)
    // Une troncature MUETTE ferait croire a une liste complete.
    expect(bloc).toMatch(/non repris/i)
  })

  it('un contenu très long est abrégé dans l’écho — le fait entier vit dans le Brain', () => {
    noteRemembered('conv-1', { title: 'Long', body: 'y'.repeat(2_000) })
    const bloc = sessionMemoryBlock(rememberedFacts('conv-1'))
    expect(bloc).toContain('[…]')
    expect(bloc.length).toBeLessThan(ECHO_MAX_BODY_CHARS + 400)
  })

  it('l’ordre RESTE chronologique dans le bloc rendu', () => {
    noteRemembered('conv-1', fait(1))
    noteRemembered('conv-1', fait(2))
    const bloc = sessionMemoryBlock(rememberedFacts('conv-1'))
    expect(bloc.indexOf('Fait 1')).toBeLessThan(bloc.indexOf('Fait 2'))
  })
})

/**
 * CYCLE 4 DE L'AUDIT — les défauts que deux juges ont trouvés indépendamment, chacun reproduit sur les
 * modules réels avant correction (sorties citées dans le RUN, section CausalHypothesis).
 */
describe('audit cycle 4 — les pertes silencieuses de l’écho', () => {
  it('un fait TROP GROS n’efface pas les autres — il est omis, et l’omission est DITE', () => {
    // Reproduit avant correctif : 7 faits retenus, bloc de longueur 0. Le `break` sautait la boucle, et
    // comme on itere du plus recent au plus ancien, un fait recent hors gabarit effacait tout.
    for (let n = 1; n <= 6; n += 1) noteRemembered('conv-1', fait(n))
    noteRemembered('conv-1', { title: 'T'.repeat(1_600), body: 'corps récent' })
    const bloc = sessionMemoryBlock(rememberedFacts('conv-1'))
    expect(rememberedFacts('conv-1')).toHaveLength(7)
    expect(bloc).not.toBe('')
    expect(bloc).toContain('Fait 1')
    expect(bloc).toContain('Fait 6')
  })

  it('quand RIEN ne tient dans le budget, le bloc le dit au lieu de disparaître', () => {
    noteRemembered('conv-1', { title: 'T'.repeat(500), body: 'x'.repeat(500) })
    const bloc = sessionMemoryBlock(rememberedFacts('conv-1'), 200)
    expect(bloc).toMatch(/non repris/i)
  })

  it('le budget est respecté PIED COMPRIS', () => {
    for (let n = 1; n <= ECHO_MAX_FACTS; n += 1) {
      noteRemembered('conv-1', { title: `Fait ${n}`, body: 'x'.repeat(200) })
    }
    // Assertion DURCIE : elle concédait « <= 700 » pour un budget de 600, donc elle ne pouvait pas voir
    // le depassement de ~61 caracteres du pied.
    for (const budget of [300, 600, 1_500]) {
      expect(sessionMemoryBlock(rememberedFacts('conv-1'), budget).length).toBeLessThanOrEqual(
        budget
      )
    }
  })

  it('les faits évincés par le plafond sont COMPTÉS, pas oubliés', () => {
    for (let n = 1; n <= ECHO_MAX_FACTS + 3; n += 1) noteRemembered('conv-1', fait(n))
    expect(evictedCount('conv-1')).toBe(3)
    const bloc = sessionMemoryBlock(
      rememberedFacts('conv-1'),
      ECHO_MAX_BLOCK_CHARS,
      evictedCount('conv-1')
    )
    expect(bloc).toMatch(/3 fait\(s\) non repris/)
  })

  it('l’éviction de conversations garde l’ACTIVE et jette les mortes', () => {
    // Reproduit avant correctif : `set` sur une cle existante ne change pas sa position dans une Map JS,
    // donc la conversation la plus active — inseree en premier — etait evincee avant 49 fils morts.
    noteRemembered('conv-active', fait(1))
    for (let n = 0; n < 49; n += 1) noteRemembered(`mort-${n}`, fait(n))
    noteRemembered('conv-active', fait(2)) // elle vit toujours
    noteRemembered('conv-nouvelle', fait(3)) // 51ᵉ → une éviction
    expect(rememberedFacts('conv-active').length).toBeGreaterThan(0)
    expect(rememberedFacts('mort-0')).toHaveLength(0)
  })

  it('deux faits de MÊME TITRE : le récent REMPLACE le périmé', () => {
    noteRemembered('conv-1', { title: 'Décision', body: 'on part sur A' })
    noteRemembered('conv-1', { title: 'Décision', body: 'finalement B — A est abandonné' })
    const facts = rememberedFacts('conv-1')
    expect(facts).toHaveLength(1)
    expect(facts[0]?.body).toContain('finalement B')
  })

  it('un fait NON déposé au Brain est retenu ici, et signalé comme tel', () => {
    // Le cas courant : le service Brain est un partage SMB avec 30-40 s de préchauffage. Avant correctif,
    // « retiens ça » avec le serveur eteint ne retenait RIEN — ni durablement, ni dans le fil.
    noteRemembered('conv-1', { title: 'Fait local', body: 'établi ici', state: 'local' })
    const bloc = sessionMemoryBlock(rememberedFacts('conv-1'))
    expect(bloc).toContain('Fait local')
    expect(bloc).toMatch(/non déposé au Brain/)
  })

  it('un fait DÉPOSÉ ne porte pas cette mention — le signal doit DISCRIMINER', () => {
    noteRemembered('conv-1', { title: 'Fait durable', body: 'parti au Brain', state: 'depose' })
    expect(sessionMemoryBlock(rememberedFacts('conv-1'))).not.toMatch(/non déposé/)
  })

  it('la liste rendue est une COPIE — un appelant ne peut pas muter l’écho', () => {
    noteRemembered('conv-1', fait(1))
    const facts = rememberedFacts('conv-1') as RememberedFact[]
    facts.push({ title: 'intrus', body: 'injecté' })
    expect(rememberedFacts('conv-1')).toHaveLength(1)
  })

  it('noteRemembered DIT s’il a pu rattacher le fait', () => {
    expect(noteRemembered('conv-1', fait(1))).toBe(true)
    // Sans conversation, l'appelant doit pouvoir le SAVOIR au lieu de perdre le fait en silence.
    expect(noteRemembered('', fait(2))).toBe(false)
  })
})

describe('câblage — l’écho est réellement alimenté et réellement relu', () => {
  it.each([
    ['le Brain ne répond pas', ''],
    ['le Brain accepte le dépôt', 'jeton']
  ])(
    'remember alimente l’écho depuis le fait VALIDÉ, pas les args bruts : %s',
    async (_cas, jeton) => {
      const racine = mkdtempSync(join(tmpdir(), 'autowin-echo-remember-'))
      configureAutowinAppDataBase(racine)
      // Un Brain muet ne fait pas perdre un fait RECEVABLE : il reste dans l'écho, avec son état.
      vi.stubEnv('AUTOWIN_BRAIN_TOKEN', jeton)
      vi.stubEnv('APPDATA', racine)
      const context = 'C:/brain/inbox/fait.md'
      const signature = createHmac('sha256', 'jeton')
        .update(`autowin-brain\n1\n${context}`, 'utf8')
        .digest('hex')
      vi.stubGlobal('fetch', async () => {
        if (!jeton) throw new Error('service arrêté')
        return new Response(
          JSON.stringify({ service: 'autowin-brain', protocol: 1, context, signature }),
          { status: 200 }
        )
      })
      try {
        const bus = new AppCommandBus(
          { roles: { getBinding: () => ({ model: 'test' }) } } as never,
          () => undefined
        )
        const corps = 'Le contrôle passe sur la copie, jamais sur le dossier partagé.'
        const args = {
          title: 'Contrôle',
          type: 'lesson',
          scope: 'global',
          source: 'session:essai-1'
        }
        await bus.exec(
          'remember',
          { ...args, fact: '', body: corps },
          'conv-1',
          undefined,
          'tour-1'
        )
        expect(rememberedFacts('conv-1')).toEqual([
          expect.objectContaining({
            title: 'Contrôle',
            body: corps,
            state: jeton ? 'depose' : expect.stringMatching(/^(?:inconnu|local)$/u)
          })
        ])
        // Jumeau : un fait refusé à la validation n'entre pas dans l'écho.
        await bus.exec('remember', { ...args, fact: '' }, 'conv-2', undefined, 'tour-2')
        expect(rememberedFacts('conv-2')).toEqual([])
      } finally {
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
        configureAutowinAppDataBase(undefined)
        supprimerArbre(racine)
      }
    }
  )

  it('le tour de chat PORTE réellement l’écho dans son message', () => {
    // Teste la SORTIE de l'assemblage, pas le texte du fichier : un test qui grep le source survit à un
    // câblage cassé. C'est pour cela que l'assemblage a été extrait.
    noteRemembered('conv-1', fait(1))
    const echo = sessionMemoryBlock(rememberedFacts('conv-1'))
    const messages = buildTurnMessages({
      snapshot: { ok: true },
      brainContext: 'CONNAISSANCE RÉCUPÉRÉE:\nquelque chose',
      memoryEcho: echo,
      history: [{ role: 'user', content: 'et donc ?' }]
    })
    expect(messages.join('\n\n')).toContain('Fait 1')
    // Position : apres l'etat et la connaissance recuperee, avant le fil.
    const iEcho = messages.findIndex((m) => m.includes('Fait 1'))
    const iHistoire = messages.findIndex((m) => m.startsWith('UTILISATEUR:'))
    expect(iEcho).toBeGreaterThan(0)
    expect(iEcho).toBeLessThan(iHistoire)
  })

  it('sans écho, le message ne porte AUCUNE entrée vide', () => {
    const messages = buildTurnMessages({
      snapshot: { ok: true },
      brainContext: '',
      memoryEcho: '',
      history: [{ role: 'user', content: 'salut' }]
    })
    expect(messages).toHaveLength(2)
    expect(messages.every((m) => m.trim().length > 0)).toBe(true)
  })

  it('l’écho voyage aussi quand une session CLI est REPRISE — sinon il disparaîtrait', () => {
    // Le cas coûteux : en reprise de session, seul le dernier message est renvoyé. Si l'écho n'y était
    // pas, la mémoire s'évaporerait précisément dans le mode le plus fréquent.
    noteRemembered('conv-1', fait(7))
    const messages = buildTurnMessages({
      snapshot: {},
      brainContext: '',
      memoryEcho: sessionMemoryBlock(rememberedFacts('conv-1')),
      history: [{ role: 'user', content: 'suite' }],
      resumeSessionId: 'sess-42',
      lastUserMessage: 'suite'
    })
    expect(messages.join('\n')).toContain('Fait 7')
  })

  it('l’écho n’entre PAS dans le prompt système — le préfixe doit rester cachable', () => {
    const systemes = (): string[] => {
      const tour = systemeDuTour({
        sendLimits: undefined,
        conversationId: 'conv-1',
        catalog: CATALOG,
        executionWorkspace: () => '',
        projectContext: () => ''
      })
      // Les deux voies d'envoi : commandes en texte, ou servies en outils directs.
      return [tour.system, tour.systemeAvecOutilsDirects(outilsDuChat(CATALOG)).system]
    }
    const sansEcho = systemes()
    noteRemembered('conv-1', fait(1))
    expect(sessionMemoryBlock(rememberedFacts('conv-1'))).toContain('Fait 1')
    expect(systemes()).toEqual(sansEcho)
    expect(buildChatPilotagePrompt([])).not.toMatch(
      /CE QUE TU AS RETENU DANS CETTE CONVERSATION \(/
    )
  })

  it('le prompt distingue les DEUX portées : ce fil, et les autres', () => {
    // Le compte-rendu en deux portées vit dans la description de `remember`, qui part dans les deux
    // chemins : recopiée dans la liste texte, servie telle quelle en outil direct.
    const description = CATALOG.find((c) => c.name === 'remember')!.description
    expect(buildChatPilotagePrompt(CATALOG)).toContain(description)
    const prompt = description
    expect(prompt).toMatch(/DANS CETTE CONVERSATION/)
    expect(prompt).toMatch(/CANDIDAT/)
    // L'honnetete qui manquait : la PORTEE de l'echo. Il est local a ce poste -- mais il SURVIT au
    // redemarrage, car `configureSessionMemoryEcho` relit `session-memory.json` au demarrage
    // (src/main/index.ts). Le prompt annonçait l'inverse et poussait l'utilisateur a redire des
    // faits deja gardes ; la preuve de la relecture vit dans
    // `chat-pilotage-prompt.memoire-survit-au-redemarrage.test.ts`.
    expect(prompt).toMatch(/local à ce poste/i)
    expect(prompt).toMatch(/SURVIT au redémarrage/)
    expect(prompt).not.toMatch(/disparaît si l'application redémarre/)
  })

  /*
   * LES TROIS LIMITES DE L'ÉCHO, à ne pas cacher à l'utilisateur. Quand « À DIRE HONNÊTEMENT » a
   * quitté la consigne pour la description de `remember`, elles ont disparu en route, et aucun test
   * ne les tenait. Chacune est liée au code qui la produit : le store relu au démarrage est ignoré
   * s'il est illisible ou trop gros (`MAX_STORE_BYTES`), le bloc garde `ECHO_MAX_FACTS` faits, et
   * un fait non publié porte la marque que `sessionMemoryBlock` écrit.
   * fix-ok: la description de `remember` avait perdu les trois limites (rouge mesuré sur
   * /illisible ou trop gros/ avant correction) ; la 3e édition ne fait que mettre une ligne en forme.
   * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : une description de `remember` sans l'une des trois
   * limites (celle du run précédent les avait perdues toutes les trois).
   */
  it('la description de `remember` dit les trois limites de l’écho, dans les deux chemins', () => {
    expect(ECHO_MAX_FACTS).toBeGreaterThanOrEqual(10)
    expect(ECHO_MAX_FACTS).toBeLessThanOrEqual(14)
    noteRemembered('conv-limites', { title: 'Fait local', body: 'établi ici', state: 'local' })
    const marque = /\[([^\]]+)\]$/u.exec(
      sessionMemoryBlock(rememberedFacts('conv-limites')).split('\n')[1]
    )
    expect(marque?.[1]).toBe('non déposé au Brain')

    const direct = outilsPublies(
      { catalogue: () => CATALOG, exec: async () => ({ ok: true }) },
      { outils: outilsDuChat(CATALOG), refus: () => '' }
    ).find((o) => o.name === 'remember')!.description
    const texte = buildChatPilotagePrompt(CATALOG)
    for (const chemin of [direct, texte]) {
      expect(chemin).toMatch(/illisible ou trop gros/u)
      expect(chemin).toMatch(/douzaine de faits/u)
      expect(chemin).toContain(`« ${marque![1]} » n’existe QUE dans ce fil`)
    }
  })
})
