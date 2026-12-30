import '../fichiers/disque-en-memoire.test-helpers'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { composerMessageDeReprise } from '../chat/reprise-fil-apres-quota'
import { ENTETE_REPRISE_AUTOMATIQUE } from '../chat/relance-taches-de-fond'
import { tacheAvecLectureRetenue } from '../chat/deux-lectures'
import { cibleDUneRelance } from '../../shared/relance-sans-objet'
import { AppCommandBus } from './commands'
import { convRunsRoot } from '../runs/conv-runs'

/**
 * UNE REPRISE ELLIPTIQUE NE DOIT PAS FAIRE PERDRE LA CIBLE.
 *
 * DEFAUT MESURE, present dans main jusqu'au 2026-08-26 : `authoritativeTask` valait
 * `suppliedRootTask ?? delegatedTask`. Quand l'utilisateur relance par « vas-y » ou « fais un truc
 * parfait », le prompt racine EST cette phrase vague — et la cible contextualisee produite par le
 * pilote etait purement JETEE. L'orchestrateur partait donc reparer la phrase elle-meme au lieu du
 * sujet discute juste avant (cas d'origine).
 *
 * LE CORRECTIF NE RETIRE RIEN : le prompt racine reste l'autorite, on lui AJOUTE la cible
 * contextualisee. Un faux positif coute donc une ligne de contexte en trop, jamais une cible
 * perdue — le seul sens dans lequel se tromper soit acceptable.
 *
 * Recupere du bureau `autowin/recovery/run-489427ba0379-1` (2026-08-18), qui portait la version la
 * plus complete de deux tentatives. Ses tests ne pouvaient pas etre repris tels quels : leur fichier
 * importait `rangerDansDossier`, une fonction d'un chantier voisin jamais publie.
 */
function osDouble(): {
  os: ConstructorParameters<typeof AppCommandBus>[0]
  calls: { lastTask?: string }
} {
  const calls: { lastTask?: string } = {}
  const os = {
    executionWorkspace: process.cwd(),
    conversations: {
      get: () => undefined,
      listAvecMessages: () => [],
      listAvecTexte: () => [],
      attachRun: () => undefined
    },
    registry: { ids: () => ['claude'] },
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 }),
    runTask: async (task: string) => {
      calls.lastTask = task
      return { ok: true }
    }
  }
  return { os: os as never, calls }
}

const CIBLE = 'Preserver la cible contextualisee quand une reprise utilisateur est elliptique.'

async function lancer(rootTask: string, convId = 'conv-reprise'): Promise<string | undefined> {
  const { os, calls } = osDouble()
  await new AppCommandBus(os, () => {}).exec(
    'orchestrate',
    { task: CIBLE, phase: 'build', rootTask },
    convId
  )
  return calls.lastTask
}

// fix-ok: `rootNeedsContext` ne reconnaissait qu'une relance : un message composé par Autowin devenait
// la tâche du run, ce que ces tests rendaient rouge avant `estUneRepriseAutomatique`.
describe('reprise automatique — le run garde la cible donnée par le modèle (conv-1423)', () => {
  it('le message de reprise après quota ne devient pas la tâche du run', async () => {
    const message = composerMessageDeReprise()
    const envoye = await lancer(message)

    expect(envoye).toContain(CIBLE)
    expect(envoye).not.toBe(message)
  })

  it('la reprise d’une tâche de fond non plus : Autowin l’a composée, pas l’utilisateur', async () => {
    const envoye = await lancer(`${ENTETE_REPRISE_AUTOMATIQUE} Ton tour précédent s’est terminé.`)

    expect(envoye).toContain(CIBLE)
  })

  it('jumeau : une vraie demande qui cite ces mots reste la tâche, sans cible ajoutée', async () => {
    const demande = 'explique pourquoi « [Reprise automatique] » apparaît dans le fil conv-12'
    expect(await lancer(demande)).toBe(demande)
  })
})

