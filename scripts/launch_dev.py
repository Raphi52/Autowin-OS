"""Lanceur DEV d'Autowin OS — un seul script, en Python, jamais muet.

POURQUOI CE FICHIER REMPLACE UN DUO VBS + POWERSHELL
----------------------------------------------------
L'ancienne chaine etait `raccourci -> wscript.exe -> launch-dev.vbs -> powershell -> cmd -> npm`.
Le VBS n'existait que pour une raison technique : `powershell.exe` est une application CONSOLE, donc
Windows lui alloue une console que Windows Terminal AFFICHE malgre `-WindowStyle Hidden` (mesure du
2026-08-05 : fenetre visible 242 ms apres le double-clic). `wscript.exe` etant graphique, le probleme
disparaissait.

`pyw.exe` est graphique lui aussi : la raison d'etre du VBS tombe, et la chaine passe de cinq
maillons a deux.

LE DEFAUT QUE CE FICHIER CORRIGE, ET QUI N'ETAIT PAS UNE QUESTION DE LANGAGE
---------------------------------------------------------------------------
Le VBS lancait PowerShell avec `shell.Run commande, 0, False` — `False` voulant dire « ne pas
attendre ». Il ne recuperait donc JAMAIS le code de sortie. Quand `launch-dev.ps1` refusait de
demarrer (« Autowin OS Dev est deja lance ») ou quand la compilation echouait, il n'y avait ni
console, ni boite de dialogue, ni journal : le double-clic ne faisait rien, l'utilisateur restait
devant la fenetre precedente et concluait, a raison, « c'est perime ».

Trois garanties ici, dans cet ordre :
  1. AUCUN echec muet — toute sortie anormale produit une boite de dialogue ET une ligne de journal ;
  2. instance unique par un MUTEX nomme Windows, primitive exacte, au lieu d'une inspection de lignes
     de commande qui confond un `npm run dev` d'un autre depot ;
  3. GARDE DE FRAICHEUR — soit le moteur deja compile est PROUVE a jour avant le lancement
     (launch_dev_moteur.py), soit on VERIFIE ensuite que le bundle est devenu plus recent que les
     sources. S'il ne l'est pas, on le DIT : c'est la demande « demarrer perime ne devrait pas etre
     possible » rendue litterale.
"""

from __future__ import annotations

import ctypes
import hashlib
import os
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from ctypes import wintypes
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from launch_dev_phases import decider_mise_a_jour, libelle_mise_a_jour
from launch_dev_dependances import (
    PORT_INTERFACE_DEV,
    attendre_electron_libre,
    attendre_port_libre,
    dependances_manquantes,
    electron_verrouille,
    port_occupe,
)
from launch_dev_moteur import preparer_moteur
from launch_dev_splash import Splash  # noqa: E402 - le chemin doit etre pose avant l'import
import electron_dev  # noqa: E402 - l'exe de dev, voir `preparer_exe_dev`

RACINE = Path(__file__).resolve().parent.parent
JOURNAL = RACINE / ".autowin-data" / "launch-dev.log"
# Sortie de l'APPLICATION elle-meme, ecrite par elle, pour toute sa vie — voir `demarrer_dev`.
SORTIE_APP = RACINE / ".autowin-data" / "dev-app-stdout.log"
BUNDLE = RACINE / "out" / "main" / "index.js"
# Cache du catalogue de modeles du profil DEV (racine portable `.autowin-data/autowin-os`, voir
# src/main/app/app-data.ts). Sur un profil VIERGE il est absent, `loadCachedImportedModels` rend une liste
# vide et `createDefaultTopology([])` leve : l'app sort en code 78 AVANT toute fenetre (constate le
# 2026-09-22 sur une machine neuve). On l'amorce alors avec la semence verifiee du depot, exactement
# comme `scripts/autowin-headless.ps1` ; un cache existant n'est JAMAIS remplace, et le rafraichisseur
# live de l'app ecrase la semence des la premiere decouverte reussie.
CACHE_MODELES = RACINE / ".autowin-data" / "autowin-os" / "model-catalog.json"
SEMENCE_MODELES = RACINE / "scripts" / "fixtures" / "model-catalog-seed.json"
# Ligne par laquelle l'app NOMME son propre arret (src/main/index.ts, garde-fou topologie). Sans la
# reconnaitre, le lanceur ne voyait qu'un silence et alertait « bundle perime » : faux diagnostic.
MARQUEUR_ARRET_APP = "demarrage impossible"

# Sources dont une modification doit rendre le bundle perime. `electron.vite.config.ts` en fait
# partie : changer la configuration de build sans changer une seule source rend le bundle faux aussi.
SOURCES = ("src",)
FICHIERS_SOURCES = ("package.json", "electron.vite.config.ts")

# Nom STABLE et porte sur le CHEMIN du depot : deux copies du projet doivent pouvoir tourner en
# parallele, alors qu'un mutex fixe interdirait la seconde sans raison.
#
# `hash()` a d'abord ete utilise ici, et c'etait un DEFAUT : Python randomise le hachage des chaines a
# chaque processus. Trois lancements donnaient trois noms differents — mesure : 8621494071428621407,
# 5273497174065802945, 8743382075885100538 — donc le verrou ne bloquait RIEN. Le 2026-08-12, DEUX
# alertes identiques se sont affichees cote a cote parce que deux instances tournaient ensemble.
# Un hachage cryptographique, lui, ne depend pas du processus.
_EMPREINTE = hashlib.sha1(str(RACINE).lower().encode("utf-8")).hexdigest()[:16]
MUTEX = "Local\\autowin-os-dev-" + _EMPREINTE

# On ne surveille PAS la duree totale : un demarrage long est normal — le test `startup-splash.test.ts`
# mesure « l'interface apparaissait vers 70-80 s », et un plafond de 90 s a produit une fausse alerte
# le 2026-08-12 a 17:32 alors que le bundle venait d'etre reecrit LA MEME MINUTE.
#
# On surveille le SILENCE : tant que la sortie parle, on attend. C'est un demarrage MUET qui est
# suspect, pas un demarrage lent.
SILENCE_MAX_S = 75
# Filet de dernier ressort, tres large : un processus qui ecrirait sans fin ne doit pas laisser cette
# fenetre ouverte indefiniment.
# 25 min et non plus 10 : le 2026-10-18, un premier lancement du matin sur le disque mecanique a mis
# ~10 min a afficher sa fenetre (bundle frais, mode dev vivant) — 600 s etait pile a la limite.
ATTENTE_TOTALE_S = 1500
CREATE_NO_WINDOW = 0x08000000
# L'enregistreur de sortie doit SURVIVRE a ce lanceur : detache, il n'herite pas de sa fin.
DETACHED_PROCESS = 0x00000008


