# overlay.py - draws overlay/*.json onto the saved pictures: one row per picture, panels = saved view, then priors
import json, glob, os, sys
from PIL import Image, ImageDraw
SB = os.path.join(os.path.dirname(__file__), '../../sandbox/data/calref')
OUT = os.path.join(os.path.dirname(__file__), 'overlay')
def panel(img, lines, col, label):
    im = img.copy().convert('RGB'); d = ImageDraw.Draw(im)
    for L in lines:
        d.line([tuple(p) for p in L['p']], fill=col if L['k'] == 'edge' else (255, 255, 255), width=2)
    d.rectangle([0, 0, im.width, 18], fill=(0, 0, 0)); d.text((4, 3), label, fill=(255, 255, 255))
    return im
rows = []
for f in sorted(glob.glob(OUT + '/*.json')):
    r = json.load(open(f)); img = Image.open(os.path.join(SB, r['file'])).convert('RGB').resize((r['W'], r['H']))
    ps = [panel(img, [], (0, 0, 0), r['name'] + ' - picture (' + r['slot'] + ')'),
          panel(img, r['saved']['lines'], (0, 255, 0), 'saved %s view  bearing %d' % ('hand' if r['manual'] else 'auto', r['saved']['brg']))]
    for i, q in enumerate(r['priors'][:2]): ps.append(panel(img, q['lines'], (255, 60, 60), 'road guess %d  bearing %d' % (i + 1, q['brg'])))
    row = Image.new('RGB', (r['W'] * len(ps), r['H'])); [row.paste(p, (r['W'] * i, 0)) for i, p in enumerate(ps)]
    row = row.resize((row.width // 2, row.height // 2)); row.save(f[:-5] + '.png'); rows.append(f[:-5] + '.png')
print('\n'.join(rows))
