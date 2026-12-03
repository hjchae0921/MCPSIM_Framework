"""Typeset a snapshot of the report sections, equations, tables and archived figures."""
import base64
import hashlib
from io import BytesIO
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

from PIL import Image
from reporter_agent.agent import REPORT_LANGUAGES
from web.host import UserError


ESCAPES = dict(zip("\\{}%#$&_~^", (r"\textbackslash{}", r"\{", r"\}", r"\%", r"\#",
                                    r"\$", r"\&", r"\_\allowbreak{}", r"\textasciitilde{}", r"\textasciicircum{}")))
# Use the document's math fonts for operators that may be missing from text faces.
# ensuremath works in prose, in an equation, and inside an equation's text label.
OPERATOR_TEX = {
    symbol: r"\ensuremath{" + "\\" + command + "}"
    for symbol, command in {
        "∇": "nabla", "∂": "partial", "∫": "int", "∬": "iint", "∭": "iiint",
        "∮": "oint", "∑": "sum", "∏": "prod", "∞": "infty", "∝": "propto",
        "≈": "approx", "≤": "leq", "≥": "geq", "≠": "neq", "⋅": "cdot",
        "⊗": "otimes",
    }.items()
}
MATH_COMMANDS = set("""
alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi
pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda
Xi Pi Sigma Upsilon Phi Psi Omega partial nabla div grad curl tr frac dfrac tfrac sqrt sum prod
int iint iiint oint limits infty cdot cdots ldots dots times otimes oplus colon pm mp leq geq
le ge neq approx equiv sim simeq propto to rightarrow leftarrow mapsto in subset subseteq cup cap
mid vert Vert lvert rvert lVert rVert left right big Big bigl bigr Bigl Bigr mathbf mathsf mathbb
mathcal mathrm mathit mathfrak boldsymbol operatorname text overline bar hat tilde dot ddot
quad qquad sin cos tan exp log ln max min det Re Im forall exists perp parallel ell circ top
underbrace overbrace phantom thinspace displaystyle langle rangle
""".split())


def escape(value):
    text = str(value).replace("\x7f", "")
    return "".join(ESCAPES.get(c, OPERATOR_TEX.get(c, c)) for c in text if c >= " " or c == "\n")


def formula(text):
    # The input can include user-authored card notation. Only accept math tokens here.
    text = text.replace("\x7f", "")
    depth = 0
    matrices = []
    for token in re.findall(r"\\(?:begin|end)\{[bpvBV]?matrix\}|\\[a-zA-Z]+|\\.|.", text, flags=re.S):
        if token.startswith(r"\begin{"):
            matrices.append((token[7:-1], depth))
        elif token.startswith(r"\end{"):
            if not matrices or matrices.pop() != (token[5:-1], depth):
                return None
        elif token in ("&", r"\\"):
            if not matrices or matrices[-1][1] != depth:
                return None
        elif token == "{":
            depth += 1
        elif token == "}":
            depth -= 1
        elif token.startswith("\\"):
            if token[1:] not in MATH_COMMANDS and token not in (r"\,", r"\;", r"\!", r"\:", r"\ ", r"\{", r"\}", r"\|", r"\_"):
                return None
        elif token in "$#%~" or ord(token) < 32:
            return None
        if depth < 0 or (matrices and depth < matrices[-1][1]):
            return None
    return text.translate(str.maketrans(OPERATOR_TEX)) if depth == 0 and not matrices and "^^" not in text else None


def math_text(text):
    source = formula(text)
    return r"\(" + source + r"\)" if source else escape(text)


def paragraph_tex(text):
    # Some archived paragraphs use paired DEL characters around a TeX command.
    parts = []
    start = 0
    for match in re.finditer(r"\\\(([^\n]*?)\\\)|\x7f(\\[A-Za-z][^\x7f\n]*)\x7f", text):
        parts.append(escape(text[start:match.start()]))
        expression = match.group(1) if match.group(1) is not None else match.group(2)
        source = formula(expression)
        parts.append(r"\(" + source + r"\)" if source else escape(match.group()))
        start = match.end()
    parts.append(escape(text[start:]))
    return "".join(parts)


PREAMBLE = r"""% Compile with XeLaTeX. Keep the assets directory next to report.tex.
\documentclass[11pt,a4paper]{article}
\usepackage[margin=22mm]{geometry}
\usepackage{fontspec,amsmath,amssymb,graphicx,booktabs,longtable,array}
\setmainfont{Times New Roman}
\usepackage[CJKspace=true]{xeCJK}
\IfFontExistsTF{Malgun Gothic}{\setCJKmainfont{Malgun Gothic}}{\setCJKmainfont{Noto Sans CJK KR}}
\setlength{\parindent}{0pt}
\setlength{\parskip}{5pt plus 1pt}
\setlength{\emergencystretch}{3em}
\renewcommand{\arraystretch}{1.18}
\begin{document}
"""


def table(block):
    rows = block["rows"]
    count = len(rows[0])
    if not 1 <= count <= 12 or any(len(row) != count for row in rows):
        raise ValueError("Invalid table shape")
    col = r">{\raggedright\arraybackslash}p{\dimexpr\linewidth/" + str(count) + r"-2\tabcolsep\relax}"
    lines = [r"\textbf{" + escape(block["caption"]) + "}", r"{\small\begin{longtable}{" + col * count + "}", r"\toprule"]
    for i, row in enumerate(rows):
        cells = [math_text(c["math"]) if "math" in c else escape(c["text"]) for c in row]
        lines.append(" & ".join(cells) + r" \\")
        if not i:
            lines.append(r"\midrule\endhead")
    return "\n".join(lines + [r"\bottomrule\end{longtable}}"])


