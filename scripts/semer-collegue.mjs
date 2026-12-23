/**
 * UN FAUX COLLÈGUE DANS L'INSTANCE CACHÉE : `ui-capture.mjs --collegue` montre son menu, sa liste et ses fils.
 *
 * L'instance de capture démarre sans dossier partagé : le menu des personnes, la liste d'un collègue et
 * son fil ouvert n'y existent pas, et un changement de ces écrans ne se voyait sur aucune capture. Ce
 * module pose dans les données de l'INSTANCE un dossier partagé local, avec un collègue inventé, et le
 * réglage qui y mène. Le vrai partage n'est ni lu ni écrit : les fils que l'instance y recopie restent
 * dans ce dossier local, retiré après la capture.
 *
 * AUCUN AGENT NE PART : par défaut, l'app lance sans rien demander la demande d'un collègue. L'instance
 * reçoit donc toujours le réglage inverse (`toutAccepter: false`) : la demande de `--collegue demande`
 * attend à l'écran, et l'instance de capture n'appelle aucun modèle.
 *
 * Les formats sont ceux de `src/shared/fils-partages.ts`, qu'un script Node ne charge pas ;
 * `semer-collegue.test.mjs` passe les fichiers écrits par les vrais lecteurs de l'app.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

/** Même nom que `FICHIER_DU_REGLAGE` (src/main/board/board-dossier.ts). */
export const REGLAGE_DU_PARTAGE = 'board-dossier.json'
/** Même nom que `FICHIER_DES_COMPTES_AUTORISES` (src/main/board/demandes-entre-postes.ts). */
export const REGLAGE_DES_DEMANDES = 'demandes-autorisees.json'
/** Le dossier partagé local, sous la racine de données de l'instance. */
export const PARTAGE_DE_CAPTURE = 'partage-de-capture'
/** Le compte du faux collègue : `[data-testid="chat-collegue-camille.martin"]` le choisit dans le menu. */
export const COMPTE_DU_COLLEGUE = 'camille.martin'

const PROJET = { cle: 'boutique', libelle: 'Boutique en ligne' }
const FILS = [
  {
    id: 'conv-41',
    titre: 'Refaire la page de paiement',
    minutes: 4,
    modele: { provider: 'claude', model: 'claude-sonnet-4-6', reasoningEffort: 'high' },
    compte: 'compte-2',
    echanges: [
      ['Le bouton « Payer » reste gris après un code promo.', 'Corrigé : le total est relu.'],
      ['Et sur téléphone ?', 'Vérifié sur **trois tailles** d’écran, le bouton répond partout.']
    ]
  },
  {
    id: 'conv-38',
    titre: 'Importer le catalogue du fournisseur et ranger les articles par famille',
    minutes: 95,
    echanges: [['Importe le fichier de mars.', '1 240 articles importés, 3 écartés.']]
  },
  {
    id: 'conv-35',
    titre: 'Relances des paniers abandonnés',
    minutes: 60 * 26,
    echanges: [['Prépare le mail de relance.', 'Le brouillon est prêt.']]
  }
]

