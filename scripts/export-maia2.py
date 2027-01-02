"""
Turns the official Maia-2 checkpoint (CSSLab/maia2, MIT) into the file that Ruru Chess reads: `maia2_rapid.onnx`.
Only the move and result answers are kept. The weights are stored as 16-bit numbers (half the size) and turned back into
32-bit ones when the file is opened: the probabilities stay within 0.001 of the official code.

usage (Python with torch, onnx, numpy, chess, einops, pyyaml):
  git clone https://github.com/CSSLab/maia2
  python scripts/export-maia2.py <maia2 clone> <rapid_model.pt> <maia2_rapid.onnx>
The checkpoint is the one that maia2/model.py downloads (Google Drive); its published SHA-256 is checked here.
"""
import hashlib
import sys
import types

import numpy as np
import onnx
import torch
from onnx import TensorProto, helper, numpy_helper

SHA256 = '65aae8465eed5e65df66a24ea7370715579f9e5435098d06fe18bdb1e267e997'

# imported by the official files, needed only for training
for name in ('pyzstd', 'pandas', 'tqdm', 'tqdm.contrib', 'tqdm.contrib.concurrent'):
    sys.modules.setdefault(name, types.ModuleType(name))
sys.modules['tqdm.contrib.concurrent'].process_map = None

clone, checkpoint, out = sys.argv[1:4]
package = types.ModuleType('maia2')
package.__path__ = [f'{clone}/maia2']
sys.modules['maia2'] = package
from maia2.main import MAIA2Model  # noqa: E402
from maia2.utils import create_elo_dict, get_all_possible_moves, parse_args  # noqa: E402

with open(checkpoint, 'rb') as f:
    if hashlib.sha256(f.read()).hexdigest() != SHA256:
        sys.exit('This is not the official rapid checkpoint (SHA-256)')

net = MAIA2Model(len(get_all_possible_moves()), create_elo_dict(), parse_args(f'{clone}/maia2/configs/maia2-training.yaml'))
state = torch.load(checkpoint, map_location='cpu', weights_only=True)['model_state_dict']
net.load_state_dict({k.removeprefix('module.'): v for k, v in state.items()})
net.eval()


class Play(torch.nn.Module):
    """move logits, and the expected result (0 to 1, side to move) as in maia2/inference.py"""

    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, board, elo_self, elo_oppo):
        policy, _, value = self.net(board, elo_self, elo_oppo)
        return policy, (value / 2 + 0.5).clamp(0, 1)


example = (torch.zeros(2, 18, 8, 8), torch.tensor([3, 4]), torch.tensor([3, 4]))
names = ['board', 'elo_self', 'elo_oppo', 'policy', 'value']
torch.onnx.export(Play(net), example, out, input_names=names[:3], output_names=names[3:], opset_version=17, dynamo=False, dynamic_axes={n: {0: 'n'} for n in names})

model = onnx.load(out)
graph = model.graph
casts = []
for t in list(graph.initializer):
    values = numpy_helper.to_array(t)
    if t.data_type != TensorProto.FLOAT or values.size < 64:
        continue
    half = values.astype(np.float16)
    if not np.isfinite(half).all():
        sys.exit(f'{t.name} does not fit in 16 bits')
    graph.initializer.remove(t)
    graph.initializer.append(numpy_helper.from_array(half, f'{t.name}_half'))
    casts.append(helper.make_node('Cast', [f'{t.name}_half'], [t.name], to=TensorProto.FLOAT))
for i, node in enumerate(casts):
    graph.node.insert(i, node)
onnx.checker.check_model(model)
onnx.save(model, out)
print(out, hashlib.sha256(open(out, 'rb').read()).hexdigest())
