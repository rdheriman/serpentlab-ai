"""Static float32, batch-one inference for SerpentLab policies."""

from importlib import import_module
from pathlib import Path
from typing import Protocol

import numpy as np
from numpy.typing import NDArray

type Observation = NDArray[np.float32]


class _Node(Protocol):
    name: str
    shape: list[int]
    type: str


class _Session(Protocol):
    def get_inputs(self) -> list[_Node]: ...
    def get_outputs(self) -> list[_Node]: ...
    def run(
        self, outputs: None, feeds: dict[str, Observation]
    ) -> list[Observation]: ...


def action(q_values: Observation) -> int:
    if q_values.shape != (3,) or not np.isfinite(q_values).all():
        raise ValueError("Expected three finite Q values")
    return int(np.argmax(q_values))


class Policy:
    def __init__(
        self, path: Path | bytes, *, inspect: bool = False, width: int = 57
    ) -> None:
        if width not in (57, 72) or (inspect and width != 57):
            raise ValueError("Unknown encoder")
        self.width = width
        ort = import_module("onnxruntime")
        ort.disable_telemetry_events()
        options = ort.SessionOptions()
        options.intra_op_num_threads = options.inter_op_num_threads = 1
        self.session: _Session = ort.InferenceSession(
            path if isinstance(path, bytes) else path.read_bytes(),
            options,
            providers=["CPUExecutionProvider"],
        )
        inputs, outputs = self.session.get_inputs(), self.session.get_outputs()
        self.widths = [3, 128, 128] if inspect else [3]
        if (
            [n.name for n in inputs] != ["obs"]
            or inputs[0].shape != [1, width]
            or [n.shape for n in outputs] != [[1, w] for w in self.widths]
            or any(n.type != "tensor(float)" for n in inputs + outputs)
        ):
            raise ValueError("Invalid ONNX input/output contract")

    def predict(self, observation: Observation) -> list[Observation]:
        if (
            observation.dtype != np.float32
            or observation.shape != (self.width,)
            or not np.isfinite(observation).all()
        ):
            raise ValueError(
                f"Expected a finite float32 observation of size {self.width}"
            )
        values = self.session.run(None, {"obs": observation[None, :]})
        for x, w in zip(values, self.widths, strict=True):
            if x.dtype != np.float32 or x.shape != (1, w) or not np.isfinite(x).all():
                raise ValueError("Invalid model output")
        return [x[0] for x in values]
