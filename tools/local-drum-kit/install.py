"""Build a private drum kit from a local eight-pad Beatmaker preset ZIP."""

import argparse
import ctypes
import errno
import io
import json
import math
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import shutil
import stat
import struct
import sys
import tempfile
import zipfile
import zlib


PAD_PITCHES = (36, 38, 42, 46, 39, 50, 51, 45)
MAX_ARCHIVE = 64 * 1024 * 1024
MAX_PRESET = 512 * 1024
MAX_MEMBERS = 256
MAX_WAV = 24 * 1024 * 1024
DEFAULT_DEST = Path.home() / "Library/Application Support/CodexDAW/local-drum-kit"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def safe_member(name):
    parts = name.split("/")
    require(name and len(name) <= 1024 and not PureWindowsPath(name).drive
            and "\\" not in name and not any(ord(char) < 32 for char in name)
            and all(part not in ("", ".", "..") for part in parts),
            "Invalid path in archive.")
    return PurePosixPath(name)


def zip_members(archive):
    members = archive.infolist()
    require(0 < len(members) <= MAX_MEMBERS, "Unexpected ZIP entry count.")
    require(sum(entry.file_size for entry in members) <= MAX_ARCHIVE,
            "Expanded archive exceeds the size limit.")
    result = {}
    for entry in members:
        name = safe_member(entry.orig_filename.removesuffix("/") if entry.is_dir()
                           else entry.orig_filename)
        mode = stat.S_IFMT(entry.external_attr >> 16)
        require(mode in (0, stat.S_IFREG, stat.S_IFDIR), "Special ZIP entries are unsupported.")
        if entry.is_dir() or "__MACOSX" in name.parts:
            continue
        require(mode != stat.S_IFDIR and not entry.flag_bits & 1
                and entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
                "Unsupported ZIP entry type.")
        require(name not in result, "Duplicate ZIP member.")
        result[name] = entry
    return result


def slots(preset, field):
    items = preset.get(field)
    require(isinstance(items, list) and len(items) == 8, "Expected eight preset pads.")
    result = {}
    for item in items:
        require(isinstance(item, dict), "Invalid pad.")
        index = item.get("index")
        require(type(index) is int and 1 <= index <= 8 and index not in result,
                "Expected distinct pad indices from 1 to 8.")
        result[index] = item
    return result


def fraction(value):
    require(type(value) in (float, int) and 0 <= value <= 1, "Invalid trim or volume.")
    return value


