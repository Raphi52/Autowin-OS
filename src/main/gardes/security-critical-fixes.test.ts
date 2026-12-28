import { describe, expect, it, afterEach } from 'vitest'
import { readFileSync, readdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'

/** Chemin lisible dans un message d'échec : `src/main/...` plutôt qu'un absolu illisible. */
const entreeCourte = (chemin: string): string => relative(__dirname, chemin).replace(/\\/gu, '/')
import { loadTokens, saveTokens, type Tokens, type TokenVault } from '../providers/codex-auth'

const dir = mkdtempSync(join(tmpdir(), 'secfix-'))
const authPath = join(dir, 'auth.json')
afterEach(() => {
  try {
    rmSync(authPath)
  } catch {
    /* absent */
  }
})

describe('critique #1 — persistance auth.json durcie', () => {
  const tok: Tokens = { accessToken: 'a', refreshToken: 'r', obtainedAt: 1, expiresInSec: 3600 }
  const secrets = new Map<string, string>()
  const vault: TokenVault = {
    get: (account) => secrets.get(account) ?? null,
    set: (account, value) => {
      secrets.set(account, value)
    }
  }

  it('save→load chiffre toujours les tokens sur disque, meme hors Electron', () => {
    const secret: Tokens = {
      ...tok,
      accessToken: 'SECRET_NE_DOIT_PAS_ETRE_EN_CLAIR'
    }
    saveTokens(secret, authPath, vault)
    expect(readFileSync(authPath).includes(Buffer.from(secret.accessToken))).toBe(false)
    expect(loadTokens(authPath, vault)).toEqual(secret)
  })

  it('migre un ancien fichier EN CLAIR (legacy) au chargement', () => {
    writeFileSync(authPath, JSON.stringify(tok, null, 2), 'utf8')
    expect(loadTokens(authPath, vault)).toEqual(tok) // lu + re-sauvé (migration best-effort)
  })

  it('fichier absent → null', () => {
    expect(loadTokens(join(dir, 'nope.json'))).toBeNull()
  })
})

describe('critique #2 — handlers IPC agentiques gardés', () => {
  /*
   * « source » = LE PROCESS PRINCIPAL, pas `index.ts` seul.
   *
   * Les canaux sortent progressivement d'`index.ts` vers `src/main/ipc/` (voix neuronale et
   * enregistrements parles le 2026-09-02). Compter dans `index.ts` seul ferait BAISSER la surface
   * mesuree a chaque demenagement, et un canal deplace echapperait au fil-piege sans que personne
   * ne le voie : exactement l'angle mort que ce controle existe pour fermer.
   */
  const source = sourceProcessPrincipal()
  const guarded = (channel: string): boolean => {
    const marker = `'${channel}'`
    const start = source.indexOf(marker)
    if (start < 0) return false
    const next = source.indexOf('ipcMain.handle(', start + marker.length)
    const block = source.slice(start, next < 0 ? source.length : next)
    // Un canal peut garder EN DÉLÉGUANT : `app:storage-migration` construit son handler par une
    // fabrique à laquelle on PASSE `assertTrustedRendererSender`, appelé en première ligne du
    // handler produit (`renderer-storage-migration.ts:23`). N'accepter que l'appel littéral
    // déclarait ce canal NON gardé alors qu'il l'est — un faux rouge, et un faux rouge finit par
    // décrédibiliser tout le fichier. On exige donc que le garde soit bien celui-là, pas n'importe
    // quelle fonction : il doit apparaître en argument de la fabrique.
    return (
      /assertTrustedRendererSender\(\s*event/.test(block) ||
      /createStorageMigrationReadHandler\([^)]*assertTrustedRendererSender/.test(block)
    )
  }
  it.each([
    // critiques
    'os:orchestrate',
    'os:pilotChat',
    'os:modelesCouncil',
    'os:providerLogin',
    // hautes/moyennes (audit #3) : config + lectures fichier + brain
    'os:setRole',
    'os:topology:set',
    'os:profiles:apply',
    'os:profiles:save',
    'os:profiles:delete',
    'os:conversations:remove',
    'os:conversations:removeMany',
    'os:conversations:restaurer',
    'os:conversations:effacerDefinitivement',
    'os:conversations:rename',
    'os:openFolder',
    'os:revealFile',
    'os:appCommand',
    'os:pilotChat:cancel',
    'os:pilotChat:resume',
    'os:orchestrate:cancel',
    'os:pilotChat:inject',
    'os:setActiveConversation',
    'os:causalTrace:displayed',
    'os:promptCalls',
    'os:causalTrace',
    'os:brainTraces',
    'os:runTrace',
    'os:loadBrainGraph',
    'os:readNodeFile',
    'app:storage-migration'
  ])('%s appelle assertTrustedRendererSender', (channel) => {
    expect(guarded(channel)).toBe(true)
  })

  it('couvre exhaustivement tous les ipcMain.handle exposes au renderer', () => {
    const handlers = [...source.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)]
    const unguarded = handlers.flatMap((match, index) => {
      const block = source.slice(match.index, handlers[index + 1]?.index ?? source.length)
      const channel = match[1]
      // La fabrique doit recevoir LE garde, pas seulement exister : accepter
      // `/createStorageMigrationReadHandler/` NU rendait cette variante plus LAXISTE que `guarded()`
      // ci-dessus — et c'est celle-ci qui porte la garantie de sécurité. Signalé par un audit externe.
      const genericGuard =
        /assertTrusted(?:Renderer|Behaviour)Sender\(\s*event/.test(block) ||
        /createStorageMigrationReadHandler\([^)]*assertTrustedRendererSender/.test(block) ||
        // Handler enregistré hors `index.ts` : le garde y est INJECTÉ (`deps.assertTrusted`), et le
        // site d'injection est vérifié séparément par le test « hors index.ts » plus bas.
        /\bassertTrusted\(\s*event/.test(block)
      const specializedGuard =
        channel === 'app:storage-migration-complete' &&
        /isTrustedRendererUrl\(event\.senderFrame/.test(block)
      return genericGuard || specializedGuard ? [] : [channel]
    })

    // `unguarded` porte la garantie de SÉCURITÉ ; le compte n'est qu'un fil-piège qui force une
    // relecture explicite à chaque nouveau canal exposé.
    //
    // RESYNCHRONISÉ le 2026-08-12, et il faut dire pourquoi : le littéral valait 128 alors que la
    // source en comptait déjà 135 AU COMMIT MÊME qui l'a figé (3855638, « checkpoint: consolidate
    // autowin dogfood improvements »). Ce test était donc rouge dès sa naissance et n'a jamais
    // passé — un fil-piège qu'on ne regarde plus ne protège rien. Ne pas chercher une dérive de
    // 9 canaux : il n'y en a eu que DEUX depuis, les deux ci-dessous, et `unguarded` est resté vide
    // sur toute la période (vérifié en rejouant la même détection sur les deux révisions).
    //
    // Les deux canaux ajoutés depuis, tous deux gardés en première ligne :
    //   `os:workflowProfiles:notice`            — lecture de la boîte de refus de workflow
    //   `os:workflowProfiles:acknowledgeNotice` — accusé de réception, id validé en entier sûr
    //
    // MISE À JOUR 2026-08-13 — 137 → 138. Cette fois le littéral était JUSTE à sa pose (vérifié :
    // au commit e9075c0, source = 137). UN seul canal est apparu depuis, et il est gardé dès sa
    // première ligne :
    //   `git:graph` — lecture du graphe git pour la vue Worktrees
    // `unguarded` est resté VIDE sur toute la période : aucune régression de sécurité, seulement
    // le fil-piège qui a fait son travail en réclamant cette relecture.
    //
    // MISE À JOUR 2026-08-13 — 138 → 140. DEUX canaux ajoutés, tous deux gardés dès leur première
    // ligne par `assertTrustedRendererSender(event, 'Pilote de routage shadow')` :
    //   `os:shadowRoutingPilot:get` — lecture de l'opt-in persistant du pilote de routage shadow
    //   `os:shadowRoutingPilot:set` — bascule de cet opt-in, valeur refusée si non booléenne
    // `unguarded` reste VIDE.
    //
    // MISE A JOUR 2026-08-14 — 140 → 134. Six canaux sans consommateur ont été retirés avec leurs
    // ponts preload : `git:brainRoot`, les deux `os:workflowSelection:*`, `os:fabric:pair`,
    // `os:restoreKnowledge` et `os:appCatalog`. Leurs services internes encore actifs restent testés.
    // `unguarded` reste VIDE : la réduction de surface ne relâche aucun garde.
    // MISE A JOUR 2026-08-17 — 134 → 135. Un canal AJOUTÉ : `worktree:preserve-release`, qui libère
    // une copie d'agent en PRÉSERVANT son travail dans `autowin/recovery/<id>` avant suppression.
    // Il existe parce que `worktree:discard-held`, seule voie exposée jusque-là, supprime SANS
    // préserver — inutilisable pour un ménage à l'initiative de l'utilisateur : 11 des copies
    // mesurées ce jour-là portaient des fichiers non committés. Il porte son garde
    // (`assertTrustedRendererSender`) et valide son argument par expression régulière, donc
    // `unguarded` reste VIDE : la surface grandit d'un canal, aucune garantie ne faiblit.
    // MISE A JOUR 2026-08-20 — 135 → 136. UN canal ajoute (commit d813b245, « un tour fantome ne
    // peut plus rendre une conversation muette ») : `os:pilotChat:active`, qui dit si un tour de chat
    // est encore actif pour une conversation. Il porte `assertTrustedRendererSender` des sa PREMIERE
    // ligne et valide son argument par `guardString` — relu ligne a ligne, `unguarded` reste VIDE.
    //
    // A noter pour la prochaine fois : le compte est assert AVANT `unguarded`, donc un fil-piege qui
    // saute masque la garantie de securite au lieu de la reveler. Le compte a echoue ici sans qu'on
    // sache, jusqu'a relecture manuelle, si un canal etait non garde.
    //
    // MISE A JOUR 2026-08-21 — 136 -> 138. DEUX canaux ajoutes par la vue Accueil, et la relecture a
    // ete faite AVANT de toucher le compte, dans cet ordre precis puisque le fichier previent lui-meme
    // du piege :
    //   `outlook:snapshot` — lecture SEULE du profil Outlook local (messages et rendez-vous) ;
    //   `outlook:ouvrir`   — ouvre UN element dans Outlook, par son identifiant.
    // Les deux portent `assertTrustedRendererSender(event, 'Outlook')` des leur PREMIERE ligne, et
    // `outlook:ouvrir` valide son identifiant par expression reguliere des DEUX cotes de la frontiere
    // (ici et dans le script PowerShell). Ils sont deliberement SEPARES : lire n'est pas agir, et la
    // garantie « lecture seule » de la passerelle est ce qui rend cette integration acceptable.
    // `unguarded` reste VIDE.
    //
    // MISE A JOUR 2026-08-23 — 138 -> 140. DEUX canaux ajoutes, et la relecture a ete faite AVANT de
    // toucher le compte, comme ce fichier le reclame lui-meme :
    //   `worktree:travaux-non-publies` — liste des travaux termines mais jamais publies, avec leurs
    //     fichiers. Lecture SEULE, sans argument.
    //   `worktree:patch-non-publie`    — le patch d'un de ces travaux, pour le lire avant d'en
    //     decider. Lecture SEULE.
    // Les deux portent `assertTrustedRendererSender` des leur PREMIERE ligne. Le second valide son
    // argument DEUX fois : type `string` ici, puis expression reguliere `SAFE_ID` dans le
    // gestionnaire de copies avant toute interpolation dans une commande git.
    //
    // POURQUOI ces canaux existent : le 2026-08-23, 14 travaux termines attendaient sur des branches
    // `autowin/recovery/`, et AUCUNE vue ne les montrait -- la seule qui porte des actions ne connait
    // que les bureaux vivants, et affichait « 0 bureau ». La seule option offerte etait donc de
    // fusionner ou supprimer A L'AVEUGLE. Ces deux canaux ne font que MONTRER, et c'est deliberement
    // tout ce qu'ils font : aucun ne mute quoi que ce soit.
    // `unguarded` reste VIDE.
    //
    // MISE A JOUR 2026-08-25 — 140 -> 141. UN canal ajoute, relu AVANT de toucher le compte, comme
    // ce fichier le reclame :
    //   `os:moteur:etat` — le processus principal qui tourne contient-il encore les sources ?
    //     Lecture SEULE, SANS ARGUMENT (donc aucune surface d'injection), et sa reponse ne porte
    //     qu'un booleen, un chemin RELATIF au projet et une duree. Il ne lit que les DATES de
    //     `src/main` et `src/preload` — jamais le contenu d'un fichier, jamais un chemin fourni par
    //     l'appelant. En mode empaquete il rend immediatement « non perime » sans toucher au disque.
    //     Il porte `assertTrustedRendererSender(event, 'Etat du moteur')` des sa PREMIERE ligne, et
    //     toute exception y est ravalee en « non perime » : un pied de page ne fait pas tomber l'app.
    //
    // POURQUOI ce canal existe : mesure du 2026-08-25, `electron-vite dev` ne reconstruit PAS le
    // processus principal, donc un correctif reste invisible dans l'application qui tourne sans que
    // rien ne le signale -- deux conclusions fausses ont ete tirees d'un binaire perime dans la
    // meme journee. Il ne fait que MONTRER, et c'est deliberement tout ce qu'il fait.
    // `unguarded` reste VIDE.
    //
    // MISE A JOUR 2026-08-27 — 141 -> 143. Le litteral etait DEJA desynchronise de 1 avant ce
    // changement (la source en comptait 142 : la detection du test compte aussi une occurrence que
    // le releve manuel avait manquee ; `unguarded` etait et reste VIDE, la garantie de securite
    // n'a jamais bouge). UN canal ajoute ici, relu avant de toucher le compte :
    //   `os:revealFile` — ouvre un fichier CITE par un agent dans le markdown du chat. La cible
    //     brute est RE-PARSEE cote main (`parseFileRef`), resolue contre la racine du workspace
    //     (`resolveFileRef`) et REFUSEE si elle sort de cette racine ou n'existe pas : le renderer
    //     n'est jamais cru sur un chemin. Il porte `assertTrustedRendererSender` des sa premiere
    //     ligne. Aucune ecriture, aucune execution : `shell.openPath`, sinon revelation dans
    //     l'explorateur.
    //
    // MISE A JOUR 2026-08-28 — 143 -> 147. QUATRE canaux ajoutes, relus AVANT de toucher le compte :
    //   `tests:projects` / `tests:saveProjects` / `tests:pickProject` / `tests:run` — le registre
    //     des projets de la vue Tests et le lancement de leur verification declaree ; plus
    //     `os:conversations:removeMany` (suppression en lot, meme garde que le canal unitaire).
    //     Tous portent `assertTrustedRendererSender` des leur PREMIERE ligne. `tests:run` ne CROIT
    //     PAS la racine recue : elle doit correspondre EXACTEMENT a un projet deja enregistre
    //     (`loadTestProjects().find`), sinon le canal jette — aucune commande n'est construite
    //     depuis une chaine libre du renderer. `tests:pickProject` n'ouvre qu'un selecteur de
    //     dossier natif, sans argument. `os:conversations:removeMany` valide chaque identifiant
    //     par `guardString`.
    // `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    //
    // MISE A JOUR 2026-08-28 (2) — 147 -> 148. UN canal ajoute, relu AVANT de toucher le compte :
    //   `perf:turnLatency` — onglet Latence de la vue Tests. LECTURE SEULE d'un seul fichier de
    //     donnees de l'app (`<appdata>/turn-timing.jsonl`, ecrit par `turn-timing.ts`). Aucun
    //     chemin ne vient du renderer : son unique argument est un NOMBRE de lignes, plafonne par
    //     `Math.floor` et retombant sur 200 si ce n'est pas un nombre positif. Il porte
    //     `assertTrustedRendererSender(event, 'PerfTurnLatency')` des sa PREMIERE ligne. Aucune
    //     ecriture, aucune execution.
    //
    // MISE A JOUR 2026-08-28 (3) — 148 -> 149. UN canal ajoute, relu AVANT de toucher le compte :
    //   `perf:gels` — section « Gels du process principal » de l'onglet Latence. LECTURE SEULE d'un
    //     seul fichier de donnees de l'app (`<appdata>/gels.jsonl`, ecrit par le battement de
    //     `gel-main.ts`). Aucun chemin ne vient du renderer : son unique argument est un NOMBRE de
    //     lignes, plafonne par `Math.floor` et retombant sur 200 si ce n'est pas un nombre positif.
    //     Il porte `assertTrustedRendererSender(event, 'PerfGels')` des sa PREMIERE ligne. Aucune
    //     ecriture, aucune execution.
    // MISE A JOUR 2026-08-31 — 149 -> 151. Le compte etait DEJA en derive avant ce tour : la
    //   branche portait 150 handlers pour un inventaire fige a 149, un canal ayant ete ajoute
    //   sans que ce compteur soit touche. La garde forte, elle, n a jamais cede : la liste des
    //   canaux NON gardes est restee vide, donc aucun canal sans garde n a ete expose. Le 151e
    //   est ajoute ici, relu AVANT de toucher le compte :
    //   perf:gelRenderer — depot d un gel du thread d interface dans le journal commun
    //     gels.jsonl. Son unique argument est un NOMBRE de millisecondes, plancher a zero et
    //     tronque par Math.floor ; aucun chemin, aucune chaine ne vient du renderer. Il porte
    //     assertTrustedRendererSender(event, 'PerfGelRenderer') des sa PREMIERE ligne.
    //     L ecriture va au seul puits d observabilite existant, best-effort, jamais bloquante.
    // MISE A JOUR 2026-08-31 (2) — 151 -> 154. TROIS canaux ajoutes, relus AVANT de toucher le
    //   compte : la reconnaissance vocale LOCALE de Jarvis (whisper.cpp), rendue necessaire parce
    //   que `webkitSpeechRecognition` rend le code d erreur `network` sur cette application —
    //   MESURE, capture datee du 2026-08-31 citee dans l en-tete de `whisper-local.ts` ; le micro
    //   s ouvrait et rien n etait jamais reconnu. La CAUSE de ce code n est pas etablie ici.
    //   os:whisper:etat — LECTURE SEULE de deux chemins fixes sous `userData` (le modele et la
    //     CLI). Aucun argument ne vient du renderer.
    //   os:whisper:installer — telechargement EXPLICITE, declenche par un clic, vers deux URL
    //     CONSTANTES du module (`MODELE_WHISPER.url`, `BINAIRE_WHISPER.url`) : le renderer ne
    //     fournit ni URL, ni chemin, ni nom de fichier. L installation est serialisee cote main.
    //   os:whisper:transcrire — recoit des OCTETS (un WAV), jamais un chemin : le fichier est
    //     ecrit par le main dans un dossier temporaire qu il cree et supprime lui-meme, et la
    //     taille est plafonnee a 8 Mo. Aucune chaine du renderer n entre dans la ligne de commande.
    //   Les trois portent `assertTrustedRendererSender` des leur PREMIERE ligne.
    // MISE A JOUR 2026-09-01 — 154 -> 156. DEUX canaux ajoutes, relus AVANT de toucher le compte :
    //   os:conversations:searchContent — LECTURE SEULE en memoire. Recherche litterale d un terme
    //     dans les messages deja charges (`conversations.rechercherParContenu`) : aucun chemin,
    //     aucune commande, aucune ecriture. Son unique argument est une chaine, ignoree si elle est
    //     vide, et le nombre de resultats est plafonne cote store (max 5000). Il porte
    //     `assertTrustedRendererSender(event, 'Conversations content search')` des sa PREMIERE ligne.
    //   os:saisie:journaliser — AJOUT d une ligne au seul journal de saisies de l app
    //     (`<appdata>/saisies-utilisateur.jsonl`, chemin CONSTANT calcule cote main). Le renderer ne
    //     fournit ni chemin ni nom de fichier : trois chaines validees par `guardString`, et la voie
    //     doit valoir exactement `message` ou `orientation`, sinon le canal rend `{ ok: false }`.
    //     L ecriture est best-effort et ne leve jamais. Il porte
    //     `assertTrustedRendererSender(event, 'User input journal')` des sa PREMIERE ligne.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-01 (2) — 156 -> 161. CINQ canaux ajoutes, relus AVANT de toucher le
    //   compte : les enregistrements parles (widget « Enregistrements »). Le texte dicte ne
    //   s ecrivait NULLE PART — il vivait en memoire de fenetre, plafonne a 40 lignes, perdu au
    //   rechargement. Le dossier cible est CONSTANT cote main
    //   (`dossierTranscripts(app.getPath('userData'))`) et aucun canal n accepte de chemin :
    //   os:transcript:demarrer — cree un fichier dont le NOM est calcule cote main a partir de
    //     l horloge. Aucun argument ne vient du renderer.
    //   os:transcript:ajouter — ajoute une ligne. Deux chaines : un identifiant de session opaque,
    //     qui doit exister dans la table cote main (sinon l appel leve), et le texte dicte. Le
    //     chemin ecrit vient de cette table, jamais du renderer.
    //   os:transcript:terminer — retire la session de la table. Rien n est ecrit.
    //   os:transcript:lister — LECTURE SEULE du dossier constant, filtree aux `.txt`.
    //   os:transcript:revealer — met un fichier en evidence dans l explorateur, et UNIQUEMENT un
    //     fichier deja rendu par `lister` : le chemin recu est compare a cette liste, jamais
    //     utilise tel quel.
    //   Les cinq portent `assertTrustedRendererSender` des leur PREMIERE ligne.
    // MISE A JOUR 2026-09-02 — 161 -> 165. QUATRE canaux ajoutes, relus AVANT de toucher le
    //   compte, et TOUS portent `assertTrustedRendererSender` des leur PREMIERE ligne :
    //   os:conversationFileTraces — LECTURE SEULE des traces de fichiers d'une conversation. Le
    //     seul argument est un identifiant valide par `guardString`, et il ne touche AUCUN chemin :
    //     `readConversationFileTraces` lit TROIS fichiers constants du spool
    //     (`events.jsonl`, `events.previous.jsonl`, `events.archive.jsonl`) puis filtre EN MEMOIRE
    //     sur `trace.conversationId`. Aucune traversee possible.
    //   os:piper:etat — sans argument. Rend l'etat d'installation de la voix neuronale locale.
    //   os:piper:installer — sans argument. Telecharge la voix et le binaire depuis des URL
    //     CONSTANTES cote main (`VOIX_PIPER.url`, `BINAIRE_PIPER.url` dans `piper-local.ts`) vers
    //     un dossier calcule cote main : la fenetre ne fournit ni adresse ni destination.
    //   os:piper:parler — une chaine validee par `guardString`, plafonnee a 1 000 caracteres, puis
    //     prononcee en local. Aucune ecriture, aucun chemin, aucun reseau a l'usage.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-02 — 165 -> 164. AUCUN canal supprime : `tickets:people` a REJOINT ses
    //   six freres dans `tickets-ipc.ts`, ou il s'enregistre par l'`ipc` INJECTE. Ce fil-piege
    //   compte les `ipcMain.handle` de la zone du process principal, il ne le voit donc plus. Il
    //   n'echappe pas au controle pour autant : le scan ci-dessous, elargi dans le meme
    //   changement, couvre desormais AUSSI les enregistrements par `ipc` injecte — ce qui ferme
    //   au passage un angle mort ANTERIEUR de 16 canaux (tickets, task-manager, veille).
    // MISE A JOUR 2026-09-03 — 164 -> 165. UN canal ajoute, garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Reglages micro')` :
    //   `os:micro:reglages` — ouvre la page micro de Windows. Il ne prend AUCUNE url : l'adresse
    //     est une constante ecrite cote main, la fenetre ne peut que la declencher.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-09-04 — 165 -> 167. DEUX canaux, tous deux gardes des leur PREMIERE ligne :
    //   `outlook:repondre` — arrive avec la tuile Interlocuteurs (commit 51f65bb7) SANS que ce compte
    //     soit remis a jour : le fil-piege etait donc rouge avant ce changement, sur 166. Il ECRIT
    //     (envoie une reponse), l'identifiant et le corps sont valides cote main, et le corps part
    //     par un fichier temporaire — jamais concatene dans une ligne de commande.
    //   `outlook:marquer-lu` — marque des messages comme lus. Ecrit aussi dans la boite, et rien n'en
    //     sort : chaque identifiant est valide contre `^[0-9A-Fa-f]{16,512}$` cote main AVANT de
    //     partir dans un appel COM, et ils voyagent par un fichier temporaire.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-09-05 - 170 -> 172. DEUX canaux, arrives avec la bascule de branche
    //   depuis la barre du chat (commit 058bd531), tous deux gardes des leur PREMIERE ligne
    //   par `assertTrustedRendererSender` (`src/main/ipc/git.ts:43` et `:51`) :
    //   `git:branches` - LIT les branches locales du depot. Aucune ecriture. Le dossier recu est
    //     accepte seulement s'il est une chaine, sinon `process.cwd()`.
    //   `git:checkout` - bascule sur une branche LOCALE existante, REFUSEE si l'arbre de travail
    //     est sale. Le nom de branche n'est pas concatene dans une ligne de commande.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-06 - 174 -> 173. La surface RETRECIT, pour une fois :
    //   `app:test:seed-conversation-scope` est RETIRE. C'etait une fixture d'instance isolee, semant
    //   des traces de fichiers et de Brain pour la preuve d'isolation du panneau Source control. Sa
    //   sonde a ete retiree le meme jour — le panneau n'est plus un onglet, il s'ouvre par un noeud
    //   du graphe, donc la preuve n'avait plus de chemin d'acces —, et ce canal n'avait plus AUCUN
    //   appelant. Un canal IPC sans appelant reste une porte : on la ferme.
    // MISE A JOUR 2026-09-07 - 173 -> 174. UN canal ajoute, garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Outlook')` :
    //   `outlook:nouveau-message` - ENVOIE un message neuf depuis la tuile Interlocuteurs (adresse,
    //     objet, premier message). Il ECRIT et il SORT du poste. Contrairement a
    //     `outlook:repondre`, rien n'est herite d'un element existant : l'adresse vient d'une
    //     saisie. Elle est validee contre `^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}$` cote
    //     main ET dans le script, l'objet est ramene sur une ligne, et objet comme corps partent par
    //     des fichiers temporaires -- jamais concatenes dans une ligne de commande.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-07 - 174 -> 175. UN canal ajoute par le commit 803ac88c, garde des sa
    //   PREMIERE ligne par `assertTrustedRendererSender(event, 'Couleur des boutons de fenetre')` :
    //   `app:titlebar-symbol-color` - pose la couleur des boutons de fenetre pour que la barre de
    //     titre suive le theme. La valeur part vers une API NATIVE de Windows : elle n'est donc
    //     acceptee que sous la forme d'un hexadecimal strict (`^#[0-9a-fA-F]{6}$`), et la fenetre
    //     visee est celle de l'emetteur, jamais un identifiant fourni par le renderer.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-09 - 175 -> 177. DEUX canaux, mesures un par un en rejouant la MEME
    //   detection sur les revisions concernees (175 au commit 2c58539d qui a pose le litteral, 176
    //   avant le surlignage, 177 apres) : le fil-piege etait donc DEJA rouge a 176 avant ce
    //   changement, pour un canal qui n'avait pas ete inscrit. Les deux sont gardes des leur
    //   PREMIERE ligne :
    //   `worktree:rapport-retention` (commit 35d1f351, `src/main/ipc/worktree.ts:59`,
    //     `assertTrustedRendererSender(event, 'RapportRetention')`) - LIT le rapport du balayage de
    //     retention pour l'afficher. Aucune ecriture, aucun parametre recu.
    //   `os:conversations:setHighlight` (`src/main/ipc/conversations.ts:194`,
    //     `assertTrustedRendererSender(event, 'Conversations')`) - pose ou retire le repere visuel
    //     d'une conversation. Il ECRIT, mais rien ne SORT du poste : l'identifiant passe par
    //     `guardString`, et l'etat est ramene a un booleen strict (`rawOn === true`) - aucune valeur
    //     du renderer n'atteint le disque telle quelle, aucun chemin n'est construit depuis l'appel.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-10 - 177 -> 178. UN canal, garde des sa premiere ligne :
    //   `os:conversations:setClaudeAccount` (`src/main/ipc/conversations.ts`,
    //     `assertTrustedRendererSender(event, 'Conversations')`) - memorise le compte Claude
    //     d'UNE conversation. Il ECRIT, mais rien ne SORT du poste : l'identifiant et l'id de
    //     compte passent par `guardString`, `null` est le seul autre cas accepte, et aucun
    //     chemin n'est construit depuis l'appel (le dossier du compte est derive cote store).
    // MISE A JOUR 2026-09-12 - 178 -> 184. SIX canaux ajoutes, relus un par un AVANT de toucher le
    //   compte. Le fil-piege etait DEJA rouge avant ce tour : les six existaient sans que ce
    //   compteur soit repris. Tous portent `assertTrustedRendererSender` des leur PREMIERE ligne.
    //   QUATRE viennent de l'onglet « Files » du panneau de droite (`src/main/ipc/project-files.ts`) :
    //   `project:root` - rend la racine du projet courant. Aucune ecriture, aucun parametre recu.
    //   `project:list` - liste UN dossier. Le renderer n'envoie qu'un chemin RELATIF ; la racine
    //     vient du processus principal, jamais de l'appel.
    //   `project:read` - lit UN fichier texte sous cette racine (`guardString` sur le chemin).
    //   `project:write` - REMPLACE le contenu d'un fichier EXISTANT sous cette racine. Il ECRIT,
    //     mais rien ne SORT du poste : chemin et contenu passent par `guardString`, le chemin est
    //     resolu puis verifie sous la racine (un `..`, un chemin absolu ou un lien qui sort est
    //     refuse), et aucun fichier n'est cree.
    //   DEUX viennent de la diarisation locale (`src/main/ipc/diarisation.ts`) :
    //   `os:diarisation:etat` - LECTURE SEULE de la presence du modele. Aucun argument du renderer.
    //   `os:diarisation:installer` - telechargement EXPLICITE vers des URL CONSTANTES du module :
    //     le renderer ne fournit ni URL, ni chemin, ni nom de fichier.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-12 - 184 -> 185. UN canal ajoute par le commit 2d0bd9ca, relu AVANT de
    //   toucher le compte, garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'ArenaDuelsParWorkflow')` :
    //   `arena:duelsParWorkflow` (`src/main/ipc/perf.ts`) - LECTURE SEULE des mesures de duels
    //     deja ecrites dans les donnees de l'application. Aucune ecriture, et rien ne sort du
    //     poste. Le renderer ne fournit AUCUN chemin ni chaine : son unique argument est un
    //     nombre, ramene a un entier strictement positif (`Math.floor`), 500 par defaut des qu'il
    //     n'est pas un nombre. La racine des donnees vient du processus principal.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-13 - 185 -> 187. DEUX canaux ajoutes par le commit c1faa566, relus AVANT
    //   de toucher le compte, gardes des leur PREMIERE ligne par `assertTrustedRendererSender` :
    //   `os:disk-usage` (index.ts) - LECTURE SEULE de l'inventaire du dossier de donnees deja
    //     calcule au demarrage. Aucun argument venant du renderer, aucune ecriture, rien ne sort
    //     du poste ; la racine des donnees vient du processus principal.
    //   `chat:orientations` (index.ts) - LECTURE SEULE des consignes deja journalisees pour UNE
    //     conversation. Son unique argument est rejete s'il n'est pas une chaine non vide.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-13 - 187 -> 188. UN canal ajoute par ce tour, garde des sa PREMIERE
    //   ligne par `assertTrustedRendererSender(event, 'Presence systeme des runs')` :
    //   `os:presence` (index.ts) - la fenetre dit combien de runs tournent, pour la jauge de la
    //     barre des taches et le texte de l'icone de notification. Rien ne SORT du poste : les
    //     trois champs recus sont ramenes a des NOMBRES (tout le reste devient 0), aucun texte du
    //     renderer n'atteint l'OS, aucun chemin n'est construit depuis l'appel.
    // MISE A JOUR 2026-09-13 - 187 -> 188. UN canal imputable a ce changement, garde des sa
    //   premiere ligne : `os:conversations:split` (`src/main/ipc/conversations.ts`,
    //   `assertTrustedRendererSender(event, 'Conversation split')`) - DEPLACE la suite d'un fil vers
    //   une conversation neuve. Il ECRIT, mais rien ne SORT du poste : les deux identifiants passent
    //   par `guardString`, aucun chemin n'est construit depuis l'appel.
    // ATTRIBUTION DE L'ECART, mesuree avant de toucher le chiffre (methode de la lecon Brain :
    //   rejouer la MEME regex sur une revision archivee) : `git archive c1faa566 src`, puis
    //   `creerLecteurSource('<archive>/src/main')` rend 187 canaux AVANT ce travail, 188 apres. Le
    //   compteur etait donc deja perime de TROIS canaux a la revision c1faa566 - trois canaux
    //   ajoutes sans etre inscrits ici, qui ne viennent pas de ce changement.
    // MISE A JOUR 2026-09-13 - 188 -> 189. Les DEUX mises a jour ci-dessus sont nees de deux
    //   travaux paralleles qui comptaient chacun 187 -> 188 : reunis, ils ajoutent DEUX canaux
    //   (`os:presence` et `os:conversations:split`), donc 189. Mesure relue apres fusion.
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // MISE A JOUR 2026-09-15 - 189 -> 188. UN canal RETIRE, sur decision produit explicite de
    //   l'utilisateur (« pas de bouton scinder ») : `os:conversations:split`
    //   (`src/main/ipc/conversations.ts`) est supprime avec toute sa chaine - la methode `split`
    //   de `ConversationStore`, l'API `conversationsSplit` du preload et ses tests. Le geste
    //   n'avait AUCUN appelant dans le renderer : la chaine etait morte de bout en bout. Le `fork`
    //   voisin, lui, reste branche (`ChatView.tsx`) et n'est pas touche.
    //   La surface RETRECIT donc d'un canal : `unguarded` reste VIDE, aucune garantie ne faiblit.
    // ATTRIBUTION DE L'ECART, mesuree et non supposee : le compteur inscrit ici disait 189, mais la
    //   surface REELLE en comptait 192 avant ce tour - le commentaire du 2026-09-13 ci-dessus
    //   signalait deja TROIS canaux ajoutes sans etre inscrits, et personne ne les a rattrapes.
    //   Preuve du delta imputable a CE changement : `ipcMain.handle(` compte 242 occurrences sous
    //   `src/main` a la revision publiee et 241 apres la suppression de `os:conversations:split`,
    //   soit EXACTEMENT un canal en moins. 192 - 1 = 191. Le chiffre monte donc de 189 a 191 non
    //   pas parce que la surface grandit, mais parce qu'on cesse de trainer un compteur perime ;
    //   la garantie reelle reste `unguarded` VIDE, qui n'a jamais faibli.
    // +1 le 2026-09-18 : `window:detach-view` — un onglet lâché hors de la fenêtre
    //   ouvre sa vue dans une fenêtre séparée ; gardé par `assertTrustedRendererSender`.
    // MISE A JOUR 2026-09-15 - 189 -> 193. ATTRIBUTION DE L'ECART, mesuree avant de toucher le
    //   chiffre : la MEME detection (`(?:ipcMain|ipc)\.handle`) rejouee sur les fichiers de
    //   `src/main` a la revision de base de ce travail rend 192 canaux, et 193 apres ; ce travail
    //   en ajoute donc UN SEUL. Les TROIS autres etaient deja arrives par la mise a jour amont
    //   sans reprise du compte : le fil-piege etait DEJA ROUGE avant ce tour.
    // UN canal ajoute par ce travail, garde des sa PREMIERE
    //   ligne par `assertTrustedRendererSender(event, 'GitAction')` :
    //   `git:action` (`src/main/ipc/git.ts`) - LE GESTE de glisser-deposer du graphe (demande
    //     utilisateur du 2026-09-15). Il ECRIT dans le depot, et c'est le canal le plus sensible de
    //     cette liste : il ne recoit donc AUCUNE ligne de commande. Le renderer envoie un TYPE de
    //     geste et des noms ; `git-action-main.ts` valide (nom de branche contre
    //     `^[A-Za-z0-9][A-Za-z0-9._/-]*$`, empreinte contre `^[0-9a-f]{7,40}$`) puis ASSEMBLE la
    //     ligne git. Deux gestes en liste blanche, tous deux en AVANT (`merge --no-ff`,
    //     `cherry-pick`) ; `rebase`, `reset`, `branch -f`, `push --force` sont refuses par
    //     construction, avec un test qui le prouve (`git-action-main.test.ts`).
    //   `unguarded` reste VIDE : la surface grandit, aucune garantie ne faiblit.
    // FUSION 2026-09-16 - les DEUX mises a jour du 2026-09-15 ci-dessus sont nees en parallele :
    //   l'une RETIRE `os:conversations:split` (191), l'autre AJOUTE `git:action` (193 depuis un
    //   compte perime). Reunies sur la meme base, elles donnent 191 + 1 = 192, chiffre MESURE ici
    //   par le test lui-meme et non deduit. `unguarded` reste VIDE.
    // FUSION 2026-09-17 - base amont a 197 canaux ; ce travail en ajoute UN (`git:action`) : 198.
    // FUSION 2026-09-21 - ATTRIBUTION MESUREE de 198 -> 200, avant de toucher le chiffre :
    //   la meme detection rejouee sur src/main hors tests rend 200 canaux a la revision amont et
    //   201 apres ce travail -> CE travail en ajoute UN SEUL (`git:action`, garde des sa premiere
    //   ligne ; `unguarded` reste vide). Le +1 restant etait DEJA arrive par la mise a jour amont
    //   sans reprise du compte : le fil-piege etait deja rouge avant cette integration.
    // MISE A JOUR 2026-09-23 — 200 -> 201. UN canal ajoute, relu AVANT de toucher le compte :
    //   `os:dossiersClaudeCli` — import des projets claude.exe dans la liste des dossiers du Chat.
    //     LECTURE SEULE du profil `~/.claude.json` resolu cote main depuis
    //     l'environnement : AUCUN argument ne vient du renderer, donc aucun chemin injectable.
    //     Ne rend que les CLES de `projects` filtrees (jamais jetons ni comptes du profil). Il
    //     porte `assertTrustedRendererSender(event, 'Dossiers Claude CLI')` des sa PREMIERE ligne.
    //     Aucune ecriture, aucune execution. `unguarded` reste VIDE.
    //     fix-ok: cause mesuree — ce fil-piege compte les canaux d'index.ts ; l'ajout du canal
    //     d'import l'a fait passer de 200 a 201 (rouge avant reprise du compte, vert apres),
    //     exactement le declenchement voulu : forcer l'audit du nouveau canal ci-dessus.
    //   +1 : `project:openInVscode` (bouton « Ouvrir dans VS Code » de l onglet Projet), garde.
    // MISE A JOUR 2026-09-23 — 200 → 201. UN canal ajoute, garde des sa premiere ligne par
    //   `assertTrustedRendererSender(event, 'Conversation import')` :
    //   `os:conversations:importSession` — import d'une session transcript (~/.claude/projects) en
    //   conversation Autowin ; la reference est resolue par `resolveListedSessionAsync` (inventaire,
    //   jamais un chemin forge par le renderer). `unguarded` reste VIDE.
    //   203 + 1 = 204 : les deux ajouts (VS Code / dossiers CLI sur main, importSession de run-37a45ad99156-1) cumulés au salvage.
    // MISE A JOUR 2026-09-28 (maintenance) — 204 -> 207. ATTRIBUTION MESUREE avant de toucher
    //   le compte : la liste des canaux de src/main hors tests, a 4e4e0a61 (commit qui a fige 204) puis
    //   a HEAD, differe d'EXACTEMENT trois canaux, arrives sans reprise du compte (fil-piege rouge
    //   depuis le 23/09). Relus un par un, tous gardes des leur PREMIERE ligne :
    //   `fs:exists` (ipc/project-files.ts, bee67fa4) — `assertTrustedRendererSender(event, 'FsExists')`,
    //     chemin et base par `guardString` ; rend seulement si le chemin existe (`stat`), jamais son
    //     contenu, aucune ecriture.
    //   `os:claude:resets` (ipc/models.ts, 287cf4af) — garde `'Claude resets'`, aucun argument, lecture.
    //   `os:claude:resets:claim` (ipc/models.ts, 287cf4af) — garde `'Claude reset claim'`, `grantId` par
    //     `guardString` puis `GRANT_ID.test` dans `claimClaudeReset` avant tout appel reseau, envoye dans
    //     un corps JSON (jamais une ligne de commande).
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-09-28 — 207 -> 210. TROIS canaux du bouton « Lancer » du panneau
    //   Fichiers (`src/main/ipc/lancement.ts`), mesures : 210 au lancement de ce test, exactement ces
    //   trois en plus. Tous gardes des leur PREMIERE ligne par `assertTrustedRendererSender` :
    //   `lancement:etat` ('LancementEtat') — LECTURE : l'etat du lancement et la commande declaree.
    //   `lancement:demarrer` ('LancementDemarrer') — EXECUTE une commande, mais le renderer n'en
    //     fournit NI la ligne NI le dossier : son seul argument est l'identifiant de conversation
    //     (`guardString`) ; le dossier est deduit cote principal (`dossierDeTravailDuTour`, meme regle
    //     que `project:*`), la commande est lue dans la declaration de ce dossier
    //     (`.autowin/scripts.json`, sinon `.conductor/settings.toml`, sinon `package.json`).
    //   `lancement:arreter` ('LancementArreter') — arrete l'arbre de processus lance par CE bouton pour
    //     CETTE conversation, et lui seul (`taskkill /T` sur son propre PID).
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-08 — 210 -> 213. ATTRIBUTION MESUREE avant de toucher le compte :
    //   ce test etait DEJA rouge a 212 avant ce changement. Les DEUX canaux non inscrits viennent du
    //   commit 853d8b64 (TV du bureau cache), relus : `hdesk:tv:act` et `hdesk:tv:basculer`
    //   (`src/main/index.ts`), gardes des leur PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Petite TV du bureau caché')`.
    //   UN canal ajoute par ce tour : `app:color-scheme` ('Schema de couleurs') — pose
    //   `nativeTheme.themeSource` pour que `prefers-color-scheme` suive le theme Autowin. N'accepte
    //   que `dark` ou `light` ; rien d'autre n'est lu ni ecrit. `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-10 — 213 -> 215. DEUX canaux de LECTURE pour le graphe du chat
    //   (`src/main/index.ts`, logique dans `activity/trace-allegee.ts`), gardes des leur PREMIERE ligne
    //   par `assertTrustedRendererSender` :
    //   `os:causalTrace:graphe` ('Causal trace graph') — la trace de LA conversation (`guardString`)
    //     sans ses contenus ; n'ecrit rien.
    //   `os:causalTrace:charges` ('Causal trace payloads') — les charges des seuls evenements nommes
    //     de cette conversation, aux seuls genres demandes ; listes bornees (500 ids, 32 genres) et
    //     refusees si mal formees. N'ecrit rien. `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-11 — 215 -> 216. UN canal, garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'SetConversationModel')` (`src/main/ipc/roles.ts`) :
    //   `os:conversations:setModel` — memorise le modele d'UNE conversation. Il ECRIT, mais rien ne
    //   SORT du poste : l'id doit etre une chaine non vide, le couple fournisseur/modele/effort est
    //   VALIDE contre le catalogue (`validerModeleDeConversation`) avant toute ecriture, `null` est
    //   le seul autre cas accepte (effacer), et aucun chemin n'est construit depuis l'appel.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-11 — 216 -> 219. TROIS canaux, chacun garde des sa PREMIERE
    //   ligne par `assertTrustedRendererSender` :
    //   `prod:autorite:proposition` ('Protection de production', `index.ts`) — PROPOSE la liste de
    //     production depuis le catalogue SQL. LECTURE SEULE : il lit les bases exploitees et la
    //     declaration actuelle, rend un CONTENU a recopier, et n'ecrit AUCUN fichier — la declaration
    //     reste ecrite par un humain (`prod-autorite-depuis-catalogue.ts`). Aucun argument recu.
    //   `os:petitesTaches` ('PetitesTaches') et `os:setPetitesTaches` ('SetPetitesTaches')
    //     (`src/main/ipc/roles.ts`) — le modele des petites taches, ajoutes par un autre travail du
    //     meme jour : lecture de l'etat, et ecriture d'un binding VALIDE contre le catalogue
    //     (`assertRuntimeBindingAvailable`) avant toute ecriture ; `null` efface.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-15 — 219 -> 224. ATTRIBUTION MESUREE : ce test etait DEJA rouge
    //   (224) ; la difference des noms de canaux entre 81e6c36d et l'arbre courant donne exactement ces
    //   cinq, tous gardes des leur PREMIERE ligne par `assertTrustedRendererSender` (`src/main/index.ts`) :
    //   `runs:turnJournalGestes` ('TurnJournalGestes', 3480a25e) — LECTURE des gestes des tours d'UNE
    //     conversation ; l'id passe par `guardString` puis `safeSegment` avant de former un chemin
    //     (`resumerGestesDesTours`, `runs/turn-journal.ts`). N'ecrit rien.
    //   `os:brain-reglage` ('Brain', 4fd18e51) — LECTURE du reglage du Brain.
    //   `os:brain-reglage:choisir-dossier` ('Brain') — ouvre le selecteur de dossier natif ; le
    //     chemin vient de l'utilisateur, pas du renderer.
    //   `os:brain-reglage:enregistrer` ('Brain') — ECRIT le reglage : chemin ABSOLU exige et dossier
    //     existant, sinon refus ; un depot n'est clone que dans un dossier absent ou vide, par
    //     `execFile('git', ['clone', '--', depot, dossier])` — pas de shell, `--` contre une option
    //     deguisee en URL (`brain-reglage.ts`).
    //   `os:brain-reglage:reset` ('Brain') — efface ce reglage seul ; aucun argument.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-16 — +1. UN canal, garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Dossier personnel')` (`src/main/index.ts`) :
    //   `os:dossierPersonnel` — rend le dossier personnel (`homedir()` canonise), cible de l'entree
    //   « This computer » du choix du dossier de travail. LECTURE SEULE, aucun argument recu, rien
    //   n'est ecrit ni execute. `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-16 — +3. Vue « Bureaux cachés » : TROIS canaux
    //   (`src/main/index.ts`, registerHdeskTvIpc), chacun garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Vue Bureaux cachés')`, Windows seulement :
    //   `hdesk:gestion:bureaux` — LECTURE de la liste des bureaux vivants et du registre ; aucun argument.
    //   `hdesk:gestion:fermer` — ne recoit que l'IDENTIFIANT (motif ID_BUREAU) ; le fil passe a
    //     hdesk-fermer.ps1 est lu dans la FICHE, jamais pris de l'ecran (`fermerBureauGere`).
    //   `hdesk:gestion:creer` — demande VALIDEE (`refusCreation`) avant tout lancement ; les valeurs
    //     partent entre apostrophes PowerShell echappees dans une commande encodee, jamais par un shell.
    //   `unguarded` reste VIDE.
    // Fusion des deux (mise a jour du 2026-10-18) : 224 + 1 + 3 = 228.
    // MISE A JOUR 2026-10-22 — 228 -> 236. ATTRIBUTION MESUREE : canaux de 0a9296e6
    //   (dernier compte) compares a l'arbre de ce travail — NEUF ajoutes, UN retire
    //   (`os:conversations:routeMessage`). Ce test etait DEJA rouge a 235 sur main avant ce travail.
    //   HUIT ajoutes par d'autres fils (+7 nets avec le retrait), deja dans main et gardes : `git:branch`,
    //   `hdesk:gestion:choisirExe`, `os:conversations:memoire`, `…:oublierFait`,
    //   `…:revenirAuTour`, `…:essaisEnParallele`, `…:comparerLesFacons`, `…:garderEssai`.
    //   UN ajoute par ce travail : `workflows:resultatsReels` (`ipc/perf.ts`), garde des sa
    //   PREMIERE ligne par `assertTrustedRendererSender(event, 'WorkflowResultatsReels')` — LECTURE
    //   des traces causales pour la vue Workflows ; AUCUN argument du renderer, le dossier lu vient
    //   du processus principal ; n'ecrit rien. `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-22 — 236 -> 238. ATTRIBUTION MESUREE : canaux
    //   d'origin/main 4cc80ec2 compares a l'arbre du salvage — DEUX ajoutes, aucun retire :
    //   `os:carteDesBesoins` ('CarteDesBesoins', `ipc/carte-des-besoins.ts`) — LECTURE
    //     seule du journal des besoins ; aucun argument du renderer, n'ecrit rien.
    //   `app:carte-fin-de-tour-palette` ('Couleurs de la carte de fin de tour', `index.ts`)
    //     — `definirPaletteDeCarte` n'accepte que huit `#rrggbb` avant de les poser dans du CSS.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-23 — 238 -> 239. ATTRIBUTION MESUREE : noms de canaux de HEAD
    //   (e78e0c30) compares a l'arbre de ce travail. Ce test etait DEJA rouge a 236 avant ce travail :
    //   DEUX retires par un travail NON COMMITE d'un autre fil (`index.ts` et
    //   `orchestration-budget.ts` modifies) : `os:orchestrationBudget:get` et `…:set`.
    //   TROIS ajoutes par ce travail (`ipc/carte-des-besoins.ts`, liens prompt -> work item), gardes
    //   des leur PREMIERE ligne par `assertTrustedRendererSender(event, 'CarteDesBesoins')` :
    //   `os:carte:lierWorkItem` — ECRIT une ligne dans `liens-work-items.jsonl` (userData), seulement
    //     apres avoir verifie que la demande existe dans son fil et LU la fiche chez le fournisseur ;
    //     le numero passe par `lireSaisieDeWorkItem` (entier positif 32 bits) avant tout appel.
    //   `os:carte:delierWorkItem` — ECRIT une ligne « delier » dans le meme fichier, memes controles.
    //   `os:carte:verifierMentions` — AUCUN argument ; LIT des fiches (plafond 20 par passe). Aucun
    //     des trois ne recoit d'ecriture chez le fournisseur (seul `tickets.get` leur est passe).
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-25 — 239 -> 242. ATTRIBUTION MESUREE : noms de canaux de HEAD
    //   (bbe0569f) et de 8ab2cbc3 compares a l'arbre de ce travail, avec la regex de ce test.
    //   Ce test etait DEJA rouge a 240 sur HEAD avant ce travail : UN ajoute par un autre run
    //   (494e7d45, `index.ts`), garde des sa PREMIERE ligne : `os:messagesEntreFils`
    //   ('Messages entre fils') — LECTURE des messages d'agents d'un fil, identifiant passe par
    //   `guardString`.
    //   DEUX ajoutes par ce travail (`index.ts`, interrupteur « Mascotte du bureau » de
    //   Settings · Interface), gardes des leur PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Mascotte du bureau')` :
    //   `os:mascotte` — LECTURE d'un booleen (`mascotte.json`, %APPDATA%\autowin-os) ; aucun argument.
    //   `os:mascotte:afficher` — ECRIT ce booleen ; `ecrireMascotteAffichee` refuse toute valeur
    //     qui n'est pas un vrai booleen, puis affiche ou ferme la fenetre de la mascotte.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-26 — 239 -> 241. ATTRIBUTION MESUREE (noms de canaux du commit
    //   8ab2cbc3 qui a pose 239, de HEAD 85d86866 et de l'arbre de ce travail) : ce test etait DEJA
    //   rouge a HEAD (240), un canal ayant ete ajoute sans mise a jour du compte :
    //   `os:messagesEntreFils` — LECTURE seule des messages affiches d'un fil, garde des
    //     sa premiere ligne par `assertTrustedRendererSender(event, 'Messages entre fils')`.
    //   UN ajoute par ce travail, garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Plans de lots')` :
    //   `os:plansDeLots` — tableau d'un plan de lots et gestes de l'UTILISATEUR (accepter, refuser,
    //     arreter, reprendre) ; identifiants passes par `guardString`, le fil chef doit etre celui du
    //     plan (`CoordinateurDesPlans`), sinon refus. C'est le seul chemin qui lance un plan : l'outil
    //     de l'agent ne fait que deposer, lire l'etat et relancer un lot.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-26 (integration du fil chef sur main 04ff1bce) — 241 -> 242.
    //   UN ajoute par la traduction anglaise (run-c7dc3f2f7237-1, `ipc/langue.ts`), integree sur main
    //   sans mise a jour du compte. Mesure sur l'arbre fusionne : 242 canaux, `unguarded` VIDE.
    // REUNION 2026-10-26 : fil chef + traduction (242, commit 07d5ad03) et mascotte
    //   NON COMMITEE (+2) dans le meme arbre de travail -> 244, mesure par ce test.
    // 2026-10-26 — compte INCHANGE : `os:plansDeLots` gagne un geste « tous », LECTURE
    //   seule et sans fil (tous les plans gardes, reduits au chef et aux fils de lots), pour ranger
    //   la liste des conversations en un appel. Meme garde des la premiere ligne ; `action` passe par
    //   `guardString` avant tout, et les gestes qui ecrivent exigent toujours le fil chef du plan.
    // 2026-10-30 — compte INCHANGE : `os:plansDeLots` gagne un geste « phrases », LECTURE
    //   seule : la ligne que dit chaque lot du plan du fil donne, rien d'autre des messages. Meme
    //   garde des la premiere ligne, fil passe par `guardString`.
    // MISE A JOUR 2026-10-28 — 244 -> 247, mesure par ce test (vert a 244 avant ce
    //   travail). TROIS ajoutes (`ipc/carte-des-besoins.ts`, dossier ou le Board est recopie), gardes
    //   des leur PREMIERE ligne par `assertTrustedRendererSender(event, 'Dossier du Board')` :
    //   `os:board-dossier` — LECTURE de l'etat du dossier ; aucun argument.
    //   `os:board-dossier:choisir` — le chemin vient du SELECTEUR NATIF (`pickDirectory`), jamais
    //     d'un texte de la vue ; il doit etre complet et exister avant d'etre ecrit dans
    //     `board-dossier.json` (userData).
    //   `os:board-dossier:effacer` — supprime ce seul fichier de reglage ; aucun argument.
    //   `os:carteDesBesoins` recoit en plus les etats poses a la main : chaque entree passe par
    //   `etatManuelLisible` (etage connu, nombre fini) et un id `[\w.-]{1,80}`, 20 000 au plus.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-28 — 247 -> 249, DEUX ajoutes dans
    //   `ipc/carte-des-besoins.ts`, gardes des leur PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Dossier du Board')` :
    //   `os:board-collegues` — LECTURE seule des Boards des autres postes ; aucun
    //     argument, le dossier est celui regle sur le poste, jamais un chemin recu de la vue.
    //   `os:board-dossier:projets` — les projets recopies dans le dossier : une liste de
    //     CLES de projet (jamais un chemin lu ou ecrit), passee par `projetsPartagesLisibles`
    //     (chaines seules, 500 au plus) ; illisible = refus, rien n'est retenu. `null` = tous.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-28 — 249 -> 251. ATTRIBUTION MESUREE : ce test etait DEJA
    //   rouge a 250 avant ce changement, sur `os:board-dossiers-du-chat` (`ipc/carte-des-besoins.ts`,
    //   travail non commite, garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Dossiers du Chat')`). PLUS UN, garde des sa PREMIERE
    //   ligne par `assertTrustedRendererSender(event, 'Outlook')` :
    //   `outlook:ouvrir-piece` — OUVRE une piece jointe RECUE de la tuile Interlocuteurs. Rien n'est
    //     ecrit dans la boite. L'identifiant est valide contre `^[0-9A-Fa-f]{16,512}$`, le rang est un
    //     entier 1..50, le nom passe `nomPieceAcceptable` (aucun separateur de chemin) et un type qui
    //     LANCE un programme (liste « Level 1 » d'Outlook) est refuse avant tout script ; nom et
    //     chemin partent par un fichier temporaire UTF-8, jamais en ligne de commande.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-28 — 251 -> 255, MESURE sur l'arbre partage. ATTRIBUTION :
    //   ce test etait DEJA rouge a 254 avant ce changement, sur TROIS canaux non commites
    //   Brain perso, `index.ts` : `os:brain-perso`, `os:brain-perso:enregistrer`,
    //   `os:brain-perso:reset`. PLUS UN, garde des sa PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Dossier du Board')` (`ipc/carte-des-besoins.ts`) :
    //   `os:board-dossier:nom` — le nom de ce poste sur le Board. Le texte passe par
    //     `nomDuPosteLisible` (chaine, caracteres de controle retires, 80 au plus ; vide ou `null` =
    //     le compte Windows) ; illisible = refus, rien n'est retenu. Ecrit seulement dans
    //     `board-dossier.json` (userData) ; aucun chemin recu de la vue.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-29 — +2, choix « Magicien / Basique » de la mascotte
    //   (`index.ts`), gardes des leur PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Mascotte du bureau')` :
    //   `os:mascotte:style` — LECTURE du style (`mascotte.json`, %APPDATA%autowin-os) ; aucun argument.
    //   `os:mascotte:choisir-style` — ECRIT ce style ; `ecrireStyleMascotte` refuse tout ce qui n'est
    //     pas `magicien` ou `basique`, puis la fenetre de la mascotte est recreee dans ce style.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-29 — 257 -> 258, MESURE sur l'arbre partage. UN canal, garde
    //   des sa PREMIERE ligne par `assertTrustedRendererSender(event, 'Brain')` (`ipc/brain.ts`) :
    //   `os:loadBrainGraphReunis` — LECTURE des deux Brains relies par leurs ponts. Seul argument :
    //     le plafond d'affichage (`lod`, nombre sinon ignore) ; AUCUN chemin recu de la vue — le
    //     worker resout lui-meme la racine d'equipe et celle du Brain perso regle.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-29 (lot 2/5) — 258 -> 278, MESURE sur la copie de travail
    //   (258 avant, 278 apres). VINGT canaux du navigateur integre du chat (`ipc/navigateur.ts`),
    //   EXACTEMENT ceux de `CANAUX_NAVIGATEUR` (`src/shared/navigateur.ts`, sauf `evenementEtat`,
    //   qui va du principal vers le rendu), tous gardes des leur PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Navigateur intégré du chat')`. Chaque argument est
    //   verifie AVANT d'atteindre le moteur (`navigateur.test.ts`). Ce qu'ils touchent :
    //   des pages DANS la fenetre principale (`WebContentsView` bac a sable, sans Node), deux
    //   fichiers de reglages en userData (`navigateur-reglages.json`, `navigateur-sites.json`),
    //   l'effacement des donnees de SES deux sessions, et une sortie vers le navigateur du systeme
    //   limitee a http(s) par le moteur. Une adresse recue de la vue n'est QUE chargee dans un
    //   onglet (http, https ou file:, liste de `normaliserUrlNavigateur`) : aucune ecriture disque.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-30 (pas-a-pas du navigateur integre, lot 1/3) — 278 -> 279,
    //   MESURE par ce test (rouge a 279 avant cette ligne). UN canal dans `ipc/navigateur.ts`, garde
    //   des sa PREMIERE ligne par `assertTrustedRendererSender(event, 'Navigateur intégré du chat')` :
    //   `navigateur:piloter` — boutons Pause / Reprendre / Pas suivant / Reprendre la main / Rendre la
    //     main d'UN fil. Identifiant de fil passe par `guardIdentifiant` (non vide, 200 au plus),
    //     ordre par une liste FERMEE de cinq valeurs ; tout le reste est refuse avant le moteur. Le
    //     moteur ne fait que retenir, liberer ou refuser les gestes de l'agent : aucune page
    //     chargee, aucune ecriture disque. Aucune protection retiree.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-30 (Alt+clic sur toute l'app) — 279 -> 281, MESURE par ce test
    //   (rouge a 280 sur le main intact, 281 avec le canal ci-dessous). DEUX canaux, gardes des leur
    //   PREMIERE ligne par `assertTrustedRendererSender` :
    //   `app:capturer-element` (`ipc/capture-element.ts`) — image de l'element designe par Alt+clic.
    //     Ne capture que la fenetre qui demande (`event.sender`) ; rectangle controle avant toute
    //     capture (nombres finis, positifs, 32 768 au plus), aucune ecriture disque.
    //   `run:gitApresFil:set` (e22e609b) — laisse hors compte par ce commit. Interrupteur
    //     de « publier apres un fil », relu ici et non ecrit a sa place.
    //   Aucune protection retiree. `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-30 (fenetre de question noire) — litteral INCHANGE a 279, et il
    //   faut dire pourquoi, MESURE par `creerLecteurSource` sur les deux arborescences. Ce test etait
    //   deja rouge avant ce canal : 280 sur `main` (825ccd5a) et 278 dans la copie partagee, ou
    //   un fil a du travail non commite dans `ipc/navigateur.ts` (les 3 canaux d'annotations
    //   retires, `navigateur:prendre-elements-choisis` ajoute, soit 2 de moins). Avec le canal
    //   ci-dessous : 281 - 2 = 279, le total une fois les deux travaux publies. UN canal ajoute, garde
    //   des sa PREMIERE ligne par `assertTrustedRendererSender(event, 'Model question')` :
    //   `model:question:pending` — la page de question demande la sienne une fois prete. Lecture
    //     seule, sans argument, et bornee a `event.sender.id` : une page n'atteint jamais la question
    //     d'une autre fenetre. Il remplace l'envoi `model:question`, retire avec son pont preload.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-31 (mise a jour d'Autowin) — 281 + 1 - 2 = 280 : les 281
    //   sur origin/main, plus `model:question:pending`, moins les 2 du travail
    //   dans `ipc/navigateur.ts`. Les deux blocs ci-dessus ont ete ecrits sans se voir.
    //   Aucune protection retiree. `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-31 — 280 + 2 + 6 = 288, MESURE par ce test (rouge a 288).
    //   DEUX canaux de la question a cote (`ipc/question-a-cote.ts`, lot 1/3), gardes des leur PREMIERE
    //   ligne par `assertTrustedRendererSender(event, 'Question à côté')` : `question-a-cote:poser` et
    //   `question-a-cote:annuler`. Identifiant de fil borne a 200, question non vide et bornee a
    //   4 000 caracteres, tout le reste refuse avant le moteur. Le moteur lance le CLI sans aucun
    //   outil utilisable, sur une copie jetable de la session : aucune ecriture de la vue n'atteint
    //   le disque, et annuler n'arrete que le processus de cette question.
    //   SIX canaux du terminal integre (`ipc/terminal.ts`, lot 3/3) : `terminal:etat`, `ouvrir`,
    //   `ecrire`, `redimensionner`, `fermer`, `tampon`, gardes eux aussi. Leur raison est au lot 3.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-10-31 (la vraie mascotte sur l'accueil d'un fil vide) — 288 + 2 =
    //   290, MESURE par ce test (rouge a 288). Gardes des leur PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Mascotte du bureau')` (`index.ts`) :
    //   `os:mascotte:page` — LECTURE seule : rend le HTML fixe de la mascotte ; aucun argument.
    //   `os:mascotte:feuille-accueil` — LECTURE seule : rend une feuille de style. L'humeur est
    //     comparee a une liste fermee (`HUMEURS_ACCUEIL`), le nombre d'agents ramene a un entier ;
    //     rien de recu n'entre tel quel dans le CSS rendu.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-01 (Des fils fusionnés) — 290 + 1 = 291,
    //   MESURE par ce test. `os:mascotte:theme` est gardé dès sa première ligne, et n'accepte qu'un
    //   identifiant court en lettres, chiffres et tirets.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-03 — 291 -> 298, MESURE par ce test (rouge a 298 sur
    //   origin/main de1b6a0c, avant tout changement). ATTRIBUTION MESUREE : noms de canaux de
    //   b49f020b (qui a pose 291) contre l'arbre courant, 7 ajoutes, aucun retire — comparatif
    //   rejouable : `node scripts/canaux-ipc.mjs <commit du compte precedent>`. Tous gardes des
    //   leur PREMIERE ligne par `assertTrustedRendererSender`. Aucune protection retiree.
    //   CINQ du village commun (a1a91e43) :
    //   `os:conversations:setPrive` (`ipc/conversations.ts`, garde 'Conversations') — marque UN fil
    //     prive ou non. Id passe par `guardString`, drapeau vrai seulement si `=== true` ; n'ecrit
    //     que ce drapeau dans l'etat des conversations.
    //   QUATRE dans `ipc/quartier-presence.ts`, garde 'Présence du quartier' :
    //   `os:quartier-presence:collegues` — LECTURE seule de la presence des AUTRES postes sur le
    //     partage du Board ; aucun argument, dossier et poste viennent du reglage, jamais de la vue.
    //   `os:quartier-presence:agents` — l'instantane des tanukis du poste ; un tableau sinon vide,
    //     relu champ par champ (`agentsAPublierLisibles`, titres bornes et filtres) avant d'etre
    //     ecrit dans le seul `presence.json` du dossier du Board deja regle.
    //   `os:quartier-presence:partager` — l'interrupteur du poste ; tout ce qui n'est pas un booleen
    //     ne fait que relire l'etat. Ecrit seulement `board-dossier.json` (userData).
    //   `os:quartier-presence:etat` — LECTURE seule : ou et quand le fichier a ete ecrit.
    //   DEUX des fiches RUN.md legeres (9d898055, `index.ts`) :
    //   `os:fichesDuFil` (garde 'Fiches du fil') — LECTURE des fiches d'UN fil. Id passe par
    //     `guardString` puis `^[\w-]+$` ; seules les fiches nommees par l'index de l'app
    //     (`demandes/index.jsonl`) sont lues, aucun chemin recu de la vue.
    //   `os:fichesDesDemandes` (garde 'Fiches des demandes') — LECTURE seule, aucun argument : le
    //     chemin de la fiche de chaque demande rangee, tire du meme index.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-04 — 298 -> 299, MESURE par ce test (rouge a 299, signale).
    //   UN canal dans `ipc/quartier-presence.ts`, garde 'Présence du quartier' des sa
    //   PREMIERE ligne : `os:quartier-presence:animal` — l'animal des agents du poste, choisi dans les
    //   reglages de l'Accueil. `null` revient au defaut ; toute autre valeur passe par `animalLisible`
    //   (liste fermee `ANIMAUX_AGENTS`) et une valeur inconnue ne fait que relire l'etat. Ecrit
    //   seulement `board-dossier.json` (userData), puis `presence.json` au rythme deja borne.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-05 — 299 -> 300, MESURE par ce test (rouge a 299) et NOMME par
    //   `node scripts/canaux-ipc.mjs 957bad83e HEAD` : un seul ajout, venu de dbaf751d9.
    //   UN canal dans `ipc/quartier-presence.ts`, garde 'Présence du quartier' des sa PREMIERE ligne :
    //   `os:quartier-presence:masques` — les postes a qui ce poste masque ses agents, choisis dans les
    //   reglages de l'Accueil. Pas une liste : ne fait que relire l'etat. Sinon `postesLisibles` ne
    //   garde que des chaines, 50 au plus, 64 caracteres au plus, sans caractere de controle ou
    //   invisible ni `<>:"/\|?*`, sans doublon. Ecrit seulement `board-dossier.json` (userData), puis
    //   `presence.json` au rythme deja borne. `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-06 — 300 -> 301, MESURE par ce test (rouge a 301). UN canal dans
    //   `ipc/quartier-presence.ts`, garde 'Présence du quartier' des sa PREMIERE ligne :
    //   `os:quartier-presence:tenue` — la couleur de tenue des agents du poste, choisie sous l'animal
    //   dans les reglages de l'Accueil. `null` revient a la tenue d'origine ; toute autre valeur passe
    //   par `tenueLisible` (liste fermee `TENUES_AGENTS`) et une valeur inconnue ne fait que relire
    //   l'etat. Ecrit seulement `board-dossier.json` (userData), puis `presence.json` au rythme deja
    //   borne. `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-06 — 301 -> 305, MESURE par ce test (rouge a 305) et NOMME par
    //   `node scripts/canaux-ipc.mjs b306e4fb9 HEAD` : quatre ajouts, aucun retrait, tous dans
    //   `ipc/coffre-cles.ts` (coffre à clés, section « Clés » des réglages), garde 'Coffre à clés'
    //   des leur PREMIERE ligne. Aucune reponse ne porte une valeur de cle : nom, origine, date et
    //   longueur seulement (`EtatCoffre`).
    //   `coffre:lister` — LECTURE seule, aucun argument.
    //   `coffre:ajouter` — nom passe par la validation du coffre (`ajouterCle`), valeur prise
    //     seulement si c'est une chaine ; ecrit le seul `coffre-cles.bin`, chiffre par `safeStorage`.
    //   `coffre:retirer` — retire UNE cle par son nom ; nom inconnu → erreur lisible, rien d'ecrit.
    //   `coffre:reimporter` — aucun argument : relit les variables du poste (meme regle de noms
    //     qu'au demarrage), sans jamais ecraser une cle saisie par l'utilisateur.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-08 — 305 -> 306, MESURE par ce test (rouge a 306) et NOMME par
    //   `node scripts/canaux-ipc.mjs 37d1b605f HEAD` : un seul ajout, aucun retrait, dans
    //   `ipc/chat.ts`, garde 'Dossier de travail' des sa PREMIERE ligne :
    //   `os:execution-workspace:copie-par-fil` — l'interrupteur « Une copie par fil » des reglages.
    //   L'argument est reduit a `actif === true` (toute autre valeur = eteint) ; ecrit seulement
    //   `copie-par-fil.json` (donnees de l'app), relu au debut du tour suivant. `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-08 — 306 -> 303, MESURE par ce test (rouge a 303) et NOMME par
    //   `node scripts/canaux-ipc.mjs HEAD` : aucun ajout, trois retraits, dans `ipc/conversations.ts`
    //   — le bouton « ×3 » (Essaie 3 façons) est supprimé, Arena fait ce travail :
    //   `os:conversations:essaisEnParallele`, `…:comparerLesFacons`, `…:garderEssai`.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-08 — 303 -> 301, MESURE par ce test (rouge a 301) et NOMME par
    //   `node scripts/canaux-ipc.mjs HEAD` : aucun ajout, deux retraits, dans `ipc/chat.ts` — la
    //   fenetre « Le modele a besoin de toi » est supprimee, un travail bloque tranche lui-meme :
    //   `model:question:pending`, `model:question:answer`. Aucune protection retiree, `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-08 — 301 -> 302 : un seul ajout, aucun retrait, dans `ipc/roles.ts`, garde
    //   `assertTrustedRendererSender(event, 'SetRoutageChatLectureSeule')` des sa PREMIERE ligne :
    //   `os:setRoutageChatLectureSeule` — l'interrupteur
    //   « les questions du chat passent par ce modèle » du bloc des petites tâches. Il n'accepte qu'un
    //   booléen ; rien d'autre n'entre dans `roles.json`. `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-08 — 302 -> 301 : aucun ajout, un
    //   retrait, dans `ipc/chat.ts` — la vue detachee est supprimee (elle s'ouvrait en fenetre
    //   separee par-dessus l'app sans qu'aucun bouton ne la propose plus) : `window:detach-view`.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-10 — 301 -> 302, MESURE par ce test (rouge a 302) : un seul ajout, aucun
    //   retrait, dans `ipc/chat.ts`, garde `assertTrustedRendererSender(event, 'Ultrathink typed
    //   statement')` des sa PREMIERE ligne : `os:ultrathink:tape` — le champ de saisie declare
    //   qu'une personne a tape « ultrathink » dans le texte qu'elle envoie. Il n'accepte qu'une
    //   chaine, gardee en memoire deux heures au plus, et ne peut que monter la reflexion d'UN
    //   tour qui porte ce texte : il n'ecrit rien sur disque. `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-11 — 302 -> 305, MESURE par ce test (rouge a 305) : TROIS ajouts, aucun
    //   retrait, dans `ipc/chat.ts`, gardes des leur PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Affectations des Brains')` : `os:brain-affectations`
    //   (liste), `os:brain-affectations:enregistrer` (cwd + Brain equipe ou perso, valides avant
    //   `brain-affectation.ts`), `os:brain-affectations:retirer` (cwd). Un refus rend une raison
    //   lisible sans rien ecrire (`brain-affectation-canaux.ts`). `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-12 — 305 -> 306, MESURE par ce test (rouge a 306) : un seul ajout, aucun
    //   retrait, dans `ipc/profiles.ts`, garde `assertTrustedRendererSender(event, 'Profiles')` des
    //   sa PREMIERE ligne : `os:profiles:delete` — retire UN profil enregistre d'Agent Studio, id
    //   valide par `guardString` ; le profil « Défaut », porte par le code, est refuse. Il ne
    //   touche pas la topologie en place. `unguarded` reste VIDE.
    // MISE A JOUR 2026-11-24 — 306 -> 305, MESURE par ce test (rouge a 305) : un seul retrait, aucun
    //   ajout, dans `ipc/navigateur.ts` : `navigateur:repondre-accord`. L'accord par site du navigateur
    //   integre est retire (l'utilisateur autorise l'agent partout) ; le moteur ne pose plus de
    //   question et n'ecrit plus `navigateur-sites.json`. `unguarded` reste VIDE.
    // MISE A JOUR 2026-12-02 — 305 -> 306, MESURE par ce test (rouge a 306) : un seul ajout, aucun
    //   retrait, dans `ipc/conversations.ts`, garde `assertTrustedRendererSender(event,
    //   'Conversations')` des sa PREMIERE ligne : `os:conversations:setUiGenerative` — l'interrupteur
    //   « page React » de la saisie du chat. Id valide par `guardString`, seul `true` allume ; il
    //   n'ecrit que ce champ du fil. `unguarded` reste VIDE.
    // MISE A JOUR 2026-12-10 — 306 -> 312, MESURE par ce test (rouge a 309 avant tout changement,
    //   312 apres). ATTRIBUTION MESUREE par `node scripts/canaux-ipc.mjs 078f577e8 HEAD` puis
    //   `HEAD .` : TROIS deja la sans mise a jour du compte — `agy:hooks:list`
    //   (`ipc/capabilities.ts`), `os:fils:exporter` et `os:fils:importer` (`ipc/export-de-fil.ts`).
    //   TROIS de la vue Equipe (`ipc/fils-partages.ts`), gardes des leur PREMIERE ligne par
    //   `assertTrustedRendererSender(event, 'Fils des collègues')` :
    //   `os:fils-collegues` — LECTURE seule des `fils\index.json` des AUTRES postes sur le partage
    //     du Board, valides champ par champ (`indexLisible`) ; aucun argument.
    //   `os:fil-collegue` — LECTURE d'UN fil d'un collegue : compte et id revalides sur leur forme
    //     (`compteLisible`, `identifiantLisible` : aucun separateur, aucun `..`), son propre poste
    //     refuse, fichier borne a 2 Mo et revalide (`filLisible`).
    //   `os:fils-partage:partager` — l'interrupteur « Partager mes fils » ; tout ce qui n'est pas un
    //     booleen est ignore ; n'ecrit que ce champ de `board-dossier.json` (userData).
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-12-10 — 312 -> 318, MESURE par ce test (rouge a 318) et NOMME par
    //   `node scripts/canaux-ipc.mjs HEAD .` : six ajouts, aucun retrait, tous dans
    //   `ipc/demandes-entre-postes.ts` (demandes entre postes de la vue Equipe), gardes
    //   'Demandes entre postes' des leur PREMIERE ligne :
    //   `os:demandes-postes:envoyer` — compte destinataire revalide (`compteLisible`), texte refuse
    //     au-dela de 8 000 caracteres, cible relue par `demandeLisible` ; 20 envois par heure ;
    //     n'ecrit QUE `<dossier du Board>\<mon compte>\envois\<compte>\<id>.json`, id tire au sort.
    //   `os:demandes-postes:recues` — LECTURE de l'etat en memoire ; aucun argument.
    //   `os:demandes-postes:accepter` — compte et id revalides sur leur forme ; seule une demande
    //     deja relue et en attente part, la vue ne fournit aucun texte ; un id note au journal local
    //     n'est jamais relance.
    //   `os:demandes-postes:refuser` — memes controles ; n'ecrit que la reponse dans mon sous-dossier.
    //   `os:demandes-postes:mes-envois` — LECTURE de mes envois et des reponses, bornees en taille.
    //   `os:demandes-postes:autoriser` — compte revalide, seul un booleen compte ; n'ecrit que
    //     `demandes-autorisees.json` (donnees de l'app), jamais lu sur le partage.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-12-11 — 318 -> 320, MESURE par ce test (rouge a 320) et NOMME par
    //   `node scripts/canaux-ipc.mjs 051716ee8 HEAD` puis `HEAD .` : deux ajouts, aucun retrait.
    //   `os:fils:envoyer-a-un-collegue` (`ipc/export-de-fil.ts`) — deja la sans mise a jour du
    //     compte ; garde 'Envoi de fil à un collègue' des sa PREMIERE ligne. Le fichier vient d'un
    //     selecteur ouvert par l'app (la vue ne fournit aucun chemin), borne a 20 Mo et relu comme
    //     un paquet d'export ; compte revalide (`compteLisible`), le sien refuse ; n'ecrit QUE
    //     `<dossier du Board>\<mon compte>\fils-envoyes\<compte>\<id>.autowin-fil`, id tire au sort.
    //   `os:fil-collegue:importer` (`ipc/fils-partages.ts`) — « Importer chez moi » ; garde 'Fils
    //     des collègues' des sa PREMIERE ligne. Compte et id revalides par le lecteur de
    //     `os:fil-collegue` (memes controles, son propre poste refuse) ; la vue ne fournit ni texte
    //     ni dossier ni modele IA ; cree UN fil dans MA liste (`importerTranscript`), rien d'autre.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-12-11 — 320 -> 321, MESURE par ce test (rouge a 321 avec 320 attendus) :
    //   `os:fil-collegue:regler` (`ipc/fils-partages.ts`) — le modele ou le compte que je choisis
    //     pour le fil d'un collegue ; garde 'Fils des collègues' des sa PREMIERE ligne. Compte,
    //     id et changement revalides (`compteLisible`, `identifiantLisible`, `changementLisible` :
    //     un seul champ, modele relu par `modeleLisible`) ; le sien refuse ; n'ecrit QUE
    //     `<dossier du Board>\<mon compte>\reglages\<compte>\<id>.json`. Le poste qui le relit
    //     n'applique qu'a un fil qu'il partage, un modele de SON catalogue, un compte a LUI.
    //   `unguarded` reste VIDE.
    // MISE A JOUR 2026-12-11 — 321 -> 322, MESURE par ce test (rouge a 322 avec 321 attendus) :
    //   `os:demandes-postes:tout-accepter` (`ipc/demandes-entre-postes.ts`) — le reglage LOCAL
    //     « tout accepter » des demandes entre postes ; garde 'Demandes entre postes' des sa
    //     PREMIERE ligne. Seul un booleen compte ; n'ecrit que `demandes-autorisees.json` (donnees
    //     de l'app), jamais lu sur le partage.
    //   `unguarded` reste VIDE.
    // 2026-12-13 — 322 → 326 mesurés avant Fast, puis 327 avec le nouveau canal.
    //   ipc/agy-comptes.ts : os:agyAccounts:list, :add, :switch et :remove vérifient
    //   l'expéditeur avant tout accès aux comptes Gemini (« Gemini accounts … »).
    //   ipc/providers.ts : os:providerFastMode:set vérifie l'expéditeur (« Provider Fast mode »),
    //   le fournisseur et le booléen. L'activation exige un droit actuel sur un modèle du compte.
    //   Seule la préférence locale est enregistrée. Aucun canal sans garde.
    // 2026-12-14 — 327 → 331, MESURÉ par ce test (rouge à 331) et NOMMÉ par
    //   `node scripts/canaux-ipc.mjs HEAD .` : quatre ajouts, aucun retrait, tous dans
    //   `ipc/codex-comptes.ts` (comptes ChatGPT multiples), gardés « ChatGPT accounts … » dès leur
    //   PREMIÈRE ligne. `:list` LIT l'identité par `codex app-server` (`account/read`, sans
    //   renouveler la session) ; `:add` crée un dossier sous les données de l'app et ouvre la connexion
    //   officielle du CLI ; `:switch` et `:remove` revalident l'id (`guardString`) et ne touchent que
    //   `codex-comptes.json` et le dossier du compte nommé. Aucun jeton ne transite.
    // 331 → 332 (scripts/canaux-ipc.mjs) : os:conversations:setSubagentModel dans ipc/roles.ts
    // vérifie l'expéditeur et le catalogue avant de modifier le fil. Seul null efface le choix.
    // 2026-12-16 — 332 → 329, MESURE par `node scripts/canaux-ipc.mjs HEAD .` : aucun ajout, trois
    //   retraits dans `ipc/roles.ts` — suppression du réglage « modèle des petites tâches » et du
    //   routage lecture seule : `os:petitesTaches`, `os:setPetitesTaches`,
    //   `os:setRoutageChatLectureSeule`. Aucune protection retiree, `unguarded` reste VIDE.
    // 2026-12-17 — 329 → 330, MESURÉ par `node scripts/canaux-ipc.mjs HEAD .` : un ajout,
    //   `os:models:marges` (`ipc/models.ts`), gardé « Marge des comptes » dès sa PREMIÈRE ligne.
    //   Lecture seule : nom et quota restant des comptes de ce poste, aucun jeton ; l'identifiant du
    //   fil est revalidé (`guardString`) et ne sert qu'à retrouver son dernier relais.
    // 2026-12-17 — 330 → 331 : un ajout, `chat:integrations` (`ipc/chat-reglages.ts`), gardé
    //   « Intégrations en cours » dès sa PREMIÈRE ligne. Lecture seule : identifiant de fil, heure et
    //   rang des travaux qui entrent dans leur projet ; aucun argument lu.
    // 2026-12-17 — 331 → 332, MESURÉ par ce test : un ajout, `os:models:compteEnService`
    //   (`ipc/models.ts`), gardé « Compte en service » dès sa PREMIÈRE ligne. Lecture seule : nom du
    //   compte dont partent les tokens d'un fil, aucun jeton ; fournisseur et fil revalidés (`guardString`).
    // 2026-12-18 — 332 → 333, mesuré par `node scripts/canaux-ipc.mjs HEAD .`. Seul ajout,
    //   `os:modelesCouncil` (`ipc/chat.ts`), gardé dès la première ligne par assertTrustedRendererSender.
    //   Le fil facultatif est validé par guardString avant de lister les modèles utilisables sans outils.
    // 2026-12-19 — 333 → 334, mesuré par `node scripts/canaux-ipc.mjs HEAD .` : un ajout,
    //   `os:claudeAccounts:autrePersonne` (`ipc/claude-accounts.ts`), gardé « Claude accounts other
    //   person » dès sa première ligne. Id revalidé (`guardString`), marque revalidée (`guardBoolean`) ;
    //   n'écrit que cette marque dans `claude-accounts.json`, ni session ni jeton.
    // 2026-12-24 — 334 → 335 : un ajout, `preflight:genes` (`ipc/preflight.ts`), gardé « Gênes des
    //   agents » dès sa PREMIÈRE ligne. Lecture seule, aucun argument lu : les outils qui ont bloqué le
    //   plus de fils sur 7 jours et les dernières phrases de `signaler_gene`.
    // 2026-12-25 — 335 → 337 : deux ajouts, `historique-local:etat` et `historique-local:creer`
    //   (`ipc/historique-local.ts`), gardés dès leur PREMIÈRE ligne. L'écran ne donne qu'un identifiant
    //   de fil (`guardString`, vide et inconnu refusés) ; le dossier est déduit ici. `creer` écrit un
    //   `.git` dans un dossier qui n'en a pas, jamais une racine de disque ni le dossier utilisateur.
    // 2026-12-25 — 337 → 338 : un ajout, `os:moteur:redemarrer` (`ipc/chat-modeles-et-topologie.ts`),
    //   gardé « Redémarrage du moteur » dès sa PREMIÈRE ligne. Deux gestes admis, tout autre refusé ; il
    //   ne coupe aucun agent : il met en file un redémarrage qui attend leur fin, ou relâche l'attente.
    // 2026-12-25 (2) — 338 → 341 : trois ajouts, `os:conversations:corbeille`, `:restaurer` et
    //   `:effacerDefinitivement` (`ipc/conversations.ts`), gardés dès leur PREMIÈRE ligne. L'écran ne
    //   donne qu'un identifiant (`guardString`), filtré avant de servir de nom de fichier
    //   (`ID_ARCHIVABLE`, `store/corbeille-conversations.ts`) : rien ne sort du dossier de la corbeille.
    // 2026-12-25 (3) — 341 → 342 : un ajout, `perf:dureeHabituelle` (`ipc/perf.ts`), gardé dès sa
    //   PREMIÈRE ligne. Lecture seule : l'écran donne un id de tour (`guardString`), il reçoit une fourchette.
    // 2026-12-26 — 342 → 343 : un ajout, `os:ville` (`ipc/carte-des-besoins.ts`), gardé dès sa PREMIÈRE
    //   ligne. La carte du Board, réduite à la ville de l'Accueil. Seul argument admis :
    //   `true`, qui rend la dernière ville gardée sur ce poste ; l'écran ne donne aucun chemin.
    // 2026-12-26 — 343 → 344 : un ajout, `tests:blocs` (`ipc/tests-view.ts`), gardé dès sa première
    //   ligne. Il liste les fichiers de test sans en jouer ; la racine reçue doit être au registre.
    // 2026-12-26 (2) — 344 → 345 : un ajout, `os:timelineDesFils` (`ipc/chat-traces.ts`), gardé dès sa
    //   PREMIÈRE ligne. Lecture seule : l'écran donne une période et des versions, jamais un chemin.
    // 2026-12-28 — 345 → 347 : deux ajouts, `app:apparence:lire` et `app:apparence:ecrire`
    //   (`ipc/apparence.ts`), gardés dès leur PREMIÈRE ligne. Le fichier est fixe (`apparence.json`) ;
    //   seule une apparence de forme valide (codes courts, taille en nombre) est écrite.
    // 2026-12-28 (2) — 347 → 348 : un ajout, `attentes:agir` (`ipc/preflight.ts`), gardé « Attentes
    //   figées » dès sa PREMIÈRE ligne. Seul un booléen est admis ; il n'écrit qu'un fichier fixe
    //   (`attentes/reglage.json`), qui permet ou non d'arrêter une commande figée d'un agent.
    // 2026-12-28 (3) — 348 → 347 : un retrait, `perf:dureeHabituelle` : la mention « d’habitude »
    //   débordait du bloc Raisonnement et ne servait pas.
    expect(handlers).toHaveLength(347)
    expect(unguarded).toEqual([])
  })

  it('ne laisse AUCUN canal hors d’index.ts échapper au garde', () => {
    // Le fil-piège ci-dessus ne lit QUE `index.ts` : deux canaux réels vivaient ailleurs
    // (`workflow-bench-ipc.ts`, exposés par `preload/index.ts`) et étaient donc invisibles au compte
    // comme à la détection. Ils sont gardés — mais rien ne l'imposait, et le compte « 138 » décrivait
    // une surface de 140. Signalé par un audit externe. On DÉCOUVRE désormais les fichiers au lieu de
    // les énumérer : un canal ajouté dans un nouveau fichier est couvert sans qu'on y pense.
    const racine = __dirname
    const fichiers: string[] = []
    const explorer = (dossier: string): void => {
      for (const entree of readdirSync(dossier, { withFileTypes: true })) {
        const chemin = join(dossier, entree.name)
        if (entree.isDirectory()) explorer(chemin)
        else if (
          entree.isFile() &&
          entree.name.endsWith('.ts') &&
          // Les fichiers de TEST et leurs AIDES ne sont pas embarqués dans l'application : ils
          // n'enregistrent aucun canal. Mesure du 2026-09-02 :
          // `source-process-principal.test-helpers.ts` CITE la chaîne `ipcMain.handle('os:pilotChat'`
          // pour découper du texte source, et le scan la prenait pour un vrai canal non gardé —
          // un faux rouge, sur un fichier qui n'existe pas à l'exécution. Le motif couvre
          // `.test.ts` ET `.test-helpers.ts` : aucun fichier de production n'y répond.
          !/\.test[.-]/.test(entree.name) &&
          entree.name !== 'index.ts'
        ) {
          const contenu = readFileSync(chemin, 'utf8')
          // `ipcMain.handle` OU `ipc.handle` : trois modules (tickets, task-manager, veille)
          // recoivent l'`ipc` en parametre. Ils etaient invisibles a ce scan — 16 canaux reels,
          // tous gardes, mais rien ne l'imposait. Mesure du 2026-09-02.
          if (/(?:ipcMain|ipc)\.handle\(\s*['"]/.test(contenu)) fichiers.push(chemin)
        }
      }
    }
    explorer(racine)

    const nonGardes = fichiers.flatMap((chemin) => {
      const contenu = readFileSync(chemin, 'utf8')
      const trouves = [...contenu.matchAll(/(?:ipcMain|ipc)\.handle\(\s*['"]([^'"]+)['"]/g)]
      return trouves.flatMap((match, index) => {
        const bloc = contenu.slice(match.index, trouves[index + 1]?.index ?? contenu.length)
        // Garde direct OU garde INJECTÉ (`deps.assertTrusted(event, …)`).
        const garde =
          /assertTrusted(?:Renderer|Behaviour)Sender\(\s*event/.test(bloc) ||
          /\bassertTrusted\(\s*event/.test(bloc)
        return garde ? [] : [`${entreeCourte(chemin)}:${match[1]}`]
      })
    })
    expect(nonGardes).toEqual([])

    // Et le site d'INJECTION doit passer LE VRAI garde : un `assertTrusted` injecté ne vaut que la
    // fonction qu'on lui donne, et injecter un `() => {}` passerait la vérification ci-dessus.
    // On exige donc que CHAQUE clé `assertTrusted:` d'`index.ts` délègue à `assertTrustedRendererSender`
    // — formulation qui ne devine aucun nom de fabrique (ma première version attrapait le premier
    // `export function` du fichier, soit `overrideFor`, qui n'enregistre rien : un test faux).
    // FENÊTRE autour de l'injection, et non un segment coupé à la virgule : la forme
    // `assertTrusted: (event, label) => assertTrustedRendererSender(event, label)` contient une
    // virgule DANS ses paramètres, ce qui tronquait la capture à `(event` — un faux rouge.
    const injections = [...source.matchAll(/assertTrusted:/g)].map((m) =>
      source.slice(m.index, (m.index ?? 0) + 160)
    )
    expect(injections.length, 'aucune injection trouvée : ce test mentirait').toBeGreaterThan(0)
    for (const fenetre of injections) {
      expect(fenetre, 'un garde injecté doit déléguer au vrai garde').toMatch(
        /assertTrustedRendererSender/
      )
    }
  })

  it('exige un conversationId avant toute lecture Brain', () => {
    const start = source.indexOf("'os:brainTraces'")
    const next = source.indexOf('ipcMain.handle(', start + 1)
    const block = source.slice(start, next)
    expect(block).toMatch(/guardString\(rawConversationId, 'conversationId'\)/)
    expect(block).not.toMatch(/readBrainTraces\([^)]*undefined/)
  })

  it('invalide tous les workers et le coordinateur apres toute mutation du Brain', () => {
    const helperStart = source.indexOf('const invalidateBrainRuntime')
    const helperEnd = source.indexOf('// Conversations persist', helperStart)
    const helper = source.slice(helperStart, helperEnd)
    expect(helper).toMatch(/brainSearchCoordinator\.invalidate\(\)/)
    expect(helper).toMatch(/brainWorker\.invalidate\(\)/)
    expect(helper).toMatch(/brainSearchWorker\.invalidate\(\)/)
    expect(helper).toMatch(/brainInboxWorker\.invalidate\(\)/)

    for (const channel of ['os:promoteInbox', 'os:rejectInbox', 'os:refreshBrain']) {
      const start = source.indexOf(`'${channel}'`)
      const next = source.indexOf('ipcMain.handle(', start + 1)
      expect(source.slice(start, next), channel).toMatch(/await invalidateBrainRuntime\(\)/)
    }
  })

  it('execute la collecte inbox dans un worker dedie et borne', () => {
    const start = source.indexOf("'os:listInbox'")
    const next = source.indexOf('ipcMain.handle(', start + 1)
    const block = source.slice(start, next)
    expect(block).toMatch(/async\s*\(event/)
    expect(block).toMatch(/brainInboxWorker\.requestWithTimeout\(/)
    expect(block).toMatch(/'listInbox'/)
    expect(block).not.toMatch(/listInboxCandidates\(/)
  })

  it('autorise le vault dans le worker borne avant tout retrieval global', () => {
    const start = source.indexOf("'os:searchBrain'")
    const next = source.indexOf('ipcMain.handle(', start + 1)
    const block = source.slice(start, next)
    expect(block).toMatch(/authorize:\s*\(root\).*?requestWithTimeout\(/s)
    expect(block).toMatch(/'authorizeVault'/)
    expect(block.indexOf('authorize:')).toBeLessThan(block.indexOf('retrieve:'))
  })
})

describe('haute — loadBrainGraph confine la lecture fichier (audit #3)', () => {
  it('un fichier graphe hors racine légitime est REFUSÉ', async () => {
    const { loadBrainGraph } = await import('../viz/fs-brains')
    const outside = join(mkdtempSync(join(tmpdir(), 'evil-')), 'graph.json')
    writeFileSync(outside, JSON.stringify({ nodes: [{ id: 'x' }], links: [] }), 'utf8')
    expect(() => loadBrainGraph(outside)).toThrow(/hors périmètre/)
    rmSync(outside)
  })
})
