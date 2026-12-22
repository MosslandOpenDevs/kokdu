import json
import math
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from tools import parts


class PartTests(unittest.TestCase):
    def test_layer_names_are_checked_after_splitting(self):
        body = [{'part': 'head', 'file': 'head.png'}, {'part': 'torso', 'file': 'torso.png'}]
        pair = {'part': 'arm', 'file': 'pair.png', 'split': 'lr'}
        left = {'part': 'arm_l', 'file': 'left.png'}
        with self.assertRaisesRegex(ValueError, 'Duplicate part "arm_l" in pair.png and left.png'):
            parts.active_layers({'layers': [*body, pair, left]})
        with self.assertRaisesRegex(ValueError, 'torso'):
            parts.active_layers({'layers': body[:1]})
        with self.assertRaisesRegex(ValueError, 'split'):
            parts.active_layers({'layers': [*body, {'part': 'leg', 'file': 'both.png'}]})
        self.assertEqual(parts.active_layers({'layers': [*body, left, {**pair, 'skip': True}]}), [*body, left])

    def test_small_limbs_and_unicode_output(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = Image.new('RGBA', (32, 48))
            layers = []
            for part, boxes in {
                'head': [(11, 2, 21, 12)],
                'torso': [(10, 11, 22, 25)],
                'arm': [(5, 12, 9, 26), (23, 12, 27, 26)],
                'leg': [(10, 24, 15, 42), (17, 24, 22, 42)],
            }.items():
                image = Image.new('RGBA', source.size)
                for box in boxes:
                    image.paste('red', box)
                source.alpha_composite(image)
                image.save(root / f'{part}.png')
                layers.append({'part': part, 'file': f'{part}.png'})
                if len(boxes) == 2:
                    layers[-1]['split'] = 'lr'
            source.save(root / 'source.png')
            spec = {'name': '지우 🍓', 'source': 'source.png', 'ming': '.', 'layers': layers}
            (root / 'sample.json').write_text(json.dumps(spec), encoding='utf-8')
            run = subprocess.run(
                [sys.executable, '-B', parts.__file__, root, root / 'out'],
                capture_output=True, env={**os.environ, 'PYTHONIOENCODING': 'cp949'},
            )
            self.assertEqual(run.returncode, 0, run.stderr.decode('utf-8'))
            report = json.loads(run.stdout.decode('utf-8'))
            self.assertEqual(report['name'], spec['name'])
            self.assertEqual(report, json.loads((root / 'out/parts.json').read_text(encoding='utf-8')))
            joints = report['rig']['joints']
            self.assertIn('elbow_r', joints)
            self.assertIn('knee_l', joints)
            self.assertTrue(all(math.isfinite(x) for point in joints.values() for x in point))