def journaliser(message: str) -> None:
    """Ecrit une ligne datee. Best-effort : un journal indisponible ne doit pas empecher le lancement."""
    try:
        JOURNAL.parent.mkdir(parents=True, exist_ok=True)
        with JOURNAL.open("a", encoding="utf-8") as fichier:
            fichier.write(f"{datetime.now().isoformat(timespec='milliseconds')} {message}\n")
    except OSError:
        pass


def amorcer_catalogue_modeles() -> None:
    """Pose la semence du catalogue si, et seulement si, le profil dev n'a encore aucun cache."""
    if CACHE_MODELES.is_file():
        return
    if not SEMENCE_MODELES.is_file():
        journaliser(f"semence de catalogue introuvable, pas d'amorcage : {SEMENCE_MODELES}")
        return
    CACHE_MODELES.parent.mkdir(parents=True, exist_ok=True)
    CACHE_MODELES.write_bytes(SEMENCE_MODELES.read_bytes())
    journaliser(f"profil vierge : catalogue de modeles amorce depuis {SEMENCE_MODELES.name}")


def alerter(message: str, titre: str = "Autowin OS Dev") -> None:
    """Boite de dialogue. Sans console, c'est le SEUL canal que l'utilisateur puisse voir."""
    journaliser(f"ALERTE {message}")
    try:
        ctypes.windll.user32.MessageBoxW(None, message, titre, 0x10)  # MB_ICONERROR
    except Exception:  # noqa: BLE001 - une alerte qui echoue ne doit pas masquer la cause initiale
        print(message, file=sys.stderr)


def _acquerir_verrou() -> tuple[bool, int | None]:
    """UN essai d'acquisition. Rend `(possede, handle)`.

    Deux pieges ctypes, tous deux constates ici avant correction :
      - `restype` vaut `int` par defaut, soit 32 bits : un HANDLE 64 bits etait TRONQUE, et le
        `if not handle` jugeait sur une valeur mutilee ;
      - `windll.kernel32.GetLastError()` n'est pas fiable — un appel ctypes intermediaire peut avoir
        ecrase le code. Il faut `use_last_error=True` et `ctypes.get_last_error()`, lu immediatement.

    `possede=True, handle=None` = verrou indisponible (droits) → on LANCE quand meme (un lanceur qui
    refuse de lancer est pire qu'un doublon). Sinon le handle est rendu pour que l'APPELANT decide de
    le garder (proprietaire) ou de le FERMER (perdant) — le fermer est vital pour l'attente : garder
    les handles des essais perdus maintiendrait le mutex vivant et on ne verrait jamais l'ancien
    proprietaire le liberer.
    """
    noyau = ctypes.WinDLL("kernel32", use_last_error=True)
    noyau.CreateMutexW.argtypes = (ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR)
    noyau.CreateMutexW.restype = wintypes.HANDLE
    handle = noyau.CreateMutexW(None, False, MUTEX)
    erreur = ctypes.get_last_error()
    if not handle:
        journaliser(f"mutex indisponible (erreur {erreur}) — verrou desactive")
        return True, None
    return erreur != 183, handle  # 183 = ERROR_ALREADY_EXISTS


