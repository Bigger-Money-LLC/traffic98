# Conditions tag for every training frame, so a model / bench can be split or balanced by them instead of mixing a
# dark rainy grab in with noon ones unknowingly.
#   light   day | dusk | night        from the sun's height at the camera (NOAA approximation, ~0.5 deg) - not the clock
#   precip  none | rain | snow        Open-Meteo hourly at the camera (rounded to 0.1 deg; keyless), at grab time
#   wet     bool                      precip now or in the 2 h before (wet road = glare/reflections even after it stops)
#   lum     mean picture brightness 0-255 below the banner (measured, so a lit interchange at night isn't 'dark')
#   sharp   detail score below the banner (variance of the Laplacian at 320x240). Drops on the lens / fog smear it:
#           rainy-lens frames score far below the same camera's dry frames - compare per camera, not to a fixed number
# cond_tag(lat, lon, t_unix, img_bgr=None) -> dict.  Backfill old runs: python cond.py  (rewrites runs/*.jsonl in place)
import json, math, os, time, urllib.request, datetime as dt

def sun_alt(lat, lon, t):
    d = dt.datetime.fromtimestamp(t, dt.timezone.utc); doy = d.timetuple().tm_yday
    hr = d.hour + d.minute / 60 + d.second / 3600
    g = 2 * math.pi / 365 * (doy - 1 + (hr - 12) / 24)
    decl = (0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g)
            + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g))
    eq = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g) - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    ha = math.radians((hr * 60 + eq + 4 * lon) / 4 - 180)
    la = math.radians(lat)
    return math.degrees(math.asin(math.sin(la) * math.sin(decl) + math.cos(la) * math.cos(decl) * math.cos(ha)))

def light_of(alt): return 'day' if alt > 6 else 'dusk' if alt > -6 else 'night'

_WX = {}
def _hourly(lat, lon, t):
    k = (round(lat, 1), round(lon, 1), int(t // 86400))
    if k not in _WX:
        day = dt.datetime.fromtimestamp(t, dt.timezone.utc).date()
        past = max(0, (dt.datetime.now(dt.timezone.utc).date() - day).days) + 1
        u = (f'https://api.open-meteo.com/v1/forecast?latitude={k[0]}&longitude={k[1]}&hourly=precipitation,snowfall,weather_code'
             f'&past_days={min(past, 92)}&forecast_days=1&timezone=UTC')
        try: h = json.load(urllib.request.urlopen(u, timeout=20))['hourly']
        except Exception: h = None
        _WX[k] = h and {tt: (p, s, w) for tt, p, s, w in zip(h['time'], h['precipitation'], h['snowfall'], h['weather_code'])}
    return _WX[k]

def precip_at(lat, lon, t):
    H = _hourly(lat, lon, t)
    if not H: return None, None
    def at(tt):
        v = H.get(dt.datetime.fromtimestamp(tt, dt.timezone.utc).strftime('%Y-%m-%dT%H:00'))
        if not v: return None
        p, s, w = v
        if (s or 0) > 0 or w in (71, 73, 75, 77, 85, 86): return 'snow'
        if (p or 0) >= 0.1 or w in (51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99): return 'rain'
        return 'none'
    now = at(t); prev = [at(t - 3600), at(t - 7200)]
    return now, (now not in (None, 'none')) or any(x not in (None, 'none') for x in prev)

def lum_of(bgr, top=None):
    if bgr is None: return None
    H = bgr.shape[0]; top = round(H * 0.1) if top is None else top
    g = bgr[top:].astype('float32'); return round(float((0.11 * g[..., 0] + 0.59 * g[..., 1] + 0.3 * g[..., 2]).mean()), 1)

def sharp_of(bgr, top=None):
    if bgr is None: return None
    import cv2
    g = cv2.cvtColor(cv2.resize(bgr, (320, 240), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    t = round(240 * 0.1) if top is None else round(top * 240 / bgr.shape[0])
    return round(float(cv2.Laplacian(g[t:], cv2.CV_32F).var()), 1)

def cond_tag(lat, lon, t, img=None, top=None):
    alt = sun_alt(lat, lon, t); p, wet = precip_at(lat, lon, t)
    return {'light': light_of(alt), 'sun_alt': round(alt, 1), 'precip': p, 'wet': wet, 'lum': lum_of(img, top), 'sharp': sharp_of(img, top), 't': int(t)}

if __name__ == '__main__':   # backfill: tag every frame of every saved run (run name MMDD_HHMM = local time it started)
    import glob, cv2
    B = os.path.dirname(os.path.abspath(__file__))
    for f in sorted(glob.glob(os.path.join(B, 'runs', '*.jsonl'))):
        run = os.path.basename(f)[:-6]; R = [json.loads(l) for l in open(f, encoding='utf-8')]
        t0 = time.mktime(time.strptime(f'{time.localtime().tm_year} {run}', '%Y %m%d_%H%M'))
        for r in R:
            lat, lon = r['label']['lat'], r['label']['lon']
            for fr in r['frames']:
                p = os.path.join(B, fr['path']); im = cv2.imread(p) if os.path.exists(p) else None
                fr['cond'] = cond_tag(lat, lon, (fr.get('cond') or {}).get('t') or t0 + 60 + fr['t'], im)
        with open(f, 'w', encoding='utf-8') as fh:
            for r in R: fh.write(json.dumps(r) + '\n')
        from collections import Counter
        print(run, dict(Counter((fr['cond']['light'], fr['cond']['precip']) for r in R for fr in r['frames'])), flush=True)
