# aimdraw.py - picture | saved view | road-map aim, for every overlay/*.aim.json
import json, glob, os
from PIL import Image
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'overlay.py')).read().split('rows = []')[0])
for f in sorted(glob.glob(OUT + '/*.aim.json')):
    a = json.load(open(f)); r = json.load(open(f.replace('.aim.json', '.json')))
    img = Image.open(os.path.join(SB, r['file'])).convert('RGB').resize((r['W'], r['H']))
    ps = [panel(img, [], (0, 0, 0), r['name'][:36] + ' ' + r['slot']),
          panel(img, r['saved']['lines'], (0, 255, 0), 'saved %s brg %d fit %.2f' % ('hand' if r['manual'] else 'auto', a['saved']['brg'], a['saved']['fit']))]
    if 'osm' in a: ps.append(panel(img, a['osm']['lines'], (255, 160, 0), 'map aim brg %d fit %.2f fov %d' % (a['osm']['brg'], a['osm']['fit'], a['osm']['fov'])))
    row = Image.new('RGB', (r['W'] * len(ps), r['H'])); [row.paste(p, (r['W'] * i, 0)) for i, p in enumerate(ps)]
    row = row.resize((row.width * 2, row.height * 2)); row.save(f.replace('.aim.json', '.aim.png')); print(f.replace('.aim.json', '.aim.png'))
