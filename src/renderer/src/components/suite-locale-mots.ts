/**
 * LE VOCABULAIRE QUE LE MODE AUTO SAIT LIRE SEUL (voir `suite-locale.ts`).
 *
 * Tout est en minuscules et sans accents. Rien ici n'interdit : un mot absent attend la personne. Avant
 * d'ajouter un verbe, se demander s'il peut sortir du poste, engager quelqu'un ou perdre une donnée
 * avec un objet de ces listes. Si oui, il n'a pas sa place ici.
 */

/**
 * - `lire` regarde sans rien changer. Tout objet convient, sauf un secret ou un destinataire ;
 * - `dire` s'adresse à la personne qui lit le fil (« dis-moi », « confirme que »), à nul autre ;
 * - `ouvrir` amène à l'écran, sans modifier. Son objet peut aussi être une donnée de l'application ;
 * - `agir` modifie une chose connue du projet ;
 * - `executer` la fait tourner, ce qui engage aussi les effets décrits dans sa suite ;
 * - `retirer` ôte. Son objet doit se retrouver dans le code ;
 * - `etat` décrit, sans être un geste (« pour éviter », « tu peux »).
 */
export type Classe = 'lire' | 'dire' | 'ouvrir' | 'agir' | 'executer' | 'retirer' | 'etat'

const mots = (liste: string): string[] => liste.trim().split(/\s+/u)
const ensemble = (liste: string): ReadonlySet<string> => new Set(mots(liste))

/** Verbes réguliers en -er : leurs formes d'ordre se déduisent. */
const EN_ER: Record<Classe, string> = {
  lire: `verifier reverifier controler regarder examiner analyser mesurer comparer chercher rechercher
    trouver retrouver localiser lister resumer expliquer inspecter investiguer diagnostiquer evaluer
    auditer compter observer elucider relever noter montrer afficher capturer recapturer identifier
    determiner detailler recenser surveiller croiser prouver rapporter signaler estimer chiffrer
    interroger explorer sonder resonder cadrer trier journaliser documenter dedoublonner
    regrouper classer reperer simuler cibler remonter nommer`,
  dire: 'donner redonner confirmer proposer rappeler',
  // Un clic peut déclencher une opération dont le libellé ne dit rien.
  ouvrir: 'deplier replier fermer',
  agir: `corriger reparer ajouter modifier remplacer refactoriser renommer completer gerer adapter aligner
    factoriser decouper isoler simplifier optimiser implementer creer recreer generer regenerer preparer
    appliquer deplacer ranger limiter borner garder conserver brancher debrancher rebrancher ajuster
    allonger alleger proteger stabiliser colorer unifier configurer passer repasser enchainer
    continuer commencer terminer avancer traiter activer desactiver masquer cacher poser
    redimensionner fixer figer separer debloquer`,
  executer: `lancer relancer jouer rejouer tester retester executer demarrer redemarrer compiler
    recompiler recharger charger`,
  retirer: 'retirer supprimer effacer enlever oter purger vider liberer',
  etat: `eviter rester penser laisser utiliser ressembler sembler fonctionner marcher durer exister arriver
    pointer porter parler couter depasser bloquer planter echouer toucher aider manquer abandonner
    dependre empecher declencher cesser essayer tourner defiler distinguer`
}

/** Les autres, forme par forme. */
const AUTRES_FORMES: Record<Classe, string> = {
  lire: `lis lit lisent lire lisant lu lue lus lues relis relit relire relisant relu relue relus relues revois revoir
    reproduis reproduire reproduisant decris decrire parcours parcourir suis suivre suivant attends
    attendre attendant traduis traduire reviens revenir read check investigate explain find show compare review measure`,
  dire: 'rappelle rappelles dis dire redis redire rends rendre conclus conclure',
  ouvrir: 'ouvre ouvrir rouvre rouvrir',
  agir: `construis construire reconstruis reconstruire ecris ecrire reecris reecrire etends etendre reduis
    reduire reduisant retrecis retrecir durcis durcir elargis elargir raccourcis raccourcir agrandis
    agrandir fais faire faisant refais refaire mets mettre prends prendre
    reprends reprendre couvre couvrir finis finir definis definir extrais extraire
    promeus promouvoir concois concevoir add fix implement`,
  executer: 'run',
  retirer: 'remove',
  etat: `est es etre etait as avoir ayant etant aura auras seras sera peux pouvoir puisse puisses dois devoir
    veux vouloir vas aller vois voir voyant sais savoir saches comprendre obtenir tenir servir choisir
    sortir agir partir partant perdre atteindre etablir inclure exclure`
}