def path_enregistre() -> str:
    """PATH tel que Windows le donnerait a une session neuve : Machine puis User, variables
    developpees. Chaine vide hors Windows ou si le registre est illisible (on garde alors l'herite)."""
    try:
        import winreg
    except ImportError:
        return ""
    morceaux: list[str] = []
    for racine, cle in (
        (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
        (winreg.HKEY_CURRENT_USER, r"Environment"),
    ):
        try:
            with winreg.OpenKey(racine, cle) as k:
                valeur, _ = winreg.QueryValueEx(k, "Path")
        except OSError:
            continue
        if valeur:
            morceaux.append(os.path.expandvars(str(valeur)))
    return ";".join(morceaux)


def demarrer_dev(
    commande: list[str], cwd: Path, sortie: Path, env: dict[str, str] | None = None
) -> subprocess.Popen[bytes]:
    """Lance l'app en lui donnant un FICHIER, jamais un tube.

    CAUSE RACINE MESUREE le 2026-08-17. L'app mourait sans laisser aucune exception : rien dans
    `crash.log` a l'heure de la mort, aucun minidump. Le lanceur lui donnait un `subprocess.PIPE`,
    lisait ses lignes pour l'ecran d'attente, ARRETAIT de lire des que la fenetre apparaissait, puis
    quittait. L'app ecrivait alors dans un tube dont le lecteur etait mort, et mourait a la premiere
    ecriture qui deborde le tampon du tube.

    Reproduit en isolation le meme jour : un enfant bavard branche sur un tube abandonne meurt apres
    93 lignes sur `OSError` a l'ecriture — ce que Node rapporte `write EPIPE`, et c'est la signature de
    66 des 72 entrees de `crash.log`.

    Un fichier n'a pas de lecteur a satisfaire : l'app peut ecrire pendant des heures, que le lanceur
    soit vivant ou non. L'ecran d'attente, lui, SUIT le fichier (`suivre_sortie`).
    """
    # ELECTRON_EXEC_PATH (l'exe de dev, conv-266) : celui de `env`, JAMAIS une valeur heritee. Un
    # redemarrage lance depuis l'app en porte une, qui viserait un exe disparu (spawn ENOENT).
    environnement = {k: v for k, v in os.environ.items() if k != "ELECTRON_EXEC_PATH"}
    # PATH : celui ENREGISTRE (Machine + User), jamais l'herite. Un redemarrage lance depuis l'app
    # heritait du PATH ou chaque `npm run dev` avait ajoute ses 4 dossiers `node_modules\.bin` : il
    # grossissait a chaque relance (7 912 car. le 2026-10-24, conv-131) jusqu'a depasser la limite de
    # cmd.exe (8 191), et `verify` rendait « 'npm' n'est pas reconnu ».
    enregistre = path_enregistre()
    if enregistre:
        for cle in [k for k in environnement if k.upper() == "PATH"]:
            del environnement[cle]
        environnement["Path"] = enregistre
    environnement.update(env or {})
    sortie.parent.mkdir(parents=True, exist_ok=True)
    fichier = sortie.open("ab")
    try:
        return subprocess.Popen(  # noqa: S603 - commande construite par l'appelant, cwd resolu
            commande,
            cwd=str(cwd),
            stdout=fichier,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            creationflags=CREATE_NO_WINDOW,
            env=environnement,
        )
    finally:
        # Notre copie du handle ne sert plus : l'enfant a la sienne. La garder ferait croire au
        # fichier qu'un ecrivain de plus existe.
        fichier.close()


def archiver_cartes_du_moteur() -> None:
    """Archive les cartes de sources d'un moteur mis en place sans compilation, comme le fait une
    compilation (`pluginArchiveCartesGels`) : sans elles, le journal des gels ne nommerait plus aucun
    fichier de ce lancement. Detache et sans attente : l'archive ne sert qu'apres coup."""
    code = (
        "import { archiverCartes, DOSSIER_ARCHIVE_PAR_DEFAUT } from './scripts/gels-cartes-archive.mjs';"
        "archiverCartes({ dossierMain: 'out/main', dossierArchive: DOSSIER_ARCHIVE_PAR_DEFAUT })"
    )
    try:
        with JOURNAL.open("ab") as sortie:
            subprocess.Popen(  # noqa: S603 - arguments fixes, cwd resolu
                ["node", "--input-type=module", "-e", code],
                cwd=str(RACINE),
                stdout=sortie,
                stderr=sortie,
                stdin=subprocess.DEVNULL,
                creationflags=CREATE_NO_WINDOW,
            )
    except OSError as erreur:
        journaliser(f"cartes du moteur non archivees : {erreur}")


def demarrer_enregistreur(pid: int) -> None:
    """Lance l'enregistreur de sortie, DETACHE, pour qu'il survive a ce lanceur.

    Les deux morts silencieuses du 2026-08-17 n'ont laisse ni exception, ni minidump, ni rapport WER —
    parce que PERSONNE n'attendait le processus : ce lanceur quitte des que la fenetre apparait. Sans le
    code de sortie, toute cause avancee reste une supposition (j'en ai avance une, la mesure l'a en
    partie contredite). L'enregistreur, lui, attend et ecrit `app-exits.log`.

    Best-effort assume : si l'enregistreur ne demarre pas, l'app tourne quand meme. Une observabilite
    qui empeche de travailler serait pire que son absence.
    """
    try:
        subprocess.Popen(  # noqa: S603 - chemin resolu, arguments fixes
            [
                sys.executable,
                str(Path(__file__).resolve().parent / "enregistreur_sortie.py"),
                "--racine",
                str(RACINE),
                "--pid",
                str(pid),
            ],
            cwd=str(RACINE),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            creationflags=CREATE_NO_WINDOW | DETACHED_PROCESS,
        )
        journaliser(f"enregistreur de sortie arme (pid surveille {pid})")
    except OSError as erreur:
        journaliser(f"enregistreur de sortie indisponible : {erreur}")


def suivre_sortie(sortie: Path, limite_s: float, depuis: int = 0):
    """Suit le fichier de sortie de l'app, ligne a ligne, comme un `tail -f` borne dans le temps.

    Rend la main quand l'appelant arrete d'iterer : contrairement a un tube, cesser de lire un fichier
    n'a AUCUN effet sur l'ecrivain — c'est tout l'interet.
    """
    fin = time.monotonic() + limite_s
    position = depuis
    reste = b""
    while time.monotonic() < fin:
        if not sortie.exists():
            time.sleep(0.1)  # sleep-ok: attente d'apparition du fichier, cadence courte
            continue
        with sortie.open("rb") as flux:
            flux.seek(position)
            morceau = flux.read()
            position = flux.tell()
        if not morceau:
            time.sleep(0.1)  # sleep-ok: rien de neuf, on repasse dans 100 ms
            continue
        reste += morceau
        *lignes, reste = reste.split(b"\n")
        for ligne in lignes:
            yield ligne.decode("utf-8", "replace") + "\n"


def _fermer_handle(handle: int) -> None:
    noyau = ctypes.WinDLL("kernel32", use_last_error=True)
    noyau.CloseHandle.argtypes = (wintypes.HANDLE,)
    noyau.CloseHandle(handle)


def instance_unique() -> bool:
    """Vrai si CE processus detient le verrou. Le handle reste ouvert tant que le processus vit."""
    global _verrou  # noqa: PLW0603 - garder le handle vivant, sinon le mutex meurt aussitot
    possede, handle = _acquerir_verrou()
    if possede:
        _verrou = handle  # None (verrou desactive) ou le handle detenu : les deux sont acceptables
        return True
    if handle:
        _fermer_handle(handle)  # perdant : on ne garde PAS le handle, sinon on maintient le mutex
    return False


def attendre_verrou(timeout_s: float) -> bool:
    """Attend que le verrou se LIBERE, jusqu'a `timeout_s`. Rend True si on finit par le detenir.

    Sert au RESTART : le bouton « update » relance un nouveau lanceur pendant que l'ANCIEN tient
    encore le verrou (il attend son `npm run dev`). Sans attente, le nouveau se croyait dedouble,
    refusait, et l'ancien quittait ensuite — l'app se fermait sans jamais rouvrir (constate le
    2026-08-14). On patiente donc que l'ancien meure, puis on prend le relais. Un vrai doublon (deux
    lancements manuels) n'a PAS ce drapeau : il refuse tout de suite, sans cette attente.
    """
    global _verrou  # noqa: PLW0603
    debut = time.monotonic()
    while time.monotonic() - debut < timeout_s:
        possede, handle = _acquerir_verrou()
        if possede:
            _verrou = handle
            return True
        if handle:
            _fermer_handle(handle)  # sinon nos propres handles gardent le mutex vivant
        time.sleep(0.4)
    return False


_verrou: int | None = None


# Titre de NOTRE fenetre d'attente : il ne doit pas etre confondu avec celle de l'application, sinon
# l'ecran se fermerait en se voyant lui-meme.
TITRE_SPLASH = "autowin-dev-amorce"

# Executables qui portent LEGITIMEMENT une fenetre de l'application. Le titre seul ne suffit pas :
# un mail Outlook « ... - AutoWinOS 894 » ou un editeur ouvert sur le depot contient « autowin » dans
# son titre et faisait refuser tout lancement (constate le 2026-08-28, fenetre OUTLOOK.EXE).
# L'exe de DEV (electron_dev.py) s'appelle aussi `electron.exe` : il est reconnu sans ajout.
EXES_APP = {"autowin-os.exe", "electron.exe"}


def _exe_de_fenetre(user32, hwnd: int) -> str:
    """Nom de l'executable proprietaire de `hwnd`, en minuscules ; chaine vide si indisponible."""
    try:
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        # PROCESS_QUERY_LIMITED_INFORMATION : suffit pour le nom, et marche sans elevation.
        handle = kernel32.OpenProcess(0x1000, False, pid.value)
        if not handle:
            return ""
        try:
            tampon = ctypes.create_unicode_buffer(32768)
            taille = wintypes.DWORD(32768)
            if not kernel32.QueryFullProcessImageNameW(handle, 0, tampon, ctypes.byref(taille)):
                return ""
            return tampon.value.rsplit("\\", 1)[-1].lower()
        finally:
            kernel32.CloseHandle(handle)
    except Exception:  # noqa: BLE001 - sonde best-effort
        return ""


def fenetres_app() -> set[int]:
    """Handles des fenetres VISIBLES de l'application, hors la notre.

    Rend un ENSEMBLE, pas un booleen : c'est ce qui permet de comparer avant/apres. Une fenetre
    « Autowin OS » deja ouverte — instance precedente survivante — ferait sinon disparaitre l'ecran
    d'attente a la premiere seconde, exactement le symptome constate le 2026-08-12.

    Les lignes de log ne peuvent pas remplacer cette sonde : « restarting electron app » signifie
    qu'Electron REDEMARRE, et `[brain-launch]` / `[worktrees]` sont des traces du process principal,
    ecrites avant tout affichage. Mesure : l'etape « pret » etait atteinte en 3 s sur un ecran noir.
    """
    trouvees: set[int] = set()
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        rappel = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        user32.EnumWindows.argtypes = (rappel, wintypes.LPARAM)
        user32.GetWindowTextW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
        user32.IsWindowVisible.argtypes = (wintypes.HWND,)

        @rappel
        def visiter(hwnd: int, _: int) -> bool:
            if user32.IsWindowVisible(hwnd):
                tampon = ctypes.create_unicode_buffer(300)
                user32.GetWindowTextW(hwnd, tampon, 300)
                titre = tampon.value.strip()
                if (
                    "autowin" in titre.lower()
                    and TITRE_SPLASH not in titre
                    and _exe_de_fenetre(user32, hwnd) in EXES_APP
                ):
                    trouvees.add(int(hwnd))
            return True

        user32.EnumWindows(visiter, 0)
    except Exception:  # noqa: BLE001 - sonde best-effort : son echec ne doit pas bloquer le lanceur
        return set()
    return trouvees


def mtime_max(chemins: list[Path]) -> float:
    """Horodatage le plus recent, 0 si rien n'est lisible."""
    recent = 0.0
    for chemin in chemins:
        if chemin.is_file():
            recent = max(recent, chemin.stat().st_mtime)
        elif chemin.is_dir():
            for enfant in chemin.rglob("*"):
                if enfant.is_file():
                    recent = max(recent, enfant.stat().st_mtime)
    return recent


def sources_les_plus_recentes() -> float:
    return mtime_max(
        [RACINE / nom for nom in SOURCES] + [RACINE / nom for nom in FICHIERS_SOURCES]
    )


def npm() -> str | None:
    """Chemin de `npm.cmd`. Resolu ICI pour pouvoir DIRE qu'il manque, au lieu d'echouer plus loin."""
    for repertoire in os.environ.get("PATH", "").split(os.pathsep):
        candidat = Path(repertoire) / "npm.cmd"
        if candidat.is_file():
            return str(candidat)
    return None


def commande_dev(npm_cmd: str, moteur_prouve: bool) -> list[str]:
    """Un moteur prouve a jour s'ouvre sans attendre : `scripts/dev-rapide.mjs` lance Electron pendant que
    l'interface se prepare (mesure du 2026-12-27, bureau cache : 7,5 s par npm, 3,2 s ainsi). Sinon npm, qui
    compile ; de meme sans `node` dans le PATH. `scripts.dev` reste nu (dev-sans-watch.test.ts)."""
    if not moteur_prouve:
        return [npm_cmd, "run", "dev"]
    node = shutil.which("node")
    return [node, "scripts/dev-rapide.mjs"] if node else [npm_cmd, "run", "dev", "--", "--rendererOnly"]


SONDE_ARMEE = RACINE / ".autowin-data" / "sonde-demarrage.armee"


def lancer_sonde_si_armee() -> None:
    """Lance UNE fois scripts/sonde-demarrage.ps1 (disques + lecteurs), si on l'a armee.

    Demande du 2026-10-18 : mesurer ce qui rend lent le premier lancement du matin. Le marqueur est
    supprime AVANT le lancement : une sonde qui tournerait a chaque demarrage chargerait elle-meme
    le disque qu'elle mesure. Jamais bloquant : une sonde en panne n'empeche pas l'app de demarrer.
    """
    if not SONDE_ARMEE.is_file():
        return
    try:
        SONDE_ARMEE.unlink()
        subprocess.Popen(  # noqa: S603 - arguments fixes, cwd resolu
            [
                "powershell", "-NoProfile", "-ExecutionPolicy", "Bypass",
                "-File", str(RACINE / "scripts" / "sonde-demarrage.ps1"),
            ],
            cwd=str(RACINE),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=CREATE_NO_WINDOW,
        )
        journaliser("sonde de demarrage lancee (.autowin-data/sonde-demarrage/)")
    except OSError as erreur:
        journaliser(f"sonde de demarrage impossible ({erreur})")


def passer_devant() -> None:
    """L'utilisateur attend ce lanceur, pendant que les tests des agents prennent souvent tous les
    coeurs. L'app et git ne suivent pas : Windows ne transmet pas une priorite superieure."""
    noyau = ctypes.WinDLL("kernel32", use_last_error=True)
    noyau.GetCurrentProcess.restype = wintypes.HANDLE
    noyau.SetPriorityClass.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    noyau.SetPriorityClass(noyau.GetCurrentProcess(), 0x00008000)  # ABOVE_NORMAL_PRIORITY_CLASS


def main() -> int:
    passer_devant()
    if not (RACINE / "package.json").is_file():
        alerter(f"Projet Autowin OS introuvable :\n{RACINE}")
        return 1

    libre = instance_unique()
    if not libre and os.environ.get("AUTOWIN_DEV_RESTART") == "1":
        # RESTART (bouton « update ») : l'ancien lanceur tient encore le verrou le temps de mourir.
        # On l'attend au lieu de refuser — sinon l'app se ferme sans jamais rouvrir.
        journaliser("restart detecte — attente de la liberation du verrou (max 60 s)")
        libre = attendre_verrou(60.0)
        if not libre:
            journaliser("restart : verrou toujours tenu apres 60 s — on lance quand meme")
            libre = True  # ne JAMAIS laisser un restart sans fenetre : le pire des deux maux
    if not libre:
        # C'est le cas qui echouait EN SILENCE : l'utilisateur double-cliquait, rien ne se passait,
        # et la fenetre perimee restait a l'ecran comme si le lancement avait reussi.
        alerter(
            "Autowin OS Dev tourne déjà.\n\n"
            "La fenêtre affichée est celle de cette instance : elle ne s'est pas relancée, "
            "donc elle peut exécuter du code plus ancien que tes sources.\n\n"
            "Ferme-la avant de relancer.",
            "Autowin OS Dev — déjà lancé",
        )
        return 2

    deja_ouvertes = fenetres_app()
    if deja_ouvertes and os.environ.get("AUTOWIN_DEV_RESTART") == "1":
        # RESTART : l'ANCIENNE fenetre est encore a l'ecran le temps qu'Electron meure. Refuser ici
        # tuait le redemarrage demande par l'app elle-meme (constate le 2026-09-04) : l'app se
        # fermait et le nouveau lanceur affichait « deja ouvert ». On ATTEND sa disparition.
        journaliser("restart detecte — attente de la fermeture de l'ancienne fenetre (max 60 s)")
        debut_attente = time.monotonic()
        while time.monotonic() - debut_attente < 60.0:
            deja_ouvertes = fenetres_app()
            if not deja_ouvertes:
                break
            time.sleep(0.4)
        if deja_ouvertes:
            journaliser("restart : fenetre toujours presente apres 60 s — on lance quand meme")
            deja_ouvertes = set()
    if deja_ouvertes:
        # Le mutex ne suffit pas : il meurt avec le lanceur, alors que l'application lui survit. Sans
        # ce controle, un second `npm run dev` demarrait a cote du premier.
        alerter(
            "".join(
                [
                    "Une fenêtre Autowin OS est déjà ouverte.\n\n",
                    "Elle peut exécuter du code plus ancien que tes sources. ",
                    "Ferme-la avant de relancer, sinon deux instances travailleront en parallèle.",
                ]
            ),
            "Autowin OS Dev — déjà ouvert",
        )
        return 2

    commande = npm()
    if not commande:
        alerter("npm est introuvable dans le PATH : impossible de lancer le mode dev.")
        return 3

    journaliser("lancement")
    lancer_sonde_si_armee()

    # L'ECRAN D'ABORD. Il s'ouvre avant que `npm` soit lance : c'est tout l'objet — une fenetre a la
    # seconde du double-clic, pas apres la compilation. Le reste du travail se fait dans un thread,
    # parce que tkinter exige de garder sa boucle sur le thread principal.
    splash = Splash(titre=TITRE_SPLASH)
    resultat: dict[str, int] = {}
    # Partage entre les deux threads : la LECTURE bloque sur `stdout`, elle ne peut donc pas constater
    # un silence. C'est un veilleur separe qui le fait.
    parole = {"dernier": time.monotonic()}
    # Le processus du mode dev, pose par `travailler` : le veilleur doit savoir s'il VIT encore pour
    # distinguer un demarrage lent d'un demarrage mort (voir `silence_tolere`).
    etat_dev: dict[str, object] = {}
    # L'heure de la source la plus recente, lue PENDANT la compilation : ce parcours de 4 500 fichiers
    # retardait l'ecran d'attente de 2,5 s (2026-12-25), et un moteur repris n'en a pas besoin.
    releve: dict[str, float] = {}

    def relever_les_sources() -> None:
        releve["avant"] = sources_les_plus_recentes()
        journaliser(f"sources={releve['avant']:.0f}")

    def git(args: list[str], delai: int = 25) -> tuple[int, str]:
        """Appel git borne. Une panne git ne doit JAMAIS empecher un demarrage.

        `stdout` d'abord, `stderr` en REPLI quand il est vide : git ecrit ses REFUS sur `stderr`
        (« Your local changes … would be overwritten »). Sans ce repli, un lanceur qui veut afficher
        le motif du refus n'a rien a afficher, et un « refusée » sans raison ressemble a une panne.
        Les appels qui lisent une valeur (`rev-list --count`) ne sont pas affectes : leur sortie
        arrive sur `stdout`, et un echec leur donnait deja une chaine vide traitee en cas degrade.
        """
        try:
            fin = subprocess.run(  # noqa: S603 - arguments fixes, cwd resolu
                ["git", *args],
                cwd=str(RACINE),
                capture_output=True,
                text=True,
                timeout=delai,
                check=False,
                creationflags=CREATE_NO_WINDOW,
            )
            return fin.returncode, ((fin.stdout or "").strip() or (fin.stderr or "").strip())
        except Exception:  # noqa: BLE001 - git absent, lent ou hors depot : on continue sans
            return 1, ""

    def mettre_a_jour() -> bool:
        """Rapatrie ce qui manque AVANT de construire, en laissant git arbitrer le risque.

        Demande utilisateur : « ca devrait auto update en plus des le launcher », puis, apres l'avoir
        vecu : « la c debile jme tape le chargement il me dit 3 commits de retard et apres je lance
        l'app et je dois clicker sur mise a jour pour que ca relance l'app une fois de plus ».

        La cause etait ici : un veto refusant des qu'UN fichier etait modifie. Sur cet arbre partage
        (Claude + Codex + l'app en parallele) il y a presque toujours un fichier modifie par quelqu'un
        d'autre, donc la mise a jour ne partait JAMAIS — mesure le 2026-08-14 :
        `refus-arbre-sale (retard=3, non_committes=12)`, ces 12 fichiers etant l'edition d'une autre
        session, sans rapport avec les 3 commits entrants.

        `merge --ff-only` ne stashe JAMAIS (c'est `--autostash` qui avait efface un correctif le
        2026-08-13) et refuse de lui-meme si les commits entrants toucheraient un fichier modifie
        localement. On le TENTE donc, et git tranche — plus finement que ce veto.

        Vrai si des commits ont ete appliques.

        Chaque issue est ANNONCEE a l'ecran : un lanceur muet est exactement ce qui a fait croire
        pendant des jours qu'on lançait la derniere version.
        """
        # Seulement ce qui est DEJA telecharge : l'app interroge GitHub toutes les 3 minutes, et
        # `telecharger_pour_la_prochaine_fois` le fait apres chaque lancement. Un commit
        # tres recent arrive donc au lancement suivant.
        _, brut = git(["rev-list", "--count", "HEAD..origin/main"])
        retard = int(brut) if brut.isdigit() else None
        non_committes = 0
        if retard:  # `git status` coute environ 1 s : seulement s'il y a quelque chose a appliquer
            _, porcelain = git(["--no-optional-locks", "status", "--porcelain"])
            non_committes = len([l for l in porcelain.splitlines() if l.strip()])
        decision = decider_mise_a_jour(retard, non_committes)
        libelle = libelle_mise_a_jour(decision, retard, non_committes)
        splash.pousser(f"[demarrage] {libelle}\n")
        journaliser(f"maj: {decision} (retard={retard}, non_committes={non_committes})")
        if decision != "appliquer":
            return False
        # `--ff-only` : on AVANCE, on ne fusionne ni ne rebase. Sur un arbre propre en retard pur,
        # c'est sans perte possible ; tout autre cas a deja ete refuse au-dessus.
        code_pull, sortie_pull = git(["merge", "--ff-only", "origin/main"], delai=60)
        if code_pull == 0:
            splash.pousser(f"[demarrage] mise à jour appliquée : {retard} commit(s) rapatrié(s)\n")
            journaliser("maj: appliquee")
        else:
            # Le motif de git est REPRIS a l'ecran : « refusée » tout court ressemble a une panne,
            # alors que le cas courant est un fichier local que le rapatriement toucherait.
            motif = (sortie_pull or "").splitlines()
            detail = motif[0] if motif else "motif non rapporté par git"
            splash.pousser(
                f"[demarrage] mise à jour refusée, travail local préservé — {detail}\n"
                "[demarrage] on lance la version locale telle quelle\n"
            )
            journaliser(f"maj: merge ff-only refuse ({detail})")
        return code_pull == 0

    def reparer_dependances(manquants: list[str]) -> None:
        """Complete `node_modules` AVANT `npm run dev`, quand il est a moitie vide.

        Sans elle, deux lancements (2026-10-02, 2026-10-05) finissaient sur « 'electron-vite' n'est
        pas reconnu » puis « bundle perime », sans jamais reparer. Detail et causes :
        launch_dev_dependances.py. `--no-save` : la reference `package-lock.json` reste intacte
        (npm 10.8 le reecrit sinon, mesure). Jamais si une app tourne encore sur ces modules : c'est
        precisement l'install sous EBUSY qui les avait vides.
        """
        if not manquants:
            return
        journaliser(f"dependances: incompletes ({', '.join(manquants[:3])}…)")
        if electron_verrouille(RACINE):
            # Apres un redemarrage, l'ancienne app finit souvent de quitter : on l'attend (borne),
            # sinon la reparation saute pour une seconde (conv-900, voir attendre_electron_libre).
            splash.pousser("[demarrage] dépendances incomplètes : attente de la fermeture de l'ancienne app\n")
            journaliser("dependances: electron.exe tenu — attente de la fermeture de l'ancienne app")
        if not attendre_electron_libre(RACINE, signe_de_vie=lambda: parole.__setitem__("dernier", time.monotonic())):
            splash.pousser(
                "[demarrage] dépendances incomplètes, mais une app Electron tourne encore dessus : "
                "réparation impossible sans risque — ferme-la et relance\n"
            )
            journaliser("dependances: electron.exe verrouille — reparation sautee")
            return
        splash.pousser(f"[demarrage] dépendances incomplètes ({manquants[0]}) : réinstallation, ~1 min\n")
        code = -1
        try:
            JOURNAL.parent.mkdir(parents=True, exist_ok=True)
            with JOURNAL.open("a", encoding="utf-8") as sortie:
                processus = subprocess.Popen(  # noqa: S603 - arguments fixes, cwd resolu
                    [commande, "install", "--no-save", "--no-audit", "--no-fund"],
                    cwd=str(RACINE),
                    stdout=sortie,
                    stderr=sortie,
                    creationflags=CREATE_NO_WINDOW,
                )
                limite = time.monotonic() + 600
                while processus.poll() is None and time.monotonic() < limite:
                    # Le veilleur de silence couperait a 75 s une reinstallation qui travaille.
                    parole["dernier"] = time.monotonic()
                    time.sleep(1.0)  # sleep-ok: attente bornee d'un processus externe
                if processus.poll() is None:
                    processus.kill()
                code = processus.returncode if processus.returncode is not None else -1
        except OSError as erreur:
            journaliser(f"dependances: npm install impossible ({erreur})")
        reste = dependances_manquantes(RACINE)
        journaliser(f"dependances: npm install code={code}, encore manquantes={len(reste)}")
        splash.pousser(
            "[demarrage] dépendances réparées\n"
            if not reste
            else f"[demarrage] dépendances toujours incomplètes ({reste[0]}) — voir {JOURNAL}\n"
        )

    def preparer_exe_dev() -> dict[str, str]:
        """L'exe de dev (`Autowin OS Dev.exe`, logo et nom propres) pour electron-vite. Detail :
        electron_dev.py. Au moindre echec, rien : l'app demarre sur l'Electron d'npm, comme avant."""
        exe, etat = electron_dev.preparer(RACINE)
        journaliser(f"exe de dev : {etat}")
        if exe is None:
            if etat.startswith("echec"):
                splash.pousser(f"[demarrage] exe de dev indisponible ({etat}) : démarrage sur Electron — voir {JOURNAL}\n")
            return {}
        return {"ELECTRON_EXEC_PATH": str(exe)}

    def liberer_port_interface() -> None:
        """Attend que l'ancienne app lache le port de l'interface (voir `attendre_port_libre`) :
        sinon Vite en prend un autre et la vue repart sans sa memoire. « Vivante » = un Electron du
        depot tourne encore (`electron_verrouille`) : c'est elle qui quitte, on lui laisse le temps."""
        if not port_occupe(PORT_INTERFACE_DEV):
            return
        journaliser(f"port {PORT_INTERFACE_DEV} tenu — attente de la fermeture de l'ancienne app")
        splash.pousser(f"[demarrage] port {PORT_INTERFACE_DEV} encore tenu : attente de la fermeture de l'ancienne app\n")
        if attendre_port_libre(
            ancienne_app_vivante=lambda: electron_verrouille(RACINE),
            signe_de_vie=lambda: parole.__setitem__("dernier", time.monotonic()),
        ):
            journaliser(f"port {PORT_INTERFACE_DEV} libre")
            return
        journaliser(
            f"port {PORT_INTERFACE_DEV} toujours tenu apres l'attente : Vite prendra le suivant, "
            "et la vue y repartira sans sa memoire locale"
        )
        splash.pousser(
            f"[demarrage] port {PORT_INTERFACE_DEV} toujours tenu : l'interface démarre sur un autre port, "
            "sans ses réglages locaux — ferme ce qui le tient et relance\n"
        )

    def telecharger_pour_la_prochaine_fois() -> None:
        """Une fois par lancement, sans attendre la reponse : voir launch_dev_telechargement.py."""
        if etat_dev.get("telechargement_lance"):
            return
        etat_dev["telechargement_lance"] = True
        try:
            subprocess.Popen(  # noqa: S603 - chemin resolu, arguments fixes
                [sys.executable, str(Path(__file__).resolve().parent / "launch_dev_telechargement.py"), str(RACINE)],
                cwd=str(RACINE),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
                creationflags=CREATE_NO_WINDOW | DETACHED_PROCESS,
            )
        except OSError as erreur:
            journaliser(f"telechargement: impossible ({erreur})")

    def bundle_a_jour() -> bool:
        """Un moteur repris est PROUVE a jour par son manifeste : son heure peut preceder celle d'un
        test ou d'un ecran modifie depuis, sans qu'il soit perime. Un moteur compile, lui, doit etre
        plus recent que les sources."""
        if etat_dev.get("moteur_prouve"):
            return True
        avant = releve.get("avant")
        return avant is not None and BUNDLE.is_file() and BUNDLE.stat().st_mtime >= avant

    def travailler() -> None:
        try:
            # Lues pendant que git repond ; APRES la mise a jour si elle a change quelque chose : un
            # commit qui ajoute une dependance est repare du meme geste.
            with ThreadPoolExecutor(1) as lecteur:
                lecture = lecteur.submit(dependances_manquantes, RACINE)
                change = mettre_a_jour()
                manquants = dependances_manquantes(RACINE) if change else lecture.result()
            reparer_dependances(manquants)
            # APRES la reparation (une reinstallation d'Electron change les fichiers a lier) et
            # AVANT `npm run dev`, qui le recoit par ELECTRON_EXEC_PATH.
            env_dev = preparer_exe_dev()
            # Juste avant `npm run dev` : c'est lui qui choisit le port, donc l'origine de la vue.
            liberer_port_interface()
            # APRES la fermeture de l'ancienne app : elle charge encore des morceaux de `out/`.
            issue, detail_moteur = preparer_moteur(RACINE)
            journaliser(f"moteur : {issue} ({detail_moteur})")
            etat_dev["moteur_prouve"] = issue != "a-compiler"
            # Decide ici : `electron.vite.config.ts` ne refait pas le controle.
            env_dev = {**env_dev, "AUTOWIN_MOTEUR": issue}
            JOURNAL.parent.mkdir(parents=True, exist_ok=True)
            with JOURNAL.open("a", encoding="utf-8") as sortie:
                # L'app ecrit dans SON fichier, pas dans un tube qui mourrait avec nous : c'est la
                # cause racine des morts silencieuses du 2026-08-17 (voir `demarrer_dev`). L'ecran
                # d'attente SUIT ce fichier depuis la position d'avant le lancement.
                depuis = SORTIE_APP.stat().st_size if SORTIE_APP.is_file() else 0
                amorcer_catalogue_modeles()
                processus = demarrer_dev(
                    commande_dev(commande, bool(etat_dev["moteur_prouve"])), RACINE, SORTIE_APP, env=env_dev
                )
                etat_dev["processus"] = processus
                demarrer_enregistreur(processus.pid)
                telecharger_pour_la_prochaine_fois()
                lecture_des_sources = threading.Thread(target=relever_les_sources, daemon=True)
                if not etat_dev["moteur_prouve"]:
                    lecture_des_sources.start()
                if issue == "repris":
                    archiver_cartes_du_moteur()
                limite_totale = time.monotonic() + ATTENTE_TOTALE_S
                # La fraicheur du bundle est TRANSMISE, elle ne ferme rien : c'est `SuiviDemarrage`
                # qui decide, sur la preuve qu'une fenetre Electron existe. Confondre les deux fermait
                # l'ecran a la premiere ligne, puisqu'un bundle sortant d'un build est deja frais.
                depasse = False
                for ligne in suivre_sortie(SORTIE_APP, ATTENTE_TOTALE_S + 5, depuis):
                    sortie.write(ligne)
                    sortie.flush()
                    splash.bundle_frais(bundle_a_jour())
                    splash.pousser(ligne)
                    if splash.suivi.fermer():
                        break
                    if MARQUEUR_ARRET_APP in ligne:
                        resultat["code"] = 8
                        resultat["detail"] = ligne.strip()
                        journaliser(f"arret nomme par l'application : {ligne.strip()}")
                        break
                    parole["dernier"] = time.monotonic()
                    if time.monotonic() > limite_totale:
                        depasse = True
                        break
                if resultat.get("code") == 8:
                    return
                if processus.poll() not in (None, 0):
                    resultat["code"] = 5
                    resultat["detail"] = f"le mode dev s'est arrêté (code {processus.returncode})"
                    return
                if lecture_des_sources.ident is not None:
                    lecture_des_sources.join(timeout=60)
                splash.bundle_frais(bundle_a_jour())
                code, detail = splash.suivi.verdict(depasse)
                resultat["code"] = code
                if detail:
                    resultat["detail"] = detail
                journaliser(f"verdict={code} etape={splash.suivi.etape} frais={splash.suivi.bundle_frais}")
        except OSError as erreur:
            resultat["code"] = 4
            resultat["detail"] = str(erreur)
        finally:
            # L'app n'a pas demarre : son correctif doit quand meme arriver.
            telecharger_pour_la_prochaine_fois()
            # L'ecran se referme TOUJOURS, meme sur echec : une fenetre d'attente qui reste ouverte
            # apres une erreur ferait croire que le demarrage continue.
            splash.terminer()

    def silence_tolere() -> bool:
        """Vrai si le silence vient d'un demarrage LENT, pas d'un demarrage MORT.

        Vecu les 2026-10-17 et 2026-10-18, au premier lancement du matin : plus aucune ligne pendant
        plus de 75 s apres « chargement de l'interface demande » — le renderer charge alors ses
        modules un par un depuis D:, un disque MECANIQUE (Get-PhysicalDisk : TOSHIBA HDWD220, HDD),
        sans rien ecrire. Le veilleur concluait « bundle perime » alors que le bundle etait frais et
        que la fenetre est arrivee ~10 min apres le double-clic (verdict=0 a 07:57:16). Tant que le
        mode dev VIT, on attend ; seul un mode dev mort rend le silence fatal.
        """
        p = etat_dev.get("processus")
        if p is None or p.poll() is not None:
            return False
        if not etat_dev.get("lent_signale"):
            etat_dev["lent_signale"] = True
            journaliser(
                f"silence de plus de {SILENCE_MAX_S} s mais le mode dev vit "
                f"(etape={splash.suivi.etape}) — demarrage lent, on attend"
            )
            splash.pousser(
                "[demarrage] démarrage lent (disque D: sollicité) — l'application continue de se charger\n"
            )
        return True

    def veiller() -> None:
        """Constate le SILENCE. Un demarrage lent est normal ; un demarrage muet ne l'est pas."""
        while not splash.fini:
            # L'ecran d'attente couvre la fenetre de l'app : a 2 s de cadence, il la cachait encore jusqu'a 2 s.
            time.sleep(0.25)  # sleep-ok: cadence de veille sur un processus externe
            splash.suivi.voir_fenetre(bool(fenetres_app() - deja_ouvertes))
            if splash.suivi.fermer():
                journaliser(f"fenetre application detectee — ecran d'attente retire (etape={splash.suivi.etape})")
                splash.terminer()
                return
            if time.monotonic() - parole["dernier"] > SILENCE_MAX_S and not silence_tolere():
                journaliser(
                    f"silence de plus de {SILENCE_MAX_S} s "
                    f"(etape={splash.suivi.etape}, lignes={splash.suivi.lignes_vues})"
                )
                resultat.setdefault("code", 6)
                splash.terminer()
                return

    ouvrier = threading.Thread(target=travailler, daemon=True)
    ouvrier.start()
    threading.Thread(target=veiller, daemon=True).start()
    splash.attendre()

    # ECRAN FERME AVANT LA FIN (vecu le 2026-10-06) : l'ecran d'attente a disparu pendant le build,
    # 6 s apres le debut de `electron-vite dev`, sans erreur, sans fenetre et sans silence — donc de
    # l'exterieur (Echap ou fenetre fermee). Le `join(5)` ci-dessous concluait alors « bundle
    # perime », alors que le build a fini et que l'app s'est affichee 30 s plus tard. On poursuit
    # donc la surveillance SANS ecran : la fenetre de l'app, une issue du thread de travail, ou le
    # silence, comme `veiller`.
    if not splash.suivi.fermer() and "code" not in resultat and ouvrier.is_alive():
        journaliser("ecran d'attente ferme avant la fin — surveillance poursuivie sans ecran")
        limite_sans_ecran = time.monotonic() + ATTENTE_TOTALE_S
        while ouvrier.is_alive() and "code" not in resultat and time.monotonic() < limite_sans_ecran:
            if fenetres_app() - deja_ouvertes:
                splash.suivi.voir_fenetre(True)
                journaliser("fenetre application detectee (sans ecran d'attente)")
                break
            if time.monotonic() - parole["dernier"] > SILENCE_MAX_S and not silence_tolere():
                journaliser(f"silence de plus de {SILENCE_MAX_S} s (sans ecran d'attente)")
                resultat.setdefault("code", 6)
                break
            time.sleep(1.0)  # sleep-ok: cadence de veille sur un processus externe

    # COURSE CORRIGEE (mesuree le 2026-08-12 a 17:46:08) : `attendre()` rend la main des que la
    # fenetre se ferme — donc des que l'application s'affiche, ce qui est le SUCCES. Mais le thread de
    # travail n'avait pas encore ecrit son verdict, et un defaut a 6 alertait « bundle perime » sur un
    # demarrage reussi. Le journal montrait l'absurdite : « ALERTE » puis « verdict=0 » la meme seconde.
    #
    # Deux corrections : on ATTEND brievement l'ouvrier, et le defaut n'est plus un echec arbitraire —
    # il vient de ce que le SUIVI a observe.
    ouvrier.join(timeout=5.0)
    defaut = 0 if splash.suivi.app_affichee else 6
    code = resultat.get("code", defaut)
    if code == 0:
        return 0
    if code == 7:
        alerter(
            "".join(
                [
                    f"{resultat.get('detail', 'compilation en échec')}.",
                    chr(10) + chr(10),
                    "L'application n'a pas pu être recompilée : elle tournerait sur du code plus ",
                    "ancien que tes sources.",
                    chr(10) + chr(10),
                    f"Journal :{chr(10)}{JOURNAL}",
                ]
            ),
            "Autowin OS Dev — compilation en échec",
        )
        return 7
    if code == 8:
        alerter(
            "".join(
                [
                    "L'application s'est arrêtée d'elle-même au démarrage (le bundle est à jour).",
                    chr(10) + chr(10),
                    resultat.get('detail', ''),
                    chr(10) + chr(10),
                    f"Journal :{chr(10)}{JOURNAL}",
                ]
            ),
            "Autowin OS Dev — démarrage refusé par l'application",
        )
        return 8
    if code == 6 and splash.suivi.bundle_frais:
        # Bundle FRAIS : dire « perime » serait faux (alerte trompeuse des 2026-10-17 et 2026-10-18).
        alerter(
            "".join(
                [
                    "Le code a bien été recompilé, mais la fenêtre ne s'est pas affichée à temps.\n\n",
                    "Regarde si elle apparaît dans quelques instants ; sinon la fin du journal :\n",
                    f"{JOURNAL}",
                ]
            ),
            "Autowin OS Dev — démarrage très lent",
        )
        return 6
    if code == 6:
        alerter(
            "".join(
                [
                    "Le bundle n'a pas été reconstruit dans le délai imparti.\n\n",
                    "L'application tournerait sur du code PLUS ANCIEN que tes sources — ",
                    "c'est exactement ce qu'il ne faut pas.\n\n",
                    f"Regarde la fin du journal :\n{JOURNAL}",
                ]
            ),
            "Autowin OS Dev — bundle périmé",
        )
        return 6
    detail = resultat.get("detail", "lancement impossible")
    alerter(f"{detail}\n\nJournal :\n{JOURNAL}")
    return code


if __name__ == "__main__":
    sys.exit(main())
