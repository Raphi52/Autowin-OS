import { describe, it, expect } from 'vitest'
import {
  citeLeDepot,
  dateDocker,
  dossierNextCite,
  etiquettesDocker,
  genreDeServeur,
  instancesServies,
  lireJsonPowershell,
  rapportTexte
} from './instances-servies.mjs'

/*
 * Situation RÉELLE de conv-400 (12/12/2026), relevée sur le poste : l'icône d'onglet est commitée à
 * 17 h 41 ; l'utilisateur ouvre `next start` sur 3001 (lancé par garde.ps1, compilé à 11 h 49) et la
 * pile Docker (image de 11 h 36). L'agent avait vérifié sur son propre `next dev` (3417), sans rapport.
 */
const DEPOT = 'D:\\uniwork-immo'
const COMMIT = '2026-12-12T16:41:00.000Z'
const PROCESSUS = [
  {
    pid: 26476,
    parent: 1,
    nom: 'powershell.exe',
    ligne: 'powershell.exe -NoProfile -File D:\\uniwork-immo\\.local\\demo\\garde.ps1',
    debut: '2026-12-12T05:09:00.000Z'
  },
  {
    pid: 3928,
    parent: 26476,
    nom: 'cmd.exe',
    ligne: 'cmd.exe /c node scripts\\next-prod.mjs start --port 3001',
    debut: '2026-12-12T10:50:05.000Z'
  },
  {
    pid: 24720,
    parent: 3928,
    nom: 'node.exe',
    ligne: 'node scripts\\next-prod.mjs start --hostname 127.0.0.1 --port 3001',
    debut: '2026-12-12T10:50:05.000Z'
  },
  {
    pid: 11064,
    parent: 24720,
    nom: 'node.exe',
    ligne:
      '"C:\\Program Files\\nodejs\\node.exe" D:\\uniwork-immo\\frontend\\node_modules\\next\\dist\\bin\\next start --hostname 127.0.0.1 --port 3001',
    debut: '2026-12-12T10:50:06.000Z'
  },
  {
    pid: 15208,
    parent: 9000,
    nom: 'python.exe',
    ligne: 'python -m uvicorn app.main:app --app-dir backend --port 8000',
    debut: '2026-12-12T05:25:43.000Z'
  },
  {
    pid: 9000,
    parent: 26476,
    nom: 'cmd.exe',
    ligne: 'cmd /c python -m uvicorn app.main:app >> .local\\demo\\api.log',
    debut: '2026-12-12T05:25:43.000Z'
  },
  {
    pid: 18728,
    parent: 1,
    nom: 'node.exe',
    ligne: '"node" "D:\\Autowin\\node_modules\\electron-vite\\bin\\electron-vite.js" dev',
    debut: '2026-12-11T16:24:25.000Z'
  },
  {
    pid: 5555,
    parent: 1,
    nom: 'node.exe',
    ligne:
      'node D:\\uniwork-immo-ancien\\frontend\\node_modules\\next\\dist\\bin\\next dev --port 3002',
    debut: '2026-12-12T17:00:00.000Z'
  },
  {
    pid: 7777,
    parent: 1,
    nom: 'node.exe',
    ligne: 'node D:\\uniwork-immo\\frontend\\node_modules\\next\\dist\\bin\\next dev --port 3000',
    debut: '2026-12-12T09:00:00.000Z'
  }
]
const ECOUTES = [
  { port: 3001, adresse: '127.0.0.1', pid: 11064 },
  { port: 8000, adresse: '127.0.0.1', pid: 15208 },
  { port: 5173, adresse: '::1', pid: 18728 },
  { port: 3002, adresse: '127.0.0.1', pid: 5555 },
  { port: 3000, adresse: '127.0.0.1', pid: 7777 }
]
const CONTENEURS = [
  {
    nom: 'uniwork-immo-frontend-1',
    image: 'uniwork-immo/frontend:local',
    etiquettes: etiquettesDocker(
      'com.docker.compose.project.working_dir=D:\\uniwork-immo\\infra,com.docker.compose.project=uniwork-immo'
    ),
    ports: '',
    imageCreee: '2026-12-12T10:30:00.000Z'
  },
  {
    nom: 'uniwork-immo-api-1',
    image: 'uniwork-immo/backend:local',
    etiquettes: etiquettesDocker(
      'com.docker.compose.project.working_dir=C:\\Users\\User\\Projets\\uniwork-immo\\infra,com.docker.compose.project=uniwork-immo'
    ),
    ports: '',
    imageCreee: '2026-12-12T00:40:00.000Z'
  },
  {
    nom: 'autre-db-1',
    image: 'postgres:16',
    etiquettes: etiquettesDocker(
      'com.docker.compose.project.working_dir=D:\\autre\\infra,com.docker.compose.project=autre'
    ),
    ports: '127.0.0.1:5432->5432/tcp',
    imageCreee: '2026-01-01T00:00:00.000Z'
  }
]
const buildNext = (dossier) =>
  dossier.toLowerCase() === 'd:\\uniwork-immo\\frontend' ? '2026-12-12T10:49:00.000Z' : null