const TERMINAISONS = ['e', 'es', 'er', 'ez', 'ons', 'ant', 'eant', 'era', 'eras', 'erez']

function conjuguer(): ReadonlyMap<string, Classe> {
  const formes = new Map<string, Classe>()
  for (const classe of Object.keys(EN_ER) as Classe[]) {
    for (const verbe of mots(EN_ER[classe]))
      for (const fin of TERMINAISONS) formes.set(verbe.slice(0, -2) + fin, classe)
    for (const forme of mots(AUTRES_FORMES[classe])) formes.set(forme, classe)
  }
  return formes
}
export const VERBES = conjuguer()

/** Où un geste nouveau peut commencer. */
export const COORDINATIONS = ensemble('et ou puis ensuite mais sinon voire then and or but')
export const DETERMINANTS = ensemble(
  `le la les l' un une des du ce cet cette ces mon ma mes ton ta tes son sa ses notre nos votre vos leur
   leurs chaque aucun aucune tout toute tous toutes quelques plusieurs quel quelle quels quelles deux trois
   quatre cinq six sept huit neuf dix the this these its`
)
export const PREPOSITIONS = ensemble(
  `a au aux de d' dans en sur sous avec sans pour par vers chez entre contre depuis pendant avant apres
   selon jusqu' jusque des hors face to for from with in on of into`
)
/** Ce qui suit décrit, jusqu'au geste suivant : les verbes n'y sont pas des ordres. */
export const SUBORDONNANTS = ensemble(
  `que qu' qui quoi dont si s' comme quand lorsque lorsqu' puisque puisqu' car pourquoi comment combien
   if why how what which when whether`
)
export const PRONOMS = ensemble(
  `il elle ils elles on je j' tu ca cela ceci c' celui celle ceux celles rien personne voici voila lequel laquelle
   lesquels lesquelles eux lui moi se y n' ne pas non it`
)
export const ADVERBES = ensemble(
  `aussi bien encore deja maintenant aujourd'hui ici la plus moins tres trop seulement juste toujours
   jamais d'abord ainsi vite mieux presque surtout meme d'emblee dessus donc alors enfin au-dessus
   au-dessous par-dessus ci-dessus en-dessous`
)
/** Suivis d'un infinitif, ils annoncent un geste. */
export const MODAUX = ensemble(
  `peux peut peuvent pouvoir dois doit doivent devoir veux veut vas va vont faut fais faire fait laisse
   laisser faisant viens sais lieu avant afin train`
)
/** Noms en -er, -ir ou -re : après « de », « pour » ou « à », ce ne sont pas des verbes. */
export const NOMS_EN_R = ensemble(
  `fichier dossier papier panier calendrier clavier atelier cahier chantier dernier premier entier
   particulier regulier soir plaisir avenir tir couloir tiroir miroir noir espoir titre registre cadre
   filtre ordre nombre chiffre fenetre parametre critere caractere arbre centre ombre autre notre votre
   leur contre propre encore memoire histoire repertoire inventaire formulaire commentaire sommaire
   vocabulaire exemplaire binaire temporaire secondaire primaire ordinaire necessaire contraire heure`
)

