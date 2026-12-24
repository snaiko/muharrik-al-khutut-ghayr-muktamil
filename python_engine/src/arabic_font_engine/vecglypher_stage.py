"""Configure LLaMA-Factory training for the exported Arabic vector dataset."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def write_training_config(
    dataset_dir: Path,
    base_model: str,
    template: str,
    model_output: Path,
    config_path: Path,
    *,
    finetuning_type: str = "lora",
    max_steps: int = 100,
    cutoff_len: int = 4096,
    bf16: bool = False,
) -> Path:
    dataset_dir = dataset_dir.expanduser().resolve()
    config_path = config_path.expanduser().resolve()
    if not (dataset_dir / "dataset_info.json").is_file():
        raise ValueError("The dataset directory must contain dataset_info.json.")
    if not base_model.strip() or not template.strip():
        raise ValueError("A base model and its matching chat template are required.")
    if finetuning_type not in {"lora", "full"} or max_steps < 1 or cutoff_len < 1:
        raise ValueError("Invalid training settings.")
    config = {
        "model_name_or_path": base_model,
        "stage": "sft",
        "do_train": True,
        "do_eval": True,
        "finetuning_type": finetuning_type,
        "dataset": "train",
        "eval_dataset": "validation",
        "dataset_dir": str(dataset_dir),
        "template": template,
        "cutoff_len": cutoff_len,
        "output_dir": str(model_output.expanduser().resolve()),
        "overwrite_output_dir": False,
        "report_to": "none",
        "logging_steps": 10,
        "save_strategy": "steps",
        "save_steps": min(50, max_steps),
        "eval_strategy": "steps",
        "eval_steps": min(50, max_steps),
        "per_device_train_batch_size": 1,
        "per_device_eval_batch_size": 1,
        "gradient_accumulation_steps": 4,
        "learning_rate": 1e-5,
        "max_steps": max_steps,
        "bf16": bf16,
        "seed": 2026,
    }
    config_path.parent.mkdir(parents=True, exist_ok=True)
    # JSON is valid YAML and avoids an additional YAML dependency.
    with config_path.open("x", encoding="utf-8") as destination:
        json.dump(config, destination, ensure_ascii=False, indent=2)
        destination.write("\n")
    return config_path


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="arabic-vecglypher-config")
    parser.add_argument("--dataset-dir", type=Path, required=True)
    parser.add_argument("--base-model", required=True)
    parser.add_argument("--template", required=True)
    parser.add_argument("--model-output", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--finetuning-type", choices=("lora", "full"), default="lora")
    parser.add_argument("--max-steps", type=int, default=100)
    parser.add_argument("--cutoff-len", type=int, default=4096)
    parser.add_argument("--bf16", action="store_true")
    args = parser.parse_args(argv)
    path = write_training_config(
        args.dataset_dir,
        args.base_model,
        args.template,
        args.model_output,
        args.config,
        finetuning_type=args.finetuning_type,
        max_steps=args.max_steps,
        cutoff_len=args.cutoff_len,
        bf16=args.bf16,
    )
    print(path)


if __name__ == "__main__":
    main()