function instancesDuJour() {
  return instancesServies({
    depot: DEPOT,
    dernierCommit: COMMIT,
    ecoutes: ECOUTES,
    processus: PROCESSUS,
    conteneurs: CONTENEURS,
    buildNext
  })
}

describe('instances qui servent un dépôt', () => {
  it('nomme le next start de 3001 PÉRIMÉ : compilé avant le commit, lancé par le gardien', () => {
    const i = instancesDuJour().find((x) => x.adresse === 'http://127.0.0.1:3001')
    expect(i).toMatchObject({
      genre: 'compilée',
      etat: 'périmée',
      contenuDu: '2026-12-12T10:49:00.000Z'
    })
    expect(i.lanceur).toContain('garde.ps1')
  })

  it('nomme le conteneur Docker du dépôt PÉRIMÉ, et signale celui construit depuis un autre dossier', () => {
    const toutes = instancesDuJour()
    expect(toutes.find((x) => x.commande.includes('uniwork-immo-frontend-1'))).toMatchObject({
      genre: 'image',
      etat: 'périmée'
    })
    const api = toutes.find((x) => x.commande.includes('uniwork-immo-api-1'))
    expect(api.etat).toBe('autre dossier')
    expect(api.lanceur).toContain('C:\\Users\\User\\Projets\\uniwork-immo')
  })

  /* Contrôles négatifs : rien de faux ne doit sortir. */
  it('un serveur à chaud du dépôt est à jour, quel que soit son âge', () => {
    expect(instancesDuJour().find((x) => x.adresse === 'http://127.0.0.1:3000')).toMatchObject({
      genre: 'à chaud',
      etat: 'à jour'
    })
  })

  it('ignore les serveurs d’un autre dépôt, même au nom voisin', () => {
    const adresses = instancesDuJour().map((x) => x.adresse)
    expect(adresses).not.toContain('http://::1:5173')
    expect(adresses).not.toContain('http://127.0.0.1:3002')
    expect(instancesDuJour().some((x) => x.commande.includes('autre-db-1'))).toBe(false)
  })

  it('rattache un serveur sans chemin dans sa commande par son lanceur (uvicorn ← garde.ps1)', () => {
    const api = instancesDuJour().find((x) => x.adresse === 'http://127.0.0.1:8000')
    expect(api?.lanceur).toContain('garde.ps1')
  })

  /* Faux positif relevé au premier passage sur le poste : la base et l'API sortaient « PÉRIMÉE ». */
  it('un serveur non reconnu (API sans --reload, base) est inconnu, pas périmé', () => {
    expect(instancesDuJour().find((x) => x.adresse === 'http://127.0.0.1:8000')?.etat).toBe(
      'inconnu'
    )
  })

  it('un next start se compare au dernier commit de SON dossier', () => {
    const avec = (commitFrontend) =>
      instancesServies({
        depot: DEPOT,
        dernierCommit: COMMIT,
        ecoutes: [{ port: 3001, adresse: '127.0.0.1', pid: 11064 }],
        processus: PROCESSUS,
        conteneurs: [],
        buildNext,
        commitDuDossier: () => commitFrontend
      })[0].etat
    expect(avec('2026-12-12T09:00:00.000Z')).toBe('à jour') // le commit récent ne touchait pas le frontend
    expect(avec('2026-12-12T16:41:00.000Z')).toBe('périmée')
  })

  it('un serveur compilé APRÈS le commit est à jour', () => {
    const [i] = instancesServies({
      depot: DEPOT,
      dernierCommit: COMMIT,
      ecoutes: [{ port: 3001, adresse: '127.0.0.1', pid: 11064 }],
      processus: PROCESSUS.map((p) =>
        p.pid === 11064 ? { ...p, debut: '2026-12-12T17:10:38.000Z' } : p
      ),
      conteneurs: [],
      buildNext: () => '2026-12-12T17:09:00.000Z'
    })
    expect(i.etat).toBe('à jour')
  })

  it('le rapport dit quoi faire d’une instance périmée', () => {
    const texte = rapportTexte(DEPOT, COMMIT, instancesDuJour())
    expect(texte).toMatch(/PÉRIMÉE\s+http:\/\/127\.0\.0\.1:3001/)
    expect(texte).toContain('recompile puis relance')
  })
})