/** Ce qu'un geste peut modifier ou lancer dans ce projet. Son complément est alors libre. */
export const LOCAUX = ensemble(
  `test tests spec specs banc bancs essai essais typage typecheck lint build builds compilation binaire
   paquet executable exe bundle app appli application autowin observatory observatoire brain jarvis studio
   chat composer composeur knowledge cortex workspace worktrees settings interface ui ecran ecrans fenetre
   fenetres vue vues panneau panneaux onglet onglets bouton boutons icone icones tuile tuiles widget widgets
   popup menu menus selecteur barre barres bandeau bloc blocs cadre badge puce puces infobulle curseur
   spinner rond ronds filet police couleur couleurs teinte teintes theme themes palette style styles css
   marge marges largeur hauteur colonne colonnes ligne lignes cellule cellules tableau grille graphe
   graphique diagramme arbre rail frise jauge bulle maquette maquettes rendu animation affichage mode modes
   code fonction fonctions appelant appelants module composant composants script scripts classe methode variable constante
   parametre parametres option options drapeau drapeaux import imports export regle regles
   filtre filtres tri cache caches verrou index journal journaux log logs trace traces sonde sondes
   capteur instrument mesure mesures capture captures compteur minuteur delai plafond seuil borne bornes
   erreur erreurs bug bugs defaut defauts blocage blocages gel gels crash plantage echec echecs regression
   regressions fuite cause causes correctif correctifs correction corrections patch doublon doublons
   documentation doc readme commentaire commentaires consigne prompt prompts skill skills bilan rapport
   rapports synthese comparaison audit diagnostic verification verifications controle controles exemple
   exemples scenario scenarios cas critere criteres preuve preuves demo prototype poc experience tournoi
   arena arene tour tours run runs session chantier chantiers lot lots etape etapes phase terrain cadrage
   frame clean judge scout kaizen curate forge remake residus salvage moteur instance instances processus
   port hook hooks garde-fou garde-fous garde gardes mecanisme logique algorithme calcul formule format
   schema structure detection lecture navigation recherche saisie raccourci raccourcis clavier focus scroll
   os windows bureau outil outils reglage reglages fond ecart ecarts orchestration purge retention bras
   panel refonte implementation construction entree assertion assertions pastille pastilles tourniquet
   claude codex opus sonnet haiku gemini jeu notation replique repliques refus attente
   porte portes lecteur horloge board mosaique reprise brouillon brouillons rubrique rubriques protection reading
   yaml toml csv xml pdf svg png ipc cli sdk
   defilement zoom micro dictee son agent agents racine chemin chemins motif motifs libelle libelles
   etiquette renvoi renvois reference references clause clauses mention reserve fixture fixtures mock mocks
   relais balayage menage compaction compactage detecteur capsule carte cartes nuage mermaid docker vitest
   eslint prettier html json sql wpf api cdp renderer preload comportement bascule enchainement decoupage`
)
/** Ils prennent la nature de ce qu'ils contiennent : « le texte du bouton » oui, « du contrat » non. */
export const CONTENANTS = ensemble(
  `liste listes texte textes titre titres page pages contenu nom noms champ champs valeur valeurs statut
   version versions etat etats fichier fichiers message messages note notes tache taches partie parties
   point points element elements detail details suite suites description descriptions resultat resultats
   ensemble serie contexte historique fil fils piste pistes creation ajout modification lancement ouverture
   taille position place ordre nombre type types image images bout fin debut mise variante variantes copie
   copies passage tete modele modeles cote fermeture cout couts corbeille corbeilles trash`
)
/** Ce qu'une application montre : à ouvrir et à lire, jamais à modifier sans la personne. */
export const CONSULTABLES = ensemble(
  `affaire affaires piece pieces dossier dossiers fiche fiches document documents apercu visualisation
   galerie conversation conversations formulaire popover rouage procedure arborescence historique accueil section`
)
/** Ce qui se retire du code et se retrouve par git. */
export const RETIRABLES = ensemble(
  `doublon doublons bouton boutons libelle libelles commentaire commentaires test tests cache import imports
   code ligne lignes sonde sondes clause clauses option options reserve mention icone icones bloc blocs
   style styles classe fonction variable parametre colonne colonnes champ log logs filet garde condition
   icon jetons enabled verrou`
)
/** Où va un geste sans qu'une personne le reçoive : « au vert », « à jour », « à gauche ». */
export const DESTINATIONS = ensemble(
  `vert rouge jour nouveau fois place cote droite gauche haut bas centre lieu bout debut fin clic premier
   premiere dernier suivant precedent precedente identique main partir moins plus mieux propre sec froid
   chaud part terme zero suivante autre meme survol repos pixel plein plat depart true false jamais present niveau
   pied tete bord milieu fond corbeille neuf vide travers demarrage redemarrage arret blanc sombre clair plan demande source sources`
)
/** Placés devant ou derrière un nom, ils ne disent pas de quoi il s'agit. */
export const QUALIFICATIFS = ensemble(
  `premier premiere premiers premieres dernier derniere derniers dernieres nouveau nouvel nouvelle nouveaux
   nouvelles ancien ancienne anciens anciennes autre autres meme memes seul seule vrai vraie petit petite
   petits petites grand grande gros grosse bon bonne vieux vieille prochain prochaine propre simple double
   vrais vraies vert verte verts rouge rouges pret prete complet complete identique lisible fiable sombre
   clair claire exact exacte precis precise vide vides libre utile utiles inutile inutiles stable rapide`
)
/** Les commandes `/…` qui travaillent dans le projet. `/git` publie, `/curate` écrit au Brain partagé. */
export const COMMANDES = ensemble(
  'build clean judge frame scout check heal arena terrain kaizen residus rendement gel look think gc'
)
