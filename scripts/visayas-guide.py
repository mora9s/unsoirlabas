"""Build the offline Visayas selection from a Geofabrik Philippines PBF.
uv run --with osmium==4.4.0 scripts/visayas-guide.py path/to/philippines-YYMMDD.osm.pbf
The resulting extract is © OpenStreetMap contributors, ODbL 1.0.
"""
import json
from pathlib import Path
import sys
import osmium as osm

source = Path(sys.argv[1])
reader = osm.FileProcessor(source)
stamp = reader.header.get('osmosis_replication_timestamp')
if not stamp:
    raise ValueError('Missing source timestamp')
records = []
# Padded coverage around the family itinerary, including Cebu City and Panglao.
# Exact radius, category caps and sort order are applied on-device.
region = [8.9, 123.1, 10.55, 124.55]

def add(kind, identifier, name, category, lat, lon):
    if region[0] <= lat <= region[2] and region[1] <= lon <= region[3]:
        records.append([kind, identifier, round(lat, 6), round(lon, 6), category, name])

poi = osm.filter.TagFilter(('amenity', 'restaurant'), ('tourism', 'attraction'), ('tourism', 'viewpoint'))
ways = []
refs = set()
for obj in reader.with_filter(poi):
    name = obj.tags.get('name', '').strip()
    if not name or len(name) > 160 or obj.deleted:
        continue
    cat = 'restaurant' if obj.tags.get('amenity') == 'restaurant' else 'activity'
    if obj.is_node() and obj.location.valid():
        add('node', obj.id, name, cat, obj.location.lat, obj.location.lon)
    elif obj.is_way() and len(obj.nodes):
        ids = [node.ref for node in obj.nodes]
        ways.append((obj.id, name, cat, ids))
        refs.update(ids)

nodes = {n.id: (n.location.lat, n.location.lon) for n in osm.FileProcessor(source, osm.osm.NODE).with_filter(osm.filter.IdFilter(refs)) if n.location.valid()}
for identifier, name, category, ids in ways:
    if any(key not in nodes for key in ids):
        continue
    latitudes, longitudes = zip(*(nodes[key] for key in ids))
    add('way', identifier, name, category, (min(latitudes) + max(latitudes))/2, (min(longitudes) + max(longitudes))/2)

if not records or len({tuple(row[:2]) for row in records}) != len(records):
    raise ValueError('Empty or duplicate selection')
guide = {'attribution': '© OpenStreetMap contributors · https://www.openstreetmap.org/copyright',
         'license': 'https://opendatacommons.org/licenses/odbl/1-0/',
         'source': 'https://download.geofabrik.de/asia/philippines/' + source.name,
         'timestamp': stamp, 'bounds': region, 'places': records}
output = Path(__file__).resolve().parents[1] / 'public/assets/visayas/places.json'
output.write_text(json.dumps(guide, ensure_ascii=False, separators=(',', ':')) + '\n')
print(stamp, len(records), 'places,', output.stat().st_size, 'bytes')
