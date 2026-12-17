"""Build WebVTT captions for the site videos from the narration scripts.

Each chapter's script is split at [pause] into segments (one TTS clip each). The chapter's audio is
split into speech runs with ffmpeg silencedetect; the K-1 longest gaps become segment boundaries.
Each segment's text is then cut into short cues spread over its run by character count.
Usage: python apps/site/scripts/make-captions.py <video-root e.g. Rental_custom/.data/video> apps/site/public/video
   or, for a tour built from a TTS manifest (one sentence per clip, in order):
       python apps/site/scripts/make-captions.py --manifest <tts/ava/manifest.json> <out/meadow> <out-dir> <name>
"""
import sys, re, subprocess, pathlib, json

MANIFEST = sys.argv[1] == '--manifest'
if MANIFEST:
    ROOT = None; OUT = pathlib.Path(sys.argv[4])
else:
    ROOT = pathlib.Path(sys.argv[1]); OUT = pathlib.Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)

def parse(md):
    chs = {}
    cur = None
    for line in md.read_text(encoding='utf-8').splitlines():
        m = re.match(r'^## Chapter (\d+)', line)
        if m: cur = int(m.group(1)); chs[cur] = []; continue
        if cur is None or line.startswith('`') or line.strip() in ('', '---') or line.startswith('#'): continue
        chs[cur].append(line.strip())
    out = {}
    for k, lines in chs.items():
        text = re.sub(r'\*\*|__|`', '', ' '.join(lines))
        out[k] = [s.strip() for s in text.split('[pause]') if s.strip()]
    return out

def dur(f):
    return float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(f)], capture_output=True, text=True).stdout)

def runs(f):
    err = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', str(f), '-af', 'silencedetect=noise=-38dB:d=0.35', '-f', 'null', '-'], capture_output=True, text=True).stderr
    st = [float(x) for x in re.findall(r'silence_start: ([\d.]+)', err)]
    en = [float(x) for x in re.findall(r'silence_end: ([\d.]+)', err)]
    d = dur(f)
    sil = list(zip(st, en + [d] * (len(st) - len(en))))
    sp, t = [], 0.0
    for a, b in sil:
        if a - t > 0.05: sp.append([t, a])
        t = b
    if d - t > 0.05: sp.append([t, d])
    return sp

def merge(sp, k):
    if len(sp) < k: return None
    gaps = sorted(range(len(sp) - 1), key=lambda i: sp[i + 1][0] - sp[i][1], reverse=True)[:k - 1]
    cuts = sorted(gaps); res, s = [], 0
    for c in cuts + [len(sp) - 1]:
        res.append([sp[s][0], sp[c][1]]); s = c + 1
    return res

def chunks(text, n=84):
    words, out, cur = text.split(), [], ''
    for w in words:
        if cur and len(cur) + 1 + len(w) > n: out.append(cur); cur = w
        else: cur = f'{cur} {w}'.strip()
        if cur.endswith(('.', '?', '!')) and len(cur) > n * .5: out.append(cur); cur = ''
    if cur: out.append(cur)
    return out

def ts(t):
    h, r = divmod(t, 3600); m, s = divmod(r, 60)
    return f'{int(h):02d}:{int(m):02d}:{s:06.3f}'

def from_manifest(path):
    m = json.loads(pathlib.Path(path).read_text(encoding='utf-8'))
    return {int(k[2:]): [x['text'] for x in v] for k, v in m.items()}

def build(script, chdir, name):
    segs = from_manifest(script) if MANIFEST else parse(script)
    files = sorted(chdir.glob('ch*.mp4'))
    cues, off, report = [], 0.0, []
    for f in files:
        k = int(f.stem[2:]); texts = segs.get(k, [])
        sp = runs(f); m = merge(sp, len(texts)) if texts else []
        if texts and m is None:
            report.append(f'{f.name}: {len(sp)} runs < {len(texts)} segments, spread evenly'); a, b = sp[0][0], sp[-1][1]
            step = (b - a) / len(texts); m = [[a + i * step, a + (i + 1) * step] for i in range(len(texts))]
        for (a, b), text in zip(m, texts):
            parts = chunks(text); total = sum(len(p) for p in parts)
            t = a
            for p in parts:
                e = t + (b - a) * len(p) / total
                cues.append((off + t, off + max(e, t + 1.0), p)); t = e
        off += dur(f)
    vtt = ['WEBVTT', '']
    for i, (a, b, p) in enumerate(cues, 1):
        vtt += [str(i), f'{ts(a)} --> {ts(b)}', p, '']
    (OUT / f'{name}.vtt').write_text('\n'.join(vtt), encoding='utf-8')
    txt = '\n\n'.join(f'Chapter {k}\n' + ' '.join(v) for k, v in sorted(segs.items()))
    print(name, len(cues), 'cues', round(off, 1), 's', *report, sep=' | ')
    return txt

if MANIFEST:
    build(sys.argv[2], pathlib.Path(sys.argv[3]), sys.argv[5])
else:
    for look in ('aurora', 'sunrise', 'lagoon'):
        build(ROOT / 'narration-script.md', ROOT / 'out' / look, f'tour-{look}')
    build(ROOT / 'training-script.md', ROOT / 'training' / 'out' / 'aurora', 'training')
