"""Un moteur deja compile ne sert que s'il vient des sources du moment, moteur ET liaison ensemble.

Usage : py -3 scripts/launch_dev_moteur_test.py
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import launch_dev_moteur as moteur  # noqa: E402

DEPOT = Path(__file__).resolve().parent.parent
SOURCES = {
    "src/main/index.ts": "moteur v1",
    "src/preload/index.ts": "liaison v1",
    "src/renderer/src/langue.ts": "embarque v1",
    "package-lock.json": "{}",
}


def _decrire(chemin: Path) -> dict | None:
    if not chemin.is_file():
        return None
    etat = chemin.stat()
    return {
        "taille": etat.st_size,
        "modifieMs": etat.st_mtime_ns // 1_000_000,
        "sha256": hashlib.sha256(chemin.read_bytes()).hexdigest(),
    }


class Moteur(unittest.TestCase):
    def setUp(self) -> None:
        self.racine = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.racine, True)
        for nom, texte in SOURCES.items():
            self.ecrire(nom, texte)

    def ecrire(self, nom: str, texte: str) -> None:
        chemin = self.racine / nom
        chemin.parent.mkdir(parents=True, exist_ok=True)
        chemin.write_bytes(texte.encode())

    def compiler(self, base: str) -> None:
        """Ce que laisse une compilation : le code du moment, et son manifeste."""
        lu = {nom: (self.racine / nom).read_text(encoding="utf-8") for nom in SOURCES}
        produits = {
            "main/index.js": lu["src/main/index.ts"],
            "main/index.js.map": "carte",
            "main/chunks/a.js": lu["src/renderer/src/langue.ts"],
            "preload/index.js": lu["src/preload/index.ts"],
        }
        for nom, texte in produits.items():
            self.ecrire(f"{base}/{nom}", texte)
        manifeste = {
            "format": moteur.FORMAT,
            "sources": {n: _decrire(self.racine / n) for n in (*SOURCES, "tsconfig.json")},
            "fichiers": {n: _decrire(self.racine / base / n) for n in produits},
        }
        self.ecrire(f"{base}/{moteur.MANIFESTE}", json.dumps(manifeste))

    def verifie(self, attendu: str) -> None:
        issue, detail = moteur.preparer_moteur(self.racine)
        self.assertEqual(issue, attendu, detail)

    def lu(self, nom: str) -> str:
        return (self.racine / "out" / nom).read_text(encoding="utf-8")

    def test_sources_inchangees_rien_a_compiler(self) -> None:
        self.compiler("out")
        self.verifie("en-place")

    def test_dates_differentes_mais_contenu_identique(self) -> None:
        self.compiler("out")
        for nom in SOURCES:
            os.utime(self.racine / nom, (1, 1))
        self.verifie("en-place")

    def test_moteur_repris_dans_out_plus_recent_que_ses_sources(self) -> None:
        """Sinon le controle « bundle perime » (src/main/gates/bundle-perime.ts) bloquerait a tort."""
        self.compiler("out")
        os.utime(self.racine / "out/main/index.js", (1, 1))
        self.verifie("en-place")
        source = self.racine / "src/main/index.ts"
        self.assertGreaterEqual((self.racine / "out/main/index.js").stat().st_mtime, source.stat().st_mtime)

    def test_chaque_source_modifiee_fait_compiler(self) -> None:
        for nom, texte in SOURCES.items():
            with self.subTest(nom):
                self.compiler("out")
                self.ecrire(nom, texte + "!")
                self.verifie("a-compiler")
                self.ecrire(nom, texte)

    def test_meme_taille_contenu_different(self) -> None:
        self.compiler("out")
        self.ecrire("src/main/index.ts", "moteur v2")
        os.utime(self.racine / "src/main/index.ts", (1, 1))
        self.verifie("a-compiler")

    def test_configuration_apparue_ou_source_supprimee(self) -> None:
        self.compiler("out")
        self.ecrire("tsconfig.json", "{}")
        self.verifie("a-compiler")
        (self.racine / "tsconfig.json").unlink()
        self.verifie("en-place")
        (self.racine / "src/preload/index.ts").unlink()
        self.verifie("a-compiler")

    def test_un_env_fait_compiler(self) -> None:
        self.compiler("out")
        self.ecrire(".env.development", "MAIN_VITE_X=1")
        self.verifie("a-compiler")

    def test_reprend_la_compilation_de_coulisse_moteur_et_liaison(self) -> None:
        for source, produit in (
            ("src/main/index.ts", "main/index.js"),
            ("src/preload/index.ts", "preload/index.js"),
        ):
            with self.subTest(source):
                self.compiler("out")
                self.ecrire(source, "modifie en cours de route")
                self.compiler(moteur.GARDE)
                self.ecrire("out/main/chunks/perime.js", "ancien morceau")
                self.verifie("repris")
                self.assertEqual(self.lu(produit), "modifie en cours de route")
                self.assertFalse((self.racine / "out/main/chunks/perime.js").exists())
                self.verifie("en-place")
                self.ecrire(source, SOURCES[source])

    def test_coulisse_perimee_elle_aussi(self) -> None:
        self.compiler("out")
        self.compiler(moteur.GARDE)
        self.ecrire("src/main/index.ts", "jamais compile")
        self.verifie("a-compiler")

    def test_moteur_et_liaison_depareilles(self) -> None:
        for abime in ("", "li", "liaison v0"):
            with self.subTest(abime):
                self.compiler("out")
                liaison = self.racine / "out/preload/index.js"
                liaison.unlink()
                if abime:
                    self.ecrire("out/preload/index.js", abime)
                self.verifie("a-compiler")
                self.compiler(moteur.GARDE)
                self.verifie("repris")
                self.assertEqual(self.lu("preload/index.js"), "liaison v1")

    def test_manifeste_absent_tronque_ou_etranger(self) -> None:
        nom = f"out/{moteur.MANIFESTE}"
        self.verifie("a-compiler")
        self.compiler("out")
        entier = json.loads((self.racine / nom).read_bytes())
        for texte in (
            "",
            '{"format": 1, "sour',
            "[]",
            '{"format": 1}',
            '{"format": 1, "sources": {}, "fichiers": {}}',
            json.dumps({**entier, "format": 99}),
            json.dumps({**entier, "sources": {}}),
        ):
            with self.subTest(texte[:40]):
                self.ecrire(nom, texte)
                self.verifie("a-compiler")
        self.ecrire(nom, json.dumps(entier))
        self.verifie("en-place")

    def test_deplacement_interrompu_ne_passe_pas_pour_complet(self) -> None:
        self.compiler("out")
        self.ecrire("src/main/index.ts", "moteur suivant")
        self.compiler(moteur.GARDE)
        deplacer = os.replace

        def liaison_tenue(source, cible) -> None:
            if Path(source).name == "preload":
                raise PermissionError("fichier tenu")
            deplacer(source, cible)

        with mock.patch.object(os, "replace", liaison_tenue):
            self.verifie("a-compiler")
        self.assertFalse((self.racine / "out" / moteur.MANIFESTE).exists())
        self.verifie("a-compiler")

    def test_premier_lancement_sans_out_et_heure_du_lancement(self) -> None:
        self.compiler(moteur.GARDE)
        os.utime(self.racine / moteur.GARDE / "main/index.js", (1, 1))
        avant = time.time() - 5
        self.verifie("repris")
        self.assertGreater((self.racine / "out/main/index.js").stat().st_mtime, avant)

    def test_en_ligne_de_commande_pour_un_mode_dev_lance_a_la_main(self) -> None:
        def demander() -> list[str]:
            script = str(DEPOT / "scripts/launch_dev_moteur.py")
            fin = subprocess.run([sys.executable, script, str(self.racine)], capture_output=True, check=True)
            return json.loads(fin.stdout)

        self.assertEqual(demander()[0], "a-compiler")
        self.compiler("out")
        self.assertEqual(demander()[0], "en-place")

    def test_memes_noms_que_le_cote_node(self) -> None:
        greffon = (DEPOT / "scripts/moteur-compile.mjs").read_text(encoding="utf-8")
        app = (DEPOT / "src/main/providers/relance-auto-moteur.ts").read_text(encoding="utf-8")
        self.assertIn(f"MANIFESTE_MOTEUR = '{moteur.MANIFESTE}'", greffon)
        self.assertIn(f"FORMAT_MANIFESTE = {moteur.FORMAT}\n", greffon)
        self.assertIn(f"DOSSIER_MOTEUR_GARDE = '{moteur.GARDE}'", app)


if __name__ == "__main__":
    unittest.main()
