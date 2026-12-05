cmake_minimum_required(VERSION 3.22...3.31)
project(BeatEntry VERSION 0.1.0 LANGUAGES C CXX)

include(FetchContent)
# JUCE 8.0.17-security
FetchContent_Declare(JUCE
    URL https://codeload.github.com/juce-framework/JUCE/tar.gz/e548e97a54a083acbfc330d584419fd074409045
    URL_HASH SHA256=313d076c2398157555077215fc875b59c3dde5be61606a6882816027246fbcb3)
FetchContent_MakeAvailable(JUCE)

juce_add_binary_data(BeatEntryPage SOURCES
    ../index.html
    ../app.js
    ../kit.js
    ../beatmaker-kit.js
    ../local-kit.js
    ../calibration-data.js
    ../calibration.js
    ../calibration.css
    ../sequence-generator.js
    ../decision-client.js
    ../sequence-input.js
    ../sequence-input.css
    ../rhythm.js
    ../performances.js
    ../groove-examples.js
    ../timeline.js
    ../candidates.js
    ../inpaint.js
    ../transport.js
    ../timeline.css
    ../candidates.css
    ../inpaint.css
    ../audio/drums.js
    ../audio/midi-input.js
    ../audio/kick.wav
    ../audio/snare.wav
    ../audio/soft-snare.wav
    ../audio/hat.wav
    ../audio/soft-hat.wav
    ../audio/open-hat.wav
    ../audio/clap.wav
    ../audio/low-tom.wav
    ../audio/high-tom.wav
    ../audio/ride.wav)
juce_add_gui_app(BeatEntry
    PRODUCT_NAME BeatEntry
    BUNDLE_ID org.codexhackathon.beatentry
    NEEDS_WEB_BROWSER TRUE
    NEEDS_WEBVIEW2 TRUE)
target_sources(BeatEntry PRIVATE Main.cpp)
target_compile_features(BeatEntry PRIVATE cxx_std_17)
target_compile_definitions(BeatEntry PRIVATE
    JUCE_USE_CURL=0
    JUCE_WEB_BROWSER=1
    $<$<PLATFORM_ID:Windows>:JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1>)
target_link_libraries(BeatEntry PRIVATE BeatEntryPage juce::juce_gui_extra)
