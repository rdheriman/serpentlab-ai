"""Build the static three-affine-layer graph directly from online parameters."""

from pathlib import Path
from typing import Protocol

import onnx
import torch
from onnx import TensorProto, helper, numpy_helper
from torch import nn

from serpentlab.training.observation import Observation


class _Checker(Protocol):
    def check_model(self, model: onnx.ModelProto, *, full_check: bool) -> None: ...


class Online:
    def __init__(self) -> None:
        self.q_net = nn.Sequential(
            nn.Linear(57, 128),
            nn.ReLU(),
            nn.Linear(128, 128),
            nn.ReLU(),
            nn.Linear(128, 3),
        )

    @classmethod
    def load(cls, path: Path) -> "Online":
        model = cls()
        weights: dict[str, torch.Tensor] = torch.load(
            path, weights_only=True, map_location="cpu"
        )
        if any(
            t.dtype != torch.float32 or not torch.isfinite(t).all()
            for t in weights.values()
        ):
            raise ValueError("Expected finite float32 weights")
        if not all(k.startswith("q_net.") for k in weights):
            raise ValueError("Expected online network weights")
        model.q_net.load_state_dict(
            {k.removeprefix("q_net."): v for k, v in weights.items()}, strict=True
        )
        model.q_net.eval()
        return model

    def outputs(
        self, observation: Observation
    ) -> tuple[Observation, Observation, Observation]:
        with torch.inference_mode():
            x = torch.as_tensor(observation[None, :])
            first = self.q_net[1](self.q_net[0](x))
            second = self.q_net[3](self.q_net[2](first))
            q = self.q_net[4](second)
            return q[0].numpy(), first[0].numpy(), second[0].numpy()


def graph(model: Online, *, inspect: bool, checker: _Checker = onnx.checker) -> bytes:
    nodes: list[onnx.NodeProto] = []
    weights: list[onnx.TensorProto] = []
    source = "obs"
    state = model.q_net.state_dict()
    for i in (0, 2, 4):
        inputs = [source]
        for key in ("weight", "bias"):
            name = f"q_net.{i}.{key}"
            weights.append(numpy_helper.from_array(state[f"{i}.{key}"].numpy(), name))
            inputs.append(name)
        output = "q_values" if i == 4 else f"linear_{i}"
        nodes.append(helper.make_node("Gemm", inputs, [output], transB=1))
        if i != 4:
            source = f"relu_{1 + i // 2}"
            nodes.append(helper.make_node("Relu", [output], [source]))

    def tensor(name: str, width: int) -> onnx.ValueInfoProto:
        return helper.make_tensor_value_info(name, TensorProto.FLOAT, [1, width])

    outputs = [tensor("q_values", 3)]
    if inspect:
        outputs.extend([tensor("relu_1", 128), tensor("relu_2", 128)])
    net = helper.make_graph(nodes, "SerpentLab", [tensor("obs", 57)], outputs, weights)
    result = helper.make_model(
        net,
        producer_name="serpentlab",
        ir_version=8,
        opset_imports=[helper.make_opsetid("", 17)],
    )
    checker.check_model(result, full_check=True)
    return result.SerializeToString()
