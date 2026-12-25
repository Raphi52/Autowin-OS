"""Une note de projet prive ne doit ni partir sur GitHub, ni etre rangee hors de `knowledge/local/`."""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BRAIN = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(BRAIN / "tooling"))
os.environ.setdefault("AUTOWIN_IDENTITE_ENTREPRISE", "{}")
import brain_curate  # noqa: E402
from brain_candidate_policy import scope_prive  # noqa: E402
from brain_validate import validate_brain  # noqa: E402

META = {
    "type": "lesson",
    "author_agent": "autowin-os",
    "model": "m",
    "created": "2026-12-25",
    "source": "session:x",
}
SEPARE = "knowledge/local/\n"


def _promouvoir(racine: Path, scope: str) -> str:
    candidat = racine / "candidat.md"
    candidat.write_text("x", encoding="utf-8", newline="")
    return brain_curate._promote(
        racine, candidat, {**META, "scope": scope}, "# Une note\n", "Une note", reviewer="curation"
    )


def _refus(racine: Path) -> list:
    return [e for e in validate_brain(racine).errors if "private project note" in e]


class NotesPriveesTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.racine = Path(tmp.name)

    def test_git_ignore_toute_note_sauf_les_deux_modeles(self):
        def ignoree(chemin: str) -> bool:
            # --no-index : un fichier deja suivi serait sinon dit « non ignore » quelle que soit la regle.
            code = subprocess.run(
                ["git", "check-ignore", "-q", "--no-index", f"knowledge/{chemin}"], cwd=BRAIN
            ).returncode
            self.assertIn(code, (0, 1))
            return code == 0

        for dossier in ("decisions", "domain", "lessons", "preferences", "_maps", "local/lessons"):
            self.assertTrue(ignoree(f"{dossier}/note.md"), dossier)
        self.assertFalse(ignoree("_TEMPLATE.md"))
        self.assertFalse(ignoree("example-onboarding.md"))

    def test_git_ignore_le_verrou_de_curation_meme_absent(self):
        """Non ignore, le verrou passe pour du code : la garde des copies refuse alors toute passe /curate."""
        code = subprocess.run(
            ["git", "check-ignore", "-q", "--no-index", "inbox/.curation.lock"], cwd=BRAIN
        ).returncode
        self.assertEqual(code, 0)

    def test_seuls_autowin_et_global_sont_publics(self):
        for scope in ("autowin-os", "Autowin OS", "global", '"Global"'):
            self.assertFalse(scope_prive(scope), scope)
        for scope in ("un-projet-client", "projet inconnu", ""):
            self.assertTrue(scope_prive(scope), scope)

    def test_la_curation_range_le_prive_dans_local(self):
        (self.racine / ".gitignore").write_text(SEPARE, encoding="utf-8", newline="")
        self.assertEqual(_promouvoir(self.racine, "projet-client"), "knowledge/local/lessons/une-note.md")
        self.assertEqual(_promouvoir(self.racine, "autowin-os"), "knowledge/lessons/une-note.md")

    def test_un_brain_partage_sans_separation_garde_son_rangement(self):
        self.assertEqual(_promouvoir(self.racine, "projet-client"), "knowledge/lessons/une-note.md")
        self.assertEqual(_refus(self.racine), [])

    def test_le_controle_refuse_une_note_privee_hors_de_local(self):
        _promouvoir(self.racine, "projet-client")
        (self.racine / ".gitignore").write_text(SEPARE, encoding="utf-8", newline="")
        self.assertEqual(len(_refus(self.racine)), 1)
        bonne = self.racine / "knowledge/local/lessons/une-note.md"
        bonne.parent.mkdir(parents=True)
        (self.racine / "knowledge/lessons/une-note.md").rename(bonne)
        self.assertEqual(_refus(self.racine), [])

    def test_le_controle_refuse_aussi_une_ancienne_note_hors_schema(self):
        (self.racine / ".gitignore").write_text(SEPARE, encoding="utf-8", newline="")
        note = self.racine / "knowledge/lessons/ancienne.md"
        note.parent.mkdir(parents=True)
        note.write_text("---\nscope: projet-client\nstatus: active\n---\n\n# Ancienne\n", encoding="utf-8", newline="")
        self.assertEqual(len(_refus(self.racine)), 1)

    def test_le_brain_de_ce_poste_est_range(self):
        self.assertEqual(_refus(BRAIN), [])


if __name__ == "__main__":
    unittest.main()
