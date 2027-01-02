// Groupe de commandes « fils de conversation et tri des travaux », sorti de AppCommandBus.run (lot 2).
// Les membres du bus lus ici sont publics et marqués @internal : ce module fait partie du bus.
import type { AppCommandBus } from './commands'
import { modeleEffectifSousAgents } from '../chat/modele-de-conversation'
import { entierEnvoye, listeEnvoyee, booleenEnvoye } from './arguments'
import { TRANCHE_MESSAGE_LU } from './catalogue'
import { ceQuiAEteFait, type CeQuiAEteFait } from './ce-qui-a-ete-fait'
import { titreDeConversationDemandee, conversationRecenteEquivalente } from '../conversations/conversation-demandee'
import { collectAutowinKaizenEvidence, PLAFONDS_AMPLES } from '../kaizen/autowin-kaizen-context'
import { paginerDossier, dedupliquerDossier, resumerAppelsOutils } from '../kaizen/retrospective-compacte'
import { porteDesPiecesJointes, referencesDesPiecesJointes, type ReferenceDePieceJointe } from '../store/pieces-jointes-orchestration'
import { questionPoseeDuMessage, type QuestionPosee } from '../chat/question-posee'
import { CARACTERES_MAX_RESULTAT_COMMANDE } from '../chat/resultat-de-commande-borne'
import { clampMiddle } from '../verify/evidence-digest'
import { LOT_SUPPRESSION_MAX } from '../store/conversations'
import { tmpdir } from 'node:os'
import { copieOuTravailleLeFil, dossierDuFilOuvertPar } from '../conversations/bascule-dossier-conversation'
import { autorisationDuFil } from '../git/git-apres-fil'
import { racineDeLApplication } from '../profil/identite-entreprise'
import { FICHIER_DU_PROJET } from '../../shared/fiche-projet'
import {
  annoncerLaNaissance,
  emplacementsPossibles,
  faireNaitreLeProjet,
  phraseDeNaissance
} from '../projets/naissance-du-projet'
import { consigneDEclaircir } from '../board/suite-des-quetes'

/**
 * `conversation_read` : ce qu'on garde d'un message trop long, son DÉBUT et sa FIN. Le bilan d'une
 * réponse est à la fin : la coupe qui ne gardait que les 4 000 premiers caractères le perdait dans
 * la moitié des cas. 2 800 le gardent entier 148 fois sur 167 (mesuré le 2026-12-17).
 */
const DEBUT_GARDE = 1_200
const FIN_GARDEE = 2_800
/**
 * `conversation_read` : place laissée aux messages sous le plafond de l'app. Ce plafond coupe la FIN
 * du résultat, donc les messages les plus récents et la note qui dit comment lire la suite ; la
 * réserve couvre cette note et l'en-tête du fil.
 */
const PLACE_DES_MESSAGES = CARACTERES_MAX_RESULTAT_COMMANDE - 4_000

/** Un message tel que `conversation_read` le rend dans sa liste. */
interface MessageLu {
  position: number
  role: 'user' | 'assistant'
  ts: number
  statut?: string
  erreur?: string
  questionPosee?: QuestionPosee
  text: string
  tronque?: true
  longueurReelle?: number
  suite?: string
  fait?: CeQuiAEteFait
  piecesJointes?: ReferenceDePieceJointe[]
}

type GestionnaireDeTravaux = NonNullable<AppCommandBus['os']['worktrees']>

function corbeilleDe(bus: AppCommandBus): NonNullable<AppCommandBus['corbeille']> {
  if (!bus.corbeille) throw new Error('corbeille indisponible : aucune conversation supprimee')
  return bus.corbeille
}

/**
 * Les gestionnaires de copies de TOUS les dépôts ouverts, celui du dossier principal en tête.
 *
 * Un travail non publié vit dans le dépôt de SON run. Le bouton « Traiter » les liste tous dépôts
 * confondus (`getWorktreeActivity`) ; le marquage ne demandait qu'au dossier principal et répondait
 * « Aucun travail trouvable » pour les autres (mesuré le 2026-11-21, conv-2109).
 */