def pcm_layout(data):
    """Return sample rate and frame count after validating all declared RIFF chunks."""
    require(len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE"
            and struct.unpack_from("<I", data, 4)[0] == len(data) - 8, "Invalid WAV container.")
    pos = 12
    audio_size = rate = align = None
    while pos < len(data):
        require(pos + 8 <= len(data), "Truncated WAV chunk.")
        tag, size = struct.unpack_from("<4sI", data, pos)
        start = pos + 8
        end = start + size
        require(end <= len(data), "Truncated WAV payload.")
        if tag == b"fmt ":
            require(rate is None and size >= 16, "Invalid WAV fmt chunk.")
            codec, channels, rate, byte_rate, align, bits = struct.unpack_from("<HHIIHH", data, start)
            if codec == 0xFFFE:
                require(size >= 40 and struct.unpack_from("<H", data, start + 16)[0] >= 22
                        and data[start + 24:start + 40] == bytes.fromhex("0100000000001000800000aa00389b71"),
                        "Expected extensible PCM WAV.")
            else:
                require(codec == 1, "Expected PCM WAV.")
            require(channels > 0 and rate > 0 and bits in (8, 16, 24, 32)
                    and align == channels * (bits // 8) and byte_rate == rate * align,
                    "Invalid PCM WAV frame layout.")
        elif tag == b"data":
            require(audio_size is None, "Expected a single WAV data chunk.")
            audio_size = size
        pos = end + (size % 2 if end < len(data) else 0)
    require(rate and align and audio_size and audio_size % align == 0, "Invalid PCM WAV frame count.")
    return rate, audio_size // align


def unpack(archive, stage, destination):
    members = zip_members(archive)
    presets = [name for name in members if name.suffix.lower() == ".json"]
    require(len(presets) == 1, "Expected one kit preset JSON.")
    preset_name = presets[0]
    entry = members[preset_name]
    require(0 < entry.file_size <= MAX_PRESET, "Unexpected preset size.")
    preset = json.loads(archive.read(entry))
    require(isinstance(preset, dict), "Invalid preset document.")
    mappings = slots(preset, "mappings")
    sounds = slots(preset, "sounds")
    pads, sfz = [], []
    for index, pitch in enumerate(PAD_PITCHES, 1):
        sample = mappings[index].get("sample")
        require(isinstance(sample, dict) and isinstance(sample.get("path"), str),
                "Pad has no sample path.")
        path = preset_name.parent / safe_member(sample["path"])
        require(path.suffix.lower() == ".wav" and path in members, "Expected a referenced WAV file.")
        entry = members[path]
        require(0 < entry.file_size <= MAX_WAV, "Unexpected WAV size.")
        data = archive.read(entry)
        rate, frames = pcm_layout(data)
        start = round(fraction(sample.get("start")) * frames)
        end = round(fraction(sample.get("end")) * frames)
        require(0 <= start < end <= frames, "Sample trim contains no frames.")
        volume = fraction(sounds[index].get("volume"))
        # Keep positive pad gains within the manifest reader's finite range.
        gain = max(-160.0, 20 * math.log10(volume)) if volume > 0 else -144.0
        name = f"pad-{pitch}.wav"
        (stage / name).write_bytes(data)
        pads.append({"pitch": pitch, "file": str(destination / name), "offsetSec": start / rate,
                     "durationSec": (end - start) / rate, "gainDb": gain})
        sfz.append(f"<region> key={pitch} loop_mode=one_shot offset={start} end={end - 1} "
                   f"volume={gain:.7f} sample={name}")
    (stage / "manifest.json").write_text(json.dumps({"version": 1, "pads": pads}, indent=2,
                                                    allow_nan=False) + "\n", encoding="utf-8")
    (stage / "kit.sfz").write_text("\n".join(sfz) + "\n", encoding="utf-8")


def outside_worktree(path):
    for directory in (path, *path.parents):
        marker = directory / ".git"
        require(directory.name != ".git" and not marker.is_file() and not (marker / "HEAD").exists(),
                "Choose a private destination outside any Git worktree.")


def publish(stage, destination):
    """Exclusively rename the staged directory, even if another installer wins the race."""
    libc = ctypes.CDLL(None, use_errno=True)
    src, dst = os.fsencode(stage), os.fsencode(destination)
    if sys.platform == "darwin":
        status = libc.renamex_np(src, dst, 4)  # RENAME_EXCL
    elif sys.platform.startswith("linux") and hasattr(libc, "renameat2"):
        status = libc.renameat2(-100, src, -100, dst, 1)  # AT_FDCWD, RENAME_NOREPLACE
    else:
        raise ValueError("Atomic installation requires macOS or Linux with renameat2.")
    if status:
        error = ctypes.get_errno()
        if error in (errno.EEXIST, errno.ENOTEMPTY):
            raise ValueError("Destination already exists. Choose a new directory.")
        raise OSError(error, os.strerror(error))


def install(source, destination):
    destination = Path(destination).expanduser()
    require(destination.is_absolute() and ".." not in destination.parts, "Destination must be absolute.")
    outside_worktree(destination)
    require(not destination.is_symlink(), "Destination cannot be a symbolic link.")
    destination = destination.resolve()
    outside_worktree(destination)
    require(not destination.exists(), "Destination already exists. Choose a new directory.")
    source = Path(source).expanduser()
    require(not source.is_symlink() and source.is_file(), "Choose a local kit ZIP.")
    with source.open("rb") as stream:
        require(os.fstat(stream.fileno()).st_size <= MAX_ARCHIVE, "Kit ZIP exceeds 64 MiB.")
        # Keep the ZIP bounds stable even if another process modifies the owner's file.
        data = stream.read(MAX_ARCHIVE + 1)
    require(len(data) <= MAX_ARCHIVE, "Kit ZIP exceeds 64 MiB.")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        stage = Path(tempfile.mkdtemp(prefix=".drum-kit-", dir=destination.parent))
        try:
            unpack(archive, stage, destination)
            publish(stage, destination)
        finally:
            if stage.exists():
                shutil.rmtree(stage)
    return destination / "manifest.json"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Owner's original local Beatmaker preset ZIP")
    parser.add_argument("--destination", type=Path, default=DEFAULT_DEST,
                        help="New absolute directory outside Git (default: %(default)s)")
    args = parser.parse_args()
    try:
        print(install(args.archive, args.destination))
    except (ValueError, OSError, RuntimeError, zipfile.BadZipFile, zlib.error, RecursionError) as error:
        parser.exit(1, f"Installation failed: {error}\n")


if __name__ == "__main__":
    main()