describe('lectures élémentaires', () => {
  it('cite le dépôt sans la casse ni le sens des barres, jamais un préfixe', () => {
    expect(citeLeDepot('node d:/UNIWORK-IMMO/frontend/x', DEPOT)).toBe(true)
    expect(citeLeDepot('node D:\\uniwork-immo-ancien\\x', DEPOT)).toBe(false)
    expect(citeLeDepot(null, DEPOT)).toBe(false)
  })

  it('classe les serveurs', () => {
    expect(genreDeServeur('node next start --port 3001')).toBe('compilée')
    expect(genreDeServeur('node scripts\\next-prod.mjs start')).toBe('compilée')
    expect(genreDeServeur('node ...\\next\\dist\\bin\\next dev')).toBe('à chaud')
    expect(genreDeServeur('node.exe scripts/dev-rapide.mjs')).toBe('à chaud')
    expect(genreDeServeur('python -m uvicorn app.main:app --reload')).toBe('à chaud')
    expect(genreDeServeur('python -m uvicorn app.main:app')).toBe('inconnu')
  })

  it('trouve le dossier Next et lit les dates Docker', () => {
    expect(
      dossierNextCite(
        '"node.exe" D:\\uniwork-immo\\frontend\\node_modules\\next\\dist\\bin\\next start'
      )
    ).toBe('D:\\uniwork-immo\\frontend')
    expect(dateDocker('2026-12-12 18:11:54 +0100 CET')).toBe('2026-12-12T17:11:54.000Z')
  })
})

/*
 * La ligne de commande d'un agent porte des guillemets « “ » et des puces. Dans la page de code de la
 * console, « “ » devient un « " » que rien n'échappe : le JSON se coupait et le script plantait.
 */
describe.runIf(process.platform === 'win32')('lecture des processus du poste', () => {
  it('une ligne de commande à guillemets courbes, puce et accents se lit telle quelle', () => {
    const codes = [...'“été” • 日本'].map((c) => c.codePointAt(0))
    expect(
      lireJsonPowershell(
        `@{ligne=(-join [char[]]@(${codes.join(',')}))} | ConvertTo-Json -Compress`
      )
    ).toEqual({ ligne: '“été” • 日本' })
  })
})
