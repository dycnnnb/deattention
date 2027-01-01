import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import torch
from PIL import Image

from content_attention import shift_js, shift_x, translated_content
from deepgaze_reference import DeepGazeReference
from distillation import TeacherCache, teacher_kl
from finetune_student import check_holdout, set_trainable
from firstframe import FirstFrameNet, geometry, metrics, nll, spatial_log_probs
from pairwise_attention import overlaps, ranking_loss
from prepare import first_fixations, fixation_grid, letterbox, paired_files, prepare
from validate_content import overlap_statistics, pair_rows, source_id


class FirstFrameTests(unittest.TestCase):
    def test_crowdsal_row_column_and_zero_frame(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "0001.json"
            path.write_text(json.dumps([[[11, 3], [11, 3]], [[0, 0]]]))
            self.assertEqual(first_fixations(path, 8, 16), [[3, 11], [3, 11]])
            with self.assertRaisesRegex(ValueError, "outside"):
                first_fixations(path, 16, 8)

    def test_manifests_require_matched_labels(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            videos = root / "Test" / "Videos"
            videos.mkdir(parents=True)
            (videos / "3001.mp4").touch()
            with self.assertRaisesRegex(ValueError, "Unpaired Test IDs"):
                list(paired_files(root))

    def test_extra_root_cannot_add_an_existing_crowdsal_id(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            a, b = root / "a", root / "b"
            for raw in (a, b):
                (raw / "Train/Videos").mkdir(parents=True)
                (raw / "Train/Fixations").mkdir()
                (raw / "Train/Videos/0001.mp4").touch()
                (raw / "Train/Fixations/0001.json").write_text("[[[0, 0]]]", encoding="utf-8")
            decoded = (Image.new("RGB", (1, 2)), 0.0, 1.0)
            with patch("prepare.first_frame", return_value=decoded):
                with self.assertRaisesRegex(ValueError, "appears more than once"):
                    prepare(a, root / "prepared", 64, [b])

    def test_letterbox_and_likelihood_do_not_count_padding(self):
        _, box = letterbox(Image.new("RGB", (8, 16)), 1, 16)
        self.assertEqual(box, (4, 0, 8, 16))
        counts = fixation_grid({"source_size": (8, 16), "box": box,
                                "fixations_xy": [[0, 0], [0, 0], [7, 15]]}, 16)
        self.assertEqual(counts[0, 4], 2)
        self.assertEqual(counts[15, 11], 1)
        valid, prior = geometry(torch.tensor([box]), 16)
        logp = spatial_log_probs(prior, valid)
        torch.testing.assert_close(logp.exp().sum(), torch.tensor(1.0))
        self.assertTrue(torch.all(logp.exp()[~valid] == 0))
        counts = torch.from_numpy(counts)[None]
        self.assertTrue(torch.isfinite(nll(logp, counts, valid)).all())
        result = metrics(logp[0], counts[0], valid[0], logp[0])
        self.assertEqual(result["ig_bits_vs_center"], 0.0)
        self.assertTrue(np.isfinite(list(result.values())).all())

    def test_deepgaze_prior_gain_preserves_baseline_and_can_learn(self):
        reference = DeepGazeReference.__new__(DeepGazeReference)
        reference.prior = torch.zeros(1, 1, 4, 4)
        reference.prior[:, :, 1:3, 1:3] = 1
        reference.model = lambda _, prior: prior.flatten(1).log_softmax(dim=1).reshape_as(prior)
        image = torch.zeros(1, 3, 16, 16, dtype=torch.uint8)
        boxes = torch.tensor([[4, 0, 8, 16]])
        valid, _ = geometry(boxes, 16)
        gain = torch.tensor(1.0, requires_grad=True)
        prediction = reference.log_density(image, boxes, valid, gain)
        torch.testing.assert_close(prediction, reference(image, boxes, valid))
        torch.testing.assert_close(prediction.exp().sum(), torch.tensor(1.0))
        counts = torch.zeros_like(prediction)
        counts[0, 8, 8] = 1
        nll(prediction, counts, valid).mean().backward()
        self.assertTrue(torch.isfinite(gain.grad))
        self.assertLess(gain.grad.item(), 0)

    def test_teacher_kl_matches_teacher_and_excludes_padding(self):
        valid = torch.tensor([[[True, True], [False, False]]])
        teacher = torch.tensor([[[0.8, 0.2], [0, 0]]])
        same = teacher.log()
        torch.testing.assert_close(teacher_kl(same, teacher, valid), torch.zeros(1))
        logits = torch.zeros_like(teacher, requires_grad=True)
        divergence = teacher_kl(spatial_log_probs(logits, valid), teacher, valid).sum()
        self.assertGreater(divergence.item(), 0)
        divergence.backward()
        self.assertTrue(torch.isfinite(logits.grad).all())
        self.assertTrue(torch.all(logits.grad[~valid] == 0))

    def test_teacher_cache_checks_split_manifest_and_video_order(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            frames = SimpleNamespace(side=2, records=[{"id": "0002", "box": (0, 0, 2, 2)}])
            metadata = {"kind": "deepgaze_iie_v1", "split": "train", "side": 2,
                        "manifest_sha256": "same", "ids": ["0001", "0002"]}
            path = root / "metadata.json"
            path.write_text(json.dumps(metadata), encoding="utf-8")
            np.save(root / "1.npy", np.full((2, 2), 0.25, dtype=np.float32), allow_pickle=False)
            maps = TeacherCache(root, "same", frames).batch(torch.tensor([0]))
            torch.testing.assert_close(maps, torch.full((1, 2, 2), 0.25))
            with self.assertRaisesRegex(ValueError, "manifest"):
                TeacherCache(root, "other", frames)
            path.write_text(json.dumps(metadata | {"split": "test"}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "training split"):
                TeacherCache(root, "same", frames)

    def test_partial_finetune_only_exposes_last_block_convolutions_and_head(self):
        model = FirstFrameNet()
        self.assertEqual(set_trainable(model, last_block=False), [])
        self.assertFalse(any(p.requires_grad for p in model.context.parameters()))
        kernels = set_trainable(model, last_block=True)
        self.assertEqual(len(kernels), 2)
        self.assertEqual({id(p) for p in kernels}, {id(p) for p in model.context.parameters() if p.requires_grad})
        self.assertFalse(any(p.requires_grad for p in model.stem.parameters()))
        self.assertFalse(model.center_weight.requires_grad)
        self.assertFalse(model.context[-1].bn1.training)
        self.assertTrue(all(p.requires_grad for p in model.readout.parameters()))

    def test_portrait_holdout_rejects_duplicates_with_different_video_ids(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "manifest.json"
            manifest.write_text(json.dumps({"records": [{"id": "0001", "image": "original.png"}]}))
            for name in ("original.png", "val.png"):
                Image.new("RGB", (1, 1), (5, 10, 15)).save(root / name)
            validation = SimpleNamespace(root=root, records=[{"id": "0045", "image": "val.png"}])
            test = SimpleNamespace(root=root, records=[])
            with self.assertRaisesRegex(ValueError, "first-frame duplicates"):
                check_holdout(manifest, validation, test)

    def test_content_translation_does_not_wrap_or_score_revealed_borders(self):
        self.assertEqual(shift_x(torch.tensor([1, 2, 3, 4]), 1).tolist(), [0, 1, 2, 3])
        self.assertEqual(shift_x(torch.tensor([1, 2, 3, 4]), -1).tolist(), [2, 3, 4, 0])
        image = torch.arange(24, dtype=torch.uint8).reshape(1, 3, 2, 4)
        content = image[:, 0].float().requires_grad_()
        valid = torch.tensor([[[True, True, True, False], [True, True, True, False]]])
        model = SimpleNamespace(content_logits=lambda rgb: rgb[:, 0].float())
        a, b, common = translated_content(model, image, content, valid, 1)
        self.assertEqual(common[0, 0].tolist(), [False, True, True, False])
        torch.testing.assert_close(a.exp(), b.exp())
        divergence = shift_js(a, b, common)
        torch.testing.assert_close(divergence, torch.zeros_like(divergence), atol=1e-6, rtol=0)
        divergence.sum().backward()
        self.assertTrue(torch.isfinite(content.grad).all())

    def test_overlap_audit_ranks_unique_pairs_and_removes_whole_videos(self):
        ids = [str(i) for i in range(6)]
        maps = [np.array([p, 1 - p]) for p in (0.02, 0.07, 0.24, 0.38, 0.63, 0.95)]
        rows = pair_rows(ids, {key: maps for key in ("content_map", "total_map", "deepgaze_iie",
                                                      "mouse_sigma_2", "mouse_sigma_4", "mouse_sigma_8")})
        self.assertEqual(len(rows), 15)
        self.assertAlmostEqual(rows[0]["content_map"], 0.95)
        stats = overlap_statistics(rows, ids)
        self.assertAlmostEqual(stats["spearman_by_sigma"]["4"]["content_map"], 1)
        self.assertEqual(stats["delete_one_video_delta_range"], [0, 0])
        self.assertEqual(source_id("https://youtu.be/abc123?t=8"),
                         source_id("https://www.youtube.com/watch?v=abc123"))

    def test_pair_training_prefers_correct_order_and_has_finite_gradients(self):
        label = torch.tensor([[[0.98, 0.02]], [[0.90, 0.10]], [[0.12, 0.88]], [[0.25, 0.75]]])
        expected = torch.minimum(label[0], label[1]).sum()
        torch.testing.assert_close(overlaps(label)[0, 1], expected)
        aligned = label.clone().requires_grad_()
        shuffled = label[[0, 2, 1, 3]].clone().requires_grad_()
        good, n_good = ranking_loss(aligned, label)
        bad, n_bad = ranking_loss(shuffled, label)
        self.assertGreater(n_good, 0)
        self.assertEqual(n_good, n_bad)
        self.assertGreater(bad.item(), good.item())
        bad.backward()
        self.assertTrue(torch.isfinite(shuffled.grad).all())
        empty, count = ranking_loss(aligned, label[0:1].expand_as(label))
        self.assertEqual((empty.item(), count), (0, 0))


if __name__ == "__main__":
    unittest.main()
