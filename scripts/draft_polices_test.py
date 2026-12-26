import contextlib
import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables.TupleVariation import TupleVariation

import draft_polices as dp


def police_fabriquee(lettres="abcdeABCDEé 0123", axes=None):
    """Une police minuscule, faite ici : le test ne dépend d'aucun réseau."""
    noms = {ord(c): f"g{ord(c)}" for c in lettres}
    ordre = [".notdef", *noms.values()]
    crayon = TTGlyphPen(None)
    crayon.moveTo((0, 0))
    crayon.lineTo((0, 500))
    crayon.lineTo((500, 500))
    crayon.closePath()
    triangle = crayon.glyph()
    fabrique = FontBuilder(1000, isTTF=True)
    fabrique.setupGlyphOrder(ordre)
    fabrique.setupCharacterMap(noms)
    fabrique.setupGlyf({nom: triangle for nom in ordre})
    fabrique.setupHorizontalMetrics({nom: (600, 0) for nom in ordre})
    fabrique.setupHorizontalHeader(ascent=800, descent=-200)
    fabrique.setupNameTable({"familyName": "Essai", "styleName": "Regular"})
    fabrique.setupOS2()
    fabrique.setupPost()
    if axes:
        fabrique.setupFvar([(t, bas, defaut, haut, t) for t, (bas, defaut, haut) in axes.items()], [])
        # Une lettre sur deux ne varie que sur le DERNIER axe : c'est elle qui perd ses variations
        # quand on fige cet axe, pendant que les autres gardent les leurs.
        etiquettes = [list(axes)[0], list(axes)[-1]]
        deltas = [(50, 0)] * 3 + [(0, 0)] * 4
        fabrique.setupGvar(
            {
                nom: [TupleVariation({etiquettes[rang % 2]: (0, 1, 1)}, deltas)]
                for rang, nom in enumerate(ordre)
            }
        )
    sortie = io.BytesIO()
    fabrique.save(sortie)
    return sortie.getvalue()


class Caracteres(unittest.TestCase):
    def test_lit_le_texte_et_pas_le_balisage(self):
        self.assertEqual(dp.caracteres(['<b class="zzz">&eacute;a</b>']), " AaÉé")

    def test_lit_les_textes_poses_par_le_css(self):
        css = ".a::before{content:'ok'}.b::after{content: \"37\"}"
        self.assertEqual(dp.contenus_css(css), ["ok", "37"])


class Reduire(unittest.TestCase):
    def test_ne_garde_que_les_lettres_demandees(self):
        contenu, manquants = dp.reduire(police_fabriquee(), "ab")
        self.assertEqual({chr(c) for c in TTFont(io.BytesIO(contenu)).getBestCmap()}, {"a", "b"})
        self.assertEqual(manquants, "")

    def test_nomme_les_lettres_que_la_police_n_a_pas(self):
        self.assertEqual(dp.reduire(police_fabriquee(), "aœ")[1], "œ")

    def test_garde_les_axes_cites_et_fige_les_autres(self):
        source = police_fabriquee(axes={"wght": (100, 400, 900), "wdth": (50, 100, 150)})
        contenu, _ = dp.reduire(source, "ab", {"wght": [300, 2000]})
        axes = {a.axisTag: (a.minValue, a.maxValue) for a in TTFont(io.BytesIO(contenu))["fvar"].axes}
        self.assertEqual(axes, {"wght": (300, 900)})

    def test_refuse_un_axe_inconnu(self):
        source = police_fabriquee(axes={"wght": (100, 400, 900)})
        with self.assertRaisesRegex(dp.PoliceInvalide, "ROND"):
            dp.reduire(source, "ab", {"ROND": [0, 100]})


class Embarquer(unittest.TestCase):
    def spec(self, **police):
        return {
            "titre": "t",
            "css": ".x{color:red}",
            "polices": [{"nom": "AwEssai", "paquet": "essai", **police}],
            "propositions": [{"nom": "A", "html": "<p>ab</p>"}, {"nom": "B", "html": "<p>cd</p>"}],
        }

    def test_pose_la_police_en_tete_du_css_et_retire_le_champ(self):
        sortie, releve = dp.embarquer(self.spec(), lambda url: police_fabriquee())
        self.assertNotIn("polices", sortie)
        self.assertTrue(sortie["css"].startswith("@font-face{font-family:'AwEssai'"))
        self.assertTrue(sortie["css"].endswith(".x{color:red}"))
        self.assertEqual(releve[0]["lettresAbsentes"], "")

    def test_ne_prend_que_les_lettres_des_propositions_citees(self):
        sortie, _ = dp.embarquer(self.spec(propositions=[2]), lambda url: police_fabriquee())
        import base64
        import re

        donnees = base64.b64decode(re.search(r"base64,([^)]+)\)", sortie["css"])[1])
        self.assertEqual(
            {chr(c) for c in TTFont(io.BytesIO(donnees)).getBestCmap()}, {" ", "C", "D", "c", "d"}
        )

    def test_lit_aussi_les_elements_d_une_collection(self):
        import base64
        import re

        spec = self.spec(propositions=[1])
        spec["propositions"][0] = {"nom": "A", "collection": [{"nom": "x", "html": "<p>cd</p>"}]}
        sortie, _ = dp.embarquer(spec, lambda url: police_fabriquee())
        donnees = base64.b64decode(re.search(r"base64,([^)]+)\)", sortie["css"])[1])
        self.assertLessEqual({"c", "d"}, {chr(c) for c in TTFont(io.BytesIO(donnees)).getBestCmap()})

    def test_refuse_une_proposition_qui_n_existe_pas(self):
        with self.assertRaisesRegex(dp.PoliceInvalide, "proposition inconnue"):
            dp.embarquer(self.spec(propositions=[3]), lambda url: police_fabriquee())

    def test_choisit_le_paquet_variable_seulement_avec_des_axes(self):
        fixe = dp.adresses({"paquet": "sora"})
        self.assertEqual([u.rsplit("/", 1)[1] for u in fixe], ["sora-latin-400-normal.woff2"])
        graisse = dp.adresses({"paquet": "sora", "axes": {"wght": [100, 800]}})
        self.assertTrue(graisse[0].endswith("/@fontsource-variable/sora/files/sora-latin-wght-normal.woff2"))

    def test_essaie_les_deux_noms_d_une_police_a_plusieurs_axes(self):
        # Vécu : Doto range ses axes sous « full », Anybody sous « standard ».
        police = {"paquet": "anybody", "axes": {"wght": [100, 900], "wdth": [50, 150]}}
        demandees = []

        def charger(url):
            demandees.append(url)
            if "-standard-" not in url:
                raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
            return b"police"

        self.assertEqual(dp.premier_fichier(police, charger), b"police")
        self.assertEqual(len(demandees), 2)

    def test_nomme_la_police_introuvable(self):
        def charger(url):
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)

        with self.assertRaisesRegex(dp.PoliceInvalide, "inconnue-au-catalogue"):
            dp.premier_fichier({"paquet": "inconnue-au-catalogue"}, charger)


class Commande(unittest.TestCase):
    def test_un_json_sans_polices_sort_en_2(self):
        with tempfile.TemporaryDirectory() as dossier:
            entree = Path(dossier) / "p.json"
            entree.write_text(json.dumps({"propositions": []}), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                code = dp.principal([str(entree), "--out", str(Path(dossier) / "s.json")])
            self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
