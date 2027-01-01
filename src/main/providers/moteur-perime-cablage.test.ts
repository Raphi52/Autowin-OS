import { mkdtempSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { observerLeMoteur } from '../app/observer-les-sources'
import {
  affectations,
  appels,
  auChargement,
  chercher,
  lireLeCode
} from '../app/structure-du-code.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { registerModelesEtTopologieIpc } from '../ipc/chat-modeles-et-topologie'
import { apiDeLInterface } from '../ipc/pont-relie.test-helpers'

vi.mock('electron', async () => (await import('../ipc/pont-relie.test-helpers')).electronRelie())
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))
// Les canaux voisins, posés par la même fonction, ont leurs propres tests.
vi.mock('../ipc/profiles', () => ({ registerProfilesIpc: vi.fn() }))
vi.mock('../ipc/topology', () => ({ registerTopologyIpc: vi.fn() }))
vi.mock('../ipc/roles', () => ({ registerRolesIpc: vi.fn() }))
vi.mock('../ipc/models', () => ({ registerModelsIpc: vi.fn() }))
vi.mock('../ipc/fabric', () => ({ registerFabricIpc: vi.fn() }))
vi.mock('../ipc/capabilities', () => ({ registerCapabilitiesIpc: vi.fn() }))
vi.mock('../ipc/workflow-profiles', () => ({ registerWorkflowProfilesIpc: vi.fn() }))
vi.mock('../workflow/workflow-profiles', async (original) => ({
  ...(await original<typeof import('../workflow/workflow-profiles')>()),
  seedDefaultWorkflows: () => ({ profiles: [], activeId: null })
}))

/**
 * L'OBSERVATION RÉELLE, et le CÂBLAGE — la décision pure est testée à part
 * (`src/shared/moteur-perime.test.ts`).
 *
 * Une fonction que personne n'appelle ne garde rien : ce dépôt a déjà payé ce défaut (six sites de
 * gate dont deux branchés). Le câblage est donc joué : l'interface DEMANDE, le moteur RÉPOND.
 */

const ancien = 1_700_000_000
const recent = 1_700_100_000

const bacs: string[] = []
afterEach(() => {
  for (const racine of bacs.splice(0)) supprimerArbre(racine)
})
function bac(): string {
  const racine = mkdtempSync(join(tmpdir(), 'moteur-'))
  bacs.push(racine)
  mkdirSync(join(racine, 'src', 'main'), { recursive: true })
  mkdirSync(join(racine, 'src', 'renderer', 'src'), { recursive: true })
  return racine
}

function ecrire(racine: string, relatif: string, secondes: number): void {
  const chemin = join(racine, relatif)
  writeFileSync(chemin, '// contenu', 'utf8')
  utimesSync(chemin, secondes, secondes)
}

describe('l’observation des sources du moteur', () => {
  it('signale une source du moteur écrite après le démarrage', async () => {
    const racine = bac()
    ecrire(racine, join('src', 'main', 'index.ts'), recent)

    const etat = await observerLeMoteur(racine, ancien * 1000, false)

    expect(etat.perime).toBe(true)
    expect(etat.fichier).toBe('src/main/index.ts')
  })

  it('IGNORE le renderer — lui est rechargé à chaud, le signaler serait FAUX', async () => {
    // Le bord qui décide de la crédibilité de l'avertissement : si toucher un composant d'interface
    // criait « moteur périmé », l'avertissement se déclencherait en permanence et cesserait d'être lu.
    const racine = bac()
    ecrire(racine, join('src', 'renderer', 'src', 'App.tsx'), recent)

    expect((await observerLeMoteur(racine, ancien * 1000, false)).perime).toBe(false)
  })

  it('IGNORE les tests — écrire un test ne périme aucun moteur', async () => {
    const racine = bac()
    ecrire(racine, join('src', 'main', 'quelque-chose.test.ts'), recent)

    expect((await observerLeMoteur(racine, ancien * 1000, false)).perime).toBe(false)
  })

  it('en PACKAGÉ, ne signale jamais rien — il n’y a pas de sources à comparer', async () => {
    const racine = bac()
    ecrire(racine, join('src', 'main', 'index.ts'), recent)

    expect((await observerLeMoteur(racine, ancien * 1000, true)).perime).toBe(false)
  })

  it('un dossier absent ne devient pas un avertissement', async () => {
    // S'abstenir plutôt qu'affirmer : l'absence de sources n'est pas une preuve de péremption.
    expect(
      (await observerLeMoteur(join(tmpdir(), 'nexiste-pas-du-tout'), ancien * 1000, false)).perime
    ).toBe(false)
  })
})

describe('le câblage jusqu’au pied de page', () => {
  /** Le menu demande l'état, par le vrai pont et le vrai canal, à une app partie à `demarrage`. */
  async function demanderDepuisLeMenu(demarrage: number, emballee = false): Promise<unknown> {
    const racine = bac()
    ecrire(racine, join('src', 'main', 'index.ts'), recent)
    Object.assign(app, { getAppPath: () => racine, isPackaged: emballee })
    registerModelesEtTopologieIpc({
      demarrageDuMoteurMs: demarrage * 1000,
      os: { setActiveWorkflow: vi.fn() },
      broadcast: vi.fn()
    } as never)
    return (await apiDeLInterface()).etatDuMoteur!()
  }

  it('le menu apprend qu’une source est plus récente que le démarrage', async () => {
    expect(await demanderDepuisLeMenu(ancien)).toMatchObject({
      perime: true,
      fichier: 'src/main/index.ts'
    })
  })

  it('jumeaux — app partie après la source, ou app installée : rien à signaler', async () => {
    expect(await demanderDepuisLeMenu(recent + 1)).toMatchObject({ perime: false })
    expect(await demanderDepuisLeMenu(ancien, true)).toMatchObject({ perime: false })
  })

  it('l’instant de démarrage est figé UNE FOIS, au chargement — pas relu à chaque appel', () => {
    // Relu à chaque demande, il comparerait les sources à l'instant présent : tout paraîtrait à jour.
    const index = lireLeCode('src/main/index.ts')
    const [instant, ...autres] = chercher(index, ts.isVariableDeclaration).filter(
      (variable) => variable.name.getText() === 'demarrageDuMoteurMs'
    )
    expect(autres).toEqual([])
    expect(auChargement(instant!)).toBe(true)
    expect(appels(instant!, 'Date.now')).toHaveLength(1)
    expect(affectations(index, 'demarrageDuMoteurMs')).toEqual([])
    // Le contexte remis aux canaux porte cet instant, pas un calcul refait.
    const remis = chercher(index, ts.isShorthandPropertyAssignment).filter(
      (propriete) => propriete.name.text === 'demarrageDuMoteurMs'
    )
    const nommes = chercher(index, ts.isPropertyAssignment).filter(
      (propriete) => propriete.name.getText() === 'demarrageDuMoteurMs'
    )
    expect(remis.length + nommes.length).toBe(1)
    for (const propriete of nommes)
      expect(propriete.initializer.getText()).toBe('demarrageDuMoteurMs')
  })

  it('le menu porte l’avertissement', () => {
    // Son comportement (relecture, bouton, silence quand tout est sain) :
    // `src/renderer/src/components/AvertissementMoteur.test.tsx`.
    const ecran = lireLeCode('src/renderer/src/App.tsx')
    const poses = chercher(
      ecran,
      (n): n is ts.JsxOpeningLikeElement =>
        ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)
    ).filter((balise) => balise.tagName.getText() === 'AvertissementMoteur')
    expect(poses).toHaveLength(1)
  })
})
