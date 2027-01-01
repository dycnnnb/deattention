"""Export numeric HistGBDT and optional MLP weights from a trusted project release."""
import io, json, pickle, sys, zipfile
from pathlib import Path
import numpy as np

class HistGBDT:
    pass

class Reader(pickle.Unpickler):
    def find_class(self, module, name):
        if module == 'numpy.core.multiarray':  # NumPy 1.x pickle spelling
            module = 'numpy._core.multiarray'
        return {('run_experiment','HistGBDT'): HistGBDT,
                ('numpy','ndarray'): np.ndarray, ('numpy','dtype'): np.dtype,
                ('numpy._core.multiarray','_reconstruct'): np.core.multiarray._reconstruct,
                ('numpy._core.multiarray','scalar'): np.core.multiarray.scalar}[module,name]

source = Path(sys.argv[1])
network = {}
dim = 51
if source.is_dir():
    names = json.loads((source / 'features.json').read_text(encoding='utf8'))
    if 'deploy44' in names:
        version, dim, features = 'v42', 44, names['deploy44']
        assert features == [k for k in names['base51'] if k not in names['removed_missing7']]
    else:
        version, features = 'v41', names['base51_netgap_cat2']
    assert len(set(features)) == dim
    with (source / f'gbdt_{version}_{dim}_histgbdt.pkl').open('rb') as f:
        model = Reader(f).load()
    with np.load(source / f'mlp_{version}_{dim}_weights.npz', allow_pickle=False) as z:
        meta = dict(features=features, mu=z['mu'])
        network = {key:z[key] for key in ('sd','W1','W2','W3','b1','b2','b3')}
        assert np.all(z['sd'] > 0) and z['mu'].shape == z['sd'].shape == (dim,)
        for i, (a,b) in enumerate([(dim,64),(64,64),(64,1)], 1):
            assert z[f'W{i}'].shape == (a,b) and z[f'b{i}'].shape == (b,)
else:
    version = 'v3'
    with zipfile.ZipFile(source) as z:
        model = Reader(io.BytesIO(z.read('deattention-gbdt-v3/gbdt_histgbdt.pkl'))).load()
        meta = json.loads(z.read('deattention-gbdt-v3/features_and_meta.json'))
splits = {}
def visit(t):
    if t[0]=='leaf':
        return
    _,i,b,left,right=t
    assert t[0]=='node' and 0<=i<dim and 0<=b<len(model.edges[i])
    splits.setdefault(i,set()).add(b)
    visit(left)
    visit(right)
assert len(model.trees)==300 and len(model.edges)==len(meta['features'])==dim
for t in model.trees:
    visit(t)
for i in sorted(splits):
    print(i, len(model.edges[i]), min(splits[i]), max(splits[i]))
data = dict(features=meta['features'], mu=meta['mu'], edges=model.edges,
            trees=model.trees, base=model.base, lr=model.lr)
data.update(network)
Path(__file__).with_name(f'gbdt-{version}.json').write_text(json.dumps(data,default=lambda v:v.tolist(),
    separators=(',',':'),allow_nan=False),encoding='utf8')
