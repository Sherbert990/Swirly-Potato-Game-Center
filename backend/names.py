"""Which usernames are fine to show to other players.

The word lists are ROT13 so they aren't readable at a glance; decode with codecs.
STEMS are refused anywhere in a name, WORDS only as a word of their own (so "Dickens",
"Grape" and "Cassie" are fine)."""
import codecs
import re
import unicodedata
from functools import lru_cache

STEMS = codecs.decode(
    "shpx fuvg ovgpu phag avttre avttn snttbg juber fyhg cbea cravf intvan qvyqb encvfg uvgyre anmv "
    "chffl nffubyr jnaxre ergneq oybjwbo wrexbss xvyylbhefrys", "rot13").split()
WORDS = set(codecs.decode(
    "nff nefr qvpx pbpx frk frkl phz gvg gvgf encr snt nany obbo obbof xlf xxx ubzb gjng fcvp puvax xvxr", "rot13").split())
RESERVED = {"admin", "administrator", "mod", "moderator", "support", "staff", "official", "system", "guest",
            "player", "stickmenhub", "thestickmenhub"}

LEET = str.maketrans("013457@$!|", "oieastasii")
# Each letter may be repeated ("fuuun"); a doubled letter in the stem must stay doubled.
_STEMS = re.compile("|".join(re.sub(r"(.)", r"\1+", s) for s in STEMS))


def _letters(s: str) -> str:
    return re.sub(r"[^a-z]", "", s.lower().translate(LEET))


@lru_cache(maxsize=4096)
def problem(name: str) -> str | None:
    """Why a name can't be used, in words for the player, or None."""
    if any(unicodedata.category(c) in ("Cc", "Cf", "Co", "Cn") and c != "\u200d" for c in name) or re.search(r"[<>]", name):
        return "Username can't use those characters"
    # Accents and look-alike forms (fullwidth, circled...) count as the plain letter.
    flat = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    if _STEMS.search(_letters(flat)):
        return "Pick a different username"
    parts = [p for p in re.split(r"[^A-Za-z0-9@$!|]+|(?<=[a-z])(?=[A-Z])", flat) if p]
    words = {w for p in parts if re.search("[A-Za-z]", p) for w in (_letters(p), re.sub("[^a-z]", "", p.lower()))}
    if parts and all(len(p) == 1 for p in parts):
        words.add(_letters(flat))                      # "a b c" spelled out
    if words & WORDS:
        return "Pick a different username"
    if _letters(flat) in RESERVED:
        return "That username is taken"
    return None
