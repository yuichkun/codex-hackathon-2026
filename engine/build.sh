#!/bin/sh
# Builds the engine and puts the app in engine/dist/.
# Run it on a Mac after changing engine/Main.cpp or engine/CMakeLists.txt, and commit engine/dist/
# in the same commit: the others run the committed binary and never build it.
# Needs Xcode's command line tools, CMake and Ninja (docs/setup.md).
set -e
cd "$(dirname "$0")"
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build
rm -rf dist/Engine.app
mkdir -p dist
cp -R build/Engine_artefacts/Release/Engine.app dist/Engine.app
# What the binary was built from. src/engine/native-binary.test.ts checks it against the source.
cat Main.cpp CMakeLists.txt | shasum -a 256 | cut -d' ' -f1 > dist/source.sha256
echo "engine/dist/Engine.app is built from $(cat dist/source.sha256)"
