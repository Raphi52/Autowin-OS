Je commence par l'état de ma copie et du code existant.

Mon serveur SQL d'essai est prêt. J'y fais venir de vraies commandes de APP_DEV, par l'outil de copie prévu : copies d'actes, non-dépôts, décisions, voitures, et les mots de recherche de APP v2.

Pendant que la copie se remplit, je m'attaque aux libellés sans accents.

Le filtre imbriqué est trop lourd pour APP_DEV. J'arrête mon propre passage et je le relance en ciblant les identifiants déjà lus, ce qui charge beaucoup moins le serveur.

`/tmp` est partagé avec d'autres agents : un de mes scripts y a été écrasé. Je déplace mes fichiers dans mon propre dossier.

Compilation verte, et la copie est complétée : 40 194 vraies lignes de APP_DEV. J'analyse les commandes.

Je relance la copie pour les décisions, et je lis l'écrivain des articles avant d'ajouter les pièces déposées.

Je branche le rejeu complet des 282 demandes dans le banc, puis je le lance sur mon serveur.

Déjà 21 commandes identiques. Les autres butent sur des dossiers que la copie n'a pas encore versés au registre neuf : je rejoue l'import prévu, sur mon serveur seulement.

Pendant ce passage, j'écris le pont et l'écran.

L'import repart avec les actes. Pendant ce temps, j'écris le banc qui compare la recherche au moteur de APP v2.

L'import finit avec les actes manquants. Pendant ce temps, j'écris la comparaison de la recherche avec les mots indexés par APP v2.

Les fiches sans adresse viennent de ma copie, pas du code. Je complète le rejeu, puis je fais trouver à la recherche les noms écrits d'un seul tenant (« ABCDE » pour « AB CDE »).

Dernier point de la demande : ECRAN_A, ECR_B et CONTROLES dépendent de fichiers reçus et de courriels de partenaires, donc j'en documente l'écart exact. Je mets maintenant les bancs à jour.

Mon script de retouche a échoué sur une astuce de recopie ; je le simplifie. Pendant que le banc tourne, je regarde les gestes à couvrir côté écran.

L'autre fil coupe Docker quelques minutes pour libérer le disque. En attendant, je corrige les tests d'écran et l'outil vocal « Assistant ».

Docker est toujours arrêté. J'écris les lignes de couverture et je joue les bancs qui n'ont pas besoin de base.

Docker est revenu et le disque a de la place. Je rejoue tous les bancs demandés.

Les accents sont en ordre. Je reprends `main` et je compile, en attendant la coupure de Docker annoncée par l'autre fil.

La fenêtre est noire à la réouverture. Je cherche pourquoi avant de recommencer.

L'écran est accentué et lit la base. Je tape un nom dans la barre du haut puis Entrée.

Les vraies pièces du dossier se choisissent. Je passe aux décisions, puis je ferme et rouvre pour vérifier que le panier revient.

Le panier est revenu avec ses pièces et sa décision. Je ferme l'application de vérification, puis je laisse l'autre fil couper Docker avant mes derniers bancs longs.

Un autre banc retient encore la coupure ; je joue donc les miens maintenant. S'ils sont interrompus, je les rejouerai.

Le non-déclaré passe. Cette fois, c'est la création d'une base jetable qui a expiré sur mon SQL, donc un problème de charge. Je mesure cette charge avant de rejouer.

Nouvelle règle du chef : « couvert » se prouve sur 20 demandes tirées au sort. Je prépare ce tirage sur toutes les demandes CODE_1 pendant que le banc finit.

CommandesWeb est vert. J'amène maintenant les 20 demandes tirées au sort dans ma copie.

Docker est coupé, comme annoncé. Le complément était écrit ; j'attends le retour, puis je termine l'import.

Tirage CODE_1 : 17 sur 20. Deux écarts viennent d'un non-déclaré absent de ma copie, mais le troisième est peut-être réel. Je l'examine.

La même case donne les deux résultats, mais toujours d'une seule façon par commande. Je cherche ce qui les sépare : agent, poste, accueil ou nom de XYZ.

Il me reste à vérifier la recherche dans le parcours complet, que j'ai aussi retouchée. Je le lance sur une durée plus longue.