/** Les fichiers du partage, par chemin relatif au dossier partagé. Pure. */
export function fichiersDuCollegue(maintenant = Date.now()) {
  const date = (minutes) => new Date(maintenant - minutes * 60_000).toISOString()
  const poste = { compte: COMPTE_DU_COLLEGUE, nom: 'Camille' }
  const index = {
    format: 'autowin-fils/1',
    poste,
    enregistreA: date(0),
    quota: { restant: 62, fenetre: '5 h', recharge: date(-150), mesureA: date(2) },
    modeleParDefaut: { provider: 'claude', model: 'claude-sonnet-4-6', reasoningEffort: 'medium' },
    comptes: {
      comptes: [
        { id: 'compte-1', nom: 'Compte 1', offre: 'max' },
        { id: 'compte-2', nom: 'Équipe', offre: 'team' }
      ],
      actif: 'compte-1'
    },
    fournisseurs: ['claude'],
    fils: FILS.map((f) => ({
      conversationId: f.id,
      titre: f.titre,
      projet: PROJET,
      derniereActivite: date(f.minutes),
      nbMessages: f.echanges.length * 2,
      ...(f.modele ? { modele: f.modele } : {}),
      ...(f.compte ? { compte: f.compte } : {})
    }))
  }
  const fils = FILS.map((f) => ({
    format: 'autowin-fils/1',
    conversationId: f.id,
    titre: f.titre,
    projet: PROJET,
    poste,
    enregistreA: date(0),
    messages: f.echanges.flatMap(([demande, reponse], rang) => [
      { id: `${f.id}-q${rang}`, role: 'user', texte: demande, date: date(f.minutes + 2) },
      { id: `${f.id}-r${rang}`, role: 'assistant', texte: reponse, date: date(f.minutes) }
    ])
  }))
  const dossier = join(COMPTE_DU_COLLEGUE, 'fils')
  return Object.fromEntries([
    [join(dossier, 'index.json'), index],
    ...fils.map((f) => [join(dossier, `${f.conversationId}.json`), f])
  ])
}

/** La demande qu'il me fait, dans le fil affiché ou dans un fil neuf de son projet. */
const demandeDuCollegue = (moi, conversationId, maintenant) => ({
  format: 'autowin-demande/1',
  id: 'demande-1',
  de: { compte: COMPTE_DU_COLLEGUE, nom: 'Camille' },
  a: moi,
  creeA: new Date(maintenant - 60_000).toISOString(),
  texte: 'Peux-tu relire la page de paiement avant que je la mette en ligne ?',
  cible: conversationId ? { conversationId } : { nouveauFil: { projet: PROJET.cle } }
})

/**
 * Pose le faux collègue dans `destination`, la racine de données de l'instance ; avec `demande`, il
 * attend aussi mon accord pour écrire dans `conversationId` (ou un fil neuf). Un réglage de partage
 * déjà là n'est jamais remplacé : il mènerait la capture vers le vrai partage, ou en effacerait le choix.
 */
export function semerCollegue(
  destination,
  { demande = false, conversationId, moi = userInfo().username, maintenant = Date.now() } = {}
) {
  const reglage = join(destination, REGLAGE_DU_PARTAGE)
  if (existsSync(reglage)) return { ok: false, echec: `partage-deja-regle(${reglage})` }
  const partage = join(destination, PARTAGE_DE_CAPTURE)
  const fichiers = fichiersDuCollegue(maintenant)
  if (demande)
    fichiers[join(COMPTE_DU_COLLEGUE, 'envois', moi, 'demande-1.json')] = demandeDuCollegue(
      moi,
      conversationId,
      maintenant
    )
  mkdirSync(destination, { recursive: true })
  // Avant toute demande : sans ce réglage, elle partirait vers un vrai modèle.
  writeFileSync(
    join(destination, REGLAGE_DES_DEMANDES),
    JSON.stringify({ comptes: [], toutAccepter: false }),
    'utf8'
  )
  for (const [relatif, contenu] of Object.entries(fichiers)) {
    const fichier = join(partage, relatif)
    mkdirSync(join(fichier, '..'), { recursive: true })
    writeFileSync(fichier, JSON.stringify(contenu), 'utf8')
  }
  writeFileSync(reglage, JSON.stringify({ dossier: partage }), 'utf8')
  return { ok: true, partage }
}

/** Retire ce que `semerCollegue` a posé, et les fils que l'instance a recopiés à côté. */
export function retirerCollegue(destination) {
  rmSync(join(destination, REGLAGE_DU_PARTAGE), { force: true })
  rmSync(join(destination, REGLAGE_DES_DEMANDES), { force: true })
  rmSync(join(destination, PARTAGE_DE_CAPTURE), { recursive: true, force: true })
}
