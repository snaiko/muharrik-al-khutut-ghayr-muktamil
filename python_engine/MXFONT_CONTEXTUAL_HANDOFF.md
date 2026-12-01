# MX-Font Arabic Contextual Experiment Handoff

Updated: 2026-12-01

## Purpose

This note records the local Arabic MX-Font contextual experiment so another
engineer or AI assistant can continue from evidence rather than repeat training
or assume that a promising aggregate score means the glyphs look correct.

## Repository and local data

- Repository: `snaiko/muharrik-al-khutut-ghayr-muktamil`
- Experiment code: `python_engine/src/arabic_font_engine/`
- Research handoff data: `python_engine/.mxfont-data/research-handoff/payload/`
- Prepared MX-Font episodes: `python_engine/.mxfont-data/research-handoff/mxfont-episodes/`
- The `.mxfont-data` tree is gitignored and must remain local. Do not add source
  font files, research payloads, generated image crops, or model weights to Git.

## What this experiment actually runs

`mxfont_contextual_adapter.py` validates image hashes, font-rights records,
family-separated splits, and episode provenance. Its `_context_key` matches
the complete shaping record, including logical text/codepoints, source text,
cluster offsets, direction, script, language, and OpenType features. It pairs
each target with same-context content glyph images from other families within
the same split.

`mxfont_contextual_training.py` then trains the MX-Font **generator only**:

- four same-target-font style images;
- one matched-context content image from another family (the training split
  randomly chooses among available references; evaluation uses the first);
- a contextual raster target;
- no `target_ids`, `trg_cids`, Unicode adapter, or explicit Arabic metadata
  conditioning;
- no upstream `FactTrainer`, discriminator, auxiliary classifier, or full
  native MX-Font training contract.

This produces generator weights and glyph raster images, not a TTF/OTF font.
Shaping, vectorization, OpenType GSUB/GPOS, and HarfBuzz QA remain separate work.
The experimental Unicode bridge on another branch was not part of this run and
its identity initialization is not evidence that the present trainer used it.

## Audit findings

- Audited 1,674 prepared episodes and 4,119 content descriptors against the
  source handoff. There were zero shaping-context or image-descriptor mismatches.
- The target and content assets are decoded as grayscale, resized to 128x128
  with Lanczos, and normalized to `[-1, 1]`; all model outputs are 128x128.
- This confirms metadata/provenance and consistent preprocessing, not an
  independent re-render of every source image from its font. Image-to-label
  visual verification remains a useful follow-up.
- A previous estimate of raw-content IoU used model training mode. Discard that
  value. The corrected comparison below uses the same 276 test episodes,
  preprocessing, `eval()` mode, and ink threshold (`normalized intensity < 0`)
  for content, source, and selected outputs.

## Baseline: 100-step contextual run

Existing run:
`python_engine/.mxfont-data/research-handoff/contextual-pilot-100step/`

It started from the 5-step contextual pilot, ran 100 generator optimizer steps,
and selected by whole-image `mean_l1 - 0.25 * mean_iou`. Test was not used for
checkpoint selection.

Corrected same-example test metrics:

| Input/model | L1 | Edge L1 | Ink IoU | Ink Dice | Foreground L1 | Background L1 |
|---|---:|---:|---:|---:|---:|---:|
| Raw content image | 0.23796 | 0.09623 | 0.44656 | 0.59783 | 0.67481 | 0.14476 |
| Source checkpoint | 0.25471 | 0.11222 | 0.34810 | 0.49051 | 1.03403 | 0.13165 |
| Selected 100-step checkpoint | 0.23243 | 0.10404 | 0.37386 | 0.51979 | 1.03416 | 0.10048 |

Interpretation: whole-image L1 improved mainly as background error fell;
foreground L1 did not improve, and raw content ink IoU was higher than either
generated output. Aggregate validation gain was not sufficient evidence of
visually improved Arabic glyphs.

Artifacts:

- Detailed audit/metrics:
  `.mxfont-data/research-handoff/contextual-pilot-100step/same_evalmode_diagnostic.json`
- Input/target/style/source/selected visual grid:
  `.mxfont-data/research-handoff/contextual-pilot-100step/input_target_output_diagnostic_evalmode.png`
- Original run report and visual sheets remain in the same directory.
- Original selected checkpoint SHA-256:
  `98760f2866bd51ec574c7ea98482077d4f4c1a1af9a5dc9af369e7c6d0b1465e`

## Isolated foreground-aware pilot

The trainer was changed to:

- weight target-ink pixel error more than background pixel error;
- add soft Dice and retain the edge loss;
- select on `mean_foreground_l1 - 0.25 * mean_iou`;
- report foreground/background L1, Dice, and raw-content baselines for the same
  validation/test splits.

The 10-step pilot starts from the 100-step checkpoint and writes only to:
`python_engine/.mxfont-data/research-handoff/contextual-foreground-pilot-10step/`

| Test input/model | L1 | Ink IoU | Ink Dice | Foreground L1 | Background L1 |
|---|---:|---:|---:|---:|---:|
| Source (100-step) | 0.23243 | 0.37386 | 0.51979 | 1.03416 | 0.10048 |
| Selected (foreground-aware, 10 steps) | 0.23119 | 0.38006 | 0.52657 | 1.01641 | 0.10167 |

This is a small metric improvement only. Visual sheets still do not establish a
clear perceptual improvement; do not promote this checkpoint or claim that
Arabic joining is solved.

## Validation already run

Using the isolated local Python environment at
`C:\Users\akayf\.copilot\session-state\4e9ade0a-788f-4e0f-b583-724cf1b6776d\mxfont-env`:

```powershell
$env:PYTHONPATH = "src"
python -m pytest tests\test_mxfont_contextual_adapter.py tests\test_mxfont_integration.py -q
python -m py_compile src\arabic_font_engine\mxfont_contextual_training.py tests\test_mxfont_contextual_adapter.py tests\test_mxfont_integration.py
git diff --check
```

Result: 16 focused tests passed; compilation and whitespace checks passed.
Tests cover data preparation, hashes/provenance, generator tensor shapes,
foreground weighting, soft Dice, foreground-based model selection, and refusing
to promote a no-gain checkpoint.

## Next steps (before longer training)

1. Keep both existing source and pilot checkpoints unchanged; retain the
   `.mxfont-data` exclusion from Git.
2. Independently re-render a small set of source `logical_text` clusters with
   the recorded font, shaping engine, direction, language, and OpenType features.
   Compare the result pixel-for-pixel to the target/content crops. Metadata
   matching alone does not prove image correctness.
3. Investigate why style+content generation is worse than raw content on many
   examples. Inspect padding/crop alignment, polarity, and the MX-Font checkpoint
   domain before increasing the step count.
4. Evaluate by held-out font family and context group, including marked clusters
   such as `U+0628 U+0650 U+0651`, and review the worst cases, not only the mean.
5. Treat explicit Unicode conditioning as a separate experiment: wire it into
   the model/trainer, prove gradients update its parameters, and test that
   changed codepoint sequences affect outputs. Do not conflate it with this
   image-only pilot.
6. Do not call any raster checkpoint a usable font; eventual font generation
   requires glyph outlines, shaping tables, and HarfBuzz QA.