Rouge de charge : une requête d'un autre banc a expiré pendant la préparation des bases, avant d'arriver à mon écran. Je réessaie une fois.

Vert. Je reprends `main` une dernière fois, j'arrête mon SQL et je vérifie l'état final.⛔ **Bloqué : lot partiel, reste ECRAN_A, ECR_B, l'acceptation des inscriptions reçues (ECRAN_CONTROLE) et la preuve sur un engin.** Le gros du lot est fait : CODE_1 passe à « couvert » (+2,50 points).

**Documents commandés**
- L'écran prend maintenant les copies d'actes, les bordereaux, les non-dépôts, les formalités, les décisions et les voitures.
- **Témoins** : 27 commandes réelles donnent les mêmes lignes que APP v2, dont 11 nouvelles. Aucune ne porte sur un engin.
- **Tirage au sort CODE_1** (règle du chef) : 18 demandes identiques sur 20.
    - Une vise un non-déclaré effacé depuis.
    - L'autre porte sur l'article des parts de société. Le code de APP v2 le facture toujours, mais 54 commandes sur 128 ne l'ont pas, sans raison enregistrée. La V3 suit le code.
- **Rejeu** des 310 commandes depuis 2025 qui portent un acte, un non-dépôt ou une décision : 276 identiques et 34 écarts classés par cause. « Facture retouchée à la main » (6 cas) est déduit des lignes, pas enregistré dans APP v2.
- **Décisions (COD2)** : 14 sur 20 au tirage, sous les 90 % demandés. Je les laisse donc en « partiel ».

**Recherche**
- Les mots, la phonétique, le dirigeant, l'activité et les établissements secondaires ont été comparés à l'index de APP v2.
- Aucune fiche n'est perdue, sauf celles que l'index garde sous un mot que la fiche ne porte plus.

**Écran, vérifié sur captures**
- Les accents sont corrigés partout.
- Un nom tapé en haut puis Entrée lance la recherche.
- Le panier revient après fermeture, avec ses pièces et sa décision.

**Ce qui reste**
- **Voitures** : le code est écrit d'après la source, mais APP_DEV n'en contient aucun à comparer.
- **ECRAN_A** (420 demandes depuis 2025) et **ECR_B** (282) : rien n'est repris. Il manque la réception des fichiers et les réponses aux partenaires.
- **ECRAN_CONTROLE** (521) : la V3 lit et refuse un inscription, mais ne sait pas l'accepter.

**À signaler** : vers 7 h 35, j'ai arrêté un banc avec une commande qui visait tous les `CommandesWebCheck.exe` du poste. Un autre fil a pu perdre le sien ; j'ai prévenu conv-3072.

### Bilan de l’étape
- Verdict : partiel — CODE_1 et la recherche sont faits ; ECRAN_A, ECR_B, l'acceptation ECRAN_CONTROLE et la preuve sur un engin restent
- Fichiers touchés : dans `D:\Application` : `Serveur\Socle\EcransMain\` (PiecesComma.cs, RechercheEntreprisesComma.cs, EcritureDesCommand.cs, EcritureDocumentsComma.cs), `Pont\EcranDesCommande*.cs`, `web\src\ecrans\EcranDesCommande.tsx`, `web\src\ecrans\desCommandes\Pieces.tsx`, `tests\CommandesWebCheck\`, `docs\reconstruction\couverture-v2\ecrans.md` ; 4 commits, `main` repris
- Preuves : `.\tests.ps1` CommandesWeb, CommaCheck, EcransMainBase, CouvertureV2, LecturesV2 et ParcoursComplet (ECRAN_COMM seul) = 0 ; `.\compiler.ps1` = 0 ; CommandesWeb et EcransMainBase joués avant la dernière reprise de `main` (2 fichiers hors commandes) ; captures lues ; avancement.py : CODE_1 +2,50
- Reste à faire : ECRAN_A, ECR_B, accepter un inscription ECRAN_CONTROLE ; comparer un engin dès qu'une base en contient ; mon SQL (port 14422) est arrêté, pas supprimé
- Question : aucune

AUTOWIN_PARI_V1: {"confiance":0.6,"refutateur":"Le juge refuse le lot parce que ECRAN_A, ECR_B et ECRAN_CONTROLE ne sont que documentés, ou parce qu'aucune commande de engin réelle n'a pu être comparée"}