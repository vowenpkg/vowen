#!/usr/bin/env python3
"""Build Vowen Mono Masked variable TTFs from upstream Obel Mono Masked (SIL OFL 1.1).

Usage:
  uvx --from fonttools python3 scripts/fonts/build-vowen-mono.py <obel-mono-masked-dir> [out-dir]
"""

import copy
import os
import shutil
import sys
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables import otTables

EXTRA_PREFIXES = ("sktsec", "vtwn")


def char_variants(glyph_set: set[str], ch: str) -> list[str]:
    return sorted(g for g in glyph_set if g == ch or g.startswith(ch + "."))


def make_prefix_subtable(template_st, glyph_set: set[str], prefix: str):
    st = copy.deepcopy(template_st)
    bgs = []
    for ch in reversed(prefix):
        cov = otTables.Coverage()
        cov.glyphs = char_variants(glyph_set, ch)
        bgs.append(cov)
    st.BacktrackCoverage = bgs
    st.BacktrackGlyphCount = len(bgs)
    return st


def patch_font(src: str, dst: str) -> int:
    font = TTFont(src)
    glyph_set = set(font.getGlyphOrder())
    gsub = font["GSUB"].table
    patched = 0
    for lookup in gsub.LookupList.Lookup:
        if lookup.LookupType != 6:
            continue
        template = None
        for st in lookup.SubTable:
            if (
                st.Format == 3
                and len(st.InputCoverage) == 1
                and "underscore" in st.InputCoverage[0].glyphs
                and len(st.BacktrackCoverage) == 3
                and "p" in st.BacktrackCoverage[0].glyphs
                and "h" in st.BacktrackCoverage[1].glyphs
                and "g" in st.BacktrackCoverage[2].glyphs
            ):
                template = st
                break
        if template is not None:
            for prefix in EXTRA_PREFIXES:
                lookup.SubTable.append(make_prefix_subtable(template, glyph_set, prefix))
            lookup.SubTableCount = len(lookup.SubTable)
            patched += 1
    for rec in font["name"].names:
        if rec.nameID in (1, 3, 4, 6, 16, 18, 21, 25):
            try:
                val = rec.toUnicode()
                new_val = val.replace("Obel Mono Masked", "Vowen Mono Masked").replace(
                    "ObelMonoMasked", "VowenMonoMasked"
                )
                if new_val != val:
                    rec.string = new_val.encode(rec.getEncoding())
            except Exception:
                pass
    font.save(dst)
    return patched


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__.strip(), file=sys.stderr)
        return 1
    src_root = sys.argv[1]
    out_dir = sys.argv[2] if len(sys.argv) >= 3 else "assets/fonts/vowen-mono-masked"
    os.makedirs(out_dir, exist_ok=True)
    for meta in ("OFL.txt", "AUTHORS.txt"):
        src_meta = os.path.join(src_root, meta)
        if os.path.exists(src_meta):
            shutil.copy2(src_meta, os.path.join(out_dir, meta))
    var_dir = os.path.join(src_root, "variable")
    for src_name, dst_name in (
        ("ObelMonoMasked[wght].ttf", "VowenMonoMasked[wght].ttf"),
        ("ObelMonoMasked-Italic[wght].ttf", "VowenMonoMasked-Italic[wght].ttf"),
    ):
        patched = patch_font(
            os.path.join(var_dir, src_name), os.path.join(out_dir, dst_name)
        )
        print(f"Built {os.path.join(out_dir, dst_name)} ({patched} lookup(s) patched)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
