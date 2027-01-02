"""Le lanceur ne fait plus attendre GitHub, ni les lectures lentes, avant d'ouvrir l'app.

Joue `main()` en entier sur un vrai petit depot et son origine, avec un faux npm. Sont simules : l'ecran
d'attente, l'enregistreur de sortie, et ce qui appartient au poste : fenetres ouvertes, port 5173.

Usage : py -3 scripts/launch_dev_demarrage_test.py
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import launch_dev as lanceur  # noqa: E402
from launch_dev_phases import SuiviDemarrage  # noqa: E402

GITHUB_MUET_S = 30


class FauxEcran:
    """L'ecran d'attente sans fenetre."""

    def __init__(self, titre: str) -> None:
        self.suivi = SuiviDemarrage()
        self.fini = False
        EVENEMENTS.append("ecran")

    def pousser(self, ligne: str) -> None:
        self.suivi.voir_ligne(ligne)

    def bundle_frais(self, frais: bool) -> None:
        self.suivi.voir_bundle(frais)

    def terminer(self) -> None:
        self.fini = True

    def attendre(self) -> None:
        limite = time.monotonic() + 60
        while not self.fini and time.monotonic() < limite:
            time.sleep(0.02)


EVENEMENTS: list[str] = []


class Demarrage(unittest.TestCase):
    def setUp(self) -> None:
        EVENEMENTS.clear()
        self.base = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.base, True))
        self.origine, self.auteur, self.depot = (self.base / n for n in ("origine.git", "auteur", "depot"))
        self.git(self.base, "init", "-q", "--bare", "-b", "main", str(self.origine))
        self.git(self.base, "clone", "-q", str(self.origine), str(self.auteur))
        self.publier("package.json", "{}")
        self.publier("src/main/index.ts", "v1")
        # La fausse ouverture rapide : meme trace, memes lignes que le faux npm ci-dessous.
        self.publier(
            "scripts/dev-rapide.mjs",
            "import { appendFileSync } from 'node:fs'\n"
            "appendFileSync('.autowin-data/npm.txt', `rapide [${process.env.AUTOWIN_MOTEUR}]\\n`)\n"
            "console.log('starting electron app...')\n"
            "let i = 0\n"
            "const t = setInterval(() => (++i > 6 ? clearInterval(t) : console.log(`[essai] ${i}`)), 1000)\n",
        )
        self.git(self.base, "clone", "-q", str(self.origine), str(self.depot))
        outils = self.base / "outils"
        outils.mkdir()
        # Le faux mode dev : note ses arguments, « compile », annonce son etape.
        (outils / "npm.cmd").write_bytes(
            b"@echo off\r\necho %* [%AUTOWIN_MOTEUR%] >> .autowin-data\\npm.txt\r\nif not exist out\\main mkdir out\\main\r\n"
            b"if \"%4\"==\"\" echo compile > out\\main\\index.js\r\necho starting electron app...\r\n"
            # Une vraie app continue d'ecrire : c'est en lisant ces lignes que le lanceur conclut.
            b"for /l %%i in (1,1,6) do (ping -n 2 127.0.0.1 >nul & echo [essai] %%i)\r\n"
        )
        for nom, valeur in {
            "RACINE": self.depot,
            "JOURNAL": self.depot / ".autowin-data/launch-dev.log",
            "SORTIE_APP": self.depot / ".autowin-data/dev-app-stdout.log",
            "BUNDLE": self.depot / "out/main/index.js",
            "CACHE_MODELES": self.depot / "package.json",
            "SONDE_ARMEE": self.depot / "jamais",
            "MUTEX": f"Local\\autowin-test-{os.getpid()}-{time.time_ns()}",
            "Splash": FauxEcran,
            "alerter": lambda message, titre="": EVENEMENTS.append(f"alerte {titre}"),
            "port_occupe": lambda port: False,
            # Le vrai survivrait au test, dans un depot supprime.
            "demarrer_enregistreur": lambda pid: lanceur.journaliser("enregistreur de sortie arme"),
            "fenetres_app": self.fenetres,
            "sources_les_plus_recentes": self.sources,
        }.items():
            patch = mock.patch.object(lanceur, nom, valeur)
            patch.start()
            self.addCleanup(patch.stop)
        environnement = mock.patch.dict(os.environ, {"PATH": f"{outils}{os.pathsep}{os.environ['PATH']}"})
        environnement.start()
        self.addCleanup(environnement.stop)
        # Pose par le lanceur de l'app d'ou part le test : il ferait attendre 60 s puis forcer le verrou.
        os.environ.pop("AUTOWIN_DEV_RESTART", None)
        self.addCleanup(self.finir_le_processus)
        self.npm_lance = self.depot / ".autowin-data/npm.txt"

    def git(self, dossier: Path, *args: str) -> str:
        identite = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath="]
        fin = subprocess.run(["git", *identite, *args], cwd=dossier, capture_output=True, text=True, check=True)
        return fin.stdout.strip()

    def publier(self, nom: str, texte: str) -> str:
        chemin = self.auteur / nom
        chemin.parent.mkdir(parents=True, exist_ok=True)
        chemin.write_bytes(texte.encode())
        self.git(self.auteur, "add", "-A")
        self.git(self.auteur, "commit", "-qm", nom)
        self.git(self.auteur, "push", "-q", "origin", "HEAD:main")
        return self.git(self.auteur, "rev-parse", "HEAD")

    def fenetres(self) -> set[int]:
        """La fenetre de l'app apparait une fois le faux mode dev lance."""
        return {1} if self.npm_lance.is_file() else set()

    def sources(self) -> float:
        EVENEMENTS.append("sources")
        return lanceur.mtime_max([self.depot / "src"])

    def finir_le_processus(self) -> None:
        """Windows rend le verrou a la fin du lanceur ; ici, les lancements partagent un seul processus."""
        if lanceur._verrou:
            lanceur._fermer_handle(lanceur._verrou)
        lanceur._verrou = None

    def journal(self) -> str:
        return lanceur.JOURNAL.read_text(encoding="utf-8")

    def instant(self, motif: str) -> datetime:
        ligne = next(l for l in self.journal().splitlines() if motif in l)
        return datetime.fromisoformat(ligne.split(" ", 1)[0])

    def attendre_le_telechargement(self) -> None:
        limite = time.monotonic() + 60
        while "telechargement: " not in self.journal():
            self.assertLess(time.monotonic(), limite, self.journal())
            time.sleep(0.1)

    def tete(self, reference: str = "HEAD") -> str:
        return self.git(self.depot, "rev-parse", reference)

    def test_l_ecran_d_abord_puis_le_code_deja_telecharge(self) -> None:
        connu = self.publier("src/main/index.ts", "v2")
        self.git(self.depot, "fetch", "-q", "origin", "main")
        recent = self.publier("src/main/index.ts", "v3")
        self.assertEqual(lanceur.main(), 0, self.journal())
        self.assertEqual(EVENEMENTS[0], "ecran", "rien de lent avant l'ecran d'attente")
        self.assertEqual(self.tete(), connu, "le commit deja telecharge s'applique tout de suite")
        self.attendre_le_telechargement()
        self.assertEqual(self.tete("origin/main"), recent, "le plus recent se telecharge pendant que l'app tourne")
        self.npm_lance.unlink()
        self.assertEqual(lanceur.main(), 2, "un lanceur encore vivant refuse le second")
        self.finir_le_processus()
        self.assertEqual(lanceur.main(), 0, self.journal())
        self.assertEqual(self.tete(), recent, "et s'applique au lancement suivant")

    def test_un_github_muet_ne_retarde_rien(self) -> None:
        self.git(self.depot, "remote", "set-url", "origin", "ssh://personne@muet.invalid/x")
        self.git(self.depot, "config", "core.sshCommand", f"sleep {GITHUB_MUET_S} #")
        debut = time.monotonic()
        self.assertEqual(lanceur.main(), 0, self.journal())
        attente = (self.instant("enregistreur de sortie arme") - self.instant(" lancement")).total_seconds()
        self.assertLess(attente, GITHUB_MUET_S / 2)
        self.assertLess(time.monotonic() - debut, GITHUB_MUET_S)
        self.attendre_le_telechargement()

    def test_une_app_qui_ne_demarre_pas_recoit_quand_meme_son_correctif(self) -> None:
        correctif = self.publier("src/main/index.ts", "corrige")
        with mock.patch.object(lanceur, "demarrer_dev", side_effect=OSError("casse")):
            self.assertEqual(lanceur.main(), 4)
        self.attendre_le_telechargement()
        self.assertEqual(self.tete("origin/main"), correctif)

    def test_moteur_repris_sans_compilation_ni_alerte(self) -> None:
        with mock.patch.object(lanceur, "preparer_moteur", return_value=("en-place", "essai")):
            lanceur.BUNDLE.parent.mkdir(parents=True)
            lanceur.BUNDLE.write_bytes(b"ancien mais prouve")
            os.utime(lanceur.BUNDLE, (1, 1))
            self.assertEqual(lanceur.main(), 0, self.journal())
        self.assertIn("rapide [en-place]", self.npm_lance.read_text(), "Electron n'attend ni npm ni Vite")
        self.assertNotIn("sources", EVENEMENTS)

    def test_sans_node_npm_reprend_quand_meme_le_moteur(self) -> None:
        with mock.patch.object(lanceur.shutil, "which", return_value=None):
            self.assertEqual(lanceur.commande_dev("npm", True), ["npm", "run", "dev", "--", "--rendererOnly"])

    def test_moteur_a_compiler_l_option_disparait(self) -> None:
        self.assertEqual(lanceur.main(), 0, self.journal())
        self.assertNotIn("--rendererOnly", self.npm_lance.read_text())
        # Sinon la configuration rejouerait le controle, et le verdict du lanceur ne dirait plus vrai.
        self.assertIn("[a-compiler]", self.npm_lance.read_text())
        self.assertIn("sources", EVENEMENTS)

    def test_un_moteur_vraiment_perime_alerte_toujours(self) -> None:
        with mock.patch.object(lanceur, "sources_les_plus_recentes", lambda: time.time() + 3600):
            self.assertEqual(lanceur.main(), 6)
        self.assertTrue(any("périmé" in e for e in EVENEMENTS), EVENEMENTS)


if __name__ == "__main__":
    # Le lanceur quitte sans attendre l'app : c'est voulu, pas une fuite.
    unittest.main(warnings="ignore")