def typeset(folder, data):
    language = data["language"]
    if language not in REPORT_LANGUAGES:
        raise UserError("지원하는 보고서 언어를 선택해 주세요.")
    doc = data["document"]
    destination = folder / "report_exports"
    if not (folder / "status.json").is_file():
        raise UserError("실행을 찾을 수 없습니다.", 404)
    destination.mkdir(exist_ok=True)
    engine = shutil.which("xelatex")
    if not engine:
        raise UserError("서버에서 XeLaTeX를 찾을 수 없습니다.", 503)
    with tempfile.TemporaryDirectory(dir=destination) as work:
        root = Path(work)
        assets = root / "assets"
        assets.mkdir()
        preamble = PREAMBLE
        cjk_fonts = {"ja": ("Yu Gothic", "Noto Sans CJK JP"), "zh": ("Microsoft YaHei", "Noto Sans CJK SC")}
        if language in cjk_fonts:
            preferred, fallback = cjk_fonts[language]
            preamble = preamble.replace("Malgun Gothic", preferred).replace("Noto Sans CJK KR", fallback)
        if language == "ja":
            # A Japanese paragraph can cite a simplified Chinese character.
            cjk_fallback = r"""\xeCJKsetup{AutoFallBack=true}
\IfFontExistsTF{Microsoft YaHei}{\setCJKfallbackfamilyfont{\CJKrmdefault}{Microsoft YaHei}}{%
  \IfFontExistsTF{Noto Sans CJK SC}{\setCJKfallbackfamilyfont{\CJKrmdefault}{Noto Sans CJK SC}}{}}"""
            preamble = preamble.replace(r"\begin{document}", cjk_fallback + "\n" + r"\begin{document}")
        lines = [preamble, r"\begin{center}\LARGE\bfseries " + escape(doc["title"]) + r"\end{center}"]
        digest = hashlib.sha256()
        number = 0
        for block in doc["blocks"]:
            kind = block["kind"]
            if kind in ("h2", "h3", "h4"):
                heading = {"h2":"section", "h3":"subsection", "h4":"subsubsection"}[kind]
                lines.append("\\" + heading + "*{" + escape(block["text"]) + "}")
            elif kind in ("p", "small"):
                lines.append(paragraph_tex(block["text"]))
            elif kind == "equation":
                raw = block["text"]
                source = formula(raw)
                lines.append(r"\[" + source + r"\]" if source else escape(raw))
            elif kind == "table":
                lines.append(table(block))
            elif kind == "gallery":
                figures = block["figures"]
                width = ".78" if len(figures) == 1 else ".48"
                for i, fig in enumerate(figures):
                    number += 1
                    target = assets / f"figure-{number}.png"
                    if "artifact" in fig:
                        image = (folder / fig["artifact"]).resolve()
                        if not image.is_relative_to((folder / "results").resolve()) or image.suffix != ".png" or not image.is_file():
                            raise UserError("보고서의 그림 파일을 찾을 수 없습니다.", 422)
                        shutil.copyfile(image, target)
                    else:
                        prefix = "data:image/png;base64,"
                        if not fig["png"].startswith(prefix):
                            raise ValueError("Expected a canvas PNG")
                        with Image.open(BytesIO(base64.b64decode(fig["png"][len(prefix):], validate=True))) as im:
                            if im.format != "PNG" or im.width * im.height > 4000000:
                                raise ValueError("Invalid canvas")
                            im.save(target, "PNG")
                    digest.update(hashlib.sha256(target.read_bytes()).digest())
                    if i % 2 == 0:
                        lines.append(r"\noindent\begin{minipage}{\linewidth}\centering")
                    lines.append(r"\begin{minipage}{" + width + r"\linewidth}\centering\includegraphics[width=\linewidth]{assets/" +
                                 target.name + r"}\par\small " + escape(fig["caption"]) + r"\end{minipage}%")
                    if i % 2 == 1 or i + 1 == len(figures):
                        lines.append(r"\end{minipage}\par")
                    else:
                        lines.append(r"\hfill%")
        source = "\n\n".join(lines + [r"\end{document}"]).replace("%\n\n", "%\n")
        (root / "report.tex").write_text(source, encoding="utf-8")
        digest.update(source.encode())
        key = language + "-" + digest.hexdigest()[:24]
        final = destination / key
        filename = f"report-{language}"
        if not final.exists():
            try:
                build = subprocess.run([engine, "-no-shell-escape", "-halt-on-error", "-interaction=nonstopmode",
                                        "report.tex"], cwd=root, capture_output=True, timeout=120,
                                       env={**os.environ, "openin_any":"p", "openout_any":"p"})
            except subprocess.TimeoutExpired as error:
                raise UserError("LaTeX 조판 시간이 초과됐습니다.", 503) from error
            if build.returncode or not (root / "report.pdf").is_file():
                detail = next((s for s in build.stdout.decode(errors="replace").splitlines() if s.startswith("!")), "")
                raise UserError("LaTeX 조판에 실패했습니다. " + detail, 422)
            output = root / "output"
            output.mkdir()
            (root / "report.pdf").rename(output / (filename + ".pdf"))
            with ZipFile(output / (filename + ".zip"), "w", ZIP_DEFLATED) as bundle:
                for file in [root / "report.tex", *sorted(assets.iterdir())]:
                    bundle.write(file, file.relative_to(root))
            try:
                output.rename(final)
            except OSError:
                if not final.is_dir():
                    raise
        prefix = "report_exports/" + key + "/" + filename
        return {"pdf":prefix + ".pdf", "source":prefix + ".zip"}
