"""Le rapport de curation ne doit jamais comparer les candidats a un index ABSENT.

Mesure du 2026-11-13 (passe /curate quotidienne) : lance depuis la copie installee
(`%LOCALAPPDATA%/AutowinBrain/tooling`) avec `--brain <Brain partage>`, le script cherchait l'index
a cote de LUI (`tooling/index`, inexistant dans cette copie) au lieu de celui du Brain vise. Le
lecteur d'index ne dit rien quand il n'y a rien a lire : chaque candidat sortait `nearest: []`,
verdict `promote`, code 0. Avec le vrai index, deux des cinq candidats etaient des fusions ;
`--apply` les aurait promus en doublons.
"""
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path

TOOLING = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLING))
os.environ.setdefault("AUTOWIN_IDENTITE_ENTREPRISE", "{}")
import brain_curate  # noqa: E402

CANDIDAT = """---
schema: autowin-brain/candidate-v1
type: lesson
kind: lesson
scope: "autowin-os"
author_agent: "autowin-os"
model: "claude-opus-5-5"
created: 2026-11-13
status: candidate
supersedes: []
tags: ["test"]
mocs: []
source: "git:src/shared/blocage-git-verrou.ts@2a71725b"
confidence: "high"
---

# Un candidat de test

Corps du candidat.
"""


def _brain(racine: Path) -> Path:
    (racine / "inbox").mkdir(parents=True)
    (racine / "knowledge").mkdir()
    (racine / "inbox" / "20261113-000000-candidat-de-test.md").write_text(CANDIDAT, encoding="utf-8")
    return racine


class IndexDeCurationTests(unittest.TestCase):
    def test_index_absent_refuse_au_lieu_de_tout_promouvoir(self):
        with tempfile.TemporaryDirectory() as tmp:
            brain = _brain(Path(tmp) / "brain")
            with self.assertRaises(FileNotFoundError) as ctx:
                brain_curate.curate(brain, Path(tmp) / "absent", apply=False, threshold=0.62)
            self.assertIn(str(Path(tmp) / "absent"), str(ctx.exception))
            # Rien n'a bouge : le candidat attend toujours dans inbox/.
            self.assertEqual(len(list((brain / "inbox").glob("*.md"))), 1)

    def test_index_par_defaut_suit_le_brain_vise(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(
                brain_curate.index_par_defaut(Path(tmp) / "brain"),
                (Path(tmp) / "brain").resolve() / "tooling" / "index",
            )

    def test_cli_sans_index_vise_celui_du_brain_et_echoue_en_clair(self):
        with tempfile.TemporaryDirectory() as tmp:
            brain = _brain(Path(tmp) / "brain")
            fin = subprocess.run(
                [sys.executable, str(TOOLING / "brain_curate.py"), "--brain", str(brain)],
                capture_output=True, text=True, encoding="utf-8",
                env={**os.environ, "PYTHONIOENCODING": "utf-8"},
            )
            self.assertNotEqual(fin.returncode, 0, fin.stdout)
            self.assertIn(str(brain.resolve() / "tooling" / "index"), fin.stderr)
            self.assertNotIn('"verdict"', fin.stdout)


class CandidatsDistinctsTests(unittest.TestCase):
    """Un voisin proche n'est pas toujours un doublon : le lecteur doit pouvoir l'accepter tel quel."""

    NOM = "20261113-000000-candidat-de-test.md"
    VOISIN = {"path": "knowledge/lessons/voisin.md", "cos": 0.7, "status": "active"}

    def _curer(self, tmp: str, **options) -> tuple[Path, dict]:
        brain = _brain(Path(tmp) / "brain")
        index = Path(tmp) / "index"
        index.mkdir()
        (index / "CURRENT").touch()
        with mock.patch.dict(sys.modules, {"brain_retrieval": mock.Mock()}), mock.patch.object(
            brain_curate, "_overlap", return_value=[self.VOISIN]
        ):
            rapport = brain_curate.curate(
                brain, index, apply=True, threshold=0.62, reviewer="relecteur", **options
            )
        return brain, rapport["candidates"][0]

    def test_un_voisin_proche_non_designe_attend_la_fusion(self):
        with tempfile.TemporaryDirectory() as tmp:
            brain, entree = self._curer(tmp)
            self.assertEqual(entree["verdict"], "merge")
            self.assertTrue((brain / "inbox" / self.NOM).exists())

    def test_un_candidat_lu_et_declare_distinct_est_promu(self):
        with tempfile.TemporaryDirectory() as tmp:
            brain, entree = self._curer(tmp, distinct=[self.NOM])
            self.assertEqual(entree["verdict"], "promote")
            self.assertTrue((brain / entree["promoted_to"]).is_file())
            self.assertFalse((brain / "inbox" / self.NOM).exists())

    def test_un_nom_inconnu_est_refuse_avant_toute_promotion(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError) as ctx:
                self._curer(tmp, distinct=["faute-de-frappe.md", self.NOM])
            self.assertIn("faute-de-frappe.md", str(ctx.exception))
            self.assertTrue((Path(tmp) / "brain" / "inbox" / self.NOM).exists())


if __name__ == "__main__":
    unittest.main()
