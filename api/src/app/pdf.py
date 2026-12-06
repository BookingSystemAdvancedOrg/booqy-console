"""A very small PDF writer: one A4 page of text and lines in the built-in
Helvetica fonts (WinAnsi, so å ä ö render everywhere), no dependency."""

A4 = (595, 842)

# Helvetica advance widths (1/1000 of the size) of what right-aligned cells
# hold; digits are equally wide in both weights. Anything else counts as a digit.
_REGULAR = {" ": 278, ",": 278, ".": 278, "-": 333, "D": 722, "S": 667, "U": 722, "E": 667, "K": 667,
            "a": 556, "e": 556, "b": 556, "t": 278, "r": 333, "d": 556, "i": 222, "k": 500, "s": 500, "n": 556}
_BOLD = {**_REGULAR, "e": 556, "b": 611, "t": 333, "r": 389, "d": 611, "i": 278, "k": 556, "s": 556, "n": 611}


def _width(text: str, size: float, bold: bool) -> float:
    table = _BOLD if bold else _REGULAR
    return sum(table.get(ch, 556) for ch in text) * size / 1000


def _string(text: str) -> bytes:
    raw = " ".join(str(text).split()).encode("cp1252", errors="replace")
    return b"(" + raw.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)") + b")"


class Page:
    def __init__(self):
        self._ops: list[bytes] = []

    def text(self, x: float, y: float, text: str, size: float = 10, bold: bool = False) -> None:
        font = "F2" if bold else "F1"
        self._ops.append(f"BT /{font} {size} Tf {x:.2f} {y:.2f} Td ".encode("ascii") + _string(text) + b" Tj ET")

    def right(self, x: float, y: float, text: str, size: float = 10, bold: bool = False) -> None:
        """Text ending at x."""
        self.text(x - _width(text, size, bold), y, text, size, bold)

    def line(self, x1: float, y1: float, x2: float, y2: float) -> None:
        self._ops.append(f"0.5 w {x1:.2f} {y1:.2f} m {x2:.2f} {y2:.2f} l S".encode("ascii"))

    def render(self, title: str) -> bytes:
        content = b"\n".join(self._ops)
        font = "<< /Type /Font /Subtype /Type1 /BaseFont /{} /Encoding /WinAnsiEncoding >>"
        objects = [
            b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {A4[0]} {A4[1]}] /Contents 4 0 R "
            "/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>".encode("ascii"),
            f"<< /Length {len(content)} >>\nstream\n".encode("ascii") + content + b"\nendstream",
            font.format("Helvetica").encode("ascii"),
            font.format("Helvetica-Bold").encode("ascii"),
            b"<< /Title " + _string(title) + b" /Producer (Booqy Console) >>",
        ]
        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = []
        for number, body in enumerate(objects, 1):
            offsets.append(len(out))
            out += f"{number} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
        start = len(out)
        out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii")
        out += b"".join(f"{offset:010d} 00000 n \n".encode("ascii") for offset in offsets)
        out += (f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R /Info {len(objects)} 0 R >>\n"
                f"startxref\n{start}\n%%EOF\n").encode("ascii")
        return bytes(out)
