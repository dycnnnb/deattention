"""Export the trained session-state baseline for the dependency-free Node service."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

import numpy as np


def export(source, target):
    with np.load(source, allow_pickle=False) as artifact:
        mean, scale, weight = [artifact[name].reshape(-1) for name in ("mean", "scale", "weight")]
        intercept, = artifact["intercept"]
        if any(v.shape != (40,) or not np.isfinite(v).all() for v in (mean, scale, weight)):
            raise ValueError("Unexpected session-state features")
        if not np.all(scale > 0) or not np.isfinite(intercept):
            raise ValueError("Invalid session-state parameters")
        model = dict(mean=mean.tolist(), scale=scale.tolist(), weight=weight.tolist(),
                     intercept=float(intercept), sha256=sha256(source.read_bytes()).hexdigest())
        target.write_text("export default " + json.dumps(model, separators=(",", ":")) + ";\n", encoding="ascii")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    args = parser.parse_args()
    export(args.source, args.target)
