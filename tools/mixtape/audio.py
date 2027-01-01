"""Audio steps for the mixtape: find where the playing starts and stops, cut it, even out the loudness, and wrap it
in a spoken tune name. Needs ffmpeg, numpy, soundfile; the spoken names also need kokoro-onnx."""
import re, subprocess, unicodedata
import numpy as np

SR = 16000          # analysis rate
HOP = 0.1           # seconds per analysis step
LOUDNESS = -16      # LUFS, the usual level for listening on a phone


def run(*args, data=None):
    p = subprocess.run([str(a) for a in args], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if p.returncode:
        raise RuntimeError(p.stderr.decode(errors='replace')[-600:])
    return p


def mono(path):
    raw = run('ffmpeg', '-nostdin', '-v', 'error', '-i', path, '-map', '0:a:0', '-ac', 1, '-ar', SR, '-f', 'f32le', '-').stdout
    return np.frombuffer(raw, np.float32)


def steps(x):
    """Per 0.1 s: level (dB) and how much of the sound sits in a few steady pitches (a fiddle: high; talking, noise: low)."""
    n, hop = 1600, int(SR * HOP)
    count = max(0, (len(x) - n) // hop + 1)
    win = np.hanning(n)
    level, tone, low = np.zeros(count), np.zeros(count), np.zeros(count)
    f = np.fft.rfftfreq(n, 1 / SR)
    fid, bass, wide = (f > 185), (f > 80) & (f < 180), f > 80
    for i in range(count):
        s = x[i * hop:i * hop + n]
        p = np.abs(np.fft.rfft(s * win)) ** 2
        total = p[wide].sum() + 1e-12
        level[i] = 10 * np.log10(np.mean(s ** 2) + 1e-10)
        tone[i] = np.sort(p[fid])[-16:].sum() / total
        low[i] = p[bass].sum() / total      # below a fiddle's open G: voices, thumps, hum
    return level, tone, low


def find_tune(x, gap=1.0):
    """(start, end) in seconds of the longest unbroken stretch of playing, or None if there isn't a clear one.
    A guess for a person to check, not a verdict: accompaniment, singing or talking over the tune can fool it."""
    level, tone, low = steps(x)
    if len(level) < 50:
        return None
    loud = np.percentile(level, 75)
    k = int(0.8 / HOP)                      # judge about a second at a time, so one odd step doesn't matter
    smooth = lambda a: np.convolve(np.pad(a, (k // 2, k - 1 - k // 2), 'edge'), np.ones(k) / k, 'valid')
    playing = (smooth((level > loud - 22).astype(float)) > .85) & (smooth(tone) > .72) & (smooth(low) < .08)
    runs, start, last = [], None, None
    for i, on in enumerate(playing):
        if not on:
            continue
        if start is None:
            start = i
        elif (i - last) * HOP > gap:
            runs.append((start, last)); start = i
        last = i
    if start is not None:
        runs.append((start, last))
    if not runs:
        return None
    a, b = max(runs, key=lambda r: r[1] - r[0])
    if (b - a) * HOP < 12:
        return None
    # Walk out to the first bow stroke and to the end of the last note's ring.
    good = lambda i: level[i] > loud - 25 and tone[i] > .6 and low[i] < .15
    while a > 0 and good(a - 1): a -= 1
    while a < b and not good(a): a += 1
    while b < len(level) - 1 and good(b + 1): b += 1
    while b > a and not good(b): b -= 1
    return round(max(0, a * HOP - .05), 2), round(min(len(x) / SR, b * HOP + .25), 2)


def cut(src, start, end, out):
    """Cuts start..end (end may be None), with tiny fades, to 48 kHz stereo at an even loudness."""
    length = float(run('ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src).stdout or 0)
    start = max(0, float(start or 0))
    end = min(length, float(end)) if end else length
    if end - start < 3:
        raise ValueError(f'nothing left after trimming ({start}-{end} of {length:.1f} s)')
    fades = f'afade=t=in:d=0.04,afade=t=out:st={end - start - .5:.3f}:d=0.5'
    pre = f'aresample=48000,aformat=channel_layouts=stereo,{fades}'
    probe = run('ffmpeg', '-nostdin', '-hide_banner', '-ss', start, '-t', end - start, '-i', src, '-map', '0:a:0', '-af',
                f'{pre},loudnorm=I={LOUDNESS}:TP=-1.5:print_format=json', '-f', 'null', '-').stderr.decode()
    m = dict(re.findall(r'"(\w+)"\s*:\s*"([^"]+)"', probe[probe.rindex('{'):]))
    # One steady volume change for the whole tune, so the playing keeps its own dynamics.
    # The limiter only catches the odd peak.
    gain = LOUDNESS - float(m['input_i'])
    run('ffmpeg', '-nostdin', '-v', 'error', '-y', '-ss', start, '-t', end - start, '-i', src, '-map', '0:a:0', '-af',
        f'{pre},volume={gain:.2f}dB,alimiter=limit=0.84:level=false', '-c:a', 'pcm_s16le', out)
    return end - start


# ---------------------------------------------------------------- spoken names

MODES = [(r'mix(olydian)?', 'mixolydian'), (r'dor(ian)?', 'dorian'), (r'(maj(or)?)', 'major'), (r'(min(or)?|m)', 'minor')]


def spoken_key(key):
    """'A mix' -> 'A mixolydian'; 'Em' -> 'E minor'; 'D (also G)' -> 'D major'. Empty when the key isn't known or is a guess ("G?")."""
    key = re.sub(r'\(.*?\)', '', str(key or '')).replace('♯', '#').replace('♭', 'b')
    key = re.split(r'[;,/→]| in | then ', key)[0].strip()
    m = re.match(r'^([A-G])([#b]?)\s*(.*)$', key)
    if not m or '?' in key:
        return ''
    mode = 'major'
    for pat, name in MODES:
        if re.match(rf'^{pat}\b', m[3], re.I):
            mode = name; break
    return f"{m[1]}{ {'#': ' sharp', 'b': ' flat', '': ''}[m[2]] } {mode}"


def spoken_name(name):
    name = re.sub(r'\(.*?\)|\[.*?\]', '', str(name)).split(' / ')[0].replace('&', 'and')
    return re.sub(r'\s+', ' ', name).strip(' .,')


# The voice guesses these wrong. A key letter on its own is easy to mishear (E sounded like Z), so the key is always said
# inside "in the key of ...", with each letter spelled out.
SOUNDS = {'Québécois': 'kˌeɪbɛkwˈɑː', 'Métis': 'meɪtˈiː', 'strathspey': 'stɹaθspˈeɪ', 'schottische': 'ʃɒtˈiːʃ', 'jota': 'hˈəʊtə', 'habas': 'ˈɑːbas'}
LETTER = {'A': 'ˈeɪ', 'B': 'bˈiː', 'C': 'sˈiː', 'D': 'dˈiː', 'E': 'ˈiː', 'F': 'ˈɛf', 'G': 'dʒˈiː'}


class Voice:
    def __init__(self, model, voices, voice='bf_emma'):
        from kokoro_onnx import Kokoro
        self.k, self.voice = Kokoro(model, voices), voice

    def sounds(self, text, lang='en-gb'):
        return ' '.join(SOUNDS.get(w) or self.k.tokenizer.phonemize(w, lang).strip() for w in re.split(r'(' + '|'.join(SOUNDS) + r')', text) if w.strip())

    def facts(self, key, kind):
        """'A contra jig, in the key of E major.'"""
        out, k = '', spoken_key(key)
        if kind:
            out = self.sounds(f"{'An' if kind[0].lower() in 'aeiou' else 'A'} {kind}")
        if k:
            letter, rest = k.split(' ', 1)
            out += (', ɪn ðə' if out else 'ðə') + f' kˈiː ɒv {LETTER[letter]} {self.sounds(rest)}'
        return out and out + '.'

    def say(self, name, key, out, kind='', french=False, say_as=''):
        """Name, a breath, then what it is and its key. French titles get the French voice's pronunciation of the name only."""
        lang = 'fr-fr' if french else 'en-gb'
        parts = [(self.k.tokenizer.phonemize((say_as or spoken_name(name)) + '.', lang), lang)]
        if self.facts(key, kind):
            parts.append((self.facts(key, kind), 'en-gb'))
        sound = []
        for ph, lang in parts:
            x, sr = self.k.create(ph, voice='ff_siwis' if lang == 'fr-fr' else self.voice, speed=.92, lang=lang, is_phonemes=True)
            keep = np.flatnonzero(np.abs(x) > .01)
            x = x[max(0, keep[0] - sr // 50):keep[-1] + sr // 10] if len(keep) else x
            sound += [x, np.zeros(int(sr * .28))]
        import soundfile as sf
        sf.write(str(out) + '.raw.wav', np.concatenate(sound[:-1]), sr)
        run('ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', str(out) + '.raw.wav', '-af',
            f'aresample=48000,aformat=channel_layouts=stereo,loudnorm=I={LOUDNESS - 3}:TP=-3', '-ar', 48000, '-c:a', 'pcm_s16le', out)


def join(tune, out, tags, voice=None, cover=None):
    """Writes the finished file. With voice: name, short pause, tune, pause, name."""
    meta = [a for k, v in tags.items() if v for a in ('-metadata', f'{k}={v}')]
    enc = ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', *meta, out]
    if voice:
        run('ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', voice, '-i', tune, '-filter_complex',
            '[0:a]asplit[a][b];[a]apad=pad_dur=0.7[i];[1:a]apad=pad_dur=0.9[t];[i][t][b]concat=n=3:v=0:a=1[o]', '-map', '[o]', *enc)
    else:
        run('ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', tune, *enc)


def small(wav, out):
    """A spoken name on its own, small enough to keep in the site's database."""
    run('ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', wav, '-ac', 1, '-ar', 24000, '-c:a', 'aac', '-b:a', '48k', '-movflags', '+faststart', out)


def filename(pos, name, version=''):
    s = unicodedata.normalize('NFC', name)
    s = re.sub(r'[\\/:*?"<>|]', '-', s).strip(' .')
    return f'{pos:03d} {s}{version}.m4a'