function gestionnairesDesTravaux(bus: AppCommandBus): GestionnaireDeTravaux[] {
  const tous = [bus.os.worktrees, ...(bus.os.tousLesCoordinateurs?.() ?? [])]
  return [...new Set(tous.filter((g): g is GestionnaireDeTravaux => Boolean(g?.marquerTravailTrie)))]
}

/** Marque le travail dans le premier dépôt qui le porte ; rend ce gestionnaire, ou `undefined`. */
function marquerDansSonDepot(
  gestionnaires: GestionnaireDeTravaux[],
  agentId: string
): GestionnaireDeTravaux | undefined {
  return gestionnaires.find((g) => g.marquerTravailTrie(agentId))
}

/** Les dossiers de projet des fils, du plus récemment touché au plus ancien. */
function projetsRecents(bus: AppCommandBus): string[] {
  const dossiers = [...bus.os.conversations.listResumes()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((fil) => dossierDuFilOuvertPar(fil))
    .filter((dossier): dossier is string => Boolean(dossier))
  return [...new Set([...dossiers, bus.os.executionWorkspace])]
}

/** Deux appels en parallèle dans le même fil ne font qu'un projet. */
const naissancesEnCours = new Set<string>()

async function creerLeProjetDuFil(
  bus: AppCommandBus,
  a: Record<string, unknown>,
  conversationId?: string
): Promise<unknown> {
  const fil = conversationId ? bus.os.conversations.get(conversationId) : undefined
  if (!conversationId || !fil)
    throw new Error(
      'projet_creer s’appelle depuis un fil : aucun fil à rattacher, rien n’a été créé.'
    )
  // Dans sa copie, un fil né sans dossier reste un fil sans projet.
  const saCopie = copieOuTravailleLeFil(fil)
  const actuel = (saCopie ? saCopie.dossierAvant : fil.projectPath)?.trim()
  if (actuel && booleenEnvoye(a.neuf, 'neuf') !== true)
    throw new Error(
      `Ce fil travaille déjà dans le projet ${actuel} : rien n’a été créé, l’idée concerne ce projet. ` +
        'Si l’utilisateur a dit vouloir un projet à part, rappelle avec neuf: true ; en cas de vrai ' +
        'doute, pose-lui la question avec deux boutons (« Dans ce projet » / « Un projet neuf »).'
    )
  if (naissancesEnCours.has(conversationId))
    throw new Error('Le projet de ce fil est déjà en train de naître : n’appelle pas deux fois.')
  const dernierMessage = fil.messages.findLast((m) => m.role === 'user')?.content ?? ''
  const application = racineDeLApplication()
  naissancesEnCours.add(conversationId)
  try {
    const projet = await faireNaitreLeProjet({
      conversationId,
      nom: typeof a.nom === 'string' ? a.nom : '',
      idee: (typeof a.idee === 'string' && a.idee.trim()) || dernierMessage,
      emplacements: emplacementsPossibles({
        projetsRecents: projetsRecents(bus),
        interdits: [tmpdir(), ...(application ? [application] : [])]
      }),
      sansHistorique: autorisationDuFil(bus.os, conversationId).interdit === 'commit',
      rattacher: (dossier) => {
        if (!bus.os.conversations.rangerDansDossier(conversationId, dossier))
          throw new Error(`le fil ${conversationId} n’existe plus.`)
      }
    })
    bus.os.conversations.append(conversationId, {
      role: 'assistant',
      content: phraseDeNaissance(projet),
      avantLaReponseEnCours: true,
      auDessusDeLaReponseDuTour: true
    })
    bus.broadcast({ type: 'refresh', scope: 'conversations' })
    bus.broadcast({ type: 'refresh', scope: 'chat', convId: conversationId })
    annoncerLaNaissance(projet)
    return {
      nom: projet.nom,
      dossier: projet.dossier,
      fiche: FICHIER_DU_PROJET,
      historique: projet.historique,
      // Le processus du modèle garde son dossier de départ jusqu'à la fin du tour ; l'app, elle, a basculé.
      suite:
        `L’utilisateur a déjà lu la création : ne la répète pas. Aucun code maintenant : ` +
        `${consigneDEclaircir(projet.dossier)} Dans ce tour, pose UNE question ` +
        `simple avec \`ask\`, avec un choix conseillé et « Choisis pour moi » ; ton tour s’arrête là et le ` +
        `prochain partira dans ${projet.dossier}. D’ici là ton terminal est resté dans l’ancien dossier : ` +
        `tout ce que tu lis ou écris pour ce projet porte son chemin complet sous ${projet.dossier} ` +
        `(et \`cd "${projet.dossier}"\` en tête de commande).`
    }
  } finally {
    naissancesEnCours.delete(conversationId)
  }
}

/** Cas de `AppCommandBus.run` : fils de conversation et tri des travaux. Corps déplacé tel quel depuis commands.ts (lot 2). */
export async function executerConversations(
  bus: AppCommandBus,
  name: string,
  a: Record<string, unknown>,
  conversationId?: string
): Promise<unknown> {
  const s = (k: string): string => String(a[k] ?? '')
  switch (name) {
    case 'create_conversation': {
      const source = conversationId ? bus.os.conversations.get?.(conversationId) : undefined
      const explicite = s('provider').trim() || s('category').trim()
      const modeleChoisi = explicite ? undefined : modeleEffectifSousAgents(source)
      const provider = explicite || modeleChoisi?.provider || 'claude'
      // Le titre n'est plus INVENTE par le modele : a defaut d'un titre explicite, on reprend
      // les mots que l'utilisateur vient d'ecrire (defaut du 2026-09-01).
      const dernierMessageUtilisateur = [...(source?.messages ?? [])]
        .reverse()
        .find((message) => message.role === 'user')?.content
      const title = titreDeConversationDemandee(
        a.title,
        typeof dernierMessageUtilisateur === 'string' ? dernierMessageUtilisateur : ''
      )
      // Un second envoi identique a quelques secondes d'intervalle est le MEME geste : il rend
      // la conversation deja creee au lieu d'en empiler une vide.
      // La comparaison ne lit que les résumés : un fil identique se reconnaît sans ses messages.
      // Deux demandes de même titre chez le même fournisseur peuvent viser des modèles différents.
      const existantes = (bus.os.conversations.listResumes?.() ?? []).filter(
        (fil) =>
          fil.modeleChoisi?.provider === modeleChoisi?.provider &&
          fil.modeleChoisi?.model === modeleChoisi?.model &&
          fil.modeleChoisi?.reasoningEffort === modeleChoisi?.reasoningEffort
      )
      const dejaCreee = conversationRecenteEquivalente(existantes, {
        title,
        provider,
        maintenant: Date.now()
      })
      // fix-ok: cause mesurée — la réponse de ce chemin était le résumé, sans `messages` ; avant la
      // lecture par résumé elle rendait le fil entier (test « le second envoi identique rend le fil
      // entier » rouge sur le résumé). La comparaison reste sur les résumés, la réponse non.
      if (dejaCreee) {
        const complet = bus.os.conversations.get?.(dejaCreee.id) ?? dejaCreee
        return { ...complet, reprise: true }
      }
      const c = bus.os.conversations.create({
        title,
        provider,
        ...(modeleChoisi ? { modeleChoisi } : {})
      })
      bus.broadcast({ type: 'refresh', scope: 'conversations' })
      return c
    }
    case 'projet_creer':
      return creerLeProjetDuFil(bus, a, conversationId)
    case 'classer_conversation': {
      // fix-ok: la commande classer_conversation écrivait le libellé dans le dossier de travail ; elle route désormais sur la forme de la valeur et rend les DEUX champs.
      const dossier = typeof a.dossier === 'string' ? a.dossier.trim() : ''
      const c = bus.os.conversations.rangerDansDossier(s('id'), dossier || null)
      if (!c) throw new Error(`conversation introuvable: ${s('id')}`)
      bus.broadcast({ type: 'refresh', scope: 'conversations' })
      // Les DEUX champs sont rendus : le magasin route sur la forme de la valeur, et un agent qui
      // ne lirait que `dossier` conclurait « rien n'a ete range » apres avoir pose une categorie.
      return {
        id: c.id,
        titre: c.title,
        dossier: c.projectPath ?? null,
        categorie: c.categorie ?? null
      }
    }
    case 'retrospective': {
      const id = s('id')
      const conversation = bus.os.conversations.get(id)
      // Une conversation absente est un ECHEC franc. Rendre un dossier vide ferait conclure
      // « il ne s'est rien passe » sur un identifiant simplement faux -- la conclusion inverse
      // de celle qu'une retrospective doit produire.
      if (!conversation) throw new Error(`Conversation introuvable: ${id}`)
      /*
       * REGIME AMPLE. Ce dossier ne part dans AUCUN prompt de sous-agent : il est rendu a
       * l'agent qui lit. Les plafonds serres de `/kaizen` (80 evenements causaux, 4 RUN.md,
       * 3 tours de journal) sont un budget de prompt, pas une verite sur ce qui s'est passe :
       * appliques ici, ils faisaient repondre « voila ce qui s'est passe » sur un echantillon
       * muet de son propre echantillonnage.
       */
      const dossier = collectAutowinKaizenEvidence(conversation, undefined, PLAFONDS_AMPLES)
      // Renvois « identique au tour N » puis pages de ~20 000 caracteres : un fil passait de
      // 363 064 caracteres a un dossier lisible en quelques pages (retrospective-compacte.ts).
      const decoupe = paginerDossier(
        JSON.stringify(dedupliquerDossier(resumerAppelsOutils(dossier))),
        Number(a.page)
      )
      return {
        page: decoupe.page,
        pages: decoupe.pages,
        dossier: decoupe.contenu,
        suite: decoupe.note,
        resume:
          `${dossier.conversation.messages.length} message(s), ` +
          `${dossier.causalEvents.length} evenement(s) causal(aux), ` +
          `${dossier.activity.length} entree(s) d'activite, ${dossier.runs.length} RUN.md, ` +
          `${dossier.promptCalls?.length ?? 0} appel(s) modele, ` +
          `${dossier.turnEvents?.length ?? 0} evenement(s) de tour. ` +
          `Lecture large (plafonds: ${PLAFONDS_AMPLES.trace} evenements causaux, ` +
          `${PLAFONDS_AMPLES.runs} RUN.md, ${PLAFONDS_AMPLES.promptCalls} appels modele) : ` +
          `si un compte touche exactement son plafond, le reste a ete coupe. ` +
          `Lecture seule : aucun run lance.`
      }
    }
    case 'conversation_search': {
      const terme = s('terme')
      const limite = Math.min(50, entierEnvoye(a.limite, 'limite', 1) ?? 10)
      const decalage = entierEnvoye(a.decalage, 'decalage', 0) ?? 0
      // Le store plafonne à 50 et classe tout avant de couper : lui demander ce plafond ne coûte
      // rien de plus, et c'est ce qui permet de dire ce qui n'est pas rendu.
      const toutes = await bus.os.conversations.searchAsync(terme, {
        limite: 50,
        extraitsParConversation: entierEnvoye(a.extraits, 'extraits', 1)
      })
      const trouvees = toutes.slice(decalage, decalage + limite)
      const restantes = Math.max(0, toutes.length - decalage - trouvees.length)
      // Le vide est DIT comme un vide, jamais rendu en silence : un agent qui recoit une liste
      // vide sans phrase conclut qu'il a mal appele l'outil, et retente au lieu d'elargir.
      //
      // Les pieces jointes sont ANNONCEES des la recherche : un extrait textuel ne montre pas
      // qu'une conversation porte une image, et l'agent n'a alors aucune raison de l'ouvrir pour
      // ca. Dire « il y a des pieces jointes ici » est ce qui declenche la lecture.
      const avecJointes = trouvees
        .filter((trouvee) =>
          porteDesPiecesJointes(bus.os.conversations.get(trouvee.id)?.messages ?? [])
        )
        .map((trouvee) => trouvee.id)
      return {
        terme,
        conversations: trouvees,
        restantes,
        note:
          toutes.length === 0
            ? `Aucune conversation ne contient « ${terme} ». Essaie un terme plus court ou un synonyme.`
            : trouvees.length === 0
              ? `Rien apres le decalage ${decalage} : ${toutes.length} conversation(s) trouvee(s) en tout.`
              : `${trouvees.length} conversation(s) portent « ${terme} » ; ouvre-les avec conversation_read.` +
                (restantes > 0
                  ? ` ${restantes} autre(s) non rendue(s) : relance avec decalage: ${decalage + trouvees.length}.`
                  : '') +
                (toutes.length >= 50
                  ? ' La recherche s arrete aux 50 meilleures : precise le terme pour aller au-dela.'
                  : '') +
                (avecJointes.length
                  ? ` ${avecJointes.length} d'entre elles portent des pieces jointes (${avecJointes.join(', ')}) : conversation_read en rend les chemins lisibles.`
                  : '')
      }
    }
    case 'conversation_read': {
      const id = s('id')
      const conversation = bus.os.conversations.get(id)
      // Une conversation absente est un ECHEC franc : rendre « 0 message » laisserait l'agent
      // conclure qu'elle est vide alors qu'il s'est trompe d'identifiant.
      if (!conversation) throw new Error(`Conversation introuvable: ${id}`)
      const tous = conversation.messages ?? []
      const demandes = entierEnvoye(a.derniers, 'derniers', 1)
      const avant = entierEnvoye(a.avant, 'avant', 0)
      const positionLue = entierEnvoye(a.message, 'message', 0)
      const depuis = entierEnvoye(a.depuis, 'depuis', 0)
      /*
       * LIRE UN MESSAGE EN ENTIER (2026-10-31) : un message coupé à 4 000 caractères
       * n'avait aucune suite atteignable. Même raison pour `avant` plus bas : au-delà des N
       * derniers, le début d'un fil était hors de portée, et il fallait fouiller le disque.
       */
      if (positionLue !== undefined) {
        if (demandes !== undefined || avant !== undefined)
          throw new Error(
            '`message` lit un seul message : retire `derniers` et `avant`, ou retire `message`.'
          )
        const message = tous[positionLue]
        if (!message)
          throw new Error(
            `\`message\` ${positionLue} hors du fil : ${tous.length} message(s), positions 0 a ${tous.length - 1}.`
          )
        const texte = typeof message.content === 'string' ? message.content : ''
        const debutLu = depuis ?? 0
        if (debutLu > texte.length)
          throw new Error(
            `\`depuis\` ${debutLu} au-dela de la fin : ce message fait ${texte.length} caractere(s).`
          )
        const finLue = debutLu + TRANCHE_MESSAGE_LU
        const resteCaracteres = Math.max(0, texte.length - finLue)
        // Une seule fois, sur la première tranche : le résumé ENTIER, sans les plafonds de la liste.
        const fait = debutLu === 0 ? ceQuiAEteFait(message, positionLue, true) : undefined
        return {
          id: conversation.id,
          position: positionLue,
          role: message.role,
          ts: message.ts,
          depuis: debutLu,
          longueurReelle: texte.length,
          text: texte.slice(debutLu, finLue),
          ...(fait ? { fait } : {}),
          resteCaracteres,
          ...(resteCaracteres > 0 ? { suite: finLue } : {}),
          note:
            resteCaracteres > 0
              ? `${resteCaracteres} caractere(s) restent : relance avec message: ${positionLue}, depuis: ${finLue}.`
              : 'Fin du message.'
        }
      }
      if (depuis !== undefined)
        throw new Error('`depuis` ne va qu’avec `message`, la position du message a lire.')
      const combien = Math.min(200, demandes ?? 20)
      const fin = Math.min(tous.length, avant ?? tous.length)
      const lireMessage = (position: number): MessageLu => {
        const message = tous[position]
        const texte = typeof message.content === 'string' ? message.content : ''
        const coupe = texte.length > DEBUT_GARDE + FIN_GARDEE
        const fait = ceQuiAEteFait(message, position)
        /*
         * LES PIECES JOINTES TRAVERSENT LA LECTURE — elles ne la traversaient pas.
         *
         * Test delibere de l'utilisateur le 2026-08-27 : image jointe dans une conversation,
         * question posee depuis une AUTRE « expres, pour voir si la knowledge traversait ».
         * Cette fonction rendait le seul `text` : l'agent lisait un fil ou l'image etait
         * mentionnee sans etre atteignable, et concluait qu'il ne pouvait rien en dire. Le
         * binaire etait pourtant sur le disque depuis l'envoi. Il suffisait de le DIRE — le
         * meme geste, la meme fonction, que pour le tour courant et l'orchestration.
         */
        const jointes = referencesDesPiecesJointes(message)
        /*
         * L'ECHEC D'UN TOUR TRAVERSE LA LECTURE — il ne la traversait pas.
         *
         * Mesure le 2026-09-03 : trois tours coupes sur `error_during_execution`. Le
         * store portait bien `status: 'failed'` et `error` (ecrits par `terminalDuTour`), mais
         * cette projection ne rendait que `role`/`ts`/`text` : un tour EN ECHEC se relisait comme
         * une reponse VIDE, indiscernable d'un silence du modele. Toute retrospective partait
         * donc chercher la cause ailleurs. Ce que l'app SAIT de l'echec doit etre DIT.
         */
        const statut = (message as { status?: string }).status
        const erreur = (message as { error?: string }).error
        // Un tour fini sur une question ATTEND l'utilisateur — ça doit se lire.
        const questionPosee = questionPoseeDuMessage(message)
        return {
          position,
          role: message.role,
          ts: message.ts,
          ...(statut && statut !== 'done' ? { statut } : {}),
          ...(erreur ? { erreur } : {}),
          ...(questionPosee ? { questionPosee } : {}),
          text: clampMiddle(texte, DEBUT_GARDE, FIN_GARDEE),
          ...(coupe
            ? {
                tronque: true,
                longueurReelle: texte.length,
                suite: `le milieu manque : relance avec message: ${position}, depuis: ${DEBUT_GARDE}`
              }
            : {}),
          ...(fait ? { fait } : {}),
          ...(jointes.length ? { piecesJointes: jointes } : {})
        }
      }
      // On remplit depuis le message le plus RÉCENT, jusqu'à la place disponible : ce qui n'entre pas
      // est plus ancien, et `restentAvant` le rend par `avant`. Au moins un message, même énorme.
      const messages: MessageLu[] = []
      let debut = fin
      let place = PLACE_DES_MESSAGES
      while (debut > 0 && messages.length < combien) {
        const lu = lireMessage(debut - 1)
        place -= JSON.stringify(lu).length + 1
        if (messages.length > 0 && place < 0) break
        messages.unshift(lu)
        debut -= 1
      }
      const attendus = Math.min(combien, fin)
      // Ce qui est coupe est DIT : une troncature muette ferait analyser un extrait comme s'il
      // etait le tout — la conclusion fausse qu'une retrospective doit precisement eviter.
      const coupes = messages.filter((message) => message.tronque).length
      const toutesJointes = messages.flatMap((message) => message.piecesJointes ?? [])
      const lisibles = toutesJointes.filter((jointe) => jointe.chemin).length
      const perdues = toutesJointes.length - lisibles
      const produits = messages
        .flatMap((message) => message.fait?.artefacts ?? [])
        .filter((artefact) => artefact.chemin).length
      return {
        id: conversation.id,
        title: conversation.title,
        // `category` a ete retire du contrat le 2026-08-18 (doublon toujours egal a `provider`) :
        // le dossier de classement est `projectPath`.
        provider: conversation.provider,
        ...(conversation.projectPath ? { projectPath: conversation.projectPath } : {}),
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        messageCount: tous.length,
        // Un script qui attend la fin de SON tour n'avait que `get_state` (tous les
        // fils). Même autorité et même forme que là-bas : présent seulement quand ça tourne.
        ...(bus.filAuTravail(conversation.id) ? { tourEnCours: true } : {}),
        messages,
        restentAvant: debut,
        restentApres: tous.length - fin,
        note:
          `${tous.length} message(s) au total, ${messages.length} rendu(s)` +
          (messages.length > 0 ? ` (positions ${debut} a ${fin - 1})` : '') +
          (messages.length < attendus
            ? ` sur ${attendus} demande(s) : la reponse est pleine, les plus recents sont gardes`
            : '') +
          (coupes > 0
            ? `, ${coupes} coupe(s) au milieu, debut et fin gardes (leur champ \`suite\` dit comment lire le reste)`
            : '') +
          (debut > 0 ? `. ${debut} plus ancien(s) restent : relance avec avant: ${debut}` : '') +
          (fin < tous.length ? `. ${tous.length - fin} plus recent(s) non rendu(s)` : '') +
          (produits > 0
            ? `. ${produits} image(s) ou fichier(s) produit(s) par l'agent : ouvre le 'chemin' de \`fait.artefacts\` avec Read`
            : '') +
          (lisibles > 0
            ? `. ${lisibles} piece(s) jointe(s) LISIBLE(S) : ouvre le champ 'chemin' avec Read avant de repondre a leur sujet — ne devine jamais leur contenu.`
            : '') +
          (perdues > 0
            ? `. ${perdues} piece(s) jointe(s) mentionnee(s) mais introuvable(s) sur le disque : dis-le franchement plutot que d'inventer.`
            : '')
      }
    }
    case 'rename_conversation': {
      // Rend le titre RELU, ou echoue franchement : un retour vide poussait a rejouer l'appel.
      const c = bus.os.conversations.rename(s('id'), s('title'))
      if (!c) throw new Error(`rename_conversation : ${s('id')} inconnue, rien n a ete renomme`)
      bus.broadcast({ type: 'refresh', scope: 'conversations' })
      return c
    }
    case 'remove_conversation': {
      const id = s('id')
      // Comme le Stop : le tour et le run du fil s'arrêtent AVANT qu'il disparaisse.
      await bus.arreterAvantSuppression(id, conversationId)
      const removed = await corbeilleDe(bus).jeter(id)
      if (removed) bus.broadcast({ type: 'refresh', scope: 'conversations' })
      return { removed }
    }
    case 'remove_conversations': {
      const brut = listeEnvoyee(a.ids, 'remove_conversations : ids doit etre une liste')
      const ids = brut.map((v) => String(v))
      // La corbeille REFUSE au-dela du plafond AVANT toute suppression : rien de partiel. Le même
      // refus passe ici AVANT l'arrêt des fils, sinon un lot refusé aurait déjà coupé leur travail.
      if (ids.length > LOT_SUPPRESSION_MAX) {
        throw new Error(`lot de suppression trop grand : ${ids.length} > ${LOT_SUPPRESSION_MAX}`)
      }
      for (const id of ids) await bus.arreterAvantSuppression(id, conversationId)
      const { removed, echecs } = await corbeilleDe(bus).jeterLot(ids)
      if (removed.length > 0) bus.broadcast({ type: 'refresh', scope: 'conversations' })
      return { removed, count: removed.length, ...(echecs.length > 0 ? { echecs } : {}) }
    }
    case 'attach_run': {
      const convId =
        (a.conversationId
          ? s('conversationId')
          : (conversationId ?? bus.activeConversationId)) ?? ''
      if (!convId) throw new Error('aucune conversation active pour attacher le run')
      const path = s('path')
      const c = bus.os.conversations.attachRun(convId, path)
      return { conversation: c.id, runPaths: c.runPaths }
    }
    case 'load_graph': {
      const brain = bus.os.listBrains().find((b) => b.id === s('brainId'))
      if (!brain) throw new Error(`brain inconnu: ${s('brainId')}`)
      const g = bus.os.loadBrainGraph(brain.path, 300)
      bus.broadcast({ type: 'navigate', tab: 'memory' })
      return { brain: brain.id, nodes: g.nodes.length, links: g.links.length }
    }
    case 'marquer_travail_trie': {
      const agentId = s('agentId').trim()
      if (!agentId) throw new Error('`agentId` est requis.')
      const gestionnaires = gestionnairesDesTravaux(bus)
      if (!gestionnaires.length) {
        throw new Error('Le recensement des travaux non publiés est indisponible.')
      }
      if (booleenEnvoye(a.oublier, 'oublier')) {
        const oublie = gestionnaires.some((g) => g.oublierTravailTrie?.(agentId) === true)
        return { agentId, trie: false, oublie }
      }
      const depot = marquerDansSonDepot(gestionnaires, agentId)
      if (!depot) {
        // Un identifiant qu'aucune branche, aucun sauvetage et aucun bureau ne porte : le dire,
        // plutot que de rendre un acquittement qui ne protege rien.
        throw new Error(
          `Aucun travail trouvable sous « ${agentId} » : rien n’a été marqué. Vérifie l’identifiant dans get_state.travauxNonPublies.`
        )
      }
      return { agentId, trie: true, sha: depot.shaTravailTrie?.(agentId) }
    }
    case 'confirmer_verdict_juge': {
      const runId = String(a.runId ?? '').trim()
      if (!runId) throw new Error('confirmer_verdict_juge : runId manquant')
      const verite = String(a.verite ?? '').trim()
      if (verite !== 'green' && verite !== 'red') {
        throw new Error('confirmer_verdict_juge : verite doit valoir "green" ou "red"')
      }
      // Un runId inconnu n'est PAS une erreur : on rend 0 et on le dit, comme le lot de tri.
      const reetiquetes = bus.os.confirmerVerdictJuge(runId, verite)
      return { runId, verite, reetiquetes, connu: reetiquetes > 0 }
    }
    case 'marquer_travaux_tries': {
      const brut = listeEnvoyee(a.ids, 'marquer_travaux_tries : ids doit etre une liste')
      // Plafond aligne sur `remove_conversations` : refuse AVANT d'ecrire quoi que ce soit.
      if (brut.length > 200)
        throw new Error(`marquer_travaux_tries : ${brut.length} ids demandés, 200 au maximum.`)
      const gestionnaires = gestionnairesDesTravaux(bus)
      if (!gestionnaires.length) {
        throw new Error('Le recensement des travaux non publiés est indisponible.')
      }
      const demandes = [...new Set(brut.map((v) => String(v).trim()).filter(Boolean))]
      const marques: string[] = []
      const introuvables: string[] = []
      const shas: Record<string, string> = {}
      for (const agentId of demandes) {
        // On AGREGE au lieu de lever : un identifiant perime ne doit pas annuler le tri des
        // autres, sinon le lot est plus fragile que les appels un par un qu'il remplace.
        const depot = marquerDansSonDepot(gestionnaires, agentId)
        if (depot) {
          marques.push(agentId)
          const sha = depot.shaTravailTrie?.(agentId)
          if (sha) shas[agentId] = sha
        } else {
          introuvables.push(agentId)
        }
      }
      return { marques, introuvables, shas, count: marques.length }
    }
    default:
      throw new Error(`commande inconnue: ${name}`)
  }
}
