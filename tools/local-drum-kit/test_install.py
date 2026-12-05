"""Exercise the offline installer entirely with tiny generated PCM samples."""

from concurrent.futures import ThreadPoolExecutor
import io
import json
import math
from pathlib import Path
import stat
import struct
import tempfile
import unittest
import wave
import zipfile

from install import install


def stereo_wav(width=3):
    stream = io.BytesIO()
    with wave.open(stream, "wb") as wav:
        wav.setparams((2, width, 44100, 100, "NONE", ""))
        wav.writeframes(bytes(2 * width * 100))
    return stream.getvalue()


class InstallerTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.archive = self.root / "synthetic.zip"
        self.destination = self.root / "installed"
        self.mappings = [{"index": index, "sample": {"path": f"audio/tone{index}.wav",
                          "start": 0.05, "end": 0.75}} for index in range(1, 9)]
        self.sounds = [{"index": index, "volume": index / 10} for index in range(1, 9)]

    def write_archive(self, extra=None, audio=None):
        with zipfile.ZipFile(self.archive, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("__MACOSX/._junk.json", b"ignored")
            archive.writestr("local/preset.json", json.dumps({"mappings": self.mappings[::-1],
                             "sounds": self.sounds[::-1]}))
            for index in range(1, 9):
                archive.writestr(f"local/audio/tone{index}.wav",
                                 stereo_wav() if audio is None or index < 8 else audio)
            if extra is not None:
                archive.writestr(extra, b"unused")

    def test_renamed_local_pcm_manifest_and_sfz(self):
        self.write_archive()
        manifest = install(self.archive, self.destination)
        value = json.loads(manifest.read_text())
        self.assertEqual(set(value), {"version", "pads"})
        self.assertEqual(value["version"], 1)
        pitches = [36, 38, 42, 46, 39, 50, 51, 45]
        self.assertEqual([pad["pitch"] for pad in value["pads"]], pitches)
        sfz = (self.destination / "kit.sfz").read_text().splitlines()
        self.assertEqual(len(sfz), 8)
        self.assertEqual(len(list(self.destination.iterdir())), 10)
        for index, (pad, region) in enumerate(zip(value["pads"], sfz), 1):
            self.assertEqual(set(pad), {"pitch", "file", "offsetSec", "durationSec", "gainDb"})
            wav = self.destination / f"pad-{pitches[index - 1]}.wav"
            self.assertEqual(pad["file"], str(wav))
            self.assertEqual(wav.read_bytes(), stereo_wav())
            self.assertAlmostEqual(pad["offsetSec"], 5 / 44100)
            self.assertAlmostEqual(pad["durationSec"], 70 / 44100)
            self.assertAlmostEqual(pad["gainDb"], 20 * math.log10(index / 10))
            self.assertIn(f"key={pad['pitch']} ", region)
            self.assertIn("loop_mode=one_shot offset=5 end=74 ", region)
            self.assertIn(f"volume={pad['gainDb']:.7f} sample={wav.name}", region)
        self.assertEqual(stat.S_IMODE(self.destination.stat().st_mode), 0o700)

    def test_rejects_directory_and_file_collisions(self):
        self.write_archive()
        self.destination.mkdir()
        with self.assertRaisesRegex(ValueError, "already exists"):
            install(self.archive, self.destination)
        self.destination.rmdir()
        self.destination.write_text("keep")
        with self.assertRaisesRegex(ValueError, "already exists"):
            install(self.archive, self.destination)
        self.assertEqual(self.destination.read_text(), "keep")

    def test_quiet_pad_is_accepted_by_manifest_and_sfz(self):
        self.sounds[0]["volume"] = 1e-9
        self.write_archive()
        manifest = json.loads(install(self.archive, self.destination).read_text())
        self.assertEqual(manifest["pads"][0]["gainDb"], -160.0)
        sfz = (self.destination / "kit.sfz").read_text().splitlines()
        self.assertIn("volume=-160.0000000 ", sfz[0])
        self.assertEqual((self.destination / "pad-36.wav").read_bytes(), stereo_wav())

    def test_concurrent_publisher_never_clobbers_first(self):
        self.write_archive()
        with ThreadPoolExecutor(max_workers=2) as pool:
            tasks = [pool.submit(install, self.archive, self.destination) for _ in range(2)]
        self.assertEqual(sum(task.exception() is None for task in tasks), 1)
        error = next(task.exception() for task in tasks if task.exception())
        self.assertIn("already exists", str(error))
        self.assertEqual(len(list(self.destination.iterdir())), 10)
        self.assertFalse(list(self.root.glob(".drum-kit-*")))

    def test_worktrees_gitdirs_and_symlinked_target(self):
        self.write_archive()
        repo = self.root / "project"
        repo.mkdir()
        marker = repo / ".git"
        marker.write_text("gitdir: ../other/git/worktrees/test\n")
        for path in (repo / "nested" / "kit", marker / "objects" / "kit"):
            with self.assertRaisesRegex(ValueError, "Git worktree"):
                install(self.archive, path)
        marker.unlink()
        marker.mkdir()
        (marker / "HEAD").write_text("ref: refs/heads/main")
        alias = self.root / "alias"
        alias.symlink_to(repo, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "Git worktree"):
            install(self.archive, alias / "kit")
        self.assertFalse((repo / "kit").exists())

    def test_unsafe_members_and_paths(self):
        link = zipfile.ZipInfo("local/link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for extra in (link, "../escape", "local/../../bad", "/absolute", "C:/bad"):
            with self.subTest(extra=extra):
                self.write_archive(extra=extra)
                with self.assertRaises(ValueError):
                    install(self.archive, self.destination)
                self.assertFalse(self.destination.exists())
        self.mappings[-1]["sample"]["path"] = "../outside.wav"
        self.write_archive()
        with self.assertRaisesRegex(ValueError, "Invalid path"):
            install(self.archive, self.destination)
        self.assertFalse(list(self.root.glob(".drum-kit-*")))

    def test_invalid_or_incomplete_preset(self):
        self.mappings[-1]["index"] = 1
        self.write_archive()
        with self.assertRaisesRegex(ValueError, "indices"):
            install(self.archive, self.destination)
        self.mappings[-1]["index"] = 8
        self.sounds[-1]["volume"] = float("nan")
        self.write_archive()
        with self.assertRaisesRegex(ValueError, "trim or volume"):
            install(self.archive, self.destination)
        self.sounds.pop()
        self.write_archive()
        with self.assertRaisesRegex(ValueError, "eight"):
            install(self.archive, self.destination)
        self.assertFalse(self.destination.exists())

    def test_corrupt_audio_leaves_no_partial_kit(self):
        frame_error = bytearray(stereo_wav())
        struct.pack_into("<H", frame_error, 32, 4)
        for broken in (stereo_wav()[:-1], frame_error, b"not a wave"):
            self.write_archive(audio=broken)
            with self.assertRaisesRegex(ValueError, "WAV"):
                install(self.archive, self.destination)
            self.assertFalse(self.destination.exists())
            self.assertFalse(list(self.root.glob(".drum-kit-*")))


if __name__ == "__main__":
    unittest.main()