describe('reprise elliptique — la cible contextualisée survit', () => {
  for (const vague of [
    'fais un truc parfait',
    'vas-y',
    'finis ca une bonne fois pour toutes',
    "fais ce qu'il faut pour que ca fasse ca la prochaine fois"
  ]) {
    it(`« ${vague} » transporte la cible au lieu de l’écraser`, async () => {
      const envoye = await lancer(vague)

      expect(envoye).toContain(vague)
      expect(envoye).toContain(CIBLE)
      expect(envoye).not.toBe(vague)
    })
  }

  /*
   * LES RELANCES REELLEMENT TAPEES (saisies-utilisateur.jsonl, releve du 2026-10-14) : « reprend »
   * 90 fois, « go » 28, « reprendre » 9, « vazy » 9, « finis » 5, « lance le » / « relance le » /
   * « lancer terrain. » 3 chacun. Seuls « go » et « vas-y » etaient reconnus : 30 RUN.md portaient
   * l'objectif « reprend » et 23 « lancer terrain. », sans la cible du pilote — et le dossier
   * « reprend-… » faisait rouvrir un run ouvert d'un autre sujet (`reuseOrCreateConvRun` apparie
   * sur le texte de la tache).
   */
  for (const relance of [
    'reprend',
    'reprendre',
    'Reprends.',
    'reprend pardon',
    'vazy',
    'continue',
    'ok',
    'oui',
    'finis',
    'lance le',
    'relance le',
    'lancer terrain.',
    'lancer frame.',
    'lancer la phase suivante.',
    'Reprendre le travail arrêté — corriger la cause nommée ci-dessus, puis relancer la même demande.'
  ]) {
    it(`la relance « ${relance} » garde la cible du pilote`, async () => {
      const envoye = await lancer(relance)

      expect(envoye).toContain(CIBLE)
      expect(envoye).not.toBe(relance)
    })
  }

  it('« reprend » : RUN.md porte la cible, le dossier ne s’appelle plus « reprend-<horodatage> »', async () => {
    // Conversation propre a ce test : son dossier ne contient que le run qu'il vient de creer.
    const convId = `conv-reprise-runmd-${process.pid}-${Date.now().toString(36)}`
    const dossierConv = join(convRunsRoot(), convId)
    try {
      await lancer('reprend', convId)

      const workspaces = readdirSync(dossierConv)
      expect(workspaces).toHaveLength(1)
      expect(workspaces[0]).not.toMatch(/^reprend-[a-z0-9]+-workspace$/)
      const md = readFileSync(join(dossierConv, workspaces[0], 'RUN.md'), 'utf8')
      const besoin = md.match(/## Besoin\s*\n([\s\S]*?)\n\s*\*\*Critere de succes/i)?.[1] ?? ''
      expect(besoin).toContain(CIBLE)
    } finally {
      rmSync(dossierConv, { recursive: true, force: true })
    }
  })

  for (const nomme of [
    'reprends le découpage de src/main/index.ts : extrais runPilotChat vers src/main/chat/run-pilot-chat.ts',
    'lance le terrain sur le contrôleur arena-audit et prépare le test qui doit sortir rouge',
    'relance le service du brain, puis vérifie que /query et /ingest répondent à nouveau.',
    'ok pardon reprend : ajouter /ingest à la source hermes-brain puis réinstaller',
    'continue d’attendre et donne-moi les résultats des 4 répliques'
  ]) {
    it(`une relance qui NOMME son objet reste intacte : « ${nomme.slice(0, 40)}… »`, async () => {
      expect(await lancer(nomme)).toBe(nomme)
    })
  }

  /*
   * LE RENVOI GLOBAL (2026-12-30) : « enchaine tout dans un lot » renvoie à tout ce qui vient d'être
   * discuté sans le nommer. Le run ne recevait que ces mots ; les décisions du fil étaient perdues.
   */
  for (const renvoi of [
    'enchaine tout dans un lot',
    'lance le lot apres',
    'Enchaîne tout.',
    'ok fais tout en un seul lot stp',
    'fais le reste'
  ]) {
    it(`« ${renvoi} » transporte la cible du pilote`, async () => {
      const envoye = await lancer(renvoi)

      expect(envoye).toContain(renvoi)
      expect(envoye).toContain(CIBLE)
    })
  }

  for (const relance of ['enchaine tout dans un lot', 'go']) {
    it(`« ${relance} » suivi de la compréhension annoncée reste une relance`, async () => {
      const recue = tacheAvecLectureRetenue(
        relance,
        'Tout faire dans un seul lot.',
        'Un seul geste.'
      )
      const envoye = await lancer(recue)

      expect(envoye).toContain(recue)
      expect(envoye).toContain(CIBLE)
      expect(cibleDUneRelance(envoye ?? '')).toBe(CIBLE)
    })
  }

  for (const nomme of [
    'relance le projet apres',
    'fais tout en hdesk aussi',
    'enchaine les tests de la sauvegarde',
    'le bouton enchainement auto on marche pas',
    'tout dans un lot',
    'supprime le reste'
  ]) {
    it(`« ${nomme} » nomme son objet ou ne lance rien : intact`, async () => {
      expect(await lancer(nomme)).toBe(nomme)
    })
  }

  it('une demande nommée suivie de la compréhension reste seule maîtresse du run', async () => {
    const recue = tacheAvecLectureRetenue('corrige la fuite du planificateur', 'Corriger la fuite.')
    expect(await lancer(recue)).toBe(recue)
  })

  it('un objectif NOMMÉ reste intact — le contexte ne s’y invite pas', async () => {
    // L'entree qui doit faire echouer une detection trop large : si la regex mordait ici, tout
    // prompt racine se verrait accoler la cible du modele, et l'autorite du prompt utilisateur
    // serait diluee a chaque tour.
    const nomme = 'corrige la fuite de memoire du planificateur'
    const envoye = await lancer(nomme)

    expect(envoye).toBe(nomme)
  })
})
